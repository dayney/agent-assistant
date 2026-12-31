export type ScopeKind = "global" | "agent" | "project" | "rendered";

export type CapabilityState = "full" | "partial" | "unsupported" | "unknown";

export type CoreMode = "demo" | "real";

export type HealthState = "good" | "warn" | "bad";

export type ManagedComponent =
  "rules" | "skills" | "mcp" | "commands" | "hooks" | "subagents" | "workflows";

export interface CapabilityReport {
  memory: CapabilityState;
  components: Record<ManagedComponent, CapabilityState>;
  note?: string;
}

export interface AgentSummary {
  id: string;
  name: string;
  vendor: string;
  version: string;
  health: HealthState;
  syncState: "synced" | "discovered" | "attention" | "not-configured";
  capabilities: CapabilityReport;
  lastApplied: string;
}

export interface GlobalRuleItem {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  source: ScopeKind;
}

export interface NativeRuleSource {
  agent: string;
  kind: "primary" | "auxiliary";
  path: string;
  state: "present" | "directory" | "empty" | "missing" | "unavailable" | "unsafe" | "unreadable";
  reason: string;
}

/** 全局 MCP 服务项定义（规范化托管母版及原生发现项） */
export interface GlobalMcpItem {
  /** MCP 服务全局唯一标识 */
  id: string;
  /** MCP 服务展示名称 */
  name: string;
  /** 服务功能简介与描述 */
  description: string;
  /** 传输协议类型：stdio 命令行进程流通信、sse/http 远程网络长连接 */
  transport: "stdio" | "sse" | "http";
  /** 命令行执行指令或远程服务 URL 端点（已脱敏） */
  endpoint: string;
  /** 配置中引用的机密变量占位列表，如 ${secret:KEY} 或 ${env:KEY} */
  secretRefs: string[];
  /** 来源作用域（canonical 母版、原生扫描发现等） */
  source: ScopeKind;
  /** 作用域范围：全局生效、单个 Agent 私有或项目工作区级别 */
  scope: "global" | "agent" | "project";
  /** 关联的 MCP 安装/配置配方 ID */
  recipe: string;
  /** 配方健康与配置完整度状态 */
  recipeStatus:
    | "ready" // 就绪可用
    | "missing-secret" // 缺失必须的密钥凭据
    | "plaintext-secret" // 包含未脱敏的明文密钥（安全警告）
    | "legacy" // 使用了过时的旧版配方
    | "unknown-recipe" // 未知的配方标识
    | "missing-recipe"; // 配方模板文件不存在
  /** 凭据整体配置状态：已全部配置或无需凭据 */
  credentialState: "configured" | "not-required";
  /** 该 MCP 已分发或关联的 Agent 标识列表 */
  agents: string[];
  /** 分类分组：全局通用、多 Agent 共享、单 Agent 独占 */
  category: "global" | "shared" | "agent";
  /** 是否允许提升为全局母版托管配置 */
  canPromote: boolean;
  /** 后端规范化的服务唯一标识键名 */
  serverId: string;
  /** 该 MCP 依赖的凭据项解析及配置状态列表 */
  credentials: McpCredential[];
  /** 各目标 Agent 对该 MCP 的适配与同步状态列表 */
  adapters: McpAdapter[];
}

/** MCP 凭据项配置信息 */
export interface McpCredential {
  /** 凭据键名（如 API_KEY、TOKEN） */
  key: string;
  /** 凭据来源类型 */
  source:
    | "secret-vault" // 来自安全密钥库 (${secret:KEY})
    | "environment" // 来自宿主系统环境变量 (${env:KEY})
    | "literal" // 配置文件内的明文字符串
    | "not-configured"; // 尚未配置来源
  /** 凭据当前提供状态：已配置或缺失 */
  status: "configured" | "missing";
  /** 凭据引用的具体标识或安全占位符 */
  reference?: string;
}

/** 单个 Agent 对 MCP 服务的适配与同步状态 */
export interface McpAdapter {
  /** 目标 Agent 唯一标识（如 "cursor", "codex", "antigravity" 等） */
  agent: string;
  /** 目标 Agent 对 MCP 的适配或支持状态 */
  status:
    | "supported" // 可适配：目标 Agent 完全支持 MCP 协议能力 (full)
    | "partial" // 部分支持：目标 Agent 仅支持部分 MCP 能力 (partial)
    | "unsupported" // 不支持：目标 Agent 明确不支持 MCP 扩展 (unsupported)
    | "unverified" // 待核实：目标 Agent 的 MCP 支持能力未知或尚未验证
    | "native" // 原生发现：从 Agent 本地配置文件中扫描发现的已有 MCP 服务
    | "project"; // 项目目标：工作区/项目级 MCP 适配器，针对当前项目生效
  /** Snapshot 层 hash 对比结果，驱动前端按钮逻辑 */
  syncState:
    | "synced" // 已同步：Agent 配置中的 hash 与母版完全一致
    | "mismatch" // 配置不一致：母版已变更，与 Agent 当前配置 hash 不匹配（需点击更新）
    | "disabled" // 已停用：曾同步过，现已从 Agent 原生配置移除但记录于母版 disabled_agents
    | "missing" // 缺失：Agent 配置文件中尚未写入该 MCP 服务
    | "unsupported" // 不支持：目标 Agent 不支持适配 MCP 协议
    | "unknown"; // 未知：尚未完成对比检测或配置文件读取解析失败
  /** 上次 push 写入 Agent 配置的 config_hash */
  pushedConfigHash: string;
  /**
   * 上次 runtime_check 的结果，来自母版 TOML [agent_runtime.<id>].status。
   * 空字符串表示从未测试过。
   * "functional-passed" → 重启后前端可直接恢复 🟢 状态。
   */
  lastRuntimeStatus: string;
}

/** 项目工作区级别的 MCP 服务项定义 */
export interface ProjectMcpItem {
  /** 项目级 MCP 唯一标识 */
  id: string;
  /** 显示名称 */
  name: string;
  /** 传输协议类型：stdio 本地进程、sse/http 远程服务 */
  transport: "stdio" | "sse" | "http";
  /** 命令行执行指令或远程服务 URL 端点（已脱敏） */
  endpoint: string;
  /** 凭据占位引用列表 */
  secretRefs: string[];
  /** 关联的配方 ID */
  recipe: string;
  /** 配方就绪与配置状态 */
  recipeStatus: GlobalMcpItem["recipeStatus"];
  /** 凭据配置状态 */
  credentialState: GlobalMcpItem["credentialState"];
  /** 所需凭据列表 */
  credentials: McpCredential[];
  /** 目标 Agent 适配列表 */
  adapters: McpAdapter[];
}

/** Agent 本地原生 MCP 配置文件的扫描源状态 */
export interface NativeMcpSource {
  /** 目标 Agent 标识 */
  agent: string;
  /** 原生配置文件物理路径（如 ~/.cursor/mcp.json） */
  path: string;
  /** 原生配置文件扫描与解析状态 */
  state:
    | "parsed" // 成功读取并完成 JSON/TOML 解析
    | "unverified" // 发现文件但尚未解析验证
    | "empty" // 配置文件内容为空
    | "missing" // 配置文件不存在
    | "unavailable" // 所在目录或路径不可达
    | "unsafe" // 存在安全风险（如超出根目录或非法软链接）
    | "unreadable" // 权限不足或无法读取
    | "invalid" // 语法格式错误（非合法 JSON/TOML）
    | "oversized"; // 文件超出最大体积限制
  /** 状态异常时的详细原因说明 */
  reason: string;
  /** 从该配置文件中成功解析出的 MCP 服务总数 */
  serverCount: number;
}

export interface NativeSkillItem {
  name: string;
  path: string;
  state: "present" | "empty" | "unsafe" | "unreadable" | "unverified";
}

export interface NativeSkillSource {
  agent: string;
  path: string;
  state: "present" | "partial" | "empty" | "missing" | "unavailable" | "unsafe" | "unreadable";
  reason: string;
  items: NativeSkillItem[];
}

export interface NativeWorkflowSource {
  agent: string;
  path: string;
  state: NativeSkillSource["state"];
  reason: string;
  items: NativeSkillItem[];
}

export interface NativeHookSource {
  agent: string;
  path: string;
  state: "present" | "unverified" | "no-hooks" | "invalid" | "oversized" | "empty" | "missing" | "unavailable" | "unsafe" | "unreadable";
  reason: string;
}

export interface ProjectSummary {
  id: string;
  name: string;
  path: string;
  profile: string;
  stack: string[];
  /** 关联的已启用 Agent 标识列表 */
  agents: string[];
  /** 项目工作区所包含的 MCP 服务项列表 */
  mcp: ProjectMcpItem[];
  /** 项目规则与配置同步状态 */
  syncState: "synced" | "discovered" | "attention" | "not-configured";
  /** 最后更新时间 ISO 字符串 */
  updatedAt: string;
}

export interface ActivityItem {
  id: string;
  title: string;
  detail: string;
  timestamp: string;
  tone: "success" | "warning" | "info";
}

export interface WorkspaceSnapshot {
  schemaVersion: number;
  mode: CoreMode;
  generatedAt: string;
  metrics: {
    agents: number;
    projects: number;
    components: number;
    attention: number;
  };
  global: {
    canonicalState: "ready" | "missing" | "empty";
    canonicalPath: string;
    rules: GlobalRuleItem[];
    nativeRules: NativeRuleSource[];
    /** 全局规范化托管的 MCP 服务母版列表 */
    mcp: GlobalMcpItem[];
    /** 从各 Agent 原生配置扫描发现并聚合的 MCP 服务项 */
    nativeMcpItems: GlobalMcpItem[];
    /** 各 Agent 本地原生 MCP 配置文件的物理扫描源状态 */
    nativeMcp: NativeMcpSource[];
    skills: number;
    nativeSkills: NativeSkillSource[];
    hooks: number;
    nativeHooks: NativeHookSource[];
    subagents: number;
    nativeSubagents: NativeSkillSource[];
    workflows: number;
    nativeWorkflows: NativeWorkflowSource[];
  };
  agents: AgentSummary[];
  projects: ProjectSummary[];
  activity: ActivityItem[];
}

export interface ApplyPreview {
  files: number;
  partial: number;
  unsupported: number;
  warnings: string[];
}

/** 将原生/本地 MCP 服务提升为全局母版托管配置的执行结果 */
export interface McpPromotionResult {
  /** 提升后的 MCP 服务唯一全局 ID */
  id: string;
  /** 写入的规范化母版配置文件绝对路径 */
  path: string;
  /** 提升执行状态 */
  status:
    | "promoted" // 成功收录并晋升为全局托管母版
    | "already-global" // 已存在于全局母版中，无需重复晋升
    | "force-imported"; // 覆盖冲突并强制导入为全局母版
}

export type RuleScope = "global" | "project";

export interface RuleRequest {
  scope: RuleScope;
  projectPath?: string;
  agents?: string[];
}

export interface RuleDocument {
  scope: RuleScope;
  projectPath?: string;
  canonicalPath: string;
  body: string;
  fragments: string[];
  agents: string[];
}

export interface RuleTarget {
  agent: string;
  path?: string;
  supported: boolean;
  status: string;
  blocked: boolean;
  willWrite: boolean;
  diff?: string;
  reason?: string;
}

export interface RuleWorkspace {
  document: RuleDocument;
  targets: RuleTarget[];
  availableAgents: string[];
  blocked: boolean;
}

export interface RuleSyncResult {
  preview: RuleWorkspace;
  applied: boolean;
  backups: Array<{ agent: string; sourcePath: string; backupPath: string }>;
}

export interface ProjectRuleSource {
  path: string;
  agents: string[];
  body: string;
}

export interface ProjectRuleImport {
  path: string;
  sources: ProjectRuleSource[];
  needsAnalysis: boolean;
}

export interface RuleProposal {
  body: string;
  notes: string[];
  analyzer: string;
  requiresAI: boolean;
}

/** 新建全局 MCP 母版配置的请求参数 */
export interface CreateMcpRequest {
  /** MCP 服务唯一标识 ID */
  mcpId: string;
  /** MCP 服务展示名称 */
  name: string;
  /** 服务功能简介 */
  description: string;
  /** 传输协议类型 */
  transport: "stdio" | "http" | "sse";
  /** stdio 传输协议的可执行命令 */
  command: string;
  /** stdio 传输协议的命令参数列表 */
  args: string[];
  /** HTTP/SSE 传输协议的服务端点 URL */
  url: string;
  /** 环境变量键值表 */
  env: Record<string, string>;
  /** HTTP/SSE 请求头键值表 */
  headers: Record<string, string>;
  /** 关联的 MCP 配方 ID（若无则为空） */
  recipe: string;
}

/** 从指定 Agent 原生配置停用并移除 MCP 服务的请求参数 */
export interface RemoveMcpFromAgentRequest {
  /** 目标 MCP 服务全局 ID */
  mcpId: string;
  /** 目标 Agent 唯一标识 */
  agent: string;
}

/** 从指定 Agent 原生配置停用并移除 MCP 服务的执行结果 */
export interface RemoveMcpFromAgentResult {
  /** 目标 Agent 唯一标识 */
  agent: string;
  /** 配置文件逻辑路径 */
  path: string;
  /** 实际物理配置文件绝对路径 */
  physicalPath: string;
  /** 执行结果状态："disabled" 已移除并标记停用 | "already-absent" 原生配置中本就不存在 */
  status: "disabled" | "already-absent";
}

/** 保存或更新 MCP 母版配置的请求参数 */
export interface SaveMcpRequest {
  /** MCP 服务唯一标识 ID */
  mcpId: string;
  /** MCP 服务展示名称 */
  name: string;
  /** 用户自定义功能简介或用途描述 */
  description: string;
  /** 关联的 MCP 配方 ID（若无特定配方则为空） */
  recipe: string;
  /** stdio 传输协议命令（如 "npx -y @modelcontextprotocol/server-memory"） */
  command: string;
  /** SSE 或 HTTP 传输协议的服务端点 URL */
  url: string;
  /** 环境变量与凭据映射表（key → 引用或明文值，如 "GITHUB_TOKEN": "${secret:MY_TOKEN}"） */
  env: Record<string, string>;
}

/** 保存或更新 MCP 母版配置的响应结果 */
export interface SaveMcpResult {
  /** 保存成功的 MCP 服务 ID */
  id: string;
  /** 母版配置文件在磁盘上的绝对路径 */
  path: string;
}

/** 向指定 Agent 推送同步 MCP 配置的请求参数 */
export interface PushMcpToAgentRequest {
  /** 要同步推送的 MCP 服务全局 ID */
  mcpId: string;
  /** 目标 Agent 唯一标识（如 "cursor", "codex", "antigravity" 等） */
  agent: string;
}

/** 向指定 Agent 推送同步 MCP 配置的执行结果 */
export interface PushMcpToAgentResult {
  /** 目标 Agent 唯一标识 */
  agent: string;
  /** 配置文件逻辑路径 */
  path: string;
  /** 实际写入的物理配置文件绝对路径（已解析软链接） */
  physicalPath: string;
  /** 共享目标标识（多个 Agent 共用同一配置源时生效） */
  sharedTargetId: string;
  /** 写入执行状态："written" 首次写入 | "updated" 现有更新 | "unsupported" 不支持适配 */
  status: string;
}

/** 校验并检测 MCP 服务在目标 Agent 中的配置与运行状态的请求参数 */
export interface VerifyMcpInAgentRequest {
  /** 待核验的 MCP 服务 ID */
  mcpId: string;
  /** 目标 Agent 唯一标识 */
  agent: string;
  /** 是否拉起实际进程进行真实连通性握手测试（默认为 false） */
  runtimeCheck?: boolean;
  /** 运行连通性测试的目标环境标识（如 "node"、"system"） */
  testTarget?: string;
}

/** 凭据冲突明细（当 Agent 本地现有值与母版将写入值不一致时记录） */
export interface CredentialConflict {
  /** 冲突的凭据字段名（如 "personalToken" 或 "API_KEY"） */
  key: string;
  /** 目标 Agent 本地配置文件中当前已有的值 */
  agentValue: string;
  /** 母版规范中将要同步写入的值 */
  canonicalValue: string;
}

/** MCP 进程/网络连通性握手测试运行时详情 */
export interface RuntimeDetail {
  /** 测试协议类型："stdio" 命令行进程流 | "http" 网络接口 */
  protocol: string;
  /** 响应延迟耗时（毫秒） */
  latencyMs?: number | null;
  /** MCP 服务握手成功声明的可用工具 (tools) 数量 */
  toolCount?: number | null;
  /** MCP 服务返回的元数据服务名称（来自 initialize 响应） */
  serverName?: string | null;
  /** 测试失败或异常时的详细错误或诊断信息 */
  error?: string | null;
  /** 测试执行时间 ISO 字符串 */
  checkedAt: string;
  /** 分阶段检测结果明细 */
  checks: Array<{
    /** 检测阶段：connection 基础连接握手 | tools 工具列表获取 | function 功能执行 */
    stage: "connection" | "tools" | "function";
    /** 检测结果状态：passed 通过 | failed 失败 | not-run 未执行 */
    status: "passed" | "failed" | "not-run";
    /** 阶段检测说明信息 */
    message: string;
  }>;
}

/** 校验 MCP 在目标 Agent 中状态的综合响应结果 */
export interface VerifyMcpInAgentResult {
  /** 目标 Agent 唯一标识 */
  agent: string;
  /** 目标配置文件逻辑路径 */
  path: string;
  /** 实际目标配置文件物理路径（已解析软链接） */
  physicalPath: string;
  /** 共享目标标识 */
  sharedTargetId: string;
  /** 差异字段列表（例如 ["command", "env.TOKEN"]，两者一致时为空列表） */
  mismatchedFields: string[];
  /** 运行时健康状态摘要 */
  runtimeStatus: string;
  /** 配置核验状态："found" 一致已存在 | "missing" 缺失 | "file-missing" 配置文件不存在 | "parse-error" 解析失败 | "unsupported" 不支持适配 */
  status: string;
  /** 凭据冲突字段列表（当 Agent 本地值与母版冲突时填充） */
  credentialConflicts: CredentialConflict[];
  /** 连通性运行时测试详细指标（仅在 runtimeCheck=true 时填充） */
  runtimeDetail?: RuntimeDetail;
}
