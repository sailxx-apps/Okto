import { deleteDoc, doc, runTransaction, type Firestore } from 'firebase/firestore';

export async function connectTelegram(db: Firestore, uid: string, rawCode: string) {
  const code = rawCode.trim().toLowerCase();
  if (!/^[a-f0-9]{32}$/.test(code)) throw new Error('Invalid pairing code');
  const request = doc(db, 'telegramPair', code);
  const integration = doc(db, 'users', uid, 'integrations', 'telegram');
  await runTransaction(db, async tx => {
    const pair = await tx.get(request);
    if (!pair.exists() || pair.data().owner !== null || typeof pair.data().bot !== 'string') {
      throw new Error('Invalid pairing request');
    }
    tx.set(integration, { bot: pair.data().bot, code });
    tx.update(request, { owner: uid });
  });
}

export function disconnectTelegram(db: Firestore, uid: string) {
  return deleteDoc(doc(db, 'users', uid, 'integrations', 'telegram'));
}
