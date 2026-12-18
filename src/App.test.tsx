import { expect, open, test } from 'nsh/test';
import { emptyHost, parseHosts, validateHost } from './host';
import { Buffer } from 'buffer';
import { terminalFrame } from './themes';

test('validates addresses, ports and persisted host records', () => {
  const host = { ...emptyHost(), id: 'one', address: 'me@192.168.1.10' };
  expect(validateHost(host)).toBe('');
  expect(validateHost({ ...host, port: '65536' })).toBe('端口应为 1–65535');
  expect(validateHost({ ...host, address: 'host' })).toBe('地址格式：用户名@主机');
  expect(parseHosts(JSON.stringify([host]))).toEqual([host]);
  const legacy = { ...host, id: 'old', windows: true };
  expect(parseHosts(JSON.stringify([{ ...host, windows: undefined }, legacy])).map(h => h.id)).toEqual(['one', 'old']);
  let rejected = false;
  try { parseHosts('[{"id":"broken"}]'); } catch { rejected = true; }
  expect(rejected).toBe(true);
});

test('adds a host and keeps it across launches', async () => {
  const app = await open('./tests/app.tsx', { locale: 'zh-CN', platform: 'android' });
  await app.waitFor('还没有主机');
  await app.press('打开设置');
  await app.press('id:add-host');
  await app.press('id:save-host');
  expect(app.texts()).toContain('地址格式：用户名@主机');
  await app.type('id:host-address', 'me@192.168.1.10');
  await app.press('id:save-host');
  await app.waitFor('me@192.168.1.10');
  const saved = app.storage();
  expect(parseHosts(saved['kero.hosts.v1'])[0].address).toBe('me@192.168.1.10');
  const relaunched = await open('./tests/app.tsx', { locale: 'zh-CN', storage: saved, platform: 'android' });
  await relaunched.waitFor('me@192.168.1.10');
});

test('copies only public key material for setup and continues to host creation', async () => {
  const key = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJSgN1FzCxcivx0GCKP8yF1l5WqpoT7PgEmuyR9eB/1p';
  const empty = await open('./tests/app.tsx', { locale: 'zh-CN', platform: 'android', host: { handlers: { kero: (data: unknown) => {
    const { operation } = (data as { params: { operation: string } }).params;
    return { publicKey: operation === 'generate' ? key + " don't run $(whoami)" : '', fingerprint: 'SHA256:x' };
  } } } });
  await empty.waitFor('还没有主机');
  expect(empty.count('id:setup-ssh')).toBe(1);
  await empty.press('id:setup-ssh');
  await empty.press('生成密钥对');
  for (const target of ['unix', 'windows', 'agent', 'key']) {
    await empty.press('id:copy-' + target);
    const text = empty.clipboard() ?? '';
    expect(text).toContain(key);
    expect(text.includes('whoami')).toBe(false);
    if (target === 'unix') expect(text).toContain('>>');
    if (target === 'windows') expect(text).toContain('administrators_authorized_keys');
    if (target === 'key') expect(text).toBe(key);
  }
  await empty.press('id:ssh-next');
  await empty.waitFor('id:host-address');
});

test('starts at host setup when a key exists', async () => {
  const withKey = await open('./tests/app.tsx', { locale: 'zh-CN', platform: 'android', host: { handlers: { kero: (data: unknown) => {
    const request = data as { method: string };
    return request.method === 'identity' ? { publicKey: 'ssh-ed25519 AAAA', fingerprint: 'SHA256:x' } : null;
  } } } });
  await withKey.waitFor('还没有主机');
  await withKey.waitUntil(() => withKey.count('id:setup-ssh') === 0);
  expect(withKey.count('id:setup-host')).toBe(1);
});

test('preserves corrupt storage and prevents overwriting it', async () => {
  const app = await open('./tests/app.tsx', { locale: 'zh-CN', storage: { 'kero.hosts.v1': '{broken' } });
  await app.waitFor('主机配置读取失败');
  await app.press('打开设置');
  expect(app.enabled('id:add-host')).toBe(false);
  expect(app.storage()['kero.hosts.v1']).toBe('{broken');
});

test('pins the first fingerprint and retries with that exact key', async () => {
  const savedHost = { ...emptyHost(), id: 'test-host', address: 'test@127.0.0.1' };
  const fingerprints: string[] = [];
  const app = await open('./tests/app.tsx', { locale: 'zh-CN',
    storage: { 'kero.hosts.v1': JSON.stringify([savedHost]) },
    host: { handlers: { kero: (data: unknown) => {
      const message = data as { method: string; params: { fingerprint: string } };
      if (message.method !== 'connect') return null;
      fingerprints.push(message.params.fingerprint);
      if (fingerprints.length === 1) return { trust: 'SHA256:new', changed: false };
      return { epoch: 1, state: { projects: [], sessions: [] } };
    } } }
  });
  await app.waitFor('test@127.0.0.1');
  await app.press('id:connect-test-host');
  await app.waitFor('已连接，但服务器还没有项目。');
  expect(fingerprints).toEqual(['', 'SHA256:new']);
  expect(app.storage()['kero.trust:test@127.0.0.1:22']).toBe('SHA256:new');
});

test('connects through the host and acknowledges only the current terminal output', async () => {
  const savedHost = { ...emptyHost(), id: 'test-host', address: 'test@127.0.0.1' };
  let token = 0;
  const acknowledgements: number[] = [];
  const setup: string[] = [];
  const inputs: string[] = [];
  const sizes: string[] = [];
  const app = await open('./tests/app.tsx', { locale: 'zh-CN',
    platform: 'android',
    storage: { 'kero.hosts.v1': JSON.stringify([savedHost]) },
    host: { handlers: { kero: (data: unknown) => {
      const message = data as { method: string; params: { token: number; id: number; data?: string; cols?: number; rows?: number } };
      if (message.method === 'connect') return { epoch: 7, state: {
        projects: [{ id: 'project', name: '工作项目', dir: '/work' }],
        sessions: [{ id: 'session', name: '测试会话', project: 'project', panes: [{ id: 'pane', title: '测试终端', url: '' }] }]
      } };
      if (message.method === 'attach') { token = message.params.token; return { cols: 80, rows: 24 }; }
      if (['theme', 'resize', 'claim'].includes(message.method)) setup.push(message.method);
      if (message.method === 'resize') sizes.push(`${message.params.cols}x${message.params.rows}`);
      if (message.method === 'ack') acknowledgements.push(message.params.id);
      if (message.method === 'input') inputs.push(message.params.data || '');
      return null;
    } } }
  });
  await app.waitFor('test@127.0.0.1');
  await app.press('id:connect-test-host');
  await app.waitFor('测试终端');
  await app.press('id:pane-pane');
  await app.waitFor('id:remote-terminal');
  await app.waitUntil(() => setup.includes('claim'));
  // 首次布局的 resize 可能补发几次（快捷条占了高度，行数会变），只校验 claim 前
  // 先发了主题和尺寸。
  const claim = setup.indexOf('claim');
  expect(claim).toBeGreaterThan(0);
  expect(setup.slice(0, claim)).toContain('theme');
  expect(setup.slice(0, claim)).toContain('resize');
  // 桌面端把 pane 改宽后宿主会推 terminal-size；手机得把尺寸拿回来，
  // 否则远端按 98 列画出来的边框行会在这边折成两条，输入框就成了四条绿线。
  const sentSizes = sizes.length;
  await app.host.send('kero', { type: 'terminal-size', host: 'test-host', epoch: 7, token, cols: 98, rows: 46 });
  await app.waitUntil(() => sizes.length > sentSizes);
  expect(sizes[sizes.length - 1]).toBe(sizes[sentSizes - 1]);
  expect(terminalFrame('tide', true).length).toBe(76);
  const bytes = Buffer.from('远程中文输出\r\n');
  const event = { type: 'terminal-output', host: 'test-host', epoch: 7, token, id: 1, data: bytes.subarray(0, 2).toString('base64') };
  await app.host.send('kero', event);
  await app.host.send('kero', { ...event, id: 2, data: bytes.subarray(2).toString('base64') });
  await app.waitFor('远程中文输出');
  expect(acknowledgements).toEqual([1, 2]);
  await app.host.send('kero', { ...event, id: 3, data: '' });
  await app.host.send('kero', { ...event, token: token - 1, id: 4 });
  expect(acknowledgements).toEqual([1, 2, 3]);
  await app.host.send('kero', { ...event, id: 6, data: Buffer.from('\r\n合并输出一').toString('base64') });
  await app.host.send('kero', { ...event, id: 7, data: Buffer.from('合并输出二\r\n').toString('base64') });
  await app.waitFor('合并输出一合并输出二');
  expect(acknowledgements.slice(-2)).toEqual([6, 7]);
  // 点终端曾聚焦内置输入或草稿框，空输入时退格会误发给远端。
  await app.press('id:remote-terminal');
  await app.keyboard.press('backspace');
  expect(inputs).toEqual([]);
  await app.drag('id:terminal-surface', { y: 72 });
  expect(inputs.length).toBe(0);
  await app.host.send('kero', { ...event, id: 4, data: Buffer.from('\x1b[?1003;1006h').toString('base64') });
  await app.drag('id:terminal-surface', { y: 72 });
  expect(inputs.some(data => /\x1b\[<64;\d+;\d+M/.test(data))).toBe(true);
  await app.drag('id:terminal-surface', { y: -72 });
  expect(inputs.some(data => /\x1b\[<65;\d+;\d+M/.test(data))).toBe(true);
  await app.keyboard.press('backspace');
  expect(inputs).not.toContain('\x7f');
  await app.host.send('kero', { ...event, id: 5, data: Buffer.from('\x1b[?1003l').toString('base64') });
  const wheelInputs = inputs.length;
  await app.drag('id:terminal-surface', { y: 72 });
  expect(inputs.length).toBe(wheelInputs);
  await app.paste('id:terminal-draft', { text: 'echo 中文测试' });
  await app.press('发送');
  await app.waitUntil(() => inputs.length > 0);
  expect(inputs[inputs.length - 1]).toBe('echo 中文测试');
  expect(app.value('id:terminal-draft')).toBe('');
  await app.press('发送');
  expect(inputs[inputs.length - 1]).toBe('\r');
  // 发送后输入框重新挂载：先回到输入框（空输入即只聚焦）再退格，退格才发给远端。
  await app.type('id:terminal-draft', '');
  await app.keyboard.press('backspace');
  expect(inputs[inputs.length - 1]).toBe('\x7f');
  const sent = inputs.length;
  await app.type('id:terminal-draft', 'ab');
  await app.keyboard.press('backspace');
  expect(app.value('id:terminal-draft')).toBe('a');
  expect(inputs.length).toBe(sent);
  // 回车只换行，发送靠按钮。
  const beforeReturn = inputs.length;
  await app.submit('id:terminal-draft');
  expect(inputs.length).toBe(beforeReturn);
  expect(app.value('id:terminal-draft')).toBe('a\n');
});

test('a changed host key is blocked without replacing its saved fingerprint', async () => {
  const savedHost = { ...emptyHost(), id: 'test-host', address: 'test@127.0.0.1' };
  const app = await open('./tests/app.tsx', { locale: 'zh-CN',
    storage: { 'kero.hosts.v1': JSON.stringify([savedHost]), 'kero.trust:test@127.0.0.1:22': 'SHA256:original' },
    host: { handlers: { kero: { trust: 'SHA256:changed', changed: true } } }
  });
  await app.waitFor('test@127.0.0.1');
  await app.press('id:connect-test-host');
  await app.waitFor('服务器主机密钥已变化，连接已阻止。请先核实服务器。');
  expect(app.storage()['kero.trust:test@127.0.0.1:22']).toBe('SHA256:original');
  expect(app.dialogs().length).toBe(0);
});

test('retries dropped connections with backoff, restores the pane and draft, and cancels retries', async () => {
  const savedHost = { ...emptyHost(), id: 'test-host', address: 'test@127.0.0.1' };
  let connections = 0;
  const attached: string[] = [];
  const app = await open('./tests/app.tsx', { locale: 'zh-CN',
    platform: 'android', clock: {},
    storage: { 'kero.hosts.v1': JSON.stringify([savedHost]) },
    host: { handlers: { kero: (data: unknown) => {
      const request = data as { method: string; params: { pane: string } };
      if (request.method === 'connect') {
        connections++;
        if (connections === 2 || connections === 3) throw new Error('网络不可用');
        return { epoch: connections, state: { projects: [], sessions: [
          { id: 'session', name: '恢复终端', panes: [{ id: 'pane', title: '恢复终端' }] }
        ] } };
      }
      if (request.method === 'attach') attached.push(request.params.pane);
      return null;
    } } }
  });
  await app.press('id:connect-test-host');
  await app.waitFor('恢复终端');
  await app.press('id:pane-pane');
  await app.waitFor('id:terminal-draft');
  await app.paste('id:terminal-draft', { text: '未发送草稿' });
  await app.host.send('kero', { type: 'disconnected', host: 'test-host', epoch: 1 });
  await app.waitFor('连接中断，2 秒后重连');
  // 断线重试期间终端和草稿留在页面上，重连成功才换成新会话重画。
  expect(app.count('id:terminal-draft')).toBe(1);
  await app.clock!.runFor(1900);
  expect(connections).toBe(1);
  await app.clock!.runFor(200);
  await app.waitFor('连接中断，4 秒后重连');
  expect(connections).toBe(2);
  await app.clock!.runFor(4100);
  await app.waitFor('连接中断，8 秒后重连');
  expect(connections).toBe(3);
  await app.clock!.runFor(8100);
  await app.waitFor('id:terminal-draft');
  expect(connections).toBe(4);
  expect(attached).toEqual(['pane', 'pane']);
  expect(app.value('id:terminal-draft')).toBe('未发送草稿');
  await app.host.send('kero', { type: 'disconnected', host: 'test-host', epoch: 1 });
  await app.clock!.runFor(2500);
  expect(connections).toBe(4);
  await app.host.send('kero', { type: 'disconnected', host: 'test-host', epoch: 4 });
  await app.waitFor('连接中断，2 秒后重连');
  // 回列表取消这台主机的重连，之后不再自己连。
  await app.press('返回');
  await app.waitFor('取消 test@127.0.0.1');
  await app.press('取消 test@127.0.0.1');
  await app.clock!.runFor(60000);
  expect(connections).toBe(4);
});

test('reconnects immediately when the app returns to the foreground', async () => {
  const savedHost = { ...emptyHost(), id: 'test-host', address: 'test@127.0.0.1' };
  let connections = 0;
  const app = await open('./tests/app.tsx', { locale: 'zh-CN',
    platform: 'android', clock: {},
    storage: { 'kero.hosts.v1': JSON.stringify([savedHost]) },
    host: { handlers: { kero: (data: unknown) => {
      if ((data as { method: string }).method !== 'connect') return null;
      connections++;
      if (connections === 2) throw new Error('网络不可用');
      return { epoch: connections, state: { projects: [], sessions: [] } };
    } } }
  });
  await app.press('id:connect-test-host');
  await app.waitFor('已连接，但服务器还没有项目。');
  await app.host.send('kero', { type: 'disconnected', host: 'test-host', epoch: 1 });
  await app.waitFor('连接中断，2 秒后重连');
  // 后台期间不重试，退避也不增长。
  await app.setLifecycle('background');
  await app.clock!.runFor(60000);
  expect(connections).toBe(1);
  // 锁屏解锁走 background → inactive → active，回到前台立刻连一次；
  // 失败后从 2 秒重新退避。
  await app.setLifecycle('inactive');
  await app.setLifecycle('active');
  await app.waitUntil(() => connections === 2);
  await app.waitFor('连接中断，2 秒后重连');
  await app.clock!.runFor(2100);
  await app.waitUntil(() => connections === 3);
  await app.waitFor('已连接，但服务器还没有项目。');
});

test('opens a session of any connected host from the merged list', async () => {
  const saved = [{ ...emptyHost(), id: 'first', address: 'me@first' }, { ...emptyHost(), id: 'second', address: 'me@second' }];
  const connected: string[] = [];
  const attached: string[] = [];
  const app = await open('./tests/app.tsx', { locale: 'zh-CN',
    platform: 'android',
    storage: { 'kero.hosts.v1': JSON.stringify(saved) },
    host: { handlers: { kero: (data: unknown) => {
      const request = data as { method: string; params: { host: string; pane: string } };
      if (request.method === 'attach') { attached.push(request.params.pane); return null; }
      if (request.method !== 'connect') return null;
      connected.push(request.params.host);
      const second = request.params.host === 'second';
      return { epoch: connected.length, state: {
        projects: [{ id: 'project', name: second ? '另一个项目' : '工作项目', dir: '/work' }],
        sessions: [{ id: 'session', name: '会话', project: 'project',
          panes: [{ id: 'one', title: '终端一' }, { id: 'two', title: '终端二' }] }]
      } };
    } } }
  });
  await app.press('id:connect-first');
  await app.waitFor('终端一');
  await app.press('id:pane-one');
  await app.waitFor('id:terminal-draft');
  await app.press('切换终端');
  await app.waitFor('终端二');
  await app.press('终端二');
  await app.waitUntil(() => attached.includes('two'));
  // 回列表连上第二台：两台主机的项目出现在同一张列表里。
  await app.press('返回');
  await app.press('id:connect-second');
  await app.waitUntil(() => connected.length === 2);
  expect(connected).toEqual(['first', 'second']);
  await app.waitFor('另一个项目');
  // 折叠第一台只收起它自己的项目。
  await app.press('折叠 me@first');
  await app.waitUntil(() => !app.texts().includes('工作项目'));
  expect(app.texts().includes('另一个项目')).toBe(true);
});

test('filters the merged list from the floating search', async () => {
  const saved = [{ ...emptyHost(), id: 'first', address: 'me@first' }];
  const app = await open('./tests/app.tsx', { locale: 'zh-CN',
    platform: 'android',
    storage: { 'kero.hosts.v1': JSON.stringify(saved) },
    host: { handlers: { kero: (data: unknown) => {
      if ((data as { method: string }).method !== 'connect') return null;
      return { epoch: 1, state: {
        projects: [{ id: 'work', name: '工作项目', dir: '/work' }, { id: 'home', name: '个人项目', dir: '/home' }],
        sessions: []
      } };
    } } }
  });
  await app.press('id:connect-first');
  await app.waitFor('个人项目');
  await app.press('id:open-search');
  await app.type('id:project-search', '工作');
  await app.waitUntil(() => !app.texts().includes('个人项目'));
  expect(app.texts().includes('工作项目')).toBe(true);
  // 关闭搜索会清掉筛选，列表回到完整状态。
  await app.press('关闭搜索');
  await app.waitUntil(() => app.texts().includes('个人项目'));
});

test('a failed first connection does not retry automatically', async () => {
  const savedHost = { ...emptyHost(), id: 'test-host', address: 'test@127.0.0.1' };
  let connections = 0;
  const app = await open('./tests/app.tsx', { locale: 'zh-CN',
    clock: {}, storage: { 'kero.hosts.v1': JSON.stringify([savedHost]) },
    host: { handlers: { kero: (data: unknown) => {
      if ((data as { method: string }).method !== 'connect') return null;
      connections++;
      throw new Error('首次连接失败');
    } } }
  });
  await app.press('id:connect-test-host');
  await app.waitFor('连接失败');
  await app.clock!.runFor(60000);
  expect(connections).toBe(1);
});

test('host key changes stop reconnection without replacing the trusted key', async () => {
  const savedHost = { ...emptyHost(), id: 'test-host', address: 'test@127.0.0.1' };
  let connections = 0;
  const app = await open('./tests/app.tsx', { locale: 'zh-CN',
    clock: {}, storage: { 'kero.hosts.v1': JSON.stringify([savedHost]), 'kero.trust:test@127.0.0.1:22': 'SHA256:original' },
    host: { handlers: { kero: (data: unknown) => {
      if ((data as { method: string }).method !== 'connect') return null;
      connections++;
      return connections === 1 ? { epoch: 1, state: { projects: [], sessions: [] } }
        : { trust: 'SHA256:changed', changed: true };
    } } }
  });
  await app.press('id:connect-test-host');
  await app.waitFor('已连接，但服务器还没有项目。');
  await app.host.send('kero', { type: 'disconnected', host: 'test-host', epoch: 1 });
  await app.waitFor('连接中断，2 秒后重连');
  await app.clock!.runFor(2100);
  await app.waitFor('服务器主机密钥已变化，连接已阻止。请先核实服务器。');
  await app.clock!.runFor(60000);
  expect(connections).toBe(2);
  expect(app.storage()['kero.trust:test@127.0.0.1:22']).toBe('SHA256:original');
});

test('cancelling an in-flight connection ignores its late success', async () => {
  const savedHost = { ...emptyHost(), id: 'test-host', address: 'test@127.0.0.1' };
  let finish: ((value: unknown) => void) | undefined;
  const app = await open('./tests/app.tsx', { locale: 'zh-CN',
    clock: {}, storage: { 'kero.hosts.v1': JSON.stringify([savedHost]) },
    host: { handlers: { kero: (data: unknown) => (data as { method: string }).method === 'connect'
      ? new Promise(resolve => { finish = resolve; }) : null } }
  });
  const connecting = app.press('id:connect-test-host');
  await app.waitUntil(() => !!finish);
  await app.press('取消 test@127.0.0.1');
  finish!({ epoch: 1, state: { projects: [], sessions: [] } });
  await connecting;
  await app.clock!.runFor(60000);
  expect(app.enabled('id:connect-test-host')).toBe(true);
}, 5000);

test('private key import keeps multiline input intact and clears it after saving', async () => {
  let imported = '';
  const app = await open('./tests/app.tsx', { locale: 'zh-CN', host: { handlers: { kero: (data: unknown) => {
    const request = data as { method: string; params: { operation: string; privateKey?: string } };
    if (request.params.operation === 'import') {
      imported = request.params.privateKey || '';
      return { publicKey: 'test-public-key', fingerprint: 'test-fingerprint' };
    }
    return { publicKey: '', fingerprint: '' };
  } } } });
  await app.press('打开设置');
  await app.press('id:drawer-ssh');
  const fixture = 'first\nsecond+third=\nlast';
  await app.paste('id:private-key', { text: fixture });
  await app.press('导入并保存');
  await app.waitFor('test-fingerprint');
  expect(imported).toBe(fixture);
  await app.press('管理密钥');
  expect(app.value('id:private-key')).toBe('');
  // 收起管理区会卸载输入框，重新展开时不能提交看不见的旧私钥。
  await app.paste('id:private-key', { text: fixture });
  await app.press('管理密钥');
  await app.press('管理密钥');
  expect(app.enabled('导入并保存')).toBe(false);
  expect(JSON.stringify(app.storage()).includes(fixture)).toBe(false);
});

test('follows the device language, remembers an override and can follow the device again', async () => {
  const app = await open('./tests/app.tsx', { platform: 'android', locale: 'en-US' });
  await app.press('Open settings');
  await app.press('id:drawer-language');
  await app.press('中文');
  await app.back();
  await app.press('打开设置');
  const next = await open('./tests/app.tsx', { platform: 'android', locale: 'en-GB', storage: app.storage() });
  await next.waitFor('打开设置');
  await next.press('打开设置');
  await next.press('id:drawer-language');
  await next.press('跟随系统');
  await next.back();
  await next.press('Open settings');
  const chinese = await open('./tests/app.tsx', { locale: 'zh-Hans-CN', storage: next.storage() });
  await chinese.press('打开设置');
  await chinese.press('id:drawer-language');
  await chinese.press('English');
  await chinese.back();
  await chinese.press('Open settings');
  await chinese.press('Add host');
  await chinese.press('id:save-host');
  await chinese.waitFor('Enter an address in the form user@host.');
});

test('changes the theme and appearance and keeps them across launches', async () => {
  const app = await open('./tests/app.tsx', { locale: 'zh-CN', platform: 'android' });
  await app.waitFor('还没有主机');
  await app.press('打开设置');
  await app.press('外观');
  await app.press('花瓣');
  await app.press('深色');
  await app.waitUntil(() => app.storage()['kero.appearance.v1'] === 'petal' && app.storage()['kero.appearance.mode.v1'] === 'dark');
  const relaunched = await open('./tests/app.tsx', { locale: 'zh-CN', platform: 'android', storage: app.storage() });
  await relaunched.press('打开设置');
  await relaunched.press('外观');
  await relaunched.press('潮汐');
  await relaunched.press('浅色');
  await relaunched.waitUntil(() => relaunched.storage()['kero.appearance.v1'] === 'tide' && relaunched.storage()['kero.appearance.mode.v1'] === 'light');
});

function connected(overrides: Record<string, unknown> = {}) {
  return { epoch: 1, state: {
    projects: [{ id: 'home', name: 'Home', dir: '~/code/kero' }],
    sessions: [{ id: 'session', name: 'PowerShell', project: 'home', panes: [{ id: 'pane', title: 'PowerShell', dir: '~/code/kero' }] }],
  }, ...overrides };
}

test('sends quick bar keys and a modifier combination without touching the draft', async () => {
  const saved = [{ ...emptyHost(), id: 'first', address: 'me@first' }];
  const inputs: string[] = [];
  const app = await open('./tests/app.tsx', { locale: 'zh-CN',
    platform: 'android',
    storage: { 'kero.hosts.v1': JSON.stringify(saved) },
    host: { handlers: { kero: (data: unknown) => {
      const request = data as { method: string; params: { data?: string } };
      if (request.method === 'connect') return connected();
      if (request.method === 'input') inputs.push(request.params.data || '');
      return null;
    } } }
  });
  await app.press('id:connect-first');
  await app.waitFor('PowerShell');
  await app.press('id:pane-pane');
  await app.waitFor('id:terminal-draft');
  await app.paste('id:terminal-draft', { text: 'abc' });
  await app.press('id:bar-^C');
  await app.waitUntil(() => inputs.includes('\x03'));
  // 快捷条只发按键，草稿还留在输入框里。
  expect(app.value('id:terminal-draft')).toBe('abc');
  await app.press('快捷键');
  await app.press('id:mod-Ctrl');
  await app.press('id:key-K');
  await app.waitUntil(() => inputs.includes('\x0b'));
  // 组合发出后修饰键自动松开。
  await app.press('id:key-J');
  await app.waitUntil(() => inputs.includes('j'));
});

test('adds a key to the quick bar in edit mode and drops it from the chip', async () => {
  const saved = [{ ...emptyHost(), id: 'first', address: 'me@first' }];
  const app = await open('./tests/app.tsx', { locale: 'zh-CN',
    platform: 'android',
    storage: { 'kero.hosts.v1': JSON.stringify(saved) },
    host: { handlers: { kero: (data: unknown) => (data as { method: string }).method === 'connect' ? connected() : null } }
  });
  await app.press('id:connect-first');
  await app.waitFor('PowerShell');
  await app.press('id:pane-pane');
  await app.waitFor('id:terminal-draft');
  await app.press('快捷键');
  await app.press('id:toggle-editing');
  await app.press('id:key-A');
  await app.waitUntil(() => app.count('id:bar-A') === 1);
  const layout = JSON.parse(app.storage()['kero.terminal.keys.v1']);
  expect(layout.bar).toContain('A');
  // 编辑态点快捷条上的键就把它移出去。
  await app.press('id:bar-A');
  await app.waitUntil(() => app.count('id:bar-A') === 0);
});

test('releases the modifier after one combination', async () => {
  const saved = [{ ...emptyHost(), id: 'first', address: 'me@first' }];
  const inputs: string[] = [];
  const app = await open('./tests/app.tsx', { locale: 'zh-CN',
    platform: 'android',
    storage: { 'kero.hosts.v1': JSON.stringify(saved) },
    host: { handlers: { kero: (data: unknown) => {
      const request = data as { method: string; params: { data?: string } };
      if (request.method === 'connect') return connected();
      if (request.method === 'input') inputs.push(request.params.data || '');
      return null;
    } } }
  });
  await app.press('id:connect-first');
  await app.waitFor('PowerShell');
  await app.press('id:pane-pane');
  await app.waitFor('id:terminal-draft');
  await app.press('快捷键');
  await app.press('id:mod-Ctrl');
  await app.press('id:key-K');
  await app.waitUntil(() => inputs.includes('\x0b'));
  // 组合只生效一次，之后按键回到单键。
  await app.press('id:key-M');
  await app.waitUntil(() => inputs.includes('m'));
  expect(inputs).not.toContain('\r');
});

test('adds a modifier combination to the quick bar in edit mode', async () => {
  const saved = [{ ...emptyHost(), id: 'first', address: 'me@first' }];
  const inputs: string[] = [];
  const app = await open('./tests/app.tsx', { locale: 'zh-CN',
    platform: 'android',
    storage: { 'kero.hosts.v1': JSON.stringify(saved) },
    host: { handlers: { kero: (data: unknown) => {
      const request = data as { method: string; params: { data?: string } };
      if (request.method === 'connect') return connected();
      if (request.method === 'input') inputs.push(request.params.data || '');
      return null;
    } } }
  });
  await app.press('id:connect-first');
  await app.waitFor('PowerShell');
  await app.press('id:pane-pane');
  await app.waitFor('id:terminal-draft');
  await app.press('快捷键');
  await app.press('id:toggle-editing');
  await app.press('id:mod-Ctrl');
  await app.press('id:key-C');
  // 编辑态点修饰键再点键 = 把这组按键加进快捷栏，不发出去。
  await app.waitUntil(() => app.count('id:bar-Ctrl+C') === 1);
  expect(inputs).toEqual([]);
  await app.press('id:toggle-editing');
  await app.press('id:bar-Ctrl+C');
  await app.waitUntil(() => inputs.includes('\x03'));
});

test('reorders modifiers from the grip in edit mode', async () => {
  const saved = [{ ...emptyHost(), id: 'first', address: 'me@first' }];
  const app = await open('./tests/app.tsx', { locale: 'zh-CN',
    platform: 'android',
    storage: { 'kero.hosts.v1': JSON.stringify(saved) },
    host: { handlers: { kero: (data: unknown) => (data as { method: string }).method === 'connect' ? connected() : null } }
  });
  await app.press('id:connect-first');
  await app.waitFor('PowerShell');
  await app.press('id:pane-pane');
  await app.waitFor('id:terminal-draft');
  await app.press('快捷键');
  await app.press('id:toggle-editing');
  // 默认顺序是 Ctrl、Alt…：把 Alt 的拖拽柄拖到 Ctrl 前面。
  await app.drag('id:grip-Alt', { x: -110 }, { hold: 400 });
  await app.waitUntil(() => JSON.parse(app.storage()['kero.terminal.keys.v1']).mods[0] === 'Alt');
});

test('reorders hosts from the grip and keeps the new order', async () => {
  const saved = [{ ...emptyHost(), id: 'first', address: 'me@first' }, { ...emptyHost(), id: 'second', address: 'me@second' }];
  const app = await open('./tests/app.tsx', { locale: 'zh-CN',
    platform: 'android',
    storage: { 'kero.hosts.v1': JSON.stringify(saved) },
    host: { handlers: { kero: (data: unknown) => (data as { method: string }).method === 'connect' ? connected() : null } }
  });
  await app.press('id:connect-first');
  await app.waitFor('PowerShell');
  await app.longPress('id:host-first');
  await app.press('排序');
  await app.drag('id:sort-first', { y: 60 });
  await app.waitUntil(() => JSON.parse(app.storage()['kero.hosts.v1'])[0].id === 'second');
  expect(app.texts().indexOf('me@second')).toBeLessThan(app.texts().indexOf('me@first'));
});

test('creates a session from a command and its own argument rows', async () => {
  const saved = [{ ...emptyHost(), id: 'first', address: 'me@first' }];
  const created: { command?: string[]; dir?: string; name?: string }[] = [];
  const app = await open('./tests/app.tsx', { locale: 'zh-CN',
    platform: 'android',
    storage: { 'kero.hosts.v1': JSON.stringify(saved) },
    host: { handlers: { kero: (data: unknown) => {
      const request = data as { method: string; params: { method?: string; name?: string; dir?: string; command?: string[] } };
      if (request.method === 'connect') return connected();
      if (request.method === 'rpc' && request.params.method === 'create') {
        created.push((request.params as { params: unknown }).params as never);
        return { id: 'new', panes: [{ id: 'new' }] };
      }
      return null;
    } } }
  });
  await app.press('id:connect-first');
  await app.waitFor('PowerShell');
  await app.press('在Home新建终端');
  await app.type('id:session-name', 'vitest');
  await app.type('id:session-command', 'pnpm');
  await app.type('id:session-arg-0', 'test');
  await app.press('添加参数');
  await app.type('id:session-arg-1', '--watch');
  await app.press('创建并打开');
  await app.waitUntil(() => created.length === 1);
  expect(created[0]).toMatchObject({ name: 'vitest', dir: '~/code/kero', command: ['pnpm', 'test', '--watch'] });
});

test('creates a project through the connected host', async () => {
  const saved = [{ ...emptyHost(), id: 'first', address: 'me@first' }];
  const created: unknown[] = [];
  const app = await open('./tests/app.tsx', { locale: 'zh-CN',
    platform: 'android',
    storage: { 'kero.hosts.v1': JSON.stringify(saved) },
    host: { handlers: { kero: (data: unknown) => {
      const request = data as { method: string; params: { method?: string; params?: unknown } };
      if (request.method === 'connect') return connected();
      if (request.method === 'rpc' && request.params.method === 'project.create') { created.push(request.params.params); return null; }
      return null;
    } } }
  });
  await app.press('id:connect-first');
  await app.waitFor('PowerShell');
  await app.longPress('id:host-first');
  await app.press('新建项目');
  await app.type('id:project-name', 'newproj');
  await app.type('id:project-dir', '~/code/new');
  await app.press('创建项目');
  await app.waitUntil(() => created.length === 1);
  expect(created[0]).toEqual({ name: 'newproj', dir: '~/code/new' });
});
