import { test, expect } from '@playwright/test';
import { openApp, docInfo, generateTone } from './helpers';

const waitSaved = (page: import('@playwright/test').Page) =>
  expect(page.getByTestId('autosave')).toHaveAttribute('data-status', 'saved', { timeout: 10_000 });

test.describe('autosave & recovery', () => {
  test('edits survive an accidental reload / close', async ({ page }) => {
    await openApp(page);
    await generateTone(page, 2);
    await page.getByTestId('select-all').click();
    await page.getByTestId('tab-levels').click();
    await page.getByTestId('fx-amplify').click();
    await page.getByLabel('Gain value').fill('-12');
    await page.getByTestId('effect-apply').click();
    await expect(page.locator('.toast-success').last()).toContainText('Amplify applied');
    const before = (await docInfo(page))!;
    await waitSaved(page);
    await page.reload();
    await page.waitForFunction(() => (window as any).__vipad);
    await expect.poll(async () => (await docInfo(page))?.name).toBe('Tone');
    const after = (await docInfo(page))!;
    expect(after.length).toBe(before.length);
    expect(after.peak).toBeCloseTo(before.peak, 3);
    await expect(page.locator('.toast-success').last()).toContainText('Restored');
  });

  test('a recording interrupted mid-take is recovered after the app closes', async ({ page }) => {
    await openApp(page);
    await page.getByTestId('empty-record').click();
    await expect(page.getByTestId('live-recording')).toBeVisible();
    await page.waitForTimeout(4500); // > two autosave flushes
    // simulate a crash: reload without pressing Stop
    await page.reload();
    await page.waitForFunction(() => (window as any).__vipad);
    await expect.poll(async () => (await docInfo(page))?.name ?? '', { timeout: 10_000 }).toMatch(/recovered/);
    const d = (await docInfo(page))!;
    expect(d.length / d.sampleRate).toBeGreaterThan(2);
    expect(d.peak).toBeGreaterThan(0.01);
    await expect(page.locator('.toast-success').last()).toContainText('Recovered');
  });

  test('closed files can be restored from Recently closed', async ({ page }) => {
    page.on('dialog', (d) => d.accept());
    await openApp(page);
    await generateTone(page, 1);
    await waitSaved(page);
    await page.locator('.doc-tab-x').first().click();
    await expect(page.getByTestId('empty-record')).toBeVisible();
    await waitSaved(page);
    await page.getByRole('button', { name: 'Open from library' }).click();
    const section = page.getByTestId('recently-closed');
    await expect(section).toContainText('Tone');
    await section.getByRole('button', { name: 'Restore' }).click();
    await expect.poll(async () => (await docInfo(page))?.name).toBe('Tone');
    // restored file is open again after a reload, and no longer listed as closed
    await waitSaved(page);
    await page.reload();
    await page.waitForFunction(() => (window as any).__vipad);
    await expect.poll(async () => (await docInfo(page))?.name).toBe('Tone');
  });

  test('files closed by an older version are listed and open with their sound; expired ones are cleared', async ({ page }) => {
    await openApp(page);
    // older versions stored only the audio record, with no separate list details
    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((ok) => { const r = indexedDB.open('vipad-recovery'); r.onsuccess = () => ok(r.result); });
      const day = 24 * 3600 * 1000;
      const file = (id: string, closedAt: number | null) => ({ id, name: id, sampleRate: 48000, channels: [new Float32Array(96000).fill(0.5)], markers: [], dirty: true, updatedAt: Date.now(), closedAt, order: 0 });
      await new Promise((ok) => {
        const t = db.transaction('docs', 'readwrite');
        for (const f of [file('Old sermon', Date.now() - day), file('Expired sermon', Date.now() - 31 * day), file('Still open', null)]) t.objectStore('docs').put(f);
        t.oncomplete = ok;
      });
      db.close();
    });
    await page.reload();
    await expect.poll(async () => (await docInfo(page))?.name).toBe('Still open');
    const ids = () => page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((ok) => { const r = indexedDB.open('vipad-recovery'); r.onsuccess = () => ok(r.result); });
      const keys = await new Promise<IDBValidKey[]>((ok) => { const r = db.transaction('docs').objectStore('docs').getAllKeys(); r.onsuccess = () => ok(r.result); });
      db.close();
      return keys.map(String).sort();
    });
    await expect.poll(ids).toEqual(['Old sermon', 'Still open']);
    await page.evaluate(() => (window as any).__vipad.getState().setDialog({ type: 'library' }));
    const section = page.getByTestId('recently-closed');
    await expect(section.locator('li')).toHaveCount(1);
    await expect(section).toContainText('Old sermon');
    await section.getByRole('button', { name: 'Restore' }).click();
    await expect.poll(async () => (await docInfo(page))?.name).toBe('Old sermon');
    expect(await docInfo(page)).toMatchObject({ length: 96000, peak: 0.5 });
  });

  test('opening the library does not load the audio of the files it lists', async ({ page }) => {
    page.on('dialog', (d) => d.accept());
    await page.addInitScript(() => {
      (window as any).__reads = [];
      for (const fn of ['get', 'getAll'] as const) {
        const real = IDBObjectStore.prototype[fn] as (...a: any[]) => IDBRequest;
        (IDBObjectStore.prototype as any)[fn] = function (this: IDBObjectStore, ...a: any[]) {
          if (this.name === 'docs' || this.name === 'library') (window as any).__reads.push(`${fn} ${this.name}`);
          return real.apply(this, a);
        };
      }
    });
    await openApp(page);
    await generateTone(page, 1);
    await waitSaved(page);
    await page.locator('.doc-tab-x').first().click();
    await expect(page.getByTestId('empty-record')).toBeVisible();
    await waitSaved(page);
    await page.reload();
    await expect(page.getByTestId('empty-record')).toBeVisible();
    await page.waitForTimeout(500);
    await page.evaluate(() => (window as any).__vipad.getState().setDialog({ type: 'library' }));
    await expect(page.getByTestId('recently-closed')).toContainText('Tone');
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => (window as any).__reads)).toEqual([]); // not at startup either
  });

  test('the multitrack session is restored after reload', async ({ page }) => {
    await openApp(page);
    await generateTone(page, 1);
    await page.getByTestId('multitrack-toggle').check();
    await page.getByTestId('mt-add-doc').click();
    await page.getByTestId('mt-add-track').click();
    await waitSaved(page);
    await page.reload();
    await page.waitForFunction(() => (window as any).__vipadMT);
    await expect.poll(() => page.evaluate(() => (window as any).__vipadMT.getState().session.tracks.length)).toBe(2);
  });
});
