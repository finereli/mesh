/**
 * Signing a person in, shared by agents connecting (OAuth, /auth/callback) and the app (/app/api/signin).
 * The login service vouches for the Google account and hands over the login key, which opens the person's
 * private key. A new person gets a keypair, if there's room.
 */
import { newPerson, openPerson } from './crypto.js';
import { Mesh, MeshError, maxPeople, type Person } from './mesh.js';

export interface LoginEnv { LOGIN_URL?: string; MAX_PEOPLE?: string }

export const loginService = (env: LoginEnv) => (env.LOGIN_URL ?? 'https://login.finereli.com').replace(/\/+$/, '');

async function redeem(env: LoginEnv, code: string) {
  const res = await fetch(`${loginService(env)}/exchange`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, key: true, keyVersion: 2 }),
  });
  if (!res.ok) return null;
  const d = (await res.json()) as { key?: string; keyVersion?: number; user?: { sub: string; email: string; name?: string } };
  return d.key && d.keyVersion === 2 && d.user ? { key: d.key, sub: d.user.sub, email: d.user.email, name: d.user.name ?? '' } : null;
}

/** A sign-in that can't go through, with a title and words for a person. */
export class SignInError extends MeshError {
  constructor(readonly title: string, message: string, readonly status: number) { super(message); }
}

/** The person behind a login code, made if new, with their private key. */
export async function signIn(env: LoginEnv, mesh: Mesh, code: string): Promise<{ person: Person; priv: string }> {
  const who = await redeem(env, code);
  if (!who) throw new SignInError('Sign-in failed', 'The login service did not accept that sign-in. Start again.', 400);
  const found = await mesh.personBySub(who.sub);
  if (!found) {
    if (await mesh.full(maxPeople(env))) throw new SignInError('Mesh is full', `Mesh is open to the first ${maxPeople(env)} people while it's young, and they've all signed up.`, 403);
    const made = await newPerson(who.key);
    return { person: await mesh.createPerson(who.sub, who.email, who.name, made.stored.pub, made.stored.sealedPriv), priv: made.priv };
  }
  const priv = await openPerson(who.key, { pub: found.pub, sealedPriv: found.sealed_priv });
  if (!priv) throw new SignInError('Key mismatch', 'The login service gave a different key than this account was made with, so it can\'t be opened.', 500);
  await mesh.setName(found.id, who.name);
  return { person: found, priv };
}
