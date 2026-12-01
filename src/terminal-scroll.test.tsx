import { expect, test } from 'nsh/test';
import { TerminalScroll } from './terminal-scroll';

test('retains small movements, limits bursts, and decays a released swipe', () => {
  const scroll = new TerminalScroll();
  scroll.start(0, 0);
  scroll.move(3, 16);
  expect(scroll.tick(16, 6).count).toBe(0);
  scroll.move(12, 32);
  expect(scroll.tick(32, 6).count).toBe(2);
  scroll.release(32);
  expect(scroll.tick(48, 6).count > 0).toBe(true);
  let active = true;
  for (let time = 64; time < 2000; time += 16) active = scroll.tick(time, 6).active;
  expect(active).toBe(false);
  scroll.start(0, 2000);
  scroll.move(-120, 2016);
  expect(scroll.tick(2016, 6).count).toBe(-4);
  scroll.start(0, 2100);
  expect(scroll.tick(2116, 6).count).toBe(0);
  scroll.move(12, 2132);
  scroll.tick(2132, 6);
  scroll.release(2300);
  expect(scroll.tick(2316, 6).active).toBe(false);
});
