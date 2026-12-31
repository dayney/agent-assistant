import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { CoreClient } from "../../core/client";
import type { WorkspaceSnapshot } from "../../core/model";
import { GlobalView } from "../../views/GlobalView";

function createSnapshot(
  overrides: Partial<WorkspaceSnapshot["global"]> = {},
): WorkspaceSnapshot {
  return {
    schemaVersion: 1,
    mode: "real",
    generatedAt: "2026-09-19T00:00:00Z",
    metrics: {
      agents: 0,
      projects: 0,
      components: 0,
      attention: 0,
    },
    global: {
      canonicalState: "ready",
      canonicalPath: "~/.agent-assistant",
      rules: [],
      nativeRules: [],
      mcp: [],
      nativeMcpItems: [],
      nativeMcp: [],
      skills: 0,
      nativeSkills: [],
      hooks: 0,
      nativeHooks: [],
      subagents: 0,
      nativeSubagents: [],
      workflows: 0,
      nativeWorkflows: [],
      ...overrides,
    },
    agents: [],
    projects: [],
    activity: [],
  };
}

function createMockClient(): CoreClient {
  return {
    getSnapshot: vi.fn(),
    previewApply: vi.fn(),
    getRules: vi.fn(),
    previewNativeRule: vi.fn(),
    saveRule: vi.fn(),
    syncRules: vi.fn(),
    importNativeRule: vi.fn(),
    importProject: vi.fn(),
    analyzeProjectRules: vi.fn(),
    promoteProjectMcp: vi.fn(),
    promoteNativeMcp: vi.fn(),
    importNativeMcpForce: vi.fn(),
    saveGlobalMcp: vi.fn(),
    pushMcpToAgent: vi.fn(),
    verifyMcpInAgent: vi.fn(),
  };
}

function renderGlobalView(
  view: "skills" | "workflows" | "hooks" | "subagents",
  snapshot: WorkspaceSnapshot,
): string {
  return renderToStaticMarkup(
    <GlobalView
      view={view}
      snapshot={snapshot}
      client={createMockClient()}
      onSnapshotRefresh={vi.fn()}
      onNavigateToProjects={vi.fn()}
    />,
  );
}

describe("GlobalView Skills", () => {
  it("renders native skill sources, orders discovered entries first, and hides demo hints", () => {
    const snapshot = createSnapshot({
      skills: 1,
      nativeSkills: [
        { agent: "codex", path: "~/.codex/skills", state: "missing", reason: "未找到目录", items: [] },
        { agent: "antigravity-ide", path: "~/.gemini/antigravity/skills", state: "partial", reason: "部分异常", items: [
          { name: "deploy", path: "~/.gemini/antigravity/skills/deploy", state: "present" },
          { name: "bad-link", path: "~/.gemini/antigravity/skills/bad-link", state: "unsafe" },
        ] },
        { agent: "cursor", path: "~/.cursor/skills", state: "empty", reason: "空目录", items: [] },
      ],
    });

    const markup = renderGlobalView("skills", snapshot);

    expect(markup).toContain("母版 1 个");
    expect(markup).toContain("本机技能目录");
    expect(markup).toContain("1 个来源条目");
    expect(markup).toContain("1 个已发现 · 有异常");
    expect(markup).toContain("不安全路径");
    expect(markup).toContain("未找到");
    expect(markup).toContain("空目录");
    expect(markup).not.toContain("演示示例");
    expect(markup.indexOf("~/.gemini/antigravity/skills")).toBeLessThan(markup.indexOf("~/.codex/skills"));
  });

  it("handles empty skill sources and unreadable paths", () => {
    expect(renderGlobalView("skills", createSnapshot())).toContain("暂未检测到来源记录");

    const markup = renderGlobalView(
      "skills",
      createSnapshot({
        nativeSkills: [
          { agent: "antigravity", path: "", state: "unavailable", reason: "无专属目录", items: [] },
          { agent: "claude", path: "~/.claude/skills", state: "unreadable", reason: "权限不足", items: [] },
        ],
      }),
    );

    expect(markup).toContain("0 个来源条目");
    expect(markup).toContain("无专属目录");
    expect(markup).toContain("无法读取");
    expect(markup).toContain("权限不足");
  });
});

describe("GlobalView Workflows", () => {
  it("lists workflows separately and excludes empty files from discovered counts", () => {
    const snapshot = createSnapshot({
      nativeWorkflows: [
        {
          agent: "antigravity-ide",
          path: "~/.gemini/antigravity/global_workflows",
          state: "present",
          reason: "",
          items: [
            { name: "review.md", path: "~/.gemini/antigravity/global_workflows/review.md", state: "present" },
            { name: "draft.md", path: "~/.gemini/antigravity/global_workflows/draft.md", state: "empty" },
          ],
        },
        { agent: "antigravity", path: "", state: "unavailable", reason: "没有已核实的独立 Workflow 路径", items: [] },
        { agent: "antigravity-cli", path: "~/other-workflows", state: "empty", reason: "没有 Markdown 文件", items: [] },
      ],
    });

    const markup = renderGlobalView("workflows", snapshot);

    expect(markup).toContain("本机 Workflow 来源");
    expect(markup).toContain("1 个文件");
    expect(markup).toContain("1 个已发现");
    expect(markup).toContain("review.md");
    expect(markup).toContain("draft.md");
    expect(markup).toContain("空文件");
    expect(markup).toContain("无独立目录");
    expect(markup).toContain("没有 Workflow 文件");
    expect(markup).not.toContain("2 个已发现");
    expect(markup).not.toContain("演示示例");
    expect(markup).not.toContain("尚未进入当前迭代");
  });

  it("handles empty workflow inventory", () => {
    expect(renderGlobalView("workflows", createSnapshot())).toContain("暂未检测到来源记录");
  });
});

describe("GlobalView Hooks", () => {
  it("renders hooks read-only inventory, deduplicates shared physical paths, and separates statuses", () => {
    const snapshot = createSnapshot({
      hooks: 2,
      nativeHooks: [
        { agent: "claude", path: "~/.claude/settings.json", state: "no-hooks", reason: "配置文件没有 Hook 定义" },
        { agent: "gemini", path: "~/.gemini/settings.json", state: "invalid", reason: "配置文件格式无效" },
        { agent: "codex", path: "", state: "unavailable", reason: "无已核实的用户级 Hook 配置路径" },
        { agent: "cursor", path: "~/.cursor/hooks.json", state: "missing", reason: "未找到文件" },
        { agent: "antigravity", path: "~/.gemini/config/hooks.json", state: "present", reason: "仅发现 Hook 文件，定义与命令尚未核对" },
        { agent: "antigravity-ide", path: "~/.gemini/config/hooks.json", state: "present", reason: "仅发现 Hook 文件，定义与命令尚未核对" },
        { agent: "antigravity-cli", path: "~/.gemini/antigravity-cli/settings.json", state: "unverified", reason: "配置文件存在，Hooks 字段尚未核对" },
      ],
    });

    const markup = renderGlobalView("hooks", snapshot);

    expect(markup).toContain("母版 2 个");
    expect(markup).toContain("本机 Hook 来源");
    expect(markup).toContain("1 处已发现 · 1 处待核实");
    expect(markup).toContain("Antigravity");
    expect(markup).toContain("Antigravity IDE");
    expect(markup).toContain("Antigravity CLI");
    expect(markup).toContain("已发现 · 未核对");
    expect(markup).toContain("已发现 · 待核实");
    expect(markup).toContain("无 Hook 定义");
    expect(markup).toContain("格式无效");
    expect(markup).toContain("无已核实路径");
    expect(markup).toContain("未找到");
    expect(markup).toContain("Canonical source");
    expect(markup).not.toContain("2 处已发现");
    expect(markup).not.toContain("尚未进入当前迭代");
    expect(markup.indexOf("~/.gemini/config/hooks.json")).toBeLessThan(markup.indexOf("~/.claude/settings.json"));
  });

  it("handles oversized, empty, unsafe, unreadable states and empty list", () => {
    expect(renderGlobalView("hooks", createSnapshot())).toContain("暂未检测到来源记录");

    const markup = renderGlobalView(
      "hooks",
      createSnapshot({
        nativeHooks: [
          { agent: "claude", path: "~/.claude/settings.json", state: "oversized", reason: "超过 1 MiB 扫描上限" },
          { agent: "gemini", path: "~/.gemini/settings.json", state: "empty", reason: "文件为空" },
          { agent: "cursor", path: "~/.cursor/hooks.json", state: "unsafe", reason: "文件含符号链接，未读取" },
          { agent: "antigravity-cli", path: "~/.gemini/antigravity-cli/plugins", state: "unreadable", reason: "无法列出 CLI 插件目录" },
        ],
      }),
    );

    expect(markup).toContain("0 处已发现");
    expect(markup).toContain("超过扫描上限");
    expect(markup).toContain("空文件");
    expect(markup).toContain("不安全路径");
    expect(markup).toContain("无法读取");
  });
});

describe("GlobalView Subagents", () => {
  it("lists shared Antigravity definitions, unverified IDE target, and missing compatibility paths", () => {
    const snapshot = createSnapshot({
      subagents: 1,
      nativeSubagents: [
        { agent: "antigravity-ide", path: "", state: "unavailable", reason: "未核实 IDE 独立的全局 Subagent 目录", items: [] },
        { agent: "cursor", path: "~/.codex/agents", state: "missing", reason: "未找到目录", items: [] },
        {
          agent: "antigravity",
          path: "~/.gemini/config/agents",
          state: "present",
          reason: "",
          items: [
            { name: "reviewer.md", path: "~/.gemini/config/agents/reviewer.md", state: "present" },
            { name: "broken.md", path: "~/.gemini/config/agents/broken.md", state: "unreadable" },
          ],
        },
        {
          agent: "antigravity-cli",
          path: "~/.gemini/config/agents",
          state: "present",
          reason: "",
          items: [
            { name: "reviewer.md", path: "~/.gemini/config/agents/reviewer.md", state: "present" },
          ],
        },
      ],
    });

    const markup = renderGlobalView("subagents", snapshot);

    expect(markup).toContain("母版 1 个");
    expect(markup).toContain("本机 Subagent 来源");
    expect(markup).toContain("2 个来源条目");
    expect(markup).toContain("Antigravity");
    expect(markup).toContain("Antigravity CLI");
    expect(markup).toContain("Antigravity IDE");
    expect(markup).toContain("无已核实目录");
    expect(markup).toContain("~/.codex/agents");
    expect(markup).toContain("未找到");
    expect(markup).toContain("reviewer.md");
    expect(markup).toContain("broken.md");
    expect(markup).toContain("无法读取");
    expect(markup).toContain("Canonical source");
    expect(markup).not.toContain("尚未进入当前迭代");
    expect(markup.indexOf("~/.gemini/config/agents")).toBeLessThan(markup.indexOf("~/.codex/agents"));
  });

  it("handles empty subagent inventory and empty/unsafe sources", () => {
    expect(renderGlobalView("subagents", createSnapshot())).toContain("暂未检测到来源记录");

    const markup = renderGlobalView(
      "subagents",
      createSnapshot({
        nativeSubagents: [
          { agent: "claude", path: "~/.claude/agents", state: "empty", reason: "无定义文件", items: [] },
          { agent: "cursor", path: "~/.cursor/agents", state: "unsafe", reason: "含符号链接", items: [] },
        ],
      }),
    );

    expect(markup).toContain("0 个来源条目");
    expect(markup).toContain("没有 Subagent 文件");
    expect(markup).toContain("无法安全读取");
  });
});
