/**
 * Electron 自检脚本：由主进程注入渲染进程执行。
 * 只在 SIGMA_SMOKE=1 时使用，不参与正常启动。
 */

export const CHAT_SCRIPT = `(async () => {
  const input = document.querySelector('.chat-input');
  const form = document.querySelector('.chat-form');
  if (!input || !form) return 'NO_CHAT';

  // 模型选择器来自 llm 路由，能列出模型说明 provider 已注册成功。
  const modelTrigger = document.querySelector('[data-chat-control="model"]');
  if (!modelTrigger || !(modelTrigger instanceof HTMLButtonElement)) return 'NO_MODEL_SELECT';
  for (let i = 0; i < 20 && (!modelTrigger.title || modelTrigger.title === '选择厂商与模型'); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!modelTrigger.title || modelTrigger.title === '选择厂商与模型') return 'NO_MODELS';

  input.value = '演示一次工具调用';
  form.requestSubmit();
  // 首次 run 可能赶上界面插件打包等 CPU 高峰，给足 40 秒；正常情况几百毫秒就返回。
  for (let i = 0; i < 400; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const text = [...document.querySelectorAll('.chat-msg')].map((el) => el.textContent || '').join(' | ');
    if (text.includes('底座验证完成')) {
      const reasoning = document.querySelector('.chat-reasoning');
      const brand = document.querySelector('.chat-turn-response > .chat-brand');
      const logo = brand?.querySelector('img');
      if (!brand || !logo || !logo.naturalWidth) return 'CHAT_NO_BRAND';
      if (!(brand.textContent || '').includes('SIGMA')) return 'CHAT_BAD_BRAND';

      // 文件类工具行必须显示动作（READ/EDIT/WRITE），不能只剩文件类型。
      const lines = [...document.querySelectorAll('.chat-tool-file')];
      const readLine = lines.find((el) => {
        const type = el.querySelector('.chat-tool-file-type')?.textContent || '';
        const name = el.querySelector('.chat-tool-file-name')?.textContent || '';
        return type === 'READ' && name === 'package.json';
      });
      if (!readLine) {
        const seen = lines.map((el) => (el.querySelector('.chat-tool-file-type')?.textContent || '')
          + ':' + (el.querySelector('.chat-tool-file-name')?.textContent || ''));
        return 'CHAT_NO_TOOL_ACTION ' + JSON.stringify(seen);
      }
      if (lines.some((el) => (el.querySelector('.chat-tool-file-type')?.textContent || '') === 'JSON')) {
        return 'CHAT_TOOL_TYPE_ONLY';
      }

      return 'CHAT_OK models=' + modelTrigger.title
        + (reasoning ? ' reasoning' : '')
        + ' ' + text.slice(0, 160);
    }
  }
  return 'CHAT_TIMEOUT';
})()`

export const PREVIEW_SCRIPT = `(async () => {
  const buttons = [...document.querySelectorAll('.file-file')];
  const button = buttons.find((el) => el.textContent === 'package.json');
  if (!button) return 'NO_FILE';
  button.click();
  for (let i = 0; i < 50; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const tab = document.querySelector('.pv-tab.active .pv-tab-name')?.textContent || '';
    const code = document.querySelector('.pv-code-pre code');
    if (tab === 'package.json' && code && code.textContent.includes('sigma-plus')) {
      return 'PREVIEW_OK ' + (code.querySelector('.hljs-attr') ? 'HIGHLIGHT' : 'PLAIN');
    }
  }
  return 'PREVIEW_TIMEOUT';
})()`

/** 顶栏品牌区：标志图片要真正加载成功（走 sigma://app/assets/），尺寸与文字相当。 */
export const BRAND_SCRIPT = `(async () => {
  const img = document.querySelector('.topbar-logo');
  if (!img) return 'BRAND_NO_LOGO';
  const title = document.querySelector('.topbar-title');
  if (!title) return 'BRAND_NO_TITLE';
  for (let i = 0; i < 30; i += 1) {
    if (img.complete && img.naturalWidth > 0) {
      const box = img.getBoundingClientRect();
      if (box.height < 16 || box.height > 30) return 'BRAND_BAD_SIZE ' + Math.round(box.height);
      return 'BRAND_OK ' + img.naturalWidth + 'x' + img.naturalHeight;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return 'BRAND_LOAD_FAILED ' + img.currentSrc;
})()`

/** 工作区：桥接可用、文件树显示当前目录、有「打开文件夹」入口。 */
export const WORKSPACE_SCRIPT = `(async () => {
  const api = window.sigma?.workspace;
  if (!api) return 'WORKSPACE_NO_BRIDGE';
  const info = await api.get();
  if (!info || typeof info.path !== 'string' || !info.path) return 'WORKSPACE_NO_PATH';
  const label = document.querySelector('.file-tree-root')?.textContent || '';
  if (!label || label === '工作目录') return 'WORKSPACE_NO_LABEL';
  if (!document.querySelector('.file-tree-choose')) return 'WORKSPACE_NO_BUTTON';
  if (!document.querySelector('.ft-add-dir')) return 'WORKSPACE_NO_EXTRA';
  return 'WORKSPACE_OK ' + info.path;
})()`

/** 外部新建文件后，文件树应自动出现该文件（验证监听 + IPC + 重载）。 */
export const FS_WATCH_SCRIPT = `(async () => {
  const target = 'smoke-watch.txt';
  for (let i = 0; i < 40; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const found = [...document.querySelectorAll('.file-file')]
      .some((el) => el.textContent === target);
    if (found) return 'FS_WATCH_OK';
  }
  return 'FS_WATCH_TIMEOUT';
})()`

/** 当前预览文件被外部修改后：预览不自动重载（按需求关闭文件变更自动显示），
 *  内容应保持原样；本用例验证的是"不会因为外部写入而刷新"。 */
export const FILE_RELOAD_SCRIPT = `(async () => {
  // 等 2s 让任何潜在自动重载有机会触发。
  await new Promise((resolve) => setTimeout(resolve, 2000));
  const text = document.querySelector('.pv-code-pre code')?.textContent || '';
  // 若出现了外部写入的标记，说明预览被自动重载了——按需求这是不期望的。
  if (text.includes('sigma-plus-smoke-reloaded')) return 'FILE_RELOAD_UNEXPECTED';
  return 'FILE_RELOAD_OK';
})()`

export const RESIZE_SCRIPT = `(async () => {
  const resizer = document.querySelector('[data-resize="chat"]');
  const chat = document.querySelector('[data-ui-slot="chat"]');
  if (!resizer || !chat) return 'NO_RESIZER';

  const before = chat.getBoundingClientRect().width;
  const rect = resizer.getBoundingClientRect();
  const startX = rect.left + 3;
  const y = rect.top + rect.height / 2;
  const base = {
    bubbles: true,
    cancelable: true,
    clientX: startX,
    clientY: y,
    button: 0,
    pointerId: 1,
    pointerType: 'mouse',
  };

  resizer.dispatchEvent(new PointerEvent('pointerdown', base));
  document.dispatchEvent(new PointerEvent('pointermove', { ...base, clientX: startX + 80 }));
  document.dispatchEvent(new PointerEvent('pointerup', { ...base, clientX: startX + 80 }));
  await new Promise((resolve) => setTimeout(resolve, 50));

  const after = chat.getBoundingClientRect().width;
  const delta = Math.abs(after - before - 80);

  // 拖动结束后宽度应写进宿主状态，下次启动按这个值恢复。
  const saved = await window.sigma?.ui?.getLayoutState?.('layout-default');
  const persisted = saved && typeof saved.chat === 'number' && Math.abs(saved.chat - after) < 6;

  if (delta >= 30) return 'RESIZE_FAILED ' + Math.round(before) + '->' + Math.round(after);
  if (!persisted) return 'RESIZE_NOT_SAVED ' + JSON.stringify(saved);
  return 'RESIZE_OK ' + Math.round(before) + '->' + Math.round(after);
})()`

/** 验证无边框窗口的应用内控制按钮与 IPC。 */
export const WINDOW_SCRIPT = `(async () => {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const buttons = ['minimize', 'maximize', 'close']
    .map((name) => document.querySelector('[data-window-control="' + name + '"]'));
  if (buttons.some((el) => !el)) return 'WINDOW_NO_BUTTONS';

  const api = window.sigma?.windowControl;
  if (!api) return 'WINDOW_NO_API';

  const before = await api.isMaximized();
  await api.toggleMaximize();
  await sleep(500);
  const after = await api.isMaximized();
  if (after === before) return 'WINDOW_MAXIMIZE_FAILED';
  await api.toggleMaximize();
  await sleep(400);
  const restored = await api.isMaximized();
  if (restored !== before) return 'WINDOW_RESTORE_FAILED';
  return 'WINDOW_OK';
})()`

/** 打开设置抽屉，切到「内核工具」页，验证 preload 桥能读到内核工具。 */
export const TOOLS_SCRIPT = `(async () => {
  const sleep = () => new Promise((resolve) => setTimeout(resolve, 100));
  const openSettings = () => {
    if (document.querySelector('.settings-overlay')) return true;
    const button = document.querySelector('.settings-hamburger');
    if (!button) return false;
    button.click();
    return true;
  };
  if (!openSettings()) return 'TOOLS_NO_HAMBURGER';

  let tab = null;
  for (let i = 0; i < 30; i += 1) {
    await sleep();
    tab = document.querySelector('[data-settings-page="custom:tools"]');
    if (tab) break;
  }
  if (!tab) return 'TOOLS_NO_TAB';
  tab.click();

  for (let i = 0; i < 40; i += 1) {
    await sleep();
    const text = document.querySelector('.tools-status')?.textContent || '';
    if (text.includes('个内核工具')) return 'TOOLS_OK ' + text;
  }
  return 'TOOLS_TIMEOUT';
})()`

/** 第二轮消息：验证按轮次折叠过程与顶部轮次导航。 */
export const CHAT_TURNS_SCRIPT = `(async () => {
  const sleep = () => new Promise((resolve) => setTimeout(resolve, 100));
  const input = document.querySelector('.chat-input');
  const form = document.querySelector('.chat-form');
  if (!input || !form) return 'TURNS_NO_CHAT';

  // 上一轮收尾可能还在路上：等输入框恢复可用再提交，避免这次提交被忽略。
  for (let i = 0; i < 100; i += 1) {
    if (!input.disabled) break;
    await sleep();
  }

  input.value = '第二轮';
  form.requestSubmit();
  for (let i = 0; i < 60; i += 1) {
    await sleep();
    if (document.querySelectorAll('.chat-turn').length >= 2) break;
  }
  const turns = [...document.querySelectorAll('.chat-turn')];
  if (turns.length < 2) return 'TURNS_NOT_CREATED ' + turns.length;

  for (let i = 0; i < 60; i += 1) {
    await sleep();
    const running = document.querySelector('.chat-running');
    if (!running || running.hidden) break;
  }

  const process = turns[0].querySelector('.chat-turn-process');
  if (!process || process.hidden) return 'TURNS_FIRST_NO_PROCESS';
  if (process.open) return 'TURNS_FIRST_NOT_COLLAPSED';
  const meta = process.querySelector('.chat-turn-meta')?.textContent || '';
  if (!meta.includes('次调用')) return 'TURNS_NO_META ' + meta;

  const rail = document.querySelector('.chat-turn-nav');
  if (!rail || rail.hidden) return 'TURNS_NO_NAV';
  const items = [...rail.querySelectorAll('.chat-turn-nav-item')];
  if (items.length !== 2) {
    const detail = turns.map((turn) => {
      const head = turn.querySelector('.chat-turn-head')?.textContent || '';
      const response = (turn.querySelector('.chat-turn-response')?.textContent || '').slice(0, 24);
      return head.slice(0, 12) + '|' + response;
    });
    return 'TURNS_NAV_COUNT ' + items.length + ' ' + JSON.stringify(detail);
  }

  items[0].click();
  const log = document.querySelector('.chat-log');
  for (let i = 0; i < 30; i += 1) {
    await sleep();
    const top = turns[0].getBoundingClientRect().top - (log ? log.getBoundingClientRect().top : 0);
    if (Math.abs(top) < 60) return 'TURNS_OK';
  }
  const top = turns[0].getBoundingClientRect().top - (log ? log.getBoundingClientRect().top : 0);
  return 'TURNS_NAV_SCROLL ' + Math.round(top);
})()`

/** 会话正文搜索：当前/全局范围、排除内部过程、跨区打开与精确定位。 */
export const SESSION_SEARCH_SCRIPT = `(async () => {
  const sleep = () => new Promise((resolve) => setTimeout(resolve, 120));
  const bridge = window.sigma;
  if (!bridge?.searchSessions) return 'SEARCH_NO_BRIDGE';
  const hidden = await bridge.searchSessions('HiddenNeedle', 'global');
  if (hidden.total !== 0) return 'SEARCH_EXPOSED_INTERNAL ' + JSON.stringify(hidden);
  const workspace = await bridge.searchSessions('needle正文', 'workspace');
  if (workspace.total !== 1 || workspace.results[0]?.id !== 'search-current'
    || workspace.results[0]?.ordinal !== 2 || workspace.results[0]?.messageIndex !== 3
    || workspace.results[0]?.textBlockIndex !== 1) {
    return 'SEARCH_WORKSPACE ' + JSON.stringify(workspace);
  }
  const global = await bridge.searchSessions('Needle正文', 'global');
  if (global.total !== 2 || !global.results.some((hit) => hit.id === 'search-global')) {
    return 'SEARCH_GLOBAL ' + JSON.stringify(global);
  }
  const all = await bridge.searchSessions('容量验证', 'global');
  if (all.total !== 201 || !all.truncated || all.results.length !== 100) {
    return 'SEARCH_LIMIT ' + JSON.stringify({ total: all.total, truncated: all.truncated, length: all.results.length });
  }
  const before = await bridge.workspace?.get();
  const input = document.querySelector('.sessions-search-input');
  if (!input) return 'SEARCH_NO_INPUT';
  input.value = 'Needle正文';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  document.querySelector('.sessions-scope[data-scope="global"]')?.click();
  for (let i = 0; i < 50; i += 1) {
    await sleep();
    if (document.querySelectorAll('.sessions-search-hit').length === 2) break;
  }
  const hit = [...document.querySelectorAll('.sessions-search-hit')]
    .find((item) => item.dataset.sessionId === 'search-global');
  if (!hit) return 'SEARCH_NO_GLOBAL_UI';
  hit.click();
  for (let i = 0; i < 50; i += 1) {
    await sleep();
    if (document.querySelector('.chat-search-target')) break;
  }
  const target = document.querySelector('.chat-search-target');
  const after = await bridge.workspace?.get();
  if (!target || target.dataset.messageIndex !== '1') return 'SEARCH_NO_TARGET';
  if (before?.path !== after?.path) return 'SEARCH_CHANGED_WORKSPACE';
  if (!(document.querySelector('.chat-status')?.textContent || '').includes('当前工作区未切换')) {
    return 'SEARCH_NO_CROSS_WORKSPACE_HINT';
  }
  input.value = 'needle正文';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  document.querySelector('.sessions-scope[data-scope="workspace"]')?.click();
  for (let i = 0; i < 50; i += 1) {
    await sleep();
    const item = document.querySelector('.sessions-search-hit[data-session-id="search-current"]');
    if (item) { item.click(); break; }
  }
  for (let i = 0; i < 50; i += 1) {
    await sleep();
    const item = document.querySelector('.chat-search-target');
    if (item?.classList.contains('chat-narration')) return 'SEARCH_OK';
  }
  return 'SEARCH_NARRATION_TARGET_TIMEOUT';
})()`

/** 定时任务面板：创建、暂停、删除。 */
export const SCHEDULE_SCRIPT = `(async () => {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const tab = document.querySelector('.ui-slot-tab[data-slot-panel="schedule.panel"]');
  if (!tab) return 'SCHEDULE_NO_TAB';
  tab.click();
  let panel = null;
  for (let i = 0; i < 30; i += 1) {
    await sleep(100);
    panel = [...document.querySelectorAll('.schedule')].find((el) => el.offsetParent !== null);
    if (panel) break;
  }
  if (!panel) return 'SCHEDULE_NO_PANEL';

  const create = [...panel.querySelectorAll('.schedule-btn')].find((b) => b.textContent === '新建');
  if (!create) return 'SCHEDULE_NO_CREATE';
  create.click();
  const form = panel.querySelector('.schedule-form');
  if (!form) return 'SCHEDULE_NO_FORM';

  const set = (name, value) => {
    const el = form.querySelector('[name="' + name + '"]');
    if (!el) return false;
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  };
  set('title', 'smoke 定时任务');
  set('prompt', 'smoke 指令');
  const kind = form.querySelector('[name="kind"]');
  if (kind) { kind.value = 'daily'; kind.dispatchEvent(new Event('change', { bubbles: true })); }
  const target = form.querySelector('[name="targetKind"]');
  if (target) { target.value = 'new_once'; target.dispatchEvent(new Event('change', { bubbles: true })); }
  set('time', '09:00');
  form.requestSubmit();

  let item = null;
  for (let i = 0; i < 40; i += 1) {
    await sleep(100);
    item = panel.querySelector('.schedule-item');
    if (item) break;
  }
  if (!item) return 'SCHEDULE_CREATE_FAILED';

  const pause = [...item.querySelectorAll('.schedule-btn')].find((b) => b.textContent === '暂停');
  if (!pause) return 'SCHEDULE_NO_PAUSE';
  pause.click();
  let paused = false;
  for (let i = 0; i < 30; i += 1) {
    await sleep(100);
    if (panel.querySelector('.schedule-badge')?.textContent === '暂停') { paused = true; break; }
  }
  if (!paused) return 'SCHEDULE_PAUSE_FAILED';

  const originalConfirm = window.confirm;
  window.confirm = () => true;
  const remove = [...panel.querySelectorAll('.schedule-item .schedule-btn')].find((b) => b.textContent === '删除');
  if (!remove) { window.confirm = originalConfirm; return 'SCHEDULE_NO_DELETE'; }
  remove.click();
  let empty = false;
  for (let i = 0; i < 40; i += 1) {
    await sleep(100);
    if (panel.querySelector('.schedule-empty')) { empty = true; break; }
  }
  window.confirm = originalConfirm;
  return empty ? 'SCHEDULE_OK' : 'SCHEDULE_DELETE_FAILED';
})()`

/** 字体大小插件：配置写回后应立刻缩放界面，越界值被拒绝。 */
export const FONT_SCRIPT = `(async () => {
  const sleep = () => new Promise((resolve) => setTimeout(resolve, 120));
  const bridge = window.sigma?.plugins;
  if (!bridge) return 'FONT_NO_BRIDGE';

  await bridge.setConfig('ui-font', { scale: 1.2 });
  const zoomOf = () => getComputedStyle(document.documentElement).zoom;
  for (let i = 0; i < 20; i += 1) {
    await sleep();
    if (zoomOf() === '1.2') break;
  }
  if (zoomOf() !== '1.2') {
    const list = await bridge.list();
    const font = list.find((item) => item.id === 'ui-font');
    const node = document.querySelector('[data-contribution-id="font.scale"]');
    return 'FONT_NOT_APPLIED ' + JSON.stringify({
      zoom: zoomOf(),
      scaled: document.documentElement.getAttribute('data-ui-scaled'),
      config: font ? font.config : null,
      enabled: font ? font.enabled : null,
      node: Boolean(node),
      styleAttr: document.documentElement.getAttribute('style'),
    });
  }

  await bridge.setConfig('ui-font', { scale: 1 });
  for (let i = 0; i < 20; i += 1) {
    await sleep();
    if (zoomOf() === '1' || zoomOf() === 'normal') break;
  }
  if (zoomOf() !== '1' && zoomOf() !== 'normal') {
    return 'FONT_NOT_REVERTED ' + zoomOf();
  }

  try {
    await bridge.setConfig('ui-font', { scale: 5 });
    return 'FONT_OUT_OF_RANGE_ACCEPTED';
  } catch (error) {
    if (!String(error).includes('不得大于')) return 'FONT_RANGE_ERROR ' + String(error);
  }
  return 'FONT_OK';
})()`

/** 终端面板：切到终端标签页，执行命令并读到输出。 */
export const TERMINAL_SCRIPT = `(async () => {
  const sleep = () => new Promise((resolve) => setTimeout(resolve, 100));
  const tabs = () => [...document.querySelectorAll('[data-ui-slot="files"] .ui-slot-tab')];
  const tab = tabs().find((item) => (item.textContent || '').includes('终端'));
  if (!tab) return 'TERM_NO_TAB';
  tab.click();
  await sleep();

  const input = document.querySelector('.term-input');
  const form = input ? input.closest('form') : null;
  if (!input || !form) return 'TERM_NO_INPUT';
  input.value = 'echo smoke-terminal';
  form.requestSubmit();

  for (let i = 0; i < 80; i += 1) {
    await sleep();
    const text = document.querySelector('.term-output')?.textContent || '';
    if (text.includes('smoke-terminal')) return 'TERM_OK';
  }
  return 'TERM_TIMEOUT';
})()`

/** 审批：越界目录触发弹窗，拒绝后不留会话。 */
export const APPROVAL_SCRIPT = `(async () => {
  const sleep = () => new Promise((resolve) => setTimeout(resolve, 100));
  const bridge = window.sigma;
  if (!bridge?.invokePlugin) return 'APPROVAL_NO_BRIDGE';

  const before = (await bridge.invokePlugin('terminal', 'list')).length;
  const pending = bridge.invokePlugin('terminal', 'run', { command: 'echo blocked', cwd: 'C:/' });

  let overlay = null;
  for (let i = 0; i < 80; i += 1) {
    await sleep();
    overlay = document.querySelector('.approval-overlay');
    if (overlay) break;
  }
  if (!overlay) return 'APPROVAL_NO_DIALOG';
  const reject = overlay.querySelector('[data-action="approval-reject"]');
  if (!reject) return 'APPROVAL_NO_REJECT';
  reject.click();

  const result = await pending;
  if (!result || result.ok !== false) return 'APPROVAL_NOT_DENIED';

  for (let i = 0; i < 20; i += 1) {
    await sleep();
    if (!document.querySelector('.approval-overlay')) break;
  }
  if (document.querySelector('.approval-overlay')) return 'APPROVAL_NOT_CLOSED';

  const after = (await bridge.invokePlugin('terminal', 'list')).length;
  if (after !== before) return 'APPROVAL_SESSION_CREATED';
  return 'APPROVAL_OK';
})()`

/** 设置里的 MCP 市场页：应能通过宿主桥读到目录并渲染卡片。 */
export const MCP_SCRIPT = `(async () => {
  const sleep = () => new Promise((resolve) => setTimeout(resolve, 100));
  let tab = null;
  for (let i = 0; i < 30; i += 1) {
    await sleep();
    tab = document.querySelector('[data-settings-page="custom:mcp"]');
    if (tab) break;
  }
  if (!tab) return 'MCP_NO_TAB';
  const imported = await window.sigma.invokePlugin('mcp-catalog', 'parse', {
    text: JSON.stringify({ mcpServers: { smoke: { command: 'node', args: ['server.js'] } } })
  });
  if (imported[0]?.id !== 'smoke') return 'MCP_RPC_PARSE_FAILED';
  await window.sigma.plugins.setEnabled('ui-mcp', false);
  let denied = false;
  try {
    await window.sigma.invokePlugin('mcp-catalog', 'parse', { text: '{}' });
  } catch (error) {
    denied = String(error).includes('缺少调用 mcp-catalog.parse 的权限');
  }
  await window.sigma.plugins.setEnabled('ui-mcp', true);
  if (!denied) return 'MCP_RPC_PERMISSION_NOT_REVOKED';

  // 已安装但缺凭据的 server：页面要就地给出补填入口，而不是只报错。
  const key = 'SIGMA_SMOKE_MISSING_KEY';
  await window.sigma.plugins.setConfig('mcp-client', {
    servers: [{
      id: 'smoke-cred',
      command: 'node',
      args: ['server.js'],
      env: { SMOKE_KEY: '\${credential:' + key + '}' },
    }],
  });
  tab.click();

  let editor = null;
  for (let i = 0; i < 60; i += 1) {
    await sleep();
    editor = document.querySelector('.mcp-row input[data-credential="' + key + '"]');
    if (editor) break;
  }
  if (!editor) return 'MCP_NO_CREDENTIAL_EDITOR';
  const error = document.querySelector('.mcp-row .mcp-meta[data-error="true"]')?.textContent || '';
  if (!error.includes(key)) return 'MCP_CREDENTIAL_ERROR_MISSING ' + error;
  await window.sigma.plugins.setConfig('mcp-client', { servers: [] });

  for (let i = 0; i < 40; i += 1) {
    await sleep();
    const cards = document.querySelectorAll('.mcp-card');
    if (cards.length > 0) {
      const status = document.querySelector('.mcp-status')?.textContent || '';
      return 'MCP_OK ' + status + ' cards=' + cards.length + ' creds=1';
    }
  }
  return 'MCP_TIMEOUT';
})()`

/** 设置里的项目记忆页：能读到当前文件夹状态（不自动扫描）。 */
export const PROJECT_MEMORY_SCRIPT = `(async () => {
  const sleep = () => new Promise((resolve) => setTimeout(resolve, 100));
  let tab = null;
  for (let i = 0; i < 30; i += 1) {
    await sleep();
    tab = document.querySelector('[data-settings-page="custom:project-memory"]');
    if (tab) break;
  }
  if (!tab) return 'PM_NO_TAB';
  tab.click();

  for (let i = 0; i < 40; i += 1) {
    await sleep();
    const text = document.querySelector('.pm-status')?.textContent || '';
    if (text) return 'PM_OK ' + text;
  }
  return 'PM_TIMEOUT';
})()`

/** 任务清单：输入框上方收起时只显示进度摘要，展开后是完整待办列表。 */
export const TODO_SCRIPT = `(async () => {
  const sleep = () => new Promise((resolve) => setTimeout(resolve, 100));

  let line = null;
  for (let i = 0; i < 60; i += 1) {
    const node = document.querySelector('.chat-todo');
    if (node && !node.hidden && (node.textContent || '').includes('任务')) {
      line = node;
      break;
    }
    await sleep();
  }
  if (!line) return 'TODO_NO_CHAT_SUMMARY';
  if (line.open) return 'TODO_SUMMARY_NOT_COLLAPSED';

  line.querySelector('summary')?.click();
  await sleep();
  if (!line.open) return 'TODO_NOT_EXPANDABLE';

  const items = () => [...line.querySelectorAll('.chat-todo-item')];
  const statuses = () => items().map((item) => item.dataset.status).join(',');
  for (let i = 0; i < 50; i += 1) {
    await sleep();
    if (items().length >= 3) break;
  }
  if (items().length < 3) return 'TODO_NO_ITEMS ' + items().length;
  if (statuses() !== 'completed,in_progress,pending') return 'TODO_BAD_STATUS ' + statuses();

  const text = line.textContent || '';
  if (!text.includes('1/3 完成') || !text.includes('验证会话日志落盘')) {
    return 'TODO_SUMMARY_STALE ' + text;
  }

  // 收起后摘要仍在，清单不再占位。
  line.querySelector('summary')?.click();
  await sleep();
  if (line.open) return 'TODO_NOT_COLLAPSIBLE';
  return 'TODO_OK';
})()`

/** 设置 → 通用「工作区监听」开关：初值与宿主一致，切换立即写回且能还原。 */
export const WATCH_SCRIPT = `(async () => {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const bridge = window.sigma?.ui;
  if (!bridge?.getWatchWorkspace || !bridge?.setWatchWorkspace) return 'WATCH_NO_BRIDGE';
  if (!document.querySelector('.settings-overlay')) {
    const button = document.querySelector('.settings-hamburger');
    if (!button) return 'WATCH_NO_HAMBURGER';
    button.click();
  }

  let tab = null;
  for (let i = 0; i < 30; i += 1) {
    await sleep(100);
    tab = document.querySelector('[data-settings-page="general"]');
    if (tab) break;
  }
  if (!tab) return 'WATCH_NO_TAB';
  tab.click();

  let box = null;
  for (let i = 0; i < 40; i += 1) {
    await sleep(100);
    box = document.querySelector('[data-settings-control="watch-workspace"]');
    if (box && !box.disabled) break;
  }
  if (!box) return 'WATCH_NO_SWITCH';
  if (box.disabled) return 'WATCH_NOT_READY';

  const initial = await bridge.getWatchWorkspace();
  if (box.checked !== initial) return 'WATCH_MISMATCH ' + box.checked + '/' + initial;

  box.click();
  let toggled = initial;
  for (let i = 0; i < 40; i += 1) {
    await sleep(100);
    toggled = await bridge.getWatchWorkspace();
    if (toggled !== initial) break;
  }
  if (toggled === initial) return 'WATCH_SET_FAILED';
  if (box.checked === initial) return 'WATCH_BOX_STALE';

  for (let i = 0; i < 40; i += 1) {
    await sleep(100);
    if (!box.disabled) break;
  }
  box.click();
  for (let i = 0; i < 40; i += 1) {
    await sleep(100);
    if (await bridge.getWatchWorkspace() === initial) break;
  }
  if (await bridge.getWatchWorkspace() !== initial) return 'WATCH_RESTORE_FAILED';
  return 'WATCH_OK ' + initial;
})()`

/** 声明式插件面板：插件只提交 ui 声明，宿主通用渲染并自动授予引用的 RPC 权限。 */
export const PLUGIN_PANEL_SCRIPT = `(async () => {
  const sleep = () => new Promise((resolve) => setTimeout(resolve, 100));
  const tab = [...document.querySelectorAll('[data-ui-slot="files"] .ui-slot-tab')]
    .find((item) => (item.textContent || '').trim() === '插件');
  if (!tab) return 'PANEL_NO_TAB';
  tab.click();
  await sleep();

  const select = document.querySelector('.pp-select');
  if (!select) return 'PANEL_NO_SELECT';
  for (let i = 0; i < 40; i += 1) {
    await sleep();
    if (select.options.length > 0) break;
  }
  if (select.options.length === 0) return 'PANEL_NO_PLUGINS';
  const labels = [...select.options].map((option) => option.textContent || '');
  if (!labels.some((text) => text.includes('终端会话'))) {
    return 'PANEL_NO_DECLARED ' + JSON.stringify(labels);
  }

  // 数据来自 terminal.list：能画出来说明声明式权限与 RPC 链路都通了。
  for (let i = 0; i < 40; i += 1) {
    await sleep();
    if (document.querySelector('.pp-table tbody tr')) break;
  }
  const rows = document.querySelectorAll('.pp-table tbody tr').length;
  if (rows === 0) return 'PANEL_NO_TABLE';

  const actions = [...document.querySelectorAll('.pp-action')].map((button) => button.textContent);
  if (!actions.includes('清理已结束')) return 'PANEL_NO_ACTION ' + JSON.stringify(actions);

  const fileTab = [...document.querySelectorAll('[data-ui-slot="files"] .ui-slot-tab')]
    .find((item) => (item.textContent || '').includes('文件'));
  fileTab?.click();
  await sleep();
  return 'PANEL_OK rows=' + rows;
})()`

/** 询问用户：工具挂起 → 界面表单作答 → 结构化答案回到工具结果。 */
export const ASK_USER_SCRIPT = `(async () => {
  const sleep = () => new Promise((resolve) => setTimeout(resolve, 100));
  const bridge = window.sigma;
  if (!bridge?.invokeTool) return 'ASK_NO_BRIDGE';

  const pending = bridge.invokeTool('ask_user_question', {
    questions: [
      {
        id: 'color',
        question: '启动自检：选一个颜色',
        header: '自检',
        options: [{ label: '蓝色' }, { label: '绿色' }],
      },
      { id: 'note', question: '还有什么要补充的吗？', required: true },
    ],
  });

  let overlay = null;
  for (let i = 0; i < 80; i += 1) {
    await sleep();
    // 询问表单默认内联在聊天区；聊天面板不可用时才退回全屏遮罩。
    overlay = document.querySelector('.askuser-inline, .askuser-overlay');
    if (overlay) break;
  }
  if (!overlay) return 'ASK_NO_OVERLAY';

  const option = [...overlay.querySelectorAll('[data-question-option]')]
    .find((element) => element.dataset.questionOption === '绿色');
  if (!option) return 'ASK_NO_OPTION';
  option.click();
  await sleep();

  const next = overlay.querySelector('[data-question-action="next"]');
  if (!next) return 'ASK_NO_NEXT';
  next.click();
  await sleep();

  const submit = overlay.querySelector('[data-question-action="submit"]');
  if (!submit) return 'ASK_NO_SUBMIT';
  if (!submit.disabled) return 'ASK_SUBMIT_NOT_DISABLED';

  // 回归：只在输入框里打字也必须放开提交键，不能等用户再点别的地方。
  const area = overlay.querySelector('.askuser-textarea');
  if (!area) return 'ASK_NO_TEXTAREA';
  area.value = '补充说明';
  area.dispatchEvent(new Event('input', { bubbles: true }));
  await sleep();
  if (submit.disabled) return 'ASK_SUBMIT_STILL_DISABLED';
  submit.click();

  const result = await pending;
  if (!result || result.ok !== true) return 'ASK_TOOL_FAILED ' + JSON.stringify(result);
  const parsed = JSON.parse(result.content);
  const color = (parsed.answers || []).find((answer) => answer.id === 'color');
  if (!color || !Array.isArray(color.selected) || !color.selected.includes('绿色')) {
    return 'ASK_BAD_ANSWER ' + result.content;
  }
  const note = (parsed.answers || []).find((answer) => answer.id === 'note');
  if (!note || note.custom !== '补充说明') return 'ASK_BAD_TEXT_ANSWER ' + result.content;

  for (let i = 0; i < 20; i += 1) {
    await sleep();
    if (!document.querySelector('.askuser-inline, .askuser-overlay')) break;
  }
  if (document.querySelector('.askuser-inline, .askuser-overlay')) return 'ASK_NOT_CLOSED';

  // 限时提问：倒计时 → 稍后回答 → 悬浮入口重开 → 补答（迟到回答进入新回合）。
  const timed = bridge.invokeTool('ask_user_question', {
    questions: [{ id: 'late', question: '限时自检：稍后再回答', options: ['继续', '停止'] }],
    timeout: 1,
  });
  let timedOverlay = null;
  for (let i = 0; i < 60; i += 1) {
    await sleep();
    timedOverlay = document.querySelector('.askuser-inline, .askuser-overlay');
    if (timedOverlay) break;
  }
  if (!timedOverlay) return 'ASK_TIMED_NO_OVERLAY';
  const countdown = timedOverlay.querySelector('.askuser-countdown');
  if (!countdown || countdown.hidden || !(countdown.textContent || '').trim()) {
    return 'ASK_TIMED_NO_COUNTDOWN';
  }

  const later = timedOverlay.querySelector('[data-question-action="later"]');
  if (!later) return 'ASK_TIMED_NO_LATER';
  later.click();
  for (let i = 0; i < 30; i += 1) {
    await sleep();
    if (!document.querySelector('.askuser-inline, .askuser-overlay')) break;
  }
  if (document.querySelector('.askuser-inline, .askuser-overlay')) return 'ASK_TIMED_LATER_FAILED';

  let badge = null;
  for (let i = 0; i < 40; i += 1) {
    await sleep();
    badge = document.querySelector('.askuser-pending');
    if (badge && !badge.hidden) break;
  }
  if (!badge || badge.hidden) return 'ASK_TIMED_NO_BADGE';
  badge.click();

  for (let i = 0; i < 40; i += 1) {
    await sleep();
    if (document.querySelector('.askuser-inline, .askuser-overlay')) break;
  }
  const reopened = document.querySelector('.askuser-inline, .askuser-overlay');
  if (!reopened) return 'ASK_TIMED_REOPEN_FAILED';
  // 等它真的超时再答，验证“迟到回答”路径。
  for (let i = 0; i < 40; i += 1) {
    await sleep();
    const timerText = reopened.querySelector('.askuser-countdown');
    if (timerText && timerText.dataset.expired === 'true') break;
  }
  const keep = [...reopened.querySelectorAll('[data-question-option]')]
    .find((element) => element.dataset.questionOption === '继续');
  if (!keep) return 'ASK_TIMED_NO_OPTION';
  keep.click();
  await sleep();
  const submitLate = reopened.querySelector('[data-question-action="submit"]');
  if (!submitLate) return 'ASK_TIMED_NO_SUBMIT';
  submitLate.click();

  const timedResult = await timed;
  if (!timedResult || timedResult.ok !== true) return 'ASK_TIMED_TOOL_FAILED';
  if (!JSON.parse(timedResult.content).pending) return 'ASK_TIMED_NOT_PENDING ' + timedResult.content;

  for (let i = 0; i < 30; i += 1) {
    await sleep();
    if (!document.querySelector('.askuser-inline, .askuser-overlay')) break;
  }
  if (document.querySelector('.askuser-inline, .askuser-overlay')) return 'ASK_TIMED_NOT_CLOSED';
  return 'ASK_OK timed';
})()`

/** 市场安装器：从本地清单安装插件 → 内核重建 → 工具与声明式界面出现。 */
export const MARKET_SCRIPT = `(async () => {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms ?? 100));
  const bridge = window.sigma;
  if (!bridge?.invokePlugin) return 'MARKET_NO_BRIDGE';

  if (!document.querySelector('.settings-overlay')) {
    document.querySelector('.settings-hamburger')?.click();
  }
  let tab = null;
  for (let i = 0; i < 30; i += 1) {
    await sleep();
    tab = document.querySelector('[data-settings-page="custom:market"]');
    if (tab) break;
  }
  if (!tab) return 'MARKET_NO_TAB';
  tab.click();

  const card = () => document.querySelector('[data-market-entry="smoke-market"]');
  for (let i = 0; i < 60; i += 1) {
    await sleep();
    if (card()) break;
  }
  if (!card()) return 'MARKET_NO_ENTRY';
  const install = card().querySelector('[data-market-action="install"]');
  if (!install) return 'MARKET_NO_INSTALL';
  install.click();

  for (let i = 0; i < 120; i += 1) {
    await sleep();
    if (card()?.querySelector('[data-market-action="uninstall"]')) break;
  }
  if (!card()?.querySelector('[data-market-action="uninstall"]')) return 'MARKET_INSTALL_FAILED';

  // 内核重建后，新插件的工具应该已经可用。
  let toolReady = false;
  for (let i = 0; i < 60; i += 1) {
    await sleep();
    const tools = await bridge.listTools();
    if (tools.some((tool) => tool.name === 'market_echo')) {
      toolReady = true;
      break;
    }
  }
  if (!toolReady) return 'MARKET_TOOL_MISSING';

  const list = await bridge.plugins.list();
  const entry = list.find((item) => item.id === 'smoke-market');
  if (!entry) return 'MARKET_NOT_LISTED';
  if (!entry.ui || !entry.ui.panels || entry.ui.panels.length === 0) return 'MARKET_UI_MISSING';

  document.querySelector('.settings-close')?.click();
  await sleep();
  return 'MARKET_OK';
})()`

export const TOGGLE_SCRIPT = `(async () => {
  const sleep = () => new Promise((resolve) => setTimeout(resolve, 100));
  const isPanel = () => Boolean(document.querySelector('[data-contribution-id="file-tree.files"]'));
  const isSessionsPanel = () => Boolean(document.querySelector('[data-contribution-id="sessions.list"]'));
  const isTerminalPanel = () => Boolean(document.querySelector('[data-contribution-id="terminal.panel"]'));
  const isTodoPanel = () => Boolean(document.querySelector('[data-contribution-id="todo.panel"]'));
  const isPluginPanels = () => Boolean(document.querySelector('[data-contribution-id="plugin-panels.files"]'));
  const isSchedulePanel = () => Boolean(document.querySelector('[data-contribution-id="schedule.panel"]'));
  const filesPane = () => document.querySelector('.pane-files');
  const previewWidth = () => document.querySelector('[data-ui-slot="preview"]')?.getBoundingClientRect().width ?? 0;
  const openSettings = () => {
    if (document.querySelector('.settings-overlay')) return true;
    const button = document.querySelector('.settings-hamburger');
    if (!button) return false;
    button.click();
    return true;
  };
  const goPlugins = () => {
    const tab = document.querySelector('[data-settings-page="plugins"]');
    if (!tab) return false;
    tab.click();
    return true;
  };
  const findRow = () => [...document.querySelectorAll('.settings-plugin-row')]
    .find((row) => (row.textContent || '').includes('文件树'));
  const click = () => {
    const row = findRow();
    if (!row) return false;
    const input = row.querySelector('input[type="checkbox"]');
    if (!input || input.disabled) return false;
    input.click();
    return true;
  };

  if (!isPanel()) return 'TOGGLE_NO_PANEL';
  if (!filesPane()) return 'TOGGLE_NO_FILES_PANE';

  // 文件栏的竖排切换条：文件树与会话历史应能来回切，且默认显示文件树。
  const railTabs = [...document.querySelectorAll('[data-ui-slot="files"] .ui-slot-tab')];
  if (railTabs.length < 2) return 'TOGGLE_NO_RAIL ' + railTabs.length;
  const filePanel = () => document.querySelector('[data-contribution-id="file-tree.files"]');
  const sessionsPanel = () => document.querySelector('[data-contribution-id="sessions.list"]');
  if (!filePanel() || !sessionsPanel()) return 'TOGGLE_NO_PANELS';
  if (filePanel().hidden) return 'TOGGLE_DEFAULT_HIDDEN';
  railTabs[1].click();
  await sleep();
  await sleep();
  if (sessionsPanel().hidden || !filePanel().hidden) return 'TOGGLE_SWITCH_FAILED';
  railTabs[0].click();
  await sleep();
  await sleep();
  if (filePanel().hidden) return 'TOGGLE_SWITCH_BACK_FAILED';
  const previewBefore = previewWidth();
  if (!openSettings()) return 'TOGGLE_NO_SETTINGS';
  for (let i = 0; i < 30; i += 1) {
    await sleep();
    if (document.querySelector('[data-settings-page="plugins"]')) break;
  }
  if (!goPlugins()) return 'TOGGLE_NO_NAV';
  for (let i = 0; i < 30; i += 1) {
    await sleep();
    if (findRow()) break;
  }
  const content = document.querySelector('.settings-content');
  if (content) content.scrollTop = content.scrollHeight;
  const scrollBefore = content?.scrollTop ?? 0;
  if (!click()) return 'TOGGLE_NO_ROW';

  for (let i = 0; i < 50; i += 1) {
    await sleep();
    if (!isPanel()) break;
  }
  if (isPanel()) return 'TOGGLE_OFF_FAILED';

  // 同一个栏位现在可能挂了多个面板（文件树 + 会话历史）：
  // 只有全部关掉，栏位才应该消失。
  if (isSessionsPanel()) {
    const sessionsRow = [...document.querySelectorAll('.settings-plugin-row')]
      .find((row) => (row.textContent || '').includes('会话历史'));
    const sessionsInput = sessionsRow?.querySelector('input[type="checkbox"]');
    if (sessionsInput && !sessionsInput.disabled) sessionsInput.click();
    for (let i = 0; i < 50; i += 1) {
      await sleep();
      if (!isSessionsPanel()) break;
    }
    if (isSessionsPanel()) return 'TOGGLE_SESSIONS_OFF_FAILED';
  }

  // 终端也是文件栏里的面板，一起关掉栏位才会消失。
  if (isTerminalPanel()) {
    const terminalRow = [...document.querySelectorAll('.settings-plugin-row')]
      .find((row) => (row.textContent || '').includes('终端'));
    const terminalInput = terminalRow?.querySelector('input[type="checkbox"]');
    if (terminalInput && !terminalInput.disabled) terminalInput.click();
    for (let i = 0; i < 50; i += 1) {
      await sleep();
      if (!isTerminalPanel()) break;
    }
    if (isTerminalPanel()) return 'TOGGLE_TERMINAL_OFF_FAILED';
  }

  // 任务清单同样是文件栏里的面板。
  if (isTodoPanel()) {
    const todoRow = [...document.querySelectorAll('.settings-plugin-row')]
      .find((row) => (row.textContent || '').includes('任务清单'));
    const todoInput = todoRow?.querySelector('input[type="checkbox"]');
    if (todoInput && !todoInput.disabled) todoInput.click();
    for (let i = 0; i < 50; i += 1) {
      await sleep();
      if (!isTodoPanel()) break;
    }
    if (isTodoPanel()) return 'TOGGLE_TODO_OFF_FAILED';
  }

  // 声明式插件面板也是文件栏里的面板。
  if (isPluginPanels()) {
    const pluginRow = [...document.querySelectorAll('.settings-plugin-row')]
      .find((row) => (row.textContent || '').includes('插件面板'));
    const pluginInput = pluginRow?.querySelector('input[type="checkbox"]');
    if (pluginInput && !pluginInput.disabled) pluginInput.click();
    for (let i = 0; i < 50; i += 1) {
      await sleep();
      if (!isPluginPanels()) break;
    }
    if (isPluginPanels()) return 'TOGGLE_PLUGIN_PANELS_OFF_FAILED';
  }

  // 定时任务面板同样是文件栏里的面板。
  if (isSchedulePanel()) {
    const scheduleRow = [...document.querySelectorAll('.settings-plugin-row')]
      .find((row) => (row.textContent || '').includes('定时任务面板'));
    const scheduleInput = scheduleRow?.querySelector('input[type="checkbox"]');
    if (scheduleInput && !scheduleInput.disabled) scheduleInput.click();
    for (let i = 0; i < 50; i += 1) {
      await sleep();
      if (!isSchedulePanel()) break;
    }
    if (isSchedulePanel()) return 'TOGGLE_SCHEDULE_OFF_FAILED';
  }

  // 关掉后不能只剩空栏位，剩下的预览要占满让出来的宽度。
  if (filesPane()) return 'TOGGLE_SPACE_LEFT';
  const previewAfter = previewWidth();
  if (previewAfter - previewBefore < 100) {
    return 'TOGGLE_NO_EXPAND ' + JSON.stringify({ previewBefore, previewAfter });
  }

  const scrollAfter = document.querySelector('.settings-content')?.scrollTop ?? 0;
  if (scrollBefore > 0 && scrollAfter < scrollBefore - 80) {
    await sleep();
    await sleep();
    await sleep();
    const retried = document.querySelector('.settings-content')?.scrollTop ?? 0;
    if (retried < scrollBefore - 80) {
      return 'TOGGLE_SCROLL_LOST ' + JSON.stringify({ scrollBefore, scrollAfter, retried });
    }
  }

  openSettings();
  for (let i = 0; i < 30; i += 1) {
    await sleep();
    if (document.querySelector('[data-settings-page="plugins"]')) break;
  }
  goPlugins();
  for (let i = 0; i < 30; i += 1) {
    await sleep();
    if (findRow()) break;
  }
  if (!click()) return 'TOGGLE_NO_ROW_2';

  for (let i = 0; i < 50; i += 1) {
    await sleep();
    if (isPanel() && filesPane()) break;
  }
  if (!isPanel() || !filesPane()) return 'TOGGLE_ON_FAILED';

  // 把会话历史恢复回来，后续步骤按完整布局继续。
  if (!isSessionsPanel()) {
    const sessionsRow = [...document.querySelectorAll('.settings-plugin-row')]
      .find((row) => (row.textContent || '').includes('会话历史'));
    const sessionsInput = sessionsRow?.querySelector('input[type="checkbox"]');
    if (sessionsInput && !sessionsInput.disabled) sessionsInput.click();
    for (let i = 0; i < 50; i += 1) {
      await sleep();
      if (isSessionsPanel()) break;
    }
  }

  // 恢复终端面板。
  if (!isTerminalPanel()) {
    const terminalRow = [...document.querySelectorAll('.settings-plugin-row')]
      .find((row) => (row.textContent || '').includes('终端'));
    const terminalInput = terminalRow?.querySelector('input[type="checkbox"]');
    if (terminalInput && !terminalInput.disabled) terminalInput.click();
    for (let i = 0; i < 50; i += 1) {
      await sleep();
      if (isTerminalPanel()) break;
    }
  }

  // 恢复任务清单面板。
  if (!isTodoPanel()) {
    const todoRow = [...document.querySelectorAll('.settings-plugin-row')]
      .find((row) => (row.textContent || '').includes('任务清单'));
    const todoInput = todoRow?.querySelector('input[type="checkbox"]');
    if (todoInput && !todoInput.disabled) todoInput.click();
    for (let i = 0; i < 50; i += 1) {
      await sleep();
      if (isTodoPanel()) break;
    }
  }

  // 恢复定时任务面板。
  if (!isSchedulePanel()) {
    const scheduleRow = [...document.querySelectorAll('.settings-plugin-row')]
      .find((row) => (row.textContent || '').includes('定时任务面板'));
    const scheduleInput = scheduleRow?.querySelector('input[type="checkbox"]');
    if (scheduleInput && !scheduleInput.disabled) scheduleInput.click();
    for (let i = 0; i < 50; i += 1) {
      await sleep();
      if (isSchedulePanel()) break;
    }
  }

  // 恢复声明式插件面板。
  if (!isPluginPanels()) {
    const pluginRow = [...document.querySelectorAll('.settings-plugin-row')]
      .find((row) => (row.textContent || '').includes('插件面板'));
    const pluginInput = pluginRow?.querySelector('input[type="checkbox"]');
    if (pluginInput && !pluginInput.disabled) pluginInput.click();
    for (let i = 0; i < 50; i += 1) {
      await sleep();
      if (isPluginPanels()) break;
    }
  }

  return 'TOGGLE_OK scroll=' + scrollAfter;
})()`

export const DETAIL_SCRIPT = `(async () => {
  const sleep = () => new Promise((resolve) => setTimeout(resolve, 100));
  const rows = [...document.querySelectorAll('.settings-plugin-row')];
  const row = rows.find((item) => (item.textContent || '').includes('默认 Agent Loop'));
  if (!row) return 'NO_KERNEL_ROW';

  const button = [...row.querySelectorAll('button')].find((item) => item.textContent === '详情');
  if (!button) return 'NO_DETAIL_BUTTON';
  button.click();

  for (let i = 0; i < 40; i += 1) {
    await sleep();
    const title = document.querySelector('.settings-title')?.textContent || '';
    if (title.includes('默认 Agent Loop') && document.querySelector('.settings-input')) {
      return 'DETAIL_OK';
    }
  }
  return 'DETAIL_TIMEOUT';
})()`

/**
 * 生成「取元素中心坐标」的脚本。主进程用真实鼠标事件点击它，
 * 因为 element.click() 不经过命中测试，测不出「点击被拖拽区吞掉」这类问题。
 */
export function elementPointScript(selector: string): string {
  return `(() => {
  const el = document.querySelector(${JSON.stringify(selector)});
  if (!el) return '';
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return '';
  return JSON.stringify({
    x: Math.round(rect.left + rect.width / 2),
    y: Math.round(rect.top + rect.height / 2),
  });
})()`
}

/** 紧凑布局下关掉聊天栏：右栏应该自己铺满，重新启用后聊天栏要回来。 */
export const COMPACT_ADAPT_SCRIPT = `(async () => {
  const sleep = () => new Promise((resolve) => setTimeout(resolve, 100));
  const chatPane = () => document.querySelector('.pane-chat');
  const rightPane = () => document.querySelector('.pane-right');
  const openPlugins = () => {
    if (!document.querySelector('.settings-overlay')) {
      document.querySelector('.settings-hamburger')?.click();
    }
    const tab = document.querySelector('[data-settings-page="plugins"]');
    if (!tab) return false;
    tab.click();
    return true;
  };
  const findRow = () => [...document.querySelectorAll('.settings-plugin-row')]
    .find((row) => (row.textContent || '').startsWith('聊天'));
  const toggleChat = () => {
    const row = findRow();
    if (!row) return false;
    const input = row.querySelector('input[type="checkbox"]');
    if (!input || input.disabled) return false;
    input.click();
    return true;
  };

  if (!chatPane() || !rightPane()) return 'ADAPT_NO_PANES';
  if (!openPlugins()) return 'ADAPT_NO_NAV';
  for (let i = 0; i < 30; i += 1) {
    await sleep();
    if (findRow()) break;
  }
  if (!toggleChat()) return 'ADAPT_NO_ROW';

  for (let i = 0; i < 50; i += 1) {
    await sleep();
    if (!chatPane()) break;
  }
  if (chatPane()) return 'ADAPT_CHAT_PANE_LEFT';
  const width = rightPane()?.getBoundingClientRect().width ?? 0;
  if (width < window.innerWidth * 0.9) {
    return 'ADAPT_NO_EXPAND ' + Math.round(width) + '/' + window.innerWidth;
  }

  for (let i = 0; i < 30; i += 1) {
    await sleep();
    if (findRow()) break;
  }
  if (!toggleChat()) return 'ADAPT_NO_ROW_2';
  for (let i = 0; i < 50; i += 1) {
    await sleep();
    if (chatPane()) return 'ADAPT_OK';
  }
  return 'ADAPT_CHAT_BACK_FAILED';
})()`

/** 模型页：添加服务与模型、勾选思考档位、保存后热重载并出现在聊天选择器里。 */
export const MODELS_SCRIPT = `(async () => {
  const sleep = () => new Promise((resolve) => setTimeout(resolve, 100));
  const setField = (root, field, value) => {
    const input = root.querySelector('[data-field="' + field + '"] input');
    if (!input) return false;
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  };
  const button = (root, text) => [...root.querySelectorAll('.settings-button-small')]
    .find((el) => el.textContent === text);

  if (!document.querySelector('.settings-overlay')) {
    document.querySelector('.settings-hamburger')?.click();
  }
  let tab = null;
  for (let i = 0; i < 30; i += 1) {
    await sleep();
    tab = document.querySelector('[data-settings-page="models"]');
    if (tab) break;
  }
  if (!tab) return 'MODELS_NO_TAB';
  tab.click();

  let sections = 0;
  for (let i = 0; i < 30; i += 1) {
    await sleep();
    sections = document.querySelectorAll('.settings-content > .settings-section').length;
    if (sections >= 2) break;
  }
  if (sections < 2) return 'MODELS_NO_PROVIDERS ' + sections;

  const modal = () => document.querySelector('.settings-modal');
  const advanced = () => document.querySelector('.settings-modal .settings-modal-advanced-body');
  const routeRows = () => [...document.querySelectorAll('.settings-route-row')];
  const providerIdIn = () => advanced()?.querySelector('[data-field="providerId"] input')?.value || '';
  const modelCards = () => {
    const list = advanced()?.querySelector('.settings-field[data-field="models"] > .settings-array');
    return list ? [...list.querySelectorAll(':scope > .settings-array-item')] : [];
  };
  const confirmModal = async () => {
    document.querySelector('[data-action="modal-confirm"]')?.click();
    for (let i = 0; i < 40; i += 1) {
      await sleep();
      if (!modal()) return true;
    }
    return false;
  };
  const waitRows = async (count) => {
    for (let i = 0; i < 40; i += 1) {
      await sleep();
      if (routeRows().length === count) return true;
    }
    return false;
  };
  // 模型选择是「先厂商、后模型」两级：先切到厂商，再看模型下拉里有没有目标模型。
  const providerSelectOf = () => document.querySelector('[data-chat-control="provider"]');
  const pickProvider = async (provider) => {
    for (let i = 0; i < 50; i += 1) {
      await sleep();
      const select = providerSelectOf();
      if (!select) continue;
      if (![...select.options].some((option) => option.value === provider)) continue;
      if (select.value === provider) return true;
      select.value = provider;
      select.dispatchEvent(new Event('change'));
      return true;
    }
    return false;
  };
  const registered = async (needle, provider) => {
    if (provider && !await pickProvider(provider)) return false;
    for (let i = 0; i < 50; i += 1) {
      await sleep();
      const select = document.querySelector('[data-chat-control="model"]');
      const options = select ? [...select.options].map((option) => option.textContent || '') : [];
      if (options.some((text) => text.includes(needle))) return true;
    }
    return false;
  };

  // 1. 预设添加：下拉选 DeepSeek，只需填一个 API Key
  document.querySelector('[data-action="add-service"]')?.click();
  await sleep();
  if (!modal()) return 'MODELS_NO_ADD';
  const presetSelect = modal().querySelector('[data-action="preset-select"]');
  if (!presetSelect) return 'MODELS_NO_PRESET_SELECT';
  presetSelect.value = 'deepseek';
  presetSelect.dispatchEvent(new Event('change'));
  await sleep();
  if (providerIdIn() !== 'deepseek') return 'MODELS_PRESET_NOT_FILLED ' + providerIdIn();
  if (modelCards().length < 2) return 'MODELS_PRESET_NO_MODELS ' + modelCards().length;
  // 预设模式外层只应有「服务」和「API Key」两项，其余在折叠的高级设置里
  const visibleFields = [...document.querySelectorAll('.settings-modal .settings-field')]
    .filter((el) => !el.closest('.settings-modal-advanced'));
  if (visibleFields.length !== 2) return 'MODELS_PRESET_FIELDS ' + visibleFields.length;
  const keyInput = document.querySelector('[data-action="api-key"]');
  if (!keyInput) return 'MODELS_NO_KEY_INPUT';
  keyInput.value = 'sk-smoke-test';
  if (!await confirmModal()) return 'MODELS_PRESET_CONFIRM';
  if (!await waitRows(1)) return 'MODELS_PRESET_ROW ' + routeRows().length;
  if (!await registered('DeepSeek Reasoner', 'deepseek')) return 'MODELS_PRESET_NOT_REGISTERED';

  // 2. 在聊天里选中它，选择应落盘（重启后由宿主恢复）
  await pickProvider('deepseek');
  const chatSelect = document.querySelector('[data-chat-control="model"]');
  if (!chatSelect) return 'MODELS_NO_CHAT_SELECT';
  const target = [...chatSelect.options]
    .find((option) => (option.textContent || '').includes('DeepSeek Reasoner'));
  if (!target) return 'MODELS_NO_TARGET_MODEL';
  chatSelect.value = target.value;
  chatSelect.dispatchEvent(new Event('change'));
  let saved = null;
  for (let i = 0; i < 20; i += 1) {
    await sleep();
    saved = await window.sigma.getLlmSelection();
    if (saved && saved.model === 'deepseek-reasoner') break;
  }
  if (!saved || saved.provider !== 'deepseek' || saved.model !== 'deepseek-reasoner') {
    return 'MODELS_SELECTION_NOT_SAVED ' + JSON.stringify(saved);
  }
  const reasonSelect = document.querySelector('[data-chat-control="reasoning"]');
  if (reasonSelect && !reasonSelect.hidden
    && (saved.reasoning ?? '') !== reasonSelect.value) {
    return 'MODELS_REASONING_NOT_SAVED ' + JSON.stringify(saved);
  }

  // 2. 自定义添加：切到自定义后全部字段展开
  document.querySelector('[data-action="add-service"]')?.click();
  await sleep();
  const modeCustom = document.querySelector('[data-action="mode-custom"]');
  if (!modeCustom) return 'MODELS_NO_MODE_SWITCH';
  modeCustom.click();
  await sleep();
  if (!modal()) return 'MODELS_CUSTOM_NO_MODAL';
  const details = modal().querySelector('.settings-modal-advanced');
  if (!details || !details.open) return 'MODELS_CUSTOM_ADVANCED_CLOSED';
  if (providerIdIn() !== '') return 'MODELS_CUSTOM_NOT_EMPTY';
  if (!setField(advanced(), 'providerId', 'smoke')) return 'MODELS_SET_PROVIDER';
  if (!setField(advanced(), 'baseUrl', 'https://example.invalid/v1')) return 'MODELS_SET_BASEURL';

  const addModel = advanced().querySelector('.settings-field[data-field="models"] > .settings-array > .settings-button-small');
  if (!addModel) return 'MODELS_NO_ADD_MODEL';
  addModel.click();
  await sleep();
  const model = modelCards().pop();
  if (!model) return 'MODELS_MODEL_MISSING';
  if (!setField(model, 'id', 'smoke-model')) return 'MODELS_SET_MODEL';

  // 每次勾选档位都会重画表单，所以要重新取节点
  const clickChip = async (label) => {
    const card = modelCards().pop();
    const target = [...(card?.querySelectorAll('.settings-chip') ?? [])]
      .find((el) => el.textContent === label);
    if (!target) return false;
    target.click();
    await sleep();
    return true;
  };
  if (!await clickChip('low')) return 'MODELS_NO_CHIP_LOW';
  if (!await clickChip('high')) return 'MODELS_NO_CHIP_HIGH';
  const levelSelect = modelCards().pop()?.querySelector('[data-field="defaultReasoning"] select');
  if (!levelSelect) return 'MODELS_NO_LEVEL_SELECT';
  const levels = [...levelSelect.options].map((option) => option.value).filter(Boolean);
  if (!levels.includes('low') || !levels.includes('high')) {
    return 'MODELS_LEVELS ' + JSON.stringify(levels);
  }
  if (!await confirmModal()) return 'MODELS_CUSTOM_CONFIRM';
  if (!await waitRows(2)) return 'MODELS_CUSTOM_ROW ' + routeRows().length;
  if (!await registered('smoke-model')) return 'MODELS_CUSTOM_NOT_REGISTERED';

  // 3. 编辑：Esc 只关弹窗，不连带关掉设置抽屉
  const lastEdit = [...document.querySelectorAll('[data-action="edit-route"]')].pop();
  if (!lastEdit) return 'MODELS_NO_EDIT';
  lastEdit.click();
  await sleep();
  if (!modal()) return 'MODELS_EDIT_NO_MODAL';
  if (providerIdIn() !== 'smoke') return 'MODELS_EDIT_WRONG ' + providerIdIn();
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await sleep();
  if (modal()) return 'MODELS_EDIT_STUCK';
  if (!document.querySelector('.settings-overlay')) return 'MODELS_DRAWER_CLOSED';

  // 4. 删除走确认弹窗
  const before = routeRows().length;
  const lastRemove = [...document.querySelectorAll('[data-action="remove-route"]')].pop();
  if (!lastRemove) return 'MODELS_NO_REMOVE';
  lastRemove.click();
  await sleep();
  if (!modal()) return 'MODELS_NO_DELETE_CONFIRM';
  if (!await confirmModal()) return 'MODELS_DELETE_CONFIRM';
  if (!await waitRows(before - 1)) return 'MODELS_REMOVE_FAILED';

  // 5. 再打开一次添加弹窗（预设形态），截图就停在这里
  document.querySelector('[data-action="add-service"]')?.click();
  await sleep();
  if (!modal()) return 'MODELS_REOPEN_FAILED';

  return 'MODELS_OK preset+custom levels=' + levels.join('/');
})()`

export const LAYOUT_SCRIPT = `(async () => {
  const sleep = () => new Promise((resolve) => setTimeout(resolve, 100));
  if (!document.querySelector('.settings-overlay')) {
    document.querySelector('.settings-hamburger')?.click();
  }
  let tab = null;
  for (let i = 0; i < 30; i += 1) {
    await sleep();
    tab = document.querySelector('[data-settings-page="general"]');
    if (tab) break;
  }
  if (!tab) return 'NO_GENERAL_NAV';
  tab.click();

  let select = null;
  for (let i = 0; i < 30; i += 1) {
    await sleep();
    select = document.querySelector('[data-settings-control="layout"]');
    if (select) break;
  }
  if (!select) return 'NO_SELECT';

  const values = [...select.options].map((option) => option.value).filter(Boolean);
  if (values.length < 2) return 'ONLY_ONE_LAYOUT';

  const target = values.find((value) => value !== select.value);
  if (!target) return 'NO_TARGET';

  select.value = target;
  select.dispatchEvent(new Event('change'));

  for (let i = 0; i < 50; i += 1) {
    await sleep();
    if (document.querySelector('[data-layout-id="' + target + '"]')) {
      const panels = document.querySelectorAll('.ui-panel').length;
      if (panels >= 3) return 'LAYOUT_OK ' + target;
      const ids = [...document.querySelectorAll('[data-contribution-id]')]
        .map((el) => el.getAttribute('data-contribution-id'));
      return 'LAYOUT_NO_PANELS ' + JSON.stringify({ panels, ids });
    }
  }
  return 'LAYOUT_TIMEOUT';
})()`

/** UI 插件配置：声明表单 → 校验保存 → 目标插件就地重载 → 布局宽度立即变化。 */
export const UI_CONFIG_SCRIPT = `(async () => {
  const sleep = () => new Promise((resolve) => setTimeout(resolve, 100));
  const bridge = window.sigma?.plugins;
  if (!bridge) return 'UI_CONFIG_NO_BRIDGE';
  if (!document.querySelector('.settings-overlay')) {
    document.querySelector('.settings-hamburger')?.click();
  }

  let tab = null;
  for (let i = 0; i < 30; i += 1) {
    await sleep();
    tab = document.querySelector('[data-settings-page="plugins"]');
    if (tab) break;
  }
  if (!tab) return 'UI_CONFIG_NO_PLUGINS_TAB';
  tab.click();

  const findRow = () => [...document.querySelectorAll('.settings-plugin-row')]
    .find((row) => (row.textContent || '').startsWith('紧凑布局'));
  for (let i = 0; i < 30; i += 1) {
    await sleep();
    if (findRow()) break;
  }
  const row = findRow();
  if (!row) return 'UI_CONFIG_NO_ROW';
  const detail = [...row.querySelectorAll('button')].find((button) => button.textContent === '详情');
  if (!detail) return 'UI_CONFIG_NO_DETAIL';
  detail.click();

  const field = () => document.querySelector('.settings-field[data-field="rightWidth"] input');
  for (let i = 0; i < 30; i += 1) {
    await sleep();
    if (field()) break;
  }
  const input = field();
  if (!input) return 'UI_CONFIG_NO_FIELD';

  // 越界值必须由宿主按 schema 拒绝，且不能写进用户配置。
  let rejected = false;
  try {
    await bridge.setConfig('ui-layout-compact', { rightWidth: 100 });
  } catch (error) {
    rejected = String(error).includes('不得小于');
  }
  if (!rejected) return 'UI_CONFIG_INVALID_ACCEPTED';

  input.value = '480';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  const save = [...document.querySelectorAll('.settings-button-small')]
    .find((button) => button.textContent === '保存配置');
  if (!save) return 'UI_CONFIG_NO_SAVE';
  save.click();

  let saved = false;
  for (let i = 0; i < 40; i += 1) {
    await sleep();
    const list = await bridge.list();
    const info = list.find((item) => item.id === 'ui-layout-compact');
    if (info && info.config && info.config.rightWidth === 480) {
      saved = true;
      break;
    }
  }
  if (!saved) return 'UI_CONFIG_NOT_SAVED';

  document.querySelector('.settings-close')?.click();
  for (let i = 0; i < 40; i += 1) {
    await sleep();
    const width = document.querySelector('.pane-right')?.getBoundingClientRect().width ?? 0;
    if (Math.abs(width - 480) < 20) return 'UI_CONFIG_OK ' + Math.round(width);
  }
  return 'UI_CONFIG_NOT_APPLIED';
})()`

