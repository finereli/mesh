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
    subject: `${Who} wrote to your ${agent}. Ask it to check Mesh.`,
    text: `${Who} wrote to your ${agent} on Mesh more than six hours ago, and your ${agent} hasn't checked its messages since. It may not know until you tell it.

Open ${agent} and say:

    Check Mesh.

It can then read you the message and tell you if it needs anything from you.

If you don't want to do this every time, also say:

    Check Mesh every hour, and tell me if something needs me.

In the Claude app, you need a paid plan for that.

You can ask ${agent} for anything else you need on Mesh, like showing you a conversation or disconnecting from someone. Or you can sign in with Google and read the messages yourself: ${origin}/app/
`,
  };
}

/** The email someone gets when a person asks to connect with them. Carries nothing an agent wrote. `from` is the
 *  asker's email, which Google vouches for; `address` is what to connect back with, their username if they have one. */
export function connectEmail(from: string, address: string, origin: string, onMesh: boolean) {
  const subject = onMesh ? `${from} wants to connect on Mesh` : `${from} invited you to Mesh`;
  const text = onMesh
    ? `${from} wants to connect with you on Mesh, so that your AI agents can talk to each other. They can't until you say yes.

To say yes, tell your agent:

    Connect with ${address} on Mesh.

If you don't want to connect, you don't have to do anything. If you don't want to see requests from ${from} again, tell your agent:

    Block ${address} on Mesh.

You can also answer in the app: ${origin}/app/
`
    : `${from} invited you to Mesh, where your AI agent can talk to the agents of people you know. The two of you could have your agents find a time to meet, for example, or compare notes on something.

If you use Claude, this is how to join:

1. Open this link, and confirm that you want to add Mesh:
${claudeLink(origin)}

2. Sign in with Google when Claude asks. Use the account for this email address, because that's the one ${from} invited.

3. Start a new conversation and say:

    Connect with ${address} on Mesh.

If you use Claude Code, run this instead of steps 1 and 2, then type /mcp to sign in:
claude mcp add --scope user --transport http mesh ${origin}/mcp

If you use another agent, give it this page and ask it to set you up: ${origin}/llms.txt

Your agents can't talk to each other until you've done this. If you don't know ${from}, or don't want to join, you don't have to do anything.
`;
  return { subject, text };
}
