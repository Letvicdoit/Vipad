// Smoke test for a packaged desktop build:
//   node tests/e2e/desktop.electron.cjs <path-to-executable> [screenshot.png]
// (on Linux CI wrap with `xvfb-run -a`). Connects over the DevTools protocol because
// packaged Electron apps disable Node inspector flags.
const { spawn } = require('node:child_process');
const { chromium } = require('playwright');

(async () => {
  const exe = process.argv[2];
  const port = 9300 + Math.floor(Math.random() * 500);
  // a fresh profile each run, so files restored from a previous run never hide the start screen
  const profile = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'vipad-profile-'));
  const child = spawn(exe, ['--no-sandbox', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`], { stdio: 'ignore' });
  let browser;
  for (let i = 0; i < 60 && !browser; i++) {
    try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  if (!browser) throw new Error('desktop app did not start');
  let win;
  for (let i = 0; i < 40 && !win; i++) {
    win = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('app.html'));
    if (!win) await new Promise((r) => setTimeout(r, 250));
  }
  await win.waitForSelector('[data-testid=empty-generate]', { timeout: 20000 });
  await win.click('[data-testid=empty-generate]');
  await win.click('[data-testid=generate-insert]');
  await win.waitForSelector('[data-testid=waveform]');
  await win.click('[data-testid=select-all]');
  await win.click('[data-testid=tab-levels]');
  await win.click('[data-testid=fx-normalize]');
  await win.click('[data-testid=effect-apply]');
  await win.waitForSelector('.toast-success');
  // desktop bridge: preload is loaded and can create a desktop shortcut
  const bridge = await win.evaluate(() => typeof window.vipadDesktop?.createShortcut === 'function');
  if (!bridge) throw new Error('desktop bridge (preload) missing');
  if (process.platform === 'linux') {
    const r = await win.evaluate(() => window.vipadDesktop.createShortcut());
    if (!r.ok) throw new Error('createShortcut failed: ' + r.error);
    console.log('shortcut:', r.path);
  }
  // platform encoders (Opus) must be available in the packaged app too
  const enc = await win.evaluate(async () => ({ secure: isSecureContext, opus: (await window.AudioEncoder?.isConfigSupported({ codec: 'opus', sampleRate: 48000, numberOfChannels: 2, bitrate: 128000 }))?.supported ?? false }));
  console.log('encoders:', JSON.stringify(enc));
  if (!enc.opus) throw new Error('Opus encoder unavailable in desktop app');
  // Vipad Link VBAN: send a packet to ourselves over UDP through the main process and receive it back
  const vbanRes = await win.evaluate(() => new Promise((resolve) => {
    const l = window.vipadDesktop.link;
    const off = l.onVbanAudio((p) => { off(); resolve({ ok: true, sampleRate: p.sampleRate, channels: p.channels, n: p.samples.length, last: p.samples[p.samples.length - 1] }); });
    setTimeout(() => resolve({ ok: false }), 4000);
    void l.vbanRecvStart({ port: 26980, streamName: '' }).then(() => l.vbanSendStart({ host: '127.0.0.1', port: 26980, streamName: 'Smoke' })).then(() => {
      const pcm = Int16Array.from({ length: 512 }, (_, i) => i);
      l.vbanPacket(48000, 2, pcm);
    });
  }));
  console.log('vban:', JSON.stringify(vbanRes));
  if (!vbanRes.ok || vbanRes.n !== 512 || vbanRes.last !== 511) throw new Error('VBAN loopback failed');
  // Export writes straight into the export folder, without a dialog
  const exported = await win.evaluate(() => window.vipadDesktop.exports.write({ name: 'vipad-smoke.wav', data: new Uint8Array([1, 2, 3]) }));
  const exportedPath = require('node:path').join(exported.folder, exported.name);
  if (require('node:fs').statSync(exportedPath).size !== 3) throw new Error('export did not reach the folder');
  require('node:fs').unlinkSync(exportedPath);
  console.log('export:', exportedPath);
  // Clean Voice: the AI engine must load inside the packaged app (file://)
  await win.click('[data-testid=tab-home]');
  await win.click('[data-testid=clean-voice]');
  await win.getByText('Clean Voice (AI) applied').waitFor({ timeout: 30000 });
  console.log('clean voice: ok');
  // .vipad projects: double-clicking one while Vipad is open sends it to the running app (second instance),
  // and Save then writes straight back to that file without asking again
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const projectPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vipad-')), 'Fixture tone.vipad');
  fs.copyFileSync(path.join(__dirname, '..', 'fixtures', 'tone.vipad'), projectPath);
  const second = spawn(exe, ['--no-sandbox', `--user-data-dir=${profile}`, projectPath], { stdio: 'ignore' });
  await win.waitForFunction(() => document.querySelector('.doc-tab.on')?.textContent?.includes('Fixture tone'), null, { timeout: 15000 });
  second.kill();
  const sizeBefore = fs.statSync(projectPath).size;
  const saved = await win.evaluate(async (p) => {
    const data = new Uint8Array(4096).fill(7);
    data.set(new TextEncoder().encode('VIPADPRJ'));
    return window.vipadDesktop.files.save({ defaultName: 'x.vipad', data, path: p });
  }, projectPath);
  if (!saved || saved.path !== projectPath || fs.statSync(projectPath).size === sizeBefore) throw new Error('Save did not write back to the opened project: ' + JSON.stringify(saved));
  console.log('vipad project: opened from the OS and saved back to', saved.name);
  if (process.argv[3]) await win.screenshot({ path: process.argv[3] });
  console.log(JSON.stringify({ ok: true, title: await win.title(), page: win.url().replace(/.*\//, '') }));
  await browser.close().catch(() => {});
  child.kill();
  // double-clicking a file while Vipad is closed: the app must start with that file open
  const coldPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vipad-')), 'Cold start.vipad');
  fs.copyFileSync(path.join(__dirname, '..', 'fixtures', 'tone.vipad'), coldPath);
  const cold = spawn(exe, ['--no-sandbox', `--remote-debugging-port=${port + 500}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'vipad-profile-'))}`, coldPath], { stdio: 'ignore' });
  try {
    let page;
    for (let i = 0; i < 60 && !page; i++) {
      try {
        const b = await chromium.connectOverCDP(`http://127.0.0.1:${port + 500}`);
        page = b.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('app.html'));
        if (!page) await b.close();
      } catch { /* not started yet */ }
      if (!page) await new Promise((r) => setTimeout(r, 500));
    }
    if (!page) throw new Error('desktop app did not start with a file');
    await page.waitForFunction(() => document.querySelector('.doc-tab.on')?.textContent?.includes('Fixture tone'), null, { timeout: 15000, polling: 200 });
    console.log('cold start: file opened');
  } finally {
    cold.kill();
  }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
