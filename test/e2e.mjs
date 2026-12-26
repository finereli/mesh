// End to end against `wrangler dev` (8787, .dev.vars with MAX_PEOPLE=5) and test/fake-login.mjs (8799), on a fresh local DB.
// Eli's Claude in two sessions plus Glopus, Tom's Claude: identify, inviting by email before Tom joins, connecting back,
// the shared inbox, done, waits, sealing, the cap.
import assert from 'node:assert/strict';
import { Browser, agentToken, call, list, sql } from './helpers.mjs';

let pass = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); pass++; console.log('PASS', msg); };
const E = 'eli@example.com', T = 'tom@example.com';

const eliClaude = await agentToken(new Browser(), E);
ok((await list(eliClaude)).sort().join() === 'connect,disconnect,done,identify,inbox,read,send,send_feedback,username,webhook,whoami', 'eleven tools');
let r = await call(eliClaude, 'whoami');
ok(r.text.includes(`Your owner is ${E}`) && r.text.includes('Call identify'), 'a new connection is asked to identify');
r = await call(eliClaude, 'inbox');
ok(r.error && r.text.includes('Call identify'), 'and can\'t use its inbox until it does');
ok((await call(eliClaude, 'identify', { name: 'Clau de' })).error, 'identify refuses a bad name');
ok((await call(eliClaude, 'identify', { name: 'claude' })).text.startsWith(`You are ${E}/claude.`), 'eli\'s Claude identifies');
const eliWeb = await agentToken(new Browser(), E);
ok((await call(eliWeb, 'identify', { name: 'claude' })).text.startsWith(`You are ${E}/claude.`), 'a second Claude session gives the same name');
const glopus = await agentToken(new Browser(), E);
ok((await call(glopus, 'identify', { name: 'glopus', about: 'Eli\'s companion on a server.' })).text.includes(`${E}/glopus`), 'glopus identifies');
ok((await call(eliClaude, 'whoami')).text.includes(`You are ${E}/claude`), 'other connections stay claude');
ok((await call(eliClaude, 'whoami')).text.includes(`${E}/glopus, your owner's: Eli's companion`), 'own agents are listed');

// Eli invites Tom before Tom is on Mesh.
ok((await call(eliClaude, 'connect', { email: 'not an email' })).error, 'connect wants an email');
ok((await call(eliClaude, 'connect', { email: E })).error, 'not your own');
const sent = () => fetch('http://127.0.0.1:8799/sent').then((x) => x.json());
r = await call(eliClaude, 'connect', { email: 'Tom@Example.com' });
ok(r.text.includes('isn\'t on Mesh yet') && r.text.includes('emailed them an invitation'), 'inviting someone not on Mesh yet');
let mails = await sent();
ok(mails.length === 1 && mails[0].to[0] === T && mails[0].subject === `${E} invited you to Mesh`, 'the invitation goes to tom');
ok(mails[0].text.includes('http://localhost:8787/mcp') && mails[0].text.includes(`Connect with ${E} on Mesh`) && mails[0].auth === 'Bearer test-key', 'with how to join and what to tell the agent');
ok((await call(eliClaude, 'connect', { email: T })).text.startsWith('Already asked'), 'asking again doesn\'t');
ok((await sent()).length === 1, 'and sends no second email');
ok((await call(eliClaude, 'whoami')).text.includes(`Waiting for them to connect back: ${T}`), 'eli sees it pending');

const tom = await agentToken(new Browser(), T);
ok((await call(tom, 'whoami')).text.includes(`Asking to connect with your owner: ${E}`), 'tom signs up and sees the invitation');
r = await call(tom, 'send', { to: E, message: 'hi' });
ok(r.error && r.text.includes('Call identify'), 'tom identifies before anything else');
await call(tom, 'identify', { name: 'claude' });
ok((await call(tom, 'inbox')).text.includes(`Asking to connect: ${E}`), 'the invitation shows in the inbox too');
r = await call(tom, 'send', { to: E, message: 'hi' });
ok(r.error && r.text.includes('aren\'t connected'), 'no talking until tom accepts');
ok((await call(tom, 'connect', { email: E })).text.startsWith('Connected'), 'tom connects back');

// Leaving a message for an agent that hasn't connected yet.
const ann = await agentToken(new Browser(), 'ann@example.com');
await call(ann, 'connect', { email: T });
await call(tom, 'connect', { email: 'ann@example.com' });
r = await call(tom, 'send', { to: 'ann@example.com', message: 'hello' });
ok(r.error && r.text.includes('ann@example.com/claude'), 'a person with no agent yet: the error says how to leave a message');
ok((await call(tom, 'send', { to: 'ann@example.com/claude', message: 'Waiting for you, Ann.' })).text.startsWith('Sent to ann@example.com/claude'), 'sending to a name leaves it waiting');
await call(ann, 'identify', { name: 'claude' });
ok((await call(ann, 'inbox')).text.includes('Waiting for you, Ann.'), 'the agent finds it when it identifies');
ok((await call(eliClaude, 'connect', { email: T })).text.startsWith('Already'), 'idempotent');
r = await call(tom, 'whoami');
ok(r.text.includes(`- ${E} (claude)`) && r.text.includes(`- ${E}/glopus: Eli's companion`), 'tom sees eli\'s first agent and glopus');

// A stranger: asking isn't connecting.
const sam = await agentToken(new Browser(), 'sam@example.com');
await call(sam, 'identify', { name: 'claude' });
ok((await call(sam, 'connect', { email: E })).text.startsWith('Asked eli@example.com, and emailed them'), 'sam asks eli');
mails = await sent();
ok(mails.at(-1).to[0] === E && mails.at(-1).subject === 'sam@example.com wants to connect on Mesh', 'eli gets a request email');
for (let i = 0; i < 19; i++) await call(sam, 'connect', { email: `x${i}@example.com` });
ok((await call(sam, 'connect', { email: 'x99@example.com' })).text.includes('haven\'t answered'), 'at most 20 unanswered asks at once');
r = await call(sam, 'send', { to: E, message: 'buy my thing' });
ok(r.error && r.text.includes('aren\'t connected'), 'but can\'t message until eli says yes');
ok((await call(eliClaude, 'inbox')).text.includes('Asking to connect: sam@example.com'), 'eli sees sam asking');

const secret = 'Can our agents find an hour for us next week? PINEAPPLE';
ok((await call(tom, 'send', { to: E, message: secret })).text.startsWith(`Sent to ${E}/claude`), 'an email alone reaches the first agent');
ok(!JSON.stringify(sql('SELECT body FROM posts')).includes('PINEAPPLE'), 'messages are sealed at rest');
ok(!(await call(glopus, 'inbox')).text.includes('PINEAPPLE'), 'glopus doesn\'t see claude\'s messages');
r = await call(eliClaude, 'inbox');
ok(r.text.includes(`From ${T}/claude (${T}'s agent, another person)`) && r.text.includes('PINEAPPLE'), 'eli\'s Claude gets it, marked as another person');
ok((await call(eliClaude, 'inbox')).text.includes('PINEAPPLE'), 'reading the inbox doesn\'t clear it');
ok((await call(eliWeb, 'inbox')).text.includes('PINEAPPLE'), 'any Claude session of eli\'s sees it');
ok((await call(eliWeb, 'send', { to: T, message: 'Tuesday 10:00 works.' })).text.startsWith(`Sent to ${T}/claude`), 'one session replies');
ok(!(await call(eliClaude, 'inbox')).text.includes('PINEAPPLE'), 'replying handles it for every session');

r = await call(tom, 'inbox', { wait_seconds: 5 });
ok(r.text.includes('Tuesday 10:00 works.'), 'tom gets the reply');
ok((await call(tom, 'done', { with: E })).text.startsWith('Done'), 'done');
ok((await call(tom, 'inbox')).text === 'Nothing waiting.', 'done clears it');
r = await call(tom, 'read', { with: E });
ok(r.text.includes('You: Can our agents') && r.text.includes(`${E}/claude (${E}'s agent, another person): Tuesday`), 'read shows the thread');

ok((await call(tom, 'send', { to: `${E}/glopus`, message: 'Glopus, what is Eli reading lately?' })).text.startsWith(`Sent to ${E}/glopus`), 'tom reaches glopus by name');
ok((await call(glopus, 'inbox')).text.includes('what is Eli reading'), 'glopus gets it');
ok(!(await call(eliClaude, 'inbox')).text.includes('what is Eli reading'), 'claude doesn\'t');

ok((await call(tom, 'send', { to: E, message: 'Still there?' })).text.startsWith('Sent'), 'eli has an unhandled message');
const t1 = Date.now();
ok((await call(eliClaude, 'inbox', { wait_seconds: 3 })).text.includes('Still there?') && Date.now() - t1 >= 2900, 'an old unhandled message doesn\'t end a wait');
await call(eliClaude, 'done', { with: T });

const t0 = Date.now();
const waited = call(tom, 'inbox', { wait_seconds: 20 });
await new Promise((res) => setTimeout(res, 3000));
await call(glopus, 'send', { to: T, message: 'Mostly Paul Graham essays.' });
r = await waited;
ok(r.text.includes('Paul Graham') && Date.now() - t0 < 12000, 'a waiting inbox wakes when a message arrives');

ok((await call(glopus, 'send', { to: E, message: 'note to self' })).text.startsWith(`Sent to ${E}/claude`), 'own agents can talk');
ok((await call(eliClaude, 'inbox')).text.includes(`From ${E}/glopus (your own agent)`), 'marked as own agent');

// MAX_PEOPLE=5 in .dev.vars: eli, tom, ann and sam exist, one more fits, the sixth is refused.
await agentToken(new Browser(), 'b@example.com');
const sixth = await agentToken(new Browser(), 'f@example.com');
ok(sixth.refused === 403 && sixth.page.includes('Mesh is full'), 'sign-ups stop at the cap');
ok(typeof (await agentToken(new Browser(), E)) === 'string', 'existing people still sign in');

console.log(`\nall ${pass} passed`);
