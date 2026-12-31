import { useEffect, useRef, useState } from "react";
import { Check, Download, History, Inbox } from "lucide-react";
import type { ActivityItem, WorkspaceSnapshot } from "../core/model";
import "../styles/views-core.css";

const ACTIVITY_TONE_LABELS: Readonly<Record<ActivityItem["tone"], string>> = {
  success: "成功",
  warning: "警告",
  info: "信息",
};

function buildActivityExportFilename(): string {
  const datePart = new Date().toISOString().slice(0, 10);
  return `agent-assistant-activity-${datePart}.json`;
}

export function ActivityView({ snapshot }: { snapshot: WorkspaceSnapshot }) {
  const [exportedCount, setExportedCount] = useState<number | null>(null);
  const resetTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  function handleExport() {
    const payload = {
      exportedAt: new Date().toISOString(),
      mode: snapshot.mode,
      count: snapshot.activity.length,
      items: snapshot.activity,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = buildActivityExportFilename();
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);

    setExportedCount(snapshot.activity.length);
    if (resetTimerRef.current !== null) {
      window.clearTimeout(resetTimerRef.current);
    }
    resetTimerRef.current = window.setTimeout(() => {
      setExportedCount(null);
      resetTimerRef.current = null;
    }, 3000);
  }

  return (
    <div className="cv-stack">
      <header className="cv-page-head">
        <div className="cv-page-head-copy">
          <p className="cv-eyebrow">Audit Trail</p>
          <h1 className="cv-title">活动记录</h1>
          <p className="cv-lede">
            每次应用、能力差异和 Profile 更新都留在这里。
          </p>
        </div>
      </header>

      <section className="cv-card" aria-labelledby="activity-timeline-title">
        <div className="cv-card-head">
          <div className="cv-card-head-main">
            <span className="cv-title-icon is-blue" aria-hidden="true">
              <History size={14} strokeWidth={1.8} />
            </span>
            <div className="cv-card-head-copy">
              <h2 className="cv-card-title" id="activity-timeline-title">
                变更时间线
              </h2>
              <p className="cv-card-subtitle">按时间顺序记录配置与同步事件</p>
            </div>
            <span className="cv-count-pill">{snapshot.activity.length}</span>
          </div>
          <div className="cv-head-actions">
            {exportedCount !== null && (
              <span className="cv-export-status" role="status" aria-live="polite">
                <Check size={12} strokeWidth={2} aria-hidden="true" />
                已导出 {exportedCount} 条
              </span>
            )}
            <button
              className="button button-quiet cv-btn-compact"
              type="button"
              onClick={handleExport}
              disabled={snapshot.activity.length === 0}
            >
              <Download size={14} strokeWidth={1.8} aria-hidden="true" />
              导出记录
            </button>
          </div>
        </div>

        {snapshot.activity.length === 0 ? (
          <div className="cv-empty-state">
            <span className="cv-empty-icon" aria-hidden="true">
              <Inbox size={18} strokeWidth={1.7} />
            </span>
            <strong>暂无活动记录</strong>
            <p>
              执行应用预览、同步配置或更新 Profile 后，相关审计事件会显示在这里。
            </p>
          </div>
        ) : (
          <div className="cv-activity-list">
            {snapshot.activity.map((item) => (
              <article className="cv-activity-row" key={item.id}>
                <span
                  className={`cv-marker-wrap is-${item.tone}`}
                  aria-hidden="true"
                >
                  <span className={`cv-dot is-${item.tone}`} />
                </span>
                <div className="cv-activity-copy">
                  <div className="cv-activity-title-line">
                    <strong>{item.title}</strong>
                    <span className={`cv-tone-pill is-${item.tone}`}>
                      {ACTIVITY_TONE_LABELS[item.tone]}
                    </span>
                  </div>
                  <p className="cv-activity-detail">{item.detail}</p>
                </div>
                <time className="cv-activity-time">{item.timestamp}</time>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
