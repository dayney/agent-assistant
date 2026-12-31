//! hash 模块 — 哈希计算工具
//!
//! 提供基于 SHA-256 的内容哈希函数，用于：
//! - 计算 MCP 母版配置的版本指纹（`_agent_assistant_hash` 字段）
//! - 在推送后核验 Agent 原生配置文件与母版的一致性对比

use sha2::{Digest, Sha256};

/// 计算任意字节数组的 SHA-256 哈希值，返回小写十六进制字符串（64 字符）
///
/// # 示例
/// ```ignore
/// let hex = sha256_hex(b"hello");
/// assert_eq!(hex.len(), 64);
/// ```
pub(crate) fn sha256_hex(data: &[u8]) -> String {
    hex::encode(Sha256::digest(data))
}

#[cfg(test)]
mod tests {
    use super::sha256_hex;

    #[test]
    fn sha256_matches_standard_vector() {
        // 标准测试向量来自 NIST FIPS 180-4
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }
}
