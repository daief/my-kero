import { Buffer } from 'buffer';
import { expect, open, test } from 'nsh/test';
import { emptyHost } from './host';
import { insertImagePath } from './image-upload';

interface BridgeMessage { method: string; params: Record<string, unknown> }

async function terminal(respond: (request: BridgeMessage) => unknown = () => null) {
  const calls: BridgeMessage[] = [];
  const savedHost = { ...emptyHost(), id: 'image-host', address: 'test@127.0.0.1' };
  const app = await open('./tests/app.tsx', { platform: 'android', storage: { 'kero.hosts.v1': JSON.stringify([savedHost]) },
    host: { handlers: { kero: (data: unknown) => {
      const request = data as BridgeMessage;
      calls.push(request);
      if (request.method === 'connect') return { epoch: 7, state: { projects: [],
        sessions: [{ id: 'session', name: '图片测试', panes: [{ id: 'pane', title: '图片终端' }] }] } };
      if (request.method === 'attach') return { cols: 80, rows: 24 };
      return respond(request);
    } } } });
  await app.waitFor('test@127.0.0.1');
  await app.press('id:connect-image-host');
  await app.waitFor('图片终端');
  await app.press('id:pane-pane');
  await app.waitUntil(() => calls.some(request => request.method === 'claim'));
  return { app, calls };
}

test('uploads selected images in bounded chunks and inserts paths without sending the draft', async () => {
  let nextID = 0;
  const { app, calls } = await terminal(request => {
    if (request.method === 'image-start') return { id: ++nextID };
    if (request.method === 'image-finish') return { text: request.params.id === 1 ? "'/tmp/first image.png'" : "'/tmp/second.png'" };
    return null;
  });
  const image = new Uint8Array((256 << 10) + 19).fill(42);
  app.onPick(() => [{ name: 'first.png', type: 'image/png', data: image }, { name: 'second.png', type: 'image/png', data: image.subarray(0, 20) }]);
  await app.paste('id:terminal-draft', { text: '看看' });
  await app.press('id:attach-image');
  await app.waitUntil(() => app.enabled('id:attach-image'));
  expect(app.value('id:terminal-draft')).toBe("看看 '/tmp/first image.png' '/tmp/second.png' ");
  expect(app.picks()[0]).toMatchObject({ kind: 'images', multiple: true, limit: 4, maxDimension: 2048 });
  expect(Math.abs((app.picks()[0].quality || 0) - .85) < .00001).toBe(true);
  const chunks = calls.filter(request => request.method === 'image-chunk');
  expect(chunks.length).toBe(3);
  expect(chunks.every(request => String(request.params.data).length < 2 << 20)).toBe(true);
  const restored = Buffer.concat(chunks.filter(request => request.params.id === 1).map(request => Buffer.from(String(request.params.data), 'base64')));
  expect(restored.length).toBe(image.length);
  expect(restored.every((value, index) => value === image[index])).toBe(true);
  expect(calls.filter(request => request.method === 'input').length).toBe(0);
});

test('cancelling image selection keeps the draft and starts no upload', async () => {
  const { app, calls } = await terminal();
  app.onPick(() => null);
  await app.paste('id:terminal-draft', { text: '保留这段文字' });
  await app.press('id:attach-image');
  await app.waitUntil(() => app.enabled('id:attach-image'));
  expect(app.value('id:terminal-draft')).toBe('保留这段文字');
  expect(calls.some(request => request.method.startsWith('image-'))).toBe(false);
});

test('a failed later image preserves earlier paths and cancels its staging buffer', async () => {
  let nextID = 0;
  const { app, calls } = await terminal(request => {
    if (request.method === 'image-start') return { id: ++nextID };
    if (request.method === 'image-finish') {
      if (request.params.id === 2) throw new Error('服务端拒绝图片');
      return { text: "'/tmp/first.png'" };
    }
    return null;
  });
  app.onPick(() => [{ name: 'first.png', data: new Uint8Array([1]) }, { name: 'second.png', data: new Uint8Array([2]) }]);
  await app.paste('id:terminal-draft', { text: '草稿' });
  await app.press('id:attach-image');
  await app.waitUntil(() => app.enabled('id:attach-image') && calls.some(request => request.method === 'image-cancel'));
  expect(app.value('id:terminal-draft')).toBe("草稿 '/tmp/first.png' ");
  expect(app.texts().join('\n').includes('服务端拒绝图片')).toBe(true);
});

test('image paths replace the selected draft range and preserve surrounding text', () => {
  expect(insertImagePath('前 选中 后', "'/tmp/a.png'", { start: 2, end: 4 })).toEqual({ text: "前 '/tmp/a.png'  后", cursor: 15 });
  expect(insertImagePath('文字', "'/tmp/a.png'")).toEqual({ text: "文字 '/tmp/a.png' ", cursor: 16 });
});
