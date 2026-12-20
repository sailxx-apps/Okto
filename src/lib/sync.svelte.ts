// Optional cloud sync through Firebase (free Spark plan). Without VITE_FIREBASE_* the app stays local-only.
import type { User } from 'firebase/auth';
import { initialMerge } from './merge';
import { newPasswordIssue } from './passwordPolicy';
import { normSettings, type Collection, type HealthDay, type Settings } from './model';
import { store } from './store.svelte';
import { androidCall, isBundledAndroid } from './android';

export type SyncState = 'off' | 'signed-out' | 'syncing' | 'synced' | 'offline' | 'error';

const config = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY as string | undefined,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined,
  appId: import.meta.env.VITE_FIREBASE_APP_ID as string | undefined,
};
export const syncEnabled = Boolean(config.apiKey && config.projectId);

const COLLECTIONS: Collection[] = ['settings', 'tasks', 'lists', 'sessions', 'counters', 'notes', 'habits', 'health', 'money'];
// Firestore rejects `undefined` values.
const clean = <T>(v: T): T => JSON.parse(JSON.stringify(v));

class Sync {
  state = $state<SyncState>(syncEnabled ? 'signed-out' : 'off');
  user = $state<{ name: string; email: string; verified: boolean; hasPassword: boolean } | null>(null);
  authReady = $state(!syncEnabled);
  signingIn = $state(false);
  private fb: any = null;
  private stops: (() => void)[] = [];
  private pending = 0;
  private starting: Promise<void> | null = null;
  private generation = 0;
  private restoreReady = false;

  async start() {
    if (!syncEnabled || this.fb) return;
    this.starting ??= this.initialize().finally(() => { this.starting = null; });
    await this.starting;
  }

  private async initialize() {
    try {
      const [{ initializeApp }, auth, fs] = await Promise.all([import('firebase/app'), import('firebase/auth'), import('firebase/firestore')]);
      const app = initializeApp(config);
      const db = fs.initializeFirestore(app, { localCache: fs.persistentLocalCache({ tabManager: fs.persistentMultipleTabManager() }) });
      const authInstance = isBundledAndroid
        ? auth.initializeAuth(app, { persistence: [auth.indexedDBLocalPersistence, auth.browserLocalPersistence] })
        : auth.getAuth(app);
      this.fb = { auth: authInstance, authMod: auth, db, fs };
      auth.onAuthStateChanged(this.fb.auth, (u: User | null) => {
        if (u) { this.showUser(u); void this.connect(u.uid); }
        else { this.user = null; this.disconnect(); this.state = 'signed-out'; }
        this.authReady = true;
      });
      window.addEventListener('online', () => { if (this.user) this.state = 'synced'; });
      window.addEventListener('offline', () => { if (this.user) this.state = 'offline'; });
    } catch (e) {
      console.error(e);
      this.state = 'error';
      this.authReady = true;
    }
  }

  private showUser(user: User) {
    this.user = {
      name: user.displayName ?? '', email: user.email ?? '', verified: user.emailVerified,
      hasPassword: user.providerData.some(({ providerId }) => providerId === 'password'),
    };
  }

  async emailAuth(mode: 'login' | 'register' | 'link', email: string, password: string) {
    if (mode !== 'login' && newPasswordIssue(password)) throw new Error('Invalid new password');
    await this.start();
    if (!this.fb) throw new Error('Firebase is unavailable');
    const { auth, authMod } = this.fb;
    await auth.authStateReady();
    let user: User;
    if (mode === 'link') {
      user = auth.currentUser;
      if (!user?.email || !user.emailVerified) throw new Error('A verified account is required');
      const credential = authMod.EmailAuthProvider.credential(user.email, password);
      user = (await authMod.linkWithCredential(user, credential)).user;
    } else {
      if (auth.currentUser) throw new Error('Already signed in');
      const result = mode === 'register'
        ? await authMod.createUserWithEmailAndPassword(auth, email, password)
        : await authMod.signInWithEmailAndPassword(auth, email, password);
      user = result.user;
    }
    this.showUser(user);
    const [widget, verification] = await Promise.allSettled([
      isBundledAndroid ? androidCall({ type: 'signInEmail', email: user.email, password, uid: user.uid }) : Promise.resolve(),
      mode === 'register' ? this.verifyEmail('send') : Promise.resolve(),
    ]);
    return { widgetReady: widget.status === 'fulfilled', verificationSent: verification.status === 'fulfilled' };
  }

  async resetPassword(email: string) {
    await this.start();
    if (!this.fb) throw new Error('Firebase is unavailable');
    const { auth, authMod } = this.fb;
    auth.languageCode = store.lang;
    try { await authMod.sendPasswordResetEmail(auth, email); }
    catch (error) {
      if ((error as { code?: string }).code !== 'auth/user-not-found') throw error;
    }
  }

  async verifyEmail(action: 'send' | 'refresh') {
    const user: User | undefined = this.fb?.auth.currentUser;
    if (!user) throw new Error('Sign-in is required');
    const { auth, authMod } = this.fb;
    auth.languageCode = store.lang;
    if (action === 'send') await authMod.sendEmailVerification(user);
    else { await user.reload(); this.showUser(user); }
    return user.emailVerified;
  }

  async signIn() {
    if (this.signingIn || this.user) return;
    this.signingIn = true;
    try {
      if (!this.fb) await this.start();
      if (!this.fb) throw new Error('Okto cloud sync is unavailable');
      if (isBundledAndroid) {
        const token = await androidCall<string | null>({ type: 'signIn' });
        const { GoogleAuthProvider, signInWithCredential } = this.fb.authMod;
        if (token) await signInWithCredential(this.fb.auth, GoogleAuthProvider.credential(token));
        return;
      }
      const { GoogleAuthProvider, signInWithPopup, signInWithRedirect } = this.fb.authMod;
      const provider = new GoogleAuthProvider();
      try { await signInWithPopup(this.fb.auth, provider); }
      catch (e: any) {
        if (e?.code === 'auth/popup-blocked' || e?.code === 'auth/operation-not-supported-in-this-environment') {
          await signInWithRedirect(this.fb.auth, provider);
        } else if (e?.code !== 'auth/popup-closed-by-user' && e?.code !== 'auth/cancelled-popup-request') {
          throw e;
        }
      }
    } catch (e) {
      console.error(e);
      store.toast(store.t('signInFailed'));
    } finally { this.signingIn = false; }
  }

  async signOut() {
    if (this.fb) await this.fb.authMod.signOut(this.fb.auth);
    if (isBundledAndroid) await androidCall({ type: 'signOut' });
  }

  async telegramLink(code: string | null) {
    await this.start();
    const uid = this.fb?.auth.currentUser?.uid;
    if (!uid) throw new Error('auth/no-current-user');
    const { connectTelegram, disconnectTelegram } = await import('./telegramLink');
    if (code === null) await disconnectTelegram(this.fb.db, uid);
    else await connectTelegram(this.fb.db, uid, code);
  }

  async trayBrowserCredential(): Promise<string> {
    if (!syncEnabled) throw new Error('Okto cloud sync is unavailable');
    const [{ initializeApp, deleteApp }, auth] = await Promise.all([import('firebase/app'), import('firebase/auth')]);
    const app = initializeApp(config, 'okto-tray-browser-sign-in');
    try {
      const instance = auth.initializeAuth(app, {
        persistence: auth.inMemoryPersistence,
        popupRedirectResolver: auth.browserPopupRedirectResolver,
      });
      const provider = new auth.GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      const result = await auth.signInWithPopup(instance, provider);
      const token = auth.GoogleAuthProvider.credentialFromResult(result)?.idToken;
      if (!token) throw new Error('Google did not return an identity token');
      return token;
    } finally {
      await deleteApp(app);
    }
  }

  async completeTraySignIn(idToken: string) {
    try {
      await this.start();
      if (!this.fb) throw new Error('Okto cloud sync is unavailable');
      const { GoogleAuthProvider, signInWithCredential } = this.fb.authMod;
      await signInWithCredential(this.fb.auth, GoogleAuthProvider.credential(idToken));
      return 'ok';
    } catch (error) {
      store.toast(store.t('syncError'));
      const code = (error as { code?: unknown } | null)?.code;
      return typeof code === 'string' && /^auth\/[a-z0-9-]{1,64}$/.test(code) ? code : 'auth/unknown';
    }
  }

  private disconnect() { this.generation++; this.restoreReady = false; this.stops.forEach((s) => s()); this.stops = []; }

  /** Create missing date records atomically. Never overwrite an existing cloud or local day. */
  async restoreHealth(records: HealthDay[]): Promise<{ restored: number; conflicts: number }> {
    if (!records.length) return { restored: 0, conflicts: 0 };
    if (!this.restoreReady || !this.fb?.auth.currentUser || !navigator.onLine) throw new Error('Online account sync is required');
    const { db, fs, auth } = this.fb;
    const uid = auth.currentUser.uid;
    await fs.waitForPendingWrites(db);
    let restored = 0, conflicts = 0;
    for (const record of records) {
      if (auth.currentUser?.uid !== uid || !this.restoreReady) throw new Error('Account changed');
      if (store.snapshot().health[record.id]) { conflicts++; continue; }
      const ref = fs.doc(db, 'users', uid, 'health', record.id);
      const added = await fs.runTransaction(db, async (tx: any) => {
        const remote = await tx.get(ref);
        if (auth.currentUser?.uid !== uid || !this.restoreReady) throw new Error('Account changed');
        if (remote.exists() || store.snapshot().health[record.id]) return false;
        tx.set(ref, clean(record));
        return true;
      });
      if (added) { restored++; if (!store.snapshot().health[record.id]) store.applyRemote('health', [record]); }
      else conflicts++;
    }
    return { restored, conflicts };
  }

  /** Preserve the previous settings in a private history document before replacing them. */
  async restoreSettings(candidate: Settings): Promise<boolean> {
    if (!this.restoreReady || !this.fb?.auth.currentUser || !navigator.onLine) throw new Error('Online account sync is required');
    const { db, fs, auth } = this.fb;
    const uid = auth.currentUser.uid;
    if (isBundledAndroid && store.device.androidSettingsOwner !== uid) throw new Error('Account settings are not ready');
    await fs.waitForPendingWrites(db);
    const previous = store.snapshot().settings;
    const expected = JSON.stringify(previous);
    const expectedNormalized = JSON.stringify(normSettings(previous, previous.lang));
    const backupKey = `okto-settings-before-restore-${crypto.randomUUID()}`;
    localStorage.setItem(backupKey, expected);
    if (localStorage.getItem(backupKey) !== expected) throw new Error('Cannot preserve previous settings');
    const ref = fs.doc(db, 'users', uid, 'settings', 'main');
    const history = fs.doc(db, 'users', uid, 'restoreHistory', crypto.randomUUID());
    const restored = await fs.runTransaction(db, async (tx: any) => {
      const remote = await tx.get(ref);
      if (auth.currentUser?.uid !== uid || !this.restoreReady || JSON.stringify(store.snapshot().settings) !== expected) throw new Error('Settings changed during restore');
      if (remote.exists() && JSON.stringify(normSettings(remote.data(), previous.lang)) !== expectedNormalized) return null;
      const updatedAt = Math.max(Date.now(), previous.updatedAt + 1, candidate.updatedAt + 1);
      if (!Number.isSafeInteger(updatedAt)) throw new Error('Invalid settings timestamp');
      const next = { ...candidate, id: 'main' as const, updatedAt };
      tx.set(history, { kind: 'settings-before-restore', savedAt: Date.now(), settings: clean(previous), cloudSettings: remote.exists() ? clean(remote.data()) : null });
      tx.set(ref, clean(next));
      return next;
    });
    if (!restored) return false;
    if (JSON.stringify(store.snapshot().settings) === expected) store.applyRemote('settings', [restored]);
    return true;
  }

  private async connect(uid: string) {
    this.disconnect();
    const generation = this.generation;
    const active = () => generation === this.generation && (!this.fb.auth || this.fb.auth.currentUser?.uid === uid);
    this.state = navigator.onLine ? 'syncing' : 'offline';
    const { db, fs } = this.fb;
    const col = (c: Collection) => fs.collection(db, 'users', uid, c);
    let initializing = true;
    const queued = new Map<string, { c: Collection; rec: any }>();
    this.stops.push(store.onChange((c, rec) => {
      if (!active()) return;
      if (c === 'settings' && isBundledAndroid && store.device.androidSettingsOwner !== uid) return;
      if (initializing) { queued.set(`${c}/${rec.id}`, { c, rec }); return; }
      this.pending += 1;
      fs.setDoc(fs.doc(col(c), rec.id), clean(rec))
        .catch((e: unknown) => { if (active()) { console.error(e); this.state = 'error'; } })
        .finally(() => { this.pending -= 1; });
    }));
    try {
      // 1. Initial merge: newer record wins, local-only and newer local records are uploaded.
      for (const c of COLLECTIONS) {
        const snap = await fs.getDocs(col(c));
        if (!active()) return;
        const remote: Record<string, any> = {};
        snap.forEach((d: any) => { remote[d.id] = { ...d.data(), id: d.id }; });
        // First Android sign-in restores the account's settings before the fresh install can upload its defaults.
        if (c === 'settings' && isBundledAndroid && store.device.androidSettingsOwner !== uid) {
          if (!remote.main && snap.metadata.fromCache) continue;
          store.restoreAccountSettings(remote.main, uid);
          if (remote.main) continue;
        }
        const local = store.snapshot();
        const mine: Record<string, any> = c === 'settings' ? { main: local.settings } : local[c];
        const { merged, upload, drop } = initialMerge(mine, remote);
        store.applyRemote(c, Object.values(merged));
        if (c !== 'settings' && drop.length) store.dropLocal(c, drop);
        for (let i = 0; i < upload.length; i += 400) {
          const batch = fs.writeBatch(db);
          upload.slice(i, i + 400).forEach((r: any) => batch.set(fs.doc(col(c), r.id), clean(r)));
          await batch.commit();
          if (!active()) return;
        }
      }
      // 2. Live updates from other devices.
      for (const c of COLLECTIONS) {
        this.stops.push(fs.onSnapshot(col(c), { includeMetadataChanges: true }, (snap: any) => {
          if (!active()) return;
          const changed = snap.docChanges().filter((ch: any) => ch.type !== 'removed' && !ch.doc.metadata.hasPendingWrites)
            .map((ch: any) => ({ ...ch.doc.data(), id: ch.doc.id }));
          if (c === 'settings' && isBundledAndroid && store.device.androidSettingsOwner !== uid) {
            const settings = changed.find((rec: any) => rec.id === 'main');
            if (settings || !snap.metadata.fromCache) store.restoreAccountSettings(settings, uid);
          } else if (changed.length) store.applyRemote(c, changed);
          if (this.pending === 0) this.state = snap.metadata.fromCache && !navigator.onLine ? 'offline' : 'synced';
        }, (e: unknown) => { if (active()) { console.error(e); this.state = 'error'; } }));
      }
      // Replay edits made during reads and initial uploads, after the older batches.
      while (queued.size) {
        const changes = [...queued.values()];
        queued.clear();
        const current = store.snapshot();
        const replay = changes.filter(({ c, rec }) => {
          const latest = c === 'settings' ? current.settings : current[c][rec.id];
          return latest?.updatedAt === rec.updatedAt;
        });
        for (let i = 0; i < replay.length; i += 400) {
          const batch = fs.writeBatch(db);
          replay.slice(i, i + 400).forEach(({ c, rec }) => batch.set(fs.doc(col(c), rec.id), clean(rec)));
          await batch.commit();
          if (!active()) return;
        }
      }
      initializing = false;
      // 4. Pomodoro, timer and stopwatch: one record shared with the Android widget, newer wins.
      const liveRef = fs.doc(db, 'users', uid, 'live', 'focus');
      let liveTimer: ReturnType<typeof setTimeout> | undefined;
      const pushLive = () => {
        if (!active()) return;
        clearTimeout(liveTimer);
        liveTimer = setTimeout(() => {
          if (!active()) return;
          fs.setDoc(liveRef, clean(store.liveDoc())).catch((e: unknown) => console.error(e));
        }, 250);
      };
      const first = await fs.getDoc(liveRef).catch(() => null);
      if (!active()) return;
      if (!(first?.exists() && store.applyLive(first.data())) && store.device.liveAt > (first?.data()?.updatedAt ?? 0)) pushLive();
      this.stops.push(fs.onSnapshot(liveRef, (snap: any) => {
        if (!active()) return;
        if (snap.exists() && !snap.metadata.hasPendingWrites) store.applyLive(snap.data());
      }, (e: unknown) => { if (active()) console.error(e); }));
      this.stops.push(store.onLive(pushLive));
      this.stops.push(() => clearTimeout(liveTimer));
      this.state = navigator.onLine ? 'synced' : 'offline';
      this.restoreReady = true;
    } catch (e) {
      if (!active()) return;
      this.disconnect();
      console.error(e);
      this.state = navigator.onLine ? 'error' : 'offline';
    }
  }
}

export const sync = new Sync();
