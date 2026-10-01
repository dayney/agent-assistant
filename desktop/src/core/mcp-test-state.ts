import type { RuntimeDetail } from "./model";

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
