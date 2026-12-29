//! STT streaming config builder (registry built-ins + custom wire profile).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::{invalid_input, missing_secret};
use crate::error::{AppError, ErrorCode};
use crate::Registry;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SttCustomStreamConfig {
    pub auth_type: String,
    pub auth_header: String,
    pub auth_prefix: String,
    pub query_params: String,
    pub extra_headers: String,
    pub audio_encoding: String,
    pub sample_rate: u32,
    pub frame_type: String,
    pub audio_template: String,
    pub init_message: String,
    pub init_after_marker: String,
    pub start_message: String,
    pub commit_message: String,
    pub wait_for_ready: bool,
    pub ready_marker: String,
    pub partial_accumulate: bool,
    pub partial_event_field: String,
    pub partial_event_value: String,
    pub partial_text_path: String,
    pub final_event_field: String,
    pub final_event_value: String,
    pub final_text_path: String,
    pub error_text_path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SttStreamSessionConfig {
    pub base_url: String,
    pub api_key: String,
    pub model: String,
    pub protocol: Option<String>,
    pub language: Option<String>,
    pub prompt: Option<String>,
    pub keywords: Vec<String>,
    pub custom: Option<SttCustomStreamConfig>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SttStreamDraft {
    pub provider_id: Option<String>,
    pub protocol: Option<String>,
    pub base_url: String,
    pub api_key: Option<String>,
    pub model: String,
    pub language: Option<String>,
    pub prompt: Option<String>,
    pub keywords: Vec<String>,
    pub custom: Option<SttCustomStreamConfig>,
}

fn var_ci(vars: &BTreeMap<String, String>, key: &str) -> Option<String> {
    vars.iter()
        .find(|(name, _)| name.eq_ignore_ascii_case(key))
        .map(|(_, value)| value.trim().to_string())
        .filter(|value| !value.is_empty())
}


/// Origin (`scheme://host[:port]`) of a streaming endpoint URL.
pub fn stream_endpoint_origin(base_url: &str) -> Option<String> {
    crate::secrets::origin_from_url(base_url)
}

/// The fixed streaming origin for a built-in STT provider (if it has one).
pub fn builtin_stream_origin(provider_id: &str) -> Option<String> {
    let registry = Registry::load().ok()?;
    let provider = registry
        .stt
        .providers
        .iter()
        .find(|provider| provider.id == provider_id)?;
    let base = provider.streaming_base_url.as_deref()?;
    stream_endpoint_origin(base)
}

pub fn validate_stream_url(raw: &str) -> Result<url::Url, AppError> {
    let url = url::Url::parse(raw.trim())
        .map_err(|error| invalid_input(format!("Invalid streaming URL: {error}")))?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err(invalid_input("Streaming URL must not include userinfo"));
    }
    let host = url
        .host_str()
        .ok_or_else(|| invalid_input("Streaming URL has no host"))?;
    match url.scheme() {
        "wss" => Ok(url),
        "ws" => {
            let loopback = host.eq_ignore_ascii_case("localhost")
                || host == "127.0.0.1"
                || host == "::1"
                || host == "[::1]";
            if loopback {
                Ok(url)
            } else {
                Err(invalid_input(
                    "Plain ws:// is only allowed for localhost/127.0.0.1",
                ))
            }
        }
        other => Err(invalid_input(format!(
            "Unsupported streaming URL scheme '{other}'"
        ))),
    }
}

pub fn build_builtin_stream_config(
    provider_id: &str,
    variables: &BTreeMap<String, String>,
    api_key_override: Option<&str>,
) -> Result<SttStreamSessionConfig, AppError> {
    let registry = Registry::load().map_err(|error| AppError::new(ErrorCode::Internal, error))?;
    let definition = registry
        .stt
        .provider_definition(provider_id)
        .ok_or_else(|| invalid_input(format!("'{provider_id}' is not a built-in STT provider")))?;

    let model_id =
        var_ci(variables, "model").unwrap_or_else(|| definition.default_model_id.clone());
    let model = registry.stt.model(provider_id, &model_id).ok_or_else(|| {
        invalid_input(format!(
            "Unsupported model '{model_id}' for {}",
            definition.display_name
        ))
    })?;
    let protocol = model.streaming_protocol.clone().ok_or_else(|| {
        invalid_input(format!(
            "{} ({}) does not support streaming",
            model.label, model.id
        ))
    })?;

    let provider = registry
        .stt
        .providers
        .iter()
        .find(|provider| provider.id == provider_id)
        .ok_or_else(|| invalid_input(format!("Unknown STT provider '{provider_id}'")))?;
    let base_url = provider
        .streaming_base_url
        .clone()
        .filter(|url| !url.trim().is_empty())
        .ok_or_else(|| invalid_input(format!("{provider_id} has no streaming base URL")))?;

    let api_key = api_key_override
        .map(str::trim)
        .filter(|key| !key.is_empty())
        .map(str::to_string)
        .or_else(|| var_ci(variables, "api_key"))
        .unwrap_or_default();
    if api_key.is_empty() {
        return Err(missing_secret(format!("{provider_id} API key is required")));
    }

    let language_mode =
        var_ci(variables, "stt_language_mode").unwrap_or_else(|| model.default_mode.clone());
    let language = if language_mode == "single" {
        Some(var_ci(variables, "stt_language").ok_or_else(|| {
            invalid_input(format!(
                "Select a language for {} ({})",
                model.label, model.id
            ))
        })?)
    } else if protocol == "deepgram" {
        Some("multi".to_string())
    } else {
        None
    };

    Ok(SttStreamSessionConfig {
        base_url,
        api_key,
        model: model_id,
        protocol: Some(protocol),
        language,
        prompt: var_ci(variables, "prompt"),
        keywords: vec![],
        custom: None,
    })
}

pub fn build_custom_stream_config(
    draft: &SttStreamDraft,
) -> Result<SttStreamSessionConfig, AppError> {
    if draft.base_url.trim().is_empty() {
        return Err(invalid_input("Streaming endpoint URL is required"));
    }
    validate_stream_url(&draft.base_url)?;
    if draft.model.trim().is_empty() {
        return Err(invalid_input("Streaming model is required"));
    }
    Ok(SttStreamSessionConfig {
        base_url: draft.base_url.trim().to_string(),
        api_key: draft.api_key.clone().unwrap_or_default(),
        model: draft.model.trim().to_string(),
        protocol: Some("custom".to_string()),
        language: draft.language.clone(),
        prompt: draft.prompt.clone(),
        keywords: draft.keywords.clone(),
        custom: Some(draft.custom.clone().unwrap_or_default()),
    })
}

pub fn resolve_stream_config(
    provider_id: Option<&str>,
    variables: &BTreeMap<String, String>,
    api_key_override: Option<&str>,
    draft: Option<&SttStreamDraft>,
) -> Result<SttStreamSessionConfig, AppError> {
    if let Some(draft) = draft {
        let protocol = draft
            .protocol
            .clone()
            .unwrap_or_else(|| "custom".to_string());
        if protocol == "custom" {
            let mut resolved_draft = draft.clone();
            if resolved_draft
                .api_key
                .as_deref()
                .map(str::trim)
                .unwrap_or("")
                .is_empty()
            {
                if let Some(key) = api_key_override
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                {
                    resolved_draft.api_key = Some(key.to_string());
                } else if let Some(key) = var_ci(variables, "api_key") {
                    resolved_draft.api_key = Some(key);
                }
            }
            return build_custom_stream_config(&resolved_draft);
        }
        validate_stream_url(&draft.base_url)?;
        if draft.model.trim().is_empty() {
            return Err(invalid_input("Streaming model is required"));
        }
        let key = api_key_override
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
            .or_else(|| {
                draft
                    .api_key
                    .clone()
                    .filter(|value| !value.trim().is_empty())
            })
            .or_else(|| var_ci(variables, "api_key"))
            .unwrap_or_default();
        if key.is_empty() {
            return Err(missing_secret("Streaming API key is required"));
        }
        return Ok(SttStreamSessionConfig {
            base_url: draft.base_url.trim().to_string(),
            api_key: key,
            model: draft.model.trim().to_string(),
            protocol: Some(protocol),
            language: draft.language.clone(),
            prompt: draft.prompt.clone(),
            keywords: draft.keywords.clone(),
            custom: draft.custom.clone(),
        });
    }
    let provider_id = provider_id
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .ok_or_else(|| invalid_input("Streaming provider id is required"))?;
    build_builtin_stream_config(provider_id, variables, api_key_override)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Registry;

    fn vars(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    #[test]
    fn six_builtin_streaming_providers_match_registry_protocols() {
        let registry = Registry::builtin();
        let expected = [
            ("deepgram-stt", "deepgram"),
            ("elevenlabs-stt", "elevenlabs"),
            ("openai-whisper", "openai"),
            ("assemblyai-stt", "assemblyai"),
            ("gemini-stt", "gemini"),
            ("sarvam-stt", "sarvam"),
        ];
        for (id, protocol) in expected {
            let model = registry.stt.default_model(id).expect("default model");
            let config =
                build_builtin_stream_config(id, &vars(&[("model", &model.id)]), Some("test-key"))
                    .unwrap();
            assert_eq!(config.protocol.as_deref(), Some(protocol), "{id}");
            assert_eq!(config.model, model.id);
            assert!(!config.base_url.is_empty());
            assert_eq!(config.api_key, "test-key");
            let provider = registry
                .stt
                .providers
                .iter()
                .find(|provider| provider.id == id)
                .unwrap();
            assert_eq!(
                config.base_url,
                provider.streaming_base_url.clone().unwrap()
            );
        }
    }

    #[test]
    fn builtin_https_registry_url_is_accepted_while_custom_draft_stays_ws_strict() {
        let builtin = resolve_stream_config(
            Some("deepgram-stt"),
            &vars(&[("model", "nova-3")]),
            Some("k"),
            None,
        )
        .expect("built-in HTTPS registry URL is accepted");
        assert_eq!(builtin.base_url, "https://api.deepgram.com");

        let custom_https = SttStreamDraft {
            protocol: Some("custom".to_string()),
            base_url: "https://stt.example.com".to_string(),
            model: "m".to_string(),
            ..Default::default()
        };
        assert!(
            resolve_stream_config(Some("sarvam-stt"), &vars(&[]), Some("k"), Some(&custom_https))
                .is_err(),
            "custom drafts still reject plain https"
        );
    }

    #[test]
    fn deepgram_auto_uses_multi_and_single_uses_selected_language() {
        let auto = build_builtin_stream_config("deepgram-stt", &vars(&[]), Some("k")).unwrap();
        assert_eq!(auto.language.as_deref(), Some("multi"));
        let single = build_builtin_stream_config(
            "deepgram-stt",
            &vars(&[("stt_language_mode", "single"), ("stt_language", "ur")]),
            Some("k"),
        )
        .unwrap();
        assert_eq!(single.language.as_deref(), Some("ur"));
        assert!(build_builtin_stream_config(
            "deepgram-stt",
            &vars(&[("stt_language_mode", "single")]),
            Some("k")
        )
        .is_err());
        assert!(build_builtin_stream_config("openai-whisper", &vars(&[]), Some("")).is_err());
        assert!(build_builtin_stream_config("groq", &vars(&[]), Some("k")).is_err());
    }

    #[test]
    fn custom_draft_round_trips_wire_config_and_enforces_url_policy() {
        let custom = SttCustomStreamConfig {
            auth_type: "header".into(),
            auth_header: "Authorization".into(),
            auth_prefix: "Bearer".into(),
            audio_encoding: "pcm_s16le".into(),
            sample_rate: 16000,
            frame_type: "binary".into(),
            partial_text_path: "partial".into(),
            final_text_path: "final".into(),
            ..Default::default()
        };
        let draft = SttStreamDraft {
            provider_id: Some("custom-stt".into()),
            protocol: Some("custom".into()),
            base_url: "wss://api.example.com/stt".into(),
            api_key: Some("custom-key".into()),
            model: "custom-model".into(),
            custom: Some(custom.clone()),
            ..Default::default()
        };
        let config = build_custom_stream_config(&draft).unwrap();
        assert_eq!(config.protocol.as_deref(), Some("custom"));
        assert_eq!(config.base_url, "wss://api.example.com/stt");
        assert_eq!(config.api_key, "custom-key");
        assert_eq!(config.custom, Some(custom));

        assert!(validate_stream_url("ws://localhost:9000/ws").is_ok());
        assert!(validate_stream_url("ws://127.0.0.1:9000/ws").is_ok());
        assert!(validate_stream_url("ws://api.example.com/ws").is_err());
        assert!(validate_stream_url("http://localhost:9000/ws").is_err());
        assert!(validate_stream_url("wss://user:pw@api.example.com/ws").is_err());
    }
}

#[cfg(test)]
mod origin_tests {
    use super::*;

    #[test]
    fn custom_draft_key_comes_from_override_or_variables() {
        let draft = SttStreamDraft {
            protocol: Some("custom".to_string()),
            base_url: "wss://stt.example.com/ws".to_string(),
            model: "m".to_string(),
            ..Default::default()
        };
        let vars = BTreeMap::from([("api_key".to_string(), "VARKEY".to_string())]);
        let with_override =
            resolve_stream_config(None, &vars, Some("OVERRIDE"), Some(&draft)).unwrap();
        assert_eq!(with_override.api_key, "OVERRIDE");
        let from_vars = resolve_stream_config(None, &vars, None, Some(&draft)).unwrap();
        assert_eq!(from_vars.api_key, "VARKEY");
        assert_eq!(
            stream_endpoint_origin("wss://stt.example.com/ws").as_deref(),
            Some("wss://stt.example.com")
        );
        assert_eq!(
            stream_endpoint_origin("wss://stt.example.com:8443/ws").as_deref(),
            Some("wss://stt.example.com:8443")
        );
    }
}

