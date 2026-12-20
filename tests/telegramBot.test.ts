import { expect, it } from 'vitest';
import { createBot } from '../telegram/tgcloud/lib/bot.js';

function setup() {
  const messages: any[] = [], answers: any[] = [], drafts = new Map(), docs = new Map(), links = new Map([[1, 'user1'], [2, 'user2']]);
  const languages = new Map<number, string>([[1, 'ru'], [2, 'ru']]);
  const captures = new Map<string, any>();
  let next = 0;
  const accountId = (account: any) => typeof account === 'string' ? account : account.uid;
  const key = (account: any, collection: string, id: string) => `${accountId(account)}/${collection}/${id}`;
  const repo = {
    accountFor: async (id: number) => links.has(id) ? { uid: links.get(id), auth: { token: 'test-only' } } : undefined,
    list: async (account: any, collection: string) => [...docs.entries()].filter(([k]) => k.startsWith(`${accountId(account)}/${collection}/`)).map(([, v]) => v.record),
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
    language: { get: async (u: number) => languages.get(u), set: async (u: number, x: string) => languages.set(u, x) },
    state: { get: async (u: number) => drafts.get(u), set: async (u: number, x: any) => drafts.set(u, x), delete: async (u: number) => drafts.delete(u),
      getCapture: async (u: number, id: string) => captures.get(`${u}/${id}`),
      setCapture: async (u: number, x: any) => captures.set(`${u}/${x.id}`, x),
      deleteCapture: async (u: number, id: string) => captures.delete(`${u}/${id}`) },
    repo, randomId: () => `id${++next}`, now: () => 1000,
  });
  const msg = (user: number, text: string) => bot.message({ from: { id: user }, chat: { id: user, type: 'private' }, text });
  const click = (user: number, data: string) => bot.callback({ id: 'query', from: { id: user }, message: { from: { id: 999 }, chat: { id: user, type: 'private' } }, data });
  return { bot, messages, answers, docs, links, drafts, captures, languages, repo, msg, click };
}

it('keeps multiple forwarded messages independent and bound to their account', async () => {
  const t = setup();
  await t.msg(1, 'First'); await t.msg(1, 'Second'); await t.msg(1, 'Third');
  expect(t.captures.get('1/id1')).toEqual({ id: 'id1', owner: 'user1', text: 'First' });
  await t.click(1, 'capture:t:id1'); await t.click(1, 'capture:n:id2');
  expect(t.docs.get('user1/tasks/id1-0').record.title).toBe('First');
  expect(t.docs.get('user1/notes/id2-0').record.body).toBe('Second');
  t.links.set(1, 'another-account');
  await t.click(1, 'capture:t:id3');
  expect(t.docs.has('another-account/tasks/id3-0')).toBe(false);
  t.links.set(1, 'user1');
  await t.click(1, 'capturecancel:t:id3'); await t.click(1, 'capture:t:id3');
  expect(t.docs.has('user1/tasks/id3-0')).toBe(false);
});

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

it('offers two languages on first start, saves the choice and localizes later actions', async () => {
  const t = setup();
  await t.msg(3, '/start');
  expect(t.messages.at(-1).reply_markup.inline_keyboard[0]).toEqual([
    { text: '🇷🇺 Русский', callback_data: 'lang:ru' },
    { text: '🇬🇧 English', callback_data: 'lang:en' },
  ]);
  await t.click(3, 'lang:en');
  expect(t.languages.get(3)).toBe('en');
  await t.msg(3, '/start');
  expect(t.messages.at(-1).text).toBe('Okto — tasks and notes.');
  await t.click(3, 'list:t');
  expect(t.messages.at(-1).text).toContain('Connect your Okto account first.');
  await t.msg(3, '/language');
  await t.click(3, 'lang:ru');
  expect(t.messages.at(-1).text).toBe('Okto — задачи и заметки.');
});

it('keeps linked accounts connected and captures paragraphs as tasks or a single note', async () => {
  const t = setup();
  await t.msg(1, '/start');
  expect(t.messages.at(-1).reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data)).toEqual(['list:t', 'list:h', 'list:n', 'add:t', 'add:n', 'language']);
  await t.msg(1, 'First task\n\nSecond task\n\nThird task');
  expect(t.docs.size).toBe(0);
  await t.click(1, 'capture:t:id1');
  expect([...t.docs.values()].map(d => d.record.title)).toEqual(['First task', 'Second task', 'Third task']);
  await t.click(1, 'capture:t:id1');
  expect(t.docs.size).toBe(3);
  await t.msg(1, 'Note title\n\nNote body');
  await t.click(1, 'capture:n:id2');
  expect(t.docs.get('user1/notes/id2-0').record).toMatchObject({ title: 'Note title', body: 'Note title\n\nNote body' });
  t.links.delete(1);
  await t.msg(1, '/start');
  expect(t.messages.at(-1).reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data)).toContain('link');
});

it('adds each paragraph as a task through the new-task prompt', async () => {
  const t = setup();
  await t.click(1, 'add:t');
  await t.msg(1, 'First task\n\nSecond task\nDetails\n\nThird task');
  expect([...t.docs.values()].map(d => d.record.title)).toEqual(['First task', 'Second task', 'Third task']);
  expect(t.docs.get('user1/tasks/id1-1').record.note).toBe('Second task\nDetails');
});

it('rejects oversized task paragraphs without creating partial records', async () => {
  const t = setup();
  await t.click(1, 'add:t');
  await t.msg(1, `Small task\n\n${'x'.repeat(4001)}`);
  expect(t.docs.size).toBe(0);
  expect(t.messages.at(-1).text).toContain('слишком длинный');
  await t.msg(1, 'Saved instead');
  expect([...t.docs.values()][0].record.title).toBe('Saved instead');

  await t.msg(1, 'x'.repeat(4001));
  await t.click(1, 'capture:t:id3');
  expect(t.docs.size).toBe(1);
  expect(t.messages.at(-1).text).toContain('слишком длинный');
});

it('separates habits from tasks and keeps workflow state and dated completion in the task document', async () => {
  const t = setup();
  await t.click(1, 'add:t'); await t.msg(1, 'Task');
  const task = t.docs.get('user1/tasks/id1').record;
  await t.repo.create('user1', 'tasks', 'habit1', {
    ...task, id: 'habit1', title: 'Habit', kind: 'habit', date: '1970-01-01',
    repeat: { freq: 'day', interval: 1, until: null },
  });
  const actions = () => t.messages.at(-1).reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data);
  await t.click(1, 'list:t');
  expect(actions()).toContain('open:t:id1');
  expect(actions()).not.toContain('open:t:habit1');
  await t.click(1, 'list:h');
  expect(actions().some((action: string) => action.startsWith('open:h:habit1'))).toBe(true);
  expect(actions()).not.toContain('open:h:id1');
  await t.click(1, 'status:t:id1:progress');
  expect(t.docs.get('user1/tasks/id1').record).toMatchObject({ workflowStatus: 'progress', done: false });
  await t.click(1, 'status:t:id1:postponed');
  expect(t.docs.get('user1/tasks/id1').record).toMatchObject({ workflowStatus: 'postponed', done: false });
  await t.click(1, 'status:t:id1:done');
  expect(t.docs.get('user1/tasks/id1').record).toMatchObject({ workflowStatus: 'todo', done: true });
  await t.click(1, 'os:h:habit1:19700101:d');
  expect(t.docs.get('user1/tasks/habit1').record.doneDates).toEqual(['1970-01-01']);
});

it('moves only previously previewed legacy recurring entries into habits and colors status filters', async () => {
  const t = setup();
  await t.click(1, 'add:t'); await t.msg(1, 'Regular');
  const template = t.docs.get('user1/tasks/id1').record;
  await t.repo.create('user1', 'tasks', 'legacy1', { ...template, id: 'legacy1', title: 'Old routine', date: '2026-10-10', createdAt: Date.parse('2026-10-10T00:00:00Z'), repeat: { freq: 'day', interval: 1, until: null } });
  await t.repo.create('user1', 'tasks', 'newrepeat', { ...template, id: 'newrepeat', title: 'Weekly report', date: '2026-12-10', createdAt: Date.parse('2026-12-10T00:00:00Z'), repeat: { freq: 'week', interval: 1, until: null } });
  await t.click(1, 'list:t');
  expect(t.messages.at(-1).reply_markup.inline_keyboard.flat().some((b: any) => b.callback_data === 'filters:t:list')).toBe(true);
  await t.click(1, 'filters:t:list');
  const buttons = t.messages.at(-1).reply_markup.inline_keyboard.flat();
  expect(buttons.find((b: any) => b.callback_data === 'completed:t').style).toBe('success');
  expect(buttons.find((b: any) => b.callback_data === 'progress:t').style).toBe('primary');
  expect(buttons.find((b: any) => b.callback_data === 'postponed:t').style).toBe('danger');
  await t.click(1, 'legacy:t');
  expect(t.messages.at(-1).text).toContain('Old routine');
  expect(t.messages.at(-1).text).not.toContain('Weekly report');
  await t.click(1, 'legacyapply:t:id2');
  expect(t.docs.get('user1/tasks/legacy1').record.kind).toBe('habit');
  expect(t.docs.get('user1/tasks/newrepeat').record.kind).toBe('task');
  await t.click(1, 'category:h:legacy1');
  expect(t.docs.get('user1/tasks/legacy1').record.kind).toBe('task');
});
