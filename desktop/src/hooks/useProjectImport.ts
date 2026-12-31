/**
 * useProjectImport — 项目导入与规则分析的复合自定义 Hook
 *
 * 封装了项目工作区从「登记导入」到「AI 分析规则」再到「保存母版」的完整三步工作流：
 *  1. handleImport：调用后端登记项目路径，扫描发现原生 Rule 文件
 *  2. handleAnalyze：基于已导入项目，用 AI（Codex）生成候选 Rule 母版正文
 *  3. handleSaveProposal：将用户确认后的候选正文保存为项目级母版配置
 *
 * 统一使用 run() 工具函数管理 busy / error / message 三个 UI 反馈状态，
 * 保证所有操作在执行前清空旧错误，执行后解除 loading，不重复编写 try/catch 样板代码。
 *
 * 返回值中的 detectedAgents 为从项目导入结果中聚合的可选目标 Agent 列表，
 * 供用户在「保存候选」前勾选目标 Agent。
 */
import { useState, useMemo } from "react";
import type { CoreClient } from "../core/client";
import type {
  ProjectRuleImport,
  RuleProposal,
  WorkspaceSnapshot,
} from "../core/model";
import { toggleAgentSelection } from "../core/rule-state";

/**
 * 项目导入与规则分析 Hook
 *
 * @param client            后端通信客户端
 * @param snapshot          当前工作区快照（用于获取已注册的 Agent 列表）
 * @param onSnapshotRefresh 操作完成后触发快照刷新的回调
 */
export function useProjectImport(
  client: CoreClient,
  snapshot: WorkspaceSnapshot,
  onSnapshotRefresh: () => Promise<void>,
) {
  /** 用户输入的项目路径（文件系统绝对路径） */
  const [projectPath, setProjectPath] = useState("");
  /** 最近一次成功导入的项目扫描结果（含原生 Rule 来源列表） */
  const [imported, setImported] = useState<ProjectRuleImport | null>(null);
  /** AI 分析生成的候选 Rule 提案 */
  const [proposal, setProposal] = useState<RuleProposal | null>(null);
  /** 用户可编辑的候选 Rule 正文（初始值来自 proposal.body，支持人工修改后再保存） */
  const [proposalBody, setProposalBody] = useState("");
  /** 已选中的目标 Agent 列表（用于「保存候选」时指定生效范围） */
  const [selectedAgents, setSelectedAgents] = useState<string[]>([]);
  /** 是否有异步操作正在进行（用于禁用按钮、显示 loading 状态） */
  const [busy, setBusy] = useState(false);
  /** 操作成功提示文案 */
  const [message, setMessage] = useState("");
  /** 操作失败错误提示文案 */
  const [error, setError] = useState("");

  /**
   * 从已导入结果中聚合去重、排序后的所有可用目标 Agent 列表。
   * 仅在 imported 变化时重新计算，其他状态变化不触发重算。
   */
  const detectedAgents = useMemo(
    () =>
      imported
        ? [
            ...new Set(imported.sources.flatMap((source) => source.agents)),
          ].sort()
        : [],
    [imported],
  );

  /**
   * 统一的异步操作执行器：设置 busy 状态、清空提示，捕获错误并展示
   * 所有业务动作都通过此函数包裹，避免重复编写 try/finally 样板代码
   */
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await action();
    } catch (cause) {
      console.error("[useProjectImport] Action failed:", cause);
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  /**
   * 步骤 1：导入项目
   * 调用后端扫描指定路径，发现原生 Rule 文件来源，
   * 并根据项目支持的 Agent 预设目标 Agent 选中状态
   */
  function handleImport() {
    void run(async () => {
      const result = await client.importProject(projectPath.trim());
      setImported(result);
      setProjectPath(result.path);
      // 优先选中当前工作区已注册的 Agent 中与项目匹配的
      const preferred = snapshot.agents
        .map((agent) => agent.id)
        .filter((agent) =>
          result.sources.some((source) => source.agents.includes(agent)),
        );
      setSelectedAgents(
        preferred.length > 0
          ? preferred
          : (result.sources[0]?.agents.slice(0, 1) ?? []),
      );
      setProposal(null);
      setProposalBody("");
      setMessage(
        `已登记项目并发现 ${result.sources.length} 个原生 Rule 文件。`,
      );
      await onSnapshotRefresh();
    });
  }

  /**
   * 步骤 2：AI 分析规则
   * 调用后端（可能借助 Codex CLI）分析已导入项目的 Rule 来源，
   * 生成候选母版正文供用户人工审核
   */
  function handleAnalyze() {
    if (!imported) return;
    void run(async () => {
      const result = await client.analyzeProjectRules(imported.path);
      setProposal(result);
      setProposalBody(result.body);
      setMessage(
        result.analyzer === "codex-cli"
          ? "Codex 已生成候选，请人工审核。"
          : "原生 Rule 内容一致，已生成确定性候选。",
      );
    });
  }

  /**
   * 步骤 3：保存候选为项目母版
   * 将用户确认（可编辑）后的候选正文以选中的目标 Agent 为范围，
   * 写入项目工作区的 Rule 母版配置文件
   */
  function handleSaveProposal() {
    if (!imported || !proposalBody.trim()) return;
    void run(async () => {
      if (selectedAgents.length === 0)
        throw new Error("至少选择一个项目目标 Agent。");
      await client.saveRule({
        scope: "project",
        projectPath: imported.path,
        agents: selectedAgents,
        body: proposalBody,
      });
      setMessage("项目母版已保存。请到\u300c全局配置 / 规则\u300d预览并同步。");
      await onSnapshotRefresh();
    });
  }

  /** 切换单个目标 Agent 的勾选状态（委托给 rule-state 的纯函数） */
  function toggleAgent(agent: string, checked: boolean) {
    setSelectedAgents((current) =>
      toggleAgentSelection(current, agent, checked),
    );
  }

  return {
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
  };
}
