import type { CoreClient } from "../core/client";
import type {
  NativeHookSource,
  NativeSkillItem,
  NativeSkillSource,
  NativeWorkflowSource,
  WorkspaceSnapshot,
} from "../core/model";
import { ProvenanceChain } from "../components/ProvenanceChain";
import { McpView } from "./McpView";
import { RulesView } from "./RulesView";

type GlobalTab =
  "rules" | "mcp" | "skills" | "workflows" | "hooks" | "subagents";

type InventorySource = NativeSkillSource | NativeWorkflowSource;
type NonPresentSourceState = Exclude<NativeSkillSource["state"], "present" | "partial">;

const tabs: ReadonlyArray<{ id: GlobalTab; label: string }> = [
  { id: "rules", label: "规则" },
  { id: "mcp", label: "MCP" },
  { id: "skills", label: "Skills" },
  { id: "workflows", label: "Workflows" },
  { id: "hooks", label: "Hooks" },
  { id: "subagents", label: "Subagents" },
];

const AGENT_LABELS: Readonly<Record<string, string>> = {
  antigravity: "Antigravity",
  "antigravity-ide": "Antigravity IDE",
  "antigravity-cli": "Antigravity CLI",
  claude: "Claude",
  codex: "Codex",
  cursor: "Cursor",
  gemini: "Gemini CLI",
  shared: "通用",
};

const ITEM_STATE_LABELS: Readonly<Record<NativeSkillItem["state"], string>> = {
  present: "已发现",
  empty: "空文件",
  unsafe: "不安全路径",
  unreadable: "无法读取",
  unverified: "待核实",
};

const HOOK_SOURCE_STATE_LABELS: Readonly<Record<NativeHookSource["state"], string>> = {
  present: "已发现 · 未核对",
  unverified: "已发现 · 待核实",
  "no-hooks": "无 Hook 定义",
  invalid: "格式无效",
  oversized: "超过扫描上限",
  empty: "空文件",
  missing: "未找到",
  unavailable: "无已核实路径",
  unsafe: "不安全路径",
  unreadable: "无法读取",
};

const HOOK_SORT_PRIORITY: Readonly<Record<NativeHookSource["state"], number>> = {
  present: 0,
  unverified: 1,
  invalid: 2,
  oversized: 2,
  unsafe: 2,
  unreadable: 2,
  "no-hooks": 3,
  empty: 3,
  missing: 4,
  unavailable: 5,
};

interface ItemInventoryConfig {
  headingId: string;
  heading: string;
  panelTitle: string;
  countUnit: string;
  note: string;
  emptyReasonFallback: string;
  sortPresentFirst: boolean;
  sourceStateLabels: Readonly<Record<NonPresentSourceState, string>>;
}

const ITEM_INVENTORY_CONFIGS: Readonly<Record<"skills" | "workflows" | "subagents", ItemInventoryConfig>> = {
  skills: {
    headingId: "native-skill-title",
    heading: "本机技能目录",
    panelTitle: "Skills",
    countUnit: "个来源条目",
    note: "仅检查技能目录与 SKILL.md，不读取正文或导入文件。Antigravity、Antigravity IDE 与 CLI 分别列出；共享目录可能在多个来源中出现。",
    emptyReasonFallback: "没有可预览的技能条目",
    sortPresentFirst: true,
    sourceStateLabels: {
      missing: "未找到",
      unavailable: "无专属目录",
      empty: "空目录",
      unsafe: "无法安全读取",
      unreadable: "无法读取",
    },
  },
  workflows: {
    headingId: "native-workflow-title",
    heading: "本机 Workflow 来源",
    panelTitle: "Workflows",
    countUnit: "个文件",
    note: "只读盘点，尚未导入。Antigravity IDE 使用独立的全局 Workflow 目录；其他端没有已核实的独立目录。",
    emptyReasonFallback: "没有可预览的 Workflow 文件",
    sortPresentFirst: false,
    sourceStateLabels: {
      missing: "未找到",
      unavailable: "无独立目录",
      empty: "没有 Workflow 文件",
      unsafe: "无法读取",
      unreadable: "无法读取",
    },
  },
  subagents: {
    headingId: "native-subagent-title",
    heading: "本机 Subagent 来源",
    panelTitle: "Subagents",
    countUnit: "个来源条目",
    note: "仅盘点定义文件名与状态，不读取或展示 prompt 内容。共享目录与插件 agents/ 分别列出；Antigravity IDE 尚无已核实独立目录，插件定义不视为已启用或已导入。",
    emptyReasonFallback: "没有可预览的 Subagent 定义",
    sortPresentFirst: true,
    sourceStateLabels: {
      missing: "未找到",
      unavailable: "无已核实目录",
      empty: "没有 Subagent 文件",
      unsafe: "无法安全读取",
      unreadable: "无法读取",
    },
  },
};

export interface GlobalViewProps {
  view: GlobalTab;
  snapshot: WorkspaceSnapshot;
  client: CoreClient;
  onSnapshotRefresh: () => Promise<void>;
  onRuleDirtyChange?: (dirty: boolean) => void;
  onNavigateToProjects: () => void;
}

export function GlobalView({
  view,
  snapshot,
  client,
  onSnapshotRefresh,
  onRuleDirtyChange,
  onNavigateToProjects,
}: GlobalViewProps) {
  const tab = view;
  const count =
    tab === "rules"
      ? snapshot.global.rules.length
      : tab === "mcp"
        ? snapshot.global.mcp.length
        : snapshot.global[tab];

  return (
    <div className="view-stack">
      <section className="page-heading">
        <p className="eyebrow">Global Scope</p>
        <h1>{tabs.find((item) => item.id === tab)?.label ?? "全局配置"}</h1>
        <p className="lede">
          母版是唯一编辑源，各 Agent 文件由确定性适配器生成。
        </p>
      </section>
      <div
        className={
          tab === "rules"
            ? "content-grid rule-layout"
            : tab === "mcp"
              ? "mcp-page-full"
              : "content-grid global-grid"
        }
      >
        {tab === "mcp" ? (
          <McpView
            snapshot={snapshot}
            client={client}
            onSnapshotRefresh={onSnapshotRefresh}
          />
        ) : (
          <>
            <section className="panel panel-main">
              <div className="tab-content">
                {tab === "rules" && (
                  <RulesView
                    snapshot={snapshot}
                    client={client}
                    onSnapshotRefresh={onSnapshotRefresh}
                    onRuleDirtyChange={onRuleDirtyChange}
                    onNavigateToProjects={onNavigateToProjects}
                  />
                )}
                {(tab === "skills" || tab === "workflows" || tab === "subagents") && (
                  <NativeItemInventory
                    count={count}
                    config={ITEM_INVENTORY_CONFIGS[tab]}
                    sources={
                      tab === "skills"
                        ? snapshot.global.nativeSkills
                        : tab === "workflows"
                          ? snapshot.global.nativeWorkflows
                          : snapshot.global.nativeSubagents
                    }
                  />
                )}
                {tab === "hooks" && (
                  <NativeHookInventory
                    count={count}
                    sources={snapshot.global.nativeHooks}
                  />
                )}
                {tab !== "rules" && tab !== "skills" && tab !== "workflows" && tab !== "hooks" && tab !== "subagents" && (
                  <div className="empty-state">
                    <span className="empty-icon" aria-hidden="true">◌</span>
                    <strong>{tabs.find((item) => item.id === tab)?.label} 尚未进入当前迭代</strong>
                    <p>该配置尚未纳入当前只读盘点。</p>
                  </div>
                )}
              </div>
            </section>
            {tab !== "rules" && (
              <aside className="panel panel-side source-panel">
                <p className="eyebrow">基线来源</p>
                <h2>公共配置</h2>
                <ProvenanceChain active="global" />
                <p className="panel-note">
                  全局配置先进入每个 Agent，再叠加项目 Profile。任何不支持的能力都会在应用前显示。
                </p>
                <div className="source-file">
                  <span>Canonical source</span>
                  <code>{snapshot.global.canonicalPath}</code>
                </div>
              </aside>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function NativeItemInventory({
  count,
  config,
  sources,
}: {
  count: number;
  config: ItemInventoryConfig;
  sources: InventorySource[];
}) {
  const orderedSources = config.sortPresentFirst
    ? sources.slice().sort((left, right) =>
        Number(right.state === "present" || right.state === "partial") -
        Number(left.state === "present" || left.state === "partial"),
      )
    : sources;
  const presentItemCount = sources.reduce(
    (total, source) => total + source.items.filter((item) => item.state === "present").length,
    0,
  );

  return (
    <>
      <div className="panel-header">
        <div>
          <p className="eyebrow">母版 {count} 个</p>
          <h2>{config.panelTitle}</h2>
        </div>
      </div>
      <section className="native-skill-inventory" aria-labelledby={config.headingId}>
        <div className="section-heading">
          <div>
            <p className="eyebrow">Native Sources</p>
            <h2 id={config.headingId}>{config.heading}</h2>
          </div>
          <span className="target-count">
            {presentItemCount} {config.countUnit}
          </span>
        </div>
        <p className="native-source-note">{config.note}</p>
        {orderedSources.length === 0 ? (
          <p className="native-skill-empty">暂未检测到来源记录</p>
        ) : (
          <div className="native-skill-list">
            {orderedSources.map((source, index) => (
              <details className="native-skill-source" key={`${source.agent}:${source.path}:${index}`}>
                <summary>
                  <strong>{nativeAgentLabel(source.agent)}</strong>
                  <code title={source.path || source.reason}>{source.path || source.reason}</code>
                  <span title={source.reason}>
                    {source.state === "present" || source.state === "partial"
                      ? `${source.items.filter((item) => item.state === "present").length} 个已发现${source.state === "partial" ? " · 有异常" : ""}`
                      : config.sourceStateLabels[source.state]}
                  </span>
                </summary>
                {source.items.length > 0 ? (
                  <div className="native-skill-items">
                    {source.items.map((item, itemIndex) => (
                      <div key={`${item.path}:${itemIndex}`}>
                        <span title={item.path}>{item.name}</span>
                        <small>{ITEM_STATE_LABELS[item.state]}</small>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="native-skill-empty">{source.reason || config.emptyReasonFallback}</p>
                )}
              </details>
            ))}
          </div>
        )}
      </section>
    </>
  );
}

function NativeHookInventory({
  count,
  sources,
}: {
  count: number;
  sources: NativeHookSource[];
}) {
  const orderedSources = sources.slice().sort((left, right) =>
    HOOK_SORT_PRIORITY[left.state] - HOOK_SORT_PRIORITY[right.state],
  );
  // Antigravity 与 Antigravity IDE 共用 ~/.gemini/config/hooks.json，按物理路径去重计数。
  const discoveredCount = new Set(
    sources.filter((source) => source.state === "present" && source.path).map((source) => source.path),
  ).size;
  const unverifiedCount = new Set(
    sources.filter((source) => source.state === "unverified" && source.path).map((source) => source.path),
  ).size;

  return (
    <>
      <div className="panel-header">
        <div>
          <p className="eyebrow">母版 {count} 个</p>
          <h2>Hooks</h2>
        </div>
      </div>
      <section className="native-skill-inventory" aria-labelledby="native-hook-title">
        <div className="section-heading">
          <div>
            <p className="eyebrow">Native Sources</p>
            <h2 id="native-hook-title">本机 Hook 来源</h2>
          </div>
          <span className="target-count">
            {discoveredCount} 处已发现{unverifiedCount > 0 ? ` · ${unverifiedCount} 处待核实` : ""}
          </span>
        </div>
        <p className="native-source-note">
          仅盘点配置文件存在性与顶层 hooks 字段状态，不读取或展示命令正文与配置值。Antigravity 与 Antigravity IDE 共用同一 hooks.json，按物理路径计为 1 处；CLI settings.json 与插件 hooks.json 分别列出。发现文件不代表 Hook 已启用或生效。
        </p>
        {orderedSources.length === 0 ? (
          <p className="native-skill-empty">暂未检测到来源记录</p>
        ) : (
          <div className="native-skill-list">
            {orderedSources.map((source, index) => (
              <details className="native-skill-source" key={`${source.agent}:${source.path}:${index}`}>
                <summary>
                  <strong>{nativeAgentLabel(source.agent)}</strong>
                  <code title={source.path || source.reason}>{source.path || source.reason}</code>
                  <span title={source.reason}>{HOOK_SOURCE_STATE_LABELS[source.state]}</span>
                </summary>
                <p className="native-skill-empty">{source.reason}</p>
              </details>
            ))}
          </div>
        )}
      </section>
    </>
  );
}

function nativeAgentLabel(agent: string): string {
  return AGENT_LABELS[agent] ?? agent;
}
