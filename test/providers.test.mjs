import test from 'node:test';
import assert from 'node:assert/strict';
import { createRouterProviders } from '../providers.mjs';

const key = 'sk-or-unit-example-only';
const openBase = 'https://openrouter.ai/api/v1';
const nineBase = 'http://127.0.0.1:20128/v1';
const messages = [{ role: 'user', content: 'سلام', unwanted: 'not sent' }];
const json = (body, options) => Response.json(body, options);

test('OpenRouter validates key separately, fetches text models, and sends a bounded text chat', async () => {
  const calls = [];
  const service = createRouterProviders({
    fetchImpl: async (url, opts) => {
      calls.push({ url, opts });
      if (url.endsWith('/key')) return json({ data: { is_management_key: false } });
      if (url.endsWith('/models')) return json({ data: [
        { id: 'my/demo:free', name: ' Demo Free  ', architecture: { output_modalities: ['text'] } },
        { id: 'my/demo:free', name: 'Duplicate' },
        { id: 'my/image', architecture: { output_modalities: ['image'] } },
        { id: 'invalid id' }, { id: key }, { id: 'my/other', name: 'reflection ' + key },
      ] });
      return json({ choices: [{ message: { content: 'سلام. ' + key } }] });
    },
  });
  assert.deepEqual(service.status('openrouter'), { connected: false, verified: false, requiresKey: true });
  assert.equal(service.configure('openrouter', { apiKey: key }).verified, false);
  await assert.rejects(service.chat('openrouter', { model: 'my/demo:free', messages }), /اتصال را بررسی/);
  assert.deepEqual(await service.test('openrouter'), [
    { id: 'my/demo:free', label: 'Demo Free' }, { id: 'my/other', label: 'my/other' },
  ]);
  assert.equal(service.status('openrouter').verified, true);
  assert.equal(await service.chat('openrouter', { model: 'my/demo:free', messages }), 'سلام. [کلید حذف شد]');
  assert.deepEqual(calls.map(c => c.url), [openBase + '/key', openBase + '/models', openBase + '/chat/completions']);
  assert.ok(calls.every(c => c.opts.redirect === 'error' && c.opts.headers.authorization === 'Bearer ' + key));
  assert.deepEqual(JSON.parse(calls.at(-1).opts.body), {
    model: 'my/demo:free', messages: [{ role: 'user', content: 'سلام' }], stream: false, max_tokens: 4096,
  });
  assert.ok(!JSON.stringify(service.disconnect('openrouter')).includes(key));
  assert.equal(service.status('openrouter').connected, false);
  assert.equal(createRouterProviders().status('openrouter').connected, false);
});

test('bad keys and nonstandard endpoint ports fail before any request', () => {
  const service = createRouterProviders({ fetchImpl: () => assert.fail('Unexpected network request') });
  assert.throws(() => service.configure('openrouter', {}), /کلید API معتبر نیست/);
  assert.throws(() => service.configure('openrouter', { apiKey: 'key-with\nnewline' }), /کلید API معتبر نیست/);
  for (const port of ['https://remote.example/v1', 47321, '20128/other', 0, ' 20128 ']) {
    assert.throws(() => service.configure('9router', { port }), /نشانی ثابت/);
  }
  assert.throws(() => service.configure('unknown', { apiKey: key }), /پشتیبانی نمی‌شود/);
});

test('9Router permits loopback-only model discovery without an API key', async () => {
  const calls = [];
  const service = createRouterProviders({ fetchImpl: async (url, opts) => {
    calls.push({ url, opts });
    return url.endsWith('/models')
      ? json({ data: [{ id: 'provider/demo' }] })
      : json({ choices: [{ message: { content: 'local result' } }] });
  } });
  assert.deepEqual(service.configure('9router'), { connected: true, verified: false, requiresKey: false, port: 20128 });
  assert.deepEqual(await service.test('9router'), [{ id: 'provider/demo', label: 'provider/demo' }]);
  assert.equal(await service.chat('9router', { model: 'provider/demo', messages }), 'local result');
  assert.deepEqual(calls.map(c => c.url), [nineBase + '/models', nineBase + '/chat/completions']);
  assert.ok(calls.every(c => c.opts.redirect === 'error' && !c.opts.headers.authorization));
});

test('management keys cannot run chat, and provider error bodies are never surfaced', async () => {
  let response = { data: { is_management_key: true } };
  let transportPayload;
  const service = createRouterProviders({ fetchImpl: async () => {
    if (transportPayload) throw transportPayload;
    return response instanceof Response ? response : json(response);
  } });
  service.configure('openrouter', { apiKey: key });
  await assert.rejects(service.test('openrouter'), /نه کلید مدیریت/);
  assert.equal(service.status('openrouter').connected, false);
  response = json({ message: 'Should not print ' + key }, { status: 401 });
  service.configure('openrouter', { apiKey: key });
  await assert.rejects(service.test('openrouter'), err => err.status === 502 && !err.message.includes(key));
  transportPayload = Object.assign(new Error('secret echo ' + key), { status: 502 });
  await assert.rejects(service.test('openrouter'), err => err.status === 502 && !err.message.includes(key));
});

test('invalid, oversized responses and oversized input are rejected', async () => {
  let response = new Response('nope', { headers: { 'content-length': String(9 * 1024 * 1024) } });
  const service = createRouterProviders({ fetchImpl: async () => response });
  service.configure('9router');
  await assert.rejects(service.test('9router'), /حجم پاسخ/);
  response = new Response('not json');
  await assert.rejects(service.test('9router'), /پاسخ JSON/);
  response = json({ data: [] });
  await service.test('9router');
  await assert.rejects(service.chat('9router', { model: 'model', messages: [{ role: 'tool', content: 'oops' }] }), /فقط پیام‌های متنی/);
  await assert.rejects(service.chat('9router', {
    model: 'model',
    messages: [{ role: 'user', content: 'ژ'.repeat(100000) }],
  }), { status: 413 });
  response = new Response(new Uint8Array(512 * 1024 + 1));
  await assert.rejects(service.chat('9router', { model: 'model', messages }), /حجم پاسخ/);
});

test('disconnect cancels in-flight calls and cannot mark an old connection verified', async () => {
  let requestSignal;
  const service = createRouterProviders({ fetchImpl: async (_url, { signal }) => {
    requestSignal = signal;
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  } });
  service.configure('9router');
  const pending = service.test('9router');
  service.disconnect('9router');
  await assert.rejects(pending, /لغو شد/);
  assert.ok(requestSignal.aborted);
  assert.equal(service.status('9router').verified, false);
});
