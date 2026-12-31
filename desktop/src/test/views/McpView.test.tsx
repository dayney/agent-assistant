import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { CoreClient } from "../../core/client";
import {
  buildCreateMcpRequest,
  buildMcpCatalog,
  discoverInstalledPlatforms,
  executeMatrixCellAction,
  filterMatrixRows,
  loadHiddenPlatforms,
  paginateColumns,
  resolveMatrixCell,
  saveHiddenPlatforms,
  type StorageLike,
} from "../../core/mcp-matrix";
import { AgentAdapterRow, McpCreateModal, McpMatrixCell, McpRowDrawer, McpView } from "../../views/McpView";
import { createMcpMatrixFixtureSnapshot } from "../fixtures/mcp-matrix.fixture";

function createMockClient(overrides: Partial<CoreClient> = {}): CoreClient {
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
    promoteProjectMcp: vi.fn().mockResolvedValue({ id: "project-docs", path: "~/.agent-assistant/mcp/project-docs.toml", status: "promoted" }),
    promoteNativeMcp: vi.fn().mockResolvedValue({ id: "native-sqlite", path: "~/.agent-assistant/mcp/native-sqlite.toml", status: "promoted" }),
    importNativeMcpForce: vi.fn(),
    createGlobalMcp: vi.fn().mockResolvedValue({ id: "new-mcp", path: "~/.agent-assistant/mcp/new-mcp.toml" }),
    saveGlobalMcp: vi.fn(),
    pushMcpToAgent: vi.fn().mockResolvedValue({
      agent: "claude",
      path: "~/.claude.json",
      physicalPath: "/tmp/.claude.json",
      sharedTargetId: "",
      status: "written",
    }),
    removeMcpFromAgent: vi.fn().mockResolvedValue({
      agent: "claude",
      path: "~/.claude.json",
      physicalPath: "/tmp/.claude.json",
      status: "disabled",
    }),
    verifyMcpInAgent: vi.fn(),
    ...overrides,
  };
}

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

describe("MCP matrix platform columns & pagination", () => {
  it("lists only installed foreign platforms, merges Antigravity group, excludes domestic agents, and paginates 6/page", () => {
    const snapshot = createMcpMatrixFixtureSnapshot();
    snapshot.agents.push({
      ...snapshot.agents[0],
      id: "codebuddy",
      name: "CodeBuddy",
    });

    const columns = discoverInstalledPlatforms(snapshot);
    expect(columns.map((c) => c.id)).toEqual([
      "claude",
      "codex",
      "cursor",
      "antigravity",
      "gemini",
      "windsurf",
      "opencode",
    ]);
    expect(columns.some((c) => c.id === "codebuddy")).toBe(false);

    const antigravity = columns.find((c) => c.id === "antigravity")!;
    expect(antigravity.sharedGroup).toBe(true);
    expect(antigravity.writeAgent).toBe("antigravity-ide");

    const page1 = paginateColumns(columns, 1);
    const page2 = paginateColumns(columns, 2);
    expect(page1.totalPages).toBe(2);
    expect(page1.visibleColumns).toHaveLength(6);
    expect(page2.visibleColumns.map((c) => c.id)).toEqual(["opencode"]);
  });

  it("persists hidden platform columns in storage and hides them from visible columns", () => {
    const storage = createMemoryStorage();
    const snapshot = createMcpMatrixFixtureSnapshot();
    const allColumns = discoverInstalledPlatforms(snapshot);

    saveHiddenPlatforms(["windsurf", "gemini"], storage);
    const hidden = loadHiddenPlatforms(storage);
    const active = allColumns.filter((col) => !hidden.includes(col.id));

    expect(hidden).toEqual(["windsurf", "gemini"]);
    expect(active.some((c) => c.id === "windsurf")).toBe(false);
    expect(active.some((c) => c.id === "gemini")).toBe(false);
    expect(paginateColumns(active, 1).totalPages).toBe(1);
  });
});

describe("MCP matrix rendering & 4 cell states", () => {
  it("renders workbench chrome, stats tabs, scope pills, legend, and page 1/2 pagination", () => {
    const snapshot = createMcpMatrixFixtureSnapshot();
    const markup = renderToStaticMarkup(
      <McpView snapshot={snapshot} client={createMockClient()} onSnapshotRefresh={vi.fn()} />,
    );

    expect(markup).toContain("MCP 服务");
    expect(markup).toContain("刷新");
    expect(markup).toContain("添加服务");
    expect(markup).toContain("全部");
    expect(markup).toContain("已启用");
    expect(markup).toContain("未启用");
    expect(markup).toContain("差异");
    expect(markup).toContain("列设置");
    expect(markup).toContain("平台列设置 1 / 2");
    expect(markup).toContain("GitHub MCP");
    expect(markup).toContain("Figma DevTools");
    expect(markup).toContain("Linear Remote");
    expect(markup).toContain("Context7 SSE");
    expect(markup).toContain("Native SQLite");
    expect(markup).toContain("Project Docs");
    expect(markup).toContain("转全局");
    expect(markup).toContain("本机 MCP 来源");
    expect(markup).toContain("差异 · 3 个平台");
    expect(markup).not.toContain("CodeBuddy");
  });

  it("renders all 4 explicit matrix cell states accurately", () => {
    const snapshot = createMcpMatrixFixtureSnapshot();
    const rows = buildMcpCatalog(snapshot);
    const columns = discoverInstalledPlatforms(snapshot);
    const claude = columns.find((c) => c.id === "claude")!;
    const cursor = columns.find((c) => c.id === "cursor")!;
    const gemini = columns.find((c) => c.id === "gemini")!;

    const github = rows.find((r) => r.serverId === "github")!;
    const figma = rows.find((r) => r.serverId === "figma-devtools")!;
    const linear = rows.find((r) => r.serverId === "linear-remote")!;

    const syncedHtml = renderToStaticMarkup(
      <McpMatrixCell rowName={github.name} column={claude} cell={resolveMatrixCell(github, claude)} busy={false} onToggle={vi.fn()} onInspectMismatch={vi.fn()} />,
    );
    const mismatchHtml = renderToStaticMarkup(
      <McpMatrixCell rowName={figma.name} column={cursor} cell={resolveMatrixCell(figma, cursor)} busy={false} onToggle={vi.fn()} onInspectMismatch={vi.fn()} />,
    );
    const disabledHtml = renderToStaticMarkup(
      <McpMatrixCell rowName={linear.name} column={cursor} cell={resolveMatrixCell(linear, cursor)} busy={false} onToggle={vi.fn()} onInspectMismatch={vi.fn()} />,
    );
    const missingHtml = renderToStaticMarkup(
      <McpMatrixCell rowName={github.name} column={gemini} cell={resolveMatrixCell(github, gemini)} busy={false} onToggle={vi.fn()} onInspectMismatch={vi.fn()} />,
    );

    expect(syncedHtml).toContain('aria-checked="true"');
    expect(syncedHtml).toContain("mcp-switch is-on");
    expect(syncedHtml).not.toContain("mcp-cell-diff-dot");

    expect(mismatchHtml).toContain('aria-checked="true"');
    expect(mismatchHtml).toContain("mcp-cell-diff-dot");

    expect(disabledHtml).toContain('aria-checked="false"');
    expect(disabledHtml).toContain("mcp-switch is-off");

    expect(missingHtml).toContain("mcp-cell-add");
  });
});

describe("MCP matrix filtering & actions", () => {
  it("filters by enable tab, scope, search query, platform dropdown, and mismatch toggle", () => {
    const snapshot = createMcpMatrixFixtureSnapshot();
    const rows = buildMcpCatalog(snapshot);
    const columns = discoverInstalledPlatforms(snapshot);

    expect(filterMatrixRows(rows, columns, { enableFilter: "all", scopeFilter: "all", query: "", platformFilter: "all", onlyMismatch: false })).toHaveLength(8);
    expect(filterMatrixRows(rows, columns, { enableFilter: "enabled", scopeFilter: "all", query: "", platformFilter: "all", onlyMismatch: false })).toHaveLength(6);
    expect(filterMatrixRows(rows, columns, { enableFilter: "disabled", scopeFilter: "all", query: "", platformFilter: "all", onlyMismatch: false }).map((r) => r.serverId)).toEqual(["context7-sse", "filesystem"]);
    expect(filterMatrixRows(rows, columns, { enableFilter: "all", scopeFilter: "all", query: "", platformFilter: "all", onlyMismatch: true }).map((r) => r.serverId)).toEqual(["figma-devtools"]);
    expect(filterMatrixRows(rows, columns, { enableFilter: "all", scopeFilter: "project", query: "", platformFilter: "all", onlyMismatch: false }).map((r) => r.serverId)).toEqual(["project-docs"]);
    expect(filterMatrixRows(rows, columns, { enableFilter: "all", scopeFilter: "agent", query: "", platformFilter: "all", onlyMismatch: false }).map((r) => r.serverId)).toEqual(["native-sqlite"]);
    expect(filterMatrixRows(rows, columns, { enableFilter: "all", scopeFilter: "all", query: "linear", platformFilter: "all", onlyMismatch: false }).map((r) => r.serverId)).toEqual(["linear-remote"]);
    expect(filterMatrixRows(rows, columns, { enableFilter: "all", scopeFilter: "all", query: "", platformFilter: "opencode", onlyMismatch: false }).map((r) => r.serverId)).toEqual(["playwright"]);
  });

  it("wires +, synced, disabled, and unpromoted cell actions to the right CoreClient methods", async () => {
    const snapshot = createMcpMatrixFixtureSnapshot();
    const rows = buildMcpCatalog(snapshot);
    const columns = discoverInstalledPlatforms(snapshot);
    const client = createMockClient();

    const claude = columns.find((c) => c.id === "claude")!;
    const cursor = columns.find((c) => c.id === "cursor")!;
    const gemini = columns.find((c) => c.id === "gemini")!;

    const github = rows.find((r) => r.serverId === "github")!;
    const linear = rows.find((r) => r.serverId === "linear-remote")!;
    const nativeSqlite = rows.find((r) => r.serverId === "native-sqlite")!;
    const projectDocs = rows.find((r) => r.serverId === "project-docs")!;

    // missing (+) -> pushMcpToAgent
    await executeMatrixCellAction(client, github, resolveMatrixCell(github, gemini));
    expect(client.pushMcpToAgent).toHaveBeenCalledWith({ mcpId: "github", agent: "gemini" });

    // synced switch -> removeMcpFromAgent
    await executeMatrixCellAction(client, github, resolveMatrixCell(github, claude));
    expect(client.removeMcpFromAgent).toHaveBeenCalledWith({ mcpId: "github", agent: "claude" });

    // disabled switch -> pushMcpToAgent (re-enable)
    await executeMatrixCellAction(client, linear, resolveMatrixCell(linear, cursor));
    expect(client.pushMcpToAgent).toHaveBeenCalledWith({ mcpId: "linear-remote", agent: "cursor" });

    // unpromoted native item missing (+) -> promoteNativeMcp then pushMcpToAgent
    await executeMatrixCellAction(client, nativeSqlite, resolveMatrixCell(nativeSqlite, claude));
    expect(client.promoteNativeMcp).toHaveBeenCalledWith("cursor", "native-sqlite");
    expect(client.pushMcpToAgent).toHaveBeenCalledWith({ mcpId: "native-sqlite", agent: "claude" });

    // unpromoted project item missing (+) -> promoteProjectMcp then pushMcpToAgent
    await executeMatrixCellAction(client, projectDocs, resolveMatrixCell(projectDocs, cursor));
    expect(client.promoteProjectMcp).toHaveBeenCalledWith("/tmp/fixture-app", "project-docs");
    expect(client.pushMcpToAgent).toHaveBeenCalledWith({ mcpId: "project-docs", agent: "cursor" });
  });
});

describe("MCP create modal & payload validation", () => {
  it("renders STDIO/HTTP/SSE modal and builds validated createGlobalMcp requests", async () => {
    const client = createMockClient();
    const modalHtml = renderToStaticMarkup(
      <McpCreateModal client={client} onCreated={vi.fn()} onClose={vi.fn()} />,
    );

    expect(modalHtml).toContain("添加 MCP 服务");
    expect(modalHtml).toContain("STDIO");
    expect(modalHtml).toContain("HTTP");
    expect(modalHtml).toContain("SSE");
    expect(modalHtml).toContain("环境变量 (Env)");

    const stdioPayload = buildCreateMcpRequest({
      mcpId: " memory ",
      name: "Memory Server",
      description: "本地记忆库",
      transport: "stdio",
      command: "npx",
      argsText: "-y\n@modelcontextprotocol/server-memory",
      url: "",
      recipe: "",
      envPairs: [{ key: "MEM_MODE", value: "local" }, { key: "", value: "ignored" }],
      headerPairs: [],
    });
    expect(stdioPayload).toEqual({
      mcpId: "memory",
      name: "Memory Server",
      description: "本地记忆库",
      transport: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-memory"],
      url: "",
      env: { MEM_MODE: "local" },
      headers: {},
      recipe: "",
    });
    await client.createGlobalMcp(stdioPayload);
    expect(client.createGlobalMcp).toHaveBeenCalledWith(stdioPayload);

    const httpPayload = buildCreateMcpRequest({
      mcpId: "remote-http",
      name: "",
      description: "",
      transport: "http",
      command: "",
      argsText: "",
      url: "https://mcp.example/http",
      recipe: "remote",
      envPairs: [],
      headerPairs: [{ key: "Authorization", value: "Bearer ${env:API_TOKEN}" }],
    });
    expect(httpPayload.name).toBe("remote-http");
    expect(httpPayload.headers).toEqual({ Authorization: "Bearer ${env:API_TOKEN}" });

    expect(() =>
      buildCreateMcpRequest({
        mcpId: "bad-stdio",
        name: "Bad",
        description: "",
        transport: "stdio",
        command: "",
        argsText: "",
        url: "",
        recipe: "",
        envPairs: [],
        headerPairs: [],
      }),
    ).toThrow("STDIO 服务必须填写启动命令");
  });
});

describe("MCP drawer & runtime protocol fix", () => {
  it("preserves credentials, runtime checks, and derives HTTP protocol instead of hardcoding stdio", () => {
    const snapshot = createMcpMatrixFixtureSnapshot();
    const rows = buildMcpCatalog(snapshot);
    const linear = rows.find((r) => r.serverId === "linear-remote")!;
    const client = createMockClient();

    const drawerHtml = renderToStaticMarkup(
      <McpRowDrawer
        row={linear}
        promoting={null}
        operationKey="global:linear-remote"
        client={client}
        onPromote={vi.fn()}
        onSaved={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(drawerHtml).toContain("LINEAR_API_KEY");
    expect(drawerHtml).toContain("${env:LINEAR_API_KEY}");
    expect(drawerHtml).toContain("HTTP");
    expect(drawerHtml).toContain("功能调用通过");

    const httpAdapterHtml = renderToStaticMarkup(
      <AgentAdapterRow
        mcpId="linear-remote"
        transport="http"
        testTarget=""
        configurationVersion="v1"
        adapter={linear.adapters[0]}
        client={client}
        onSnapshotRefresh={vi.fn()}
      />,
    );
    expect(httpAdapterHtml).toContain("http");
    expect(httpAdapterHtml).not.toContain("(stdio)");
  });
});
