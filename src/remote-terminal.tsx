import { errorText, tr } from './language';
import { Buffer } from 'buffer';
import { TerminalOutput } from 'backend';
import { Clipboard, cleanup, effect, Keyboard, keyboardFrame, Picker, safeArea, Scroll, signal, Storage, Text, token as tokenValue, View,
  AnimatedValue, Easing, type Signal, type InputRef, type ViewRef, type ScrollRef, type GestureResponderEvent, type Bounds } from 'nsh';
import { Carousel, CarouselContent, CarouselItem, Input, Terminal, type TerminalRef } from 'nsh/base';
import { call, onEvent } from './connection';
import { Action, Icon } from './ui';
import { terminalTheme } from './terminal-theme';
import { insertImagePath, uploadImage } from './image-upload';
import { TerminalProtocol } from './terminal-protocol';
import { TerminalScroll } from './terminal-scroll';
import { defaultLayout, displayLabel, keyPages, move, parseLayout, serializeLayout, stroke, type KeyLayout } from './terminal-keys';

let nextToken = 0;
const keysKey = 'kero.terminal.keys.v1';

export function RemoteTerminal(props: { host: string; pane: string; epoch: number; draft: Signal<string>; onReattach(): void }) {
  const token = ++nextToken;
  const error = signal('');
  const fontSize = signal(13);
  const draft = props.draft;
  const composing = signal(false);
  const generation = signal(0);
  const uploading = signal(false);
  const paneHeight = signal(0);
  let draftInput: InputRef | undefined;
  let selection: { start: number; end: number } | undefined;
  let nextSelection: number | undefined;
  let uploadController: AbortController | undefined;
  const decoder = new TextDecoder();
  let terminal: TerminalRef | undefined;
  const ready = signal(false);
  // 草稿框随内容长高，三行起换成两行布局，最多八行。
  // 草稿框的高度按实测的行高算：一行多高由输入框第一次回报决定，不再假设 20。
  const draftHeight = signal(0);
  const unit = signal(0);
  const expanded = signal(false);
  // 全屏草稿：展开时从底部滑上来，收起时滑回去再卸载。
  const sheetShown = signal(false);
  const sheetSlide = new AnimatedValue(0);
  const sheetFade = new AnimatedValue(0);
  const panel = signal(false);
  const modifier = signal('');
  const keys = signal<KeyLayout>(defaultLayout());
  const editing = signal(false);
  const page = signal(0);
  // 一行 10 个键，宽度按实际可用宽度算，窄屏也不切边。
  const gridWidth = signal(0);
  const keyW = () => {
    const width = gridWidth() || 372;
    return Math.max(24, Math.min(40, Math.floor((width - 8 - 27) / 10)));
  };
  const lines = () => unit() ? Math.max(1, Math.round(draftHeight() / unit())) : 1;
  const grown = () => lines() >= 3;
  // 上下内边距各 10，加 2 边框、留 1 像素余量，避免单行时差一点就能拖动。
  const boxHeight = () => Math.ceil(Math.min(Math.max(draftHeight(), unit() || 20), 8 * (unit() || 20))) + 23;
  const locked = () => !ready() || editing();
  void Storage.getItem(keysKey).then(raw => keys.set(parseLayout(raw))).catch(() => {});
  function saveKeys(next: KeyLayout) { keys.set(next); void Storage.setItem(keysKey, serializeLayout(next)).catch(report); }
  function togglePanel() {
    const open = !panel();
    panel.set(open);
    if (!open) { editing.set(false); modifier.set(''); }
    // 面板是用来按快捷键的，键盘让开位置；收起后再回到输入框。
    if (open) Keyboard.dismiss();
    else requestAnimationFrame(() => draftInput?.focus());
  }
  // 面板和键盘不同时出现：键盘一弹起就收起面板。
  let lastKeyboard = keyboardFrame().height;
  effect(() => {
    const height = keyboardFrame().height;
    const opened = height > 0 && lastKeyboard === 0;
    lastKeyboard = height;
    if (opened && panel()) { panel.set(false); editing.set(false); }
  });
  function openEditor() {
    panel.set(false);
    editing.set(false);
    sheetSlide.set(900);
    sheetFade.set(0);
    sheetShown.set(true);
    expanded.set(true);
    void sheetSlide.timing(0, { duration: 260, easing: Easing.out(Easing.cubic) });
    void sheetFade.timing(1, { duration: 200 });
  }
  function closeEditor() {
    expanded.set(false);
    selection = undefined;
    draftHeight.set(0);
    // 键盘这时还开着：先把焦点交回底部输入框，面板卸载时键盘就不会掉一下再弹回来。
    generation.update(value => value + 1);
    requestAnimationFrame(() => draftInput?.focus());
    void Promise.all([
      sheetSlide.timing(900, { duration: 220, easing: Easing.in(Easing.cubic) }),
      sheetFade.timing(0, { duration: 180 }),
    ]).then(() => { if (!expanded()) sheetShown.set(false); });
  }
  function press(label: string) {
    const text = stroke(label);
    if (text) key(text);
  }
  // 管理模式下点键就是把它（或修饰键 + 它）加进快捷栏。
  function addToBar(label: string) {
    if (keys().bar.includes(label)) return;
    saveKeys({ ...keys(), bar: [...keys().bar, label] });
    // 新键加在快捷条末尾：等它排好版再滚到底（滚过头会被内容夹住）；
    // 排一次版前拿到的宽度还是旧的，所以再补一次，保证停在最右。
    const scrollToEnd = () => barScrollRef?.scrollTo({ x: barContentWidth + 1000, animated: true });
    setTimeout(scrollToEnd, 50);
    setTimeout(scrollToEnd, 320);
  }
  function removeFromBar(label: string) {
    saveKeys({ ...keys(), bar: keys().bar.filter(item => item !== label) });
  }
  function tapKey(label: string) {
    const mod = modifier();
    modifier.set('');
    if (editing()) { addToBar(mod ? mod + '+' + label : label); return; }
    const text = stroke(label, mod);
    if (text) key(text);
  }
  function toggleEditing() {
    if (!editing()) Keyboard.dismiss();
    editing.set(!editing());
    modifier.set('');
  }
  // 刚拖完的那一下不要当成点击。
  let draggedAt = 0;
  // 管理模式下按住修饰键 320ms 拿起，跟快捷条一样拖：短划交给滚动，拿起后才换位。
  const modBounds: Bounds[] = [];
  const modShift = new AnimatedValue(0);
  const draggingMod = signal('');
  let modHold = 0;
  let modPress: { label: string; index: number; grab: number; last: number; x: number } | undefined;
  function cancelModDrag() {
    if (modHold) { clearTimeout(modHold); modHold = 0; }
    modPress = undefined;
  }
  function settleMod() {
    if (!modPress || !draggingMod()) return;
    let target = modPress.index, best = Infinity;
    modBounds.forEach((bounds, index) => {
      const distance = Math.abs(bounds.origin.x + bounds.size.width / 2 - modPress!.x);
      if (distance < best) { best = distance; target = index; }
    });
    if (target !== modPress.index) {
      saveKeys({ ...keys(), mods: move(keys().mods, modPress.index, target) });
      modPress.index = target;
    }
    const bounds = modBounds[modPress.index];
    if (bounds) modShift.set(modPress.x - (bounds.origin.x + modPress.grab));
  }
  function holdMod(label: string, index: number, event: GestureResponderEvent) {
    if (!editing()) return;
    const bounds = modBounds[index];
    modPress = { label, index, grab: event.locationX, last: event.pageX, x: (bounds ? bounds.origin.x : 0) + event.locationX };
    modHold = setTimeout(() => {
      modHold = 0;
      if (!modPress) return;
      draggedAt = Date.now();
      modShift.set(0);
      draggingMod.set(label);
    }, 320);
  }
  function moveMod(pageX: number) {
    if (!modPress) return;
    const step = pageX - modPress.last;
    if (!draggingMod()) {
      // 还没拿起就先划：交给这一行滚动。
      if (Math.abs(step) > 8) cancelModDrag();
      return;
    }
    modPress.last = pageX;
    modPress.x += step;
    settleMod();
  }
  function releaseMod() {
    const label = draggingMod();
    cancelModDrag();
    if (!label) return;
    draggedAt = Date.now();
    void modShift.timing(0, { duration: 140 }).then(() => {
      if (draggingMod() !== label) return;
      modShift.set(0);
      draggingMod.set('');
    });
  }
  // 快捷条：长按 320ms 才拿起，短划照常滚动。拿起后按键跟手移动，越过哪一格的中心就换到哪一格。
  const barBounds: Bounds[] = [];
  const dragX = new AnimatedValue(0);
  const dragging = signal('');
  let holdTimer = 0;
  let chipDrag: { label: string; index: number; grab: number; last: number; pointer: number; moved: boolean } | undefined;
  // 拖到快捷条边缘时自动滚，手指按着的那一格随内容一起走。
  let barScrollX = 0, barWidth = 1, barContentWidth = 0, chipScrollFrame = 0;
  let barScrollRef: ScrollRef | undefined;
  function cancelHold() {
    if (holdTimer) { clearTimeout(holdTimer); holdTimer = 0; }
    if (chipScrollFrame) cancelAnimationFrame(chipScrollFrame);
    chipScrollFrame = 0;
    chipDrag = undefined;
  }
  function settleChip() {
    if (!chipDrag || !dragging()) return;
    let target = chipDrag.index, best = Infinity;
    barBounds.forEach((bounds, index) => {
      const distance = Math.abs(bounds.origin.x + bounds.size.width / 2 - chipDrag!.pointer);
      if (distance < best) { best = distance; target = index; }
    });
    if (target !== chipDrag.index) {
      saveKeys({ ...keys(), bar: move(keys().bar, chipDrag.index, target) });
      chipDrag.index = target;
    }
    const bounds = barBounds[chipDrag.index];
    if (bounds) dragX.set(chipDrag.pointer - (bounds.origin.x + chipDrag.grab));
  }
  function autoScrollChips() {
    chipScrollFrame = 0;
    if (!chipDrag || !chipDrag.moved || !dragging()) return;
    const left = chipDrag.pointer - barScrollX;
    const right = barScrollX + barWidth - chipDrag.pointer;
    const step = left < 32 ? -8 : right < 32 ? 8 : 0;
    if (step && chipDrag) {
      const next = Math.max(0, Math.min(Math.max(0, barContentWidth - barWidth), barScrollX + step));
      const delta = next - barScrollX;
      if (delta) {
        barScrollX = next;
        barScrollRef?.scrollTo({ x: next, animated: false });
        chipDrag.pointer += delta;
        settleChip();
      }
    }
    chipScrollFrame = requestAnimationFrame(autoScrollChips);
  }
  function holdChip(label: string, index: number, event: GestureResponderEvent) {
    if (!editing()) return;
    const bounds = barBounds[index];
    chipDrag = { label, index, grab: event.locationX, last: event.pageX, pointer: (bounds ? bounds.origin.x : 0) + event.locationX, moved: false };
    holdTimer = setTimeout(() => {
      holdTimer = 0;
      if (!chipDrag) return;
      draggedAt = Date.now();
      dragX.set(0);
      dragging.set(label);
      chipScrollFrame = requestAnimationFrame(autoScrollChips);
    }, 320);
  }
  function moveChip(pageX: number) {
    if (!chipDrag) return;
    const step = pageX - chipDrag.last;
    if (!dragging()) {
      // 还没拿起就先划：交给 Scroll 滚。
      if (Math.abs(step) > 8) cancelHold();
      return;
    }
    chipDrag.last = pageX;
    chipDrag.pointer += step;
    if (step) chipDrag.moved = true;
    settleChip();
  }
  function releaseChip() {
    const label = dragging();
    cancelHold();
    if (!label) return;
    draggedAt = Date.now();
    void dragX.timing(0, { duration: 140 }).then(() => {
      if (dragging() !== label) return;
      dragX.set(0);
      dragging.set('');
    });
  }
  let disposed = false;
  let cols = 80, rows = 24;
  let lastResizeNudge = 0;
  let terminalWidth = 1, terminalHeight = 1;
  let surface: ViewRef | undefined;
  let terminalX = 0, terminalY = 0;
  let wheelCol = 1, wheelRow = 1;
  const scroll = new TerminalScroll();
  let scrollFrame = 0;
  let outputFrame = 0;
  let pendingOutput = '';
  function flushOutput() {
    if (outputFrame) cancelAnimationFrame(outputFrame);
    outputFrame = 0;
    const data = pendingOutput;
    pendingOutput = '';
    if (data && !disposed) {
      try { terminal?.write(data); } catch (failure) { report(failure); }
    }
  }
  function stopScroll() { if (scrollFrame) cancelAnimationFrame(scrollFrame); scrollFrame = 0; }
  function scheduleScroll() {
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0;
      if (disposed || !ready() || !protocol.mouseEnabled) return;
      const { count, active } = scroll.tick(Date.now(), (fontSize() + 5) / 3);
      if (count) key(protocol.wheel(count > 0, wheelCol, wheelRow).repeat(Math.abs(count)));
      if (active || count) scheduleScroll();
    });
  }
  const protocol = new TerminalProtocol(data => { void send('input', { data }).catch(report); });
  // 主题或系统外观变化后把新配色发给远端，已打开的程序立即换色。
  let attached = false;
  effect(() => {
    const frame = Buffer.from(terminalTheme()).toString('base64');
    if (attached) void send('theme', { data: frame }).catch(report);
  });
  function send(method: string, params: object) {
    return call(method, { ...params, host: props.host, token });
  }
  function report(failure: unknown) { if (!disposed) error.set(String(failure)); }
  onEvent(event => {
    if (disposed || event.host !== props.host || event.epoch !== props.epoch || event.token !== token) return;
    if (event.type === 'terminal-output' && typeof event.data === 'string') {
      ready.set(true);
      try {
        const data = decoder.decode(Buffer.from(event.data, 'base64'), { stream: true });
        protocol.feed(data);
        pendingOutput += data;
        if (pendingOutput.length >= 64 * 1024) flushOutput();
        else if (!outputFrame) outputFrame = requestAnimationFrame(flushOutput);
      } catch (failure) { report(failure); return; }
      void send('ack', { id: event.id }).catch(report);
    }
    if (event.type === 'terminal-size' && ready()) {
      // 宿主把 pane 改成了别的宽度（桌面端接管过）：把尺寸拿回手机这侧的。
      // 远端按别的宽度画出来的边框行，在这边会被折成两条，输入框就成了四条线。
      if (Number(event.cols) !== cols || Number(event.rows) !== rows) {
        const now = Date.now();
        if (now - lastResizeNudge > 500) {
          lastResizeNudge = now;
          void send('resize', { cols, rows }).catch(report);
        }
      }
    }
    if (event.type === 'terminal-end') { flushOutput(); ready.set(false); uploadController?.abort(); error.set(tr('终端已断开', 'Terminal disconnected')); }
  });
  // 离开终端页时输入框随组件卸载：焦点没了但系统键盘还挂着，这里一并收起。
  cleanup(() => { disposed = true; cancelHold(); cancelModDrag(); stopScroll(); if (outputFrame) cancelAnimationFrame(outputFrame); pendingOutput = ''; ready.set(false); uploadController?.abort(); Keyboard.dismiss(); void send('detach', {}).catch(() => {}); });
  async function attach(ref: TerminalRef) {
    terminal = ref;
    try {
      await send('attach', { pane: props.pane });
      if (disposed) { await send('detach', {}); return; }
      ready.set(true);
      await send('theme', { data: Buffer.from(terminalTheme()).toString('base64') });
      attached = true;
      await send('resize', { cols, rows });
      await send('claim', {});
    } catch (failure) { report(failure); }
  }
  async function sendDraft(text = draft(), keepKeyboard = false) {
    if (!ready() || composing()) return;
    try {
      await send('input', { data: text || '\r' });
      if (disposed) return;
      draft.set('');
      draftHeight.set(0);
      selection = undefined;
      generation.update(value => value + 1);
      // 键盘还开着就把焦点交回重挂后的输入框，键盘不收起，退格才能继续发给远端。
      if (keepKeyboard && keyboardFrame().height > 0) draftInput?.focus();
    } catch (failure) { report(failure); }
  }
  function key(data: string) {
    if (ready()) void send('input', { data }).catch(report);
  }
  function scrollTerminal(event: GestureResponderEvent) {
    scroll.move(event.pageY, Date.now());
    scheduleScroll();
  }
  async function paste() {
    try {
      const text = await Clipboard.readText();
      if (text) key(text);
    } catch (failure) { report(failure); }
  }
  async function attachImages() {
    if (!ready() || uploading() || composing()) return;
    const controller = new AbortController();
    uploadController = controller;
    uploading.set(true);
    error.set('');
    try {
      const images = await Picker.pickImages({ multiple: true, limit: 4, maxDimension: 2048, quality: .85 });
      if (images.length > 4) throw new Error(tr('每次最多选择 4 张图片', 'Select up to 4 images at a time'));
      for (const image of images) {
        if (disposed || controller.signal.aborted) return;
        const path = await uploadImage(image.file, props.host, token, controller.signal);
        if (disposed || !ready()) return;
        const inserted = insertImagePath(draft(), path, selection);
        draft.set(inserted.text);
        selection = { start: inserted.cursor, end: inserted.cursor };
        nextSelection = inserted.cursor;
        generation.update(value => value + 1);
        draftInput?.focus();
      }
    } catch (failure) { report(failure); }
    finally {
      if (uploadController === controller) uploadController = undefined;
      if (!disposed) uploading.set(false);
    }
  }
  const ring = () => tokenValue('primary');
  function Chip(props: { label: string; index: number }) {
    return <View testID={'bar-' + props.label} accessibilityLabel={tr('快捷 ', 'Shortcut ') + props.label}
      onLayout={event => {
        barBounds[props.index] = event.bounds;
        // 换位后按键的布局变了，位移跟着补到新位置，手指按住的那一格才不跳。
        if (chipDrag && chipDrag.label === props.label) dragX.set(chipDrag.pointer - (event.bounds.origin.x + chipDrag.grab));
      }}
      onTouchStart={event => holdChip(props.label, props.index, event)}
      onTouchMove={event => moveChip(event.pageX)}
      onTouchEnd={releaseChip}
      onTouchCancel={releaseChip}
      onPress={() => {
        if (!editing()) { press(props.label); return; }
        if (Date.now() - draggedAt < 300) return;
        removeFromBar(props.label);
      }}
      class="relative h-10 min-w-8 shrink-0 items-center justify-center rounded-lg border border-border bg-card px-2 active:bg-muted"
      style={dragging() === props.label ? { transform: [{ translateX: dragX }, { scale: 1.04 }], boxShadow: '0 3px 8px #00000026', zIndex: 1 } : undefined}>
      <Text class="text-[12.5px] font-mono text-foreground" style={{ numberOfLines: 1 }}>{displayLabel(props.label)}</Text>
      <If when={editing()}>
        <View class="absolute size-[14px] items-center justify-center rounded-full bg-muted-foreground" style={{ right: -4, top: -4 }}>
          <Icon name="close" size={9} color="primary-foreground" />
        </View>
      </If>
    </View>;
  }
  // 面板上的一格键：34 宽、40 高，触控区用 hitSlop 补回 40。
  function KeyCell(props: { label: string }) {
    return <View testID={'key-' + props.label} accessibilityLabel={tr('按键 ', 'Key ') + props.label}
      onPress={() => tapKey(props.label)} hitSlop={3}
      class="relative h-10 items-center justify-center rounded-lg border border-border bg-card active:bg-muted"
      style={{ width: keyW() }}>
      <Text class={'font-mono text-foreground ' + (keyW() >= 30 ? 'text-[12.5px]' : 'text-[11px]')} style={{ numberOfLines: 1 }}>{props.label}</Text>
      {/* 管理模式下快捷栏里已有的键打勾，再点也是这个状态。 */}
      <If when={editing() && keys().bar.includes(props.label)}>
        <View class="absolute size-3 items-center justify-center rounded-full bg-primary"
          style={{ right: -3, top: -3, pointerEvents: 'none' }}>
          <Icon name="check" size={8} color="primary-foreground" />
        </View>
      </If>
    </View>;
  }
  function ModifierKey(props: { label: string; index: number }) {
    const active = () => modifier() === props.label;
    return <View testID={'mod-' + props.label} accessibilityLabel={tr('修饰键 ', 'Modifier ') + props.label}
      onLayout={event => {
        modBounds[props.index] = event.bounds;
        if (modPress && modPress.label === props.label) modShift.set(modPress.x - (event.bounds.origin.x + modPress.grab));
      }}
      onPress={() => {
        if (Date.now() - draggedAt < 300) return;
        modifier.set(active() ? '' : props.label);
      }}
      onTouchStart={event => holdMod(props.label, props.index, event)}
      onTouchMove={event => moveMod(event.pageX)}
      onTouchEnd={releaseMod}
      onTouchCancel={releaseMod}
      class="relative h-10 min-w-14 shrink-0 items-center justify-center rounded-lg border border-border bg-card px-3 active:bg-muted"
      style={draggingMod() === props.label
        ? { borderWidth: 2, borderColor: ring(), transform: [{ translateX: modShift }, { scale: 1.04 }], boxShadow: '0 3px 8px #00000026', zIndex: 1 }
        : active() ? { borderWidth: 2, borderColor: ring() } : undefined}>
      <Text class="text-[13px] font-medium text-foreground">{props.label}</Text>
      <If when={editing()}>
        {/* 管理模式下右上角的拖拽柄：按住左右拖换修饰键顺序。 */}
        <View testID={'grip-' + props.label} accessibilityLabel={tr(`调整 ${props.label} 的顺序`, `Reorder ${props.label}`)}
          class="absolute size-3 items-center justify-center rounded-[3px] bg-primary"
          style={{ right: -4, top: -4, pointerEvents: 'none' }}>
          <Icon name="grip" size={9} color="primary-foreground" />
        </View>
      </If>
    </View>;
  }
  return <View class="flex-1 min-h-0 gap-2 px-3 pt-1"
    style={{ position: 'relative', paddingBottom: Math.max(0, keyboardFrame().height - safeArea().bottom) + 8 }}>
    <If when={error()}>
      <View class="flex-row items-center gap-1.5 pl-1">
        <Icon name="alert" size={14} color="destructive" />
        <Text class="text-[12px] text-destructive" style={{ numberOfLines: 1 }}>{errorText(error())}</Text>
      </View>
    </If>
    <View class="flex-1 min-h-0 overflow-hidden rounded-xl border border-border bg-card p-2.5">
      <View ref={ref => { surface = ref; }} testID="terminal-surface" class="flex-1 min-h-0 overflow-hidden justify-end"
      onLayout={event => { terminalWidth = Math.max(1, event.bounds.size.width); terminalHeight = Math.max(1, event.bounds.size.height);
        // 只有输入区最紧凑时才重新量终端高度：键盘、多行草稿、快捷键面板都只从上面
        // 裁掉可视区，终端本身尺寸不变，远端 pty 不重排、不重画。
        if (keyboardFrame().height === 0 && !panel() && !grown()) paneHeight.set(terminalHeight);
        void surface?.measure().then(frame => { if (frame) { terminalX = frame.pagePosition.x; terminalY = frame.pagePosition.y; } }).catch(report);
      }}
      onStartShouldSetResponderCapture={event => ready() && protocol.mouseEnabled && event.touches.length === 1}
      onResponderGrant={event => { stopScroll(); scroll.start(event.pageY, Date.now());
        // 终端按固定高度贴容器底部，键盘弹起时它的顶边在可见区域之上。
        const height = paneHeight() || terminalHeight;
        const top = terminalY + terminalHeight - height;
        wheelCol = Math.max(1, Math.min(cols, Math.floor((event.pageX - terminalX) / terminalWidth * cols) + 1));
        wheelRow = Math.max(1, Math.min(rows, Math.floor((event.pageY - top) / height * rows) + 1));
        return true;
      }}
      onResponderMove={scrollTerminal}
      onResponderRelease={() => { scroll.release(Date.now()); scheduleScroll(); }}
      onResponderTerminate={stopScroll} onResponderTerminationRequest={() => false}>
      <TerminalOutput class="shrink-0">
        <Terminal ref={ref => { void attach(ref); }} testID="remote-terminal" style={{ height: paneHeight() }}
          class={'bg-card leading-[' + (fontSize() + 5) + 'px]'} accessibilityLabel={tr('远程终端', 'Remote terminal')}
          fontFamily="JetBrainsMono Nerd Font" fontSize={fontSize()} lineHeight={fontSize() + 5} scrollback={5000} cursorClass="bg-foreground/60"
          onData={event => { if (ready()) void send('input', { data: event.data }).catch(report); }}
          onResize={event => { cols = Math.max(2, event.cols); rows = Math.max(1, event.rows);
            if (ready() && paneHeight() > 0) void send('resize', { cols, rows }).catch(report); }} />
      </TerminalOutput>
      </View>
    </View>
    <View class="gap-2">
      <Each of={[generation()]}>{() => {
        const initialDraft = draft();
        return <View class={'flex-row gap-1 items-stretch ' + (ready() && !editing() ? '' : 'opacity-40')}>
          {/* 展开图标在输入框左上，图片在左下；加号和发送在输入框右下的同一行。 */}
          <View class={'shrink-0 w-10 ' + (grown() ? 'justify-between' : 'justify-end')}>
            <If when={grown()}>
              <Action label={tr('展开输入', 'Expand editor')} icon="maximize" kind="quiet" small onPress={openEditor} />
            </If>
            <Action label={uploading() ? tr('上传中…', 'Uploading…') : tr('图片', 'Image')} testID="attach-image" icon="image" kind="quiet" small
              accessibilityLabel={tr('添加图片', 'Add image')} disabled={!ready() || uploading() || composing()} onPress={() => { void attachImages(); }} />
          </View>
          <View class="flex-1 min-w-0">
            <Input ref={ref => { draftInput = ref; if (nextSelection !== undefined) { ref.setSelection(nextSelection); nextSelection = undefined; } }} testID="terminal-draft" accessibilityLabel={tr('本地输入草稿', 'Local draft')}
              defaultValue={initialDraft} multiline readonly={locked()} style={{ height: boxHeight() }}
              onChange={event => { draft.set(event.value); selection = undefined; }} onCompositionChange={event => composing.set(event.composing)}
              onSelectionChange={event => { selection = event; }}
              onContentSizeChange={event => {
                if (!unit() || event.size.height < unit()) unit.set(event.size.height);
                draftHeight.set(event.size.height);
              }}
              onKeyPress={event => { if (event.key === 'Backspace' && !draft() && !composing()) key('\x7f'); }}
              submitBehavior="newline" returnKeyType="default"
              autoCorrect={false} autoCapitalize="none" placeholder={tr('在这里编辑，发送到远端…', 'Type a message or command…')}
              class="w-full rounded-lg border border-input bg-card px-3 py-2.5 text-[14px] font-mono text-foreground placeholder:text-muted-foreground" />
          </View>
          <View class="shrink-0 flex-row items-end gap-1">
            <Action label={tr('快捷键', 'Shortcuts')} icon="plus" kind="quiet" small onPress={togglePanel} />
            <Action label={tr('发送', 'Send')} text={tr('发送', 'Send')} kind="primary" small disabled={!ready() || composing() || editing()} onPress={() => { void sendDraft(draft(), true); }} />
          </View>
        </View>;
      }}</Each>
      <If when={ready()}>
        <Scroll horizontal ref={ref => { barScrollRef = ref; }} class="w-full" scrollable={!dragging()} keyboardShouldPersistTaps="always"
          contentClass="flex-row gap-2 pt-2 pr-2 pb-3"
          onScroll={event => {
            barWidth = event.size.width;
            barContentWidth = event.contentSize.width;
            if (!dragging()) barScrollX = event.offset.x;
          }}>
          <Each of={keys().bar} key={label => label}>{(label, index) => <Chip label={label()} index={index()} />}</Each>
        </Scroll>
      </If>
    </View>
    <If when={panel()}>
      <View class="flex-col w-full gap-2 p-2 bg-secondary rounded-xl overflow-hidden">
        {/* 第一行：修饰键，横向可滑；管理模式下每个键右上角有拖拽柄。 */}
        <Scroll horizontal class="w-full shrink-0" scrollable={!draggingMod()} contentClass="flex-row gap-1.5 py-1">
          <Each of={keys().mods} key={name => name}>{(name, index) => <ModifierKey label={name()} index={index()} />}</Each>
        </Scroll>
        {/* 键区与页码：Carousel 自己跟手滑动、松手吸附，页码点也是它的。 */}
        <Carousel index={page()} onChange={event => page.set(event.index)}
          onLayout={event => gridWidth.set(event.bounds.size.width)}
          accessibilityLabel={tr('快捷键分屏', 'Shortcut pages')} class="w-full shrink-0">
          <CarouselContent>
            <Each of={keyPages} key="index">
              {(rows, index) => <CarouselItem accessibilityLabel={tr(`第 ${index() + 1} 屏`, `Page ${index() + 1}`)} class="w-full px-1">
                <View class="flex-col gap-1 py-0.5">
                  <Each of={rows()} key="index">
                    {row => <View class="flex-row gap-[3px] justify-center">
                      <Each of={row()} key={label => label}>{label => <KeyCell label={label()} />}</Each>
                    </View>}
                  </Each>
                </View>
              </CarouselItem>}
            </Each>
          </CarouselContent>
          <View class="flex-row h-10 w-full items-center justify-between px-0.5">
            {/* 页码只表示当前是第几屏，点了不切换。 */}
            <View class="flex-row items-center gap-1">
              <Each of={keyPages} key="index">
                {(rows, index) => <View class={'size-1.5 rounded-full ' + (page() === index() ? 'bg-primary' : 'bg-muted-foreground/40')} />}
              </Each>
            </View>
            <View testID="toggle-editing" accessibilityLabel={editing() ? tr('完成编辑', 'Done editing') : tr('编辑快捷栏', 'Edit shortcuts')} onPress={toggleEditing}
              class="size-10 items-center justify-center rounded-lg"
              style={editing()
                ? { backgroundColor: ring() }
                : { borderWidth: 1, borderColor: tokenValue('border'), backgroundColor: tokenValue('card') }}>
              <Icon name={editing() ? 'check' : 'pencil'} size={16} color={editing() ? 'primary-foreground' : 'foreground'} />
            </View>
          </View>
        </Carousel>
      </View>
    </If>
    <If when={sheetShown()}>
      {/* 全屏草稿：上圆角露出状态栏，下方遮罩压住页面；进出都带滑动。 */}
      <View style={{ position: 'fixed', top: 0, right: 0, bottom: 0, left: 0, zIndex: 20, backgroundColor: tokenValue('overlay'), opacity: sheetFade }} />
      <View class="bg-card rounded-t-[20px]"
        style={{ position: 'fixed', top: safeArea().top, right: 0, bottom: 0, left: 0, zIndex: 21, transform: [{ translateY: sheetSlide }],
          paddingTop: 6, paddingBottom: Math.max(keyboardFrame().height, safeArea().bottom) + 12, boxShadow: '0 -12px 32px #2F243333' }}>
        <View class="flex-row h-11 items-center px-1">
          <Action label={tr('收起', 'Collapse')} icon="chevronsDown" kind="quiet" small onPress={closeEditor} />
        </View>
        {/* 发送后草稿清空，重挂一次让全屏输入框拿到新内容。 */}
        <Each of={[generation()]}>{() => <Input multiline autoFocus defaultValue={draft()} testID="terminal-editor" accessibilityLabel={tr('全屏草稿', 'Full-screen draft')}
          onChange={event => { draft.set(event.value); selection = undefined; }}
          onCompositionChange={event => composing.set(event.composing)}
          onSelectionChange={event => { selection = event; }}
          submitBehavior="newline" returnKeyType="default"
          autoCorrect={false} autoCapitalize="none" placeholder={tr('在这里编辑，发送到远端…', 'Type a message or command…')}
          style={{ lineHeight: 22 }}
          class="flex-1 bg-card px-4 pt-2.5 text-[14px] font-mono text-foreground placeholder:text-muted-foreground" />}</Each>
        <View class="flex-row h-11 items-center justify-end gap-1 px-4">
          <Action label={uploading() ? tr('上传中…', 'Uploading…') : tr('图片', 'Image')} icon="image" kind="quiet" small accessibilityLabel={tr('添加图片', 'Add image')}
            disabled={!ready() || uploading() || composing()} onPress={() => { void attachImages(); }} />
          <Action label={tr('发送', 'Send')} text={tr('发送', 'Send')} kind="primary" small disabled={!ready() || composing()}
            onPress={() => { void sendDraft(draft(), true).then(closeEditor); }} />
        </View>
      </View>
    </If>
  </View>;
}
