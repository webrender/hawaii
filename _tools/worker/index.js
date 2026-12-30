// Turns what /edit/ sends into a pull request. This is the only part of the
// site that runs anywhere, and it exists for one reason: opening a pull request
// takes a key, and a key in a web page is a key everyone has.
//
// It adds one file describing the changes, and any new photos, to a branch of
// their own. The map itself is changed by a GitHub Action running
// _tools/apply_changes.rb, which is also where the text is checked.

import { describeChanges } from '../../edit/js/describe.js';

const maxBody = 6_000_000;
const maxChanges = 300;
const maxImages = 6;
const maxImageLength = 900_000;
/** How each kind of image begins, in base64. */
const imageKinds = { '/9j/': 'jpg', iVBORw0KGgo: 'png', UklGR: 'webp' };

/** A refusal in words the person sending can do something about. */
class Refusal extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') ?? '';
    const allowed = env.ALLOWED_ORIGINS.split(',').includes(origin);
    const headers = {
      'Access-Control-Allow-Origin': allowed ? origin : 'null',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Methods': 'POST',
      Vary: 'Origin',
    };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    try {
      if (request.method !== 'POST' || !allowed) throw new Refusal('Not found.', 404);
      return Response.json(await submit(request, env), { headers });
    } catch (err) {
      if (err instanceof Refusal) return Response.json({ error: err.message }, { status: err.status, headers });
      console.error(err);
      const error = 'Something went wrong on our side. Your changes are kept; try again later.';
      return Response.json({ error }, { status: 500, headers });
    }
  },
};

async function submit(request, env) {
  const ip = request.headers.get('CF-Connecting-IP') ?? '';
  if (env.LIMIT && !(await env.LIMIT.limit({ key: ip })).success) {
    throw new Refusal('That is a lot at once. Try again in a minute.', 429);
  }
  const text = await request.text();
  if (text.length > maxBody) throw new Refusal('That is too much to send at once. Try fewer photos.', 413);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Refusal('That could not be read.');
  }
  // A field no person can see, filled in only by scripts.
  if (body?.website) throw new Refusal('That could not be read.');
  await checkHuman(body?.token, ip, env);

  const submission = readSubmission(body);
  return openPullRequest(submission, env);
}

async function checkHuman(token, ip, env) {
  // Only ever set for trying this out on one's own computer.
  if (env.SKIP_TURNSTILE === 'yes') return;
  if (!env.TURNSTILE_SECRET) throw new Error('TURNSTILE_SECRET is not set');
  const rsp = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ secret: env.TURNSTILE_SECRET, response: String(token ?? ''), remoteip: ip }),
  });
  const { success } = await rsp.json();
  if (!success) throw new Refusal('The spam check did not pass. Try it once more.', 403);
}

function readSubmission(body) {
  const { version, map, changes, images = {} } = body ?? {};
  if (version !== 1 || typeof map !== 'string' || !/^[a-z0-9-]{1,40}$/.test(map)) {
    throw new Refusal('That could not be read. Reload the page and try again.');
  }
  if (!Array.isArray(changes) || !changes.length) throw new Refusal('Nothing was changed.');
  if (changes.length > maxChanges) throw new Refusal('That is too many changes to look over at once.');

  const id = `${new Date().toISOString().slice(0, 10)}-${map}-${crypto.randomUUID().slice(0, 8)}`;
  const files = [];
  for (const [index, change] of changes.entries()) {
    const key = change?.set?.image;
    if (!key) continue;
    if (!Object.hasOwn(images, key)) {
      // A photo that is already in the guides, put on another pin.
      continue;
    }
    if (files.length === maxImages) throw new Refusal(`Please send at most ${maxImages} photos at a time.`);
    const data = images[key];
    const kind = typeof data === 'string' && Object.keys(imageKinds).find(start => data.startsWith(start));
    if (!kind || data.length > maxImageLength) throw new Refusal('One of those photos can’t be used.');
    // Named here, never by whoever sent it.
    change.set.image = `${id}-${index + 1}.${imageKinds[kind]}`;
    files.push({ path: `assets/img/${change.set.image}`, data });
  }
  const line = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
  return { id, map, changes, files, name: line(body.name, 60), message: line(body.message, 1000) };
}

async function openPullRequest({ id, map, changes, files, name, message }, env) {
  const github = async (path, body) => {
    const rsp = await fetch(`https://api.github.com/repos/${env.REPO}/${path}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        'User-Agent': 'map-edits',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      body: body && JSON.stringify(body),
    });
    if (!rsp.ok) throw new Error(`GitHub ${path}: ${rsp.status} ${await rsp.text()}`);
    return rsp.json();
  };

  const parent = (await github(`git/ref/heads/${env.BRANCH}`)).object.sha;
  const base = (await github(`git/commits/${parent}`)).tree.sha;
  const blobs = await Promise.all(
    files.map(async ({ path, data }) => ({
      path,
      mode: '100644',
      type: 'blob',
      sha: (await github('git/blobs', { content: data, encoding: 'base64' })).sha,
    })),
  );
  const submission = {
    path: `_submissions/${id}.json`,
    mode: '100644',
    type: 'blob',
    content: `${JSON.stringify({ version: 1, map, changes }, null, 2)}\n`,
  };
  const tree = await github('git/trees', { base_tree: base, tree: [submission, ...blobs] });
  const count = `${changes.length} change${changes.length === 1 ? '' : 's'}`;
  const title = `Map edit (${map}): ${count}`;
  const commit = await github('git/commits', { message: title, tree: tree.sha, parents: [parent] });
  const branch = `map-edits/${id}`;
  await github('git/refs', { ref: `refs/heads/${branch}`, sha: commit.sha });
  const pull = await github('pulls', {
    title,
    head: branch,
    base: env.BRANCH,
    body: pullRequestBody({ map, changes, name, message }),
  });
  return { url: pull.html_url };
}

/**
 * Everything someone typed goes in a code block, where GitHub notifies nobody
 * for an @name, links no issue for a #1 and loads no pictures.
 */
function pullRequestBody({ map, changes, name, message }) {
  const quote = text => `\`\`\`text\n${text.replaceAll('`', 'ˋ')}\n\`\`\``;
  const parts = [
    `Suggested on the [map editor](https://hawaii.webrender.net/edit/?map=${map}) by someone who isn’t signed in to anything, so check the text, links and photos before merging.`,
    quote(describeChanges(changes).map(line => `- ${line}`).join('\n')),
  ];
  if (name) parts.push('**From**', quote(name));
  if (message) parts.push('**Message**', quote(message));
  parts.push('An action turns this into an edit of the map file within a minute or so. If it can’t, it says why below.');
  return parts.join('\n\n');
}
