/**
 * TauriCoreClient — 真实业务模式下的后端通信客户端实现
 *
 * 实现了 CoreClient 接口，通过 Tauri 的 invoke API 将前端方法调用
 * 路由到嵌入在 Tauri 进程中的 Rust Core 命令处理器。
 *
 * 架构说明：
 *  - 所有方法内部统一调用 invokeCore() 工具函数，负责将参数包装为
 *    Rust 侧期望的 { request: ... } 结构，并将 Tauri 抛出的底层错误
 *    统一转换为标准 Error 对象，避免字符串类型的异常在 TypeScript 侧扩散。
 *  - 命令名称（如 "rules_get"、"mcp_push_to_agent"）必须与 lib.rs 中
 *    `#[tauri::command]` 注册的函数名严格对应，拼写错误会在运行时报错。
 *
 * 使用场景：
 *  - App.tsx 在桌面端运行环境中实例化此类，通过 Tauri IPC 与嵌入式 Rust Core 通信
 */
import { invoke } from "@tauri-apps/api/core";
import type { CoreClient } from "./client";
import type {
  ApplyPreview,
  CreateMcpRequest,
  McpPromotionResult,
  ProjectRuleImport,
  PushMcpToAgentRequest,
  PushMcpToAgentResult,
  RemoveMcpFromAgentRequest,
  RemoveMcpFromAgentResult,
  RuleDocument,
  RuleProposal,
  RuleRequest,
  RuleSyncResult,
  RuleWorkspace,
  SaveMcpRequest,
  SaveMcpResult,
  VerifyMcpInAgentRequest,
  VerifyMcpInAgentResult,
  WorkspaceSnapshot,
} from "./model";

export class TauriCoreClient implements CoreClient {
  /** 获取工作区快照：调用 Tauri 命令 `get_workspace_snapshot` */
  async getSnapshot(): Promise<WorkspaceSnapshot> {
    try {
      return await invoke<WorkspaceSnapshot>("get_workspace_snapshot");
    } catch (error) {
      throw new Error(String(error));
    }
  }

  /** 预览 apply 变更影响：调用 Tauri 命令 `preview_apply` */
  async previewApply(): Promise<ApplyPreview> {
    try {
      return await invoke<ApplyPreview>("preview_apply");
    } catch (error) {
      throw new Error(String(error));
    }
  }

  /** 获取指定作用域的 Rule 工作区：调用 Tauri 命令 `rules_get` */
  async getRules(request: RuleRequest): Promise<RuleWorkspace> {
    return invokeCore<RuleWorkspace>("rules_get", request);
  }

  /** 预览原生 Rule 文件内容（只读）：调用 Tauri 命令 `rules_preview_native` */
  async previewNativeRule(agent: string, path: string): Promise<string> {
    try {
      return await invoke<string>("rules_preview_native", { agent, path });
    } catch (error) {
      throw new Error(String(error));
    }
  }

  /** 保存 Rule 母版到磁盘：调用 Tauri 命令 `rules_save` */
  async saveRule(
    request: RuleRequest & { body: string },
  ): Promise<RuleDocument> {
    return invokeCore<RuleDocument>("rules_save", request);
  }

  /** 同步 Rule 到各 Agent 原生配置：调用 Tauri 命令 `rules_sync` */
  async syncRules(
    request: RuleRequest & { resolution?: "backup-overwrite" },
  ): Promise<RuleSyncResult> {
    return invokeCore<RuleSyncResult>("rules_sync", request);
  }

  /** 从 Agent 原生 Rule 反向导入为母版：调用 Tauri 命令 `rules_import_native` */
  async importNativeRule(
    request: RuleRequest & { agent: string },
  ): Promise<RuleDocument> {
    return invokeCore<RuleDocument>("rules_import_native", request);
  }

  /** 登记项目工作区并扫描原生配置：调用 Tauri 命令 `project_import` */
  async importProject(path: string): Promise<ProjectRuleImport> {
    return invokeCore<ProjectRuleImport>("project_import", { path });
  }

  /** AI 分析项目规则并生成候选母版：调用 Tauri 命令 `project_analyze_rules` */
  async analyzeProjectRules(path: string): Promise<RuleProposal> {
    return invokeCore<RuleProposal>("project_analyze_rules", { path });
  }

  /** 调用 Tauri 命令 `mcp_promote_project`：提升项目级 MCP 配置为全局母版 */
  async promoteProjectMcp(projectPath: string, mcpId: string): Promise<McpPromotionResult> {
    return invokeCore<McpPromotionResult>("mcp_promote_project", {
      projectPath,
      mcpId,
    });
  }

  /** 调用 Tauri 命令 `mcp_promote_native`：提升 Agent 本地原生 MCP 为全局母版 */
  async promoteNativeMcp(agent: string, mcpId: string): Promise<McpPromotionResult> {
    return invokeCore<McpPromotionResult>("mcp_promote_native", { agent, mcpId });
  }

  /** 调用 Tauri 命令 `mcp_import_native_force`：强制导入 Agent 原生配置（覆盖冲突） */
  async importNativeMcpForce(agent: string, mcpId: string): Promise<McpPromotionResult> {
    return invokeCore<McpPromotionResult>("mcp_import_native_force", { agent, mcpId });
  }

  /** 调用 Tauri 命令 `mcp_create`：新建全局 MCP 母版定义（重名拒绝覆盖） */
  async createGlobalMcp(request: CreateMcpRequest): Promise<SaveMcpResult> {
    return invokeCore<SaveMcpResult>("mcp_create", request);
  }

  /** 调用 Tauri 命令 `mcp_save`：保存/更新全局 MCP 母版定义 */
  async saveGlobalMcp(request: SaveMcpRequest): Promise<SaveMcpResult> {
    return invokeCore<SaveMcpResult>("mcp_save", request);
  }

  /** 调用 Tauri 命令 `mcp_push_to_agent`：向指定 Agent 同步写入 MCP 配置 */
  async pushMcpToAgent(request: PushMcpToAgentRequest): Promise<PushMcpToAgentResult> {
    return invokeCore<PushMcpToAgentResult>("mcp_push_to_agent", request);
  }

  /** 调用 Tauri 命令 `mcp_remove_from_agent`：从指定 Agent 停用并移除 MCP 配置 */
  async removeMcpFromAgent(request: RemoveMcpFromAgentRequest): Promise<RemoveMcpFromAgentResult> {
    return invokeCore<RemoveMcpFromAgentResult>("mcp_remove_from_agent", request);
  }

  /** 调用 Tauri 命令 `mcp_verify_in_agent`：校验 Agent 内 MCP 配置一致性及连通性 */
  async verifyMcpInAgent(request: VerifyMcpInAgentRequest): Promise<VerifyMcpInAgentResult> {
    return invokeCore<VerifyMcpInAgentResult>("mcp_verify_in_agent", request);
  }
}

/**
 * Tauri 命令统一调用工具函数
 *
 * 将参数包装为 Rust 侧期望的 `{ request }` 结构，
 * 并将 Tauri 抛出的底层字符串类型错误统一转换为标准 Error 对象。
 *
 * @param command Tauri 命令名称，必须与 lib.rs 中注册的函数名严格一致
 * @param request 传递给命令的请求参数对象
 */
async function invokeCore<T>(command: string, request: unknown): Promise<T> {
  try {
    return await invoke<T>(command, { request });
  } catch (error) {
    throw new Error(String(error));
  }
}
