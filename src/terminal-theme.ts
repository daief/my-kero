import { colorScheme } from 'nsh';
import { palette, terminalFrame } from './themes';

// The frame Kero's protocol takes: foreground, background, cursor, then the
// 16 ANSI colors as RGBA.
export function terminalTheme(): number[] {
  return terminalFrame(palette(), colorScheme() === 'dark');
}
