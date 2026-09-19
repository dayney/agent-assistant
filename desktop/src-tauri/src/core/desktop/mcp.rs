use super::mcp_adapter::{resolve_target, McpNativeFormat};
use super::model::{
    CredentialConflict, McpPromotionResult, NativeMcpPromotionRequest, ProjectMcpPromotionRequest,
    PushMcpToAgentRequest, PushMcpToAgentResult, RuntimeDetail, SaveMcpRequest, SaveMcpResult,
    VerifyMcpInAgentRequest, VerifyMcpInAgentResult,
};
use super::rules::validate_project_root;
use super::snapshot::parse_native_mcp_body;
use super::Core;
use crate::core::{iox, mcp, paths, source};
use serde_json::{json, Map as JsonMap, Value};
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

impl Core {
    pub(crate) fn promote_project_mcp(
        &self,
        request: ProjectMcpPromotionRequest,
    ) -> Result<McpPromotionResult, String> {
        let project = validate_project_root(&request.project_path)?;
        if request.mcp_id.trim().is_empty() {
            return Err("MCP id is required".to_string());
        }
        self.with_lock(|| {
            let project_home = paths::project_home(&project);
            let project_canonical = source::load(&project_home)
                .map_err(|error| format!("load project MCP source: {error}"))?;
            let server = project_canonical
                .mcp_servers
                .iter()
                .find(|server| server.id == request.mcp_id)
                .ok_or_else(|| format!("project MCP {} was not found", request.mcp_id))?;
            self.promote_server(server)
        })
    }

    pub(crate) fn promote_native_mcp(
        &self,
        request: NativeMcpPromotionRequest,
    ) -> Result<McpPromotionResult, String> {
        if request.agent.trim().is_empty() || request.mcp_id.trim().is_empty() {
            return Err("native MCP agent and id are required".to_string());
        }
        self.with_lock(|| {
            let (spec, target) = resolve_target(&self.opts.native_root, &request.agent)?;
            let parser_agent = if spec.format == McpNativeFormat::Toml {
                "codex"
            } else if matches!(
                request.agent.as_str(),
                "antigravity" | "antigravity-ide" | "antigravity-cli"
            ) {
                "antigravity"
            } else {
                request.agent.as_str()
            };
            let body = fs::read_to_string(&target.physical_path)
                .map_err(|error| format!("read native MCP source: {error}"))?;
            let mut server = parse_native_mcp_body(parser_agent, &body)?
                .into_iter()
                .find(|server| server.id == request.mcp_id)
                .ok_or_else(|| format!("native MCP {} was not found", request.mcp_id))?;
            mcp::sanitize_imported_credentials(&mut server);
            self.promote_server(&server)
        })
    }

    /// 强制从原生配置文件导入 MCP 到母版。
    /// 与 `promote_native_mcp` 的区别：
    /// - 当母版中已存在同名 MCP 但内容不同时，**强制覆盖**（而非返回错误）。
    /// - 保留母版中已有的 description/recipe 等语义字段，仅更新运行时字段（command/url/args/env）。
    pub(crate) fn promote_native_mcp_force(
        &self,
        request: NativeMcpPromotionRequest,
    ) -> Result<McpPromotionResult, String> {
        if request.agent.trim().is_empty() || request.mcp_id.trim().is_empty() {
            return Err("native MCP agent and id are required".to_string());
        }
        self.with_lock(|| {
            let (spec, target) = resolve_target(&self.opts.native_root, &request.agent)?;
            let parser_agent = if spec.format == McpNativeFormat::Toml {
                "codex"
            } else if matches!(
                request.agent.as_str(),
                "antigravity" | "antigravity-ide" | "antigravity-cli"
            ) {
                "antigravity"
            } else {
                request.agent.as_str()
            };
            let body = fs::read_to_string(&target.physical_path)
                .map_err(|error| format!("read native MCP source: {error}"))?;
            let mut server = parse_native_mcp_body(parser_agent, &body)?
                .into_iter()
                .find(|server| server.id == request.mcp_id)
                .ok_or_else(|| format!("native MCP {} was not found", request.mcp_id))?;
            mcp::sanitize_imported_credentials(&mut server);
            self.promote_server_force(&server)
        })
    }

    fn promote_server(&self, server: &source::McpServer) -> Result<McpPromotionResult, String> {
        mcp::validate_global_promotion(server)?;
        let global = source::load(&self.opts.home)
            .map_err(|error| format!("load global MCP source: {error}"))?;
        if let Some(existing) = global
            .mcp_servers
            .iter()
            .find(|existing| existing.id == server.id)
        {
            if existing == server {
                return Ok(McpPromotionResult {
                    id: server.id.clone(),
                    path: self.mcp_path(&server.id),
                    status: "already-global".to_string(),
                });
            }
            return Err(format!(
                "global MCP {} already exists with different configuration",
                server.id
            ));
        }
        source::write_mcp_server(&self.opts.home, server)?;
        Ok(McpPromotionResult {
            id: server.id.clone(),
            path: self.mcp_path(&server.id),
            status: "promoted".to_string(),
        })
    }

    /// 强制写入母版，母版已存在时合并运行时字段。
    fn promote_server_force(
        &self,
        server: &source::McpServer,
    ) -> Result<McpPromotionResult, String> {
        mcp::validate_global_promotion(server)?;
        let global = source::load(&self.opts.home)
            .map_err(|error| format!("load global MCP source: {error}"))?;
        if let Some(existing) = global
            .mcp_servers
            .iter()
            .find(|existing| existing.id == server.id)
        {
            if existing == server {
                return Ok(McpPromotionResult {
                    id: server.id.clone(),
                    path: self.mcp_path(&server.id),
                    status: "already-global".to_string(),
                });
            }
            // 强制覆盖：保留语义字段，更新运行时字段
            let mut merged = existing.clone();
            if !server.command.is_empty() {
                merged.command = server.command.clone();
            }
            if !server.url.is_empty() {
                merged.url = server.url.clone();
            }
            if !server.args.is_empty() {
                merged.args = server.args.clone();
            }
            for (key, value) in &server.env {
                merged.env.insert(key.clone(), value.clone());
            }
            source::write_mcp_server(&self.opts.home, &merged)
                .map_err(|error| format!("force-write global MCP {}: {error}", server.id))?;
            return Ok(McpPromotionResult {
                id: server.id.clone(),
                path: self.mcp_path(&server.id),
                status: "force-imported".to_string(),
            });
        }
        // 母版中不存在，直接新建
        source::write_mcp_server(&self.opts.home, server)?;
        Ok(McpPromotionResult {
            id: server.id.clone(),
            path: self.mcp_path(&server.id),
            status: "promoted".to_string(),
        })
    }

    fn mcp_path(&self, id: &str) -> String {
        self.opts
            .home
            .join("mcp")
            .join(format!("{id}.toml"))
            .to_string_lossy()
            .to_string()
    }

    pub(crate) fn save_global_mcp(&self, request: SaveMcpRequest) -> Result<SaveMcpResult, String> {
        let id = request.mcp_id.trim();
        if id.is_empty() {
            return Err("mcp_id is required".to_string());
        }
        self.with_lock(|| {
            let global = source::load(&self.opts.home)
                .map_err(|error| format!("load global MCP source: {error}"))?;
            // 找到存量历史文件，保留未暴露字段（args/headers/runner/package 等）
            let mut server = global
                .mcp_servers
                .into_iter()
                .find(|s| s.id == id)
                .ok_or_else(|| format!("global MCP {id} not found"))?;
            // 覆写可编辑字段
            server.name = request.name;
            server.description = request.description;
            server.recipe = request.recipe;
            if !request.url.is_empty() && !mcp::is_display_placeholder(&request.url) {
                server.url = request.url;
            }
            if !request.command.is_empty() && !mcp::is_display_placeholder(&request.command) {
                server.command = request.command;
            }
            // 更新凭据：仅更改请求中显式传入的 key，不范围内的 key 保持不变
            // 凭据字段允许保存明文值，同步到 agent 配置时也以明文写入。
            for (key, value) in &request.env {
                if server.headers.contains_key(key) && !server.env.contains_key(key) {
                    server.headers.insert(key.clone(), value.clone());
                } else {
                    server.env.insert(key.clone(), value.clone());
                }
            }
            source::write_mcp_server(&self.opts.home, &server)
                .map_err(|error| format!("write global MCP {id}: {error}"))?;
            Ok(SaveMcpResult {
                id: id.to_string(),
                path: self.mcp_path(id),
            })
        })
    }

    /// 将全局 MCP 写入指定 Agent 的原生 JSON 配置文件（mcpServers 格式）。
    /// 将全局 MCP 写入指定 Agent 的原生配置文件。
    /// - JSON 格式 Agent（cursor/antigravity/gemini 等）：写入 mcpServers[id]
    /// - Codex：写入 TOML mcp_servers[id]
    pub(crate) fn push_mcp_to_agent(
        &self,
        request: PushMcpToAgentRequest,
    ) -> Result<PushMcpToAgentResult, String> {
        let id = request.mcp_id.trim();
        let agent = request.agent.trim();
        if id.is_empty() || agent.is_empty() {
            return Err("mcp_id and agent are required".to_string());
        }
        let (spec, target) = resolve_target(&self.opts.native_root, agent)?;
        self.with_lock(|| {
            let canonical =
                source::load(&self.opts.home).map_err(|e| format!("load canonical: {e}"))?;
            let server = canonical
                .mcp_servers
                .iter()
                .find(|s| s.id == id)
                .ok_or_else(|| format!("global MCP {id} not found"))?;

            let (was_present, body) = match spec.format {
                McpNativeFormat::Toml => {
                    let mut root = read_toml_config(&target.physical_path)?;
                    let was_present = merge_toml_mcp_entry(&mut root, id, server)?;
                    let body = toml::to_string_pretty(&root).map_err(|error| {
                        format!("serialize {}: {error}", target.physical_path.display())
                    })?;
                    (was_present, body)
                }
                McpNativeFormat::Json => {
                    let mut root = read_json_config(&target.physical_path)?;
                    let was_present = merge_json_mcp_entry(&mut root, id, server)?;
                    let body = serde_json::to_string_pretty(&root).map_err(|error| {
                        format!("serialize {}: {error}", target.physical_path.display())
                    })?;
                    (was_present, body)
                }
            };

            if let Some(parent) = target.physical_path.parent() {
                fs::create_dir_all(parent)
                    .map_err(|error| format!("create dir {}: {error}", parent.display()))?;
            }
            iox::atomic_write(&target.physical_path, body.as_bytes())
                .map_err(|error| format!("write {}: {error}", target.physical_path.display()))?;

            Ok(PushMcpToAgentResult {
                agent: agent.to_string(),
                path: format!("~/{}", target.logical_relative),
                physical_path: format!("~/{}", target.physical_relative),
                shared_target_id: target.shared_target_id,
                status: if was_present { "updated" } else { "written" }.to_string(),
            })
        })
    }

    /// 检查某个 MCP 是否已写入指定 Agent 的原生配置文件。
    pub(crate) fn verify_mcp_in_agent(
        &self,
        request: VerifyMcpInAgentRequest,
    ) -> Result<VerifyMcpInAgentResult, String> {
        let id = request.mcp_id.trim();
        let agent = request.agent.trim();
        if id.is_empty() || agent.is_empty() {
            return Err("mcp_id and agent are required".to_string());
        }
        let (spec, target) = resolve_target(&self.opts.native_root, agent)?;
        let path_str = format!("~/{}", target.logical_relative);
        let physical_path_str = format!("~/{}", target.physical_relative);
        let empty_result = |status: &str, runtime_status: &str| VerifyMcpInAgentResult {
            agent: agent.to_string(),
            path: path_str.clone(),
            physical_path: physical_path_str.clone(),
            shared_target_id: target.shared_target_id.clone(),
            mismatched_fields: Vec::new(),
            runtime_status: runtime_status.to_string(),
            status: status.to_string(),
            credential_conflicts: Vec::new(),
            runtime_detail: None,
        };
        if !target.physical_path.exists() {
            return Ok(VerifyMcpInAgentResult {
                ..empty_result("file-missing", "not-run")
            });
        }
        let body = match fs::read_to_string(&target.physical_path) {
            Ok(b) => b,
            Err(error) => return Err(format!("read {}: {error}", target.physical_path.display())),
        };
        let canonical =
            source::load(&self.opts.home).map_err(|error| format!("load canonical: {error}"))?;
        let expected = canonical
            .mcp_servers
            .iter()
            .find(|server| server.id == id)
            .ok_or_else(|| format!("global MCP {id} not found"))?;
        let parser_agent = if spec.format == McpNativeFormat::Toml {
            "codex"
        } else {
            agent
        };
        let actual = match parse_native_mcp_body(parser_agent, &body) {
            Ok(servers) => match servers.into_iter().find(|server| server.id == id) {
                Some(server) => server,
                None => return Ok(empty_result("missing", "not-run")),
            },
            Err(_) => return Ok(empty_result("parse-error", "not-run")),
        };
        let mismatched_fields = mcp_mismatched_fields(expected, &actual);
        let status = if mismatched_fields.is_empty() {
            "found"
        } else {
            "mismatch"
        };
        // 计算凭据字段冲突：agent 现有值与 canonical 将写入值不同时记录
        let credential_conflicts: Vec<CredentialConflict> = expected
            .env
            .iter()
            .chain(expected.headers.iter())
            .filter(|(key, _)| mcp::is_secret_key(key))
            .filter_map(|(key, canonical_value)| {
                let agent_value = actual.env.get(key).or_else(|| actual.headers.get(key));
                match agent_value {
                    Some(av) if av != canonical_value => Some(CredentialConflict {
                        key: key.clone(),
                        agent_value: av.clone(),
                        canonical_value: canonical_value.clone(),
                    }),
                    _ => None,
                }
            })
            .collect();
        let (runtime_status, runtime_detail) = if request.runtime_check {
            // 始终对 agent 实际配置执行真实测试，无论配置是否与 canonical 一致。
            let (s, d) = runtime_check(&actual);
            (s, Some(d))
        } else {
            ("not-requested".to_string(), None)
        };
        Ok(VerifyMcpInAgentResult {
            agent: agent.to_string(),
            path: path_str,
            physical_path: physical_path_str,
            shared_target_id: target.shared_target_id,
            mismatched_fields,
            runtime_status,
            status: status.to_string(),
            credential_conflicts,
            runtime_detail,
        })
    }
}

fn read_json_config(path: &std::path::Path) -> Result<Value, String> {
    if !path.exists() {
        return Ok(json!({ "mcpServers": {} }));
    }
    let body =
        fs::read_to_string(path).map_err(|error| format!("read {}: {error}", path.display()))?;
    json5::from_str(&body).map_err(|error| format!("parse {}: {error}", path.display()))
}

fn read_toml_config(path: &std::path::Path) -> Result<toml::Value, String> {
    if !path.exists() {
        return Ok(toml::Value::Table(toml::map::Map::new()));
    }
    let body =
        fs::read_to_string(path).map_err(|error| format!("read {}: {error}", path.display()))?;
    body.parse::<toml::Value>()
        .map_err(|error| format!("parse {}: {error}", path.display()))
}

/// canonical 的 `command` / `url` 字段可能是 `safe_endpoint()` 生成的展示占位符。
/// 此函数将其解析为可写入原生配置的真实值：
/// - 若 canonical 值不是展示占位符 → 直接使用 canonical 值。
/// - 若 canonical 值是展示占位符，且原生文件已有真实值 → 保留原生值。
/// - 若 canonical 值是展示占位符，且有 recipe 推导的兜底命令 → 使用兜底命令。
/// - 若以上均无 → 返回错误。
fn resolve_executable_field(
    field: &str,
    mcp_id: &str,
    canonical_value: &str,
    native_value: &str,
    recipe_fallback: &str,
) -> Result<String, String> {
    if !mcp::is_display_placeholder(canonical_value) {
        // canonical 是真实值（或空），直接使用
        return Ok(canonical_value.to_string());
    }
    // canonical 是展示占位符：优先保留原生已有的真实值
    if !native_value.is_empty() && !mcp::is_display_placeholder(native_value) {
        return Ok(native_value.to_string());
    }
    // 原生也没有真实值，尝试从 recipe 推导
    if !recipe_fallback.is_empty() {
        return Ok(recipe_fallback.to_string());
    }
    // 完全无法确定真实命令
    Err(format!(
        "cannot push MCP {mcp_id}: canonical `{field}` is a display placeholder \
         (\"{canonical_value}\") and no executable value exists in the native config or recipe. \
         Fix the canonical {field} before pushing."
    ))
}

fn derive_node_command(args: &[String]) -> Option<String> {
    let first = args.first()?;
    if !first.ends_with("/npx-cli.js") {
        return None;
    }
    if let Some(index) = first.find("/lib/node_modules/") {
        let prefix = &first[..index];
        let node_path = format!("{prefix}/bin/node");
        if std::path::Path::new(&node_path).is_file() {
            return Some(node_path);
        }
    }
    Command::new("which")
        .arg("node")
        .output()
        .ok()
        .filter(|output| output.status.success())
        .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string())
        .filter(|path| !path.is_empty())
}

fn recipe_args(
    server: &source::McpServer,
    recipe: &mcp::RecipeDescriptor,
    native_args: Vec<String>,
) -> Vec<String> {
    if !server.args.is_empty() {
        return server.args.clone();
    }
    if !mcp::is_display_placeholder(&server.command) {
        return native_args;
    }
    if !native_args.is_empty() {
        return native_args;
    }
    if recipe.package.is_empty() {
        return recipe.args.clone();
    }
    let mut args = vec!["-y".to_string(), recipe.package.clone()];
    args.extend(recipe.args.clone());
    args
}

fn merge_json_mcp_entry(
    root: &mut Value,
    id: &str,
    server: &source::McpServer,
) -> Result<bool, String> {
    let root_object = root
        .as_object_mut()
        .ok_or_else(|| "native JSON root must be an object".to_string())?;
    let servers = root_object
        .entry("mcpServers".to_string())
        .or_insert_with(|| Value::Object(JsonMap::new()))
        .as_object_mut()
        .ok_or_else(|| "mcpServers must be an object".to_string())?;
    let was_present = servers.contains_key(id);
    let mut entry = servers
        .get(id)
        .cloned()
        .unwrap_or_else(|| Value::Object(JsonMap::new()))
        .as_object()
        .cloned()
        .ok_or_else(|| format!("mcpServers.{id} must be an object"))?;
    // 🔴 展示占位符安全检查：优先保留原生值，其次从 recipe 推导，最后报错。
    let recipe = mcp::recipe_for(server);
    let recipe_command = derive_node_command(&server.args).unwrap_or_else(|| recipe.runner.clone());
    let effective_command = resolve_executable_field(
        "command",
        id,
        &server.command,
        entry.get("command").and_then(Value::as_str).unwrap_or(""),
        &recipe_command,
    )?;
    // url 不需要 recipe 兜底（recipe 都是 stdio 命令）
    let effective_url = resolve_executable_field(
        "url",
        id,
        &server.url,
        entry.get("url").and_then(Value::as_str).unwrap_or(""),
        "",
    )?;
    let native_args = entry
        .get("args")
        .and_then(Value::as_array)
        .map(|values| {
            values
                .iter()
                .filter_map(Value::as_str)
                .map(ToString::to_string)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let effective_args = recipe_args(server, &recipe, native_args);
    set_json_string(&mut entry, "command", &effective_command);
    set_json_string(&mut entry, "url", &effective_url);
    set_json_array(&mut entry, "args", &effective_args);
    set_json_map(&mut entry, "env", &server.env);
    set_json_map(&mut entry, "headers", &server.headers);
    servers.insert(id.to_string(), Value::Object(entry));
    Ok(was_present)
}

fn set_json_string(entry: &mut JsonMap<String, Value>, key: &str, value: &str) {
    if value.is_empty() {
        entry.remove(key);
    } else {
        entry.insert(key.to_string(), Value::String(value.to_string()));
    }
}

fn set_json_array(entry: &mut JsonMap<String, Value>, key: &str, values: &[String]) {
    if values.is_empty() {
        entry.remove(key);
    } else {
        entry.insert(
            key.to_string(),
            Value::Array(values.iter().cloned().map(Value::String).collect()),
        );
    }
}

fn set_json_map(
    entry: &mut JsonMap<String, Value>,
    key: &str,
    values: &std::collections::BTreeMap<String, String>,
) {
    if values.is_empty() {
        entry.remove(key);
    } else {
        let existing = entry
            .get(key)
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        entry.insert(
            key.to_string(),
            Value::Object(preserve_json_credentials(values, &existing)),
        );
    }
}

fn preserve_json_credentials(
    values: &std::collections::BTreeMap<String, String>,
    existing: &JsonMap<String, Value>,
) -> JsonMap<String, Value> {
    values
        .iter()
        .map(|(key, value)| {
            let value = if mcp::is_secret_ref(value) {
                existing
                    .get(key)
                    .and_then(Value::as_str)
                    .filter(|existing| !existing.is_empty() && !mcp::is_secret_ref(existing))
                    .unwrap_or(value)
            } else {
                value
            };
            (key.clone(), Value::String(value.to_string()))
        })
        .collect()
}

fn merge_toml_mcp_entry(
    root: &mut toml::Value,
    id: &str,
    server: &source::McpServer,
) -> Result<bool, String> {
    let root_table = root
        .as_table_mut()
        .ok_or_else(|| "codex config.toml root must be a table".to_string())?;
    let servers = root_table
        .entry("mcp_servers".to_string())
        .or_insert_with(|| toml::Value::Table(toml::map::Map::new()))
        .as_table_mut()
        .ok_or_else(|| "mcp_servers must be a table".to_string())?;
    let was_present = servers.contains_key(id);
    let mut entry = servers
        .get(id)
        .cloned()
        .unwrap_or_else(|| toml::Value::Table(toml::map::Map::new()))
        .as_table()
        .cloned()
        .ok_or_else(|| format!("mcp_servers.{id} must be a table"))?;
    // 🔴 展示占位符安全检查（与 JSON 分支逻辑相同）
    let recipe = mcp::recipe_for(server);
    let recipe_command = derive_node_command(&server.args).unwrap_or_else(|| recipe.runner.clone());
    let native_cmd = entry
        .get("command")
        .and_then(toml::Value::as_str)
        .unwrap_or("");
    let effective_command =
        resolve_executable_field("command", id, &server.command, native_cmd, &recipe_command)?;
    let effective_url = resolve_executable_field(
        "url",
        id,
        &server.url,
        entry.get("url").and_then(toml::Value::as_str).unwrap_or(""),
        "",
    )?;
    let native_args = entry
        .get("args")
        .and_then(toml::Value::as_array)
        .map(|values| {
            values
                .iter()
                .filter_map(toml::Value::as_str)
                .map(ToString::to_string)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let effective_args = recipe_args(server, &recipe, native_args);
    set_toml_string(&mut entry, "command", &effective_command);
    set_toml_string(&mut entry, "url", &effective_url);
    set_toml_array(&mut entry, "args", &effective_args);
    set_toml_map(&mut entry, "env", &server.env);
    set_toml_map(&mut entry, "http_headers", &server.headers);
    servers.insert(id.to_string(), toml::Value::Table(entry));
    Ok(was_present)
}

fn set_toml_string(entry: &mut toml::map::Map<String, toml::Value>, key: &str, value: &str) {
    if value.is_empty() {
        entry.remove(key);
    } else {
        entry.insert(key.to_string(), toml::Value::String(value.to_string()));
    }
}

fn set_toml_array(entry: &mut toml::map::Map<String, toml::Value>, key: &str, values: &[String]) {
    if values.is_empty() {
        entry.remove(key);
    } else {
        entry.insert(
            key.to_string(),
            toml::Value::Array(values.iter().cloned().map(toml::Value::String).collect()),
        );
    }
}

fn set_toml_map(
    entry: &mut toml::map::Map<String, toml::Value>,
    key: &str,
    values: &std::collections::BTreeMap<String, String>,
) {
    if values.is_empty() {
        entry.remove(key);
    } else {
        let existing = entry
            .get(key)
            .and_then(toml::Value::as_table)
            .cloned()
            .unwrap_or_default();
        entry.insert(
            key.to_string(),
            toml::Value::Table(
                values
                    .iter()
                    .map(|(key, value)| {
                        let value = if mcp::is_secret_ref(value) {
                            existing
                                .get(key)
                                .and_then(toml::Value::as_str)
                                .filter(|existing| {
                                    !existing.is_empty() && !mcp::is_secret_ref(existing)
                                })
                                .unwrap_or(value)
                        } else {
                            value
                        };
                        (key.clone(), toml::Value::String(value.to_string()))
                    })
                    .collect(),
            ),
        );
    }
}

fn mcp_mismatched_fields(expected: &source::McpServer, actual: &source::McpServer) -> Vec<String> {
    let mut fields = Vec::new();
    // canonical 存脱敏占位符时，原生配置仍不能保留占位符。
    // 占位符只表示“母版没有可直接展示的命令”，适配必须先写入真实可执行命令，
    // 否则测试按钮会尝试启动这个展示文本并必然失败。
    let command_mismatch = if mcp::is_display_placeholder(&expected.command) {
        actual.command.is_empty() || mcp::is_display_placeholder(&actual.command)
    } else {
        expected.command != actual.command
    };
    if command_mismatch {
        fields.push("command".to_string());
    }
    let url_mismatch = if mcp::is_display_placeholder(&expected.url) {
        actual.url.is_empty() || mcp::is_display_placeholder(&actual.url)
    } else {
        expected.url != actual.url
    };
    if url_mismatch {
        fields.push("url".to_string());
    }
    if expected.args != actual.args {
        fields.push("args".to_string());
    }
    if !mcp_credential_maps_match(&expected.env, &actual.env) {
        fields.push("env".to_string());
    }
    if !mcp_credential_maps_match(&expected.headers, &actual.headers) {
        fields.push("headers".to_string());
    }
    fields
}

fn mcp_credential_maps_match(
    expected: &std::collections::BTreeMap<String, String>,
    actual: &std::collections::BTreeMap<String, String>,
) -> bool {
    expected == actual
}

/// 对 MCP server 发起真实的初始化探测，返回 (status, detail)。
/// - stdio MCP：spawn 进程，发送 MCP initialize JSON-RPC
/// - HTTP MCP：POST 到 /mcp 端点，发送 MCP initialize JSON-RPC
fn runtime_check(server: &source::McpServer) -> (String, RuntimeDetail) {
    if !server.url.is_empty() {
        return runtime_check_http(server);
    }
    if server.command.is_empty() {
        return (
            "not-applicable".to_string(),
            RuntimeDetail {
                protocol: "stdio".to_string(),
                latency_ms: None,
                tool_count: None,
                server_name: None,
                error: Some("未配置运行命令".to_string()),
            },
        );
    }
    let t0 = Instant::now();
    let mut child = match Command::new(&server.command)
        .args(&server.args)
        .envs(server.env.iter())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
    {
        Ok(child) => child,
        Err(error) => {
            return (
                format!("spawn-error: {error}"),
                RuntimeDetail {
                    protocol: "stdio".to_string(),
                    latency_ms: None,
                    tool_count: None,
                    server_name: None,
                    error: Some(format!("进程启动失败：{error}")),
                },
            );
        }
    };
    let Some(mut stdin) = child.stdin.take() else {
        let _ = child.kill();
        let _ = child.wait();
        return (
            "stdin-unavailable".to_string(),
            RuntimeDetail {
                protocol: "stdio".to_string(),
                latency_ms: None,
                tool_count: None,
                server_name: None,
                error: Some("无法获取进程 stdin".to_string()),
            },
        );
    };
    let init_req = br#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"agentsync","version":"0.1.0"}}}
"#;
    if let Err(error) = stdin.write_all(init_req) {
        let _ = child.kill();
        let _ = child.wait();
        return (
            format!("write-error: {error}"),
            RuntimeDetail {
                protocol: "stdio".to_string(),
                latency_ms: None,
                tool_count: None,
                server_name: None,
                error: Some(format!("写入 stdin 失败：{error}")),
            },
        );
    }
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let (init_sender, init_receiver) = mpsc::channel::<std::io::Result<InitializeResponse>>();
    let (err_sender, err_receiver) = mpsc::channel::<String>();
    if let Some(mut out) = stdout {
        std::thread::spawn(move || {
            let result = read_initialize_response(&mut BufReader::new(&mut out));
            let _ = init_sender.send(result);
        });
    }
    if let Some(mut err) = stderr {
        std::thread::spawn(move || {
            let mut buf = String::new();
            let _ = err.read_to_string(&mut buf);
            let _ = err_sender.send(buf);
        });
    }
    let deadline = Instant::now() + Duration::from_secs(8);
    let init_result = loop {
        if let Ok(r) = init_receiver.try_recv() {
            break r;
        }
        if let Ok(Some(exit)) = child.try_wait() {
            break Err(std::io::Error::other(format!("进程提前退出：{exit}")));
        }
        if Instant::now() >= deadline {
            break Err(std::io::Error::other("等待响应超时（8s）"));
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    let latency_ms = t0.elapsed().as_millis() as u64;
    // 发送 initialized 通知（如果成功）
    if let Ok(ref resp) = init_result {
        if resp.status == "initialized" {
            let _ = stdin.write_all(
                br#"{"jsonrpc":"2.0","method":"notifications/initialized"}
"#,
            );
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    // 收集 stderr 诊断
    let diagnostics = err_receiver
        .recv_timeout(Duration::from_secs(1))
        .unwrap_or_default();
    let diag_error = diagnostics
        .lines()
        .find(|line| {
            let l = line.to_ascii_lowercase();
            l.contains("unknown argument") || l.contains("unknown arguments") || l.contains("error")
        })
        .map(str::to_string);
    match init_result {
        Ok(resp) if resp.status == "initialized" => (
            "initialized".to_string(),
            RuntimeDetail {
                protocol: "stdio".to_string(),
                latency_ms: Some(latency_ms),
                tool_count: resp.tool_count,
                server_name: resp.server_name,
                error: diag_error,
            },
        ),
        Ok(resp) => {
            let err_msg = diag_error.or_else(|| Some(resp.status.clone()));
            (
                resp.status,
                RuntimeDetail {
                    protocol: "stdio".to_string(),
                    latency_ms: Some(latency_ms),
                    tool_count: None,
                    server_name: None,
                    error: err_msg,
                },
            )
        }
        Err(e) => {
            let msg = diag_error.unwrap_or_else(|| e.to_string());
            (
                "timeout".to_string(),
                RuntimeDetail {
                    protocol: "stdio".to_string(),
                    latency_ms: Some(latency_ms),
                    tool_count: None,
                    server_name: None,
                    error: Some(msg),
                },
            )
        }
    }
}

/// 对 HTTP MCP server 发送 MCP initialize 请求进行真实测试
fn runtime_check_http(server: &source::McpServer) -> (String, RuntimeDetail) {
    // 规范化端点：若不含路径则追加 /mcp
    let endpoint = {
        let u = server.url.trim_end_matches('/');
        if u.ends_with("/mcp") || u.ends_with("/sse") {
            u.to_string()
        } else {
            format!("{u}/mcp")
        }
    };
    let init_body = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2024-11-05",
            "capabilities": {},
            "clientInfo": { "name": "agentsync", "version": "0.1.0" }
        }
    });
    let t0 = Instant::now();
    let resp = ureq::post(&endpoint)
        .header("Content-Type", "application/json")
        .header("Accept", "application/json, text/event-stream")
        .send_json(&init_body);
    let latency_ms = t0.elapsed().as_millis() as u64;
    match resp {
        Ok(response) => {
            let status_code = response.status();
            let body: Value = match response.into_body().read_json() {
                Ok(v) => v,
                Err(e) => {
                    return (
                        format!("http-parse-error: {status_code}"),
                        RuntimeDetail {
                            protocol: "http".to_string(),
                            latency_ms: Some(latency_ms),
                            tool_count: None,
                            server_name: None,
                            error: Some(format!("HTTP {status_code}，响应解析失败：{e}")),
                        },
                    );
                }
            };
            // 提取 server 信息
            let server_name = body
                .pointer("/result/serverInfo/name")
                .and_then(Value::as_str)
                .map(str::to_string);
            // initialize 的 tools capability 不包含工具列表，不能将未知数量显示为 0。
            let tool_count = body
                .pointer("/result/tools")
                .and_then(Value::as_array)
                .map(Vec::len);
            if body.get("result").is_some() {
                (
                    "initialized".to_string(),
                    RuntimeDetail {
                        protocol: "http".to_string(),
                        latency_ms: Some(latency_ms),
                        tool_count,
                        server_name,
                        error: None,
                    },
                )
            } else {
                let err = body
                    .pointer("/error/message")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .unwrap_or_else(|| format!("HTTP {status_code}，服务器返回错误"));
                (
                    "initialize-error".to_string(),
                    RuntimeDetail {
                        protocol: "http".to_string(),
                        latency_ms: Some(latency_ms),
                        tool_count: None,
                        server_name: None,
                        error: Some(err),
                    },
                )
            }
        }
        Err(e) => (
            "http-error".to_string(),
            RuntimeDetail {
                protocol: "http".to_string(),
                latency_ms: Some(latency_ms),
                tool_count: None,
                server_name: None,
                error: Some(format!("连接失败：{e}")),
            },
        ),
    }
}

struct InitializeResponse {
    status: String,
    tool_count: Option<usize>,
    server_name: Option<String>,
}

fn read_initialize_response(reader: &mut impl BufRead) -> std::io::Result<InitializeResponse> {
    let mut line = String::new();
    for _ in 0..16 {
        line.clear();
        let size = reader.read_line(&mut line)?;
        if size == 0 {
            return Ok(InitializeResponse {
                status: "eof-before-initialize".to_string(),
                tool_count: None,
                server_name: None,
            });
        }
        if let Some(resp) = initialize_response_status(&line) {
            return Ok(resp);
        }
    }
    Ok(InitializeResponse {
        status: "invalid-initialize-response".to_string(),
        tool_count: None,
        server_name: None,
    })
}

fn initialize_response_status(line: &str) -> Option<InitializeResponse> {
    let value: Value = serde_json::from_str(line).ok()?;
    let object = value.as_object()?;
    if object.get("jsonrpc").and_then(Value::as_str) != Some("2.0")
        || object.get("id").and_then(Value::as_i64) != Some(1)
    {
        return None;
    }
    if object.get("result").is_some() {
        let server_name = value
            .pointer("/result/serverInfo/name")
            .and_then(Value::as_str)
            .map(str::to_string);
        let tool_count = value
            .pointer("/result/tools")
            .and_then(Value::as_array)
            .map(Vec::len);
        Some(InitializeResponse {
            status: "initialized".to_string(),
            tool_count,
            server_name,
        })
    } else if object.get("error").is_some() {
        Some(InitializeResponse {
            status: "initialize-error".to_string(),
            tool_count: None,
            server_name: None,
        })
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::{mcp_mismatched_fields, Core};
    use crate::core::desktop::model::{Options, ProjectMcpPromotionRequest};
    use crate::core::source;
    use crate::core::test_support::TestDir;
    use std::fs;

    fn options(dir: &TestDir) -> Options {
        Options {
            home: dir.path().join("global/.agentsync"),
            projects_root: dir.path().join("projects"),
            native_root: dir.path().join("native"),
        }
    }

    fn project(dir: &TestDir) -> std::path::PathBuf {
        let project = dir.path().join("project");
        fs::create_dir_all(project.join(".agentsync/mcp")).unwrap();
        project
    }

    #[test]
    fn promotes_global_recipe_without_project_scope_leaking_into_snapshot() {
        let dir = TestDir::new("mcp-promotion");
        let project = project(&dir);
        fs::write(
            project.join(".agentsync/mcp/chrome-devtools.toml"),
            "[server]\nname = \"chrome-devtools\"\nrecipe = \"chrome-devtools\"\n",
        )
        .unwrap();
        let core = Core::new(options(&dir));
        let result = core
            .promote_project_mcp(ProjectMcpPromotionRequest {
                project_path: project.to_string_lossy().to_string(),
                mcp_id: "chrome-devtools".to_string(),
            })
            .unwrap();
        assert_eq!(result.status, "promoted");
        assert!(dir
            .path()
            .join("global/.agentsync/mcp/chrome-devtools.toml")
            .is_file());
    }

    #[test]
    fn rejects_conflicting_global_mcp_instead_of_overwriting() {
        let dir = TestDir::new("mcp-promotion-conflict");
        let project = project(&dir);
        fs::create_dir_all(dir.path().join("global/.agentsync/mcp")).unwrap();
        fs::write(
            project.join(".agentsync/mcp/chrome-devtools.toml"),
            "[server]\nname = \"chrome-devtools\"\nrecipe = \"chrome-devtools\"\n",
        )
        .unwrap();
        fs::write(
            dir.path()
                .join("global/.agentsync/mcp/chrome-devtools.toml"),
            "[server]\nname = \"other\"\nrecipe = \"chrome-devtools\"\n",
        )
        .unwrap();
        let core = Core::new(options(&dir));
        let error = core
            .promote_project_mcp(ProjectMcpPromotionRequest {
                project_path: project.to_string_lossy().to_string(),
                mcp_id: "chrome-devtools".to_string(),
            })
            .unwrap_err();
        assert!(error.contains("different configuration"));
    }

    #[test]
    fn push_mcp_to_agent_writes_codex_toml() {
        let dir = TestDir::new("mcp-push-codex");
        let opts = options(&dir);
        // 准备 canonical 全局 MCP
        fs::create_dir_all(opts.home.join("mcp")).unwrap();
        fs::write(
            opts.home.join("mcp/github.toml"),
            "[server]\nname = \"github\"\ncommand = \"npx\"\nargs = [\"-y\", \"@mcp/github\"]\n\n[server.env]\nGITHUB_TOKEN = \"${secret:GITHUB_TOKEN}\"\n",
        )
        .unwrap();
        // 创建 native root（codex 目录）
        fs::create_dir_all(opts.native_root.join(".codex")).unwrap();

        let core = Core::new(opts.clone());
        let result = core
            .push_mcp_to_agent(super::super::model::PushMcpToAgentRequest {
                mcp_id: "github".to_string(),
                agent: "codex".to_string(),
            })
            .unwrap();

        assert_eq!(result.status, "written");
        assert!(result.path.contains(".codex/config.toml"));

        // 检验写入的 TOML 格式
        let written = fs::read_to_string(opts.native_root.join(".codex/config.toml")).unwrap();
        let parsed: toml::Value = written.parse().unwrap();
        let entry = parsed
            .get("mcp_servers")
            .and_then(|s| s.get("github"))
            .expect("mcp_servers.github must exist");
        assert_eq!(entry.get("command").and_then(|v| v.as_str()), Some("npx"));
        let env_token = entry
            .get("env")
            .and_then(|e| e.get("GITHUB_TOKEN"))
            .and_then(|v| v.as_str());
        assert_eq!(env_token, Some("${secret:GITHUB_TOKEN}"));
    }

    #[test]
    fn push_mcp_to_agent_updates_existing_codex_entry() {
        let dir = TestDir::new("mcp-push-codex-update");
        let opts = options(&dir);
        fs::create_dir_all(opts.home.join("mcp")).unwrap();
        fs::write(
            opts.home.join("mcp/github.toml"),
            "[server]\nname = \"github\"\ncommand = \"npx\"\n",
        )
        .unwrap();
        fs::create_dir_all(opts.native_root.join(".codex")).unwrap();
        // 预先写一个旧的 entry
        fs::write(
            opts.native_root.join(".codex/config.toml"),
            "[mcp_servers.github]\ncommand = \"old-command\"\n",
        )
        .unwrap();

        let core = Core::new(opts.clone());
        let result = core
            .push_mcp_to_agent(super::super::model::PushMcpToAgentRequest {
                mcp_id: "github".to_string(),
                agent: "codex".to_string(),
            })
            .unwrap();

        assert_eq!(result.status, "updated");
        let written = fs::read_to_string(opts.native_root.join(".codex/config.toml")).unwrap();
        let parsed: toml::Value = written.parse().unwrap();
        let cmd = parsed
            .get("mcp_servers")
            .and_then(|s| s.get("github"))
            .and_then(|e| e.get("command"))
            .and_then(|v| v.as_str());
        assert_eq!(cmd, Some("npx")); // 已更新为新值
    }

    #[test]
    fn verify_mcp_in_agent_reads_codex_toml() {
        let dir = TestDir::new("mcp-verify-codex");
        let opts = options(&dir);
        fs::create_dir_all(opts.home.join("mcp")).unwrap();
        fs::write(
            opts.home.join("mcp/github.toml"),
            "[server]\nname = \"github\"\ncommand = \"npx\"\n",
        )
        .unwrap();
        fs::write(
            opts.home.join("mcp/missing-mcp.toml"),
            "[server]\nname = \"missing-mcp\"\ncommand = \"npx\"\n",
        )
        .unwrap();
        fs::create_dir_all(opts.native_root.join(".codex")).unwrap();
        fs::write(
            opts.native_root.join(".codex/config.toml"),
            "[mcp_servers.github]\ncommand = \"npx\"\n",
        )
        .unwrap();

        let core = Core::new(opts);
        // github 存在
        let found = core
            .verify_mcp_in_agent(super::super::model::VerifyMcpInAgentRequest {
                mcp_id: "github".to_string(),
                agent: "codex".to_string(),
                runtime_check: false,
            })
            .unwrap();
        assert_eq!(found.status, "found");

        // missing-mcp 不存在
        let missing = core
            .verify_mcp_in_agent(super::super::model::VerifyMcpInAgentRequest {
                mcp_id: "missing-mcp".to_string(),
                agent: "codex".to_string(),
                runtime_check: false,
            })
            .unwrap();
        assert_eq!(missing.status, "missing");
    }

    #[cfg(unix)]
    #[test]
    fn adapts_antigravity_verified_alias_and_verifies_shared_target() {
        use std::os::unix::fs::symlink;

        let dir = TestDir::new("mcp-antigravity-shared-alias");
        let opts = options(&dir);
        fs::create_dir_all(opts.home.join("mcp")).unwrap();
        fs::write(
            opts.home.join("mcp/chrome-devtools.toml"),
            "[server]\nname = \"chrome-devtools\"\ncommand = \"node\"\nargs = [\"--version\"]\n",
        )
        .unwrap();
        fs::create_dir_all(opts.native_root.join(".gemini/config")).unwrap();
        fs::create_dir_all(opts.native_root.join(".gemini/antigravity")).unwrap();
        fs::write(
            opts.native_root.join(".gemini/config/mcp_config.json"),
            r#"{"mcpServers":{"existing":{"command":"keep"}}}"#,
        )
        .unwrap();
        symlink(
            "../config/mcp_config.json",
            opts.native_root.join(".gemini/antigravity/mcp_config.json"),
        )
        .unwrap();

        let core = Core::new(opts.clone());
        let result = core
            .push_mcp_to_agent(super::super::model::PushMcpToAgentRequest {
                mcp_id: "chrome-devtools".to_string(),
                agent: "antigravity".to_string(),
            })
            .unwrap();

        assert_eq!(result.status, "written");
        assert_eq!(result.path, "~/.gemini/antigravity/mcp_config.json");
        assert_eq!(result.physical_path, "~/.gemini/config/mcp_config.json");

        let verify = core
            .verify_mcp_in_agent(super::super::model::VerifyMcpInAgentRequest {
                mcp_id: "chrome-devtools".to_string(),
                agent: "antigravity".to_string(),
                runtime_check: false,
            })
            .unwrap();
        assert_eq!(verify.status, "found");
        assert_eq!(verify.mismatched_fields, Vec::<String>::new());
        assert_eq!(verify.physical_path, "~/.gemini/config/mcp_config.json");
        assert!(
            fs::read_to_string(opts.native_root.join(".gemini/config/mcp_config.json"))
                .unwrap()
                .contains("\"existing\"")
        );

        let imported = core
            .promote_native_mcp_force(super::super::model::NativeMcpPromotionRequest {
                agent: "antigravity".to_string(),
                mcp_id: "chrome-devtools".to_string(),
            })
            .unwrap();
        assert_eq!(imported.status, "already-global");
    }

    #[test]
    fn verification_rejects_existing_entry_with_different_runtime_fields() {
        let dir = TestDir::new("mcp-verify-mismatch");
        let opts = options(&dir);
        fs::create_dir_all(opts.home.join("mcp")).unwrap();
        fs::write(
            opts.home.join("mcp/chrome-devtools.toml"),
            "[server]\nname = \"chrome-devtools\"\ncommand = \"node\"\nargs = [\"--version\"]\n",
        )
        .unwrap();
        fs::create_dir_all(opts.native_root.join(".cursor")).unwrap();
        fs::write(
            opts.native_root.join(".cursor/mcp.json"),
            r#"{"mcpServers":{"chrome-devtools":{"command":"wrong","args":["--help"]}}}"#,
        )
        .unwrap();

        let result = Core::new(opts)
            .verify_mcp_in_agent(super::super::model::VerifyMcpInAgentRequest {
                mcp_id: "chrome-devtools".to_string(),
                agent: "cursor".to_string(),
                runtime_check: false,
            })
            .unwrap();

        assert_eq!(result.status, "mismatch");
        assert_eq!(result.mismatched_fields, vec!["command", "args"]);
    }

    #[test]
    fn verification_does_not_accept_display_placeholder_as_runnable_command() {
        let expected = source::McpServer {
            command: "本地命令（已脱敏）".to_string(),
            args: vec!["/opt/homebrew/lib/node_modules/npm/bin/npx-cli.js".to_string()],
            ..Default::default()
        };
        let placeholder = source::McpServer {
            command: "本地命令（已脱敏）".to_string(),
            args: expected.args.clone(),
            ..Default::default()
        };
        assert_eq!(
            mcp_mismatched_fields(&expected, &placeholder),
            vec!["command"]
        );

        let runnable = source::McpServer {
            command: "/opt/homebrew/bin/node".to_string(),
            args: expected.args.clone(),
            ..Default::default()
        };
        assert!(mcp_mismatched_fields(&expected, &runnable).is_empty());
    }

    #[test]
    fn plaintext_save_round_trips_into_all_native_targets() {
        let dir = TestDir::new("mcp-plaintext-roundtrip");
        let opts = options(&dir);
        fs::create_dir_all(opts.home.join("mcp")).unwrap();
        fs::write(
            opts.home.join("mcp/f2c-mcp.toml"),
            "[server]\nname = 'f2c-mcp'\ncommand = 'node'\nargs = ['server.js']\nrecipe = 'f2c-mcp'\ncustom = 'keep'\n[server.env]\nPATH = '/usr/bin'\npersonalToken = '${env:personalToken}'\n[server.headers]\nAuthorization = 'old-header'\n",
        ).unwrap();
        let core = Core::new(opts.clone());
        core.save_global_mcp(super::super::model::SaveMcpRequest {
            mcp_id: "f2c-mcp".to_string(),
            name: "f2c-mcp".to_string(),
            description: String::new(),
            recipe: "f2c-mcp".to_string(),
            url: String::new(),
            command: "本地命令（已脱敏）".to_string(),
            env: std::collections::BTreeMap::from([
                ("personalToken".to_string(), "fixture-token".to_string()),
                (
                    "Authorization".to_string(),
                    "Bearer fixture-header".to_string(),
                ),
            ]),
        })
        .unwrap();
        let canonical = source::load(&opts.home).unwrap().mcp_servers.remove(0);
        assert_eq!(canonical.command, "node");
        assert_eq!(canonical.env["personalToken"], "fixture-token");
        assert!(!canonical.env.contains_key("Authorization"));
        assert_eq!(canonical.headers["Authorization"], "Bearer fixture-header");
        assert!(fs::read_to_string(opts.home.join("mcp/f2c-mcp.toml"))
            .unwrap()
            .contains("custom = \"keep\""));
        let snapshot = Core::new(opts.clone()).read_snapshot().unwrap();
        let item = snapshot
            .global
            .mcp
            .iter()
            .find(|item| item.server_id == "f2c-mcp")
            .unwrap();
        assert_eq!(
            item.credentials
                .iter()
                .find(|item| item.key == "personalToken")
                .unwrap()
                .reference
                .as_deref(),
            Some("fixture-token")
        );
        assert_eq!(
            item.credentials
                .iter()
                .find(|item| item.key == "Authorization")
                .unwrap()
                .reference
                .as_deref(),
            Some("Bearer fixture-header")
        );

        for agent in [
            "antigravity-ide",
            "antigravity-cli",
            "cursor",
            "gemini",
            "codex",
        ] {
            core.push_mcp_to_agent(super::super::model::PushMcpToAgentRequest {
                mcp_id: "f2c-mcp".to_string(),
                agent: agent.to_string(),
            })
            .unwrap();
            let (_, target) = super::resolve_target(&opts.native_root, agent).unwrap();
            let native = super::parse_native_mcp_body(
                agent,
                &fs::read_to_string(target.physical_path).unwrap(),
            )
            .unwrap()
            .remove(0);
            assert_eq!(native.command, canonical.command);
            assert_eq!(native.args, canonical.args);
            assert_eq!(native.env, canonical.env);
            assert_eq!(native.headers, canonical.headers);
        }
    }

    #[test]
    fn verification_requires_literal_credentials_to_match_exactly() {
        let expected = source::McpServer {
            command: "node".to_string(),
            env: std::collections::BTreeMap::from([(
                "personalToken".to_string(),
                "fixture-token".to_string(),
            )]),
            ..Default::default()
        };
        let mut native = expected.clone();
        native.env.insert(
            "personalToken".to_string(),
            "${env:personalToken}".to_string(),
        );
        assert_eq!(mcp_mismatched_fields(&expected, &native), vec!["env"]);
        native.env = expected.env.clone();
        assert!(mcp_mismatched_fields(&expected, &native).is_empty());
    }

    #[test]
    fn native_import_preserves_plaintext_secret() {
        let dir = TestDir::new("mcp-import-plaintext-secret");
        let opts = options(&dir);
        fs::create_dir_all(opts.native_root.join(".gemini/config")).unwrap();
        fs::write(
            opts.native_root.join(".gemini/config/mcp_config.json"),
            r#"{"mcpServers":{"f2c-mcp":{"command":"node","args":["@f2c/mcp"],"env":{"PATH":"/usr/bin","personalToken":"figd_private"}}}}"#,
        )
        .unwrap();

        let result = Core::new(opts.clone())
            .promote_native_mcp_force(super::super::model::NativeMcpPromotionRequest {
                agent: "antigravity-ide".to_string(),
                mcp_id: "f2c-mcp".to_string(),
            })
            .unwrap();

        assert_eq!(result.status, "promoted");
        let canonical = fs::read_to_string(opts.home.join("mcp/f2c-mcp.toml")).unwrap();
        assert!(canonical.contains("figd_private"));
    }

    #[test]
    fn update_preserves_native_credentials_and_runs_with_them() {
        let dir = TestDir::new("mcp-update-preserves-secret");
        let opts = options(&dir);
        fs::create_dir_all(opts.home.join("mcp")).unwrap();
        fs::write(
            opts.home.join("mcp/runtime-test.toml"),
            "[server]\ncommand = \"sh\"\nargs = [\"-c\", \"printf '{\\\"jsonrpc\\\":\\\"2.0\\\",\\\"id\\\":1,\\\"result\\\":{}}'; sleep 1\"]\n[server.env]\nTOKEN = \"${env:TOKEN}\"\n",
        )
        .unwrap();
        fs::create_dir_all(opts.native_root.join(".cursor")).unwrap();
        fs::write(
            opts.native_root.join(".cursor/mcp.json"),
            r#"{"mcpServers":{"runtime-test":{"command":"sh","args":["-c","printf '{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}'; sleep 1"],"env":{"TOKEN":"native-secret"}}}}"#,
        )
        .unwrap();

        let core = Core::new(opts.clone());
        core.push_mcp_to_agent(super::super::model::PushMcpToAgentRequest {
            mcp_id: "runtime-test".to_string(),
            agent: "cursor".to_string(),
        })
        .unwrap();

        let written = fs::read_to_string(opts.native_root.join(".cursor/mcp.json")).unwrap();
        assert!(written.contains("native-secret"));
        assert!(!written.contains("${env:TOKEN}"));

        let verification = core
            .verify_mcp_in_agent(super::super::model::VerifyMcpInAgentRequest {
                mcp_id: "runtime-test".to_string(),
                agent: "cursor".to_string(),
                runtime_check: true,
            })
            .unwrap();
        assert_eq!(verification.status, "mismatch");
        assert_eq!(verification.mismatched_fields, vec!["env"]);
        assert_eq!(verification.runtime_status, "initialized");
    }

    #[test]
    fn runtime_check_requires_initialize_response() {
        let server = crate::core::source::McpServer {
            id: "runtime-test".to_string(),
            name: "runtime-test".to_string(),
            description: String::new(),
            recipe: String::new(),
            command: "sh".to_string(),
            url: String::new(),
            args: vec!["-c".to_string(), "printf ready; sleep 1".to_string()],
            env: std::collections::BTreeMap::new(),
            headers: std::collections::BTreeMap::new(),
            transport: String::new(),
            package: String::new(),
            runner: String::new(),
        };

        assert_eq!(super::runtime_check(&server).0, "eof-before-initialize");
    }

    // ── 以下三个测试覆盖 HANDOFF.md §3.3 中描述的根因问题 ──

    /// save_global_mcp 收到明文凭据时必须持久化到 canonical。
    #[test]
    fn save_global_mcp_persists_plaintext_secret() {
        let dir = TestDir::new("mcp-save-plaintext-secret");
        let opts = options(&dir);
        fs::create_dir_all(opts.home.join("mcp")).unwrap();
        // 先写一个合法的 canonical 文件（带引用形式的凭据）
        fs::write(
            opts.home.join("mcp/f2c-mcp.toml"),
            "[server]\nname = \"f2c-mcp\"\nrecipe = \"f2c-mcp\"\n\n[server.env]\npersonalToken = \"${env:F2C_TOKEN}\"\n",
        )
        .unwrap();

        let core = Core::new(opts.clone());
        core.save_global_mcp(super::super::model::SaveMcpRequest {
            mcp_id: "f2c-mcp".to_string(),
            name: "f2c-mcp".to_string(),
            description: String::new(),
            recipe: "f2c-mcp".to_string(),
            url: String::new(),
            command: String::new(),
            // 用户填入了明文 token（脱敏后的字面值模拟真实值）
            env: std::collections::BTreeMap::from([(
                "personalToken".to_string(),
                "figd_plaintext_token".to_string(),
            )]),
        })
        .unwrap();

        let canonical = fs::read_to_string(opts.home.join("mcp/f2c-mcp.toml")).unwrap();
        assert!(
            canonical.contains("figd_plaintext_token"),
            "canonical file must persist the plaintext token"
        );
    }

    /// canonical command 为展示占位符、原生文件已有真实可执行命令时，push 后必须保留原生命令。
    #[test]
    fn push_mcp_preserves_native_command_when_canonical_is_display_placeholder() {
        let dir = TestDir::new("mcp-push-placeholder-command");
        let opts = options(&dir);
        fs::create_dir_all(opts.home.join("mcp")).unwrap();
        // canonical 中 command 是脱敏占位符
        fs::write(
            opts.home.join("mcp/f2c-mcp.toml"),
            "[server]\nname = \"f2c-mcp\"\nrecipe = \"f2c-mcp\"\ncommand = \"本地命令（已脱敏）\"\nargs = [\"/opt/homebrew/lib/node_modules/npm/bin/npx-cli.js\", \"-y\", \"@f2c/mcp\"]\n\n[server.env]\npersonalToken = \"${env:F2C_TOKEN}\"\n",
        )
        .unwrap();
        // 原生文件中有真实可执行命令
        fs::create_dir_all(opts.native_root.join(".gemini/config")).unwrap();
        fs::write(
            opts.native_root.join(".gemini/config/mcp_config.json"),
            r#"{"mcpServers":{"f2c-mcp":{"command":"/opt/homebrew/bin/node","args":["/opt/homebrew/lib/node_modules/npm/bin/npx-cli.js","-y","@f2c/mcp"],"env":{"personalToken":"figd_real_token"}}}}"#,
        )
        .unwrap();

        let core = Core::new(opts.clone());
        core.push_mcp_to_agent(super::super::model::PushMcpToAgentRequest {
            mcp_id: "f2c-mcp".to_string(),
            agent: "antigravity-ide".to_string(),
        })
        .unwrap();

        let written =
            fs::read_to_string(opts.native_root.join(".gemini/config/mcp_config.json")).unwrap();
        // 必须保留真实 Node 命令，不能写入占位符字符串
        assert!(
            written.contains("/opt/homebrew/bin/node"),
            "native command must be preserved, got: {written}"
        );
        assert!(
            !written.contains("本地命令（已脱敏）"),
            "display placeholder must not appear in native config"
        );
        // 凭据保留逻辑：真实 token 应保持（secret ref 不覆盖真实值）
        assert!(
            written.contains("figd_real_token"),
            "native credential must be preserved"
        );
    }

    /// canonical command 为展示占位符、原生文件也没有真实命令时，push 应从 recipe 推导命令。
    #[test]
    fn push_mcp_derives_recipe_command_without_native_fallback() {
        let dir = TestDir::new("mcp-push-placeholder-no-fallback");
        let opts = options(&dir);
        fs::create_dir_all(opts.home.join("mcp")).unwrap();
        // canonical 中 command 是脱敏占位符
        fs::write(
            opts.home.join("mcp/f2c-mcp.toml"),
            "[server]\nname = \"f2c-mcp\"\nrecipe = \"f2c-mcp\"\ncommand = \"本地命令（已脱敏）\"\nargs = [\"/opt/homebrew/lib/node_modules/npm/bin/npx-cli.js\", \"-y\", \"@f2c/mcp\"]\n\n[server.env]\npersonalToken = \"${env:F2C_TOKEN}\"\n",
        )
        .unwrap();
        // 原生文件不存在（无真实命令）
        fs::create_dir_all(opts.native_root.join(".gemini/config")).unwrap();

        let core = Core::new(opts.clone());
        core.push_mcp_to_agent(super::super::model::PushMcpToAgentRequest {
            mcp_id: "f2c-mcp".to_string(),
            agent: "antigravity-ide".to_string(),
        })
        .unwrap();

        let written =
            fs::read_to_string(opts.native_root.join(".gemini/config/mcp_config.json")).unwrap();
        assert!(!written.contains("本地命令（已脱敏）"));
        assert!(written.contains("/opt/homebrew/lib/node_modules/npm/bin/npx-cli.js"));
    }

    #[test]
    fn derives_node_command_from_npx_cli_path() {
        let dir = tempfile::tempdir().unwrap();
        let node = dir.path().join("bin/node");
        fs::create_dir_all(node.parent().unwrap()).unwrap();
        fs::write(&node, "").unwrap();
        let npx = dir.path().join("lib/node_modules/npm/bin/npx-cli.js");

        let result = super::derive_node_command(&[npx.to_string_lossy().into_owned()]);

        assert_eq!(result, Some(node.to_string_lossy().into_owned()));
        assert_eq!(
            super::derive_node_command(&[
                "-y".to_string(),
                "chrome-devtools-mcp@latest".to_string()
            ]),
            None
        );
    }

    #[test]
    fn placeholder_recipe_keeps_canonical_args_and_uses_derived_node() {
        let dir = tempfile::tempdir().unwrap();
        let node = dir.path().join("bin/node");
        fs::create_dir_all(node.parent().unwrap()).unwrap();
        fs::write(&node, "").unwrap();
        let npx = dir.path().join("lib/node_modules/npm/bin/npx-cli.js");
        let args = vec![
            npx.to_string_lossy().into_owned(),
            "-y".to_string(),
            "@f2c/mcp".to_string(),
        ];
        let server = crate::core::source::McpServer {
            id: "f2c-mcp".to_string(),
            recipe: "f2c-mcp".to_string(),
            command: "本地命令（已脱敏）".to_string(),
            args: args.clone(),
            env: std::collections::BTreeMap::from([(
                "personalToken".to_string(),
                "plain-token-for-test".to_string(),
            )]),
            ..Default::default()
        };
        let mut root = serde_json::json!({ "mcpServers": {} });

        super::merge_json_mcp_entry(&mut root, "f2c-mcp", &server).unwrap();

        let entry = &root["mcpServers"]["f2c-mcp"];
        assert_eq!(entry["command"], node.to_string_lossy().as_ref());
        assert_eq!(entry["args"], serde_json::json!(args));
    }
}
