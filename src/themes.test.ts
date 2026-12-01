import { expect, test } from 'nsh/test';
import { colorHex, terminalFrame, themeVars, type PaletteName } from './themes';

const palettes: PaletteName[] = ['petal', 'tide', 'dusk'];
const tokens = ['background', 'foreground', 'card', 'primary', 'border', 'muted-foreground', 'working', 'waiting', 'destructive'];

test('converts an OKLCH color to an opaque hex', () => {
  expect(colorHex(1, 0, 0)).toBe('#ffffff');
  expect(colorHex(0, 0, 0)).toBe('#000000');
  // sRGB red in OKLCH; the conversion and gamut mapping must land on it.
  expect(colorHex(0.62796, 0.25768, 29.234)).toBe('#ff0000');
});

test('keeps the terminal frame at 19 opaque colors for both appearances', () => {
  for (const name of palettes) {
    for (const dark of [true, false]) {
      const frame = terminalFrame(name, dark);
      expect(frame.length).toBe(76);
      expect(frame.filter((_, index) => index % 4 === 3).every(alpha => alpha === 255)).toBe(true);
    }
    expect(terminalFrame(name, true)[1] === terminalFrame(name, false)[1]).toBe(false);
  }
});

test('gives every theme a light and a dark app theme with the tokens the screens use', () => {
  for (const name of palettes) {
    const vars = themeVars(name);
    for (const scheme of ['light', 'dark'] as const) {
      for (const token of tokens) {
        expect(/^#([0-9a-f]{6}|[0-9a-f]{8})$/.test(String(vars.cssVars[scheme]?.[token]))).toBe(true);
      }
    }
  }
});
