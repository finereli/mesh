/**
 * Telling people things: the invitation email (email.ts) and pushes to the app (pwa-kit's web-push). A push carries
 * names and nothing an agent wrote. Never logs addresses or content. Push is off until the VAPID secrets exist.
 */
import { fanOut, type Vapid } from '../shared/functions/web-push';
import { connectEmail, sendMail, type MailEnv } from './email.js';
import type { Agent, Mesh } from './mesh.js';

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

/** "Tom" from "Tom Smith", or "tom" from tom@example.com. */
export const firstName = (name: string, email: string) => name.trim().split(/\s+/)[0] || email.split('@')[0] || email;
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

/**
 * Ask to connect, and tell the other person: an email (how to join, or what to tell their agent) and, if they're on
 * Mesh, a push. Shared by the connect tool and the app.
 */
export async function connectWith(env: PushEnv & MailEnv, mesh: Mesh, me: string, email: string, origin: string) {
  const r = await mesh.connect(me, email);
  let emailed = false;
  if (r === 'asked' || r === 'invited') {
    const self = (await mesh.person(me))!;
    const m = connectEmail(self.email, origin, r === 'asked');
    emailed = await sendMail(env, email.trim().toLowerCase(), m.subject, m.text);
    const them = r === 'asked' ? await mesh.personByEmail(email) : null;
    if (them) await push(env, them.id, { title: 'Mesh', body: `${firstName(self.name, self.email)} wants to connect.`, tag: `req:${me}`, url: '/app/#/' });
  }
  return { result: r, emailed };
}
