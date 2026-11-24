export interface RpcSubscription {
  dispose(): void
}

export interface RpcRequestOptions {
  timeoutMs?: number
  signal?: AbortSignal
}

export type RpcNotificationListener = (method: string, params: unknown) => void

/**
 * JSON-RPC 传输层。stdio 与 HTTP/SSE 都实现它，
 * MCP 的协议语义（initialize、tools/list…）只写一遍。
 */
export interface RpcTransport {
  request<T>(method: string, params: unknown, options?: RpcRequestOptions): Promise<T>
  notify(method: string, params: unknown): void
  onNotification(listener: RpcNotificationListener): RpcSubscription
  close(): Promise<void>
}
