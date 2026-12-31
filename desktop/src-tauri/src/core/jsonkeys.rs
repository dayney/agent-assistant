//! jsonkeys 模块 — JSON 对象的指定字段合并工具
//!
//! 提供对 `serde_json::Value` 对象进行「指定字段优先更新、其余字段保留」的安全合并操作。
//!
//! 应用场景：在将 MCP 数据写入 Agent 原生配置文件（如 `mcp.json`）时，
//! 只更改由 agent-assistant 拥有的字段（`owned_keys`），
//! 用户手动添加的其他字段不会被覆盖或丢失。

use serde_json::Value;

/// 将 `desired` 中的指定字段（`owned_keys`）合并到 `existing` 对象中，其他字段保持不变
///
/// 行为说明：
/// - 若 `desired` 中存在该字段：将 `existing` 中该字段替换为 `desired` 的值
/// - 若 `desired` 中不存在该字段：从 `existing` 中删除该字段
/// - `owned_keys` 以外的字段均不受影响
///
/// # 错误
/// - `existing` 不是 JSON 对象（object）
/// - `desired` 不是 JSON 对象
pub(crate) fn merge_owned_keys(
    existing: &mut Value,
    desired: &Value,
    owned_keys: &[&str],
) -> Result<(), String> {
    let existing = existing
        .as_object_mut()
        .ok_or_else(|| "existing JSON value must be an object".to_string())?;
    let desired = desired
        .as_object()
        .ok_or_else(|| "desired JSON value must be an object".to_string())?;
    for key in owned_keys {
        if let Some(value) = desired.get(*key) {
            existing.insert((*key).to_string(), value.clone());
        } else {
            existing.remove(*key);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::merge_owned_keys;
    use serde_json::json;

    #[test]
    fn owned_keys_change_without_losing_foreign_data() {
        let mut existing = json!({
            "owned": {"old": true},
            "foreign": {"custom": 9007199254740993_u64}
        });
        let desired = json!({"owned": {"new": true}});

        merge_owned_keys(&mut existing, &desired, &["owned"]).unwrap();

        assert_eq!(existing["owned"], json!({"new": true}));
        assert_eq!(existing["foreign"]["custom"], json!(9007199254740993_u64));
    }

    #[test]
    fn absent_owned_key_is_removed() {
        let mut existing = json!({"owned": 1, "foreign": 2});
        merge_owned_keys(&mut existing, &json!({}), &["owned"]).unwrap();
        assert_eq!(existing, json!({"foreign": 2}));
    }
}
