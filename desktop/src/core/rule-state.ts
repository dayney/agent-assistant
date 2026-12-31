/**
 * Rule（规则）状态管理工具模块
 *
 * 定义了 Rule 编辑工作区的状态数据结构，并提供以下纯函数：
 *  - createRulePreviewKey：生成当前编辑内容的缓存指纹，用于判断预览是否仍然有效
 *  - deriveRuleCommandState：根据当前上下文派生出按钮可用/不可用状态
 *  - blockedRuleTargets：筛选被阻塞（存在冲突）的同步目标 Agent
 *  - toggleAgentSelection：管理目标 Agent 的多选勾选状态
 *
 * 所有函数均为纯函数（无副作用），设计上方便单元测试。
 */
import type { RuleTarget } from "./model";

/** Rule 预览请求的内容标识（用于生成缓存 key，判断预览结果是否仍然有效） */
export interface RulePreviewIdentity {
  /** 作用域：全局 or 项目 */
  scope: "global" | "project";
  /** 项目路径（仅 scope="project" 时使用） */
  projectPath?: string;
  /** 当前编辑区的 Rule 正文 */
  body: string;
  /** 已选中的目标 Agent 列表 */
  selectedAgents: string[];
}

/** Rule 编辑器的完整命令上下文（在 RulePreviewIdentity 基础上增加运行时状态） */
export interface RuleCommandContext extends RulePreviewIdentity {
  /** 磁盘上最后一次保存的 Rule 正文（用于判断是否有未保存的修改） */
  savedBody: string;
  /**
   * 上一次预览的内容指纹（由 createRulePreviewKey 生成）。
   * null 表示从未预览过，或预览结果已失效。
   */
  previewKey: string | null;
  /** 各目标 Agent 的同步/冲突状态列表 */
  targets: RuleTarget[];
  /** 是否有操作正在进行中（加载态：保存、预览、同步等） */
  busy: boolean;
}

/** Rule 编辑器底部操作按钮的计算状态（由 deriveRuleCommandState 纯函数推导） */
export interface RuleCommandState {
  /** 是否有未保存的本地修改（body !== savedBody） */
  dirty: boolean;
  /** 当前预览结果是否仍与编辑内容一致（即预览未过期） */
  previewFresh: boolean;
  /** 「保存」按钮是否可点击 */
  canSave: boolean;
  /** 「预览」按钮是否可点击 */
  canPreview: boolean;
  /** 「同步」按钮是否可点击 */
  canSync: boolean;
  /** 是否存在被阻塞的目标（Agent 配置有冲突，无法直接同步） */
  hasBlockedTargets: boolean;
  /** 底部主操作按钮当前应显示的动作 */
  primaryAction: "save" | "preview" | "sync" | "none";
}

/**
 * 生成 Rule 内容的缓存指纹字符串
 * 将 scope、projectPath、body、selectedAgents（排序后）序列化为 JSON，
 * 用于检测预览结果是否与当前编辑内容一致（即预览是否过期）。
 */
export function createRulePreviewKey(input: RulePreviewIdentity): string {
  return JSON.stringify({
    scope: input.scope,
    projectPath: input.projectPath,
    body: input.body,
    selectedAgents: [...input.selectedAgents].sort(),
  });
}

/**
 * 根据当前编辑上下文，纯函数式推导各按钮可用/禁用状态
 *
 * 规则：
 * - canSave：内容有改动（dirty）且不为空且不在 busy 中
 * - canPreview：内容未改动、有目标 Agent 且不在 busy 中
 * - canSync：预览未过期、有目标 Agent、无冲突阻塞且不在 busy 中
 * - primaryAction：按优先级取 sync > save > preview > none
 */
export function deriveRuleCommandState(
  input: RuleCommandContext,
): RuleCommandState {
  const dirty = input.body !== input.savedBody;
  const hasBlockedTargets = blockedRuleTargets(input.targets).length > 0;
  const previewFresh =
    input.previewKey !== null &&
    input.previewKey === createRulePreviewKey(input);
  const hasTargets = input.targets.length > 0;
  const canSave = !input.busy && dirty && input.body.trim().length > 0;
  const canPreview = !input.busy && !dirty && hasTargets;
  const canSync =
    !input.busy && previewFresh && hasTargets && !hasBlockedTargets;

  return {
    dirty,
    previewFresh,
    canSave,
    canPreview,
    canSync,
    hasBlockedTargets,
    primaryAction: canSync
      ? "sync"
      : canSave
        ? "save"
        : canPreview
          ? "preview"
          : "none",
  };
}

/**
 * 从目标 Agent 列表中筛选出被阻塞（存在同步冲突）的条目
 * 被阻塞的目标会导致 canSync=false，需要用户手动解决冲突后才能继续
 */
export function blockedRuleTargets(targets: RuleTarget[]): RuleTarget[] {
  return targets.filter((target) => target.blocked);
}

/**
 * 切换指定 Agent 的多选状态
 * 使用 Set 保证无重复，返回排序后的新数组（不可变操作，不修改原数组）
 *
 * @param selected 当前已选中的 Agent 列表
 * @param agent    要切换的 Agent ID
 * @param checked  true 表示选中，false 表示取消选中
 */
export function toggleAgentSelection(
  selected: string[],
  agent: string,
  checked: boolean,
): string[] {
  const next = new Set(selected);
  if (checked) next.add(agent);
  else next.delete(agent);
  return [...next].sort();
}
