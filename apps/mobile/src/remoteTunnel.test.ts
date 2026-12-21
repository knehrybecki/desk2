import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
it('never runs the mock tunnel timer for the real transport', () => {
  const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
  const start = app.indexOf('const handleToggleTunnel =');
  const end = app.indexOf('const handleSendMsg =', start);
  const handler = app.slice(start, end);
  expect(handler.indexOf("transport.kind === 'iroh'")).toBeGreaterThan(-1);
  expect(handler.indexOf("transport.kind === 'iroh'")).toBeLessThan(handler.indexOf('scheduleTimeout('));
});
