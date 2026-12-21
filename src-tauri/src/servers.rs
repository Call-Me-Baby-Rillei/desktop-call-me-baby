//! Repassa as chamadas de servidores, categorias e canais à API com o cookie da sessão.
use crate::auth::{Auth, HOSTS, client};
use reqwest::{
    Method,
    header::{COOKIE, ORIGIN},
};
use serde_json::Value;

/// Só aceita rotas de servidores, sem segmentos relativos. A consulta é
/// permitida apenas com pares chave=número, como ?since=10&wait=1.
fn valid(path: &str) -> bool {
    let (route, query) = path.split_once('?').unwrap_or((path, ""));
    let route_ok = (route == "/servers" || route.starts_with("/servers/"))
        && route[1..]
            .split('/')
            .all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_alphanumeric()));
    let query_ok = query.is_empty()
        || query.split('&').all(|pair| {
            pair.split_once('=').is_some_and(|(k, v)| {
                !k.is_empty()
                    && k.chars().all(|c| c.is_ascii_lowercase())
                    && !v.is_empty()
                    && v.chars().all(|c| c.is_ascii_digit())
            })
        });
    route_ok && query_ok && !(path.contains('?') && query.is_empty())
}

/// Abre um link de mensagem no navegador do sistema, nunca dentro do app.
#[tauri::command]
pub fn open_link(url: String) -> Result<(), String> {
    let ok = (url.starts_with("https://") || url.starts_with("http://"))
        && url.len() <= 2048
        && !url.chars().any(|c| c.is_whitespace() || c.is_control() || c == '"');
    if !ok {
        return Err("Link inválido.".into());
    }
    let mut cmd = if cfg!(windows) {
        let mut c = std::process::Command::new("rundll32");
        c.arg("url.dll,FileProtocolHandler");
        c
    } else {
        std::process::Command::new("open")
    };
    cmd.arg(&url)
        .spawn()
        .map(|_| ())
        .map_err(|_| "Não foi possível abrir o link.".into())
}

#[cfg(test)]
mod tests {
    #[test]
    fn routes() {
        for ok in ["/servers", "/servers/1", "/servers/1/channels/2/messages/changes?since=10&wait=1", "/servers/1/channels/2/messages?before=5"] {
            assert!(super::valid(ok), "{ok}");
        }
        for bad in ["/auth/me", "/servers/../auth", "/servers/1?", "/servers/1?x=a", "/servers/1?=1", "/servers//1", "/servers/1?since=1&"] {
            assert!(!super::valid(bad), "{bad}");
        }
    }
}

#[tauri::command]
pub async fn api(
    auth: tauri::State<'_, Auth>,
    method: String,
    path: String,
    body: Option<Value>,
) -> Result<Value, String> {
    if !valid(&path) {
        return Err("Rota inválida.".into());
    }
    let method = match method.as_str() {
        "GET" => Method::GET,
        "POST" => Method::POST,
        "PATCH" => Method::PATCH,
        "DELETE" => Method::DELETE,
        _ => return Err("Método inválido.".into()),
    };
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
