import { createRecord, changeRecord } from './records.js';
import { translate } from './language.js';
import { addDays } from '../../../src/lib/date.ts';
import { occurrences, occursOn } from '../../../src/lib/recurrence.ts';

// The repository is responsible for authenticating the Telegram user and
// enforcing a Firestore write precondition with the version returned by read.
// This module deliberately has no fallback to unauthenticated or local data.
const names = { t: 'tasks', h: 'tasks', n: 'notes' };
const label = { t: 'Задачи', h: 'Привычки', n: 'Заметки' };
const matchesKind = (record, kind) => kind === 'n' || (kind === 'h' ? record.kind === 'habit' : [undefined, null, 'task'].includes(record.kind));
// Habits were first supported on 2026-10-25; older repeating tasks may be routines.
const habitsIntroducedAt = Date.parse('2026-10-25T06:26:56Z');
const legacyHabit = record => matchesKind(record, 't') && !record.deleted && Boolean(record.repeat)
  && Number.isFinite(record.createdAt) && record.createdAt > 0 && record.createdAt < habitsIntroducedAt;
const button = (text, callback_data, style, icon, raw = false) => ({ text, callback_data, ...(style && { style }), ...(icon && { icon }), raw });
const keyboard = (...rows) => ({ inline_keyboard: rows });
const menu = linked => keyboard(
  [button('Задачи', 'list:t'), button('Привычки', 'list:h')],
  [button('Заметки', 'list:n')],
  ...(linked ? [[button('Новая задача', 'add:t', 'primary'), button('Новая заметка', 'add:n', 'primary')]] : [[button('Подключение', 'link', 'primary')]]),
  [button('Язык / Language', 'language')],
);
const back = kind => button('Назад', `list:${kind}`, undefined, '⬅');
const clean = value => String(value || '').replace(/[\r\n]+/g, ' ').slice(0, 60);
const statuses = {
  todo: { label: 'Надо выполнить', icon: '⚪', style: undefined },
  progress: { label: 'В процессе', icon: '🔵', style: 'primary' },
  postponed: { label: 'Отложено', icon: '⏸', style: 'danger' },
  done: { label: 'Выполнено', icon: '🟢', style: 'success' },
};
const taskStatus = (task, date) => (task.repeat ? (task.doneDates ?? []).includes(date) : task.done)
  ? 'done' : task.kind !== 'habit' && ['progress', 'postponed'].includes(task.workflowStatus) ? task.workflowStatus : 'todo';
const dayKey = date => new Date(date).toISOString().slice(0, 10);
const occurrenceDate = (task, now) => {
  if (!task.repeat) return task.date ?? null;
  const today = dayKey(now);
  for (let offset = 0; offset <= 400; offset++) {
    const date = addDays(today, offset);
    if (occursOn(task, date)) return date;
  }
  for (let offset = 1; offset <= 400; offset++) {
    const date = addDays(today, -offset);
    if (occursOn(task, date)) return date;
  }
  return task.date && occursOn(task, task.date) ? task.date : null;
};
const encodeDate = date => date.replaceAll('-', '');
const decodeDate = value => {
  if (!/^\d{8}$/.test(value ?? '')) return null;
  const date = value.slice(0, 4) + '-' + value.slice(4, 6) + '-' + value.slice(6);
  const instant = Date.parse(date + 'T00:00:00Z');
  return Number.isFinite(instant) && dayKey(instant) === date ? date : null;
};
const dateButton = (kind, id, date) => `open:${kind}:${id}:${encodeDate(date)}`;
const statusCode = { todo: 't', progress: 'p', postponed: 's', done: 'd' };
const priorities = ['Без приоритета', 'Низкий', 'Средний', 'Высокий'];
const idPattern = /^[A-Za-z0-9_-]{1,40}$/;

export function createBot({ api, state, language, repo, randomId, now = Date.now }) {
  let editTarget;
  let pack;
  let packExpires = 0;
  async function send(chat, text, reply_markup, recordText = false, card) {
    const locale = await language.get(chat);
    reply_markup ??= menu(Boolean(await connected(chat)));
    if (!recordText) text = translate(locale, text);
    reply_markup = keyboard(...reply_markup.inline_keyboard.map(row => row.map(({ raw, ...b }) =>
      raw ? b : { ...b, text: translate(locale, b.text) })));

    if (Date.now() >= packExpires) { pack = undefined; packExpires = Date.now() + 300_000; }
    const icons = typeof api.getStickerSet === 'function'
      ? await (pack ??= api.getStickerSet({ name: 'OktoPlannerIcons' }).then(set =>
        new Map((set.stickers ?? []).filter(s => s.emoji && s.custom_emoji_id)
          .map(s => [s.emoji.replace(/\uFE0F/g, ''), s.custom_emoji_id]))
      ).catch(() => { pack = undefined; return new Map(); }))
      : new Map();
    const symbol = {
      'list:t': '📋', 'list:h': '✅', 'list:n': '📝', add: '➕', rename: '✏', body: '✏',
      askdelete: '🗑', delete: '🗑', toggle: '✅', description: '✏', priority: '🚩',
      'capture:t': '📋', 'capture:n': '📝', active: '⚪', completed: '🟢',
      menu: '🏠', language: '🌐', link: '🔗', linkcheck: '🔗', 'lang:ru': '🇷🇺', 'lang:en': '🇬🇧', open: '📋',
    };
    const richRows = [];
    reply_markup = keyboard(...reply_markup.inline_keyboard.map(row => {
      const rich = [];
      const regular = row.map(({ icon, ...b }) => {
        const action = b.callback_data;
        const emoji = icon ?? symbol[action] ?? symbol[action.split(':').slice(0, 2).join(':')] ?? symbol[action.split(':')[0]];
        const id = icons.get(emoji);
        rich.push({ text: id ? [{ type: 'custom_emoji', custom_emoji_id: id, alternative_text: emoji }, ' ', b.text] : emoji ? `${emoji} ${b.text}` : b.text,
          callback_data: b.callback_data, ...(b.style && { style: b.style }) });
        return id ? { ...b, icon_custom_emoji_id: id } : emoji ? { ...b, text: `${emoji} ${b.text}` } : b;
      });
      richRows.push({ type: 'buttons', buttons: rich, align: 'center' });
      return regular;
    }));
    if (card && typeof api.sendRichMessage === 'function') {
      const rich_message = { blocks: [
        { type: 'heading', size: 2, text: card.title },
        { type: 'paragraph', text: card.metaIcon && icons.get(card.metaIcon)
          ? [{ type: 'custom_emoji', custom_emoji_id: icons.get(card.metaIcon), alternative_text: card.metaIcon }, card.meta.slice(card.metaIcon.length)]
          : card.meta },
        ...(card.body ? [{ type: 'paragraph', text: card.body }] : []),
        { type: 'divider' },
        ...richRows,
      ] };
      try {
        if (editTarget && api.editMessageText) return await api.editMessageText({ chat_id: chat, message_id: editTarget, rich_message });
        return await api.sendRichMessage({ chat_id: chat, rich_message });
      } catch (error) {
        if (!['telegram_400', 'telegram_404'].includes(error?.message)) throw error;
      }
    }
    const params = { chat_id: chat, text, reply_markup };
    if (card) {
      params.entities = [{ type: 'bold', offset: 0, length: card.title.length }];
      const iconId = card.metaIcon && icons.get(card.metaIcon);
      if (iconId) params.entities.push({ type: 'custom_emoji', offset: card.title.length + 2, length: card.metaIcon.length, custom_emoji_id: iconId });
    }
    if (editTarget && api.editMessageText) {
      try { return await api.editMessageText({ ...params, message_id: editTarget }); }
      catch (error) { if (error?.message !== 'telegram_400') throw error; }
    }
    return api.sendMessage(params);
  }
  const chooseLanguage = user => send(user, 'Выберите язык / Choose a language',
    keyboard([button('Русский', 'lang:ru'), button('English', 'lang:en')]));
  const identity = message => message?.chat?.type === 'private' && Number.isSafeInteger(message.from?.id) && message.chat.id === message.from.id ? message.from.id : null;
  async function connected(user) {
    // Resolve every operation afresh, so disconnect immediately takes effect.
    return await repo.accountFor(user);
  }
  async function requireAccount(user) {
    const account = await connected(user);
    if (!account) await send(user, 'Сначала подключите аккаунт Okto. Пароль в чат отправлять не нужно.', menu(false));
    return account;
  }
  async function createTasks(account, id, input, indexed = false) {
    const paragraphs = input.split(/\r?\n[ \t]*\r?\n+/).map(part => part.trim()).filter(Boolean);
    if (!paragraphs.length || paragraphs.some(part => part.length > 4000)) throw new Error('invalid_text');
    const records = paragraphs.map((paragraph, index) => {
      const recordId = paragraphs.length === 1 && !indexed ? id : `${id}-${index}`;
      const title = paragraph.split(/\r?\n/, 1)[0].slice(0, 200).trim();
      const record = createRecord('tasks', recordId, title, now());
      if (paragraph !== title) record.note = paragraph;
      return { recordId, record };
    });
    for (const { recordId, record } of records) await repo.create(account, 'tasks', recordId, record);
  }
  async function list(user, account, kind, filter = 'list', page = 0) {
    const locale = await language.get(user);
    const all = (await repo.list(account, names[kind])).filter(x => !x.deleted && idPattern.test(x.id) && matchesKind(x, kind));
    const dates = new Map(all.map(x => [x.id, occurrenceDate(x, now())]));
    const statusOf = x => taskStatus(x, dates.get(x.id));
    const completed = all.filter(x => statusOf(x) === 'done').length;
    const visible = filter === 'active' ? all.filter(x => statusOf(x) !== 'done') : filter === 'completed' ? all.filter(x => statusOf(x) === 'done')
      : statuses[filter] ? all.filter(x => statusOf(x) === filter) : all;
    const size = 6;
    page = Math.max(0, Math.min(page, Math.ceil(visible.length / size) - 1));
    const rows = [];
    for (const x of visible.slice(page * size, (page + 1) * size)) {
      rows.push([button(clean(x.title) || translate(locale, 'Без названия'), `open:${kind}:${x.id}`,
        kind !== 'n' ? statuses[statusOf(x)].style : undefined, kind !== 'n' ? statuses[statusOf(x)].icon : '📝', true)]);
    }
    const navigation = [];
    if (page > 0) navigation.push(button('Назад', `${filter}:${kind}:${page - 1}`, undefined, '⬅'));
    if ((page + 1) * size < visible.length) navigation.push(button('Далее', `${filter}:${kind}:${page + 1}`, undefined, '➡'));
    if (navigation.length) rows.push(navigation);
    if (kind === 't') {
      const currentFilter = { list: 'Все', active: 'Открытые', todo: 'Надо выполнить', progress: 'В процессе', postponed: 'Отложено', completed: 'Готовые' }[filter] ?? 'Все';
      rows.push([button('Новая задача', 'add:t', 'primary'), button(`${translate(locale, 'Фильтр')}: ${translate(locale, currentFilter)}`, `filters:t:${filter}`, undefined, '📋', true)]);
    } else if (kind === 'n') rows.push([button('Новая заметка', 'add:n', 'primary')]);
    if (kind === 't' && all.some(legacyHabit)) rows.push([button('Перенести старые привычки', 'legacy:t', 'primary', '✅')]);
    rows.push([button(kind === 't' ? 'Привычки' : 'Задачи', kind === 't' ? 'list:h' : 'list:t'), button('Главное меню', 'menu')]);
    const heading = translate(locale, label[kind]);
    const counts = kind === 't' ? `${translate(locale, 'Открытые')} ${all.length - completed}  ·  ${translate(locale, 'Готовые')} ${completed}` : `${translate(locale, 'Всего')} ${all.length}`;
    const detail = visible.length ? `${counts}\n${page + 1} / ${Math.ceil(visible.length / size)}` : `${counts}\n\n${translate(locale, 'Здесь пока пусто.')}`;
    await send(user, `${heading}\n\n${detail}`, keyboard(...rows), true, { title: heading, meta: detail });
  }
  async function show(user, account, kind, id, requestedDate) {
    const item = await repo.read(account, names[kind], id);
    if (!item || item.record.deleted || !matchesKind(item.record, kind)) return send(user, 'Запись не найдена.');
    const record = item.record;
    const locale = await language.get(user);
    const date = record.repeat && requestedDate && occursOn(record, requestedDate) ? requestedDate : occurrenceDate(record, now());
    const status = kind !== 'n' ? taskStatus(record, date) : null;
    const rows = [];
    if (record.repeat && date && kind !== 'n') {
      const previous = occurrences(record, addDays(date, -400), addDays(date, -1)).at(-1);
      const next = occurrences(record, addDays(date, 1), addDays(date, 400))[0];
      const nav = [];
      if (previous) nav.push(button(previous, dateButton(kind, id, previous), undefined, '⬅'));
      if (next) nav.push(button(next, dateButton(kind, id, next), undefined, '➡'));
      if (nav.length) rows.push(nav);
    }
    if ((kind === 't' && (!record.repeat || date)) || (kind === 'h' && record.repeat && date)) {
      const select = key => button(translate(locale, statuses[key].label) + (key === status ? ' ✓' : ''), record.repeat
        ? `os:${kind}:${id}:${encodeDate(date)}:${statusCode[key]}` : `status:${kind}:${id}:${key}`,
        statuses[key].style, statuses[key].icon, true);
      if (kind === 'h') rows.push([select('todo'), select('done')]);
      else rows.push([select('todo'), select('progress')], [select('done'), select('postponed')]);
    }
    rows.push([button('Изменить название', `rename:${kind}:${id}`), button('Изменить текст', `${kind === 'n' ? 'body' : 'description'}:${kind}:${id}`, undefined, '✏')]);
    if (kind === 't') rows.push([button('Приоритет', `priority:${kind}:${id}`, undefined, '🚩')]);
    if (kind !== 'n' && record.repeat) rows.push([button(kind === 't' ? 'В привычки' : 'В задачи', `category:${kind}:${id}`, undefined, kind === 't' ? '✅' : '📋')]);
    rows.push([button('Удалить', `askdelete:${kind}:${id}`, 'danger'), back(kind)]);
    rows.push([button('Главное меню', 'menu')]);
    const statusText = status ? statuses[status].icon + ' ' + translate(locale, status === 'done' && kind === 't' ? 'Выполненная задача' : statuses[status].label) : '📝 ' + translate(locale, 'Заметка');
    const meta = kind === 't' ? `${statusText} · ${translate(locale, priorities[record.priority] ?? priorities[0])}${date ? ' · ' + date : ''}` : kind === 'h' ? `${statusText}${date ? ' · ' + date : ''}` : statusText;
    const title = record.title || translate(locale, 'Без названия');
    const body = String((kind === 'n' ? record.body : record.note) || '').slice(0, 3500);
    const text = `${title}\n\n${meta}${body ? '\n\n' + body : ''}`.slice(0, 3900);
    await send(user, text, keyboard(...rows), true, { title, meta, body, metaIcon: status ? statuses[status].icon : '📝' });
  }
  async function mutate(user, account, kind, id, action, value) {
    const item = await repo.read(account, names[kind], id);
    if (!item || item.record.deleted || !matchesKind(item.record, kind)) return send(user, 'Запись не найдена.');
    let changed;
    try {
      changed = changeRecord(names[kind], item.record, action, value, now());
    } catch (error) {
      if (error?.message === 'unsupported_task') return show(user, account, kind, id);
      throw error;
    }
    // update must reject if the version changed, preserving concurrent edits.
    await repo.update(account, names[kind], id, changed, item.version, action);
    if (action === 'delete') return list(user, account, kind);
    if (action === 'category') return show(user, account, value === 'habit' ? 'h' : 't', id);
    if (['toggle', 'status', 'priority', 'occurrenceStatus'].includes(action)) return show(user, account, kind, id, value?.date);
    await send(user, 'Сохранено.', keyboard([button('Открыть запись', `open:${kind}:${id}`)], [back(kind), button('Главное меню', 'menu')]));
  }
  async function message(message) {
    const user = identity(message);
    if (!user || typeof message.text !== 'string') return;
    const input = message.text;
    if (!await language.get(user) || /^\/language(?:@\w+)?(?:\s|$)/.test(input)) return chooseLanguage(user);
    if (/^\/(start|menu)(?:@\w+)?(?:\s|$)/.test(input) || input === '/cancel') {
      await state.delete(user); return send(user, 'Okto — задачи и заметки.');
    }
    const draft = await state.get(user);
    if (!draft || draft.action === 'capture') {
      if (!input.trim() || input.startsWith('/')) return send(user, 'Выберите действие.');
      const account = await requireAccount(user);
      if (!account) return;
      const id = randomId();
      await state.setCapture(user, { id, owner: typeof account === 'string' ? account : account.uid, text: input.trim() });
      return send(user, 'Куда сохранить текст?', keyboard(
        [button('В задачи', `capture:t:${id}`), button('В заметки', `capture:n:${id}`)],
        [button('Отмена', `capturecancel:t:${id}`, undefined, '❌')],
      ));
    }
    const account = await requireAccount(user);
    if (!account) { await state.delete(user); return; }
    try {
      if (draft.action === 'add') {
        const id = randomId();
        if (!idPattern.test(id)) throw new Error('invalid_id');
        if (draft.kind === 't') await createTasks(account, id, input);
        else await repo.create(account, names[draft.kind], id, createRecord(names[draft.kind], id, input, now()));
        await send(user, 'Добавлено.');
      } else if (['rename', 'body', 'description'].includes(draft.action) && idPattern.test(draft.id)) {
        await mutate(user, account, draft.kind, draft.id, draft.action, input);
      } else throw new Error('invalid_state');
      await state.delete(user);
    } catch (error) {
      if (error?.message === 'invalid_text') return send(user, 'Текст слишком длинный или пустой. Попробуйте ещё раз; /cancel — отмена.');
      throw error;
    }
  }
  async function handleCallback(query) {
    const user = query?.from?.id;
    if (!Number.isSafeInteger(user) || query?.message?.chat?.type !== 'private' || query.message.chat.id !== user || typeof query.data !== 'string') return;
    await api.answerCallbackQuery({ callback_query_id: query.id });
    const [action, kind, id, extra, excess, invalid] = query.data.split(':');
    if (invalid !== undefined) return;
    if (action === 'lang' && (kind === 'ru' || kind === 'en') && !id && !extra) {
      await language.set(user, kind);
      await state.delete(user);
      return send(user, 'Okto — задачи и заметки.');
    }
    if (!await language.get(user)) return chooseLanguage(user);
    if (action === 'language' && !kind) return chooseLanguage(user);
    if (action === 'menu' && !kind) { await state.delete(user); return send(user, 'Главное меню.'); }
    if (action === 'link' && !kind) {
      if (await connected(user)) return send(user, 'Okto уже подключён. Отключить Telegram можно в настройках аккаунта Okto.');
      if (!repo.beginLink) return send(user, 'Подключение аккаунта пока недоступно.');
      const code = await repo.beginLink();
      return send(user, 'Скопируйте этот код в Okto → Аккаунт → Telegram. Он действует 10 минут.\n\n' + code,
        keyboard([button('Проверить подключение', 'linkcheck')]));
    }
    if (action === 'linkcheck' && !kind) {
      return send(user, await connected(user) ? 'Аккаунт Okto подключён.' : 'В Okto ещё не подтверждено подключение.');
    }
    if (!Object.hasOwn(names, kind) || (id && !idPattern.test(id))) return;
    if (excess !== undefined && !(action === 'os' && ['t', 'h'].includes(kind) && decodeDate(extra) && /^[tpsd]$/.test(excess))) return;
    if (extra !== undefined && !((action === 'status' && kind === 't' && Object.hasOwn(statuses, extra)) ||
      (action === 'priority' && kind === 't' && /^[0-3]$/.test(extra)) ||
      (action === 'open' && ['t', 'h'].includes(kind) && decodeDate(extra)) ||
      (action === 'os' && excess !== undefined && decodeDate(extra)))) return;
    const account = await requireAccount(user);
    if (!account) return;
    if (action === 'filters' && kind === 't' && ['list', 'active', 'todo', 'progress', 'postponed', 'completed'].includes(id)) {
      const locale = await language.get(user);
      const choose = (key, title, icon, style) => button(translate(locale, title) + (id === key ? ' ✓' : ''), `${key}:t`, style, icon, true);
      return send(user, 'Выберите фильтр', keyboard(
        [choose('list', 'Все', '📋'), choose('todo', 'Надо выполнить', '⚪')],
        [choose('progress', 'В процессе', '🔵', 'primary'), choose('postponed', 'Отложено', '⏸', 'danger')],
        [choose('completed', 'Готовые', '🟢', 'success')],
        [button('Назад', `${id}:t`, undefined, '⬅')],
      ));
    }
    if (action === 'legacy' && kind === 't' && !id) {
      const candidates = (await repo.list(account, 'tasks')).filter(x => idPattern.test(x.id) && legacyHabit(x)).slice(0, 10);
      if (!candidates.length) return list(user, account, 't');
      const draftId = randomId();
      await state.set(user, { action: 'legacy', id: draftId, ids: candidates.map(x => x.id) });
      const locale = await language.get(user);
      const text = translate(locale, 'Старые повторяющиеся записи') + '\n\n' + candidates.map(x => '• ' + clean(x.title)).join('\n');
      return send(user, text, keyboard([button('Перенести в привычки', `legacyapply:t:${draftId}`, 'success', '✅')], [button('Отмена', 'list:t', undefined, '❌')]), true);
    }
    if (action === 'legacyapply' && kind === 't' && id) {
      const draft = await state.get(user);
      if (draft?.action !== 'legacy' || draft.id !== id) return list(user, account, 't');
      for (const recordId of draft.ids) {
        const item = await repo.read(account, 'tasks', recordId);
        if (!item || !legacyHabit(item.record)) continue;
        const changed = changeRecord('tasks', item.record, 'category', 'habit', now());
        await repo.update(account, 'tasks', recordId, changed, item.version, 'category');
      }
      await state.delete(user);
      return list(user, account, 't');
    }
    if ((action === 'capture' || action === 'capturecancel') && id && kind !== 'h') {
      const saved = await state.getCapture(user, id);
      const legacy = !saved && await state.get(user);
      const draft = saved || (legacy?.action === 'capture' && legacy.id === id ? legacy : null);
      const owner = typeof account === 'string' ? account : account.uid;
      if (!draft || (saved && draft.owner !== owner)) return send(user, 'Текст больше не ожидает сохранения.');
      if (action === 'capturecancel') {
        if (saved) await state.deleteCapture(user, id); else await state.delete(user);
        return send(user, 'Отменено.');
      }
      try {
        if (kind === 't') await createTasks(account, id, draft.text, true);
        else {
          if (draft.text.length > 20000) throw new Error('invalid_text');
          const recordId = `${id}-0`;
          const title = draft.text.split(/\r?\n/, 1)[0].slice(0, 200).trim();
          const record = createRecord('notes', recordId, title, now());
          record.body = draft.text;
          await repo.create(account, 'notes', recordId, record);
        }
      } catch (error) {
        if (error?.message === 'invalid_text') return send(user, 'Текст слишком длинный или пустой. Попробуйте ещё раз; /cancel — отмена.');
        throw error;
      }
      if (saved) await state.deleteCapture(user, id); else await state.delete(user);
      return send(user, 'Добавлено.');
    }
    if ((action === 'list' || (kind === 't' && ['active', 'completed', 'todo', 'progress', 'postponed'].includes(action))) && (!id || /^\d{1,5}$/.test(id))) { await state.delete(user); return list(user, account, kind, action, Number(id || 0)); }
    if (action === 'add' && !id && kind !== 'h') { await state.set(user, { action, kind }); return send(user, 'Отправьте название. /cancel — отмена.', keyboard([button('Отмена', 'menu', undefined, '❌'), back(kind)])); }
    if (!id) return;
    if (action === 'open') { await state.delete(user); return show(user, account, kind, id, decodeDate(extra)); }
    if (action === 'category' && ['t', 'h'].includes(kind)) { await state.delete(user); return mutate(user, account, kind, id, 'category', kind === 't' ? 'habit' : 'task'); }
    if (action === 'os' && excess !== undefined) {
      await state.delete(user);
      const status = Object.keys(statusCode).find(key => statusCode[key] === excess);
      if (kind === 'h' && !['todo', 'done'].includes(status)) return;
      return mutate(user, account, kind, id, 'occurrenceStatus', { date: decodeDate(extra), status });
    }
    if (action === 'status' && extra !== undefined) { await state.delete(user); return mutate(user, account, kind, id, 'status', extra); }
    if (action === 'priority' && kind === 't') {
      await state.delete(user);
      if (extra !== undefined) return mutate(user, account, kind, id, 'priority', Number(extra));
      const item = await repo.read(account, 'tasks', id);
      if (!item || item.record.deleted || !matchesKind(item.record, kind)) return send(user, 'Запись не найдена.');
      const choose = value => button(priorities[value], `priority:t:${id}:${value}`, value === item.record.priority ? 'primary' : undefined, value === item.record.priority ? '✅' : undefined);
      return send(user, 'Выберите приоритет', keyboard([choose(0), choose(1)], [choose(2), choose(3)], [button('Отмена', `open:t:${id}`, undefined, '❌')]));
    }
    if (action === 'askdelete') return send(user, 'Удалить эту запись?', keyboard([button('Да, удалить', `delete:${kind}:${id}`, 'danger'), button('Отмена', `open:${kind}:${id}`, undefined, '❌')]));
    if (action === 'rename' || (action === 'body' && kind === 'n') || (action === 'description' && ['t', 'h'].includes(kind))) {
      const item = await repo.read(account, names[kind], id);
      if (!item || item.record.deleted || !matchesKind(item.record, kind)) return send(user, 'Запись не найдена.');
      await state.set(user, { action, kind, id }); return send(user, action === 'body' || action === 'description' ? 'Отправьте новый текст. /cancel — отмена.' : 'Отправьте новое название. /cancel — отмена.', keyboard([button('Отмена', `open:${kind}:${id}`, undefined, '❌')]));
    }
    if (action === 'delete' || (action === 'toggle' && kind === 't')) return mutate(user, account, kind, id, action, null);
  }
  async function callback(query) {
    editTarget = Number.isSafeInteger(query?.message?.message_id) ? query.message.message_id : undefined;
    try { return await handleCallback(query); }
    finally { editTarget = undefined; }
  }
  return { message, callback };
}
