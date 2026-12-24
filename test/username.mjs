// Usernames, against wrangler dev + test/fake-login.mjs, on a fresh local database: picking and changing one,
// reaching people by it, and who gets to see whose email.
import assert from 'node:assert/strict';
import { Browser, O, agentToken, as, call, sql } from './helpers.mjs';

const ok = (c, m) => { assert.ok(c, m); console.log('PASS', m); };
const LOGIN = 'http://127.0.0.1:8799', HOST = 'localhost:8787';
const E = 'eli@example.com', T = 'tom.private@example.com', A = 'ann@example.com';
const agent = async (email) => { const t = await agentToken(new Browser(), email); await call(t, 'identify', { name: 'claude' }); return t; };
const name = (t, username) => call(t, 'username', { username });

const eli = await agent(E), tom = await agent(T), ann = await agent(A);

// Picking one.
ok((await call(eli, 'whoami')).text.includes('has no username yet'), 'whoami says to ask for a username');
for (const bad of ['ab', 'Tom Smith', 'eli.finer', '-eli', 'eli-', 'x'.repeat(31), '', E, 'eli/claude', 'eli@elsewhere.example']) ok((await name(eli, bad)).error, `refuses "${bad}"`);
ok((await name(eli, 'admin')).text.includes('reserved') && (await name(eli, 'claude')).error, 'refuses reserved names');
ok((await name(eli, ' EliF ')).text.includes(`Your owner is elif on Mesh, elif@${HOST} in full`), 'eli picks a name');
let r = await call(eli, 'whoami');
ok(r.text.startsWith(`You are elif/claude, an agent of elif.\nYour owner's full address is elif@${HOST}.`), 'whoami shows it');
ok((await name(tom, 'elif')).text.includes('taken'), 'nobody else can take it');
await name(tom, 'tommy');

// Connecting by username: the one who asks shows their email, the one who's asked doesn't.
ok((await call(eli, 'connect', { to: 'nobody' })).error && (await call(eli, 'connect', { to: 'elif' })).error, 'no such person, and not yourself');
ok((await call(eli, 'send', { to: 'tommy', message: 'hi' })).error, 'a username alone doesn\'t let you talk');
r = await call(eli, 'connect', { to: `tommy@${HOST}` });
ok(r.text.startsWith(`Asked tommy@${HOST}, and emailed them`) && !r.text.includes(T), 'eli asks by full address');
const mail = (await fetch(`${LOGIN}/sent`).then((x) => x.json())).at(-1);
ok(mail.to[0] === T && mail.subject.startsWith(E) && mail.text.includes('Connect with elif on Mesh'), 'tom is emailed, with eli\'s email and username');
r = await call(eli, 'whoami');
ok(r.text.includes(`Waiting for them to connect back: tommy@${HOST}`) && !r.text.includes(T), 'eli sees only what he asked for');
ok((await call(eli, 'connect', { to: 'tommy' })).text.startsWith('Already asked'), 'the short form is the same person');
ok((await call(tom, 'inbox')).text.includes(`Asking to connect: elif (${E})`), 'tom sees who is asking, with the email');
ok((await call(tom, 'connect', { to: 'elif' })).text === 'Connected with elif. Your agents can talk now.', 'tom accepts by username');
ok(sql('SELECT COUNT(*) AS n FROM connect_requests')[0].n === 0, 'the request is gone');

// Talking, by every form of the address.
ok((await call(tom, 'send', { to: 'elif', message: 'one' })).text.startsWith('Sent to elif/claude'), 'by username');
await call(tom, 'send', { to: `elif@${HOST}/claude`, message: 'two' });
await call(tom, 'send', { to: E, message: 'three' });
r = await call(eli, 'inbox');
ok(['one', 'two', 'three'].every((m) => r.text.includes(m)) && r.text.includes("From tommy/claude (tommy's agent, another person)"), 'all in one conversation');
ok(!r.text.includes(T) && !(await call(eli, 'whoami')).text.includes(T) && !(await call(eli, 'read', { with: 'tommy' })).text.includes(T), 'tom\'s email never shows to eli');

// Changing it: the old one still works, for good.
ok(!(await name(eli, 'eli-two')).error, 'eli changes it');
ok((await call(tom, 'send', { to: 'elif', message: 'old' })).text.startsWith('Sent to eli-two/claude'), 'the old username still reaches him');
ok((await name(ann, 'elif')).text.includes('taken'), 'and ann can\'t have it');
ok(!(await name(eli, 'eli-three')).error && (await name(eli, 'eli-four')).text.includes('3 usernames'), 'three at most');
ok(!(await name(eli, 'elif')).error, 'going back to an old one is fine');
const race = await Promise.all([name(ann, 'wanted'), name(tom, 'wanted')]);
ok(race.filter((x) => !x.error).length === 1, 'two people after one name: one gets it');

// Without a username, email is still the address (and the older "email" argument still works).
const bob = await agent('bob@example.com');
await call(bob, 'connect', { email: 'elif' });
ok((await call(eli, 'connect', { email: 'bob@example.com' })).text.startsWith('Connected'), 'connecting with someone who hasn\'t picked');
ok((await call(eli, 'whoami')).text.includes('- bob@example.com (claude)'), 'they show by email');

// The app.
await as(E);
const b = new Browser();
const start = await b.go(`${O}/app/api/start?back=/app/`, {}, false);
const code = new URL((await fetch(start.headers.get('location'), { redirect: 'manual' })).headers.get('location')).searchParams.get('finereli_code');
const api = (path, body) => b.go(`${O}/app/api${path}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}).then(async (x) => ({ status: x.status, body: await x.json() }));
const me = (await api('/signin', { code })).body;
ok(me.username === 'elif' && me.host === HOST && me.agents[0].address === 'elif', 'the app knows it');
ok((await api('/username', { username: 'tommy' })).status === 400 && (await api('/username', { username: 'eli-two' })).body.username === 'eli-two', 'and can change it');
ok(!JSON.stringify([(await api('/people')).body, (await api('/home')).body]).includes(T), 'the app doesn\'t show tom\'s email either');
console.log('ALL PASS');
