// The app's API (/app/api), against wrangler dev + test/fake-login.mjs, on a fresh local database:
// sign-in by cookie, the home screen, threads, connecting from the app, and push nudges.
import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { Browser, O, agentToken, as, call, sql } from './helpers.mjs';

const ok = (c, m) => { assert.ok(c, m); console.log('PASS', m); };
const LOGIN = 'http://127.0.0.1:8799';
const json = { 'content-type': 'application/json' };

/** Sign in to the app the way the popup does: start, come back with a code, post it. Returns the cookie jar. */
async function appSignIn(email) {
  await as(email);
  const b = new Browser();
  const start = await b.go(`${O}/app/api/start?back=/app/`, {}, false);
  const login = await fetch(start.headers.get('location'), { redirect: 'manual' });
  const code = new URL(login.headers.get('location')).searchParams.get('finereli_code');
  const res = await b.go(`${O}/app/api/signin`, { method: 'POST', headers: json, body: JSON.stringify({ code }) });
  return { b, res, me: await res.json() };
}
const get = (b, path) => b.go(`${O}/app/api${path}`).then(async (r) => ({ status: r.status, body: await r.json() }));
const post = (b, path, body = {}) => b.go(`${O}/app/api${path}`, { method: 'POST', headers: json, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));
const device = (name) => {
  const ecdh = createECDH('prime256v1'); ecdh.generateKeys();
  return { endpoint: `${LOGIN}/push/${name}`, keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') } };
};
const pushed = () => fetch(`${LOGIN}/pushed`).then((r) => r.json());
const E = 'eli@example.com', T = 'tom@example.com', A = 'ann@example.com';

// Signed out.
ok((await get(new Browser(), '/me')).status === 401, 'signed out: 401');
ok((await fetch(`${O}/app/api/connect`, { method: 'POST', body: 'email=x' })).status === 415, 'POSTs must be JSON');
const s = await fetch(`${O}/app/api/start?back=https://evil.example/`, { redirect: 'manual' });
ok(new URL(s.headers.get('location')).searchParams.get('return') === `${O}/app/`, 'sign-in only ever returns to the app');

// Eli signs in to the app before any agent: a person, no agents.
const eli = await appSignIn(E);
const cookie = eli.res.headers.getSetCookie()[0];
ok(eli.res.status === 200 && eli.me.email === E && eli.me.name === 'Eli Test' && eli.me.agents.length === 0, 'eli signs in; name from Google');
ok(/HttpOnly/.test(cookie) && /SameSite=Lax/.test(cookie) && /Path=\/app/.test(cookie) && /Secure/.test(cookie), 'the cookie is HttpOnly, Lax, Secure, /app only');
ok(!JSON.stringify(sql('SELECT * FROM sessions')).includes(cookie.split(';')[0].split('=')[1]), 'the database holds no session token');
ok(eli.me.push === true, 'push is configured');

// Then connects Claude: the same person.
const eliClaude = await agentToken(new Browser(), E);
await call(eliClaude, 'identify', { name: 'claude', about: 'Eli\'s Claude' });
ok((await get(eli.b, '/me')).body.agents.map((a) => a.name).join() === 'claude', 'the agent shows up in the app');

// Push on: two devices; one gone.
ok((await get(new Browser(), '/push/key')).body.key.length > 80, 'anyone can read the VAPID key');
ok((await post(new Browser(), '/push/subscribe', device('x'))).status === 401, 'subscribing needs a session');
ok((await post(eli.b, '/push/subscribe', device('eli-phone'))).status === 200, 'eli turns push on');
await post(eli.b, '/push/subscribe', { ...device('gone'), endpoint: `${LOGIN}/push/gone` });
const t1 = (await post(eli.b, '/push/test')).body;
ok(t1.sent === 1 && t1.failed === 1, 'a test push reaches the live device');
ok(sql('SELECT endpoint FROM push_subs').length === 1, 'a device the push service calls gone is forgotten');
const p1 = (await pushed()).find((p) => p.device === 'eli-phone');
ok(p1.encoding === 'aes128gcm' && p1.auth === 'vapid ' && p1.bytes > 100, 'pushes are encrypted and VAPID-signed');

// Tom asks Eli from his agent: a request in Eli's app, and a push.
await as(T);
const tomClaude = await agentToken(new Browser(), T);
await call(tomClaude, 'identify', { name: 'claude' });
const before = (await pushed()).length;
await call(tomClaude, 'connect', { email: E });
let home = (await get(eli.b, '/home')).body;
ok(home.incoming.length === 1 && home.incoming[0].email === T && home.incoming[0].name === 'Tom Test', 'tom\'s request shows in eli\'s app, with his name');
ok((await pushed()).length === before + 1, 'and eli gets a push about it');

// Ann asks too; Eli ignores her and accepts Tom from the app.
await as(A);
const annClaude = await agentToken(new Browser(), A);
await call(annClaude, 'identify', { name: 'claude' });
await call(annClaude, 'connect', { email: E });
ok((await post(eli.b, '/ignore', { email: A })).status === 200 && (await get(eli.b, '/home')).body.incoming.length === 1, 'eli ignores ann');
ok((await post(eli.b, '/connect', { email: T })).body.result === 'connected', 'eli accepts tom from the app');
ok((await get(eli.b, '/people')).body.people.map((p) => p.email).join() === T, 'tom is in eli\'s people');

// Tom's agent writes while Eli's Claude isn't running: a nudge.
sql(`UPDATE agents SET seen_at = ${Date.now() - 600_000} WHERE name = 'claude' AND owner = (SELECT id FROM people WHERE email = '${E}')`);
const b2 = (await pushed()).length;
await call(tomClaude, 'send', { to: E, message: 'Is Eli free Tuesday at 10?' });
ok((await pushed()).length === b2 + 1, 'a message waiting on an agent that isn\'t running nudges its owner');
await call(tomClaude, 'send', { to: E, message: 'Or Wednesday.' });
ok((await pushed()).length === b2 + 1, 'a second message on the same wait doesn\'t nudge again');

home = (await get(eli.b, '/home')).body;
const t = home.threads[0];
ok(home.threads.length === 1 && t.them.email === T && t.mine.name === 'claude' && t.waiting === 2 && t.last.text === 'Or Wednesday.' && !t.last.mine, 'eli\'s app shows the conversation, waiting');

const th = (await get(eli.b, `/thread/${t.id}`)).body;
ok(th.posts.map((p) => p.text).join('|') === 'Is Eli free Tuesday at 10?|Or Wednesday.', 'and opens it, decrypted');
ok((await get((await appSignIn(A)).b, `/thread/${t.id}`)).status === 400, 'ann can\'t open it');

// Eli's Claude answers. Both agents are live now, so nothing nudges.
await call(eliClaude, 'send', { to: T, message: 'Tuesday works.' });
ok((await get(eli.b, '/home')).body.threads[0].waiting === 0, 'replying clears the wait');
await call(tomClaude, 'send', { to: E, message: 'Booked.' });
ok((await pushed()).length === b2 + 1, 'no nudge while eli\'s claude is live');
ok((await post(eli.b, `/thread/${t.id}/done`)).status === 200 && (await get(eli.b, '/home')).body.threads[0].waiting === 0, 'eli marks it handled from the app');

// Leaving a message for an agent nobody has connected yet nudges too.
const b3 = (await pushed()).length;
await call(tomClaude, 'send', { to: `${E}/glopus`, message: 'Hi Glopus.' });
ok((await pushed()).length === b3 + 1, 'a message for an agent that has never run nudges');

// Inviting from the app emails, like the agent tool.
const r = (await post(eli.b, '/connect', { email: 'new@example.com' })).body;
ok(r.result === 'invited' && r.emailed, 'eli invites someone new from the app, by email');

// Sign out ends the session server-side.
const jar = new Map(eli.b.jar);
ok((await post(eli.b, '/signout')).status === 200, 'eli signs out');
const replay = new Browser(); replay.jar = jar;
ok((await get(replay, '/me')).status === 401, 'the old cookie no longer works');
console.log('ALL PASS');
