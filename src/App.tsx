import { cleanup, colorScheme, effect, lifecycle, mount, signal, Storage, Text, View, untracked, type JSX } from 'nsh';
import { AlertDialog, Button, createNavStack, NavPage, NavStack } from 'nsh/base';
import { BackHandler } from 'nsh/mobile';
import { call, onEvent, type RemoteState } from './connection';
import { emptyHost, parseHosts, validateHost, type Host } from './host';
import { hostLabel, projectDir as lookupProjectDir, projectName as lookupProjectName,
  terminalEntries, trustKey, type Entry } from './model';
import { AppearancePage, HomePage, HostPage, LanguagePage, NewProjectPage, NewSessionPage, SettingsDrawer, SshPage, TerminalPanel,
  type Connection, type Ctx, type Route } from './pages';
import { applyAppearanceMode, appearanceMode, applyPalette, isAppearanceMode, isPalette, palette, washBackground } from './themes';
import { RemoteTerminal } from './remote-terminal';
import { Action, StatusIcon } from './ui';
import { applyLanguage, errorText, tr } from './language';

const storageKey = 'kero.hosts.v1';
const appearanceKey = 'kero.appearance.v1';
const modeKey = 'kero.appearance.mode.v1';
// 复用同一个路由值：重新设置路由时栈按值保留这个页面及其状态。
const HOME: Route = { name: 'hosts' };

function App() {
  // The first render already uses the selected theme; Storage only restores
  // the choice after launch.
  applyAppearanceMode(appearanceMode());
  applyPalette(palette());
  const nav = createNavStack<Route>([HOME]);
  const wash = () => washBackground(palette(), colorScheme() === 'dark');
  const hosts = signal<Host[]>([]);
  const draft = signal(emptyHost());
  // 每台主机的连接常驻：会话状态、连接状态和终端重挂键都按主机保存，
  // 切换主机只切换视图，不重建 SSH 连接。
  const remotes = signal<Record<string, RemoteState>>({});
  const current = signal('');
  const connections = signal<Record<string, Connection>>({});
  const statuses = signal<Record<string, () => string>>({});
  const epochs = signal<Record<string, number>>({});
  // 终端页的重挂键：只在真正连上（含重连成功）时变化，断线重试期间保持不变，
  // 这样已渲染的内容留在屏幕上，重连回来再换成新会话重画。
  const terminalEpochs = signal<Record<string, number>>({});
  const project = signal('');
  const pinning = new Map<string, Promise<string>>();
  const loading = signal(true);
  const storageError = signal(false);
  const hasKey = signal(false);
  void call<{ publicKey?: string }>('identity', { operation: 'get' })
    .then(result => hasKey.set(!!result?.publicKey)).catch(() => hasKey.set(false));
  const notice = signal('');
  const busy = signal(false);
  const attempt = signal(0);
  const terminalDraft = signal('');
  const settings = signal(false);
  const panePanel = signal(false);
  const emptyState: RemoteState = { projects: [], sessions: [] };
  // 连接尝试的编号按主机分开：只认最后一次尝试的结果。
  const generations = new Map<string, number>();
  // 断线等待重连的主机。切到后台时停掉计时、保留这张表，回前台立刻重连。
  const pending = new Map<string, Host>();
  const retryTimers = new Map<string, number>();
  const retryDelays = new Map<string, number>();

  const remoteOf = (id: string) => remotes()[id] || emptyState;
  const connOf = (id: string) => connections()[id] || 'idle';
  const statusOf = (id: string) => statuses()[id]?.() || tr('未连接', 'Disconnected');
  const epochOf = (id: string) => epochs()[id] || 0;
  const terminalEpoch = (id: string) => terminalEpochs()[id] || 0;
  const remote = () => remoteOf(current());
  function setConn(id: string, value: Connection) { connections.update(map => ({ ...map, [id]: value })); }
  function setStatus(id: string, value: () => string) { statuses.update(map => ({ ...map, [id]: value })); }
  function setEpoch(id: string, value: number) { epochs.update(map => ({ ...map, [id]: value })); }
  function setSessionEpoch(id: string, value: number) { terminalEpochs.update(map => ({ ...map, [id]: value })); }
  function setRemote(id: string, value: RemoteState) { remotes.update(map => ({ ...map, [id]: value })); }
  function cancelTimer(id: string) {
    const timer = retryTimers.get(id);
    if (timer) clearTimeout(timer);
    retryTimers.delete(id);
  }
  /** 取消计时并忘掉待重连的主机：手动断开或重连成功时用。 */
  function forget(id: string) { cancelTimer(id); pending.delete(id); retryDelays.delete(id); }
  function cancelTimers() { for (const id of [...retryTimers.keys()]) cancelTimer(id); }
  cleanup(() => { for (const id of [...generations.keys()]) generations.set(id, (generations.get(id) || 0) + 1); cancelTimers(); void call('disconnect').catch(() => {}); });

  const route = () => nav.routes()[nav.routes().length - 1];
  const paneId = () => { const top = route(); return top.name === 'terminal' ? top.pane : ''; };
  const paneHost = () => { const top = route(); return top.name === 'terminal' ? top.host : ''; };

  function retry(target: Host) {
    const id = target.id;
    cancelTimer(id);
    pending.set(id, target);
    const delay = retryDelays.get(id) || 2000;
    setConn(id, 'connecting');
    // 后台不发重试：回到前台会立刻连一次，退避只在前后台持续失败时才拉长。
    if (lifecycle() === 'background') {
      setStatus(id, () => tr('连接中断，回到前台后重连', 'Disconnected. Reconnecting when you return.'));
      return;
    }
    setStatus(id, () => tr(`连接中断，${delay / 1000} 秒后重连`, `Disconnected. Retrying in ${delay / 1000}s.`));
    retryDelays.set(id, Math.min(delay * 2, 30000));
    retryTimers.set(id, setTimeout(() => { retryTimers.delete(id); void connectTo(target, true); }, delay));
  }

  // 回到前台：不等退避，立刻重连所有断线的主机。锁屏解锁会走
  // background → inactive → active，暂停后的 inactive 也算前台。
  let lastLifecycle = lifecycle();
  effect(() => {
    const state = lifecycle();
    if (state === lastLifecycle) return;
    lastLifecycle = state;
    if (state === 'background') { cancelTimers(); return; }
    if (state !== 'active') return;
    const targets = [...pending.values()];
    for (const target of targets) retryDelays.delete(target.id);
    untracked(() => { for (const target of targets) void connectTo(target, true); });
  });

  const hostNameOf = (id: string) => {
    const item = hosts().find(host => host.id === id);
    return item ? hostLabel(item) : tr('未连接', 'Disconnected');
  };
  const hostName = () => hostNameOf(current());
  const entriesOf = (id: string) => terminalEntries(remoteOf(id).sessions || []);
  const panesOf = (host: string, pane: string) => {
    const list = entriesOf(host);
    const group = list.find(entry => entry.pane.id === pane)?.session.project || '';
    return list.filter(entry => (entry.session.project || '') === group);
  };
  const entryProjectOf = (id: string, entry?: Entry) => lookupProjectName(remoteOf(id).projects || [], entry?.session.project || '');
  const projectName = () => lookupProjectName(remote().projects || [], project());
  const projectDirectory = () => lookupProjectDir(remote().projects || [], project());
  const titleFor = (target: Route) => {
    switch (target.name) {
      case 'hosts': return tr('主机', 'Hosts');
      case 'host': return draft().id ? tr('编辑主机', 'Edit host') : tr('添加主机', 'Add host');
      case 'new': return tr('新建终端', 'New terminal');
      case 'project': return tr('新建项目', 'New project');
      case 'ssh': return tr('SSH 密钥', 'SSH key');
      case 'appearance': return tr('外观', 'Appearance');
      case 'language': return tr('语言', 'Language');
      default: return entriesOf(target.host).find(entry => entry.pane.id === target.pane)?.title || tr('终端', 'Terminal');
    }
  };
  /** 标题下的一行：终端是主机和项目，新建终端是项目位置，其余页面不写。 */
  const contextFor = (target: Route) => {
    if (target.name === 'terminal') {
      if (connOf(target.host) !== 'online') return statusOf(target.host);
      const entry = entriesOf(target.host).find(item => item.pane.id === target.pane);
      return hostNameOf(target.host) + ' / ' + entryProjectOf(target.host, entry);
    }
    if (target.name === 'new') return hostName() + ' / ' + projectName();
    return '';
  };

  onEvent(event => {
    const host = event.host || '';
    if (!host || event.epoch !== epochOf(host)) return;
    if (event.type === 'state' && event.state) setRemote(host, event.state);
    if (event.type === 'disconnected') {
      setConn(host, 'connecting');
      setEpoch(host, 0);
      const target = pending.get(host) || hosts().find(item => item.id === host);
      if (target) retry(target);
    }
  });

  BackHandler.on('press', () => {
    if (panePanel()) { panePanel.set(false); return true; }
    return false;
  });

  function accept(target: Host, result: { epoch?: number; state?: RemoteState }, reconnecting: boolean) {
    const id = target.id;
    if (!result.epoch || !result.state) throw new Error(tr('服务器未返回会话状态', 'The host did not return session data.'));
    setEpoch(id, result.epoch);
    setSessionEpoch(id, result.epoch);
    setRemote(id, result.state);
    setStatus(id, () => tr('已连接', 'Connected'));
    setConn(id, 'online');
    forget(id);
    if (current() === id) notice.set('');
    if (reconnecting) {
      const top = route();
      if (current() === id && top.name === 'terminal' && top.host === id
        && !terminalEntries(result.state.sessions || []).some(entry => entry.pane.id === top.pane)) {
        nav.pop();
        notice.set(tr('原终端已结束', 'The terminal session ended.'));
      }
    } else {
      nav.setRoutes([HOME]);
    }
  }

  async function connectTo(target: Host, reconnecting = false) {
    const id = target.id;
    cancelTimer(id);
    pending.delete(id);
    if (!reconnecting) retryDelays.delete(id);
    const generation = (generations.get(id) || 0) + 1;
    generations.set(id, generation);
    if (!reconnecting) {
      settings.set(false);
      panePanel.set(false);
      current.set(id);
      setEpoch(id, 0);
      setSessionEpoch(id, 0);
      terminalDraft.set('');
      setRemote(id, emptyState);
    }
    setConn(id, 'connecting');
    setStatus(id, () => reconnecting ? tr('正在重连…', 'Reconnecting…') : tr('正在连接…', 'Connecting…'));
    if (current() === id) notice.set('');
    try {
      const at = target.address.lastIndexOf('@');
      const key = trustKey(target);
      const fingerprint = await Storage.getItem(key) || '';
      if (generation !== (generations.get(id) || 0)) return;
      const params = { id, host: target.address.slice(at + 1).replace(/^\[|\]$/g, ''), user: target.address.slice(0, at),
        port: target.port, binary: target.binary,
        fingerprint };
      const dial = () => call<{ epoch?: number; state?: RemoteState; trust?: string; changed?: boolean }>('connect', params);
      let result = await dial();
      if (generation !== (generations.get(id) || 0)) return;
      if (result.trust && !result.changed && !fingerprint) {
        // 同一地址的多条主机记录可能同时首次连接，只允许写入第一枚指纹。
        let pin = pinning.get(key);
        if (!pin) {
          const offered = result.trust;
          pin = Storage.getItem(key).then(async saved => {
            if (saved) return saved;
            await Storage.setItem(key, offered);
            return offered;
          }).finally(() => pinning.delete(key));
          pinning.set(key, pin);
        }
        params.fingerprint = await pin;
        if (generation !== (generations.get(id) || 0)) return;
        if (params.fingerprint === result.trust) result = await dial();
        if (generation !== (generations.get(id) || 0)) return;
      }
      if (result.trust || result.changed) {
        setConn(id, 'error');
        setStatus(id, () => tr('连接失败', 'Connection failed'));
        if (current() === id) notice.set(tr('服务器主机密钥已变化，连接已阻止。请先核实服务器。', 'The host key has changed. Connection blocked. Verify the host before reconnecting.'));
        return;
      }
      accept(target, result, reconnecting);
    } catch (failure) {
      if (generation !== (generations.get(id) || 0)) return;
      if (reconnecting) {
        if (current() === id) notice.set(String(failure));
        retry(target);
        return;
      }
      setConn(id, 'error');
      setStatus(id, () => tr('连接失败', 'Connection failed'));
      if (current() === id) notice.set(String(failure));
    }
  }

  async function disconnect(target?: Host) {
    const id = target ? target.id : current();
    if (!id) return;
    generations.set(id, (generations.get(id) || 0) + 1);
    forget(id);
    setConn(id, 'idle');
    setStatus(id, () => tr('未连接', 'Disconnected'));
    setEpoch(id, 0);
    setSessionEpoch(id, 0);
    setRemote(id, emptyState);
    try { await call('disconnect', { host: id }); } catch { /* the connection is gone already */ }
  }

  async function load() {
    loading.set(true);
    try {
      const list = parseHosts(await Storage.getItem(storageKey));
      hosts.set(list);
      storageError.set(false);
      notice.set('');
      loading.set(false);
      for (const item of list.filter(host => host.auto)) void connectTo(item);
    } catch (failure) {
      storageError.set(true);
      notice.set(String(failure));
      loading.set(false);
    }
  }
  async function restorePalette() {
    try {
      const saved = await Storage.getItem(appearanceKey);
      if (isPalette(saved)) applyPalette(saved);
      const savedMode = await Storage.getItem(modeKey);
      if (isAppearanceMode(savedMode)) applyAppearanceMode(savedMode);
    } catch { /* the default theme stays */ }
  }
  void Storage.getItem('kero.language').then(saved => {
    if (saved === 'zh' || saved === 'en') applyLanguage(saved);
  }).catch(() => {}).then(load);
  void restorePalette();

  function edit(target = emptyHost()) {
    draft.set({ ...target });
    notice.set('');
    nav.push({ name: 'host' });
  }
  function update<K extends keyof Host>(key: K, value: Host[K]) {
    draft.update(host => ({ ...host, [key]: value }));
  }
  // 从列表里删主机不跳页；表单里的保存和删除都回到上一页。
  async function persist(next: Host[], back = true) {
    if (busy() || loading() || storageError()) return;
    busy.set(true);
    try {
      await Storage.setItem(storageKey, JSON.stringify(next));
      hosts.set(next);
      notice.set('');
      if (back) nav.pop();
    } catch (failure) { notice.set(tr('保存失败：', 'Could not save: ') + String(failure)); }
    finally { busy.set(false); }
  }
  function save() {
    const host = { ...draft(), address: draft().address.trim(), alias: draft().alias.trim(), binary: draft().binary.trim() };
    const error = validateHost(host);
    if (error) { notice.set(error); return; }
    host.id ||= crypto.randomUUID();
    void persist([...hosts().filter(item => item.id !== host.id), host]);
  }
  async function remove(target?: Host) {
    const host = target || draft();
    const { action } = await AlertDialog.show({ title: tr('删除主机', 'Delete host'),
      description: tr(`删除“${hostLabel(host)}”？只从本机移除配置，服务器不受影响。`, `Remove “${hostLabel(host)}” from this device? The server will be unaffected.`),
      actions: [{ id: 'cancel', label: tr('取消', 'Cancel'), role: 'cancel' }, { id: 'delete', label: tr('删除', 'Delete'), role: 'destructive' }] });
    if (action !== 'delete') return;
    await disconnect(host);
    if (current() === host.id) current.set('');
    await persist(hosts().filter(item => item.id !== host.id), !target);
  }

  async function refresh() {
    for (const host of hosts()) {
      if (connOf(host.id) !== 'online') continue;
      try { setRemote(host.id, await call<RemoteState>('rpc', { host: host.id, method: 'state' })); }
      catch (failure) { notice.set(String(failure)); }
    }
  }

  /** 拖拽排序：把主机挪 delta 位，顺序就是列表和存储里的顺序。 */
  function moveHost(id: string, delta: number) {
    const list = hosts();
    const from = list.findIndex(item => item.id === id);
    const to = Math.max(0, Math.min(list.length - 1, from + delta));
    if (from < 0 || to === from) return;
    const next = [...list];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    hosts.set(next);
    void Storage.setItem(storageKey, JSON.stringify(next)).catch(failure => notice.set(String(failure)));
  }

  function openEntry(item: Host, entry: Entry) {
    settings.set(false);
    panePanel.set(false);
    notice.set('');
    current.set(item.id);
    const top = route();
    if (top.name === 'terminal' && top.host === item.id && top.pane === entry.pane.id) return;
    terminalDraft.set('');
    const target: Route = { name: 'terminal', host: item.id, pane: entry.pane.id };
    if (top.name === 'terminal') nav.replace(target);
    else nav.push(target);
  }

  async function createSession(name: string, directory: string, command: string[]) {
    if (busy()) return;
    busy.set(true);
    try {
      const host = current();
      const created = await call<{ id: string; panes?: { id: string }[] }>('rpc',
        { host, method: 'create', params: { name, dir: directory, command: command.length ? command : undefined, cols: 80, rows: 24 } });
      terminalDraft.set('');
      notice.set('');
      nav.push({ name: 'terminal', host, pane: created.panes?.[0]?.id || created.id });
      void refresh();
    } catch (failure) { notice.set(String(failure)); }
    finally { busy.set(false); }
  }

  async function createProject(name: string, directory: string) {
    if (busy()) return;
    const host = current();
    if (!host) { notice.set(tr('先连接一台主机', 'Connect to a host first.')); return; }
    busy.set(true);
    try {
      await call('rpc', { host, method: 'project.create', params: { name, dir: directory } });
      notice.set('');
      nav.pop();
      await refresh();
    } catch (failure) { notice.set(String(failure)); }
    finally { busy.set(false); }
  }

  async function closeEntry(target: Host, entry: Entry) {
    const { action } = await AlertDialog.show({ title: tr('删除终端', 'Delete terminal'),
      description: tr(`将结束“${entry.title}”所在会话中的所有终端任务。项目文件与工作树会保留。`,
        `All terminal tasks in the session containing “${entry.title}” will end. Project files and worktrees will be kept.`),
      actions: [{ id: 'cancel', label: tr('取消', 'Cancel'), role: 'cancel' }, { id: 'delete', label: tr('删除', 'Delete'), role: 'destructive' }] });
    if (action !== 'delete') return;
    try {
      const host = target.id;
      await call('rpc', { host, method: 'close', params: { id: entry.session.id } });
      const top = route();
      if (top.name === 'terminal' && top.host === host && top.pane === entry.pane.id) nav.pop();
      await refresh();
    } catch (failure) { notice.set(String(failure)); }
  }

  const ctx: Ctx = {
    hosts, draft, remoteOf, current, connectionOf: host => connOf(host.id), statusOf: host => statusOf(host.id),
    loading, hasKey, busy, storageError, notice,
    palette,
    setLanguage: value => {
      applyLanguage(value);
      void Storage.setItem('kero.language', value).catch(failure => notice.set(String(failure)));
    },
    setPalette: name => {
      applyPalette(name);
      void Storage.setItem(appearanceKey, name).catch(failure => notice.set(String(failure)));
    },
    appearanceMode,
    setAppearanceMode: mode => {
      applyAppearanceMode(mode);
      void Storage.setItem(modeKey, mode).catch(failure => notice.set(String(failure)));
    },
    projectDir: projectDirectory,
    navigate: target => {
      settings.set(false); panePanel.set(false); notice.set('');
      if (route().name !== target.name) nav.push(target);
    },
    reload: () => { void load(); },
    edit, update, save: () => { void save(); }, remove: target => { void remove(target); },
    connect: target => { void connectTo(target); },
    disconnect: target => { void disconnect(target); },
    openEntry,
    closeEntry: (host, entry) => { void closeEntry(host, entry); },
    createSession: (name, directory, command) => { void createSession(name, directory, command); },
    createProject: (name, directory) => { void createProject(name, directory); },
    moveHost,
    refresh: () => { void refresh(); },
    newSession: (host, key) => { current.set(host.id); project.set(key); notice.set(''); nav.push({ name: 'new' }); },
    newProject: host => {
      if (connOf(host.id) !== 'online') { notice.set(tr('先连接这台主机', 'Connect to this host first.')); return; }
      current.set(host.id);
      notice.set('');
      nav.push({ name: 'project' });
    },
  };

  function Banner() {
    return <If when={notice()}>
      <Text class="border-l-2 border-destructive bg-destructive/10 px-4 py-3 text-sm leading-relaxed text-destructive">{errorText(notice())}</Text>
    </If>;
  }

  const onlineCount = () => hosts().filter(host => connOf(host.id) === 'online').length;

  function HomeHeader() {
    return <View class="flex-row items-center justify-between pl-5 pr-2 pt-3.5 pb-5">
      <View class="gap-1">
        <Text role="header" class="text-[27px] font-bold text-foreground" style={{ letterSpacing: -0.4 }}>{tr('主机', 'Hosts')}</Text>
        <If when={hosts().length > 0}>
          <View class="flex-row items-center gap-1.5">
            <View class={'size-1.5 rounded-full ' + (onlineCount() ? 'bg-working' : 'bg-muted-foreground opacity-40')} />
            <Text class="text-[12.5px] text-muted-foreground">{tr(`${onlineCount()} 台在线 · 共 ${hosts().length} 台`, `${onlineCount()} of ${hosts().length} online`)}</Text>
          </View>
        </If>
      </View>
      <View class="flex-row items-center">
        <Action label={tr('刷新会话', 'Refresh sessions')} kind="quiet" icon="refresh" disabled={!onlineCount()} onPress={() => { void refresh(); }} />
        <Action label={tr('打开设置', 'Open settings')} kind="quiet" icon="sliders" testID="open-settings" onPress={() => settings.set(true)} />
      </View>
    </View>;
  }

  // 二级页的标题在顶栏里，和返回按钮同一行：长标题单行省略，不再把正文挤下去。
  function BackHeader(props: { title: string; subtitle?: string }) {
    return <View class="flex-row items-center gap-0.5 pl-1 pr-5 mb-2" style={{ height: 52 }}>
      <Action label={tr('返回', 'Back')} kind="quiet" icon="back" iconSize={22} onPress={() => nav.pop()} />
      <View class="flex-1 min-w-0 justify-center gap-px">
        <Text role="header" class="text-base font-semibold text-foreground" style={{ numberOfLines: 1 }}>{props.title}</Text>
        <If when={!!props.subtitle}>
          <Text class="text-[11px] text-muted-foreground" style={{ numberOfLines: 1 }}>{props.subtitle || ''}</Text>
        </If>
      </View>
    </View>;
  }

  function TerminalHeader(props: { title: string; subtitle: string; status: string; unread: boolean; multiple: boolean }) {
    return <View class="flex-row items-center gap-0.5 pl-1 pr-2" style={{ height: 52 }}>
      <Action label={tr('返回', 'Back')} kind="quiet" icon="back" iconSize={22} onPress={() => nav.pop()} />
      <View class="flex-1 min-w-0 gap-px">
        <View class="flex-row items-center gap-1.5">
          <StatusIcon status={props.status} unread={props.unread} size={14} />
          <Text role="header" class="flex-1 min-w-0 text-base text-foreground" style={{ numberOfLines: 1 }}>{props.title}</Text>
        </View>
        <Text class="text-[11px] text-muted-foreground" style={{ numberOfLines: 1 }}>{props.subtitle}</Text>
      </View>
      <If when={props.multiple}>
        <Action label={tr('切换终端', 'Switch terminal')} kind="quiet" icon="layers" iconSize={18} onPress={() => panePanel.set(true)} />
      </If>
    </View>;
  }

  function shell(target: Route, children: JSX.Element) {
    return <NavPage headerVisible={false} title={titleFor(target)}>
      {/* The screen paints its own background; the wash has to be painted inside it. */}
      <View class="flex-1 bg-background" style={{ backgroundImage: wash() }}>
        <If when={target.name === 'hosts'}>
          <HomeHeader />
        </If>
        <If when={target.name === 'terminal'}>
          <TerminalHeader title={titleFor(target)} subtitle={contextFor(target)}
            status={target.name === 'terminal' ? (entriesOf(target.host).find(entry => entry.pane.id === target.pane)?.status || 'idle') : ''}
            unread={target.name === 'terminal' && !!entriesOf(target.host).find(entry => entry.pane.id === target.pane)?.unread}
            multiple={target.name === 'terminal' && panesOf(target.host, target.pane).length > 1} />
        </If>
        <If when={target.name !== 'hosts' && target.name !== 'terminal'}>
          <BackHeader title={titleFor(target)} subtitle={contextFor(target)} />
        </If>
        <Banner />
        {children}
      </View>
    </NavPage>;
  }

  return <View class="flex-1 bg-background pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]"
    style={{ backgroundImage: wash() }}>
    <NavStack state={nav} class="flex-1">
      {target => {
        switch (target.name) {
          case 'hosts': return shell(target, <HomePage {...ctx} />);
          case 'host': return shell(target, <HostPage {...ctx} />);
          case 'new': return shell(target, <NewSessionPage {...ctx} />);
          case 'project': return shell(target, <NewProjectPage {...ctx} />);
          case 'ssh': return shell(target, <SshPage onSaved={() => hasKey.set(true)} onNext={hosts().length || storageError() ? undefined : () => {
            draft.set(emptyHost());
            nav.replace({ name: 'host' });
          }} />);
          case 'appearance': return shell(target, <AppearancePage {...ctx} />);
          case 'language': return shell(target, <LanguagePage {...ctx} />);
          case 'terminal': return shell(target,
            <If when={terminalEpoch(target.host) > 0}>
              <Each of={[terminalEpoch(target.host) + ':' + target.host + ':' + target.pane + ':' + attempt()]}>
                {() => <RemoteTerminal host={target.host} pane={target.pane} epoch={epochOf(target.host)} draft={terminalDraft}
                  onReattach={() => attempt.update(value => value + 1)} />}
              </Each>
            </If>);
        }
      }}
    </NavStack>
    <SettingsDrawer {...ctx} open={settings()} onClose={() => settings.set(false)} />
    <TerminalPanel open={panePanel()} entries={panesOf(paneHost(), paneId())} current={paneId()}
      onClose={() => panePanel.set(false)}
      onOpen={entry => { const host = hosts().find(item => item.id === paneHost()); if (host) openEntry(host, entry); }} />
  </View>;
}

mount(App);
