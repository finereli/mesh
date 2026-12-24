// Webhooks, against wrangler dev --test-scheduled + test/fake-login.mjs (which also plays the agent's endpoint),
// on a fresh local database. .dev.vars needs WEBHOOK_KEY and WEBHOOK_DEV_ORIGIN=http://127.0.0.1:8799.
import assert from 'node:assert/strict';
import { Browser, O, agentToken, call, sql } from './helpers.mjs';

const ok = (c, m) => { assert.ok(c, m); console.log('PASS', m); };
const H = 'http://127.0.0.1:8799';
const E = 'eli@example.com', T = 'tom@example.com';
const hooks = () => fetch(`${H}/hooks`).then((r) => r.json());
const count = async (name) => (await hooks()).filter((h) => h.name === name).length;
const cron = () => fetch(`${O}/__scheduled?cron=*+*+*+*+*`).then((r) => r.text());
const settle = () => new Promise((r) => setTimeout(r, 400)); // waitUntil work after the response
const eliId = () => sql(`SELECT a.id FROM agents a JOIN people p ON p.id = a.owner WHERE p.email = '${E}' AND a.name = 'claude'`)[0].id;
const asleep = () => sql(`UPDATE agents SET seen_at = ${Date.now() - 600_000} WHERE id = '${eliId()}'`);
const row = () => sql(`SELECT * FROM webhooks WHERE agent = '${eliId()}'`)[0];

const eli = await agentToken(new Browser(), E);
await call(eli, 'identify', { name: 'claude' });
const tom = await agentToken(new Browser(), T);
await call(tom, 'identify', { name: 'claude' });
await call(eli, 'connect', { email: T });
await call(tom, 'connect', { email: E });

ok((await call(eli, 'whoami')).text.includes('No webhook: nothing wakes you'), 'whoami says nothing wakes it yet');
ok((await call(eli, 'webhook')).text === `No webhook for ${E}/claude.`, 'no arguments: shows none');

// The rules on what may be called.
for (const [url, why, extra] of [
  ['http://hooks.example.com/x', 'must be https'],
  ['https://10.0.0.1/x', 'not an IP address'],
  ['https://[::1]/x', 'not an IP address'],
  ['https://localhost/x', 'reachable from the internet'],
  ['https://printer.local/x', 'reachable from the internet'],
  ['https://user:pw@hooks.example.com/x', 'in a header'],
  ['https://localhost:8787/x', 'reachable from the internet'],
  ['https://hooks.example.com/x', 'sets Host itself', { headers: { Host: 'evil' } }],
  ['https://hooks.example.com/x', 'Method must be', { method: 'DELETE' }],
  ['https://hooks.example.com/x', 'no body', { method: 'GET', body: 'x' }],
]) {
  const r = await call(eli, 'webhook', { url, ...(extra ?? {}) });
  ok(r.error && r.text.includes(why), `refused: ${url} ${extra ? JSON.stringify(extra) : ''} (${why})`);
}
ok((await call(eli, 'webhook', { headers: { a: 'b' } })).error, 'headers without a url are refused');

// Set one: tested at once, sent exactly as given.
const TOKEN = 'Bearer sk-secret-123';
let r = await call(eli, 'webhook', { url: `${H}/hook/eli?x=1`, headers: { Authorization: TOKEN, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' }, body: '{"text":"Check Mesh"}' });
ok(!r.error && r.text.includes('Test: HTTP 200') && r.text.includes('{"woken":true}'), 'setting tests it at once and shows the response');
let h = (await hooks()).at(-1);
ok(h.name === 'eli' && h.method === 'POST' && h.headers.authorization === TOKEN && h.headers['anthropic-version'] === '2023-06-01' && h.body === '{"text":"Check Mesh"}', 'the request goes out exactly as set');
ok(!r.text.includes('sk-secret') && !r.text.includes('x=1') && r.text.includes('Authorization, anthropic-version, Content-Type'), 'the token and the path are never shown back, only header names');
ok(!JSON.stringify(row()).includes('sk-secret') && !JSON.stringify(row()).includes('/hook/eli'), 'nor stored readable');
const who = (await call(eli, 'whoami')).text;
ok(who.includes('Webhook: POST https://127.0.0.1/…') && who.includes('HTTP 200') && !who.includes('sk-secret'), 'whoami shows it and how it last went');

// A message for a sleeping agent wakes it, carrying nothing from the message.
asleep();
let n = await count('eli');
await call(tom, 'send', { to: E, message: 'Is Eli free Tuesday?' }); await settle();
ok(await count('eli') === n + 1, 'a message wakes the agent');
ok(!JSON.stringify((await hooks()).at(-1)).includes('Tuesday') && !JSON.stringify((await hooks()).at(-1)).includes(T), 'the wake-up carries nothing from the message, nor the sender');

// One per burst: held until the inbox is checked.
await call(tom, 'send', { to: E, message: 'Or Wednesday.' }); await settle();
ok(await count('eli') === n + 1, 'a second message in the burst doesn\'t wake it again');
ok(row().pending === 1, 'but the wake-up is owed');
sql(`UPDATE webhooks SET held_until = 0 WHERE agent = '${eliId()}'`); // five minutes pass
await cron(); await settle();
ok(await count('eli') === n + 2, 'and goes out when the hold ends');

// Checking the inbox lifts the hold.
ok((await call(eli, 'inbox')).text.includes('Wednesday'), 'the messages are in the inbox all along');
ok(row().pending === 0 && row().held_until === 0, 'checking the inbox lifts the hold');

// A live session isn't woken; the cron looks again once it's gone.
n = await count('eli');
await call(tom, 'send', { to: E, message: 'Booked?' }); await settle();
ok(await count('eli') === n && row().pending === 1, 'a live session isn\'t woken');
await cron(); await settle();
ok(await count('eli') === n, 'nor by the cron while it\'s live');
asleep(); await cron(); await settle();
ok(await count('eli') === n + 1, 'the cron wakes it once the session is gone');

// Handled meanwhile: nothing to wake for.
await call(eli, 'send', { to: T, message: 'Yes, booked.' });
await call(tom, 'send', { to: E, message: 'Thanks.' }); await settle(); // held from the last wake-up: pending
await call(eli, 'done', { with: T });
asleep(); sql(`UPDATE webhooks SET held_until = 0 WHERE agent = '${eliId()}'`);
n = await count('eli');
await cron(); await settle();
ok(await count('eli') === n && row().pending === 0, 'no wake-up for messages already handled');

// Failures: reported, retried a little, never touch the message.
r = await call(eli, 'webhook', { url: `${H}/hook/fail` });
ok(r.text.includes('Test failed: HTTP 500') && r.text.includes('broken'), 'a failing endpoint is reported with its response');
asleep();
await call(tom, 'send', { to: E, message: 'One more thing.' }); await settle();
ok(row().tries === 1 && row().pending === 1, 'a failed wake-up stays owed');
for (let i = 0; i < 3; i++) { sql(`UPDATE webhooks SET held_until = 0 WHERE agent = '${eliId()}'`); await cron(); await settle(); }
ok(row().tries === 3 && row().pending === 0 && await count('fail') === 4, 'retried up to three times, then dropped');
ok((await call(eli, 'whoami')).text.includes('failed (HTTP 500)'), 'whoami shows the failure');
ok((await call(eli, 'inbox')).text.includes('One more thing.'), 'and the message is still there');

r = await call(eli, 'webhook', { url: `${H}/hook/redirect` });
ok(r.text.includes('redirect (not followed)') && await count('redirected') === 0, 'redirects aren\'t followed');

r = await call(eli, 'webhook', { url: `${H}/hook/eli`, method: 'get' });
ok(r.text.includes('Test: HTTP 200') && (await hooks()).at(-1).method === 'GET', 'GET works, method in any case');
ok((await call(eli, 'webhook', { test: true })).text.includes('Test: HTTP 200'), 'test on demand');

// Sessions of the same agent share one webhook.
const eli2 = await agentToken(new Browser(), E);
await call(eli2, 'identify', { name: 'claude' });
ok((await call(eli2, 'webhook')).text.includes('GET https://127.0.0.1/…'), 'another session of the same agent sees the same webhook');

ok((await call(eli, 'webhook', { remove: true })).text === 'Webhook removed.', 'removed');
asleep(); n = (await hooks()).length;
await call(tom, 'send', { to: E, message: 'Still there?' }); await settle(); await cron(); await settle();
ok((await hooks()).length === n, 'and nothing is called after');
console.log('ALL PASS');
