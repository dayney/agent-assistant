import {
  AlertCircle,
  ArrowUpRight,
  CheckCircle2,
  ChevronRight,
  FileText,
  FolderKanban,
  FolderOpen,
  FolderPlus,
  Plus,
  Save,
  Server,
  Sparkles,
} from "lucide-react";
import { useState } from "react";
import { ProvenanceChain } from "../components/ProvenanceChain";
import { StatusBadge } from "../components/StatusBadge";
import type { CoreClient } from "../core/client";
import type { ProjectSummary, WorkspaceSnapshot } from "../core/model";
import { useProjectImport } from "../hooks/useProjectImport";
import "../styles/views-workspace.css";

interface ProjectsViewProps {
  snapshot: WorkspaceSnapshot;
  client: CoreClient;
  onSnapshotRefresh: () => Promise<void>;
}

const MCP_CREDENTIAL_LABELS: Readonly<Record<string, string>> = {
  configured: "凭据已引用",
  "not-required": "无需 Token",
};

export function ProjectsView({
  snapshot,
  client,
  onSnapshotRefresh,
}: ProjectsViewProps) {
  const [selectedId, setSelectedId] = useState(snapshot.projects[0]?.id ?? "");
  const [promotingId, setPromotingId] = useState<string | null>(null);
  const [mcpMessage, setMcpMessage] = useState("");
  const [mcpError, setMcpError] = useState("");
  const selected = snapshot.projects.find((item) => item.id === selectedId);

  async function promoteProjectMcp(mcpId: string) {
    if (!selected) return;
    setPromotingId(mcpId);
    setMcpMessage("");
    setMcpError("");
    try {
      const result = await client.promoteProjectMcp(selected.path, mcpId);
      setMcpMessage(
        result.status === "already-global"
          ? `${mcpId} 已经在全局 MCP 中。`
          : `${mcpId} 已提升为全局 MCP。`,
      );
      await onSnapshotRefresh();
    } catch (cause) {
      setMcpError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPromotingId(null);
    }
  }

  const {
    projectPath,
    setProjectPath,
    imported,
    proposal,
    proposalBody,
    setProposalBody,
    selectedAgents,
    toggleAgent,
    detectedAgents,
    busy,
    message,
    error,
    handleImport,
    handleAnalyze,
    handleSaveProposal,
  } = useProjectImport(client, snapshot, onSnapshotRefresh);

  return (
    <div className="ws-page">
      <header className="ws-page-header">
        <div className="ws-page-title-group">
          <span className="ws-page-icon" aria-hidden="true">
            <FolderKanban size={17} strokeWidth={1.75} />
          </span>
          <div>
            <p className="ws-eyebrow">Project Profiles</p>
            <h1>项目</h1>
            <p className="ws-page-lede">
              手动导入项目，审查原生 Rule，再建立项目母版。
            </p>
          </div>
        </div>
        <div className="ws-header-stats">
          <span className="ws-pill is-blue">
            已纳管 {snapshot.projects.length} 个
          </span>
        </div>
      </header>

      <section className="ws-import-bar" aria-label="导入本机项目">
        <div className="ws-import-form">
          <div className="ws-input-wrap">
            <FolderPlus size={15} strokeWidth={1.75} aria-hidden="true" />
            <input
              aria-label="本机项目路径"
              value={projectPath}
              onChange={(event) => setProjectPath(event.target.value)}
              placeholder="/Users/name/git/work/project"
              disabled={busy}
            />
          </div>
          <button
            className="button button-primary"
            type="button"
            onClick={handleImport}
            disabled={busy || !projectPath.trim()}
          >
            <Plus size={14} strokeWidth={1.75} aria-hidden="true" />
            导入项目
          </button>
        </div>

        {error && (
          <div className="ws-alert is-error" role="alert">
            <AlertCircle size={15} strokeWidth={1.75} aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}
        {message && (
          <div className="ws-alert is-success" role="status">
            <CheckCircle2 size={15} strokeWidth={1.75} aria-hidden="true" />
            <span>{message}</span>
          </div>
        )}

        {imported && (
          <div className="ws-import-analysis">
            <div className="ws-evidence-col">
              <div className="ws-section-head">
                <div>
                  <p className="ws-eyebrow">Native Evidence</p>
                  <h2>原生 Rule 来源</h2>
                </div>
                <span className="ws-pill is-muted">{imported.sources.length}</span>
              </div>
              {imported.sources.length > 0 ? (
                <div className="ws-evidence-list">
                  {imported.sources.map((source) => (
                    <div className="ws-evidence-row" key={source.path}>
                      <FileText size={13} strokeWidth={1.75} aria-hidden="true" />
                      <code className="ws-path-badge" title={source.path}>
                        {source.path}
                      </code>
                      <span className="ws-pill is-blue">
                        {source.agents.join("、")}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="ws-inspector-note">
                  未发现已知 Agent 的项目 Rule 文件。
                </p>
              )}
            </div>

            <div className="ws-proposal-col">
              <div className="ws-section-head">
                <div>
                  <p className="ws-eyebrow">Reviewed Proposal</p>
                  <h2>项目母版候选</h2>
                </div>
                {imported.sources.length > 0 && (
                  <button
                    className="button button-secondary button-small"
                    type="button"
                    onClick={handleAnalyze}
                    disabled={busy}
                  >
                    <Sparkles size={13} strokeWidth={1.75} aria-hidden="true" />
                    {imported.needsAnalysis
                      ? "使用本机 Codex 分析"
                      : "生成一致候选"}
                  </button>
                )}
              </div>
              {proposal ? (
                <>
                  <textarea
                    className="ws-proposal-textarea"
                    value={proposalBody}
                    onChange={(event) => setProposalBody(event.target.value)}
                    spellCheck={false}
                    aria-label="项目母版候选"
                  />
                  <div className="ws-proposal-meta">
                    <span>分析器：{proposal.analyzer}</span>
                    {proposal.notes.map((note) => (
                      <p key={note}>{note}</p>
                    ))}
                  </div>
                  <div className="ws-agent-chips">
                    {detectedAgents.map((agent) => {
                      const checked = selectedAgents.includes(agent);
                      return (
                        <label
                          className={
                            checked ? "ws-agent-chip is-checked" : "ws-agent-chip"
                          }
                          key={agent}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(event) =>
                              toggleAgent(agent, event.target.checked)
                            }
                          />
                          <span>{agent}</span>
                        </label>
                      );
                    })}
                  </div>
                  <div className="ws-editor-foot-actions">
                    <button
                      className="button button-primary"
                      type="button"
                      onClick={handleSaveProposal}
                      disabled={busy}
                    >
                      <Save size={14} strokeWidth={1.75} aria-hidden="true" />
                      保存为项目母版
                    </button>
                  </div>
                </>
              ) : (
                <div className="ws-proposal-empty">
                  <strong>尚未生成候选</strong>
                  <p>分析不会写入项目；保存前可以完整修改候选内容。</p>
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      <div className="ws-master-detail">
        <aside className="ws-project-sidebar" aria-label="已纳管项目列表">
          <div className="ws-project-sidebar-head">
            <div>
              <p className="ws-eyebrow">已纳管</p>
              <h2>{snapshot.projects.length} 个项目</h2>
            </div>
          </div>

          {snapshot.projects.length === 0 ? (
            <div className="ws-empty">
              <span className="ws-empty-icon" aria-hidden="true">
                <FolderOpen size={17} strokeWidth={1.6} />
              </span>
              <strong>暂无纳管项目</strong>
              <p>在上方输入本机绝对路径以导入首个项目。</p>
            </div>
          ) : (
            <div className="ws-project-list">
              {snapshot.projects.map((item) => (
                <ProjectRow
                  key={item.path}
                  project={item}
                  active={item.id === selected?.id}
                  onClick={() => setSelectedId(item.id)}
                />
              ))}
            </div>
          )}
        </aside>

        {selected ? (
          <main className="ws-detail-panel" aria-label="项目详情">
            <div className="ws-detail-head">
              <div className="ws-detail-identity">
                <span className="ws-project-glyph" aria-hidden="true">
                  {selected.name.slice(0, 1)}
                </span>
                <div>
                  <p className="ws-eyebrow">当前项目</p>
                  <h2>{selected.name}</h2>
                  <code className="ws-path-badge" title={selected.path}>
                    {selected.path}
                  </code>
                </div>
              </div>
              <div className="ws-detail-meta-right">
                <StatusBadge value={selected.syncState} />
                <span className="ws-inspector-note">
                  更新于 {selected.updatedAt}
                </span>
              </div>
            </div>

            <DetailSection label="Profile">
              <span className="ws-detail-value">{selected.profile}</span>
            </DetailSection>

            <DetailSection label="技术栈">
              {selected.stack.length === 0 ? (
                <p className="ws-inspector-note">暂未识别技术栈标签。</p>
              ) : (
                <div className="ws-tag-list">
                  {selected.stack.map((item) => (
                    <span className="ws-tag" key={item}>
                      {item}
                    </span>
                  ))}
                </div>
              )}
            </DetailSection>

            <DetailSection label="绑定 Agent">
              {selected.agents.length === 0 ? (
                <p className="ws-inspector-note">尚未绑定目标 Agent。</p>
              ) : (
                <div className="ws-tag-list">
                  {selected.agents.map((agent) => (
                    <span className="ws-pill is-blue" key={agent}>
                      {agent}
                    </span>
                  ))}
                </div>
              )}
            </DetailSection>

            <DetailSection label="项目 MCP">
              {selected.mcp.length === 0 ? (
                <p className="ws-inspector-note">当前项目没有 MCP 候选。</p>
              ) : (
                <div className="ws-project-mcp-list">
                  {selected.mcp.map((mcp) => (
                    <div className="ws-project-mcp-row" key={mcp.id}>
                      <div className="ws-project-mcp-info">
                        <Server size={14} strokeWidth={1.75} aria-hidden="true" />
                        <div>
                          <strong>{mcp.name}</strong>
                          <small>
                            {mcp.recipe ? `Recipe：${mcp.recipe}` : "未声明 Recipe"}
                            {" · "}
                            {MCP_CREDENTIAL_LABELS[mcp.credentialState] ?? "凭据需处理"}
                          </small>
                        </div>
                      </div>
                      <button
                        className="button button-secondary button-small"
                        type="button"
                        onClick={() => void promoteProjectMcp(mcp.id)}
                        disabled={promotingId !== null}
                      >
                        <ArrowUpRight size={13} strokeWidth={1.75} aria-hidden="true" />
                        {promotingId === mcp.id ? "处理中" : "转为全局"}
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {mcpError && (
                <div className="ws-alert is-error" role="alert">
                  <AlertCircle size={14} strokeWidth={1.75} aria-hidden="true" />
                  <span>{mcpError}</span>
                </div>
              )}
              {mcpMessage && (
                <div className="ws-alert is-success" role="status">
                  <CheckCircle2 size={14} strokeWidth={1.75} aria-hidden="true" />
                  <span>{mcpMessage}</span>
                </div>
              )}
              <p className="ws-inspector-note">
                项目 MCP 只在本项目生效；提升后才进入全局 canonical，并由各 Agent 适配器统一生成。
              </p>
            </DetailSection>

            <DetailSection label="生效路径">
              <ProvenanceChain />
            </DetailSection>
          </main>
        ) : (
          <main className="ws-detail-panel ws-empty">
            <span className="ws-empty-icon" aria-hidden="true">
              <FolderKanban size={18} strokeWidth={1.6} />
            </span>
            <strong>未选中项目</strong>
            <p>从左侧选择已纳管项目，或在上方导入本机项目查看详情。</p>
          </main>
        )}
      </div>
    </div>
  );
}

function DetailSection({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <section className="ws-detail-section">
      <span className="ws-detail-label">{label}</span>
      {children}
    </section>
  );
}

function ProjectRow({
  project,
  active,
  onClick,
}: {
  project: ProjectSummary;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      className={active ? "ws-project-row is-active" : "ws-project-row"}
      type="button"
      onClick={onClick}
    >
      <span className="ws-project-glyph" aria-hidden="true">
        {project.name.slice(0, 1)}
      </span>
      <span className="ws-project-row-copy">
        <strong>{project.name}</strong>
        <small>{project.path}</small>
      </span>
      <StatusBadge value={project.syncState} />
      <ChevronRight
        size={14}
        strokeWidth={1.75}
        className="ws-project-row-chevron"
        aria-hidden="true"
      />
    </button>
  );
}
