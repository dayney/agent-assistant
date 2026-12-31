/**
 * 应用入口文件
 *
 * 使用 React 18 的 createRoot API 将根组件 <App /> 挂载到 index.html 中的 #root 容器。
 * StrictMode 在开发环境下会对组件进行双次渲染，用于提前发现副作用问题，生产构建时无性能开销。
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import "./app.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
