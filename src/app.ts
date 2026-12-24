/**
 * The app's API, under /app/api/. JSON in and out, signed in by the session cookie (session.ts). The app is for
 * people: it shows what their agents are saying and asks them about connections. It never speaks as an agent.
 *
 *   GET  /app/api/start?back=/app/... the login service's sign-in, coming back to the app (back: a path in the app)
 *   POST /app/api/signin {code}       a code from login.finereli.com (the app's popup) -> session cookie
 *   POST /app/api/signout
 *   GET  /app/api/me                  who you are, your agents
 *   GET  /app/api/home                connection requests and conversations
 *   GET  /app/api/thread/<id>         one conversation
 *   POST /app/api/thread/<id>/done    mark it handled for your agent, without a reply
 *   POST /app/api/connect {to}        ask to connect (or accept) by username or email, same as an agent's connect
 *   POST /app/api/username {username} pick or change yours
 *   POST /app/api/ignore {to}         turn a request down
 *   POST /app/api/disconnect {to, block}  stop your agents talking, or take back an ask; block also hides their asks
 *   POST /app/api/unblock {to}
 *   GET  /app/api/people              who you're connected with and their agents, who you asked, who you blocked
 *   POST /app/api/delete {confirm: true}  delete the account. Only here: no agent can do it
 *   /app/api/push/*                   pwa-kit push routes
 */
import { pushRoutes } from '../shared/functions/push-routes';
import type { Env } from './index.js';
import { Mesh, MeshError, hostOf, type Agent, type Keyholder, type ThreadView } from './mesh.js';
import { connectWith } from './notify.js';
import { endSession, getSession, newSession, sessionCookie } from './session.js';
import { SignInError, loginService, signIn } from './signin.js';

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(data, { status, headers: { 'cache-control': 'no-store', ...headers } });
const fail = (error: string, status = 400) => json({ error }, status);

const agentOut = (a: Agent) => ({ name: a.name, about: a.about, address: a.handle, owner: a.owner_name, seen_at: a.seen_at });
const threadOut = (k: Keyholder, t: ThreadView) => ({
  id: t.id,
  mine: agentOut(t.mine),
  them: agentOut(t.them),
  own: t.them.owner === k.person,
  waiting: t.waiting,
  last: t.last && { text: t.last.text.slice(0, 200), at: t.last.created_at, mine: t.last.sender === t.mine.id },
});

export async function handleApp(request: Request, env: Env, url: URL): Promise<Response> {
  const path = url.pathname.replace(/^\/app\/api/, '');
  const post = request.method === 'POST';
  // Every POST is JSON. A form on another site can't send that without a preflight, which this server never grants.
  if (post && !request.headers.get('content-type')?.startsWith('application/json')) return fail('JSON only', 415);
  const body = async <T>() => (await request.json().catch(() => ({}))) as T;
  const mesh = new Mesh(env.DB, hostOf(url.origin));

  try {
    if (path === '/start') {
      const back = url.searchParams.get('back') ?? '/app/';
      const ret = new URL(back.startsWith('/app/') ? back : '/app/', url.origin);
      const start = new URL(`${loginService(env)}/start`);
      start.searchParams.set('return', ret.toString());
      if (url.searchParams.get('choose')) start.searchParams.set('prompt', 'select_account');
      return Response.redirect(start.toString(), 302);
    }
    if (path === '/signin' && post) {
      const { code } = await body<{ code?: string }>();
      if (!code) return fail('No code.');
      const { person, priv } = await signIn(env, mesh, code);
      const token = await newSession(env.DB, person.id, priv);
      return json(await me(mesh, person.id, env), 200, { 'set-cookie': sessionCookie(token) });
    }
    if (path === '/signout' && post) {
      await endSession(env.DB, request);
      return json({ ok: true }, 200, { 'set-cookie': sessionCookie('', 0) });
    }

    const s = await getSession(env.DB, request);
    const pushed = await pushRoutes({
      request, url: new URL(url.pathname, url), db: env.DB, person: s?.person ?? null,
      vapid: { VAPID_PUBLIC_KEY: env.VAPID_PUBLIC_KEY ?? '', VAPID_PRIVATE_KEY: env.VAPID_PRIVATE_KEY ?? '', VAPID_SUBJECT: env.VAPID_SUBJECT ?? '' },
      testPayload: () => ({ title: 'Mesh', body: 'Notifications work on this device.', tag: 'test', url: '/app/' }),
    });
    if (pushed) return pushed;
    if (!s) return fail('Not signed in.', 401);
    const k: Keyholder = { person: s.person, priv: s.priv };

    if (path === '/me') return json(await me(mesh, s.person, env));

    if (path === '/home') {
      const [incoming, req, threads] = await Promise.all([mesh.incoming(s.person), mesh.requests(s.person), mesh.threadsFor(k)]);
      return json({ incoming, outgoing: req.outgoing, threads: threads.map((t) => threadOut(k, t)) });
    }

    const t = path.match(/^\/thread\/([\w-]+)(\/done)?$/);
    if (t && t[2] && post) { await mesh.doneFor(k, t[1]!); return json({ ok: true }); }
    if (t && !t[2]) {
      const v = await mesh.threadFor(k, t[1]!);
      return json({ ...threadOut(k, v), posts: v.posts.map((p) => ({ seq: p.seq, mine: p.sender === v.mine.id, text: p.text, at: p.created_at })) });
    }

    if (path === '/connect' && post) {
      const { to } = await body<{ to?: string }>();
      return json(await connectWith(env, mesh, s.person, to ?? '', url.origin));
    }
    if (path === '/username' && post) {
      const { username } = await body<{ username?: string }>();
      await mesh.setUsername(s.person, username ?? '');
      return json(await me(mesh, s.person, env));
    }
    if (path === '/ignore' && post) {
      const { to } = await body<{ to?: string }>();
      await mesh.ignore(s.person, to ?? '');
      return json({ ok: true });
    }
    if (path === '/disconnect' && post) {
      const { to, block } = await body<{ to?: string; block?: boolean }>();
      return json({ result: await mesh.disconnect(s.person, to ?? '', block === true) });
    }
    if (path === '/unblock' && post) {
      const { to } = await body<{ to?: string }>();
      await mesh.unblock(s.person, to ?? '');
      return json({ ok: true });
    }
    if (path === '/people') return json({ people: await mesh.people(s.person), outgoing: (await mesh.requests(s.person)).outgoing, blocked: await mesh.blocked(s.person) });
    if (path === '/agent/remove' && post) {
      const { name } = await body<{ name?: string }>();
      await mesh.removeAgent(s.person, name ?? '');
      return json(await me(mesh, s.person, env));
    }
    if (path === '/delete' && post) {
      if ((await body<{ confirm?: boolean }>()).confirm !== true) return fail('Not confirmed.');
      // Their agents' connections first: if this stops halfway, the account is still there to try again.
      let cursor: string | undefined;
      do {
        const page = await env.OAUTH_PROVIDER.listUserGrants(s.person, { cursor });
        for (const g of page.items) await env.OAUTH_PROVIDER.revokeGrant(g.id, s.person);
        cursor = page.cursor;
      } while (cursor);
      await mesh.deletePerson(s.person);
      return json({ ok: true }, 200, { 'set-cookie': sessionCookie('', 0) });
    }

    return fail('Not found.', 404);
  } catch (e) {
    if (e instanceof SignInError) return fail(e.message, e.status);
    if (e instanceof MeshError) return fail(e.message);
    throw e;
  }
}

async function me(mesh: Mesh, person: string, env: Env) {
  const p = (await mesh.person(person))!;
  return { email: p.email, username: p.username, host: mesh.host, name: p.name, agents: (await mesh.agentsOf(person)).map(agentOut), push: Boolean(env.VAPID_PUBLIC_KEY) };
}
