/**
 * StatusBadge — 状态标签徽章组件
 *
 * 将系统内部的英文状态标识（如 "good"、"synced"、"attention"）
 * 转换为对应的中文标签并渲染为带样式的徽章 <span>。
 *
 * 使用场景：Agent 健康状态、能力支持程度、同步状态等各类状态的统一视觉表达。
 * 样式通过 CSS 类 `status-${value}` 控制颜色，颜色规则在 app.css 中定义。
 */
import type { CapabilityState, HealthState } from "../core/model";

/**
 * 组件接受的所有状态值联合类型：
 *  - CapabilityState：能力支持程度（full / partial / unsupported / unknown）
 *  - HealthState：Agent 健康状态（good / warn / bad）
 *  - 同步状态扩展（synced / discovered / attention / not-configured）
 */
type StatusValue =
  | CapabilityState
  | HealthState
  | "synced"
  | "discovered"
  | "attention"
  | "not-configured";

/** 状态值 → 中文标签的完整映射表 */
const labels: Record<StatusValue, string> = {
  full: "完整",
  partial: "部分支持",
  unsupported: "不支持",
  unknown: "待核实",
  good: "健康",
  warn: "需关注",
  bad: "异常",
  synced: "已同步",
  discovered: "已发现",
  attention: "需处理",
  "not-configured": "未配置",
};

/**
 * 状态徽章组件
 * @param value 需要展示的状态标识（类型安全，只接受 StatusValue 枚举值）
 */
export function StatusBadge({ value }: { value: StatusValue }) {
  return (
    // CSS 类 status-${value} 用于在 app.css 中匹配对应颜色（绿/黄/红等）
    <span className={`status-badge status-${value}`}>
      {/* 状态指示圆点（纯视觉，屏幕阅读器忽略） */}
      <span aria-hidden="true" />
      {labels[value]}
    </span>
  );
}
