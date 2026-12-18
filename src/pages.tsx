import { AnimatedValue, Clipboard, colorScheme, Keyboard, keyboardFrame, safeArea, Scroll, signal, Text, View, type Accessor, type Bounds, type GestureResponderEvent, type ViewRef } from 'nsh';
import { AlertDialog, Button, Input, Sheet, Switch } from 'nsh/base';
import { copyOptions, setupText } from './ssh-setup';
import { errorText, language, tr, type Language } from './language';
import type { Host } from './host';
import type { RemoteState } from './connection';
import { call } from './connection';
import { hostLabel, hostTarget, projectSummaries, sessionStatus, type Entry, type Summary } from './model';
import { Action, Choice, Field, Hint, Icon, Panel, PanelRow, StatusIcon } from './ui';
import { palettes, preview, type AppearanceMode, type PaletteName } from './themes';

/** 导航栈里的页面；route 是普通值，栈按值决定是否复用已有的页面。 */
export type Route =
  | { name: 'hosts' }
  | { name: 'host' }
  | { name: 'new' }
  | { name: 'project' }
  | { name: 'ssh' }
  | { name: 'appearance' }
  | { name: 'language' }
  | { name: 'terminal'; host: string; pane: string };
export type Connection = 'idle' | 'connecting' | 'online' | 'error';

export interface Ctx {
  setLanguage(value: Language): void;
  hosts: Accessor<Host[]>;
  draft: Accessor<Host>;
  remoteOf(id: string): RemoteState;
  current: Accessor<string>;
  connectionOf(host: Host): Connection;
  statusOf(host: Host): string;
  projectDir: Accessor<string>;
  loading: Accessor<boolean>;
  hasKey: Accessor<boolean>;
  busy: Accessor<boolean>;
  storageError: Accessor<boolean>;
  notice: Accessor<string>;
  palette: Accessor<PaletteName>;
  setPalette(name: PaletteName): void;
  appearanceMode: Accessor<AppearanceMode>;
  setAppearanceMode(mode: AppearanceMode): void;
  navigate(route: Route): void;
  reload(): void;
  edit(host?: Host): void;
  update<K extends keyof Host>(key: K, value: Host[K]): void;
  save(): void;
  remove(target?: Host): void;
  connect(host: Host): void;
  disconnect(host?: Host): void;
  openEntry(host: Host, entry: Entry): void;
  closeEntry(host: Host, entry: Entry): void;
  createSession(name: string, dir: string, command: string[]): void;
  createProject(name: string, dir: string): void;
  moveHost(id: string, delta: number): void;
  refresh(): void;
  newSession(host: Host, project: string): void;
  newProject(host: Host): void;
}

function stateText(status: string) {
  if (status === 'working') return 'text-working';
  if (status === 'waiting') return 'text-waiting';
  if (status === 'error') return 'text-destructive';
  return 'text-muted-foreground';
}

const stickyShadow = { boxShadow: '0 6px 18px #2F243326' };

/** 搜索命中的字用前景色提亮，其余保持次要颜色。 */
function Match(props: { text: string; query: string; class: string }) {
  const text = props.text;
  const index = props.query ? text.toLowerCase().indexOf(props.query.toLowerCase()) : -1;
  return <Text class={props.class} style={{ numberOfLines: 1 }}>
    <If when={index >= 0} else={text}>
      {text.slice(0, index)}
      <Text class="text-foreground">{text.slice(index, index + props.query.length)}</Text>
      {text.slice(index + props.query.length)}
    </If>
  </Text>;
}

/** 拖拽柄：列表在 Scroll 里，手势让给滚动，点一下打开排序。 */
function Grip(props: { testID: string; label: string; onPress(): void }) {
  return <View testID={props.testID} accessibilityLabel={props.label} role="button" onPress={props.onPress}
    class="size-10 shrink-0 items-center justify-center active:bg-muted">
    <Icon name="grip" color="muted-foreground" />
  </View>;
}

function SessionRow(props: { entry: Entry; dir: string; query: string; onOpen(): void; onMenu(): void }) {
  const title = () => props.entry.title;
  const status = () => props.entry.status;
  const dir = () => props.entry.dir && props.entry.dir !== props.dir ? props.entry.dir : props.dir;
  return <View testID={'pane-' + props.entry.pane.id} class="flex-row items-center gap-2.5 pl-5 pr-4 min-h-[58px] active:bg-muted" role="button" accessible
    accessibilityLabel={tr(`打开 ${title()}，`, `Open ${title()}, `) + sessionStatus(status())} onPress={props.onOpen} onLongPress={props.onMenu}>
    <StatusIcon status={status()} unread={props.entry.unread} />
    <View class="flex-1 min-w-0 gap-1">
      <Match text={title()} query={props.query} class="text-[15px] text-muted-foreground" />
      <Text class="text-[11.5px] font-mono text-muted-foreground" style={{ numberOfLines: 1 }}>{dir()}</Text>
    </View>
    <If when={status() !== 'idle'}>
      <Text class={'shrink-0 text-[11.5px] ' + stateText(status())}>{sessionStatus(status())}</Text>
    </If>
    <Icon name="right" size={16} color="muted-foreground" />
  </View>;
}

// 首页：主机、项目和会话在同一张列表里，主机行和项目条滚动时停在顶部。
const HOST_ROW = 56;
const PROJECT_ROW = 40;

interface Section { host: Host; groups: Summary[] }

export function HomePage(props: Ctx) {
  const query = signal('');
  const searching = signal(false);
  const folded = signal<Record<string, boolean>>({});
  const hostMenu = signal<Host | null>(null);
  const sorting = signal(false);
  const entryMenu = signal<{ host: Host; entry: Entry } | null>(null);
  // 搜索条从右下角的小圆展开：宽度按页面实测，键盘弹起时整体抬到键盘上方。
  const pageWidth = signal(0);
  let searchBar: ViewRef | null = null;
  // 宽度变化交给布局动画，展开和收起都走同一条过渡。
  const animateSearch = () => searchBar?.animateLayout({ duration: 200 });
  const keyboardLift = () => Math.max(0, keyboardFrame().height - safeArea().bottom);
  const toggle = (host: Host) => folded.update(map => ({ ...map, [host.id]: !map[host.id] }));
  const foldedGroups = signal<Record<string, boolean>>({});
  const groupKey = (host: Host, group: Summary) => host.id + ' ' + (group.key || group.name);
  const toggleGroup = (host: Host, group: Summary) => {
    const key = groupKey(host, group);
    foldedGroups.update(map => ({ ...map, [key]: !map[key] }));
  };
  // 排序面板：长按 320ms 拿起主机，跟手上下移动，越过哪一行的中心就换到哪一行。
  const sortingDrag = signal('');
  const sortY = new AnimatedValue(0);
  const sortBounds: Bounds[] = [];
  let sortPress: { id: string; index: number; grab: number; last: number; y: number } | undefined;
  function settleSort() {
    if (!sortPress || !sortingDrag()) return;
    let target = sortPress.index, best = Infinity;
    sortBounds.forEach((bounds, index) => {
      const distance = Math.abs(bounds.origin.y + bounds.size.height / 2 - sortPress!.y);
      if (distance < best) { best = distance; target = index; }
    });
    if (target !== sortPress.index) {
      props.moveHost(sortPress.id, target - sortPress.index);
      sortPress.index = target;
    }
    const bounds = sortBounds[sortPress.index];
    if (bounds) sortY.set(sortPress.y - (bounds.origin.y + sortPress.grab));
  }
  function holdSort(id: string, index: number, event: GestureResponderEvent) {
    const bounds = sortBounds[index];
    sortPress = { id, index, grab: event.locationY, last: event.pageY, y: (bounds ? bounds.origin.y : 0) + event.locationY };
    sortY.set(0);
    sortingDrag.set(id);
  }
  function moveSort(pageY: number) {
    if (!sortPress) return;
    const step = pageY - sortPress.last;
    sortPress.last = pageY;
    sortPress.y += step;
    settleSort();
  }
  function releaseSort() {
    const id = sortingDrag();
    sortPress = undefined;
    if (!id) return;
    void sortY.timing(0, { duration: 140 }).then(() => {
      if (sortingDrag() !== id) return;
      sortY.set(0);
      sortingDrag.set('');
    });
  }
  const hit = (text: string, ...fields: string[]) => fields.join(' ').toLowerCase().includes(text);
  // 未输入时原样返回；命中主机就整台保留，否则只留匹配的项目和终端。
  const sections = (): Section[] => {
    const text = query().trim().toLowerCase();
    return props.hosts().flatMap(host => {
      const state = props.remoteOf(host.id);
      const all = projectSummaries(state.projects || [], state.sessions || []);
      if (!text || hit(text, hostLabel(host), hostTarget(host))) return [{ host, groups: all }];
      const groups = all.flatMap(group => {
        if (hit(text, group.name, group.dir)) return [group];
        const entries = group.entries.filter(entry => hit(text, entry.title, entry.dir));
        return entries.length ? [{ ...group, entries, count: entries.length,
          running: entries.filter(entry => entry.status === 'working').length }] : [];
      });
      return groups.length ? [{ host, groups }] : [];
    });
  };
  const online = () => props.hosts().filter(host => props.connectionOf(host) === 'online').length;
  const dot = (host: Host) => {
    const value = props.connectionOf(host);
    if (value === 'online') return 'bg-working';
    if (value === 'connecting') return 'bg-waiting';
    if (value === 'error') return 'bg-destructive';
    return 'bg-muted-foreground opacity-40';
  };
  const note = (host: Host) => {
    const value = props.connectionOf(host);
    if (value === 'connecting') return props.statusOf(host);
    if (value === 'error') return tr('连接失败', 'Connection failed');
    return '';
  };
  const closeSearch = () => { animateSearch(); query.set(''); searching.set(false); Keyboard.dismiss(); };
  return <View class="flex-1 min-h-0" style={{ position: 'relative' }} onLayout={event => pageWidth.set(event.bounds.size.width)}>
    <Scroll class="flex-1 min-h-0" contentClass="grow pb-24">
      <Each of={sections()} key={section => section.host.id}>
        {section => {
          const host = () => section().host;
          const isOnline = () => props.connectionOf(host()) === 'online';
          const closed = () => !!folded()[host().id];
          return <View>
            <View class="flex-row items-center gap-2.5 pl-5 pr-2 bg-card"
              style={{ height: HOST_ROW, position: 'sticky', top: 0, zIndex: 2, ...stickyShadow }}>
              {/* 整行（含折叠箭头）都能收起，只有拖动柄和电源键留在外面。 */}
              <View class="flex-1 min-w-0 h-full flex-row items-center gap-2.5" role="button" accessible
                testID={'host-' + host().id} accessibilityLabel={(closed() ? tr('展开 ', 'Expand ') : tr('折叠 ', 'Collapse ')) + hostLabel(host())}
                onPress={() => { if (isOnline()) toggle(host()); }} onLongPress={() => hostMenu.set(host())}>
                <View class={'size-2 shrink-0 rounded-full ' + dot(host())} />
                <Text class="flex-1 min-w-0 text-base text-foreground" style={{ numberOfLines: 1 }}>{hostLabel(host())}</Text>
                <If when={!!note(host())}>
                  <Text class="shrink-0 text-[11.5px] text-muted-foreground">{note(host())}</Text>
                </If>
                <If when={isOnline()}>
                  <Icon name={closed() ? 'right' : 'up'} size={18} color="muted-foreground" />
                </If>
              </View>
              <If when={isOnline()}>
                <Grip testID={'grip-' + host().id} label={tr('调整顺序 ', 'Reorder ') + hostLabel(host())}
                  onPress={() => sorting.set(true)} />
              </If>
              {/* 电源图标：连接中转红，再点即取消。 */}
              <If when={!isOnline()}>
                <Action label={(props.connectionOf(host()) === 'connecting' ? tr('取消 ', 'Cancel ') : tr('连接 ', 'Connect to ')) + hostLabel(host())}
                  icon="power" iconColor={props.connectionOf(host()) === 'connecting' ? 'destructive' : 'foreground'}
                  kind="quiet" small testID={'connect-' + host().id}
                  onPress={() => { if (props.connectionOf(host()) === 'connecting') props.disconnect(host()); else props.connect(host()); }} />
              </If>
            </View>
            <If when={isOnline() && !closed()}>
              <Each of={section().groups} key={group => group.key || group.name}>
                {group => <View>
                  <View class="flex-row items-center gap-2 pl-5 pr-2 bg-card"
                    style={{ height: PROJECT_ROW, position: 'sticky', top: HOST_ROW, zIndex: 1, ...stickyShadow }}>
                    <View class="flex-1 min-w-0 h-full flex-row items-center gap-2" role="button" accessible
                      testID={'group-' + groupKey(host(), group())}
                      accessibilityLabel={(foldedGroups()[groupKey(host(), group())] ? tr('展开 ', 'Expand ') : tr('折叠 ', 'Collapse ')) + group().name}
                      onPress={() => toggleGroup(host(), group())}>
                      <Match text={group().name} query={query().trim().toLowerCase()} class="flex-1 min-w-0 text-[12.5px] text-muted-foreground" />
                      <Text class="shrink-0 text-[11.5px] text-muted-foreground">{group().count}</Text>
                      <Icon name={foldedGroups()[groupKey(host(), group())] ? 'right' : 'up'} size={16} color="muted-foreground" />
                    </View>
                    <Action label={tr(`在${group().name}新建终端`, `New terminal in ${group().name}`)} icon="plus" kind="quiet" small
                      onPress={() => props.newSession(host(), group().key)} />
                  </View>
                  <If when={!foldedGroups()[groupKey(host(), group())]}>
                    <Each of={group().entries} key={entry => entry.session.id + ':' + entry.pane.id}>
                      {entry => <SessionRow entry={entry()} dir={group().dir} query={query().trim().toLowerCase()}
                        onOpen={() => props.openEntry(host(), entry())} onMenu={() => entryMenu.set({ host: host(), entry: entry() })} />}
                    </Each>
                  </If>
                </View>}
              </Each>
              <If when={section().groups.length === 0}>
                <Text class="px-5 py-4 text-sm text-muted-foreground">{tr('已连接，但服务器还没有项目。', 'Connected. No projects on this host yet.')}</Text>
              </If>
            </If>
          </View>;
        }}
      </Each>
      <If when={props.hosts().length === 0}>
        <View class="flex-1 items-center justify-center gap-[22px] px-5">
          <View class="size-16 items-center justify-center rounded-[20px] border border-border bg-card">
            <Icon name="terminal" size={26} color="muted-foreground" />
          </View>
          <View class="items-center gap-1">
            <Text class="text-[17px] font-semibold text-foreground">{props.loading() ? tr('正在读取…', 'Loading…') : props.storageError() ? tr('主机配置读取失败', 'Could not load hosts') : tr('还没有主机', 'No hosts yet')}</Text>
            <If when={!props.loading() && !props.storageError()}>
              <Text class="text-[13px] text-muted-foreground">{props.hasKey() ? tr('连接已运行 Kero 的主机', 'Connect to a host running Kero') : tr('先为这台手机设置 SSH 密钥', 'Set up an SSH key on this phone first')}</Text>
            </If>
          </View>
          <If when={!props.loading()}>
            <View class="w-full gap-2">
              <If when={!props.storageError()}>
                <If when={props.hasKey()} else={<Action label={tr('设置 SSH 密钥', 'Set up SSH key')} kind="primary" wide testID="setup-ssh" onPress={() => props.navigate({ name: 'ssh' })} />}>
                  <Action label={tr('添加主机', 'Add host')} kind="primary" wide testID="setup-host" onPress={() => props.edit()} />
                  <Action label={tr('配置主机免密登录', 'Set up key-based login')} kind="quiet" wide onPress={() => props.navigate({ name: 'ssh' })} />
                </If>
              </If>
              <If when={props.storageError()}><Action label={tr('重试', 'Retry')} wide onPress={props.reload} /></If>
            </View>
          </If>
        </View>
      </If>
      <If when={props.hosts().length > 0 && sections().length === 0}>
        <Text class="px-5 py-8 text-base text-muted-foreground">{tr('没有匹配的主机、项目或终端', 'No matching hosts, projects, or terminals')}</Text>
      </If>
    </Scroll>
    {/* 搜索按钮停在右下角，点开后向左展开成输入条；宽度变化用布局动画过渡。 */}
    <View ref={node => { searchBar = node; }} class="flex-row items-center overflow-hidden border border-border bg-card"
      style={{ position: 'absolute', right: 16, bottom: 16 + keyboardLift(), height: 48, zIndex: 5,
        width: searching() ? Math.max(48, pageWidth() - 32) : 48, borderRadius: 24 }}>
      <If when={searching()} else={
        <Button testID="open-search" accessibilityLabel={tr('搜索主机、项目或终端', 'Search hosts, projects, or terminals')} onPress={() => { animateSearch(); searching.set(true); }}
          class="size-12 items-center justify-center rounded-full active:bg-muted focus-visible:outline-2 focus-visible:outline-ring">
          <Icon name="search" color="foreground" />
        </Button>
      }>
        <View class="flex-1 h-full flex-row items-center gap-2 pl-3.5 pr-1">
          <Icon name="search" size={18} color="muted-foreground" />
          <Input testID="project-search" autoFocus accessibilityLabel={tr('搜索主机、项目或终端', 'Search hosts, projects, or terminals')} value={query()}
            placeholder={tr('搜索主机、项目或终端', 'Search hosts, projects, or terminals')} autoCapitalize="none" autoCorrect={false}
            onChange={event => query.set(event.value)}
            class="flex-1 text-[15px] text-foreground placeholder:text-muted-foreground" />
          <Action label={tr('关闭搜索', 'Close search')} icon="close" kind="quiet" small onPress={closeSearch} />
        </View>
      </If>
    </View>
    <Panel open={sorting()} title={tr('调整顺序', 'Reorder hosts')} onClose={() => sorting.set(false)} scrollable={!sortingDrag()}>
      <Each of={props.hosts()} key={item => item.id}>
        {(item, index) => <View testID={'sort-' + item().id}
          onLayout={event => {
            sortBounds[index()] = event.bounds;
            if (sortPress && sortPress.id === item().id) sortY.set(sortPress.y - (event.bounds.origin.y + sortPress.grab));
          }}
          onStartShouldSetResponder={() => true}
          panActivation={{ activeOffsetY: 6, failOffsetX: 24 }}
          onResponderGrant={event => { holdSort(item().id, index(), event); return true; }}
          onResponderMove={event => moveSort(event.pageY)}
          onResponderRelease={releaseSort}
          onResponderTerminate={releaseSort}
          onResponderTerminationRequest={() => false}
          class="flex-row items-center gap-2 min-h-14 px-3 bg-card"
          style={sortingDrag() === item().id
            ? { transform: [{ translateY: sortY }], zIndex: 1, boxShadow: '0 3px 8px #00000026' }
            : undefined}>
          <Icon name="grip" size={16} color="muted-foreground" />
          <Text class="flex-1 min-w-0 text-[15px] text-foreground" style={{ numberOfLines: 1 }}>{hostLabel(item())}</Text>
        </View>}
      </Each>
    </Panel>
    <Panel open={!!hostMenu()} title={hostMenu() ? hostLabel(hostMenu()!) : ''} onClose={() => hostMenu.set(null)}>
      <PanelRow title={tr('编辑主机', 'Edit host')} action="" onPress={() => { const host = hostMenu(); hostMenu.set(null); if (host) props.edit(host); }} />
      <PanelRow title={tr('排序', 'Reorder')} action="" onPress={() => { hostMenu.set(null); sorting.set(true); }} />
      <If when={hostMenu() ? props.connectionOf(hostMenu()!) === 'online' : false}>
        <PanelRow title={tr('新建项目', 'New project')} action="" onPress={() => {
          const host = hostMenu();
          hostMenu.set(null);
          if (host) props.newProject(host);
        }} />
      </If>
      <If when={hostMenu() ? props.connectionOf(hostMenu()!) !== 'idle' : false}>
        <PanelRow title={tr('断开连接', 'Disconnect')} action="" danger onPress={() => { const host = hostMenu(); hostMenu.set(null); if (host) props.disconnect(host); }} />
      </If>
      <PanelRow title={tr('删除主机', 'Delete host')} action="" danger onPress={() => { const host = hostMenu(); hostMenu.set(null); if (host) props.remove(host); }} />
    </Panel>
    <Panel open={!!entryMenu()} title={entryMenu() ? entryMenu()!.entry.title : ''} onClose={() => entryMenu.set(null)}>
      <PanelRow title={tr('关闭终端', 'Close terminal')} action="" danger onPress={() => {
        const item = entryMenu();
        entryMenu.set(null);
        if (item) props.closeEntry(item.host, item.entry);
      }} />
    </Panel>
  </View>;
}

export function HostPage(props: Ctx) {
  const advanced = signal(false);
  const draft = () => props.draft();
  return <Scroll class="flex-1 min-h-0" contentClass="px-5 pb-5 gap-4">
    <View class="gap-1.5">
      <Field label={tr('服务器地址', 'Host address')} testID="host-address" value={draft().address} placeholder={tr('用户名@主机', 'user@host')} onChange={value => props.update('address', value)} />
    </View>
    <View class="flex-row gap-3 items-end">
      <Field class="w-24" label={tr('端口', 'Port')} testID="host-port" numeric value={draft().port} onChange={value => props.update('port', value)} />
      <Field class="flex-1 min-w-0" label={tr('别名（选填）', 'Alias (optional)')} value={draft().alias} onChange={value => props.update('alias', value)} />
    </View>
    <Switch checked={draft().auto} onChange={event => props.update('auto', event.checked)} class="flex-row-reverse items-center justify-between gap-3 min-h-11 focus-visible:outline-2 focus-visible:outline-ring"
      trackClass="w-11 h-6 rounded-full bg-secondary checked:bg-primary" thumbClass="w-5 h-5 m-0.5 rounded-full bg-foreground checked:bg-primary-foreground checked:translate-x-5">
      <Text class="text-[15px] text-foreground">{tr('启动时自动连接', 'Connect on startup')}</Text>
    </Switch>
    <Button onPress={() => advanced.set(!advanced())} class="flex-row items-center min-h-11">
      <Text class="flex-1 text-[15px] text-muted-foreground">{tr('高级设置', 'Advanced settings')}</Text>
      <Icon name={advanced() ? 'down' : 'right'} size={16} />
    </Button>
    <If when={advanced()}>
      <Field label={tr('Kero 可执行文件路径', 'Kero executable path')} mono value={draft().binary} placeholder={tr('留空自动查找', 'Leave blank to auto-detect')} onChange={value => props.update('binary', value)} />
    </If>
    <View class="flex-1" />
    <View class="gap-2">
      <If when={!draft().id}><Hint>{tr('首次连接会自动信任主机指纹，请在可信网络下连接。', 'Use a trusted network for the first connection. The host fingerprint is trusted automatically.')}</Hint></If>
      <Action label={draft().id ? tr('保存修改', 'Save changes') : tr('添加主机', 'Add host')} testID="save-host" kind="primary" wide disabled={props.busy()} onPress={props.save} />
      <If when={!!draft().id}><Action label={tr('删除主机', 'Delete host')} kind="danger" wide disabled={props.busy()} onPress={() => props.remove()} /></If>
    </View>
  </Scroll>;
}

export function NewSessionPage(props: Ctx) {
  const name = signal('');
  const directory = signal(props.projectDir());
  const command = signal('');
  const args = signal<string[]>(['']);
  const editArg = (index: number, value: string) => args.update(list => list.map((item, at) => at === index ? value : item));
  const addArg = () => args.update(list => [...list, '']);
  const dropArg = (index: number) => args.update(list => list.length > 1 ? list.filter((_, at) => at !== index) : ['']);
  const argv = () => {
    const head = command().trim();
    if (!head) return [];
    return [head, ...args().map(item => item.trim()).filter(Boolean)];
  };
  return <Scroll class="flex-1 min-h-0" contentClass="px-5 pb-5 gap-4">
    <Field label={tr('终端名称', 'Terminal name')} testID="session-name" value="" onChange={name.set} />
    <Field label={tr('工作目录', 'Working directory')} testID="session-dir" mono value={directory()} placeholder={tr('留空使用服务器默认目录', 'Leave blank for the default directory')} onChange={directory.set} />
    <Field label={tr('命令', 'Command')} testID="session-command" mono value="" placeholder={tr('留空使用默认 Shell', 'Leave blank for the default shell')} onChange={command.set} />
    <View class="gap-2">
      <Text class="text-[12.5px] text-muted-foreground">{tr('参数', 'Arguments')}</Text>
      <Each of={args()} key="index">
        {(arg, index) => <View class="flex-row items-center gap-2">
          <Input testID={'session-arg-' + index()} defaultValue={arg()} onChange={event => editArg(index(), event.value)}
            autoCapitalize="none" autoCorrect={false} accessibilityLabel={tr('参数 ', 'Argument ') + (index() + 1)}
            class="flex-1 min-h-12 rounded-lg border border-input focus:border-ring px-3 text-[15px] font-mono text-foreground" />
          <Action label={tr('删除参数 ', 'Remove argument ') + (index() + 1)} icon="close" kind="quiet" small onPress={() => dropArg(index())} />
        </View>}
      </Each>
      <Button onPress={addArg} accessibilityLabel={tr('添加参数', 'Add argument')} class="flex-row items-center gap-1.5 min-h-10 px-1">
        <Icon name="plus" size={16} color="primary" />
        <Text class="text-[15px] text-primary">{tr('添加参数', 'Add argument')}</Text>
      </Button>
    </View>
    <View class="flex-1" />
    <Action label={tr('创建并打开', 'Create and open')} kind="primary" wide disabled={props.busy()} onPress={() => props.createSession(name(), directory(), argv())} />
  </Scroll>;
}

export function NewProjectPage(props: Ctx) {
  const name = signal('');
  const directory = signal('');
  return <Scroll class="flex-1 min-h-0" contentClass="px-5 pb-5 gap-4">
    <Field label={tr('项目名称', 'Project name')} testID="project-name" value="" onChange={name.set} />
    <Field label={tr('目录', 'Directory')} testID="project-dir" mono value={directory()} placeholder="~/code/project" onChange={directory.set} />
    <Hint>{tr('目录需要在服务器上已存在。', 'The directory must already exist on the host.')}</Hint>
    <View class="flex-1" />
    <Action label={tr('创建项目', 'Create project')} kind="primary" wide disabled={props.busy() || !name().trim() || !directory().trim()}
      onPress={() => props.createProject(name().trim(), directory().trim())} />
  </Scroll>;
}

export function SshPage(props: { onSaved(): void; onNext?(): void }) {
  const publicKey = signal('');
  const fingerprint = signal('');
  const privateKey = signal('');
  const busy = signal(false);
  const error = signal('');
  const copied = signal('');
  const manage = signal(false);
  const generation = signal(0);
  async function identity(operation: 'get' | 'import' | 'generate') {
    if (busy()) return;
    busy.set(true);
    try {
      if (operation !== 'get' && publicKey()) {
        const { action } = await AlertDialog.show({ title: tr('替换本机密钥？', 'Replace the key on this device?'), description: tr('原私钥将被覆盖。使用原密钥的主机需要重新授权。', 'This overwrites the private key. You will need to authorize the new key on each host.'),
          actions: [{ id: 'cancel', label: tr('取消', 'Cancel'), role: 'cancel' }, { id: 'replace', label: tr('替换', 'Replace'), role: 'destructive' }] });
        if (action !== 'replace') return;
      }
      const result = await call<{ publicKey: string; fingerprint: string }>('identity', { operation, privateKey: operation === 'import' ? privateKey() : '' });
      publicKey.set(result.publicKey);
      fingerprint.set(result.fingerprint);
      privateKey.set('');
      copied.set('');
      if (operation !== 'get') { generation.update(value => value + 1); manage.set(false); props.onSaved(); }
      error.set('');
    } catch (failure) { error.set(String(failure)); }
    finally { busy.set(false); }
  }
  async function copy(target: typeof copyOptions[number]['id']) {
    copied.set('');
    try {
      await Clipboard.writeText(setupText(publicKey(), target));
      copied.set(target);
      error.set('');
    } catch (failure) { error.set(String(failure)); }
  }
  void identity('get');
  return <Scroll class="flex-1 min-h-0" contentClass="px-5 pb-5 gap-4">
    <If when={error()}><Text class="text-sm text-destructive">{errorText(error())}</Text></If>
    <If when={publicKey()} else={<View class="gap-3">
      <Text class="text-base font-semibold text-foreground">{tr('本机密钥', 'Device key')}</Text>
      <Hint>{tr('私钥仅保存在本机，卸载应用时会被清除。', 'Your private key stays on this device. Uninstalling the app deletes it.')}</Hint>
      <Action label={tr('生成密钥对', 'Generate key pair')} kind="primary" wide disabled={busy()} onPress={() => { void identity('generate'); }} />
    </View>}>
      <View class="flex-row items-center gap-3 rounded-xl border border-border bg-card p-4">
        <Icon name="key" size={20} color="primary" />
        <View class="flex-1 min-w-0 gap-1">
          <Text class="text-[15px] font-semibold text-foreground">{tr('本机公钥', 'Device public key')}</Text>
          <Text class="text-xs font-mono text-muted-foreground">{fingerprint()}</Text>
        </View>
      </View>
      <View class="gap-1.5">
        <Text class="text-base font-semibold text-foreground">{tr('配置免密登录', 'Set up key-based login')}</Text>
        <Hint>{tr('用 SSH 登录账号在主机上执行命令，或把提示词发给主机上的 Agent。', 'Run the command on the host as your SSH user, or send the prompt to an agent on the host.')}</Hint>
      </View>
      <View class="rounded-xl border border-border bg-card overflow-hidden">
        <Each of={copyOptions}>{(option, index) => <View>
          <If when={index() > 0}><View class="h-px bg-border mx-4" /></If>
          <Button testID={'copy-' + option().id} accessibilityLabel={tr('复制', 'Copy ') + option().label} disabled={busy()}
            class="flex-row items-center gap-3 min-h-12 px-4 py-3 active:bg-muted focus-visible:outline-2 focus-visible:outline-ring transition-colors duration-150 motion-reduce:duration-0"
            onPress={() => { void copy(option().id); }}>
            <Text class="flex-1 text-[15px] text-foreground">{option().label}</Text>
            <Text class="text-sm font-medium text-primary">{copied() === option().id ? tr('已复制', 'Copied') : tr('复制', 'Copy')}</Text>
          </Button>
        </View>}</Each>
      </View>
      <If when={!!props.onNext}><Action label={tr('下一步：添加主机', 'Next: Add host')} kind="primary" testID="ssh-next" wide onPress={() => props.onNext?.()} /></If>
      <Button class="flex-row items-center min-h-12" onPress={() => {
        if (manage()) privateKey.set('');
        manage.set(!manage());
      }}>
        <Text class="flex-1 text-[15px] text-muted-foreground">{tr('管理密钥', 'Manage key')}</Text>
        <Icon name={manage() ? 'down' : 'right'} size={16} />
      </Button>
    </If>
    <If when={!publicKey() || manage()}>
      <View class="h-px bg-border" />
      <If when={publicKey()}>
        <Text class="text-[12.5px] font-mono leading-[19px] text-foreground">{publicKey()}</Text>
        <Action label={tr('重新生成密钥对', 'Generate a new key pair')} wide disabled={busy()} onPress={() => { void identity('generate'); }} />
      </If>
      <Each of={[generation()]}>{() => <Field label={tr('导入无口令私钥', 'Import a private key without a passphrase')} testID="private-key" multiline mono value=""
        placeholder={tr('粘贴 OpenSSH / PEM 私钥内容', 'Paste an OpenSSH or PEM private key')} onChange={privateKey.set} />}</Each>
      <Action label={tr('导入并保存', 'Import and save')} wide disabled={busy() || !privateKey().trim()} onPress={() => { void identity('import'); }} />
    </If>
  </Scroll>;
}

/** 从左侧滑出的设置抽屉：添加主机、密钥和外观的入口。 */
export function SettingsDrawer(props: Ctx & { open: boolean; onClose(): void }) {
  const row = 'flex-row items-center gap-3 min-h-12 rounded-lg px-2 active:bg-muted focus-visible:outline-2 focus-visible:outline-ring';
  return <Sheet open={props.open} side="left" accessibilityLabel={tr('设置', 'Settings')}
    onOpenChange={event => { if (!event.open) props.onClose(); }}
    backdropClass="bg-overlay"
    popupClass="bg-card h-full w-[280px] gap-1 border-r border-border px-4 pt-[calc(16px+env(safe-area-inset-top))] pb-[calc(16px+env(safe-area-inset-bottom))]">
    <View class="flex-row items-center gap-2 h-11">
      <Text role="header" class="flex-1 min-w-0 text-lg text-foreground">{tr('设置', 'Settings')}</Text>
      <Action label={tr('关闭设置', 'Close settings')} kind="quiet" icon="close" onPress={props.onClose} />
    </View>
    <View class="gap-0.5 pt-2">
      <Button testID="add-host" disabled={props.loading() || props.storageError()} onPress={() => { props.onClose(); props.edit(); }}
        class={row + ' disabled:opacity-40'}>
        <Icon name="plus" size={18} />
        <Text class="flex-1 text-[15px] text-foreground">{tr('添加主机', 'Add host')}</Text>
        <Icon name="right" size={16} />
      </Button>
      <Button testID="drawer-ssh" onPress={() => { props.onClose(); props.navigate({ name: 'ssh' }); }} class={row}>
        <Icon name="key" size={18} />
        <Text class="flex-1 text-[15px] text-foreground">{tr('SSH 密钥', 'SSH key')}</Text>
        <Icon name="right" size={16} />
      </Button>
      <Button onPress={() => { props.onClose(); props.navigate({ name: 'appearance' }); }} class={row}>
        <Icon name="sliders" size={18} />
        <Text class="flex-1 text-[15px] text-foreground">{tr('外观', 'Appearance')}</Text>
        <Icon name="right" size={16} />
      </Button>
      <Button testID="drawer-language" onPress={() => { props.onClose(); props.navigate({ name: 'language' }); }} class={row}>
        <Icon name="globe" size={18} />
        <Text class="flex-1 text-[15px] text-foreground">{tr('语言', 'Language')}</Text>
        <Icon name="right" size={16} />
      </Button>
    </View>
  </Sheet>;
}

export function TerminalPanel(props: { open: boolean; entries: Entry[]; current: string; onClose(): void; onOpen(entry: Entry): void }) {
  return <Panel open={props.open} title={tr('切换终端', 'Switch terminal')} onClose={props.onClose}>
    <Each of={props.entries} key={entry => entry.pane.id}>
      {entry => <PanelRow title={entry().title} icon={<StatusIcon status={entry().status} unread={entry().unread} />}
        action={entry().pane.id === props.current ? tr('当前', 'Current') : sessionStatus(entry().status)}
        selected={entry().pane.id === props.current} onPress={() => { props.onClose(); props.onOpen(entry()); }} />}
    </Each>
  </Panel>;
}

export function LanguagePage(props: Ctx) {
  const choices: Language[] = ['system', 'zh', 'en'];
  return <Scroll class="flex-1" contentClass="px-5 pb-5">
    <View class="rounded-lg border border-border overflow-hidden bg-card">
      <Each of={choices}>{(choice, index) => <View>
        <If when={index() > 0}><View class="h-px bg-border" /></If>
        <Button selected={language() === choice()} onPress={() => props.setLanguage(choice())}
          class="flex-row items-center min-h-12 px-4 active:bg-muted focus-visible:outline-2 focus-visible:outline-ring">
          <Text class="flex-1 text-[15px] text-foreground">{choice() === 'system' ? tr('跟随系统', 'System default') : choice() === 'zh' ? '中文' : 'English'}</Text>
          <If when={language() === choice()}><Icon name="check" size={18} color="primary" /></If>
        </Button>
      </View>}</Each>
    </View>
  </Scroll>;
}

export function AppearancePage(props: Ctx) {
  const appearances: { mode: AppearanceMode; label: string }[] = [
    { mode: 'system', label: tr('跟随系统', 'System') },
    { mode: 'light', label: tr('浅色', 'Light') },
    { mode: 'dark', label: tr('深色', 'Dark') },
  ];
  return <Scroll class="flex-1 min-h-0" contentClass="px-5 pb-5 gap-4">
    <View class="flex-row gap-2">
      <Each of={appearances} key={appearance => appearance.mode}>
        {appearance => <Choice label={appearance().label} height={40} selected={props.appearanceMode() === appearance().mode}
          onPress={() => props.setAppearanceMode(appearance().mode)} />}
      </Each>
    </View>
    <View class="rounded-lg border border-border overflow-hidden">
      <Each of={palettes} key={entry => entry.name}>
        {(entry, index) => {
          const selected = () => entry().name === props.palette();
          const swatch = () => preview(entry().name, colorScheme() === 'dark');
          return <View>
            <If when={index() > 0}><View class="h-px bg-border" /></If>
            <Button accessibilityLabel={entry().label} selected={selected()} onPress={() => props.setPalette(entry().name)}
              class={'flex-row items-center gap-3 h-16 px-3 active:bg-muted focus-visible:outline-2 focus-visible:outline-ring ' + (selected() ? 'bg-secondary' : '')}>
              <View class="h-[38px] w-14 rounded-md p-1 justify-between border border-[#c4b8ce]"
                style={{ backgroundImage: swatch().background, boxShadow: '0 1px 2px #2F24331F' }}>
                <View class="h-[14px] rounded-sm" style={{ backgroundColor: swatch().card }} />
                <View class="flex-row gap-[3px]">
                  <Each of={swatch().dots}>{color => <View class="size-[5px] rounded-full" style={{ backgroundColor: color() }} />}</Each>
                </View>
              </View>
              <Text class="flex-1 text-[15px] text-foreground">{entry().label}</Text>
              <If when={selected()}><Icon name="check" size={18} color="primary" /></If>
            </Button>
          </View>;
        }}
      </Each>
    </View>
  </Scroll>;
}
