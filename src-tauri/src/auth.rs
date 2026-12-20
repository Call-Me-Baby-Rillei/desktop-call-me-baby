use reqwest::{
    Client,
    header::{COOKIE, ORIGIN, SET_COOKIE},
};
use serde::{Deserialize, Serialize};
use std::{sync::Mutex, time::Duration};
use tokio::net::TcpStream;
use tokio_tungstenite::{
    MaybeTlsStream, WebSocketStream, connect_async, tungstenite::client::IntoClientRequest,
};

#[cfg(not(feature = "local"))]
pub const HOSTS: (&str, &str, &str, &str) = (
    "https://callmebaby.rillei.cloud",
    "https://api.callmebaby.rillei.cloud",
    "wss://api.callmebaby.rillei.cloud/ws",
    "wss://rtc.callmebaby.rillei.cloud",
);
#[cfg(all(feature = "local", test))]
pub const HOSTS: (&str, &str, &str, &str) = (
    "https://cmb.test",
    "http://127.0.0.1:18080",
    "ws://127.0.0.1:18080/ws",
    "ws://127.0.0.1:17880",
);
#[cfg(all(feature = "local", not(test)))]
pub const HOSTS: (&str, &str, &str, &str) = (
    "http://localhost:3000",
    "http://127.0.0.1:8080",
    "ws://127.0.0.1:8080/ws",
    "ws://127.0.0.1:7880",
);

#[derive(Clone, Serialize, Deserialize)]
pub struct User {
    pub username: String,
}
#[derive(Default)]
pub struct Auth(pub Mutex<Option<String>>);
pub type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;
fn vault() -> Result<keyring::Entry, String> {
    keyring::Entry::new("cloud.rillei.callmebaby", HOSTS.0)
        .map_err(|_| "Cofre do sistema indisponível.".into())
}
pub(crate) fn client() -> Result<Client, String> {
    Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|_| "Cliente HTTPS indisponível.".into())
}
#[tauri::command]
pub async fn login(
    auth: tauri::State<'_, Auth>,
    login: String,
    password: String,
    remember: bool,
) -> Result<User, String> {
    let (user, cookie) = authenticate(login, password).await?;
    if remember {
        vault()?
            .set_password(&cookie)
            .map_err(|_| "Falha ao salvar no cofre. Desmarque a opção para continuar.")?
    } else if let Ok(entry) = vault() {
        let _ = entry.delete_credential();
    }
    *auth.0.lock().unwrap() = Some(cookie);
    Ok(user)
}
#[tauri::command]
pub async fn restore(auth: tauri::State<'_, Auth>) -> Result<Option<User>, String> {
    let Ok(entry) = vault() else { return Ok(None) };
    let Ok(cookie) = entry.get_password() else {
        return Ok(None);
    };
    let res = client()?
        .get(format!("{}/auth/me", HOSTS.1))
        .header(ORIGIN, HOSTS.0)
        .header(COOKIE, &cookie)
        .send()
        .await
        .map_err(|_| "Não foi possível verificar a sessão.")?;
    if res.status().as_u16() == 401 {
        let _ = entry.delete_credential();
        return Ok(None);
    }
    let user = res
        .json::<User>()
        .await
        .map_err(|_| "Falha ao verificar sessão.")?;
    *auth.0.lock().unwrap() = Some(cookie);
    Ok(Some(user))
}
#[tauri::command]
pub async fn logout(auth: tauri::State<'_, Auth>) -> Result<(), String> {
    let cookie = auth.0.lock().unwrap().take();
    if let Ok(entry) = vault() {
        let _ = entry.delete_credential();
    }
    if let Some(value) = cookie {
        client()?
            .post(format!("{}/auth/logout", HOSTS.1))
            .header(ORIGIN, HOSTS.0)
            .header(COOKIE, value)
            .send()
            .await
            .and_then(|r| r.error_for_status())
            .map_err(|_| "Sessão local encerrada. Não foi possível revogar no servidor.")?;
    }
    Ok(())
}
/// Sem canal, entra na sala legada da API.
pub async fn connect(cookie: String, channel: Option<i64>) -> Result<Socket, String> {
    let url = match channel {
        Some(id) => format!("{}?channel={id}", HOSTS.2),
        None => HOSTS.2.to_owned(),
    };
    let mut req = url.into_client_request().map_err(|_| "URL inválida.")?;
    req.headers_mut().insert("Origin", HOSTS.0.parse().unwrap());
    req.headers_mut()
        .insert("Cookie", cookie.parse().map_err(|_| "Sessão inválida.")?);
    connect_async(req)
        .await
        .map(|s| s.0)
        .map_err(|_| "Canal indisponível. Confira a rede ou entre novamente na conta.".into())
}

pub(crate) async fn authenticate(
    login: String,
    password: String,
) -> Result<(User, String), String> {
    let res = client()?
        .post(format!("{}/auth/login", HOSTS.1))
        .header(ORIGIN, HOSTS.0)
        .json(&serde_json::json!({"login":login,"password":password}))
        .send()
        .await
        .map_err(|_| "Não foi possível acessar a API.")?;
    if !res.status().is_success() {
        return Err(match res.status().as_u16() {
            401 => "Login ou senha incorretos.",
            429 => "Aguarde antes de tentar novamente.",
            _ => "API indisponível.",
        }
        .into());
    }
    let cookie = res
        .headers()
        .get(SET_COOKIE)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(';').next())
        .filter(|s| s.starts_with("__Host-cmb_session=") || s.starts_with("cmb_session="))
        .ok_or("Cookie ausente.")?
        .to_owned();
    let user = res.json().await.map_err(|_| "Conta inválida.")?;
    Ok((user, cookie))
}
