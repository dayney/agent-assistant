/**
 * MCP 运行时测试详情面板组件
 * 展示 MCP 进程启动、协议握手、延迟以及各测试阶段（连接、工具发现、功能调用）的执行结果
 */
import type { RuntimeDetail } from "../core/model";

/** 各测试阶段的中文标签映射 */
const stageLabels = { connection: "连接", tools: "工具发现", function: "功能调用" };
/** 各测试状态的中文标签映射 */
const statusLabels = { passed: "通过", failed: "失败", "not-run": "未验证" };

/**
 * 渲染单个 MCP 运行时的测试报告面板
 * @param detail 运行时测试详细数据（包含响应耗时、服务名、分阶段检测详情等）
 */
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
