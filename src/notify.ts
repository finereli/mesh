/**
 * Telling people things: emails (email.ts: invitations, and messages no agent picked up) and pushes to the app
 * (pwa-kit's web-push). Both carry names and nothing an agent wrote. Never logs addresses or content. Push is off until the VAPID secrets exist.
 */
import { fanOut, type Vapid } from '../shared/functions/web-push';
import { connectEmail, sendMail, waitingEmail, type MailEnv } from './email.js';
import { shownAs, type Agent, type Mesh } from './mesh.js';

export interface PushEnv { DB: D1Database; VAPID_PUBLIC_KEY?: string; VAPID_PRIVATE_KEY?: string; VAPID_SUBJECT?: string }

const vapid = (env: PushEnv): Vapid | null =>
  env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY && env.VAPID_SUBJECT
    ? { VAPID_PUBLIC_KEY: env.VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY: env.VAPID_PRIVATE_KEY, VAPID_SUBJECT: env.VAPID_SUBJECT }
    : null;

async function push(env: PushEnv, person: string, payload: Record<string, unknown>) {
  const v = vapid(env);
  if (!v) return;
  try { await fanOut(env.DB, person, payload, v); }
  catch (e) { console.error(JSON.stringify({ push: 'failed', error: String(e).slice(0, 200) })); }
}

/** "Tom" from "Tom Smith", or "tom" from his username or tom@example.com. */
export const firstName = (name: string, address: string) => name.trim().split(/\s+/)[0] || address.split('@')[0] || address;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** A message started waiting for an agent with no live session: tell its owner. */
export async function nudgeWaiting(env: PushEnv, from: Agent, to: Agent, thread: string) {
  const sender = from.owner === to.owner ? `Your ${cap(from.name)}` : `${firstName(from.owner_name, from.handle)}'s ${cap(from.name)}`;
  await push(env, to.owner, {
    title: sender,
    body: `Waiting on your ${cap(to.name)}. Tell it "check Mesh".`,
    tag: `t:${thread}`,
    url: `/app/#/t/${thread}`,
  });
}

/** How long a message waits for the agent before its owner is emailed. */
const UNSEEN_MS = 6 * 3_600_000;
/** At most one of these emails per agent in this time. */
const EMAIL_EVERY_MS = 24 * 3_600_000;
const EMAIL_RETRY_MS = 3_600_000;

/**
 * Every minute: email the owner of an agent that hasn't opened its inbox since a message arrived six hours ago. Never
 * twice about the same message. If the email can't go out, or they've stopped Mesh's emails, it looks again in an hour.
 */
export async function emailUnseen(env: MailEnv, origin: string) {
  if (!env.RESEND_API_KEY) return;
  const now = Date.now();
  const unseen = `FROM threads t JOIN posts s ON s.thread = t.id LEFT JOIN handled h ON h.thread = t.id AND h.agent = a.id
    WHERE (t.a = a.id OR t.b = a.id) AND s.sender != a.id AND s.seq > COALESCE(h.upto, 0)
      AND s.created_at > MAX(COALESCE(a.inbox_at, 0), COALESCE(a.emailed_at, 0)) AND s.created_at <= ?1`;
  const due = (await env.DB.prepare(`SELECT a.id, a.name, a.owner, a.email_held_until AS held, p.email FROM agents a JOIN people p ON p.id = a.owner
    WHERE a.email_held_until <= ?2 AND EXISTS (SELECT 1 ${unseen}) LIMIT 20`).bind(now - UNSEEN_MS, now)
    .all<{ id: string; name: string; owner: string; held: number; email: string }>()).results;
  for (const a of due) {
    // Claim it, so two runs can't both send.
    const claim = await env.DB.prepare('UPDATE agents SET email_held_until = ? WHERE id = ? AND email_held_until = ?').bind(now + EMAIL_RETRY_MS, a.id, a.held).run();
    if (!claim.meta.changes) continue;
    const from = (await env.DB.prepare(`SELECT DISTINCT f.owner, f.name AS agent, o.name, COALESCE(o.username, o.email) AS handle
      FROM agents a JOIN agents f JOIN people o ON o.id = f.owner WHERE a.id = ?2 AND f.id IN (SELECT s.sender ${unseen})`).bind(now - UNSEEN_MS, a.id)
      .all<{ owner: string; agent: string; name: string; handle: string }>()).results;
    if (!from.length) continue;
    const senders = from.map((f) => (f.owner === a.owner ? `your ${cap(f.agent)}` : `${f.name.trim() || f.handle}'s ${cap(f.agent)}`));
    const m = waitingEmail(senders, cap(a.name), origin);
    if (await sendMail(env, a.email, m.subject, m.text, origin))
      await env.DB.prepare('UPDATE agents SET emailed_at = ?, email_held_until = ? WHERE id = ?').bind(now, now + EMAIL_EVERY_MS, a.id).run();
  }
}

/**
 * Ask to connect, and tell the other person: an email (how to join, or what to tell their agent) and, if they're on
 * Mesh, a push. Shared by the connect tool and the app. `to` is a username or an email.
 */
export async function connectWith(env: PushEnv & MailEnv, mesh: Mesh, me: string, to: string, origin: string) {
  const { result: r, email, quiet } = await mesh.connect(me, to);
  let emailed = false;
  if (!quiet && (r === 'asked' || r === 'invited')) {
    const self = (await mesh.person(me))!;
    const m = connectEmail(self.email, shownAs(self), origin, r === 'asked');
    emailed = await sendMail(env, email, m.subject, m.text, origin);
    const them = r === 'asked' ? await mesh.personByEmail(email) : null;
    if (them) await push(env, them.id, { title: 'Mesh', body: `${firstName(self.name, shownAs(self))} wants to connect.`, tag: `req:${me}`, url: '/app/#/' });
  }
  return { result: r, emailed };
}
