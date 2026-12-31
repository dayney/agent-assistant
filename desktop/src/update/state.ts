/**
 * update/state.ts — 更新流程状态机（Reducer 模式）
 *
 * 采用 Redux 风格的纯函数状态机管理更新流程的完整生命周期。
 * 所有状态变更均通过 UpdateEvent 触发，没有副作用，方便单元测试。
 *
 * 对外同时重新导出 model.ts 中的核心类型，使外部模块只需从此文件单一导入即可。
 *
 * 状态流转图：
 *   idle → (version-loaded) → idle
 *   idle → (check-started) → checking
 *   checking → (check-succeeded: has candidate) → available
 *   checking → (check-succeeded: no candidate) → up-to-date
 *   checking/available → (failed) → error
 *   available → (download-started) → downloading
 *   downloading → (download-progress) → downloading
 *   downloading → (download-succeeded) → ready
 *   any → (dismissed) → dismissed
 *   any → (failed) → error
 */
import type {
  UpdateCandidate,
  UpdateProgress,
  UpdateState,
} from "./model";

// 对外透传 model 中的核心类型，简化外部导入路径
export type { UpdateCandidate, UpdateProgress, UpdateState } from "./model";

/**
 * 更新流程事件联合类型（状态机的输入）
 * 每个 type 对应一个状态迁移：
 *  - version-loaded：应用启动时异步读取到当前版本号
 *  - check-started：开始向服务器查询更新
 *  - check-succeeded：查询完成（candidate=null 表示无更新）
 *  - download-started：用户确认，开始下载安装包
 *  - download-progress：下载进度实时回报
 *  - download-succeeded：安装包下载并校验完成
 *  - dismissed：用户本次会话关闭了更新提示
 *  - failed：任意阶段发生错误
 */
export type UpdateEvent =
  | { type: "version-loaded"; version: string }
  | { type: "check-started" }
  | { type: "check-succeeded"; candidate: UpdateCandidate | null }
  | { type: "download-started" }
  | { type: "download-progress"; progress: UpdateProgress }
  | { type: "download-succeeded" }
  | { type: "dismissed" }
  | { type: "failed"; error: string };

/**
 * 生成初始更新状态（用于 useReducer 的 init 函数）
 * @param currentVersion 应用当前版本号（来自 package.json 或 Tauri API）
 */
export function createInitialUpdateState(currentVersion: string): UpdateState {
  return {
    status: "idle",
    currentVersion,
    candidate: null,
    progress: null,
    error: null,
  };
}

/**
 * 纯函数状态机：根据当前状态和事件推导下一个状态
 * 供 React useReducer 使用，不包含任何副作用
 *
 * @param state  当前更新状态
 * @param event  触发状态变更的事件
 * @returns      新的更新状态（不可变，不修改原 state）
 */
export function reduceUpdateState(
  state: UpdateState,
  event: UpdateEvent,
): UpdateState {
  switch (event.type) {
    case "version-loaded":
      // 异步读取到真实版本号（覆盖构建时注入的 package.json 初始值）
      return { ...state, currentVersion: event.version };
    case "check-started":
      return { ...state, status: "checking", error: null, progress: null };
    case "check-succeeded":
      return {
        ...state,
        // 有候选版本时进入 available，否则进入 up-to-date
        status: event.candidate ? "available" : "up-to-date",
        candidate: event.candidate,
        progress: null,
        error: null,
      };
    case "download-started":
      return { ...state, status: "downloading", progress: null, error: null };
    case "download-progress":
      // 持续更新下载进度，status 保持 downloading
      return { ...state, status: "downloading", progress: event.progress };
    case "download-succeeded":
      return { ...state, status: "ready", progress: null, error: null };
    case "dismissed":
      return { ...state, status: "dismissed", error: null };
    case "failed":
      return { ...state, status: "error", error: event.error };
  }
}
