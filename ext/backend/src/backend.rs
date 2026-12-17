use crate::{
    identity, protocol,
    transport::{self, Client, Config, Dial},
};
use anyhow::{Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use russh::keys::{Algorithm, HashAlg, PrivateKey, ssh_key::LineEnding};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    io::AsyncWriteExt,
    sync::{broadcast, mpsc, oneshot},
    time::timeout,
};
use tokio_util::sync::CancellationToken;

struct Command {
    frame: Vec<u8>,
    reply: oneshot::Sender<Result<()>>,
}

#[derive(Clone)]
struct Terminal {
    token: u64,
    cancel: CancellationToken,
    writer: mpsc::Sender<Command>,
    ack: mpsc::Sender<u64>,
}

struct Upload {
    id: u64,
    epoch: u64,
    token: u64,
    name: String,
    size: usize,
    bytes: Vec<u8>,
    cancel: CancellationToken,
    sent: bool,
}

/// 一台主机的连接；多台同时在线，各自独立重连。
#[derive(Default)]
struct Conn {
    epoch: u64,
    cancel: CancellationToken,
    connecting: bool,
    client: Option<Arc<Client>>,
    config: Option<Config>,
    terminal: Option<Terminal>,
    upload: Option<Upload>,
    upload_id: u64,
}

#[derive(Default)]
struct State {
    conns: HashMap<String, Conn>,
    next_epoch: u64,
}

pub struct Backend {
    state: Mutex<State>,
    pub events: broadcast::Sender<Value>,
}

impl Default for Backend {
    fn default() -> Self {
        Self {
            state: Mutex::new(State::default()),
            events: broadcast::channel(128).0,
        }
    }
}

fn close(conn: Conn) {
    conn.cancel.cancel();
    if let Some(terminal) = conn.terminal {
        terminal.cancel.cancel();
    }
    if let Some(upload) = conn.upload {
        upload.cancel.cancel();
    }
}

impl Backend {
    pub fn disconnect(&self) {
        let mut state = self.state.lock().unwrap();
        for (_, conn) in state.conns.drain() {
            close(conn);
        }
    }

    pub fn disconnect_host(&self, host: &str) {
        if let Some(conn) = self.state.lock().unwrap().conns.remove(host) {
            close(conn);
        }
    }

    pub fn prepare_connect(&self, host: &str) -> (u64, CancellationToken) {
        let mut state = self.state.lock().unwrap();
        state.next_epoch += 1;
        let epoch = state.next_epoch;
        let conn = state.conns.entry(host.to_owned()).or_default();
        conn.cancel.cancel();
        if let Some(terminal) = conn.terminal.take() {
            terminal.cancel.cancel();
        }
        if let Some(upload) = conn.upload.take() {
            upload.cancel.cancel();
        }
        conn.client = None;
        conn.config = None;
        conn.epoch = epoch;
        conn.cancel = CancellationToken::new();
        conn.connecting = true;
        (epoch, conn.cancel.clone())
    }

    pub fn terminal_command(
        &self,
        method: &str,
        params: &Value,
    ) -> Result<Option<oneshot::Receiver<Result<()>>>> {
        let host = text(params, "host")?;
        let mut state = self.state.lock().unwrap();
        let conn = state
            .conns
            .get_mut(host)
            .ok_or_else(|| anyhow::anyhow!("终端已断开"))?;
        let terminal = conn
            .terminal
            .as_ref()
            .ok_or_else(|| anyhow::anyhow!("终端已断开"))?
            .clone();
        ensure!(terminal.token == number(params, "token")?, "终端已切换");
        if method == "detach" {
            terminal.cancel.cancel();
            conn.terminal = None;
            if let Some(upload) = conn.upload.take() {
                upload.cancel.cancel();
            }
            return Ok(None);
        }
        if method == "ack" {
            terminal.ack.try_send(number(params, "id")?)?;
            return Ok(None);
        }
        let frame = match method {
            "input" => protocol::frame(b'i', text(params, "data")?.as_bytes())?,
            "claim" => protocol::frame(b'm', &[])?,
            "theme" => {
                let data = STANDARD.decode(text(params, "data")?)?;
                ensure!(data.len() == 76, "无效的终端主题");
                protocol::frame(b't', &data)?
            }
            "resize" => {
                let cols = number(params, "cols")?;
                let rows = number(params, "rows")?;
                ensure!(
                    (2..=1000).contains(&cols) && (1..=1000).contains(&rows),
                    "无效的终端尺寸"
                );
                let mut data = Vec::with_capacity(8);
                for value in [cols as u16, rows as u16, 0, 0] {
                    data.extend_from_slice(&value.to_be_bytes());
                }
                protocol::frame(b'r', &data)?
            }
            _ => bail!("未知的终端操作"),
        };
        let (reply, receive) = oneshot::channel();
        terminal.writer.try_send(Command { frame, reply })?;
        Ok(Some(receive))
    }

    pub async fn request(
        self: Arc<Self>,
        method: String,
        params: Value,
        path: PathBuf,
        attempt: Option<(u64, CancellationToken)>,
    ) -> Result<Value> {
        match method.as_str() {
            "disconnect" => Ok(Value::Null),
            "identity" => {
                let operation = text(&params, "operation")?;
                let state = self.state.lock().unwrap();
                let key = match operation {
                    "get" => identity::load(&path)?,
                    "import" | "generate" => {
                        ensure!(
                            state
                                .conns
                                .values()
                                .all(|conn| !conn.connecting && conn.client.is_none()),
                            "请先断开连接再更换密钥"
                        );
                        let private = if operation == "generate" {
                            PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519)?
                                .to_openssh(LineEnding::LF)?
                                .to_string()
                        } else {
                            text(&params, "privateKey")?.into()
                        };
                        Some(identity::save(&path, &private)?)
                    }
                    _ => bail!("未知的密钥操作"),
                };
                Ok(match key {
                    Some(key) => {
                        json!({"publicKey":key.public_key().to_openssh()?, "fingerprint":key.fingerprint(HashAlg::Sha256).to_string()})
                    }
                    None => json!({"publicKey":"", "fingerprint":""}),
                })
            }
            "connect" => {
                let (epoch, cancel) = attempt.ok_or_else(|| anyhow::anyhow!("连接生命周期无效"))?;
                let host = text(&params, "id")?.to_owned();
                let result = self.connect(params, path, epoch, cancel).await;
                let mut state = self.state.lock().unwrap();
                if let Some(conn) = state.conns.get_mut(&host) {
                    if conn.epoch == epoch {
                        conn.connecting = false;
                        if result.is_err() {
                            conn.cancel.cancel();
                            conn.client = None;
                            conn.config = None;
                        }
                    }
                }
                result
            }
            "rpc" => {
                let method = text(&params, "method")?;
                ensure!(
                    ["state", "create", "close", "rename", "project.create"].contains(&method),
                    "未知的 Kero 方法"
                );
                let client = self.client(text(&params, "host")?)?;
                timeout(
                    Duration::from_secs(20),
                    client.call(method, params["params"].clone()),
                )
                .await?
            }
            "attach" => self.attach(params).await,
            "image-start" | "image-chunk" | "image-cancel" | "image-finish" => {
                self.image(&method, params, path).await
            }
            _ => bail!("未知的原生请求"),
        }
    }

    async fn connect(
        &self,
        params: Value,
        path: PathBuf,
        epoch: u64,
        cancel: CancellationToken,
    ) -> Result<Value> {
        let mut config: Config = serde_json::from_value(params)?;
        ensure!(
            !config.id.is_empty() && config.id.len() <= 64,
            "主机标识无效"
        );
        let host = config.id.clone();
        let key =
            identity::load(&path)?.ok_or_else(|| anyhow::anyhow!("请先生成或导入 SSH 私钥"))?;
        let result = tokio::select! {
            _ = cancel.cancelled() => bail!("连接已取消"),
            result = timeout(Duration::from_secs(45), transport::dial(&config, key, cancel.clone(), self.events.clone(), epoch, host.clone())) => result??,
        };
        match result {
            Dial::Trust {
                fingerprint,
                changed,
            } => Ok(json!({"trust":fingerprint, "changed":changed})),
            Dial::Connected(client) => {
                let remote = tokio::select! {
                    _ = cancel.cancelled() => bail!("连接已取消"),
                    result = timeout(Duration::from_secs(15), async {
                        let state = client.call("state", Value::Null).await?;
                        client.call("watch", Value::Null).await?;
                        Ok::<_, anyhow::Error>(state)
                    }) => result??,
                };
                let mut state = self.state.lock().unwrap();
                ensure!(
                    state
                        .conns
                        .get(&host)
                        .is_some_and(|conn| conn.epoch == epoch)
                        && !cancel.is_cancelled(),
                    "连接已取消"
                );
                let conn = state.conns.get_mut(&host).unwrap();
                config.windows = Some(client.windows);
                conn.client = Some(client);
                conn.config = Some(config);
                Ok(json!({"epoch":epoch, "state":remote}))
            }
        }
    }

    fn client(&self, host: &str) -> Result<Arc<Client>> {
        self.state
            .lock()
            .unwrap()
            .conns
            .get(host)
            .and_then(|conn| conn.client.clone())
            .ok_or_else(|| anyhow::anyhow!("尚未连接主机"))
    }

    async fn attach(self: &Arc<Self>, params: Value) -> Result<Value> {
        let host = text(&params, "host")?.to_owned();
        let token = number(&params, "token")?;
        let pane = text(&params, "pane")?;
        ensure!(!pane.is_empty(), "终端请求无效");
        let client = self.client(&host)?;
        let epoch = self
            .state
            .lock()
            .unwrap()
            .conns
            .get(&host)
            .map_or(0, |conn| conn.epoch);
        let (stream, welcome) = client.attach(pane).await?;
        let (mut read, mut write) = tokio::io::split(stream);
        let (writer, mut commands) = mpsc::channel::<Command>(128);
        let (ack, mut confirmations) = mpsc::channel(1);
        let cancel = client.cancel.child_token();
        {
            let mut state = self.state.lock().unwrap();
            ensure!(
                state
                    .conns
                    .get(&host)
                    .is_some_and(|conn| conn.epoch == epoch)
                    && !client.cancel.is_cancelled(),
                "连接已切换"
            );
            let conn = state.conns.get_mut(&host).unwrap();
            if let Some(previous) = conn.terminal.take() {
                previous.cancel.cancel();
            }
            if let Some(upload) = conn.upload.take() {
                upload.cancel.cancel();
            }
            conn.terminal = Some(Terminal {
                token,
                cancel: cancel.clone(),
                writer,
                ack,
            });
        }
        let write_cancel = cancel.clone();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = write_cancel.cancelled() => break,
                    command = commands.recv() => {
                        let Some(command) = command else { break; };
                        let result = timeout(Duration::from_secs(10), async { write.write_all(&command.frame).await?; write.flush().await?; Ok::<_, anyhow::Error>(()) }).await;
                        let result = result.map_err(anyhow::Error::from).and_then(|result| result);
                        let failed = result.is_err();
                        let _ = command.reply.send(result);
                        if failed { break; }
                    }
                }
            }
            write_cancel.cancel();
        });
        let events = self.events.clone();
        tokio::spawn(async move {
            let mut id = 0u64;
            loop {
                let result = tokio::select! {
                    _ = cancel.cancelled() => break,
                    result = transport::read_frame(&mut read) => result,
                };
                let Ok((kind, bytes)) = result else {
                    break;
                };
                if kind == b'c' {
                    break;
                }
                // 宿主在别处改了 pane 尺寸（桌面端接管）时会推 'z'：大小端各两个字节。
                // 应用据此把尺寸改回自己的，否则界面按旧宽度画出来会被折行。
                if kind == b'z' && bytes.len() == 4 {
                    let cols = u16::from_be_bytes([bytes[0], bytes[1]]) as u64;
                    let rows = u16::from_be_bytes([bytes[2], bytes[3]]) as u64;
                    if (2..=1000).contains(&cols) && (1..=1000).contains(&rows) {
                        let _ = events.send(json!({"type":"terminal-size", "host":host.as_str(), "epoch":epoch, "token":token, "cols":cols, "rows":rows}));
                    }
                    continue;
                }
                if kind != b'o' {
                    continue;
                }
                id += 1;
                if events.send(json!({"type":"terminal-output", "host":host.as_str(), "epoch":epoch, "token":token, "id":id, "data":STANDARD.encode(bytes)})).is_err() { break; }
                tokio::select! {
                    _ = cancel.cancelled() => break,
                    reply = timeout(Duration::from_secs(30), confirmations.recv()) => if !matches!(reply, Ok(Some(got)) if got == id) { break; },
                }
            }
            let _ = events.send(json!({"type":"terminal-end", "host":host.as_str(), "epoch":epoch, "token":token}));
            cancel.cancel();
        });
        Ok(json!({"cols":welcome["cols"], "rows":welcome["rows"]}))
    }

    async fn image(self: &Arc<Self>, method: &str, params: Value, path: PathBuf) -> Result<Value> {
        if method == "image-start" {
            let host = text(&params, "host")?.to_owned();
            let token = number(&params, "token")?;
            let name = text(&params, "name")?.to_owned();
            let size = number(&params, "size")? as usize;
            ensure!(
                (1..=32 << 20).contains(&size)
                    && !name.is_empty()
                    && name.len() <= 1024
                    && !name.contains(['/', '\\', '\0', '\r', '\n']),
                "图片名称或大小无效，单张上限 32 MiB"
            );
            let (id, cancel) = {
                let mut state = self.state.lock().unwrap();
                let conn = state
                    .conns
                    .get_mut(&host)
                    .ok_or_else(|| anyhow::anyhow!("请先连接终端再添加图片"))?;
                ensure!(
                    conn.client.is_some()
                        && conn
                            .terminal
                            .as_ref()
                            .is_some_and(|term| term.token == token && !term.cancel.is_cancelled()),
                    "请先连接终端再添加图片"
                );
                ensure!(conn.upload.is_none(), "正在上传图片");
                conn.upload_id += 1;
                let id = conn.upload_id;
                let cancel = conn.cancel.child_token();
                conn.upload = Some(Upload {
                    id,
                    epoch: conn.epoch,
                    token,
                    name,
                    size,
                    bytes: Vec::new(),
                    cancel: cancel.clone(),
                    sent: false,
                });
                (id, cancel)
            };
            let weak = Arc::downgrade(self);
            tokio::spawn(async move {
                tokio::select! { _ = cancel.cancelled() => {}, _ = tokio::time::sleep(Duration::from_secs(120)) => { cancel.cancel(); } }
                if let Some(backend) = weak.upgrade() {
                    let mut state = backend.state.lock().unwrap();
                    if let Some(conn) = state.conns.get_mut(&host) {
                        if conn.upload.as_ref().is_some_and(|upload| upload.id == id) {
                            conn.upload = None;
                        }
                    }
                }
            });
            return Ok(json!({"id":id}));
        }
        let host = text(&params, "host")?.to_owned();
        let id = number(&params, "id")?;
        let upload = {
            let mut state = self.state.lock().unwrap();
            let conn = state
                .conns
                .get_mut(&host)
                .ok_or_else(|| anyhow::anyhow!("图片上传已取消"))?;
            if method == "image-cancel" {
                if conn.upload.as_ref().is_some_and(|upload| upload.id == id) {
                    conn.upload.take().unwrap().cancel.cancel();
                }
                return Ok(Value::Null);
            }
            let token = conn.terminal.as_ref().map(|term| term.token);
            let epoch = conn.epoch;
            let upload = conn
                .upload
                .as_mut()
                .ok_or_else(|| anyhow::anyhow!("图片上传已取消"))?;
            ensure!(
                upload.id == id
                    && upload.epoch == epoch
                    && Some(upload.token) == token
                    && !upload.sent
                    && !upload.cancel.is_cancelled(),
                "图片上传已取消或终端已切换"
            );
            if method == "image-chunk" {
                let encoded = text(&params, "data")?;
                ensure!(encoded.len() <= 349528, "图片分块超过大小限制");
                let bytes = STANDARD.decode(encoded)?;
                ensure!(
                    !bytes.is_empty()
                        && bytes.len() <= 256 << 10
                        && upload.bytes.len() + bytes.len() <= upload.size,
                    "图片分块无效"
                );
                upload.bytes.extend(bytes);
                return Ok(Value::Null);
            }
            ensure!(
                upload.bytes.len() == upload.size && imagesize::blob_size(&upload.bytes).is_ok(),
                "图片内容不完整或格式无效"
            );
            upload.sent = true;
            (
                upload.epoch,
                upload.token,
                upload.name.clone(),
                std::mem::take(&mut upload.bytes),
                upload.cancel.clone(),
                conn.config
                    .clone()
                    .ok_or_else(|| anyhow::anyhow!("尚未连接主机"))?,
            )
        };
        let (epoch, token, name, bytes, cancel, config) = upload;
        let result = tokio::select! {
            _ = cancel.cancelled() => Err(anyhow::anyhow!("图片上传已取消")),
            result = timeout(Duration::from_secs(120), async {
                let key = identity::load(&path)?.ok_or_else(|| anyhow::anyhow!("SSH 私钥不存在"))?;
                let (events, _) = broadcast::channel(1);
                let connection_cancel = cancel.child_token();
                let client = match transport::dial(&config, key, connection_cancel.clone(), events, epoch, String::new()).await? {
                    Dial::Connected(client) => client,
                    Dial::Trust { .. } => bail!("服务器主机密钥已变化，上传已阻止"),
                };
                let response = client.call("paste.file", json!({"name":name, "data":STANDARD.encode(bytes)})).await;
                connection_cancel.cancel();
                let response = response?;
                let path = text(&response, "path")?;
                ensure!(!path.is_empty() && !path.contains(['\0', '\r', '\n']), "服务器未返回有效图片路径");
                let state = self.state.lock().unwrap();
                let conn = state.conns.get(&host);
                ensure!(conn.is_some_and(|conn| conn.epoch == epoch
                    && conn.upload.as_ref().is_some_and(|upload| upload.id == id)
                    && conn.terminal.as_ref().is_some_and(|term| term.token == token)), "终端已切换，图片路径未插入");
                Ok(json!({"text":transport::quote(path, client.windows)}))
            }) => result.map_err(anyhow::Error::from).and_then(|result| result),
        };
        cancel.cancel();
        result
    }
}

pub fn key_path(data_dir: &Path) -> Result<PathBuf> {
    #[cfg(target_os = "android")]
    {
        let files = data_dir
            .ancestors()
            .find(|path| path.file_name().is_some_and(|name| name == "files"))
            .ok_or_else(|| anyhow::anyhow!("Android 私有目录无效"))?;
        return Ok(files
            .parent()
            .ok_or_else(|| anyhow::anyhow!("Android 私有目录无效"))?
            .join("no_backup/kero/identity.json"));
    }
    #[cfg(not(target_os = "android"))]
    Ok(data_dir.join("kero/identity.json"))
}

fn text<'a>(params: &'a Value, field: &str) -> Result<&'a str> {
    params[field]
        .as_str()
        .ok_or_else(|| anyhow::anyhow!("请求字段 {field} 无效"))
}

fn number(params: &Value, field: &str) -> Result<u64> {
    params[field]
        .as_u64()
        .ok_or_else(|| anyhow::anyhow!("请求字段 {field} 无效"))
}
