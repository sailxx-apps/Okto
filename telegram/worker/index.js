import { DurableObject } from 'cloudflare:workers';
import { createBot } from '../tgcloud/lib/bot.js';
import { createWebhook } from './webhook.js';
import { firebaseRepository } from './firebase.js';

function telegramApi(token) {
  async function call(method, params) {
    const response = await fetch('https://api.telegram.org/bot' + token + '/' + method, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = await response.json();
    if (!data.ok) {
      if (method === 'editMessageText' && data.error_code === 400 && /message is not modified/i.test(data.description ?? '')) return true;
      // The reply may contain user data or a URL that includes the bot token.
      throw new Error('telegram_' + data.error_code);
    }
    return data.result;
  }
  async function sendOrEdit(method, params) {
    try {
      return await call(method, params);
    } catch (error) {
      const rows = params.reply_markup?.inline_keyboard;
      const customButtons = rows?.some(row => row.some(b => b.icon_custom_emoji_id));
      const customEntities = params.entities?.some(entity => entity.type === 'custom_emoji');
      if (error.message !== 'telegram_400' || (!customButtons && !customEntities)) throw error;
      return call(method, { ...params,
        ...(rows && { reply_markup: { inline_keyboard: rows.map(row => row.map(({ icon_custom_emoji_id, ...button }) => button)) } }),
        ...(customEntities && { entities: params.entities.filter(entity => entity.type !== 'custom_emoji') }),
      });
    }
  }
  return {
    sendMessage: params => sendOrEdit('sendMessage', params),
    sendRichMessage: params => call('sendRichMessage', params),
    editMessageText: params => sendOrEdit('editMessageText', params),
    answerCallbackQuery: params => call('answerCallbackQuery', params).catch(error => {
      if (error.message !== 'telegram_400') throw error;
    }),
    getStickerSet: params => call('getStickerSet', params),
  };
}

export class TelegramChat extends DurableObject {
  pending = Promise.resolve();
  constructor(ctx, env) {
    super(ctx, env);
    const storage = ctx.storage;
    this.bot = createBot({
      api: telegramApi(env.TELEGRAM_BOT_TOKEN),
      repo: firebaseRepository(env, storage),
      language: {
        get: () => storage.get('language'),
        set: (_, locale) => storage.put('language', locale),
      },
      state: {
        get: async () => {
          const saved = await storage.get('draft');
          return saved?.until > Date.now() ? saved.draft : null;
        },
        set: (_, draft) => storage.put('draft', { draft, until: Date.now() + 10 * 60_000 }),
        delete: () => storage.delete('draft'),
        getCapture: async (_, id) => {
          const all = await storage.get('captures') ?? [];
          const pending = all.filter(c => typeof c.owner === 'string' && c.until > Date.now());
          if (pending.length !== all.length) {
            if (pending.length) await storage.put('captures', pending);
            else await storage.delete('captures');
          }
          return pending.find(c => c.id === id);
        },
        setCapture: async (_, capture) => {
          const pending = (await storage.get('captures') ?? []).filter(c => typeof c.owner === 'string' && c.until > Date.now() && c.id !== capture.id);
          await storage.put('captures', [...pending.slice(-49), { ...capture, until: Date.now() + 10 * 60_000 }]);
        },
        deleteCapture: async (_, id) => {
          const pending = (await storage.get('captures') ?? []).filter(c => c.id !== id && c.until > Date.now());
          if (pending.length) await storage.put('captures', pending);
          else await storage.delete('captures');
        },
      },
      randomId: () => this.recordId,
    });
  }

  update(update) {
    const process = this.pending.then(async () => {
      const storage = this.ctx.storage;
      const recent = await storage.get('updates') ?? [];
      if (recent.includes(update.update_id)) return;
      this.recordId = 'telegram-' + update.update_id;
      if (update.message) await this.bot.message(update.message);
      else if (update.callback_query) await this.bot.callback(update.callback_query);
      await storage.put('updates', [...recent.slice(-127), update.update_id]);
    });
    this.pending = process.catch(() => {});
    return process;
  }
}

export default {
  fetch: createWebhook(async (update, env) => {
    const sender = update.message?.from ?? update.callback_query?.from;
    const chat = (update.message ?? update.callback_query?.message)?.chat;
    if (chat?.type !== 'private' || !Number.isSafeInteger(sender?.id) || chat.id !== sender.id) return;
    if (!env.TELEGRAM_BOT_TOKEN || !env.FIREBASE_API_KEY || !env.FIREBASE_PROJECT_ID) throw new Error('missing_config');
    const id = env.TELEGRAM_CHAT.idFromName(String(sender.id));
    await env.TELEGRAM_CHAT.get(id).update(update);
  }),
};
