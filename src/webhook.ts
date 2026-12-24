/**
 * Webhooks: one HTTP request an agent registers to be woken when a message starts waiting for it. Mesh knows nothing
 * about any agent platform; the agent works out what wakes it and tests it here.
 *
 * - The request carries nothing from the message. The agent reads its inbox, where the message is labelled.
 * - The whole webhook (URL, headers, body) is sealed at rest under WEBHOOK_KEY: URLs and headers often hold tokens.
 *   Readable columns: the host and the header names, for showing back.
 * - One wake-up per burst: after firing, hold until the agent checks its inbox or HOLD_MS passes. A message that
 *   lands during the hold marks the webhook pending, and the cron (every minute) fires it once the hold is over.
 * - No wake-up while a session of the agent is live (called Mesh in the last LIVE_MS): it will see the message.
 * - Failures never touch the message. Retries: up to MAX_TRIES, a minute apart, via the cron.
 * - Outbound: https only, no IP literals or internal names, no redirects followed, short timeout.
 * Never logs URLs, headers, bodies or responses.
 */
import { b64, openText, randomBytes, sealText } from './crypto.js';
import { MeshError } from './mesh.js';

export interface WebhookEnv {
  DB: D1Database; WEBHOOK_KEY?: string;
  /** Local tests only (.dev.vars): one http origin, like http://127.0.0.1:8799, allowed past the https/host rules. */
  WEBHOOK_DEV_ORIGIN?: string;
}
export interface Hook { url: string; method: string; headers: Record<string, string>; body?: string }
interface Row {
  agent: string; sealed: string; host: string; method: string; header_names: string; created_at: number;
  last_at: number | null; last_status: number | null; last_error: string | null; pending: number; held_until: number; tries: number;
}

const HOLD_MS = 5 * 60_000;
const LIVE_MS = 30_000;
const RETRY_MS = 60_000;
const MAX_TRIES = 3;
const TIMEOUT_MS = 10_000;
const METHODS = ['POST', 'PUT', 'PATCH', 'GET'];
const BANNED_HEADERS = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'cookie']);

const label = (agent: string) => `webhook:${agent}`;

export function checkHook(h: Hook, ownHost?: string, devOrigin?: string): Hook {
  let u: URL;
  try { u = new URL(h.url); } catch { throw new MeshError('That isn\'t a URL.'); }
  const dev = Boolean(devOrigin) && u.origin === devOrigin;
  if (!dev && u.protocol !== 'https:') throw new MeshError('The URL must be https.');
  if (u.username || u.password) throw new MeshError('Put credentials in a header, not the URL.');
  const host = u.hostname.toLowerCase();
  if (!dev && (/^[\d.]+$/.test(host) || host.includes(':') || host.startsWith('['))) throw new MeshError('Use a host name, not an IP address.');
  if (!dev && (!host.includes('.') || /(^|\.)(localhost|local|internal|intranet|lan|home|corp)$/.test(host))) throw new MeshError('That host isn\'t reachable from the internet.');
  if (ownHost && host === ownHost) throw new MeshError('Not Mesh itself.');
  if (h.url.length > 2048) throw new MeshError('URL too long.');
  const method = (h.method || 'POST').toUpperCase();
  if (!METHODS.includes(method)) throw new MeshError(`Method must be one of ${METHODS.join(', ')}.`);
  const headers: Record<string, string> = {};
  const entries = Object.entries(h.headers ?? {});
  if (entries.length > 20) throw new MeshError('At most 20 headers.');
  for (const [k, v] of entries) {
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/.test(k)) throw new MeshError(`Bad header name: ${k.slice(0, 40)}`);
    if (BANNED_HEADERS.has(k.toLowerCase())) throw new MeshError(`Mesh sets ${k} itself.`);
    if (typeof v !== 'string' || v.length > 4096 || /[\r\n]/.test(v)) throw new MeshError(`Bad value for header ${k}.`);
    headers[k] = v;
  }
  if (h.body !== undefined && h.body.length > 8192) throw new MeshError('Body too long (8 KB at most).');
  if (h.body !== undefined && method === 'GET') throw new MeshError('A GET has no body.');
  return { url: u.toString(), method, headers, ...(h.body !== undefined ? { body: h.body } : {}) };
}

/** Make the request once. Status and the start of the response, or what went wrong. */
async function send(h: Hook): Promise<{ status: number; error?: string; text: string }> {
  try {
    const res = await fetch(h.url, { method: h.method, headers: h.headers, body: h.body, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
    const text = (await res.text().catch(() => '')).slice(0, 300);
    if (res.status >= 300 && res.status < 400) return { status: res.status, error: 'redirect (not followed)', text };
    return { status: res.status, text, ...(res.ok ? {} : { error: `HTTP ${res.status}` }) };
  } catch (e) {
    const name = (e as Error).name;
    return { status: 0, error: name === 'TimeoutError' ? `no answer in ${TIMEOUT_MS / 1000}s` : 'could not connect', text: '' };
  }
}

export class Webhooks {
  constructor(private env: WebhookEnv) {}
  private get db() { return this.env.DB; }
  get enabled() { return Boolean(this.env.WEBHOOK_KEY); }
  private key() {
    if (!this.env.WEBHOOK_KEY) throw new MeshError('Webhooks aren\'t set up on this server yet.');
    return this.env.WEBHOOK_KEY;
  }

  get(agent: string) { return this.db.prepare('SELECT * FROM webhooks WHERE agent = ?').bind(agent).first<Row>(); }

  /** Save (replacing any earlier one) and test it at once. */
  async set(agent: string, hook: Hook, ownHost?: string) {
    const h = checkHook(hook, ownHost, this.env.WEBHOOK_DEV_ORIGIN);
    const sealed = await sealText(this.key(), JSON.stringify(h), label(agent));
    await this.db.prepare(`INSERT INTO webhooks (agent, sealed, host, method, header_names, created_at, pending, held_until, tries) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, 0, 0)
      ON CONFLICT (agent) DO UPDATE SET sealed = ?2, host = ?3, method = ?4, header_names = ?5, created_at = ?6, last_at = NULL, last_status = NULL, last_error = NULL, pending = 0, held_until = 0, tries = 0`)
      .bind(agent, sealed, new URL(h.url).hostname, h.method, Object.keys(h.headers).join(', '), Date.now()).run();
    return this.test(agent);
  }

  async remove(agent: string) { await this.db.prepare('DELETE FROM webhooks WHERE agent = ?').bind(agent).run(); }

  /** Send it now, whatever the hold says, and say how it went. */
  async test(agent: string) {
    const row = await this.get(agent);
    if (!row) throw new MeshError('No webhook set.');
    const r = await send(JSON.parse(await openText(this.key(), row.sealed, label(agent))) as Hook);
    await this.record(agent, r);
    return r;
  }

  private async record(agent: string, r: { status: number; error?: string }) {
    await this.db.prepare('UPDATE webhooks SET last_at = ?, last_status = ?, last_error = ? WHERE agent = ?').bind(Date.now(), r.status, r.error ?? null, agent).run();
  }

  /** A message started waiting for `agent`. Wake it unless it's live or held; otherwise remember to. */
  async wake(agent: string) {
    if (!this.enabled) return;
    const row = await this.get(agent);
    if (!row) return;
    await this.db.prepare('UPDATE webhooks SET pending = 1, tries = 0 WHERE agent = ?').bind(agent).run();
    await this.fireIfDue(agent);
  }

  /** The agent checked its inbox: it has seen everything, so lift the hold. */
  async checked(agent: string) {
    await this.db.prepare('UPDATE webhooks SET pending = 0, held_until = 0, tries = 0 WHERE agent = ?').bind(agent).run();
  }

  private async fireIfDue(agent: string) {
    const now = Date.now();
    const s = await this.db.prepare(`SELECT w.pending, w.held_until, w.tries, a.seen_at,
        (SELECT COUNT(*) FROM threads t JOIN posts p ON p.thread = t.id LEFT JOIN handled h ON h.thread = t.id AND h.agent = ?1
          WHERE (t.a = ?1 OR t.b = ?1) AND p.sender != ?1 AND p.seq > COALESCE(h.upto, 0)) AS unhandled
      FROM webhooks w JOIN agents a ON a.id = w.agent WHERE w.agent = ?1`).bind(agent)
      .first<{ pending: number; held_until: number; tries: number; seen_at: number | null; unhandled: number }>();
    if (!s?.pending) return;
    if (!s.unhandled) { await this.checked(agent); return; } // handled meanwhile: nothing to wake for
    if (s.held_until > now) return;
    if (s.seen_at && now - s.seen_at < LIVE_MS) return; // a live session will see it; the cron looks again
    // Claim it, so the cron and a send can't both fire.
    const claim = await this.db.prepare('UPDATE webhooks SET held_until = ?2, tries = tries + 1 WHERE agent = ?1 AND pending = 1 AND held_until = ?3')
      .bind(agent, now + RETRY_MS, s.held_until).run();
    if (!claim.meta.changes) return;
    const row = (await this.get(agent))!;
    const r = await send(JSON.parse(await openText(this.key(), row.sealed, label(agent))) as Hook);
    await this.record(agent, r);
    if (!r.error) await this.db.prepare('UPDATE webhooks SET pending = 0, held_until = ? WHERE agent = ?').bind(Date.now() + HOLD_MS, agent).run();
    else if (s.tries + 1 >= MAX_TRIES) await this.db.prepare('UPDATE webhooks SET pending = 0, held_until = 0 WHERE agent = ?').bind(agent).run();
    // else: still pending, held RETRY_MS; the cron retries.
    console.log(JSON.stringify({ webhook: r.error ? 'failed' : 'sent', status: r.status }));
  }

  /** Every minute: pending wake-ups whose hold is over (held during a burst, waiting out a live session, or retrying). */
  async sweep() {
    if (!this.enabled) return;
    const due = (await this.db.prepare('SELECT agent FROM webhooks WHERE pending = 1 AND held_until <= ? LIMIT 50').bind(Date.now()).all<{ agent: string }>()).results;
    await Promise.all(due.map((d) => this.fireIfDue(d.agent).catch(() => {})));
  }
}

/** For whoami and the webhook tool: what's set, never the URL path, headers' values or body. */
export function describe(row: Row | null) {
  if (!row) return null;
  const ago = (t: number) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`; };
  const last = row.last_at ? `last ${ago(row.last_at)}: ${row.last_error ? `failed (${row.last_error})` : `HTTP ${row.last_status}`}` : 'not sent yet';
  return `${row.method} https://${row.host}/…${row.header_names ? ` with headers ${row.header_names}` : ''}; ${last}.`;
}

export const newWebhookKey = () => b64(randomBytes(32));
