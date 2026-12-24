import { test, expect, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { openApp, docInfo, generateTone, openMenu, menuItem } from './helpers';

/** Replace the browser's save picker with a fake file that records every write. */
async function fakeSavePicker(page: Page) {
  await page.addInitScript(() => {
    const w = window as any;
    w.__picks = 0;
    w.__writes = [] as { name: string; size: number; head: string }[];
    w.showSaveFilePicker = async (o: { suggestedName: string }) => {
      w.__picks++;
      const name = o.suggestedName;
      return {
        name,
        createWritable: async () => {
          const parts: Blob[] = [];
          return {
            write: async (d: BlobPart) => { parts.push(new Blob([d])); },
            close: async () => {
              const b = new Blob(parts);
              const head = new TextDecoder().decode(new Uint8Array(await b.slice(0, 8).arrayBuffer()));
              w.__writes.push({ name, size: b.size, head });
              w.__lastFile = b;
            },
          };
        },
      };
    };
  });
}
const picks = (page: Page) => page.evaluate(() => (window as any).__picks as number);
const writes = (page: Page) => page.evaluate(() => (window as any).__writes as { name: string; size: number; head: string }[]);

test.describe('.vipad project files', () => {
  test.beforeEach(async ({ page }) => {
    page.on('pageerror', (e) => { throw e; });
  });

  test('a recording saves to a .vipad file and reopens with its markers, ready to export', async ({ page }) => {
    await page.addInitScript(() => { (window as any).showSaveFilePicker = undefined; });
    await openApp(page);
    await page.getByTestId('topbar-record').click();
    await page.waitForTimeout(1500);
    await page.getByTestId('rec-badge').click();
    await expect(page.getByTestId('waveform')).toBeVisible();
    await page.keyboard.press('m'); // a marker, to prove edits survive
    const before = (await docInfo(page))!;
    expect(before.length).toBeGreaterThan(0);
    // Save from the toolbar: the file is downloaded as <name>.vipad
    const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('save').click()]);
    expect(dl.suggestedFilename()).toBe(`${before.name}.vipad`.replace(/[\\/:*?"<>|]+/g, '_'));
    await expect(page.locator('.toast-success').last()).toContainText('.vipad');
    expect(await page.evaluate(() => (window as any).__vipad.getState().active().dirty)).toBe(false);
    const bytes = readFileSync((await dl.path())!);
    expect(bytes.subarray(0, 8).toString()).toBe('VIPADPRJ');

    // close it, then open the project again
    await page.evaluate(() => { const s = (window as any).__vipad.getState(); s.closeDoc(s.active().id); });
    await page.getByTestId('file-input').setInputFiles({ name: 'take.vipad', mimeType: 'application/octet-stream', buffer: bytes });
    await expect.poll(async () => (await docInfo(page))?.length ?? 0).toBe(before.length);
    const after = (await docInfo(page))!;
    expect([after.sampleRate, after.channels, after.peak]).toEqual([before.sampleRate, before.channels, before.peak]);
    expect(await page.evaluate(() => (window as any).__vipad.getState().active().markers.length)).toBe(1);

    // and it exports like any other file
    await page.getByTestId('export').click();
    await page.getByTestId('fmt-wav').click();
    const [wav] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-confirm').click()]);
    expect(wav.suggestedFilename()).toMatch(/\.wav$/);
  });

  test('Ctrl+S asks where to save once, then updates the same file; Save As asks again', async ({ page }) => {
    await fakeSavePicker(page);
    await openApp(page);
    await generateTone(page, 1);
    await page.keyboard.press('Control+s');
    await expect.poll(() => writes(page)).toHaveLength(1);
    expect(await picks(page)).toBe(1);
    expect((await writes(page))[0]).toMatchObject({ name: 'Tone.vipad', head: 'VIPADPRJ' });
    // edit, then save again: no picker, same file rewritten
    await page.getByTestId('select-all').click();
    await page.getByTestId('silence').click();
    expect(await page.evaluate(() => (window as any).__vipad.getState().active().dirty)).toBe(true);
    await page.keyboard.press('Control+s');
    await expect.poll(() => writes(page)).toHaveLength(2);
    expect(await picks(page)).toBe(1);
    expect(await page.evaluate(() => (window as any).__vipad.getState().active().dirty)).toBe(false);
    // Save As always asks
    await openMenu(page, 'File');
    await menuItem(page, 'menu-save-as').click();
    await page.getByTestId('save-as-confirm').click();
    await expect.poll(() => picks(page)).toBe(2);
    expect((await writes(page)).at(-1)).toMatchObject({ name: 'Tone.vipad', head: 'VIPADPRJ' });
  });

  test('saving shows a progress bar that moves while the app keeps working', async ({ page }) => {
    await fakeSavePicker(page);
    await openApp(page);
    // a minute of noise: long enough to watch, and it does not compress to nothing
    await page.evaluate(() => {
      const make = () => { const c = new Float32Array(48000 * 60); for (let i = 0; i < c.length; i++) c[i] = Math.random() * 0.5 - 0.25; return c; };
      (window as any).__vipad.getState().newDoc('Long', { sampleRate: 48000, channels: [make(), make()] });
      const w = window as any;
      w.__seen = [];
      const look = () => {
        const v = document.querySelector('[data-testid=progress]')?.getAttribute('aria-valuenow');
        if (v != null && w.__seen.at(-1) !== Number(v)) w.__seen.push(Number(v));
        requestAnimationFrame(look);
      };
      look();
    });
    for (const type of ['vipad', 'mp3', 'wav']) {
      await page.evaluate(() => { (window as any).__seen = []; });
      const n = (await writes(page)).length;
      await page.keyboard.press('Control+Shift+S');
      await page.getByTestId('save-as-type').selectOption(type);
      await page.getByTestId('save-as-confirm').click();
      await expect.poll(() => writes(page), { timeout: 60_000 }).toHaveLength(n + 1);
      await expect(page.getByTestId('busy')).toHaveCount(0);
      const seen = await page.evaluate(() => (window as any).__seen as number[]);
      expect(seen.length, `${type}: ${seen}`).toBeGreaterThan(3);
      expect([...seen].sort((a, b) => a - b), type).toEqual(seen);
    }
  });

  test('Save As writes other audio formats under the chosen name', async ({ page }) => {
    await fakeSavePicker(page);
    await openApp(page);
    await generateTone(page, 1);
    for (const [type, head] of [['wav', 'RIFF'], ['flac', 'fLaC'], ['mp3', 'ID3']]) {
      const n = (await writes(page)).length;
      await page.keyboard.press('Control+Shift+S');
      await page.getByTestId('save-as-name').fill('My take');
      await page.getByTestId('save-as-type').selectOption(type);
      await page.getByTestId('save-as-confirm').click();
      await expect.poll(() => writes(page)).toHaveLength(n + 1);
      const last = (await writes(page)).at(-1)!;
      expect(last.name).toBe(`My take.${type}`);
      expect(last.head.startsWith(head)).toBe(true);
    }
  });

  test('saving during a recording finishes the take first and saves it', async ({ page }) => {
    await fakeSavePicker(page);
    await openApp(page);
    await page.getByTestId('topbar-record').click();
    await page.waitForTimeout(1200);
    await page.keyboard.press('Control+s');
    await expect.poll(() => writes(page)).toHaveLength(1);
    expect(await page.evaluate(() => (window as any).__vipadRec.getState().status)).toBe('idle');
    const d = (await docInfo(page))!;
    expect(d.length / d.sampleRate).toBeGreaterThan(0.8);
    // the saved file holds the whole take, not the empty tab it started in
    const saved = await page.evaluate(async () => {
      const w = window as any;
      const p = await w.__vipadProject.decodeProject(new Uint8Array(await w.__lastFile.arrayBuffer()), () => 'x');
      return p.docs[0].audio.channels[0].length;
    });
    expect(saved).toBe(d.length);
  });

  test('Save All Tabs bundles every tab into one project that reopens them all', async ({ page }) => {
    await page.addInitScript(() => { (window as any).showSaveFilePicker = undefined; });
    await openApp(page);
    await generateTone(page, 1);
    await page.evaluate(() => (window as any).__vipad.getState().newDoc('Second', { sampleRate: 44100, channels: [new Float32Array(4410).fill(0.1)] }));
    await openMenu(page, 'File');
    const [dl] = await Promise.all([page.waitForEvent('download'), menuItem(page, 'menu-save-all').click()]);
    const bytes = readFileSync((await dl.path())!);
    await page.evaluate(() => (window as any).__vipad.getState().closeAll());
    await page.getByTestId('file-input').setInputFiles({ name: 'all.vipad', mimeType: 'application/octet-stream', buffer: bytes });
    await expect.poll(() => page.locator('.doc-tab').count()).toBe(2);
    expect(await page.locator('.doc-tab-name').allTextContents()).toEqual(['Tone', 'Second']);
  });
});

test.describe('nothing is repeated', () => {
  test('menus, toolbar tabs and toolbar icons have no duplicates', async ({ page }) => {
    await openApp(page);
    await generateTone(page, 1);
    // the ☰ menu is hidden while the menu bar shows the same menus
    await expect(page.getByRole('menubar')).toBeVisible();
    await expect(page.getByTestId('main-menu')).toBeHidden();
    // each menu item lives in one menu only
    const names = await page.$$eval('.menubar .mb-top > button', (bs) => bs.map((b) => b.textContent!.trim()));
    const seen = new Map<string, string>();
    for (const n of names) {
      await page.getByTestId(`mb-${n}`).click();
      const items = await page.$$eval('.mb-drop > li > button', (bs) => bs.map((b) => (b.querySelector('span')?.textContent ?? b.textContent ?? '').replace(/^✓ /, '').trim()));
      for (const i of items) {
        if (/^\d+\. /.test(i)) continue; // open files listed in Window
        expect(seen.get(i), `"${i}" is in both ${seen.get(i)} and ${n}`).toBeUndefined();
        seen.set(i, n);
      }
      await page.keyboard.press('Escape');
    }
    // each toolbar button and icon appears once across all toolbar tabs
    const labels = new Map<string, string>();
    const icons = new Map<string, string>();
    for (const tab of await page.$$eval('.topbar .tabs button', (bs) => bs.map((b) => b.getAttribute('data-testid')!))) {
      await page.getByTestId(tab).click();
      for (const b of await page.$$eval('.ribbon .rb-btn', (bs) => bs.map((x) => ({ l: x.textContent!.trim(), i: [...(x.querySelector('svg')?.classList ?? [])].find((c) => c.startsWith('lucide-') && c !== 'lucide-icon') ?? '' })))) {
        expect(labels.get(b.l), `toolbar button "${b.l}" repeated`).toBeUndefined();
        expect(icons.get(b.i), `icon ${b.i} used for "${icons.get(b.i)}" and "${b.l}"`).toBeUndefined();
        labels.set(b.l, tab);
        icons.set(b.i, b.l);
      }
    }
    // Record lives in the top bar only; the transport has play/stop but no second record button
    await expect(page.getByTestId('topbar-record')).toBeVisible();
    await expect(page.locator('.transport').getByRole('button', { name: 'Record', exact: true })).toHaveCount(0);
    // Export lives in the top bar only
    await expect(page.getByRole('button', { name: /^Export$/ })).toHaveCount(1);
  });
});

test.describe('export folder', () => {
  test('exports go straight into the chosen folder, are never overwritten, and the choice is remembered', async ({ page }) => {
    page.on('pageerror', (e) => { throw e; });
    // a real folder handle (the browser's private storage) stands in for one picked on disk
    await page.addInitScript(() => {
      (window as any).showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('Sermons', { create: true });
      (window as any).showSaveFilePicker = () => { throw new Error('a save dialog opened'); };
    });
    let downloads = 0;
    page.on('download', () => downloads++);
    await openApp(page);
    await generateTone(page, 1);
    const files = () => page.evaluate(async () => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('Sermons', { create: true });
      const out: string[] = [];
      for await (const [name, h] of (dir as any).entries()) out.push(`${name} ${(await h.getFile()).size > 1000 ? 'ok' : 'empty'}`);
      return out.sort();
    });
    await page.keyboard.press('Control+e');
    await page.getByTestId('export-folder-choose').click();
    await expect(page.getByTestId('export-folder')).toHaveText('Sermons');
    await page.getByTestId('export-confirm').click();
    await expect(page.getByText(/Exported Tone\.mp3 to Sermons/)).toBeVisible();
    await page.reload();
    await expect(page.getByTestId('waveform')).toBeVisible();
    await page.keyboard.press('Control+e');
    await expect(page.getByTestId('export-folder')).toHaveText('Sermons');
    await page.getByTestId('export-confirm').click();
    await expect(page.getByText(/Exported Tone \(2\)\.mp3 to Sermons/)).toBeVisible();
    expect(await files()).toEqual(['Tone (2).mp3 ok', 'Tone.mp3 ok']);
    expect(downloads).toBe(0);
  });
});
