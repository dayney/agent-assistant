//! paths 模块 — 文件系统路径工具
//!
//! 提供以下路径计算与安全检查工具：
//! - 解析用户家目录（支持通过环境变量覆盖，用于测试隔离）
//! - 构建 `~/.agent-assistant` 全局配置目录路径
//! - 构建项目工作区的 `.agent-assistant` 子目录路径
//! - 符号链接安全检查：拒绝任何逃出根目录的软链接路径，防止路径遍历攻击

use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};

/// 解析用户家目录
///
/// 优先使用 `override_home` 参数（用于测试时注入隔离目录），
/// 若未提供则回退到系统 `dirs::home_dir()`。
///
/// # 错误
/// - 传入空字符串的 override：返回错误（防止意外使用根目录）
/// - 系统无法确定家目录：返回错误
pub(crate) fn home_dir_from(override_home: Option<OsString>) -> Result<PathBuf, String> {
    let home = match override_home {
        Some(value) if !value.is_empty() => PathBuf::from(value),
        Some(_) => return Err("home directory override is empty".to_string()),
        None => dirs::home_dir().ok_or_else(|| "home directory is unavailable".to_string())?,
    };
    Ok(home)
}

/// 返回全局 agent-assistant 配置目录路径：`{home}/.agent-assistant`
pub(crate) fn agent_assistant_home(home: &Path) -> PathBuf {
    home.join(".agent-assistant")
}

/// 返回指定项目工作区的 agent-assistant 子目录路径：`{project}/.agent-assistant`
pub(crate) fn project_home(project: &Path) -> PathBuf {
    project.join(".agent-assistant")
}

/// 符号链接安全检查：逐段验证路径中的每个组件是否为符号链接
///
/// 从 `root` 出发，逐层遍历 `path` 中的每个目录组件，
/// 若发现任何一层是符号链接，则立即返回错误，拒绝该路径。
///
/// # 设计动机
/// 防止攻击者通过软链接将操作目标引导到 root 边界以外的危险位置（路径遍历攻击）。
///
/// # 错误
/// - `path` 不在 `root` 范围内
/// - 路径中存在 `..` 等逃逸组件
/// - 路径中存在符号链接
/// - 读取路径元数据时发生 I/O 错误
pub(crate) fn reject_symlinks_below(root: &Path, path: &Path) -> Result<(), String> {
    let relative = path
        .strip_prefix(root)
        .map_err(|_| format!("{} is outside {}", path.display(), root.display()))?;
    let mut current = root.to_path_buf();
    for component in relative.components() {
        let std::path::Component::Normal(part) = component else {
            return Err(format!("{} escapes {}", path.display(), root.display()));
        };
        current.push(part);
        match fs::symlink_metadata(&current) {
            Ok(metadata) if metadata.file_type().is_symlink() => {
                return Err(format!("refusing symlink path {}", current.display()));
            }
            Ok(_) => {}
            // 路径不存在是正常情况（目标文件尚未创建），停止检查
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => break,
            Err(error) => return Err(format!("inspect {}: {error}", current.display())),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{agent_assistant_home, home_dir_from, project_home};
    use std::ffi::OsString;
    use std::path::PathBuf;

    #[test]
    fn paths_are_built_with_pathbuf_components() {
        let home = home_dir_from(Some(OsString::from("/tmp/example-home"))).unwrap();
        assert_eq!(home, PathBuf::from("/tmp/example-home"));
        assert_eq!(agent_assistant_home(&home), home.join(".agent-assistant"));
        assert_eq!(
            project_home(&home.join("repo")),
            home.join("repo/.agent-assistant")
        );
    }

    #[test]
    fn empty_override_is_rejected() {
        let error = home_dir_from(Some(OsString::new())).unwrap_err();
        assert!(error.contains("home directory"));
    }
}
