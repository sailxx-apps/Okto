import { createRecord, changeRecord } from './records.js';
import { translate } from './language.js';

// The repository is responsible for authenticating the Telegram user and
// enforcing a Firestore write precondition with the version returned by read.
// This module deliberately has no fallback to unauthenticated or local data.
const names = { t: 'tasks', n: 'notes' };
const label = { t: 'Задачи', n: 'Заметки' };
const button = (text, callback_data, style, icon) => ({ text, callback_data, ...(style && { style }), ...(icon && { icon }) });
const keyboard = (...rows) => ({ inline_keyboard: rows });
const menu = linked => keyboard(
  [button('Задачи', 'list:t'), button('Заметки', 'list:n')],
  ...(linked ? [[button('Новая задача', 'add:t', 'primary'), button('Новая заметка', 'add:n', 'primary')]] : [[button('Подключение', 'link', 'primary')]]),
  [button('Язык / Language', 'language')],
);
const back = kind => button('Назад', `list:${kind}`);
const clean = value => String(value || '').replace(/[\r\n]+/g, ' ').slice(0, 60);
const idPattern = /^[A-Za-z0-9_-]{1,40}$/;

export function createBot({ api, state, language, repo, randomId, now = Date.now }) {
  let pack;
  let packExpires = 0;
  async function send(chat, text, reply_markup, recordText = false) {
    const locale = await language.get(chat);
    reply_markup ??= menu(Boolean(await connected(chat)));
    if (!recordText) text = translate(locale, text);
    reply_markup = keyboard(...reply_markup.inline_keyboard.map(row => row.map(b =>
      b.callback_data.startsWith('open:') && b.icon ? b : { ...b, text: translate(locale, b.text) })));

    if (Date.now() >= packExpires) { pack = undefined; packExpires = Date.now() + 300_000; }
    const icons = typeof api.getStickerSet === 'function'
      ? await (pack ??= api.getStickerSet({ name: 'OktoPlannerIcons' }).then(set =>
        new Map((set.stickers ?? []).filter(s => s.emoji && s.custom_emoji_id)
          .map(s => [s.emoji.replace(/\uFE0F/g, ''), s.custom_emoji_id]))
      ).catch(() => { pack = undefined; return new Map(); }))
      : new Map();
    const symbol = {
      'list:t': '📋', 'list:n': '📝', add: '➕', rename: '✏', body: '✏',
      askdelete: '🗑', delete: '🗑', toggle: '✅',
      'capture:t': '📋', 'capture:n': '📝', active: '⚪', completed: '🟢',
      menu: '🏠', language: '🌐', link: '🔗', linkcheck: '🔗',
    };
    reply_markup = keyboard(...reply_markup.inline_keyboard.map(row => row.map(({ icon, ...b }) => {
      const action = b.callback_data;
      const emoji = icon ?? symbol[action] ?? symbol[action.split(':').slice(0, 2).join(':')] ?? symbol[action.split(':')[0]];
      const id = icons.get(emoji);
      return id ? { ...b, icon_custom_emoji_id: id } : emoji ? { ...b, text: `${emoji} ${b.text}` } : b;
    })));
    return api.sendMessage({ chat_id: chat, text, reply_markup });
  }
  const chooseLanguage = user => send(user, 'Выберите язык / Choose a language',
    keyboard([button('🇷🇺 Русский', 'lang:ru'), button('🇬🇧 English', 'lang:en')]));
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
  async function list(user, account, kind, filter = 'list', page = 0) {
    const locale = await language.get(user);
    const all = (await repo.list(account, names[kind])).filter(x => !x.deleted && idPattern.test(x.id));
    const completed = all.filter(x => x.done).length;
    const visible = filter === 'active' ? all.filter(x => !x.done) : filter === 'completed' ? all.filter(x => x.done) : all;
    const size = 8;
    page = Math.max(0, Math.min(page, Math.ceil(visible.length / size) - 1));
    const rows = kind === 't' ? [[
      button('Все', 'list:t', filter === 'list' ? 'primary' : undefined, '📋'),
      button('В работе', 'active:t', filter === 'active' ? 'primary' : undefined),
      button('Готовые', 'completed:t', filter === 'completed' ? 'primary' : undefined),
    ]] : [];
    for (const x of visible.slice(page * size, (page + 1) * size)) {
      rows.push([button(clean(x.title) || translate(locale, 'Без названия'), `open:${kind}:${x.id}`,
        kind === 't' && x.done ? 'success' : undefined, kind === 't' ? (x.done ? '🟢' : '⚪') : '📝')]);
    }
    const navigation = [];
    if (page > 0) navigation.push(button('←', `${filter}:${kind}:${page - 1}`));
    if ((page + 1) * size < visible.length) navigation.push(button('→', `${filter}:${kind}:${page + 1}`));
    if (navigation.length) rows.push(navigation);
    rows.push([button(kind === 't' ? 'Новая задача' : 'Новая заметка', `add:${kind}`, 'primary')]);
    rows.push([button(kind === 't' ? 'Заметки' : 'Задачи', kind === 't' ? 'list:n' : 'list:t'), button('Главное меню', 'menu')]);
    const heading = translate(locale, label[kind]);
    const counts = kind === 't' ? `${translate(locale, 'В работе')} ${all.length - completed}  ·  ${translate(locale, 'Готовые')} ${completed}` : `${translate(locale, 'Всего')} ${all.length}`;
    const detail = visible.length ? `${counts}\n${page + 1} / ${Math.ceil(visible.length / size)}` : `${counts}\n\n${translate(locale, 'Здесь пока пусто.')}`;
    await send(user, `${heading}\n\n${detail}`, keyboard(...rows), true);
  }
  async function show(user, account, kind, id) {
    const item = await repo.read(account, names[kind], id);
    if (!item || item.record.deleted) return send(user, 'Запись не найдена.');
    const record = item.record;
    const locale = await language.get(user);
    const rows = [];
    if (kind === 't' && !record.repeat && record.kind === 'task') {
      rows.push([button(record.done ? 'Вернуть в работу' : 'Выполнено', `toggle:${kind}:${id}`, record.done ? undefined : 'success', record.done ? '⚪' : '🟢')]);
    }
    rows.push([button('Изменить название', `rename:${kind}:${id}`), ...(kind === 'n' ? [button('Изменить текст', `body:${kind}:${id}`)] : [])]);
    rows.push([button('Удалить', `askdelete:${kind}:${id}`, 'danger'), back(kind)]);
    rows.push([button('Главное меню', 'menu')]);
    const status = kind === 't' ? (record.done ? '🟢 ' + translate(locale, 'Выполненная задача') : '⚪ ' + translate(locale, 'В работе')) : '📝 ' + translate(locale, 'Заметка');
    const body = kind === 'n' ? record.body : record.note;
    await send(user, `${status}\n\n${record.title}${body ? '\n\n' + body : ''}`.slice(0, 3900), keyboard(...rows), true);
  }
  async function mutate(user, account, kind, id, action, value) {
    const item = await repo.read(account, names[kind], id);
    if (!item || item.record.deleted) return send(user, 'Запись не найдена.');
    const changed = changeRecord(names[kind], item.record, action, value, now());
    // update must reject if the version changed, preserving concurrent edits.
    await repo.update(account, names[kind], id, changed, item.version, action);
    if (action === 'delete') return list(user, account, kind);
    if (action === 'toggle') return show(user, account, kind, id);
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
      if (!await requireAccount(user)) return;
      const id = randomId();
      await state.set(user, { action: 'capture', id, text: input.trim() });
      return send(user, 'Куда сохранить текст?', keyboard(
        [button('В задачи', `capture:t:${id}`), button('В заметки', `capture:n:${id}`)],
        [button('Отмена', 'menu')],
      ));
    }
    const account = await requireAccount(user);
    if (!account) { await state.delete(user); return; }
    try {
      if (draft.action === 'add') {
        const id = randomId();
        if (!idPattern.test(id)) throw new Error('invalid_id');
        await repo.create(account, names[draft.kind], id, createRecord(names[draft.kind], id, input, now()));
        await send(user, 'Добавлено.');
      } else if (['rename', 'body'].includes(draft.action) && idPattern.test(draft.id)) {
        await mutate(user, account, draft.kind, draft.id, draft.action, input);
      } else throw new Error('invalid_state');
      await state.delete(user);
    } catch (error) {
      if (error?.message === 'invalid_text') return send(user, 'Текст слишком длинный или пустой. Попробуйте ещё раз; /cancel — отмена.');
      throw error;
    }
  }
  async function callback(query) {
    const user = query?.from?.id;
    if (!Number.isSafeInteger(user) || query?.message?.chat?.type !== 'private' || query.message.chat.id !== user || typeof query.data !== 'string') return;
    await api.answerCallbackQuery({ callback_query_id: query.id });
    const [action, kind, id, extra] = query.data.split(':');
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
    if (!names[kind] || extra || (id && !idPattern.test(id))) return;
    const account = await requireAccount(user);
    if (!account) return;
    if (action === 'capture' && id) {
      const draft = await state.get(user);
      if (draft?.action !== 'capture' || draft.id !== id) return send(user, 'Текст больше не ожидает сохранения.');
      const paragraphs = kind === 't' ? draft.text.split(/\r?\n[ \t]*\r?\n+/).map(p => p.trim()).filter(Boolean) : [draft.text];
      for (const [index, paragraph] of paragraphs.entries()) {
        const recordId = `${id}-${index}`;
        const title = paragraph.split(/\r?\n/, 1)[0].slice(0, 200).trim();
        const record = createRecord(names[kind], recordId, title, now());
        if (kind === 'n') record.body = paragraph;
        else if (paragraph !== title) record.note = paragraph;
        await repo.create(account, names[kind], recordId, record);
      }
      await state.delete(user);
      return send(user, 'Добавлено.');
    }
    if ((action === 'list' || (kind === 't' && ['active', 'completed'].includes(action))) && (!id || /^\d{1,5}$/.test(id))) { await state.delete(user); return list(user, account, kind, action, Number(id || 0)); }
    if (action === 'add' && !id) { await state.set(user, { action, kind }); return send(user, 'Отправьте название. /cancel — отмена.', keyboard([button('Отмена', 'menu'), back(kind)])); }
    if (!id) return;
    if (action === 'open') return show(user, account, kind, id);
    if (action === 'askdelete') return send(user, 'Удалить эту запись?', keyboard([button('Да, удалить', `delete:${kind}:${id}`, 'danger'), button('Отмена', `open:${kind}:${id}`)]));
    if (action === 'rename' || (action === 'body' && kind === 'n')) {
      const item = await repo.read(account, names[kind], id);
      if (!item || item.record.deleted) return send(user, 'Запись не найдена.');
      await state.set(user, { action, kind, id }); return send(user, action === 'body' ? 'Отправьте новый текст заметки. /cancel — отмена.' : 'Отправьте новое название. /cancel — отмена.');
    }
    if (action === 'delete' || (action === 'toggle' && kind === 't')) return mutate(user, account, kind, id, action, null);
  }
  return { message, callback };
}
