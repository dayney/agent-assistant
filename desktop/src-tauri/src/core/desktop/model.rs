//! model 模块 — Desktop Core 全局数据结构定义
//!
//! 包含所有 Tauri 命令的请求（Request）和响应（Response）类型定义。
//!
//! ## 主要分层
//!
//! - **输入/输出全局快照**：`WorkspaceSnapshot`（应用加载所需的全量数据）
//! - **Rule 请求响应**：`RuleRequest` / `RuleWorkspace` / `SaveRuleRequest` / `SyncRulesRequest` 等
//! - **MCP 请求响应**：`SaveMcpRequest` / `PushMcpToAgentRequest` / `VerifyMcpInAgentResult` 等
//! - **运行时配置**：`Options`（Core 的路径配置）
//!
//! 所有导出到前端的类型均标注了 `#[serde(rename_all = "camelCase")]`，
//! 保证前端 TS 类型与 Rust 定义的命名规范一致。

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::PathBuf;

/// Core 运行时路径配置
///
/// 由 `Core::from_env()` 从环境变量读取并实例化。
#[derive(Clone, Debug)]
pub(crate) struct Options {
    /// 全局 agent-assistant 配置目录（默认 `~/.agent-assistant`）
    pub(crate) home: PathBuf,
    /// 项目根目录（默认 `~/git/work`）
    pub(crate) projects_root: PathBuf,
    /// 用户家目录（用于展开 Agent 的用户级路径）
    pub(crate) native_root: PathBuf,
}

/// 工作区全局快照（封装应用内所有可展示数据）
///
/// 对应 Tauri 命令 `get_workspace_snapshot` 的返回内容。
/// 前端将这个快照存入 React Context，驱动整个界面渲染。
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceSnapshot {
    /// 快照格式版本（当前固定为 1）
    pub(crate) schema_version: u32,
    /// 运行模式（"real" 表示真实 Tauri 进程）
    pub(crate) mode: String,
    /// 快照生成时间 RFC3339 格式
    pub(crate) generated_at: String,
    /// 摘要数据（Agent 数/项目数/组件数/需关注数）
    pub(crate) metrics: Metrics,
    /// 全局配置内容（全局 Rules/MCP/Skills/原生来源）
    pub(crate) global: Global,
    /// 每个已启用 Agent 的摘要信息
    pub(crate) agents: Vec<AgentSummary>,
    /// 每个已登记项目的摘要信息
    pub(crate) projects: Vec<ProjectSummary>,
    /// 最近的操作日志条目
    pub(crate) activity: Vec<ActivityItem>,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Metrics {
    pub(crate) agents: usize,
    pub(crate) projects: usize,
    pub(crate) components: usize,
    pub(crate) attention: usize,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Global {
    pub(crate) canonical_state: String,
    pub(crate) canonical_path: String,
    pub(crate) rules: Vec<GlobalRuleItem>,
    pub(crate) native_rules: Vec<NativeRuleSource>,
    pub(crate) mcp: Vec<GlobalMcpItem>,
    pub(crate) native_mcp_items: Vec<GlobalMcpItem>,
    pub(crate) native_mcp: Vec<NativeMcpSource>,
    pub(crate) skills: usize,
    pub(crate) native_skills: Vec<NativeSkillSource>,
    pub(crate) hooks: usize,
    pub(crate) native_hooks: Vec<NativeHookSource>,
    pub(crate) subagents: usize,
    pub(crate) native_subagents: Vec<NativeSkillSource>,
    pub(crate) workflows: usize,
    pub(crate) native_workflows: Vec<NativeWorkflowSource>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NativeRuleSource {
    pub(crate) agent: String,
    pub(crate) kind: String,
    pub(crate) path: String,
    pub(crate) state: String,
    pub(crate) reason: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GlobalRuleItem {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) description: String,
    pub(crate) enabled: bool,
    pub(crate) source: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GlobalMcpItem {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) description: String,
    pub(crate) transport: String,
    pub(crate) endpoint: String,
    pub(crate) secret_refs: Vec<String>,
    pub(crate) source: String,
    pub(crate) scope: String,
    pub(crate) recipe: String,
    pub(crate) recipe_status: String,
    pub(crate) credential_state: String,
    pub(crate) agents: Vec<String>,
    pub(crate) category: String,
    pub(crate) can_promote: bool,
    pub(crate) server_id: String,
    pub(crate) credentials: Vec<McpCredential>,
    pub(crate) adapters: Vec<McpAdapter>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct McpCredential {
    pub(crate) key: String,
    pub(crate) source: String,
    pub(crate) status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) reference: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct McpAdapter {
    pub(crate) agent: String,
    pub(crate) status: String,
    /// Snapshot 层 hash 比对结果，驱动前端矩阵与按钮逻辑（无需前端再调 verifyMcpInAgent）
    /// "synced" | "mismatch" | "disabled" | "missing" | "unsupported" | "unknown"
    pub(crate) sync_state: String,
    /// 上次推送写入 Agent 配置的 config_hash（从 _agent_assistant_hash 字段读取）
    pub(crate) pushed_config_hash: String,
    /// 上次成功执行 runtime_check 的结果，来自母版 TOML [agent_runtime.<id>].status。
    /// 重启后由 Snapshot 层读取，前端据此恢复 🟢 状态，无需用户重新点「测试」。
    /// 空字符串表示从未测试过。
    pub(crate) last_runtime_status: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectMcpItem {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) transport: String,
    pub(crate) endpoint: String,
    pub(crate) secret_refs: Vec<String>,
    pub(crate) recipe: String,
    pub(crate) recipe_status: String,
    pub(crate) credential_state: String,
    pub(crate) credentials: Vec<McpCredential>,
    pub(crate) adapters: Vec<McpAdapter>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NativeMcpSource {
    pub(crate) agent: String,
    pub(crate) path: String,
    pub(crate) state: String,
    pub(crate) reason: String,
    pub(crate) server_count: usize,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NativeSkillSource {
    pub(crate) agent: String,
    pub(crate) path: String,
    pub(crate) state: String,
    pub(crate) reason: String,
    pub(crate) items: Vec<NativeSkillItem>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NativeSkillItem {
    pub(crate) name: String,
    pub(crate) path: String,
    pub(crate) state: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NativeWorkflowSource {
    pub(crate) agent: String,
    pub(crate) path: String,
    pub(crate) state: String,
    pub(crate) reason: String,
    pub(crate) items: Vec<NativeSkillItem>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NativeHookSource {
    pub(crate) agent: String,
    pub(crate) path: String,
    pub(crate) state: String,
    pub(crate) reason: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CapabilityReport {
    pub(crate) memory: String,
    pub(crate) components: BTreeMap<String, String>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub(crate) note: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AgentSummary {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) vendor: String,
    pub(crate) version: String,
    pub(crate) health: String,
    pub(crate) sync_state: String,
    pub(crate) capabilities: CapabilityReport,
    pub(crate) last_applied: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectSummary {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) path: String,
    pub(crate) profile: String,
    pub(crate) stack: Vec<String>,
    pub(crate) agents: Vec<String>,
    pub(crate) mcp: Vec<ProjectMcpItem>,
    pub(crate) sync_state: String,
    pub(crate) updated_at: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectMcpPromotionRequest {
    pub(crate) project_path: String,
    pub(crate) mcp_id: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NativeMcpPromotionRequest {
    pub(crate) agent: String,
    pub(crate) mcp_id: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct McpPromotionResult {
    pub(crate) id: String,
    pub(crate) path: String,
    pub(crate) status: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ActivityItem {
    pub(crate) id: String,
    pub(crate) title: String,
    pub(crate) detail: String,
    pub(crate) timestamp: String,
    pub(crate) tone: String,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ApplyPreview {
    pub(crate) files: usize,
    pub(crate) partial: usize,
    pub(crate) unsupported: usize,
    pub(crate) warnings: Vec<String>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum RuleScope {
    #[default]
    Global,
    Project,
}

impl RuleScope {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Global => "global",
            Self::Project => "project",
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RuleRequest {
    #[serde(default)]
    pub(crate) scope: RuleScope,
    #[serde(default)]
    pub(crate) project_path: String,
    #[serde(default)]
    pub(crate) agents: Vec<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SaveRuleRequest {
    #[serde(flatten)]
    pub(crate) rule: RuleRequest,
    pub(crate) body: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SyncRulesRequest {
    #[serde(flatten)]
    pub(crate) rule: RuleRequest,
    #[serde(default)]
    pub(crate) resolution: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ImportNativeRuleRequest {
    #[serde(flatten)]
    pub(crate) rule: RuleRequest,
    pub(crate) agent: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RuleDocument {
    pub(crate) scope: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub(crate) project_path: String,
    pub(crate) canonical_path: String,
    pub(crate) body: String,
    pub(crate) fragments: Vec<String>,
    pub(crate) agents: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RuleTarget {
    pub(crate) agent: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub(crate) path: String,
    pub(crate) supported: bool,
    pub(crate) status: String,
    pub(crate) blocked: bool,
    pub(crate) will_write: bool,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub(crate) diff: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub(crate) reason: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RuleWorkspace {
    pub(crate) document: RuleDocument,
    pub(crate) targets: Vec<RuleTarget>,
    pub(crate) available_agents: Vec<String>,
    pub(crate) blocked: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RuleBackup {
    pub(crate) agent: String,
    pub(crate) source_path: String,
    pub(crate) backup_path: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RuleSyncResult {
    pub(crate) preview: RuleWorkspace,
    pub(crate) applied: bool,
    pub(crate) backups: Vec<RuleBackup>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectRuleSource {
    pub(crate) path: String,
    pub(crate) agents: Vec<String>,
    pub(crate) body: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectRuleImport {
    pub(crate) path: String,
    pub(crate) sources: Vec<ProjectRuleSource>,
    pub(crate) needs_analysis: bool,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct RuleProposal {
    pub(crate) body: String,
    pub(crate) notes: Vec<String>,
    pub(crate) analyzer: String,
    pub(crate) requires_ai: bool,
}

#[derive(Clone, Debug, Deserialize)]
pub(crate) struct ProjectPathRequest {
    pub(crate) path: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CreateMcpRequest {
    pub(crate) mcp_id: String,
    pub(crate) name: String,
    #[serde(default)]
    pub(crate) description: String,
    /// "stdio" | "http" | "sse"
    pub(crate) transport: String,
    #[serde(default)]
    pub(crate) command: String,
    #[serde(default)]
    pub(crate) args: Vec<String>,
    #[serde(default)]
    pub(crate) url: String,
    #[serde(default)]
    pub(crate) env: BTreeMap<String, String>,
    #[serde(default)]
    pub(crate) headers: BTreeMap<String, String>,
    #[serde(default)]
    pub(crate) recipe: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RemoveMcpFromAgentRequest {
    pub(crate) mcp_id: String,
    pub(crate) agent: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RemoveMcpFromAgentResult {
    pub(crate) agent: String,
    pub(crate) path: String,
    pub(crate) physical_path: String,
    /// "disabled" | "already-absent"
    pub(crate) status: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SaveMcpRequest {
    pub(crate) mcp_id: String,
    pub(crate) name: String,
    /// 用户自定义功能简介
    pub(crate) description: String,
    pub(crate) recipe: String,
    /// stdio 端点：command
    pub(crate) command: String,
    /// SSE/HTTP 端点：url
    pub(crate) url: String,
    /// 凭据字段映射：key → reference（如 ${secret:X}）
    pub(crate) env: BTreeMap<String, String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SaveMcpResult {
    pub(crate) id: String,
    pub(crate) path: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PushMcpToAgentRequest {
    /// global MCP 的 serverId
    pub(crate) mcp_id: String,
    /// 目标 Agent 标识，如 "cursor" / "antigravity" / "gemini"
    pub(crate) agent: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PushMcpToAgentResult {
    pub(crate) agent: String,
    pub(crate) path: String,
    pub(crate) physical_path: String,
    pub(crate) shared_target_id: String,
    /// "written" | "updated" | "unsupported"
    pub(crate) status: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VerifyMcpInAgentRequest {
    pub(crate) mcp_id: String,
    pub(crate) agent: String,
    #[serde(default)]
    pub(crate) runtime_check: bool,
    #[serde(default)]
    pub(crate) test_target: Option<String>,
}

/// 凭据字段在 agent 配置与 canonical 配置之间的值差异
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CredentialConflict {
    /// 凭据字段名，如 "personalToken"
    pub(crate) key: String,
    /// agent 配置中当前的值（可能是明文或引用）
    pub(crate) agent_value: String,
    /// canonical 配置中将要写入的值
    pub(crate) canonical_value: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RuntimeDetail {
    /// 测试协议类型："stdio" | "http"
    pub(crate) protocol: String,
    /// 响应耗时（毫秒），None 表示未完成
    pub(crate) latency_ms: Option<u64>,
    /// MCP server 声明的工具数量
    pub(crate) tool_count: Option<usize>,
    /// MCP server 的名称（来自 initialize 响应）
    pub(crate) server_name: Option<String>,
    /// 详细错误或诊断信息
    pub(crate) error: Option<String>,
    pub(crate) checked_at: String,
    pub(crate) checks: Vec<RuntimeCheck>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RuntimeCheck {
    pub(crate) stage: String,
    pub(crate) status: String,
    pub(crate) message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VerifyMcpInAgentResult {
    pub(crate) agent: String,
    pub(crate) path: String,
    pub(crate) physical_path: String,
    pub(crate) shared_target_id: String,
    pub(crate) mismatched_fields: Vec<String>,
    pub(crate) runtime_status: String,
    /// "found" | "missing" | "file-missing" | "parse-error" | "unsupported"
    pub(crate) status: String,
    /// 凭据字段冲突列表：agent 现有值与 canonical 将写入值不同时填充
    pub(crate) credential_conflicts: Vec<CredentialConflict>,
    /// 运行测试详情，仅在 runtime_check=true 且测试执行时填充
    pub(crate) runtime_detail: Option<RuntimeDetail>,
}
