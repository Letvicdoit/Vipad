import { test, expect } from '@playwright/test';
import { openApp, docInfo, dragSelect } from './helpers';

const addNoisyDoc = (page: import('@playwright/test').Page, seconds: number, gain = 1) => page.evaluate(([sec, g]) => {
  const sr = 48000, c = new Float32Array(sec * sr);
  for (let i = 0; i < c.length; i++) c[i] = g * ((Math.random() - 0.5) * 0.1 + (i % sr < sr / 2 ? 0.4 * Math.sin(i / 40) : 0));
  (window as any).__vipad.getState().newDoc('Noisy', { sampleRate: sr, channels: [c, c.slice()] });
}, [seconds, gain]);

test('Clean Voice works in one click on several cores, can be undone, and keeps the length', async ({ page }) => {
  page.on('pageerror', (e) => { throw e; });
  await openApp(page);
  await addNoisyDoc(page, 40);
  const before = (await docInfo(page))!;
  await page.getByTestId('clean-voice').click();
  await expect(page.getByTestId('busy')).toContainText('Clean Voice');
  await expect(page.getByText('Clean Voice (AI) applied')).toBeVisible({ timeout: 30_000 });
  const after = (await docInfo(page))!;
  expect(after.length).toBe(before.length);
  const quiet = await page.evaluate(() => { const c = (window as any).__vipad.getState().active().audio.channels[0]; let s = 0; for (let i = 48000 * 20.7; i < 48000 * 20.95; i++) s += c[i] ** 2; return Math.sqrt(s / 12000); });
  expect(quiet).toBeLessThan(0.006);
  await page.keyboard.press('Control+z');
  expect((await docInfo(page))!.peak).toBeCloseTo(before.peak, 3);
});

test('Clean Voice on a selection leaves the rest untouched', async ({ page }) => {
  await openApp(page);
  await addNoisyDoc(page, 4);
  const sample = () => page.evaluate(() => { const c = (window as any).__vipad.getState().active().audio.channels[0]; return [c[1000], c[c.length - 1000]]; });
  const before = await sample();
  await dragSelect(page, 0.3, 0.6);
  await page.getByTestId('clean-voice').click();
  await expect(page.getByText('Clean Voice (AI) applied')).toBeVisible({ timeout: 20_000 });
  expect(await sample()).toEqual(before);
});

test('Balance Loud brings over-loud audio under 0 dB in one click', async ({ page }) => {
  await openApp(page);
  await addNoisyDoc(page, 5, 3);
  expect((await docInfo(page))!.peak).toBeGreaterThan(1);
  await page.getByTestId('balance-loud').click();
  await expect(page.getByText('Balance Loud Audio applied')).toBeVisible({ timeout: 20_000 });
  expect((await docInfo(page))!.peak).toBeLessThan(0.95);
});

test('recording warns while the input is overloaded and again when the take ends', async ({ page }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const ctx = new AudioContext(), osc = ctx.createOscillator(), g = ctx.createGain(), dest = ctx.createMediaStreamDestination();
      g.gain.value = 12; osc.connect(g).connect(dest); osc.start(); await ctx.resume();
      return dest.stream;
    };
  });
  await openApp(page);
  await page.getByTestId('topbar-record').click();
  await expect(page.getByTestId('overload')).toBeVisible();
  await page.waitForTimeout(600);
  await page.getByTestId('rec-badge').click();
  await expect(page.getByText(/recorded too loud/)).toBeVisible();
});
