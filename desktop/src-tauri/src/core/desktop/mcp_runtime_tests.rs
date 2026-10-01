use super::*;

const TARGET: &str = "https://www.figma.com/design/testFile/test?node-id=1-2";

#[cfg(unix)]
fn fixture(tool_result: Value, expected_args: &str) -> McpServer {
    // An actual child process speaks MCP on stdin/stdout. It exits unless the
    // client sends each protocol step in order and calls the intended node.
    let init = json!({"jsonrpc":"2.0","id":1,"result":{
        "protocolVersion":PROTOCOL,"capabilities":{"tools":{}},
        "serverInfo":{"name":"fixture","version":"1"}
    }});
    let list = json!({"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"get_image"}]}});
    let result = json!({"jsonrpc":"2.0","id":3,"result":tool_result});
    McpServer {
        id: "f2c-mcp".into(),
        command: "sh".into(),
        args: vec![
            "-c".into(),
            format!(
                r#"
read -r request
case "$request" in *'"method":"initialize"'*) ;; *) exit 1 ;; esac
printf '%s\n' '{init}'
read -r request
case "$request" in *'"method":"notifications/initialized"'*) ;; *) exit 2 ;; esac
read -r request
case "$request" in *'"method":"tools/list"'*) ;; *) exit 3 ;; esac
printf '%s\n' '{list}'
read -r request
case "$request" in *'"method":"tools/call"'*) ;; *) exit 4 ;; esac
case "$request" in *'{expected_args}'*) ;; *) exit 5 ;; esac
printf '%s\n' '{result}'
"#
            ),
        ],
        ..Default::default()
    }
}

#[test]
#[cfg(unix)]
fn executes_actual_tool_and_requires_selected_node_result() {
    let server = fixture(
        json!({"content":[{"type":"text","text":
            r#"{"err":null,"images":{"1:2":"https://example.com/image.png"}}"#
        }]}),
        r#""arguments":{"fileKey":"testFile","format":"png","ids":"1:2"}"#,
    );
    let (status, detail) = runtime_check(&server, Some(TARGET));
    assert_eq!(status, "functional-passed", "{:?}", detail.error);
    assert!(detail.checks.iter().all(|check| check.status == "passed"));
    assert_eq!(detail.tool_count, Some(1));
    assert!(detail.checks[2].message.contains("get_image"));
    assert!(!detail.checked_at.is_empty());
}

#[test]
#[cfg(unix)]
fn missing_target_never_passes_functional_check() {
    let server = fixture(json!({}), "unused");
    let (status, detail) = runtime_check(&server, None);
    assert_eq!(status, "not-tested");
    assert_eq!(detail.checks[0].status, "passed");
    assert_eq!(detail.checks[1].status, "passed");
    assert_eq!(detail.checks[2].status, "not-run");
    assert!(detail.checks[2].message.contains("Figma"));
}

#[test]
#[cfg(unix)]
fn token_rejection_inside_successful_rpc_envelope_fails_and_redacts() {
    let mut server = fixture(
        json!({"content":[{"type":"text","text":
            "Error: 403 Invalid token fixture-credential"
        }]}),
        r#""name":"get_image""#,
    );
    server
        .env
        .insert("personalToken".into(), "fixture-credential".into());
    let (status, detail) = runtime_check(&server, Some(TARGET));
    assert_eq!(status, "failed");
    assert_eq!(detail.checks[2].status, "failed");
    let message = detail.error.unwrap();
    assert!(message.contains("403"));
    assert!(!message.contains("fixture-credential"));
}

#[test]
fn empty_results_wrong_nodes_and_tool_errors_never_pass() {
    for response in [
        json!({}),
        json!({"isError":true,"content":[{"type":"text","text":"denied"}]}),
        json!({"structuredContent":{"images":{"1:2":null}}}),
        json!({"structuredContent":{"images":{"9:9":"https://example.com/image"}}}),
        json!({"structuredContent":{"err":"403","images":{"1:2":"https://example.com/image"}}}),
        json!({"content":[{"type":"text","text":"Error: Invalid token"}]}),
    ] {
        assert!(validate_tool_result("get_image", &response, Some("1:2")).is_err());
    }
}

#[test]
fn validates_figma_links_without_inventing_resource_ids() {
    assert_eq!(
        figma_target(TARGET).unwrap(),
        ("testFile".into(), "1:2".into())
    );
    assert_eq!(
        figma_target("https://figma.com/file/abc/name?node-id=1%3A2")
            .unwrap()
            .1,
        "1:2"
    );
    for target in [
        "",
        "https://example.com/design/a?node-id=1-2",
        "https://figma.com/design/a",
        "https://figma.com/design/a?node-id=garbage",
    ] {
        assert!(figma_target(target).is_err());
    }
}

#[test]
fn chrome_requires_browser_pages_not_just_arbitrary_text() {
    assert!(validate_tool_result(
        "list_pages",
        &json!({"content":[{"type":"text","text":
            "# list_pages response\n## Pages\n1: about:blank [selected]\n2: https://example.com"
        }]}),
        None
    )
    .unwrap()
    .contains("2 个页面"));
    assert!(validate_tool_result(
        "list_pages",
        &json!({"content":[{"type":"text","text":"ready"}]}),
        None
    )
    .is_err());
}

#[test]
fn http_preserves_endpoint_auth_session_and_executes_read_only_tool() {
    use std::net::TcpListener;
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}/custom", listener.local_addr().unwrap());
    let worker = std::thread::spawn(move || {
        for index in 0..4 {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut headers = String::new();
            let mut length = 0;
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" {
                    break;
                }
                if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    length = value.trim().parse().unwrap();
                }
                headers.push_str(&line.to_ascii_lowercase());
            }
            assert!(headers.starts_with("post /custom "));
            assert!(headers.contains("authorization: bearer fixture-http"));
            if index > 0 {
                assert!(headers.contains("mcp-session-id: test-session"));
            }
            let mut bytes = vec![0; length];
            reader.read_exact(&mut bytes).unwrap();
            let request: Value = serde_json::from_slice(&bytes).unwrap();
            let body = match index {
                0 => json!({"jsonrpc":"2.0","id":1,"result":{"protocolVersion":PROTOCOL,
                    "serverInfo":{"name":"fixture","version":"1"},"capabilities":{"tools":{}}}}),
                1 => {
                    assert_eq!(request["method"], "notifications/initialized");
                    write!(
                        stream,
                        "HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                    )
                    .unwrap();
                    continue;
                }
                2 => {
                    assert_eq!(request["method"], "tools/list");
                    json!({"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"list_pages"}]}})
                }
                _ => {
                    assert_eq!(request["params"]["name"], "list_pages");
                    json!({"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"text","text":"1: about:blank"}]}})
                }
            };
            let payload = format!("event: message\ndata: {body}\n\n");
            write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nMcp-Session-Id: test-session\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}", payload.len()).unwrap();
        }
    });
    let server = McpServer {
        id: "chrome-devtools".into(),
        url: endpoint,
        headers: [("Authorization".into(), "Bearer fixture-http".into())].into(),
        ..Default::default()
    };
    let (status, detail) = runtime_check(&server, None);
    worker.join().unwrap();
    assert_eq!(status, "functional-passed", "{:?}", detail.error);
}
