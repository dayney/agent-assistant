import type { LucideIcon } from "lucide-react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  Cpu,
  Eye,
  FileText,
  FolderKanban,
  GitBranch,
  Layers,
  Server,
  Sparkles,
} from "lucide-react";
import type { ApplyPreview, WorkspaceSnapshot } from "../core/model";
import { ProvenanceChain } from "../components/ProvenanceChain";
import { StatusBadge } from "../components/StatusBadge";
import "../styles/views-core.css";

interface OverviewViewProps {
  snapshot: WorkspaceSnapshot;
  preview: ApplyPreview | null;
  onPreview: () => void;
}

interface MetricDefinition {
  id: keyof WorkspaceSnapshot["metrics"];
  label: string;
  detail: string;
  tone: "blue" | "green" | "purple" | "amber";
  icon: LucideIcon;
}

const OVERVIEW_METRIC_DEFS: ReadonlyArray<MetricDefinition> = [
  { id: "agents", label: "已接入 Agent", detail: "全部可检测", tone: "blue", icon: Cpu },
  { id: "projects", label: "项目 Profile", detail: "均已纳入治理", tone: "green", icon: FolderKanban },
  { id: "components", label: "托管组件", detail: "跨所有作用域", tone: "purple", icon: Layers },
  { id: "attention", label: "待处理", detail: "能力差异或漂移", tone: "amber", icon: AlertCircle },
];

interface SourceStatDefinition {
  id: string;
  label: string;
  icon: LucideIcon;
  formatValue: (snapshot: WorkspaceSnapshot) => string;
}

const GLOBAL_STAT_DEFS: ReadonlyArray<SourceStatDefinition> = [
  {
    id: "rules",
    label: "全局规则",
    icon: FileText,
    formatValue: (snapshot) => `${snapshot.global.rules.length} 条`,
  },
  {
    id: "mcp",
    label: "共享 MCP",
    icon: Server,
    formatValue: (snapshot) => `${snapshot.global.mcp.length} 个`,
  },
  {
    id: "skills",
    label: "全局技能",
    icon: Sparkles,
    formatValue: (snapshot) => `${snapshot.global.skills} 项`,
  },
];

interface PreviewStatDefinition {
  id: "partial" | "unsupported";
  label: string;
  dotClass: string;
}

const PREVIEW_STAT_DEFS: ReadonlyArray<PreviewStatDefinition> = [
  { id: "partial", label: "部分支持", dotClass: "is-partial" },
  { id: "unsupported", label: "不支持", dotClass: "is-unsupported" },
];

export function OverviewView({
  snapshot,
  preview,
  onPreview,
}: OverviewViewProps) {
  const attentionAgents = snapshot.agents.filter(
    (agent) => agent.health !== "good",
  );

  return (
    <div className="cv-stack">
      <header className="cv-page-head">
        <div className="cv-page-head-copy">
          <p className="cv-eyebrow">工作区状态</p>
          <h1 className="cv-title">治理工作台</h1>
          <p className="cv-lede">
            从一个来源管理全局规则、Agent 适配和项目 Profile。
          </p>
        </div>
        <div className="cv-head-actions">
          <button
            className="button button-primary cv-btn-compact"
            type="button"
            onClick={onPreview}
          >
            <ArrowUpRight size={14} strokeWidth={1.8} aria-hidden="true" />
            预览应用
          </button>
        </div>
      </header>

      <div className="cv-kpi-grid" aria-label="工作区指标">
        {OVERVIEW_METRIC_DEFS.map((metric) => {
          const Icon = metric.icon;
          return (
            <div className={`cv-kpi-card is-${metric.tone}`} key={metric.id}>
              <div className="cv-kpi-top">
                <span className="cv-kpi-label">{metric.label}</span>
                <span className="cv-kpi-icon" aria-hidden="true">
                  <Icon size={14} strokeWidth={1.8} aria-hidden="true" />
                </span>
              </div>
              <strong className="cv-kpi-value">{snapshot.metrics[metric.id]}</strong>
              <span className="cv-kpi-detail">{metric.detail}</span>
            </div>
          );
        })}
      </div>

      <div className="cv-overview-grid">
        <section className="cv-card" aria-labelledby="overview-health-title">
          <div className="cv-card-head">
            <div className="cv-card-head-main">
              <span className="cv-title-icon is-blue" aria-hidden="true">
                <Cpu size={14} strokeWidth={1.8} />
              </span>
              <div className="cv-card-head-copy">
                <h2 className="cv-card-title" id="overview-health-title">
                  Agent 健康度
                </h2>
                <p className="cv-card-subtitle">运行状态与最近同步情况</p>
              </div>
              <span className="cv-count-pill">{snapshot.agents.length}</span>
            </div>
            <button
              className="cv-btn-link"
              type="button"
              onClick={onPreview}
            >
              查看应用预览
              <ArrowRight size={13} strokeWidth={1.8} aria-hidden="true" />
            </button>
          </div>
          {snapshot.agents.length === 0 ? (
            <div className="cv-empty-state">
              <span className="cv-empty-icon" aria-hidden="true">
                <Cpu size={17} strokeWidth={1.7} />
              </span>
              <strong>暂无已接入 Agent</strong>
              <p>前往 Agent 页核对本机配置来源或重新检测适配器。</p>
            </div>
          ) : (
            <div className="cv-health-list">
              {snapshot.agents.map((agent) => (
                <div className="cv-health-row" key={agent.id}>
                  <span className="cv-avatar" aria-hidden="true">
                    {agent.name.slice(0, 1)}
                  </span>
                  <div className="cv-health-copy">
                    <strong>{agent.name}</strong>
                    <span>
                      {agent.vendor} · {agent.lastApplied}
                    </span>
                  </div>
                  <StatusBadge value={agent.health} />
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="cv-card" aria-labelledby="overview-provenance-title">
          <div className="cv-card-head">
            <div className="cv-card-head-main">
              <span className="cv-title-icon is-purple" aria-hidden="true">
                <GitBranch size={14} strokeWidth={1.8} />
              </span>
              <div className="cv-card-head-copy">
                <h2 className="cv-card-title" id="overview-provenance-title">
                  一条可追溯的链
                </h2>
                <p className="cv-card-subtitle">配置来源与母版统计</p>
              </div>
            </div>
          </div>
          <div className="cv-side-body">
            <div className="cv-chain-box">
              <ProvenanceChain />
            </div>
            <p className="cv-side-note">
              每次应用都会显示配置来自哪里，以及哪些内容因 Agent 能力被降级。
            </p>
            <div className="cv-grouped-list" aria-label="全局配置摘要">
              {GLOBAL_STAT_DEFS.map((stat) => {
                const Icon = stat.icon;
                return (
                  <div className="cv-grouped-row" key={stat.id}>
                    <span className="cv-grouped-key">
                      <Icon size={13} strokeWidth={1.75} aria-hidden="true" />
                      {stat.label}
                    </span>
                    <strong className="cv-grouped-value">{stat.formatValue(snapshot)}</strong>
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      </div>

      {attentionAgents.length > 0 && (
        <section className="cv-alert-row" aria-live="polite">
          <span className="cv-alert-icon" aria-hidden="true">
            <AlertTriangle size={15} strokeWidth={1.8} />
          </span>
          <div className="cv-alert-copy">
            <strong>{attentionAgents.length} 个 Agent 需要处理</strong>
            <p>请查看能力矩阵，确认不支持的组件是否要跳过或单独配置。</p>
          </div>
          <button
            className="button button-quiet cv-btn-compact"
            type="button"
            onClick={onPreview}
          >
            检查差异
            <ArrowRight size={13} strokeWidth={1.8} aria-hidden="true" />
          </button>
        </section>
      )}

      {preview && (
        <section className="cv-card" aria-live="polite" aria-labelledby="overview-preview-title">
          <div className="cv-card-head">
            <div className="cv-card-head-main">
              <span className="cv-title-icon is-blue" aria-hidden="true">
                <Eye size={14} strokeWidth={1.8} />
              </span>
              <div className="cv-card-head-copy">
                <h2 className="cv-card-title" id="overview-preview-title">
                  本次将检查约 {preview.files} 个托管项
                </h2>
                <p className="cv-card-subtitle">应用前检查结果</p>
              </div>
            </div>
            <span className="cv-preview-pill">
              <Eye size={12} strokeWidth={1.8} aria-hidden="true" />
              预览模式
            </span>
          </div>
          <div className="cv-preview-metrics">
            {PREVIEW_STAT_DEFS.map((stat) => (
              <span className="cv-preview-chip" key={stat.id}>
                <span className={`cv-dot ${stat.dotClass}`} aria-hidden="true" />
                <span>{stat.label}</span>
                <strong>{preview[stat.id]}</strong>
              </span>
            ))}
          </div>
          <ul className="cv-preview-list">
            {preview.warnings.length === 0 ? (
              <li className="cv-preview-item is-ok">
                <CheckCircle2
                  className="cv-preview-item-icon"
                  size={14}
                  strokeWidth={1.8}
                  aria-hidden="true"
                />
                <span>当前预览未发现额外告警。</span>
              </li>
            ) : (
              preview.warnings.map((warning) => (
                <li className="cv-preview-item" key={warning}>
                  <AlertTriangle
                    className="cv-preview-item-icon"
                    size={14}
                    strokeWidth={1.8}
                    aria-hidden="true"
                  />
                  <span>{warning}</span>
                </li>
              ))
            )}
          </ul>
        </section>
      )}
    </div>
  );
}
