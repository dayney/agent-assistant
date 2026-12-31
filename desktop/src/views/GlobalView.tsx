import type { LucideIcon } from "lucide-react";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  ChevronRight,
  CircleDashed,
  FileCode2,
  FolderOpen,
  Layers,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  Webhook,
  Workflow,
} from "lucide-react";
import { ProvenanceChain } from "../components/ProvenanceChain";
import type { CoreClient } from "../core/client";
import type {
  NativeHookSource,
  NativeSkillItem,
  NativeSkillSource,
  NativeWorkflowSource,
  WorkspaceSnapshot,
} from "../core/model";
import "../styles/views-workspace.css";
import { McpView } from "./McpView";
import { RulesView } from "./RulesView";

type GlobalTab =
  "rules" | "mcp" | "skills" | "workflows" | "hooks" | "subagents";

type InventorySource = NativeSkillSource | NativeWorkflowSource;
type NonPresentSourceState = Exclude<NativeSkillSource["state"], "present" | "partial">;
type PillTone = "green" | "amber" | "red" | "muted" | "blue";

interface TabMeta {
  id: GlobalTab;
  label: string;
  eyebrow: string;
  lede: string;
  Icon: LucideIcon;
}

const TAB_META: Readonly<Record<GlobalTab, TabMeta>> = {
  rules: {
    id: "rules",
    label: "规则",
    eyebrow: "Global Scope",
    lede: "母版是唯一编辑源，各 Agent 文件由确定性适配器生成。",
    Icon: FileCode2,
  },
  mcp: {
    id: "mcp",
    label: "MCP",
    eyebrow: "Global Scope",
    lede: "集中治理跨平台 MCP 服务与凭据引用。",
    Icon: Layers,
  },
  skills: {
    id: "skills",
    label: "Skills",
    eyebrow: "Global Scope",
    lede: "只读盘点各 Agent 技能目录，母版是唯一编辑源。",
    Icon: Sparkles,
  },
  workflows: {
    id: "workflows",
    label: "Workflows",
    eyebrow: "Global Scope",
    lede: "只读盘点各端独立 Workflow 定义文件。",
    Icon: Workflow,
  },
  hooks: {
    id: "hooks",
    label: "Hooks",
    eyebrow: "Global Scope",
    lede: "只读盘点 Hook 配置文件存在性与顶层字段状态。",
    Icon: Webhook,
  },
  subagents: {
    id: "subagents",
    label: "Subagents",
    eyebrow: "Global Scope",
    lede: "只读盘点 Subagent 定义文件名与状态。",
    Icon: Bot,
  },
};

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

const ITEM_STATE_META: Readonly<Record<NativeSkillItem["state"], { label: string; tone: PillTone; Icon: LucideIcon }>> = {
  present: { label: "已发现", tone: "green", Icon: CheckCircle2 },
  empty: { label: "空文件", tone: "muted", Icon: FileCode2 },
  unsafe: { label: "不安全路径", tone: "red", Icon: ShieldAlert },
  unreadable: { label: "无法读取", tone: "red", Icon: AlertTriangle },
  unverified: { label: "待核实", tone: "amber", Icon: AlertTriangle },
};

const SOURCE_STATE_TONES: Readonly<Record<NonPresentSourceState, PillTone>> = {
  missing: "muted",
  unavailable: "muted",
  empty: "muted",
  unsafe: "red",
  unreadable: "red",
};

const HOOK_SOURCE_STATE_META: Readonly<Record<NativeHookSource["state"], { label: string; tone: PillTone }>> = {
  present: { label: "已发现 · 未核对", tone: "green" },
  unverified: { label: "已发现 · 待核实", tone: "amber" },
  "no-hooks": { label: "无 Hook 定义", tone: "muted" },
  invalid: { label: "格式无效", tone: "red" },
  oversized: { label: "超过扫描上限", tone: "amber" },
  empty: { label: "空文件", tone: "muted" },
  missing: { label: "未找到", tone: "muted" },
  unavailable: { label: "无已核实路径", tone: "muted" },
  unsafe: { label: "不安全路径", tone: "red" },
  unreadable: { label: "无法读取", tone: "red" },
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
  Icon: LucideIcon;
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
    Icon: Sparkles,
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
    Icon: Workflow,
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
    Icon: Bot,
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
  if (view === "mcp") {
    return (
      <div className="view-stack">
        <McpView
          snapshot={snapshot}
          client={client}
          onSnapshotRefresh={onSnapshotRefresh}
        />
      </div>
    );
  }

  const meta = TAB_META[view];
  const HeaderIcon = meta.Icon;

  if (view === "rules") {
    return (
      <div className="ws-page">
        <header className="ws-page-header">
          <div className="ws-page-title-group">
            <span className="ws-page-icon" aria-hidden="true">
              <HeaderIcon size={17} strokeWidth={1.75} />
            </span>
            <div>
              <p className="ws-eyebrow">{meta.eyebrow}</p>
              <h1>{meta.label}</h1>
              <p className="ws-page-lede">{meta.lede}</p>
            </div>
          </div>
          <div className="ws-header-stats">
            <span className="ws-pill is-blue">
              母版 {snapshot.global.rules.length} 个
            </span>
          </div>
        </header>
        <RulesView
          snapshot={snapshot}
          client={client}
          onSnapshotRefresh={onSnapshotRefresh}
          onRuleDirtyChange={onRuleDirtyChange}
          onNavigateToProjects={onNavigateToProjects}
        />
      </div>
    );
  }

  const count = snapshot.global[view];
  const headerStat = buildHeaderStat(view, snapshot);

  return (
    <div className="ws-page">
      <header className="ws-page-header">
        <div className="ws-page-title-group">
          <span className="ws-page-icon" aria-hidden="true">
            <HeaderIcon size={17} strokeWidth={1.75} />
          </span>
          <div>
            <p className="ws-eyebrow">{meta.eyebrow}</p>
            <h1>{meta.label}</h1>
            <p className="ws-page-lede">{meta.lede}</p>
          </div>
        </div>
        <div className="ws-header-stats">
          <span className="ws-pill">母版 {count} 个</span>
          {headerStat}
        </div>
      </header>

      <div className="ws-inventory-layout">
        <main className="ws-inventory-main">
          {view === "skills" || view === "workflows" || view === "subagents" ? (
            <NativeItemInventory
              config={ITEM_INVENTORY_CONFIGS[view]}
              sources={
                view === "skills"
                  ? snapshot.global.nativeSkills
                  : view === "workflows"
                    ? snapshot.global.nativeWorkflows
                    : snapshot.global.nativeSubagents
              }
            />
          ) : view === "hooks" ? (
            <NativeHookInventory sources={snapshot.global.nativeHooks} />
          ) : (
            <div className="ws-card ws-empty">
              <span className="ws-empty-icon" aria-hidden="true">
                <CircleDashed size={18} strokeWidth={1.6} />
              </span>
              <strong>{meta.label} 尚未进入当前迭代</strong>
              <p>该配置尚未纳入当前只读盘点。</p>
            </div>
          )}
        </main>

        <aside className="ws-inspector" aria-label="基线来源">
          <div className="ws-inspector-head">
            <div>
              <p className="ws-eyebrow">基线来源</p>
              <h2>公共配置</h2>
            </div>
          </div>
          <ProvenanceChain active="global" />
          <p className="ws-inspector-note">
            全局配置先进入每个 Agent，再叠加项目 Profile。任何不支持的能力都会在应用前显示。
          </p>
          <div className="ws-inspector-path">
            <span className="ws-inspector-path-label">
              <FolderOpen size={13} strokeWidth={1.75} aria-hidden="true" />
              Canonical source
            </span>
            <code className="ws-path-badge">{snapshot.global.canonicalPath}</code>
          </div>
        </aside>
      </div>
    </div>
  );
}

function buildHeaderStat(
  view: "skills" | "workflows" | "hooks" | "subagents",
  snapshot: WorkspaceSnapshot,
) {
  if (view === "hooks") {
    const discovered = countUniqueHookPaths(snapshot.global.nativeHooks, "present");
    const unverified = countUniqueHookPaths(snapshot.global.nativeHooks, "unverified");
    return (
      <span className={`ws-pill ${discovered > 0 ? "is-green" : "is-muted"}`}>
        <span className="ws-pill-dot" aria-hidden="true" />
        {discovered} 处已发现{unverified > 0 ? ` · ${unverified} 处待核实` : ""}
      </span>
    );
  }
  const sources =
    view === "skills"
      ? snapshot.global.nativeSkills
      : view === "workflows"
        ? snapshot.global.nativeWorkflows
        : snapshot.global.nativeSubagents;
  const presentCount = sources.reduce(
    (total, source) => total + source.items.filter((item) => item.state === "present").length,
    0,
  );
  return (
    <span className={`ws-pill ${presentCount > 0 ? "is-green" : "is-muted"}`}>
      <span className="ws-pill-dot" aria-hidden="true" />
      {presentCount} {ITEM_INVENTORY_CONFIGS[view].countUnit}
    </span>
  );
}

function NativeItemInventory({
  config,
  sources,
}: {
  config: ItemInventoryConfig;
  sources: InventorySource[];
}) {
  const orderedSources = config.sortPresentFirst
    ? sources.slice().sort(
        (left, right) =>
          Number(right.state === "present" || right.state === "partial") -
          Number(left.state === "present" || left.state === "partial"),
      )
    : sources;
  const SourceIcon = config.Icon;

  return (
    <section className="ws-inventory-main" aria-labelledby={config.headingId}>
      <div className="ws-section-head">
        <div>
          <p className="ws-eyebrow">Native Sources</p>
          <h2 id={config.headingId}>{config.heading}</h2>
        </div>
        <span className="ws-pill is-muted">{orderedSources.length} 个来源</span>
      </div>

      <p className="ws-readonly-note">
        <ShieldCheck size={14} strokeWidth={1.75} aria-hidden="true" />
        <span>{config.note}</span>
      </p>

      {orderedSources.length === 0 ? (
        <div className="ws-card ws-empty">
          <span className="ws-empty-icon" aria-hidden="true">
            <SourceIcon size={18} strokeWidth={1.6} />
          </span>
          <strong>暂未检测到来源记录</strong>
          <p>当前本机环境中没有发现对应的目录或文件记录。</p>
        </div>
      ) : (
        <div className="ws-source-list">
          {orderedSources.map((source, index) => {
            const foundCount = source.items.filter((item) => item.state === "present").length;
            const statusText =
              source.state === "present" || source.state === "partial"
                ? `${foundCount} 个已发现${source.state === "partial" ? " · 有异常" : ""}`
                : config.sourceStateLabels[source.state];
            const statusTone: PillTone =
              source.state === "present"
                ? "green"
                : source.state === "partial"
                  ? "amber"
                  : SOURCE_STATE_TONES[source.state];

            return (
              <details
                className="ws-source-card"
                key={`${source.agent}:${source.path}:${index}`}
              >
                <summary>
                  <ChevronRight
                    size={14}
                    strokeWidth={1.75}
                    className="ws-source-chevron"
                    aria-hidden="true"
                  />
                  <span className="ws-source-agent">
                    <span className="ws-source-agent-icon" aria-hidden="true">
                      <Terminal size={13} strokeWidth={1.75} />
                    </span>
                    {nativeAgentLabel(source.agent)}
                  </span>
                  <code className="ws-path-badge" title={source.path || source.reason}>
                    {source.path || source.reason}
                  </code>
                  <span className={`ws-pill is-${statusTone}`} title={source.reason}>
                    <span className="ws-pill-dot" aria-hidden="true" />
                    {statusText}
                  </span>
                </summary>

                <div className="ws-source-body">
                  {source.items.length > 0 ? (
                    <div className="ws-source-items">
                      {source.items.map((item, itemIndex) => {
                        const itemMeta = ITEM_STATE_META[item.state];
                        const ItemIcon = itemMeta.Icon;
                        return (
                          <div className="ws-source-item-row" key={`${item.path}:${itemIndex}`}>
                            <ItemIcon size={13} strokeWidth={1.75} aria-hidden="true" />
                            <span className="ws-source-item-name" title={item.path}>
                              {item.name}
                            </span>
                            <span className={`ws-pill is-${itemMeta.tone}`}>
                              {itemMeta.label}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="ws-source-reason">
                      {source.reason || config.emptyReasonFallback}
                    </p>
                  )}
                </div>
              </details>
            );
          })}
        </div>
      )}
    </section>
  );
}

function NativeHookInventory({ sources }: { sources: NativeHookSource[] }) {
  const orderedSources = sources
    .slice()
    .sort((left, right) => HOOK_SORT_PRIORITY[left.state] - HOOK_SORT_PRIORITY[right.state]);

  return (
    <section className="ws-inventory-main" aria-labelledby="native-hook-title">
      <div className="ws-section-head">
        <div>
          <p className="ws-eyebrow">Native Sources</p>
          <h2 id="native-hook-title">本机 Hook 来源</h2>
        </div>
        <span className="ws-pill is-muted">{orderedSources.length} 个来源</span>
      </div>

      <p className="ws-readonly-note">
        <ShieldCheck size={14} strokeWidth={1.75} aria-hidden="true" />
        <span>
          仅盘点配置文件存在性与顶层 hooks 字段状态，不读取或展示命令正文与配置值。Antigravity 与 Antigravity IDE 共用同一 hooks.json，按物理路径计为 1 处；CLI settings.json 与插件 hooks.json 分别列出。发现文件不代表 Hook 已启用或生效。
        </span>
      </p>

      {orderedSources.length === 0 ? (
        <div className="ws-card ws-empty">
          <span className="ws-empty-icon" aria-hidden="true">
            <Webhook size={18} strokeWidth={1.6} />
          </span>
          <strong>暂未检测到来源记录</strong>
          <p>当前本机环境中没有发现 Hook 配置文件记录。</p>
        </div>
      ) : (
        <div className="ws-source-list">
          {orderedSources.map((source, index) => {
            const stateMeta = HOOK_SOURCE_STATE_META[source.state];
            return (
              <details
                className="ws-source-card"
                key={`${source.agent}:${source.path}:${index}`}
              >
                <summary>
                  <ChevronRight
                    size={14}
                    strokeWidth={1.75}
                    className="ws-source-chevron"
                    aria-hidden="true"
                  />
                  <span className="ws-source-agent">
                    <span className="ws-source-agent-icon" aria-hidden="true">
                      <Webhook size={13} strokeWidth={1.75} />
                    </span>
                    {nativeAgentLabel(source.agent)}
                  </span>
                  <code className="ws-path-badge" title={source.path || source.reason}>
                    {source.path || source.reason}
                  </code>
                  <span className={`ws-pill is-${stateMeta.tone}`} title={source.reason}>
                    <span className="ws-pill-dot" aria-hidden="true" />
                    {stateMeta.label}
                  </span>
                </summary>
                <div className="ws-source-body">
                  <p className="ws-source-reason">{source.reason}</p>
                </div>
              </details>
            );
          })}
        </div>
      )}
    </section>
  );
}

// Antigravity 与 Antigravity IDE 共用 ~/.gemini/config/hooks.json，按物理路径去重计数。
function countUniqueHookPaths(
  sources: NativeHookSource[],
  targetState: "present" | "unverified",
): number {
  return new Set(
    sources
      .filter((source) => source.state === targetState && source.path)
      .map((source) => source.path),
  ).size;
}

function nativeAgentLabel(agent: string): string {
  return AGENT_LABELS[agent] ?? agent;
}
