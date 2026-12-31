//! core 模块 — Rust 后端核心能力的模块组织入口
//!
//! 子模块职责一览：
//!
//! | 子模块         | 职责描述                                                         |
//! |---------------|------------------------------------------------------------------|
//! | `adapter`     | Agent 能力适配层：解析各 Agent 支持的能力矩阵（rules/mcp/skills 等）   |
//! | `desktop`     | Desktop 业务逻辑层：Core 结构体及所有业务命令实现（snapshot/rules/mcp） |
//! | `drift`       | 配置漂移分类引擎：三路对比（source/applied/destination）判断文件状态    |
//! | `hash`        | 哈希工具：SHA-256 摘要计算，用于配置版本追踪和一致性比对                 |
//! | `iox`         | 原子 I/O 工具：原子写入、文件锁、符号链接安全检查，保证写入安全            |
//! | `jsonkeys`    | JSON 字段注入/提取工具：支持按键路径精准读写 JSON 文档节点               |
//! | `mcp`         | MCP 全局配置模型：TOML 格式的 MCP 母版解析与序列化                     |
//! | `paths`       | 路径工具：家目录解析、`.agent-assistant` 路径构建、符号链接拒绝检查       |
//! | `source`      | 内存源（Memory Source）：规范化内存中的 Agent 配置文件映射              |
//! | `state`       | 持久化状态：targets.json（已应用记录）和 projects.json（项目注册表）读写  |

pub(crate) mod adapter;
pub(crate) mod desktop;
pub(crate) mod drift;
pub(crate) mod hash;
pub(crate) mod iox;
pub(crate) mod jsonkeys;
pub(crate) mod mcp;
pub(crate) mod paths;
pub(crate) mod source;
pub(crate) mod state;

/// 测试专用工具（仅在 `cfg(test)` 时编译）
///
/// 提供隔离的临时目录 `TestDir`，确保每个测试使用私有的独立目录，
/// 不会互相干扰，也不会污染真实的用户家目录。
#[cfg(test)]
pub(crate) mod test_support {
    use std::path::Path;

    /// 测试专用临时目录包装器
    ///
    /// 使用 `tempfile::TempDir` 创建，Drop 时自动清理目录内容。
    /// 通过带前缀的命名（`agent-assistant-{label}-`）方便在 /tmp 中识别归属。
    pub(crate) struct TestDir(tempfile::TempDir);

    impl TestDir {
        /// 创建一个新的命名临时目录
        ///
        /// `label` 作为目录名称前缀，便于调试时识别哪个测试创建的目录
        pub(crate) fn new(label: &str) -> Self {
            Self(
                tempfile::Builder::new()
                    .prefix(&format!("agent-assistant-{label}-"))
                    .tempdir()
                    .expect("create private test directory"),
            )
        }

        /// 返回临时目录的路径引用
        pub(crate) fn path(&self) -> &Path {
            self.0.path()
        }
    }
}
