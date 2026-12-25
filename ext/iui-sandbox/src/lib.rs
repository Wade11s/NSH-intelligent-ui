//! Opt-in isolated QuickJS sandbox exposed to TSX as `iui-sandbox`.
//!
//! This crate is a Future escape hatch (SPEC §9): the main NSH-intelligent-ui
//! VM stays pure TSX and hardened, while hosts that opt into this nshm can run
//! model-authored JavaScript in a fresh QuickJS runtime per call. Only JSON
//! crosses the boundary: no host functions, filesystem, network or process
//! APIs are exposed.

// Kept in the standard nshm dependency set; this module exports no views yet.
use nsh_base as _;
use nsh_core::prelude::*;

mod sandbox;

pub use sandbox::run_sandbox;

/// What the nshm exports to TSX, imported from `iui-sandbox`.
#[native_module("iui-sandbox")]
fn native(registry: &mut Registry) {
    registry.module::<Sandbox>();
}

/// Isolated QuickJS sandbox for untrusted JavaScript answers.
#[module]
pub struct Sandbox;

#[module]
impl Sandbox {
    /// Runs `code` in a fresh isolated QuickJS runtime and returns a JSON
    /// result envelope. `inputJson` is parsed as JSON and exposed as the
    /// global `input`; `optionsJson` may override `timeMs`, `maxOps`,
    /// `memoryBytes`, `maxOutputBytes` and `maxInputBytes`.
    pub fn run(code: String, input_json: Option<String>, options_json: Option<String>) -> String {
        sandbox::run_sandbox(&code, input_json.as_deref(), options_json.as_deref())
    }
}
