//! desktop/mod.rs — Desktop 核心业务层的模块组织
//!
//! 组织 Desktop Core 的所有业务逻辑子模块，并对外暴露公开接口。
//!
//! ## 子模块分工
//!
//! | 子模块          | 职责                                              |
//! |----------------|---------------------------------------------------|
//! | `snapshot`     | 读取并聚合工作区全局快照（`read_snapshot`）           |
//! | `rules`        | Rule 母版的读取/保存/同步/导入逻辑                    |
//! | `mcp`          | MCP 母版的保存/提升/推送/核验逻辑                     |
//! | `mcp_adapter`  | 将 MCP 母版写入各 Agent 原生配置文件的适配层           |
//! | `mcp_runtime`  | 实时启动 MCP 服务器进程并测试连通性的运行时测试器       |
//! | `model`        | 所有 Tauri 命令的请求/响应数据结构定义                 |
//! | `analyzer`     | 基于 Codex CLI 的 AI 规则分析器（Codex Rule Analyzer）|
//!
//! ## Core 结构体
//!
//! `Core` 是所有业务方法的挂载点，通过 `Core::from_env()` 从环境变量初始化：
//! - `AGENT_ASSISTANT_HOME`：覆盖全局配置目录（默认 `~/.agent-assistant`）
//! - `AGENT_ASSISTANT_PROJECTS_ROOT`：覆盖项目扫描根目录（默认 `~/git/work`）
//! - `HOME`：家目录（标准环境变量）
//!
//! 每个 Tauri 命令调用都会重新调用 `Core::from_env()`，
//! 不跨请求缓存状态，始终从磁盘读取最新内容。

mod analyzer;
mod mcp;
mod mcp_adapter;
mod mcp_runtime;
mod model;
mod rules;
mod snapshot;

use std::path::PathBuf;

pub(crate) use analyzer::CodexRuleAnalyzer;
pub(crate) use model::{
    ApplyPreview, CreateMcpRequest, ImportNativeRuleRequest, McpPromotionResult,
    NativeMcpPromotionRequest, Options, ProjectMcpPromotionRequest, ProjectPathRequest,
    ProjectRuleImport, PushMcpToAgentRequest, PushMcpToAgentResult, RemoveMcpFromAgentRequest,
    RemoveMcpFromAgentResult, RuleDocument, RuleProposal, RuleRequest, RuleSyncResult,
    RuleWorkspace, SaveMcpRequest, SaveMcpResult, SaveRuleRequest, SyncRulesRequest,
    VerifyMcpInAgentRequest, VerifyMcpInAgentResult, WorkspaceSnapshot,
};

/// Rule 分析器 trait：定义 AI 辅助分析项目规则的接口
///
/// 目前的唯一实现是 `CodexRuleAnalyzer`，它通过调用 Codex CLI 进程来分析项目规则
/// 并生成候选母版正文。
pub(crate) trait RuleAnalyzer: Send + Sync {
    fn analyze(
        &self,
        project_path: &std::path::Path,
        sources: &[model::ProjectRuleSource],
    ) -> Result<RuleProposal, String>;
}

/// Desktop Core 的核心结构体，是所有业务方法的挂载点
pub(crate) struct Core {
    /// 运行时选项（家目录、项目根目录等路径配置）
    pub(super) opts: Options,
    /// 可选的 AI 规则分析器（正常模式下为 Some(CodexRuleAnalyzer)）
    pub(super) analyzer: Option<Box<dyn RuleAnalyzer>>,
}

impl Core {
    /// 创建新的 Core 实例（使用指定 Options，不含分析器）
    pub(crate) fn new(opts: Options) -> Self {
        Self {
            opts,
            analyzer: None,
        }
    }

    /// 从环境变量初始化 Core 实例（Tauri 命令的标准调用入口）
    ///
    /// 读取以下环境变量：
    /// - `HOME`：用户家目录（必须存在）
    /// - `AGENT_ASSISTANT_HOME`：全局配置目录（默认 `~/.agent-assistant`）
    /// - `AGENT_ASSISTANT_PROJECTS_ROOT`：项目扫描根目录（默认 `~/git/work`）
    ///
    /// 同时挂载 `CodexRuleAnalyzer` 作为默认规则分析器。
    pub(crate) fn from_env() -> Result<Self, String> {
        let native_root = crate::core::paths::home_dir_from(std::env::var_os("HOME"))?;
        let home = std::env::var_os("AGENT_ASSISTANT_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| crate::core::paths::agent_assistant_home(&native_root));
        let projects_root = std::env::var_os("AGENT_ASSISTANT_PROJECTS_ROOT")
            .map(PathBuf::from)
            .unwrap_or_else(|| native_root.join("git/work"));
        let mut core = Self::new(Options {
            home,
            projects_root,
            native_root,
        });
        core.analyzer = Some(Box::new(CodexRuleAnalyzer));
        Ok(core)
    }
}
