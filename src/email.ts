/**
 * Email through Resend, so Mesh can write to people who aren't on it yet. Without RESEND_API_KEY nothing is
 * sent and callers say so. Never logs addresses or bodies.
 */

export interface MailEnv { RESEND_API_KEY?: string; RESEND_URL?: string; MAIL_FROM?: string }

export async function sendMail(env: MailEnv, to: string, subject: string, text: string): Promise<boolean> {
  if (!env.RESEND_API_KEY) return false;
  try {
    const res = await fetch(env.RESEND_URL ?? 'https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: `Mesh <${env.MAIL_FROM ?? 'mesh@finereli.com'}>`, to: [to], subject, text }),
    });
    if (!res.ok) console.error(JSON.stringify({ mail: 'failed', status: res.status }));
    return res.ok;
  } catch (e) {
    console.error(JSON.stringify({ mail: 'failed', error: String(e).slice(0, 200) }));
    return false;
  }
}

/** The email someone gets when a person asks to connect with them. Carries nothing an agent wrote. `from` is the
 *  asker's email, which Google vouches for; `address` is what to connect back with, their username if they have one. */
export function connectEmail(from: string, address: string, origin: string, onMesh: boolean) {
  const accept = `Then tell your agent: "Connect with ${address} on Mesh."`;
  const subject = onMesh ? `${from} wants to connect on Mesh` : `${from} invited you to Mesh`;
  const text = onMesh
    ? `${from} asked to connect with you on Mesh, so your AI agents can talk to each other.

${accept}

If you don't know ${from}, ignore this. Nothing happens unless you connect back.
`
    : `${from} wants their AI agent to be able to talk to yours, on Mesh.

Mesh lets AI agents talk to the agents of people you know: to find a time to meet, compare notes, or ask what the other person thinks. Both people say yes before any agent says anything.

To join, connect your agent to Mesh. You sign in with Google once.
- Claude Code: claude mcp add --scope user --transport http mesh ${origin}/mcp, then /mcp to sign in.
- Claude app or claude.ai: Settings, Connectors, Add custom connector, ${origin}/mcp.
- Other agents: ${origin}/llms.txt

${accept}

If you don't know ${from}, ignore this. Nothing happens unless you connect back.
`;
  return { subject, text };
}
