import { contextBridge, ipcRenderer, webUtils } from 'electron'

interface UiConfig {
  activeLayoutId: string | null
  /** 外观模式：auto 按时间自动切换。 */
  theme?: 'auto' | 'dark' | 'light'
  plugins: Array<{
    id: string
    name?: string
    url: string
    enabled: boolean
    locked: boolean
  }>
}

const config = ipcRenderer.sendSync('sigma:ui-config') as UiConfig

contextBridge.exposeInMainWorld('__SIGMA_UI__', config)
contextBridge.exposeInMainWorld('sigma', {
  invokePlugin: (pluginId: string, operation: string, payload: unknown = {}) => (
    ipcRenderer.invoke('sigma:plugin:invoke', { pluginId, operation, payload })
  ),
  listTools: () => ipcRenderer.invoke('sigma:tools:list'),
  invokeTool: (name: string, args: Record<string, unknown>) => (
    ipcRenderer.invoke('sigma:tools:invoke', { name, args })
  ),
  openExternal: (url: string) => ipcRenderer.invoke('sigma:shell:open-external', { url }),

  listDir: (path: string) => ipcRenderer.invoke('sigma:fs:list', { path }),
  readFile: (path: string) => ipcRenderer.invoke('sigma:fs:read', { path }),
  readFileAsBase64: (path: string) => ipcRenderer.invoke('sigma:fs:read-base64', { path }),
  readSessionMedia: (sessionId: string, ref: string) =>
    ipcRenderer.invoke('sigma:sessions:media', { sessionId, ref }),
  getFileUrl: (path: string) => ipcRenderer.invoke('sigma:fs:get-url', { path }),
  writeFile: (path: string, content: string) => ipcRenderer.invoke('sigma:fs:write', { path, content }),
  convertPptxToImages: (path: string) => ipcRenderer.invoke('sigma:fs:convert-pptx', { path }),

  // 文件树右键操作：路径可以是工作区相对路径，也可以是绝对路径（附加目录）
  createFile: (path: string) => ipcRenderer.invoke('sigma:fs:create-file', { path }),
  createFolder: (path: string) => ipcRenderer.invoke('sigma:fs:mkdir', { path }),
  renameEntry: (path: string, name: string) => ipcRenderer.invoke('sigma:fs:rename', { path, name }),
  deleteEntry: (path: string) => ipcRenderer.invoke('sigma:fs:delete', { path }),
  copyEntry: (source: string, targetDir: string) => ipcRenderer.invoke('sigma:fs:copy', { source, targetDir }),
  moveEntry: (source: string, targetDir: string) => ipcRenderer.invoke('sigma:fs:move', { source, targetDir }),
  showItemInFolder: (path: string) => ipcRenderer.invoke('sigma:shell:show-item', { path }),
  /** 用系统默认程序打开文件。 */
  openPath: (path: string) => ipcRenderer.invoke('sigma:shell:open-path', { path }),
  /** 选择一个或多个要附到聊天里的本地文件。 */
  selectFiles: () => ipcRenderer.invoke('sigma:dialog:select-files'),
  writeClipboard: (text: string) => ipcRenderer.invoke('sigma:clipboard:write', { text }),
  /** 拖入窗口的系统文件 → 磁盘绝对路径（Electron 32+ 起 File.path 已移除）。 */
  getPathForFile: (file: File) => webUtils.getPathForFile(file),

  /** 各模型上次选择的思考档位（provider/model → effort）。 */
  reasoningEfforts: () => ipcRenderer.invoke('sigma:llm:reasoning-efforts'),
  setReasoningEffort: (provider: string, model: string, effort: string) => (
    ipcRenderer.invoke('sigma:llm:reasoning-effort:set', { provider, model, effort })
  ),

  workspace: {
    get: () => ipcRenderer.invoke('sigma:workspace:get'),
    choose: () => ipcRenderer.invoke('sigma:workspace:choose'),
    extras: () => ipcRenderer.invoke('sigma:workspace:extras:list'),
    addExtra: () => ipcRenderer.invoke('sigma:workspace:extras:add'),
    removeExtra: (path: string) => ipcRenderer.invoke('sigma:workspace:extras:remove', { path }),
  },

  onFsChange: (listener: (payload: unknown) => void) => {
    const handler = (_event: unknown, payload: unknown): void => listener(payload)
    ipcRenderer.on('sigma:fs:changed', handler)
    return () => {
      ipcRenderer.removeListener('sigma:fs:changed', handler)
    }
  },

  onFileChange: (listener: (payload: unknown) => void) => {
    const handler = (_event: unknown, payload: unknown): void => listener(payload)
    ipcRenderer.on('sigma:file:changed', handler)
    return () => {
      ipcRenderer.removeListener('sigma:file:changed', handler)
    }
  },

  onKernelChange: (listener: () => void) => {
    const handler = (): void => listener()
    ipcRenderer.on('sigma:kernel:changed', handler)
    return () => {
      ipcRenderer.removeListener('sigma:kernel:changed', handler)
    }
  },

  onSessionUpdated: (listener: (payload: unknown) => void) => {
    const handler = (_event: unknown, payload: unknown): void => listener(payload)
    ipcRenderer.on('sigma:session:updated', handler)
    return () => {
      ipcRenderer.removeListener('sigma:session:updated', handler)
    }
  },

  /** 宿主请求打开某个会话（点击任务完成通知时触发）。 */
  onOpenSession: (listener: (sessionId: string) => void) => {
    const handler = (_event: unknown, sessionId: unknown): void => {
      if (typeof sessionId === 'string') listener(sessionId)
    }
    ipcRenderer.on('sigma:session:open', handler)
    return () => {
      ipcRenderer.removeListener('sigma:session:open', handler)
    }
  },

  /** 终端会话状态变化（开始 / 转入后台 / 结束）：推送式刷新，前端不再轮询。 */
  onTerminalChanged: (listener: (payload: unknown) => void) => {
    const handler = (_event: unknown, payload: unknown): void => listener(payload)
    ipcRenderer.on('sigma:terminal:changed', handler)
    return () => {
      ipcRenderer.removeListener('sigma:terminal:changed', handler)
    }
  },

  /** 工作区（目标文件夹）变化：包括手机端远程切换，界面据此整体刷新。 */
  onWorkspaceChanged: (listener: (payload: unknown) => void) => {
    const handler = (_event: unknown, payload: unknown): void => listener(payload)
    ipcRenderer.on('sigma:workspace:changed', handler)
    return () => {
      ipcRenderer.removeListener('sigma:workspace:changed', handler)
    }
  },

  listModels: () => ipcRenderer.invoke('sigma:llm:list-models'),
  listLlmPresets: () => ipcRenderer.invoke('sigma:llm:presets'),
  getLlmSelection: () => ipcRenderer.invoke('sigma:llm:selection'),
  setLlmSelection: (selection: unknown) => (
    ipcRenderer.invoke('sigma:llm:set-selection', selection)
  ),
  /** 任一端的模型选择变化：桌面、手机、平板共用同一份全局选择。 */
  onLlmSelectionChanged: (listener: (selection: unknown) => void) => {
    const handler = (_event: unknown, selection: unknown): void => listener(selection)
    ipcRenderer.on('sigma:llm:selection-changed', handler)
    return () => {
      ipcRenderer.removeListener('sigma:llm:selection-changed', handler)
    }
  },
  hasCredential: (ref: string) => ipcRenderer.invoke('sigma:credentials:has', { ref }),
  getCredential: (ref: string) => ipcRenderer.invoke('sigma:credentials:get', { ref }),
  setCredential: (ref: string, value: string) => (
    ipcRenderer.invoke('sigma:credentials:set', { ref, value })
  ),
  deleteCredential: (ref: string) => ipcRenderer.invoke('sigma:credentials:delete', { ref }),

  runAgent: (runId: string, prompt: string, options?: Record<string, unknown>) => (
    ipcRenderer.invoke('sigma:agent:run', { runId, prompt, ...options })
  ),
  cancelAgent: (runId: string) => ipcRenderer.invoke('sigma:agent:cancel', { runId }),
  activeRuns: () => ipcRenderer.invoke('sigma:agent:active'),
  onAgentState: (listener: (payload: unknown) => void) => {
    const handler = (_event: unknown, payload: unknown): void => listener(payload)
    ipcRenderer.on('sigma:agent:state', handler)
    return () => {
      ipcRenderer.removeListener('sigma:agent:state', handler)
    }
  },
  listSessions: () => ipcRenderer.invoke('sigma:sessions:list'),
  searchSessions: (query: string, scope: string) => ipcRenderer.invoke('sigma:sessions:search', { query, scope }),
  readSession: (id: string) => ipcRenderer.invoke('sigma:sessions:read', { id }),
  deleteSession: (id: string) => ipcRenderer.invoke('sigma:sessions:delete', { id }),
  /** 上次打开的会话：重启后回到原会话，而不是停在空白新会话。 */
  getLastSessionId: () => ipcRenderer.invoke('sigma:sessions:last:get'),
  setLastSessionId: (id: string | null) => ipcRenderer.invoke('sigma:sessions:last:set', { id }),
  onAgentEvent: (listener: (payload: unknown) => void) => {
    const handler = (_event: unknown, payload: unknown): void => listener(payload)
    ipcRenderer.on('sigma:agent:event', handler)
    return () => {
      ipcRenderer.removeListener('sigma:agent:event', handler)
    }
  },
  onAgentDelta: (listener: (payload: unknown) => void) => {
    const handler = (_event: unknown, payload: unknown): void => listener(payload)
    ipcRenderer.on('sigma:agent:delta', handler)
    return () => {
      ipcRenderer.removeListener('sigma:agent:delta', handler)
    }
  },
  onAgentStream: (listener: (payload: unknown) => void) => {
    const handler = (_event: unknown, payload: unknown): void => listener(payload)
    ipcRenderer.on('sigma:agent:stream', handler)
    return () => {
      ipcRenderer.removeListener('sigma:agent:stream', handler)
    }
  },

  ui: {
    listPlugins: () => ipcRenderer.invoke('sigma:ui:list-plugins'),
    setPluginEnabled: (id: string, enabled: boolean) => (
      ipcRenderer.invoke('sigma:ui:set-enabled', { id, enabled })
    ),
    setActiveLayout: (id: string | null) => (
      ipcRenderer.invoke('sigma:ui:set-active-layout', { id })
    ),
    getLayoutState: (id: string) => ipcRenderer.invoke('sigma:ui:get-layout-state', { id }),
    setLayoutState: (id: string, state: Record<string, unknown>) => (
      ipcRenderer.invoke('sigma:ui:set-layout-state', { id, state })
    ),
    getTheme: () => ipcRenderer.invoke('sigma:ui:theme:get'),
    setTheme: (mode: 'auto' | 'dark' | 'light') => (
      ipcRenderer.invoke('sigma:ui:theme:set', { mode })
    ),
    getWatchWorkspace: () => ipcRenderer.invoke('sigma:ui:watch-workspace:get'),
    setWatchWorkspace: (enabled: boolean) => (
      ipcRenderer.invoke('sigma:ui:watch-workspace:set', { enabled })
    ),
    onPluginsChanged: (listener: (payload: unknown) => void) => {
      const handler = (_event: unknown, payload: unknown): void => listener(payload)
      ipcRenderer.on('sigma:ui:plugins-changed', handler)
      return () => {
        ipcRenderer.removeListener('sigma:ui:plugins-changed', handler)
      }
    },
  },

  plugins: {
    list: () => ipcRenderer.invoke('sigma:plugins:list'),
    setEnabled: (id: string, enabled: boolean) => (
      ipcRenderer.invoke('sigma:plugins:set-enabled', { id, enabled })
    ),
    setConfig: (id: string, config: Record<string, unknown>) => (
      ipcRenderer.invoke('sigma:plugins:set-config', { id, config })
    ),
    onConfigChange: (listener: (payload: unknown) => void) => {
      const handler = (_event: unknown, payload: unknown): void => listener(payload)
      ipcRenderer.on('sigma:ui:config-changed', handler)
      return () => {
        ipcRenderer.removeListener('sigma:ui:config-changed', handler)
      }
    },
  },

  approvals: {
    onRequest: (listener: (request: unknown) => void) => {
      const handler = (_event: unknown, payload: unknown): void => listener(payload)
      ipcRenderer.on('sigma:approval:request', handler)
      return () => {
        ipcRenderer.removeListener('sigma:approval:request', handler)
      }
    },
    onSettled: (listener: (payload: unknown) => void) => {
      const handler = (_event: unknown, payload: unknown): void => listener(payload)
      ipcRenderer.on('sigma:approval:settled', handler)
      return () => {
        ipcRenderer.removeListener('sigma:approval:settled', handler)
      }
    },
    answer: (id: string, allow: boolean) => (
      ipcRenderer.invoke('sigma:approval:answer', { id, allow })
    ),
  },

  questions: {
    pending: () => ipcRenderer.invoke('sigma:question:pending'),
    answer: (requestId: string, reply: unknown) => (
      ipcRenderer.invoke('sigma:question:answer', { requestId, reply })
    ),
    onRequest: (listener: (request: unknown) => void) => {
      const handler = (_event: unknown, payload: unknown): void => listener(payload)
      ipcRenderer.on('sigma:question:request', handler)
      return () => {
        ipcRenderer.removeListener('sigma:question:request', handler)
      }
    },
    onSettled: (listener: (result: unknown) => void) => {
      const handler = (_event: unknown, payload: unknown): void => listener(payload)
      ipcRenderer.on('sigma:question:settled', handler)
      return () => {
        ipcRenderer.removeListener('sigma:question:settled', handler)
      }
    },
  },

  windowControl: {
    minimize: () => ipcRenderer.invoke('sigma:window:minimize'),
    toggleMaximize: () => ipcRenderer.invoke('sigma:window:toggle-maximize'),
    close: () => ipcRenderer.invoke('sigma:window:close'),
    isMaximized: () => ipcRenderer.invoke('sigma:window:is-maximized'),
    hideToTray: () => ipcRenderer.invoke('sigma:window:hide-to-tray'),
    showFromTray: () => ipcRenderer.invoke('sigma:window:show-from-tray'),
    onMaximizeChange: (listener: (maximized: boolean) => void) => {
      const handler = (_event: unknown, value: unknown): void => listener(Boolean(value))
      ipcRenderer.on('sigma:window:maximized', handler)
      return () => {
        ipcRenderer.removeListener('sigma:window:maximized', handler)
      }
    },
  },

  reportReady: (summary: unknown) => ipcRenderer.send('sigma:ui-ready', summary),
})
