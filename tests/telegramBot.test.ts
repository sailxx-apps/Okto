import { expect, it } from 'vitest';
import { createBot } from '../telegram/tgcloud/lib/bot.js';

function setup() {
  const messages: any[] = [], answers: any[] = [], drafts = new Map(), docs = new Map(), links = new Map([[1, 'user1'], [2, 'user2']]);
  let next = 0;
  const key = (account: string, collection: string, id: string) => `${account}/${collection}/${id}`;
  const repo = {
    accountFor: async (id: number) => links.get(id),
    list: async (account: string, collection: string) => [...docs.entries()].filter(([k]) => k.startsWith(`${account}/${collection}/`)).map(([, v]) => v.record),
    read: async (account: string, collection: string, id: string) => docs.get(key(account, collection, id)),
    create: async (account: string, collection: string, id: string, record: any) => docs.set(key(account, collection, id), { record, version: 1 }),
    update: async (account: string, collection: string, id: string, record: any, version: number) => {
      const k = key(account, collection, id), old = docs.get(k);
      if (!old || old.version !== version) throw new Error('conflict');
      docs.set(k, { record, version: version + 1 });
    },
  };
  const bot = createBot({
    api: { sendMessage: async (m: any) => messages.push(m), answerCallbackQuery: async (q: any) => answers.push(q) },
    state: { get: async (u: number) => drafts.get(u), set: async (u: number, x: any) => drafts.set(u, x), delete: async (u: number) => drafts.delete(u) },
    repo, randomId: () => `id${++next}`, now: () => 1000,
  });
  const msg = (user: number, text: string) => bot.message({ from: { id: user }, chat: { id: user, type: 'private' }, text });
  const click = (user: number, data: string) => bot.callback({ id: 'query', from: { id: user }, message: { from: { id: 999 }, chat: { id: user, type: 'private' } }, data });
  return { bot, messages, answers, docs, links, drafts, repo, msg, click };
}

it('creates, edits, completes and deletes tasks through the conversation', async () => {
  const t = setup();
  await t.click(1, 'add:t'); await t.msg(1, 'Купить хлеб');
  expect(t.docs.get('user1/tasks/id1').record.title).toBe('Купить хлеб');
  await t.click(1, 'rename:t:id1'); await t.msg(1, 'Купить молоко');
  await t.click(1, 'toggle:t:id1');
  expect(t.docs.get('user1/tasks/id1').record).toMatchObject({ title: 'Купить молоко', done: true, doneAt: 1000 });
  await t.click(1, 'askdelete:t:id1');
  expect(t.docs.get('user1/tasks/id1').record.deleted).toBe(false);
  await t.click(1, 'delete:t:id1');
  expect(t.docs.get('user1/tasks/id1').record.deleted).toBe(true);
});

it('edits notes without exposing another account, and stops after unlink', async () => {
  const t = setup();
  await t.click(1, 'add:n'); await t.msg(1, 'Название');
  await t.click(1, 'body:n:id1'); await t.msg(1, 'Текст заметки');
  await t.click(2, 'open:n:id1');
  expect(t.messages.at(-1).text).toBe('Запись не найдена.');
  expect(t.docs.get('user1/notes/id1').record.body).toBe('Текст заметки');
  await t.click(1, 'rename:n:id1'); t.links.delete(1); await t.msg(1, 'Изменение');
  expect(t.docs.get('user1/notes/id1').record.title).toBe('Название');
  expect(t.drafts.has(1)).toBe(false);
});

it('ignores group messages and forged callbacks', async () => {
  const t = setup();
  await t.bot.message({ from: { id: 1 }, chat: { id: -10, type: 'group' }, text: '/start' });
  await t.bot.callback({ id: 'q', from: { id: 2 }, message: { from: { id: 1 }, chat: { id: 1, type: 'private' } }, data: 'add:t' });
  expect(t.messages).toEqual([]); expect(t.drafts.size).toBe(0);
});

it('keeps the draft and propagates a concurrent-write conflict', async () => {
  const t = setup();
  await t.click(1, 'add:n'); await t.msg(1, 'Original');
  await t.click(1, 'rename:n:id1');
  t.repo.update = async () => { throw new Error('conflict'); };
  await expect(t.msg(1, 'New')).rejects.toThrow('conflict');
  expect(t.docs.get('user1/notes/id1').record.title).toBe('Original');
  expect(t.drafts.has(1)).toBe(true);
});
