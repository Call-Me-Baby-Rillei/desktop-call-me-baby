//! Repassa as chamadas de servidores, categorias e canais à API com o cookie da sessão.
use crate::auth::{Auth, HOSTS, client};
use reqwest::{
    Method,
    header::{COOKIE, ORIGIN},
};
use serde_json::Value;

#[tauri::command]
pub async fn api(
    auth: tauri::State<'_, Auth>,
    method: String,
    path: String,
    body: Option<Value>,
) -> Result<Value, String> {
    // Só aceita rotas de servidores, sem consulta nem segmentos relativos.
    let valid = (path == "/servers" || path.starts_with("/servers/"))
        && path[1..]
            .split('/')
            .all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_alphanumeric()));
    let method = match method.as_str() {
        "GET" => Method::GET,
        "POST" => Method::POST,
        "PATCH" => Method::PATCH,
        "DELETE" => Method::DELETE,
        _ => return Err("Método inválido.".into()),
    };
    if !valid {
        return Err("Rota inválida.".into());
    }
    let cookie = auth.0.lock().unwrap().clone().ok_or("Entre novamente.")?;
    let mut req = client()?
        .request(method, format!("{}{path}", HOSTS.1))
        .header(ORIGIN, HOSTS.0)
        .header(COOKIE, cookie);
    if let Some(body) = body {
        req = req.json(&body);
    }
    let res = req
        .send()
        .await
        .map_err(|_| "Não foi possível acessar a API.")?;
    let status = res.status();
    if status.as_u16() == 204 {
        return Ok(Value::Null);
    }
    if !status.is_success() {
        let text = res.text().await.unwrap_or_default();
        let text = text.trim();
        return Err(match status.as_u16() {
            401 => "Sessão expirada. Entre novamente.".into(),
            400 | 403 | 404 | 409 if !text.is_empty() && text.len() < 300 => text.to_owned(),
            _ => "API indisponível.".into(),
        });
    }
    res.json().await.map_err(|_| "Resposta inválida da API.".into())
}
