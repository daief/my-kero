import { Kero } from 'backend';

export interface Pane { id: string; title?: string; dir?: string; status?: string; url?: string; unread?: boolean; message?: string }
export interface Session { id: string; name?: string; title?: string; project?: string; dir?: string; status?: string; panes?: Pane[] }
export interface Project { id: string; name: string; dir: string }
export interface RemoteState { projects: Project[]; sessions: Session[] }
export interface RemoteEvent { type: string; host?: string; epoch: number; token?: number; id?: number; data?: string; cols?: number; rows?: number; state?: RemoteState }

export const backend = {
  call: (method: string, params: unknown, timeout: number): Promise<unknown> => Kero.request(method, params, timeout),
  on: (listener: (event: RemoteEvent) => void): (() => void) => Kero.onEvent(event => listener(event as RemoteEvent)),
};

export function call<T = void>(method: string, params: unknown = {}, timeout = 60000): Promise<T> {
  return backend.call(method, params, timeout) as Promise<T>;
}

export function onEvent(listener: (event: RemoteEvent) => void): () => void { return backend.on(listener); }
