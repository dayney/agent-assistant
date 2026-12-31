/**
 * ProvenanceChain — 配置来源链路可视化组件
 *
 * 以步骤节点 + 连线的形式，将配置的继承链路（全局 → Agent → 项目 → 已渲染）
 * 从左到右呈现出来，并高亮当前所在的层级节点。
 *
 * 使用场景：展示在全局视图侧边栏中，帮助用户理解"当前配置处于哪个层级"以及
 * 配置是如何从全局母版一路覆盖到最终渲染文件的。
 */
import type { ScopeKind } from "../core/model";

/** 四个层级节点的中文显示标签 */
const labels: Record<ScopeKind, string> = {
  global: "全局",
  agent: "Agent",
  project: "项目",
  rendered: "已渲染",
};

/**
 * 配置来源链路组件
 * @param active 当前激活（高亮）的层级节点，默认为最末尾的 "rendered"
 *               activeIndex 之前（含当前）的所有节点都会被高亮，表示"配置已流经此处"
 */
export function ProvenanceChain({
  active = "rendered",
}: {
  active?: ScopeKind;
}) {
  // 四个固定层级，顺序代表配置继承的方向：global → agent → project → rendered
  const scopes: ScopeKind[] = ["global", "agent", "project", "rendered"];
  const activeIndex = scopes.indexOf(active);

  return (
    <div className="provenance-chain" aria-label="配置来源链">
      {scopes.map((scope, index) => (
        <span className="provenance-step" key={scope}>
          {/* 节点圆点：activeIndex 以内的节点加 is-active 高亮样式 */}
          <span
            className={
              index <= activeIndex
                ? "provenance-node is-active"
                : "provenance-node"
            }
          />
          {/* 节点标签文字 */}
          <span>{labels[scope]}</span>
          {/* 节点之间的连接线（最后一个节点后不渲染） */}
          {index < scopes.length - 1 && (
            <span className="provenance-line" aria-hidden="true" />
          )}
        </span>
      ))}
    </div>
  );
}
