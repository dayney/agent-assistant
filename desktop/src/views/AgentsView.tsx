import { useState } from "react";
import { AlertCircle, Cpu, RefreshCw } from "lucide-react";
import type {
  AgentSummary,
  CapabilityState,
  ManagedComponent,
  WorkspaceSnapshot,
} from "../core/model";
import { StatusBadge } from "../components/StatusBadge";
import "../styles/views-core.css";

const COMPONENT_COLUMNS: ReadonlyArray<{ id: ManagedComponent; label: string }> = [
  { id: "rules", label: "规则" },
  { id: "skills", label: "Skills" },
  { id: "mcp", label: "MCP" },
  { id: "commands", label: "Commands" },
  { id: "hooks", label: "Hooks" },
  { id: "subagents", label: "Subagents" },
  { id: "workflows", label: "Workflows" },
];

const MATRIX_LEGEND_ITEMS: ReadonlyArray<{ state: CapabilityState; label: string }> = [
  { state: "full", label: "完整" },
  { state: "partial", label: "部分支持" },
  { state: "unsupported", label: "不支持" },
  { state: "unknown", label: "待核实" },
];

const PRODUCT_NAMES: Readonly<Record<string, string>> = {
  antigravity: "Antigravity",
  "antigravity-ide": "Antigravity IDE",
  "antigravity-cli": "Antigravity CLI",
  claude: "Claude",
  codex: "Codex",
  cursor: "Cursor",
  gemini: "Gemini CLI",
};

const PRIORITY_PRODUCTS = ["cursor", "antigravity", "antigravity-ide", "antigravity-cli"];

function productId(agent: string): string {
  return agent === "cursor-account" || agent === "cursor-local" ? "cursor" : agent;
}

export function AgentsView({
  snapshot,
  onRefresh,
}: {
  snapshot: WorkspaceSnapshot;
  onRefresh: () => Promise<void>;
}) {
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);

  async function refresh() {
    setRefreshing(true);
    setRefreshError(null);
    try {
      await onRefresh();
    } catch (error) {
      setRefreshError(error instanceof Error ? error.message : String(error));
    } finally {
      setRefreshing(false);
    }
  }

  const sources = [
    ...snapshot.global.nativeRules,
    ...snapshot.global.nativeMcp,
    ...snapshot.global.nativeSkills,
    ...snapshot.global.nativeWorkflows,
    ...snapshot.global.nativeHooks,
    ...snapshot.global.nativeSubagents,
  ];
  const products = [
    ...new Set(
      sources
        .map((source) => productId(source.agent))
        .filter((id) => id !== "shared"),
    ),
  ].sort((left, right) => {
    const leftPriority = PRIORITY_PRODUCTS.indexOf(left);
    const rightPriority = PRIORITY_PRODUCTS.indexOf(right);
    if (leftPriority !== -1 || rightPriority !== -1) {
      return (
        (leftPriority === -1 ? PRIORITY_PRODUCTS.length : leftPriority) -
        (rightPriority === -1 ? PRIORITY_PRODUCTS.length : rightPriority)
      );
    }
    return left.localeCompare(right);
  });

  const matrixColumnCount = COMPONENT_COLUMNS.length + 3;

  return (
    <div className="cv-stack">
      <header className="cv-page-head">
        <div className="cv-page-head-copy">
          <p className="cv-eyebrow">Agent Adapters</p>
          <h1 className="cv-title">Agent</h1>
          <p className="cv-lede">
            查看已配置适配器的能力，并核对本机产品配置来源。
          </p>
        </div>
      </header>

      <section className="cv-section-block" aria-labelledby="native-products-title">
        <div className="cv-section-head">
          <h2 className="cv-section-title" id="native-products-title">
            本机产品来源
          </h2>
          <p className="cv-section-note">
            配置来源不代表已安装或已同步；共享文件在各产品下分别标注。
          </p>
        </div>
        {products.length === 0 ? (
          <div className="cv-card">
            <div className="cv-empty-state">
              <span className="cv-empty-icon" aria-hidden="true">
                <Cpu size={17} strokeWidth={1.7} />
              </span>
              <strong>未检测到本机产品配置来源</strong>
              <p>点击下方「重新检测」扫描本机 Agent 配置目录。</p>
            </div>
          </div>
        ) : (
          <div className="cv-source-grid">
            {products.map((id) => {
              const productSources = sources.filter(
                (source) => productId(source.agent) === id,
              );
              const found = new Set(
                productSources
                  .filter(
                    (source) =>
                      source.path &&
                      ("items" in source
                        ? source.items.some((item) => item.state === "present")
                        : "serverCount" in source
                          ? source.state === "parsed" && source.serverCount > 0
                          : source.state === "present"),
                  )
                  .map((source) => source.path),
              ).size;
              const pending = new Set(
                productSources
                  .filter((source) => source.state === "unverified" && source.path)
                  .map((source) => source.path),
              ).size;
              const dotClass = found > 0 ? "is-full" : pending > 0 ? "is-partial" : "is-unknown";
              const countClass = found > 0 ? "is-found" : pending > 0 ? "is-pending" : "";
              const status =
                [
                  found ? `发现 ${found} 处配置来源` : "",
                  pending ? `${pending} 处待核实` : "",
                ]
                  .filter(Boolean)
                  .join(" · ") || "未发现已核实配置";

              return (
                <article className="cv-source-card" key={id}>
                  <div className="cv-source-card-top">
                    <div className="cv-source-name-wrap">
                      <span className={`cv-dot ${dotClass}`} aria-hidden="true" />
                      <strong>{PRODUCT_NAMES[id] ?? id}</strong>
                    </div>
                    <span className={`cv-source-count ${countClass}`}>
                      {found > 0 ? `${found} 处` : pending > 0 ? `待核 ${pending}` : "0"}
                    </span>
                  </div>
                  <span className="cv-source-meta">{status}</span>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="cv-card" aria-labelledby="capability-matrix-title">
        <div className="cv-card-head">
          <div className="cv-card-head-main">
            <span className="cv-title-icon is-blue" aria-hidden="true">
              <Cpu size={14} strokeWidth={1.8} />
            </span>
            <div className="cv-card-head-copy">
              <h2 className="cv-card-title" id="capability-matrix-title">
                能力矩阵
              </h2>
              <p className="cv-card-subtitle">已配置适配器与组件支持等级</p>
            </div>
            <span className="cv-count-pill">{snapshot.agents.length}</span>
          </div>
          <button
            className="button button-quiet cv-btn-compact"
            type="button"
            onClick={() => void refresh()}
            disabled={refreshing}
          >
            <RefreshCw
              size={14}
              strokeWidth={1.8}
              className={refreshing ? "cv-spin" : undefined}
              aria-hidden="true"
            />
            {refreshing ? "正在检测…" : "重新检测"}
          </button>
        </div>

        {refreshError && (
          <p className="cv-inline-alert is-error" role="alert">
            <AlertCircle size={14} strokeWidth={1.8} aria-hidden="true" />
            重新检测失败：{refreshError}
          </p>
        )}

        <div className="cv-table-scroll">
          <table className="cv-matrix-table" aria-label="Agent 能力矩阵">
            <thead>
              <tr>
                <th className="cv-col-agent" scope="col">
                  Agent
                </th>
                <th scope="col">状态</th>
                {COMPONENT_COLUMNS.map((component) => (
                  <th key={component.id} scope="col">
                    {component.label}
                  </th>
                ))}
                <th className="cv-col-time" scope="col">
                  最近应用
                </th>
              </tr>
            </thead>
            <tbody>
              {snapshot.agents.length === 0 ? (
                <tr>
                  <td colSpan={matrixColumnCount}>
                    <div className="cv-empty-state">
                      <span className="cv-empty-icon" aria-hidden="true">
                        <Cpu size={17} strokeWidth={1.7} />
                      </span>
                      <strong>暂无已配置适配器</strong>
                      <p>上方展示的是本机已核对的产品配置来源。</p>
                    </div>
                  </td>
                </tr>
              ) : (
                snapshot.agents.map((agent) => (
                  <AgentRow agent={agent} key={agent.id} />
                ))
              )}
            </tbody>
          </table>
        </div>

        <footer className="cv-matrix-footer">
          <div className="cv-legend-list" aria-label="能力状态图例">
            {MATRIX_LEGEND_ITEMS.map((item) => (
              <span className="cv-legend-item" key={item.state}>
                <span className={`cv-dot is-${item.state}`} aria-hidden="true" />
                <span>{item.label}</span>
              </span>
            ))}
          </div>
          <span className="cv-footer-meta">
            共 {snapshot.agents.length} 个适配器 · {COMPONENT_COLUMNS.length} 项托管能力
          </span>
        </footer>
      </section>
    </div>
  );
}

function AgentRow({ agent }: { agent: AgentSummary }) {
  return (
    <tr>
      <td className="cv-col-agent">
        <div className="cv-table-agent">
          <span className="cv-avatar" aria-hidden="true">
            {agent.name.slice(0, 1)}
          </span>
          <div>
            <strong>{agent.name}</strong>
            <small>
              {agent.vendor} · {agent.version}
            </small>
          </div>
        </div>
      </td>
      <td>
        <StatusBadge value={agent.syncState} />
      </td>
      {COMPONENT_COLUMNS.map((component) => (
        <td key={component.id}>
          <StatusBadge value={agent.capabilities.components[component.id]} />
        </td>
      ))}
      <td className="cv-col-time">{agent.lastApplied}</td>
    </tr>
  );
}
