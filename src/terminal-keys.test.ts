import { expect, test } from 'nsh/test';
import { defaultLayout, displayLabel, modifiers, parseLayout, move, stroke } from './terminal-keys';

test('sends the plain key, with the chosen modifier applied', () => {
  expect(stroke('a')).toBe('a');
  expect(stroke('a', 'Ctrl')).toBe('\x01');
  expect(stroke('a', 'Shift')).toBe('A');
  expect(stroke('a', 'Alt')).toBe('\x1ba');
  expect(stroke('1', 'Shift')).toBe('!');
  // Ctrl 只对字母和 @ [ \\ ] ^ _ 生效，其他字符原样发。
  expect(stroke('/', 'Ctrl')).toBe('/');
  expect(stroke('^C')).toBe('\x03');
  // 功能键和特殊键按 xterm 的 CSI 形式带修饰键。
  expect(stroke('F1')).toBe('\x1bOP');
  expect(stroke('F5')).toBe('\x1b[15~');
  expect(stroke('F1', 'Shift')).toBe('\x1b[1;2P');
  expect(stroke('F12', 'Ctrl+Shift')).toBe('\x1b[24;6~');
  expect(stroke('↑', 'Ctrl')).toBe('\x1b[1;5A');
  expect(stroke('Home')).toBe('\x1b[H');
  expect(stroke('Del', 'Alt')).toBe('\x1b[3;3~');
  expect(stroke('Tab')).toBe('\t');
  expect(stroke('Shift+Tab')).toBe('\x1b[Z');
  expect(stroke('Space', 'Ctrl')).toBe('\x00');
  expect(stroke('⌫', 'Ctrl')).toBe('\x08');
});

test('keeps a saved layout of known keys only, and falls back on junk', () => {
  expect(parseLayout(null)).toEqual(defaultLayout());
  // 默认布局里的每个键都得能存下来再读回来，别在读的时候被当成未知键丢掉。
  expect(parseLayout(JSON.stringify(defaultLayout()))).toEqual(defaultLayout());
  expect(parseLayout('{broken')).toEqual(defaultLayout());
  const saved = JSON.stringify({ panel: ['^C', 'nope', '^C', 'F1'], bar: ['Esc', 7] });
  expect(parseLayout(saved)).toEqual({ panel: ['^C', 'F1'], bar: ['Esc'], mods: modifiers });
  // 存下来的修饰键顺序照用，缺的补在后面。
  const reordered = JSON.stringify({ panel: [], bar: [], mods: ['Shift', 'Ctrl', 'nope'] });
  expect(parseLayout(reordered).mods).toEqual(['Shift', 'Ctrl', 'Alt', 'Meta', 'Ctrl+Alt', 'Ctrl+Shift']);
});

test('writes a combination with modifier symbols for the quick bar', () => {
  expect(displayLabel('Ctrl+C')).toBe('⌃C');
  expect(displayLabel('Ctrl+Shift+Tab')).toBe('⌃⇧Tab');
  expect(displayLabel('Meta+k')).toBe('⌘k');
  expect(displayLabel('Alt+←')).toBe('⌥←');
  // 单个键和 ^C 这种现成写法不动。
  expect(displayLabel('Esc')).toBe('Esc');
  expect(displayLabel('^C')).toBe('^C');
});

test('moves a key to another place in the list', () => {
  expect(move(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
  expect(move(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
  // 移出范围时不动。
  expect(move(['a', 'b'], 0, 5)).toEqual(['a', 'b']);
});