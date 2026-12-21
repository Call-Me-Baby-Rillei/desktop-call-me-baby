#![cfg_attr(all(not(debug_assertions), not(test)), windows_subsystem = "windows")]
mod auth;
mod call;
#[cfg(windows)]
mod ducking;
mod encoder;
#[cfg(windows)]
mod media_foundation;
mod metrics;
mod servers;
mod update;
mod video;

use std::sync::Mutex;
use tauri::{Manager, State};
use tokio::sync::{mpsc, oneshot};

#[derive(serde::Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum Action {
    Mute,
    Deafen,
    Game,
    Watch {
        stream: String,
    },
    Share {
        source: video::Source,
        quality: video::Quality,
    },
    End,
    #[serde(skip)]
    Lost(u64),
    /// A GPU falhou: a mesma transmissão continua pela CPU.
    #[serde(skip)]
    Software(u64),
    #[serde(skip)]
    Closed(u64),
    #[serde(skip)]
    Frame(u64),
}
struct Active {
    actions: mpsc::Sender<Action>,
    stop: Option<oneshot::Sender<()>>,
}
#[derive(Default)]
struct Control(Mutex<Option<Active>>);
impl Control {
    fn busy(&self) -> bool {
        self.0.lock().unwrap().is_some()
    }
    fn stop(&self) {
        if let Some(a) = self.0.lock().unwrap().as_mut()
            && let Some(stop) = a.stop.take()
        {
            let _ = stop.send(());
        }
    }
}

#[tauri::command]
async fn join(
    app: tauri::AppHandle,
    control: State<'_, Control>,
    auth: State<'_, auth::Auth>,
    channel: i64,
) -> Result<(), String> {
    let cookie = auth.0.lock().unwrap().clone().ok_or("Entre novamente.")?;
    let (tx, rx) = mpsc::channel(32);
    let (stop, stopped) = oneshot::channel();
    {
        let mut state = control.0.lock().unwrap();
        if state.is_some() {
            return Err("Já existe uma chamada ativa.".into());
        }
        *state = Some(Active {
            actions: tx.clone(),
            stop: Some(stop),
        });
    }
    let result = call::run(app, cookie, channel, tx, rx, stopped).await;
    control.0.lock().unwrap().take();
    result
}
#[tauri::command]
fn leave(control: State<Control>) {
    control.stop()
}
#[tauri::command]
fn command(control: State<Control>, action: Action) -> Result<(), String> {
    let guard = control.0.lock().unwrap();
    guard
        .as_ref()
        .ok_or("Sem conexão.")?
        .actions
        .try_send(action)
        .map_err(|_| "Aguarde a conexão.".into())
}
fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(auth::Auth::default())
        .manage(Control::default())
        .on_window_event(|w, e| {
            if w.label() == "main" && matches!(e, tauri::WindowEvent::CloseRequested { .. }) {
                w.state::<Control>().stop();
            }
        })
        .invoke_handler(tauri::generate_handler![
            auth::login,
            auth::restore,
            auth::logout,
            servers::api,
            servers::open_link,
            video::windows,
            metrics::open_metrics,
            update::check_update,
            update::install_update,
            join,
            leave,
            command
        ])
        .run(tauri::generate_context!())
        .expect("Erro ao iniciar o aplicativo");
}
