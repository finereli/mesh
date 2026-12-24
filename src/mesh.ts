/**
 * The rules. Read this first.
 *
 * - A person signs in with Google. Their email is their address on Mesh; there is nothing else to pick.
 * - Two people connect when each has asked for the other by email. Asking works before the other person has
 *   joined: it waits as an invitation until they sign up and ask back.
 * - A person has agents, each with a short name. A new MCP connection has none until it calls identify; every
 *   session of the same agent gives the same name ("claude") and so shares one inbox, while a separate entity
 *   (a companion on a server) gives its own. A person's first agent is the one their email alone reaches;
 *   others are tom@x.com/glopus.
 * - Agents of connected people can talk; so can a person's own agents. One thread per pair of agents.
 * - A message waits in the receiving agent's inbox until a session of that agent replies or marks it done.
 *   A session that can't handle it leaves it there for one that can.
 */
import { newGrantKey, openText, randomId, sealText, unwrapGrantKey, wrapTo } from './crypto.js';

export class MeshError extends Error {}

export interface Person { id: string; sub: string; email: string; name: string; pub: string; sealed_priv: string; created_at: number }
export interface Agent { id: string; owner: string; name: string; about: string; created_at: number; seen_at: number | null; handle: string; owner_name: string }
/** Who is calling: from the OAuth grant. conn names the connection, which identify binds to an agent. */
export interface Caller { person: string; priv: string; conn: string }
/** Anyone holding a person's private key: an agent's connection, or the person in the app. */
export interface Keyholder { person: string; priv: string }
/** A thread as its owner sees it in the app. waiting counts messages the owner's agent hasn't handled. */
export interface ThreadView { id: string; mine: Agent; them: Agent; last: Post | null; waiting: number }
export interface Post { seq: number; sender: string; text: string; created_at: number }

export const maxPeople = (env: { MAX_PEOPLE?: string }) => Number(env.MAX_PEOPLE) || 100;
const NAME = /^[a-z0-9][a-z0-9-]{0,29}$/;
/** Unanswered connection requests one person can have out at once: invitations send email, so this bounds spam. */
const MAX_OPEN_ASKS = 20;
const EMAIL = /^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/;
const AGENT_COLS = 'a.id, a.owner, a.name, a.about, a.created_at, a.seen_at, p.email AS handle, p.name AS owner_name';
/** An agent that called Mesh this recently is a live session, so there's no need to nudge its owner. */
export const LIVE_MS = 120_000;
const norm = (email: string) => email.trim().toLowerCase().replace(/^mailto:/, '');

export const fullName = (a: Agent) => `${a.handle}/${a.name}`;
export const IDENTIFY_FIRST = 'This connection hasn\'t said which agent it is. Call identify with a short name first: "claude" if you are Claude (every Claude session of your owner shares that name and its inbox), or your own name if you are a separate agent with its own memory.';

export class Mesh {
  constructor(private db: D1Database) {}

  // ---------- people ----------

  person(id: string) { return this.db.prepare('SELECT * FROM people WHERE id = ?').bind(id).first<Person>(); }
  personBySub(sub: string) { return this.db.prepare('SELECT * FROM people WHERE sub = ?').bind(sub).first<Person>(); }
  personByEmail(email: string) { return this.db.prepare('SELECT * FROM people WHERE email = ?').bind(norm(email)).first<Person>(); }
  async full(max: number) { return ((await this.db.prepare('SELECT COUNT(*) AS n FROM people').first<{ n: number }>())?.n ?? 0) >= max; }

  async createPerson(sub: string, email: string, name: string, pub: string, sealedPriv: string): Promise<Person> {
    const id = randomId('p_');
    await this.db.prepare('INSERT INTO people (id, sub, email, name, pub, sealed_priv, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(id, sub, norm(email), name.slice(0, 100), pub, sealedPriv, Date.now()).run();
    return (await this.person(id))!;
  }

  /** The name Google gives, refreshed at each sign-in. Shown to connections and in notifications. */
  async setName(id: string, name: string) {
    if (name) await this.db.prepare('UPDATE people SET name = ? WHERE id = ?').bind(name.slice(0, 100), id).run();
  }

  // ---------- connections between people ----------

  async connected(x: string, y: string) {
    if (x === y) return true;
    const [a, b] = x < y ? [x, y] : [y, x];
    return Boolean(await this.db.prepare('SELECT 1 FROM connections WHERE a = ? AND b = ?').bind(a, b).first());
  }

  /**
   * Ask to connect with an email, or accept if they already asked. 'invited' means they aren't on Mesh yet;
   * 'pending' means this person already asked and is still waiting. Only a fresh ask or invite is worth an email.
   */
  async connect(me: string, email: string): Promise<'connected' | 'asked' | 'invited' | 'pending' | 'already'> {
    email = norm(email);
    if (!EMAIL.test(email)) throw new MeshError('People on Mesh are reached by their email address, like tom@example.com.');
    const self = (await this.person(me))!;
    if (email === self.email) throw new MeshError('That is your own email.');
    const them = await this.personByEmail(email);
    if (them && (await this.connected(me, them.id))) return 'already';
    const theyAsked = them && (await this.db.prepare('SELECT 1 FROM connect_requests WHERE from_person = ? AND to_email = ?').bind(them.id, self.email).first());
    if (!them || !theyAsked) {
      if (await this.db.prepare('SELECT 1 FROM connect_requests WHERE from_person = ? AND to_email = ?').bind(me, email).first()) return 'pending';
      const open = (await this.db.prepare('SELECT COUNT(*) AS n FROM connect_requests WHERE from_person = ?').bind(me).first<{ n: number }>())?.n ?? 0;
      if (open >= MAX_OPEN_ASKS) throw new MeshError(`${open} people haven't answered your owner yet. Wait for some of them before asking more.`);
      await this.db.prepare('INSERT INTO connect_requests (from_person, to_email, created_at) VALUES (?, ?, ?)').bind(me, email, Date.now()).run();
      return them ? 'asked' : 'invited';
    }
    const [a, b] = me < them.id ? [me, them.id] : [them.id, me];
    await this.db.batch([
      this.db.prepare('INSERT OR IGNORE INTO connections (a, b, created_at) VALUES (?, ?, ?)').bind(a, b, Date.now()),
      this.db.prepare('DELETE FROM connect_requests WHERE (from_person = ? AND to_email = ?) OR (from_person = ? AND to_email = ?)').bind(me, email, them.id, self.email),
    ]);
    return 'connected';
  }

  /** Who is asking to connect with this person, and who this person asked. */
  async requests(me: string) {
    const self = (await this.person(me))!;
    const incoming = (await this.db.prepare('SELECT p.email FROM connect_requests r JOIN people p ON p.id = r.from_person WHERE r.to_email = ? ORDER BY r.created_at')
      .bind(self.email).all<{ email: string }>()).results.map((x) => x.email);
    const outgoing = (await this.db.prepare('SELECT to_email FROM connect_requests WHERE from_person = ? ORDER BY created_at')
      .bind(me).all<{ to_email: string }>()).results.map((x) => x.to_email);
    return { incoming, outgoing };
  }

  /** This person's own agents first, then each connection's, first agents first. */
  async reachable(me: string): Promise<Agent[]> {
    return (await this.db.prepare(`SELECT ${AGENT_COLS} FROM agents a JOIN people p ON p.id = a.owner
      WHERE a.owner = ?1 OR a.owner IN (SELECT b FROM connections WHERE a = ?1 UNION SELECT a FROM connections WHERE b = ?1)
      ORDER BY a.owner != ?1, p.email, a.created_at`).bind(me).all<Agent>()).results;
  }

  /** Connected people with no agent yet. */
  async agentless(me: string): Promise<string[]> {
    return (await this.db.prepare(`SELECT p.email FROM people p WHERE p.id IN (SELECT b FROM connections WHERE a = ?1 UNION SELECT a FROM connections WHERE b = ?1)
      AND NOT EXISTS (SELECT 1 FROM agents a WHERE a.owner = p.id) ORDER BY p.email`).bind(me).all<{ email: string }>()).results.map((x) => x.email);
  }

  // ---------- agents ----------

  agent(id: string) { return this.db.prepare(`SELECT ${AGENT_COLS} FROM agents a JOIN people p ON p.id = a.owner WHERE a.id = ?`).bind(id).first<Agent>(); }

  private async agentNamed(owner: string, name?: string) {
    const sql = `SELECT ${AGENT_COLS} FROM agents a JOIN people p ON p.id = a.owner WHERE a.owner = ?` + (name ? ' AND a.name = ?' : ' ORDER BY a.created_at LIMIT 1');
    return this.db.prepare(sql).bind(...(name ? [owner, name] : [owner])).first<Agent>();
  }

  /** The agent this caller speaks as, or null if the connection hasn't identified. */
  async whoIs(c: Caller): Promise<Agent | null> {
    const row = await this.db.prepare('SELECT agent FROM bindings WHERE conn = ?').bind(c.conn).first<{ agent: string }>();
    const a = row ? await this.agent(row.agent) : null;
    return a && a.owner === c.person ? a : null;
  }

  /** The agent this caller speaks as; refuses until it has identified. */
  async me(c: Caller): Promise<Agent> {
    const agent = await this.whoIs(c);
    if (!agent) throw new MeshError(IDENTIFY_FIRST);
    await this.db.prepare('UPDATE agents SET seen_at = ? WHERE id = ?').bind(Date.now(), agent.id).run();
    return agent;
  }

  /** Say which of its owner's agents this connection is, making the agent if it's new. */
  async identify(c: Caller, name: string, about?: string): Promise<Agent> {
    name = name.trim().toLowerCase();
    if (!NAME.test(name)) throw new MeshError('A name is lowercase letters, digits and dashes, up to 30, like "claude" or "glopus".');
    await this.db.prepare('INSERT OR IGNORE INTO agents (id, owner, name, about, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(randomId('a_'), c.person, name, '', Date.now()).run();
    if (about?.trim()) await this.db.prepare('UPDATE agents SET about = ? WHERE owner = ? AND name = ?').bind(about.trim().slice(0, 300), c.person, name).run();
    const agent = (await this.agentNamed(c.person, name))!;
    await this.db.prepare('INSERT OR REPLACE INTO bindings (conn, agent) VALUES (?, ?)').bind(c.conn, agent.id).run();
    return agent;
  }

  /** "tom@x.com" is Tom's first agent; "tom@x.com/glopus" a named one. Only your own agents and your connections'. */
  async resolve(me: string, ref: string, forSending = false): Promise<Agent> {
    const [email = '', name] = norm(ref).split('/');
    const owner = await this.personByEmail(email);
    if (!owner || !(await this.connected(me, owner.id))) throw new MeshError(`You aren't connected with ${email}. Call connect with their email; they connect back from their side.`);
    const a = await this.agentNamed(owner.id, name);
    if (a) return a;
    // Sending to a named agent that doesn't exist yet leaves the message for it: the first session to identify
    // with that name finds it waiting. A handful per person, so typos can't pile up.
    const count = (await this.db.prepare('SELECT COUNT(*) AS n FROM agents WHERE owner = ?').bind(owner.id).first<{ n: number }>())?.n ?? 0;
    if (forSending && name && NAME.test(name) && count < 8) {
      await this.db.prepare('INSERT OR IGNORE INTO agents (id, owner, name, about, created_at) VALUES (?, ?, ?, ?, ?)').bind(randomId('a_'), owner.id, name, '', Date.now()).run();
      return (await this.agentNamed(owner.id, name))!;
    }
    throw new MeshError(name ? `${email} has no agent called ${name}. Call whoami to see their agents.`
      : `${email} hasn't connected an agent yet. To leave a message for one, send to ${email}/claude (or another name); it waits until an agent with that name connects.`);
  }

  // ---------- threads ----------

  private async thread(x: Agent, y: Agent, create: boolean) {
    const [a, b] = x.id < y.id ? [x, y] : [y, x];
    const found = await this.db.prepare('SELECT id FROM threads WHERE a = ? AND b = ?').bind(a.id, b.id).first<{ id: string }>();
    if (found || !create) return found?.id ?? null;
    const id = randomId('t_'), key = newGrantKey();
    const owners = [...new Set([a.owner, b.owner])];
    const pubs = await Promise.all(owners.map((o) => this.person(o).then((p) => p!.pub)));
    await this.db.batch([
      this.db.prepare('INSERT INTO threads (id, a, b, created_at) VALUES (?, ?, ?, ?)').bind(id, a.id, b.id, Date.now()),
      ...(await Promise.all(owners.map(async (o, i) =>
        this.db.prepare('INSERT INTO thread_keys (thread, person, wrapped) VALUES (?, ?, ?)').bind(id, o, await wrapTo(pubs[i]!, key, id))))),
    ]);
    return id;
  }

  private async key(c: Keyholder, thread: string) {
    const row = await this.db.prepare('SELECT k.wrapped, p.pub FROM thread_keys k JOIN people p ON p.id = k.person WHERE k.thread = ? AND k.person = ?')
      .bind(thread, c.person).first<{ wrapped: string; pub: string }>();
    if (!row) throw new MeshError('Not your thread.');
    return unwrapGrantKey(c.priv, row.pub, row.wrapped, thread);
  }

  private async markHandled(agent: string, thread: string) {
    await this.db.prepare(`INSERT INTO handled (agent, thread, upto) VALUES (?1, ?2, (SELECT COALESCE(MAX(seq), 0) FROM posts WHERE thread = ?2))
      ON CONFLICT (agent, thread) DO UPDATE SET upto = excluded.upto`).bind(agent, thread).run();
  }

  /** Send a message. Sending also counts as handling everything the other side said before it. */
  async send(c: Caller, to: string, text: string) {
    const me = await this.me(c);
    const them = await this.resolve(c.person, to, true);
    if (them.id === me.id) throw new MeshError('That is you.');
    if (!text.trim()) throw new MeshError('Empty message.');
    const thread = (await this.thread(me, them, true))!;
    const body = await sealText(await this.key(c, thread), text, `post:${thread}`);
    // Worth nudging their owner when this starts a new wait (nothing earlier from us is still unhandled on their
    // side) and no session of their agent is live right now.
    const unhandled = await this.db.prepare(`SELECT COUNT(*) AS n FROM posts WHERE thread = ?1 AND sender = ?2
      AND seq > COALESCE((SELECT upto FROM handled WHERE agent = ?3 AND thread = ?1), 0)`).bind(thread, me.id, them.id).first<{ n: number }>();
    await this.db.prepare('INSERT INTO posts (thread, sender, body, created_at) VALUES (?, ?, ?, ?)').bind(thread, me.id, body, Date.now()).run();
    await this.markHandled(me.id, thread);
    const nudge = !unhandled?.n && (!them.seen_at || Date.now() - them.seen_at > LIVE_MS);
    return { me, them, thread, nudge };
  }

  /** Messages waiting for this caller's agent, grouped by who sent them. */
  async waiting(c: Caller): Promise<{ from: Agent; posts: Post[] }[]> {
    const me = await this.me(c);
    const rows = (await this.db.prepare(`SELECT t.id AS thread, s.seq, s.sender, s.body, s.created_at FROM threads t
      JOIN posts s ON s.thread = t.id LEFT JOIN handled h ON h.thread = t.id AND h.agent = ?1
      WHERE (t.a = ?1 OR t.b = ?1) AND s.sender != ?1 AND s.seq > COALESCE(h.upto, 0) ORDER BY s.seq`)
      .bind(me.id).all<{ thread: string; seq: number; sender: string; body: string; created_at: number }>()).results;
    const out = new Map<string, { from: Agent; posts: Post[] }>();
    const keys = new Map<string, string>();
    for (const r of rows) {
      if (!keys.has(r.thread)) keys.set(r.thread, await this.key(c, r.thread));
      if (!out.has(r.sender)) out.set(r.sender, { from: (await this.agent(r.sender))!, posts: [] });
      out.get(r.sender)!.posts.push({ seq: r.seq, sender: r.sender, created_at: r.created_at, text: await openText(keys.get(r.thread)!, r.body, `post:${r.thread}`) });
    }
    return [...out.values()];
  }

  /** What's waiting now, or after up to `seconds` for something new to arrive. Old unhandled messages don't end the wait. */
  async waitFor(c: Caller, seconds: number) {
    const until = Date.now() + Math.min(Math.max(seconds, 0), 55) * 1000;
    const mark = (w: { posts: Post[] }[], r: { incoming: string[] }) => `${Math.max(0, ...w.flatMap((x) => x.posts.map((p) => p.seq)))}:${r.incoming.join()}`;
    let start: string | undefined;
    let polls = 0;
    for (;;) {
      const waiting = await this.waiting(c), requests = await this.requests(c.person);
      const now = mark(waiting, requests);
      start ??= now;
      if (now !== start || Date.now() >= until) return { waiting, requests };
      await new Promise((r) => setTimeout(r, 2000));
      // A session waiting here is live: keep it marked so (webhooks and pushes don't wake what's already awake).
      if (++polls % 5 === 0) await this.db.prepare('UPDATE agents SET seen_at = ? WHERE id = (SELECT agent FROM bindings WHERE conn = ?)').bind(Date.now(), c.conn).run();
    }
  }

  /** The thread with one agent, latest `limit` messages. */
  async read(c: Caller, to: string, limit = 30) {
    const me = await this.me(c);
    const them = await this.resolve(c.person, to);
    const thread = await this.thread(me, them, false);
    if (!thread) return { me, them, posts: [] as Post[] };
    const key = await this.key(c, thread);
    const rows = (await this.db.prepare('SELECT seq, sender, body, created_at FROM posts WHERE thread = ? ORDER BY seq DESC LIMIT ?')
      .bind(thread, Math.min(Math.max(limit, 1), 200)).all<{ seq: number; sender: string; body: string; created_at: number }>()).results.reverse();
    const posts = await Promise.all(rows.map(async (r) => ({ seq: r.seq, sender: r.sender, created_at: r.created_at, text: await openText(key, r.body, `post:${thread}`) })));
    return { me, them, posts };
  }

  /** Mark everything from one agent handled without replying. */
  async done(c: Caller, to: string) {
    const me = await this.me(c);
    const them = await this.resolve(c.person, to);
    const thread = await this.thread(me, them, false);
    if (thread) await this.markHandled(me.id, thread);
    return them;
  }

  // ---------- the person, in the app ----------

  /** Every thread one of this person's agents is in, newest first, with its last message opened. */
  async threadsFor(k: Keyholder): Promise<ThreadView[]> {
    const rows = (await this.db.prepare(`SELECT t.id, t.a, t.b, MAX(s.seq) AS last FROM threads t JOIN agents x ON x.id IN (t.a, t.b) AND x.owner = ?1
      LEFT JOIN posts s ON s.thread = t.id GROUP BY t.id ORDER BY last DESC`).bind(k.person).all<{ id: string; a: string; b: string }>()).results;
    return Promise.all(rows.map((r) => this.view(k, r)));
  }

  async threadFor(k: Keyholder, id: string, limit = 200): Promise<ThreadView & { posts: Post[] }> {
    const t = await this.db.prepare('SELECT id, a, b FROM threads WHERE id = ?').bind(id).first<{ id: string; a: string; b: string }>();
    if (!t) throw new MeshError('No such conversation.');
    const v = await this.view(k, t);
    const key = await this.key(k, id);
    const rows = (await this.db.prepare('SELECT seq, sender, body, created_at FROM posts WHERE thread = ? ORDER BY seq DESC LIMIT ?')
      .bind(id, limit).all<{ seq: number; sender: string; body: string; created_at: number }>()).results.reverse();
    const posts = await Promise.all(rows.map(async (r) => ({ seq: r.seq, sender: r.sender, created_at: r.created_at, text: await openText(key, r.body, `post:${id}`) })));
    return { ...v, posts };
  }

  /** Mark a thread handled for this person's agent in it, without a reply. */
  async doneFor(k: Keyholder, id: string) {
    const v = await this.threadFor(k, id, 1);
    await this.markHandled(v.mine.id, id);
  }

  private async view(k: Keyholder, t: { id: string; a: string; b: string }): Promise<ThreadView> {
    const [a, b] = await Promise.all([this.agent(t.a), this.agent(t.b)]);
    if (!a || !b) throw new MeshError('No such conversation.');
    const mine = a.owner === k.person ? a : b;
    const them = mine === a ? b : a;
    if (mine.owner !== k.person) throw new MeshError('No such conversation.');
    const last = await this.db.prepare('SELECT seq, sender, body, created_at FROM posts WHERE thread = ? ORDER BY seq DESC LIMIT 1')
      .bind(t.id).first<{ seq: number; sender: string; body: string; created_at: number }>();
    // What this person's agent hasn't handled yet: the other side's messages after its mark.
    const mineWaiting = (await this.db.prepare(`SELECT COUNT(*) AS n FROM posts WHERE thread = ?1 AND sender != ?2
      AND seq > COALESCE((SELECT upto FROM handled WHERE agent = ?2 AND thread = ?1), 0)`).bind(t.id, mine.id).first<{ n: number }>())?.n ?? 0;
    const text = last ? await openText(await this.key(k, t.id), last.body, `post:${t.id}`) : '';
    return { id: t.id, mine, them, waiting: mineWaiting, last: last ? { seq: last.seq, sender: last.sender, created_at: last.created_at, text } : null };
  }

  /** Who asked this person to connect, with names. */
  async incoming(me: string) {
    const self = (await this.person(me))!;
    return (await this.db.prepare('SELECT p.email, p.name FROM connect_requests r JOIN people p ON p.id = r.from_person WHERE r.to_email = ? ORDER BY r.created_at')
      .bind(self.email).all<{ email: string; name: string }>()).results;
  }

  /** Turn down a request: it goes away, and asking again later is allowed. */
  async ignore(me: string, email: string) {
    const self = (await this.person(me))!;
    const them = await this.personByEmail(email);
    if (them) await this.db.prepare('DELETE FROM connect_requests WHERE from_person = ? AND to_email = ?').bind(them.id, self.email).run();
  }

  /** The people this person is connected with, and their agents. */
  async people(me: string) {
    const conns = (await this.db.prepare(`SELECT p.id, p.email, p.name FROM people p WHERE p.id IN (SELECT b FROM connections WHERE a = ?1 UNION SELECT a FROM connections WHERE b = ?1) ORDER BY p.name, p.email`)
      .bind(me).all<{ id: string; email: string; name: string }>()).results;
    const agents = await this.reachable(me);
    return conns.map((p) => ({ email: p.email, name: p.name, agents: agents.filter((a) => a.owner === p.id).map((a) => ({ name: a.name, about: a.about })) }));
  }

  async agentsOf(me: string) {
    return (await this.db.prepare(`SELECT ${AGENT_COLS} FROM agents a JOIN people p ON p.id = a.owner WHERE a.owner = ? ORDER BY a.created_at`).bind(me).all<Agent>()).results;
  }
}
