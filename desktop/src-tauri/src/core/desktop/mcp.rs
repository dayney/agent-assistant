//! desktop/mcp 模块 — MCP 母版的保存/提升/推送/核验业务逻辑
//!
//! 实现以下 `Core` 方法：
//!
//! | 方法                       | 对应 Tauri 命令           | 说明                                         |
//! |---------------------------|---------------------|-------------------------------------------------|
//! | `promote_project_mcp()`   | `mcp_promote_project`   | 将项目 MCP 提升为全局母版            |
//! | `promote_native_mcp()`    | `mcp_promote_native`    | 将 Agent 原生 MCP 提升为全局母版       |
//! | `promote_native_mcp_force()`| `mcp_import_native_force` | 强制提升（覆盖已有冲突）       |
//! | `save_global_mcp()`       | `mcp_save`              | 新建或更新全局 MCP 母版配置          |
//! | `push_mcp_to_agent()`     | `mcp_push_to_agent`     | 将全局 MCP 母版推送写入 Agent 原生配置 |
//! | `verify_mcp_in_agent()`   | `mcp_verify_in_agent`   | 核验 MCP 在 Agent 中的配置一致性和连通性 |
//!
//! ## 核心设计原则
//!
//! - **明文驱动架构**：凭据不做脱敏化/替换，用户填入的原始值直接写入 TOML。
//! - **config_hash 求验（hash-gating）**：推送前计算母版内容的 SHA-256，
//!   推送完成后写入 Agent 配置的 `_agent_assistant_hash` 字段，供快照层读取对比。
//! - **文件锁保护**：所有写入均封装在 `with_lock` 内，防止并发修改同一配置文件。

use super::mcp_adapter::{resolve_target, McpNativeFormat};
use super::mcp_runtime::runtime_check;
use super::model::{
    CreateMcpRequest, CredentialConflict, McpPromotionResult, NativeMcpPromotionRequest,
    ProjectMcpPromotionRequest, PushMcpToAgentRequest, PushMcpToAgentResult,
    RemoveMcpFromAgentRequest, RemoveMcpFromAgentResult, SaveMcpRequest, SaveMcpResult,
    VerifyMcpInAgentRequest, VerifyMcpInAgentResult,
};
use super::rules::validate_project_root;
use super::snapshot::parse_native_mcp_body;
use super::Core;
use crate::core::{iox, mcp, paths, source};
use serde_json::{json, Map as JsonMap, Value};
use std::fs;
use std::process::Command;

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
            // 只比较运行时字段：config_hash 和 version 是内部追踪字段，
            // 不应参与「是否同一份配置」的判断，否则 backfill 后会误判为不同配置。
            if same_runtime_fields(existing, server) {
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
        // 提升为全局时必须计算 config_hash：
        // 原生配置读取的 server 对象没有 config_hash，直接写入母版后
        // push_mcp_to_agent 找不到 hash，_agent_assistant_hash 永远写不进原生配置，
        // 导致重启后 resolve_sync_state 返回 missing，状态无法持久化。
        let mut server_with_hash = server.clone();
        if server_with_hash.config_hash.is_empty() {
            server_with_hash.config_hash = server_with_hash.compute_config_hash();
        }
        source::write_mcp_server(&self.opts.home, &server_with_hash)?;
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
            // 只比较运行时字段：config_hash 和 version 是内部追踪字段，
            // 不应参与「是否同一份配置」的判断，否则 push backfill 后会误判为需要 force-import。
            if same_runtime_fields(existing, server) {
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
            // 运行时字段已更新，必须重算 config_hash 保持母版与原生配置的追踪一致性
            merged.config_hash = merged.compute_config_hash();
            source::write_mcp_server(&self.opts.home, &merged)
                .map_err(|error| format!("force-write global MCP {}: {error}", server.id))?;
            return Ok(McpPromotionResult {
                id: server.id.clone(),
                path: self.mcp_path(&server.id),
                status: "force-imported".to_string(),
            });
        }
        // 母版中不存在，直接新建；同样需要计算 config_hash
        let mut server_with_hash = server.clone();
        if server_with_hash.config_hash.is_empty() {
            server_with_hash.config_hash = server_with_hash.compute_config_hash();
        }
        source::write_mcp_server(&self.opts.home, &server_with_hash)?;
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

    pub(crate) fn create_global_mcp(
        &self,
        request: CreateMcpRequest,
    ) -> Result<SaveMcpResult, String> {
        let id = source::validate_mcp_id(&request.mcp_id)?;
        let transport = request.transport.trim().to_ascii_lowercase();
        match transport.as_str() {
            "stdio" => {
                if request.command.trim().is_empty() {
                    return Err("STDIO MCP requires non-empty command".to_string());
                }
            }
            "http" | "sse" => {
                if request.url.trim().is_empty() {
                    return Err(format!(
                        "{} MCP requires non-empty url",
                        transport.to_ascii_uppercase()
                    ));
                }
            }
            other => {
                return Err(format!(
                    "unsupported MCP transport `{other}`: expected stdio, http, or sse"
                ));
            }
        }
        self.with_lock(|| {
            let global = source::load(&self.opts.home)
                .map_err(|error| format!("load global MCP source: {error}"))?;
            let path = self.opts.home.join("mcp").join(format!("{id}.toml"));
            if global.mcp_servers.iter().any(|s| s.id == id) || path.exists() {
                return Err(format!(
                    "global MCP `{id}` already exists; refusing to overwrite"
                ));
            }
            let name = if request.name.trim().is_empty() {
                id.to_string()
            } else {
                request.name.trim().to_string()
            };
            let mut server = source::McpServer {
                id: id.to_string(),
                name,
                description: request.description.trim().to_string(),
                transport,
                command: request.command.trim().to_string(),
                url: request.url.trim().to_string(),
                args: request.args,
                recipe: request.recipe.trim().to_string(),
                env: request.env,
                headers: request.headers,
                version: 1,
                ..source::McpServer::default()
            };
            server.config_hash = server.compute_config_hash();
            source::write_mcp_server(&self.opts.home, &server)
                .map_err(|error| format!("create global MCP {id}: {error}"))?;
            Ok(SaveMcpResult {
                id: id.to_string(),
                path: self.mcp_path(id),
            })
        })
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
            // 每次保存自增 version，重算 config_hash（用于 Snapshot 层推送对齐检测）
            server.version = server.version.saturating_add(1);
            server.config_hash = server.compute_config_hash();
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
            let mut server = canonical
                .mcp_servers
                .into_iter()
                .find(|s| s.id == id)
                .ok_or_else(|| format!("global MCP {id} not found"))?;

            // ⚠️ [Bug Fix] 存量母版 TOML 可能没有 config_hash（提升时未计算，或历史数据）。
            // 原因：push 时判断 `if !server.config_hash.is_empty()` 决定是否写入
            //       _agent_assistant_hash，空 hash 被跳过导致原生配置永远不记录 hash，
            //       重启后 resolve_sync_state 读到 pushed_hash=="" 直接返回 missing。
            // 修复：push 前若 config_hash 为空，即时补算并写回母版，建立追踪链。
            if server.config_hash.is_empty() {
                server.config_hash = server.compute_config_hash();
                source::write_mcp_server(&self.opts.home, &server)
                    .map_err(|error| format!("backfill config_hash for MCP {id}: {error}"))?;
            }

            let (was_present, body) = match spec.format {
                McpNativeFormat::Toml => {
                    let mut root = read_toml_config(&target.physical_path)?;
                    let was_present = merge_toml_mcp_entry(&mut root, id, &server)?;
                    let body = toml::to_string_pretty(&root).map_err(|error| {
                        format!("serialize {}: {error}", target.physical_path.display())
                    })?;
                    (was_present, body)
                }
                McpNativeFormat::Json => {
                    let mut root = read_json_config(&target.physical_path)?;
                    let was_present = merge_json_mcp_entry(&mut root, id, &server)?;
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

            // 重新启用：成功写入目标 Agent 后，将其从 disabled_agents 移除并写回母版 TOML
            if server.disabled_agents.iter().any(|a| a == agent) {
                server.disabled_agents.retain(|a| a != agent);
                source::write_mcp_server(&self.opts.home, &server).map_err(|error| {
                    format!("clear disabled_agents for MCP {id}/{agent}: {error}")
                })?;
            }

            Ok(PushMcpToAgentResult {
                agent: agent.to_string(),
                path: format!("~/{}", target.logical_relative),
                physical_path: format!("~/{}", target.physical_relative),
                shared_target_id: target.shared_target_id,
                status: if was_present { "updated" } else { "written" }.to_string(),
            })
        })
    }

    /// 停用指定 Agent 上的 MCP：
    /// 1. 若母版中尚无该 `mcp_id`，先从该 Agent 原生配置解析并收录为全局母版（防止停用丢配置）；
    /// 2. 若原生配置存在，按 JSON (`mcpServers`) 或 TOML (`mcp_servers`) 移除该节点，完整保留其他字段与服务；
    /// 3. 将 `agent` 加入母版 `disabled_agents`（去重排序）并写回母版 TOML。
    pub(crate) fn remove_mcp_from_agent(
        &self,
        request: RemoveMcpFromAgentRequest,
    ) -> Result<RemoveMcpFromAgentResult, String> {
        let id = source::validate_mcp_id(&request.mcp_id)?;
        let agent = request.agent.trim();
        if agent.is_empty() {
            return Err("agent is required".to_string());
        }
        let (spec, target) = resolve_target(&self.opts.native_root, agent)?;
        let parser_agent = resolve_parser_agent(spec.format, agent);
        self.with_lock(|| {
            let canonical =
                source::load(&self.opts.home).map_err(|e| format!("load canonical: {e}"))?;
            let existing = canonical.mcp_servers.into_iter().find(|s| s.id == id);

            // 若原生文件存在，只读一次用于按需建母版及节点移除
            let mut server = match existing {
                Some(s) => s,
                None => {
                    if !target.physical_path.exists() {
                        return Err(format!(
                            "global MCP `{id}` not found and native config {} does not exist",
                            target.physical_path.display()
                        ));
                    }
                    let native_body =
                        fs::read_to_string(&target.physical_path).map_err(|error| {
                            format!("read {}: {error}", target.physical_path.display())
                        })?;
                    let mut native_server = parse_native_mcp_body(parser_agent, &native_body)?
                        .into_iter()
                        .find(|s| s.id == id)
                        .ok_or_else(|| {
                            format!("MCP `{id}` not found in canonical or native agent `{agent}`")
                        })?;
                    mcp::sanitize_imported_credentials(&mut native_server);
                    native_server.version = 1;
                    native_server.config_hash = native_server.compute_config_hash();
                    native_server
                }
            };

            let removed = if target.physical_path.exists() {
                match spec.format {
                    McpNativeFormat::Toml => {
                        let mut root = read_toml_config(&target.physical_path)?;
                        let removed = root
                            .as_table_mut()
                            .and_then(|t| t.get_mut("mcp_servers"))
                            .and_then(toml::Value::as_table_mut)
                            .and_then(|servers| servers.remove(id))
                            .is_some();
                        if removed {
                            let body = toml::to_string_pretty(&root).map_err(|error| {
                                format!("serialize {}: {error}", target.physical_path.display())
                            })?;
                            iox::atomic_write(&target.physical_path, body.as_bytes()).map_err(
                                |error| {
                                    format!("write {}: {error}", target.physical_path.display())
                                },
                            )?;
                        }
                        removed
                    }
                    McpNativeFormat::Json => {
                        let mut root = read_json_config(&target.physical_path)?;
                        let removed = root
                            .as_object_mut()
                            .and_then(|obj| obj.get_mut("mcpServers"))
                            .and_then(Value::as_object_mut)
                            .and_then(|servers| servers.remove(id))
                            .is_some();
                        if removed {
                            let body = serde_json::to_string_pretty(&root).map_err(|error| {
                                format!("serialize {}: {error}", target.physical_path.display())
                            })?;
                            iox::atomic_write(&target.physical_path, body.as_bytes()).map_err(
                                |error| {
                                    format!("write {}: {error}", target.physical_path.display())
                                },
                            )?;
                        }
                        removed
                    }
                }
            } else {
                false
            };

            if !server.disabled_agents.iter().any(|a| a == agent) {
                server.disabled_agents.push(agent.to_string());
                server.disabled_agents.sort();
                server.disabled_agents.dedup();
            }
            if server.config_hash.is_empty() {
                server.config_hash = server.compute_config_hash();
            }
            source::write_mcp_server(&self.opts.home, &server)
                .map_err(|error| format!("persist disabled_agents for MCP {id}: {error}"))?;

            Ok(RemoveMcpFromAgentResult {
                agent: agent.to_string(),
                path: format!("~/{}", target.logical_relative),
                physical_path: format!("~/{}", target.physical_relative),
                status: if removed {
                    "disabled"
                } else {
                    "already-absent"
                }
                .to_string(),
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
            let (s, d) = runtime_check(&actual, request.test_target.as_deref());
            (s, Some(d))
        } else {
            ("not-requested".to_string(), None)
        };
        // 若执行了 runtime_check，将结果持久化到母版 TOML 的 [agent_runtime.<agent>] 节，
        // 使得下次重启后 Snapshot 层能读取并恢复 🟢 状态，而不需要重新手动测试。
        if request.runtime_check {
            // 复用项目已有 time crate 生成 RFC3339 时间戳，避免重复手写 epoch 转换
            let verified_at = time::OffsetDateTime::now_utc()
                .format(&time::format_description::well_known::Rfc3339)
                .map_err(|e| format!("format runtime verified_at timestamp: {e}"))?;
            let record = source::AgentRuntimeRecord {
                status: runtime_status.clone(),
                verified_at,
            };
            // 写入失败只记录日志，不影响主流程返回值
            if let Err(e) = source::write_mcp_agent_runtime(&self.opts.home, id, agent, &record) {
                eprintln!("[warn] write_mcp_agent_runtime {id}/{agent}: {e}");
            }
        }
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

/// 对比两个 McpServer 的所有用户配置字段（name/recipe/command/url/args/env/headers），
/// 只排除 config_hash 和 version 这两个内部追踪字段。
/// 用于 promote 路径的"是否已是同一份配置"判断，避免因 backfill 造成的误判：
/// - config_hash 在 promote 新建时由 Rust 补算写入，从原生配置 promote 过来时为空，不能用于比较
/// - version 是自增计数器，同样不代表配置内容的差异
fn same_runtime_fields(a: &source::McpServer, b: &source::McpServer) -> bool {
    a.name == b.name
        && a.recipe == b.recipe
        && a.command == b.command
        && a.url == b.url
        && a.args == b.args
        && a.env == b.env
        && a.headers == b.headers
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
    // 写入 _agent_assistant_hash：Snapshot 层读取此字段做快速 hash 比对，Agent 本身忽略此字段
    if !server.config_hash.is_empty() {
        entry.insert(
            "_agent_assistant_hash".to_string(),
            Value::String(server.config_hash.clone()),
        );
    }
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
    // 写入 _agent_assistant_hash：与 JSON 分支相同，用于 Snapshot 快速对比
    if !server.config_hash.is_empty() {
        entry.insert(
            "_agent_assistant_hash".to_string(),
            toml::Value::String(server.config_hash.clone()),
        );
    }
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

fn resolve_parser_agent(format: McpNativeFormat, agent: &str) -> &str {
    if format == McpNativeFormat::Toml {
        "codex"
    } else if matches!(agent, "antigravity" | "antigravity-ide" | "antigravity-cli") {
        "antigravity"
    } else {
        agent
    }
}

pub(super) fn mcp_mismatched_fields(
    expected: &source::McpServer,
    actual: &source::McpServer,
) -> Vec<String> {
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

#[cfg(test)]
mod tests {
    use super::{mcp_mismatched_fields, Core};
    use crate::core::desktop::model::{Options, ProjectMcpPromotionRequest};
    use crate::core::source;
    use crate::core::test_support::TestDir;
    use std::fs;

    fn options(dir: &TestDir) -> Options {
        Options {
            home: dir.path().join("global/.agent-assistant"),
            projects_root: dir.path().join("projects"),
            native_root: dir.path().join("native"),
        }
    }

    fn project(dir: &TestDir) -> std::path::PathBuf {
        let project = dir.path().join("project");
        fs::create_dir_all(project.join(".agent-assistant/mcp")).unwrap();
        project
    }

    #[test]
    fn promotes_global_recipe_without_project_scope_leaking_into_snapshot() {
        let dir = TestDir::new("mcp-promotion");
        let project = project(&dir);
        fs::write(
            project.join(".agent-assistant/mcp/chrome-devtools.toml"),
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
            .join("global/.agent-assistant/mcp/chrome-devtools.toml")
            .is_file());
    }

    #[test]
    fn rejects_conflicting_global_mcp_instead_of_overwriting() {
        let dir = TestDir::new("mcp-promotion-conflict");
        let project = project(&dir);
        fs::create_dir_all(dir.path().join("global/.agent-assistant/mcp")).unwrap();
        fs::write(
            project.join(".agent-assistant/mcp/chrome-devtools.toml"),
            "[server]\nname = \"chrome-devtools\"\nrecipe = \"chrome-devtools\"\n",
        )
        .unwrap();
        fs::write(
            dir.path()
                .join("global/.agent-assistant/mcp/chrome-devtools.toml"),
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
                test_target: None,
            })
            .unwrap();
        assert_eq!(found.status, "found");

        // missing-mcp 不存在
        let missing = core
            .verify_mcp_in_agent(super::super::model::VerifyMcpInAgentRequest {
                mcp_id: "missing-mcp".to_string(),
                agent: "codex".to_string(),
                runtime_check: false,
                test_target: None,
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
                test_target: None,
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
                test_target: None,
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
    fn update_preserves_native_credentials_but_rejects_incomplete_handshake() {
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
                test_target: None,
            })
            .unwrap();
        assert_eq!(verification.status, "mismatch");
        assert_eq!(verification.mismatched_fields, vec!["env"]);
        assert_eq!(verification.runtime_status, "failed");
        assert!(verification
            .runtime_detail
            .unwrap()
            .error
            .unwrap()
            .contains("初始化响应缺少协议版本"));
    }

    #[test]
    fn initialize_only_is_not_a_functional_pass() {
        let server = crate::core::source::McpServer {
            command: "sh".into(),
            args: vec!["-c".into(), r#"read request; printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2024-11-05","capabilities":{"tools":{}},"serverInfo":{"name":"F2C MCP","version":"test"}}}'; read request; read request; printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"tools":[]}}'"#.into()],
            ..Default::default()
        };
        let (status, detail) = super::runtime_check(&server, None);
        assert_eq!(status, "not-tested", "初始化不能冒充功能验证通过");
        assert_eq!(detail.checks[2].status, "not-run");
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
            ..Default::default()
        };

        let (status, detail) = super::runtime_check(&server, None);
        assert_eq!(status, "failed");
        assert!(detail.error.unwrap().contains("响应前进程已退出"));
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

    /// 端到端验证：「适配」操作写入 _agent_assistant_hash → 模拟重启（重新 read_snapshot）→
    /// syncState 必须是 "synced" 而不是 "missing"。
    ///
    /// 这是核心持久化测试：复现用户反馈的「每次重启后状态恢复为灰色」Bug，
    /// 并验证修复后每次重启都能正确还原适配状态。
    #[test]
    fn push_then_restart_keeps_sync_state_synced() {
        let dir = TestDir::new("mcp-persist-restart");
        let opts = options(&dir);

        // 1. 准备母版 MCP（无 config_hash，模拟历史存量数据）
        fs::create_dir_all(opts.home.join("mcp")).unwrap();
        fs::write(
            opts.home.join("mcp/chrome-devtools.toml"),
            "[server]\nname = \"chrome-devtools\"\ncommand = \"node\"\nargs = [\"-y\", \"chrome-devtools-mcp@latest\"]\nversion = 0\n",
        )
        .unwrap();

        // 2. 准备 Antigravity IDE native root（antigravity-ide 使用 ~/.gemini/config/mcp_config.json）
        fs::create_dir_all(opts.native_root.join(".gemini/config")).unwrap();
        fs::write(
            opts.native_root.join(".gemini/config/mcp_config.json"),
            r#"{"mcpServers":{"existing":{"command":"keep"}}}"#,
        )
        .unwrap();
        // antigravity-ide 的路径是 ~/.gemini/antigravity/mcp_config.json（symlink → config）
        fs::create_dir_all(opts.native_root.join(".gemini/antigravity")).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            symlink(
                "../config/mcp_config.json",
                opts.native_root.join(".gemini/antigravity/mcp_config.json"),
            )
            .unwrap();
        }

        // 3. 准备 agent-assistant.toml（注册 antigravity agent）
        fs::create_dir_all(&opts.home).unwrap();
        fs::write(
            opts.home.join("agent-assistant.toml"),
            "[agents.antigravity]\nenabled = true\n",
        )
        .unwrap();

        let core = Core::new(opts.clone());

        // 4. 执行「适配」（push）——此时母版 config_hash 为空，backfill 逻辑应自动补算
        let push_result = core
            .push_mcp_to_agent(super::super::model::PushMcpToAgentRequest {
                mcp_id: "chrome-devtools".to_string(),
                agent: "antigravity-ide".to_string(),
            })
            .expect("push_mcp_to_agent 应成功");
        assert_eq!(push_result.status, "written", "首次推送应返回 written");

        // 5. 验证：母版 TOML 现在应该有 config_hash（backfill 写回）
        let raw = fs::read_to_string(opts.home.join("mcp/chrome-devtools.toml")).unwrap();
        assert!(
            raw.contains("config_hash"),
            "push 后母版 TOML 必须包含 config_hash 字段（backfill），实际内容：\n{raw}"
        );

        // 6. 验证：原生配置文件必须包含 _agent_assistant_hash
        let native_json =
            fs::read_to_string(opts.native_root.join(".gemini/config/mcp_config.json")).unwrap();
        let native: serde_json::Value = serde_json::from_str(&native_json).unwrap();
        let hash_in_native = native["mcpServers"]["chrome-devtools"]
            .get("_agent_assistant_hash")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        assert!(
            !hash_in_native.is_empty(),
            "_agent_assistant_hash 必须写入原生配置，实际 JSON：\n{native_json}"
        );

        // 7. 验证：母版 config_hash 与原生 _agent_assistant_hash 一致
        let canonical = crate::core::source::load(&opts.home).unwrap();
        let server = canonical
            .mcp_servers
            .iter()
            .find(|s| s.id == "chrome-devtools")
            .expect("mother TOML 必须存在 chrome-devtools");
        assert_eq!(
            server.config_hash, hash_in_native,
            "母版 config_hash 与原生 _agent_assistant_hash 必须一致"
        );

        // 8. 模拟重启：重新构造 Core（新进程语义）并 read_snapshot
        let core_after_restart = Core::new(opts.clone());
        let snapshot = core_after_restart
            .read_snapshot()
            .expect("重启后 read_snapshot 必须成功");

        // 9. 核心断言：重启后 chrome-devtools 的 antigravity-ide adapter syncState 必须是 synced
        let mcp_item = snapshot
            .global
            .mcp
            .iter()
            .find(|m| m.server_id == "chrome-devtools")
            .expect("Snapshot 中必须包含 chrome-devtools");

        let adapter = mcp_item
            .adapters
            .iter()
            .find(|a| a.agent == "antigravity-ide")
            .expect("必须包含 antigravity-ide adapter");

        assert_eq!(
            adapter.sync_state, "synced",
            "重启后 syncState 必须是 synced，不能是 missing/mismatch。\
            \n这是「每次重启都需要手动再次适配」Bug 的核心回归测试。\
            \n实际值：{}",
            adapter.sync_state
        );
    }

    #[test]
    fn mcp_runtime_status_persisted_and_restores_green_dot_after_restart() {
        let dir = TestDir::new("mcp-runtime-persist-test");
        let opts = options(&dir);

        // 1. 准备全局 chrome-devtools 母版
        let server = source::McpServer {
            id: "chrome-devtools".to_string(),
            name: "chrome-devtools".to_string(),
            recipe: "chrome-devtools".to_string(),
            runner: "npx".to_string(),
            package: "chrome-devtools-mcp@latest".to_string(),
            args: vec!["--no-usage-statistics".to_string()],
            ..source::McpServer::default()
        };
        source::write_mcp_server(&opts.home, &server).unwrap();

        // 2. 准备 cursor 原生目录与配置
        fs::create_dir_all(opts.native_root.join(".cursor")).unwrap();
        fs::write(
            opts.native_root.join(".cursor/mcp.json"),
            r#"{"mcpServers":{}}"#,
        )
        .unwrap();

        // 3. 注册 cursor
        fs::create_dir_all(&opts.home).unwrap();
        fs::write(
            opts.home.join("agent-assistant.toml"),
            "[agents.cursor]\nenabled = true\n",
        )
        .unwrap();

        let core = Core::new(opts.clone());

        // 4. 执行适配推送
        let push_result = core
            .push_mcp_to_agent(super::super::model::PushMcpToAgentRequest {
                mcp_id: "chrome-devtools".to_string(),
                agent: "cursor".to_string(),
            })
            .expect("push 应成功");
        assert_eq!(push_result.status, "written");

        // 5. 模拟测试通过并写回 agent_runtime
        let record = source::AgentRuntimeRecord {
            status: "functional-passed".to_string(),
            verified_at: "2026-10-01T15:30:00Z".to_string(),
        };
        source::write_mcp_agent_runtime(&opts.home, "chrome-devtools", "cursor", &record)
            .expect("持久化写入 agent_runtime 应成功");

        // 6. 验证母版 TOML 确实包含了 [agent_runtime.cursor]
        let toml_content = fs::read_to_string(opts.home.join("mcp/chrome-devtools.toml")).unwrap();
        assert!(
            toml_content.contains("[agent_runtime.cursor]"),
            "TOML 中必须持久化保存 [agent_runtime.cursor]，实际内容：\n{toml_content}"
        );
        assert!(toml_content.contains("functional-passed"));

        // 7. 模拟桌面客户端重启：构造全新 Core 实例并重新加载 Snapshot
        let core_after_restart = Core::new(opts.clone());
        let snapshot = core_after_restart
            .read_snapshot()
            .expect("重启后读取快照必须成功");

        let mcp_item = snapshot
            .global
            .mcp
            .iter()
            .find(|m| m.server_id == "chrome-devtools")
            .expect("必须找到 chrome-devtools");

        let cursor_adapter = mcp_item
            .adapters
            .iter()
            .find(|a| a.agent == "cursor")
            .expect("必须找到 cursor adapter");

        // 8. 核心断言：重启后 lastRuntimeStatus 必须是 functional-passed，前端据此亮 🟢
        assert_eq!(
            cursor_adapter.last_runtime_status, "functional-passed",
            "重启后 last_runtime_status 必须为 functional-passed，前端据此恢复 🟢 绿灯，绝不能是空字符串导致变灰 ⚫"
        );
        assert_eq!(
            cursor_adapter.sync_state, "synced",
            "重启后 sync_state 必须保持 synced"
        );
    }

    #[test]
    #[ignore]
    fn run_real_verify_on_cursor() {
        let core = Core::from_env().expect("Core::from_env 必须成功");
        let result = core
            .verify_mcp_in_agent(super::super::model::VerifyMcpInAgentRequest {
                mcp_id: "chrome-devtools".to_string(),
                agent: "cursor".to_string(),
                runtime_check: true,
                test_target: None,
            })
            .expect("verify 应成功");
        println!("\n====== REAL VERIFY RESULT ======");
        println!("runtime_status: {}", result.runtime_status);
        println!("status: {}", result.status);
        if let Some(detail) = &result.runtime_detail {
            println!("latency: {:?}ms", detail.latency_ms);
            println!("tool_count: {:?}", detail.tool_count);
            for c in &detail.checks {
                println!(
                    "  stage [{}]: status={} msg={}",
                    c.stage, c.status, c.message
                );
            }
        }
        println!("================================\n");
        assert_eq!(result.runtime_status, "functional-passed");
    }

    #[test]
    #[ignore]
    fn run_real_verify_all_agents() {
        let core = Core::from_env().expect("Core::from_env 必须成功");
        let agents = ["cursor", "codex", "antigravity-ide", "antigravity"];
        for agent in agents {
            match core.verify_mcp_in_agent(super::super::model::VerifyMcpInAgentRequest {
                mcp_id: "chrome-devtools".to_string(),
                agent: agent.to_string(),
                runtime_check: true,
                test_target: None,
            }) {
                Ok(res) => println!(
                    "{agent}: runtime_status={} status={}",
                    res.runtime_status, res.status
                ),
                Err(err) => println!("{agent}: error={err}"),
            }
        }
    }

    #[test]
    #[ignore]
    fn dump_chrome_devtools_snapshot() {
        let core = Core::from_env().expect("Core::from_env 必须成功");
        let snapshot = core.read_snapshot().expect("read_snapshot 必须成功");
        let mcp = snapshot
            .global
            .mcp
            .iter()
            .find(|m| m.server_id == "chrome-devtools")
            .expect("found chrome-devtools");
        for a in &mcp.adapters {
            println!(
                "ADAPTER: agent={} sync_state={} last_runtime_status={:?}",
                a.agent, a.sync_state, a.last_runtime_status
            );
        }
    }

    #[test]
    fn create_global_mcp_supports_stdio_and_http_and_rejects_duplicate() {
        let dir = TestDir::new("mcp-create-test");
        let opts = options(&dir);
        let core = Core::new(opts.clone());

        let stdio = core
            .create_global_mcp(super::super::model::CreateMcpRequest {
                mcp_id: "local-search".to_string(),
                name: "Local Search".to_string(),
                description: "测试本地检索".to_string(),
                transport: "stdio".to_string(),
                command: "npx".to_string(),
                args: vec!["-y".to_string(), "example-mcp@1.0.0".to_string()],
                url: String::new(),
                env: std::collections::BTreeMap::from([(
                    "API_KEY".to_string(),
                    "fixture-placeholder-value".to_string(),
                )]),
                headers: std::collections::BTreeMap::new(),
                recipe: String::new(),
            })
            .expect("create STDIO MCP should succeed");
        assert_eq!(stdio.id, "local-search");

        let http = core
            .create_global_mcp(super::super::model::CreateMcpRequest {
                mcp_id: "remote-sse".to_string(),
                name: "Remote SSE".to_string(),
                description: "测试远程 SSE".to_string(),
                transport: "sse".to_string(),
                command: String::new(),
                args: Vec::new(),
                url: "https://mcp.example.com/sse".to_string(),
                env: std::collections::BTreeMap::new(),
                headers: std::collections::BTreeMap::from([(
                    "Authorization".to_string(),
                    "Bearer fixture-token".to_string(),
                )]),
                recipe: String::new(),
            })
            .expect("create SSE MCP should succeed");
        assert_eq!(http.id, "remote-sse");

        // 重名拒绝覆盖（Fail-Fast）
        let dup_err = core
            .create_global_mcp(super::super::model::CreateMcpRequest {
                mcp_id: "local-search".to_string(),
                name: "Duplicate".to_string(),
                description: String::new(),
                transport: "stdio".to_string(),
                command: "node".to_string(),
                args: Vec::new(),
                url: String::new(),
                env: std::collections::BTreeMap::new(),
                headers: std::collections::BTreeMap::new(),
                recipe: String::new(),
            })
            .expect_err("duplicate MCP id must be rejected");
        assert!(dup_err.contains("already exists"));

        // 缺少 command / url 或非法 transport 必须报错
        assert!(core
            .create_global_mcp(super::super::model::CreateMcpRequest {
                mcp_id: "bad-stdio".to_string(),
                name: "Bad".to_string(),
                description: String::new(),
                transport: "stdio".to_string(),
                command: "   ".to_string(),
                args: Vec::new(),
                url: String::new(),
                env: std::collections::BTreeMap::new(),
                headers: std::collections::BTreeMap::new(),
                recipe: String::new(),
            })
            .is_err());
        assert!(core
            .create_global_mcp(super::super::model::CreateMcpRequest {
                mcp_id: "bad-http".to_string(),
                name: "Bad".to_string(),
                description: String::new(),
                transport: "http".to_string(),
                command: String::new(),
                args: Vec::new(),
                url: String::new(),
                env: std::collections::BTreeMap::new(),
                headers: std::collections::BTreeMap::new(),
                recipe: String::new(),
            })
            .is_err());
        assert!(core
            .create_global_mcp(super::super::model::CreateMcpRequest {
                mcp_id: "bad-transport".to_string(),
                name: "Bad".to_string(),
                description: String::new(),
                transport: "grpc".to_string(),
                command: "node".to_string(),
                args: Vec::new(),
                url: String::new(),
                env: std::collections::BTreeMap::new(),
                headers: std::collections::BTreeMap::new(),
                recipe: String::new(),
            })
            .is_err());

        // 持久化与 Snapshot transport 推导校验
        let canonical = source::load(&opts.home).unwrap();
        let saved_stdio = canonical
            .mcp_servers
            .iter()
            .find(|s| s.id == "local-search")
            .unwrap();
        assert_eq!(saved_stdio.version, 1);
        assert!(!saved_stdio.config_hash.is_empty());

        let snapshot = core.read_snapshot().unwrap();
        assert_eq!(
            snapshot
                .global
                .mcp
                .iter()
                .find(|m| m.server_id == "local-search")
                .unwrap()
                .transport,
            "stdio"
        );
        assert_eq!(
            snapshot
                .global
                .mcp
                .iter()
                .find(|m| m.server_id == "remote-sse")
                .unwrap()
                .transport,
            "sse"
        );
    }

    #[test]
    fn remove_mcp_from_json_and_toml_preserves_other_entries_and_push_clears_disabled() {
        let dir = TestDir::new("mcp-remove-reenable-test");
        let opts = options(&dir);
        fs::create_dir_all(&opts.home).unwrap();
        fs::write(
            opts.home.join("agent-assistant.toml"),
            "[agents.cursor]\nenabled = true\n[agents.codex]\nenabled = true\n",
        )
        .unwrap();

        // 准备 cursor JSON（含其他服务与顶层未知字段）
        fs::create_dir_all(opts.native_root.join(".cursor")).unwrap();
        fs::write(
            opts.native_root.join(".cursor/mcp.json"),
            r#"{"customTopLevel":true,"mcpServers":{"keep-me":{"command":"echo"}}}"#,
        )
        .unwrap();

        // 准备 codex TOML（含其他服务与顶层字段）
        fs::create_dir_all(opts.native_root.join(".codex")).unwrap();
        fs::write(
            opts.native_root.join(".codex/config.toml"),
            "model = \"fixture\"\n\n[mcp_servers.keep-codex]\ncommand = \"echo\"\n",
        )
        .unwrap();

        let core = Core::new(opts.clone());
        core.create_global_mcp(super::super::model::CreateMcpRequest {
            mcp_id: "demo-svc".to_string(),
            name: "Demo Service".to_string(),
            description: String::new(),
            transport: "stdio".to_string(),
            command: "node".to_string(),
            args: vec!["server.js".to_string()],
            url: String::new(),
            env: std::collections::BTreeMap::new(),
            headers: std::collections::BTreeMap::new(),
            recipe: String::new(),
        })
        .unwrap();

        // 推送到 cursor 与 codex
        core.push_mcp_to_agent(super::super::model::PushMcpToAgentRequest {
            mcp_id: "demo-svc".to_string(),
            agent: "cursor".to_string(),
        })
        .unwrap();
        core.push_mcp_to_agent(super::super::model::PushMcpToAgentRequest {
            mcp_id: "demo-svc".to_string(),
            agent: "codex".to_string(),
        })
        .unwrap();

        // 从 cursor 与 codex 停用
        let rem_cursor = core
            .remove_mcp_from_agent(super::super::model::RemoveMcpFromAgentRequest {
                mcp_id: "demo-svc".to_string(),
                agent: "cursor".to_string(),
            })
            .unwrap();
        assert_eq!(rem_cursor.status, "disabled");
        let rem_cursor_again = core
            .remove_mcp_from_agent(super::super::model::RemoveMcpFromAgentRequest {
                mcp_id: "demo-svc".to_string(),
                agent: "cursor".to_string(),
            })
            .unwrap();
        assert_eq!(rem_cursor_again.status, "already-absent");

        let rem_codex = core
            .remove_mcp_from_agent(super::super::model::RemoveMcpFromAgentRequest {
                mcp_id: "demo-svc".to_string(),
                agent: "codex".to_string(),
            })
            .unwrap();
        assert_eq!(rem_codex.status, "disabled");

        // 确认 JSON 与 TOML 其他字段/服务完整保留
        let cursor_json: serde_json::Value = serde_json::from_str(
            &fs::read_to_string(opts.native_root.join(".cursor/mcp.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(cursor_json["customTopLevel"], true);
        assert!(cursor_json["mcpServers"].get("keep-me").is_some());
        assert!(cursor_json["mcpServers"].get("demo-svc").is_none());

        let codex_toml: toml::Value =
            fs::read_to_string(opts.native_root.join(".codex/config.toml"))
                .unwrap()
                .parse()
                .unwrap();
        assert_eq!(codex_toml["model"].as_str(), Some("fixture"));
        assert!(codex_toml["mcp_servers"].get("keep-codex").is_some());
        assert!(codex_toml["mcp_servers"].get("demo-svc").is_none());

        // Snapshot 应识别 cursor 与 codex 为 disabled
        let snap_disabled = core.read_snapshot().unwrap();
        let item = snap_disabled
            .global
            .mcp
            .iter()
            .find(|m| m.server_id == "demo-svc")
            .unwrap();
        assert_eq!(
            item.adapters
                .iter()
                .find(|a| a.agent == "cursor")
                .unwrap()
                .sync_state,
            "disabled"
        );
        assert_eq!(
            item.adapters
                .iter()
                .find(|a| a.agent == "codex")
                .unwrap()
                .sync_state,
            "disabled"
        );

        // 重新推送到 cursor：应清除 disabled_agents 中 cursor，但保留 codex
        core.push_mcp_to_agent(super::super::model::PushMcpToAgentRequest {
            mcp_id: "demo-svc".to_string(),
            agent: "cursor".to_string(),
        })
        .unwrap();
        let canonical = source::load(&opts.home).unwrap();
        let saved = canonical
            .mcp_servers
            .iter()
            .find(|s| s.id == "demo-svc")
            .unwrap();
        assert_eq!(saved.disabled_agents, vec!["codex".to_string()]);
    }

    #[test]
    fn remove_native_only_mcp_promotes_canonical_before_removing() {
        let dir = TestDir::new("mcp-remove-native-only-test");
        let opts = options(&dir);
        fs::create_dir_all(&opts.home).unwrap();
        fs::write(
            opts.home.join("agent-assistant.toml"),
            "[agents.cursor]\nenabled = true\n",
        )
        .unwrap();
        fs::create_dir_all(opts.native_root.join(".cursor")).unwrap();
        fs::write(
            opts.native_root.join(".cursor/mcp.json"),
            r#"{"mcpServers":{"native-only":{"command":"uvx","args":["my-tool"]},"stay":{"command":"echo"}}}"#,
        )
        .unwrap();

        let core = Core::new(opts.clone());
        let res = core
            .remove_mcp_from_agent(super::super::model::RemoveMcpFromAgentRequest {
                mcp_id: "native-only".to_string(),
                agent: "cursor".to_string(),
            })
            .expect("native-only disable should auto-create canonical first");
        assert_eq!(res.status, "disabled");

        // 母版已创建并保留配置与 config_hash
        let canonical = source::load(&opts.home).unwrap();
        let saved = canonical
            .mcp_servers
            .iter()
            .find(|s| s.id == "native-only")
            .expect("canonical must be created before removing native entry");
        assert_eq!(saved.command, "uvx");
        assert_eq!(saved.args, vec!["my-tool".to_string()]);
        assert!(!saved.config_hash.is_empty());
        assert_eq!(saved.disabled_agents, vec!["cursor".to_string()]);

        // 原生文件移除了 native-only，保留了 stay
        let native: serde_json::Value = serde_json::from_str(
            &fs::read_to_string(opts.native_root.join(".cursor/mcp.json")).unwrap(),
        )
        .unwrap();
        assert!(native["mcpServers"].get("native-only").is_none());
        assert!(native["mcpServers"].get("stay").is_some());
    }

    #[test]
    fn snapshot_resolves_all_four_sync_states_including_hashless_native_entries() {
        let dir = TestDir::new("mcp-four-states-test");
        let opts = options(&dir);
        fs::create_dir_all(&opts.home).unwrap();
        fs::write(
            opts.home.join("agent-assistant.toml"),
            "[agents.cursor]\nenabled = true\n[agents.codex]\nenabled = true\n[agents.gemini]\nenabled = true\n[agents.windsurf]\nenabled = true\n",
        )
        .unwrap();

        let core = Core::new(opts.clone());
        core.create_global_mcp(super::super::model::CreateMcpRequest {
            mcp_id: "matrix-svc".to_string(),
            name: "Matrix Svc".to_string(),
            description: String::new(),
            transport: "stdio".to_string(),
            command: "node".to_string(),
            args: vec!["index.js".to_string()],
            url: String::new(),
            env: std::collections::BTreeMap::new(),
            headers: std::collections::BTreeMap::new(),
            recipe: String::new(),
        })
        .unwrap();

        // 1. cursor: 无 hash 但运行时字段完全一致 → synced
        fs::create_dir_all(opts.native_root.join(".cursor")).unwrap();
        fs::write(
            opts.native_root.join(".cursor/mcp.json"),
            r#"{"mcpServers":{"matrix-svc":{"command":"node","args":["index.js"]}}}"#,
        )
        .unwrap();

        // 2. gemini: 无 hash 且 args 不一致 → mismatch
        fs::create_dir_all(opts.native_root.join(".gemini")).unwrap();
        fs::write(
            opts.native_root.join(".gemini/settings.json"),
            r#"{"mcpServers":{"matrix-svc":{"command":"node","args":["old.js"]}}}"#,
        )
        .unwrap();

        // 3. codex: 已停用（disabled_agents 包含 codex，原生无节点）→ disabled
        core.remove_mcp_from_agent(super::super::model::RemoveMcpFromAgentRequest {
            mcp_id: "matrix-svc".to_string(),
            agent: "codex".to_string(),
        })
        .unwrap();

        // 4. windsurf: 存在空配置文件但无节点且未停用 → missing
        fs::create_dir_all(opts.native_root.join(".codeium/windsurf")).unwrap();
        fs::write(
            opts.native_root.join(".codeium/windsurf/mcp_config.json"),
            r#"{"mcpServers":{}}"#,
        )
        .unwrap();

        let snap = core.read_snapshot().unwrap();
        let item = snap
            .global
            .mcp
            .iter()
            .find(|m| m.server_id == "matrix-svc")
            .unwrap();
        let state_for = |agent: &str| {
            item.adapters
                .iter()
                .find(|a| a.agent == agent)
                .unwrap()
                .sync_state
                .as_str()
        };
        assert_eq!(state_for("cursor"), "synced");
        assert_eq!(state_for("gemini"), "mismatch");
        assert_eq!(state_for("codex"), "disabled");
        assert_eq!(state_for("windsurf"), "missing");
    }
}
