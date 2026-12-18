import { tr } from './language';
import { Animated, AnimatedValue, Canvas, Easing, Path2D, Scroll, Text, token, View, type JSX } from 'nsh';
import { Button, Input, Sheet } from 'nsh/base';

const kinds = {
  primary: 'bg-primary',
  secondary: 'bg-secondary',
  quiet: 'bg-transparent',
  danger: 'bg-transparent border border-border',
};

const labels = {
  primary: 'text-primary-foreground font-semibold',
  secondary: 'text-foreground font-medium',
  quiet: 'text-muted-foreground font-medium',
  danger: 'text-destructive font-medium',
};

// 与设计稿同一套 lucide 图标（每个图标几个 path，逐个描边）。
const paths = {
  globe: ['M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0', 'M2 12h20', 'M12 2a16 16 0 0 1 0 20 16 16 0 0 1 0-20'],
  back: ["m15 18-6-6 6-6"],
  down: ["m6 9 6 6 6-6"],
  up: ["m18 15-6-6-6 6"],
  right: ["m9 18 6-6-6-6"],
  close: ["M18 6 6 18","m6 6 12 12"],
  plus: ["M5 12h14","M12 5v14"],
  search: ["m21 21-4.34-4.34","M3 11a8 8 0 1 0 16 0a8 8 0 1 0 -16 0"],
  image: ["M5 3H19A2 2 0 0 1 21 5V19A2 2 0 0 1 19 21H5A2 2 0 0 1 3 19V5A2 2 0 0 1 5 3Z","M7 9a2 2 0 1 0 4 0a2 2 0 1 0 -4 0","m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"],
  terminal: ["m7 11 2-2-2-2","M11 13h4","M5 3H19A2 2 0 0 1 21 5V19A2 2 0 0 1 19 21H5A2 2 0 0 1 3 19V5A2 2 0 0 1 5 3Z"],
  sliders: ["M10 5H3","M12 19H3","M14 3v4","M16 17v4","M21 12h-9","M21 19h-5","M21 5h-7","M8 10v4","M8 12H3"],
  layers: ["M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z","M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12","M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17"],
  key: ["M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z","M16 7.5a0.5 0.5 0 1 0 1 0a0.5 0.5 0 1 0 -1 0"],
  grip: ["M8 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0","M8 5a1 1 0 1 0 2 0a1 1 0 1 0 -2 0","M8 19a1 1 0 1 0 2 0a1 1 0 1 0 -2 0","M14 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0","M14 5a1 1 0 1 0 2 0a1 1 0 1 0 -2 0","M14 19a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"],
  check: ["M20 6 9 17l-5-5"],
  alert: ["M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0","M12 8L12 12","M12 16L12.01 16"],
  trash: ["M10 11v6","M14 11v6","M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6","M3 6h18","M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"],
  refresh: ["M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8","M21 3v5h-5","M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16","M8 16H3v5"],
  pencil: ["M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z","m15 5 4 4"],
  maximize: ["M15 3h6v6","m21 3-7 7","m3 21 7-7","M9 21H3v-6"],
  chevronsDown: ["m7 6 5 5 5-5","m7 13 5 5 5-5"],
  power: ["M12 2v10","M18.36 6.64a9 9 0 1 1-12.73 0"],
};

const buttonFeedback = 'focus-visible:outline-2 focus-visible:outline-ring transition-colors duration-150 motion-reduce:duration-0';

export type ActionKind = keyof typeof kinds;
type IconColor = 'foreground' | 'muted-foreground' | 'primary-foreground' | 'primary' | 'working' | 'waiting' | 'destructive';

export function Icon(props: { name: keyof typeof paths; size?: number; color?: IconColor }) {
  const size = props.size || 20;
  return <Canvas class="shrink-0" style={{ pointerEvents: 'none', width: size, height: size }} accessibilityElementsHidden draw={(cx, box) => {
    cx.scale(box.width / 24, box.height / 24);
    cx.lineWidth = 2;
    cx.lineCap = 'round';
    cx.lineJoin = 'round';
    cx.strokeStyle = token(props.color ?? 'muted-foreground');
    for (const shape of paths[props.name]) cx.stroke(new Path2D(shape));
  }} />;
}

export function Action(props: { label: string; text?: string; onPress(): void; kind?: ActionKind; wide?: boolean; small?: boolean;
  icon?: keyof typeof paths; iconSize?: number; iconColor?: IconColor; disabled?: boolean; testID?: string; accessibilityLabel?: string }) {
  const kind = props.kind || 'secondary';
  // Two heights, as on the desktop: 44px for stand-alone actions, 40px inside rows and bars.
  const size = props.icon ? (props.small ? 'size-10 shrink-0' : 'size-11 shrink-0')
    : props.small ? 'min-h-10 px-3.5' : 'min-h-11 px-4';
  return <Button accessibilityLabel={props.accessibilityLabel ?? props.label} testID={props.testID} disabled={props.disabled} onPress={props.onPress}
    class={`${size} rounded-lg items-center justify-center disabled:opacity-40 ${buttonFeedback} ${props.wide ? 'w-full' : ''} ${kinds[kind]} ${kind === 'quiet' ? 'active:bg-muted' : 'active:opacity-80'}`}>
    {props.icon ? <Icon name={props.icon} size={props.iconSize} color={props.iconColor ?? (kind === 'primary' ? 'primary-foreground' : undefined)} /> :
      <Text class={`text-sm ${labels[kind]}`}>{props.text ?? props.label}</Text>}
  </Button>;
}

// 状态标记的两种动画：转动的弧和呼吸的点。第一次画到时启动，之后由 UI 线程自己跑。
const markSpin = new AnimatedValue(0);
const markPulse = new AnimatedValue(0);
let markMotionStarted = false;
function startMarkMotion() {
  if (markMotionStarted) return;
  markMotionStarted = true;
  Animated.loop(Animated.timing(markSpin, { toValue: Math.PI * 2, duration: 1100, easing: Easing.linear })).start();
  Animated.loop(Animated.sequence([
    Animated.timing(markPulse, { toValue: 1, duration: 700, easing: Easing.inOut(Easing.ease) }),
    Animated.timing(markPulse, { toValue: 0, duration: 700, easing: Easing.inOut(Easing.ease) }),
  ])).start();
}

/**
 * 会话状态标记，照 kero 桌面端的画法：运行中是一圈转动的弧，等待接入是黄圈里一点，
 * 出错是红底感叹号，已退出是灰圈打叉，空闲/未读是一枚勾。
 */
export function StatusIcon(props: { status: string; unread?: boolean; size?: number }) {
  const size = props.size || 16;
  return <Canvas class="shrink-0" style={{ pointerEvents: 'none', width: size, height: size }} accessibilityElementsHidden
    draw={(cx, box) => {
      // 桌面端在 11 点的图标里用半径 4.5、描边 1.7：按 16 点画出来是 6.5 和 2.5。
      cx.scale(box.width / 16, box.height / 16);
      cx.lineCap = 'round';
      const center = 8, radius = 6.5;
      const ring = () => { cx.beginPath(); cx.arc(center, center, radius, 0, Math.PI * 2); cx.stroke(); };
      const cross = (arm: number, color: string, width: number) => {
        cx.strokeStyle = color;
        cx.lineWidth = width;
        cx.beginPath();
        cx.moveTo(center - arm, center - arm);
        cx.lineTo(center + arm, center + arm);
        cx.moveTo(center + arm, center - arm);
        cx.lineTo(center - arm, center + arm);
        cx.stroke();
      };
      if (props.status === 'working') {
        // 一圈淡淡的轨道，再叠 0.3 圈的前景弧，沿正上方顺时针转。
        startMarkMotion();
        cx.lineWidth = 2.5;
        cx.globalAlpha = 0.13;
        cx.strokeStyle = token('foreground');
        ring();
        cx.globalAlpha = 1;
        cx.beginPath();
        const from = markSpin.sub(Math.PI / 2);
        cx.arc(center, center, radius, from, from.add(Math.PI * 0.6));
        cx.stroke();
        return;
      }
      if (props.status === 'waiting') {
        startMarkMotion();
        cx.lineWidth = 2.5;
        cx.strokeStyle = token('waiting');
        ring();
        cx.fillStyle = token('waiting');
        cx.globalAlpha = markPulse.mul(0.35).add(0.65);
        cx.beginPath();
        cx.arc(center, center, radius * 0.42, 0, Math.PI * 2);
        cx.fill();
        cx.globalAlpha = 1;
        return;
      }
      if (props.status === 'error') {
        cx.fillStyle = token('destructive');
        cx.beginPath();
        cx.arc(center, center, radius + 0.5, 0, Math.PI * 2);
        cx.fill();
        cx.strokeStyle = '#ffffff';
        cx.fillStyle = '#ffffff';
        cx.lineWidth = 2;
        cx.beginPath();
        cx.moveTo(center, center - 4.2);
        cx.lineTo(center, center + 0.9);
        cx.stroke();
        cx.beginPath();
        cx.arc(center, center + 3.7, 1.1, 0, Math.PI * 2);
        cx.fill();
        return;
      }
      if (props.status === 'exited') {
        cx.lineWidth = 2.2;
        cx.strokeStyle = token('muted-foreground');
        ring();
        cross(radius * 0.38, token('muted-foreground'), 2.2);
        return;
      }
      if (props.unread) {
        // 事情办完了还没看：实心圆里一枚勾，圆心用前景色、勾用背景色（桌面端的 done / onDone）。
        cx.fillStyle = token('foreground');
        cx.beginPath();
        cx.arc(center, center, radius + 0.5, 0, Math.PI * 2);
        cx.fill();
        cx.strokeStyle = token('background');
        cx.lineWidth = 2.3;
        cx.beginPath();
        cx.moveTo(center - 2.73, center + 0.2);
        cx.lineTo(center - 0.52, center + 2.34);
        cx.lineTo(center + 2.99, center - 2.21);
        cx.stroke();
        return;
      }
      cx.lineWidth = 2.2;
      cx.strokeStyle = token('muted-foreground');
      cx.beginPath();
      cx.moveTo(4, 8.4);
      cx.lineTo(7.2, 11.3);
      cx.lineTo(12.3, 5);
      cx.stroke();
    }} />;
}

export function Choice(props: { label: string; selected: boolean; height?: number; onPress(): void }) {
  return <Button selected={props.selected} onPress={props.onPress} style={{ height: props.height || 44 }}
    class={`flex-1 rounded-lg border border-input px-2 items-center justify-center active:opacity-80 ${buttonFeedback} ${props.selected ? 'border-ring bg-secondary' : ''}`}>
    <Text class={`text-sm ${props.selected ? 'text-foreground font-semibold' : 'text-muted-foreground'}`}>{props.label}</Text>
  </Button>;
}

export function Field(props: { label: string; value: string; onChange(value: string): void; placeholder?: string;
  numeric?: boolean; multiline?: boolean; mono?: boolean; height?: number; testID?: string; class?: string }) {
  // Keep edits native until save; echoing each character can overwrite newer Android input.
  const initialValue = props.value;
  return <View class={`gap-2 ${props.class || ''}`}>
    <Text class="text-sm text-muted-foreground">{props.label}</Text>
    <Input testID={props.testID} accessibilityLabel={props.label} defaultValue={initialValue} multiline={props.multiline}
      onChange={event => props.onChange(event.value)} placeholder={props.placeholder}
      keyboardType={props.numeric ? 'number-pad' : 'default'} autoCapitalize="none" autoCorrect={false}
      style={props.height ? { height: props.height } : undefined}
      class={`rounded-lg border border-input focus:border-ring px-3 py-2 text-base text-foreground placeholder:text-muted-foreground ${props.mono ? 'font-mono' : ''} ${props.multiline ? 'min-h-24' : 'min-h-12'}`} />
  </View>;
}

export function Hint(props: { children?: JSX.Element | string }) {
  return <Text class="text-sm leading-relaxed text-muted-foreground">{props.children}</Text>;
}

export function Legend(props: { title: string }) {
  return <Text role="header" class="text-base font-semibold text-foreground">{props.title}</Text>;
}

/** A bottom sheet the app lists choices in. It owns the backdrop, the back button and Escape. */
export function Panel(props: { open: boolean; title: string; onClose(): void; scrollable?: boolean; children?: JSX.Element | string }) {
  return <Sheet open={props.open} accessibilityLabel={props.title} onOpenChange={event => { if (!event.open) props.onClose(); }}
    backdropClass="bg-overlay"
    popupClass="bg-card border-t border-border rounded-t-2xl px-1 pt-2 pb-[calc(20px+env(safe-area-inset-bottom))] shadow-[0_-10px_30px_#2F243333]">
    <View class="flex-row items-center gap-2 h-[52px] pl-3">
      <Text role="header" class="flex-1 min-w-0 text-lg text-foreground">{props.title}</Text>
      <Action label={tr('关闭面板', 'Close panel')} kind="quiet" icon="close" onPress={props.onClose} />
    </View>
    <Scroll class="max-h-[420px]" scrollable={props.scrollable ?? true} contentClass="gap-1 pb-1">{props.children}</Scroll>
  </Sheet>;
}

/** One choice in a `Panel`: its name, an optional detail line, and its state at the trailing edge. */
export function PanelRow(props: { title: string; detail?: string; action: string; selected?: boolean; danger?: boolean; icon?: JSX.Element; onPress(): void }) {
  return <Button onPress={props.onPress} selected={props.selected}
    class={`flex-row items-center gap-3 min-h-14 rounded-lg px-3 py-2 active:bg-muted ${buttonFeedback} ${props.selected ? 'bg-secondary' : ''}`}>
    <If when={!!props.icon}>{props.icon!}</If>
    <View class="flex-1 min-w-0 gap-1">
      <Text class={`text-[15px] ${props.danger ? 'text-destructive' : 'text-foreground'} ${props.selected ? 'font-semibold' : ''}`}>{props.title}</Text>
      <If when={!!props.detail}>
        <Text class="text-xs font-mono text-muted-foreground">{props.detail || ''}</Text>
      </If>
    </View>
    <If when={!!props.action} else={<Icon name="right" size={16} />}>
      <Text class="shrink-0 text-xs text-muted-foreground">{props.action}</Text>
    </If>
  </Button>;
}
