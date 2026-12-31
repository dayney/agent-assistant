import { useCallback, useEffect, useMemo, useState } from "react";
import packageMetadata from "../../package.json";
import { NavigationIcon } from "../components/NavigationIcon";
import { UpdateNotice } from "../components/UpdateNotice";
import type { CoreClient } from "../core/client";
import type { ApplyPreview, WorkspaceSnapshot } from "../core/model";
import { TauriCoreClient } from "../core/tauri-client";
import { createDesktopUpdateClient } from "../update/tauri-client";
import { useAppUpdate } from "../update/useAppUpdate";
import { navigationGroups, navigationItems, type ViewId } from "./navigation";
import { ActivityView } from "../views/ActivityView";
import { AgentsView } from "../views/AgentsView";
import { GlobalView } from "../views/GlobalView";
import { OverviewView } from "../views/OverviewView";
import { ProjectsView } from "../views/ProjectsView";



export function App() {
  const [view, setView] = useState<ViewId>("overview");
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot | null>(null);
  const [preview, setPreview] = useState<ApplyPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [ruleDirty, setRuleDirty] = useState(false);
  // 始终使用真实 Tauri 后端，演示模式已移除
  const client = useMemo<CoreClient>(() => new TauriCoreClient(), []);
  const updaterEnabled =
    import.meta.env.VITE_UPDATER_ENABLED === "true" &&
    isTauri();
  const updateClient = useMemo(
    () => (updaterEnabled ? createDesktopUpdateClient() : null),
    [updaterEnabled],
  );
  const updates = useAppUpdate({
    client: updateClient,
    enabled: updaterEnabled,
    initialVersion: packageMetadata.version,
    hasUnsavedChanges: ruleDirty,
  });
  const activeNav =
    navigationItems.find((item) => item.id === view) ?? navigationItems[0];

  const refreshSnapshot = useCallback(async () => {
    setSnapshot(await client.getSnapshot());
  }, [client]);

  const navigateTo = useCallback((nextView: ViewId) => {
    setView(nextView);
    setPreview(null);
    void client.getSnapshot().then(setSnapshot).catch(() => {});
  }, [client]);

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    client
      .getSnapshot()
      .then((nextSnapshot) => {
        if (!cancelled) setSnapshot(nextSnapshot);
      })
      .catch((cause: unknown) => {
        if (!cancelled)
          setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [client]);

  async function handlePreview() {
    try {
      setPreview(await client.previewApply());
      setError(null);
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="sidebar-drag-strip" data-tauri-drag-region aria-hidden="true" />
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            a
          </span>
          <div>
            <strong>agent-assistant</strong>
            <small>治理工作台</small>
          </div>
        </div>
        <nav className="primary-nav" aria-label="主导航">
          {navigationGroups.map((group) => (
            <div className="nav-group" role="group" aria-label={group.label} key={group.id}>
              <span className="nav-label">{group.label}</span>
              {group.itemIds.map((id) => {
                const item = navigationItems.find((entry) => entry.id === id);
                if (!item) return null;
                return (
                  <button
                    key={item.id}
                    className={view === item.id ? "nav-item is-active" : "nav-item"}
                    type="button"
                    aria-label={item.label}
                    aria-current={view === item.id ? "page" : undefined}
                    title={item.label}
                    onClick={() => navigateTo(item.id)}
                  >
                    <span className="nav-icon" aria-hidden="true">
                      <NavigationIcon view={item.id} />
                    </span>
                    <span className="nav-text">{item.label}</span>
                    {item.id === "overview" && snapshot?.metrics.attention ? (
                      <b>{snapshot.metrics.attention}</b>
                    ) : null}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>
        <div className="sidebar-footer">
          <div
            className="connection-dot"
            title={
              snapshot
                ? `已连接本机 Core：数据来自 ${snapshot.global.canonicalPath}、项目 Profile 和已检测的 Agent 原生配置`
                : "正在连接本机 Core IPC"
            }
          >
            <span aria-hidden="true" /> Core IPC 模式
          </div>
          {updaterEnabled ? (
            <button
              className="sidebar-version"
              type="button"
              disabled={
                updates.state.status === "checking" ||
                updates.state.status === "downloading"
              }
              onClick={() => void updates.checkNow()}
              title="检查更新"
            >
              v{updates.state.currentVersion} · 检查更新
            </button>
          ) : (
            <small>v{updates.state.currentVersion} · 本地工作区</small>
          )}
        </div>
      </aside>

      <main className="main-content">
        <header className="topbar" data-tauri-drag-region>
          <div className="breadcrumbs" data-tauri-drag-region>
            <span>工作区</span>
            <span aria-hidden="true">/</span>
            <strong>{activeNav.label}</strong>
          </div>
          {snapshot && (
            <div className="topbar-meta" data-tauri-drag-region>
              <span>{snapshot.metrics.agents} 个 Agent</span>
              <span aria-hidden="true">·</span>
              <span>{snapshot.metrics.projects} 个项目</span>
            </div>
          )}
        </header>
        {updates.visible && (
          <UpdateNotice
            state={updates.state}
            hasUnsavedChanges={ruleDirty}
            autoOpen={updates.autoPrompt}
            onCheck={updates.checkNow}
            onInstall={updates.installAndRelaunch}
            onDismiss={updates.dismiss}
          />
        )}
        {error && (
          <div className="error-banner" role="alert">
            <span aria-hidden="true">!</span>
            <span>{error}</span>
            <button
              className="icon-button"
              type="button"
              aria-label="关闭错误"
              title="关闭错误"
              onClick={() => setError(null)}
            >
              ×
            </button>
          </div>
        )}
        <div className="content-area">
          {isLoading && (
            <div className="loading-state" role="status">
              <span className="loading-spinner" aria-hidden="true" />
              正在读取工作区…
            </div>
          )}
          {!isLoading && snapshot && (
            <ViewContent
              view={view}
              snapshot={snapshot}
              preview={preview}
              onPreview={handlePreview}
              client={client}
              onSnapshotRefresh={refreshSnapshot}
              onRuleDirtyChange={setRuleDirty}
              onNavigate={navigateTo}
            />
          )}
          {!isLoading && !snapshot && !error && (
            <div className="empty-state page-empty">
              <span className="empty-icon" aria-hidden="true">
                ◌
              </span>
              <strong>暂无工作区数据</strong>
              <p>连接 Core 后会在这里显示配置。</p>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

function ViewContent({
  view,
  snapshot,
  preview,
  onPreview,
  client,
  onSnapshotRefresh,
  onRuleDirtyChange,
  onNavigate,
}: {
  view: ViewId;
  snapshot: WorkspaceSnapshot;
  preview: ApplyPreview | null;
  onPreview: () => void;
  client: CoreClient;
  onSnapshotRefresh: () => Promise<void>;
  onRuleDirtyChange: (dirty: boolean) => void;
  onNavigate: (view: ViewId) => void;
}) {
  switch (view) {
    case "rules":
    case "mcp":
    case "skills":
    case "workflows":
    case "hooks":
    case "subagents":
      return (
        <GlobalView
          view={view}
          snapshot={snapshot}
          client={client}
          onSnapshotRefresh={onSnapshotRefresh}
          onRuleDirtyChange={onRuleDirtyChange}
          onNavigateToProjects={() => onNavigate("projects")}
        />
      );
    case "agents":
      return <AgentsView snapshot={snapshot} onRefresh={onSnapshotRefresh} />;
    case "projects":
      return (
        <ProjectsView
          snapshot={snapshot}
          client={client}
          onSnapshotRefresh={onSnapshotRefresh}
        />
      );
    case "activity":
      return <ActivityView snapshot={snapshot} />;
    default:
      return (
        <OverviewView
          snapshot={snapshot}
          preview={preview}
          onPreview={onPreview}
        />
      );
  }
}

function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}
