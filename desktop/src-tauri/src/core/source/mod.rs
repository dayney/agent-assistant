//! source 模块 — 规范化配置源读写层
//!
//! 负责将 `~/.agent-assistant/`（全局）或 `{project}/.agent-assistant/`（项目）
//! 目录树中的结构化文件解析为内存模型，并提供对应的写入操作。
//!
//! 目录结构与对应类型映射：
//!
//! ```text
//! ~/.agent-assistant/
//!   agent-assistant.toml    →  Config（全局配置：已启用 Agent 列表、memory.banner 等）
//!   memory/AGENTS.md         →  Memory.body（母版 Rule 正文）
//!   memory/fragments/*.md    →  Memory.fragments（分片文件字典）
//!   mcp/{id}.toml            →  McpServer（单个 MCP 服务器的全局母版定义）
//!   skills/{name}/SKILL.md   →  Canonical.skills（技能库数量）
//!   hooks/*.toml             →  Canonical.hooks（Hook 数量）
//!   subagents/*.md           →  Canonical.subagents（子代理数量）
//! ```
//!
//! 读写层保证以下安全特性：
//! - 所有写入均通过 `iox::atomic_write` 保证原子性
//! - 符号链接自动跳过，防止路径遍历
//! - memory 片段名称必须通过 `validate_fragment_name` 安全检查
//! - TOML 文件中未知字段一律保留，不会因 Core 升级而丢失

mod memory;

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Component, Path};

use crate::core::iox;

pub(crate) use memory::{collapse_memory_markers, render_managed_memory, strip_managed_banner};

/// 单个 Agent 的启用配置（对应 `agent-assistant.toml` 的 `[agents.<name>]` 节）
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub(crate) struct Agent {
    /// 该 Agent 是否在全局配置中启用
    #[serde(default)]
    pub(crate) enabled: bool,
    /// 此 Agent 的默认作用域（"user" | "project" | ""）
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub(crate) scope: String,
}

/// 解析后的 `agent-assistant.toml` 全内容表示
///
/// `raw` 字段保留原始 TOML 树，确保写回时不丢失未知字段。
/// `existed` 记录文件在读取前是否已存在。
#[derive(Clone, Debug)]
pub(crate) struct Config {
    /// 所有已配置 Agent 的内容映射
    pub(crate) agents: BTreeMap<String, Agent>,
    /// 是否在 memory/AGENTS.md 头部展示托管 Banner
    pub(crate) memory_banner: bool,
    /// 取得原始 TOML 树，用于回写时保留未知内容
    raw: toml::Value,
    /// 读取时文件是否已存在（false 表示是默认値）
    existed: bool,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            agents: BTreeMap::new(),
            memory_banner: true,
            raw: toml::Value::Table(toml::map::Map::new()),
            existed: false,
        }
    }
}

/// 解析后的 `memory/` 内容：Rule 正文与分片字典
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Memory {
    /// `memory/AGENTS.md` 文件的完整文本内容
    pub(crate) body: String,
    /// `memory/fragments/` 目录下所有分片文件（相对路径 → 文件内容）
    pub(crate) fragments: BTreeMap<String, String>,
}

/// 每个 Agent 最近一次功能验证测试的持久化记录。
/// 存储在母版 TOML 的 [agent_runtime.<agent_id>] 节，重启后由 Snapshot 层读取并恢复前端 🟢 状态。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct AgentRuntimeRecord {
    /// 最近一次 runtime_check 的状态（如 "functional-passed"、"failed"、"not-requested"）
    pub(crate) status: String,
    /// 测试时间（RFC3339 格式）
    pub(crate) verified_at: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct McpServer {
    pub(crate) id: String,
    pub(crate) name: String,
    /// 用户自定义的功能简介，持久化到 TOML [server].description 字段
    pub(crate) description: String,
    pub(crate) transport: String,
    pub(crate) command: String,
    pub(crate) url: String,
    pub(crate) args: Vec<String>,
    pub(crate) recipe: String,
    pub(crate) runner: String,
    pub(crate) package: String,
    pub(crate) env: BTreeMap<String, String>,
    pub(crate) headers: BTreeMap<String, String>,
    /// 母版版本号：每次 save_global_mcp 时自增，用于追踪 BaseInfo 迭代
    pub(crate) version: u32,
    /// 母版运行时内容的 SHA-256（command|url|args|env|headers）。
    /// push 时写入 Agent 配置的 _agent_assistant_hash，Snapshot 层读取对比以确定 syncState。
    pub(crate) config_hash: String,
    /// 各 Agent 最近一次功能验证结果，来自 [agent_runtime.<id>] 节，用于重启后恢复 🟢 状态。
    pub(crate) agent_runtime: BTreeMap<String, AgentRuntimeRecord>,
    /// 已显式停用（从原生配置移除）的 Agent 标识列表，来自 [server].disabled_agents。
    pub(crate) disabled_agents: Vec<String>,
}

impl McpServer {
    /// 计算运行时字段的 config_hash，用于推送前后的一致性比对。
    /// 哈希覆盖：command、url、args、env、headers（影响推送产物的所有字段）。
    /// name/description/recipe 不影响 Agent 运行时行为，不纳入哈希。
    pub(crate) fn compute_config_hash(&self) -> String {
        let mut parts = vec![
            format!("command={}", self.command),
            format!("url={}", self.url),
            format!("args={}", self.args.join(",")),
        ];
        for (k, v) in &self.env {
            parts.push(format!("env.{}={}", k, v));
        }
        for (k, v) in &self.headers {
            parts.push(format!("headers.{}={}", k, v));
        }
        crate::core::hash::sha256_hex(parts.join("|").as_bytes())
    }
}

/// 一个 `~/.agent-assistant/`（或项目 .agent-assistant/）目录的完整内容快照
#[derive(Clone, Debug, Default)]
pub(crate) struct Canonical {
    /// agent-assistant.toml 解析结果
    pub(crate) config: Config,
    /// memory/ 目录内容
    pub(crate) memory: Memory,
    /// mcp/ 目录下所有 .toml 文件解析结果
    pub(crate) mcp_servers: Vec<McpServer>,
    /// skills/ 下含 SKILL.md 的子目录数量
    pub(crate) skills: usize,
    /// hooks/ 下 .toml 文件数量
    pub(crate) hooks: usize,
    /// subagents/ 下 .md 文件数量
    pub(crate) subagents: usize,
}

/// 加载指定目录的所有规范化源内容，返回完整 Canonical 快照
///
/// 若目录不存在，返回空的默认实例（不报错）。
pub(crate) fn load(home: &Path) -> Result<Canonical, String> {
    if !home.exists() {
        return Ok(Canonical::default());
    }
    let config = load_config(home)?;
    let memory = load_memory(home)?;
    let mcp_servers = load_mcp_servers(home)?;
    Ok(Canonical {
        config,
        memory,
        mcp_servers,
        skills: count_skill_directories(&home.join("skills"))?,
        hooks: count_files_with_extension(&home.join("hooks"), "toml")?,
        subagents: count_files_with_extension(&home.join("subagents"), "md")?,
    })
}

pub(crate) fn write_config(home: &Path, config: &Config) -> Result<(), String> {
    let mut raw = config.raw.clone();
    let root = raw
        .as_table_mut()
        .ok_or_else(|| "agent-assistant.toml root must be a table".to_string())?;
    let agents = root
        .entry("agents")
        .or_insert_with(|| toml::Value::Table(toml::map::Map::new()))
        .as_table_mut()
        .ok_or_else(|| "agent-assistant.toml [agents] must be a table".to_string())?;
    for (name, agent) in &config.agents {
        if !agents.contains_key(name) {
            let value = toml::Value::try_from(agent)
                .map_err(|error| format!("serialize Agent {name}: {error}"))?;
            agents.insert(name.clone(), value);
        }
    }
    let mut body = toml::to_string(&raw)
        .map_err(|error| format!("serialize agent-assistant.toml: {error}"))?;
    if !body.ends_with('\n') {
        body.push('\n');
    }
    iox::atomic_write(&home.join("agent-assistant.toml"), body.as_bytes())
        .map_err(|error| format!("write agent-assistant.toml: {error}"))
}

pub(crate) fn write_memory(home: &Path, memory: &Memory) -> Result<(), String> {
    validate_reserved_markers(memory)?;
    let fragments_dir = home.join("memory/fragments");
    if memory.fragments.is_empty() && contains_regular_file(&fragments_dir)? {
        return Err("refusing to overwrite memory/AGENTS.md: canonical memory is composed of fragments/ and the value to write carries none".to_string());
    }
    iox::atomic_write(&home.join("memory/AGENTS.md"), memory.body.as_bytes())
        .map_err(|error| format!("write memory/AGENTS.md: {error}"))?;
    for (name, content) in &memory.fragments {
        validate_fragment_name(name)?;
        iox::atomic_write(&fragments_dir.join(name), content.as_bytes())
            .map_err(|error| format!("write memory fragment {name}: {error}"))?;
    }
    Ok(())
}

impl Config {
    pub(crate) fn existed(&self) -> bool {
        self.existed
    }

    pub(crate) fn insert_enabled_agent(&mut self, name: &str) -> bool {
        if self.agents.contains_key(name) {
            return false;
        }
        self.agents.insert(
            name.to_string(),
            Agent {
                enabled: true,
                scope: String::new(),
            },
        );
        true
    }
}

fn load_config(home: &Path) -> Result<Config, String> {
    let path = home.join("agent-assistant.toml");
    let body = match fs::read_to_string(&path) {
        Ok(body) => body,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Config::default()),
        Err(error) => return Err(format!("read {}: {error}", path.display())),
    };
    let raw: toml::Value = body
        .parse()
        .map_err(|error| format!("parse {}: {error}", path.display()))?;
    let root = raw
        .as_table()
        .ok_or_else(|| format!("{} root must be a table", path.display()))?;
    let mut agents = BTreeMap::new();
    if let Some(agent_table) = root.get("agents").and_then(toml::Value::as_table) {
        for (name, value) in agent_table {
            let agent: Agent = value
                .clone()
                .try_into()
                .map_err(|error| format!("parse Agent {name}: {error}"))?;
            agents.insert(name.clone(), agent);
        }
    }
    let memory_banner = root
        .get("memory")
        .and_then(toml::Value::as_table)
        .and_then(|memory| memory.get("banner"))
        .and_then(toml::Value::as_bool)
        .unwrap_or(true);
    Ok(Config {
        agents,
        memory_banner,
        raw,
        existed: true,
    })
}

fn load_memory(home: &Path) -> Result<Memory, String> {
    let memory_path = home.join("memory/AGENTS.md");
    let body = match fs::read_to_string(&memory_path) {
        Ok(body) => body,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(error) => return Err(format!("read {}: {error}", memory_path.display())),
    };
    let fragments_root = home.join("memory/fragments");
    let mut fragments = BTreeMap::new();
    collect_text_files(&fragments_root, &fragments_root, &mut fragments)?;
    let memory = Memory { body, fragments };
    validate_reserved_markers(&memory)?;
    Ok(memory)
}

fn load_mcp_servers(home: &Path) -> Result<Vec<McpServer>, String> {
    let root = home.join("mcp");
    let entries = match fs::read_dir(&root) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("read {}: {error}", root.display())),
    };
    let mut paths = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| {
            path.extension()
                .is_some_and(|extension| extension == "toml")
        })
        .collect::<Vec<_>>();
    paths.sort();
    let mut servers = Vec::with_capacity(paths.len());
    for path in paths {
        let body = fs::read_to_string(&path)
            .map_err(|error| format!("read {}: {error}", path.display()))?;
        let raw: toml::Value = body
            .parse()
            .map_err(|error| format!("parse {}: {error}", path.display()))?;
        let server = raw
            .get("server")
            .and_then(toml::Value::as_table)
            .ok_or_else(|| format!("{} is missing [server]", path.display()))?;
        let id = path
            .file_stem()
            .and_then(|value| value.to_str())
            .unwrap_or_default()
            .to_string();
        // 读取 [agent_runtime.<agent_id>] 节，恢复各 Agent 最近一次功能验证结果
        let agent_runtime: BTreeMap<String, AgentRuntimeRecord> = raw
            .get("agent_runtime")
            .and_then(toml::Value::as_table)
            .map(|rt| {
                rt.iter()
                    .filter_map(|(agent_id, val)| {
                        let t = val.as_table()?;
                        Some((
                            agent_id.clone(),
                            AgentRuntimeRecord {
                                status: table_string(t, "status"),
                                verified_at: table_string(t, "verified_at"),
                            },
                        ))
                    })
                    .collect()
            })
            .unwrap_or_default();
        servers.push(McpServer {
            name: table_string(server, "name").if_empty_then(&id),
            id,
            description: table_string(server, "description"),
            transport: table_string(server, "type"),
            command: table_string(server, "command"),
            url: table_string(server, "url"),
            args: string_array(server.get("args")),
            recipe: table_string(server, "recipe"),
            runner: table_string(server, "runner"),
            package: table_string(server, "package"),
            env: string_table(server.get("env")),
            headers: string_table(server.get("headers")),
            version: server
                .get("version")
                .and_then(toml::Value::as_integer)
                .map(|v| v as u32)
                .unwrap_or(0),
            config_hash: table_string(server, "config_hash"),
            agent_runtime,
            disabled_agents: string_array(server.get("disabled_agents")),
        });
    }
    Ok(servers)
}

fn table_string(table: &toml::map::Map<String, toml::Value>, key: &str) -> String {
    table
        .get(key)
        .and_then(toml::Value::as_str)
        .unwrap_or_default()
        .to_string()
}

trait StringFallback {
    fn if_empty_then(self, fallback: &str) -> String;
}

impl StringFallback for String {
    fn if_empty_then(self, fallback: &str) -> String {
        if self.is_empty() {
            fallback.to_string()
        } else {
            self
        }
    }
}

fn string_array(value: Option<&toml::Value>) -> Vec<String> {
    value
        .and_then(toml::Value::as_array)
        .map(|values| {
            values
                .iter()
                .filter_map(toml::Value::as_str)
                .map(ToString::to_string)
                .collect()
        })
        .unwrap_or_default()
}

pub(crate) fn validate_mcp_id(raw_id: &str) -> Result<&str, String> {
    let id = raw_id.trim();
    if id.is_empty() || id == "." || id == ".." || id.contains('/') || id.contains('\\') {
        return Err("MCP id is not a safe canonical filename".to_string());
    }
    Ok(id)
}

pub(crate) fn write_mcp_server(home: &Path, server: &McpServer) -> Result<(), String> {
    let id = validate_mcp_id(&server.id)?;
    let mut table = toml::map::Map::new();
    table.insert("name".to_string(), toml::Value::String(server.name.clone()));
    if !server.description.is_empty() {
        table.insert(
            "description".to_string(),
            toml::Value::String(server.description.clone()),
        );
    }
    if !server.transport.is_empty() {
        table.insert(
            "type".to_string(),
            toml::Value::String(server.transport.clone()),
        );
    }
    for (key, value) in [
        ("command", &server.command),
        ("url", &server.url),
        ("recipe", &server.recipe),
        ("runner", &server.runner),
        ("package", &server.package),
    ] {
        if !value.is_empty() {
            table.insert(key.to_string(), toml::Value::String(value.clone()));
        }
    }
    if !server.args.is_empty() {
        table.insert(
            "args".to_string(),
            toml::Value::Array(
                server
                    .args
                    .iter()
                    .cloned()
                    .map(toml::Value::String)
                    .collect(),
            ),
        );
    }
    if !server.env.is_empty() {
        table.insert("env".to_string(), string_table_value(&server.env));
    }
    if !server.headers.is_empty() {
        table.insert("headers".to_string(), string_table_value(&server.headers));
    }
    // version 和 config_hash：持久化 BaseInfo 版本追踪字段
    table.insert(
        "version".to_string(),
        toml::Value::Integer(server.version as i64),
    );
    if !server.config_hash.is_empty() {
        table.insert(
            "config_hash".to_string(),
            toml::Value::String(server.config_hash.clone()),
        );
    }
    if !server.disabled_agents.is_empty() {
        let mut disabled = server.disabled_agents.clone();
        disabled.sort();
        disabled.dedup();
        table.insert(
            "disabled_agents".to_string(),
            toml::Value::Array(disabled.into_iter().map(toml::Value::String).collect()),
        );
    }
    // 保存编辑内容时合并完整磁盘文档，保留当前 UI/结构体不认识的字段。
    let path = home.join("mcp").join(format!("{id}.toml"));
    let mut root = match fs::read_to_string(&path) {
        Ok(body) => body
            .parse::<toml::Table>()
            .map_err(|error| format!("parse MCP {} before write: {error}", server.id))?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => toml::Table::new(),
        Err(error) => return Err(format!("read MCP {} before write: {error}", server.id)),
    };
    let existing = root
        .entry("server")
        .or_insert_with(|| toml::Value::Table(toml::Table::new()));
    let existing = existing
        .as_table_mut()
        .ok_or_else(|| format!("MCP {} server must be a table", server.id))?;
    for key in [
        "name",
        "description",
        "type",
        "command",
        "url",
        "recipe",
        "runner",
        "package",
        "args",
        "env",
        "headers",
        "version",
        "config_hash",
        "disabled_agents",
    ] {
        existing.remove(key);
    }
    existing.extend(table);
    let mut body = toml::to_string(&toml::Value::Table(root))
        .map_err(|error| format!("serialize MCP {}: {error}", server.id))?;
    if !body.ends_with('\n') {
        body.push('\n');
    }
    iox::atomic_write_private(&path, body.as_bytes())
        .map_err(|error| format!("write MCP {}: {error}", server.id))
}

/// 将指定 Agent 的功能验证结果写回母版 TOML 的 [agent_runtime.<agent_id>] 节。
/// 与 write_mcp_server 完全独立，不影响 [server] 节的任何字段。
pub(crate) fn write_mcp_agent_runtime(
    home: &Path,
    mcp_id: &str,
    agent_id: &str,
    record: &AgentRuntimeRecord,
) -> Result<(), String> {
    // ⚠️ [Bug Fix] 之前直接拼接 mcp_id 构造文件路径，缺少与 write_mcp_server 一致的路径边界校验
    // 原因：若 mcp_id 含 '/'、'\\' 或 '..'，可能逃逸出 home/mcp 目录
    // 修复：复用 validate_mcp_id 进行统一校验
    let id = validate_mcp_id(mcp_id)?;
    let path = home.join("mcp").join(format!("{id}.toml"));
    let mut root: toml::Table = match std::fs::read_to_string(&path) {
        Ok(body) => body
            .parse::<toml::Table>()
            .map_err(|e| format!("parse MCP {mcp_id} before runtime write: {e}"))?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Err(format!("MCP {mcp_id}.toml not found"));
        }
        Err(e) => return Err(format!("read MCP {mcp_id}: {e}")),
    };
    // 取出或新建 [agent_runtime] 节
    let runtime_section = root
        .entry("agent_runtime")
        .or_insert_with(|| toml::Value::Table(toml::Table::new()));
    let runtime_table = runtime_section
        .as_table_mut()
        .ok_or_else(|| format!("MCP {mcp_id} agent_runtime must be a table"))?;
    // 写入或覆盖指定 Agent 的记录
    let mut agent_table = toml::Table::new();
    agent_table.insert(
        "status".to_string(),
        toml::Value::String(record.status.clone()),
    );
    agent_table.insert(
        "verified_at".to_string(),
        toml::Value::String(record.verified_at.clone()),
    );
    runtime_table.insert(agent_id.to_string(), toml::Value::Table(agent_table));
    let mut body = toml::to_string(&toml::Value::Table(root))
        .map_err(|e| format!("serialize MCP {mcp_id}: {e}"))?;
    if !body.ends_with('\n') {
        body.push('\n');
    }
    iox::atomic_write_private(&path, body.as_bytes())
        .map_err(|e| format!("write MCP {mcp_id} agent_runtime: {e}"))
}

fn string_table_value(values: &BTreeMap<String, String>) -> toml::Value {
    toml::Value::Table(
        values
            .iter()
            .map(|(key, value)| (key.clone(), toml::Value::String(value.clone())))
            .collect(),
    )
}

fn string_table(value: Option<&toml::Value>) -> BTreeMap<String, String> {
    value
        .and_then(toml::Value::as_table)
        .map(|table| {
            table
                .iter()
                .filter_map(|(key, value)| {
                    value.as_str().map(|value| (key.clone(), value.to_string()))
                })
                .collect()
        })
        .unwrap_or_default()
}

fn count_skill_directories(root: &Path) -> Result<usize, String> {
    let entries = match fs::read_dir(root) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(0),
        Err(error) => return Err(format!("read {}: {error}", root.display())),
    };
    Ok(entries
        .filter_map(Result::ok)
        .filter(|entry| entry.path().join("SKILL.md").is_file())
        .count())
}

fn count_files_with_extension(root: &Path, extension: &str) -> Result<usize, String> {
    let entries = match fs::read_dir(root) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(0),
        Err(error) => return Err(format!("read {}: {error}", root.display())),
    };
    Ok(entries
        .filter_map(Result::ok)
        .filter(|entry| {
            entry.path().is_file()
                && entry
                    .path()
                    .extension()
                    .is_some_and(|candidate| candidate == extension)
        })
        .count())
}

fn collect_text_files(
    root: &Path,
    directory: &Path,
    output: &mut BTreeMap<String, String>,
) -> Result<(), String> {
    let entries = match fs::read_dir(directory) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("read {}: {error}", directory.display())),
    };
    for entry in entries {
        let entry = entry.map_err(|error| format!("read {}: {error}", directory.display()))?;
        let path = entry.path();
        let file_type = entry
            .file_type()
            .map_err(|error| format!("inspect {}: {error}", path.display()))?;
        if file_type.is_symlink() {
            continue;
        }
        if file_type.is_dir() {
            collect_text_files(root, &path, output)?;
        } else if file_type.is_file() {
            let relative = path
                .strip_prefix(root)
                .map_err(|error| format!("resolve fragment path: {error}"))?
                .to_string_lossy()
                .replace('\\', "/");
            let content = fs::read_to_string(&path)
                .map_err(|error| format!("read {}: {error}", path.display()))?;
            output.insert(relative, content);
        }
    }
    Ok(())
}

fn contains_regular_file(root: &Path) -> Result<bool, String> {
    if !root.exists() {
        return Ok(false);
    }
    let mut files = BTreeMap::new();
    collect_text_files(root, root, &mut files)?;
    Ok(!files.is_empty())
}

fn validate_fragment_name(name: &str) -> Result<(), String> {
    let path = Path::new(name);
    if name.is_empty()
        || path.is_absolute()
        || path.components().any(|component| {
            matches!(
                component,
                Component::ParentDir | Component::RootDir | Component::Prefix(_)
            )
        })
    {
        return Err(format!("fragment name {name:?} escapes memory/fragments"));
    }
    Ok(())
}

fn validate_reserved_markers(memory: &Memory) -> Result<(), String> {
    if memory.body.contains("agent-assistant:managed") {
        return Err(
            "memory/AGENTS.md contains the reserved marker \"agent-assistant:managed\"".to_string(),
        );
    }
    for (name, content) in &memory.fragments {
        validate_fragment_name(name)?;
        if content.contains("agent-assistant:managed") {
            return Err(format!(
                "memory fragment {name:?} contains the reserved marker \"agent-assistant:managed\""
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        load, load_mcp_servers, write_config, write_mcp_agent_runtime, write_mcp_server,
        write_memory, AgentRuntimeRecord, McpServer, Memory,
    };
    use crate::core::test_support::TestDir;
    use std::collections::BTreeMap;
    use std::fs;

    #[test]
    fn empty_home_loads_as_empty_canonical() {
        let dir = TestDir::new("source-empty");
        let canonical = load(&dir.path().join("missing")).unwrap();
        assert!(canonical.config.agents.is_empty());
        assert!(canonical.mcp_servers.is_empty());
        assert_eq!(canonical.memory, Memory::default());
    }

    #[test]
    fn config_update_preserves_unknown_fields() {
        let dir = TestDir::new("source-config-extra");
        let config_path = dir.path().join("agent-assistant.toml");
        fs::write(
            &config_path,
            "custom = \"keep\"\n\n[agents.codex]\nenabled = true\nfuture_key = \"keep agent data\"\n\n[future]\nanswer = 42\n",
        )
        .unwrap();

        let mut canonical = load(dir.path()).unwrap();
        assert!(canonical.config.existed());
        assert!(canonical.config.insert_enabled_agent("gemini"));
        write_config(dir.path(), &canonical.config).unwrap();

        let parsed: toml::Value = fs::read_to_string(config_path).unwrap().parse().unwrap();
        assert_eq!(parsed["custom"].as_str(), Some("keep"));
        assert_eq!(parsed["future"]["answer"].as_integer(), Some(42));
        assert_eq!(
            parsed["agents"]["codex"]["future_key"].as_str(),
            Some("keep agent data")
        );
        assert_eq!(parsed["agents"]["gemini"]["enabled"].as_bool(), Some(true));
    }

    #[test]
    fn memory_and_nested_fragments_round_trip() {
        let dir = TestDir::new("source-memory");
        let memory = Memory {
            body: "# Root\n\n@import ./fragments/style.md\n".to_string(),
            fragments: BTreeMap::from([
                (
                    "style.md".to_string(),
                    "Use existing styles.\n@import ./fragments/nested/more.md\n".to_string(),
                ),
                ("nested/more.md".to_string(), "Keep spacing.\n".to_string()),
            ]),
        };
        write_memory(dir.path(), &memory).unwrap();
        assert_eq!(load(dir.path()).unwrap().memory, memory);
    }

    #[test]
    fn flattened_write_cannot_orphan_existing_fragments() {
        let dir = TestDir::new("source-memory-guard");
        let memory = Memory {
            body: "@import ./fragments/one.md\n".to_string(),
            fragments: BTreeMap::from([("one.md".to_string(), "One.\n".to_string())]),
        };
        write_memory(dir.path(), &memory).unwrap();
        let error = write_memory(
            dir.path(),
            &Memory {
                body: "One.\n".to_string(),
                fragments: BTreeMap::new(),
            },
        )
        .unwrap_err();
        assert!(error.contains("composed of fragments"));
    }

    #[test]
    fn source_counts_desktop_components_and_reads_mcp_refs() {
        let dir = TestDir::new("source-components");
        fs::create_dir_all(dir.path().join("mcp")).unwrap();
        fs::create_dir_all(dir.path().join("skills/one")).unwrap();
        fs::create_dir_all(dir.path().join("hooks")).unwrap();
        fs::create_dir_all(dir.path().join("subagents")).unwrap();
        fs::write(
            dir.path().join("mcp/remote.toml"),
            "[server]\ntype = \"http\"\nurl = \"https://example.test/mcp?token=hidden\"\n[server.headers]\nAuthorization = \"${env:MCP_TOKEN}\"\n",
        )
        .unwrap();
        fs::write(dir.path().join("skills/one/SKILL.md"), "# One\n").unwrap();
        fs::write(
            dir.path().join("hooks/after.toml"),
            "[hook]\ncommand = \"ok\"\n",
        )
        .unwrap();
        fs::write(dir.path().join("subagents/reviewer.md"), "# Review\n").unwrap();

        let canonical = load(dir.path()).unwrap();
        assert_eq!(canonical.skills, 1);
        assert_eq!(canonical.hooks, 1);
        assert_eq!(canonical.subagents, 1);
        assert_eq!(canonical.mcp_servers.len(), 1);
        assert_eq!(
            canonical.mcp_servers[0].headers["Authorization"],
            "${env:MCP_TOKEN}"
        );
        assert_eq!(canonical.mcp_servers[0].name, "remote");
    }

    #[test]
    fn writes_global_mcp_recipe_without_plaintext_secret_values() {
        let dir = TestDir::new("source-write-mcp");
        let server = McpServer {
            id: "chrome-devtools".to_string(),
            name: "chrome-devtools".to_string(),
            recipe: "chrome-devtools".to_string(),
            runner: "npx".to_string(),
            package: "chrome-devtools-mcp@latest".to_string(),
            args: vec!["--no-usage-statistics".to_string()],
            ..McpServer::default()
        };
        write_mcp_server(dir.path(), &server).unwrap();
        let loaded = load(dir.path()).unwrap();
        assert_eq!(loaded.mcp_servers[0], server);
    }

    #[test]
    fn writes_and_loads_agent_runtime_status() {
        let dir = TestDir::new("source-agent-runtime");
        let server = McpServer {
            id: "chrome-devtools".to_string(),
            name: "chrome-devtools".to_string(),
            recipe: "chrome-devtools".to_string(),
            runner: "npx".to_string(),
            package: "chrome-devtools-mcp@latest".to_string(),
            args: vec!["--no-usage-statistics".to_string()],
            ..McpServer::default()
        };
        write_mcp_server(dir.path(), &server).unwrap();

        // 写入 agent_runtime
        let record = AgentRuntimeRecord {
            status: "functional-passed".to_string(),
            verified_at: "2026-10-01T15:00:00Z".to_string(),
        };
        write_mcp_agent_runtime(dir.path(), "chrome-devtools", "cursor", &record).unwrap();

        // 验证持久化写回并能正确载入
        let loaded = load_mcp_servers(dir.path()).unwrap();
        assert_eq!(loaded.len(), 1);
        let loaded_record = loaded[0]
            .agent_runtime
            .get("cursor")
            .expect("cursor runtime record must exist");
        assert_eq!(loaded_record.status, "functional-passed");
        assert_eq!(loaded_record.verified_at, "2026-10-01T15:00:00Z");
    }
}
