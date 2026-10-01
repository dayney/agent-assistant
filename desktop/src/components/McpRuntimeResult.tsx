import type { RuntimeDetail } from "../core/model";

const stageLabels = { connection: "连接", tools: "工具发现", function: "功能调用" };
const statusLabels = { passed: "通过", failed: "失败", "not-run": "未验证" };

export function McpRuntimeResult({ detail }: { detail: RuntimeDetail }) {
  return (
    <div className="mcp-adapter-runtime-detail" role="status" aria-live="polite">
      <div className="mcp-runtime-header">
        <strong>本次测试结果（{detail.protocol}）</strong>
        {detail.latencyMs != null && <span>{detail.latencyMs}ms</span>}
      </div>
      <p className="panel-note">使用该 Agent 的原生配置启动 MCP；尚未验证 Agent 内的调用。</p>
      {detail.checkedAt && <div className="mcp-runtime-item">
        <span>测试时间：</span><time dateTime={detail.checkedAt}>{new Date(detail.checkedAt).toLocaleString()}</time>
      </div>}
      {detail.serverName && <div className="mcp-runtime-item"><span>服务：</span><code>{detail.serverName}</code></div>}
      {detail.checks.map((check) => (
        <div className="mcp-runtime-check" key={check.stage}>
          <strong>{stageLabels[check.stage]} · {statusLabels[check.status]}</strong>
          <span>{check.message}</span>
        </div>
      ))}
    </div>
  );
}
