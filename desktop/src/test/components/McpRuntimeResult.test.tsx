import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { McpRuntimeResult } from "../../components/McpRuntimeResult";
import { mcpTestOutcome } from "../../core/mcp-test-state";
import type { RuntimeDetail } from "../../core/model";

function detail(functionStatus: "not-run" | "passed" | "failed"): RuntimeDetail {
  return {
    protocol: "stdio", checkedAt: "2026-09-19T00:00:00Z", toolCount: 2,
    checks: [
      { stage: "connection", status: "passed", message: "已完成握手" },
      { stage: "tools", status: "passed", message: "发现 2 个工具" },
      { stage: "function", status: functionStatus, message: functionStatus === "not-run" ? "需要 Figma 节点链接" : "get_image 结果" },
    ],
  };
}

describe("MCP test evidence", () => {
  it("never presents initialize or tool discovery as functional success", () => {
    expect(mcpTestOutcome("initialized", detail("not-run"))).toBe("unverified");
    expect(mcpTestOutcome("functional-passed", detail("not-run"))).toBe("unverified");
    const markup = renderToStaticMarkup(<McpRuntimeResult detail={detail("not-run")} />);
    expect(markup).toContain("功能调用 · 未验证");
    expect(markup).toContain("需要 Figma 节点链接");
    expect(markup).not.toContain("功能调用 · 通过");
  });

  it("requires actual functional evidence and preserves failure", () => {
    expect(mcpTestOutcome("functional-passed", detail("passed"))).toBe("passed");
    expect(mcpTestOutcome("functional-passed", detail("failed"))).toBe("failed");
    expect(mcpTestOutcome("functional-passed", null)).toBe("unverified");
    const markup = renderToStaticMarkup(<McpRuntimeResult detail={detail("passed")} />);
    expect(markup).toContain("get_image");
    expect(markup).toContain("尚未验证 Agent 内的调用");
    expect(markup).toContain("测试时间");
  });
});
