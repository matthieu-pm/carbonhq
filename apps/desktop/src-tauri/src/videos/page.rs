//! What Carbon adds to the Studio page, and the one route that serves it.
//!
//! The webview reaches the Studio through a custom scheme, and Tauri hands a
//! scheme's answer over whole, so an `EventSource` stream never arrives: the
//! Studio would never hear of an edit made outside it. The script below
//! replaces `EventSource` with long polls of `/__carbon/events`, which this
//! module answers from a stream it holds open to the video's daemon. The
//! Studio's own listeners (file changes, render progress) run unchanged.
//!
//! The same script turns on OpenMotion's "Main track magnet" the first time a
//! video's Studio opens, so trimming a clip's start closes the gap it leaves.

use std::{
    collections::HashMap,
    sync::{Arc, LazyLock, Mutex},
    time::{Duration, Instant},
};

use http_body_util::{BodyExt, Empty};
use hyper::{
    body::Bytes,
    header::{HeaderValue, ACCEPT, CACHE_CONTROL, CONTENT_TYPE, HOST},
    Request, Response, StatusCode,
};
use hyper_util::rt::TokioIo;
use serde::Serialize;
use tokio::{net::TcpStream, sync::Notify, task::JoinHandle};

use super::studio::{plain, Body};

pub(crate) const EVENTS: &str = "/__carbon/events";

/// Runs before any of the Studio's own scripts. Same-origin streams only; any
/// other `EventSource` is left to the browser.
const SCRIPT: &str = r#"<script>/* Carbon: see videos/page.rs */(() => {
  try {
    const key = 'hf-studio-ui-preferences';
    if (localStorage.getItem(key) === null) localStorage.setItem(key, JSON.stringify({ rippleEditEnabled: true }));
  } catch {}
  const Native = window.EventSource;
  class CarbonEventSource extends EventTarget {
    constructor(url, init) {
      const target = new URL(url, location.href);
      if (target.origin !== location.origin) return new Native(url, init);
      super();
      this.url = target.href;
      this.withCredentials = false;
      this.readyState = 0;
      this.onopen = this.onmessage = this.onerror = null;
      this._stream = target.pathname + target.search;
      this._fresh();
      this._loop();
    }
    _fresh() { this._client = crypto.randomUUID(); this._cursor = 0; }
    _fire(type, event) {
      this.dispatchEvent(event);
      const handler = this['on' + type];
      if (typeof handler === 'function') handler.call(this, event);
    }
    async _loop() {
      while (this.readyState !== 2) {
        try {
          const query = new URLSearchParams({ stream: this._stream, client: this._client, cursor: String(this._cursor) });
          const answer = await fetch('/__carbon/events?' + query, { cache: 'no-store' });
          if (!answer.ok) throw new Error(String(answer.status));
          const body = await answer.json();
          if (this.readyState === 2) return;
          if (this.readyState === 0) { this.readyState = 1; this._fire('open', new Event('open')); }
          for (const item of body.events) {
            this._cursor = item.seq;
            const type = item.event || 'message';
            this._fire(type, new MessageEvent(type, { data: item.data, lastEventId: item.id || '', origin: location.origin }));
          }
          if (body.ended) throw new Error('ended');
        } catch {
          if (this.readyState === 2) return;
          this.readyState = 0;
          this._fire('error', new Event('error'));
          this._fresh();
          await new Promise((resolve) => setTimeout(resolve, 2000));
        }
      }
    }
    close() {
      if (this.readyState === 2) return;
      this.readyState = 2;
      fetch('/__carbon/events?' + new URLSearchParams({ client: this._client, close: '1' }), { method: 'POST' }).catch(() => {});
    }
  }
  CarbonEventSource.CONNECTING = 0; CarbonEventSource.OPEN = 1; CarbonEventSource.CLOSED = 2;
  window.EventSource = CarbonEventSource;
})();</script>"#;

/// The Studio's index page with Carbon's script first in `<head>`.
pub(crate) fn inject(html: &str) -> String {
    let at = html.find("<head>").map(|i| i + "<head>".len()).unwrap_or(0);
    format!("{}{SCRIPT}{}", &html[..at], &html[at..])
}

#[derive(Debug, Clone, Serialize, PartialEq)]
struct Event {
    seq: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    event: Option<String>,
    data: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<String>,
}

#[derive(Default)]
struct Buffer {
    events: Vec<Event>,
    next: u64,
    ended: bool,
}

/// One page stream: the connection to the daemon and what arrived on it that
/// the page has not yet acknowledged.
struct Relay {
    buffer: Arc<Mutex<Buffer>>,
    wake: Arc<Notify>,
    touched: Instant,
    task: JoinHandle<()>,
}

impl Drop for Relay {
    fn drop(&mut self) {
        self.task.abort();
    }
}

static RELAYS: LazyLock<Mutex<HashMap<String, Relay>>> = LazyLock::new(Default::default);
/// A poll waits this long for something to say; well under any client timeout.
const HOLD: Duration = Duration::from_secs(25);
/// A stream no page has polled for this long is dropped, connection and all.
const FORGOTTEN: Duration = Duration::from_secs(90);

/// Answers `GET|POST /__carbon/events?stream=…&client=…&cursor=…` for one
/// video's daemon on `port`. A `cursor` acknowledges every event up to it.
pub(crate) async fn poll(video: &str, port: u16, query: &str) -> Response<Body> {
    let mut stream = String::new();
    let mut client = String::new();
    let mut cursor = 0u64;
    let mut close = false;
    for (key, value) in form_urlencoded::parse(query.as_bytes()) {
        match &*key {
            "stream" => stream = value.into_owned(),
            "client" => client = value.into_owned(),
            "cursor" => cursor = value.parse().unwrap_or(0),
            "close" => close = true,
            _ => {}
        }
    }
    if uuid::Uuid::parse_str(&client).is_err() {
        return plain(StatusCode::BAD_REQUEST, "");
    }
    let key = format!("{video}\n{client}");
    let path = super::studio::canonical_stream(&stream);
    // Scoped, not dropped: the guard must be gone before the wait below.
    let (buffer, wake) = {
        let mut relays = RELAYS.lock().unwrap();
        relays.retain(|_, relay| relay.touched.elapsed() < FORGOTTEN);
        if close {
            relays.remove(&key);
            return plain(StatusCode::NO_CONTENT, "");
        }
        let Some(path) = path.filter(|p| p.starts_with("/api/") || p.starts_with("/motion-api/")) else {
            return plain(StatusCode::FORBIDDEN, "");
        };
        if !super::studio::allowed(&path) {
            return plain(StatusCode::FORBIDDEN, "");
        }
        let relay = relays.entry(key).or_insert_with(|| open(port, stream));
        relay.touched = Instant::now();
        (relay.buffer.clone(), relay.wake.clone())
    };

    let deadline = tokio::time::Instant::now() + HOLD;
    loop {
        {
            let mut held = buffer.lock().unwrap();
            held.events.retain(|e| e.seq > cursor);
            if !held.events.is_empty() || held.ended {
                return json(&held.events, held.ended);
            }
        }
        // `notify_one` keeps a permit when nobody waits, so an event landing
        // between the check above and this wait still wakes it.
        if tokio::time::timeout_at(deadline, wake.notified()).await.is_err() {
            return json(&[], false);
        }
    }
}

fn json(events: &[Event], ended: bool) -> Response<Body> {
    let body = serde_json::json!({ "events": events, "ended": ended }).to_string();
    let mut res = plain(StatusCode::OK, &body);
    res.headers_mut().insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    res.headers_mut().insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    res
}

fn open(port: u16, stream: String) -> Relay {
    let buffer = Arc::new(Mutex::new(Buffer::default()));
    let wake = Arc::new(Notify::new());
    let task = tokio::spawn(follow(port, stream, buffer.clone(), wake.clone()));
    Relay { buffer, wake, touched: Instant::now(), task }
}

/// Reads the daemon's stream into `buffer` until it ends or the relay is dropped.
async fn follow(port: u16, stream: String, buffer: Arc<Mutex<Buffer>>, wake: Arc<Notify>) {
    let _ = read_stream(port, &stream, &buffer, &wake).await;
    buffer.lock().unwrap().ended = true;
    wake.notify_one();
}

async fn read_stream(port: u16, stream: &str, buffer: &Mutex<Buffer>, wake: &Notify) -> Option<()> {
    let upstream = TcpStream::connect(("127.0.0.1", port)).await.ok()?;
    let (mut sender, conn) = hyper::client::conn::http1::handshake(TokioIo::new(upstream)).await.ok()?;
    tokio::spawn(conn);
    let req = Request::get(stream)
        .header(HOST, format!("127.0.0.1:{port}"))
        .header(ACCEPT, "text/event-stream")
        .body(Empty::<Bytes>::new())
        .ok()?;
    let res = sender.send_request(req).await.ok()?;
    if !res.status().is_success() {
        return None;
    }
    let mut body = res.into_body();
    let mut parser = Parser::default();
    while let Some(frame) = body.frame().await {
        let Ok(data) = frame.ok()?.into_data() else { continue };
        let parsed = parser.feed(&String::from_utf8_lossy(&data));
        if parsed.is_empty() {
            continue;
        }
        let mut held = buffer.lock().unwrap();
        for (event, data, id) in parsed {
            held.next += 1;
            let seq = held.next;
            held.events.push(Event { seq, event, data, id });
        }
        drop(held);
        wake.notify_one();
    }
    Some(())
}

/// The server-sent-events wire format, fed in whatever pieces the socket gives.
#[derive(Default)]
struct Parser {
    pending: String,
}

impl Parser {
    /// Every complete event in what has arrived so far, as `(event, data, id)`.
    fn feed(&mut self, chunk: &str) -> Vec<(Option<String>, String, Option<String>)> {
        self.pending.push_str(&chunk.replace("\r\n", "\n").replace('\r', "\n"));
        let mut out = Vec::new();
        while let Some(end) = self.pending.find("\n\n") {
            let block: String = self.pending.drain(..end + 2).collect();
            let (mut event, mut data, mut id) = (None, Vec::new(), None);
            for line in block.lines() {
                if line.is_empty() || line.starts_with(':') {
                    continue;
                }
                let (field, value) = line.split_once(':').map_or((line, ""), |(f, v)| (f, v.strip_prefix(' ').unwrap_or(v)));
                match field {
                    "event" => event = Some(value.to_string()),
                    "data" => data.push(value.to_string()),
                    "id" => id = Some(value.to_string()),
                    _ => {}
                }
            }
            if !data.is_empty() {
                out.push((event, data.join("\n"), id));
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_script_runs_before_the_studios_own() {
        let page = inject("<!doctype html><html><head><script type=module src=/editor-assets/a.js></script></head>");
        let script = page.find("CarbonEventSource").unwrap();
        assert!(script < page.find("/editor-assets/a.js").unwrap());
        assert!(page.starts_with("<!doctype html><html><head><script>"));
    }

    #[test]
    fn events_come_whole_whatever_the_socket_splits() {
        let mut parser = Parser::default();
        assert!(parser.feed("event: file-change\ndata: {\"path\":").is_empty());
        let got = parser.feed("\"index.html\"}\nid: 7\n\n: ping\n\ndata: a\r\ndata: b\r\n\r\n");
        assert_eq!(
            got,
            vec![
                (Some("file-change".into()), "{\"path\":\"index.html\"}".into(), Some("7".into())),
                (None, "a\nb".into(), None),
            ]
        );
    }

    #[tokio::test]
    async fn a_poll_returns_what_the_daemon_said_and_forgets_what_was_acknowledged() {
        // A daemon that says two things and hangs up.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut head = [0u8; 1024];
            let _ = socket.read(&mut head).await;
            let body = "event: file-change\ndata: one\n\nevent: file-change\ndata: two\n\n";
            let reply = format!("HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncontent-length: {}\r\n\r\n{body}", body.len());
            socket.write_all(reply.as_bytes()).await.unwrap();
        });
        let client = uuid::Uuid::new_v4().to_string();
        let ask = |cursor: u64| format!("stream=%2Fapi%2Fevents&client={client}&cursor={cursor}");
        let read = |res: Response<Body>| async move {
            let bytes = res.into_body().collect().await.unwrap().to_bytes();
            serde_json::from_slice::<serde_json::Value>(&bytes).unwrap()
        };
        let first = read(poll("video", port, &ask(0)).await).await;
        let datas: Vec<_> = first["events"].as_array().unwrap().iter().map(|e| e["data"].as_str().unwrap().to_string()).collect();
        assert!(datas.first().is_some_and(|d| d == "one"), "{first}");
        let last = first["events"].as_array().unwrap().last().unwrap()["seq"].as_u64().unwrap();
        let rest = read(poll("video", port, &ask(last)).await).await;
        assert!(rest["events"].as_array().unwrap().iter().all(|e| e["seq"].as_u64().unwrap() > last));
        assert_eq!(rest["ended"], true);
        assert_eq!(poll("video", port, "stream=%2Fetc&client=x").await.status(), StatusCode::BAD_REQUEST);
    }
}
