//! Atualizações assinadas, publicadas nas releases do GitHub.
use crate::Control;
use std::time::Duration;
use tauri::{AppHandle, State};
use tauri_plugin_updater::{Error, UpdaterExt};

const FAILED: &str = "Não foi possível atualizar. Tente novamente mais tarde.";
const IN_CALL: &str = "Saia da sala para atualizar.";

/// Versão mais nova disponível. Em desenvolvimento não há o que atualizar.
#[tauri::command]
pub async fn check_update(app: AppHandle) -> Result<Option<String>, String> {
    if cfg!(debug_assertions) {
        return Ok(None);
    }
    let updater = app.updater().map_err(|e| e.to_string())?;
    match tokio::time::timeout(Duration::from_secs(15), updater.check()).await {
        Ok(Ok(update)) => Ok(update.map(|u| u.version)),
        // Ainda não há release ou ela não inclui este sistema.
        Ok(Err(Error::ReleaseNotFound | Error::TargetNotFound(_) | Error::TargetsNotFound(_))) => {
            Ok(None)
        }
        Ok(Err(e)) => Err(e.to_string()),
        Err(e) => Err(e.to_string()),
    }
}

/// Baixa, confere a assinatura, instala e reabre o app. Nunca interrompe uma chamada.
#[tauri::command]
pub async fn install_update(app: AppHandle, control: State<'_, Control>) -> Result<(), String> {
    if control.busy() {
        return Err(IN_CALL.into());
    }
    let update = app
        .updater()
        .map_err(|_| FAILED)?
        .check()
        .await
        .map_err(|_| FAILED)?
        .ok_or("O aplicativo já está atualizado.")?;
    let bytes = update
        .download(|_, _| {}, || {})
        .await
        .map_err(|e| match e {
            Error::Minisign(_) => "A assinatura da atualização é inválida. Nada foi instalado.",
            _ => FAILED,
        })?;
    if control.busy() {
        return Err(IN_CALL.into());
    }
    // No Windows o instalador fecha este processo e reabre o app.
    update.install(bytes).map_err(|_| FAILED)?;
    app.restart()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::test::{mock_builder, mock_context, noop_assets};

    /// Usa a chave pública e as opções reais. Só o endereço muda para o servidor local.
    #[tokio::test]
    #[ignore = "requer os arquivos assinados por tests/update.sh"]
    async fn signed_release() {
        let base = std::env::var("UPDATE_URL").unwrap();
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let mut updater = conf["plugins"]["updater"].clone();
        updater["dangerousInsecureTransportProtocol"] = true.into();
        let mut context = mock_context(noop_assets());
        context.config_mut().version = Some("0.1.0".into());
        context.package_info_mut().version = "0.1.0".parse().unwrap();
        context
            .config_mut()
            .plugins
            .0
            .insert("updater".into(), updater);
        let app = mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap();
        let check = async |name: &str| {
            app.updater_builder()
                .target("windows-x86_64")
                .endpoints(vec![format!("{base}/{name}.json").parse().unwrap()])
                .unwrap()
                .build()
                .unwrap()
                .check()
                .await
        };
        let good = check("good").await.unwrap().unwrap();
        assert_eq!(good.version, "0.1.5");
        assert_eq!(
            good.download(|_, _| {}, || {}).await.unwrap(),
            b"instalador de teste"
        );
        assert!(check("same").await.unwrap().is_none());
        assert!(matches!(
            check("missing").await,
            Err(Error::ReleaseNotFound)
        ));
        // Arquivo adulterado e release antiga anunciada com número mais novo.
        for name in ["tampered", "relabeled"] {
            let update = check(name).await.unwrap().unwrap();
            let error = update.download(|_, _| {}, || {}).await.unwrap_err();
            println!("{name}: {error}");
        }
    }
}
