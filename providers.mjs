const ROUTER_SPECS = new Map([
  ['openrouter', { name: 'OpenRouter', base: 'https://openrouter.ai/api/v1', requiresKey: true }],
  ['9router', { name: '9Router', base: 'http://127.0.0.1:20128/v1', requiresKey: false, port: 20128 }],
]);
const ROUTER_KEY = /^[A-Za-z0-9._~+/=-]{8,512}$/;
const ROUTER_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/~+@-]{0,199}$/;
const ROUTER_CATALOG_MAX_BYTES = 8 * 1024 * 1024;
const ROUTER_CHAT_MAX_BYTES = 512 * 1024;
const ROUTER_KEY_MAX_BYTES = 64 * 1024;

class RouterProviderError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}
function routerError(message, status = 400) {
  return new RouterProviderError(message, status);
}

function routerSpec(id) {
  const spec = ROUTER_SPECS.get(id);
  if (!spec) throw routerError('سرویس انتخاب‌شده پشتیبانی نمی‌شود.');
  return spec;
}

function routerHttpError(spec, status) {
  switch (status) {
    case 401:
    case 403:
      return routerError(spec.name + ': کلید API رد شد یا اجازهٔ لازم را ندارد.', 502);
    case 402:
      return routerError(spec.name + ': اعتبار یا سقف مصرف حساب را بررسی کن.', 502);
    case 429:
      return routerError(spec.name + ': به سقف درخواست‌ها رسیدی؛ کمی بعد دوباره امتحان کن.', 503);
    default:
      return routerError(spec.name + ': درخواست پذیرفته نشد (' + status + ').', 502);
  }
}

async function routerReadJson(response, maxBytes, spec) {
  const tooLarge = () => routerError(spec.name + ': حجم پاسخ بیش از حد مجاز است.', 502);
  if (Number(response.headers.get('content-length')) > maxBytes) {
    void response.body?.cancel().catch(() => {});
    throw tooLarge();
  }
  if (!response.body) throw routerError(spec.name + ': پاسخ خالی بود.', 502);
  const bytes = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.byteLength;
    if (length > maxBytes) throw tooLarge();
    bytes.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(bytes, length).toString('utf8'));
  } catch {
    throw routerError(spec.name + ': پاسخ JSON معتبر نبود.', 502);
  }
}

async function routerRequest(conn, route, { body, signal, maxBytes, timeout = 10000 } = {}) {
  const { spec, apiKey, fetchImpl, controller } = conn;
  const combined = AbortSignal.any([controller.signal, AbortSignal.timeout(timeout), ...(signal ? [signal] : [])]);
  try {
    const headers = { accept: 'application/json' };
    if (apiKey) headers.authorization = 'Bearer ' + apiKey;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const response = await fetchImpl(spec.base + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers, signal: combined, redirect: 'error',
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw routerHttpError(spec, response.status);
    }
    return await routerReadJson(response, maxBytes, spec);
  } catch (error) {
    if (signal?.aborted || controller.signal.aborted) {
      throw routerError('درخواست لغو شد.', 409);
    }
    if (combined.aborted) throw routerError(spec.name + ': زمان پاسخ‌گویی تمام شد.', 504);
    if (error instanceof RouterProviderError) throw error;
    // Do not surface provider response bodies, endpoint exceptions, or API keys.
    throw routerError(spec.name + ': اتصال برقرار نشد؛ وضعیت سرویس را بررسی کن.', 502);
  }
}

function routerCleanMessages(messages) {
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > 32) {
    throw routerError('تعداد پیام‌های ارسالی معتبر نیست.');
  }
  let bytes = 0;
  const cleaned = messages.map(message => {
    if (!message || !['system', 'assistant', 'user'].includes(message.role) || typeof message.content !== 'string' || !message.content.trim()) {
      throw routerError('فقط پیام‌های متنی پشتیبانی می‌شوند.');
    }
    bytes += Buffer.byteLength(message.content, 'utf8');
    if (bytes > 192 * 1024) throw routerError('حجم پیام‌ها برای سرویس زیاد است.', 413);
    return { role: message.role, content: message.content };
  });
  if (cleaned.at(-1).role !== 'user') throw routerError('پیام پایانی باید از طرف کاربر باشد.');
  return cleaned;
}

export function createRouterProviders({ fetchImpl = globalThis.fetch } = {}) {
  const connections = new Map();
  function connection(id) {
    const spec = routerSpec(id);
    const conn = connections.get(id);
    if (!conn) throw routerError('اول اتصال به ' + spec.name + ' را تنظیم کن.', 409);
    return conn;
  }
  function status(id) {
    const spec = routerSpec(id);
    const conn = connections.get(id);
    return {
      connected: Boolean(conn), verified: Boolean(conn?.verified),
      requiresKey: spec.requiresKey, ...(spec.port ? { port: spec.port } : {}),
    };
  }
  function disconnect(id) {
    routerSpec(id);
    const prior = connections.get(id);
    connections.delete(id);
    prior?.controller.abort();
    return status(id);
  }
  function configure(id, { apiKey = '', port } = {}) {
    const spec = routerSpec(id);
    if (typeof apiKey !== 'string') throw routerError('کلید API معتبر نیست.');
    const key = apiKey.trim();
    if ((spec.requiresKey || key) && !ROUTER_KEY.test(key)) throw routerError('کلید API معتبر نیست.');
    if (port !== undefined && port !== '' && (!spec.port || ![spec.port, String(spec.port)].includes(port))) {
      throw routerError('فقط نشانی ثابت سرویس محلی 9Router پشتیبانی می‌شود.');
    }
    disconnect(id);
    connections.set(id, { spec, apiKey: key, fetchImpl, controller: new AbortController(), verified: false });
    return status(id);
  }
  async function catalog(conn, signal) {
    const json = await routerRequest(conn, '/models', { maxBytes: ROUTER_CATALOG_MAX_BYTES, signal });
    if (!Array.isArray(json?.data)) throw routerError(conn.spec.name + ': فهرست مدل‌ها معتبر نبود.', 502);
    const models = new Map();
    for (const row of json.data) {
      if (!row || typeof row.id !== 'string' || !ROUTER_MODEL.test(row.id) || models.has(row.id)) continue;
      if (conn.apiKey && row.id.includes(conn.apiKey)) continue;
      const outputs = row.architecture?.output_modalities;
      if (Array.isArray(outputs) && !outputs.includes('text')) continue;
      let label = typeof row.name === 'string' && row.name.trim() ? row.name.trim().slice(0, 120) : row.id;
      if (conn.apiKey && label.includes(conn.apiKey)) label = row.id;
      models.set(row.id, { id: row.id, label });
      if (models.size >= 1000) break;
    }
    return [...models.values()];
  }
  function models(id, signal) {
    return catalog(connection(id), signal);
  }
  async function test(id, signal) {
    const conn = connection(id);
    conn.verified = false;
    if (id === 'openrouter') {
      // The public model catalog does not establish key validity.
      const result = await routerRequest(conn, '/key', { maxBytes: ROUTER_KEY_MAX_BYTES, signal });
      if (!result?.data || typeof result.data !== 'object' || Array.isArray(result.data)) {
        throw routerError('OpenRouter: نتیجهٔ بررسی کلید معتبر نبود.', 502);
      }
      if (result.data.is_management_key || result.data.is_provisioning_key) {
        disconnect(id);
        throw routerError('برای گفت‌وگو یک کلید معمولی OpenRouter بگیر، نه کلید مدیریت.');
      }
    }
    const available = await catalog(conn, signal);
    if (connections.get(id) !== conn || conn.controller.signal.aborted || signal?.aborted) {
      throw routerError('درخواست لغو شد.', 409);
    }
    conn.verified = true;
    return available;
  }
  async function chat(id, { model, messages, signal } = {}) {
    const conn = connection(id);
    if (!conn.verified) throw routerError('قبل از ارسال پیام، اتصال را بررسی کن.', 409);
    if (typeof model !== 'string' || !ROUTER_MODEL.test(model)) throw routerError('شناسهٔ مدل معتبر نیست.');
    const result = await routerRequest(conn, '/chat/completions', {
      maxBytes: ROUTER_CHAT_MAX_BYTES, timeout: 90000, signal,
      body: { model, messages: routerCleanMessages(messages), stream: false, max_tokens: 4096 },
    });
    const output = result?.choices?.[0]?.message?.content;
    if (typeof output !== 'string' || !output.trim()) {
      throw routerError(conn.spec.name + ': پاسخ متنی دریافت نشد.', 502);
    }
    return (conn.apiKey ? output.replaceAll(conn.apiKey, '[کلید حذف شد]') : output).slice(0, 80000);
  }
  return { configure, disconnect, status, models, test, chat };
}
