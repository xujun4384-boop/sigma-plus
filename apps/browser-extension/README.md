# Sigma Plus 浏览器桥（Chrome / Edge 扩展）

让 Sigma Plus 通过本地 WebSocket 操控你正在用的浏览器：读取页面结构、按语义点击、填写表单、截图等。
扩展本身不联网、不保存页面内容；它只连接本机的 `ws://127.0.0.1:8765/ws/browser`，由 `network-bridge` MCP 服务端转发命令。

## 安装

1. 打开 `chrome://extensions`（Edge 为 `edge://extensions`），打开「开发者模式」。
2. 点「加载已解压的扩展程序」，选择本目录 `apps/browser-extension`。
3. 确认扩展已启用。点击工具栏图标可以看到连接状态与「重新连接」。

## 连接

1. 在 Sigma Plus 里打开「设置 → MCP」，安装并启用 `network-bridge`（订阅市场里的内置条目）。
2. 扩展会自动连接 `ws://127.0.0.1:8765/ws/browser`；连接成功后 popup 显示「已连接到 Sigma」。
3. 在对话里让模型操作浏览器，它会调用 `network_bridge` 工具。

端口可用环境变量 `NETWORK_BRIDGE_PORT` 调整；扩展侧如需改地址，在扩展页点「服务工作线程」打开控制台执行：

```js
chrome.storage.local.set({ sigmaWsUrl: 'ws://127.0.0.1:8765/ws/browser' })
```

## 说明

- 扩展没有侧边面板：所有操作都由 Sigma Plus 发起，popup 只用于查看连接状态和手动重连。
- 需要 `debugger` 权限，用于 CDP 点击 / 输入 / 截图（绕过遮挡与跨域 iframe）。
- 站点记忆（`site_memory_*`）保存在扩展自己的 `chrome.storage.local`，不会上传。
