import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import Module, { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Runs the real desktop main process file against a stand-in for Electron, to check what lands on disk.
type Handler = (e: unknown, o?: unknown) => Promise<any>;
const root = mkdtempSync(join(tmpdir(), 'vipad-desktop-'));
const dirs: Record<string, string> = Object.fromEntries(['userData', 'documents', 'downloads', 'sermons'].map((d) => [d, join(root, d)]));
const handlers = new Map<string, Handler>();
const anything: any = new Proxy(function () {}, { get: (_t, k) => (k === Symbol.toPrimitive ? () => '' : k === 'then' ? undefined : anything), apply: () => anything, construct: () => anything });
let saveTo: string | null = null;
let folderTo: string | null = null;
let dialogs = 0;
const M = Module as unknown as { _load: (r: string, ...rest: unknown[]) => unknown };
const load = M._load;

beforeAll(async () => {
  Object.values(dirs).forEach((d) => mkdirSync(d));
  const electron = {
    app: new Proxy({}, { get: (_t, k) => (k === 'getPath' ? (n: string) => dirs[n] : k === 'requestSingleInstanceLock' ? () => true : k === 'whenReady' ? () => Promise.resolve() : k === 'then' ? undefined : anything) }),
    BrowserWindow: anything, Menu: anything, shell: anything, session: anything,
    ipcMain: { handle: (n: string, h: Handler) => handlers.set(n, h), on: () => undefined },
    dialog: {
      showSaveDialog: async () => { dialogs++; return { canceled: !saveTo, filePath: saveTo }; },
      showOpenDialog: async () => { dialogs++; return { canceled: !folderTo, filePaths: [folderTo] }; },
    },
  };
  M._load = (r, ...rest) => (r === 'electron' ? electron : load.call(Module, r, ...rest));
  createRequire(import.meta.url)('../../electron/main.cjs');
  await new Promise((r) => setTimeout(r, 50));
});
beforeEach(() => { dialogs = 0; });
afterAll(() => { M._load = load; rmSync(root, { recursive: true, force: true }); });

const call = (name: string, o?: unknown) => Promise.resolve(handlers.get(name)!({}, o));
const data = new Uint8Array([1, 2, 3]);

it('exports without any dialog: Downloads first, then the chosen folder, never overwriting', async () => {
  expect(await call('vipad:export-write', { name: 'a.mp3', data })).toEqual({ name: 'a.mp3', folder: dirs.downloads });
  expect(dialogs).toBe(0);
  folderTo = dirs.sermons;
  expect(await call('vipad:export-pick')).toBe(dirs.sermons);
  dialogs = 0;
  await call('vipad:export-write', { name: 'a.mp3', data });
  await call('vipad:export-write', { name: 'a.mp3', data });
  expect(readdirSync(dirs.sermons).sort()).toEqual(['a (2).mp3', 'a.mp3']);
  expect([...readFileSync(join(dirs.sermons, 'a.mp3'))]).toEqual([1, 2, 3]);
  expect(dialogs).toBe(0);
});

it('exports cannot leave the folder or write other kinds of file', async () => {
  await call('vipad:export-write', { name: '../../evil.wav', data });
  expect(existsSync(join(root, 'evil.wav'))).toBe(false);
  await expect((async () => call('vipad:export-write', { name: 'run.exe', data }))()).rejects.toThrow('Not an audio file');
});

it('Save As asks once, before writing, and adds the right extension', async () => {
  saveTo = join(dirs.documents, 'Talk');
  const type = { name: 'FLAC', ext: 'flac' };
  const path = await call('vipad:file-ask', { defaultName: 'Talk.flac', type });
  expect(path).toBe(join(dirs.documents, 'Talk.flac'));
  expect(existsSync(path)).toBe(false);
  expect(await call('vipad:file-save', { defaultName: 'Talk.flac', path, type, data })).toMatchObject({ name: 'Talk.flac' });
  expect(dialogs).toBe(1);
});

it('a project keeps saving to the same file without asking again', async () => {
  saveTo = join(dirs.documents, 'Talk');
  const chosen = await call('vipad:file-ask', { defaultName: 'Talk.vipad', type: { name: 'Vipad project', ext: 'vipad' } });
  const first = await call('vipad:file-save', { defaultName: 'Talk.vipad', path: chosen, data });
  expect(first.name).toBe('Talk.vipad');
  await call('vipad:file-save', { defaultName: 'Talk.vipad', path: first.path, data });
  expect(dialogs).toBe(1);
});
