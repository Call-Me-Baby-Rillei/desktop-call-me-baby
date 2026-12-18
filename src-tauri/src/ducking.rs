//! Impede que o Windows reduza o volume dos outros aplicativos ao detectar a chamada.
use std::sync::mpsc;
use windows::{
    Win32::{
        Media::Audio::*,
        System::Com::{
            CLSCTX_ALL, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize,
        },
    },
    core::{Interface, Result},
};

/// Mantém a preferência ativa. As sessões de áudio ficam em uma thread própria por causa do COM.
pub struct Guard {
    _stop: mpsc::Sender<()>,
}

/// Deve ser chamada antes de abrir o áudio. Uma falha aqui não impede a chamada.
pub async fn disable() -> Guard {
    let (stop, stopped) = mpsc::channel::<()>();
    let (ready, done) = tokio::sync::oneshot::channel();
    std::thread::spawn(move || unsafe {
        if CoInitializeEx(None, COINIT_MULTITHREADED).is_err() {
            return;
        }
        let sessions = opt_out();
        let _ = ready.send(());
        // Termina quando o Guard é descartado.
        let _ = stopped.recv();
        drop(sessions);
        CoUninitialize();
    });
    let _ = tokio::time::timeout(std::time::Duration::from_secs(2), done).await;
    Guard { _stop: stop }
}

/// O WebRTC usa a sessão padrão do processo, a mesma obtida aqui com identificador nulo.
unsafe fn opt_out() -> Vec<IAudioSessionControl2> {
    let mut sessions = Vec::new();
    unsafe {
        let Ok(devices) =
            CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL)
        else {
            return sessions;
        };
        for flow in [eRender, eCapture] {
            for role in [eCommunications, eConsole] {
                let session = || -> Result<IAudioSessionControl2> {
                    let device = devices.GetDefaultAudioEndpoint(flow, role)?;
                    let manager: IAudioSessionManager2 = device.Activate(CLSCTX_ALL, None)?;
                    let control: IAudioSessionControl2 =
                        manager.GetAudioSessionControl(None, 0)?.cast()?;
                    control.SetDuckingPreference(true)?;
                    Ok(control)
                };
                sessions.extend(session().ok());
            }
        }
    }
    sessions
}
