//! Shared AI/STT registry loaded from `src-tauri/shared/*.json`.
//!
//! The JSON files are the single source of truth: TypeScript imports the same
//! files in `src/config/*.ts`. Embedding them with `include_str!` keeps the
//! native binary self-contained and guarantees parity with the version of the
//! data compiled into the WebView bundle.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

pub const AI_PROVIDERS_JSON: &str = include_str!("../../../shared/ai-providers.json");
pub const STT_PROVIDERS_JSON: &str = include_str!("../../../shared/stt-providers.json");
pub const MODEL_LIST_OVERRIDES_JSON: &str =
    include_str!("../../../shared/model-list-overrides.json");

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProvider {
    pub id: String,
    pub curl: String,
    #[serde(default)]
    pub response_content_path: String,
    #[serde(default)]
    pub streaming: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AiProvidersFile {
    providers: Vec<AiProvider>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelListFilter {
    pub path: String,
    pub includes: String,
}

fn default_list_path() -> String {
    "data".to_string()
}

fn default_id_path() -> String {
    "id".to_string()
}

/// Data descriptor replacing the old TypeScript URL functions.
///
/// `url` is a plain string and is never interpolated with a secret; providers
/// that need header auth name the header in `api_key_header` (Gemini uses
/// `x-goog-api-key` against the models endpoint).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelListOverride {
    pub url: String,
    #[serde(default)]
    pub api_key_header: Option<String>,
    #[serde(default = "default_list_path")]
    pub list_path: String,
    #[serde(default = "default_id_path")]
    pub id_path: String,
    #[serde(default)]
    pub strip_prefix: Option<String>,
    #[serde(default)]
    pub filter: Option<ModelListFilter>,
}

/// Evaluated model-list request descriptor with defaults applied.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedModelList {
    pub url: String,
    pub api_key_header: Option<String>,
    pub list_path: String,
    pub id_path: String,
    pub strip_prefix: Option<String>,
    pub filter: Option<ModelListFilter>,
}

impl ModelListOverride {
    /// Evaluates the data descriptor. No key is ever placed in the URL; auth
    /// headers are applied by the caller from `api_key_header`.
    pub fn evaluate(&self) -> ResolvedModelList {
        ResolvedModelList {
            url: self.url.clone(),
            api_key_header: self.api_key_header.clone(),
            list_path: self.list_path.clone(),
            id_path: self.id_path.clone(),
            strip_prefix: self.strip_prefix.clone(),
            filter: self.filter.clone(),
        }
    }
}

/// Resolution of a provider id against `MODEL_LIST_OVERRIDES`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ModelListResolution<'a> {
    /// Explicit descriptor override for this provider.
    Override(&'a ModelListOverride),
    /// Explicit `null`: provider exposes no model-list endpoint.
    Unsupported,
    /// No entry: derive an OpenAI-compatible models URL from the chat template.
    Default,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ModelListOverridesFile {
    overrides: BTreeMap<String, Option<ModelListOverride>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SttCapabilityStatus {
    Tested,
    Documented,
    Unsupported,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SttCapability {
    pub status: SttCapabilityStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SttModelCapabilities {
    pub language_detection: SttCapability,
    pub multilingual_transcription: SttCapability,
    pub code_switching: SttCapability,
    pub urdu: SttCapability,
    pub native_script: SttCapability,
    pub streaming: SttCapability,
    pub interim_results: SttCapability,
    pub diarization: SttCapability,
    pub word_timestamps: SttCapability,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SttAdvancedParamOption {
    pub label: String,
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SttAdvancedParam {
    pub key: String,
    pub label: String,
    pub description: String,
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placeholder: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub options: Option<Vec<SttAdvancedParamOption>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SttProvider {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub curl: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub streaming_base_url: Option<String>,
    #[serde(default)]
    pub response_content_path: String,
    #[serde(default)]
    pub streaming: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SttModelRaw {
    id: String,
    provider_id: String,
    label: String,
    #[serde(default)]
    legacy: bool,
    #[serde(default)]
    streaming_protocol: Option<String>,
    language_table: String,
    language_modes: Vec<String>,
    default_mode: String,
    #[serde(default)]
    default_language: Option<String>,
    #[serde(default)]
    language_list_verified: Option<bool>,
    #[serde(default)]
    language_note: Option<String>,
    capabilities: SttModelCapabilities,
    #[serde(default)]
    advanced_params: Option<Vec<SttAdvancedParam>>,
    #[serde(default)]
    note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SttModelDefinition {
    pub id: String,
    pub provider_id: String,
    pub label: String,
    #[serde(default)]
    pub legacy: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub streaming_protocol: Option<String>,
    pub language_table: String,
    pub languages: Vec<String>,
    pub language_modes: Vec<String>,
    pub default_mode: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_language: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language_list_verified: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language_note: Option<String>,
    pub capabilities: SttModelCapabilities,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub advanced_params: Option<Vec<SttAdvancedParam>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

impl From<(SttModelRaw, Vec<String>)> for SttModelDefinition {
    fn from((raw, languages): (SttModelRaw, Vec<String>)) -> Self {
        Self {
            id: raw.id,
            provider_id: raw.provider_id,
            label: raw.label,
            legacy: raw.legacy,
            streaming_protocol: raw.streaming_protocol,
            language_table: raw.language_table,
            languages,
            language_modes: raw.language_modes,
            default_mode: raw.default_mode,
            default_language: raw.default_language,
            language_list_verified: raw.language_list_verified,
            language_note: raw.language_note,
            capabilities: raw.capabilities,
            advanced_params: raw.advanced_params,
            note: raw.note,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SttProviderDefinition {
    pub provider_id: String,
    pub display_name: String,
    pub default_model_id: String,
    pub visible_credential_variables: Vec<String>,
    pub models: Vec<SttModelDefinition>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SttProviderDefinitionRaw {
    provider_id: String,
    display_name: String,
    default_model_id: String,
    #[serde(default)]
    visible_credential_variables: Vec<String>,
    models: Vec<SttModelRaw>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SttProvidersFileRaw {
    languages: BTreeMap<String, Vec<String>>,
    providers: Vec<SttProvider>,
    provider_definitions: Vec<SttProviderDefinitionRaw>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SttRegistry {
    pub language_tables: BTreeMap<String, Vec<String>>,
    pub providers: Vec<SttProvider>,
    pub provider_definitions: Vec<SttProviderDefinition>,
}

impl SttRegistry {
    pub fn provider_definition(&self, provider_id: &str) -> Option<&SttProviderDefinition> {
        self.provider_definitions
            .iter()
            .find(|definition| definition.provider_id == provider_id)
    }

    pub fn model(&self, provider_id: &str, model_id: &str) -> Option<&SttModelDefinition> {
        self.provider_definition(provider_id)?
            .models
            .iter()
            .find(|model| model.id == model_id)
    }

    pub fn default_model(&self, provider_id: &str) -> Option<&SttModelDefinition> {
        let definition = self.provider_definition(provider_id)?;
        definition
            .models
            .iter()
            .find(|model| model.id == definition.default_model_id)
            .or_else(|| definition.models.first())
    }
}

/// Complete shared AI/STT registry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Registry {
    pub ai_providers: Vec<AiProvider>,
    pub stt: SttRegistry,
    pub model_list_overrides: BTreeMap<String, Option<ModelListOverride>>,
}

impl Registry {
    pub fn load() -> Result<Self, String> {
        let ai_file: AiProvidersFile = serde_json::from_str(AI_PROVIDERS_JSON)
            .map_err(|error| format!("ai-providers.json: {error}"))?;
        let overrides_file: ModelListOverridesFile =
            serde_json::from_str(MODEL_LIST_OVERRIDES_JSON)
                .map_err(|error| format!("model-list-overrides.json: {error}"))?;
        let stt_file: SttProvidersFileRaw = serde_json::from_str(STT_PROVIDERS_JSON)
            .map_err(|error| format!("stt-providers.json: {error}"))?;

        let SttProvidersFileRaw {
            languages,
            providers,
            provider_definitions,
        } = stt_file;

        let mut resolved_definitions = Vec::with_capacity(provider_definitions.len());
        for definition in provider_definitions {
            let mut models = Vec::with_capacity(definition.models.len());
            for raw_model in definition.models {
                let table = raw_model.language_table.clone();
                let languages = languages.get(&table).cloned().ok_or_else(|| {
                    format!(
                        "stt-providers.json: model {}/{} references missing language table {table}",
                        raw_model.provider_id, raw_model.id
                    )
                })?;
                models.push(SttModelDefinition::from((raw_model, languages)));
            }
            resolved_definitions.push(SttProviderDefinition {
                provider_id: definition.provider_id,
                display_name: definition.display_name,
                default_model_id: definition.default_model_id,
                visible_credential_variables: definition.visible_credential_variables,
                models,
            });
        }

        Ok(Self {
            ai_providers: ai_file.providers,
            stt: SttRegistry {
                language_tables: languages,
                providers,
                provider_definitions: resolved_definitions,
            },
            model_list_overrides: overrides_file.overrides,
        })
    }

    /// Loads the embedded registry; panics only if the compiled-in JSON is
    /// invalid (covered by unit tests).
    pub fn builtin() -> Self {
        Self::load().expect("embedded shared AI/STT registry is valid")
    }

    pub fn ai_provider(&self, id: &str) -> Option<&AiProvider> {
        self.ai_providers.iter().find(|provider| provider.id == id)
    }

    pub fn model_list_resolution(&self, provider_id: &str) -> ModelListResolution<'_> {
        match self.model_list_overrides.get(provider_id) {
            Some(Some(descriptor)) => ModelListResolution::Override(descriptor),
            Some(None) => ModelListResolution::Unsupported,
            None => ModelListResolution::Default,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CANONICAL_AI_PROVIDER_IDS: &[&str] = &[
        "openai",
        "claude",
        "grok",
        "gemini",
        "mistral",
        "cohere",
        "groq",
        "perplexity",
        "openrouter",
        "ollama",
    ];

    const CANONICAL_STT_PROVIDER_IDS: &[&str] = &[
        "deepgram-stt",
        "elevenlabs-stt",
        "openai-whisper",
        "assemblyai-stt",
        "gemini-stt",
        "sarvam-stt",
        "groq",
    ];

    const CANONICAL_STT_PROTOCOLS: &[(&str, &str, Option<&str>)] = &[
        ("deepgram-stt", "nova-3", Some("deepgram")),
        ("deepgram-stt", "nova-2", Some("deepgram")),
        ("elevenlabs-stt", "scribe_v3_live", Some("elevenlabs")),
        ("elevenlabs-stt", "scribe_v2_realtime", Some("elevenlabs")),
        ("openai-whisper", "gpt-live-transcribe", Some("openai")),
        ("openai-whisper", "gpt-4o-transcribe", Some("openai")),
        (
            "assemblyai-stt",
            "assemblyai-stt-3-7-realtime",
            Some("assemblyai"),
        ),
        ("assemblyai-stt", "universal-3-6-pro", Some("assemblyai")),
        ("gemini-stt", "gemini-transcribe-live-1", Some("gemini")),
        (
            "gemini-stt",
            "gemini-3.5-transcribe-live",
            Some("gemini"),
        ),
        ("sarvam-stt", "saaras:v4", Some("sarvam")),
        ("groq", "whisper-large-v3-turbo", None),
        ("groq", "whisper-large-v3", None),
    ];

    #[test]
    fn loads_ai_providers_with_camel_case_fields() {
        let registry = Registry::load().expect("registry loads");
        let ids: Vec<&str> = registry
            .ai_providers
            .iter()
            .map(|provider| provider.id.as_str())
            .collect();
        assert_eq!(ids, CANONICAL_AI_PROVIDER_IDS);

        let openai = registry.ai_provider("openai").expect("openai exists");
        assert!(openai.curl.contains("https://api.openai.com/v1/chat/completions"));
        assert!(openai.curl.contains("{{API_KEY}}"));
        assert_eq!(openai.response_content_path, "choices[0].message.content");
        assert!(openai.streaming);

        let serialized = serde_json::to_value(openai).unwrap();
        assert_eq!(serialized["responseContentPath"], "choices[0].message.content");
        assert_eq!(serialized["streaming"], true);
    }

    #[test]
    fn loads_stt_providers_models_languages_and_protocols() {
        let registry = Registry::load().expect("registry loads");
        let provider_ids: Vec<&str> = registry
            .stt
            .providers
            .iter()
            .map(|provider| provider.id.as_str())
            .collect();
        let definition_ids: Vec<&str> = registry
            .stt
            .provider_definitions
            .iter()
            .map(|definition| definition.provider_id.as_str())
            .collect();
        assert_eq!(provider_ids, CANONICAL_STT_PROVIDER_IDS);
        assert_eq!(definition_ids, CANONICAL_STT_PROVIDER_IDS);

        let mut tuples: Vec<(String, String, Option<String>)> = Vec::new();
        for definition in &registry.stt.provider_definitions {
            for model in &definition.models {
                tuples.push((
                    definition.provider_id.clone(),
                    model.id.clone(),
                    model.streaming_protocol.clone(),
                ));
            }
        }
        let expected: Vec<(String, String, Option<String>)> = CANONICAL_STT_PROTOCOLS
            .iter()
            .map(|(provider, model, protocol)| {
                (
                    (*provider).to_string(),
                    (*model).to_string(),
                    protocol.map(str::to_string),
                )
            })
            .collect();
        assert_eq!(tuples, expected);

        let nova3 = registry.stt.model("deepgram-stt", "nova-3").unwrap();
        assert!(nova3.languages.iter().any(|code| code == "ur"));
        assert!(nova3.language_table == "deepgramNova3Monolingual");
        assert_eq!(nova3.capabilities.urdu.status, SttCapabilityStatus::Documented);

        let gemini = registry
            .stt
            .model("gemini-stt", "gemini-transcribe-live-1")
            .unwrap();
        assert!(!gemini.languages.iter().any(|code| code == "ur"));

        let legacy_aai = registry
            .stt
            .model("assemblyai-stt", "universal-3-6-pro")
            .unwrap();
        assert!(legacy_aai.legacy);
        assert_eq!(
            legacy_aai.languages,
            vec!["en", "es", "fr", "de", "it", "pt"]
        );

        let groq_provider = registry
            .stt
            .providers
            .iter()
            .find(|provider| provider.id == "groq")
            .unwrap();
        assert!(groq_provider.streaming_base_url.is_none());
        assert!(groq_provider.curl.contains("/audio/transcriptions"));

        let default_nova = registry.stt.default_model("deepgram-stt").unwrap();
        assert_eq!(default_nova.id, "nova-3");

        let serialized = serde_json::to_value(default_nova).unwrap();
        assert!(serialized.get("streamingProtocol").is_some());
        assert!(serialized.get("languageModes").is_some());
        assert!(serialized.get("languageTable").is_some());
        assert!(serialized.get("defaultLanguage").is_some());
        assert_eq!(serialized["capabilities"]["languageDetection"]["status"], "documented");
    }

    #[test]
    fn evaluates_model_list_override_descriptors() {
        let registry = Registry::load().expect("registry loads");

        let ModelListResolution::Override(gemini) = registry.model_list_resolution("gemini") else {
            panic!("gemini must have an override descriptor");
        };
        assert_eq!(
            gemini.url,
            "https://generativelanguage.googleapis.com/v1beta/models"
        );
        assert_eq!(gemini.api_key_header.as_deref(), Some("x-goog-api-key"));
        assert!(!gemini.url.contains("?key=") && !gemini.url.contains("&key="));

        let evaluated = gemini.evaluate();
        assert_eq!(evaluated.url, gemini.url);
        assert_eq!(evaluated.api_key_header.as_deref(), Some("x-goog-api-key"));
        assert_eq!(evaluated.list_path, "models");
        assert_eq!(evaluated.id_path, "name");
        assert_eq!(evaluated.strip_prefix.as_deref(), Some("models/"));
        let filter = evaluated.filter.expect("gemini filter");
        assert_eq!(filter.path, "supportedGenerationMethods");
        assert_eq!(filter.includes, "generateContent");

        let ModelListResolution::Override(cohere) = registry.model_list_resolution("cohere") else {
            panic!("cohere must have an override descriptor");
        };
        assert_eq!(cohere.url, "https://api.cohere.ai/v1/models");
        assert_eq!(cohere.api_key_header, None);

        assert_eq!(
            registry.model_list_resolution("perplexity"),
            ModelListResolution::Unsupported
        );
        assert_eq!(
            registry.model_list_resolution("openai"),
            ModelListResolution::Default
        );

        // Descriptor JSON uses camelCase field names.
        let serialized = serde_json::to_value(gemini).unwrap();
        assert_eq!(serialized["apiKeyHeader"], "x-goog-api-key");
        assert_eq!(serialized["listPath"], "models");
        assert_eq!(serialized["idPath"], "name");
        assert_eq!(serialized["stripPrefix"], "models/");
        assert_eq!(serialized["filter"]["path"], "supportedGenerationMethods");

        let parsed: ModelListOverride = serde_json::from_value(serde_json::json!({
            "url": "https://example.test/v1/models",
            "apiKeyHeader": "x-api-key",
            "listPath": "data",
            "idPath": "id"
        }))
        .unwrap();
        assert_eq!(parsed.api_key_header.as_deref(), Some("x-api-key"));
    }

    #[test]
    fn builtin_matches_load() {
        assert_eq!(Registry::builtin(), Registry::load().unwrap());
    }
}
