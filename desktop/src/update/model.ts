/**
 * update/model.ts — 自动更新模块的核心数据模型与接口定义
 *
 * 定义了 Desktop 自动更新功能所有层（状态机、客户端接口、进度）共用的 TypeScript 类型，
 * 不包含任何业务逻辑或副作用，可安全地在 Tauri 客户端、状态机、React Hook 间共享。
 */

/**
 * 更新流程状态枚举：
 *  - idle：初始状态，尚未开始检查
 *  - checking：正在向更新服务器查询最新版本
 *  - available：发现了新版本，等待用户决定
 *  - downloading：用户已确认，正在下载并校验安装包
 *  - ready：安装包已准备好，正在重启应用（通常极短暂）
 *  - up-to-date：已是最新版本，无需更新
 *  - dismissed：用户在本次会话中已手动关闭更新提示
 *  - error：检查或下载过程中发生错误
 */
export type UpdateStatus =
  | "idle"
  | "checking"
  | "available"
  | "downloading"
  | "ready"
  | "up-to-date"
  | "dismissed"
  | "error";

/** 检查到的新版本候选信息 */
export interface UpdateCandidate {
  /** 新版本号（如 "1.2.3"） */
  version: string;
  /** 发布说明（Markdown 文本，可为空） */
  notes: string;
  /** 发布时间 ISO 字符串（若更新服务器未提供则为 null） */
  publishedAt: string | null;
}

/** 安装包下载进度 */
export interface UpdateProgress {
  /** 已下载字节数 */
  downloadedBytes: number;
  /** 安装包总字节数（若服务器未返回 Content-Length 则为 null） */
  totalBytes: number | null;
}

/** 更新模块的完整状态快照（由 reduceUpdateState 状态机维护） */
export interface UpdateState {
  /** 当前更新流程阶段 */
  status: UpdateStatus;
  /** 应用当前运行版本号 */
  currentVersion: string;
  /** 检查到的候选新版本（未检查到或检查中时为 null） */
  candidate: UpdateCandidate | null;
  /** 下载进度（仅在 status="downloading" 时有值） */
  progress: UpdateProgress | null;
  /** 最后一次错误信息（status="error" 时填充） */
  error: string | null;
}

/**
 * 更新客户端接口：屏蔽底层 Tauri 插件的实现细节，
 * 使状态机和 Hook 层可以单独测试，不依赖真实 Tauri 运行时。
 */
export interface AppUpdateClient {
  /** 获取应用当前版本号 */
  getCurrentVersion(): Promise<string>;
  /** 向更新服务器查询是否有新版本，返回候选版本信息（无更新则返回 null） */
  check(): Promise<UpdateCandidate | null>;
  /**
   * 下载并安装指定版本，通过 onProgress 回调实时汇报下载进度。
   * 完成后应用会自动准备重启（需配合 relaunch 调用）。
   */
  install(
    candidate: UpdateCandidate,
    onProgress: (progress: UpdateProgress) => void,
  ): Promise<void>;
  /** 重启应用以应用已安装的更新 */
  relaunch(): Promise<void>;
}
