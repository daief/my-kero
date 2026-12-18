mod backend;
mod identity;
mod protocol;
mod transport;
mod trust;

use nsh_core::{
    JsonValue, TouchEvent, TouchPhase,
    element::{CallCx, Callback, Later, Local, Stop, System},
    prelude::*,
};
use std::sync::Arc;
use tokio_util::sync::CancellationToken;

#[derive(Default)]
struct LocalBackend(Arc<backend::Backend>);

impl Local for LocalBackend {
    fn close(&self) {
        self.0.disconnect();
    }
}

/// 应用后端：TSX 通过 `kero-native` 导入，用 `request` 调用方法，用 `onEvent` 订阅事件。
#[module]
pub struct Kero;

#[module]
impl Kero {
    /// 执行一个后端方法并返回结果；`timeoutMs` 到期后以「请求超时」失败。
    pub fn request(
        method: String,
        params: JsonValue,
        timeout_ms: u32,
        sys: System,
    ) -> Result<Later<JsonValue>, String> {
        dispatch(method, params, timeout_ms, sys).map_err(|error| error.to_string())
    }

    /// 订阅后端事件；返回的函数用于取消订阅。
    pub fn on_event(listener: Callback<JsonValue>, sys: System, cx: CallCx<'_>) -> Stop {
        let backend = sys.locals.get::<LocalBackend>().0.clone();
        let mut events = backend.events.subscribe();
        let stop = CancellationToken::new();
        let cancel = stop.clone();
        cx.start(async move {
            loop {
                tokio::select! {
                    _ = cancel.cancelled() => break,
                    event = events.recv() => match event {
                        Ok(event) => listener.post(event),
                        Err(_) => {
                            backend.disconnect();
                            break;
                        },
                    },
                }
            }
        });
        Stop::new(move || stop.cancel())
    }
}

fn dispatch(
    method: String,
    params: JsonValue,
    timeout_ms: u32,
    sys: System,
) -> anyhow::Result<Later<JsonValue>> {
    let backend = sys.locals.get::<LocalBackend>().0.clone();
    if ["input", "resize", "theme", "claim", "ack", "detach"].contains(&method.as_str()) {
        let receive = backend.terminal_command(&method, &params)?;
        return Ok(Later::new(async move {
            if let Some(receive) = receive {
                receive
                    .await
                    .map_err(|error| error.to_string())?
                    .map_err(|error| error.to_string())?;
            }
            Ok::<_, String>(JsonValue::Null)
        }));
    }
    let attempt = if method == "connect" {
        sys.check_connection(&format!(
            "{}:{}",
            params["host"].as_str().unwrap_or(""),
            params["port"].as_str().unwrap_or("22")
        ))
        .map_err(|error| anyhow::anyhow!("{error:?}"))?;
        Some(backend.prepare_connect(params["id"].as_str().unwrap_or("")))
    } else {
        if method == "disconnect" {
            match params["host"].as_str() {
                Some(host) => backend.disconnect_host(host),
                None => backend.disconnect(),
            }
        }
        None
    };
    let path = if ["identity", "connect", "image-finish"].contains(&method.as_str()) {
        backend::key_path(
            sys.data_dir
                .as_deref()
                .ok_or_else(|| anyhow::anyhow!("应用私有目录不可用"))?,
        )?
    } else {
        Default::default()
    };
    Ok(Later::new(async move {
        tokio::time::timeout(
            std::time::Duration::from_millis(u64::from(timeout_ms)),
            backend.request(method, params, path, attempt),
        )
        .await
        .map_err(|_| "请求超时".to_owned())?
        .map_err(|error| error.to_string())
    }))
}

#[derive(Clone, PartialEq, Props)]
pub struct TerminalOutputProps {
    /// 可滚动、可选字的终端内容。
    pub children: Prop<Children>,
}

/// 阻止点按终端时聚焦 NSH Terminal 的隐藏输入框。
#[component]
pub fn TerminalOutput(props: TerminalOutputProps, _cx: Scope<NoEvent>) -> impl IntoElement {
    let output = element_ref();
    view()
        .element_ref(&output)
        .on_touch(move |event: &TouchEvent| {
            if matches!(event.phase, TouchPhase::Start | TouchPhase::End) {
                output.cancel_press();
            }
        })
        .child(props.children)
}

#[native_module("backend")]
fn native(registry: &mut Registry) {
    registry
        .module::<Kero>()
        .register::<TerminalOutput>()
        .assets(assets!());
}
