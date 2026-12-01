import { host } from 'nsh';
import { backend, type RemoteEvent } from '../connection';

backend.call = (method, params, timeout) => host.call('kero', { method, params }, { timeout });
backend.on = listener => host.on<RemoteEvent>('kero', listener);
await import('../App');
