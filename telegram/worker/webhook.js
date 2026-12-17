const encoder = new TextEncoder();
const maxUpdateBytes = 128 * 1024;

async function secretMatches(expected, actual) {
  if (!expected || !actual || actual.length > 256) return false;
  const [left, right] = await Promise.all([expected, actual].map(value =>
    crypto.subtle.digest('SHA-256', encoder.encode(value))));
  const a = new Uint8Array(left), b = new Uint8Array(right);
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
  return difference === 0;
}

export function createWebhook(handleUpdate) {
  return async (request, env) => {
    if (new URL(request.url).pathname !== '/telegram') return new Response(null, { status: 404 });
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    const provided = request.headers.get('X-Telegram-Bot-Api-Secret-Token');
    if (!await secretMatches(env.TELEGRAM_WEBHOOK_SECRET, provided)) {
      return new Response(null, { status: 403 });
    }
    const reader = request.body?.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let size = 0, text = '';
    let update;
    try {
      if (!reader) return new Response(null, { status: 400 });
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxUpdateBytes) {
          await reader.cancel();
          return new Response(null, { status: 413 });
        }
        text += decoder.decode(value, { stream: true });
      }
      update = JSON.parse(text + decoder.decode());
      if (!Number.isSafeInteger(update?.update_id)) return new Response(null, { status: 400 });
    } catch {
      return new Response(null, { status: 400 });
    } finally {
      reader?.releaseLock();
    }

    try {
      await handleUpdate(update, env);
      return new Response(null, { status: 204 });
    } catch {
      // Do not log request content, credentials, or user records.
      return new Response(null, { status: 503 });
    }
  };
}
