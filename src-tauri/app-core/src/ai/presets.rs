//! Response-style prompt presets shared with the dashboard registry
//! (`src-tauri/shared/prompt-presets.json`, the same data TS imports).

use serde::Deserialize;

use super::prompt::StyleOption;

pub const PROMPT_PRESETS_JSON: &str = include_str!("../../../shared/prompt-presets.json");

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PromptPresetsFile {
    length_options: Vec<StyleOption>,
    language_options: Vec<StyleOption>,
    markdown_instructions: String,
}

fn presets() -> &'static PromptPresetsFile {
    use std::sync::OnceLock;
    static PRESETS: OnceLock<PromptPresetsFile> = OnceLock::new();
    PRESETS.get_or_init(|| {
        serde_json::from_str(PROMPT_PRESETS_JSON).expect("embedded prompt-presets.json is valid")
    })
}

/// Response-length options (short / medium / auto).
pub fn length_options() -> Vec<StyleOption> {
    presets().length_options.clone()
}

/// Language options (29 language ids with their prompt text).
pub fn language_options() -> Vec<StyleOption> {
    presets().language_options.clone()
}

/// Markdown formatting rules (always appended last by the composer).
pub fn markdown_instructions() -> String {
    presets().markdown_instructions.clone()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn presets_cover_the_dashboard_options() {
        let lengths: Vec<String> = length_options().into_iter().map(|o| o.id).collect();
        assert_eq!(lengths, vec!["short", "medium", "auto"]);
        let languages = language_options();
        assert_eq!(languages.len(), 29);
        assert!(languages.iter().any(|o| o.id == "english"));
        assert!(languages.iter().any(|o| o.id == "spanish"));
        assert!(markdown_instructions().contains("Formatting Rules"));
    }
}
