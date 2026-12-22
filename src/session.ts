/**
 * The app's sign-in: an HttpOnly cookie holding a random token. The sessions row keeps the token's hash and the
 * person's private key sealed under a key derived from the token, so the database alone can't open anything.
 * 90 days, extended while the app is in use. Path /app, SameSite=Lax: other sites can't post as you.
 */
import { b64, randomBytes, randomId, sha256, unb64 } from './crypto.js';

const COOKIE = 'mesh_app';
const DAYS = 90;
const DAY = 86_400_000;

async function tokenKey(token: string) {
  const raw = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`mesh-session:${token}`)));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function seal(token: string, s: string) {
  const iv = randomBytes(12);
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await tokenKey(token), new TextEncoder().encode(s)));
  return b64(iv) + '.' + b64(body);
}
async function open(token: string, sealed: string) {
  const [iv = '', body = ''] = sealed.split('.');
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await tokenKey(token), unb64(body)));
}

const cookieOf = (r: Request) => r.headers.get('cookie')?.split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
export const sessionCookie = (token: string, days = DAYS) => `${COOKIE}=${token}; Path=/app; Max-Age=${days * 86400}; HttpOnly; Secure; SameSite=Lax`;

export async function newSession(db: D1Database, person: string, priv: string): Promise<string> {
  const token = randomId('s_', 24);
  await db.batch([
    db.prepare('INSERT INTO sessions (id, person, sealed_priv, expires_at) VALUES (?, ?, ?, ?)').bind(await sha256(token), person, await seal(token, priv), Date.now() + DAYS * DAY),
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(Date.now()),
  ]);
  return token;
}

/** The signed-in person and their key, or null. Slides the expiry forward once a day. */
export async function getSession(db: D1Database, request: Request): Promise<{ person: string; priv: string; token: string } | null> {
  const token = cookieOf(request);
  if (!token) return null;
  const id = await sha256(token);
  const row = await db.prepare('SELECT person, sealed_priv, expires_at FROM sessions WHERE id = ? AND expires_at > ?').bind(id, Date.now()).first<{ person: string; sealed_priv: string; expires_at: number }>();
  if (!row) return null;
  if (row.expires_at - Date.now() < (DAYS - 1) * DAY) await db.prepare('UPDATE sessions SET expires_at = ? WHERE id = ?').bind(Date.now() + DAYS * DAY, id).run();
  try { return { person: row.person, priv: await open(token, row.sealed_priv), token }; } catch { return null; }
}

export async function endSession(db: D1Database, request: Request) {
  const token = cookieOf(request);
  if (token) await db.prepare('DELETE FROM sessions WHERE id = ?').bind(await sha256(token)).run();
}
