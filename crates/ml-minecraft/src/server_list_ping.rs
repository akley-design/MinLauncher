//! The Server List Ping of Minecraft.
//!
//! The screen of the servers wants a real answer, not a guess: the ping
//! is the latency of the connection, the players are the players the
//! server reports, and the icon is the icon the server sends. The
//! protocol is the one the game itself uses when it fills its list:
//!
//! ```text
//!   handshake (id 0x00, protocol, host, port, next state 1)
//!   status request (id 0x00)
//!   status response (id 0x00, JSON)
//! ```
//!
//! Everything the server sends is untrusted input: the packet size is
//! bounded, the JSON is parsed into a closed shape, the description is
//! flattened to text, and the favicon is accepted only as a PNG data
//! URI of a sane size.

use std::fmt;
use std::time::Duration;
use std::time::Instant;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::time::timeout;

use ml_core::{Error, Result};

/// The port the game uses when the address names none.
pub const DEFAULT_PORT: u16 = 25565;

/// How long the connection may take.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(3);

/// How long the server may take to answer once it is connected.
const READ_TIMEOUT: Duration = Duration::from_secs(4);

/// The largest status packet the launcher accepts.
const MAX_PACKET_BYTES: usize = 1 << 20;

/// The largest icon the launcher accepts.
const MAX_FAVICON_BYTES: usize = 100 * 1024;

/// The length the description is cut to.
const MAX_DESCRIPTION_CHARS: usize = 512;

/// The version the launcher claims in the handshake.
///
/// The status request does not depend on it, and `-1` says "ask me
/// nothing": a server that does protocol checks answers to it as well.
const PROTOCOL_VERSION: i32 = -1;

/// A server address: a host and a port.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct ServerAddress {
    /// The host: a name or an IP address, without brackets.
    pub host: String,
    /// The port.
    pub port: u16,
}

impl ServerAddress {
    /// Parse `host`, `host:port`, `[ipv6]` or `[ipv6]:port`.
    ///
    /// # Errors
    /// Fails when the address is empty, when the port is not a number in
    /// `1..=65535`, or when the host carries characters a host cannot
    /// carry.
    pub fn parse(raw: &str) -> Result<Self> {
        let raw = raw.trim();
        if raw.is_empty() {
            return Err(Error::InvalidInput("the server address is empty".into()));
        }
        if raw.len() > 260 {
            return Err(Error::InvalidInput("the server address is too long".into()));
        }

        let (host, port) = if let Some(rest) = raw.strip_prefix('[') {
            let (inside, after) = rest.split_once(']').ok_or_else(|| {
                Error::InvalidInput("the ipv6 address has no closing bracket".into())
            })?;
            let port = if after.is_empty() {
                DEFAULT_PORT
            } else {
                let digits = after.strip_prefix(':').ok_or_else(|| {
                    Error::InvalidInput("the server address has an unexpected tail".into())
                })?;
                parse_port(digits)?
            };
            (inside.to_owned(), port)
        } else if raw.matches(':').count() == 1 {
            let (host, digits) = raw
                .split_once(':')
                .ok_or_else(|| Error::InvalidInput("the server address is malformed".into()))?;
            (host.to_owned(), parse_port(digits)?)
        } else {
            // No colon at all, or a bare IPv6 address that has more.
            (raw.to_owned(), DEFAULT_PORT)
        };

        validate_host(&host)?;
        Ok(Self { host, port })
    }

    /// The canonical `host:port` form, with the brackets IPv6 needs.
    #[must_use]
    pub fn canonical(&self) -> String {
        if self.host.contains(':') {
            format!("[{}]:{}", self.host, self.port)
        } else {
            format!("{}:{}", self.host, self.port)
        }
    }
}

impl fmt::Display for ServerAddress {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.canonical())
    }
}

/// What a server answered.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ServerStatus {
    /// The host that was asked.
    pub host: String,
    /// The port that was asked.
    pub port: u16,
    /// Round trip of the connection and the answer, in milliseconds.
    pub latency_ms: u64,
    /// The version of the game the server runs.
    pub version_name: String,
    /// The protocol number the server speaks.
    pub protocol: i32,
    /// Players online.
    pub players_online: u32,
    /// The player limit.
    pub players_max: u32,
    /// The description, flattened to text; `§` codes are kept.
    pub description: String,
    /// The icon as a PNG data URI, when the server sends one.
    pub favicon: Option<String>,
}

/// Ping a server.
///
/// # Errors
/// Fails when the name cannot be resolved, the connection is refused,
/// the server does not answer in time, or the answer is not a status
/// packet.
pub async fn ping(address: &ServerAddress) -> Result<ServerStatus> {
    let started = Instant::now();

    let mut stream = timeout(
        CONNECT_TIMEOUT,
        TcpStream::connect((address.host.as_str(), address.port)),
    )
    .await
    .map_err(|_| timed_out(address))?
    .map_err(|error| Error::network(address.canonical(), error))?;
    // A ping that sits in a buffer is not the ping of the player.
    let _ = stream.set_nodelay(true);

    let request = status_request(address);
    let raw = timeout(READ_TIMEOUT, async {
        stream.write_all(&request).await?;
        read_status(&mut stream).await
    })
    .await
    .map_err(|_| timed_out(address))?
    .map_err(|error| Error::network(address.canonical(), error))?;

    let latency_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
    Ok(raw.into_status(address, latency_ms))
}

/// A fake error for a timeout, with the address that did not answer.
fn timed_out(address: &ServerAddress) -> Error {
    Error::network(
        address.canonical(),
        std::io::Error::new(std::io::ErrorKind::TimedOut, "the server did not answer"),
    )
}

fn parse_port(digits: &str) -> Result<u16> {
    let port: u16 = digits
        .parse()
        .map_err(|_| Error::InvalidInput(format!("`{digits}` is not a port")))?;
    if port == 0 {
        return Err(Error::InvalidInput("the port cannot be zero".into()));
    }
    Ok(port)
}

fn validate_host(host: &str) -> Result<()> {
    if host.is_empty() {
        return Err(Error::InvalidInput("the server host is empty".into()));
    }
    if host.len() > 253 {
        return Err(Error::InvalidInput("the server host is too long".into()));
    }
    if host.chars().any(|value| {
        value.is_control() || value.is_whitespace() || matches!(value, '/' | '\\' | '@')
    }) {
        return Err(Error::InvalidInput(
            "the server host carries a character a host cannot carry".into(),
        ));
    }
    Ok(())
}

/// The two packets the status request consists of.
fn status_request(address: &ServerAddress) -> Vec<u8> {
    let mut handshake = Vec::new();
    write_varint(&mut handshake, 0);
    write_varint(&mut handshake, PROTOCOL_VERSION);
    write_string(&mut handshake, &address.host);
    handshake.extend_from_slice(&address.port.to_be_bytes());
    write_varint(&mut handshake, 1);

    let mut request = Vec::new();
    write_varint(&mut request, 0);

    let mut out = frame(&handshake);
    out.extend_from_slice(&frame(&request));
    out
}

fn frame(payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(payload.len() + 5);
    write_varint(&mut out, i32::try_from(payload.len()).unwrap_or(i32::MAX));
    out.extend_from_slice(payload);
    out
}

/// A UTF-8 string of the protocol: its length, then its bytes.
fn write_string(out: &mut Vec<u8>, value: &str) {
    write_varint(out, i32::try_from(value.len()).unwrap_or(i32::MAX));
    out.extend_from_slice(value.as_bytes());
}

/// The variable length integer of the protocol.
fn write_varint(out: &mut Vec<u8>, value: i32) {
    let mut rest = value.cast_unsigned();
    loop {
        let mut byte = (rest & 0x7f) as u8;
        rest >>= 7;
        if rest != 0 {
            byte |= 0x80;
        }
        out.push(byte);
        if rest == 0 {
            break;
        }
    }
}

async fn read_status(stream: &mut TcpStream) -> std::io::Result<RawStatus> {
    let length = read_varint(stream).await?;
    let length = usize::try_from(length)
        .ok()
        .filter(|length| (1..=MAX_PACKET_BYTES).contains(length))
        .ok_or_else(|| invalid_data("the status packet has an impossible length"))?;

    let mut payload = vec![0; length];
    stream.read_exact(&mut payload).await?;
    parse_status_packet(&payload)
}

/// Read a status packet that is already in memory.
fn parse_status_packet(payload: &[u8]) -> std::io::Result<RawStatus> {
    let mut cursor = 0;
    let packet_id = read_varint_from(payload, &mut cursor)?;
    if packet_id != 0 {
        return Err(invalid_data("the packet is not a status response"));
    }
    let json = read_string_from(payload, &mut cursor)?;
    serde_json::from_str(&json)
        .map_err(|error| invalid_data(&format!("the status json is malformed: {error}")))
}

async fn read_varint<R>(reader: &mut R) -> std::io::Result<i32>
where
    R: AsyncReadExt + Unpin,
{
    let mut result: u32 = 0;
    for shift in (0..35).step_by(7) {
        let byte = reader.read_u8().await?;
        result |= u32::from(byte & 0x7f) << shift;
        if byte & 0x80 == 0 {
            return Ok(result.cast_signed());
        }
    }
    Err(invalid_data("the varint is longer than five bytes"))
}

fn read_varint_from(bytes: &[u8], cursor: &mut usize) -> std::io::Result<i32> {
    let mut result: u32 = 0;
    for shift in (0..35).step_by(7) {
        let byte = *bytes
            .get(*cursor)
            .ok_or_else(|| invalid_data("the packet ended inside a varint"))?;
        *cursor += 1;
        result |= u32::from(byte & 0x7f) << shift;
        if byte & 0x80 == 0 {
            return Ok(result.cast_signed());
        }
    }
    Err(invalid_data("the varint is longer than five bytes"))
}

fn read_string_from(bytes: &[u8], cursor: &mut usize) -> std::io::Result<String> {
    let length = read_varint_from(bytes, cursor)?;
    let length = usize::try_from(length)
        .ok()
        .filter(|length| *length <= MAX_PACKET_BYTES)
        .ok_or_else(|| invalid_data("the string has an impossible length"))?;
    let end = cursor
        .checked_add(length)
        .filter(|end| *end <= bytes.len())
        .ok_or_else(|| invalid_data("the packet ended inside a string"))?;
    let text = std::str::from_utf8(&bytes[*cursor..end])
        .map_err(|_| invalid_data("the string is not utf-8"))?
        .to_owned();
    *cursor = end;
    Ok(text)
}

fn invalid_data(message: &str) -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::InvalidData, message)
}

/// The JSON the server answers with, in the shape the launcher uses.
#[derive(Debug, Default, Deserialize)]
struct RawStatus {
    #[serde(default)]
    version: Option<RawVersion>,
    #[serde(default)]
    players: Option<RawPlayers>,
    #[serde(default)]
    description: Option<Value>,
    #[serde(default)]
    favicon: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
struct RawVersion {
    #[serde(default)]
    name: String,
    #[serde(default)]
    protocol: i32,
}

#[derive(Debug, Default, Deserialize)]
struct RawPlayers {
    #[serde(default)]
    online: u32,
    #[serde(default)]
    max: u32,
}

impl RawStatus {
    fn into_status(self, address: &ServerAddress, latency_ms: u64) -> ServerStatus {
        let version = self.version.unwrap_or_default();
        let players = self.players.unwrap_or_default();
        let mut description = self
            .description
            .as_ref()
            .map(flatten_chat)
            .unwrap_or_default();
        // A description is untrusted text: cutting it by chars cannot
        // split a character in half the way `truncate` on bytes can.
        description = description.chars().take(MAX_DESCRIPTION_CHARS).collect();

        ServerStatus {
            host: address.host.clone(),
            port: address.port,
            latency_ms,
            version_name: version.name,
            protocol: version.protocol,
            players_online: players.online,
            players_max: players.max,
            description,
            favicon: self.favicon.as_deref().and_then(sanitize_favicon),
        }
    }
}

/// Flatten a chat component to text, keeping the `§` codes.
fn flatten_chat(value: &Value) -> String {
    let mut out = String::new();
    flatten_into(value, &mut out);
    out
}

fn flatten_into(value: &Value, out: &mut String) {
    match value {
        Value::String(text) => out.push_str(text),
        Value::Array(items) => {
            for item in items {
                flatten_into(item, out);
            }
        }
        Value::Object(map) => {
            if let Some(Value::String(text)) = map.get("text") {
                out.push_str(text);
            } else if let Some(Value::String(key)) = map.get("translate") {
                out.push_str(key);
            }
            if let Some(extra) = map.get("extra") {
                flatten_into(extra, out);
            }
        }
        _ => {}
    }
}

/// Accept only a PNG data URI of a sane size.
fn sanitize_favicon(raw: &str) -> Option<String> {
    let raw = raw.trim();
    if raw.len() > MAX_FAVICON_BYTES {
        return None;
    }
    if !raw.starts_with("data:image/png;base64,") {
        return None;
    }
    Some(raw.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_address_without_a_port_gets_the_default_one() {
        let address = ServerAddress::parse("play.example.com").unwrap();
        assert_eq!(address.host, "play.example.com");
        assert_eq!(address.port, DEFAULT_PORT);
        assert_eq!(address.canonical(), "play.example.com:25565");
    }

    #[test]
    fn an_address_with_a_port_keeps_it() {
        let address = ServerAddress::parse("127.0.0.1:25566").unwrap();
        assert_eq!(address.port, 25566);
    }

    #[test]
    fn an_ipv6_address_needs_brackets_only_for_its_port() {
        let bare = ServerAddress::parse("2001:db8::1").unwrap();
        assert_eq!(bare.port, DEFAULT_PORT);
        assert_eq!(bare.canonical(), "[2001:db8::1]:25565");

        let with_port = ServerAddress::parse("[::1]:25567").unwrap();
        assert_eq!(with_port.host, "::1");
        assert_eq!(with_port.port, 25567);
        assert_eq!(with_port.canonical(), "[::1]:25567");
    }

    #[test]
    fn a_broken_address_is_refused() {
        for raw in [
            "",
            "  ",
            "host:0",
            "host:70000",
            "host:abc",
            "has space",
            "[::1",
        ] {
            assert!(ServerAddress::parse(raw).is_err(), "{raw}");
        }
    }

    #[test]
    fn the_varint_is_the_one_of_the_protocol() {
        let cases: [(i32, &[u8]); 4] = [
            (0, &[0x00]),
            (127, &[0x7f]),
            (128, &[0x80, 0x01]),
            (25565, &[0xdd, 0xc7, 0x01]),
        ];
        for (value, expected) in cases {
            let mut out = Vec::new();
            write_varint(&mut out, value);
            assert_eq!(out, expected, "{value}");

            let mut cursor = 0;
            assert_eq!(read_varint_from(&out, &mut cursor).unwrap(), value);
            assert_eq!(cursor, out.len());
        }

        let mut negative = Vec::new();
        write_varint(&mut negative, -1);
        assert_eq!(negative, [0xff, 0xff, 0xff, 0xff, 0x0f]);
        let mut cursor = 0;
        assert_eq!(read_varint_from(&negative, &mut cursor).unwrap(), -1);
    }

    #[test]
    fn a_description_is_flattened_with_its_codes() {
        let value: Value = serde_json::json!({
            "text": "§aHello",
            "extra": [{"text": "\nworld"}, "!", {"translate": "key"}]
        });
        assert_eq!(flatten_chat(&value), "§aHello\nworld!key");
    }

    #[test]
    fn a_status_packet_is_read_whole() {
        let json = r#"{"version":{"name":"1.21.4","protocol":769},"players":{"online":3,"max":20},"description":"Hello","favicon":"data:image/png;base64,AAAA"}"#;
        let mut payload = Vec::new();
        write_varint(&mut payload, 0);
        write_string(&mut payload, json);

        let raw = parse_status_packet(&payload).unwrap();
        let address = ServerAddress::parse("example.com").unwrap();
        let status = raw.into_status(&address, 12);
        assert_eq!(status.version_name, "1.21.4");
        assert_eq!(status.protocol, 769);
        assert_eq!(status.players_online, 3);
        assert_eq!(status.players_max, 20);
        assert_eq!(status.description, "Hello");
        assert_eq!(status.latency_ms, 12);
        assert!(status.favicon.is_some());
    }

    #[test]
    fn a_packet_without_a_status_id_is_refused() {
        let mut payload = Vec::new();
        write_varint(&mut payload, 1);
        write_string(&mut payload, "{}");
        assert!(parse_status_packet(&payload).is_err());
    }

    #[test]
    fn a_favicon_that_is_not_a_png_is_dropped() {
        assert!(sanitize_favicon("https://example.com/icon.png").is_none());
        assert!(sanitize_favicon("data:image/jpeg;base64,AAAA").is_none());
        assert!(sanitize_favicon("data:image/png;base64,AAAA").is_some());
        assert!(
            sanitize_favicon(&format!(
                "data:image/png;base64,{}",
                "A".repeat(MAX_FAVICON_BYTES)
            ))
            .is_none()
        );
    }

    #[tokio::test]
    async fn a_server_answers_with_its_status() {
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let json = r#"{"version":{"name":"26.3","protocol":900},"players":{"online":1,"max":8},"description":{"text":"§bПинг"}}"#;

        let mut payload = Vec::new();
        write_varint(&mut payload, 0);
        write_string(&mut payload, json);
        let response = frame(&payload);

        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            // Read the handshake first: a server that answers and drops
            // the socket while the client is still writing makes Windows
            // reset the connection.
            let mut request = [0u8; 1024];
            let _ = socket.read(&mut request).await;
            socket.write_all(&response).await.unwrap();
            socket.flush().await.unwrap();
            tokio::time::sleep(Duration::from_millis(50)).await;
        });

        let address = ServerAddress::parse(&format!("127.0.0.1:{port}")).unwrap();
        let status = ping(&address).await.unwrap();
        assert_eq!(status.version_name, "26.3");
        assert_eq!(status.players_online, 1);
        assert_eq!(status.description, "§bПинг");
    }
}
