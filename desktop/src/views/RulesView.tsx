import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  ChevronRight,
  Eye,
  FileCode2,
  FileText,
  FolderKanban,
  Globe,
  PanelRight,
  RefreshCw,
  Save,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RuleConflictSheet } from "../components/RuleConflictSheet";
import type {
  NativeRuleSource,
  RuleRequest,
  RuleScope,
  RuleTarget,
  RuleWorkspace,
} from "../core/model";
import {
  blockedRuleTargets,
  createRulePreviewKey,
  deriveRuleCommandState,
  toggleAgentSelection,
} from "../core/rule-state";
import "../styles/views-workspace.css";
import type { GlobalViewProps } from "./GlobalView";

type PendingScopeChange = { scope: RuleScope; projectPath: string };
type PendingTransition =
  | { kind: "scope"; next: PendingScopeChange }
  | { kind: "projects" };
type PillTone = "green" | "amber" | "red" | "muted" | "blue";

const NATIVE_RULE_LABELS: Readonly<Record<string, string>> = {
  antigravity: "Antigravity",
  "antigravity-ide": "Antigravity IDE",
  "antigravity-cli": "Antigravity CLI",
  "cursor-account": "Cursor 账户规则",
  "cursor-local": "Cursor 本机规则",
  gemini: "Gemini CLI",
};

const NATIVE_RULE_STATE_META: Readonly<Record<NativeRuleSource["state"], { label: string; tone: PillTone }>> = {
  present: { label: "已发现 · 未导入", tone: "blue" },
  missing: { label: "未找到", tone: "muted" },
  directory: { label: "目录已发现", tone: "blue" },
  unavailable: { label: "本机不可读取", tone: "muted" },
  empty: { label: "空文件", tone: "muted" },
  unsafe: { label: "无法安全读取", tone: "red" },
  unreadable: { label: "无法读取", tone: "red" },
};

const TARGET_STATUS_META: Readonly<Record<string, { label: string; tone: PillTone }>> = {
  clean: { label: "已同步", tone: "green" },
  pending: { label: "待更新", tone: "blue" },
  new: { label: "新建", tone: "blue" },
  converged: { label: "已收敛", tone: "green" },
  drift: { label: "原生修改", tone: "amber" },
  conflict: { label: "双向冲突", tone: "red" },
  "foreign-collision": { label: "未托管文件", tone: "amber" },
  "native-only": { label: "仅原生存在", tone: "amber" },
  unsupported: { label: "不支持", tone: "muted" },
  empty: { label: "无母版", tone: "muted" },
};

export function RulesView({
  snapshot,
  client,
  onSnapshotRefresh,
  onRuleDirtyChange,
  onNavigateToProjects,
}: Omit<GlobalViewProps, "view">) {
  const [scope, setScope] = useState<RuleScope>("global");
  const [projectPath, setProjectPath] = useState(
    snapshot.projects[0]?.path ?? "",
  );
  const [workspace, setWorkspace] = useState<RuleWorkspace | null>(null);
  const [body, setBody] = useState("");
  const [selectedAgents, setSelectedAgents] = useState<string[]>([]);
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const [conflict, setConflict] = useState<RuleTarget | null>(null);
  const [backupConfirmation, setBackupConfirmation] = useState(false);
  const [pendingTransition, setPendingTransition] =
    useState<PendingTransition | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [inspectorVisible, setInspectorVisible] = useState(true);
  const [nativeExpanded, setNativeExpanded] = useState(false);
  const [nativePreview, setNativePreview] = useState<{
    agent: string;
    body: string;
  } | null>(null);

  const scopeDialogRef = useRef<HTMLDialogElement>(null);
  const previewDialogRef = useRef<HTMLDialogElement>(null);
  const scopeInvokerRef = useRef<HTMLElement | null>(null);
  const conflictInvokerRef = useRef<HTMLButtonElement | null>(null);
  const commandHandlersRef = useRef<Record<string, () => void>>({});

  const request = useMemo<RuleRequest>(
    () => ({
      scope,
      projectPath: scope === "project" ? projectPath : undefined,
    }),
    [scope, projectPath],
  );
  const commandState = deriveRuleCommandState({
    scope,
    projectPath: scope === "project" ? projectPath : undefined,
    body,
    savedBody: workspace?.document.body ?? "",
    selectedAgents,
    previewKey,
    targets: workspace?.targets ?? [],
    busy,
  });
  const blockedTargets = blockedRuleTargets(workspace?.targets ?? []);

  useEffect(() => {
    onRuleDirtyChange?.(commandState.dirty);
  }, [commandState.dirty, onRuleDirtyChange]);

  useEffect(
    () => () => {
      onRuleDirtyChange?.(false);
    },
    [onRuleDirtyChange],
  );

  useEffect(() => {
    let cancelled = false;
    setBusy(true);
    setError("");
    setPreviewKey(null);
    client
      .getRules(request)
      .then((next) => {
        if (cancelled) return;
        setWorkspace(next);
        setBody(next.document.body);
        setSelectedAgents(next.document.agents);
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(errorText(cause));
      })
      .finally(() => {
        if (!cancelled) setBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [client, request]);

  useEffect(() => {
    const dialog = scopeDialogRef.current;
    if (pendingTransition && !dialog?.open) dialog?.showModal();
    if (!pendingTransition && dialog?.open) dialog.close();
  }, [pendingTransition]);

  useEffect(() => {
    const dialog = previewDialogRef.current;
    if (nativePreview && !dialog?.open) dialog?.showModal();
    if (!nativePreview && dialog?.open) dialog.close();
  }, [nativePreview]);

  const run = useCallback(
    async (action: () => Promise<void>): Promise<void> => {
      setBusy(true);
      setError("");
      setMessage("");
      try {
        await action();
      } catch (cause) {
        setError(errorText(cause));
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  const saveMother = useCallback(async (): Promise<void> => {
    if (!body.trim()) throw new Error("母版 Rule 不能为空。");
    if (selectedAgents.length === 0)
      throw new Error("至少选择一个目标 Agent。");
    const document = await client.saveRule({
      ...request,
      agents: selectedAgents,
      body,
    });
    setWorkspace((current) => (current ? { ...current, document } : current));
    setBody(document.body);
    setSelectedAgents(document.agents);
    setPreviewKey(null);
    await onSnapshotRefresh();
  }, [body, client, onSnapshotRefresh, request, selectedAgents]);

  const handleSave = useCallback(() => {
    if (!commandState.canSave) return;
    void run(async () => {
      await saveMother();
      setMessage("母版 Rule 已保存。");
    });
  }, [commandState.canSave, run, saveMother]);

  const handleNativePreview = useCallback(
    (agent: string, path: string) => {
      void run(async () => {
        const nativeBody = await client.previewNativeRule(agent, path);
        setNativePreview({ agent, body: nativeBody });
      });
    },
    [client, run],
  );

  const handleNativeRescan = useCallback(() => {
    void run(async () => {
      await onSnapshotRefresh();
      setNativePreview(null);
      setMessage("已重新扫描本机规则。");
    });
  }, [onSnapshotRefresh, run]);

  const handlePreview = useCallback(() => {
    if (!commandState.canPreview) return;
    void run(async () => {
      const next = await client.getRules({
        ...request,
        agents: selectedAgents,
      });
      setWorkspace(next);
      setPreviewKey(createRulePreviewKey({ ...request, body, selectedAgents }));
      setMessage(
        next.blocked
          ? "发现原生修改。请从目标列表审查差异。"
          : "预览完成，可以安全同步。",
      );
    });
  }, [body, client, commandState.canPreview, request, run, selectedAgents]);

  const closeConflict = useCallback(() => {
    setConflict(null);
    setBackupConfirmation(false);
    queueMicrotask(() => conflictInvokerRef.current?.focus());
  }, []);

  const openConflict = useCallback(
    (target: RuleTarget, invoker?: HTMLButtonElement) => {
      conflictInvokerRef.current = invoker ?? null;
      setConflict(target);
      setBackupConfirmation(false);
    },
    [],
  );

  const handleSync = useCallback(() => {
    if (!commandState.canSync) return;
    void run(async () => {
      const result = await client.syncRules({
        ...request,
        agents: selectedAgents,
      });
      setWorkspace(result.preview);
      setPreviewKey(null);
      if (!result.applied) {
        const nextConflict =
          blockedRuleTargets(result.preview.targets)[0] ?? null;
        if (nextConflict) openConflict(nextConflict);
        setMessage("同步已停止，请先处理原生文件差异。");
        return;
      }
      setMessage("Rule 已同步到所选 Agent。");
    });
  }, [
    client,
    commandState.canSync,
    openConflict,
    request,
    run,
    selectedAgents,
  ]);

  const handleImportNative = useCallback(() => {
    if (!conflict?.supported) return;
    void run(async () => {
      const document = await client.importNativeRule({
        ...request,
        agents: selectedAgents,
        agent: conflict.agent,
      });
      setWorkspace((current) => (current ? { ...current, document } : current));
      setBody(document.body);
      setSelectedAgents(document.agents);
      setPreviewKey(null);
      closeConflict();
      setMessage(
        `已将 ${conflict.agent} 的原生 Rule 导入母版，请审核后再预览。`,
      );
      await onSnapshotRefresh();
    });
  }, [
    client,
    closeConflict,
    conflict,
    onSnapshotRefresh,
    request,
    run,
    selectedAgents,
  ]);

  const handleBackupOverwrite = useCallback(() => {
    if (!conflict) return;
    void run(async () => {
      const result = await client.syncRules({
        ...request,
        agents: selectedAgents,
        resolution: "backup-overwrite",
      });
      setWorkspace(result.preview);
      setPreviewKey(null);
      closeConflict();
      setMessage(`已备份并覆盖 ${result.backups.length} 个原生文件。`);
    });
  }, [client, closeConflict, conflict, request, run, selectedAgents]);

  const applyScopeChange = useCallback((next: PendingScopeChange) => {
    setScope(next.scope);
    setProjectPath(next.projectPath);
    setPendingTransition(null);
    queueMicrotask(() => scopeInvokerRef.current?.focus());
  }, []);

  const requestScopeChange = useCallback(
    (next: PendingScopeChange, invoker: HTMLElement) => {
      if (next.scope === scope && next.projectPath === projectPath) return;
      scopeInvokerRef.current = invoker;
      if (commandState.dirty) {
        setPendingTransition({ kind: "scope", next });
        return;
      }
      applyScopeChange(next);
    },
    [applyScopeChange, commandState.dirty, projectPath, scope],
  );

  const closeScopeChange = useCallback(() => {
    setPendingTransition(null);
    queueMicrotask(() => scopeInvokerRef.current?.focus());
  }, []);

  const handleScopeSave = useCallback(() => {
    if (!pendingTransition) return;
    void run(async () => {
      await saveMother();
      if (pendingTransition.kind === "projects") {
        setPendingTransition(null);
        onNavigateToProjects();
        return;
      }
      applyScopeChange(pendingTransition.next);
      setMessage("母版 Rule 已保存，并切换到新的范围。");
    });
  }, [
    applyScopeChange,
    onNavigateToProjects,
    pendingTransition,
    run,
    saveMother,
  ]);

  const handleScopeDiscard = useCallback(() => {
    setBody(workspace?.document.body ?? "");
    setSelectedAgents(workspace?.document.agents ?? []);
    setPreviewKey(null);
    if (!pendingTransition) return;
    if (pendingTransition.kind === "projects") {
      setPendingTransition(null);
      onNavigateToProjects();
      return;
    }
    applyScopeChange(pendingTransition.next);
  }, [applyScopeChange, onNavigateToProjects, pendingTransition, workspace]);

  const handleProjectScope = useCallback(
    (invoker: HTMLButtonElement) => {
      if (snapshot.projects.length > 0) {
        requestScopeChange({ scope: "project", projectPath }, invoker);
        return;
      }
      scopeInvokerRef.current = invoker;
      if (commandState.dirty) {
        setPendingTransition({ kind: "projects" });
        return;
      }
      onNavigateToProjects();
    },
    [
      commandState.dirty,
      onNavigateToProjects,
      projectPath,
      requestScopeChange,
      snapshot.projects.length,
    ],
  );

  useEffect(() => {
    commandHandlersRef.current = {
      "rule.save": handleSave,
      "rule.preview": handlePreview,
      "rule.sync": handleSync,
      "rule.import-native": handleImportNative,
      "view.toggle-inspector": () => setInspectorVisible((visible) => !visible),
    };
  }, [handleImportNative, handlePreview, handleSave, handleSync]);

  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    void listen<string>("app-menu-command", (event) =>
      commandHandlersRef.current[event.payload]?.(),
    )
      .then((dispose) => {
        unlisten = dispose;
      })
      .catch(() => undefined);
    return () => {
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    void invoke("set_rule_menu_state", {
      active: true,
      canSave: commandState.canSave,
      canPreview: commandState.canPreview,
      canSync: commandState.canSync,
      canImportNative: Boolean(conflict?.supported),
      inspectorVisible,
    }).catch(() => undefined);
  }, [
    commandState.canPreview,
    commandState.canSave,
    commandState.canSync,
    conflict?.supported,
    inspectorVisible,
  ]);

  useEffect(() => {
    if (!isTauri()) return;
    return () => {
      void invoke("set_rule_menu_state", { active: false }).catch(
        () => undefined,
      );
    };
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        commandHandlersRef.current["rule.save"]?.();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const availableAgents = workspace?.availableAgents ?? [];
  const discoveredRuleCount = snapshot.global.nativeRules.filter(
    (rule) => rule.state === "present",
  ).length;
  const orderedNativeRules = useMemo(
    () =>
      snapshot.global.nativeRules
        .slice()
        .sort(
          (left, right) =>
            Number(right.state === "present") - Number(left.state === "present"),
        ),
    [snapshot.global.nativeRules],
  );

  return (
    <div className="ws-rule-workbench">
      <div className="ws-rule-toolbar">
        <div className="ws-rule-toolbar-left">
          <div className="ws-segmented" aria-label="Rule 范围">
            <button
              type="button"
              className={scope === "global" ? "is-active" : ""}
              onClick={(event) =>
                requestScopeChange(
                  { scope: "global", projectPath },
                  event.currentTarget,
                )
              }
            >
              <Globe size={13} strokeWidth={1.75} aria-hidden="true" />
              全局母版
            </button>
            <button
              type="button"
              className={scope === "project" ? "is-active" : ""}
              title={snapshot.projects.length === 0 ? "先导入项目" : undefined}
              onClick={(event) => handleProjectScope(event.currentTarget)}
            >
              <FolderKanban size={13} strokeWidth={1.75} aria-hidden="true" />
              项目母版
            </button>
          </div>
          {scope === "project" && (
            <label className="ws-project-select">
              <span>项目</span>
              <select
                value={projectPath}
                disabled={busy}
                onChange={(event) =>
                  requestScopeChange(
                    { scope: "project", projectPath: event.target.value },
                    event.currentTarget,
                  )
                }
              >
                {snapshot.projects.map((project) => (
                  <option value={project.path} key={project.path}>
                    {project.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <code
            className="ws-path-badge"
            title={workspace?.document.canonicalPath ?? "读取中…"}
          >
            {workspace?.document.canonicalPath ?? "读取中…"}
          </code>
        </div>

        <div className="ws-rule-toolbar-right">
          <span
            className={
              commandState.dirty ? "ws-pill is-amber" : "ws-pill is-green"
            }
          >
            <span className="ws-pill-dot" aria-hidden="true" />
            {commandState.dirty ? "未保存" : "已保存"}
          </span>
          <button
            className={
              commandState.primaryAction === "save"
                ? "button button-primary"
                : "button button-secondary"
            }
            type="button"
            disabled={!commandState.canSave}
            onClick={handleSave}
          >
            <Save size={14} strokeWidth={1.75} aria-hidden="true" />
            保存母版
          </button>
          <button
            className={
              commandState.primaryAction === "preview"
                ? "button button-primary"
                : "button button-secondary"
            }
            type="button"
            disabled={!commandState.canPreview}
            onClick={handlePreview}
          >
            <Eye size={14} strokeWidth={1.75} aria-hidden="true" />
            预览同步
          </button>
          <button
            className={
              commandState.primaryAction === "sync"
                ? "button button-primary"
                : "button button-secondary"
            }
            type="button"
            disabled={!commandState.canSync}
            onClick={handleSync}
          >
            <ArrowLeftRight size={14} strokeWidth={1.75} aria-hidden="true" />
            同步到 Agent
          </button>
          <button
            type="button"
            className={
              inspectorVisible ? "ws-icon-toggle is-active" : "ws-icon-toggle"
            }
            aria-label={inspectorVisible ? "隐藏目标 Agent 面板" : "显示目标 Agent 面板"}
            title={inspectorVisible ? "隐藏目标 Agent 面板" : "显示目标 Agent 面板"}
            aria-pressed={inspectorVisible}
            onClick={() => setInspectorVisible((visible) => !visible)}
          >
            <PanelRight size={15} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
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

      {scope === "global" && (
        <section
          className="ws-native-collapse"
          aria-labelledby="native-rule-title"
        >
          <div className="ws-native-collapse-head">
            <button
              type="button"
              className="ws-native-collapse-toggle"
              aria-expanded={nativeExpanded}
              onClick={() => setNativeExpanded((open) => !open)}
            >
              <ChevronRight
                size={14}
                strokeWidth={1.75}
                className="ws-source-chevron"
                aria-hidden="true"
              />
              <span id="native-rule-title">原生全局规则来源</span>
              <span className="ws-pill is-muted">
                已发现 {discoveredRuleCount}/{snapshot.global.nativeRules.length}
              </span>
            </button>
            <div className="ws-native-collapse-actions">
              {snapshot.mode === "real" && (
                <button
                  type="button"
                  className="button button-quiet button-small"
                  disabled={busy}
                  onClick={handleNativeRescan}
                >
                  <RefreshCw size={13} strokeWidth={1.75} aria-hidden="true" />
                  重新扫描
                </button>
              )}
            </div>
          </div>

          {nativeExpanded && (
            <div className="ws-native-collapse-body">
              <p className="ws-native-collapse-note">
                本机发现不等于已导入母版。Antigravity、Antigravity IDE、Antigravity CLI 与 Gemini CLI 共用同一个全局 Rule 文件。
              </p>
              {orderedNativeRules.map((rule, index) => {
                const stateMeta = NATIVE_RULE_STATE_META[rule.state];
                return (
                  <div
                    className="ws-native-rule-row"
                    key={`${rule.agent}:${rule.path}:${index}`}
                  >
                    <strong>
                      {nativeRuleLabel(rule.agent)}
                      {rule.kind === "auxiliary" ? " · 附加" : ""}
                    </strong>
                    <code
                      className="ws-path-badge"
                      title={rule.path || rule.reason}
                    >
                      {rule.path || rule.reason}
                    </code>
                    <span className={`ws-pill is-${stateMeta.tone}`} title={rule.reason}>
                      {stateMeta.label}
                    </span>
                    {rule.state === "present" && snapshot.mode === "real" ? (
                      <button
                        type="button"
                        className="button button-secondary button-small"
                        disabled={busy}
                        onClick={() => handleNativePreview(rule.agent, rule.path)}
                      >
                        <FileText size={13} strokeWidth={1.75} aria-hidden="true" />
                        查看原文
                      </button>
                    ) : (
                      <span />
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      <div
        className={
          inspectorVisible ? "ws-rule-grid" : "ws-rule-grid is-single"
        }
      >
        <section className="ws-editor-surface">
          <div className="ws-editor-head">
            <span className="ws-editor-title">
              <FileCode2 size={14} strokeWidth={1.75} aria-hidden="true" />
              母版 Rule
            </span>
            <span className="ws-editor-hint">
              Markdown
              <span className="ws-kbd">⌘S</span>
            </span>
          </div>
          <textarea
            className="ws-rule-textarea"
            value={body}
            onChange={(event) => {
              setBody(event.target.value);
              setPreviewKey(null);
            }}
            spellCheck={false}
            aria-label="母版 Rule Markdown"
            disabled={busy}
          />
          {workspace?.document.fragments.length ? (
            <div className="ws-editor-foot">
              <span>
                保留 fragments：{workspace.document.fragments.join("、")}
              </span>
            </div>
          ) : null}
        </section>

        {inspectorVisible && (
          <aside className="ws-inspector" aria-label="目标 Agent">
            <div className="ws-inspector-head">
              <div>
                <p className="ws-eyebrow">Targets</p>
                <h2>目标 Agent</h2>
              </div>
              <span className="ws-pill is-blue">{selectedAgents.length}</span>
            </div>

            <div className="ws-agent-chips">
              {availableAgents.map((agent) => {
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
                      disabled={busy}
                      onChange={(event) => {
                        setSelectedAgents((current) =>
                          toggleAgentSelection(
                            current,
                            agent,
                            event.target.checked,
                          ),
                        );
                        setPreviewKey(null);
                      }}
                    />
                    <span>{agent}</span>
                  </label>
                );
              })}
            </div>

            <div className="ws-target-list">
              {workspace?.targets.map((target) => {
                const meta = TARGET_STATUS_META[target.status] ?? {
                  label: target.status,
                  tone: "muted" as PillTone,
                };
                return (
                  <button
                    type="button"
                    className={
                      target.blocked
                        ? "ws-target-row is-blocked"
                        : "ws-target-row"
                    }
                    key={target.agent}
                    onClick={(event) =>
                      target.blocked && openConflict(target, event.currentTarget)
                    }
                  >
                    <div className="ws-target-row-top">
                      <span className="ws-target-agent">
                        {target.blocked && (
                          <AlertTriangle
                            size={13}
                            strokeWidth={1.75}
                            aria-hidden="true"
                          />
                        )}
                        {target.agent}
                      </span>
                      <span className={`ws-pill is-${meta.tone}`}>
                        {meta.label}
                      </span>
                    </div>
                    <div className="ws-target-row-meta">
                      <code
                        className="ws-path-badge"
                        title={target.path || target.reason || "无目标路径"}
                      >
                        {target.path || target.reason || "无目标路径"}
                      </code>
                      {target.blocked && (
                        <ChevronRight
                          size={13}
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </aside>
        )}
      </div>

      <dialog
        ref={previewDialogRef}
        className="ws-dialog ws-dialog-wide"
        aria-labelledby="native-preview-title"
        onClose={() => setNativePreview(null)}
      >
        {nativePreview && (
          <>
            <div className="ws-dialog-head">
              <div>
                <p className="ws-eyebrow">Read-Only Preview</p>
                <h2 id="native-preview-title">
                  {nativeRuleLabel(nativePreview.agent)} · 原文
                </h2>
              </div>
              <button
                type="button"
                className="ws-icon-toggle"
                aria-label="关闭预览"
                onClick={() => setNativePreview(null)}
              >
                <X size={15} strokeWidth={1.75} aria-hidden="true" />
              </button>
            </div>
            <p className="ws-dialog-copy">只读预览；尚未导入全局母版。</p>
            <textarea
              className="ws-dialog-preview-text"
              readOnly
              aria-label={`${nativeRuleLabel(nativePreview.agent)} 原生规则原文`}
              value={nativePreview.body}
            />
            <div className="ws-dialog-actions">
              <button
                type="button"
                className="button button-secondary"
                onClick={() => setNativePreview(null)}
              >
                关闭
              </button>
            </div>
          </>
        )}
      </dialog>

      <dialog
        ref={scopeDialogRef}
        className="ws-dialog"
        aria-labelledby="scope-change-title"
        onClose={closeScopeChange}
      >
        <div className="ws-dialog-head">
          <div>
            <p className="ws-eyebrow">Unsaved Rule</p>
            <h2 id="scope-change-title">先处理未保存的修改</h2>
          </div>
        </div>
        <p className="ws-dialog-copy">
          保存会写入当前范围，然后
          {pendingTransition?.kind === "projects"
            ? "前往项目导入页"
            : "切换到所选范围"}
          。丢弃会放弃当前编辑内容。
        </p>
        <div className="ws-dialog-actions">
          <button
            className="button button-secondary"
            type="button"
            disabled={busy}
            onClick={closeScopeChange}
          >
            取消
          </button>
          <button
            className="button button-secondary"
            type="button"
            disabled={busy}
            onClick={handleScopeDiscard}
          >
            丢弃
          </button>
          <button
            className="button button-primary"
            type="button"
            disabled={busy || !commandState.canSave}
            onClick={handleScopeSave}
          >
            保存
          </button>
        </div>
      </dialog>

      <RuleConflictSheet
        conflict={conflict}
        blockedTargets={blockedTargets}
        backupConfirmation={backupConfirmation}
        busy={busy}
        onClose={closeConflict}
        onImportNative={handleImportNative}
        onContinueToBackup={() => setBackupConfirmation(true)}
        onBackupOverwrite={handleBackupOverwrite}
      />
    </div>
  );
}

function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function nativeRuleLabel(agent: string): string {
  return NATIVE_RULE_LABELS[agent] ?? agent;
}

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
