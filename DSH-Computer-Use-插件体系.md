# DSH Computer Use 插件体系解析（Omega 环境）

> 调研对象：`C:\Users\Landis\Desktop\Omega`（Omega 自研 Electron 壳 + `_refs/deepseek-harness` 内核）
> 内核版本：DeepSeek Harness `0.2.2-rc.2`
> 调研日期：2026-09-28

---

## 目录

- [一、Omega 与 DSH 的关系](#一omega-与-dsh-的关系)
- [二、computer-use 插件拓扑（7 个包）](#二computer-use-插件拓扑7-个包)
- [三、核心设计](#三核心设计)
- [四、组合包 dsh-cua-bundle](#四组合包-dsh-cua-bundle)
- [五、平台差异要点](#五平台差异要点)
- [六、Omega 实例实测结论](#六omega-实例实测结论)
- [七、在本机启用 Computer Use 的步骤](#七在本机启用-computer-use-的步骤)
- [八、相关文件索引](#八相关文件索引)

---

## 一、Omega 与 DSH 的关系

Omega 是自研 Electron 外壳，内核为 `_refs/deepseek-harness`（即 DSH / DeepSeek Harness）。

| 配置项 | 值 | 来源 |
|---|---|---|
| productName | Omega | `app/omega.config.json` |
| appId | com.omega.desktop | 同上 |
| port | 7744 | 同上 |
| kernelDir | `_refs/deepseek-harness` | 同上 |
| kernelEntry | `["--import", "tsx/esm", "apps/cli/src/bin.ts"]` | 同上 |
| homeDir | `.omega/home` | 同上 |
| userDataDir | `.omega/electron` | 同上 |
| startupTimeoutMs | 90000 | 同上 |

**启动链路**（`app/electron/main.cjs`）：

```
Electron 主进程
  └─ spawn(node, [...kernelEntry, 'web', '--no-open', '--port', '7744'])
       cwd = _refs/deepseek-harness
       env = { ...process.env, DSH_HOME: <Omega>/.omega/home }
  └─ 等待 stdout 匹配 /dsh web:\s*(https?:\/\/\S+)/ 后打开原生窗口
```

**Profile 位置**：`.omega/home/profiles/{web,headless}`

Omega 现有 profile `web` 的 bundles：

```json
{
  "dsh": {
    "profile": {
      "bundles": [
        "@deepseek-ai/dsh-base",
        "@deepseek-ai/dsh-web-app",
        "@local/dsh-video-production",
        "@deepseek-ai/dsh-experimental-voice-input-bundle"
      ]
    }
  }
}
```

---

## 二、computer-use 插件拓扑（7 个包）

```
packages/computer-use/computer-use                       @deepseek-ai/dsh-computer-use
└── 注册表：独占槽位，无模型可见工具

packages/experimental/cua                                @deepseek-ai/dsh-cua
└── 共享 CUA 核心：工具注册、应用授权、权限页面

packages/experimental/cua-bundle                         @deepseek-ai/dsh-cua-bundle
└── 官方组合包：插件页开关 + 平台 provider 装配

packages/experimental/cua-macos                          @deepseek-ai/dsh-experimental-cua-macos
└── macOS 原生 provider（Swift helper）

packages/experimental/cua-windows                        @deepseek-ai/dsh-cua-windows
└── Windows 原生 provider（C# helper）

packages/experimental/computer-use-cua-driver-mcp        @deepseek-ai/dsh-experimental-computer-use-cua-driver-mcp
└── 通过 MCP 连接已安装的 cua-driver 可执行文件

packages/experimental/computer-use-cua-driver-native     @deepseek-ai/dsh-experimental-computer-use-cua-driver-native
└── 通过 npm 原生 SDK（@trycua/cua-driver 0.28.0）运行
```

### 与 browser-use 的平行关系

仓库里有一套完全对称但**不共享任何代码**的 browser-use 体系：

| computer-use | browser-use |
|---|---|
| `dsh-computer-use`（注册表） | `dsh-browser-use`（注册表） |
| `dsh-cua`（共享核心） | `dsh-browser-use-runtime`（共享运行时） |
| `dsh-cua-macos` / `dsh-cua-windows`（原生 provider） | `browser-use-playwright-mcp` / `browser-use-chrome-devtools-mcp` / `browser-use-stagehand-native` |

两者设计范式相同：**服务只注册名称，提供方自带工具**。

---

## 三、核心设计

### 3.1 独占注册表

`packages/computer-use/computer-use/src/index.ts`

```ts
export class ComputerUseRegistry extends Service {
  get providerName(): ComputerUseProviderName | undefined
  register(name: ComputerUseProviderName): () => Promise<void> {
    if (this.registration !== undefined) {
      throw new Error(`computer use provider "${this.registration}" is already registered`)
    }
    // ...effect disposer
  }
}
```

要点：
- 全局只允许 **一个** computer-use provider，同名重复注册也报错。
- 注册表**不含**任何驱动对象、操作接口或 provider 选择器。
- 提供方必须先停掉工具、关掉资源、等待自有任务结束，再释放注册。
- `ctx.computerUse.providerName` 在释放前一直报告当前 provider 名。
- 提供方不能被模型在运行时切换，只能靠配置选择。

### 3.2 共享 CUA 核心

`packages/experimental/cua/src/index.ts` 的 `installCua(ctx, config, backend)`：

- `CuaBackend` 契约：
  ```ts
  interface CuaBackend {
    helperPath: string
    createChannel: NativeChannelFactory
    getGuidance(kind: 'raw' | 'standalone'): string
    capabilities: CuaStartupCapabilities
    acceptsPidSelector?: boolean
    sendKeyEvent?: (...) => Promise<JsonValue>
    permissionParameters: (method, permission, locale) => Record<string, JsonValue>
  }
  ```

#### 原生工具 `cua`

工具名 `cua`，参数 `{ method, params }`（zod discriminated union）。方法清单：

| 分类 | 方法 |
|---|---|
| 能力/发现 | `getCapabilities`、`listApps`、`findApps`、`getState` |
| 应用选择 | `getApp`、`activate`、`show` |
| 窗口 | `listWindows`（→ `getWindows`）、`getWindow`（无原生方法） |
| 辅助功能树 | `getAccessibilityTree`（→ `getState`）、`listActions`、`invoke`、`performAction`、`setValue`、`selectText` |
| 鼠标 | `screenshot`（→ `getScreenshot`）、`mouseMove`、`click`、`scroll`、`drag` |
| 键盘 | `typeText`、`paste`、`pressKey`、`sendKeyEvent` |

工具描述：

> Inspect desktop access, select an application and window, read AX state, capture screenshots or dispatch input. Use appHandle from getApp; verify actions by reading fresh state.

#### 两种工具形态（preset 决定）

配置项 `agentPreset`（默认 `"ptc"`，可设 `false`）：

| preset | 获得的工具 | 说明 |
|---|---|---|
| `ptc` | 原始 `cua` 工具 | 直接调用 `{method, params}` |
| 其他已组合 preset（standard / minimal / creative） | `cua_run_code` | 独立持久 Node 环境，预置全局 `cua` 对象 |
| `agentPreset: false` | 全局注册原始 `cua` | 不创建私有运行时 |

`cua_run_code` 工具描述：

> Run a TypeScript program to observe and operate desktop applications. The global cua object is ready to use; retain application and window objects across calls. Only tools.cua is available inside the program. Call other session tools directly. Use inspect(...values) to display selected text and images.

实现要点（`experimental/cua/src/tool-registration.ts`）：
- `cua_run_code` 复用 PTC 程序工具工厂，由 CUA 提供方持有**隔离的 Node 运行时**（`executionMode: 'persistent-in-memory'`, `scriptPersistence: false`），每个 Agent 用 `stateOwner` 选独立保留进程。
- 程序开始前通过 `registerEnvironmentInitializer` 自动安装 `globalThis.cua`（`connectCua(() => tools.cua)`）。
- 私有工具不会出现在模型可直接调用的工具列表里。
- Agent 销毁 → 先销毁程序工具并等其执行结束 → 再注销初始化程序 → 再关运行时。

#### 共享指引文本

`packages/experimental/cua/src/guidance.ts` 导出 `COMMON_GUIDANCE`，包含完整方法目录与规则：

- 始终先 `cua.getCapabilities()` 确认当前平台支持哪些 API。
- 动作只返回 `dispatched`（是否派发），**不代表效果达成**；动作后必须读新状态确认。
- `sessionLocked` 为 true 时停止 UI 操作，让用户解锁桌面。
- `cua.getApp` 会触发用户同意；被拒后不得绕过或换工具规避。
- 截图和指针输入**必须**通过显式窗口对象。
- 元素 ID 是不透明字符串，来自最近一次 AX 快照；新读取会作废旧 ID。
- 相对坐标 `relative: true` 用 0–999 的千分比整数；绝对坐标基于最近一次截图像素。
- `FOREGROUND_REQUIRED` 需显式 `app.activate()` 后重新观察；激活永不自动。
- `WINDOW_CHANGED` / `STALE_SNAPSHOT` / `SCREENSHOT_REQUIRED` 要求重新观察后才能重试。

`withSystemPointerGuidance()` 为声明 `systemPointer` 的 provider 追加系统指针说明（含"子代理不能请求物理移动"）。

### 3.3 两段式授权模型

#### ① 系统权限（运行 DSH 的那台电脑）

| 平台 | 权限项 | 诊断字段 |
|---|---|---|
| macOS (`darwin`) | 辅助功能、屏幕录制 | `helper`（含 pid）、`parent`（含 pid）、`launchApplication` |
| Windows (`windows`) | — | `sessionLocked`、`captureAvailable`、`elevated`、`helper`（无 pid） |

macOS 权限授予对象是 **`DSH Computer Use.app`**（正式版）/ `DSH Computer Use Dev.app`（源码开发版），
**不是**终端或 Electron 启动器。

#### ② 应用授权（每个目标应用单独问）

- 身份：macOS 用**区分大小写的 Bundle ID**（无 Bundle ID 时用规范化可执行路径）；Windows 用 **AUMID**。
- 询问形式：User Questions 固定审批卡片，可选「本会话允许 / 拒绝」，profile 有持久存储时还可「始终允许」。
- 持久化：`$DSH_HOME/storages/cua_permissions_<sha256-of-profile-dir>.json`，用 `storageDomain` + JSON 后端 + 文件锁。
- 状态结构：`{ revoked: number, always?: identity, sessions: Record<sessionId, {identity, decision, revision}> }`。
- 会话授权跨 turn、连接、DSH 重启、Computer Use 启停保留；只在原对话生效。
- 撤销会取消进行中的操作并使相关 Agent 连接失效（**已投递的输入无法回滚**）。
- Windows **不提供**「始终允许」选项。

### 3.4 权限页面（前端 React）

`packages/experimental/cua/src/client/`

| 文件 | 职责 |
|---|---|
| `mount.ts` | 挂载 Remote + 三个 UI 槽位 |
| `controller.ts` | `PermissionController`，聚合查询/操作状态 |
| `PermissionPanel.tsx` | 详情页：系统权限、默认模式、PTC 执行方式、应用列表 |
| `PermissionSetup.tsx` | 启用引导（权限未就绪时的设置引导） |
| `PermissionToast.tsx` | shell overlay 提示 |
| `ApplicationApproval.tsx` | 会话内应用授权卡片（含风险提示标签） |
| `locales.ts` | 8 语言文案（en/zh/ja/es/fr/de/ru/pt） |

挂载的槽位（`mount.ts`）：

| 槽位 | 组件 |
|---|---|
| `conversation.composer` | `ApplicationApproval` |
| `plugins.bundle.config`（key: `@deepseek-ai/dsh-cua-bundle`） | `PermissionPanel` |
| `plugins.bundle.activation` | `PermissionSetup` |
| `shell.overlay`（id: `cua-permission-outcome`） | `PermissionToast` |

详情页两个配置按钮：
- **「设为 PTC」** → 只写 `agent-preset-registry.selectedDefault: 'ptc'`，已有会话保留原 preset。
- **「设为持久化」** → 调用 `cuaAccess.enablePersistentPtc()`，写入 `ptc-runtime.executionMode: 'persistent-in-memory'` + `replScoped: true`（或 Script 模式的 `scriptPersistence`）。

---

## 四、组合包 dsh-cua-bundle

### 4.1 装配清单

`packages/experimental/cua-bundle/cordis.patch.yml`：

```yaml
- insert:
    - id: cua-provider-registry
      name: '@deepseek-ai/dsh-computer-use'
    - id: cua
      name: '@deepseek-ai/dsh-experimental-cua-macos'
      disabled: !!js process.platform !== 'darwin'
      config:
        agentPreset: ptc
    - id: cua-windows
      name: '@deepseek-ai/dsh-cua-windows'
      disabled: !!js process.platform !== 'win32'
      config:
        agentPreset: ptc
    - id: ui-cua
      name: '@deepseek-ai/dsh-cua'
```

`package.json` 声明：

```json
{
  "name": "@deepseek-ai/dsh-cua-bundle",
  "version": "0.2.2-rc.2",
  "dsh": {
    "bundle": {
      "patch": "./cordis.patch.yml",
      "platforms": ["darwin", "win32"]
    }
  },
  "dependencies": {
    "@deepseek-ai/dsh-computer-use": "workspace:*",
    "@deepseek-ai/dsh-cua": "workspace:*"
  },
  "optionalDependencies": {
    "@deepseek-ai/dsh-experimental-cua-macos": "workspace:*",
    "@deepseek-ai/dsh-cua-windows": "workspace:*"
  }
}
```

### 4.2 官方 bundle 列表中的位置

`packages/util/official-bundles/src/`：

| 列表 | 是否包含 | 位置 |
|---|---|---|
| `OPTIONAL_BUNDLES` | ✅ | 第 2 位 |
| `MORE_BUNDLES` | ✅ | 第 3 位（排在 personalized-recommendations、inspector-profile 之后） |
| `EXPERIMENTAL_BUNDLES`（Experimental 徽章） | ✅ | 第 2 位 |
| `EXTENSION_BUNDLES` | ❌ | — |
| `PROFILE_TEMPLATES`（默认 profile） | ❌ | 默认不装 |

### 4.3 生命周期

- 默认**关闭**；关闭时不准备本机组件、不注册 CUA 工具、不添加模型指引。
- 开关状态保存到 profile 的 `package.json`（bundle 列表）。
- 开启后出现在插件主列表；关闭后只留在「更多 → 实验性插件」。
- 关闭会卸载 provider 并从 Agent 作用域撤回 CUA 工具；**执行器配置、新会话默认值、已保存授权保留**。
- 显式启用只做只读权限检查，可能启动 helper，但**不会自动弹系统授权窗**。
- 准备失败时已保存选择保留，CUA 操作不可用；刷新插件页看组件诊断，修复后重启 DSH。

### 4.4 平台矩阵

| 维度 | macOS | Windows | Linux | WSL |
|---|---|---|---|---|
| 组合包是否加载 | ✅ | ✅ | ❌ | ❌（WSL 里不做 Windows Computer Use） |
| 原生 provider | `cua-macos` | `cua-windows` | — | — |
| 其它 Host | 默认不在插件列表和模型推荐中展示，其他 Host 在保存设置前拒绝启用 | | | |

> 注：`cua-windows` 内部其实支持 WSL 主机（`windows-host.ts` 判定 `windows` / `wsl`），但**组合包不挂载它**。

---

## 五、平台差异要点

| | macOS（`cua-macos`） | Windows（`cua-windows`） |
|---|---|---|
| 包名 | `@deepseek-ai/dsh-experimental-cua-macos` | `@deepseek-ai/dsh-cua-windows` |
| Loader 标识 | `experimental-cua-macos` | `cua-windows` |
| 原生实现 | Swift 6 / AppKit / AX / CoreGraphics / ScreenCaptureKit | C# / .NET 10 `net10.0-windows10.0.19041` / WPF + WinForms |
| helper 形态 | 独立 `.app`（`DSH Computer Use.app`），经 LaunchServices 启动 | 单个 exe `dsh-cua-windows.exe` |
| 源码构建 | `pnpm --dir packages/experimental/cua-macos run build:native`（Swift + Python3） | `pnpm ... run build:native:x64` / `:arm64`（需 .NET 10 SDK） |
| 签名 | 发布版签名 + 公证；源码 ad-hoc 临时签名（可用 `sourceSigning: {identity, keychain}` 指定证书） | 无 |
| 最低系统 | macOS 14 | Windows 10.0.19041+ |
| 应用发现 | Bundle ID / PID / 绝对路径，`findApps` 可搜已安装应用 | 仅 AUMID（`Get-StartApps`），无 `findApps`，无 PID |
| 启动应用 | ✅ 后台启动已安装应用 | ❌ 不支持（`getApp` 对未运行应用会 `UNSUPPORTED` 失败） |
| 辅助功能层级 | app 级 + window 级 | **仅 window 级** |
| 键盘作用域 | `['app']` | `['window']` |
| 系统指针 | ✅ 支持（需显式 `useSystemPointer: true`，会询问用户；拒绝后本会话不再问） | ❌ 不支持（用系统指针但不弹单独授权提示） |
| 持续按键 | ✅ `sendKeyEvent`（down/up 跨工具调用保持） | ❌ 不支持 |
| `maxClickHoldMs` | 默认 5000 | 握手要求**正整数**，设 0 会以 `INVALID_CONFIG` 失败 |
| 应用授权 | 可「始终允许」 | **不提供**「始终允许」 |
| 截图 | ScreenCaptureKit | Windows Graphics Capture |
| 其他限制 | 后台输入依赖私有 SkyLight 符号，macOS 升级可能失效；台前调度可能缩略窗口 | 拖拽只检查起点最上层窗口；helper 身份摘要只覆盖 exe |

**Windows 额外限制**（来自 `cua-windows/README.zh.md`）：
- npm 安装包**不含** helper，需独立 ZIP（x64）或对应架构构建产物（ARM64）。
- 观察和输入需要可访问、未锁定的交互式 Windows 会话。
- 清理输入时 helper 不检查每个按键/鼠标键的释放结果。

---

## 六、Omega 实例实测结论

### 6.1 当前状态

| 检查项 | 结果 |
|---|---|
| Computer Use 是否启用 | ❌ **未启用**。profile `web` bundles 无 `dsh-cua-bundle`；`dsh-web-dump.yml` 中 grep 不到任何 cua 行 |
| 依赖是否齐备 | ✅ `apps/cli/node_modules/@deepseek-ai/dsh-cua-bundle` 已链接到工作区包；其 `node_modules/@deepseek-ai` 下有 `dsh-computer-use`、`dsh-cua`、`dsh-cua-windows`、`dsh-experimental-cua-macos` |
| 平台匹配 | ✅ `dsh-cua-bundle` 声明 `platforms: [darwin, win32]`，本机 Windows x64 → 可启用 |
| Windows helper 预编译产物 | ❌ `packages/experimental/cua-windows/native/bin` **不存在** |
| .NET SDK | ❌ 只装了 .NET **8.0.21 runtime**，`dotnet --list-sdks` 为空；`CuaWindows.csproj` 目标是 **net10.0** → 源码构建路线走不通 |

### 6.2 阻塞点

**Windows helper 是唯一的硬门槛。** 两条路线：

| 路线 | 可行性 | 说明 |
|---|---|---|
| A. 源码构建 | ❌ 当前不可行 | 需安装 **.NET 10 SDK**（本机只有 8.0 runtime）。命令：`pnpm --dir packages/experimental/cua-windows run build:native:x64`，输出 `native/bin/win-x64/dsh-cua-windows.exe`（self-contained）。 |
| B. 官方独立 ZIP | ✅ 推荐 | GitHub Actions workflow `.github/workflows/cua-helper-package-windows.yml`（`workflow_dispatch`）产出 `cua-helper-win-x64.zip`，ZIP **扁平根目录**必须含 `dsh-cua-windows.exe` + `cua-helper.json`。完整解压后把 `helperPath` 指向 exe。 |

> ARM64 机器需另找 arm64 产物（该 workflow 只做 x64）。

### 6.3 Omega 里已有的相关但不等价的能力

| 能力 | 位置 | 与 Computer Use 的关系 |
|---|---|---|
| 侧边栏浏览器 | `@deepseek-ai/dsh-client-ui-sidebar-browser`（base bundle 里） | 只是内嵌浏览器查看，**不是**桌面控制 |
| Sigma MCP 桥 | profile `cordis.patch.yml` 里 `mcp-sigma` 条目（stdio 调 Python `server.py`） | 走 MCP 桥接，与 CUA 无关 |
| browser-use 体系 | 仓库内存在（playwright-mcp 等） | 与 computer-use 平行，**不共享**代码，也不提供桌面控制 |

---

## 七、在本机启用 Computer Use 的步骤

### 7.1 准备 Windows helper

```powershell
# 路线 A：装 .NET 10 SDK 后源码构建
dotnet --list-sdks   # 确认能看到 10.x
cd C:\Users\Landis\Desktop\Omega\_refs\deepseek-harness
pnpm --dir packages/experimental/cua-windows run build:native:x64
# 产物：packages\experimental\cua-windows\native\bin\win-x64\dsh-cua-windows.exe

# 路线 B：下载官方 ZIP（cua-helper-win-x64.zip），完整解压到固定目录
# 例如：C:\Users\Landis\Desktop\Omega\cua-helper-win-x64\dsh-cua-windows.exe
```

### 7.2 接入 profile

**① `package.json`** — 在 `dsh.profile.bundles` 加 bundle：

```json
{
  "name": "dsh-profile-web",
  "private": true,
  "dsh": {
    "profile": {
      "bundles": [
        "@deepseek-ai/dsh-base",
        "@deepseek-ai/dsh-web-app",
        "@local/dsh-video-production",
        "@deepseek-ai/dsh-experimental-voice-input-bundle",
        "@deepseek-ai/dsh-cua-bundle"
      ]
    }
  }
}
```

**② `cordis.patch.yml`** — 追加 provider 配置（覆盖组合包默认行）：

```yaml
# Windows Computer Use：helper 必须是绝对路径，否则激活报错
- id: cua-windows
  name: '@deepseek-ai/dsh-cua-windows'
  config:
    agentPreset: ptc
    helperPath: 'C:\Users\Landis\Desktop\Omega\cua-helper-win-x64\dsh-cua-windows.exe'
```

> 说明：`dsh-cua-bundle` 的 `cordis.patch.yml` 里 `cua-windows` 行默认 `disabled: !!js process.platform !== 'win32'`，在 Windows 上本来就是启用的；此处只是补 `helperPath` 配置。

### 7.3 重启与授权

1. 重启 Omega。
2. 插件页 →「更多」→ 实验性插件 → 开启 **Computer Use**。
3. 按详情页引导检查 Windows 桌面访问（锁屏状态、截图可用性、提权状态）。
4. 新建会话时首次选择应用会弹授权卡片，逐个允许目标应用。
5. 想让新会话默认走 PTC，可在详情页点「设为 PTC」。

### 7.4 验证

```powershell
# 查看生效的组合配置
cd C:\Users\Landis\Desktop\Omega\_refs\deepseek-harness
node --import tsx/esm apps/cli/src/bin.ts --profile web --dump-config > C:\temp\omega-dump.yml
Select-String -Path C:\temp\omega-dump.yml -Pattern 'cua'
```

期望能看到 `cua-provider-registry`、`cua-windows`、`ui-cua` 三行，且 `cua-windows` 行带 `helperPath` 配置。

---

## 八、相关文件索引

### 核心实现

| 路径 | 说明 |
|---|---|
| `packages/computer-use/computer-use/src/index.ts` | 独占注册表（46 行） |
| `packages/computer-use/computer-use/src/brand.ts` | `ComputerUseProviderName` 品牌类型 |
| `packages/experimental/cua/src/index.ts` | `installCua` + `CuaConfig` + `CuaBackend` + `cua` 工具定义 |
| `packages/experimental/cua/src/tool-registration.ts` | `installCuaTools`：raw `cua` / `cua_run_code` 双形态注册 |
| `packages/experimental/cua/src/guidance.ts` | `COMMON_GUIDANCE` + `withSystemPointerGuidance` |
| `packages/experimental/cua/src/api.ts` | `createCuaApi` 对象门面（App / Window / Surface） |
| `packages/experimental/cua/src/protocol.ts` | zod 请求协议（`Request` / `SystemPointerRequest`） |
| `packages/experimental/cua/src/native-client.ts` | `NativeClient`：请求关联、字节上限、取消确认 |
| `packages/experimental/cua/src/native-observation.ts` | 原生观察解析 + 坐标记录 |
| `packages/experimental/cua/src/coordinates.ts` | `CuaCoordinates` 坐标换算 |
| `packages/experimental/cua/src/permission-store.ts` | profile 级授权持久化（文件锁 + 摘要目录） |
| `packages/experimental/cua/src/application-access.ts` | 应用同意流（会话/持久/撤销） |
| `packages/experimental/cua/src/access.ts` | `CuaAccess` Remote（权限页后端） |
| `packages/experimental/cua/src/native-build.ts` | `sourceNativePackage` / `buildNativeExecutable`（编译锁） |
| `packages/experimental/cua/src/mouse-control.ts` | 系统指针授权与路由 |
| `packages/experimental/cua/src/client/` | 权限页面 React 组件与 8 语言文案 |
| `packages/experimental/cua-bundle/cordis.patch.yml` | 组合包装配清单 |
| `packages/experimental/cua-macos/src/index.ts` | macOS provider（CAPABILITIES / Config / apply） |
| `packages/experimental/cua-macos/src/guidance.ts` | macOS 平台指引 + `PROGRAM_GUIDANCE` |
| `packages/experimental/cua-macos/src/held-keys.ts` | `sendKeyEvent` 持续按键 |
| `packages/experimental/cua-macos/src/native-build.ts` | Swift helper 构建与签名 |
| `packages/experimental/cua-macos/native/` | Swift 源码、`Package.swift`、`build_app.py`、`protocol.schema.json` |
| `packages/experimental/cua-windows/src/index.ts` | Windows provider（CAPABILITIES / Config / apply） |
| `packages/experimental/cua-windows/src/guidance.ts` | Windows 平台指引（UIA RuntimeId、Pattern.Action 等） |
| `packages/experimental/cua-windows/src/native-build.ts` | dotnet publish + 产物定位 |
| `packages/experimental/cua-windows/src/windows-host.ts` | windows / wsl 判定、WSL 缓存 |
| `packages/experimental/cua-windows/src/native-runtime.ts` | 共享 helper 启动与独立连接 |
| `packages/experimental/cua-windows/native/entry/` | C# 源码（`Accessibility.cs` `Input.cs` `Program.cs` …） |
| `packages/experimental/computer-use-cua-driver-mcp/src/index.ts` | MCP provider |
| `packages/experimental/computer-use-cua-driver-native/src/index.ts` | npm 原生 SDK provider |

### 文档

| 路径 | 说明 |
|---|---|
| `docs/subsystems/computer-use.zh.md` | 系统级文档：provider 选择、生命周期、桌面共享、权限类型 |
| `docs/subsystems/browser-use.zh.md` | 对应的 browser-use 文档 |
| `packages/experimental/cua/README.zh.md` | 共享 CUA 详解（对象 API、权限控件、实现细节） |
| `packages/experimental/cua-bundle/README.zh.md` | 组合包说明 |
| `packages/experimental/cua-bundle/docs/DETAIL.zh.md` | 插件详情页文案 |
| `packages/experimental/cua-macos/README.zh.md` | macOS provider 完整说明（配置字段表） |
| `packages/experimental/cua-windows/README.zh.md` | Windows provider 完整说明 |
| `packages/experimental/computer-use-cua-driver-mcp/README.zh.md` | MCP provider 说明 |
| `packages/experimental/computer-use-cua-driver-native/README.zh.md` | 原生 SDK provider 说明 |
| `packages/computer-use/computer-use/README.zh.md` | 注册表说明 |
| `packages/experimental/cua-macos/native/README.zh.md` | Swift helper 构建与公证流程 |
| `.agents/notes/implemented/architecture/2026-09-12-computer-use-provider-registration.zh.md` | 架构决策记录 |
| `.agents/notes/implemented/architecture/2026-09-26-cua-application-consent.zh.md` | 应用授权决策 |
| `.agents/notes/implemented/architecture/2026-11-05-cua-scoped-surfaces-and-input.zh.md` | 作用域表面与输入 |
| `.agents/notes/implemented/architecture/2026-11-09-cua-program-tool.zh.md` | 程序工具 |
| `.agents/skills/dsh-cua-macos-signing/SKILL.md` | macOS 开发者签名 skill |

### 升级指南

| 路径 | 说明 |
|---|---|
| `docs/upgrade-guide/v0.2.1-rc.2/cua-consent-storage/` | 授权存储迁移 |
| `docs/upgrade-guide/v0.2.1-rc.2/cua-preset-scope/` | preset 作用域 |
| `docs/upgrade-guide/v0.2.1-rc.2/cua-relative-coordinates/` | 相对坐标 |
| `docs/upgrade-guide/v0.2.1-rc.3/computer-use-helper-permissions/` | 给 helper 授权（非终端） |
| `docs/upgrade-guide/v0.2.1-rc.3/cua-bundle-id-consent/` | Bundle ID 同意 |
| `docs/upgrade-guide/v0.2.2-alpha.2/cua-source-dev-helper/` | 源码 helper 身份 |
| `docs/upgrade-guide/v0.2.2-rc.1/cua-ax-read-limits/` | AX 读取上限 |
| `docs/upgrade-guide/v0.2.2-rc.1/cua-hover-ax-only/` | 悬停仅走 AX |
| `docs/upgrade-guide/v0.2.2-rc.1/cua-native-platform/` | 显式窗口 / 字符串元素 ID / 平台能力声明 |

### 官方 bundle 注册

| 路径 | 说明 |
|---|---|
| `packages/util/official-bundles/src/bundles.ts` | `OPTIONAL_BUNDLES`（含 cua-bundle） |
| `packages/util/official-bundles/src/plugin-manager.ts` | `MORE_BUNDLES`、`EXPERIMENTAL_BUNDLES`（含 cua-bundle） |
| `packages/boot/plugin-manager/src/official-install-target.ts` | 源码安装 → `link:<dir>`；发布安装 → `<name>@<version>` |
| `packages/boot/plugin-manager/src/index.ts` | `assertBundlePlatform` 平台准入校验 |

---

## 附：一句话总结

DSH 的 Computer Use 是一套 **「服务只管注册、提供方自带工具」** 的插件架构：
`dsh-computer-use` 占独占槽位 → `dsh-cua` 提供共享的工具/授权/权限页 → 平台 provider（`cua-macos` / `cua-windows`）或 Cua Driver 适配器（mcp / native）接管原生实现 → `dsh-cua-bundle` 把它包装成插件页上一个默认关闭的官方开关。
在 Omega 这台 Windows x64 机器上启用它，**唯一的硬阻塞是缺 .NET 10 SDK，需要先取得 win-x64 的 `dsh-cua-windows.exe` helper**。
