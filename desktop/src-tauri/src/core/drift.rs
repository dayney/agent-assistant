//! drift 模块 — 配置漂移分类引擎
//!
//! 实现了三路差分（Three-Way Diff）分类算法，核心函数是 `classify(source, applied, destination)`：
//!
//! ```text
//! source      = 当前母版内容（期望状态）
//! applied     = 上次写入时记录的内容（状态基线）
//! destination = Agent 原生文件当前内容（实际状态）
//! ```
//!
//! 分类结果（`Class` 枚举）：
//!
//! | 类别               | 含义                                          |
//! |--------------------|-----------------------------------------------|
//! | `Clean`            | 三者一致，无需任何操作                          |
//! | `Pending`          | 母版已更新，原生文件未变，可安全同步              |
//! | `Drift`            | 母版未变，原生文件被外部修改（漂移）              |
//! | `Converged`        | 母版与原生文件已一致（虽 applied 不同），收敛状态 |
//! | `Conflict`         | 母版和原生文件都改变了且不一致，需人工介入        |
//! | `New`              | 母版存在但从未写入（首次同步）                   |
//! | `ForeignCollision` | 从未写入但原生文件已存在（外部创建的冲突文件）    |
//! | `Orphan`           | 母版已删除，原生文件与上次写入一致（可安全删除）  |
//! | `OrphanDrifted`    | 母版已删除，原生文件被外部修改（需人工处理）      |
//!
//! `safe_for_auto_apply` 用于快速判断某个分类是否可以无需用户确认直接自动应用。

/// 三路差分分类结果枚举
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Class {
    /// 三方完全一致，无变更
    Clean,
    /// 母版已更新，原生文件尚未同步（待推送）
    Pending,
    /// 原生文件被外部修改，母版未变（发生漂移）
    Drift,
    /// 母版与原生文件内容已经一致（即便 applied 基线不同），收敛
    Converged,
    /// 母版和原生文件都变了且内容不同（需要人工解决冲突）
    Conflict,
    /// 母版存在，但从来没有被写入过原生文件（首次同步场景）
    New,
    /// 从未写入，但发现原生文件已存在（由外部工具创建）
    ForeignCollision,
    /// 母版已被删除，原生文件与 applied 一致（安全的孤儿文件）
    Orphan,
    /// 母版已被删除，原生文件还额外被外部修改（带漂移的孤儿文件）
    OrphanDrifted,
}

/// 三路差分分类核心函数
///
/// 根据以下规则判断文件状态：
/// - `source`：期望状态（母版）
/// - `applied`：已知基线（上次写入时快照的内容）
/// - `destination`：当前实际状态（Agent 原生文件）
///
/// 空字符串表示"不存在"（文件不存在或内容为空）。
pub(crate) fn classify(source: &str, applied: &str, destination: &str) -> Class {
    if applied.is_empty() && destination.is_empty() && !source.is_empty() {
        // 从未写入，原生文件也不存在 → 新文件
        Class::New
    } else if applied.is_empty() && !destination.is_empty() && !source.is_empty() {
        // 从未写入，但原生文件已存在 → 外部冲突
        Class::ForeignCollision
    } else if !applied.is_empty() && source.is_empty() {
        // 母版已消失，检查原生文件是否仍与 applied 一致
        if destination == applied {
            Class::Orphan
        } else {
            Class::OrphanDrifted
        }
    } else if source == applied && destination == applied {
        // 三方一致
        Class::Clean
    } else if source != applied && destination == applied {
        // 母版更新了，原生文件没变 → 待同步
        Class::Pending
    } else if source == applied && destination != applied {
        // 母版没变，原生文件被外部改了 → 漂移
        Class::Drift
    } else if source != applied && destination != applied && source == destination {
        // 母版和原生文件都改了，但改成了同样的内容 → 收敛
        Class::Converged
    } else {
        // 母版和原生文件都改了，且内容不同 → 冲突
        Class::Conflict
    }
}

/// 判断该分类是否可以无需用户确认、直接自动应用（非破坏性）
///
/// 只有以下 4 种分类可以自动处理：Clean、Pending、New、Converged。
/// Drift、Conflict、ForeignCollision、Orphan、OrphanDrifted 都需要人工介入。
pub(crate) fn safe_for_auto_apply(class: Class) -> bool {
    matches!(
        class,
        Class::Clean | Class::Pending | Class::New | Class::Converged
    )
}

/// 生成两个字符串之间的行级 diff（unified 格式，`-` 删除 `+` 新增）
///
/// 若两者完全相同，返回空字符串。
/// 使用 `similar` crate 的 TextDiff 引擎，与 `git diff` 类似风格。
pub(crate) fn line_diff(actual: &str, desired: &str) -> String {
    if actual == desired {
        return String::new();
    }
    let diff = similar::TextDiff::from_lines(actual, desired);
    let mut output = String::new();
    for change in diff.iter_all_changes() {
        let prefix = match change.tag() {
            similar::ChangeTag::Delete => '-',
            similar::ChangeTag::Insert => '+',
            similar::ChangeTag::Equal => ' ',
        };
        output.push(prefix);
        output.push_str(change.value());
        if !change.value().ends_with('\n') {
            output.push('\n');
        }
    }
    output
}

impl Class {
    /// 将分类转换为 JSON/API 中使用的字符串标识
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Clean => "clean",
            Self::Pending => "pending",
            Self::Drift => "drift",
            Self::Converged => "converged",
            Self::Conflict => "conflict",
            Self::New => "new",
            Self::ForeignCollision => "foreign-collision",
            Self::Orphan => "orphan",
            Self::OrphanDrifted => "orphan-drifted",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{classify, line_diff, safe_for_auto_apply, Class};

    #[test]
    fn classifies_all_go_baseline_cases() {
        let cases = [
            ("a", "a", "a", Class::Clean),
            ("b", "a", "a", Class::Pending),
            ("a", "a", "b", Class::Drift),
            ("b", "a", "b", Class::Converged),
            ("b", "a", "c", Class::Conflict),
            ("a", "", "", Class::New),
            ("a", "", "x", Class::ForeignCollision),
            ("", "a", "a", Class::Orphan),
            ("", "a", "b", Class::OrphanDrifted),
            ("a", "a", "", Class::Drift),
            ("b", "a", "", Class::Conflict),
        ];
        for (source, applied, destination, expected) in cases {
            assert_eq!(classify(source, applied, destination), expected);
        }
    }

    #[test]
    fn only_non_destructive_classes_auto_apply() {
        for class in [Class::Clean, Class::Pending, Class::New, Class::Converged] {
            assert!(safe_for_auto_apply(class));
        }
        for class in [
            Class::Drift,
            Class::Conflict,
            Class::ForeignCollision,
            Class::Orphan,
            Class::OrphanDrifted,
        ] {
            assert!(!safe_for_auto_apply(class));
        }
    }

    #[test]
    fn diff_reports_removed_and_added_lines() {
        let diff = line_diff("old\n", "new\n");
        assert!(diff.contains("-old"));
        assert!(diff.contains("+new"));
    }
}
