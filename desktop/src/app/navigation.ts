/**
 * 应用路由导航配置
 *
 * 定义了所有一级页面视图的 ID 枚举（ViewId）以及对应的导航菜单项元数据。
 * navigationItems 数组会被 App.tsx 和侧边栏组件直接使用，
 * 保证路由 ID、显示标签和功能描述三者同源。
 */

/** 应用支持的全部一级视图 ID，与侧边栏菜单项一一对应 */
export type ViewId =
  | "overview"    // 总览仪表盘：全局健康度 & 待处理事项
  | "rules"       // 规则管理：全局 AI 行为规则与纪律
  | "mcp"         // MCP 管理：模型上下文协议服务器配置与分发
  | "skills"      // 技能库：全局可用 Skill 清单
  | "workflows"   // 工作流：全局 Workflow 配置
  | "hooks"       // 钩子：生命周期 Hook 脚本
  | "subagents"   // 子代理：Subagent 预设配置
  | "agents"      // Agent：各 Agent 适配能力与渲染状态概览
  | "projects"    // 项目：项目 Profile 与绑定关系管理
  | "activity";   // 活动记录：应用操作、漂移检测与变更日志

/** 单个导航菜单项的结构定义 */
export interface NavigationItem {
  /** 对应的视图 ID，与 ViewId 类型严格绑定 */
  id: ViewId;
  /** 菜单显示标签 */
  label: string;
  /** 功能描述，用于 tooltip 或可访问性说明 */
  description: string;
}

/** 单个侧边栏分组元数据 */
export interface NavigationGroup {
  /** 分组唯一标识 */
  id: "overview" | "assets" | "environment";
  /** macOS Source List 分组标题 */
  label: string;
  /** 分组内包含的视图 ID 列表（引用 navigationItems 同源定义） */
  itemIds: ViewId[];
}

/** 侧边栏 macOS Source List 分组定义 */
export const navigationGroups: ReadonlyArray<NavigationGroup> = [
  {
    id: "overview",
    label: "概览",
    itemIds: ["overview", "activity"],
  },
  {
    id: "assets",
    label: "配置资产",
    itemIds: ["rules", "mcp", "skills", "workflows", "hooks", "subagents"],
  },
  {
    id: "environment",
    label: "环境与项目",
    itemIds: ["agents", "projects"],
  },
];

/** 应用侧边栏导航菜单项的完整有序列表，顺序即为导出契约 */
export const navigationItems: NavigationItem[] = [
  {
    id: "overview",
    label: "总览",
    description: "查看全局健康度和待处理事项",
  },
  {
    id: "rules",
    label: "Rules",
    description: "管理全局 AI 规则和纪律",
  },
  {
    id: "mcp",
    label: "MCP",
    description: "管理模型上下文协议服务器",
  },
  {
    id: "skills",
    label: "Skills",
    description: "管理全局可用技能库",
  },
  {
    id: "workflows",
    label: "Workflows",
    description: "管理全局工作流配置",
  },
  {
    id: "hooks",
    label: "Hooks",
    description: "管理生命周期钩子脚本",
  },
  {
    id: "subagents",
    label: "Subagents",
    description: "管理子代理预设配置",
  },
  {
    id: "agents",
    label: "Agent",
    description: "查看适配能力和渲染状态",
  },
  {
    id: "projects",
    label: "项目",
    description: "管理项目 Profile 和绑定关系",
  },
  {
    id: "activity",
    label: "活动记录",
    description: "查看应用、漂移和变更记录",
  },
];
