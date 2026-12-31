import { describe, expect, it } from "vitest";
import { mcpTestOutcome } from "../../core/mcp-test-state";
import type { RuntimeDetail } from "../../core/model";

describe("mcpTestOutcome", () => {
  const createDetail = (checks: RuntimeDetail["checks"]): RuntimeDetail => ({
    protocol: "stdio",
    checkedAt: "2026-10-01T00:00:00Z",
    checks,
  });

  it("returns 'failed' when status is 'failed'", () => {
    expect(mcpTestOutcome("failed", null)).toBe("failed");
    expect(mcpTestOutcome("failed", createDetail([]))).toBe("failed");
  });

  it("returns 'failed' if any check stage has failed, even if status is functional-passed", () => {
    const detail = createDetail([
      { stage: "connection", status: "passed", message: "ok" },
      { stage: "tools", status: "failed", message: "timeout" },
      { stage: "function", status: "passed", message: "ok" },
    ]);
    expect(mcpTestOutcome("functional-passed", detail)).toBe("failed");
  });

  it("returns 'passed' only when status is 'functional-passed' and all three stages passed", () => {
    const allPassed = createDetail([
      { stage: "connection", status: "passed", message: "ok" },
      { stage: "tools", status: "passed", message: "ok" },
      { stage: "function", status: "passed", message: "ok" },
    ]);
    expect(mcpTestOutcome("functional-passed", allPassed)).toBe("passed");
  });

  it("returns 'unverified' when any required stage is not passed or missing", () => {
    const partialPassed = createDetail([
      { stage: "connection", status: "passed", message: "ok" },
      { stage: "tools", status: "passed", message: "ok" },
      { stage: "function", status: "not-run", message: "not executed" },
    ]);
    expect(mcpTestOutcome("functional-passed", partialPassed)).toBe("unverified");

    const missingStage = createDetail([
      { stage: "connection", status: "passed", message: "ok" },
      { stage: "tools", status: "passed", message: "ok" },
    ]);
    expect(mcpTestOutcome("functional-passed", missingStage)).toBe("unverified");
  });

  it("returns 'unverified' for non-functional statuses or null details", () => {
    expect(mcpTestOutcome("initialized", null)).toBe("unverified");
    expect(mcpTestOutcome("connected", null)).toBe("unverified");
    expect(mcpTestOutcome("functional-passed", null)).toBe("unverified");
    expect(mcpTestOutcome("unknown-status", null)).toBe("unverified");
  });
});
