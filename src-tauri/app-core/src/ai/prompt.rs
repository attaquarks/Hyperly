//! Pure system-prompt composition for every AI request.
//!
//! Three inputs join one prompt on EACH turn, in priority order (the TS
//! `composeEnhancedSystemPrompt` contract):
//!
//! 1. the user's PERSONAL CONTEXT (highest priority — it is the role/interview
//!    brief the model must obey);
//! 2. the base system prompt (the dashboard's selected prompt + Listen
//!    legend/preset, or the Ask prompt);
//! 3. the response-style instructions (length + language) and the markdown
//!    formatting rules.
//!
//! This module is pure: it takes every value explicitly, with no DB/settings
//! dependency. The gateway reads settings at request time and builds a
//! [`PromptComposer`] (or [`PromptInputs`]) from them, which preserves the
//! context-freshness rule (a change applies to the next turn).

use serde::{Deserialize, Serialize};

/// One response-style prompt option (length or language), matched by id.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StyleOption {
    pub id: String,
    pub prompt: String,
}

/// The selected response-style ids (as stored in settings).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ResponseStyleSettings {
    pub response_length: String,
    pub language: String,
}

/// All inputs to [`compose_enhanced_system_prompt`], explicit and owned.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct PromptInputs {
    /// Caller-supplied base prompt (selected prompt + Listen preset/knowledge).
    pub base_system_prompt: String,
    /// The user's personal context text (used only when `context_enabled`).
    pub personal_context: String,
    /// Whether the personal context is enabled at all.
    pub context_enabled: bool,
    /// Selected response-length option id.
    pub response_length: String,
    /// Selected language option id.
    pub language: String,
    /// Available response-length options.
    pub length_prompts: Vec<StyleOption>,
    /// Available language options.
    pub language_prompts: Vec<StyleOption>,
    /// Markdown formatting rules (always appended last).
    pub markdown_instructions: String,
}

fn find_prompt<'a>(options: &'a [StyleOption], id: &str) -> Option<&'a str> {
    options
        .iter()
        .find(|option| option.id == id)
        .map(|option| option.prompt.as_str())
        .filter(|prompt| !prompt.trim().is_empty())
}

/// Compose the final system prompt. Order is part of the contract:
/// personal context → base prompt → length → language → markdown.
///
/// Whitespace-only values are treated as empty (matching the TS composer) and
/// the markdown instructions are always appended as the final section.
pub fn compose_enhanced_system_prompt(input: &PromptInputs) -> String {
    let mut sections: Vec<String> = Vec::new();

    let base = if input.base_system_prompt.trim().is_empty() {
        ""
    } else {
        input.base_system_prompt.as_str()
    };
    let context = if input.context_enabled && !input.personal_context.trim().is_empty() {
        input.personal_context.as_str()
    } else {
        ""
    };

    if !context.is_empty() {
        // Personal context FIRST: the model treats it as the highest-priority
        // instruction, which is the whole point of the field.
        if !base.is_empty() {
            sections.push(format!("{context}\n\n{base}"));
        } else {
            sections.push(context.to_string());
        }
    } else if !base.is_empty() {
        sections.push(base.to_string());
    }

    if let Some(prompt) = find_prompt(&input.length_prompts, &input.response_length) {
        sections.push(prompt.to_string());
    }
    if let Some(prompt) = find_prompt(&input.language_prompts, &input.language) {
        sections.push(prompt.to_string());
    }

    // Formatting rules last: they qualify how to render the answer.
    // Formatting rules last: they qualify how to render the answer. An empty
    // markdown string contributes no section (so an all-empty input is "").
    if !input.markdown_instructions.is_empty() {
        sections.push(input.markdown_instructions.clone());
    }

    sections.join("\n\n")
}

/// A reusable composer holding the style side of the inputs; the caller
/// supplies the (fresh) base prompt per request.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct PromptComposer {
    pub personal_context: String,
    pub context_enabled: bool,
    pub response_length: String,
    pub language: String,
    pub length_prompts: Vec<StyleOption>,
    pub language_prompts: Vec<StyleOption>,
    pub markdown_instructions: String,
}

impl PromptComposer {
    /// Build a composer from the explicit style values.
    pub fn new(
        personal_context: impl Into<String>,
        context_enabled: bool,
        settings: &ResponseStyleSettings,
        length_prompts: Vec<StyleOption>,
        language_prompts: Vec<StyleOption>,
        markdown_instructions: impl Into<String>,
    ) -> Self {
        Self {
            personal_context: personal_context.into(),
            context_enabled,
            response_length: settings.response_length.clone(),
            language: settings.language.clone(),
            length_prompts,
            language_prompts,
            markdown_instructions: markdown_instructions.into(),
        }
    }

    /// The full prompt for one request with the supplied base prompt.
    pub fn compose(&self, base_system_prompt: &str) -> String {
        compose_enhanced_system_prompt(&self.inputs(base_system_prompt))
    }

    /// The gateway-facing entry point: `raw == true` (the product's
    /// `rawSystemPrompt` mode) returns the base prompt verbatim, bypassing
    /// personal context, response style and markdown rules.
    pub fn build_prompt(&self, base_system_prompt: &str, raw: bool) -> String {
        if raw {
            base_system_prompt.to_string()
        } else {
            self.compose(base_system_prompt)
        }
    }

    fn inputs(&self, base_system_prompt: &str) -> PromptInputs {
        PromptInputs {
            base_system_prompt: base_system_prompt.to_string(),
            personal_context: self.personal_context.clone(),
            context_enabled: self.context_enabled,
            response_length: self.response_length.clone(),
            language: self.language.clone(),
            length_prompts: self.length_prompts.clone(),
            language_prompts: self.language_prompts.clone(),
            markdown_instructions: self.markdown_instructions.clone(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn opt(id: &str, prompt: &str) -> StyleOption {
        StyleOption {
            id: id.to_string(),
            prompt: prompt.to_string(),
        }
    }

    fn standard_lengths() -> Vec<StyleOption> {
        vec![
            opt("short", "LEN-SHORT"),
            opt("medium", "LEN-MEDIUM"),
            opt("auto", "LEN-AUTO"),
        ]
    }

    fn standard_languages() -> Vec<StyleOption> {
        vec![
            opt("english", "LANG-ENGLISH"),
            opt("spanish", "LANG-SPANISH"),
        ]
    }

    fn inputs() -> PromptInputs {
        PromptInputs {
            base_system_prompt: "BASE PROMPT".into(),
            personal_context: "PERSONAL CONTEXT".into(),
            context_enabled: true,
            response_length: "medium".into(),
            language: "english".into(),
            length_prompts: standard_lengths(),
            language_prompts: standard_languages(),
            markdown_instructions: "MARKDOWN RULES".into(),
        }
    }

    #[test]
    fn full_prompt_order_is_context_base_length_language_markdown() {
        let composed = compose_enhanced_system_prompt(&inputs());
        let expected = [
            "PERSONAL CONTEXT",
            "BASE PROMPT",
            "LEN-MEDIUM",
            "LANG-ENGLISH",
            "MARKDOWN RULES",
        ]
        .join("\n\n");
        assert_eq!(composed, expected);
        // Verify relative order explicitly.
        let positions: Vec<usize> = [
            "PERSONAL CONTEXT",
            "BASE PROMPT",
            "LEN-MEDIUM",
            "LANG-ENGLISH",
            "MARKDOWN RULES",
        ]
        .iter()
        .map(|needle| composed.find(needle).expect("section present"))
        .collect();
        let mut sorted = positions.clone();
        sorted.sort_unstable();
        assert_eq!(positions, sorted);
    }

    #[test]
    fn context_is_first_and_attached_to_base_with_a_blank_line() {
        let mut input = inputs();
        input.response_length.clear();
        input.language.clear();
        input.markdown_instructions.clear();
        assert_eq!(
            compose_enhanced_system_prompt(&input),
            "PERSONAL CONTEXT\n\nBASE PROMPT"
        );
    }

    #[test]
    fn every_response_length_option_selects_its_own_prompt() {
        for (id, expected) in [
            ("short", "LEN-SHORT"),
            ("medium", "LEN-MEDIUM"),
            ("auto", "LEN-AUTO"),
        ] {
            let mut input = inputs();
            input.response_length = id.into();
            let composed = compose_enhanced_system_prompt(&input);
            assert!(composed.contains(expected), "{id}: {composed}");
            assert_eq!(composed.matches(expected).count(), 1, "{id}");
            // Only the selected length prompt appears.
            for other in ["LEN-SHORT", "LEN-MEDIUM", "LEN-AUTO"] {
                if other != expected {
                    assert!(!composed.contains(other), "{id}: {composed}");
                }
            }
        }
    }

    #[test]
    fn unknown_or_blank_length_option_is_skipped() {
        let mut input = inputs();
        input.response_length = "does-not-exist".into();
        let composed = compose_enhanced_system_prompt(&input);
        assert!(!composed.contains("LEN-"), "{composed}");

        let mut input = inputs();
        input.length_prompts = vec![opt("medium", "   ")];
        let composed = compose_enhanced_system_prompt(&input);
        assert!(!composed.contains("   \n"), "{composed}");
    }

    #[test]
    fn every_language_option_selects_its_own_prompt() {
        // The full language id list from `response-settings.constants.ts`
        // (prompts are supplied by the caller; ids are stable).
        let ids = [
            "english",
            "spanish",
            "french",
            "german",
            "italian",
            "portuguese",
            "dutch",
            "russian",
            "chinese",
            "japanese",
            "korean",
            "arabic",
            "turkish",
            "polish",
            "swedish",
            "norwegian",
            "danish",
            "finnish",
            "greek",
            "czech",
            "hungarian",
            "romanian",
            "ukrainian",
            "vietnamese",
            "thai",
            "indonesian",
            "malay",
            "hebrew",
            "filipino",
        ];
        let options: Vec<StyleOption> = ids
            .iter()
            .map(|id| opt(id, &format!("PROMPT-{id}")))
            .collect();
        for id in ids {
            let mut input = inputs();
            input.language_prompts = options.clone();
            input.language = id.to_string();
            let composed = compose_enhanced_system_prompt(&input);
            assert!(
                composed.contains(&format!("PROMPT-{id}")),
                "{id}: {composed}"
            );
            assert_eq!(
                composed.matches("PROMPT-").count(),
                1,
                "{id} must select exactly one language prompt"
            );
        }
    }

    #[test]
    fn unknown_language_is_skipped() {
        let mut input = inputs();
        input.language = "klingon".into();
        let composed = compose_enhanced_system_prompt(&input);
        assert!(!composed.contains("LANG-"), "{composed}");
    }

    #[test]
    fn first_matching_option_wins() {
        let mut input = inputs();
        input.length_prompts = vec![opt("medium", "FIRST"), opt("medium", "SECOND")];
        let composed = compose_enhanced_system_prompt(&input);
        assert!(composed.contains("FIRST"), "{composed}");
        assert!(!composed.contains("SECOND"), "{composed}");
    }

    #[test]
    fn disabled_or_blank_context_is_omitted() {
        let mut input = inputs();
        input.context_enabled = false;
        let composed = compose_enhanced_system_prompt(&input);
        assert!(!composed.contains("PERSONAL CONTEXT"), "{composed}");
        assert!(composed.starts_with("BASE PROMPT"), "{composed}");

        let mut input = inputs();
        input.personal_context = "   \n ".into();
        let composed = compose_enhanced_system_prompt(&input);
        assert!(composed.starts_with("BASE PROMPT"), "{composed}");

        let mut input = inputs();
        input.context_enabled = false;
        input.personal_context = "SECRET CONTEXT".into();
        assert!(!compose_enhanced_system_prompt(&input).contains("SECRET CONTEXT"));
    }

    #[test]
    fn context_without_base_is_used_alone() {
        let mut input = inputs();
        input.base_system_prompt = "  ".into();
        input.response_length.clear();
        input.language.clear();
        input.markdown_instructions.clear();
        assert_eq!(compose_enhanced_system_prompt(&input), "PERSONAL CONTEXT");
    }

    #[test]
    fn base_only_yields_base_then_markdown() {
        let mut input = inputs();
        input.context_enabled = false;
        input.response_length.clear();
        input.language.clear();
        assert_eq!(
            compose_enhanced_system_prompt(&input),
            "BASE PROMPT\n\nMARKDOWN RULES"
        );
    }

    #[test]
    fn markdown_rules_are_always_last_even_when_everything_else_is_empty() {
        let mut input = PromptInputs::default();
        input.markdown_instructions = "MARKDOWN RULES".into();
        assert_eq!(compose_enhanced_system_prompt(&input), "MARKDOWN RULES");

        let empty = PromptInputs::default();
        assert_eq!(compose_enhanced_system_prompt(&empty), "");
    }

    #[test]
    fn whitespace_only_base_is_treated_as_empty() {
        let mut input = PromptInputs::default();
        input.base_system_prompt = "  \n\t ".into();
        input.markdown_instructions = "MD".into();
        assert_eq!(compose_enhanced_system_prompt(&input), "MD");
    }

    #[test]
    fn composer_build_prompt_raw_bypasses_composition() {
        let settings = ResponseStyleSettings {
            response_length: "short".into(),
            language: "spanish".into(),
        };
        let composer = PromptComposer::new(
            "PERSONAL CONTEXT",
            true,
            &settings,
            standard_lengths(),
            standard_languages(),
            "MARKDOWN RULES",
        );
        let composed = composer.build_prompt("BASE PROMPT", false);
        assert_eq!(composed, composer.compose("BASE PROMPT"));
        assert!(composed.starts_with("PERSONAL CONTEXT\n\nBASE PROMPT"));
        assert!(composed.contains("LEN-SHORT"));
        assert!(composed.contains("LANG-SPANISH"));
        assert!(composed.ends_with("MARKDOWN RULES"));

        let raw = composer.build_prompt("RAW PROMPT {{TEXT}}", true);
        assert_eq!(raw, "RAW PROMPT {{TEXT}}");
        assert!(!raw.contains("PERSONAL CONTEXT"));
    }

    #[test]
    fn response_style_settings_serde_is_camel_case() {
        let settings = ResponseStyleSettings {
            response_length: "auto".into(),
            language: "english".into(),
        };
        let wire = serde_json::to_value(&settings).unwrap();
        assert_eq!(wire["responseLength"], "auto");
        assert_eq!(wire["language"], "english");
        let back: ResponseStyleSettings = serde_json::from_value(wire).unwrap();
        assert_eq!(back, settings);
    }
}
