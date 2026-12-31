/**
 * MCP (Model Context Protocol) 二维矩阵工作台视图
 *
 * 核心功能：
 * 1. 「MCP 服务 × 本机已安装 Agent 平台」二维矩阵视图，支持 4 种单元格状态（synced / mismatch / disabled / missing）直接切换启停与推送；
 * 2. 顶部统计栏与刷新 / 添加服务模态表单弹窗（调用 mcp_create）；
 * 3. 状态 Tabs（全部 / 已启用 / 未启用）、作用域筛选（全局 / 原生 / 项目）、搜索、平台下拉、差异筛选与列显隐持久化；
 * 4. 行展开详情抽屉：完整保留凭据编辑保存、原生导入、冲突对比、三阶段连通性测试、差异同步、项目/原生转全局；
 * 5. 本机原生扫描来源 (Native Sources) 可折叠面板。
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Columns3,
  Eye,
  EyeOff,
  Globe,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Server,
  Terminal,
  X,
} from "lucide-react";
import { McpRuntimeResult } from "../components/McpRuntimeResult";
import { mcpTestOutcome } from "../core/mcp-test-state";
import {
  MATRIX_PAGE_SIZE,
  TRANSPORT_LABELS,
  agentDisplayName,
  buildCreateMcpRequest,
  buildMcpCatalog,
  countEnabledPlatforms,
  discoverInstalledPlatforms,
  executeMatrixCellAction,
  filterMatrixRows,
  isRowEnabled,
  loadHiddenPlatforms,
  paginateColumns,
  resolveMatrixCell,
  rowHasMismatch,
  saveHiddenPlatforms,
  type CreateMcpFormValues,
  type KvPair,
  type MatrixCellInfo,
  type McpCatalogRow,
  type McpEnableFilter,
  type McpScopeFilter,
  type McpTransport,
  type PlatformColumn,
} from "../core/mcp-matrix";
import type { CoreClient } from "../core/client";
import type {
  CredentialConflict,
  McpAdapter,
  RuntimeDetail,
  WorkspaceSnapshot,
} from "../core/model";

const SCOPE_FILTER_OPTIONS: ReadonlyArray<{ id: McpScopeFilter; label: string }> = [
  { id: "all", label: "全部来源" },
  { id: "global", label: "全局" },
  { id: "agent", label: "Agent 原生" },
  { id: "project", label: "项目" },
];

const TRANSPORT_OPTIONS: ReadonlyArray<{ id: McpTransport; label: string; hint: string }> = [
  { id: "stdio", label: "STDIO", hint: "本地命令行进程" },
  { id: "http", label: "HTTP", hint: "远程 HTTP 端点" },
  { id: "sse", label: "SSE", hint: "远程 Server-Sent Events" },
];

const LEGEND_ITEMS: ReadonlyArray<{ kind: "enabled" | "disabled" | "mismatch" | "missing"; label: string }> = [
  { kind: "enabled", label: "已启用" },
  { kind: "disabled", label: "已停用" },
  { kind: "mismatch", label: "有差异" },
  { kind: "missing", label: "+ 未配置" },
];

const CREDENTIAL_STATUS_LABELS: Readonly<Record<string, string>> = {
  configured: "已配置",
  missing: "缺失",
};

const CREDENTIAL_SOURCE_LABELS: Readonly<Record<string, string>> = {
  "secret-vault": "Secret Vault",
  environment: "环境变量",
  literal: "明文配置",
};

const ADAPTER_STATUS_LABELS: Readonly<Record<string, string>> = {
  supported: "可适配",
  partial: "部分支持",
  unsupported: "不支持",
  native: "原生发现",
  project: "项目目标",
};

const VERIFY_STATUS_LABELS: Readonly<Record<string, string>> = {
  found: "配置一致",
  missing: "未配置",
  "file-missing": "配置文件不存在",
  "parse-error": "配置文件格式异常",
  mismatch: "配置已变更",
  unsupported: "不支持自动写入",
};

const EMPTY_CREATE_FORM: CreateMcpFormValues = {
  mcpId: "",
  name: "",
  description: "",
  transport: "stdio",
  command: "",
  argsText: "",
  url: "",
  recipe: "",
  envPairs: [],
  headerPairs: [],
};

interface McpViewProps {
  snapshot: WorkspaceSnapshot;
  client: CoreClient;
  onSnapshotRefresh: () => Promise<void>;
}

/**
 * MCP 二维矩阵主视图
 */
export function McpView({ snapshot, client, onSnapshotRefresh }: McpViewProps) {
  const [enableFilter, setEnableFilter] = useState<McpEnableFilter>("all");
  const [scopeFilter, setScopeFilter] = useState<McpScopeFilter>("all");
  const [query, setQuery] = useState("");
  const [platformFilter, setPlatformFilter] = useState("all");
  const [onlyMismatch, setOnlyMismatch] = useState(false);
  const [columnPage, setColumnPage] = useState(1);
  const [hiddenPlatformIds, setHiddenPlatformIds] = useState<string[]>(() => loadHiddenPlatforms());
  const [columnMenuOpen, setColumnMenuOpen] = useState(false);
  const [selectedRowKeys, setSelectedRowKeys] = useState<string[]>([]);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [busyCellKey, setBusyCellKey] = useState<string | null>(null);
  const [promoting, setPromoting] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [isNativeExpanded, setIsNativeExpanded] = useState(false);

  const rows = useMemo(() => buildMcpCatalog(snapshot), [snapshot]);
  const allColumns = useMemo(() => discoverInstalledPlatforms(snapshot), [snapshot]);
  const activeColumns = useMemo(
    () => allColumns.filter((column) => !hiddenPlatformIds.includes(column.id)),
    [allColumns, hiddenPlatformIds],
  );
  const { page: safePage, totalPages, visibleColumns } = useMemo(
    () => paginateColumns(activeColumns, columnPage, MATRIX_PAGE_SIZE),
    [activeColumns, columnPage],
  );

  const visibleRows = useMemo(
    () =>
      filterMatrixRows(rows, allColumns, {
        enableFilter,
        scopeFilter,
        query,
        platformFilter,
        onlyMismatch,
      }),
    [rows, allColumns, enableFilter, scopeFilter, query, platformFilter, onlyMismatch],
  );

  const stats = useMemo(() => {
    const enabledCount = rows.filter((row) => isRowEnabled(row, allColumns)).length;
    const mismatchCount = rows.filter((row) => rowHasMismatch(row, allColumns)).length;
    return {
      all: rows.length,
      enabled: enabledCount,
      disabled: rows.length - enabledCount,
      mismatch: mismatchCount,
    };
  }, [rows, allColumns]);

  const scopeCounts = useMemo(
    () => ({
      all: rows.length,
      global: rows.filter((row) => row.scope === "global").length,
      agent: rows.filter((row) => row.scope === "agent").length,
      project: rows.filter((row) => row.scope === "project").length,
    }),
    [rows],
  );

  const enableTabs: ReadonlyArray<{ id: McpEnableFilter; label: string; count: number }> = [
    { id: "all", label: "全部", count: stats.all },
    { id: "enabled", label: "已启用", count: stats.enabled },
    { id: "disabled", label: "未启用", count: stats.disabled },
  ];

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    setError("");
    try {
      await onSnapshotRefresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setRefreshing(false);
    }
  }, [onSnapshotRefresh]);

  const togglePlatformVisibility = useCallback((columnId: string) => {
    setHiddenPlatformIds((current) => {
      const next = current.includes(columnId)
        ? current.filter((id) => id !== columnId)
        : [...current, columnId];
      saveHiddenPlatforms(next);
      return next;
    });
    setColumnPage(1);
  }, []);

  const toggleRowSelection = useCallback((rowKey: string) => {
    setSelectedRowKeys((current) =>
      current.includes(rowKey) ? current.filter((key) => key !== rowKey) : [...current, rowKey],
    );
  }, []);

  const toggleSelectAllVisible = useCallback(() => {
    const visibleKeys = visibleRows.map((row) => row.key);
    const allSelected = visibleKeys.length > 0 && visibleKeys.every((key) => selectedRowKeys.includes(key));
    setSelectedRowKeys(allSelected ? [] : visibleKeys);
  }, [visibleRows, selectedRowKeys]);

  const handleCellAction = useCallback(
    async (row: McpCatalogRow, column: PlatformColumn, cell: MatrixCellInfo) => {
      const cellKey = `${row.key}::${column.id}`;
      setBusyCellKey(cellKey);
      setMessage("");
      setError("");
      try {
        const notice = await executeMatrixCellAction(client, row, cell);
        setMessage(notice);
        await onSnapshotRefresh();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setBusyCellKey(null);
      }
    },
    [client, onSnapshotRefresh],
  );

  const promote = useCallback(
    async (row: McpCatalogRow) => {
      const operationKey = row.scope === "project"
        ? `project:${row.projectPath}:${row.serverId}`
        : `${row.nativeAgent}:${row.serverId}`;
      setPromoting(operationKey);
      setMessage("");
      setError("");
      try {
        const result = row.scope === "project" && row.projectPath
          ? await client.promoteProjectMcp(row.projectPath, row.serverId)
          : await client.promoteNativeMcp(row.nativeAgent ?? "", row.serverId);
        setMessage(
          result.status === "already-global"
            ? `${row.id} 已经在全局 MCP 中。`
            : `${row.id} 已转为全局 MCP。`,
        );
        await onSnapshotRefresh();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setPromoting(null);
      }
    },
    [client, onSnapshotRefresh],
  );

  const allVisibleSelected =
    visibleRows.length > 0 && visibleRows.every((row) => selectedRowKeys.includes(row.key));

  return (
    <div className="mcp-workspace">
      {/* 模块一：二维矩阵主工作台 */}
      <section className="mcp-module mcp-matrix-module" aria-label="MCP 服务矩阵">
        <div className="mcp-matrix-topbar">
          <div className="mcp-matrix-title">
            <span className="mcp-title-icon" aria-hidden="true">
              <Server size={16} />
            </span>
            <h2>MCP 服务</h2>
            <span className="mcp-total-badge">{stats.all}</span>
            {selectedRowKeys.length > 0 && (
              <span className="mcp-selected-badge">已选 {selectedRowKeys.length} 项</span>
            )}
          </div>
          <div className="mcp-matrix-top-actions">
            <button
              type="button"
              className="button button-quiet button-small"
              disabled={refreshing}
              onClick={() => void handleRefresh()}
            >
              <RefreshCw size={14} aria-hidden="true" />
              {refreshing ? "刷新中…" : "刷新"}
            </button>
            <button
              type="button"
              className="button button-primary button-small"
              onClick={() => setCreateOpen(true)}
            >
              <Plus size={14} aria-hidden="true" />
              添加服务
            </button>
          </div>
        </div>

        {/* 状态 Tab + 作用域小标签 */}
        <div className="mcp-tab-bar mcp-matrix-tabbar">
          <div className="mcp-tab-list" role="tablist" aria-label="MCP 启用状态">
            {enableTabs.map((item) => (
              <button
                key={item.id}
                className={enableFilter === item.id ? "mcp-tab is-active" : "mcp-tab"}
                type="button"
                role="tab"
                aria-selected={enableFilter === item.id}
                onClick={() => setEnableFilter(item.id)}
              >
                {item.label}
                <span className="mcp-tab-badge">{item.count}</span>
              </button>
            ))}
          </div>
          <div className="mcp-scope-pills" role="group" aria-label="MCP 来源作用域">
            {SCOPE_FILTER_OPTIONS.map((option) => (
              <button
                key={option.id}
                type="button"
                className={`mcp-scope-pill${scopeFilter === option.id ? " is-active" : ""}`}
                onClick={() => setScopeFilter(option.id)}
              >
                {option.label}
                <span>{scopeCounts[option.id]}</span>
              </button>
            ))}
          </div>
        </div>

        {/* 工具栏 */}
        <div className="mcp-matrix-toolbar">
          <label className="mcp-matrix-search">
            <Search size={14} aria-hidden="true" />
            <span className="sr-only">搜索 MCP</span>
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索名称、ID、简介或端点…"
            />
          </label>
          <div className="mcp-matrix-filters">
            <label className="mcp-platform-select">
              <span className="sr-only">按平台筛选</span>
              <select
                value={platformFilter}
                onChange={(event) => setPlatformFilter(event.target.value)}
              >
                <option value="all">全部平台</option>
                {allColumns.map((column) => (
                  <option value={column.id} key={column.id}>
                    {column.label}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className={`mcp-diff-filter${onlyMismatch ? " is-active" : ""}`}
              aria-pressed={onlyMismatch}
              onClick={() => setOnlyMismatch((prev) => !prev)}
            >
              <AlertTriangle size={13} aria-hidden="true" />
              差异
              <span className="mcp-tab-badge">{stats.mismatch}</span>
            </button>
            <div className="mcp-column-picker-wrap">
              <button
                type="button"
                className="button button-quiet button-small"
                aria-expanded={columnMenuOpen}
                aria-controls="mcp-column-popover"
                onClick={() => setColumnMenuOpen((prev) => !prev)}
              >
                <Columns3 size={14} aria-hidden="true" />
                列设置
              </button>
              {columnMenuOpen && (
                <McpPlatformColumnPopover
                  columns={allColumns}
                  hiddenIds={hiddenPlatformIds}
                  onToggle={togglePlatformVisibility}
                  onClose={() => setColumnMenuOpen(false)}
                />
              )}
            </div>
          </div>
        </div>

        {error && <p className="mcp-inline-alert is-error" role="alert">{error}</p>}
        {message && <p className="mcp-inline-alert is-success" role="status">{message}</p>}

        {/* 二维矩阵表格 */}
        <div className="mcp-matrix-scroll">
          <table className="mcp-matrix-table" aria-label="MCP 服务与平台矩阵">
            <thead>
              <tr>
                <th className="mcp-sticky-col" scope="col">
                  <div className="mcp-service-head">
                    <input
                      type="checkbox"
                      aria-label="全选当前列表服务"
                      checked={allVisibleSelected}
                      onChange={toggleSelectAllVisible}
                    />
                    <span>服务</span>
                  </div>
                </th>
                {visibleColumns.length === 0 ? (
                  <th className="mcp-platform-col" scope="col">
                    <span className="mcp-muted">未显示平台列</span>
                  </th>
                ) : (
                  visibleColumns.map((column) => (
                    <th className="mcp-platform-col" scope="col" key={column.id} title={column.sharedGroup ? `共享目标，默认写入 ${agentDisplayName(column.writeAgent)}` : column.label}>
                      <span className="mcp-platform-head-label">{column.label}</span>
                      {column.sharedGroup && <small className="mcp-platform-shared-tag">共享</small>}
                    </th>
                  ))
                )}
              </tr>
            </thead>
            <tbody>
              {visibleRows.length === 0 ? (
                <tr>
                  <td colSpan={Math.max(2, visibleColumns.length + 1)}>
                    <div className="empty-state">
                      <strong>没有匹配的 MCP</strong>
                      <p>尝试清除搜索、切换状态或调整平台筛选条件。</p>
                    </div>
                  </td>
                </tr>
              ) : (
                visibleRows.flatMap((row) => {
                  const isExpanded = row.key === expandedKey;
                  const hasMismatch = rowHasMismatch(row, allColumns);
                  const enabledCount = countEnabledPlatforms(row, allColumns);
                  const operationKey = row.scope === "project"
                    ? `project:${row.projectPath}:${row.serverId}`
                    : `${row.nativeAgent}:${row.serverId}`;
                  const colSpan = Math.max(2, visibleColumns.length + 1);

                  const matrixRow = (
                    <tr
                      className={`mcp-matrix-row${isExpanded ? " is-selected" : ""}`}
                      key={row.key}
                    >
                      <td className="mcp-sticky-col">
                        <div className="mcp-service-cell">
                          <input
                            type="checkbox"
                            aria-label={`选择 ${row.name}`}
                            checked={selectedRowKeys.includes(row.key)}
                            onChange={() => toggleRowSelection(row.key)}
                          />
                          <button
                            type="button"
                            className="mcp-service-trigger"
                            aria-expanded={isExpanded}
                            onClick={() => setExpandedKey(isExpanded ? null : row.key)}
                          >
                            <span className={`mcp-transport-badge is-${row.transport}`} aria-hidden="true">
                              {renderTransportIcon(row.transport)}
                            </span>
                            <span className="mcp-service-meta">
                              <span className="mcp-service-name-line">
                                <strong>{row.name}</strong>
                                {row.credentialState === "configured" && (
                                  <span className="mcp-cred-badge is-ok" title="已配置凭据">密钥</span>
                                )}
                                {row.scope !== "global" && (
                                  <span className={`scope-chip scope-${row.scope}`}>{row.scopeLabel}</span>
                                )}
                              </span>
                              <small className={hasMismatch ? "mcp-service-sub is-mismatch" : "mcp-service-sub"}>
                                {hasMismatch
                                  ? `差异 · ${enabledCount} 个平台`
                                  : `${TRANSPORT_LABELS[row.transport]} · ${enabledCount} 个平台`}
                              </small>
                            </span>
                          </button>
                          {row.canPromote && (
                            <button
                              type="button"
                              className="mcp-quick-promote"
                              disabled={promoting !== null}
                              onClick={() => void promote(row)}
                            >
                              {promoting === operationKey ? "转换中…" : "转全局"}
                            </button>
                          )}
                        </div>
                      </td>
                      {visibleColumns.length === 0 ? (
                        <td className="mcp-platform-cell">
                          <span className="mcp-muted">—</span>
                        </td>
                      ) : (
                        visibleColumns.map((column) => {
                          const cell = resolveMatrixCell(row, column);
                          const cellKey = `${row.key}::${column.id}`;
                          return (
                            <td className="mcp-platform-cell" key={column.id}>
                              <McpMatrixCell
                                rowName={row.name}
                                column={column}
                                cell={cell}
                                busy={busyCellKey === cellKey}
                                onToggle={() => void handleCellAction(row, column, cell)}
                                onInspectMismatch={() => setExpandedKey(row.key)}
                              />
                            </td>
                          );
                        })
                      )}
                    </tr>
                  );

                  if (!isExpanded) return [matrixRow];

                  const drawerRow = (
                    <tr key={`drawer-${row.key}`} className="mcp-matrix-drawer-row">
                      <td colSpan={colSpan}>
                        <McpRowDrawer
                          row={row}
                          promoting={promoting}
                          operationKey={operationKey}
                          client={client}
                          onPromote={promote}
                          onSaved={onSnapshotRefresh}
                          onClose={() => setExpandedKey(null)}
                        />
                      </td>
                    </tr>
                  );

                  return [matrixRow, drawerRow];
                })
              )}
            </tbody>
          </table>
        </div>

        {/* 底部图例与分页栏 */}
        <footer className="mcp-matrix-footer">
          <div className="mcp-matrix-legend" aria-label="状态图例">
            {LEGEND_ITEMS.map((item) => (
              <span className="mcp-legend-item" key={item.kind}>
                {item.kind === "enabled" && <i className="mcp-legend-switch is-on" aria-hidden="true" />}
                {item.kind === "disabled" && <i className="mcp-legend-switch is-off" aria-hidden="true" />}
                {item.kind === "mismatch" && <i className="mcp-legend-dot is-mismatch" aria-hidden="true" />}
                {item.kind === "missing" && <i className="mcp-legend-plus" aria-hidden="true">+</i>}
                <span>{item.label}</span>
              </span>
            ))}
          </div>
          <div className="mcp-column-pagination" aria-label="平台列分页">
            <button
              type="button"
              className="mcp-page-btn"
              aria-label="上一页平台列"
              disabled={safePage <= 1}
              onClick={() => setColumnPage((page) => Math.max(1, page - 1))}
            >
              <ChevronLeft size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="mcp-page-label"
              onClick={() => setColumnMenuOpen((prev) => !prev)}
            >
              平台列设置 {safePage} / {totalPages}
            </button>
            <button
              type="button"
              className="mcp-page-btn"
              aria-label="下一页平台列"
              disabled={safePage >= totalPages}
              onClick={() => setColumnPage((page) => Math.min(totalPages, page + 1))}
            >
              <ChevronRight size={14} aria-hidden="true" />
            </button>
          </div>
        </footer>
      </section>

      {/* 模块二：可折叠 Native Sources 扫描来源 */}
      <section className="mcp-module mcp-native-module" aria-labelledby="native-mcp-title">
        <button
          type="button"
          className="mcp-module-header mcp-native-toggle"
          onClick={() => setIsNativeExpanded(!isNativeExpanded)}
          aria-expanded={isNativeExpanded}
        >
          <div className="mcp-module-title">
            <span className="eyebrow">Native Sources</span>
            <span className="mcp-native-status">
              已解析 {snapshot.global.nativeMcp.filter((s) => s.state === "parsed").length}
              /{snapshot.global.nativeMcp.length}
            </span>
          </div>
          <h2 id="native-mcp-title" className="mcp-module-h2">
            本机 MCP 来源
            <span className={`mcp-expand-chevron${isNativeExpanded ? " is-open" : ""}`} aria-hidden="true">›</span>
          </h2>
        </button>

        {isNativeExpanded && (
          <div className="mcp-native-body">
            <p className="native-source-note">
              本机来源尚未导入母版。
              Antigravity IDE 与 Antigravity CLI 共享同一份配置；
              {snapshot.global.nativeMcp.find((source) => source.agent === "antigravity")?.state === "parsed"
                ? "Antigravity 桌面应用也链接到该文件。"
                : "Antigravity 桌面应用的共享链接未核实。"}
            </p>
            <div className="native-mcp-list">
              {snapshot.global.nativeMcp.slice().sort((left, right) =>
                Number(right.state === "parsed") - Number(left.state === "parsed"),
              ).map((source, index) => (
                <div className="native-mcp-row" key={`${source.agent}:${source.path}:${index}`}>
                  <strong>{agentDisplayName(source.agent)}</strong>
                  <code title={source.path || source.reason}>{source.path || source.reason}</code>
                  <span title={source.reason}>{nativeSourceStatus(source)}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {createOpen && (
        <McpCreateModal
          client={client}
          onCreated={async (id) => {
            setCreateOpen(false);
            setMessage(`已添加 MCP 服务 ${id}。`);
            await onSnapshotRefresh();
          }}
          onClose={() => setCreateOpen(false)}
        />
      )}
    </div>
  );
}

// ── 二维矩阵单元格（4 种交互态） ───────────────────────────────────────────────
export function McpMatrixCell({
  rowName,
  column,
  cell,
  busy,
  onToggle,
  onInspectMismatch,
}: {
  rowName: string;
  column: PlatformColumn;
  cell: MatrixCellInfo;
  busy: boolean;
  onToggle: () => void;
  onInspectMismatch: () => void;
}) {
  if (cell.state === "missing") {
    return (
      <button
        type="button"
        className="mcp-cell-add"
        disabled={busy}
        title={`推送 ${rowName} 到 ${column.label}`}
        aria-label={`在 ${column.label} 添加 ${rowName}`}
        onClick={onToggle}
      >
        {busy ? "…" : <Plus size={14} aria-hidden="true" />}
      </button>
    );
  }

  const isOn = cell.state === "synced" || cell.state === "mismatch";
  const actionLabel = isOn ? "停用" : "启用";

  return (
    <div className="mcp-cell-switch-wrap">
      <button
        type="button"
        role="switch"
        aria-checked={isOn}
        aria-label={`在 ${column.label} ${actionLabel} ${rowName}`}
        title={
          cell.state === "mismatch"
            ? `${column.label} 已启用（存在配置差异，点击关闭可停用）`
            : cell.state === "synced"
              ? `${column.label} 已启用（点击停用）`
              : `${column.label} 已停用（点击重新启用）`
        }
        disabled={busy}
        className={`mcp-switch${isOn ? " is-on" : " is-off"}${busy ? " is-busy" : ""}`}
        onClick={onToggle}
      >
        <span className="mcp-switch-thumb" aria-hidden="true" />
      </button>
      {cell.state === "mismatch" && (
        <button
          type="button"
          className="mcp-cell-diff-dot"
          title="配置有差异，点击查看详情并同步"
          aria-label={`查看 ${rowName} 在 ${column.label} 的差异详情`}
          onClick={onInspectMismatch}
        />
      )}
    </div>
  );
}

// ── 平台列显隐弹层 ──────────────────────────────────────────────────────────────
function McpPlatformColumnPopover({
  columns,
  hiddenIds,
  onToggle,
  onClose,
}: {
  columns: PlatformColumn[];
  hiddenIds: string[];
  onToggle: (columnId: string) => void;
  onClose: () => void;
}) {
  return (
    <div className="mcp-column-popover" id="mcp-column-popover" role="dialog" aria-label="平台列设置">
      <div className="mcp-column-popover-head">
        <strong>显示平台列</strong>
        <button type="button" className="mcp-popover-close" onClick={onClose} aria-label="关闭列设置">
          <X size={14} aria-hidden="true" />
        </button>
      </div>
      <div className="mcp-column-popover-list">
        {columns.length === 0 ? (
          <p className="mcp-muted">未检测到已安装平台</p>
        ) : (
          columns.map((column) => {
            const visible = !hiddenIds.includes(column.id);
            return (
              <label key={column.id} className="mcp-column-option">
                <input
                  type="checkbox"
                  checked={visible}
                  onChange={() => onToggle(column.id)}
                />
                <span>{column.label}</span>
                {column.sharedGroup && <small>共享</small>}
              </label>
            );
          })
        )}
      </div>
    </div>
  );
}

// ── 添加服务模态弹窗 ────────────────────────────────────────────────────────────
export function McpCreateModal({
  client,
  onCreated,
  onClose,
}: {
  client: CoreClient;
  onCreated: (id: string) => Promise<void>;
  onClose: () => void;
}) {
  const [form, setForm] = useState<CreateMcpFormValues>(EMPTY_CREATE_FORM);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");

  const updateField = <K extends keyof CreateMcpFormValues>(key: K, value: CreateMcpFormValues[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSubmitting(true);
    setSubmitError("");
    try {
      const payload = buildCreateMcpRequest(form);
      const result = await client.createGlobalMcp(payload);
      await onCreated(result.id);
    } catch (cause) {
      setSubmitError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <div className="conflict-dialog mcp-create-dialog" role="dialog" aria-modal="true" aria-labelledby="mcp-create-title">
        <div className="dialog-heading">
          <div>
            <p className="eyebrow">New MCP Service</p>
            <h2 id="mcp-create-title">添加 MCP 服务</h2>
          </div>
          <button type="button" className="mcp-popover-close" onClick={onClose} aria-label="关闭弹窗">
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <form className="mcp-create-form" onSubmit={(event) => void handleSubmit(event)}>
          <div className="mcp-transport-segment" role="radiogroup" aria-label="传输协议">
            {TRANSPORT_OPTIONS.map((option) => (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-checked={form.transport === option.id}
                className={`mcp-transport-option${form.transport === option.id ? " is-active" : ""}`}
                onClick={() => updateField("transport", option.id)}
              >
                <strong>{option.label}</strong>
                <small>{option.hint}</small>
              </button>
            ))}
          </div>

          <div className="mcp-create-grid">
            <label className="mcp-edit-field">
              <span>服务 ID *</span>
              <input
                type="text"
                required
                value={form.mcpId}
                onChange={(event) => updateField("mcpId", event.target.value)}
                placeholder="例如 github-mcp"
              />
            </label>
            <label className="mcp-edit-field">
              <span>显示名称</span>
              <input
                type="text"
                value={form.name}
                onChange={(event) => updateField("name", event.target.value)}
                placeholder="默认与服务 ID 一致"
              />
            </label>
          </div>

          <label className="mcp-edit-field">
            <span>简介</span>
            <input
              type="text"
              value={form.description}
              onChange={(event) => updateField("description", event.target.value)}
              placeholder="简短描述服务用途"
            />
          </label>

          {form.transport === "stdio" ? (
            <>
              <label className="mcp-edit-field">
                <span>启动命令 (Command) *</span>
                <input
                  type="text"
                  required
                  value={form.command}
                  onChange={(event) => updateField("command", event.target.value)}
                  placeholder="例如 npx 或 uvx"
                />
              </label>
              <label className="mcp-edit-field">
                <span>命令参数 (Args，空格或换行分隔)</span>
                <textarea
                  rows={2}
                  value={form.argsText}
                  onChange={(event) => updateField("argsText", event.target.value)}
                  placeholder="-y @modelcontextprotocol/server-memory"
                />
              </label>
            </>
          ) : (
            <label className="mcp-edit-field">
              <span>服务端点 URL *</span>
              <input
                type="url"
                required
                value={form.url}
                onChange={(event) => updateField("url", event.target.value)}
                placeholder="https://example.com/mcp"
              />
            </label>
          )}

          <label className="mcp-edit-field">
            <span>Recipe（可选）</span>
            <input
              type="text"
              value={form.recipe}
              onChange={(event) => updateField("recipe", event.target.value)}
              placeholder="例如 github、chrome-devtools"
            />
          </label>

          <KvPairEditor
            label="环境变量 (Env)"
            keyPlaceholder="变量名，如 API_KEY"
            valuePlaceholder="值或 ${env:API_KEY}"
            pairs={form.envPairs}
            onChange={(next) => updateField("envPairs", next)}
          />

          {form.transport !== "stdio" && (
            <KvPairEditor
              label="请求头 (Headers)"
              keyPlaceholder="Header 名，如 Authorization"
              valuePlaceholder="Bearer ${env:TOKEN}"
              pairs={form.headerPairs}
              onChange={(next) => updateField("headerPairs", next)}
            />
          )}

          {submitError && <p className="mcp-inline-alert is-error" role="alert">{submitError}</p>}

          <div className="dialog-actions">
            <button type="button" className="button button-quiet" disabled={submitting} onClick={onClose}>
              取消
            </button>
            <button type="submit" className="button button-primary" disabled={submitting}>
              {submitting ? "创建中…" : "创建服务"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function KvPairEditor({
  label,
  keyPlaceholder,
  valuePlaceholder,
  pairs,
  onChange,
}: {
  label: string;
  keyPlaceholder: string;
  valuePlaceholder: string;
  pairs: KvPair[];
  onChange: (next: KvPair[]) => void;
}) {
  return (
    <div className="mcp-kv-editor">
      <div className="mcp-kv-head">
        <span className="eyebrow">{label}</span>
        <button
          type="button"
          className="button button-quiet button-small"
          onClick={() => onChange([...pairs, { key: "", value: "" }])}
        >
          <Plus size={12} aria-hidden="true" />
          添加
        </button>
      </div>
      {pairs.map((pair, index) => (
        <div className="mcp-kv-row" key={index}>
          <input
            type="text"
            value={pair.key}
            placeholder={keyPlaceholder}
            onChange={(event) =>
              onChange(pairs.map((item, i) => (i === index ? { ...item, key: event.target.value } : item)))
            }
          />
          <input
            type="text"
            value={pair.value}
            placeholder={valuePlaceholder}
            onChange={(event) =>
              onChange(pairs.map((item, i) => (i === index ? { ...item, value: event.target.value } : item)))
            }
          />
          <button
            type="button"
            className="mcp-popover-close"
            aria-label={`删除第 ${index + 1} 行`}
            onClick={() => onChange(pairs.filter((_, i) => i !== index))}
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      ))}
    </div>
  );
}

// ── 行内抽屉组件 ────────────────────────────────────────────────────────────────
export function McpRowDrawer({
  row,
  promoting,
  operationKey,
  client,
  onPromote,
  onSaved,
  onClose,
}: {
  row: McpCatalogRow;
  promoting: string | null;
  operationKey: string;
  client: CoreClient;
  onPromote: (row: McpCatalogRow) => Promise<void>;
  onSaved: () => Promise<void>;
  onClose: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [confirmPromote, setConfirmPromote] = useState(false);
  const [importingFrom, setImportingFrom] = useState<string | null>(null);
  const [importResult, setImportResult] = useState<string | null>(null);
  const [testTarget, setTestTarget] = useState("");
  const canEdit = row.scope === "global";

  const handleImportNative = async (agent: string) => {
    setImportingFrom(agent);
    setImportResult(null);
    try {
      const result = await client.importNativeMcpForce(agent, row.serverId);
      setImportResult(result.status === "force-imported" ? "✓ 已从原生导入并覆盖母版" : "✓ 已同步（内容一致）");
      await onSaved();
    } catch (err) {
      setImportResult(`✗ 导入失败：${String(err)}`);
    } finally {
      setImportingFrom(null);
    }
  };

  return (
    <div className="mcp-row-drawer" role="region" aria-label={`${row.name} 详情`}>
      <div className="mcp-drawer-header">
        <div className="mcp-drawer-title-group">
          <span className={`scope-chip scope-${row.scope}`}>{row.scopeLabel}</span>
          <h3 className="mcp-drawer-title">{row.name}</h3>
          {row.description && <p className="mcp-drawer-desc">{row.description}</p>}
        </div>
        <div className="mcp-drawer-actions">
          {canEdit && !editing && (
            <button type="button" className="button button-quiet button-small" onClick={() => setEditing(true)}>
              编辑
            </button>
          )}
          <button type="button" className="button button-quiet button-small" onClick={onClose} aria-label="关闭详情">
            ✕
          </button>
        </div>
      </div>

      {editing ? (
        <McpEditForm
          row={row}
          client={client}
          onSaved={async () => {
            setEditing(false);
            await onSaved();
          }}
          onCancel={() => setEditing(false)}
        />
      ) : (
        <>
          <dl className="mcp-detail-list">
            <div><dt>MCP ID</dt><dd><code>{row.id}</code></dd></div>
            <div><dt>协议</dt><dd>{TRANSPORT_LABELS[row.transport]}</dd></div>
            <div><dt>Recipe</dt><dd>{row.recipe || "未声明 Recipe"}</dd></div>
            <div><dt>运行端点</dt><dd><code>{row.endpoint}</code></dd></div>
            <div><dt>来源</dt><dd><code>{row.sourceLabel}</code></dd></div>
          </dl>

          {row.nativeAgent && (
            <section className="mcp-detail-section">
              <p className="eyebrow">从原生导入到母版</p>
              <p className="panel-note">
                将 <strong>{agentDisplayName(row.nativeAgent)}</strong> 原生配置文件中的真实参数同步到母版，凭据按原值保存并回显。
              </p>
              <div className="mcp-detail-row" style={{ gap: "8px", flexWrap: "wrap" }}>
                {([row.nativeAgent, ...(row.nativeAgent === "antigravity" ? ["antigravity-ide"] : [])]
                  .filter(Boolean) as string[]).map((agent) => (
                  <button
                    key={agent}
                    type="button"
                    className="button button-secondary button-small"
                    disabled={importingFrom !== null}
                    onClick={() => void handleImportNative(agent)}
                  >
                    {importingFrom === agent ? "导入中…" : `从 ${agentDisplayName(agent)} 导入`}
                  </button>
                ))}
              </div>
              {importResult && (
                <p className={`panel-note ${importResult.startsWith("✓") ? "mcp-import-ok" : "mcp-import-err"}`}>
                  {importResult}
                </p>
              )}
            </section>
          )}

          <section className="mcp-detail-section">
            <p className="eyebrow">凭据</p>
            {row.credentials.length ? row.credentials.map((cred) => (
              <div className="mcp-detail-row" key={cred.key}>
                <strong>{cred.key}</strong>
                <span>{CREDENTIAL_STATUS_LABELS[cred.status] ?? "无需密钥"} · {CREDENTIAL_SOURCE_LABELS[cred.source] ?? "未配置"}</span>
                {cred.reference && <CopyableReference value={cred.reference} />}
              </div>
            )) : <p className="panel-note">该 MCP 不需要密钥。</p>}
          </section>

          <section className="mcp-detail-section">
            <p className="eyebrow">Agent 适配</p>
            {(row.recipe === "f2c-mcp" || row.serverId === "f2c-mcp") && (
              <label className="mcp-test-target">
                <span>功能测试用的 Figma 节点链接</span>
                <input
                  type="url"
                  value={testTarget}
                  onChange={(event) => setTestTarget(event.target.value)}
                  placeholder="https://www.figma.com/design/…?node-id=…"
                />
                <small>使用当前 Token 实际导出该节点的图片；链接仅用于本次测试，不写入配置。</small>
              </label>
            )}
            <div className="mcp-detail-adapters">
              {row.adapters.length ? row.adapters.map((adapter) => (
                // ⚠️ [Bug Fix] 无稳定 key 导致折叠/展开时组件重建，所有 useState 重置，验证结果丢失
                // 修复：使用 serverId:agent 作为稳定 key，保持组件实例存活
                <AgentAdapterRow
                  key={`${row.serverId}:${adapter.agent}`}
                  mcpId={row.serverId}
                  transport={row.transport}
                  testTarget={testTarget}
                  configurationVersion={JSON.stringify([row.endpoint, row.recipe, row.credentials])}
                  adapter={adapter}
                  client={client}
                  onSnapshotRefresh={onSaved}
                />
              )) : <p className="panel-note">暂未核实 Agent 适配状态。</p>}
            </div>
          </section>

          {row.canPromote && !confirmPromote && (
            <button
              className="button button-primary button-wide"
              type="button"
              disabled={promoting !== null}
              onClick={() => setConfirmPromote(true)}
            >
              转换至全局
            </button>
          )}
          {row.canPromote && confirmPromote && (
            <PromoteConfirmStep
              row={row}
              promoting={promoting === operationKey}
              onConfirm={async () => {
                setConfirmPromote(false);
                await onPromote(row);
              }}
              onCancel={() => setConfirmPromote(false)}
            />
          )}
        </>
      )}
    </div>
  );
}

// ── 编辑表单组件 ────────────────────────────────────────────────────────────────
function McpEditForm({
  row,
  client,
  onSaved,
  onCancel,
}: {
  row: McpCatalogRow;
  client: CoreClient;
  onSaved: () => Promise<void>;
  onCancel: () => void;
}) {
  const [draftName, setDraftName] = useState(row.name);
  const [draftDesc, setDraftDesc] = useState(row.description);
  const [draftRecipe, setDraftRecipe] = useState(row.recipe);
  const [draftEndpoint, setDraftEndpoint] = useState(row.endpoint);
  const [draftEnv, setDraftEnv] = useState<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const cred of row.credentials) {
      map[cred.key] = cred.reference ?? "";
    }
    return map;
  });
  const [secretVisible, setSecretVisible] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");

  const handleSave = useCallback(async () => {
    setSaving(true);
    setSaveError("");
    try {
      const isHttp = draftEndpoint.startsWith("http://") || draftEndpoint.startsWith("https://");
      await client.saveGlobalMcp({
        mcpId: row.serverId,
        name: draftName,
        description: draftDesc,
        recipe: draftRecipe,
        // 未编辑的端点是脱敏摘要，不能拿展示文本覆盖磁盘中的真实命令或完整 URL。
        url: isHttp && draftEndpoint !== row.endpoint ? draftEndpoint : "",
        command: !isHttp && draftEndpoint !== row.endpoint ? draftEndpoint : "",
        env: draftEnv,
      });
      await onSaved();
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }, [row, client, draftName, draftDesc, draftRecipe, draftEndpoint, draftEnv, onSaved]);

  return (
    <div className="mcp-edit-form">
      <label className="mcp-edit-field">
        <span>名称</span>
        <input type="text" value={draftName} onChange={(e) => setDraftName(e.target.value)} placeholder="MCP 显示名称" />
      </label>
      <label className="mcp-edit-field">
        <span>功能简介</span>
        <input type="text" value={draftDesc} onChange={(e) => setDraftDesc(e.target.value)} placeholder="一句话描述这个 MCP 的用途" />
      </label>
      <label className="mcp-edit-field">
        <span>Recipe</span>
        <input type="text" value={draftRecipe} onChange={(e) => setDraftRecipe(e.target.value)} placeholder="如 github、chrome-devtools" />
      </label>
      <label className="mcp-edit-field">
        <span>运行端点</span>
        <input type="text" value={draftEndpoint} onChange={(e) => setDraftEndpoint(e.target.value)} placeholder="命令路径或 https:// URL" />
      </label>

      {row.credentials.length > 0 && (
        <div className="mcp-edit-credentials">
          <p className="eyebrow">凭据</p>
          {row.credentials.map((cred) => {
            const val = draftEnv[cred.key] ?? "";
            const isVisible = secretVisible[cred.key] ?? false;
            return (
              <label key={cred.key} className="mcp-edit-field">
                <span>{cred.key}</span>
                <div className="mcp-secret-input-wrap">
                  <input
                    type={isVisible ? "text" : "password"}
                    value={val}
                    onChange={(e) => setDraftEnv({ ...draftEnv, [cred.key]: e.target.value })}
                    placeholder="输入真实凭据值"
                    autoComplete="off"
                  />
                  <button
                    type="button"
                    className="mcp-secret-eye"
                    aria-label={isVisible ? "隐藏密钥" : "显示密钥"}
                    onClick={() => setSecretVisible((prev) => ({ ...prev, [cred.key]: !isVisible }))}
                  >
                    {isVisible ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </label>
            );
          })}
        </div>
      )}

      {saveError && <p className="inline-alert is-error" role="alert">{saveError}</p>}

      <div className="mcp-edit-actions">
        <button type="button" className="button button-primary" disabled={saving || !draftName.trim()} onClick={() => void handleSave()}>
          {saving ? "保存中…" : "保存"}
        </button>
        <button type="button" className="button button-quiet" disabled={saving} onClick={onCancel}>
          取消
        </button>
      </div>
    </div>
  );
}

// ── 两步确认转全局 ────────────────────────────────────────────────────────────────
function PromoteConfirmStep({
  row,
  promoting,
  onConfirm,
  onCancel,
}: {
  row: McpCatalogRow;
  promoting: boolean;
  onConfirm: () => Promise<void>;
  onCancel: () => void;
}) {
  return (
    <div className="mcp-promote-confirm">
      <p className="mcp-promote-confirm-title">
        将 <strong>{row.id}</strong> 转换至全局 MCP？
        {row.scope === "project" && row.projectName && (
          <span className="mcp-promote-source"> · 来自项目 {row.projectName}</span>
        )}
      </p>
      <div className="mcp-promote-confirm-actions">
        <button type="button" className="button button-primary button-small" disabled={promoting} onClick={() => void onConfirm()}>
          {promoting ? "处理中…" : "确认转换"}
        </button>
        <button type="button" className="button button-quiet button-small" disabled={promoting} onClick={onCancel}>
          取消
        </button>
      </div>
    </div>
  );
}

// ── 单个 Agent 适配行（含适配/更新/测试） ─────────────────────────────────────────
export function AgentAdapterRow({
  mcpId,
  transport,
  testTarget,
  configurationVersion,
  adapter,
  client,
  onSnapshotRefresh,
}: {
  mcpId: string;
  transport: McpTransport;
  testTarget: string;
  configurationVersion: string;
  adapter: McpAdapter;
  client: CoreClient;
  onSnapshotRefresh: () => Promise<void>;
}) {
  const [pushing, setPushing] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const syncStateToVerifyStatus = (s: McpAdapter["syncState"]): string | null => {
    if (s === "synced") return "found";
    if (s === "mismatch") return "mismatch";
    if (s === "missing" || s === "disabled") return "missing";
    return null;
  };
  const initialVerifyStatus = syncStateToVerifyStatus(adapter.syncState);
  const [checking, setChecking] = useState(initialVerifyStatus === null);
  const [verifyStatus, setVerifyStatus] = useState<string | null>(initialVerifyStatus);
  const [pushResult, setPushResult] = useState<string | null>(null);
  const [updateResult, setUpdateResult] = useState<string | null>(null);
  const [opError, setOpError] = useState("");
  // ⚠️ [Bug Fix] 原逻辑将持久化恢复的 runtime detail protocol 写死为 "stdio"，导致 HTTP/SSE MCP 重启后协议展示错误
  // 原因：AgentAdapterRow 未接收服务真实 transport
  // 修复：根据服务 transport 映射 protocol（stdio 保持 "stdio"，http/sse 映射为 "http"）
  const initialRuntimeResult = adapter.lastRuntimeStatus
    ? {
        status: adapter.lastRuntimeStatus,
        detail: adapter.lastRuntimeStatus === "functional-passed"
          ? {
              protocol: transport === "stdio" ? "stdio" : "http",
              checkedAt: "",
              checks: [
                { stage: "connection" as const, status: "passed" as const, message: "已通过验证" },
                { stage: "tools" as const, status: "passed" as const, message: "已通过验证" },
                { stage: "function" as const, status: "passed" as const, message: "已通过验证" },
              ],
            }
          : null,
        target: testTarget,
        configurationVersion,
      }
    : null;
  const [runtimeResult, setRuntimeResult] = useState<{
    status: string;
    detail: RuntimeDetail | null;
    target: string;
    configurationVersion: string;
  } | null>(initialRuntimeResult);
  const currentRuntime = runtimeResult?.target === testTarget
    && runtimeResult.configurationVersion === configurationVersion ? runtimeResult : null;
  const runtimeOutcome = currentRuntime ? mcpTestOutcome(currentRuntime.status, currentRuntime.detail) : null;
  const [conflictsPending, setConflictsPending] = useState<CredentialConflict[] | null>(null);
  const [mismatchedFields, setMismatchedFields] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    const backgroundVerify = initialVerifyStatus !== null;
    if (!backgroundVerify) setChecking(true);
    if (!initialRuntimeResult) setRuntimeResult(null);
    void client
      .verifyMcpInAgent({ mcpId, agent: adapter.agent, runtimeCheck: false })
      .then((result) => {
        if (!cancelled) {
          setVerifyStatus(result.status);
          setMismatchedFields(result.mismatchedFields);
        }
      })
      .catch(() => {
        // An unsupported or unverified adapter is still allowed to render its status.
      })
      .finally(() => {
        if (!cancelled) setChecking(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mcpId, adapter.agent, client, configurationVersion]);

  const handlePush = useCallback(async () => {
    setPushing(true);
    setOpError("");
    setPushResult(null);
    setRuntimeResult(null);
    try {
      const existing = await client.verifyMcpInAgent({
        mcpId,
        agent: adapter.agent,
        runtimeCheck: false,
      });
      if (existing.status === "found") {
        setVerifyStatus("found");
        return;
      }
      const result = await client.pushMcpToAgent({ mcpId, agent: adapter.agent });
      setPushResult(result.status);
      const verification = await client.verifyMcpInAgent({
        mcpId,
        agent: adapter.agent,
        runtimeCheck: false,
      });
      setVerifyStatus(verification.status);
      await onSnapshotRefresh();
    } catch (err) {
      setOpError(err instanceof Error ? err.message : String(err));
    } finally {
      setPushing(false);
    }
  }, [mcpId, adapter.agent, client, onSnapshotRefresh]);

  const handleUpdate = async () => {
    setUpdating(true);
    setOpError("");
    setUpdateResult(null);
    setConflictsPending(null);
    try {
      const preCheck = await client.verifyMcpInAgent({
        mcpId,
        agent: adapter.agent,
        runtimeCheck: false,
      });
      if (preCheck.credentialConflicts.length > 0) {
        setConflictsPending(preCheck.credentialConflicts);
        setUpdating(false);
        return;
      }
      await doUpdate();
    } catch (err) {
      setOpError(err instanceof Error ? err.message : String(err));
      setUpdating(false);
    }
  };

  const confirmUpdate = async () => {
    setConflictsPending(null);
    setUpdating(true);
    setOpError("");
    try {
      await doUpdate();
    } catch (err) {
      setOpError(err instanceof Error ? err.message : String(err));
      setUpdating(false);
    }
  };

  async function doUpdate() {
    setRuntimeResult(null);
    await client.pushMcpToAgent({ mcpId, agent: adapter.agent });
    const verification = await client.verifyMcpInAgent({
      mcpId,
      agent: adapter.agent,
      runtimeCheck: true,
      testTarget,
    });
    setVerifyStatus(verification.status);
    setRuntimeResult({
      status: verification.runtimeStatus,
      detail: verification.runtimeDetail ?? null,
      target: testTarget,
      configurationVersion,
    });
    if (verification.status !== "found") {
      throw new Error(`更新后配置校验失败：${verification.status}`);
    }
    setUpdateResult("updated");
    await onSnapshotRefresh();
    setUpdating(false);
  }

  const handleVerify = useCallback(async () => {
    setVerifying(true);
    setOpError("");
    setRuntimeResult(null);
    try {
      const result = await client.verifyMcpInAgent({ mcpId, agent: adapter.agent, runtimeCheck: true, testTarget });
      setVerifyStatus(result.status);
      setMismatchedFields(result.mismatchedFields);
      setRuntimeResult({
        status: result.runtimeStatus,
        detail: result.runtimeDetail ?? null,
        target: testTarget,
        configurationVersion,
      });
    } catch (err) {
      setOpError(err instanceof Error ? err.message : String(err));
    } finally {
      setVerifying(false);
    }
  }, [mcpId, adapter.agent, client, testTarget, configurationVersion]);

  const configFileExists = verifyStatus === "found" || verifyStatus === "mismatch";
  const isFullySynced = verifyStatus === "found";

  const dot = runtimeOutcome === "passed" && isFullySynced
    ? "🟢"
    : verifyStatus === "mismatch"
    ? "⚠️"
    : currentRuntime || verifyStatus === "parse-error"
    ? "🟡"
    : "⚫";

  const verifyLabel = checking
    ? "检查适配状态…"
    : verifyStatus ? (VERIFY_STATUS_LABELS[verifyStatus] ?? null) : null;

  return (
    <div className="mcp-adapter-action-row">
      <div className="mcp-adapter-info">
        <span className="mcp-adapter-dot">{dot}</span>
        <strong>{agentDisplayName(adapter.agent)}</strong>
        {verifyLabel
          ? <span className="mcp-adapter-verify-label">{verifyLabel}</span>
          : <span className="mcp-adapter-status-label">{ADAPTER_STATUS_LABELS[adapter.status] ?? "待核实"}</span>
        }
        <span className="mcp-adapter-verify-label">
          {verifying || updating ? "测试中…" : runtimeOutcome === "passed" ? "功能调用通过"
            : runtimeOutcome === "failed" ? "测试失败" : "功能未验证"}
        </span>
      </div>
      <div className="mcp-adapter-btns">
        {!checking && !configFileExists && (
          <button
            type="button"
            className="button button-primary button-small"
            disabled={pushing || updating || verifying}
            onClick={() => void handlePush()}
          >
            {pushing ? "适配中…" : pushResult === "written" ? "✓ 已写入" : "适配"}
          </button>
        )}
        {!checking && configFileExists && !isFullySynced && (
          <button
            type="button"
            className="button button-warning button-small"
            title="母版配置已更新，点击同步到此 Agent"
            disabled={pushing || updating || verifying}
            onClick={() => void handleUpdate()}
          >
            {updating ? "同步中…" : "⚠️ 同步变更"}
          </button>
        )}
        {!checking && isFullySynced && (
          <button
            type="button"
            className="button button-quiet button-small"
            title="重新写入 canonical 配置并运行一次真实 MCP 校验"
            disabled={pushing || updating || verifying}
            onClick={() => void handleUpdate()}
          >
            {updating ? "更新中…" : updateResult === "updated" ? "✓ 已更新" : "更新"}
          </button>
        )}
        <button
          type="button"
          className="button button-quiet button-small"
          disabled={pushing || updating || verifying}
          onClick={() => void handleVerify()}
        >
          {verifying ? "测试中…" : "测试"}
        </button>
      </div>
      {opError && <p className="mcp-adapter-error">{opError}</p>}
      {verifyStatus === "mismatch" && mismatchedFields.length > 0 && (
        <div className="mcp-mismatch-reason">
          <span className="mcp-mismatch-label">母版已变更字段：</span>
          {mismatchedFields.map((field) => (
            <code key={field} className="mcp-mismatch-field">{field}</code>
          ))}
        </div>
      )}
      {conflictsPending && conflictsPending.length > 0 && (
        <div className="mcp-credential-conflict-panel">
          <p className="mcp-credential-conflict-title">
            ⚠️ 以下凭据字段在 <strong>{agentDisplayName(adapter.agent)}</strong> 中已有现存值，更新将会替换它们：
          </p>
          <table className="mcp-credential-conflict-table">
            <thead>
              <tr>
                <th>字段</th>
                <th>当前值（agent）</th>
                <th>将写入（canonical）</th>
              </tr>
            </thead>
            <tbody>
              {conflictsPending.map((c) => (
                <tr key={c.key}>
                  <td><code>{c.key}</code></td>
                  <td className="mcp-conflict-value mcp-conflict-old">{c.agentValue || <em>空</em>}</td>
                  <td className="mcp-conflict-value mcp-conflict-new">{c.canonicalValue || <em>空</em>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mcp-credential-conflict-actions">
            <button
              type="button"
              className="button button-primary button-small"
              disabled={updating}
              onClick={() => void confirmUpdate()}
            >
              {updating ? "确认中…" : "确认替换"}
            </button>
            <button
              type="button"
              className="button button-quiet button-small"
              disabled={updating}
              onClick={() => setConflictsPending(null)}
            >
              取消
            </button>
          </div>
        </div>
      )}
      {(pushResult === "written" || pushResult === "updated") && (
        <div className="mcp-adapter-push-notice" role="note">
          <span className="mcp-adapter-push-notice-icon">✅</span>
          <span>配置已成功写入 {agentDisplayName(adapter.agent)}。</span>
        </div>
      )}
      {currentRuntime?.detail && <McpRuntimeResult detail={currentRuntime.detail} />}
    </div>
  );
}

function renderTransportIcon(transport: McpTransport) {
  if (transport === "http") return <Globe size={14} />;
  if (transport === "sse") return <Radio size={14} />;
  return <Terminal size={14} />;
}

function nativeSourceStatus(source: WorkspaceSnapshot["global"]["nativeMcp"][number]): string {
  if (source.state === "parsed") return source.serverCount ? `${source.serverCount} 个已解析` : "无 MCP 定义";
  if (source.state === "unverified") return "已发现 · 待核实";
  if (source.state === "missing") return "未找到";
  if (source.state === "unavailable") return "无已核实路径";
  if (source.state === "empty") return "空文件";
  if (source.state === "invalid") return "格式无效";
  if (source.state === "oversized") return "超过扫描上限";
  return "无法安全读取";
}

function CopyableReference({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = useCallback(() => {
    void navigator.clipboard.writeText(value).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  }, [value]);
  return (
    <button
      type="button"
      className={`credential-reference${copied ? " credential-reference--copied" : ""}`}
      onClick={handleCopy}
      title="点击复制"
      aria-label={`复制凭据引用: ${value}`}
    >
      <code>{value}</code>
      <span className="credential-reference-hint">{copied ? "✓ 已复制" : "点击复制"}</span>
    </button>
  );
}

export { buildMcpCatalog };
