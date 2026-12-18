const field = value => {
  if (value === null) return { nullValue: null };
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (Number.isSafeInteger(value)) return { integerValue: String(value) };
  if (typeof value === 'number' && Number.isFinite(value)) return { doubleValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(field) } };
  return { mapValue: { fields: fields(value) } };
};
const fields = object => Object.fromEntries(Object.entries(object).map(([k, v]) => [k, field(v)]));
const decode = v => {
  if ('arrayValue' in v) return (v.arrayValue.values ?? []).map(decode);
  if ('mapValue' in v) return record(v.mapValue);
  if ('integerValue' in v) return Number(v.integerValue);
  return Object.values(v)[0];
};
const record = doc => Object.fromEntries(Object.entries(doc.fields ?? {}).map(([k, v]) => [k, decode(v)]));
const allowed = new Set(['tasks', 'notes']);
const segment = s => encodeURIComponent(s);

export function firebaseRepository(env, storage) {
  const key = segment(env.FIREBASE_API_KEY);
  const root = 'https://firestore.googleapis.com/v1/projects/' + segment(env.FIREBASE_PROJECT_ID) + '/databases/(default)/documents';
  const uidPath = uid => 'users/' + segment(uid);
  const path = (uid, type, id) => {
    if (!allowed.has(type)) throw new Error('invalid_collection');
    return uidPath(uid) + '/' + type + (id ? '/' + segment(id) : '');
  };

  async function session(create = false) {
    const saved = await storage.get('firebase');
    if (saved?.until > Date.now() + 60_000) return saved;
    if (!saved && !create) return null;
    const url = saved ? 'https://securetoken.googleapis.com/v1/token?key=' : 'https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=';
    const headers = { 'content-type': saved ? 'application/x-www-form-urlencoded' : 'application/json' };
    const body = saved
      ? new URLSearchParams({ grant_type: 'refresh_token', refresh_token: saved.refresh }).toString()
      : JSON.stringify({
        email: 'tg-' + crypto.randomUUID().replaceAll('-', '') + '@bot.okto.invalid',
        password: crypto.randomUUID() + crypto.randomUUID() + 'aA1!',
        returnSecureToken: true,
      });
    const res = await fetch(url + key, { method: 'POST', headers, body });
    if (!res.ok) throw new Error('firebase_auth_' + res.status);
    const data = await res.json();
    const next = {
      token: data.id_token ?? data.idToken,
      refresh: data.refresh_token ?? data.refreshToken,
      uid: data.user_id ?? data.localId,
      until: Date.now() + 1000 * Number(data.expires_in ?? data.expiresIn),
    };
    if (!next.token || !next.refresh || !next.uid || (saved && saved.uid !== next.uid)) throw new Error('firebase_auth_response');
    await storage.put('firebase', next);
    return next;
  }

  async function request(auth, suffix, method = 'GET', body, missing = []) {
    const response = await fetch(root + suffix, {
      method,
      headers: { authorization: 'Bearer ' + auth.token, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (missing.includes(response.status)) return null;
    if (!response.ok) throw new Error('firestore_' + response.status);
    return response.json();
  }

  return {
    async beginLink() {
      const auth = await session(true);
      const code = crypto.randomUUID().replaceAll('-', '');
      await request(auth, ':commit', 'POST', { writes: [{
        update: {
          name: 'projects/' + env.FIREBASE_PROJECT_ID + '/databases/(default)/documents/telegramPair/' + code,
          fields: fields({ bot: auth.uid, owner: null }),
        },
        currentDocument: { exists: false },
        updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
      }] });
      const old = await storage.get('pair');
      if (old) await request(auth, '/telegramPair/' + old, 'DELETE', undefined, [404]);
      await storage.put('pair', code);
      return code;
    },

    async accountFor() {
      const auth = await session();
      if (!auth) return null;
      let uid = await storage.get('owner');
      const code = await storage.get('pair');
      if (code) {
        const pair = await request(auth, '/telegramPair/' + code, 'GET', undefined, [404]);
        const data = pair && record(pair);
        if (typeof data?.owner === 'string' && data.bot === auth.uid) {
          uid = data.owner;
          await storage.put('owner', uid);
          await storage.delete('pair');
          await request(auth, '/telegramPair/' + code, 'DELETE', undefined, [404]);
        }
      }
      if (!uid) return null;
      const link = await request(auth, '/' + uidPath(uid) + '/integrations/telegram', 'GET', undefined, [403, 404]);
      return link && record(link).bot === auth.uid ? { uid, auth } : null;
    },

    async list({ uid, auth }, type) {
      // Filter tombstones in Firestore so a deleted record never occupies a menu slot.
      const result = await request(auth, '/' + uidPath(uid) + ':runQuery', 'POST', { structuredQuery: {
        from: [{ collectionId: type }],
        where: { fieldFilter: { field: { fieldPath: 'deleted' }, op: 'EQUAL', value: { booleanValue: false } } },
        limit: 100,
      } });
      return result.filter(entry => entry.document).map(entry => ({
        ...record(entry.document), id: entry.document.name.split('/').at(-1),
      }));
    },
    async read({ uid, auth }, type, id) {
      const doc = await request(auth, '/' + path(uid, type, id), 'GET', undefined, [404]);
      return doc ? { record: { ...record(doc), id }, version: doc.updateTime } : null;
    },
    async create({ uid, auth }, type, id, value) {
      await request(auth, '/' + path(uid, type) + '?documentId=' + segment(id), 'POST', { fields: fields(value) }, [409]);
    },
    async update({ uid, auth }, type, id, value, version, action) {
      const masks = { rename: ['title'], body: ['body'], delete: ['deleted'], toggle: ['done', 'doneAt', 'workflowStatus'], status: ['done', 'doneAt', 'workflowStatus'], priority: ['priority'], description: ['note'], category: ['kind'], occurrenceStatus: ['doneDates', 'workflowStatus'] };
      const keys = [...masks[action], 'updatedAt'];
      const query = new URLSearchParams({ 'currentDocument.updateTime': version });
      for (const k of keys) query.append('updateMask.fieldPaths', k);
      const patch = Object.fromEntries(keys.map(k => [k, value[k]]));
      await request(auth, '/' + path(uid, type, id) + '?' + query, 'PATCH', { fields: fields(patch) });
    },
  };
}
