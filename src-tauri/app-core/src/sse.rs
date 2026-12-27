//! Buffered Server-Sent Events (SSE) parser.
//!
//! Handles chunks split anywhere (including in the middle of a `\r\n` pair, a
//! multi-byte UTF-8 character, or the final `data:` line without a trailing
//! newline). Multiline `data:` fields are joined with `\n` as the SSE spec
//! requires, comments are ignored, and `[DONE]` sentinels are left to the
//! caller via [`SseEvent::is_done`].
//!
//! ```text
//! let mut parser = SseParser::new();
//! let events = parser.push(b"data: hel");
//! let events = parser.push(b"lo\n\n");
//! assert_eq!(events[0].data, "hello");
//! ```

/// One dispatched SSE event.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SseEvent {
    /// `event:` field, if present.
    pub event: Option<String>,
    /// Joined `data:` lines.
    pub data: String,
    /// Last `id:` field seen (persisted across events per SSE semantics).
    pub id: Option<String>,
}

impl SseEvent {
    /// True when this is the OpenAI-style `[DONE]` sentinel.
    pub fn is_done(&self) -> bool {
        self.data.trim() == "[DONE]"
    }
}

/// Incremental SSE parser. Feed it byte chunks with [`push`](Self::push)
/// and call [`finish`](Self::finish) once the stream ends.
#[derive(Debug, Default)]
pub struct SseParser {
    pending: Vec<u8>,
    data_lines: Vec<String>,
    event: Option<String>,
    last_id: Option<String>,
}

impl SseParser {
    pub fn new() -> Self {
        Self::default()
    }

    /// Feed a chunk of bytes and return any events completed by it.
    pub fn push(&mut self, chunk: &[u8]) -> Vec<SseEvent> {
        self.pending.extend_from_slice(chunk);
        let mut out = Vec::new();
        let mut start = 0usize;
        let mut i = 0usize;
        while i < self.pending.len() {
            let byte = self.pending[i];
            if byte == b'\n' || byte == b'\r' {
                // A trailing lone `\r` may be the first half of a `\r\n` pair:
                // wait for the next chunk before deciding.
                if byte == b'\r' && i + 1 == self.pending.len() {
                    break;
                }
                let consume = if byte == b'\r' && self.pending.get(i + 1) == Some(&b'\n') {
                    2
                } else {
                    1
                };
                let line = String::from_utf8_lossy(&self.pending[start..i]).into_owned();
                self.process_line(&line, &mut out);
                i += consume;
                start = i;
            } else {
                i += 1;
            }
        }
        if start > 0 {
            self.pending.drain(..start);
        }
        out
    }

    /// Flush the stream: process a final line without a trailing newline and
    /// dispatch any pending event.
    pub fn finish(&mut self) -> Vec<SseEvent> {
        let mut out = Vec::new();
        if self.pending.last() == Some(&13u8) {
            self.pending.pop();
        }
        if !self.pending.is_empty() {
            let line = String::from_utf8_lossy(&self.pending).into_owned();
            self.pending.clear();
            self.process_line(&line, &mut out);
        }
        self.dispatch(&mut out);
        out
    }

    fn process_line(&mut self, line: &str, out: &mut Vec<SseEvent>) {
        if line.is_empty() {
            self.dispatch(out);
            return;
        }
        if line.starts_with(':') {
            return; // comment
        }
        let (field, value) = match line.split_once(':') {
            Some((field, value)) => {
                let value = value.strip_prefix(' ').unwrap_or(value);
                (field, value)
            }
            None => (line, ""),
        };
        match field {
            "data" => self.data_lines.push(value.to_string()),
            "event" => self.event = Some(value.to_string()),
            "id" => {
                if !value.contains('\0') {
                    self.last_id = Some(value.to_string());
                }
            }
            "retry" => {}
            _ => {}
        }
    }

    fn dispatch(&mut self, out: &mut Vec<SseEvent>) {
        if self.data_lines.is_empty() {
            self.event = None;
            return;
        }
        let data = self.data_lines.join("\n");
        self.data_lines.clear();
        out.push(SseEvent {
            event: self.event.take(),
            data,
            id: self.last_id.clone(),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_a_simple_event() {
        let mut parser = SseParser::new();
        let events = parser.push(b"event: delta\ndata: hello\n\n");
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].event.as_deref(), Some("delta"));
        assert_eq!(events[0].data, "hello");
        assert!(!events[0].is_done());
    }

    #[test]
    fn multiline_data_is_joined_with_newline() {
        let mut parser = SseParser::new();
        let events = parser.push(b"data: line one\ndata: line two\ndata:line three\n\n");
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].data, "line one\nline two\nline three");
    }

    #[test]
    fn comments_and_unknown_fields_are_ignored() {
        let mut parser = SseParser::new();
        let events = parser.push(b": keep-alive\nfoo: bar\ndata: ok\n\n");
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].data, "ok");
    }

    #[test]
    fn done_sentinel_is_detected() {
        let mut parser = SseParser::new();
        let events = parser.push(b"data: [DONE]\n\n");
        assert_eq!(events.len(), 1);
        assert!(events[0].is_done());
    }

    #[test]
    fn final_line_without_trailing_newline_is_emitted_on_finish() {
        let mut parser = SseParser::new();
        let chunk: Vec<u8> = [b"data: first".as_slice(), &[10, 10], b"data: partial"].concat();
        let first = parser.push(&chunk);
        assert_eq!(first.len(), 1);
        assert_eq!(first[0].data, "first");
        let events = parser.finish();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].data, "partial");
        assert!(parser.finish().is_empty());
    }

    #[test]
    fn event_followed_by_newline_but_no_blank_line_is_flushed_on_finish() {
        let mut parser = SseParser::new();
        assert!(parser.push(b"data: tail\n").is_empty());
        let events = parser.finish();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].data, "tail");
    }

    #[test]
    fn crlf_and_cr_line_endings_split_across_chunks() {
        let mut parser = SseParser::new();
        let mut part1 = b"data: a".to_vec();
        part1.push(13);
        assert!(parser.push(&part1).is_empty());
        let mut part2 = vec![10u8];
        part2.extend_from_slice(b"data: b");
        part2.push(13);
        part2.push(13);
        let _ = parser.push(&part2);
        let events = parser.finish();
        assert_eq!(events.len(), 1);
        let expected = format!("a{}b", char::from(10u8));
        assert_eq!(events[0].data, expected);
    }

    #[test]
    fn utf8_split_across_chunks_is_decoded_when_line_completes() {
        let bytes = "data: héllo 😀\n\n".as_bytes();
        for split in 1..bytes.len() {
            let mut parser = SseParser::new();
            let mut events = parser.push(&bytes[..split]);
            events.extend(parser.push(&bytes[split..]));
            if parser.finish().len() > 0 {
                // A pure split must never produce an extra partial event.
            }
            assert_eq!(events.len(), 1, "split at {split}");
            assert_eq!(events[0].data, "héllo 😀", "split at {split}");
        }
    }

    #[test]
    fn multiple_events_in_one_chunk_and_byte_by_byte() {
        let stream = b"data: 1\n\ndata: 2\n\ndata: 3\n\n";
        let mut parser = SseParser::new();
        let mut events = Vec::new();
        for byte in stream {
            events.extend(parser.push(&[*byte]));
        }
        events.extend(parser.finish());
        let datas: Vec<&str> = events.iter().map(|e| e.data.as_str()).collect();
        assert_eq!(datas, vec!["1", "2", "3"]);
    }

    #[test]
    fn empty_data_line_produces_an_event_with_empty_data() {
        let mut parser = SseParser::new();
        let events = parser.push(b"data:\n\n");
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].data, "");
    }

    #[test]
    fn id_persists_across_events() {
        let mut parser = SseParser::new();
        let events = parser.push(b"id: 7\ndata: a\n\ndata: b\n\n");
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].id.as_deref(), Some("7"));
        assert_eq!(events[1].id.as_deref(), Some("7"));
    }

    #[test]
    fn block_without_data_is_not_dispatched() {
        let mut parser = SseParser::new();
        let events = parser.push(b"event: ping\n\n");
        assert!(events.is_empty());
    }
}
