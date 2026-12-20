import { expect, it, vi } from 'vitest';
// The Worker repository is plain JavaScript.
// @ts-expect-error no TypeScript declaration is needed for this test
import { firebaseRepository } from '../telegram/worker/firebase.js';

it('returns more than 100 records instead of silently truncating the list', async () => {
  const docs = Array.from({ length: 101 }, (_, i) => ({ document: {
    name: `projects/p/databases/(default)/documents/users/u/tasks/${i}`,
    fields: { title: { stringValue: `Task ${i}` }, deleted: { booleanValue: false } },
  } }));
  const fetchMock = vi.fn(async (_url: string, _options: RequestInit) => new Response(JSON.stringify(docs), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  try {
    const repo = firebaseRepository({ FIREBASE_PROJECT_ID: 'p', FIREBASE_API_KEY: 'key' }, {});
    const records = await repo.list({ uid: 'u', auth: { token: 'token' } }, 'tasks');
    expect(records).toHaveLength(101);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string).structuredQuery.limit).toBeUndefined();
  } finally { vi.unstubAllGlobals(); }
});
