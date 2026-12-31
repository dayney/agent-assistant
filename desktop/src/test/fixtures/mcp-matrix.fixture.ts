/**
 * 持久化 MCP 二维矩阵测试数据集（仅虚构占位数据，严禁真实密钥）
 *
 * - 7 个已安装国外 Agent 平台（触发 2 页平台列分页：第 1 页 6 列，第 2 页 1 列）
 * - 8 条代表性 MCP 服务（覆盖 STDIO / HTTP / SSE、synced / mismatch / disabled / missing、
 *   原生未导入、项目级 MCP）
 */
import type {
  AgentSummary,
  CapabilityReport,
  GlobalMcpItem,
  McpAdapter,
  WorkspaceSnapshot,
} from "../../core/model";

const EMPTY_CAPABILITIES: CapabilityReport = {
  memory: "full",
  components: {
    rules: "full",
    skills: "full",
    mcp: "full",
    commands: "partial",
    hooks: "partial",
    subagents: "partial",
    workflows: "unsupported",
  },
};

function makeAgent(id: string, name: string, vendor: string): AgentSummary {
  return {
    id,
    name,
    vendor,
    version: "1.0.0",
    health: "good",
    syncState: "synced",
    capabilities: EMPTY_CAPABILITIES,
    lastApplied: "2026-09-19T00:00:00Z",
  };
}

function makeAdapter(
  agent: string,
  syncState: McpAdapter["syncState"],
  status: McpAdapter["status"] = "supported",
  lastRuntimeStatus = "",
): McpAdapter {
  return {
    agent,
    status,
    syncState,
    pushedConfigHash: syncState === "synced" ? "sha256:fixture-match" : syncState === "mismatch" ? "sha256:fixture-old" : "",
    lastRuntimeStatus,
  };
}

export const MCP_MATRIX_FIXTURE_AGENTS: AgentSummary[] = [
  makeAgent("claude", "Claude", "Anthropic"),
  makeAgent("codex", "Codex", "OpenAI"),
  makeAgent("cursor", "Cursor", "Anysphere"),
  makeAgent("antigravity-ide", "Antigravity IDE", "Google"),
  makeAgent("gemini", "Gemini CLI", "Google"),
  makeAgent("windsurf", "Windsurf", "Codeium"),
  makeAgent("opencode", "OpenCode", "OpenCode"),
];

export const MCP_MATRIX_FIXTURE_GLOBAL_ITEMS: GlobalMcpItem[] = [
  {
    id: "global:github",
    name: "GitHub MCP",
    description: "仓库检索、PR 与 Issue 协作",
    transport: "stdio",
    endpoint: "npx -y @modelcontextprotocol/server-github",
    secretRefs: ["${env:GITHUB_PERSONAL_ACCESS_TOKEN}"],
    source: "global",
    scope: "global",
    recipe: "github",
    recipeStatus: "ready",
    credentialState: "configured",
    agents: ["claude", "codex", "cursor", "antigravity-ide"],
    category: "global",
    canPromote: false,
    serverId: "github",
    credentials: [
      {
        key: "GITHUB_PERSONAL_ACCESS_TOKEN",
        source: "environment",
        status: "configured",
        reference: "${env:GITHUB_PERSONAL_ACCESS_TOKEN}",
      },
    ],
    adapters: [
      makeAdapter("claude", "synced", "supported", "functional-passed"),
      makeAdapter("codex", "synced", "supported"),
      makeAdapter("cursor", "synced", "supported"),
      makeAdapter("antigravity-ide", "synced", "supported"),
      makeAdapter("gemini", "missing", "supported"),
    ],
  },
  {
    id: "global:figma-devtools",
    name: "Figma DevTools",
    description: "设计稿节点导出与样式检查",
    transport: "stdio",
    endpoint: "npx -y figma-developer-mcp",
    secretRefs: ["${secret:FIGMA_TOKEN}"],
    source: "global",
    scope: "global",
    recipe: "f2c-mcp",
    recipeStatus: "ready",
    credentialState: "configured",
    agents: ["claude", "cursor", "antigravity-ide"],
    category: "global",
    canPromote: false,
    serverId: "figma-devtools",
    credentials: [
      {
        key: "FIGMA_TOKEN",
        source: "secret-vault",
        status: "configured",
        reference: "${secret:FIGMA_TOKEN}",
      },
    ],
    adapters: [
      makeAdapter("claude", "synced", "supported"),
      makeAdapter("cursor", "mismatch", "supported"),
      makeAdapter("antigravity-ide", "mismatch", "supported"),
      makeAdapter("antigravity-cli", "missing", "supported"),
    ],
  },
  {
    id: "global:linear-remote",
    name: "Linear Remote",
    description: "HTTP 远程任务与迭代查询",
    transport: "http",
    endpoint: "https://mcp.linear.example/http",
    secretRefs: ["${env:LINEAR_API_KEY}"],
    source: "global",
    scope: "global",
    recipe: "linear",
    recipeStatus: "ready",
    credentialState: "configured",
    agents: ["claude", "cursor"],
    category: "global",
    canPromote: false,
    serverId: "linear-remote",
    credentials: [
      {
        key: "LINEAR_API_KEY",
        source: "environment",
        status: "configured",
        reference: "${env:LINEAR_API_KEY}",
      },
    ],
    adapters: [
      makeAdapter("claude", "synced", "supported", "functional-passed"),
      makeAdapter("codex", "disabled", "supported"),
      makeAdapter("cursor", "disabled", "supported"),
      makeAdapter("gemini", "missing", "supported"),
    ],
  },
  {
    id: "global:context7-sse",
    name: "Context7 SSE",
    description: "SSE 实时技术文档检索",
    transport: "sse",
    endpoint: "https://mcp.context7.example/sse",
    secretRefs: [],
    source: "global",
    scope: "global",
    recipe: "context7",
    recipeStatus: "ready",
    credentialState: "not-required",
    agents: [],
    category: "global",
    canPromote: false,
    serverId: "context7-sse",
    credentials: [],
    adapters: [
      makeAdapter("claude", "disabled", "supported"),
      makeAdapter("cursor", "disabled", "supported"),
    ],
  },
  {
    id: "global:playwright",
    name: "Playwright",
    description: "浏览器自动化与端到端校验",
    transport: "stdio",
    endpoint: "npx -y @playwright/mcp",
    secretRefs: [],
    source: "global",
    scope: "global",
    recipe: "playwright",
    recipeStatus: "ready",
    credentialState: "not-required",
    agents: ["windsurf", "opencode"],
    category: "global",
    canPromote: false,
    serverId: "playwright",
    credentials: [],
    adapters: [
      makeAdapter("windsurf", "synced", "supported"),
      makeAdapter("opencode", "synced", "supported"),
    ],
  },
  {
    id: "global:filesystem",
    name: "Filesystem",
    description: "受控本地工作区文件访问",
    transport: "stdio",
    endpoint: "npx -y @modelcontextprotocol/server-filesystem",
    secretRefs: [],
    source: "global",
    scope: "global",
    recipe: "filesystem",
    recipeStatus: "ready",
    credentialState: "not-required",
    agents: [],
    category: "global",
    canPromote: false,
    serverId: "filesystem",
    credentials: [],
    adapters: [
      makeAdapter("claude", "missing", "supported"),
      makeAdapter("codex", "missing", "supported"),
    ],
  },
];

export const MCP_MATRIX_FIXTURE_NATIVE_ITEMS: GlobalMcpItem[] = [
  {
    id: "native:native-sqlite",
    name: "Native SQLite",
    description: "仅在 Cursor 原生配置中发现的本地 SQLite MCP",
    transport: "stdio",
    endpoint: "uvx mcp-server-sqlite --db ./fixture.db",
    secretRefs: [],
    source: "agent",
    scope: "agent",
    recipe: "sqlite",
    recipeStatus: "ready",
    credentialState: "not-required",
    agents: ["cursor"],
    category: "agent",
    canPromote: true,
    serverId: "native-sqlite",
    credentials: [],
    adapters: [makeAdapter("cursor", "synced", "native")],
  },
];

export function createMcpMatrixFixtureSnapshot(): WorkspaceSnapshot {
  return {
    schemaVersion: 1,
    mode: "real",
    generatedAt: "2026-09-19T12:00:00Z",
    metrics: {
      agents: MCP_MATRIX_FIXTURE_AGENTS.length,
      projects: 1,
      components: 8,
      attention: 1,
    },
    global: {
      canonicalState: "ready",
      canonicalPath: "~/.agent-assistant",
      rules: [],
      nativeRules: [],
      mcp: MCP_MATRIX_FIXTURE_GLOBAL_ITEMS.map((item) => ({
        ...item,
        adapters: item.adapters.map((adapter) => ({ ...adapter })),
        credentials: item.credentials.map((credential) => ({ ...credential })),
      })),
      nativeMcpItems: MCP_MATRIX_FIXTURE_NATIVE_ITEMS.map((item) => ({
        ...item,
        adapters: item.adapters.map((adapter) => ({ ...adapter })),
        credentials: item.credentials.map((credential) => ({ ...credential })),
      })),
      nativeMcp: [
        { agent: "claude", path: "~/.claude.json", state: "parsed", reason: "", serverCount: 3 },
        { agent: "codex", path: "~/.codex/config.toml", state: "parsed", reason: "", serverCount: 1 },
        { agent: "cursor", path: "~/.cursor/mcp.json", state: "parsed", reason: "", serverCount: 3 },
        { agent: "antigravity-ide", path: "~/.gemini/config/mcp_config.json", state: "parsed", reason: "", serverCount: 2 },
        { agent: "antigravity", path: "~/.gemini/antigravity/mcp_config.json", state: "unverified", reason: "共享链接未核实", serverCount: 0 },
        { agent: "gemini", path: "~/.gemini/settings.json", state: "parsed", reason: "", serverCount: 0 },
        { agent: "windsurf", path: "~/.codeium/windsurf/mcp_config.json", state: "parsed", reason: "", serverCount: 1 },
        { agent: "opencode", path: "~/.config/opencode/opencode.json", state: "parsed", reason: "", serverCount: 1 },
      ],
      skills: 0,
      nativeSkills: [],
      hooks: 0,
      nativeHooks: [],
      subagents: 0,
      nativeSubagents: [],
      workflows: 0,
      nativeWorkflows: [],
    },
    agents: MCP_MATRIX_FIXTURE_AGENTS.map((agent) => ({ ...agent })),
    projects: [
      {
        id: "proj-fixture",
        name: "fixture-app",
        path: "/tmp/fixture-app",
        profile: "Desktop",
        stack: ["TypeScript", "React"],
        agents: ["claude", "cursor"],
        mcp: [
          {
            id: "project-docs",
            name: "Project Docs",
            transport: "http",
            endpoint: "https://docs.fixture.example/mcp",
            secretRefs: [],
            recipe: "docs",
            recipeStatus: "ready",
            credentialState: "not-required",
            credentials: [],
            adapters: [makeAdapter("claude", "synced", "project")],
          },
        ],
        syncState: "discovered",
        updatedAt: "2026-09-19T12:00:00Z",
      },
    ],
    activity: [],
  };
}
