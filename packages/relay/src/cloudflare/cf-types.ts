/**
 * Minimal ambient type definitions for Cloudflare Workers + SQLite-backed Durable Objects
 * + WebSocket Hibernation API. Keeps @anna/relay zero-dependency while preserving strict
 * TypeScript checking in both Bun (`tsc --noEmit`) and Wrangler (`wrangler deploy`).
 */

export interface SqlStorageCursor<T = Record<string, unknown>> {
  toArray(): T[];
  one(): T;
  readonly rowsRead: number;
  readonly rowsWritten: number;
  [Symbol.iterator](): IterableIterator<T>;
}

export interface SqlStorage {
  exec<T = Record<string, unknown>>(query: string, ...bindings: unknown[]): SqlStorageCursor<T>;
}

export interface DurableObjectStorage {
  readonly sql: SqlStorage;
  get<T = unknown>(key: string): Promise<T | undefined>;
  put<T = unknown>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<boolean>;
}

export interface CFWebSocket {
  readonly readyState: number;
  send(message: string | ArrayBuffer | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
  accept(): void;
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
}

export interface CFWebSocketPair {
  0: CFWebSocket;
  1: CFWebSocket;
}

export interface CFWebSocketPairConstructor {
  new (): CFWebSocketPair;
}

export interface CFWebSocketRequestResponsePairConstructor {
  new (request: string, response: string): unknown;
}

export interface DurableObjectState {
  readonly id: DurableObjectId;
  readonly storage: DurableObjectStorage;
  acceptWebSocket(ws: CFWebSocket, tags?: string[]): void;
  getWebSockets(tag?: string): CFWebSocket[];
  setWebSocketAutoResponse(pair: unknown): void;
  waitUntil(promise: Promise<unknown>): void;
}

export interface DurableObjectId {
  toString(): string;
  readonly name?: string;
}

export interface DurableObjectStub {
  fetch(input: Request | string, init?: RequestInit): Promise<Response>;
}

export interface DurableObjectNamespace {
  idFromName(name: string): DurableObjectId;
  get(id: DurableObjectId): DurableObjectStub;
}

export interface RelayWorkerEnv {
  RELAY_ROOM: DurableObjectNamespace;
  PAIRING_REGISTRY: DurableObjectNamespace;
  RELAY_SECRET?: string;
}

export interface CFResponseInit extends ResponseInit {
  webSocket?: CFWebSocket;
}

export function createWebSocketPair(): CFWebSocketPair {
  const ctor = (globalThis as unknown as { WebSocketPair?: CFWebSocketPairConstructor }).WebSocketPair;
  if (!ctor) {
    throw new Error("WebSocketPair is only available in Cloudflare Workers runtime");
  }
  return new ctor();
}

export function createWebSocketAutoResponsePair(request: string, response: string): unknown {
  const ctor = (
    globalThis as unknown as {
      WebSocketRequestResponsePair?: CFWebSocketRequestResponsePairConstructor;
    }
  ).WebSocketRequestResponsePair;
  if (!ctor) return null;
  return new ctor(request, response);
}

export function createWebSocketUpgradeResponse(clientSocket: CFWebSocket): Response {
  const init: CFResponseInit = { status: 101, webSocket: clientSocket };
  return new Response(null, init as ResponseInit);
}
