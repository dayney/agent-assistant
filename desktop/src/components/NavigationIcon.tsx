/**
 * NavigationIcon — 导航菜单图标组件
 *
 * 根据 ViewId 渲染对应的 Lucide 图标。
 * 图标映射表 icons 集中维护，新增导航项时只需在此处补充一条映射即可。
 * 所有图标统一设置 aria-hidden="true"，避免屏幕阅读器重复朗读图标内容（菜单标签已提供语义）。
 */
import {
  Bot,
  FolderKanban,
  GitFork,
  History,
  LayoutDashboard,
  Network,
  ScrollText,
  Sparkles,
  Webhook,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import type { ViewId } from "../app/navigation";

/** ViewId → Lucide 图标组件的完整映射表 */
const icons: Record<ViewId, LucideIcon> = {
  overview: LayoutDashboard,  // 总览：仪表盘
  rules: ScrollText,          // 规则：卷轴文本
  mcp: Network,               // MCP：网络拓扑
  skills: Sparkles,           // 技能：闪光
  workflows: Workflow,        // 工作流：流程图
  hooks: Webhook,             // 钩子：Webhook
  subagents: GitFork,         // 子代理：Git 分叉
  agents: Bot,                // Agent：机器人
  projects: FolderKanban,     // 项目：看板文件夹
  activity: History,          // 活动记录：历史时钟
};

/**
 * 导航图标组件
 * @param view 当前导航项的视图 ID，决定渲染哪个图标
 */
export function NavigationIcon({ view }: { view: ViewId }) {
  const Icon = icons[view];

  return (
    <Icon
      aria-hidden="true"      // 隐藏于辅助技术，菜单文字已提供语义
      data-nav-icon="true"    // 供 CSS 选择器精准控制样式
      width={18}
      height={18}
      strokeWidth={1.8}
    />
  );
}
