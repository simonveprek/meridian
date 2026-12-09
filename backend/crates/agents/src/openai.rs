//! Minimal `OpenAI` Responses API client (structured outputs + function calling).
//!
//! With `LLM_PROVIDER=codex` the same structured calls go through the Codex CLI (`codex exec`),
//! which is signed in with a `ChatGPT` account, so no API key is needed.

use std::time::Duration;

use serde_json::{Value, json};

#[derive(Debug, Clone)]
pub struct OpenAiConfig {
    pub api_key: Option<String>,
    pub base_url: String,
    /// Model for the event interpreter and the analyst.
    pub model: String,
    /// Model for economic agents.
    pub agent_model: String,
    /// `minimal` / `low` / `medium` / `high`; `None` omits the parameter.
    pub reasoning_effort: Option<String>,
    pub timeout: Duration,
    pub max_concurrency: usize,
    /// Path of the Codex CLI. When set, calls run through `codex exec` instead of the HTTP API.
    pub codex_bin: Option<String>,
    /// Let the economic agents call Codex too. Off by default: one adaptive run makes ~130 calls,
    /// which exhausts a `ChatGPT` plan's usage limit. The interpreter and analyst always use it.
    pub codex_agents: bool,
}

/// Agent model name reported when LLM agents are switched off for the Codex provider.
pub const RULES_ONLY: &str = "rule-based";

/// Model name reported when Codex picks its own default model.
pub const CODEX_DEFAULT_MODEL: &str = "codex-default";

impl Default for OpenAiConfig {
    fn default() -> Self {
        Self {
            api_key: None,
            base_url: "https://api.openai.com/v1".into(),
            model: "gpt-5.6-sol".into(),
            agent_model: "gpt-5.6-sol".into(),
            reasoning_effort: Some("low".into()),
            timeout: Duration::from_secs(60),
            max_concurrency: 8,
            codex_bin: None,
            codex_agents: false,
        }
    }
}

impl OpenAiConfig {
    /// Read `OPENAI_*` environment variables, falling back to defaults.
    pub fn from_env() -> Self {
        let d = Self::default();
        let var = |k: &str| std::env::var(k).ok().filter(|v| !v.trim().is_empty());
        let codex_bin = match var("LLM_PROVIDER").as_deref() {
            Some("codex" | "chatgpt") => Some(var("CODEX_BIN").unwrap_or_else(|| "codex".into())),
            _ => None,
        };
        let model = if codex_bin.is_some() {
            var("CODEX_MODEL").unwrap_or_else(|| CODEX_DEFAULT_MODEL.into())
        } else {
            var("OPENAI_MODEL").unwrap_or(d.model)
        };
        Self {
            api_key: var("OPENAI_API_KEY"),
            base_url: var("OPENAI_BASE_URL")
                .unwrap_or(d.base_url)
                .trim_end_matches('/')
                .to_string(),
            codex_agents: var("CODEX_AGENTS").is_some_and(|v| v == "1" || v == "true"),
            agent_model: if codex_bin.is_some() {
                if var("CODEX_AGENTS").is_some_and(|v| v == "1" || v == "true") {
                    model.clone()
                } else {
                    RULES_ONLY.into()
                }
            } else {
                var("OPENAI_AGENT_MODEL").unwrap_or_else(|| model.clone())
            },
            codex_bin,
            model,
            reasoning_effort: match var("OPENAI_REASONING_EFFORT").as_deref() {
                Some("none" | "off") => None,
                Some(v) => Some(v.to_string()),
                None => d.reasoning_effort,
            },
            timeout: var("OPENAI_TIMEOUT_SECS")
                .and_then(|v| v.parse().ok())
                .map_or(d.timeout, Duration::from_secs),
            max_concurrency: var("OPENAI_MAX_CONCURRENCY")
                .and_then(|v| v.parse().ok())
                .unwrap_or(d.max_concurrency),
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum LlmError {
    #[error("OPENAI_API_KEY is not configured")]
    NotConfigured,
    #[error("request timed out after {0:?}")]
    Timeout(Duration),
    #[error("transport error: {0}")]
    Transport(String),
    #[error("OpenAI API returned {status}: {body}")]
    Api { status: u16, body: String },
    #[error("malformed model output: {0}")]
    Malformed(String),
}

/// A function call requested by the model.
#[derive(Debug, Clone)]
pub struct FunctionCall {
    pub call_id: String,
    pub name: String,
    pub arguments: String,
}

#[derive(Debug, Clone)]
pub struct Response {
    pub id: String,
    pub raw: Value,
}

impl Response {
    pub fn function_calls(&self) -> Vec<FunctionCall> {
        self.raw["output"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|item| item["type"] == "function_call")
            .map(|item| FunctionCall {
                call_id: item["call_id"].as_str().unwrap_or_default().to_string(),
                name: item["name"].as_str().unwrap_or_default().to_string(),
                arguments: item["arguments"].as_str().unwrap_or("{}").to_string(),
            })
            .collect()
    }

    /// Concatenated text of all output messages.
    pub fn output_text(&self) -> String {
        if let Some(t) = self.raw["output_text"].as_str() {
            return t.to_string();
        }
        let mut out = String::new();
        for item in self.raw["output"].as_array().into_iter().flatten() {
            if item["type"] == "message" {
                for c in item["content"].as_array().into_iter().flatten() {
                    if let Some(t) = c["text"].as_str() {
                        out.push_str(t);
                    }
                }
            }
        }
        out
    }

    pub fn usage(&self) -> Value {
        self.raw["usage"].clone()
    }
}

#[derive(Debug, Clone)]
pub struct OpenAiClient {
    http: reqwest::Client,
    pub config: OpenAiConfig,
}

impl OpenAiClient {
    pub fn new(config: OpenAiConfig) -> Self {
        let http = reqwest::Client::builder()
            .timeout(config.timeout)
            .connect_timeout(Duration::from_secs(10))
            .build()
            .unwrap_or_default();
        Self { http, config }
    }

    pub const fn is_configured(&self) -> bool {
        self.config.api_key.is_some() || self.config.codex_bin.is_some()
    }

    /// True when calls go through the Codex CLI (no function calling, structured output only).
    pub const fn uses_codex(&self) -> bool {
        self.config.codex_bin.is_some()
    }

    /// One structured call through `codex exec`: the prompt on stdin, the reply constrained by
    /// `--output-schema`. Codex runs read-only in an empty directory and is killed on timeout.
    async fn codex_structured(
        &self,
        bin: &str,
        model: &str,
        instructions: &str,
        input: &Value,
        schema: &Value,
    ) -> Result<(Value, Response), LlmError> {
        use tokio::io::AsyncWriteExt;

        static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("cascade-codex-{}-{n}", std::process::id()));
        let io = |e: std::io::Error| LlmError::Transport(format!("codex: {e}"));
        tokio::fs::create_dir_all(&dir).await.map_err(io)?;
        let schema_path = dir.join("schema.json");
        let out_path = dir.join("reply.json");
        tokio::fs::write(&schema_path, schema.to_string())
            .await
            .map_err(io)?;

        let input_text = input
            .as_str()
            .map_or_else(|| input.to_string(), str::to_string);
        let prompt = format!(
            "{instructions}\n\nDo not run commands, read files or use any tools. Everything you need is below. \
             Reply with only the JSON object required by the output schema.\n\n{input_text}"
        );

        let mut cmd = tokio::process::Command::new(bin);
        cmd.arg("exec")
            .args([
                "--sandbox",
                "read-only",
                "--skip-git-repo-check",
                "--ephemeral",
                "--ignore-rules",
            ])
            .arg("--output-schema")
            .arg(&schema_path)
            .arg("-o")
            .arg(&out_path)
            .arg("-C")
            .arg(&dir);
        if let Some(effort) = &self.config.reasoning_effort {
            cmd.arg("-c")
                .arg(format!("model_reasoning_effort={effort}"));
        }
        if model != CODEX_DEFAULT_MODEL {
            cmd.arg("-m").arg(model);
        }
        cmd.arg("-")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);

        let run = async {
            let mut child = cmd.spawn().map_err(io)?;
            if let Some(mut stdin) = child.stdin.take() {
                stdin.write_all(prompt.as_bytes()).await.map_err(io)?;
            }
            child.wait_with_output().await.map_err(io)
        };
        let result = tokio::time::timeout(self.config.timeout, run).await;
        let reply = tokio::fs::read_to_string(&out_path).await;
        let _ = tokio::fs::remove_dir_all(&dir).await;

        let output = result.map_err(|_| LlmError::Timeout(self.config.timeout))??;
        if !output.status.success() {
            let err = String::from_utf8_lossy(&output.stderr);
            let tail: String = err
                .chars()
                .rev()
                .take(600)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect();
            return Err(LlmError::Api {
                status: 502,
                body: format!("codex exited with {}: {tail}", output.status),
            });
        }
        let text = reply.map_err(|e| LlmError::Malformed(format!("codex wrote no reply: {e}")))?;
        let parsed: Value = serde_json::from_str(text.trim()).map_err(|e| {
            LlmError::Malformed(format!(
                "{e}: {}",
                text.chars().take(300).collect::<String>()
            ))
        })?;
        let raw = json!({ "output_text": text, "usage": null, "provider": "codex" });
        Ok((
            parsed,
            Response {
                id: format!("codex-{n}"),
                raw,
            },
        ))
    }

    /// Add the reasoning parameter when configured.
    pub fn with_reasoning(&self, mut body: Value) -> Value {
        if let Some(effort) = &self.config.reasoning_effort {
            body["reasoning"] = json!({ "effort": effort });
        }
        body
    }

    /// POST /responses.
    pub async fn create_response(&self, body: &Value) -> Result<Response, LlmError> {
        let key = self
            .config
            .api_key
            .as_deref()
            .ok_or(LlmError::NotConfigured)?;
        let url = format!("{}/responses", self.config.base_url);
        let res = self
            .http
            .post(&url)
            .bearer_auth(key)
            .json(body)
            .send()
            .await
            .map_err(|e| {
                if e.is_timeout() {
                    LlmError::Timeout(self.config.timeout)
                } else {
                    LlmError::Transport(e.to_string())
                }
            })?;
        let status = res.status();
        let text = res
            .text()
            .await
            .map_err(|e| LlmError::Transport(e.to_string()))?;
        if !status.is_success() {
            return Err(LlmError::Api {
                status: status.as_u16(),
                body: text.chars().take(800).collect(),
            });
        }
        let raw: Value =
            serde_json::from_str(&text).map_err(|e| LlmError::Malformed(e.to_string()))?;
        if raw["status"] == "failed" || raw["status"] == "incomplete" {
            let detail = if raw["error"].is_null() {
                raw["incomplete_details"].clone()
            } else {
                raw["error"].clone()
            };
            return Err(LlmError::Malformed(format!(
                "response {}: {detail}",
                raw["status"]
            )));
        }
        let id = raw["id"].as_str().unwrap_or_default().to_string();
        Ok(Response { id, raw })
    }

    /// One-shot structured output with a strict JSON schema; returns the parsed JSON.
    pub async fn structured(
        &self,
        model: &str,
        instructions: &str,
        input: Value,
        schema_name: &str,
        schema: Value,
        max_output_tokens: u32,
    ) -> Result<(Value, Response), LlmError> {
        if let Some(bin) = self.config.codex_bin.clone() {
            return self
                .codex_structured(&bin, model, instructions, &input, &schema)
                .await;
        }
        let body = self.with_reasoning(json!({
            "model": model,
            "instructions": instructions,
            "input": input,
            "max_output_tokens": max_output_tokens,
            "store": false,
            "text": { "format": { "type": "json_schema", "name": schema_name, "strict": true, "schema": schema } }
        }));
        let res = self.create_response(&body).await?;
        let text = res.output_text();
        let parsed: Value = serde_json::from_str(&text).map_err(|e| {
            LlmError::Malformed(format!(
                "{e}: {}",
                text.chars().take(300).collect::<String>()
            ))
        })?;
        Ok((parsed, res))
    }
}
