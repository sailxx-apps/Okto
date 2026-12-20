import { expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

// Exercise connect itself; only Firebase transport and UI state wrappers are replaced.
async function createSync(store: unknown, isBundledAndroid = false) {
  let source = readFileSync(new URL('../src/lib/sync.svelte.ts', import.meta.url), 'utf8');
  const ts = await import('typescript');
  source = source.replace(/^import .*;\n/gm, '').replace(/const config = \{[\s\S]*?\n\};/, 'const config = {};')
    .replace('export const syncEnabled = Boolean(config.apiKey && config.projectId);', 'const syncEnabled = true;')
    .replace('export const sync = new Sync();', 'return new Sync();');
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText.replace(/export \{\};?/, '');
  const { initialMerge } = await import('../src/lib/merge');
  const { normSettings } = await import('../src/lib/model');
  const saved = new Map<string, string>();
  const localStorage = { setItem: (key: string, value: string) => saved.set(key, value), getItem: (key: string) => saved.get(key) ?? null };
  return new Function('store', 'initialMerge', '$state', 'navigator', 'isBundledAndroid', 'normSettings', 'localStorage', 'crypto', js)(store, initialMerge, (x: unknown) => x, { onLine: true }, isBundledAndroid, normSettings, localStorage, globalThis.crypto);
}

it('uploads edits made during initial reads and commits after older initial batches', async () => {
  let listener: ((c: string, r: any) => void) | undefined;
  let local: Record<string, any> = { id: 'n', updatedAt: 1, text: 'old' };
  const cloud = new Map<string, any>();
  let reads = 0, commits = 0;
  const edit = (stamp: number) => {
    local = { ...local, updatedAt: stamp, text: `edit${stamp}` };
    listener?.('notes', { ...local });
  };
  const snapshot = () => Object.fromEntries(['tasks','lists','sessions','counters','notes','habits','health','money','settings'].map(c => [c, c === 'settings' ? { id: 'main', updatedAt: 0 } : c === 'notes' ? { n: {...local} } : {}]));
  const store = {
    snapshot, onChange: (fn: typeof listener) => { listener = fn; return () => { listener = undefined; }; },
    applyRemote: (_c: string, records: any[]) => { for (const r of records) if (r.id === 'n' && r.updatedAt > local.updatedAt) local = r; },
    dropLocal: vi.fn(), device: { liveAt: 0 }, liveDoc: () => ({}), applyLive: () => false,
    onLive: () => () => {},
  };
  const fs = {
    collection: (_db: any, _u: string, _uid: string, c: string) => c,
    doc: (...args: string[]) => args.join('/'),
    getDocs: async () => { if (++reads === 1) edit(2); return { forEach: () => {} }; },
    writeBatch: () => {
      const writes: [string, any][] = [];
      return { set: (ref: string, rec: any) => writes.push([ref, rec]), commit: async () => {
        if (++commits === 1) edit(3);
        for (const [key, rec] of writes) cloud.set(key,rec);
        if (writes.some(([,r]) => r.updatedAt === 3)) edit(4);
      } };
    },
    setDoc: async (key: string, rec: any) => { cloud.set(key,rec); },
    onSnapshot: () => () => {}, getDoc: async () => ({ exists: () => false, data: () => ({}) }),
  };
  const sync = await createSync(store);
  sync.fb = { db: {}, fs };
  await sync.connect('u');
  expect(sync.state).toBe('synced');
  expect(cloud.get('notes/n')).toMatchObject({ updatedAt: 4, text: 'edit4' });
  edit(5);
  await Promise.resolve();
  expect(cloud.get('notes/n').updatedAt).toBe(5);
});

it('restores account appearance on first Android sign-in even if onboarding was just dismissed', async () => {
  const account = { id: 'main', updatedAt: 1, theme: 'dark', dashboard: [{ type: 'github' }], hiddenSections: ['calls'] };
  const local = { id: 'main', updatedAt: 10, theme: 'system', onboarded: true };
  const store = {
    snapshot: () => ({ settings: local, tasks: {}, lists: {}, sessions: {}, counters: {}, notes: {}, habits: {}, health: {}, money: {} }),
    onChange: () => () => {}, applyRemote: vi.fn(), dropLocal: vi.fn(), device: { androidSettingsOwner: null, liveAt: 0 },
    restoreAccountSettings: vi.fn(), onLive: () => () => {},
  };
  const writeBatch = vi.fn();
  const getDocs = vi.fn(async (collection: string) => ({
    metadata: { fromCache: false },
    forEach: (read: (doc: { id: string; data: () => typeof account }) => void) => {
      if (collection === 'settings') read({ id: 'main', data: () => account });
    },
  }));
  const sync = await createSync(store, true);
  sync.fb = { db: {}, fs: {
    collection: (_db: unknown, _users: string, _uid: string, collection: string) => collection,
    doc: () => '', getDocs, writeBatch, onSnapshot: () => () => {}, getDoc: async () => ({ exists: () => false }),
  } };
  await sync.connect('existing-user');
  expect(getDocs.mock.calls[0]).toEqual(['settings']);
  expect(store.restoreAccountSettings).toHaveBeenCalledWith(account, 'existing-user');
  expect(writeBatch).not.toHaveBeenCalled();
});

it('restores only health dates absent both locally and on the server', async () => {
  const local: Record<string, any> = { '2026-01-01': { id: '2026-01-01', water: 9 } };
  const cloud = new Map<string, any>([['users/u/health/2026-01-02', { water: 7 }]]);
  const store = { snapshot: () => ({ health: local }), applyRemote: (_c: string, rows: any[]) => rows.forEach(row => local[row.id] = row) };
  const fs = {
    waitForPendingWrites: async () => {}, doc: (...parts: unknown[]) => parts.slice(1).join('/'),
    runTransaction: async (_db: unknown, fn: (tx: any) => Promise<unknown>) => fn({ get: async (ref: string) => ({ exists: () => cloud.has(ref) }), set: (ref: string, value: any) => cloud.set(ref, value) }),
  };
  const sync = await createSync(store);
  sync.fb = { db: {}, fs, auth: { currentUser: { uid: 'u' } } }; sync.restoreReady = true;
  const day = (id: string) => ({ id, water: 3, sleep: 8, weight: 70, updatedAt: 10, deleted: false });
  expect(await sync.restoreHealth([day('2026-01-01'), day('2026-01-02'), day('2026-01-03')])).toEqual({ restored: 1, conflicts: 2 });
  expect(local['2026-01-01'].water).toBe(9);
  expect(cloud.get('users/u/health/2026-01-02').water).toBe(7);
  expect(local['2026-01-03'].water).toBe(3);
});

it('archives prior settings and refuses a changed cloud version', async () => {
  const { defaultSettings } = await import('../src/lib/model');
  let settings = { ...defaultSettings('en'), theme: 'dark', updatedAt: 4 };
  const cloud = new Map<string, any>([['users/u/settings/main', structuredClone(settings)]]);
  const store = { device: {}, snapshot: () => ({ settings }), applyRemote: (_c: string, rows: any[]) => { settings = rows[0]; } };
  const fs = {
    waitForPendingWrites: async () => {}, doc: (...parts: unknown[]) => parts.slice(1).join('/'),
    runTransaction: async (_db: unknown, fn: (tx: any) => Promise<unknown>) => fn({ get: async (ref: string) => ({ exists: () => cloud.has(ref), data: () => cloud.get(ref) }), set: (ref: string, value: any) => cloud.set(ref, value) }),
  };
  const sync = await createSync(store);
  sync.fb = { db: {}, fs, auth: { currentUser: { uid: 'u' } } }; sync.restoreReady = true;
  const candidate = { ...defaultSettings('en'), theme: 'light', updatedAt: 2 };
  expect(await sync.restoreSettings(candidate)).toBe(true);
  expect(settings.theme).toBe('light');
  expect([...cloud.entries()].find(([key]) => key.includes('/restoreHistory/'))?.[1].settings.theme).toBe('dark');
  cloud.set('users/u/settings/main', { ...settings, theme: 'system', updatedAt: settings.updatedAt + 1 });
  expect(await sync.restoreSettings(candidate)).toBe(false);
  expect(cloud.get('users/u/settings/main').theme).toBe('system');
});

it('does not replace settings when a local edit occurs during the transaction', async () => {
  const { defaultSettings } = await import('../src/lib/model');
  let settings = { ...defaultSettings('en'), theme: 'dark', updatedAt: 4 };
  const before = structuredClone(settings), writes: unknown[] = [];
  const store = { device: {}, snapshot: () => ({ settings }), applyRemote: vi.fn() };
  const fs = {
    waitForPendingWrites: async () => {}, doc: (...parts: unknown[]) => parts.slice(1).join('/'),
    runTransaction: async (_db: unknown, fn: (tx: any) => Promise<unknown>) => fn({ get: async () => { settings = { ...settings, name: 'new edit', updatedAt: 5 }; return { exists: () => true, data: () => before }; }, set: (...args: unknown[]) => writes.push(args) }),
  };
  const sync = await createSync(store);
  sync.fb = { db: {}, fs, auth: { currentUser: { uid: 'u' } } }; sync.restoreReady = true;
  await expect(sync.restoreSettings(defaultSettings('en'))).rejects.toThrow('Settings changed');
  expect(writes).toHaveLength(0);
  expect(settings.name).toBe('new edit');
});

it.skipIf(!process.env.OKTO_RESTORE_EMULATOR)('restores with real Firestore transactions in an isolated emulator', async () => {
  const { initializeApp, deleteApp } = await import('firebase/app');
  const fs = await import('firebase/firestore');
  const { defaultSettings } = await import('../src/lib/model');
  const app = initializeApp({ projectId: 'demo-okto-restore', apiKey: 'test', appId: 'test' }, `restore-${crypto.randomUUID()}`);
  const db = fs.getFirestore(app);
  fs.connectFirestoreEmulator(db, '127.0.0.1', 8189);
  const uid = `test-${crypto.randomUUID()}`;
  const healthRef = fs.doc(db, 'users', uid, 'health', '2026-01-02');
  const settingsRef = fs.doc(db, 'users', uid, 'settings', 'main');
  let settings = { ...defaultSettings('en'), theme: 'dark', updatedAt: 4 };
  const health: Record<string, any> = {};
  const store = { device: {}, snapshot: () => ({ settings, health }), applyRemote: (c: string, rows: any[]) => { if (c === 'settings') settings = rows[0]; else rows.forEach(row => health[row.id] = row); } };
  try {
    await fs.setDoc(healthRef, { id: '2026-01-02', water: 7, updatedAt: 1 });
    await fs.setDoc(settingsRef, settings);
    const sync = await createSync(store);
    sync.fb = { db, fs, auth: { currentUser: { uid } } }; sync.restoreReady = true;
    const day = (id: string) => ({ id, water: 3, sleep: 8, weight: 70, updatedAt: 10, deleted: false });
    expect(await sync.restoreHealth([day('2026-01-02'), day('2026-01-03')])).toEqual({ restored: 1, conflicts: 1 });
    expect((await fs.getDoc(healthRef)).data()?.water).toBe(7);
    expect(await sync.restoreSettings({ ...defaultSettings('en'), theme: 'light', updatedAt: 2 })).toBe(true);
    expect((await fs.getDoc(settingsRef)).data()?.theme).toBe('light');
    const history = await fs.getDocs(fs.collection(db, 'users', uid, 'restoreHistory'));
    expect(history.size).toBe(1);
    expect(history.docs[0].data().settings.theme).toBe('dark');
  } finally { await fs.terminate(db); await deleteApp(app); }
}, 30000);

it('does not attach old listeners after a connection is replaced', async () => {
  let releaseFirst!: (value: any) => void;
  let reads = 0;
  const snap = { forEach: () => {} };
  const getDocs = vi.fn(() => ++reads === 1 ? new Promise(resolve => { releaseFirst = resolve; }) : Promise.resolve(snap));
  const onSnapshot = vi.fn(() => () => {});
  const store = {
    snapshot: () => ({ settings: { id: 'main', updatedAt: 0 }, tasks: {}, lists: {}, sessions: {}, counters: {}, notes: {}, habits: {}, health: {}, money: {} }),
    onChange: () => () => {}, applyRemote: vi.fn(), dropLocal: vi.fn(), device: { liveAt: 0 }, onLive: () => () => {},
  };
  const sync = await createSync(store);
  sync.fb = { db: {}, fs: {
    collection: (_db: unknown, _users: string, _uid: string, collection: string) => collection,
    doc: () => '', getDocs, onSnapshot, getDoc: async () => ({ exists: () => false, data: () => undefined }),
    writeBatch: () => ({ set: () => {}, commit: async () => {} }),
  } };
  const old = sync.connect('u');
  await sync.connect('u');
  const listeners = onSnapshot.mock.calls.length;
  releaseFirst(snap);
  await old;
  expect(onSnapshot).toHaveBeenCalledTimes(listeners);
  expect(sync.state).toBe('synced');
});
