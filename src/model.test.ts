import { expect, test } from 'nsh/test';
import type { Session } from './connection';
import { cleanTitle, terminalEntries } from './model';

test('strips the spinner glyph agents put before a title', () => {
  // 桌面端 CleanTitle 的同一套：盲文转圈、星形、圆点、箭头都不要。
  expect(cleanTitle('⠋ Build new APK')).toBe('Build new APK');
  expect(cleanTitle('✳ CodeBuddy Code')).toBe('CodeBuddy Code');
  expect(cleanTitle('· kero')).toBe('kero');
  expect(cleanTitle('Build new APK')).toBe('Build new APK');
});

test('a finished but unseen pane keeps its unread flag', () => {
  const session = { id: 's1', status: 'idle', panes: [{ id: 'p1', status: 'idle', unread: true }] } as Session;
  expect(terminalEntries([session])[0].unread).toBe(true);
  const seen = { id: 's2', status: 'idle', panes: [{ id: 'p2', status: 'idle' }] } as Session;
  expect(terminalEntries([seen])[0].unread).toBe(false);
});
