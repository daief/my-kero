import { expect, test } from 'nsh/test';
import { TerminalProtocol } from './terminal-protocol';

test('tracks split mouse modes and encodes wheel direction and coordinates', () => {
  const terminal = new TerminalProtocol(() => {});
  expect(terminal.wheel(true, 3, 4)).toBe('');
  terminal.feed('\x1b[?10');
  terminal.feed('03;1006h');
  expect(terminal.wheel(true, 3, 4)).toBe('\x1b[<64;3;4M');
  expect(terminal.wheel(false, 3, 4)).toBe('\x1b[<65;3;4M');
  terminal.feed('\x1b[?1006l');
  expect(terminal.wheel(true, 500, 500)).toBe('\x1b[M' + String.fromCharCode(96, 255, 255));
  terminal.feed('\x1b[?1003l');
  expect(terminal.mouseEnabled).toBe(false);
  terminal.feed('\x1b[?1000h\x1bc');
  expect(terminal.mouseEnabled).toBe(false);
});

test('answers split default color queries using the advertised native palette', () => {
  const replies: string[] = [];
  const frame = [0xee, 0xf2, 0xf6, 255, 0x0a, 0x0f, 0x15, 255, 0xf2, 0xf5, 0xf8, 255];
  const terminal = new TerminalProtocol(data => replies.push(data), () => frame);
  terminal.feed('\x1b]10;?\x1b');
  terminal.feed('\\\x1b]11;?\x07\x1b]12;?\x1b\\');
  expect(replies).toEqual([
    '\x1b]10;rgb:eeee/f2f2/f6f6\x1b\\',
    '\x1b]11;rgb:0a0a/0f0f/1515\x1b\\',
    '\x1b]12;rgb:f2f2/f5f5/f8f8\x1b\\',
  ]);
});

test('ignores mouse-looking text in OSC, DCS and graphics payloads', () => {
  const terminal = new TerminalProtocol(() => {});
  terminal.feed('\x1b]0;title \x1b[?1003h\x07');
  terminal.feed('\x1bP\x1b[?1000h\x1b\\\x1b_G\x1b[?1002h\x1b\\');
  expect(terminal.mouseEnabled).toBe(false);
  terminal.feed('\x1b[?1003;1006h');
  expect(terminal.mouseEnabled).toBe(true);
});
