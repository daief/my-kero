use anyhow::{Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use futures_util::future::poll_fn;
use russh::{
    client,
    keys::{HashAlg, PrivateKey, PrivateKeyWithHashAlg, PublicKeyOrCertificate},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, Mutex},
    task::Poll,
    time::Duration,
};
use tokio::{
    io::{
        AsyncBufRead, AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt,
        BufReader, WriteHalf,
    },
    sync::{mpsc, oneshot},
    time::timeout,
};
use tokio_util::{
    compat::{Compat, FuturesAsyncReadCompatExt, TokioAsyncReadCompatExt},
    sync::CancellationToken,
};

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    /// 应用里的主机标识；多台主机各自保持连接时用来定位。图片上传的临时连接留空。
    #[serde(default)]
    pub id: String,
    pub host: String,
    pub port: String,
    pub user: String,
    #[serde(skip)]
    pub windows: Option<bool>,
    #[serde(default)]
    pub binary: String,
    #[serde(default)]
    pub fingerprint: String,
}

pub struct Verifier {
    expected: String,
    offered: Arc<Mutex<Option<String>>>,
}

impl client::Handler for Verifier {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        key: &PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        let fingerprint = key.public_key().fingerprint(HashAlg::Sha256).to_string();
        *self.offered.lock().unwrap() = Some(fingerprint.clone());
        Ok(key.certificate().is_none() && crate::trust::verify(&self.expected, &fingerprint))
    }
}

type Stream = Compat<yamux::Stream>;
type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<Value>>>>;

struct PendingReply {
    pending: Pending,
    id: u64,
}

impl Drop for PendingReply {
    fn drop(&mut self) {
        self.pending.lock().unwrap().remove(&self.id);
    }
}

pub struct Client {
    pub windows: bool,
    open: mpsc::Sender<oneshot::Sender<Result<yamux::Stream, yamux::ConnectionError>>>,
    writer: tokio::sync::Mutex<WriteHalf<BufReader<Stream>>>,
    pending: Pending,
    next: std::sync::atomic::AtomicU64,
    pub cancel: CancellationToken,
    _ssh: client::Handle<Verifier>,
}

pub enum Dial {
    Connected(Arc<Client>),
    Trust { fingerprint: String, changed: bool },
}

pub async fn line<R: AsyncBufRead + Unpin>(reader: &mut R, limit: usize) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    loop {
        let buffer = reader.fill_buf().await?;
        ensure!(!buffer.is_empty(), "Kero 通道已断开");
        let end = buffer.iter().position(|byte| *byte == b'\n');
        let count = end.map_or(buffer.len(), |at| at + 1);
        ensure!(bytes.len() + count <= limit, "Kero 消息超过大小限制");
        bytes.extend_from_slice(&buffer[..count]);
        reader.consume(count);
        if end.is_some() {
            return Ok(bytes);
        }
    }
}

pub async fn json_line<W: AsyncWrite + Unpin>(writer: &mut W, value: &Value) -> Result<()> {
    let mut bytes = serde_json::to_vec(value)?;
    bytes.push(b'\n');
    writer.write_all(&bytes).await?;
    writer.flush().await?;
    Ok(())
}

pub async fn dial(
    config: &Config,
    key: PrivateKey,
    cancel: CancellationToken,
    events: tokio::sync::broadcast::Sender<Value>,
    epoch: u64,
    host: String,
) -> Result<Dial> {
    let port: u16 = config.port.parse()?;
    ensure!(
        port > 0 && !config.user.trim().is_empty(),
        "SSH 用户名或端口无效"
    );
    ensure!(
        !config.host.is_empty()
            && !config.host.starts_with('-')
            && !config.host.contains(['/', '\0', '\r', '\n', '\t', ' ']),
        "SSH 主机无效"
    );
    ensure!(
        !config.binary.contains(['\0', '\r', '\n']),
        "Kero 路径包含无效字符"
    );
    let offered = Arc::new(Mutex::new(None));
    let verifier = Verifier {
        expected: config.fingerprint.clone(),
        offered: offered.clone(),
    };
    let ssh_config = client::Config {
        keepalive_interval: Some(Duration::from_secs(20)),
        keepalive_max: 3,
        ..Default::default()
    };
    let connection = timeout(
        Duration::from_secs(20),
        client::connect(Arc::new(ssh_config), (config.host.as_str(), port), verifier),
    )
    .await?;
    let mut ssh = match connection {
        Ok(ssh) => ssh,
        Err(error) => {
            if let Some(fingerprint) = offered
                .lock()
                .unwrap()
                .as_ref()
                .filter(|fp| !crate::trust::verify(&config.fingerprint, fp))
            {
                return Ok(Dial::Trust {
                    fingerprint: fingerprint.clone(),
                    changed: !config.fingerprint.is_empty(),
                });
            }
            return Err(error.into());
        }
    };
    let hash = ssh.best_supported_rsa_hash().await?.flatten();
    ensure!(
        ssh.authenticate_publickey(
            &config.user,
            PrivateKeyWithHashAlg::new(Arc::new(key), hash)
        )
        .await?
        .success(),
        "SSH 密钥认证失败"
    );
    let windows = match config.windows {
        Some(windows) => windows,
        None => {
            let probe = ssh.channel_open_session().await?;
            probe.exec(true, "echo kero-%OS%-$env:OS").await?;
            let mut output = Vec::new();
            probe
                .into_stream()
                .take(8192)
                .read_to_end(&mut output)
                .await?;
            detect_windows(&String::from_utf8_lossy(&output))?
        }
    };
    let channel = ssh.channel_open_session().await?;
    channel.exec(true, bridge_command(config, windows)).await?;
    let mut link = BufReader::new(channel.into_stream());
    json_line(&mut link, &json!({"kind":"mux", "mux":1, "version":3, "client":"Kero Mobile Rust 0.1", "compress":["deflate"]})).await?;
    let mut welcome = None;
    for _ in 0..100 {
        let bytes = line(&mut link, 64 << 10).await?;
        if let Some(at) = bytes.iter().position(|byte| *byte == b'{') {
            if let Ok(value) = serde_json::from_slice::<Value>(&bytes[at..]) {
                if value["mux"].as_u64().is_some() {
                    welcome = Some(value);
                    break;
                }
            }
        }
    }
    let welcome = welcome.ok_or_else(|| anyhow::anyhow!("服务器未返回 Kero mux 握手"))?;
    ensure!(
        welcome["error"].as_str().unwrap_or("").is_empty(),
        "{}",
        welcome["error"]
    );
    ensure!(
        welcome["mux"] == 1 && welcome["host"]["version"] == 3,
        "Kero mux 协议不兼容"
    );
    let open = match welcome["compress"].as_str().unwrap_or("") {
        "" => start_mux(link.compat(), cancel.clone()),
        "deflate" => {
            let (read, write) = tokio::io::split(link);
            let read = async_compression::tokio::bufread::DeflateDecoder::new(BufReader::new(read));
            let write = async_compression::tokio::write::DeflateEncoder::new(write);
            start_mux(tokio::io::join(read, write).compat(), cancel.clone())
        }
        _ => bail!("不支持的 Kero 压缩格式"),
    };
    let control = open_stream(&open).await?.compat();
    let (reader, _) = handshake_owned(control, json!({"kind":"control"})).await?;
    let (read, write) = tokio::io::split(reader);
    let pending: Pending = Arc::new(Mutex::new(HashMap::new()));
    let client = Arc::new(Client {
        windows,
        open,
        writer: tokio::sync::Mutex::new(write),
        pending: pending.clone(),
        next: 1.into(),
        cancel: cancel.clone(),
        _ssh: ssh,
    });
    tokio::spawn(async move {
        let mut reader = BufReader::new(read);
        loop {
            let message = tokio::select! {
                _ = cancel.cancelled() => break,
                result = line(&mut reader, 16 << 20) => match result.and_then(|bytes| Ok(serde_json::from_slice::<Value>(&bytes)?)) { Ok(message) => message, Err(_) => break },
            };
            if let Some(id) = message["id"].as_u64() {
                if let Some(reply) = pending.lock().unwrap().remove(&id) {
                    let _ = reply.send(message);
                }
            } else if message["event"] == "state" {
                let _ = events.send(json!({"type":"state", "host":host.as_str(), "epoch":epoch, "state":message["state"]}));
            }
        }
        pending.lock().unwrap().clear();
        let _ = events.send(json!({"type":"disconnected", "host":host.as_str(), "epoch":epoch}));
        cancel.cancel();
    });
    Ok(Dial::Connected(client))
}

fn start_mux<
    T: futures_util::io::AsyncRead + futures_util::io::AsyncWrite + Unpin + Send + 'static,
>(
    link: T,
    cancel: CancellationToken,
) -> mpsc::Sender<oneshot::Sender<Result<yamux::Stream, yamux::ConnectionError>>> {
    let (send, mut receive) =
        mpsc::channel::<oneshot::Sender<Result<yamux::Stream, yamux::ConnectionError>>>(32);
    tokio::spawn(async move {
        let mut connection =
            yamux::Connection::new(link, yamux::Config::default(), yamux::Mode::Client);
        let mut pending = VecDeque::new();
        tokio::select! {
            _ = cancel.cancelled() => {},
            _ = poll_fn(|cx| {
                while let Poll::Ready(Some(reply)) = receive.poll_recv(cx) { pending.push_back(reply); }
                while !pending.is_empty() {
                    match connection.poll_new_outbound(cx) {
                        Poll::Ready(result) => { let _ = pending.pop_front().unwrap().send(result); },
                        Poll::Pending => break,
                    }
                }
                match connection.poll_next_inbound(cx) {
                    Poll::Ready(Some(Ok(stream))) => { drop(stream); cx.waker().wake_by_ref(); Poll::Pending },
                    Poll::Ready(_) => Poll::Ready(()),
                    Poll::Pending => Poll::Pending,
                }
            }) => {},
        }
        cancel.cancel();
    });
    send
}

async fn open_stream(
    open: &mpsc::Sender<oneshot::Sender<Result<yamux::Stream, yamux::ConnectionError>>>,
) -> Result<yamux::Stream> {
    let (send, receive) = oneshot::channel();
    open.send(send).await?;
    Ok(timeout(Duration::from_secs(15), receive).await???)
}

pub async fn handshake_owned(
    mut stream: Stream,
    mut hello: Value,
) -> Result<(BufReader<Stream>, Value)> {
    hello["version"] = json!(3);
    json_line(&mut stream, &hello).await?;
    let mut reader = BufReader::new(stream);
    let welcome: Value = serde_json::from_slice(&line(&mut reader, 64 << 10).await?)?;
    ensure!(
        welcome["error"].as_str().unwrap_or("").is_empty(),
        "{}",
        welcome["error"]
    );
    ensure!(welcome["version"] == 3, "Kero 协议版本不兼容");
    Ok((reader, welcome))
}

impl Client {
    pub async fn call(&self, method: &str, params: Value) -> Result<Value> {
        use std::sync::atomic::Ordering;
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (send, receive) = oneshot::channel();
        self.pending.lock().unwrap().insert(id, send);
        let _pending = PendingReply {
            pending: self.pending.clone(),
            id,
        };
        let result = timeout(Duration::from_secs(120), async {
            let mut writer = self.writer.lock().await;
            let message = json!({"id":id, "method":method, "params":params});
            tokio::select! {
                _ = self.cancel.cancelled() => bail!("与 Kero 的连接已断开"),
                result = json_line(&mut *writer, &message) => result?,
            }
            drop(writer);
            let reply = receive.await?;
            ensure!(
                reply["error"].as_str().unwrap_or("").is_empty(),
                "{}",
                reply["error"]
            );
            Ok(reply["result"].clone())
        })
        .await;
        result?
    }

    pub async fn attach(&self, pane: &str) -> Result<(BufReader<Stream>, Value)> {
        let stream = open_stream(&self.open).await?.compat();
        timeout(
            Duration::from_secs(20),
            handshake_owned(stream, json!({"kind":"attach", "session":pane})),
        )
        .await?
    }
}

pub async fn read_frame<R: AsyncRead + Unpin>(reader: &mut R) -> Result<(u8, Vec<u8>)> {
    let kind = reader.read_u8().await?;
    let size = reader.read_u32().await? as usize;
    ensure!(size <= 16 << 20, "Kero 终端帧超过大小限制");
    let mut bytes = vec![0; size];
    reader.read_exact(&mut bytes).await?;
    Ok((kind, bytes))
}

fn detect_windows(output: &str) -> Result<bool> {
    // CMD 展开 %OS%，PowerShell 展开 $env:OS，Unix shell 只展开 $env。
    for line in output.lines().rev() {
        match line.trim() {
            "kero-Windows_NT-$env:OS" | "kero-%OS%-Windows_NT" => return Ok(true),
            s if s.starts_with("kero-%OS%-") && s.ends_with(":OS") => return Ok(false),
            _ => (),
        }
    }
    bail!("无法识别 SSH 远程 Shell")
}

#[test]
fn detects_ssh_shell_for_uploaded_paths() {
    for output in [
        "kero-Windows_NT-$env:OS\r\n",
        "banner\r\nkero-%OS%-Windows_NT\r\n",
    ] {
        assert_eq!(quote("a'b", detect_windows(output).unwrap()), "'a''b'");
    }
    assert_eq!(
        quote("a'b", detect_windows("kero-%OS%-:OS\n").unwrap()),
        "'a'\"'\"'b'"
    );
    assert!(detect_windows("banner only").is_err());
}

pub fn quote(path: &str, windows: bool) -> String {
    format!(
        "'{}'",
        if windows {
            path.replace('\'', "''")
        } else {
            path.replace('\'', "'\"'\"'")
        }
    )
}

fn bridge_command(config: &Config, windows: bool) -> String {
    if windows {
        let find = if config.binary.is_empty() {
            "$k = @(($env:LOCALAPPDATA + '\\Programs\\kero-server\\kero.exe'), ($env:APPDATA + '\\kero\\bin\\kero.exe')) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1; if (-not $k) { $k = (Get-Command kero -CommandType Application -ErrorAction Ignore | Select-Object -First 1).Source }; ".into()
        } else {
            format!("$k = {}; ", quote(&config.binary, true))
        };
        let script = format!(
            "{find}if (-not $k) {{ [Console]::Error.WriteLine('kero not found'); exit 127 }}; & $k __bridge --via ssh; exit $LASTEXITCODE"
        );
        let bytes: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
        format!(
            "powershell.exe -NoProfile -NonInteractive -EncodedCommand {}",
            STANDARD.encode(bytes)
        )
    } else if !config.binary.is_empty() {
        format!("exec {} __bridge --via ssh", quote(&config.binary, false))
    } else {
        "sh -c 'for k in \"$HOME/.local/bin/kero\" \"$HOME/.config/kero/bin/kero\" \"$HOME/Library/Application Support/kero/bin/kero\" /usr/local/bin/kero /usr/bin/kero /Applications/Kero.app/Contents/MacOS/Kero; do if [ -x \"$k\" ]; then exec \"$k\" __bridge --via ssh; fi; done; exec kero __bridge --via ssh'".into()
    }
}
