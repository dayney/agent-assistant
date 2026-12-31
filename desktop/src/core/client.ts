/**
 * 前端 Core 通信客户端接口定义
 *
 * CoreClient 是前端与 Rust 后端（通过 Tauri invoke）通信的抽象接口层。
 * 所有与后端交互的业务方法都在此声明，由 TauriCoreClient 负责实现。
 *
 * 使用方（UI 组件）只依赖此接口，不感知底层 Tauri 实现，方便单元测试时注入 mock。
 */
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

/** 前端核心通信客户端接口：所有与 Rust Core 交互的业务方法声明 */
export interface CoreClient {
  /** 获取工作区完整快照（聚合全局配置、Agent 状态、项目列表等） */
  getSnapshot(): Promise<WorkspaceSnapshot>;
  /** 预览将当前母版配置应用到各 Agent 的变更影响（不实际写入） */
  previewApply(): Promise<ApplyPreview>;
  /** 获取指定作用域（全局或项目）的 Rule 工作区内容（母版正文 + 各 Agent 目标状态） */
  getRules(request: RuleRequest): Promise<RuleWorkspace>;
  /** 预览指定 Agent 的原生 Rule 文件内容（只读，不导入） */
  previewNativeRule(agent: string, path: string): Promise<string>;
  /** 保存/更新 Rule 母版正文内容到磁盘 */
  saveRule(request: RuleRequest & { body: string }): Promise<RuleDocument>;
  /** 将母版 Rule 同步写入各 Agent 原生配置（支持冲突备份覆盖策略） */
  syncRules(
    request: RuleRequest & { resolution?: "backup-overwrite" },
  ): Promise<RuleSyncResult>;
  /** 从指定 Agent 的原生 Rule 文件反向导入为母版 */
  importNativeRule(
    request: RuleRequest & { agent: string },
  ): Promise<RuleDocument>;
  /** 注册并登记项目工作区路径，扫描发现项目下的原生配置来源 */
  importProject(path: string): Promise<ProjectRuleImport>;
  /** 使用 AI（Codex）分析项目规则并生成候选母版内容（requiresAI=true 则需 Codex CLI） */
  analyzeProjectRules(path: string): Promise<RuleProposal>;
  /** 将指定项目工作区中的 MCP 配置提升为全局母版托管 */
  promoteProjectMcp(projectPath: string, mcpId: string): Promise<McpPromotionResult>;
  /** 将指定 Agent 的本地原生 MCP 配置提升为全局母版托管 */
  promoteNativeMcp(agent: string, mcpId: string): Promise<McpPromotionResult>;
  /** 强制将指定 Agent 的本地原生 MCP 配置导入为全局母版（忽略并覆盖已有冲突） */
  importNativeMcpForce(agent: string, mcpId: string): Promise<McpPromotionResult>;
  /** 新建全局规范化 MCP 母版配置（重名拒绝覆盖） */
  createGlobalMcp(request: CreateMcpRequest): Promise<SaveMcpResult>;
  /** 新建或保存全局规范化 MCP 母版配置 */
  saveGlobalMcp(request: SaveMcpRequest): Promise<SaveMcpResult>;
  /** 将全局 MCP 母版配置推送同步写入到指定 Agent 的原生配置文件中 */
  pushMcpToAgent(request: PushMcpToAgentRequest): Promise<PushMcpToAgentResult>;
  /** 从指定 Agent 原生配置停用并移除 MCP 服务 */
  removeMcpFromAgent(request: RemoveMcpFromAgentRequest): Promise<RemoveMcpFromAgentResult>;
  /** 核验指定 Agent 中 MCP 服务的配置一致性（对比 hash 与字段差异）及运行连通性 */
  verifyMcpInAgent(request: VerifyMcpInAgentRequest): Promise<VerifyMcpInAgentResult>;
}
