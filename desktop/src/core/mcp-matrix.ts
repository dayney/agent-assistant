/**
 * MCP 二维矩阵工作台纯逻辑与常量层
 *
 * 集中维护：
 * - MCP 目录聚合与去重（buildMcpCatalog）
 * - 本机已安装平台列推导与 Antigravity 共享归并
 * - 单元格 4 态判定与筛选、分页、列显隐持久化
 * - 单元格启停/推送操作执行器（executeMatrixCellAction）
 * - 新建服务表单载荷校验与构造（buildCreateMcpRequest）
 */
import type { CoreClient } from "./client";
import type {
  CreateMcpRequest,
  GlobalMcpItem,
  McpAdapter,
  McpCredential,
  ProjectMcpItem,
  ProjectSummary,
  WorkspaceSnapshot,
} from "./model";

export const MATRIX_PAGE_SIZE = 6;
export const PLATFORM_HIDDEN_STORAGE_KEY = "agent-assistant.mcp-matrix.hidden-platforms";

/** 仅支持国外主流已安装 Agent；明确排除未纳入支持的国内客户端。 */
const EXCLUDED_DOMESTIC_AGENTS: ReadonlySet<string> = new Set([
  "codebuddy",
  "codebuddy-cn",
  "trae",
  "qoder",
  "tongyi",
  "lingma",
]);

const ANTIGRAVITY_GROUP_IDS: ReadonlySet<string> = new Set([
  "antigravity",
  "antigravity-ide",
  "antigravity-cli",
]);

export const AGENT_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  claude: "Claude",
  codex: "Codex",
  cursor: "Cursor",
  antigravity: "Antigravity",
  "antigravity-ide": "Antigravity IDE",
  "antigravity-cli": "Antigravity CLI",
  gemini: "Gemini CLI",
  windsurf: "Windsurf",
  opencode: "OpenCode",
  vscode: "VS Code",
  cline: "Cline",
  zed: "Zed",
};

const PLATFORM_PRIORITY: readonly string[] = [
  "claude",
  "codex",
  "cursor",
  "antigravity",
  "gemini",
  "windsurf",
  "opencode",
];

export const TRANSPORT_LABELS: Readonly<Record<McpTransport, string>> = {
  stdio: "STDIO",
  http: "HTTP",
  sse: "SSE",
};

export type McpTransport = "stdio" | "sse" | "http";
export type McpScopeFilter = "all" | "global" | "agent" | "project";
export type McpEnableFilter = "all" | "enabled" | "disabled";
export type MatrixCellState = "synced" | "mismatch" | "disabled" | "missing";

export interface PlatformColumn {
  /** 矩阵列唯一标识（Antigravity 系列归并为 "antigravity"） */
  id: string;
  /** 列头显示名称 */
  label: string;
  /** 默认执行推送/停用写入的 Agent 标识 */
  writeAgent: string;
  /** 该列归并的原始 Agent ID 列表 */
  memberAgents: string[];
  /** 是否属于多客户端共享配置文件归并列 */
  sharedGroup: boolean;
}

export interface MatrixCellInfo {
  state: MatrixCellState;
  targetAgent: string;
  adapter: McpAdapter | null;
  sharedGroup: boolean;
}

/** 视图层整合后的 MCP 目录表格统一行数据结构 */
export interface McpCatalogRow {
  key: string;
  id: string;
  name: string;
  description: string;
  transport: McpTransport;
  endpoint: string;
  scope: "global" | "agent" | "project";
  scopeLabel: string;
  sourceLabel: string;
  projectPath?: string;
  projectName?: string;
  recipe: string;
  recipeStatus: string;
  credentialState: string;
  credentials: McpCredential[];
  adapters: McpAdapter[];
  canPromote: boolean;
  serverId: string;
  nativeAgent?: string;
}

export interface MatrixFilterOptions {
  enableFilter: McpEnableFilter;
  scopeFilter: McpScopeFilter;
  query: string;
  platformFilter: string;
  onlyMismatch: boolean;
}

export interface KvPair {
  key: string;
  value: string;
}

export interface CreateMcpFormValues {
  mcpId: string;
  name: string;
  description: string;
  transport: McpTransport;
  command: string;
  argsText: string;
  url: string;
  recipe: string;
  envPairs: KvPair[];
  headerPairs: KvPair[];
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const CELL_STATE_RANK: Readonly<Record<MatrixCellState, number>> = {
  mismatch: 4,
  synced: 3,
  disabled: 2,
  missing: 1,
};

export function agentDisplayName(agent: string): string {
  return AGENT_DISPLAY_NAMES[agent] ?? agent;
}

export function normalizePlatformId(agent: string): string {
  return ANTIGRAVITY_GROUP_IDS.has(agent) ? "antigravity" : agent;
}

/**
 * 推导本机实际检测到的国外 Agent 平台列：
 * - 仅纳入 snapshot.agents 与实际已检测到配置/MCP 的本机平台；
 * - 排除未纳入支持的国内客户端；
 * - 将 antigravity / antigravity-ide / antigravity-cli 归并为单一 Antigravity 列（默认写入 antigravity-ide）。
 */
export function discoverInstalledPlatforms(snapshot: WorkspaceSnapshot): PlatformColumn[] {
  const rawAgents = new Set<string>();

  for (const agent of snapshot.agents) {
    rawAgents.add(agent.id);
  }
  for (const source of snapshot.global.nativeMcp) {
    if (source.state === "parsed" || source.state === "unverified") {
      rawAgents.add(source.agent);
    }
  }
  for (const item of snapshot.global.nativeMcpItems) {
    for (const agent of item.agents) rawAgents.add(agent);
    for (const adapter of item.adapters) rawAgents.add(adapter.agent);
  }

  const grouped = new Map<string, Set<string>>();
  for (const raw of rawAgents) {
    const normalized = raw.trim().toLowerCase();
    if (!normalized || EXCLUDED_DOMESTIC_AGENTS.has(normalized)) continue;
    const columnId = normalizePlatformId(normalized);
    if (!grouped.has(columnId)) grouped.set(columnId, new Set());
    grouped.get(columnId)!.add(raw);
  }

  const columns: PlatformColumn[] = [];
  for (const [id, members] of grouped.entries()) {
    const memberAgents = [...members].sort((left, right) => left.localeCompare(right));
    if (id === "antigravity") {
      const writeAgent = memberAgents.includes("antigravity-ide")
        ? "antigravity-ide"
        : memberAgents.includes("antigravity")
          ? "antigravity"
          : memberAgents[0];
      columns.push({
        id,
        label: agentDisplayName(id),
        writeAgent,
        memberAgents: [...new Set(["antigravity", "antigravity-ide", "antigravity-cli", ...memberAgents])],
        sharedGroup: true,
      });
    } else {
      columns.push({
        id,
        label: agentDisplayName(id),
        writeAgent: memberAgents[0],
        memberAgents,
        sharedGroup: false,
      });
    }
  }

  return columns.sort((left, right) => {
    const leftIdx = PLATFORM_PRIORITY.indexOf(left.id);
    const rightIdx = PLATFORM_PRIORITY.indexOf(right.id);
    if (leftIdx !== -1 || rightIdx !== -1) {
      return (leftIdx === -1 ? PLATFORM_PRIORITY.length : leftIdx)
        - (rightIdx === -1 ? PLATFORM_PRIORITY.length : rightIdx);
    }
    return left.id.localeCompare(right.id);
  });
}

function adapterSyncToCellState(adapter: McpAdapter): MatrixCellState {
  if (adapter.syncState === "mismatch") return "mismatch";
  if (adapter.syncState === "synced") return "synced";
  if (adapter.syncState === "disabled") return "disabled";
  return "missing";
}

export function resolveMatrixCell(row: McpCatalogRow, column: PlatformColumn): MatrixCellInfo {
  const matches = row.adapters.filter((adapter) => column.memberAgents.includes(adapter.agent));
  if (matches.length === 0) {
    return {
      state: "missing",
      targetAgent: column.writeAgent,
      adapter: null,
      sharedGroup: column.sharedGroup,
    };
  }

  let bestAdapter = matches[0];
  let bestState = adapterSyncToCellState(bestAdapter);
  for (const candidate of matches.slice(1)) {
    const candidateState = adapterSyncToCellState(candidate);
    if (CELL_STATE_RANK[candidateState] > CELL_STATE_RANK[bestState]) {
      bestAdapter = candidate;
      bestState = candidateState;
    }
  }

  const targetAgent = column.sharedGroup
    ? column.writeAgent
    : bestAdapter.agent;

  return {
    state: bestState,
    targetAgent,
    adapter: bestAdapter,
    sharedGroup: column.sharedGroup,
  };
}

export function countEnabledPlatforms(row: McpCatalogRow, columns: PlatformColumn[]): number {
  let total = 0;
  for (const column of columns) {
    const state = resolveMatrixCell(row, column).state;
    if (state === "synced" || state === "mismatch") total += 1;
  }
  return total;
}

export function isRowEnabled(row: McpCatalogRow, columns: PlatformColumn[]): boolean {
  return countEnabledPlatforms(row, columns) > 0;
}

export function rowHasMismatch(row: McpCatalogRow, columns: PlatformColumn[]): boolean {
  return columns.some((column) => resolveMatrixCell(row, column).state === "mismatch");
}

export function filterMatrixRows(
  rows: McpCatalogRow[],
  columns: PlatformColumn[],
  options: MatrixFilterOptions,
): McpCatalogRow[] {
  const normalizedQuery = options.query.trim().toLowerCase();
  const targetColumn = options.platformFilter === "all"
    ? null
    : columns.find((column) => column.id === options.platformFilter) ?? null;

  return rows.filter((row) => {
    if (options.scopeFilter !== "all" && row.scope !== options.scopeFilter) return false;

    const enabled = isRowEnabled(row, columns);
    if (options.enableFilter === "enabled" && !enabled) return false;
    if (options.enableFilter === "disabled" && enabled) return false;

    if (options.onlyMismatch && !rowHasMismatch(row, columns)) return false;

    if (targetColumn) {
      const cell = resolveMatrixCell(row, targetColumn);
      if (cell.state === "missing") return false;
    }

    if (!normalizedQuery) return true;
    return [
      row.id,
      row.name,
      row.description,
      row.endpoint,
      row.projectName ?? "",
      row.recipe,
      ...row.adapters.map((adapter) => agentDisplayName(adapter.agent)),
    ].some((value) => value.toLowerCase().includes(normalizedQuery));
  });
}

export function paginateColumns(
  columns: PlatformColumn[],
  page: number,
  pageSize: number = MATRIX_PAGE_SIZE,
): { page: number; totalPages: number; visibleColumns: PlatformColumn[] } {
  const totalPages = Math.max(1, Math.ceil(columns.length / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const start = (safePage - 1) * pageSize;
  return {
    page: safePage,
    totalPages,
    visibleColumns: columns.slice(start, start + pageSize),
  };
}

export function loadHiddenPlatforms(storage?: StorageLike): string[] {
  const target = storage ?? defaultStorage();
  if (!target) return [];
  const raw = target.getItem(PLATFORM_HIDDEN_STORAGE_KEY);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string") : [];
  } catch {
    return [];
  }
}

export function saveHiddenPlatforms(hiddenIds: string[], storage?: StorageLike): void {
  const target = storage ?? defaultStorage();
  if (!target) return;
  target.setItem(PLATFORM_HIDDEN_STORAGE_KEY, JSON.stringify([...new Set(hiddenIds)]));
}

function defaultStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  return window.localStorage;
}

/**
 * 聚合工作区快照中三类来源的 MCP，构造统一的目录列表行。
 */
export function buildMcpCatalog(snapshot: WorkspaceSnapshot): McpCatalogRow[] {
  const globalRows = snapshot.global.mcp.map((item) => globalRow(item, snapshot.global.canonicalPath));
  const nativeRows = snapshot.global.nativeMcpItems.map((item) => nativeRow(item));
  const projectRows = snapshot.projects.flatMap((project) =>
    project.mcp.map((item) => projectRow(project, item)),
  );
  const rows = [...globalRows];
  const globalByServerId = new Map(globalRows.map((row) => [row.serverId, row]));
  const nativeByIdentity = new Map<string, McpCatalogRow>();

  for (const native of nativeRows) {
    const global = globalByServerId.get(native.serverId);
    if (global && sameMcpDefinition(global, native)) {
      mergeMcpMetadata(global, native);
      continue;
    }

    const identity = mcpIdentity(native);
    const existing = nativeByIdentity.get(identity);
    if (existing) {
      mergeMcpMetadata(existing, native);
      continue;
    }
    nativeByIdentity.set(identity, native);
    rows.push(native);
  }

  return [...rows, ...projectRows];
}

function mcpIdentity(row: McpCatalogRow): string {
  return [row.serverId, row.endpoint, row.recipe].join("|");
}

function sameMcpDefinition(left: McpCatalogRow, right: McpCatalogRow): boolean {
  return mcpIdentity(left) === mcpIdentity(right);
}

function mergeMcpMetadata(target: McpCatalogRow, incoming: McpCatalogRow): void {
  const adapters = new Map(target.adapters.map((adapter) => [adapter.agent, adapter]));
  for (const adapter of incoming.adapters) {
    const existing = adapters.get(adapter.agent);
    if (!existing) {
      adapters.set(adapter.agent, adapter);
    } else {
      // ⚠️ [Bug Fix] 保留全局母版中计算好的 syncState 与已持久化的 lastRuntimeStatus
      // 原因：incoming 来自原生扫描项，其 lastRuntimeStatus 永远为空，覆盖会导致测试通过的 🟢 状态被洗白
      // 修复：保留已有有效状态，合并新发现的字段
      adapters.set(adapter.agent, {
        ...adapter,
        ...existing,
        lastRuntimeStatus: existing.lastRuntimeStatus || adapter.lastRuntimeStatus,
        syncState: existing.syncState && existing.syncState !== "unknown" ? existing.syncState : adapter.syncState,
        pushedConfigHash: existing.pushedConfigHash || adapter.pushedConfigHash,
      });
    }
  }
  target.adapters = [...adapters.values()].sort((left, right) => left.agent.localeCompare(right.agent));

  const credentials = new Map(target.credentials.map((credential) => [credential.key, credential]));
  for (const credential of incoming.credentials) {
    const existing = credentials.get(credential.key);
    if (!existing || existing.status === "missing") {
      credentials.set(credential.key, credential);
    }
  }
  target.credentials = [...credentials.values()].sort((left, right) => left.key.localeCompare(right.key));
}

function globalRow(item: GlobalMcpItem, canonicalPath: string): McpCatalogRow {
  return {
    key: `global:${item.serverId}`,
    id: item.serverId,
    name: item.name,
    description: item.description,
    transport: item.transport,
    endpoint: item.endpoint,
    scope: "global",
    scopeLabel: "全局",
    sourceLabel: `${canonicalPath}/mcp/${item.serverId}.toml`,
    recipe: item.recipe,
    recipeStatus: item.recipeStatus,
    credentialState: item.credentialState,
    credentials: item.credentials,
    adapters: item.adapters,
    canPromote: false,
    serverId: item.serverId,
  };
}

function nativeRow(item: GlobalMcpItem): McpCatalogRow {
  return {
    key: `agent:${item.serverId}:${item.agents.join(",")}`,
    id: item.serverId,
    name: item.name,
    description: item.description,
    transport: item.transport,
    endpoint: item.endpoint,
    scope: "agent",
    scopeLabel: "Agent 原生",
    sourceLabel: "本机 Agent 原生配置",
    recipe: item.recipe,
    recipeStatus: item.recipeStatus,
    credentialState: item.credentialState,
    credentials: item.credentials,
    adapters: item.adapters,
    canPromote: item.canPromote,
    serverId: item.serverId,
    nativeAgent: item.agents[0] ?? item.adapters[0]?.agent,
  };
}

function projectRow(project: ProjectSummary, item: ProjectMcpItem): McpCatalogRow {
  return {
    key: `project:${project.path}:${item.id}`,
    id: item.id,
    name: item.name,
    description: "项目范围 MCP，仅在当前项目生效。",
    transport: item.transport,
    endpoint: item.endpoint,
    scope: "project",
    scopeLabel: "项目",
    sourceLabel: `${project.path}/.agent-assistant/mcp/${item.id}.toml`,
    projectPath: project.path,
    projectName: project.name,
    recipe: item.recipe,
    recipeStatus: item.recipeStatus,
    credentialState: item.credentialState,
    credentials: item.credentials,
    adapters: item.adapters,
    canPromote: true,
    serverId: item.id,
  };
}

/**
 * 执行矩阵单元格点击动作：
 * - `missing`：若尚未纳管为全局母版，先 promote，再 pushMcpToAgent；
 * - `disabled`：直接 pushMcpToAgent 重新启用；
 * - `synced` / `mismatch`：调用 removeMcpFromAgent 停用并从原生配置移除。
 */
export async function executeMatrixCellAction(
  client: CoreClient,
  row: McpCatalogRow,
  cell: MatrixCellInfo,
): Promise<string> {
  if (cell.state === "synced" || cell.state === "mismatch") {
    const result = await client.removeMcpFromAgent({
      mcpId: row.serverId,
      agent: cell.targetAgent,
    });
    return result.status === "disabled"
      ? `已在 ${agentDisplayName(cell.targetAgent)} 停用 ${row.name}。`
      : `${row.name} 在 ${agentDisplayName(cell.targetAgent)} 中本就未启用。`;
  }

  if (row.canPromote) {
    if (row.scope === "project" && row.projectPath) {
      await client.promoteProjectMcp(row.projectPath, row.serverId);
    } else if (row.nativeAgent) {
      await client.promoteNativeMcp(row.nativeAgent, row.serverId);
    }
  }

  await client.pushMcpToAgent({
    mcpId: row.serverId,
    agent: cell.targetAgent,
  });
  return `已在 ${agentDisplayName(cell.targetAgent)} 启用 ${row.name}。`;
}

/** 解析空格或换行分隔的命令参数（无复杂 shell 引号解析，直球拆分）。 */
export function parseArgsText(argsText: string): string[] {
  return argsText
    .split(/\r?\n/)
    .flatMap((line) => line.trim().split(/\s+/))
    .filter((token) => token.length > 0);
}

function pairsToRecord(pairs: KvPair[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (const pair of pairs) {
    const key = pair.key.trim();
    if (!key) continue;
    result[key] = pair.value;
  }
  return result;
}

/** 校验并构造新建 MCP 服务请求载荷（失败直接抛出中文错误）。 */
export function buildCreateMcpRequest(values: CreateMcpFormValues): CreateMcpRequest {
  const mcpId = values.mcpId.trim();
  const name = values.name.trim() || mcpId;
  if (!mcpId) throw new Error("请填写服务 ID。");

  const isStdio = values.transport === "stdio";
  const command = isStdio ? values.command.trim() : "";
  const url = isStdio ? "" : values.url.trim();
  if (isStdio && !command) throw new Error("STDIO 服务必须填写启动命令。");
  if (!isStdio && !url) throw new Error(`${TRANSPORT_LABELS[values.transport]} 服务必须填写服务端点 URL。`);

  return {
    mcpId,
    name,
    description: values.description.trim(),
    transport: values.transport,
    command,
    args: isStdio ? parseArgsText(values.argsText) : [],
    url,
    env: pairsToRecord(values.envPairs),
    headers: isStdio ? {} : pairsToRecord(values.headerPairs),
    recipe: values.recipe.trim(),
  };
}
