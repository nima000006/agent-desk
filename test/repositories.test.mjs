import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRepositoryAdapter } from '../repositories.mjs';

const commit = 'a'.repeat(40);
const tree = 'b'.repeat(40);
const dirTree = 'c'.repeat(40);
const sha = 'd'.repeat(40);
const github = 'https://api.github.com/repos/example/front';
const gitlab = 'https://gitlab.com/api/v4/projects/group%2Fteam%2Ffront';
const githubToken = 'github_pat_' + 'X'.repeat(30);
const gitlabToken = 'glpat-' + 'Y'.repeat(24);
function blob(content, id = sha) {
  const b = Buffer.from(content);
  return { sha: id, encoding: 'base64', size: b.length, content: b.toString('base64') };
}
const json = (value, status = 200) => Response.json(value, { status });
const githubMeta = (privateRepo = false) => ({ full_name: 'example/front', default_branch: 'main', private: privateRepo });
const file = (path, mode = '100644') => ({ path, mode, type: 'blob', sha, id: sha });
function fakeGithub({ entry = file('notes.md'), response = () => json(blob('سلام\n')), privateRepo = false, calls = [] } = {}) {
  const adapter = createRepositoryAdapter({ fetchImpl: async (url, options) => {
    calls.push({ url, options });
    if (url === github) return json(githubMeta(privateRepo));
    if ([github+'/commits/main',github+'/commits/feature%2Fdemo'].includes(url)) return json({ sha: commit, commit: { tree: { sha: tree } } });
    if (url === github+'/git/trees/'+tree) return json({ tree: [{ path: 'docs', mode: '040000', type: 'tree', sha: dirTree }] });
    if (url === github+'/git/trees/'+dirTree) return json({ tree: [entry] });
    if (url === github+'/git/blobs/'+sha) return await response();
    return json({}, 404);
  } });
  return { adapter, calls };
}

test('GitHub pins the selected branch and only fetches the exact ordinary file', async () => {
  const { adapter, calls } = fakeGithub({ privateRepo: true });
  const result = await adapter.connect({ provider: 'github', repository: 'example/front', ref: 'feature/demo', token: githubToken });
  assert.deepEqual(result, { provider: 'github', repository: 'example/front', ref: 'feature/demo', commit, private: true });
  assert.deepEqual(adapter.status(), [result]);
  const selected = await adapter.readFile({ provider: 'github', path: 'docs/notes.md' });
  assert.deepEqual(selected, { ...result, path: 'docs/notes.md', name: 'notes.md', content: 'سلام\n' });
  assert.deepEqual(calls.map(x => x.url), [github, github+'/commits/feature%2Fdemo', github+'/git/trees/'+tree, github+'/git/trees/'+dirTree, github+'/git/blobs/'+sha]);
  assert.ok(calls.every(({ options }) => options.method === 'GET' && options.redirect === 'error' && options.headers.Authorization === 'Bearer '+githubToken));
  assert.ok(!JSON.stringify(selected).includes(githubToken));
  adapter.disconnect('github');
  assert.deepEqual(adapter.status(), []);
  await assert.rejects(adapter.readFile({ provider: 'github', path: 'docs/notes.md' }), { status: 409 });
});

test('GitLab supports one nested-namespace project and pins fetches to an immutable commit', async () => {
  const calls = [];
  const adapter = createRepositoryAdapter({ fetchImpl: async (url, opts) => {
    calls.push([url, opts]);
    if (url === gitlab) return json({ path_with_namespace: 'group/team/front', default_branch: 'main', visibility: 'private' });
    if (url === gitlab+'/repository/commits/main') return json({ id: commit });
    if (url.startsWith(gitlab+'/repository/tree?')) {
      assert.equal(new URL(url).searchParams.get('ref'), commit);
      assert.equal(new URL(url).searchParams.get('path'), 'doc a');
      return json([file('doc a/guide.md')]);
    }
    if (url === gitlab+'/repository/blobs/'+sha) return json(blob('GitLab content'));
    return json({}, 404);
  } });
  await adapter.connect({ provider: 'gitlab', repository: 'group/team/front', token: gitlabToken });
  assert.equal((await adapter.readFile({ provider: 'gitlab', path: 'doc a/guide.md' })).content, 'GitLab content');
  assert.equal(calls.length, 4);
  assert.ok(calls.every(([url, opts]) => new URL(url).hostname === 'gitlab.com' && opts.headers['PRIVATE-TOKEN'] === gitlabToken && opts.redirect === 'error' && opts.method === 'GET'));
  assert.ok(!JSON.stringify(adapter.status()).includes(gitlabToken));
});

test('invalid host-like repository input, refs, token style and sensitive paths do not call any service', async () => {
  const { adapter, calls } = fakeGithub();
  for (const repository of ['https://outside.test/example/front','example/../front','example%2Ffront/x','example/front?other']) {
    await assert.rejects(adapter.connect({ provider: 'github', repository }), { status: 400 });
  }
  await assert.rejects(adapter.connect({ provider: 'github', repository: 'example/front', token: 'ghp_'+'a'.repeat(30) }), { status: 400 });
  await assert.rejects(adapter.connect({ provider: 'github', repository: 'example/front', ref: '../main' }), { status: 400 });
  for (const path of ['.env', 'docs/secrets.json', 'docs/id_ed25519.txt', 'docs/../../notes.md', 'docs/%2e%2e/notes.md', 'C:\\test.txt', 'docs/README.md?x=3']) {
    await assert.rejects(adapter.readFile({ provider: 'github', path }), { status: 400 });
  }
  await assert.rejects(adapter.readFile({ provider: 'github', path: 'notes.png' }), { status: 415 });
  assert.equal(calls.length, 0);
});

test('symlink or submodule does not reach GitHub blob API; public read carries no token', async () => {
  const { adapter, calls } = fakeGithub({ entry: file('notes.md', '120000') });
  await adapter.connect({ provider: 'github', repository: 'example/front' });
  await assert.rejects(adapter.readFile({ provider: 'github', path: 'docs/notes.md' }), { status: 415 });
  assert.ok(calls.every(x => !x.url.includes('/blobs/') && !('Authorization' in x.options.headers)));
});

test('oversize, binary and known credential content are rejected after lookup', async () => {
  for (const [data, status] of [
    [blob(Buffer.alloc(48*1024+1, 97)), 413],
    [blob(Buffer.from([0xff, 0x11])), 415],
    [blob('-----BEGIN OPENSSH PRIVATE KEY-----\n'), 403],
    [blob('key='+githubToken), 403],
    [{ ...blob('good'), size: 40 }, 502],
  ]) {
    const { adapter } = fakeGithub({ response: () => json(data) });
    await adapter.connect({ provider: 'github', repository: 'example/front' });
    await assert.rejects(adapter.readFile({ provider: 'github', path: 'docs/notes.md' }), { status });
  }
});

test('upstream error bodies, token and redirect targets never reach the caller', async () => {
  const { adapter } = fakeGithub({
    response: () => json({ message: 'check '+githubToken+' at http://evil.example' }, 403),
  });
  await adapter.connect({ provider: 'github', repository: 'example/front', token: githubToken });
  await assert.rejects(adapter.readFile({ provider: 'github', path: 'docs/notes.md' }),
    error => error.status === 403 && !error.message.includes(githubToken) && !error.message.includes('evil.example'));
});

test('disconnect prevents an in-flight file response from being returned', async () => {
  let enter;
  const entered = new Promise(resolve => { enter = resolve; });
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const { adapter } = fakeGithub({ response: () => { enter(); return pending; } });
  await adapter.connect({ provider: 'github', repository: 'example/front' });
  const reading = adapter.readFile({ provider: 'github', path: 'docs/notes.md' });
  await entered;
  adapter.disconnect('github');
  finish(json(blob('previous private content')));
  await assert.rejects(reading, { status: 409 });
});
