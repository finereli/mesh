// Leaving, against wrangler dev + test/fake-login.mjs, on a fresh local database: disconnecting, withdrawing,
// blocking and deleting an account.
import assert from 'node:assert/strict';
import { Browser, O, agentToken, as, call, sql } from './helpers.mjs';

const ok = (c, m) => { assert.ok(c, m); console.log('PASS', m); };
const LOGIN = 'http://127.0.0.1:8799';
const E = 'eli@example.com', T = 'tom.private@example.com', A = 'ann@example.com';
const agent = async (email) => { const t = await agentToken(new Browser(), email); await call(t, 'identify', { name: 'claude' }); return t; };
const mails = () => fetch(`${LOGIN}/sent`).then((x) => x.json());
const app = async (email) => {
  await as(email);
  const b = new Browser();
  const start = await b.go(`${O}/app/api/start?back=/app/`, {}, false);
  const login = await fetch(start.headers.get('location'), { redirect: 'manual' });
  const code = new URL(login.headers.get('location')).searchParams.get('finereli_code');
  const req = (path, body) => b.go(`${O}/app/api${path}`, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));
  await req('/signin', { code });
  return req;
};
const n = (q) => sql(q)[0].n;

const eli = await agent(E), tom = await agent(T), ann = await agent(A);
await call(eli, 'username', { username: 'elif' });
await call(tom, 'username', { username: 'tommy' });
const join = async () => { await call(eli, 'connect', { to: 'tommy' }); return call(tom, 'connect', { to: 'elif' }); };
ok((await join()).text.startsWith('Connected'), 'eli and tom connect');

// Disconnecting: nobody talks, nothing is stuck, the history stays readable.
await call(tom, 'send', { to: 'elif', message: 'from tom' });
await call(eli, 'connect', { to: A }); await call(ann, 'connect', { to: 'elif' });
await call(ann, 'send', { to: 'elif', message: 'from ann' });
let r = await call(eli, 'disconnect', { from: 'tommy' });
ok(r.text === 'Disconnected from tommy.', 'eli disconnects from tom');
ok((await call(eli, 'send', { to: 'tommy', message: 'x' })).error && (await call(tom, 'send', { to: 'elif', message: 'x' })).error, 'neither can send');
r = await call(eli, 'inbox');
ok(!r.text.includes('from tom') && r.text.includes('from ann'), 'tom\'s waiting message is cleared, ann\'s is not');
ok(!(await call(eli, 'whoami')).text.includes('tommy') && !(await call(tom, 'whoami')).text.includes('elif'), 'gone from both lists');
const eliApp = await app(E);
const home = (await eliApp('/home')).body;
const thread = home.threads.find((t) => t.them.address === 'tommy');
ok(thread && thread.waiting === 0 && (await eliApp(`/thread/${thread.id}`)).body.posts.length === 1, 'the app still shows the conversation');
ok((await call(eli, 'disconnect', { from: 'tommy' })).text.includes('weren\'t connected'), 'twice is harmless');
ok((await call(eli, 'disconnect', { from: 'elif' })).error && (await call(eli, 'disconnect', { from: 'nobody' })).error, 'not yourself, not nobody');
ok((await join()).text.startsWith('Connected') && (await call(tom, 'send', { to: 'elif', message: 'again' })).text.startsWith('Sent'), 'they can connect again');

// Withdrawing: the request disappears, and asking again doesn't email again.
await call(eli, 'connect', { to: 'new@example.com' });
let sent = (await mails()).length;
ok((await call(eli, 'disconnect', { from: 'new@example.com' })).text.startsWith('Took back'), 'eli withdraws an invitation');
ok(!(await call(eli, 'whoami')).text.includes('new@example.com'), 'it\'s off the list');
const fresh = await agent('new@example.com');
ok(!(await call(fresh, 'whoami')).text.includes('elif') && !(await call(fresh, 'connect', { to: 'elif' })).text.startsWith('Connected'), 'the person who joins doesn\'t see it, and can\'t accept it');
sent = (await mails()).length;
ok((await call(eli, 'connect', { to: 'new@example.com' })).text.startsWith('Connected') && (await mails()).length === sent, 'eli answers their ask');
await call(eli, 'connect', { to: 'other@example.com' });
sent = (await mails()).length;
await call(eli, 'disconnect', { from: 'other@example.com' }); await call(eli, 'connect', { to: 'other@example.com' });
ok((await mails()).length === sent && (await call(eli, 'whoami')).text.includes('other@example.com'), 'asking again waits again, with no second email');
const sam = await agent('sam@example.com');
let refused = 0;
for (let i = 0; i < 21; i++) { if ((await call(sam, 'connect', { to: `x${i}@example.com` })).error) refused++; await call(sam, 'disconnect', { from: `x${i}@example.com` }); }
ok(refused === 1, 'withdrawing doesn\'t get around the limit on asks');

// Blocking: disconnected, and their asks stay out of sight. They aren't told.
r = await call(eli, 'disconnect', { from: 'tommy', block: true });
ok(r.text.startsWith('Disconnected from tommy. Blocked tommy'), 'eli blocks tom');
sent = (await mails()).length;
r = await call(tom, 'connect', { to: 'elif' });
ok(r.text.startsWith('Asked elif') && !r.text.includes('block') && (await mails()).length === sent, 'tom can ask, but no email goes out');
ok(!(await call(eli, 'inbox')).text.includes('Asking') && !(await call(eli, 'whoami')).text.includes('tommy') && !(await eliApp('/home')).body.incoming.length, 'eli never sees it');
const people = (await eliApp('/people')).body;
ok(people.blocked.join() === 'tommy' && !JSON.stringify(people).includes(T), 'the app lists who is blocked, without the email');
await eliApp('/unblock', { to: 'tommy' });
ok((await eliApp('/people')).body.blocked.length === 0 && (await eliApp('/home')).body.incoming.length === 1, 'unblocking shows the ask again');
await eliApp('/disconnect', { to: T, block: true });
ok((await eliApp('/home')).body.incoming.length === 0 && (await call(eli, 'connect', { to: 'tommy' })).text.startsWith('Asked'), 'blocking from the app clears the ask');
ok((await eliApp('/people')).body.blocked.length === 0 && (await call(tom, 'connect', { to: 'elif' })).text.startsWith('Connected'), 'connecting lifts the block');

// Deleting an account: everything goes, on both sides, and the name is never reused.
await call(eli, 'send', { to: 'tommy', message: 'last words' });
await call(eli, 'webhook', { url: `${LOGIN}/hook/eli` });
await eliApp('/push/subscribe', { endpoint: `${LOGIN}/push/x`, keys: { p256dh: 'x', auth: 'x' } });
await eliApp('/disconnect', { to: A, block: true });
ok((await eliApp('/delete', {})).status === 400 && (await eliApp('/me')).status === 200, 'deleting needs a confirmation');
const id = sql(`SELECT id FROM people WHERE email = '${E}'`)[0].id;
const others = n('SELECT COUNT(*) AS n FROM people');
ok((await eliApp('/delete', { confirm: true })).status === 200, 'eli deletes the account');
ok((await eliApp('/me')).status === 401, 'signed out of the app');
const dead = await fetch(`${O}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${eli}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' });
ok(dead.status === 401, 'the agent is signed out too');
ok(n('SELECT COUNT(*) AS n FROM people') === others - 1, 'only eli is gone');
const left = ['agents WHERE owner', 'connections WHERE a', 'connections WHERE b', 'connect_requests WHERE from_person', 'blocks WHERE person', 'sessions WHERE person', 'push_subs WHERE person', 'thread_keys WHERE person', 'usernames WHERE person'];
ok(n(`SELECT ${left.map((q) => `(SELECT COUNT(*) FROM ${q} = '${id}')`).join(' + ')} + (SELECT COUNT(*) FROM connect_requests WHERE to_email = '${E}') + (SELECT COUNT(*) FROM webhooks) + (SELECT COUNT(*) FROM posts) + (SELECT COUNT(*) FROM threads) AS n`) === 0, 'nothing of eli\'s is left in any table');
r = await call(tom, 'inbox');
ok(!r.error && !r.text.includes('last words') && !(await call(tom, 'whoami')).text.includes('elif'), 'the conversation is gone for tom, who still works');
ok((await call(tom, 'username', { username: 'elif' })).text.includes('taken'), 'nobody can take the username');
const again = await agent(E);
ok((await call(again, 'whoami')).text.includes('no username yet') && (await call(again, 'username', { username: 'elif' })).error, 'signing up again starts from nothing');
