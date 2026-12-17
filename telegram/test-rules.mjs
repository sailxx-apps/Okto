import { initializeApp, deleteApp } from 'firebase/app';
import { connectFirestoreEmulator, getFirestore, doc, setDoc, getDocFromServer, deleteDoc, writeBatch, serverTimestamp } from 'firebase/firestore';
import assert from 'node:assert/strict';

const apps = [];
function client(uid, email) {
  const app = initializeApp({ projectId: 'demo-okto-telegram' }, uid);
  apps.push(app);
  const db = getFirestore(app);
  connectFirestoreEmulator(db, '127.0.0.1', 8089, {
    mockUserToken: { sub: uid, email, firebase: { sign_in_provider: 'password', identities: {} } },
  });
  return db;
}

async function rejectPermission(promise) {
  await assert.rejects(promise, { code: 'permission-denied' });
}

try {
  const uid = 'linked-owner';
  const botUid = 'bot';
  const code = 'a'.repeat(32);
  const bot = client(botUid, 'tg-' + 'b'.repeat(32) + '@bot.okto.invalid');
  const owner = client(uid, 'owner@example.test');
  const stranger = client('stranger', 'stranger@example.test');
  const pair = db => doc(db, 'telegramPair', code);
  const link = db => doc(db, 'users', uid, 'integrations', 'telegram');
  const task = db => doc(db, 'users', uid, 'tasks', 'task1');
  const note = db => doc(db, 'users', uid, 'notes', 'note1');
  const settings = db => doc(db, 'users', uid, 'settings', 'main');
  const approval = db => {
    const batch = writeBatch(db);
    batch.set(link(db), { bot: botUid, code });
    batch.update(pair(db), { owner: uid });
    return batch.commit();
  };
  await setDoc(task(owner), { title: 'owner only' });
  await rejectPermission(getDocFromServer(task(bot)));
  await rejectPermission(setDoc(pair(stranger), { bot: botUid, owner: null, createdAt: serverTimestamp() }));
  await setDoc(pair(bot), { bot: botUid, owner: null, createdAt: serverTimestamp() });
  await rejectPermission(approval(stranger));
  await approval(owner);
  assert.equal((await getDocFromServer(task(bot))).data().title, 'owner only');
  await setDoc(note(bot), { title: 'from bot' });
  assert.equal((await getDocFromServer(note(owner))).data().title, 'from bot');
  await rejectPermission(setDoc(settings(bot), { value: 'forbidden' }));
  await rejectPermission(getDocFromServer(doc(bot, 'users', 'stranger', 'notes', 'note1')));
  await rejectPermission(approval(owner));
  await deleteDoc(link(owner));
  await rejectPermission(getDocFromServer(task(bot)));
  await rejectPermission(setDoc(note(bot), { title: 'revoked' }));
  console.log('Firestore rules: scoped read/write, one-time pairing, and revocation passed.');
} finally {
  await Promise.all(apps.map(deleteApp));
}
