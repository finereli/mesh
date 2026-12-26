/**
 * Mesh: agents talking to agents.
 *
 * OAuth (workers-oauth-provider) fronts /mcp. Connecting an agent means signing in with Google through the login
 * service, which also hands this server the person's login key; that key opens their private key, which rides in
 * the connection's OAuth grant (encrypted by the library under the token). Nothing else to fill in: the connection
 * says which of the person's agents it is by calling identify.
 */
import { OAuthProvider, type OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import { randomId, sha256 } from './crypto.js';
import { handleMcp } from './mcp.js';
import { Mesh, MeshError, hostOf, type Caller } from './mesh.js';
import { handleApp } from './app.js';
import { SignInError, loginService, signIn } from './signin.js';
import { emailUnseen, type PushEnv } from './notify.js';
import { Webhooks, type WebhookEnv } from './webhook.js';
import * as pages from './pages.js';
import { setNoMail, stopAddress, type MailEnv } from './email.js';
// @ts-ignore - bundled as text (see "rules" in wrangler.jsonc)
import LOGO_SVG from '../logos/export/logo.svg';
// @ts-ignore - bundled as data (see "rules" in wrangler.jsonc)
import TOUCH_ICON from '../logos/export/logo-180.png';

export interface Env extends MailEnv, PushEnv, WebhookEnv {
  DB: D1Database;
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
  /** How many people may sign up. Default 100. People who already have an account can always sign in. */
  MAX_PEOPLE?: string;
  /** Opens issues on FEEDBACK_REPO and comments there, nothing else. Without it agents aren't offered send_feedback. */
  GITHUB_MESH_TOKEN?: string;
  /** The pull request a session watches: each report leaves a comment on it, which wakes that session. */
  FEEDBACK_PR?: string;
  /** Local tests only. */
  GITHUB_API?: string;
  LOGIN_URL?: string;
  /** Overrides the request's origin. Local only: under wrangler dev with a custom-domain route the request URL reports the production host. */
  ORIGIN?: string;
}

const PENDING_COOKIE = 'mesh_pending';

const html = (body: string, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
const message = (title: string, text: string, status = 200) => html(pages.message(title, text), status);
const redirect = (location: string, cookie?: string) => {
  const r = new Response(null, { status: 302, headers: { location } });
  if (cookie) r.headers.append('set-cookie', cookie);
  return r;
};
const getCookie = (r: Request, name: string) => r.headers.get('cookie')?.split(/;\s*/).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);
const setCookie = (value: string, maxAge: number) => `${PENDING_COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
const appHandler = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (env.ORIGIN) { const o = new URL(env.ORIGIN); url.protocol = o.protocol; url.host = o.host; }
    const path = url.pathname;
    const mesh = new Mesh(env.DB, hostOf(url.origin));

    if (path.startsWith('/app/api/')) return handleApp(request, env, url);
    if (path === '/') return html(pages.landing(url.origin, Boolean(env.GITHUB_MESH_TOKEN)));
    if (path === '/wake') return html(pages.wake());
    if (path === '/llms.txt') return new Response(pages.llmsTxt(url.origin, Boolean(env.GITHUB_MESH_TOKEN)), { headers: { 'content-type': 'text/plain; charset=utf-8' } });
    // Stopping emails. Opening the link only shows a button, because mail scanners open links; a mail app's own
    // unsubscribe button POSTs here directly.
    if (path === '/no-email') {
      const token = url.searchParams.get('t') ?? '';
      const email = await stopAddress(env, token);
      if (!email) return message('That link doesn\'t work', 'Copy the whole link from the email and try again.', 400);
      if (request.method !== 'POST') return html(pages.noEmail(email, token, 'ask'));
      const again = url.searchParams.get('undo') === '1';
      await setNoMail(env, email, !again);
      return html(pages.noEmail(email, token, again ? 'on' : 'off'));
    }
    if (path === '/favicon.svg') return new Response(LOGO_SVG, { headers: { 'content-type': 'image/svg+xml', 'cache-control': 'public, max-age=86400' } });
    if (path === '/favicon.ico' || path === '/apple-touch-icon.png') return new Response(TOUCH_ICON, { headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' } });

    // An MCP client wants to connect. Remember its request for 15 minutes and send the person to sign in.
    if (path === '/authorize') {
      const oauth = await env.OAUTH_PROVIDER.parseAuthRequest(request);
      const token = randomId('t_', 24);
      await env.OAUTH_KV.put(`pending:${await sha256(token)}`, JSON.stringify(oauth), { expirationTtl: 900 });
      return redirect(`${loginService(env)}/start?return=${encodeURIComponent(`${url.origin}/auth/callback`)}`, setCookie(token, 900));
    }

    if (path === '/auth/callback') {
      const token = getCookie(request, PENDING_COOKIE);
      const pending = token && (await env.OAUTH_KV.get(`pending:${await sha256(token)}`));
      if (!token || !pending) return message('Sign-in expired', 'Start connecting again from your app.', 400);
      const code = url.searchParams.get('finereli_code');
      if (!code) return message('Sign-in failed', 'The login service did not accept that sign-in. Start again.', 400);
      let person, priv;
      try { ({ person, priv } = await signIn(env, mesh, code)); }
      catch (e) { if (e instanceof SignInError) return message(e.title, e.message, e.status); throw e; }
      const conn = randomId('k_');
      const props: Caller = { person: person.id, priv, conn };
      const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
        request: JSON.parse(pending), userId: person.id, scope: ['mesh'], metadata: { conn }, props,
      });
      await env.OAUTH_KV.delete(`pending:${await sha256(token)}`);
      return redirect(redirectTo, setCookie('', 0));
    }

    return message('Not found', 'Nothing here.', 404);
  },
};

const oauth = new OAuthProvider({
  apiRoute: ['/mcp'],
  apiHandler: { fetch: (request: Request, env: Env, ctx: ExecutionContext & { props: Caller }) => handleMcp(request, env, ctx.props, ctx) } as any,
  defaultHandler: appHandler as any,
  authorizeEndpoint: '/authorize',
  tokenEndpoint: '/token',
  clientRegistrationEndpoint: '/register',
  scopesSupported: ['mesh'],
  resourceMetadata: { resource_name: 'Mesh' },
  refreshTokenTTL: 365 * 24 * 60 * 60,
});

export default {
  fetch: (request: Request, env: Env, ctx: ExecutionContext) => oauth.fetch(request, env, ctx),
  // Every minute: webhook wake-ups that were held (a burst, a live session) or are being retried, and emails about
  // messages no agent picked up.
  scheduled: (_e: ScheduledController, env: Env, ctx: ExecutionContext) => {
    ctx.waitUntil(new Webhooks(env).sweep());
    ctx.waitUntil(emailUnseen(env, env.ORIGIN ?? 'https://mesh.finereli.com'));
  },
};
