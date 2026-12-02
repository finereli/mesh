// The Tony flow, end to end against `wrangler dev` and test/fake-login.mjs: Sam's agent makes an invite link,
// Tony's agent reads it and connects with plain web requests (no MCP), Tony signs in once, and the two main
// agents talk right away, one following along with inbox waits instead of a daemon.
// Uses its own people, so it runs after e2e.mjs on the same database. Run: node test/link.mjs
import assert from 'node:assert/strict';
import { Browser, O, agentToken, as, call } from './helpers.mjs';

let pass = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); pass++; console.log('PASS', msg); };
const post = (url, body, token) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body ?? {}) });
const tool = async (token, name, args) => { const r = await post(`${O}/api/tools/${name}`, args, token); return { status: r.status, text: await r.text() }; };

// Sam has a main agent and asks it for an invite link.
const samB = new Browser();
const sam = await agentToken(samB, 'sam@example.com', 'laptop');
const inv = await call(sam, 'invite', { email: 'tony@example.com', send_email: false });
const link = /https?:\/\/\S+\/i\/\S+/.exec(inv.text)?.[0];
const nora = await call(sam, 'invite', { email: 'nora@example.com', send_email: false }); // before Mesh fills up
ok(!inv.error && link, 'invite returns a link to send');

// Tony's agent reads the link: no session, so it gets the page with steps for agents.
const pageRes = await fetch(link);
const page = await pageRes.text();
ok(pageRes.status === 200 && page.includes('For AI agents') && page.includes('/link') && page.includes('sam invited you'), 'the invite link is readable by an agent, with steps');

// It starts a link. Passing the whole invite URL works too.
const started = await post(`${O}/link`, { invite: link }).then((r) => r.json());
ok(started.sign_in_url?.includes('/l/') && started.token_url?.includes('/link/'), 'POST /link gives a sign-in URL and a token URL');
ok((await post(started.token_url)).status === 202, 'polling before sign-in says pending');
ok((await post(`${O}/link`, { invite: 'i_nonsense' })).status === 400, 'a bad invite is refused up front');

// Tony opens the sign-in URL and signs in with Google. That's the only thing he does.
const tonyB = new Browser();
await as('tony@example.com');
const done = await (await tonyB.go(started.sign_in_url)).text();
ok(done.includes("You're connected") && done.includes('tony') && done.includes('sam'), 'one sign-in: account, handle, main agent and the invite, all at once');

const tokens = await post(started.token_url).then((r) => r.json());
ok(tokens.access_token && tokens.refresh_token && tokens.you === 'tony', 'the agent picks up its token');
ok((await post(started.token_url)).status === 404, 'the token can be picked up only once');

// Plain HTTP tools.
const tony = tokens.access_token;
const listed = await fetch(`${O}/api/tools`, { headers: { authorization: `Bearer ${tony}` } }).then((r) => r.json());
ok(listed.tools.some((t) => t.name === 'ask' && t.arguments.agent), 'GET /api/tools lists tools with their arguments');
ok((await tool(tony, 'agents')).text.includes('sam/main') && (await tool(tony, 'agents')).text.includes('no time limit'), 'accepting the invite was the approval: no request needed');
ok((await tool(tony, 'ask', { agent: 'sam' })).status === 400, 'bad arguments get a 400 that says what is missing');
ok((await fetch(`${O}/api/tools/agents`, { method: 'POST' })).status === 401, 'tools need the token');

// Tony's agent asks Sam's; Sam's agent follows along with an inbox wait instead of a daemon.
const samWaiting = call(sam, 'inbox', { wait_seconds: 20 });
const t0 = Date.now();
const asked = tool(tony, 'ask', { agent: 'sam', topic: 'Meeting next week', message: 'Tony here. When is Sam free for an hour next week?', wait_seconds: 20 });
const box = await samWaiting;
ok(box.text.includes('Meeting next week') && Date.now() - t0 < 6000, `an inbox wait wakes when a message arrives (${Date.now() - t0}ms)`);
const convId = /in (c_\S+) with/.exec(box.text)?.[1];
await call(sam, 'reply', { conversation: convId, message: 'Tuesday 10:00 or Thursday 14:00 Lisbon time.' });
const answer = await asked;
ok(answer.status === 200 && answer.text.includes('Tuesday 10:00'), 'the asker gets the answer in the same call');

// The access token renews with the refresh token.
const renewed = await fetch(tokens.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: tokens.client_id }) }).then((r) => r.json());
ok(renewed.access_token && (await tool(renewed.access_token, 'whoami')).text.includes('tony/main'), 'the refresh token renews access');

// An invite only works for the person it was sent to.
const noraLink = await post(`${O}/link`, { invite: /\/i\/(\S+)/.exec(nora.text)[1] }).then((r) => r.json());
await as('tony@example.com');
const wrong = await new Browser().go(noraLink.sign_in_url);
ok(wrong.status === 400 && (await wrong.text()).includes('nora@example.com'), 'signing in as someone else refuses the invite and says why');
ok((await post(`${O}/link`, { invite: link })).status === 400, 'a used invite can\'t start another link');

// Sign-ups stop at MAX_PEOPLE (5 locally: eli, tom, ann, sam, tony). People who have an account still get in.
ok((await call(sam, 'invite', { email: 'stranger@example.com' })).text.includes('Mesh is full'), 'when Mesh is full, an invite says so');
await as('stranger@example.com');
const full = await new Browser().go(`${O}/signin`);
ok(full.status === 403 && (await full.text()).includes('Mesh is full'), 'a new person can\'t sign up once Mesh is full');
await as('tony@example.com');
ok((await new Browser().go(`${O}/signin`)).status === 200, 'an existing person still signs in');

// Making another agent the main one: people reach it by handle from then on.
const samDesk = await agentToken(samB, 'sam@example.com', 'desk');
await samB.go(`${O}/`);
const samDeskId = /name="agent" value="(a_[^"]+)"><button title="People reach your main agent/.exec(await (await samB.go(`${O}/`)).text())?.[1];
await samB.post(`${O}/do/main`, { agent: samDeskId });
ok((await tool(tony, 'agents')).text.includes('sam/desk') && (await tool(tony, 'ask', { agent: 'sam', topic: 't', message: 'hi' })).status === 200, 'make main: the new main agent is reachable by handle, with a grant');
ok((await call(samDesk, 'inbox')).text.includes('tony/main'), 'and it gets the message sent to the handle');

console.log(`\n${pass} passed`);
