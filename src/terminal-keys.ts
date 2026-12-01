/**
 * 按键面板与快捷条的键位表：每个标签对应的转义序列，以及用户在面板、快捷条里
 * 摆好的顺序。键位表只保存标签，转义在这里算，改了转义不用改存下来的布局。
 */

/** 修饰键固定在面板顶部，顺序由用户拖拽。 */
export const modifiers = ['Ctrl', 'Alt', 'Meta', 'Shift', 'Ctrl+Alt', 'Ctrl+Shift'];

/** 面板的两屏键：第一屏照 QWERTY 键盘，第二屏功能键与导航键。 */
export const keyPages: string[][][] = [
  [
    [...'1234567890'],
    [...'QWERTYUIOP'],
    [...'ASDFGHJKL;'],
    [...'ZXCVBNM,./'],
    ['-', '=', '[', ']', '\\', '`', "'", '"', '~', '?'],
  ],
  [
    ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10'],
    ['F11', 'F12', 'Esc', 'Tab', '⏎', '⌫', 'Home', 'End', 'PgUp', 'PgDn'],
    ['Ins', 'Del', '←', '↑', '↓', '→', 'Space', '^', '&', '*'],
    ['!', '@', '#', '$', '%', '+', '{', '}', '(', ')'],
    ['-', '_', '=', '|', '\\', '/', '`', "'", '"', '~'],
  ],
];

interface Special { plain: string; csi?: number; letter?: string; ctrl?: string }

const specials: Record<string, Special> = {
  Esc: { plain: '\x1b' },
  Tab: { plain: '\t' },
  'Shift+Tab': { plain: '\x1b[Z' },
  '⏎': { plain: '\r' },
  '⌫': { plain: '\x7f', ctrl: '\x08' },
  Del: { plain: '\x1b[3~', csi: 3 },
  Ins: { plain: '\x1b[2~', csi: 2 },
  Home: { plain: '\x1b[H', letter: 'H' },
  End: { plain: '\x1b[F', letter: 'F' },
  PgUp: { plain: '\x1b[5~', csi: 5 },
  PgDn: { plain: '\x1b[6~', csi: 6 },
  // xterm 没有统一的 Break，按 Pause/Break 的惯例发 CSI 29~。
  Break: { plain: '\x1b[29~', csi: 29 },
  Space: { plain: ' ' },
  '↑': { plain: '\x1b[A', letter: 'A' },
  '↓': { plain: '\x1b[B', letter: 'B' },
  '←': { plain: '\x1b[D', letter: 'D' },
  '→': { plain: '\x1b[C', letter: 'C' },
};

const shiftedPairs: Record<string, string> = {
  '1': '!', '2': '@', '3': '#', '4': '$', '5': '%', '6': '^', '7': '&', '8': '*', '9': '(', '0': ')',
  '-': '_', '=': '+', '[': '{', ']': '}', '\\\\': '|', ';': ':', "'": '"', ',': '<', '.': '>', '/': '?',
  '`': '~',
};

const functionTails = [15, 17, 18, 19, 20, 21, 23, 24];

/** 功能键的转义，带修饰键时用 xterm 的 `1;<mod>` 形式。 */
function functionStroke(index: number, modifier: number): string {
  if (index <= 4) return modifier ? `\x1b[1;${modifier}${'PQRS'[index - 1]}` : `\x1bO${'PQRS'[index - 1]}`;
  return modifier ? `\x1b[${functionTails[index - 5]};${modifier}~` : `\x1b[${functionTails[index - 5]}~`;
}

/** 'Ctrl+Shift' 这类修饰键组合，按 xterm 的编号：1 + shift 1 + alt 2 + ctrl 4 + meta 8。 */
export function modifierCode(modifier: string): number {
  const parts = modifier ? modifier.split('+') : [];
  return 1 + (parts.includes('Shift') ? 1 : 0) + (parts.includes('Alt') ? 2 : 0)
    + (parts.includes('Ctrl') ? 4 : 0) + (parts.includes('Meta') ? 8 : 0);
}

/** 按下某个键（可带修饰）时发给远端的字节。 */
export function stroke(label: string, modifier = ''): string {
  // 面板里存的组合键写成 'Ctrl+c'：拆出修饰键，再按普通按键算。
  const plus = label.lastIndexOf('+');
  if (!modifier && plus > 0 && !specials[label]) {
    const prefix = label.slice(0, plus);
    if (modifiers.includes(prefix)) return stroke(label.slice(plus + 1), prefix);
  }
  const code = modifierCode(modifier);
  const mods = modifier ? modifier.split('+') : [];
  if (/^F\d{1,2}$/.test(label)) return functionStroke(Number(label.slice(1)), modifier ? code : 0);
  // ^C 这类本身就是一个组合，原样发出。
  if (label.length === 2 && label[0] === '^') return String.fromCharCode(label.charCodeAt(1) & 0x1f);
  const special = specials[label];
  if (special) {
    if (!modifier) return special.plain;
    if (special.csi) return `\x1b[${special.csi};${code}~`;
    if (special.letter) return `\x1b[1;${code}${special.letter}`;
    if (mods.includes('Ctrl') && special.ctrl) return special.ctrl;
    const out = mods.includes('Alt') || mods.includes('Meta') ? `\x1b${special.plain}` : special.plain;
    return mods.includes('Ctrl') && out.length === 1 ? String.fromCharCode(out.charCodeAt(0) & 0x1f) : out;
  }
  if (label.length !== 1) return '';
  // 面板上的字母显示成大写，不带 Shift 时发的还是小写。
  let text = mods.includes('Shift') ? shiftedPairs[label] || label.toUpperCase() : label.toLowerCase();
  // Ctrl 的 ASCII 规则只覆盖字母和 @ [ \\ ] ^ _，数字与标点原样发。
  if (mods.includes('Ctrl') && /^[a-zA-Z@[\\\]^_]$/.test(text)) text = String.fromCharCode(text.charCodeAt(0) & 0x1f);
  return mods.includes('Alt') || mods.includes('Meta') ? `\x1b${text}` : text;
}

export interface KeyLayout { panel: string[]; bar: string[]; mods: string[] }

const combos = ['^C', '^D', '^Z', '^L', '^R', 'Shift+Tab'];

/** 首次打开时的面板与快捷条：常用键摆在最顺手的位置。 */
export function defaultLayout(): KeyLayout {
  return {
    panel: [],
    bar: ['^C', '^D', '^Z', '^L', '^R', 'Esc', 'Tab', 'Shift+Tab', '↑', '↓'],
    mods: [...modifiers],
  };
}

/** 面板里能按的键，加上 ^C 这类现成的组合。 */
export function keyChoices(): string[] {
  return [...keyPages.flat(2), ...combos];
}

function isKey(label: unknown): label is string {
  if (typeof label !== 'string') return false;
  if (keyChoices().includes(label)) return true;
  const plus = label.lastIndexOf('+');
  return plus > 0 && modifiers.includes(label.slice(0, plus)) && keyChoices().includes(label.slice(plus + 1));
}

/** 读出保存的布局；缺项、重复和坏数据都退回默认。 */
export function parseLayout(raw: string | null): KeyLayout {
  if (raw === null) return defaultLayout();
  try {
    const value: unknown = JSON.parse(raw);
    const read = (list: unknown) => Array.isArray(list) ? [...new Set(list.filter(isKey))] : null;
    const panel = read((value as KeyLayout)?.panel);
    const bar = read((value as KeyLayout)?.bar);
    if (!panel || !bar) return defaultLayout();
    // 修饰键的顺序允许缺失或写坏：认得出来的按存下来的排，缺的补在后面。
    const saved = Array.isArray((value as KeyLayout)?.mods) ? (value as KeyLayout).mods.filter(name => modifiers.includes(name)) : [];
    const mods = [...new Set(saved), ...modifiers.filter(name => !saved.includes(name))];
    return { panel, bar, mods };
  } catch {
    return defaultLayout();
  }
}

export function serializeLayout(layout: KeyLayout): string {
  return JSON.stringify(layout);
}

/** 快捷条上组合键用符号写，省地方：⌃C、⌃⇧Tab。没有修饰键的键原样返回。 */
const modifierSymbols: Record<string, string> = { Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Meta: '⌘' };

export function displayLabel(label: string): string {
  const parts = label.split('+');
  if (parts.length < 2) return label;
  const key = parts[parts.length - 1];
  const heads = parts.slice(0, -1).map(part => modifierSymbols[part] || part + '+');
  return heads.join('') + key;
}

/** 把 from 的键搬到 to，返回新数组；越界时原样返回。 */
export function move(list: string[], from: number, to: number): string[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}