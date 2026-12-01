import { test, expect } from '@playwright/test';

const url = (source: string) =>
  `/?presence=1&presenceLab=1&channel=presence-it&source=${source}&heartbeatMs=400&staleAfterMs=1600`;

test('tab presence: join, graceful leave, crash with stale expiry, and real tab close', async ({
  context,
}) => {
  const a = await context.newPage();
  const b = await context.newPage();
  const c = await context.newPage();
  await a.goto(url('tab-a'));
  await b.goto(url('tab-b'));
  await c.goto(url('tab-c'));

  // Join: every tab sees all three, with itself flagged self.
  for (const page of [a, b, c]) {
    await expect(page.getByTestId('presence-count')).toHaveText('3');
  }
  await expect(a.getByTestId('presence-tabs')).toContainText('tab-a|fresh|self');
  await expect(a.getByTestId('presence-tabs')).toContainText('tab-b|fresh');
  await expect(a.getByTestId('presence-tabs')).toContainText('tab-c|fresh');

  // Graceful leave: c unmounts and its goodbye reaches a and b at once.
  await c.getByTestId('presence-leave').click();
  await expect(a.getByTestId('presence-count')).toHaveText('2');
  await expect(b.getByTestId('presence-count')).toHaveText('2');

  // Crash: b's channel dies out of band - no goodbye, no more heartbeats.
  await b.getByTestId('presence-crash').click();
  // a first marks b stale, then drops it after staleAfterMs.
  await expect(a.getByTestId('presence-tabs')).toContainText('tab-b|stale', { timeout: 5000 });
  await expect(a.getByTestId('presence-count')).toHaveText('1', { timeout: 8000 });
  await expect(a.getByTestId('presence-tabs')).not.toContainText('tab-b');

  // Real close without unload handlers: d joins, then its page is closed and a
  // drops it - by goodbye or by heartbeat expiry, whichever the browser sends.
  const d = await context.newPage();
  await d.goto(url('tab-d'));
  await expect(a.getByTestId('presence-count')).toHaveText('2');
  await d.close();
  await expect(a.getByTestId('presence-count')).toHaveText('1', { timeout: 8000 });

  await expect(a.getByTestId('presence-error')).toBeEmpty();
});
