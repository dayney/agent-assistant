/**
 * RuleConflictSheet — Rule 同步冲突处理弹窗组件
 *
 * 当执行「同步规则」操作时，若某个 Agent 的现有 Rule 文件与母版存在内容差异，
 * 同步会被阻塞。此组件通过两个级联 <dialog> 引导用户安全解决冲突：
 *
 * 弹窗 1（reviewDialog）：冲突审查对话框
 *   - 展示具体 Agent 的文件路径与 diff 差异内容
 *   - 可选择：取消 / 导入原生内容（将冲突内容导入为母版）/ 继续到备份
 *
 * 弹窗 2（backupDialog）：备份覆盖确认对话框
 *   - 展示将被覆盖的 Agent 列表
 *   - 二次确认：取消 / 备份并覆盖（先备份原文件再用母版覆盖）
 *
 * 两个弹窗通过 useEffect 监听 conflict/backupConfirmation 状态，
 * 自动调用原生 dialog API（showModal/close）控制显示，无需外部手动控制。
 */
import { useEffect, useRef } from "react";
import { AlertTriangle, Download, FileCode2, ShieldAlert } from "lucide-react";
import type { RuleTarget } from "../core/model";

/** RuleConflictSheet 组件 Props */
interface RuleConflictSheetProps {
  /** 当前触发冲突的目标 Agent（null 表示无冲突，弹窗关闭） */
  conflict: RuleTarget | null;
  /** 所有被阻塞（有冲突）的目标 Agent 列表（用于备份覆盖确认弹窗展示） */
  blockedTargets: RuleTarget[];
  /** 是否已进入备份覆盖确认阶段（true 时展示第二个弹窗） */
  backupConfirmation: boolean;
  /** 是否有操作正在进行中（禁用按钮） */
  busy: boolean;
  /** 关闭/取消冲突处理，重置状态 */
  onClose: () => void;
  /** 点击「导入原生内容」：将冲突文件内容反向导入为母版 */
  onImportNative: () => void;
  /** 点击「继续到备份」：进入备份覆盖确认阶段（切换到第二个弹窗） */
  onContinueToBackup: () => void;
  /** 点击「备份并覆盖」：先备份原文件，再以母版覆盖 */
  onBackupOverwrite: () => void;
}

export function RuleConflictSheet({
  conflict,
  blockedTargets,
  backupConfirmation,
  busy,
  onClose,
  onImportNative,
  onContinueToBackup,
  onBackupOverwrite,
}: RuleConflictSheetProps) {
  const reviewDialogRef = useRef<HTMLDialogElement>(null);
  const backupDialogRef = useRef<HTMLDialogElement>(null);
  /**
   * 忽略 reviewDialog 关闭事件的标记。
   * 当用户点击「继续到备份」时，reviewDialog 会被 close()，
   * 此时 onClose 不应被触发（应交由 backupDialog 处理），
   * 故在 close 之前设此标记，在 handleReviewClose 中跳过调用。
   */
  const ignoreReviewCloseRef = useRef(false);

  // 控制冲突审查弹窗的显示/隐藏
  useEffect(() => {
    const dialog = reviewDialogRef.current;
    if (!dialog) return;
    // 有冲突且不在备份确认阶段：打开审查弹窗
    if (conflict && !backupConfirmation && !dialog.open) dialog.showModal();
    // 无冲突或已进入备份确认阶段：关闭审查弹窗
    if ((!conflict || backupConfirmation) && dialog.open) {
      ignoreReviewCloseRef.current = backupConfirmation;
      dialog.close();
    }
  }, [backupConfirmation, conflict]);

  // 控制备份覆盖确认弹窗的显示/隐藏
  useEffect(() => {
    const dialog = backupDialogRef.current;
    if (!dialog) return;
    if (conflict && backupConfirmation && !dialog.open) dialog.showModal();
    if ((!conflict || !backupConfirmation) && dialog.open) dialog.close();
  }, [backupConfirmation, conflict]);

  /** 审查弹窗的 onClose 事件处理器（需过滤由备份切换触发的关闭） */
  function handleReviewClose() {
    if (ignoreReviewCloseRef.current) {
      ignoreReviewCloseRef.current = false;
      return;
    }
    onClose();
  }

  return (
    <>
      {/* 弹窗 1：冲突内容审查 */}
      <dialog
        ref={reviewDialogRef}
        className="conflict-dialog"
        aria-labelledby="conflict-title"
        onClose={handleReviewClose}
      >
        {conflict && (
          <>
            <div className="dialog-heading sheet-heading">
              <div className="sheet-title-row">
                <span className="sheet-icon is-warning" aria-hidden="true">
                  <AlertTriangle size={16} />
                </span>
                <div>
                  <p className="eyebrow">Sync Blocked</p>
                  <h2 id="conflict-title">{conflict.agent} 存在未同步修改</h2>
                </div>
              </div>
            </div>
            <p className="dialog-copy">
              同步已经停止。先审查原生差异，再选择导入母版或继续到备份确认。
            </p>
            <div className="dialog-path-row">
              <FileCode2 size={14} aria-hidden="true" />
              <code className="dialog-path">
                {conflict.path || conflict.reason || "无目标路径"}
              </code>
            </div>
            <pre className="diff-view">
              {conflict.diff || conflict.reason || "没有可显示的差异。"}
            </pre>
            <div className="dialog-actions">
              <button
                className="button button-secondary"
                type="button"
                disabled={busy}
                onClick={onClose}
              >
                取消
              </button>
              {conflict.supported && (
                <button
                  className="button button-secondary"
                  type="button"
                  disabled={busy}
                  onClick={onImportNative}
                >
                  <Download size={14} aria-hidden="true" />
                  导入原生内容
                </button>
              )}
              <button
                className="button button-danger"
                type="button"
                disabled={busy}
                onClick={onContinueToBackup}
              >
                继续到备份
              </button>
            </div>
          </>
        )}
      </dialog>

      {/* 弹窗 2：备份并覆盖二次确认 */}
      <dialog
        ref={backupDialogRef}
        className="conflict-dialog"
        aria-labelledby="backup-title"
        onClose={onClose}
      >
        <div className="dialog-heading sheet-heading">
          <div className="sheet-title-row">
            <span className="sheet-icon is-danger" aria-hidden="true">
              <ShieldAlert size={16} />
            </span>
            <div>
              <p className="eyebrow">Backup and Overwrite</p>
              <h2 id="backup-title">备份并覆盖原生 Rule</h2>
            </div>
          </div>
        </div>
        <p className="dialog-copy">
          此操作会先备份下列原生文件，再以当前母版覆盖。按 Return 不会执行覆盖。
        </p>
        <ul className="sheet-target-list">
          {blockedTargets.map((target) => (
            <li key={target.agent}>
              <strong>{target.agent}</strong>
              <code>{target.path || target.reason || "无目标路径"}</code>
            </li>
          ))}
        </ul>
        <div className="dialog-actions">
          <button
            className="button button-secondary"
            type="button"
            disabled={busy}
            onClick={onClose}
          >
            取消
          </button>
          <button
            className="button button-danger"
            type="button"
            disabled={busy}
            onClick={onBackupOverwrite}
          >
            备份并覆盖
          </button>
        </div>
      </dialog>
    </>
  );
}
