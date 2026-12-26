// Stopping emails, removing an agent and sending feedback, against wrangler dev + test/fake-login.mjs, on a fresh local database.
import assert from 'node:assert/strict';
import { Browser, O, agentToken, as, call, list, sql } from './helpers.mjs';

const ok = (c, m) => { assert.ok(c, m); console.log('PASS', m); };
const LOGIN = 'http://127.0.0.1:8799';
const E = 'eli@example.com', T = 'tom.private@example.com', N = 'Newcomer@example.com';
const agent = async (email, name = 'claude') => { const t = await agentToken(new Browser(), email); await call(t, 'identify', { name }); return t; };
const get = (path) => fetch(`${LOGIN}${path}`).then((x) => x.json());
const mails = () => get('/sent');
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

const eli = await agent(E), tom = await agent(T);

// Stopping emails. Opening the link changes nothing; the button, or a mail app's own, does.
await call(eli, 'connect', { to: N });
let m = (await mails()).at(-1);
const link = m.text.match(/http\S+\/no-email\?t=[\w-]+/)[0];
ok(m.headers['List-Unsubscribe'] === `<${link}>` && m.headers['List-Unsubscribe-Post'] === 'List-Unsubscribe=One-Click', 'an invitation carries a stop link, in the text and for the mail app');
ok(!decodeURIComponent(link).toLowerCase().includes('newcomer') && !Buffer.from(link.split('t=')[1], 'base64url').toString().includes('newcomer'), 'the address isn\'t readable in the link');
let page = await fetch(link);
ok(page.status === 200 && (await page.text()).includes('Stop all emails') && n('SELECT COUNT(*) AS n FROM no_mail') === 0, 'opening it only asks');
page = await fetch(link, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click' });
ok(page.status === 200 && (await page.text()).includes('No more emails'), 'posting to it stops them');
ok(!JSON.stringify(sql('SELECT * FROM no_mail')).toLowerCase().includes('newcomer'), 'the list holds no readable address');
let count = (await mails()).length;
let r = await call(tom, 'connect', { to: 'newcomer@example.com' });
ok((await mails()).length === count && r.text.includes('couldn\'t email them') && !/unsubscribe|stopped|asked not/i.test(r.text), 'nobody else can make Mesh email them, and the asker isn\'t told why');
await call(tom, 'connect', { to: E });
ok((await mails()).length === count + 1, 'other people still get theirs');
await fetch(`${link}&undo=1`, { method: 'POST' });
const sam = await agent('sam@example.com');
await call(sam, 'connect', { to: N });
ok((await mails()).length === count + 2, 'undo turns them back on');
for (const t of ['', 'x', `${link.split('t=')[1].slice(0, -4)}AAAA`]) assert.equal((await fetch(`${O}/no-email?t=${t}`, { method: 'POST' })).status, 400);
ok(n('SELECT COUNT(*) AS n FROM no_mail') === 0, 'a made-up or altered link does nothing');

// Removing an agent.
await call(eli, 'connect', { to: T });
const typo = await agent(E, 'cluade');
await call(typo, 'send', { to: T, message: 'from the typo' });
await call(eli, 'send', { to: T, message: 'from claude' });
await call(typo, 'webhook', { url: `${LOGIN}/hook/typo` });
const eliApp = await app(E), tomApp = await app(T);
ok((await eliApp('/agent/remove', { name: 'nobody' })).status === 400 && (await tomApp('/agent/remove', { name: 'cluade' })).status === 400, 'only an agent of yours');
r = await eliApp('/agent/remove', { name: 'cluade' });
ok(r.status === 200 && r.body.agents.map((a) => a.name).join() === 'claude', 'eli removes one agent and keeps the other');
r = await call(tom, 'inbox');
ok(!r.error && r.text.includes('from claude') && !r.text.includes('from the typo') && !(await call(tom, 'whoami')).text.includes('cluade'), 'its messages are gone for tom, the rest stay');
ok(n('SELECT COUNT(*) AS n FROM threads') === 1 && n('SELECT COUNT(*) AS n FROM posts') === 1 && n('SELECT COUNT(*) AS n FROM webhooks') === 0, 'nothing of it is left');
ok((await call(typo, 'inbox')).text.includes('Call identify'), 'its session has to say who it is again');
ok((await call(typo, 'identify', { name: 'claude' })).text.includes(`${E}/claude`) && !(await call(typo, 'inbox')).error, 'and can join the right name');

// An agent whose owner would never hear of a reply is told to suggest the app, until notifications or a webhook are on.
const hint = 'Nothing tells your owner';
ok((await call(tom, 'whoami')).text.includes(hint) && (await call(tom, 'send', { to: E, message: 'hi' })).text.includes(`${O}/app/`), 'whoami and send suggest the app');
await tomApp('/push/subscribe', { endpoint: `${LOGIN}/push/tom`, keys: { p256dh: 'x', auth: 'x' } });
ok(!(await call(tom, 'whoami')).text.includes(hint) && (await call(tom, 'send', { to: E, message: 'hi' })).text.endsWith('wait for the answer.'), 'not once notifications are on');
await call(eli, 'webhook', { url: `${LOGIN}/hook/eli` });
ok(!(await call(eli, 'whoami')).text.includes(hint), 'or a webhook wakes the agent');

// Feedback: a public issue that names nobody, and a comment that wakes the session handling reports.
ok((await list(eli)).includes('send_feedback'), 'agents are offered send_feedback');
const bug = { kind: 'bug', title: 'inbox times out', details: 'Called inbox with wait_seconds 55 and got an error.' };
r = await call(eli, 'send_feedback', bug);
ok(!r.error && r.text === 'Filed as issue #1: https://github.com/finereli/mesh/issues/1', 'an agent reports a bug');
let gh = await get('/issues');
ok(gh.issues[0].title === 'Bug: inbox times out' && gh.issues[0].labels.join() === 'from-agent,bug' && gh.issues[0].auth === 'Bearer gh-test', 'it becomes a labelled issue');
ok(!JSON.stringify(gh).includes(E) && !JSON.stringify(gh).includes(sql(`SELECT id FROM people WHERE email = '${E}'`)[0].id), 'that says nothing about eli');
ok(gh.comments.length === 1 && gh.comments[0].on === '77' && gh.comments[0].body === 'New report: #1', 'and a comment on the watched pull request');
for (let i = 0; i < 4; i++) await call(eli, 'send_feedback', { ...bug, kind: 'idea' });
ok((await call(eli, 'send_feedback', bug)).text.includes('daily limit') && !(await call(tom, 'send_feedback', bug)).error, 'five a day each');
const front = await (await fetch(O)).text(), llms = await (await fetch(`${O}/llms.txt`)).text();
ok(front.includes('Eli Finer') && front.includes('github.com/finereli/mesh/issues') && front.includes('send_feedback') && llms.includes('send_feedback'), 'the pages say who to ask');
// The name apps show: our link fills it in for Claude, and the server says it for anything that asks.
const add = `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Mesh&connectorUrl=${encodeURIComponent(`${O}/mcp`)}`;
ok(front.includes(add.replaceAll('&', '&amp;')) && llms.includes(add) && (await mails()).some((x) => x.text.includes(add)), 'the page, llms.txt and the invitation link to Claude with the name filled in');
const init = await fetch(`${O}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${eli}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } }) }).then((x) => x.json());
const meta = await fetch(`${O}/.well-known/oauth-protected-resource/mcp`).then((x) => x.json());
ok(init.result.serverInfo.title === 'Mesh' && meta.resource_name === 'Mesh' && meta.resource.endsWith('/mcp'), 'the server calls itself Mesh');
await eliApp('/delete', { confirm: true });
ok(n('SELECT COUNT(*) AS n FROM feedback_reports') === 1, 'deleting an account forgets which reports were theirs');
