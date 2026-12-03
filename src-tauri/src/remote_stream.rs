use axum::{
    body::Body,
    extract::{Request, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Router,
};
use futures_util::stream::try_unfold;
use reqwest::{redirect::Policy, Client, Url};
use std::{sync::Mutex, time::Duration};
use tokio::{net::TcpListener, sync::watch};
use uuid::Uuid;

#[derive(Default)]
pub struct StreamSession(Mutex<Option<watch::Sender<()>>>);

#[tauri::command]
pub fn close_remote_stream(session: tauri::State<StreamSession>) {
    session.0.lock().unwrap().take();
}

#[tauri::command]
pub async fn open_remote_stream(
    app: tauri::AppHandle,
    session: tauri::State<'_, StreamSession>,
    server: String,
    key: String,
    id: String,
) -> Result<String, String> {
    crate::require_online(&app).await?;
    if key.trim().is_empty() || key.len() > 2048 || id.is_empty() || id.len() > 1024 {
        return Err("Invalid server key or song ID.".into());
    }
    let mut url = crate::remote_library::endpoint(&server, "stream.view")?;
    url.query_pairs_mut().extend_pairs([
        ("apiKey", key.as_str()),
        ("id", &id),
        ("format", "raw"),
        ("c", "orphetune"),
        ("v", "1.16.1"),
    ]);
    session.open(url).await
}

impl StreamSession {
    async fn open(&self, url: Url) -> Result<String, String> {
        let client = Client::builder()
            .redirect(Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .read_timeout(Duration::from_secs(30))
            .build()
            .map_err(|_| "Could not initialize audio stream.")?;
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|_| "Could not open local audio port.")?;
        let port = listener
            .local_addr()
            .map_err(|_| "Could not read local audio port.")?
            .port();
        let path = format!("/{}", Uuid::new_v4());
        let (stop, mut closed) = watch::channel(());
        let router =
            Router::new()
                .route(&path, get(relay))
                .with_state((client, url, closed.clone()));
        self.0.lock().unwrap().replace(stop);
        tauri::async_runtime::spawn(async move {
            let _ = axum::serve(listener, router)
                .with_graceful_shutdown(async move {
                    let _ = closed.changed().await;
                })
                .await;
        });
        Ok(format!("http://127.0.0.1:{port}{path}"))
    }
}

async fn relay(
    State((client, url, mut closed)): State<(Client, Url, watch::Receiver<()>)>,
    request: Request,
) -> Response {
    let origin = request.headers().get(header::ORIGIN).cloned();
    if origin.as_ref().is_some_and(|o| {
        !(o == "tauri://localhost"
            || o == "http://tauri.localhost"
            || o == "https://tauri.localhost"
            || (cfg!(debug_assertions) && o == "http://localhost:1420"))
    }) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let mut upstream = client.request(request.method().clone(), url);
    if let Some(range) = request.headers().get(header::RANGE) {
        upstream = upstream.header(header::RANGE, range);
    }
    let received = tokio::select! { _ = closed.changed() => return StatusCode::GONE.into_response(), result = upstream.send() => result };
    let Ok(received) = received else {
        return StatusCode::BAD_GATEWAY.into_response();
    };
    let status = received.status();
    if !(status.is_success() || status == StatusCode::RANGE_NOT_SATISFIABLE) {
        return StatusCode::BAD_GATEWAY.into_response();
    }
    let mime = received
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream");
    if status.is_success()
        && !(mime.starts_with("audio/")
            || mime.starts_with("application/octet-stream")
            || mime.starts_with("application/ogg"))
    {
        return StatusCode::UNSUPPORTED_MEDIA_TYPE.into_response();
    }
    let mut response = Response::builder()
        .status(status)
        .header(header::CACHE_CONTROL, "no-store")
        .header("x-content-type-options", "nosniff");
    for name in [
        header::CONTENT_TYPE,
        header::CONTENT_LENGTH,
        header::CONTENT_RANGE,
        header::ACCEPT_RANGES,
    ] {
        if let Some(v) = received.headers().get(&name) {
            response = response.header(name, v);
        }
    }
    if let Some(origin) = origin {
        response = response.header(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
    }
    let stream = try_unfold(
        (received, closed),
        |(mut upstream, mut closed)| async move {
            let chunk =
                tokio::select! { _ = closed.changed() => None, next = upstream.chunk() => next? };
            Ok::<_, reqwest::Error>(chunk.map(|chunk| (chunk, (upstream, closed))))
        },
    );
    response.body(Body::from_stream(stream)).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn relays_ranges_without_disclosing_credentials_and_revokes_old_urls() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let upstream = Url::parse(&format!(
            "http://{}/song?apiKey=fixture",
            listener.local_addr().unwrap()
        ))
        .unwrap();
        let route = Router::new().route(
            "/song",
            get(|req: Request| async move {
                assert_eq!(req.uri().query(), Some("apiKey=fixture"));
                assert_eq!(req.headers()[header::RANGE], "bytes=2-4");
                (
                    StatusCode::PARTIAL_CONTENT,
                    [
                        (header::CONTENT_TYPE, "audio/flac"),
                        (header::CONTENT_RANGE, "bytes 2-4/8"),
                    ],
                    "abc",
                )
            }),
        );
        let worker = tokio::spawn(async move {
            axum::serve(listener, route).await.unwrap();
        });
        let session = StreamSession::default();
        let url = session.open(upstream.clone()).await.unwrap();
        assert!(!url.contains("fixture"));
        let client = Client::new();
        let forbidden = client
            .get(&url)
            .header(header::ORIGIN, "https://example.org")
            .send()
            .await
            .unwrap();
        assert_eq!(forbidden.status(), StatusCode::FORBIDDEN);
        let partial = client
            .get(&url)
            .header(header::RANGE, "bytes=2-4")
            .send()
            .await
            .unwrap();
        assert_eq!(partial.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(partial.headers()[header::CONTENT_RANGE], "bytes 2-4/8");
        assert_eq!(partial.text().await.unwrap(), "abc");
        session.open(upstream).await.unwrap();
        if let Ok(old) = client.get(url).send().await {
            assert!(!old.status().is_success());
        }
        worker.abort();
    }
}
