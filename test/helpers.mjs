// Helpers for test/e2e.mjs: wrangler dev on 8787, test/fake-login.mjs on 8799.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';

export const O = 'http://localhost:8787';
const LOGIN = 'http://127.0.0.1:8799';
const b64url = (b) => b.toString('base64url');

export class Browser {
  jar = new Map();
  cookies() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '); }
  take(res) {
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const [kv, ...attrs] = c.split(';');
      const [k, v] = kv.split('=');
      if (/max-age=0/i.test(attrs.join(';'))) this.jar.delete(k.trim()); else this.jar.set(k.trim(), v);
    }
  }
  async go(url, init = {}, follow = true) {
    for (let i = 0; i < 10; i++) {
      const res = await fetch(url, { ...init, redirect: 'manual', headers: { ...(init.headers ?? {}), cookie: url.startsWith(O) ? this.cookies() : '' } });
      if (url.startsWith(O)) this.take(res);
      const loc = res.headers.get('location');
      if (!follow || !loc || res.status < 300 || res.status >= 400) return res;
      if (loc.startsWith('http://127.0.0.1:9/')) return res; // the OAuth client's redirect: stop here
      url = new URL(loc, url).toString();
      init = {};
    }
    throw new Error('too many redirects');
  }
  post(url, fields) { return this.go(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) }); }
}

export const as = (email) => fetch(`${LOGIN}/as`, { method: 'POST', body: JSON.stringify({ email }) });

/** Connect an MCP client: register, authorize, sign in, swap the code for a token. No form. */
export async function agentToken(browser, email) {
  await as(email);
  const reg = await fetch(`${O}/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'test', redirect_uris: ['http://127.0.0.1:9/cb'], token_endpoint_auth_method: 'none' }) }).then((r) => r.json());
  const verifier = b64url(randomBytes(32));
  const q = new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: 'http://127.0.0.1:9/cb', scope: 'mesh', state: 's', code_challenge: b64url(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256' });
  const done = await browser.go(`${O}/authorize?${q}`);
  const loc = done.headers.get('location');
  if (!loc) return { refused: done.status, page: await done.text() };
  const code = new URL(loc).searchParams.get('code');
  const tok = await fetch(`${O}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: 'http://127.0.0.1:9/cb', client_id: reg.client_id, code_verifier: verifier }) }).then((r) => r.json());
  assert.ok(tok.access_token, 'token');
  return tok.access_token;
}

let rpcId = 0;
export async function call(token, name, args = {}) {
  const res = await fetch(`${O}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } }) });
  const j = await res.json();
  if (j.error) throw new Error(JSON.stringify(j.error));
  return { text: j.result.content[0].text, error: Boolean(j.result.isError) };
}
export async function list(token) {
  const res = await fetch(`${O}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: 'tools/list', params: {} }) });
  return (await res.json()).result.tools.map((t) => t.name);
}
export const sql = (q) => JSON.parse(execFileSync('npx', ['wrangler', 'd1', 'execute', 'mesh-v2', '--local', '--json', '--command', q], { encoding: 'utf8' }))[0].results;


