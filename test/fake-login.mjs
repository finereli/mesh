// A stand-in for login.finereli.com in local tests. POST /as {email} picks who the next sign-in is.
// /start redirects straight back with a code; /exchange returns that person and a stable key version 2.
// It also stands in for Resend (POST /emails records a message, GET /sent lists them) and for a push service
// and for webhook endpoints (any method to /hook/<name> records it, GET /hooks lists; /hook/fail* answers 500,
// /hook/redirect a 302) (POST /push/<device> records the delivery's headers and size, GET /pushed lists them; /push/gone answers 410).
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
let who = 'eli@example.com';
const codes = new Map();
const sent = [];
const pushed = [];
const hooks = [];
const issues = [];
const comments = [];
const server = createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/as') { let b = ''; for await (const c of req) b += c; who = JSON.parse(b).email; return res.end('ok'); }
  if (u.pathname === '/emails') { let b = ''; for await (const c of req) b += c; sent.push({ auth: req.headers.authorization, ...JSON.parse(b) }); res.setHeader('content-type', 'application/json'); return res.end('{"id":"e"}'); }
  if (u.pathname.startsWith('/push/')) {
    let n = 0; for await (const c of req) n += c.length;
    pushed.push({ device: u.pathname.slice(6), encoding: req.headers['content-encoding'], auth: (req.headers.authorization ?? '').slice(0, 6), urgency: req.headers.urgency, bytes: n });
    res.writeHead(u.pathname === '/push/gone' ? 410 : 201); return res.end();
  }
  if (u.pathname.startsWith('/hook/')) {
    let b = ''; for await (const c of req) b += c;
    const name = u.pathname.slice(6);
    hooks.push({ name, method: req.method, headers: req.headers, body: b });
    if (name === 'redirect') { res.writeHead(302, { location: 'http://127.0.0.1:8799/hook/redirected' }); return res.end(); }
    if (name.startsWith('fail')) { res.writeHead(500); return res.end('broken'); }
    res.setHeader('content-type', 'application/json'); return res.end('{"woken":true}');
  }
  // GitHub: opening an issue, commenting on one. GET /issues lists both.
  const gh = u.pathname.match(/^\/repos\/finereli\/mesh\/issues(?:\/(\d+)\/comments)?$/);
  if (gh) {
    let b = ''; for await (const c of req) b += c;
    (gh[1] ? comments : issues).push({ auth: req.headers.authorization, on: gh[1], ...JSON.parse(b) });
    res.writeHead(201, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ number: issues.length, html_url: `https://github.com/finereli/mesh/issues/${issues.length}` }));
  }
  if (u.pathname === '/issues') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ issues, comments })); }
  if (u.pathname === '/hooks') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify(hooks)); }
  if (u.pathname === '/pushed') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify(pushed)); }
  if (u.pathname === '/sent') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify(sent)); }
  if (u.pathname === '/start') {
    const code = Math.random().toString(36).slice(2);
    codes.set(code, who);
    const ret = new URL(u.searchParams.get('return'));
    ret.searchParams.set('finereli_code', code);
    res.writeHead(302, { location: ret.toString() }); return res.end();
  }
  if (u.pathname === '/exchange') {
    let b = ''; for await (const c of req) b += c;
    const { code, keyVersion } = JSON.parse(b);
    const email = codes.get(code); codes.delete(code);
    if (!email) { res.writeHead(400); return res.end('{"error":"invalid_code"}'); }
    const sub = 'sub-' + email.split('@')[0];
    const key = createHash('sha256').update('k2:' + sub).digest('base64url');
    res.setHeader('content-type', 'application/json');
    return res.end(JSON.stringify({ token: 't', user: { sub, email, name: email.split('@')[0].replace(/^./, (c) => c.toUpperCase()) + ' Test' }, key, keyVersion }));
  }
  res.writeHead(404); res.end();
});
// Tests pause for seconds between calls (sql via wrangler); Node's 5s default closes sockets clients still reuse.
server.keepAliveTimeout = 120_000;
server.listen(Number(process.env.PORT || 8799), () => console.log('fake login on', process.env.PORT || 8799));
