# agent-assistant Desktop

[English](./README.md) | [简体中文](./README_zh-CN.md)

agent-assistant 是一个本地桌面应用程序，用于从单一规范数据源管理 AI 编码代理（coding-agent）的配置。该仓库直接提供桌面应用程序；旧版的命令行工具和文档网站不再包含在发行版中。

应用程序目前支持以下平台的签名正式版：

- macOS Apple Silicon (`aarch64-apple-darwin`)
- Windows x64 (`x86_64-pc-windows-msvc`)

## 架构

运行时分为两层：

1. `desktop/src/` 包含 React 用户界面。
2. `desktop/src-tauri/` 负责管理原生窗口、菜单、更新、规范数据访问、规则 (Rule) 同步、配置漂移检测以及项目发现。

Core 核心逻辑嵌入在 Tauri 进程中。打包后的应用程序中不存在伴生进程 (companion process) 或 JSON-lines IPC 边界。

用户的规范配置依然保留在 `~/.agent-assistant/` 中，项目的可选配置位于仓库的 `.agent-assistant/` 目录。桌面应用不会在内部维护第二套不同的配置模型。

在桌面应用中输入或导入的 MCP 凭据会作为字面量保存在规范配置文件中，在凭据视图内展示，并写入所选 Agent 的原生配置中。它们不会被转换为环境变量引用。配置检查比对的是实际值；点击 Test (测试) 按钮会启动原生的 MCP 配置并执行 `initialize` 握手。这只是验证启动和协议的连通性，并不是检查凭证是否拥有对每项服务操作的访问权限。

## 本地开发

前置条件：

- Node.js 24 及 npm
- 最新的 Rust 工具链
- Tauri 2 要求的平台前置依赖
- `just` 用于执行仓库的任务快捷命令

安装并启动应用程序：

```bash
cd desktop
npm ci
npm run tauri:dev
```

`tauri:dev` 将启动带有内嵌 Rust Core 的真实桌面运行时环境。
`npm run dev:demo` 仅用于基于浏览器的 UI 预览，且绝不会与更新服务通信。

构建本地包：

```bash
just desktop-build
```

本地未签名的构建包属于开发产物。它们不是受信任的更新发布者，且不能替代经过签名的发行版验证机制。

## 测试

```bash
just test-fast       # 快速执行内嵌 Rust Core 测试
just test-release    # 完整桌面版测试套件的兼容性别名
just test-desktop    # 包含 React、发布工具、Rust 测试以及 Rust 检查
just lint            # Rust 代码格式化、Clippy 规则检查以及 TypeScript 检查
just ci              # 完整的本地验证关卡
```

所有涉及文件系统写入的 Rust 测试都使用私有临时目录，绝不会修改真实的 `~/.agent-assistant/` 数据树。

## 自动更新

启用了更新器机制的正式版构建将在启动时检查稳定的 GitHub Release 频道。用户也可以从应用原生菜单或侧边栏的版本项中手动点击 **Check for Updates...** 进行检查。若有可用更新，将展示版本号、更新日志和下载进度；安装前需要用户确认，并且如果 Rule 工作区存在未保存的编辑，则会拦截安装。

发布工作流会创建一个处于草稿 (Draft) 状态的 GitHub Release，独立构建 macOS ARM64 和 Windows x64 产物，验证两者的更新器签名，生成 `SHA256SUMS.txt`，并在检查确认包含完整的资产列表后，再将其正式转为稳定的 `latest` 状态。执行失败的流水线会始终保留在草稿状态，绝不会暴露到正式的更新频道中。

更新器的检查端点和资产 URL 派生自工作流的 `GITHUB_REPOSITORY` 变量值。本地发布工具执行时默认使用 `dayney/agent-assistant`，以保证线上构建永远去检查该仓库的稳定 `latest` 版本，而不是指向项目可能分叉自的上游仓库。

Tauri 更新器签名是强制要求的。公钥受版本控制并存放于 `desktop/src-tauri/updater.pubkey`；只有私钥及密码作为 GitHub Secrets 保存。默认的 `updater-only` 模式仅输出一个 macOS ad-hoc 签名包以及一个未签名的 Windows 安装程序，因此首次运行的用户可能会遇到 Gatekeeper 或 SmartScreen 的警告。设置 `DESKTOP_SIGNING_MODE=platform-signed` 会开启 Apple Developer ID 签名/公证和 Windows Authenticode，若缺少任何平台级凭据，构建则会直接失败。请参阅 [`desktop/README.md`](desktop/README.md) 获取详细的设置和恢复说明。

线上发布仅接受稳定版本的标签 (tag)：

```bash
just release v0.1.0
```

对于同一个发布版本，你也可以在 GitHub Actions 中输入稳定版本号 `vX.Y.Z` 手动触发。

## 仓库边界

- `desktop/` 是唯一直接面向用户的产品级代码。
- `desktop/src-tauri/src/core/` 包含了内嵌的 Rust 领域核心逻辑。
- `.agent-assistant/` 是规范的项目级 Agent 配置文件存放地；生成的 Agent 文件不得直接手动修改。
- `origin-docs/` 与 `origin-docs-zh/` 属于项目的迁移记录与参考资料，并非本应用直接分发的产物。

参阅 [`CONTRIBUTING.md`](CONTRIBUTING.md) 了解开发工作流，参阅 [`SECURITY.md`](SECURITY.md) 了解本地数据及应用更新的信任模型。

## 许可证

参阅 [`LICENSE`](LICENSE)。
