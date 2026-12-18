import { tr } from './language';
import { Buffer } from 'buffer';
import { call } from './connection';

export const maxImageBytes = 32 << 20;
const chunkBytes = 256 << 10;

export async function uploadImage(file: File, host: string, token: number, signal: AbortSignal): Promise<string> {
  if (!file.size || file.size > maxImageBytes) throw new Error(tr('图片大小应为 1 字节至 32 MiB', 'Image size must be between 1 byte and 32 MiB.'));
  if (signal.aborted) throw new Error(tr('上传已取消', 'Upload canceled'));
  const { id } = await call<{ id: number }>('image-start', { host, token, name: file.name, size: file.size });
  const cancel = () => { void call('image-cancel', { host, id }).catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    for (let offset = 0; offset < file.size; offset += chunkBytes) {
      if (signal.aborted) throw new Error(tr('上传已取消', 'Upload canceled'));
      const data = Buffer.from(await file.slice(offset, offset + chunkBytes).arrayBuffer()).toString('base64');
      if (signal.aborted) throw new Error(tr('上传已取消', 'Upload canceled'));
      await call('image-chunk', { host, id, data });
    }
    if (signal.aborted) throw new Error(tr('上传已取消', 'Upload canceled'));
    const result = await call<{ text: string }>('image-finish', { host, id }, 130000);
    if (signal.aborted) throw new Error(tr('上传已取消', 'Upload canceled'));
    if (!result.text) throw new Error(tr('服务器未返回图片路径', 'The host did not return an image path.'));
    return result.text;
  } catch (error) {
    cancel();
    throw error;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

export function insertImagePath(text: string, path: string, selection?: { start: number; end: number }) {
  const start = Math.max(0, Math.min(selection?.start ?? text.length, text.length));
  const end = Math.max(start, Math.min(selection?.end ?? start, text.length));
  const insertion = (start && !/\s/.test(text[start - 1]) ? ' ' : '') + path + ' ';
  return { text: text.slice(0, start) + insertion + text.slice(end), cursor: start + insertion.length };
}
