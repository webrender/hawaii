// Sending the draft. It goes to a small function (_tools/worker) that turns it
// into a pull request, because a page cannot hold the key that would let it
// write to the repository itself.

import { describeChanges } from './describe.js';
import { discardDraft, draftChanges, isDraftSaved } from './draft.js';

/** What the function accepts in one go; see _tools/worker/index.js. */
const maxImages = 6;

const $ = id => document.getElementById(id);
const { submitUrl, turnstileKey } = document.body.dataset;
let slug;
let token = '';
let check;
let sending = false;
let sent = false;

export function initSubmit(map, beforeOpen) {
  slug = map;
  $('map-link').href = $('map-link-small').href = `/maps/${slug}`;
  $('send-btn').addEventListener('click', () => {
    beforeOpen();
    open();
  });
  $('send-cancel').addEventListener('click', () => $('send-dialog').close());
  $('send-discard').addEventListener('click', () => {
    if (!confirm('Discard every change you have made to this map?')) return;
    leave();
  });
  $('sent-back').addEventListener('click', leave);
  $('send-dialog').addEventListener('close', () => {
    if (sent) leave();
  });
  $('send-form').addEventListener('submit', ev => {
    ev.preventDefault();
    void send();
  });
  addEventListener('beforeunload', ev => {
    if (!isDraftSaved() && !sent) ev.preventDefault();
  });
}

export function showChangeCount(count) {
  const button = $('send-btn');
  button.disabled = count === 0;
  // A phone's toolbar has room for the number and no more.
  const words = document.createElement('span');
  words.className = 'wide-only';
  words.textContent = count === 1 ? ' change' : ' changes';
  if (count) button.replaceChildren(`Send ${count}`, words);
  else button.textContent = 'Send';
}

/** Back to the published map, with nothing of this draft left. */
function leave() {
  sent = true;
  discardDraft();
  location.reload();
}

function open() {
  const { changes, images } = draftChanges();
  $('send-list').replaceChildren(
    ...describeChanges(changes).map(line => {
      const item = document.createElement('li');
      item.textContent = line;
      return item;
    }),
  );
  let problem = '';
  if (!submitUrl) problem = 'Sending isn’t switched on yet. Your changes are kept in this browser.';
  else if (images.size > maxImages) problem = `Please send at most ${maxImages} new photos at a time.`;
  note(problem);
  $('send-confirm').disabled = !!problem;
  $('send-dialog').showModal();
  if (!problem) void startCheck();
}

/** Cloudflare Turnstile, which tells people from scripts, usually unasked. */
async function startCheck() {
  if (!turnstileKey) return;
  $('send-confirm').disabled = !token;
  if (check !== undefined) return;
  try {
    await loadScript('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit');
    check = window.turnstile.render($('send-check'), {
      sitekey: turnstileKey,
      callback: value => setToken(value),
      'expired-callback': () => setToken(''),
      'error-callback': () => note('The spam check could not load. Try reloading the page; your changes are kept.'),
    });
  } catch {
    note('The spam check could not load. An ad blocker may be stopping it.');
  }
}

function setToken(value) {
  token = value;
  $('send-confirm').disabled = !token || sending;
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.onload = resolve;
    script.onerror = reject;
    document.head.append(script);
  });
}

async function send() {
  if (sending) return;
  sending = true;
  $('send-confirm').disabled = true;
  $('send-confirm').textContent = 'Sending…';
  note('');
  const { changes, images } = draftChanges();
  const result = await post({
    version: 1,
    map: slug,
    changes,
    images: Object.fromEntries([...images].map(([key, url]) => [key, url.slice(url.indexOf(',') + 1)])),
    name: $('send-name').value.trim(),
    message: $('send-message').value.trim(),
    website: $('send-website').value,
    token,
  });
  sending = false;
  $('send-confirm').textContent = 'Send';
  if (result.error) {
    note(result.error);
    // A check answers for one attempt only.
    if (check !== undefined) {
      setToken('');
      window.turnstile.reset(check);
    } else $('send-confirm').disabled = false;
    return;
  }
  sent = true;
  discardDraft();
  $('sent-link').href = result.url;
  $('send-form').hidden = true;
  $('sent').hidden = false;
}

async function post(body) {
  const unreachable = { error: 'That could not be sent. Your changes are kept; try again in a moment.' };
  try {
    const rsp = await fetch(submitUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const answer = await rsp.json();
    if (rsp.ok && /^https:\/\/github\.com\//.test(answer.url)) return answer;
    return answer.error ? { error: answer.error } : unreachable;
  } catch {
    return unreachable;
  }
}

function note(text) {
  $('send-note').textContent = text;
}
