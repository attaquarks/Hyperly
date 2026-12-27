//! AI-domain pure logic (prompt composition, providers presets, gateway).

pub mod gateway;
mod http;
pub mod models;
pub mod presets;
pub mod prompt;

#[cfg(test)]
pub(crate) mod test_support;
