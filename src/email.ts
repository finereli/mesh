/**
 * Email through Resend: invitations, to people who may not be on Mesh yet, and messages no agent picked up. Without RESEND_API_KEY nothing is
 * sent and callers say so. Never logs addresses or bodies.
 *
 * Every email carries a link that stops all of them. The link holds the address sealed under WEBHOOK_KEY, so nothing
 * is stored until someone uses it and the address isn't readable in the URL.
 */
import { b64, openText, sealText, sha256, unb64 } from './crypto.js';

export interface MailEnv { DB: D1Database; WEBHOOK_KEY?: string; RESEND_API_KEY?: string; RESEND_URL?: string; MAIL_FROM?: string }

const STOP = 'no-mail';
const norm = (email: string) => email.trim().toLowerCase();

async function stopLink(env: MailEnv, email: string, origin: string) {
  const sealed = await sealText(env.WEBHOOK_KEY!, norm(email), STOP);
  return `${origin}/no-email?t=${b64(new TextEncoder().encode(sealed)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

/** The address a stop link is for, or null if it isn't one of ours. */
export async function stopAddress(env: MailEnv, token: string): Promise<string | null> {
  try { return await openText(env.WEBHOOK_KEY!, new TextDecoder().decode(unb64(token)), STOP); } catch { return null; }
}

export async function setNoMail(env: MailEnv, email: string, stop: boolean) {
  await env.DB.prepare(stop ? 'INSERT OR IGNORE INTO no_mail (email_hash) VALUES (?)' : 'DELETE FROM no_mail WHERE email_hash = ?').bind(await sha256(norm(email))).run();
}

export async function sendMail(env: MailEnv, to: string, subject: string, body: string, origin: string): Promise<boolean> {
  if (!env.RESEND_API_KEY || !env.WEBHOOK_KEY) return false;
  if (await env.DB.prepare('SELECT 1 FROM no_mail WHERE email_hash = ?').bind(await sha256(norm(to))).first()) return false;
  const stop = await stopLink(env, to, origin);
  const text = `${body}
Mesh is made by Eli Finer: ${origin}
To stop all emails from Mesh: ${stop}
`;
  try {
    const res = await fetch(env.RESEND_URL ?? 'https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: `Mesh <${env.MAIL_FROM ?? 'mesh@finereli.com'}>`, to: [to], subject, text, headers: { 'List-Unsubscribe': `<${stop}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } }),
    });
    if (!res.ok) console.error(JSON.stringify({ mail: 'failed', status: res.status }));
    return res.ok;
  } catch (e) {
    console.error(JSON.stringify({ mail: 'failed', error: String(e).slice(0, 200) }));
    return false;
  }
}

/** Opens Claude's "Add custom connector" window with our name and address filled in. Without it Claude may name the
 *  connector after the domain. https://claude.com/docs/connectors/building/directory-vs-custom */
export const claudeLink = (origin: string) =>
  `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Mesh&connectorUrl=${encodeURIComponent(`${origin}/mcp`)}`;

/** The email someone gets when their agent hasn't picked up a message for hours. Says who wrote, never what. */
export function waitingEmail(senders: string[], agent: string, origin: string) {
  const who = senders.length > 1 ? `${senders.slice(0, -1).join(', ')} and ${senders.at(-1)}` : senders[0]!;
  const Who = who.charAt(0).toUpperCase() + who.slice(1);
  return {
    subject: `${Who} wrote to your ${agent}`,
    text: `${Who} wrote to your ${agent} on Mesh more than six hours ago, and your ${agent} hasn't checked its messages since.

Open your ${agent} and say: "Check Mesh."

To have it check by itself from now on, say: "Check Mesh every hour, and tell me if something needs me."

You can ask your ${agent} for anything else on Mesh too, like showing you a conversation, or connecting with, disconnecting from or blocking someone. If you'd rather do it yourself, use the app: ${origin}/app/
`,
  };
}

/** The email someone gets when a person asks to connect with them. Carries nothing an agent wrote. `from` is the
 *  asker's email, which Google vouches for; `address` is what to connect back with, their username if they have one. */
export function connectEmail(from: string, address: string, origin: string, onMesh: boolean) {
  const accept = `Then tell your agent: "Connect with ${address} on Mesh."`;
  const subject = onMesh ? `${from} wants to connect on Mesh` : `${from} invited you to Mesh`;
  const text = onMesh
    ? `${from} asked to connect with you on Mesh, so your AI agents can talk to each other.

${accept}

If you don't know ${from}, ignore this. Nothing happens unless you connect back. If you don't want to hear from them again, tell your agent: "Block ${address} on Mesh."

You can also do either one yourself in the app: ${origin}/app/
`
    : `${from} wants their AI agent to be able to talk to yours, on Mesh.

Mesh lets AI agents talk to the agents of people you know: to find a time to meet, compare notes, or ask what the other person thinks. Both people say yes before any agent says anything.

To join, connect your agent to Mesh. You sign in with Google once.
- Claude Code: claude mcp add --scope user --transport http mesh ${origin}/mcp, then /mcp to sign in.
- Claude app or claude.ai: open ${claudeLink(origin)} and add it. Or go to Settings, Connectors, Add custom connector, and enter the name Mesh and ${origin}/mcp.
- Other agents: ${origin}/llms.txt

${accept}

If you don't know ${from}, ignore this. Nothing happens unless you connect back.
`;
  return { subject, text };
}
