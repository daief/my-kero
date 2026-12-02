import { AnimatedValue, Clipboard, colorScheme, Keyboard, keyboardFrame, safeArea, Scroll, signal, Text, View, type Accessor, type Bounds, type GestureResponderEvent, type ViewRef } from 'nsh';
import { Button, Input, Radio, RadioGroup, Sheet, Switch } from 'nsh/base';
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
  | { name: 'trust' }
  | { name: 'terminal'; host: string; pane: string };
export type Connection = 'idle' | 'connecting' | 'online' | 'error';
export interface Trust { host: string; address: string; fingerprint: string; changed: boolean; key: string }

export interface Ctx {
  hosts: Accessor<Host[]>;
  draft: Accessor<Host>;
  remoteOf(id: string): RemoteState;
  current: Accessor<string>;
  connectionOf(host: Host): Connection;
  statusOf(host: Host): string;
  projectDir: Accessor<string>;
  trust: Accessor<Trust | null>;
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
  trustHost(): void;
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
    accessibilityLabel={'打开 ' + title() + '，' + sessionStatus(status())} onPress={props.onOpen} onLongPress={props.onMenu}>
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
    if (value === 'error') return '连接失败';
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
                testID={'host-' + host().id} accessibilityLabel={(closed() ? '展开 ' : '折叠 ') + hostLabel(host())}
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
                <Grip testID={'grip-' + host().id} label={'调整顺序 ' + hostLabel(host())}
                  onPress={() => sorting.set(true)} />
              </If>
              {/* 电源图标：连接中转红，再点即取消。 */}
              <If when={!isOnline()}>
                <Action label={(props.connectionOf(host()) === 'connecting' ? '取消 ' : '连接 ') + hostLabel(host())}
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
                      accessibilityLabel={(foldedGroups()[groupKey(host(), group())] ? '展开 ' : '折叠 ') + group().name}
                      onPress={() => toggleGroup(host(), group())}>
                      <Match text={group().name} query={query().trim().toLowerCase()} class="flex-1 min-w-0 text-[12.5px] text-muted-foreground" />
                      <Text class="shrink-0 text-[11.5px] text-muted-foreground">{group().count}</Text>
                      <Icon name={foldedGroups()[groupKey(host(), group())] ? 'right' : 'up'} size={16} color="muted-foreground" />
                    </View>
                    <Action label={'在' + group().name + '新建终端'} icon="plus" kind="quiet" small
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
                <Text class="px-5 py-4 text-sm text-muted-foreground">已连接，但服务器还没有项目。</Text>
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
            <Text class="text-[17px] font-semibold text-foreground">{props.loading() ? '正在读取…' : props.storageError() ? '主机配置读取失败' : '还没有主机'}</Text>
            <If when={!props.loading() && !props.storageError()}>
              <Text class="text-[13px] text-muted-foreground">连接服务器后，终端会出现在这里。</Text>
            </If>
          </View>
          <If when={!props.loading()}>
            <View class="w-full gap-2">
              {/* 密钥只在还没有设置时给入口；设置过后由设置里的 SSH 密钥页管理。 */}
              <If when={!props.storageError() && !props.hasKey()}>
                <Action label="SSH 密钥" wide testID="setup-ssh" onPress={() => props.navigate({ name: 'ssh' })} />
              </If>
              <If when={!props.storageError()}>
                <Action label="添加主机" kind="primary" wide testID="setup-host" onPress={() => props.edit()} />
              </If>
              <If when={props.storageError()}><Action label="重试" wide onPress={props.reload} /></If>
            </View>
          </If>
        </View>
      </If>
      <If when={props.hosts().length > 0 && sections().length === 0}>
        <Text class="px-5 py-8 text-base text-muted-foreground">没有匹配的主机、项目或终端</Text>
      </If>
    </Scroll>
    {/* 搜索按钮停在右下角，点开后向左展开成输入条；宽度变化用布局动画过渡。 */}
    <View ref={node => { searchBar = node; }} class="flex-row items-center overflow-hidden border border-border bg-card"
      style={{ position: 'absolute', right: 16, bottom: 16 + keyboardLift(), height: 48, zIndex: 5,
        width: searching() ? Math.max(48, pageWidth() - 32) : 48, borderRadius: 24 }}>
      <If when={searching()} else={
        <Button testID="open-search" accessibilityLabel="搜索主机、项目或终端" onPress={() => { animateSearch(); searching.set(true); }}
          class="size-12 items-center justify-center rounded-full active:bg-muted focus-visible:outline-2 focus-visible:outline-ring">
          <Icon name="search" color="foreground" />
        </Button>
      }>
        <View class="flex-1 h-full flex-row items-center gap-2 pl-3.5 pr-1">
          <Icon name="search" size={18} color="muted-foreground" />
          <Input testID="project-search" autoFocus accessibilityLabel="搜索主机、项目或终端" value={query()}
            placeholder="搜索主机、项目或终端" autoCapitalize="none" autoCorrect={false}
            onChange={event => query.set(event.value)}
            class="flex-1 text-[15px] text-foreground placeholder:text-muted-foreground" />
          <Action label="关闭搜索" icon="close" kind="quiet" small onPress={closeSearch} />
        </View>
      </If>
    </View>
    <Panel open={sorting()} title="调整顺序" onClose={() => sorting.set(false)} scrollable={!sortingDrag()}>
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
      <PanelRow title="编辑主机" action="" onPress={() => { const host = hostMenu(); hostMenu.set(null); if (host) props.edit(host); }} />
      <PanelRow title="排序" action="" onPress={() => { hostMenu.set(null); sorting.set(true); }} />
      <If when={hostMenu() ? props.connectionOf(hostMenu()!) === 'online' : false}>
        <PanelRow title="新建项目" action="" onPress={() => {
          const host = hostMenu();
          hostMenu.set(null);
          if (host) props.newProject(host);
        }} />
      </If>
      <If when={hostMenu() ? props.connectionOf(hostMenu()!) !== 'idle' : false}>
        <PanelRow title="断开连接" action="" danger onPress={() => { const host = hostMenu(); hostMenu.set(null); if (host) props.disconnect(host); }} />
      </If>
      <PanelRow title="删除主机" action="" danger onPress={() => { const host = hostMenu(); hostMenu.set(null); if (host) props.remove(host); }} />
    </Panel>
    <Panel open={!!entryMenu()} title={entryMenu() ? entryMenu()!.entry.title : ''} onClose={() => entryMenu.set(null)}>
      <PanelRow title="关闭终端" action="" danger onPress={() => {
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
      <Field label="服务器地址" testID="host-address" value={draft().address} placeholder="用户名@主机" onChange={value => props.update('address', value)} />
    </View>
    <View class="flex-row gap-3 items-end">
      <Field class="w-24" label="端口" testID="host-port" numeric value={draft().port} onChange={value => props.update('port', value)} />
      <View class="flex-1 min-w-0 gap-2">
        <Text class="text-sm text-muted-foreground">服务器系统</Text>
        <RadioGroup axis="horizontal" accessibilityLabel="服务器系统" class="flex-row gap-5">
          <Radio checked={!draft().windows} onChange={() => props.update('windows', false)} class="flex-row h-12 items-center gap-2">
            <View class={'size-[18px] items-center justify-center rounded-full border ' + (draft().windows ? 'border-input' : 'border-primary')}>
              <View class={'size-2.5 rounded-full ' + (draft().windows ? 'bg-transparent' : 'bg-primary')} />
            </View>
            <Text class="text-[15px] text-foreground">Linux</Text>
          </Radio>
          <Radio checked={draft().windows} onChange={() => props.update('windows', true)} class="flex-row h-12 items-center gap-2">
            <View class={'size-[18px] items-center justify-center rounded-full border ' + (draft().windows ? 'border-primary' : 'border-input')}>
              <View class={'size-2.5 rounded-full ' + (draft().windows ? 'bg-primary' : 'bg-transparent')} />
            </View>
            <Text class="text-[15px] text-foreground">Windows</Text>
          </Radio>
        </RadioGroup>
      </View>
    </View>
    <View class="gap-1.5">
      <Field label="别名（选填）" value={draft().alias} onChange={value => props.update('alias', value)} />
    </View>
    <Switch checked={draft().auto} onChange={event => props.update('auto', event.checked)} class="flex-row-reverse items-center justify-between gap-3 min-h-11 focus-visible:outline-2 focus-visible:outline-ring"
      trackClass="w-11 h-6 rounded-full bg-secondary checked:bg-primary" thumbClass="w-5 h-5 m-0.5 rounded-full bg-foreground checked:bg-primary-foreground checked:translate-x-5">
      <Text class="text-[15px] text-foreground">启动时自动连接</Text>
    </Switch>
    <Button onPress={() => advanced.set(!advanced())} class="flex-row items-center min-h-11">
      <Text class="flex-1 text-[15px] text-muted-foreground">高级设置</Text>
      <Icon name={advanced() ? 'down' : 'right'} size={16} />
    </Button>
    <If when={advanced()}>
      <Field label="Kero 可执行文件路径" mono value={draft().binary} placeholder="留空自动查找" onChange={value => props.update('binary', value)} />
    </If>
    <View class="flex-1" />
    <View class="gap-2">
      <Action label={draft().id ? '保存修改' : '添加主机'} testID="save-host" kind="primary" wide disabled={props.busy()} onPress={props.save} />
      <If when={!!draft().id}><Action label="删除主机" kind="danger" wide disabled={props.busy()} onPress={() => props.remove()} /></If>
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
    <Field label="终端名称" testID="session-name" value="" onChange={name.set} />
    <Field label="工作目录" testID="session-dir" mono value={directory()} placeholder="留空使用服务器默认目录" onChange={directory.set} />
    <Field label="命令" testID="session-command" mono value="" placeholder="留空使用默认 Shell" onChange={command.set} />
    <View class="gap-2">
      <Text class="text-[12.5px] text-muted-foreground">参数</Text>
      <Each of={args()} key="index">
        {(arg, index) => <View class="flex-row items-center gap-2">
          <Input testID={'session-arg-' + index()} defaultValue={arg()} onChange={event => editArg(index(), event.value)}
            autoCapitalize="none" autoCorrect={false} accessibilityLabel={'参数 ' + (index() + 1)}
            class="flex-1 min-h-12 rounded-lg border border-input focus:border-ring px-3 text-[15px] font-mono text-foreground" />
          <Action label={'删除参数 ' + (index() + 1)} icon="close" kind="quiet" small onPress={() => dropArg(index())} />
        </View>}
      </Each>
      <Button onPress={addArg} accessibilityLabel="添加参数" class="flex-row items-center gap-1.5 min-h-10 px-1">
        <Icon name="plus" size={16} color="primary" />
        <Text class="text-[15px] text-primary">添加参数</Text>
      </Button>
    </View>
    <View class="flex-1" />
    <Action label="创建并打开" kind="primary" wide disabled={props.busy()} onPress={() => props.createSession(name(), directory(), argv())} />
  </Scroll>;
}

export function NewProjectPage(props: Ctx) {
  const name = signal('');
  const directory = signal('');
  return <Scroll class="flex-1 min-h-0" contentClass="px-5 pb-5 gap-4">
    <Field label="项目名称" testID="project-name" value="" onChange={name.set} />
    <Field label="目录" testID="project-dir" mono value={directory()} placeholder="~/code/project" onChange={directory.set} />
    <Hint>目录需要在服务器上已存在。</Hint>
    <View class="flex-1" />
    <Action label="创建项目" kind="primary" wide disabled={props.busy() || !name().trim() || !directory().trim()}
      onPress={() => props.createProject(name().trim(), directory().trim())} />
  </Scroll>;
}

export function SshPage(props: { onSaved?(): void }) {
  const publicKey = signal('');
  const fingerprint = signal('');
  const privateKey = signal('');
  const busy = signal(false);
  const error = signal('');
  const copied = signal(false);
  const generation = signal(0);
  async function identity(operation: 'get' | 'import' | 'generate') {
    if (busy()) return;
    busy.set(true);
    try {
      const result = await call<{ publicKey: string; fingerprint: string }>('identity', { operation, privateKey: operation === 'import' ? privateKey() : '' });
      publicKey.set(result.publicKey);
      fingerprint.set(result.fingerprint);
      privateKey.set('');
      copied.set(false);
      if (operation !== 'get') { generation.update(value => value + 1); props.onSaved?.(); }
      error.set('');
    } catch (failure) { error.set(String(failure)); }
    finally { busy.set(false); }
  }
  async function copy() {
    try {
      await Clipboard.writeText(publicKey());
      copied.set(true);
      error.set('');
    } catch (failure) { error.set(String(failure)); }
  }
  void identity('get');
  return <Scroll class="flex-1 min-h-0" contentClass="px-5 pb-5 gap-4">
    <If when={error()}><Text class="text-sm text-destructive">{error()}</Text></If>
    <Text class="text-[15px] text-foreground">本机公钥</Text>
    <If when={publicKey()} else={<Hint>{busy() ? '正在读取…' : '尚无密钥'}</Hint>}>
      <View class="gap-2 rounded-lg border border-border bg-card p-3">
        <Text class="text-[11.5px] font-mono text-muted-foreground" style={{ numberOfLines: 1 }}>{fingerprint() || '指纹不可用'}</Text>
        <Text class="text-[12.5px] font-mono leading-[19px] text-foreground">{publicKey()}</Text>
      </View>
      <Hint>将公钥加入服务器对应用户的 authorized_keys。</Hint>
      <Action label={copied() ? '已复制' : '复制公钥'} kind="primary" wide onPress={() => { void copy(); }} />
    </If>
    <View class="h-px bg-border" />
    <Text class="text-[15px] text-foreground">管理密钥</Text>
    <Action label={publicKey() ? '重新生成密钥对' : '生成密钥对'} wide disabled={busy()} onPress={() => { void identity('generate'); }} />
    <Each of={[generation()]}>{() => <Field label="导入无口令私钥" testID="private-key" multiline mono value=""
      placeholder="粘贴 OpenSSH / PEM 私钥内容" onChange={privateKey.set} />}</Each>
    <Action label="导入并保存" wide disabled={busy() || !privateKey().trim()} onPress={() => { void identity('import'); }} />
    <Hint>私钥仅保存在本机，卸载应用时会被清除。</Hint>
  </Scroll>;
}

/** 从左侧滑出的设置抽屉：添加主机、密钥和外观的入口。 */
export function SettingsDrawer(props: Ctx & { open: boolean; onClose(): void }) {
  const row = 'flex-row items-center gap-3 min-h-12 rounded-lg px-2 active:bg-muted focus-visible:outline-2 focus-visible:outline-ring';
  return <Sheet open={props.open} side="left" accessibilityLabel="设置"
    onOpenChange={event => { if (!event.open) props.onClose(); }}
    backdropClass="bg-overlay"
    popupClass="bg-card h-full w-[280px] gap-1 border-r border-border px-4 pt-[calc(16px+env(safe-area-inset-top))] pb-[calc(16px+env(safe-area-inset-bottom))]">
    <View class="flex-row items-center gap-2 h-11">
      <Text role="header" class="flex-1 min-w-0 text-lg text-foreground">设置</Text>
      <Action label="关闭设置" kind="quiet" icon="close" onPress={props.onClose} />
    </View>
    <View class="gap-0.5 pt-2">
      <Button testID="add-host" disabled={props.loading() || props.storageError()} onPress={() => { props.onClose(); props.edit(); }}
        class={row + ' disabled:opacity-40'}>
        <Icon name="plus" size={18} />
        <Text class="flex-1 text-[15px] text-foreground">添加主机</Text>
        <Icon name="right" size={16} />
      </Button>
      <Button testID="drawer-ssh" onPress={() => { props.onClose(); props.navigate({ name: 'ssh' }); }} class={row}>
        <Icon name="key" size={18} />
        <Text class="flex-1 text-[15px] text-foreground">SSH 密钥</Text>
        <Icon name="right" size={16} />
      </Button>
      <Button onPress={() => { props.onClose(); props.navigate({ name: 'appearance' }); }} class={row}>
        <Icon name="sliders" size={18} />
        <Text class="flex-1 text-[15px] text-foreground">外观</Text>
        <Icon name="right" size={16} />
      </Button>
    </View>
  </Sheet>;
}

export function TerminalPanel(props: { open: boolean; entries: Entry[]; current: string; onClose(): void; onOpen(entry: Entry): void }) {
  return <Panel open={props.open} title="切换终端" onClose={props.onClose}>
    <Each of={props.entries} key={entry => entry.pane.id}>
      {entry => <PanelRow title={entry().title} icon={<StatusIcon status={entry().status} unread={entry().unread} />}
        action={entry().pane.id === props.current ? '当前' : sessionStatus(entry().status)}
        selected={entry().pane.id === props.current} onPress={() => { props.onClose(); props.onOpen(entry()); }} />}
    </Each>
  </Panel>;
}

export function AppearancePage(props: Ctx) {
  const appearances: { mode: AppearanceMode; label: string }[] = [
    { mode: 'system', label: '跟随系统' },
    { mode: 'light', label: '浅色' },
    { mode: 'dark', label: '深色' },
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

export function TrustPage(props: Ctx) {
  const trust = () => props.trust();
  return <Scroll class="flex-1 min-h-0" contentClass="px-5 py-4 gap-4">
    <View class="gap-2 rounded-lg border border-border bg-card p-3">
      <Text class="text-base font-semibold text-foreground">{trust()?.address || ''}</Text>
      <Text class="text-sm font-mono leading-relaxed text-foreground">{trust()?.fingerprint || ''}</Text>
    </View>
    <Hint>{trust()?.changed ? '主机密钥已变化，连接已阻止。请核实服务器。' : '首次连接。请在电脑上核对 SSH 主机的 SHA256 公钥指纹，一致后继续。'}</Hint>
    <Action label="信任此主机并连接" kind="primary" wide disabled={!trust() || trust()!.changed} onPress={props.trustHost} />
  </Scroll>;
}