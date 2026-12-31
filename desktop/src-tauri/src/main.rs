// 在 Windows 发布构建中隐藏控制台窗口（防止出现黑色命令行弹窗）
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // 直接委托给 lib.rs 的 run() 函数，保持 main.rs 的简洁性。
    // Tauri 应用的所有启动逻辑均在 lib.rs 的 run() 中集中管理。
    agent_assistant_lib::run();
}
