/// agent-assistant Desktop — Tauri 应用入口库
///
/// 本文件承担以下职责：
///
/// 1. **Tauri 命令路由（`#[tauri::command]`）**：
///    将前端通过 `invoke(...)` 发起的请求，路由到 Rust Core 的具体业务方法。
///    每个 `fn` 对应前端 `TauriCoreClient` 中的一个方法。
///
/// 2. **应用生命周期入口（`pub fn run()`）**：
///    注册所有 Tauri 命令处理器，挂载更新插件（仅在 macOS/Windows 且
///    `AGENT_ASSISTANT_UPDATER_ENABLED=true` 时生效），构建系统菜单并启动 Tauri 事件循环。
///
/// 3. **Core 实例化模式**：
///    所有命令函数均通过 `Core::from_env()?` 创建一次性的 Core 实例。
///    Core 从环境变量读取配置（家目录等），不跨请求共享状态，每次调用都重新读取磁盘。
///
/// 4. **平台条件编译**：
///    自动更新插件（`tauri_plugin_updater`）和系统菜单仅在 macOS/Windows 下编译，
///    Linux 不包含更新相关代码。
use serde::Serialize;

mod core;

use core::desktop::{
    ApplyPreview, Core, CreateMcpRequest, ImportNativeRuleRequest, McpPromotionResult,
    NativeMcpPromotionRequest, ProjectMcpPromotionRequest, ProjectPathRequest, ProjectRuleImport,
    PushMcpToAgentRequest, PushMcpToAgentResult, RemoveMcpFromAgentRequest,
    RemoveMcpFromAgentResult, RuleDocument, RuleProposal, RuleRequest, RuleSyncResult,
    RuleWorkspace, SaveMcpRequest, SaveMcpResult, SaveRuleRequest, SyncRulesRequest,
    VerifyMcpInAgentRequest, VerifyMcpInAgentResult, WorkspaceSnapshot,
};

// 仅在 macOS/Windows 下使用 Tauri 菜单和事件 API
#[cfg(any(target_os = "macos", windows))]
use tauri::{
    menu::{Menu, MenuItem, MenuItemKind, PredefinedMenuItem},
    Emitter,
};

// Windows 专属：帮助菜单的内置菜单项 ID
#[cfg(windows)]
use tauri::menu::HELP_SUBMENU_ID;

/// "检查更新"菜单项的事件 ID 常量（前端通过 listen 监听此事件触发检查）
#[cfg(any(target_os = "macos", windows))]
const CHECK_FOR_UPDATES_MENU_ID: &str = "check-for-updates";

/// Core 健康状态响应结构（用于前端 ping 确认后端已就绪）
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoreHealth {
    /// 当前运行状态（固定为 "ready"）
    pub status: &'static str,
    /// Core 运行模式（固定为 "embedded"，表示嵌入在 Tauri 进程中）
    pub mode: &'static str,
}

/// Tauri 命令：返回 Core 健康状态，供前端确认后端 IPC 通道正常
#[tauri::command]
fn core_health() -> CoreHealth {
    CoreHealth {
        status: "ready",
        mode: "embedded",
    }
}

/// Tauri 命令：读取并返回工作区完整快照（聚合全局配置、Agent 状态、项目列表等）
#[tauri::command]
fn get_workspace_snapshot() -> Result<WorkspaceSnapshot, String> {
    Core::from_env()?.read_snapshot()
}

/// Tauri 命令：预览将当前母版配置应用到各 Agent 的变更影响（不实际写入磁盘）
#[tauri::command]
fn preview_apply() -> Result<ApplyPreview, String> {
    Core::from_env()?.preview_apply()
}

/// Tauri 命令：获取指定作用域（全局或项目）的 Rule 工作区内容
#[tauri::command]
fn rules_get(request: RuleRequest) -> Result<RuleWorkspace, String> {
    Core::from_env()?.get_rules(request)
}

/// Tauri 命令：只读预览指定 Agent 的原生 Rule 文件内容（不导入，不写入）
#[tauri::command]
fn rules_preview_native(agent: String, path: String) -> Result<String, String> {
    Core::from_env()?.preview_native_rule(&agent, &path)
}

/// Tauri 命令：保存/更新 Rule 母版正文内容到磁盘
#[tauri::command]
fn rules_save(request: SaveRuleRequest) -> Result<RuleDocument, String> {
    Core::from_env()?.save_rule(request)
}

/// Tauri 命令：将母版 Rule 同步写入各 Agent 原生配置文件（支持备份覆盖策略）
#[tauri::command]
fn rules_sync(request: SyncRulesRequest) -> Result<RuleSyncResult, String> {
    Core::from_env()?.sync_rules(request)
}

/// Tauri 命令：从指定 Agent 的原生 Rule 文件反向导入为母版
#[tauri::command]
fn rules_import_native(request: ImportNativeRuleRequest) -> Result<RuleDocument, String> {
    Core::from_env()?.import_native_rule(request)
}

/// Tauri 命令：注册项目工作区路径，扫描发现项目下的原生配置来源
#[tauri::command]
fn project_import(request: ProjectPathRequest) -> Result<ProjectRuleImport, String> {
    Core::from_env()?.import_project(&request.path)
}

/// Tauri 命令：分析项目规则（可借助 Codex CLI）生成候选母版正文
#[tauri::command]
fn project_analyze_rules(request: ProjectPathRequest) -> Result<RuleProposal, String> {
    Core::from_env()?.analyze_project_rules(&request.path)
}

/// Tauri 命令：将指定项目工作区中的 MCP 配置提升为全局母版托管
#[tauri::command]
fn mcp_promote_project(request: ProjectMcpPromotionRequest) -> Result<McpPromotionResult, String> {
    Core::from_env()?.promote_project_mcp(request)
}

/// Tauri 命令：将指定 Agent 的本地原生 MCP 配置提升为全局母版托管
#[tauri::command]
fn mcp_promote_native(request: NativeMcpPromotionRequest) -> Result<McpPromotionResult, String> {
    Core::from_env()?.promote_native_mcp(request)
}

/// Tauri 命令：强制将指定 Agent 的本地原生 MCP 导入为全局母版（忽略并覆盖已有冲突）
#[tauri::command]
fn mcp_import_native_force(
    request: NativeMcpPromotionRequest,
) -> Result<McpPromotionResult, String> {
    Core::from_env()?.promote_native_mcp_force(request)
}

/// Tauri 命令：新增全局规范化 MCP 母版配置（重名拒绝覆盖）
#[tauri::command]
fn mcp_create(request: CreateMcpRequest) -> Result<SaveMcpResult, String> {
    Core::from_env()?.create_global_mcp(request)
}

/// Tauri 命令：新建或保存全局规范化 MCP 母版配置
#[tauri::command]
fn mcp_save(request: SaveMcpRequest) -> Result<SaveMcpResult, String> {
    Core::from_env()?.save_global_mcp(request)
}

/// Tauri 命令：将全局 MCP 母版配置推送同步写入到指定 Agent 的原生配置文件
#[tauri::command]
fn mcp_push_to_agent(request: PushMcpToAgentRequest) -> Result<PushMcpToAgentResult, String> {
    Core::from_env()?.push_mcp_to_agent(request)
}

/// Tauri 命令：停用并从指定 Agent 的原生配置文件移除 MCP，同时记录 disabled_agents
#[tauri::command]
fn mcp_remove_from_agent(
    request: RemoveMcpFromAgentRequest,
) -> Result<RemoveMcpFromAgentResult, String> {
    Core::from_env()?.remove_mcp_from_agent(request)
}

/// Tauri 命令（异步）：核验 MCP 在指定 Agent 中的配置一致性及运行连通性
///
/// 使用 `spawn_blocking` 在 Tokio 的阻塞线程池中执行，
/// 避免在异步上下文中进行长时间的同步 I/O 或进程拉起操作阻塞运行时。
#[tauri::command]
async fn mcp_verify_in_agent(
    request: VerifyMcpInAgentRequest,
) -> Result<VerifyMcpInAgentResult, String> {
    tauri::async_runtime::spawn_blocking(move || Core::from_env()?.verify_mcp_in_agent(request))
        .await
        .map_err(|error| format!("MCP test worker failed: {error}"))?
}

/// Tauri 应用启动入口
///
/// 职责：
/// 1. 注册所有 `#[tauri::command]` 函数到 invoke_handler
/// 2. 在 macOS/Windows 且 `AGENT_ASSISTANT_UPDATER_ENABLED=true` 时，
///    加载更新插件和进程插件，并挂载系统菜单
/// 3. 启动 Tauri 事件循环（阻塞直到窗口关闭）
pub fn run() {
    let builder = tauri::Builder::default();
    // 仅 macOS/Windows 支持自动更新功能
    #[cfg(any(target_os = "macos", windows))]
    let builder = if updater_enabled() {
        builder
            .plugin(tauri_plugin_updater::Builder::new().build())
            .plugin(tauri_plugin_process::init())
            .menu(desktop_menu)
            .on_menu_event(|app, event| {
                // 将"检查更新"菜单点击事件转发给前端 JS 监听器
                if event.id().as_ref() == CHECK_FOR_UPDATES_MENU_ID {
                    let _ = app.emit(CHECK_FOR_UPDATES_MENU_ID, ());
                }
            })
    } else {
        builder
    };

    builder
        .invoke_handler(tauri::generate_handler![
            core_health,
            get_workspace_snapshot,
            preview_apply,
            rules_get,
            rules_preview_native,
            rules_save,
            rules_sync,
            rules_import_native,
            project_import,
            project_analyze_rules,
            mcp_promote_project,
            mcp_promote_native,
            mcp_import_native_force,
            mcp_create,
            mcp_save,
            mcp_push_to_agent,
            mcp_remove_from_agent,
            mcp_verify_in_agent
        ])
        .run(tauri::generate_context!())
        .expect("error while running agent-assistant");
}

/// 检查是否启用了自动更新功能（通过构建时环境变量控制）
#[cfg(any(target_os = "macos", windows))]
fn updater_enabled() -> bool {
    option_env!("AGENT_ASSISTANT_UPDATER_ENABLED") == Some("true")
}

/// 构建 Desktop 系统菜单，在指定位置插入"检查更新"菜单项
///
/// - macOS：插入到应用菜单（最左边的菜单）的第 3 个位置（索引 2）
/// - Windows：插入到"帮助"菜单的首位
#[cfg(any(target_os = "macos", windows))]
fn desktop_menu(app: &tauri::AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::default(app)?;
    let check_for_updates = MenuItem::with_id(
        app,
        CHECK_FOR_UPDATES_MENU_ID,
        "检查更新…",
        true,
        None::<&str>,
    )?;
    let separator = PredefinedMenuItem::separator(app)?;

    #[cfg(target_os = "macos")]
    if let Some(MenuItemKind::Submenu(app_menu)) = menu.items()?.into_iter().next() {
        app_menu.insert_items(&[&check_for_updates, &separator], 2)?;
    }

    #[cfg(windows)]
    if let Some(MenuItemKind::Submenu(help_menu)) = menu.get(HELP_SUBMENU_ID) {
        help_menu.insert_items(&[&check_for_updates, &separator], 0)?;
    }

    Ok(menu)
}

#[cfg(test)]
mod tests {
    use super::core_health;

    #[test]
    fn core_is_embedded_in_the_tauri_process() {
        let health = core_health();
        assert_eq!(health.status, "ready");
        assert_eq!(health.mode, "embedded");
    }
}
