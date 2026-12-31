/**
 * update/client.ts — Tauri 更新插件的适配器层
 *
 * 将 Tauri 原生更新插件（@tauri-apps/plugin-updater）的事件模型
 * 适配为业务层统一的 AppUpdateClient 接口。
 *
 * 设计说明：
 *  - TauriUpdateBridge 接口：描述了我们对 Tauri 更新 API 的依赖面，
 *    可以在测试中被 mock 替换，不需要真实 Tauri 运行时。
 *  - createTauriUpdateClient：工厂函数，接受 bridge 实现，返回 AppUpdateClient 实例。
 *    内部通过闭包变量 checkedUpdate 缓存最近一次检查结果，
 *    确保 install() 使用的是同一个已校验的更新对象（防止版本不一致攻击）。
 *
 * Tauri 下载事件结构（TauriDownloadEvent）：
 *  - Started：下载开始，可能包含文件总大小（contentLength）
 *  - Progress：下载进度块，包含本次 chunk 的字节数
 *  - Finished：下载完成
 */
import type {
  AppUpdateClient,
  UpdateCandidate,
  UpdateProgress,
} from "./model";

/** Tauri 更新插件在下载过程中触发的事件类型 */
export type TauriDownloadEvent =
  | { event: "Started"; data: { contentLength?: number | null } }
  | { event: "Progress"; data: { chunkLength: number } }
  | { event: "Finished" };

/** Tauri 更新对象（由 check() 返回）：包含版本信息和下载安装方法 */
export interface TauriUpdate {
  /** 新版本号字符串 */
  version: string;
  /** 发布说明（Markdown，可为空） */
  body?: string | null;
  /** 发布日期 ISO 字符串（可为空） */
  date?: string | null;
  /** 执行下载并安装，通过 onEvent 回调实时汇报下载进度 */
  downloadAndInstall(
    onEvent: (event: TauriDownloadEvent) => void,
  ): Promise<void>;
}

/**
 * Tauri 更新 API 的桥接接口（依赖抽象层）
 * 真实使用时由 @tauri-apps/plugin-updater 实现，
 * 测试时可注入 mock 替代
 */
export interface TauriUpdateBridge {
  /** 获取当前应用版本号 */
  getCurrentVersion(): Promise<string>;
  /** 查询服务器是否有新版本（无新版本返回 null） */
  check(): Promise<TauriUpdate | null>;
  /** 重启应用（部分环境不支持，为可选方法） */
  relaunch?(): Promise<void>;
}

/**
 * 工厂函数：基于 TauriUpdateBridge 创建 AppUpdateClient 实例
 *
 * 内部通过 checkedUpdate 闭包变量缓存最近一次检查结果，
 * install() 调用时会校验版本是否与缓存一致，防止版本漂移。
 */
export function createTauriUpdateClient(
  bridge: TauriUpdateBridge,
): AppUpdateClient {
  /** 最近一次 check() 返回的 Tauri 更新对象（install 时直接复用） */
  let checkedUpdate: TauriUpdate | null = null;

  return {
    getCurrentVersion(): Promise<string> {
      return bridge.getCurrentVersion();
    },

    /** 查询新版本，缓存结果并转换为业务层的 UpdateCandidate 格式 */
    async check(): Promise<UpdateCandidate | null> {
      checkedUpdate = await bridge.check();
      if (!checkedUpdate) return null;

      return {
        version: checkedUpdate.version,
        notes: checkedUpdate.body ?? "",
        publishedAt: checkedUpdate.date ?? null,
      };
    },

    /**
     * 执行下载与安装
     * 通过 Tauri 下载事件流累计 downloadedBytes，实时回调 onProgress
     *
     * @throws Error 若未先调用 check() 或候选版本与缓存不一致
     */
    async install(
      candidate: UpdateCandidate,
      onProgress: (progress: UpdateProgress) => void,
    ): Promise<void> {
      if (!checkedUpdate || checkedUpdate.version !== candidate.version) {
        throw new Error("没有可安装的已校验更新，请重新检查更新");
      }

      let downloadedBytes = 0;
      let totalBytes: number | null = null;
      await checkedUpdate.downloadAndInstall((event) => {
        if (event.event === "Started") {
          totalBytes = event.data.contentLength ?? null;
          onProgress({ downloadedBytes, totalBytes });
          return;
        }
        if (event.event === "Progress") {
          downloadedBytes += event.data.chunkLength;
          onProgress({ downloadedBytes, totalBytes });
        }
        // "Finished" 事件不触发 onProgress，由 downloadAndInstall Promise 完成即可
      });
    },

    /** 重启应用（若当前 bridge 不支持则抛错） */
    async relaunch(): Promise<void> {
      if (!bridge.relaunch) {
        throw new Error("当前运行环境不支持重新启动应用");
      }
      await bridge.relaunch();
    },
  };
}
