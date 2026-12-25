//! Isolated QuickJS execution with JSON-only input/output and hard budgets.
//!
//! Every call creates a fresh `rquickjs::Runtime` and `Context`, applies
//! memory/stack limits and an interrupt handler, evaluates the script, and
//! destroys the runtime before returning. Nothing is shared between calls and
//! no host functions are registered.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering};
use std::time::{Duration, Instant};

use rquickjs::{Context, Ctx, Error as JsError, Runtime, Type, Value};

const DEFAULT_TIME_MS: u64 = 200;
const MIN_TIME_MS: u64 = 10;
const MAX_TIME_MS: u64 = 2_000;

const DEFAULT_MAX_OPS: u64 = 200_000;
const MIN_MAX_OPS: u64 = 1_000;
const MAX_MAX_OPS: u64 = 10_000_000;

const DEFAULT_MEMORY_BYTES: usize = 8 * 1024 * 1024;
const MIN_MEMORY_BYTES: usize = 1024 * 1024;
const MAX_MEMORY_BYTES: usize = 64 * 1024 * 1024;

const DEFAULT_MAX_OUTPUT_BYTES: usize = 64 * 1024;
const MIN_MAX_OUTPUT_BYTES: usize = 1024;
const MAX_MAX_OUTPUT_BYTES: usize = 1024 * 1024;

const DEFAULT_MAX_INPUT_BYTES: usize = 64 * 1024;
const MIN_MAX_INPUT_BYTES: usize = 1024;
const MAX_MAX_INPUT_BYTES: usize = 1024 * 1024;

/// QuickJS stack limit in bytes. Deep recursion raises a catchable RangeError
/// instead of overflowing the host stack.
const STACK_LIMIT_BYTES: usize = 256 * 1024;

/// Options JSON larger than this is rejected as `invalid-options`.
const MAX_OPTIONS_BYTES: usize = 64 * 1024;

/// Error messages are sanitized and trimmed to this many characters.
const MAX_ERROR_MESSAGE_CHARS: usize = 300;

const ERROR_VALUE_JSON: &str = "null";

const REASON_NONE: u8 = 0;
const REASON_TIME: u8 = 1;
const REASON_OPS: u8 = 2;

#[derive(Debug, Clone)]
struct Options {
    time_ms: u64,
    max_ops: u64,
    memory_bytes: usize,
    max_output_bytes: usize,
    max_input_bytes: usize,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            time_ms: DEFAULT_TIME_MS,
            max_ops: DEFAULT_MAX_OPS,
            memory_bytes: DEFAULT_MEMORY_BYTES,
            max_output_bytes: DEFAULT_MAX_OUTPUT_BYTES,
            max_input_bytes: DEFAULT_MAX_INPUT_BYTES,
        }
    }
}

struct InterruptState {
    active: AtomicBool,
    ops: AtomicU64,
    reason: AtomicU8,
}

impl InterruptState {
    fn new() -> Self {
        Self {
            active: AtomicBool::new(true),
            ops: AtomicU64::new(0),
            reason: AtomicU8::new(REASON_NONE),
        }
    }
}

/// Stops the interrupt handler after the runtime has been dropped.
struct InterruptGuard(Arc<InterruptState>);

impl Drop for InterruptGuard {
    fn drop(&mut self) {
        self.0.active.store(false, Ordering::Relaxed);
    }
}

struct Stats {
    elapsed_ms: f64,
    ops: u64,
    memory_limit_bytes: usize,
    max_ops: u64,
    time_limit_ms: u64,
    output_bytes: usize,
}

impl Stats {
    fn new(start: Instant, ops: u64, options: &Options, output_bytes: usize) -> Self {
        let elapsed_ms = (start.elapsed().as_secs_f64() * 1000.0 * 1000.0).round() / 1000.0;
        Self {
            elapsed_ms,
            ops,
            memory_limit_bytes: options.memory_bytes,
            max_ops: options.max_ops,
            time_limit_ms: options.time_ms,
            output_bytes,
        }
    }
}

struct Failure {
    kind: &'static str,
    message: String,
}

impl Failure {
    fn new(kind: &'static str, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: sanitize_message(&message.into()),
        }
    }
}

/// Runs `code` in a fresh isolated QuickJS runtime and returns a JSON envelope.
///
/// The return value is always a JSON string with deterministic keys:
/// `{ ok, value, valueJson, error, stats }`. Panics are caught and reported as
/// `internal` so they never unwind across the nshm boundary.
pub fn run_sandbox(code: &str, input_json: Option<&str>, options_json: Option<&str>) -> String {
    let start = Instant::now();
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        run_sandbox_inner(code, input_json, options_json)
    })) {
        Ok(response) => response,
        Err(_) => {
            let options = Options::default();
            let stats = Stats::new(start, 0, &options, ERROR_VALUE_JSON.len());
            error_response("internal", "Sandbox execution failed", &stats)
        }
    }
}

fn run_sandbox_inner(code: &str, input_json: Option<&str>, options_json: Option<&str>) -> String {
    let start = Instant::now();
    let options = match parse_options(options_json) {
        Ok(options) => options,
        Err(()) => {
            let defaults = Options::default();
            let stats = Stats::new(start, 0, &defaults, ERROR_VALUE_JSON.len());
            return error_response(
                "invalid-options",
                "Options must be a JSON object with numeric limits",
                &stats,
            );
        }
    };

    if code.len() > options.max_input_bytes {
        let stats = Stats::new(start, 0, &options, ERROR_VALUE_JSON.len());
        return error_response(
            "input-too-large",
            &format!(
                "Code exceeds maximum size of {} bytes",
                options.max_input_bytes
            ),
            &stats,
        );
    }

    let input_source = match input_json {
        Some(raw) if !raw.trim().is_empty() && raw.trim() != "null" => {
            if raw.len() > options.max_input_bytes {
                let stats = Stats::new(start, 0, &options, ERROR_VALUE_JSON.len());
                return error_response(
                    "input-too-large",
                    &format!(
                        "Input exceeds maximum size of {} bytes",
                        options.max_input_bytes
                    ),
                    &stats,
                );
            }
            raw
        }
        _ => "null",
    };

    let state = Arc::new(InterruptState::new());
    // Declared before the runtime so it drops after the runtime has released
    // the interrupt handler closure.
    let _guard = InterruptGuard(Arc::clone(&state));

    let runtime = match Runtime::new() {
        Ok(runtime) => runtime,
        Err(JsError::Allocation) => {
            let stats = Stats::new(start, 0, &options, ERROR_VALUE_JSON.len());
            return error_response("memory", "Memory limit exceeded", &stats);
        }
        Err(_) => {
            let stats = Stats::new(start, 0, &options, ERROR_VALUE_JSON.len());
            return error_response("internal", "Sandbox execution failed", &stats);
        }
    };
    runtime.set_memory_limit(options.memory_bytes);
    runtime.set_max_stack_size(STACK_LIMIT_BYTES);

    let handler_state = Arc::clone(&state);
    let max_ops = options.max_ops;
    let time_limit = Duration::from_millis(options.time_ms);
    runtime.set_interrupt_handler(Some(Box::new(move || {
        if !handler_state.active.load(Ordering::Relaxed) {
            return false;
        }
        let ops = handler_state
            .ops
            .fetch_add(1, Ordering::Relaxed)
            .saturating_add(1);
        if ops > max_ops {
            handler_state.reason.store(REASON_OPS, Ordering::Relaxed);
            return true;
        }
        if start.elapsed() >= time_limit {
            handler_state.reason.store(REASON_TIME, Ordering::Relaxed);
            return true;
        }
        false
    })));

    let context = match Context::full(&runtime) {
        Ok(context) => context,
        Err(JsError::Allocation) => {
            let stats = Stats::new(start, state.ops.load(Ordering::Relaxed), &options, ERROR_VALUE_JSON.len());
            return error_response("memory", "Memory limit exceeded", &stats);
        }
        Err(_) => {
            let stats = Stats::new(start, state.ops.load(Ordering::Relaxed), &options, ERROR_VALUE_JSON.len());
            return error_response("internal", "Sandbox execution failed", &stats);
        }
    };

    let rt_ptr = context.get_runtime_ptr();
    let execution: Result<String, Failure> = context.with(|ctx| {
        execute_in_context(
            &ctx,
            code,
            input_source,
            &state,
            rt_ptr,
            options.memory_bytes,
            options.max_output_bytes,
        )
    });

    let ops = state.ops.load(Ordering::Relaxed);
    drop(context);
    drop(runtime);

    match execution {
        Ok(value_json) => {
            let stats = Stats::new(start, ops, &options, value_json.len());
            success_response(&value_json, &stats)
        }
        Err(failure) => {
            let stats = Stats::new(start, ops, &options, ERROR_VALUE_JSON.len());
            error_response(failure.kind, &failure.message, &stats)
        }
    }
}

fn execute_in_context(
    ctx: &Ctx<'_>,
    code: &str,
    input_source: &str,
    state: &InterruptState,
    rt_ptr: *mut rquickjs::qjs::JSRuntime,
    memory_limit: usize,
    max_output_bytes: usize,
) -> Result<String, Failure> {
    let input_value = match ctx.json_parse(input_source) {
        Ok(value) => value,
        Err(JsError::Allocation) => {
            return Err(Failure::new("memory", "Memory limit exceeded"));
        }
        Err(_) => {
            let _ = ctx.catch();
            return Err(Failure::new("runtime", "Input is not valid JSON"));
        }
    };
    if ctx.globals().set("input", input_value).is_err() {
        return Err(Failure::new("internal", "Sandbox execution failed"));
    }

    let value: Value<'_> = match ctx.eval(code.as_bytes().to_vec()) {
        Ok(value) => value,
        Err(error) => return Err(classify_eval_error(ctx, state, error, rt_ptr, memory_limit)),
    };

    if state.reason.load(Ordering::Relaxed) != REASON_NONE {
        return Err(Failure::new("budget", "Execution budget exceeded"));
    }

    if value.is_undefined() {
        return Ok("null".to_string());
    }

    let value_type = value.type_of();
    match ctx.json_stringify(value) {
        Ok(Some(serialized)) => {
            // Cheap upper-bound check before copying the JS string into a host
            // String: `length` is UTF-16 code units, and UTF-8 byte length is
            // always >= UTF-16 code units for the same text.
            if let Some(utf16_len) = json_string_utf16_len(&serialized) {
                if utf16_len > max_output_bytes {
                    return Err(output_too_large(max_output_bytes));
                }
            }
            match serialized.to_string() {
                Ok(text) => {
                    if text.len() > max_output_bytes {
                        Err(output_too_large(max_output_bytes))
                    } else {
                        Ok(text)
                    }
                }
                Err(_) => Err(Failure::new("runtime", "Result is not JSON-serializable")),
            }
        }
        Ok(None) => {
            if matches!(value_type, Type::Function | Type::Symbol) {
                Err(Failure::new("runtime", "Result is not JSON-serializable"))
            } else {
                Ok("null".to_string())
            }
        }
        Err(error) => {
            if state.reason.load(Ordering::Relaxed) != REASON_NONE {
                return Err(Failure::new("budget", "Execution budget exceeded"));
            }
            match error {
                JsError::Allocation => Err(Failure::new("memory", "Memory limit exceeded")),
                JsError::Exception => {
                    let exception = ctx.catch();
                    let (kind, _) =
                        classify_caught_exception(&exception, rt_ptr, memory_limit);
                    if kind == "memory" {
                        Err(Failure::new("memory", "Memory limit exceeded"))
                    } else if kind == "budget" {
                        Err(Failure::new("budget", "Execution budget exceeded"))
                    } else {
                        Err(Failure::new("runtime", "Result is not JSON-serializable"))
                    }
                }
                _ => Err(Failure::new("internal", "Sandbox execution failed")),
            }
        }
    }
}

fn classify_eval_error(
    ctx: &Ctx<'_>,
    state: &InterruptState,
    error: JsError,
    rt_ptr: *mut rquickjs::qjs::JSRuntime,
    memory_limit: usize,
) -> Failure {
    if state.reason.load(Ordering::Relaxed) != REASON_NONE {
        return Failure::new("budget", "Execution budget exceeded");
    }
    match error {
        JsError::Allocation => Failure::new("memory", "Memory limit exceeded"),
        JsError::Exception => {
            let exception = ctx.catch();
            let (kind, message) =
                classify_caught_exception(&exception, rt_ptr, memory_limit);
            Failure::new(kind, message)
        }
        _ => Failure::new("internal", "Sandbox execution failed"),
    }
}

fn memory_usage(rt_ptr: *mut rquickjs::qjs::JSRuntime) -> (usize, usize) {
    let mut usage = std::mem::MaybeUninit::<rquickjs::qjs::JSMemoryUsage>::uninit();
    let usage = unsafe {
        rquickjs::qjs::JS_ComputeMemoryUsage(rt_ptr, usage.as_mut_ptr());
        usage.assume_init()
    };
    (
        usage.malloc_size.max(0) as usize,
        usage.malloc_limit.max(0) as usize,
    )
}

fn classify_caught_exception(
    exception: &Value<'_>,
    rt_ptr: *mut rquickjs::qjs::JSRuntime,
    memory_limit: usize,
) -> (&'static str, String) {
    let (name, message) = exception_details(exception);
    if name.is_none() && message.is_none() {
        let (used, limit) = memory_usage(rt_ptr);
        let limit = limit.min(memory_limit).max(1);
        if used.saturating_mul(100) >= limit.saturating_mul(85) {
            return ("memory", "Memory limit exceeded".to_string());
        }
    }
    classify_js_exception(name, message)
}

fn output_too_large(max_output_bytes: usize) -> Failure {
    Failure::new(
        "output-too-large",
        format!("Output exceeds maximum size of {max_output_bytes} bytes"),
    )
}

/// UTF-16 code-unit length of a QuickJS string, read without converting it to
/// a host `String`. Returns `None` if the length property cannot be read (the
/// caller then falls back to the exact byte check after conversion).
fn json_string_utf16_len(serialized: &rquickjs::String<'_>) -> Option<usize> {
    let ctx_ptr = serialized.ctx().as_raw().as_ptr();
    let raw = serialized.as_value().as_raw();
    unsafe {
        let len_value = rquickjs::qjs::JS_GetPropertyStr(ctx_ptr, raw, c"length".as_ptr());
        if rquickjs::qjs::JS_IsException(len_value) {
            let _ = serialized.ctx().catch();
            return None;
        }
        let tag = rquickjs::qjs::JS_VALUE_GET_NORM_TAG(len_value);
        let result = if tag == rquickjs::qjs::JS_TAG_INT {
            let len = rquickjs::qjs::JS_VALUE_GET_INT(len_value);
            if len >= 0 { Some(len as usize) } else { None }
        } else {
            None
        };
        rquickjs::qjs::JS_FreeValue(ctx_ptr, len_value);
        result
    }
}

fn exception_details(value: &Value<'_>) -> (Option<String>, Option<String>) {
    if let Some(object) = value.as_object() {
        let name = object.get::<_, Option<String>>("name").ok().flatten();
        let message = object.get::<_, Option<String>>("message").ok().flatten();
        return (name, message);
    }
    if let Some(string) = value.as_string() {
        return (None, string.to_string().ok());
    }
    if let Some(number) = value.as_number() {
        return (None, Some(format!("{number}")));
    }
    if let Some(boolean) = value.as_bool() {
        return (None, Some(boolean.to_string()));
    }
    (None, None)
}

fn classify_js_exception(name: Option<String>, message: Option<String>) -> (&'static str, String) {
    let name = name.unwrap_or_default();
    let message = message.unwrap_or_default();
    let lower = message.to_ascii_lowercase();

    if lower.contains("out of memory") || lower.contains("memory limit") {
        return ("memory", "Memory limit exceeded".to_string());
    }
    if lower.contains("interrupted") {
        return ("budget", "Execution budget exceeded".to_string());
    }
    if lower.contains("maximum call stack size exceeded") || lower.contains("stack overflow") {
        return ("budget", "Maximum call stack size exceeded".to_string());
    }

    let kind = if name == "SyntaxError" {
        "syntax"
    } else {
        "runtime"
    };
    let combined = match (name.is_empty(), message.is_empty()) {
        (true, true) => "Script threw an exception".to_string(),
        (true, false) => message,
        (false, true) => name,
        (false, false) => format!("{name}: {message}"),
    };
    (kind, sanitize_message(&combined))
}

fn sanitize_message(raw: &str) -> String {
    let mut out = String::new();
    let mut pending_space = false;
    for ch in raw.chars() {
        if ch.is_control() || ch.is_whitespace() {
            if !out.is_empty() {
                pending_space = true;
            }
            continue;
        }
        if pending_space {
            out.push(' ');
            pending_space = false;
        }
        out.push(ch);
    }
    let trimmed = out.trim();
    if trimmed.chars().count() > MAX_ERROR_MESSAGE_CHARS {
        let mut truncated: String = trimmed.chars().take(MAX_ERROR_MESSAGE_CHARS - 3).collect();
        truncated.push_str("...");
        truncated
    } else {
        trimmed.to_string()
    }
}

fn success_response(value_json: &str, stats: &Stats) -> String {
    let mut out = String::with_capacity(value_json.len() * 2 + 160);
    out.push_str("{\"ok\":true,\"value\":");
    out.push_str(value_json);
    out.push_str(",\"valueJson\":");
    push_json_escaped(&mut out, value_json);
    out.push_str(",\"error\":null,\"stats\":");
    out.push_str(&stats_json(stats));
    out.push('}');
    out
}

fn error_response(kind: &str, message: &str, stats: &Stats) -> String {
    let mut out = String::with_capacity(message.len() + 192);
    out.push_str("{\"ok\":false,\"value\":null,\"valueJson\":");
    push_json_escaped(&mut out, ERROR_VALUE_JSON);
    out.push_str(",\"error\":{\"kind\":");
    push_json_escaped(&mut out, kind);
    out.push_str(",\"message\":");
    push_json_escaped(&mut out, &sanitize_message(message));
    out.push_str("},\"stats\":");
    out.push_str(&stats_json(stats));
    out.push('}');
    out
}

fn stats_json(stats: &Stats) -> String {
    format!(
        "{{\"elapsedMs\":{:.3},\"ops\":{},\"memoryLimitBytes\":{},\"maxOps\":{},\"timeLimitMs\":{},\"outputBytes\":{}}}",
        stats.elapsed_ms,
        stats.ops,
        stats.memory_limit_bytes,
        stats.max_ops,
        stats.time_limit_ms,
        stats.output_bytes
    )
}

fn push_json_escaped(out: &mut String, value: &str) {
    out.push('"');
    for ch in value.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\u{0008}' => out.push_str("\\b"),
            '\u{000c}' => out.push_str("\\f"),
            ch if (ch as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", ch as u32));
            }
            ch => out.push(ch),
        }
    }
    out.push('"');
}

fn parse_options(raw: Option<&str>) -> Result<Options, ()> {
    let mut options = Options::default();
    let Some(raw) = raw else {
        return Ok(options);
    };
    if raw.trim().is_empty() {
        return Ok(options);
    }
    if raw.len() > MAX_OPTIONS_BYTES {
        return Err(());
    }
    let parsed = JsonParser::parse(raw)?;
    let fields = match parsed {
        Json::Null => return Ok(options),
        Json::Obj(fields) => fields,
        _ => return Err(()),
    };
    for (key, value) in fields {
        match key.as_str() {
            "timeMs" => {
                options.time_ms = clamp_u64(&value, MIN_TIME_MS, MAX_TIME_MS)?;
            }
            "maxOps" => {
                options.max_ops = clamp_u64(&value, MIN_MAX_OPS, MAX_MAX_OPS)?;
            }
            "memoryBytes" => {
                options.memory_bytes = clamp_u64(
                    &value,
                    MIN_MEMORY_BYTES as u64,
                    MAX_MEMORY_BYTES as u64,
                )? as usize;
            }
            "maxOutputBytes" => {
                options.max_output_bytes = clamp_u64(
                    &value,
                    MIN_MAX_OUTPUT_BYTES as u64,
                    MAX_MAX_OUTPUT_BYTES as u64,
                )? as usize;
            }
            "maxInputBytes" => {
                options.max_input_bytes = clamp_u64(
                    &value,
                    MIN_MAX_INPUT_BYTES as u64,
                    MAX_MAX_INPUT_BYTES as u64,
                )? as usize;
            }
            _ => {}
        }
    }
    Ok(options)
}

fn clamp_u64(value: &Json, min: u64, max: u64) -> Result<u64, ()> {
    let Json::Num(number) = value else {
        return Err(());
    };
    if number.is_nan() {
        return Err(());
    }
    // Positive/negative overflow (e.g. `1e400` parsed as +/-Infinity) clamps
    // to the max/min like any other out-of-range finite number.
    let rounded = number.round();
    if rounded <= min as f64 {
        Ok(min)
    } else if rounded >= max as f64 {
        Ok(max)
    } else {
        Ok(rounded as u64)
    }
}

/// Minimal JSON value used to parse options JSON and, in tests, the sandbox
/// response envelope. Avoids adding a serde dependency to the crate.
#[derive(Debug, Clone, PartialEq)]
enum Json {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<Json>),
    Obj(Vec<(String, Json)>),
}

struct JsonParser<'a> {
    bytes: &'a [u8],
    pos: usize,
    depth: usize,
}

impl<'a> JsonParser<'a> {
    fn parse(input: &'a str) -> Result<Json, ()> {
        let mut parser = Self {
            bytes: input.as_bytes(),
            pos: 0,
            depth: 0,
        };
        parser.skip_ws();
        let value = parser.parse_value()?;
        parser.skip_ws();
        if parser.pos != parser.bytes.len() {
            return Err(());
        }
        Ok(value)
    }

    fn skip_ws(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\n' | b'\r' | b'\t')) {
            self.pos += 1;
        }
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn parse_value(&mut self) -> Result<Json, ()> {
        self.skip_ws();
        match self.peek().ok_or(())? {
            b'n' => {
                self.expect_literal(b"null")?;
                Ok(Json::Null)
            }
            b't' => {
                self.expect_literal(b"true")?;
                Ok(Json::Bool(true))
            }
            b'f' => {
                self.expect_literal(b"false")?;
                Ok(Json::Bool(false))
            }
            b'"' => Ok(Json::Str(self.parse_string()?)),
            b'[' => self.parse_array(),
            b'{' => self.parse_object(),
            b'-' | b'0'..=b'9' => self.parse_number(),
            _ => Err(()),
        }
    }

    fn expect_literal(&mut self, literal: &[u8]) -> Result<(), ()> {
        if self.bytes.get(self.pos..self.pos + literal.len()) == Some(literal) {
            self.pos += literal.len();
            Ok(())
        } else {
            Err(())
        }
    }

    fn parse_array(&mut self) -> Result<Json, ()> {
        self.depth += 1;
        if self.depth > 64 {
            return Err(());
        }
        self.pos += 1; // '['
        let mut items = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b']') {
            self.pos += 1;
            self.depth -= 1;
            return Ok(Json::Arr(items));
        }
        loop {
            items.push(self.parse_value()?);
            self.skip_ws();
            match self.peek() {
                Some(b',') => {
                    self.pos += 1;
                }
                Some(b']') => {
                    self.pos += 1;
                    break;
                }
                _ => return Err(()),
            }
        }
        self.depth -= 1;
        Ok(Json::Arr(items))
    }

    fn parse_object(&mut self) -> Result<Json, ()> {
        self.depth += 1;
        if self.depth > 64 {
            return Err(());
        }
        self.pos += 1; // '{'
        let mut fields = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b'}') {
            self.pos += 1;
            self.depth -= 1;
            return Ok(Json::Obj(fields));
        }
        loop {
            self.skip_ws();
            if self.peek() != Some(b'"') {
                return Err(());
            }
            let key = self.parse_string()?;
            self.skip_ws();
            if self.peek() != Some(b':') {
                return Err(());
            }
            self.pos += 1;
            let value = self.parse_value()?;
            fields.push((key, value));
            self.skip_ws();
            match self.peek() {
                Some(b',') => {
                    self.pos += 1;
                }
                Some(b'}') => {
                    self.pos += 1;
                    break;
                }
                _ => return Err(()),
            }
        }
        self.depth -= 1;
        Ok(Json::Obj(fields))
    }

    fn parse_string(&mut self) -> Result<String, ()> {
        self.pos += 1; // opening quote
        let mut out = String::new();
        loop {
            let byte = *self.bytes.get(self.pos).ok_or(())?;
            match byte {
                b'"' => {
                    self.pos += 1;
                    return Ok(out);
                }
                b'\\' => {
                    self.pos += 1;
                    let escaped = *self.bytes.get(self.pos).ok_or(())?;
                    self.pos += 1;
                    match escaped {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'b' => out.push('\u{0008}'),
                        b'f' => out.push('\u{000c}'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'u' => {
                            let code = self.parse_hex4()?;
                            if (0xD800..=0xDBFF).contains(&code) {
                                if self.bytes.get(self.pos) == Some(&b'\\')
                                    && self.bytes.get(self.pos + 1) == Some(&b'u')
                                {
                                    self.pos += 2;
                                    let low = self.parse_hex4()?;
                                    if (0xDC00..=0xDFFF).contains(&low) {
                                        let combined =
                                            0x10000 + ((code - 0xD800) << 10) + (low - 0xDC00);
                                        out.push(char::from_u32(combined).unwrap_or('\u{FFFD}'));
                                    } else {
                                        out.push('\u{FFFD}');
                                    }
                                } else {
                                    out.push('\u{FFFD}');
                                }
                            } else {
                                out.push(char::from_u32(code).unwrap_or('\u{FFFD}'));
                            }
                        }
                        _ => return Err(()),
                    }
                }
                0x00..=0x1F => return Err(()),
                b if b < 0x80 => {
                    out.push(b as char);
                    self.pos += 1;
                }
                _ => {
                    let rest = std::str::from_utf8(&self.bytes[self.pos..]).map_err(|_| ())?;
                    let ch = rest.chars().next().ok_or(())?;
                    out.push(ch);
                    self.pos += ch.len_utf8();
                }
            }
        }
    }

    fn parse_hex4(&mut self) -> Result<u32, ()> {
        let mut value = 0u32;
        for _ in 0..4 {
            let byte = *self.bytes.get(self.pos).ok_or(())?;
            self.pos += 1;
            let digit = match byte {
                b'0'..=b'9' => (byte - b'0') as u32,
                b'a'..=b'f' => (byte - b'a' + 10) as u32,
                b'A'..=b'F' => (byte - b'A' + 10) as u32,
                _ => return Err(()),
            };
            value = (value << 4) | digit;
        }
        Ok(value)
    }

    fn parse_number(&mut self) -> Result<Json, ()> {
        let start = self.pos;
        if self.peek() == Some(b'-') {
            self.pos += 1;
        }
        match self.peek() {
            Some(b'0') => {
                self.pos += 1;
            }
            Some(b'1'..=b'9') => {
                self.pos += 1;
                while matches!(self.peek(), Some(b'0'..=b'9')) {
                    self.pos += 1;
                }
            }
            _ => return Err(()),
        }
        if self.peek() == Some(b'.') {
            self.pos += 1;
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(());
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.pos += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.pos += 1;
            }
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(());
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        let slice = std::str::from_utf8(&self.bytes[start..self.pos]).map_err(|_| ())?;
        let number: f64 = slice.parse().map_err(|_| ())?;
        // Overflow (e.g. `1e400`) parses as +/-Infinity; clamp_u64 handles it.
        Ok(Json::Num(number))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread;

    fn run(code: &str, input: Option<&str>, options: Option<&str>) -> Json {
        let response = run_sandbox(code, input, options);
        JsonParser::parse(&response).expect("response is valid JSON")
    }

    fn field<'a>(json: &'a Json, key: &str) -> &'a Json {
        match json {
            Json::Obj(fields) => fields
                .iter()
                .find(|(name, _)| name == key)
                .map(|(_, value)| value)
                .expect("field present"),
            _ => panic!("expected object"),
        }
    }

    fn as_str(json: &Json) -> &str {
        match json {
            Json::Str(value) => value,
            _ => panic!("expected string, got {json:?}"),
        }
    }

    fn as_bool(json: &Json) -> bool {
        match json {
            Json::Bool(value) => *value,
            _ => panic!("expected bool, got {json:?}"),
        }
    }

    fn as_num(json: &Json) -> f64 {
        match json {
            Json::Num(value) => *value,
            _ => panic!("expected number, got {json:?}"),
        }
    }

    fn ok_value(code: &str, input: Option<&str>, options: Option<&str>) -> Json {
        let response = run(code, input, options);
        assert!(as_bool(field(&response, "ok")), "expected ok: {response:?}");
        field(&response, "value").clone()
    }

    fn error_kind(response: &Json) -> &str {
        assert!(!as_bool(field(response, "ok")), "expected error: {response:?}");
        let error = field(response, "error");
        as_str(field(error, "kind"))
    }

    fn error_message(response: &Json) -> &str {
        let error = field(response, "error");
        as_str(field(error, "message"))
    }

    #[test]
    fn runs_arithmetic() {
        let response = run("1 + 2", None, None);
        assert!(as_bool(field(&response, "ok")));
        assert_eq!(as_num(field(&response, "value")), 3.0);
        assert_eq!(as_str(field(&response, "valueJson")), "3");
        assert_eq!(field(&response, "error"), &Json::Null);
        let stats = field(&response, "stats");
        assert_eq!(
            as_num(field(stats, "memoryLimitBytes")),
            DEFAULT_MEMORY_BYTES as f64
        );
        assert_eq!(as_num(field(stats, "maxOps")), DEFAULT_MAX_OPS as f64);
        assert_eq!(as_num(field(stats, "timeLimitMs")), DEFAULT_TIME_MS as f64);
        assert!(as_num(field(stats, "elapsedMs")) >= 0.0);
    }

    #[test]
    fn object_and_array_round_trip() {
        let value = ok_value("({ doubled: [1, 2, 3].map(n => n * 2), nested: { ok: true } })", None, None);
        match value {
            Json::Obj(fields) => {
                let doubled = fields.iter().find(|(k, _)| k == "doubled").unwrap();
                assert_eq!(doubled.1, Json::Arr(vec![Json::Num(2.0), Json::Num(4.0), Json::Num(6.0)]));
            }
            other => panic!("expected object, got {other:?}"),
        }
    }

    #[test]
    fn input_json_available() {
        let value = ok_value("input.city", Some(r#"{"city":"Seattle"}"#), None);
        assert_eq!(as_str(&value), "Seattle");
    }

    #[test]
    fn undefined_result_is_null() {
        let response = run("undefined", None, None);
        assert!(as_bool(field(&response, "ok")));
        assert_eq!(field(&response, "value"), &Json::Null);
        assert_eq!(as_str(field(&response, "valueJson")), "null");
    }

    #[test]
    fn fresh_context_per_call() {
        let first = run("globalThis.__leak = 42; globalThis.__leak", None, None);
        assert!(as_bool(field(&first, "ok")));
        assert_eq!(as_num(field(&first, "value")), 42.0);

        let second = ok_value("typeof globalThis.__leak", None, None);
        assert_eq!(as_str(&second), "undefined");
    }

    #[test]
    fn host_globals_absent() {
        let value = ok_value(
            "[typeof fetch, typeof require, typeof process, typeof Deno, typeof Bun, typeof setTimeout, typeof setInterval, typeof console].join(',')",
            None,
            None,
        );
        assert_eq!(
            as_str(&value),
            "undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined"
        );
    }

    #[test]
    fn infinite_loop_hits_time_budget() {
        let started = Instant::now();
        let response = run("while (true) {}", None, Some(r#"{"timeMs":50}"#));
        assert_eq!(error_kind(&response), "budget");
        assert!(error_message(&response).contains("budget"));
        let elapsed = started.elapsed().as_secs_f64() * 1000.0;
        assert!(elapsed < 2_000.0, "loop took {elapsed} ms");
        assert!(as_num(field(field(&response, "stats"), "elapsedMs")) < 2_000.0);
    }

    #[test]
    fn allocation_bomb_hits_memory() {
        let started = Instant::now();
        let response = run(
            r#"let a = []; for (let i = 0; i < 100000; i++) { a.push(new Array(1024).fill(i)); } a.length"#,
            None,
            Some(r#"{"memoryBytes":1048576,"timeMs":2000}"#),
        );
        assert_eq!(error_kind(&response), "memory");
        assert!(started.elapsed().as_secs_f64() < 5.0);
    }

    #[test]
    fn max_ops_quota_is_enforced() {
        let started = Instant::now();
        let response = run(
            "while (true) {}",
            None,
            Some(r#"{"timeMs":2000,"maxOps":1000}"#),
        );
        assert_eq!(error_kind(&response), "budget");
        let stats = field(&response, "stats");
        assert!(as_num(field(stats, "ops")) >= 1000.0);
        assert_eq!(as_num(field(stats, "maxOps")), 1000.0);
        let elapsed = started.elapsed().as_secs_f64() * 1000.0;
        assert!(elapsed < 1000.0, "op quota took {elapsed} ms");
    }

    #[test]
    fn options_are_clamped() {
        let low = parse_options(Some(
            r#"{"timeMs":1,"maxOps":5,"memoryBytes":1,"maxOutputBytes":1,"maxInputBytes":1}"#,
        ))
        .unwrap();
        assert_eq!(low.time_ms, MIN_TIME_MS);
        assert_eq!(low.max_ops, MIN_MAX_OPS);
        assert_eq!(low.memory_bytes, MIN_MEMORY_BYTES);
        assert_eq!(low.max_output_bytes, MIN_MAX_OUTPUT_BYTES);
        assert_eq!(low.max_input_bytes, MIN_MAX_INPUT_BYTES);

        let high = parse_options(Some(
            r#"{"timeMs":999999,"maxOps":1e12,"memoryBytes":1e12,"maxOutputBytes":1e12,"maxInputBytes":1e12}"#,
        ))
        .unwrap();
        assert_eq!(high.time_ms, MAX_TIME_MS);
        assert_eq!(high.max_ops, MAX_MAX_OPS);
        assert_eq!(high.memory_bytes, MAX_MEMORY_BYTES);
        assert_eq!(high.max_output_bytes, MAX_MAX_OUTPUT_BYTES);
        assert_eq!(high.max_input_bytes, MAX_MAX_INPUT_BYTES);

        let infinite = parse_options(Some(
            r#"{"timeMs":1e400,"maxOps":1e400,"memoryBytes":1e400,"maxOutputBytes":1e400,"maxInputBytes":1e400}"#,
        ))
        .unwrap();
        assert_eq!(infinite.time_ms, MAX_TIME_MS);
        assert_eq!(infinite.max_ops, MAX_MAX_OPS);
        assert_eq!(infinite.memory_bytes, MAX_MEMORY_BYTES);
        assert_eq!(infinite.max_output_bytes, MAX_MAX_OUTPUT_BYTES);
        assert_eq!(infinite.max_input_bytes, MAX_MAX_INPUT_BYTES);

        let negative_infinite =
            parse_options(Some(r#"{"timeMs":-1e400,"maxOps":-1e400}"#)).unwrap();
        assert_eq!(negative_infinite.time_ms, MIN_TIME_MS);
        assert_eq!(negative_infinite.max_ops, MIN_MAX_OPS);

        let response = run(
            "1",
            None,
            Some(r#"{"timeMs":1,"maxOps":5,"memoryBytes":1}"#),
        );
        let stats = field(&response, "stats");
        assert_eq!(as_num(field(stats, "timeLimitMs")), MIN_TIME_MS as f64);
        assert_eq!(as_num(field(stats, "maxOps")), MIN_MAX_OPS as f64);
        assert_eq!(
            as_num(field(stats, "memoryLimitBytes")),
            MIN_MEMORY_BYTES as f64
        );
    }

    #[test]
    fn single_huge_allocation_hits_memory() {
        let response = run(
            "new ArrayBuffer(64 * 1024 * 1024)",
            None,
            Some(r#"{"memoryBytes":1048576,"timeMs":2000}"#),
        );
        assert_eq!(error_kind(&response), "memory");
    }

    #[test]
    fn output_too_large() {
        let response = run(
            r#""x".repeat(200000)"#,
            None,
            Some(r#"{"maxOutputBytes":1024}"#),
        );
        assert_eq!(error_kind(&response), "output-too-large");
    }

    #[test]
    fn output_cap_rejects_large_ascii_string_quickly() {
        let started = Instant::now();
        let response = run(
            r#""a".repeat(1000000)"#,
            None,
            Some(r#"{"memoryBytes":8388608,"maxOutputBytes":1024}"#),
        );
        assert_eq!(error_kind(&response), "output-too-large");
        let elapsed_ms = as_num(field(field(&response, "stats"), "elapsedMs"));
        assert!(elapsed_ms < 100.0, "output cap took {elapsed_ms} ms");
        assert!(started.elapsed().as_secs_f64() * 1000.0 < 1000.0);
    }

    #[test]
    fn output_cap_checks_utf8_bytes() {
        let response = run(
            r#""é".repeat(600)"#,
            None,
            Some(r#"{"maxOutputBytes":1024}"#),
        );
        assert_eq!(error_kind(&response), "output-too-large");
    }

    #[test]
    fn input_too_large() {
        let code = format!("1{}", " ".repeat(2000));
        let response = run(&code, None, Some(r#"{"maxInputBytes":1024}"#));
        assert_eq!(error_kind(&response), "input-too-large");

        let big_input = format!("\"{}\"", "x".repeat(2000));
        let response = run("1", Some(&big_input), Some(r#"{"maxInputBytes":1024}"#));
        assert_eq!(error_kind(&response), "input-too-large");
    }

    #[test]
    fn invalid_input_json() {
        let response = run("input", Some("{not json"), None);
        assert!(!as_bool(field(&response, "ok")));
        assert_eq!(error_kind(&response), "runtime");
        assert!(error_message(&response).contains("Input"));
    }

    #[test]
    fn invalid_options_json() {
        let response = run("1", None, Some("{not json"));
        assert_eq!(error_kind(&response), "invalid-options");

        let response = run("1", None, Some(r#"{"timeMs":"fast"}"#));
        assert_eq!(error_kind(&response), "invalid-options");

        let response = run("1", None, Some("[1,2]"));
        assert_eq!(error_kind(&response), "invalid-options");
    }

    #[test]
    fn syntax_error() {
        let response = run("function (", None, None);
        assert_eq!(error_kind(&response), "syntax");
        assert!(error_message(&response).len() <= MAX_ERROR_MESSAGE_CHARS);
    }

    #[test]
    fn runtime_throw_is_sanitized() {
        let response = run(r#"throw new Error("boom")"#, None, None);
        assert_eq!(error_kind(&response), "runtime");
        let message = error_message(&response);
        assert!(message.contains("boom"), "message: {message}");
        assert!(message.chars().count() <= MAX_ERROR_MESSAGE_CHARS);
    }

    #[test]
    fn non_serializable_results() {
        let response = run("(() => 1)", None, None);
        assert_eq!(error_kind(&response), "runtime");
        assert!(error_message(&response).contains("JSON"));

        let response = run("(() => { const a = {}; a.self = a; return a; })()", None, None);
        assert_eq!(error_kind(&response), "runtime");
    }

    #[test]
    fn deep_recursion_hits_stack_budget() {
        let response = run(
            "function f() { return f() + 1; } f()",
            None,
            Some(r#"{"timeMs":2000}"#),
        );
        assert_eq!(error_kind(&response), "budget", "{response:?}");
        assert!(error_message(&response).contains("stack"), "{response:?}");
    }

    #[test]
    fn concurrent_calls_are_independent() {
        let handles: Vec<_> = (0..4)
            .map(|i| {
                thread::spawn(move || {
                    let input = format!(r#"{{"n":{i}}}"#);
                    let value = ok_value("input.n * input.n", Some(&input), None);
                    (i, as_num(&value))
                })
            })
            .collect();
        for handle in handles {
            let (i, value) = handle.join().expect("thread joined");
            assert_eq!(value, (i * i) as f64);
        }
    }
}
