/**
 * MCP 连通性测试状态判定工具函数
 * 根据测试接口返回的状态和详细检测分项，推导出统一的高层运行结果标识
 */
import type { RuntimeDetail } from "./model";

/**
 * 汇总判定 MCP 运行时测试的最终状态
 *
 * 判定规则：
 * 1. 若整体状态为 "failed" 或任一检查项 (check) 状态为 "failed" -> 判定为 "failed" (失败)
 * 2. 若整体状态为 "functional-passed" 且 connection、tools、function 三个阶段均通过 -> 判定为 "passed" (完全通过)
 * 3. 其余情况均视为未完全验证 -> 判定为 "unverified" (待核实)
 *
 * @param status verifyMcpInAgent 接口返回的 runtimeStatus
 * @param detail 运行时测试的详细检测阶段数据
 * @returns "passed" | "failed" | "unverified"
 */
export function mcpTestOutcome(status: string, detail: RuntimeDetail | null) {
  if (status === "failed" || detail?.checks.some((check) => check.status === "failed")) {
    return "failed";
  }
  if (status === "functional-passed" && ["connection", "tools", "function"].every(
    (stage) => detail?.checks.some((check) => check.stage === stage && check.status === "passed"),
  )) {
    return "passed";
  }
  return "unverified";
}
