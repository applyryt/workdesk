// Test server for the Workdesk page: serves desk/index.html with a stand-in Mac app (fake Claude runs) and a
// stand-in for the desk's saved data that a "Mac" page and a "phone" page share. Never touches real chats:
// it works on made-up chats in a fake home (FAKE_HOME, see fixtures.mjs) and only runs `bridge.mjs index` and `bridge.mjs tail`.
//   FAKE_HOME=/private/tmp/x/home PORT=47811 node test/server.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PAGE = path.join(HERE, '..', 'desk', 'index.html');
const STUB = path.join(HERE, 'stub.js');
const FAKE = process.env.FAKE_HOME;
const PORT = +(process.env.PORT || 47811);
if (!FAKE || !fs.existsSync(path.join(FAKE, '.workdesk'))) { console.error('FAKE_HOME with a .workdesk folder is needed'); process.exit(1); }
const BRIDGE = path.join(FAKE, 'workdesk/bridge.mjs');
const NODES = ['/usr/local/bin/node', '/opt/homebrew/bin/node'];
const HOOK = "window.__T={byId,get RUN(){return RUN},get cur(){return cur},get chats(){return chats},get META(){return META},get PH(){return PH},get PV(){return PV},get view(){return view},get PICS(){return PICS},get closed(){return closed},openChat:id=>openChat(id),needs:()=>needs(),lvl:c=>lvl(c),get AL(){return AL},get JUMP(){return JUMP},get HLP(){return HLP},refreshLive:()=>refreshLive(),setWait:(i,o)=>setWait(i,o),md:t=>md(t),get DL(){return DL},get ST(){return ST},get SU(){return SU},get sel(){return sel},PS:()=>PS(),showCase:(a,b)=>showCase(a,b)};\n";
const db = { v: 1, docs: {}, writes: {} };
const blobs = {};   // stand-in for uploaded photos (assets)
let blobN = 0;

const inFake = p => { const r = path.resolve(String(p || '')); return r === FAKE || r.startsWith(FAKE + path.sep); };
const body = req => new Promise(res => { let b = ''; req.on('data', c => (b += c)); req.on('end', () => { try { res(JSON.parse(b || '{}')); } catch { res({}); } }); });
const send = (res, code, obj, type = 'application/json') => { res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' }); res.end(type === 'application/json' ? JSON.stringify(obj) : obj); };

function page(mode) {
  let s = fs.readFileSync(PAGE, 'utf8');
  const stub = fs.readFileSync(STUB, 'utf8').replace('__MODE__', JSON.stringify(mode)).replace('__HOME__', JSON.stringify(FAKE));
  s = s.replace('<head>', '<head><script>' + stub + '</script>');
  const a = 'const HOT=window.claude&&window.claude.hot;';
  if (!s.includes(a)) throw new Error('hook anchor missing');
  return s.replace(a, HOOK + a);
}
function runBridge(args) {
  return new Promise(res => execFile(process.execPath, [BRIDGE, ...args], { env: { ...process.env, HOME: FAKE, WD_HOME: path.join(FAKE, '.workdesk') }, maxBuffer: 20e6, timeout: 30000 },
    (e, stdout, stderr) => res({ code: e ? (e.code || 1) : 0, stdout, stderr })));
}

http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x');
    if (req.method === 'GET' && (u.pathname === '/mac' || u.pathname === '/phone')) return send(res, 200, page(u.pathname.slice(1)), 'text/html; charset=utf-8');
    // the page as a plain web page (no Claude app): it shows the sample chats
    if (req.method === 'GET' && u.pathname === '/plain') { const s = fs.readFileSync(PAGE, 'utf8'), k = 'const HOT=window.claude&&window.claude.hot;'; return send(res, 200, s.replace(k, HOOK + k), 'text/html; charset=utf-8'); }
    if (u.pathname === '/api/db' && req.method === 'GET') return send(res, 200, db);
    if (req.method === 'GET' && u.pathname.startsWith('/_blob/')) { const x = blobs[decodeURIComponent(u.pathname.slice(7))]; if (!x) return send(res, 404, { err: 'no such asset' }); res.writeHead(200, { 'content-type': x.type }); return res.end(x.buf); }
    const b = await body(req);
    if (u.pathname === '/api/db') {
      if (b.op === 'set') db.docs[b.p] = b.data; else if (b.op === 'delete') delete db.docs[b.p];
      db.writes[b.p] = (db.writes[b.p] || 0) + 1;
      db.v++; return send(res, 200, { ok: true });
    }
    if (u.pathname === '/api/asset') {
      if (b.op === 'upload') { const id = 'asset' + (++blobN) + 'x' + Date.now().toString(36); const buf = Buffer.from(String(b.b64 || ''), 'base64'); blobs[id] = { type: String(b.type || ''), buf }; return send(res, 200, { id, url: '/_blob/' + id, sizeBytes: buf.length, contentType: String(b.type || '') }); }
      if (b.op === 'delete') { delete blobs[String(b.id)]; return send(res, 200, { ok: true }); }
      if (b.op === 'list') return send(res, 200, { n: Object.keys(blobs).length, assets: Object.keys(blobs) });
      return send(res, 200, { err: 'unknown op' });
    }
    if (u.pathname === '/api/fs') {
      const p = path.resolve(String(b.p || ''));
      if (b.op === 'exists') return send(res, 200, { v: (inFake(p) || NODES.includes(p)) && fs.existsSync(p) });
      if (!inFake(p)) return send(res, 200, { err: 'outside the test home: ' + p });
      if (b.op === 'read') { try { return send(res, 200, { v: fs.readFileSync(p, 'utf8') }); } catch (e) { return send(res, 200, { err: e.message }); } }
      if (b.op === 'write') { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, String(b.data)); return send(res, 200, { ok: true }); }
      if (b.op === 'writeb64') { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, Buffer.from(String(b.data), 'base64')); return send(res, 200, { ok: true }); }
      if (b.op === 'rename') { if (!inFake(b.q)) return send(res, 200, { err: 'outside' }); fs.renameSync(p, path.resolve(b.q)); return send(res, 200, { ok: true }); }
      if (b.op === 'mkdir') { fs.mkdirSync(p, { recursive: true }); return send(res, 200, { ok: true }); }
      if (b.op === 'rm') { try { fs.rmSync(p, { force: true }); } catch {} return send(res, 200, { ok: true }); }
      return send(res, 200, { err: 'unknown op' });
    }
    if (u.pathname === '/api/exec') {
      const cmd = String(b.cmd || '');
      const q = s => "'" + s + "'";
      const pre = NODES.map(n => q(n) + ' ' + q(BRIDGE) + ' ');
      const head = pre.find(p => cmd.startsWith(p));
      if (head) {
        const rest = cmd.slice(head.length);
        if (rest === 'index') return send(res, 200, await runBridge(['index']));
        const m = /^tail --id '([0-9a-f-]{36})' --n (\d{1,3})$/.exec(rest);
        if (m) return send(res, 200, await runBridge(['tail', '--id', m[1], '--n', m[2]]));
        const hm = /^helpers --id '([0-9a-f-]{36})'(?: --task '([\w-]{1,80})')?$/.exec(rest);
        if (hm) return send(res, 200, await runBridge(['helpers', '--id', hm[1], ...(hm[2] ? ['--task', hm[2]] : [])]));
      }
      return send(res, 200, { code: 1, stdout: '', stderr: 'the test server refuses: ' + cmd.slice(0, 120) });
    }
    send(res, 404, { err: 'not found' });
  } catch (e) { send(res, 500, { err: String(e && e.stack || e) }); }
}).listen(PORT, '127.0.0.1', () => console.log('test server on ' + PORT));
