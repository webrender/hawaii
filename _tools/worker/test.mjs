// node --test _tools/worker/test.mjs
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import worker from './index.js';

const env = {
  REPO: 'webrender/hawaii',
  BRANCH: 'main',
  ALLOWED_ORIGINS: 'https://hawaii.webrender.net',
  GITHUB_TOKEN: 'test-token',
  TURNSTILE_SECRET: 'test-secret',
};
const jpeg = '/9j/4AAQSkZJRg==';
const add = { op: 'pin-add', key: 'a', region: 'Honolulu', set: { title: 'Hi @someone #1', coords: [21.3, -157.8] } };
let calls;
let human;
let githubFails;

beforeEach(() => {
  calls = [];
  human = true;
  githubFails = false;
  globalThis.fetch = async (url, init = {}) => {
    const body = init.body && JSON.parse(init.body);
    calls.push({ url, body });
    if (url.includes('siteverify')) return Response.json({ success: human });
    if (githubFails) return new Response('secret detail', { status: 401 });
    if (url.endsWith('/pulls')) return Response.json({ html_url: 'https://github.com/webrender/hawaii/pull/9' });
    return Response.json({ sha: 'sha', object: { sha: 'sha' }, tree: { sha: 'sha' } });
  };
});

const send = async (body, { origin = env.ALLOWED_ORIGINS, over = {} } = {}) => {
  const rsp = await worker.fetch(
    new Request('https://worker.test/', {
      method: 'POST',
      headers: { Origin: origin },
      body: JSON.stringify({ version: 1, map: 'oahu', changes: [add], token: 't', ...body }),
    }),
    { ...env, ...over },
  );
  return { status: rsp.status, headers: rsp.headers, ...(await rsp.json()) };
};
const to = end => calls.filter(call => call.url.endsWith(end)).map(call => call.body);

test('a submission becomes a branch and a pull request', async () => {
  const rsp = await send({ name: 'me', message: 'hello ``` @all' });
  assert.equal(rsp.url, 'https://github.com/webrender/hawaii/pull/9');
  const [{ tree }] = to('git/trees');
  assert.equal(tree.length, 1);
  assert.match(tree[0].path, /^_submissions\/[\w-]+\.json$/);
  const [pull] = to('/pulls');
  assert.match(pull.head, /^map-edits\//);
  assert.equal(pull.base, 'main');
  // Nothing typed may sit outside a code block.
  const outside = pull.body.split(/```(?:text)?/).filter((_, i) => i % 2 === 0).join('');
  assert.doesNotMatch(outside, /@|#1|hello/);
  assert.doesNotMatch(to('git/commits').at(-1).message, /someone/);
});

test('photos are renamed and stored beside the others', async () => {
  const changes = [{ ...add, set: { ...add.set, image: 'image-1' } }];
  await send({ changes, images: { 'image-1': jpeg } });
  const [{ tree }] = to('git/trees');
  assert.match(tree[1].path, /^assets\/img\/[\w-]+-1\.jpg$/);
  assert.equal(JSON.parse(tree[0].content).changes[0].set.image, tree[1].path.split('/').pop());
  const svg = await send({ changes, images: { 'image-1': btoa('<svg onload=alert(1)>') } });
  assert.equal(svg.status, 400);
});

test('only the site itself may send', async () => {
  const rsp = await send({}, { origin: 'https://evil.example' });
  assert.equal(rsp.status, 404);
  assert.equal(rsp.headers.get('Access-Control-Allow-Origin'), 'null');
  assert.equal(calls.length, 0);
});

test('nothing reaches GitHub without passing the spam check', async () => {
  human = false;
  assert.equal((await send({})).status, 403);
  assert.equal((await send({}, { over: { TURNSTILE_SECRET: undefined } })).status, 500);
  assert.equal((await send({ website: 'x' })).status, 400);
  assert.equal(calls.filter(call => call.url.includes('api.github.com')).length, 0);
});

test('bad requests are refused, and errors keep their details to themselves', async () => {
  assert.equal((await send({ map: '../x' })).status, 400);
  assert.equal((await send({ changes: [] })).status, 400);
  githubFails = true;
  const rsp = await send({});
  assert.equal(rsp.status, 500);
  assert.doesNotMatch(rsp.error, /secret detail/);
});

test('too many at once from one address are turned away', async () => {
  const LIMIT = { limit: async () => ({ success: false }) };
  assert.equal((await send({}, { over: { LIMIT } })).status, 429);
});
