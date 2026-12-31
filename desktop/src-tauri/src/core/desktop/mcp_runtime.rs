//! mcp_runtime 模块 — MCP 服务器功能测试器
//!
//! 通过启动真实进程对 MCP 服务器进行功能测试，使用 Agent 原生配置，不修改任何文件。
//!
//! ## 测试流程
//!
//! 1. 根据服务器配置判断传输层（stdio 或 HTTP）
//! 2. 在子进程中启动 `npx`（stdio）或向端点发送请求（HTTP）
//! 3. 按照 MCP JSON-RPC 2.0 协议发送 `initialize` 请求
//! 4. 解析响应，提取服务器内容列表（tools/resources/prompts）
//! 5. 在 `REQUEST_TIMEOUT`（默认 20 秒）内必须完成，超时返回错误状态
//!
//! 测试结果会写回母版 TOML 的 `[agent_runtime.<agent_id>]` 节，
//! 供应用重启后在 Snapshot 层恢复 🟢 状态。

use super::model::{RuntimeCheck, RuntimeDetail};
use crate::core::source::McpServer;
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant};

/// 单次响应的最大字节数限制：1 MiB
const RESPONSE_LIMIT: u64 = 1024 * 1024;
/// 连接超时上限：20 秒
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
/// 默认遥控协议版本
const PROTOCOL: &str = "2024-11-05";

#[cfg(test)]
#[path = "mcp_runtime_tests.rs"]
mod tests;

pub(super) fn runtime_check(server: &McpServer, target: Option<&str>) -> (String, RuntimeDetail) {
    let start = Instant::now();
    let mut detail = RuntimeDetail {
        protocol: if server.url.is_empty() {
            "stdio"
        } else {
            "http"
        }
        .into(),
        latency_ms: None,
        tool_count: None,
        server_name: None,
        error: None,
        checked_at: time::OffsetDateTime::now_utc()
            .format(&time::format_description::well_known::Rfc3339)
            .unwrap_or_default(),
        checks: ["connection", "tools", "function"]
            .map(|stage| RuntimeCheck {
                stage: stage.into(),
                status: "not-run".into(),
                message: "尚未执行".into(),
            })
            .into(),
    };
    let result = open_session(server)
        .and_then(|mut session| probe(session.as_mut(), server, target, &mut detail));
    let status = match result {
        Ok(status) => status,
        Err(error) => {
            let message = redact(&error, server);
            if let Some(check) = detail
                .checks
                .iter_mut()
                .find(|check| check.status == "not-run")
            {
                check.status = "failed".into();
                check.message.clone_from(&message);
            }
            detail.error = Some(message);
            "failed"
        }
    };
    detail.latency_ms = Some(start.elapsed().as_millis() as u64);
    (status.into(), detail)
}

fn redact(message: &str, server: &McpServer) -> String {
    let mut clean = message.to_owned();
    for value in server.env.values().chain(server.headers.values()) {
        if !value.is_empty() {
            clean = clean.replace(value, "[credential]");
        }
    }
    clean.chars().take(600).collect()
}

fn passed(detail: &mut RuntimeDetail, index: usize, message: String) {
    detail.checks[index].status = "passed".into();
    detail.checks[index].message = message;
}

fn probe(
    session: &mut dyn Session,
    server: &McpServer,
    target: Option<&str>,
    detail: &mut RuntimeDetail,
) -> Result<&'static str, String> {
    let init = session.request(
        "initialize",
        json!({
            "protocolVersion": PROTOCOL, "capabilities": {},
            "clientInfo": {"name": "agent-assistant-test", "version": env!("CARGO_PKG_VERSION")}
        }),
    )?;
    let version = init["protocolVersion"]
        .as_str()
        .ok_or("初始化响应缺少协议版本")?;
    if ![PROTOCOL, "2025-03-26", "2025-06-18", "2025-11-25"].contains(&version)
        || !init["capabilities"].is_object()
        || init["serverInfo"]["version"].as_str().is_none()
    {
        return Err("初始化响应无效或协议版本不受支持".into());
    }
    let name = init["serverInfo"]["name"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or("初始化响应缺少服务名")?;
    detail.server_name = Some(redact(name, server));
    session.initialized(version)?;
    passed(detail, 0, "已启动服务并完成 MCP 握手".into());

    if !init["capabilities"]["tools"].is_object() {
        return Err("服务未声明工具能力，无法执行功能测试".into());
    }
    let mut names = BTreeSet::new();
    let mut cursors = BTreeSet::new();
    let mut params = json!({});
    loop {
        let list = session.request("tools/list", params)?;
        let tools = list["tools"].as_array().ok_or("工具列表响应格式无效")?;
        for tool in tools {
            let name = tool["name"]
                .as_str()
                .filter(|s| !s.is_empty())
                .ok_or("工具列表包含无效工具名")?;
            names.insert(name.to_string());
        }
        match list.get("nextCursor") {
            None | Some(Value::Null) => break,
            Some(Value::String(cursor)) if !cursor.is_empty() => {
                if cursors.len() >= 32 || !cursors.insert(cursor.clone()) {
                    return Err("工具列表分页未结束，已停止测试".into());
                }
                params = json!({"cursor": cursor});
            }
            _ => return Err("工具列表分页标记无效".into()),
        }
    }
    detail.tool_count = Some(names.len());
    passed(detail, 1, format!("实际发现 {} 个工具", names.len()));

    // Only explicitly reviewed read-only probes may run; never guess a tool or its arguments.
    let kind = if server.recipe.is_empty() {
        &server.id
    } else {
        &server.recipe
    };
    let (tool, arguments, node) = match kind.as_str() {
        "f2c-mcp" => {
            let Some(target) = target.filter(|target| !target.trim().is_empty()) else {
                detail.checks[2].message =
                    "需要填写当前 Token 有权访问的 Figma 节点链接，功能尚未验证".into();
                return Ok("not-tested");
            };
            let (file_key, node) = figma_target(target)?;
            (
                "get_image",
                json!({"fileKey": file_key, "ids": node, "format": "png"}),
                Some(node),
            )
        }
        "chrome-devtools" => ("list_pages", json!({}), None),
        _ => {
            detail.checks[2].message =
                "此 MCP 尚无已定义的只读功能测试；连接成功不代表功能可用".into();
            return Ok("not-tested");
        }
    };
    if !names.contains(tool) {
        return Err(format!("服务未提供功能测试所需的 {tool} 工具"));
    }
    let result = session.request("tools/call", json!({"name": tool, "arguments": arguments}))?;
    let evidence = validate_tool_result(tool, &result, node.as_deref())?;
    passed(detail, 2, evidence);
    Ok("functional-passed")
}

fn figma_target(target: &str) -> Result<(String, String), String> {
    let invalid = || "请填写含 node-id 的 Figma 节点链接".to_string();
    let url = url::Url::parse(target.trim()).map_err(|_| invalid())?;
    if url.scheme() != "https" || !matches!(url.host_str(), Some("figma.com" | "www.figma.com")) {
        return Err(invalid());
    }
    let parts: Vec<_> = url.path_segments().ok_or_else(invalid)?.collect();
    if parts.len() < 2 || !matches!(parts[0], "file" | "design") || parts[1].is_empty() {
        return Err(invalid());
    }
    let node = url
        .query_pairs()
        .find(|(key, _)| key == "node-id")
        .map(|(_, value)| value.replace('-', ":"))
        .ok_or_else(invalid)?;
    let node_parts: Vec<_> = node.split(':').collect();
    if node_parts.len() != 2
        || node_parts
            .iter()
            .any(|s| s.is_empty() || !s.chars().all(|c| c.is_ascii_digit()))
    {
        return Err(invalid());
    }
    Ok((parts[1].into(), node))
}

fn validate_tool_result(tool: &str, result: &Value, node: Option<&str>) -> Result<String, String> {
    let texts: Vec<_> = result["content"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|block| block["text"].as_str())
        .collect();
    if result["isError"].as_bool() == Some(true) {
        return Err(format!("{tool} 调用失败：{}", texts.join("\n")));
    }
    // F2C 0.4.9 returns "Error: ..." text without isError on API/auth failures.
    if let Some(error) = texts
        .iter()
        .find(|text| text.trim_start().to_ascii_lowercase().starts_with("error:"))
    {
        return Err(format!("{tool} 调用失败：{error}"));
    }
    match tool {
        "get_image" => {
            let data = result
                .get("structuredContent")
                .cloned()
                .or_else(|| {
                    texts
                        .iter()
                        .find_map(|text| serde_json::from_str::<Value>(text).ok())
                })
                .ok_or("get_image 未返回有效的图片结果")?;
            if data.get("err").is_some_and(|error| !error.is_null()) {
                return Err(format!("get_image 返回错误：{}", data["err"]));
            }
            let image = data["images"][node.unwrap_or_default()]
                .as_str()
                .and_then(|value| url::Url::parse(value).ok())
                .filter(|url| matches!(url.scheme(), "https" | "http") && url.host_str().is_some())
                .ok_or("get_image 未返回所选节点的有效图片地址；请检查权限和节点")?;
            // Do not expose signed image URLs. This verifies the Figma export operation,
            // not a separate image download or all other F2C tools.
            drop(image);
            Ok("get_image 已实际导出所选节点，并返回有效图片地址".into())
        }
        "list_pages" => {
            let count = texts
                .iter()
                .flat_map(|text| text.lines())
                .filter(|line| {
                    line.split_once(':').is_some_and(|(id, rest)| {
                        id.trim().parse::<u64>().is_ok() && !rest.trim().is_empty()
                    })
                })
                .count();
            if count == 0 {
                return Err("list_pages 未返回可验证的浏览器页面".into());
            }
            Ok(format!("list_pages 已实际连接浏览器，返回 {count} 个页面"))
        }
        _ => Err("未定义工具结果校验规则".into()),
    }
}

trait Session {
    fn request(&mut self, method: &str, params: Value) -> Result<Value, String>;
    fn initialized(&mut self, version: &str) -> Result<(), String>;
}

fn open_session(server: &McpServer) -> Result<Box<dyn Session>, String> {
    if !server.url.is_empty() {
        return Ok(Box::new(HttpSession {
            endpoint: server.url.clone(),
            headers: server.headers.clone(),
            agent: ureq::Agent::config_builder()
                .timeout_global(Some(REQUEST_TIMEOUT))
                .build()
                .into(),
            id: 0,
            session_id: None,
            version: None,
        }));
    }
    if server.command.is_empty() {
        return Err("未配置运行命令".into());
    }
    let mut command = Command::new(&server.command);
    command
        .args(&server.args)
        .envs(&server.env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = command
        .spawn()
        .map_err(|error| format!("启动 MCP 失败：{error}"))?;
    let input = child.stdin.take();
    let output = child.stdout.take().expect("piped stdout");
    if let Some(mut stderr) = child.stderr.take() {
        std::thread::spawn(move || {
            // Drain without retaining logs that might contain credentials.
            let _ = std::io::copy(&mut stderr, &mut std::io::sink());
        });
    }
    let (sender, receiver) = mpsc::sync_channel(32);
    std::thread::spawn(move || {
        let mut reader = BufReader::new(output);
        loop {
            let mut line = String::new();
            match reader
                .by_ref()
                .take(RESPONSE_LIMIT + 1)
                .read_line(&mut line)
            {
                Ok(0) => break,
                Ok(_) if line.len() as u64 <= RESPONSE_LIMIT => {
                    if let Ok(value) = serde_json::from_str::<Value>(&line) {
                        if sender.send(Ok(value)).is_err() {
                            break;
                        }
                    }
                }
                _ => {
                    let _ = sender.send(Err("MCP 响应过大或无法读取".into()));
                    break;
                }
            }
        }
    });
    Ok(Box::new(StdioSession {
        child,
        input,
        receiver,
        id: 0,
    }))
}

fn rpc_result(response: Value) -> Result<Value, String> {
    if response.get("error").is_some() {
        // Native error messages can contain secrets; the outer boundary redacts them.
        return Err(format!(
            "MCP 请求失败：{}",
            response["error"]["message"].as_str().unwrap_or("协议错误")
        ));
    }
    response
        .get("result")
        .filter(|value| value.is_object())
        .cloned()
        .ok_or_else(|| "MCP 响应缺少有效结果".into())
}

struct StdioSession {
    child: Child,
    input: Option<ChildStdin>,
    receiver: Receiver<Result<Value, String>>,
    id: u64,
}

impl StdioSession {
    fn send(&mut self, value: &Value) -> Result<(), String> {
        let input = self.input.as_mut().ok_or("MCP 输入通道已关闭")?;
        writeln!(input, "{value}")
            .and_then(|_| input.flush())
            .map_err(|error| format!("发送 MCP 请求失败：{error}"))
    }
}

impl Session for StdioSession {
    fn request(&mut self, method: &str, params: Value) -> Result<Value, String> {
        self.id += 1;
        self.send(&json!({"jsonrpc": "2.0", "id": self.id, "method": method, "params": params}))?;
        let deadline = Instant::now() + REQUEST_TIMEOUT;
        loop {
            let response = self
                .receiver
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .map_err(|error| match error {
                    mpsc::RecvTimeoutError::Timeout => format!("{method} 响应超时（20 秒）"),
                    mpsc::RecvTimeoutError::Disconnected => {
                        format!("{method} 响应前进程已退出或关闭输出")
                    }
                })??;
            if response["jsonrpc"] == "2.0" && response["id"].as_u64() == Some(self.id) {
                return rpc_result(response);
            }
            if Instant::now() >= deadline {
                return Err(format!("{method} 响应超时"));
            }
        }
    }

    fn initialized(&mut self, _version: &str) -> Result<(), String> {
        self.send(&json!({"jsonrpc": "2.0", "method": "notifications/initialized"}))
    }
}

impl Drop for StdioSession {
    fn drop(&mut self) {
        drop(self.input.take());
        // npx spawns a descendant; terminate the private process group as well.
        #[cfg(unix)]
        let _ = Command::new("/bin/kill")
            .args(["-KILL", "--", &format!("-{}", self.child.id())])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        #[cfg(windows)]
        let _ = Command::new("taskkill")
            .args(["/PID", &self.child.id().to_string(), "/T", "/F"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

struct HttpSession {
    endpoint: String,
    headers: std::collections::BTreeMap<String, String>,
    agent: ureq::Agent,
    id: u64,
    session_id: Option<String>,
    version: Option<String>,
}

impl HttpSession {
    fn send(&mut self, body: Value) -> Result<Option<Value>, String> {
        // Keep the configured endpoint verbatim and apply its configured authentication.
        let mut request = self.agent.post(&self.endpoint);
        for (key, value) in &self.headers {
            request = request.header(key, value);
        }
        request = request
            .header("Content-Type", "application/json")
            .header("Accept", "application/json, text/event-stream");
        if let Some(id) = &self.session_id {
            request = request.header("Mcp-Session-Id", id);
        }
        if let Some(version) = &self.version {
            request = request.header("MCP-Protocol-Version", version);
        }
        let mut response = request
            .send_json(&body)
            .map_err(|error| format!("HTTP MCP 请求失败：{error}"))?;
        if let Some(id) = response
            .headers()
            .get("mcp-session-id")
            .and_then(|v| v.to_str().ok())
        {
            self.session_id = Some(id.into());
        }
        if body.get("id").is_none() {
            return Ok(None);
        }
        let sse = response
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.starts_with("text/event-stream"));
        let mut reader = BufReader::new(response.body_mut().as_reader().take(RESPONSE_LIMIT + 1));
        if sse {
            let mut data = String::new();
            let mut total = 0;
            loop {
                let mut line = String::new();
                let read = reader
                    .read_line(&mut line)
                    .map_err(|error| error.to_string())?;
                total += read;
                if total as u64 > RESPONSE_LIMIT {
                    return Err("HTTP MCP 响应过大".into());
                }
                if line.trim().is_empty() || read == 0 {
                    if let Ok(value) = serde_json::from_str::<Value>(&data) {
                        if value["jsonrpc"] == "2.0" && value["id"] == body["id"] {
                            return Ok(Some(value));
                        }
                    }
                    data.clear();
                    if read == 0 {
                        break;
                    }
                } else if let Some(value) = line.strip_prefix("data:") {
                    data.push_str(value.trim_start());
                }
            }
            return Err("HTTP MCP 未返回对应请求的结果".into());
        }
        let mut text = String::new();
        reader
            .read_to_string(&mut text)
            .map_err(|error| error.to_string())?;
        if text.len() as u64 > RESPONSE_LIMIT {
            return Err("HTTP MCP 响应过大".into());
        }
        let value: Value = serde_json::from_str(&text).map_err(|_| "HTTP MCP 响应不是有效 JSON")?;
        if value["jsonrpc"] != "2.0" || value["id"] != body["id"] {
            return Err("HTTP MCP 响应与请求不匹配".into());
        }
        Ok(Some(value))
    }
}

impl Session for HttpSession {
    fn request(&mut self, method: &str, params: Value) -> Result<Value, String> {
        self.id += 1;
        let response = self
            .send(json!({"jsonrpc": "2.0", "id": self.id, "method": method, "params": params}))?
            .ok_or("HTTP MCP 未返回结果")?;
        rpc_result(response)
    }

    fn initialized(&mut self, version: &str) -> Result<(), String> {
        self.version = Some(version.into());
        self.send(json!({"jsonrpc": "2.0", "method": "notifications/initialized"}))?;
        Ok(())
    }
}
