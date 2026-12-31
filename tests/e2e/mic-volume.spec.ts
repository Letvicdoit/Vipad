import { test, expect, Page } from '@playwright/test';
import { openApp, docInfo } from './helpers';

/** A steady tone in place of the microphone, so recorded loudness can be measured. */
const fakeMic = (page: Page, amp: number) => page.addInitScript((a) => {
  navigator.mediaDevices.getUserMedia = async () => {
    const ctx = new AudioContext(), osc = ctx.createOscillator(), g = ctx.createGain(), dest = ctx.createMediaStreamDestination();
    g.gain.value = a; osc.connect(g).connect(dest); osc.start(); await ctx.resume();
    return dest.stream;
  };
}, amp);
const level = (page: Page) => page.evaluate(() => Math.max(...(window as any).__vipadRec.getState().recorder?.levels ?? [0]));
const take = async (page: Page, volume: string) => {
  await page.getByTestId('mic-volume').fill(volume);
  await page.getByTestId('tp-record').click();
  await expect(page.getByTestId('live-recording')).toBeVisible();
  await page.waitForTimeout(700);
  await page.getByTestId('tp-stop').click();
  await expect(page.getByTestId('tp-record')).toBeVisible();
  return (await docInfo(page))!.peak;
};

test('microphone volume makes the recording itself quieter or louder', async ({ page }) => {
  await fakeMic(page, 0.2);
  await openApp(page);
  await expect(page.getByTestId('mic-volume')).toHaveValue('1');
  const normal = await take(page, '1');
  expect(normal).toBeGreaterThan(0.1);
  expect((await take(page, '0.5')) / normal).toBeCloseTo(0.5, 1);
  expect((await take(page, '3')) / normal).toBeCloseTo(3, 0);
});

test('microphone volume works while recording and is remembered', async ({ page }) => {
  await fakeMic(page, 0.2);
  await openApp(page);
  await page.getByTestId('tp-record').click();
  await expect.poll(() => level(page)).toBeGreaterThan(0.1);
  const normal = await level(page);
  await page.getByTestId('mic-volume').fill('0');
  await expect.poll(() => level(page)).toBe(0);
  await page.getByTestId('mic-volume').fill('2');
  await expect.poll(() => level(page)).toBeGreaterThan(normal * 1.7);
  await page.getByTestId('tp-stop').click();
  await expect(page.getByTestId('tp-record')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('mic-volume')).toHaveValue('2');
});

test('the too-loud warning names the right control', async ({ page }) => {
  await fakeMic(page, 0.7);
  await openApp(page);
  await page.getByTestId('mic-volume').fill('3');
  await page.getByTestId('tp-record').click();
  await expect(page.getByTestId('overload')).toContainText('Turn down the microphone volume in Vipad');
  await page.getByTestId('mic-volume').fill('1');
  await expect(page.getByTestId('overload')).toHaveCount(0, { timeout: 8000 });
});

test('sound that arrives distorted is still reported when the volume is turned down', async ({ page }) => {
  await fakeMic(page, 12);
  await openApp(page);
  await page.getByTestId('mic-volume').fill('0.3');
  await page.getByTestId('tp-record').click();
  await expect(page.getByTestId('overload')).toContainText('mixer level');
});

/** Speech-like bursts whose loudness the test can change while recording. */
const talkingMic = (page: Page, amp: number) => page.addInitScript((a) => {
  navigator.mediaDevices.getUserMedia = async () => {
    const ctx = new AudioContext(), osc = ctx.createOscillator(), g = ctx.createGain(), dest = ctx.createMediaStreamDestination();
    osc.frequency.value = 180; osc.connect(g).connect(dest); osc.start(); await ctx.resume();
    (window as any).__talk = a;
    setInterval(() => g.gain.setTargetAtTime(Date.now() % 600 < 380 ? (window as any).__talk : 0, ctx.currentTime, 0.01), 20);
    return dest.stream;
  };
}, amp);
const volume = (page: Page) => page.evaluate(() => (window as any).__vipadRec.getState().recorder?.volumeNow ?? 1);

test('automatic volume raises a quiet voice, lowers a loud one and never distorts', async ({ page }) => {
  await talkingMic(page, 0.04);
  await openApp(page);
  await page.getByTestId('mic-volume-auto').click();
  await expect(page.getByTestId('mic-volume-auto')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('tp-record').click();
  await expect.poll(() => volume(page), { timeout: 15_000 }).toBeGreaterThan(2.5);
  await expect.poll(async () => Number(await page.getByTestId('mic-volume').inputValue())).toBeGreaterThan(2);
  await page.evaluate(() => { (window as any).__talk = 0.9; });
  await expect.poll(() => volume(page), { timeout: 15_000 }).toBeLessThan(0.6);
  await expect(page.getByTestId('overload')).toHaveCount(0);
  await page.getByTestId('tp-stop').click();
  await expect(page.getByTestId('tp-record')).toBeVisible();
  expect((await docInfo(page))!.peak).toBeLessThan(0.75);
});

test('moving the slider takes over from automatic volume, and the choice is remembered', async ({ page }) => {
  await talkingMic(page, 0.2);
  await openApp(page);
  await page.getByTestId('mic-volume-auto').click();
  await page.reload();
  await expect(page.getByTestId('mic-volume-auto')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('tp-record').click();
  await expect(page.getByTestId('live-recording')).toBeVisible();
  await page.getByTestId('mic-volume').fill('0.5');
  await expect(page.getByTestId('mic-volume-auto')).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(() => volume(page)).toBe(0.5);
});
