import { setColorScheme, setTheme, signal, type Theme } from 'nsh';
import { tr } from './language';

// Kero's themes: a wash colors the window, a tone tints its cards, text and
// programs. Both are ported from the desktop app so the two look alike.
export type PaletteName = 'petal' | 'tide' | 'dusk';

export const palettes: { name: PaletteName; label: string }[] = [
  { name: 'petal', get label() { return tr('花瓣', 'Petal'); } },
  { name: 'tide', get label() { return tr('潮汐', 'Tide'); } },
  { name: 'dusk', get label() { return tr('黄昏', 'Dusk'); } },
];

interface Tone { hue: number; tint: number; vivid: number; accent: number }
/** A theme's window wash: colors top to bottom in each appearance, and a glow from the top right. */
interface Wash { light: string[]; dark: string[]; glow: [string, string]; tone: Tone }

const washes: Record<PaletteName, Wash> = {
  // Pink lavender above, rose at the top right, butter cream below.
  petal: {
    light: ['#ebe0f3', '#f3e7f1', '#f7eee4', '#f6efcf'],
    dark: ['#240f1d', '#26111a', '#271610'],
    glow: ['#f7dcf1bf', '#8e3a6e4d'],
    tone: { hue: 350, tint: 1, vivid: 0.95, accent: 350 },
  },
  // Sea glass: aqua above, a pale tide line below.
  tide: {
    light: ['#dbebef', '#e3eff1', '#ecf3f0', '#f2f2e8'],
    dark: ['#001b22', '#001e1f', '#0b1e1b'],
    glow: ['#c2e8eebf', '#0070804d'],
    tone: { hue: 205, tint: 1, vivid: 0.85, accent: 205 },
  },
  // Lavender above, sunset pink and peach below, a warm glow at the top right.
  dusk: {
    light: ['#e4dbf3', '#efdeee', '#f6e3dc', '#f7e6cf'],
    dark: ['#190f2e', '#260f24', '#2d140b'],
    glow: ['#f6cedecc', '#7d418a4d'],
    tone: { hue: 315, tint: 1, vivid: 1.1, accent: 315 },
  },
};

/** The wash behind the app's screens: its stops top to bottom, lit from the top right. */
export function washBackground(name: PaletteName, dark: boolean): string {
  const wash = washes[name];
  const stops = wash[dark ? 'dark' : 'light'];
  const base = stops.map((color, index) => `${color} ${Math.round(index * 100 / (stops.length - 1))}%`).join(', ');
  const glow = wash.glow[dark ? 1 : 0];
  // The glow fades to the same color at zero alpha, so the blend keeps its hue.
  return `linear-gradient(225deg, ${glow} 0%, ${glow.slice(0, 7)}00 50%), linear-gradient(180deg in oklab, ${base})`;
}

/** A theme's background, card and three ANSI colors, for its row in the theme list. */
export function preview(name: PaletteName, dark: boolean) {
  const { bg, ansi } = terminal(name, dark);
  return { background: washBackground(name, dark), card: bg, dots: [ansi[1], ansi[2], ansi[4]] };
}

export function isPalette(value: unknown): value is PaletteName {
  return palettes.some(palette => palette.name === value);
}

export type AppearanceMode = 'system' | 'light' | 'dark';

export const appearanceMode = signal<AppearanceMode>('system');

export function isAppearanceMode(value: unknown): value is AppearanceMode {
  return value === 'system' || value === 'light' || value === 'dark';
}

export function applyAppearanceMode(mode: AppearanceMode) {
  appearanceMode.set(mode);
  setColorScheme(mode);
}

export const palette = signal<PaletteName>('dusk');

export function applyPalette(name: PaletteName) {
  palette.set(name);
  setTheme(themeVars(name));
}

const ansiHues = [28, 145, 85, 255, 325, 195];
const lightLevels = [0.56, 0.56, 0.62, 0.54, 0.54, 0.56];
const lightChroma = [0.15, 0.13, 0.12, 0.13, 0.14, 0.09];
const darkLevels = [0.70, 0.74, 0.80, 0.70, 0.72, 0.76];
const darkChroma = [0.14, 0.13, 0.12, 0.12, 0.13, 0.10];

interface Terminal { fg: string; bg: string; cursor: string; ansi: string[]; accent: string }

function terminal(name: PaletteName, dark: boolean): Terminal {
  const { tone } = washes[name];
  const tint = (level: number, chroma: number) => colorHex(level, chroma * tone.tint, tone.hue);
  const ansi = new Array<string>(16);
  const levels = dark ? darkLevels : lightLevels;
  const chroma = dark ? darkChroma : lightChroma;
  const bright = dark ? 0.06 : 0.05;
  let fg: string, bg: string, accent: string;
  if (dark) {
    bg = tint(0.255, 0.02);
    fg = tint(0.92, 0.015);
    ansi[0] = tint(0.36, 0.02);
    ansi[7] = tint(0.82, 0.012);
    ansi[8] = tint(0.5, 0.02);
    ansi[15] = tint(0.96, 0.01);
    accent = colorHex(0.74, 0.13, tone.accent);
  } else {
    bg = tint(0.978, 0.012);
    fg = tint(0.28, 0.03);
    ansi[0] = fg;
    ansi[7] = tint(0.7, 0.02);
    ansi[8] = tint(0.52, 0.02);
    ansi[15] = tint(0.8, 0.015);
    accent = colorHex(0.55, 0.13, tone.accent);
  }
  for (let i = 0; i < 6; i++) {
    // Lean each color toward the theme, less the farther its hue is: a far
    // color turned is a muddy one.
    const d = ((tone.hue - ansiHues[i] + 540) % 360) - 180;
    const hue = ansiHues[i] + d * 0.35 * (1 - Math.abs(d) / 180);
    const c = chroma[i] * tone.vivid * (1 + 0.45 * Math.max(0, 1 - Math.abs(d) / 60));
    ansi[1 + i] = colorHex(levels[i], c, hue);
    ansi[9 + i] = colorHex(levels[i] + bright, c + 0.01, hue);
  }
  return { fg, bg, cursor: accent, ansi, accent };
}

/** The 76 bytes kero's theme frame carries: fg, bg, cursor, then 16 ANSI colors, as RGBA. */
export function terminalFrame(name: PaletteName, dark: boolean): number[] {
  const { fg, bg, cursor, ansi } = terminal(name, dark);
  return [fg, bg, cursor, ...ansi].flatMap(color => {
    const value = parseInt(color.slice(1), 16);
    return [value >> 16, (value >> 8) & 255, value & 255, 255];
  });
}

/** The app's tokens for one of Kero's themes, both appearances. */
export function themeVars(name: PaletteName): Theme {
  const light = vars(name, false);
  const dark = vars(name, true);
  return { cssVars: { light, dark } };
}

function vars(name: PaletteName, dark: boolean): Record<string, string> {
  const { fg, bg, ansi, accent } = terminal(name, dark);
  const background = washes[name][dark ? 'dark' : 'light'][0];
  const secondary = mix(bg, fg, dark ? 0.12 : 0.06);
  // Kero's light ANSI colors read on its cards but not at phone text sizes on
  // its wash; darken the status and error text toward the foreground.
  const status = (index: number) => dark ? ansi[index] : mix(ansi[index], fg, 0.4);
  // 发丝线用前景色的透明度，压在任何底色上（卡片、洗色）都同样清楚，和桌面一致。
  const line = `${fg}24`;
  return {
    background,
    foreground: fg,
    card: bg,
    'card-foreground': fg,
    popover: bg,
    'popover-foreground': fg,
    primary: accent,
    'primary-foreground': dark ? bg : '#ffffff',
    secondary,
    'secondary-foreground': fg,
    accent: secondary,
    'accent-foreground': fg,
    muted: mix(bg, fg, dark ? 0.06 : 0.04),
    'muted-foreground': mix(fg, bg, dark ? 0.38 : 0.32),
    border: line,
    input: line,
    ring: accent,
    destructive: dark ? ansi[1] : mix(ansi[1], fg, 0.12),
    working: status(2),
    waiting: status(3),
    overlay: dark ? '#000000bf' : '#0a0a1e1f',
  };
}

function mix(from: string, to: string, amount: number): string {
  const a = parseInt(from.slice(1), 16);
  const b = parseInt(to.slice(1), 16);
  const channel = (shift: number) => {
    const value = Math.round(((a >> shift) & 255) * (1 - amount) + ((b >> shift) & 255) * amount);
    return value.toString(16).padStart(2, '0');
  };
  return `#${channel(16)}${channel(8)}${channel(0)}`;
}

/** An OKLCH color as #rrggbb, reducing chroma until sRGB can show it. */
export function colorHex(level: number, chroma: number, hue: number): string {
  let c = chroma;
  let rgb = toLinear(level, c, hue);
  // Rounding leaves a channel a hair outside sRGB on colors that sit on its
  // edge; only a real overshoot costs chroma.
  const outside = () => rgb.some(value => value < -0.0005 || value > 1.0005);
  while (outside() && c > 0) {
    c = Math.max(0, c - 0.002);
    rgb = toLinear(level, c, hue);
  }
  const hex = rgb.map(value => {
    const srgb = value <= 0.0031308 ? 12.92 * value : 1.055 * Math.pow(value, 1 / 2.4) - 0.055;
    return Math.round(Math.min(1, Math.max(0, srgb)) * 255).toString(16).padStart(2, '0');
  }).join('');
  return `#${hex}`;
}

function toLinear(level: number, chroma: number, hue: number): [number, number, number] {
  const a = chroma * Math.cos(hue * Math.PI / 180);
  const b = chroma * Math.sin(hue * Math.PI / 180);
  const l = level + 0.3963377774 * a + 0.2158037573 * b;
  const m = level - 0.1055613458 * a - 0.0638541728 * b;
  const s = level - 0.0894841775 * a - 1.2914855480 * b;
  const l3 = l * l * l, m3 = m * m * m, s3 = s * s * s;
  return [
    4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3,
    -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3,
    -0.0041960863 * l3 - 0.7034186147 * m3 + 1.7076147010 * s3,
  ];
}
