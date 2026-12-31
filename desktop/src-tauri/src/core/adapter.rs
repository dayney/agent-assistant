//! adapter 模块 — Agent 能力适配层
//!
//! 维护全局支持的 Agent 列表（`SPECS`）及其各自的文件系统映射规则，
//! 并提供以下业务能力：
//!
//! - `names()`：返回所有已知 Agent 名称列表
//! - `memory_target()`：根据 Agent 和作用域（user/project）计算目标文件路径
//! - `supports_mcp()`：判断该 Agent 是否支持 MCP 配置注入
//! - `mcp_target()`：计算该 Agent 的 MCP 配置文件目标路径和注入方式
//!
//! **扩展指南**：新增 Agent 支持时，只需在 `SPECS` 常量数组和对应的 MCP `ADAPTERS` 表中各添加一行。

use crate::core::source::Memory;
use std::path::{Path, PathBuf};

/// 单个 Agent 的规则文件映射规格
///
/// `user_memory`：用户级（~/ 为根）目标路径，`None` 表示该 Agent 不支持用户级规则
/// `project_memory`：项目级（项目工作区为根）目标路径，所有 Agent 必须支持项目级
/// `user_reason`：`user_memory=None` 的原因说明（展示在 UI 中帮助用户理解限制）
#[derive(Clone, Copy)]
struct AdapterSpec {
    name: &'static str,
    user_memory: Option<&'static str>,
    project_memory: &'static str,
    user_reason: Option<&'static str>,
}

/// 已知所有 Agent 的规格定义表（按字母顺序排列）
///
/// 表中每一项映射：
/// - `user_memory`：用户级规则文件路径（相对用户家目录）
/// - `project_memory`：项目级规则文件路径（相对项目工作区根）
/// - `user_reason`：若该 Agent 不支持用户级，说明原因（展示在 UI）
const SPECS: &[AdapterSpec] = &[
    AdapterSpec { name: "amazonq", user_memory: None, project_memory: ".amazonq/rules/agent-assistant.md", user_reason: None },
    AdapterSpec { name: "amp", user_memory: Some(".config/amp/AGENTS.md"), project_memory: "AGENTS.md", user_reason: None },
    AdapterSpec { name: "antigravity", user_memory: Some(".gemini/GEMINI.md"), project_memory: "GEMINI.md", user_reason: None },
    AdapterSpec { name: "augmentcode", user_memory: Some(".augment/rules/agent-assistant.md"), project_memory: ".augment/rules/agent-assistant.md", user_reason: None },
    AdapterSpec { name: "claude", user_memory: Some(".claude/CLAUDE.md"), project_memory: "CLAUDE.md", user_reason: None },
    AdapterSpec { name: "cline", user_memory: None, project_memory: ".clinerules/agent-assistant.md", user_reason: Some("Cline global rules live in ~/Documents/Cline/ (a non-XDG app path agent-assistant does not target); memory projects at project scope only (.clinerules/)") },
    AdapterSpec { name: "codex", user_memory: Some(".codex/AGENTS.md"), project_memory: "AGENTS.md", user_reason: None },
    AdapterSpec { name: "continue", user_memory: Some(".continue/rules/agent-assistant.md"), project_memory: ".continue/rules/agent-assistant.md", user_reason: None },
    AdapterSpec { name: "copilot", user_memory: None, project_memory: ".github/copilot-instructions.md", user_reason: None },
    AdapterSpec { name: "copilot-cli", user_memory: None, project_memory: "AGENTS.md", user_reason: None },
    AdapterSpec { name: "crush", user_memory: None, project_memory: "AGENTS.md", user_reason: None },
    AdapterSpec { name: "cursor", user_memory: None, project_memory: "AGENTS.md", user_reason: Some("Cursor stores user-level rules in app-local storage; no filesystem projection target (use project scope for AGENTS.md)") },
    AdapterSpec { name: "factory", user_memory: None, project_memory: "AGENTS.md", user_reason: None },
    AdapterSpec { name: "firebase", user_memory: None, project_memory: ".idx/airules.md", user_reason: None },
    AdapterSpec { name: "gemini", user_memory: Some(".gemini/GEMINI.md"), project_memory: "GEMINI.md", user_reason: None },
    AdapterSpec { name: "goose", user_memory: None, project_memory: ".goosehints", user_reason: None },
    AdapterSpec { name: "jetbrains", user_memory: None, project_memory: ".aiassistant/rules/agent-assistant.md", user_reason: None },
    AdapterSpec { name: "jules", user_memory: None, project_memory: "AGENTS.md", user_reason: None },
    AdapterSpec { name: "junie", user_memory: None, project_memory: "AGENTS.md", user_reason: None },
    AdapterSpec { name: "kilocode", user_memory: None, project_memory: ".kilocode/rules/agent-assistant.md", user_reason: None },
    AdapterSpec { name: "kiro", user_memory: Some(".kiro/steering/agent-assistant.md"), project_memory: ".kiro/steering/agent-assistant.md", user_reason: None },
    AdapterSpec { name: "mistral", user_memory: None, project_memory: "AGENTS.md", user_reason: None },
    AdapterSpec { name: "opencode", user_memory: Some(".config/opencode/AGENTS.md"), project_memory: "AGENTS.md", user_reason: None },
    AdapterSpec { name: "openhands", user_memory: None, project_memory: "AGENTS.md", user_reason: None },
    AdapterSpec { name: "pi", user_memory: Some(".pi/agent/AGENTS.md"), project_memory: "AGENTS.md", user_reason: None },
    AdapterSpec { name: "qwen", user_memory: Some(".qwen/QWEN.md"), project_memory: "QWEN.md", user_reason: None },
    AdapterSpec { name: "roo", user_memory: Some(".roo/rules/agent-assistant.md"), project_memory: ".roo/rules/agent-assistant.md", user_reason: None },
    AdapterSpec { name: "trae", user_memory: None, project_memory: ".trae/rules/project_rules.md", user_reason: None },
    AdapterSpec { name: "warp", user_memory: None, project_memory: "WARP.md", user_reason: None },
    AdapterSpec { name: "windsurf", user_memory: Some(".codeium/windsurf/memories/global_rules.md"), project_memory: ".windsurf/rules/agent-assistant.md", user_reason: None },
    AdapterSpec { name: "zed", user_memory: Some(".config/zed/AGENTS.md"), project_memory: "AGENTS.md", user_reason: None },
];

/// Rule 文件的作用域枚举
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Scope {
    /// 用户级：写入 `~/.*` 路径（全局生效）
    User,
    /// 项目级：写入项目工作区内的特定路径
    Project,
}

impl Scope {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::User => "user",
            Self::Project => "project",
        }
    }
}

/// Rule 文件的磁盘写入目标信息
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct MemoryTarget {
    /// 目标文件的绝对路径；`None` 表示该作用域不支持
    pub(crate) path: Option<PathBuf>,
    /// 该作用域不支持的原因说明（展示给用户）
    pub(crate) reason: Option<String>,
}

/// 返回所有已知 Agent 的名称列表（按 SPECS 顺序）
pub(crate) fn names() -> Vec<&'static str> {
    SPECS.iter().map(|spec| spec.name).collect()
}

/// 根据 Agent 名称和作用域，计算 Rule 文件的磁盘写入目标信息
///
/// - `agent`：业务 Agent ID（如 "cursor"、"codex"）
/// - `scope`：`Scope::User` 或 `Scope::Project`
/// - `native_root`：展开用户级路径的基准目录（通常为 `~`）
/// - `project`：项目工作区目录（`scope=Project` 时必填）
///
/// 返回 `MemoryTarget`：
/// - `path = Some(...)`：该 Agent 支持当前作用域，即目标文件路径
/// - `path = None`：该 Agent 不支持当前作用域，`reason` 解释原因
pub(crate) fn memory_target(
    agent: &str,
    scope: Scope,
    native_root: &Path,
    project: Option<&Path>,
) -> Result<MemoryTarget, String> {
    let spec = find_spec(agent)?;
    match scope {
        Scope::User => {
            Ok(match spec.user_memory {
                Some(relative) => MemoryTarget {
                    path: Some(native_root.join(relative)),
                    reason: None,
                },
                None => MemoryTarget {
                    path: None,
                    reason: Some(spec.user_reason.map(str::to_string).unwrap_or_else(|| {
                        format!("{} memory has no user-scope target", spec.name)
                    })),
                },
            })
        }
        Scope::Project => {
            let project = project.ok_or_else(|| "project path is required".to_string())?;
            let path = project.join(spec.project_memory);
            crate::core::paths::reject_symlinks_below(project, &path)?;
            Ok(MemoryTarget {
                path: Some(path),
                reason: None,
            })
        }
    }
}

pub(crate) fn render_memory(
    agent: &str,
    scope: Scope,
    path: &Path,
    memory: &Memory,
    banner: bool,
) -> Result<Vec<u8>, String> {
    find_spec(agent)?;
    let destination_name = path
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or_else(|| format!("Rule destination has no file name: {}", path.display()))?;
    let body = crate::core::source::render_managed_memory(
        &memory.body,
        &memory.fragments,
        destination_name,
        banner,
    );
    if agent == "windsurf" && scope == Scope::Project {
        return Ok(format!("---\ntrigger: always_on\n---\n\n{body}").into_bytes());
    }
    Ok(body.into_bytes())
}

fn find_spec(agent: &str) -> Result<&'static AdapterSpec, String> {
    let canonical = match agent {
        "antigravity-ide" | "antigravity-cli" => "antigravity",
        _ => agent,
    };
    SPECS
        .iter()
        .find(|spec| spec.name == canonical)
        .ok_or_else(|| format!("unknown Agent {agent:?}"))
}

#[cfg(test)]
mod tests {
    use super::{memory_target, names, render_memory, Scope};
    use crate::core::source::Memory;
    use crate::core::test_support::TestDir;
    use std::collections::BTreeMap;

    #[test]
    fn registry_matches_go_baseline() {
        assert_eq!(
            names(),
            vec![
                "amazonq",
                "amp",
                "antigravity",
                "augmentcode",
                "claude",
                "cline",
                "codex",
                "continue",
                "copilot",
                "copilot-cli",
                "crush",
                "cursor",
                "factory",
                "firebase",
                "gemini",
                "goose",
                "jetbrains",
                "jules",
                "junie",
                "kilocode",
                "kiro",
                "mistral",
                "opencode",
                "openhands",
                "pi",
                "qwen",
                "roo",
                "trae",
                "warp",
                "windsurf",
                "zed",
            ]
        );
    }

    #[test]
    fn global_and_project_targets_match_go_baseline() {
        let dir = TestDir::new("adapter-targets");
        let home = dir.path().join("home");
        let project = dir.path().join("project");
        let cases = [
            ("codex", Some(".codex/AGENTS.md"), "AGENTS.md"),
            ("claude", Some(".claude/CLAUDE.md"), "CLAUDE.md"),
            ("gemini", Some(".gemini/GEMINI.md"), "GEMINI.md"),
            ("cursor", None, "AGENTS.md"),
            ("cline", None, ".clinerules/agent-assistant.md"),
            (
                "windsurf",
                Some(".codeium/windsurf/memories/global_rules.md"),
                ".windsurf/rules/agent-assistant.md",
            ),
            ("amazonq", None, ".amazonq/rules/agent-assistant.md"),
            ("qwen", Some(".qwen/QWEN.md"), "QWEN.md"),
            ("zed", Some(".config/zed/AGENTS.md"), "AGENTS.md"),
        ];
        for (agent, global, project_relative) in cases {
            let user_target = memory_target(agent, Scope::User, &home, None).unwrap();
            assert_eq!(
                user_target.path,
                global.map(|relative| home.join(relative)),
                "global target for {agent}"
            );
            let project_target =
                memory_target(agent, Scope::Project, &home, Some(&project)).unwrap();
            assert_eq!(
                project_target.path,
                Some(project.join(project_relative)),
                "project target for {agent}"
            );
        }
    }

    #[test]
    fn every_registered_agent_has_a_project_rule_target() {
        let dir = TestDir::new("adapter-project-targets");
        for agent in names() {
            let target = memory_target(agent, Scope::Project, dir.path(), Some(dir.path()))
                .unwrap_or_else(|error| panic!("{agent}: {error}"));
            assert!(target.path.is_some(), "project target missing for {agent}");
        }
    }

    #[test]
    fn windsurf_frontmatter_stays_before_managed_banner() {
        let memory = Memory {
            body: "# Rules\n".to_string(),
            fragments: BTreeMap::new(),
        };
        let output = render_memory(
            "windsurf",
            Scope::Project,
            std::path::Path::new("/repo/.windsurf/rules/agent-assistant.md"),
            &memory,
            true,
        )
        .unwrap();
        let output = String::from_utf8(output).unwrap();
        assert!(output.starts_with("---\ntrigger: always_on\n---\n\n<!-- agent-assistant:managed"));
    }

    #[test]
    fn representative_rule_outputs_match_go_goldens_byte_for_byte() {
        let memory = Memory {
            body: "# Shared\n\n@import ./fragments/style.md\n".to_string(),
            fragments: BTreeMap::from([(
                "style.md".to_string(),
                "Use existing styles.\n".to_string(),
            )]),
        };
        let cases = [
            (
                "codex",
                Scope::User,
                "/home/example/.codex/AGENTS.md",
                include_bytes!("fixtures/codex-agents.golden.md").as_slice(),
            ),
            (
                "claude",
                Scope::User,
                "/home/example/.claude/CLAUDE.md",
                include_bytes!("fixtures/claude-agents.golden.md").as_slice(),
            ),
            (
                "gemini",
                Scope::Project,
                "/repo/GEMINI.md",
                include_bytes!("fixtures/gemini-agents.golden.md").as_slice(),
            ),
            (
                "windsurf",
                Scope::Project,
                "/repo/.windsurf/rules/agent-assistant.md",
                include_bytes!("fixtures/windsurf-agents.golden.md").as_slice(),
            ),
            (
                "qwen",
                Scope::User,
                "/home/example/.qwen/QWEN.md",
                include_bytes!("fixtures/qwen-agents.golden.md").as_slice(),
            ),
        ];
        for (agent, scope, path, expected) in cases {
            let actual = render_memory(agent, scope, std::path::Path::new(path), &memory, true)
                .unwrap_or_else(|error| panic!("{agent}: {error}"));
            assert_eq!(actual, expected, "golden mismatch for {agent}");
        }
    }

    #[test]
    fn unknown_adapter_is_an_error() {
        let error =
            memory_target("unknown", Scope::User, std::path::Path::new("/tmp"), None).unwrap_err();
        assert!(error.contains("unknown Agent"));
    }
}
