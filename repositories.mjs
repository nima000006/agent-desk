const REPO_FILE_LIMIT = 48 * 1024;
const REPO_TREE_LIMIT = 1024 * 1024;
const repoSha = /^[a-f0-9]{40}$/i;
const repoPart = /^[a-z0-9_][a-z0-9_.-]{0,99}$/i;
const repoTextExtension = /\.(?:txt|md|mdx|markdown|json|jsonc|csv|tsv|ya?ml|toml|js|mjs|cjs|jsx|tsx?|css|scss|less|html?|xml|svg|vue|svelte|sql|py|rb|go|rs|java|cs|kt|sh|ps1|ini|properties)$/i;
const repoTextBasename = /^(?:readme|licen[cs]e|copying|changelog|dockerfile|makefile)$/i;
const repoSensitiveName = /(?:^|[^a-z0-9])(?:env|credentials?|secrets?|tokens?|passwords?|private[-_]?key|service[-_]?account|id[-_](?:rsa|ed25519|ecdsa|dsa))(?:[^a-z0-9]|$)/i;
const repoSensitiveContent = /-----BEGIN [^-\r\n]*PRIVATE KEY-----|\b(?:github_pat_[a-z0-9_]{20,}|gh[pousr]_[a-z0-9]{20,}|glpat-[a-z0-9_-]{20,}|sk-or-v1-[a-z0-9]{20,})\b/i;

function repoError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function repoProvider(value) {
  if (value !== 'github' && value !== 'gitlab') throw repoError('سرویس ریپو معتبر نیست.');
  return value;
}

function repoIdentity(value, provider) {
  // Accept a name, not a URL; never send a token to a user-provided host.
  const parts = typeof value === 'string' ? value.trim().split('/') : [];
  if (parts.length < 2 || parts.length > (provider === 'github' ? 2 : 8) ||
      parts.some(part => !repoPart.test(part) || part.endsWith('.') || part.includes('..'))) {
    throw repoError('نام ریپو رو مثل owner/repo وارد کن، نه لینک.');
  }
  return parts.join('/');
}

function repoReference(value) {
  const ref = typeof value === 'string' ? value.trim() : null;
  if (ref === null || ref.length > 200 || (ref &&
      (!/^[\w.-][\w./-]*$/.test(ref) || ref.startsWith('-') || ref.includes('..') ||
      ref.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.') || part.endsWith('.lock'))))) {
    throw repoError('نام شاخه، تگ یا شناسهٔ کامیت معتبر نیست.');
  }
  return ref;
}

function repoToken(value, provider) {
  if (typeof value !== 'string' || value.length > 255) throw repoError('توکن اتصال معتبر نیست.');
  const token = value.trim();
  if (token && !(provider === 'github' ? /^github_pat_[A-Za-z0-9_]{20,}$/ : /^glpat-[A-Za-z0-9_-]{12,}$/).test(token)) {
    throw repoError(provider === 'github'
      ? 'برای ریپوی خصوصی، توکن fine-grained گیت‌هاب لازم است.'
      : 'توکن پیش‌فرض GitLab با پیشوند glpat- لازم است.');
  }
  return token;
}

function repoFilePath(value) {
  const parts = typeof value === 'string' && value.length <= 420 ? value.split('/') : [];
  if (!parts.length || parts.length > 9 || parts.some(part =>
    !part || part.length > 120 || part.startsWith('.') || part.endsWith('.') ||
    /^\s|\s$|[\x00-\x1f\x7f\\%:?#]/.test(part) || repoSensitiveName.test(part))) {
    throw repoError('برای وارد کردن فایل، یک مسیر نسبی و غیرحساس در ریپو انتخاب کن.');
  }
  if (!repoTextExtension.test(parts.at(-1)) && !repoTextBasename.test(parts.at(-1))) {
    throw repoError('این نوع فایل پشتیبانی نمی‌شود. فایل متنی یا سورس انتخاب کن.', 415);
  }
  return parts;
}

function repoPublic(connection) {
  const { provider, repository, ref, commit, privateRepo } = connection;
  return { provider, repository, ref, commit, private: privateRepo };
}

async function repoJson(fetchImpl, provider, url, token, signal, sizeLimit) {
  const headers = { Accept: provider === 'github' ? 'application/vnd.github+json' : 'application/json' };
  if (provider === 'github') {
    headers['X-GitHub-Api-Version'] = '2022-11-28';
    headers['User-Agent'] = 'AgentDesk';
    if (token) headers.Authorization = 'Bearer ' + token;
  } else if (token) headers['PRIVATE-TOKEN'] = token;
  let response;
  try {
    response = await fetchImpl(url, { method: 'GET', headers, redirect: 'error', signal });
  } catch {
    throw repoError(signal.aborted ? 'پاسخ سرویس ریپو دیر رسید.' : 'اتصال به سرویس ریپو برقرار نشد.', signal.aborted ? 504 : 502);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if (response.status === 404) throw repoError('ریپو، شاخه یا فایل پیدا نشد، یا اجازهٔ خواندن نداره.', 404);
    if (response.status === 429 || response.headers.get('x-ratelimit-remaining') === '0') throw repoError('سقف درخواست‌های سرویس ریپو پر شده. کمی بعد دوباره امتحان کن.', 429);
    if ([401, 403].includes(response.status)) throw repoError('سرویس ریپو درخواست خواندن رو نپذیرفت. توکن و مجوز خواندن رو بررسی کن.', 403);
    throw repoError('سرویس ریپو نتونست درخواست خواندن رو کامل کنه.', 502);
  }
  if (!response.body) throw repoError('پاسخ سرویس ریپو معتبر نیست.', 502);
  if (Number(response.headers.get('content-length')) > sizeLimit) {
    await response.body.cancel().catch(() => {});
    throw repoError('پاسخ ریپو از حد مجاز بزرگ‌تر است.', 413);
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > sizeLimit) {
        await reader.cancel().catch(() => {});
        throw repoError('پاسخ ریپو از حد مجاز بزرگ‌تر است.', 413);
      }
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)));
  } catch (error) {
    if (error?.status === 413) throw error;
    if (signal.aborted) throw repoError('پاسخ سرویس ریپو دیر رسید.', 504);
    throw repoError('پاسخ سرویس ریپو معتبر نیست.', 502);
  } finally { reader.releaseLock(); }
}

function repoDecode(blob, sha) {
  if (blob?.sha !== sha || blob.encoding !== 'base64' || typeof blob.content !== 'string' ||
      !Number.isSafeInteger(blob.size) || blob.size < 0) throw repoError('دادهٔ فایل معتبر نیست.', 502);
  if (blob.size > REPO_FILE_LIMIT) throw repoError('فایل باید حداکثر ۴۸ کیلوبایت باشه.', 413);
  const base64 = blob.content.replace(/\s/g, '');
  if (!/^(?:[a-z0-9+/]{4})*(?:[a-z0-9+/]{2}==|[a-z0-9+/]{3}=)?$/i.test(base64)) {
    throw repoError('دادهٔ فایل معتبر نیست.', 502);
  }
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length !== blob.size) throw repoError('اندازهٔ محتوای فایل معتبر نیست.', 502);
  let content;
  try { content = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch {
    throw repoError('فقط فایل متنی UTF-8 پشتیبانی می‌شود.', 415);
  }
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(content)) throw repoError('فایل باینری قابل وارد کردن نیست.', 415);
  if (repoSensitiveContent.test(content)) throw repoError('محتوای فایل شبیه کلید خصوصی یا توکن است و وارد نشد.', 403);
  return content;
}

const repoSnapshotURL = (provider, root, ref) => provider === 'github'
  ? root + '/commits/' + encodeURIComponent(ref)
  : root + '/repository/commits/' + encodeURIComponent(ref);

async function repoLocateFile(connection, parts, get) {
  const { provider, root, tree, commit } = connection;
  let entry;
  if (provider === 'github') {
    let current = tree;
    for (const [i, part] of parts.entries()) {
      const body = await get(root + '/git/trees/' + current, REPO_TREE_LIMIT);
      if (body?.truncated || !Array.isArray(body?.tree)) throw repoError('این پوشه برای وارد کردن مستقیم بیش از حد بزرگ است.', 413);
      entry = body.tree.find(item => item?.path === part);
      if (!entry || !repoSha.test(entry.sha)) throw repoError('مسیر فایل در این نسخه پیدا نشد.', 404);
      if (i < parts.length - 1) {
        if (entry.type !== 'tree' || entry.mode !== '040000') throw repoError('مسیر باید فقط از پوشه‌های واقعی ریپو عبور کند.', 415);
        current = entry.sha;
      }
    }
  } else {
    const file = parts.join('/');
    for (let page = 1; page <= 4; page++) {
      const url = new URL(root + '/repository/tree');
      url.search = new URLSearchParams({ ref: commit, path: parts.slice(0, -1).join('/'), per_page: '100', page: String(page) });
      const entries = await get(url.toString(), REPO_TREE_LIMIT);
      if (!Array.isArray(entries)) throw repoError('پاسخ سرویس ریپو معتبر نیست.', 502);
      entry = entries.find(item => item?.path === file);
      if (entry || entries.length < 100) break;
      if (page === 4) throw repoError('این پوشه برای وارد کردن مستقیم بیش از حد بزرگ است.', 413);
    }
    if (!entry || !repoSha.test(entry.id)) throw repoError('مسیر فایل در این نسخه پیدا نشد.', 404);
  }
  if (entry.type !== 'blob' || !['100644', '100755'].includes(entry.mode)) {
    throw repoError('پوشه، لینک نمادین و زیربخش Git قابل وارد کردن نیست.', 415);
  }
  if (typeof entry.size === 'number' && entry.size > REPO_FILE_LIMIT) throw repoError('فایل باید حداکثر ۴۸ کیلوبایت باشه.', 413);
  return provider === 'github' ? entry.sha : entry.id;
}

/**
 * One pinned snapshot per provider. Credentials are scoped to this adapter
 * instance, never returned as status, never attached to an agent, and never written.
 */
export function createRepositoryAdapter({ fetchImpl = globalThis.fetch } = {}) {
  const connections = new Map();
  const requests = new Map();
  return {
    async connect({ provider, repository, ref = '', token = '' } = {}) {
      provider = repoProvider(provider);
      repository = repoIdentity(repository, provider);
      ref = repoReference(ref);
      token = repoToken(token, provider);
      const request = Symbol();
      requests.set(provider, request);
      const signal = AbortSignal.timeout(12_000);
      const get = (url, limit = 128 * 1024) => repoJson(fetchImpl, provider, url, token, signal, limit);
      const root = provider === 'github'
        ? 'https://api.github.com/repos/' + repository.split('/').map(encodeURIComponent).join('/')
        : 'https://gitlab.com/api/v4/projects/' + encodeURIComponent(repository);
      const meta = await get(root);
      const returnedName = provider === 'github' ? meta?.full_name : meta?.path_with_namespace;
      if (typeof returnedName !== 'string' || returnedName.toLowerCase() !== repository.toLowerCase()) {
        throw repoError('سرویس، ریپوی دیگری برگرداند. نام ریپو را بررسی کن.', 502);
      }
      const privateRepo = provider === 'github' ? meta.private !== false : meta.visibility !== 'public';
      if (privateRepo && !token) throw repoError('این ریپو عمومی نیست؛ توکن خواندن لازم است.', 403);
      ref ||= repoReference(meta.default_branch);
      if (!ref) throw repoError('ریپو هنوز شاخهٔ پیش‌فرض ندارد.');
      const snapshot = await get(repoSnapshotURL(provider, root, ref));
      const commit = provider === 'github' ? snapshot?.sha : snapshot?.id;
      const tree = provider === 'github' ? snapshot?.commit?.tree?.sha : undefined;
      if (!repoSha.test(commit) || (provider === 'github' && !repoSha.test(tree))) {
        throw repoError('سرویس نتونست نسخهٔ ریپو رو تأیید کنه.', 502);
      }
      if (requests.get(provider) !== request) throw repoError('اتصال هم‌زمان عوض شد؛ دوباره امتحان کن.', 409);
      const conn = { provider, repository, ref, commit, tree, token, root, privateRepo };
      connections.set(provider, conn);
      return repoPublic(conn);
    },
    disconnect(provider) {
      provider = repoProvider(provider);
      requests.delete(provider);
      connections.delete(provider);
    },
    status() { return Array.from(connections.values(), repoPublic); },
    async readFile({ provider, path } = {}) {
      provider = repoProvider(provider);
      const parts = repoFilePath(path);
      const conn = connections.get(provider);
      if (!conn) throw repoError('اول یک ریپو رو در بخش اتصال‌ها انتخاب کن.', 409);
      const signal = AbortSignal.timeout(12_000);
      const get = (url, limit = 128 * 1024) => repoJson(fetchImpl, provider, url, conn.token, signal, limit);
      const sha = await repoLocateFile(conn, parts, get);
      if (connections.get(provider) !== conn) throw repoError('اتصال ریپو عوض شد؛ هر وقت آماده بود دوباره تلاش کن.', 409);
      const blob = await get(conn.root + (provider === 'github' ? '/git/blobs/' : '/repository/blobs/') + sha);
      if (connections.get(provider) !== conn) throw repoError('اتصال ریپو عوض شد؛ هر وقت آماده بود دوباره تلاش کن.', 409);
      return { ...repoPublic(conn), name: parts.at(-1), path: parts.join('/'), content: repoDecode(blob, sha) };
    },
  };
}
