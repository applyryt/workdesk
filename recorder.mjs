#!/usr/bin/env node
// Workdesk recorder.
// Claude Code runs this from hooks (chat start, your message, reply finished, needs permission, chat end).
// It reads ONLY the new part of the chat file (a bookmark per chat), and writes:
//   ~/.workdesk/chats/<id>.json  - one small row per chat (title, folder, status, dates)
//   ~/.workdesk/slim/<id>.jsonl  - the slim copy: your messages, Claude's answers, one line per step
// It never changes a chat. It always exits 0 so it can never break a chat.
//
//   node recorder.mjs hook        (stdin = hook JSON from Claude Code)
//   node recorder.mjs backfill    (read every saved chat once)
//   node recorder.mjs backup      (weekly locked copy of slim copies to Google Drive)
//   node recorder.mjs restore <file> <folder>
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import readline from 'node:readline';
import { randomBytes } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';

const HOME = os.homedir();
const DATA = process.env.WD_HOME || path.join(HOME, '.workdesk');
const PROJ = process.env.WD_PROJECTS || path.join(HOME, '.claude', 'projects');
const CHATS = path.join(DATA, 'chats'), SLIM = path.join(DATA, 'slim'), LOCKS = path.join(DATA, 'locks');
const MAXT = 20000; // longest single message kept in a slim copy

const KEYS = [
  /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}/g, /\bAKIA[0-9A-Z]{16}\b/g, /\bASIA[0-9A-Z]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g, /\bgithub_pat_[A-Za-z0-9_]{30,}\b/g, /\bxox[abposr]-[A-Za-z0-9-]{10,}/g,
  /\bAIza[0-9A-Za-z_-]{30,}\b/g, /\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{10,}\b/g, /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{24,}\b/g,
  /\bwhsec_[A-Za-z0-9]{20,}\b/g, /\bEA[A-Za-z0-9]{40,}\b/g, /\brnd_[A-Za-z0-9]{20,}\b/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /((?:api[_-]?key|secret|password|passwd|token|auth)["']?\s*[:=]\s*["']?)[A-Za-z0-9_\-\/+=.]{16,}/gi,
];
function scrub(s) {
  let t = String(s || '');
  for (const re of KEYS) t = t.replace(re, (m, pre) => (typeof pre === 'string' && pre && m.startsWith(pre) ? pre : '') + '[key hidden]');
  return t;
}
const cut = (s, n) => (s.length > n ? s.slice(0, n) + ' …[cut]' : s);

function mkdirs() { for (const d of [DATA, CHATS, SLIM, LOCKS]) fs.mkdirSync(d, { recursive: true, mode: 0o700 }); }

async function lock(id) {
  const p = path.join(LOCKS, id + '.lock');
  for (let i = 0; i < 100; i++) {
    try { fs.mkdirSync(p); return () => { try { fs.rmdirSync(p); } catch {} }; }
    catch { try { if (Date.now() - fs.statSync(p).mtimeMs > 60000) fs.rmdirSync(p); } catch {} await new Promise(r => setTimeout(r, 100)); }
  }
  return null;
}

function readJSON(p, d) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } }
function writeJSON(p, v) { const t = p + '.' + process.pid + '.tmp'; fs.writeFileSync(t, JSON.stringify(v)); fs.renameSync(t, p); }

const SYS_RE = /^\s*(?:<task-notification>|<system-reminder>|<command-name>|<command-message>|<local-command|Caveat: |\[SYSTEM NOTIFICATION|<bash-|<user-prompt-submit-hook>|<ide_|<pasted_content)/;
function oneLine(b) {
  const i = b.input || {}, n = b.name || 'tool';
  let d = i.description || i.file_path || i.path || i.pattern || i.url || i.query || i.command || i.prompt || i.skill || i.subject || '';
  if (n === 'Edit' || n === 'Write' || n === 'Read') d = i.file_path || d;
  d = String(d).replace(/\s+/g, ' ').trim();
  return scrub(n + (d ? ': ' + d.slice(0, 140) : ''));
}
function userTexts(c) {
  if (typeof c === 'string') return [c];
  if (!Array.isArray(c)) return [];
  return c.filter(b => b && b.type === 'text' && typeof b.text === 'string').map(b => b.text);
}

async function processChat(file, ev) {
  const id = path.basename(file, '.jsonl');
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  const unlock = await lock(id); if (!unlock) return null;
  try {
    const rowP = path.join(CHATS, id + '.json');
    const row = readJSON(rowP, null) || { id, file, title: '', firstPrompt: '', cwd: '', startedAt: null, lastAt: null, offset: 0, days: {}, nYou: 0, nClaude: 0, nSteps: 0, status: 'unknown' };
    row.file = file;
    let st; try { st = fs.statSync(file); } catch { st = null; }
    const out = [];
    if (st && st.size > row.offset) {
      // read whole lines from the bookmark on
      const stream = fs.createReadStream(file, { start: row.offset });
      let pos = row.offset, buf = '';
      const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
      // readline drops the newline; track bytes ourselves
      for await (const line of rl) {
        const bytes = Buffer.byteLength(line, 'utf8') + 1;
        if (pos + bytes > st.size) break; // last line not finished yet
        pos += bytes;
        if (!line) continue;
        let o; try { o = JSON.parse(line); } catch { continue; }
        handle(o, row, out);
      }
      row.offset = Math.min(pos, st.size);
      void buf;
    }
    if (out.length) fs.appendFileSync(path.join(SLIM, id + '.jsonl'), out.map(x => JSON.stringify(x)).join('\n') + '\n', { mode: 0o600 });
    // status from the event
    const now = new Date().toISOString();
    if (ev && ev.hook_event_name) {
      const e = ev.hook_event_name;
      if (ev.cwd && !row.cwd) row.cwd = ev.cwd;
      if (e === 'UserPromptSubmit') { row.status = 'working'; row.statusAt = now; }
      else if (e === 'Stop') { row.status = 'waiting'; row.statusAt = now; row.perm = null; }
      else if (e === 'Notification') {
        const m = String(ev.message || '');
        if (/permission|approve|allow/i.test(m)) { row.status = 'permission'; row.perm = scrub(m).slice(0, 300); row.statusAt = now; }
        else if (/waiting for your input|idle/i.test(m)) { if (row.status !== 'permission') { row.status = 'waiting'; row.statusAt = now; } }
      }
      else if (e === 'SessionStart') { row.status = row.status === 'unknown' ? 'started' : row.status; row.liveAt = now; row.ended = null; }
      else if (e === 'SessionEnd') { row.ended = now; row.endReason = String(ev.reason || ''); }
      row.lastEvent = e; row.lastEventAt = now;
    } else if (row.status === 'unknown' || ev === 'backfill') {
      row.status = row.lastRole === 'claude' ? 'waiting' : row.lastRole === 'you' ? 'stopped' : 'unknown';
    }
    // does the last answer ask something?
    const lc = String(row.lastClaude || '');
    row.asks = !!(row.pendingAsk || /\?\s*(?:\*\*)?\s*$/.test(lc.trim().split('\n').filter(Boolean).slice(-3).join(' ')) || /\?\s*\n?[^?\n]{0,80}$/.test(lc.slice(-400)));
    writeJSON(rowP, row);
    return row;
  } finally { unlock(); }
}

function handle(o, row, out) {
  const t = o.type, at = o.timestamp || null;
  if (o.isSidechain === true) return;
  if (at) { if (!row.startedAt) row.startedAt = at; row.lastAt = at; }
  if (o.cwd && !row.cwd) row.cwd = o.cwd;
  if (o.entrypoint) row.entrypoint = o.entrypoint;
  if (t === 'ai-title' && o.aiTitle) { row.title = scrub(String(o.aiTitle)).slice(0, 120); return; }
  if ((t === 'custom-title' || t === 'summary') && (o.customTitle || o.summary)) { row.name = scrub(String(o.customTitle || o.summary)).slice(0, 120); return; }
  if (t === 'system' && o.subtype === 'compact_boundary') { out.push({ t: 'compact', at }); return; }
  const m = o.message || {}, c = m.content;
  if (t === 'user') {
    if (o.isMeta) return;
    if (o.isCompactSummary) { out.push({ t: 'compact', at }); return; }
    if (Array.isArray(c) && c.some(b => b && b.type === 'tool_result')) {
      if (row.pendingAsk && c.some(b => b && b.type === 'tool_result' && b.tool_use_id === row.pendingAsk.toolId)) row.pendingAsk = null;
      return;
    }
    for (const x of userTexts(c)) {
      const s = String(x).trim(); if (!s) continue;
      const sys = SYS_RE.test(s);
      out.push({ t: sys ? 'sys' : 'you', x: cut(scrub(s), sys ? 600 : MAXT), at });
      if (!sys) {
        row.nYou++; row.lastRole = 'you'; row.lastYou = cut(scrub(s), 400); row.lastYouAt = at;
        if (!row.firstPrompt) row.firstPrompt = cut(scrub(s), 400);
        if (at) { const d = at.slice(0, 10); row.days[d] = (row.days[d] || 0) + 1; }
      }
    }
    return;
  }
  if (t === 'assistant' && Array.isArray(c)) {
    for (const b of c) {
      if (!b || typeof b !== 'object') continue;
      if (b.type === 'text' && b.text && b.text.trim()) {
        const s = scrub(b.text.trim());
        out.push({ t: 'c', x: cut(s, MAXT), at }); row.nClaude++; row.lastRole = 'claude'; row.lastClaude = s.slice(-1500); row.lastClaudeAt = at;
      } else if (b.type === 'tool_use') {
        row.nSteps++;
        if (b.name === 'AskUserQuestion') {
          const qs = (b.input && b.input.questions) || [];
          row.pendingAsk = { toolId: b.id, at, questions: qs.slice(0, 4).map(q => ({ q: scrub(String(q.question || '')).slice(0, 400), options: (q.options || []).slice(0, 4).map(op => scrub(String(op.label || '')).slice(0, 80)), multi: !!q.multiSelect })) };
          out.push({ t: 'ask', x: row.pendingAsk.questions.map(q => q.q).join('\n'), at });
        } else out.push({ t: 'tool', x: oneLine(b), at });
      }
    }
  }
}

async function readStdin() {
  return new Promise(r => { let s = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', d => (s += d)); process.stdin.on('end', () => r(s)); setTimeout(() => r(s), 3000); });
}

async function hook() {
  const raw = await readStdin();
  let ev = {}; try { ev = JSON.parse(raw || '{}'); } catch {}
  let file = ev.transcript_path;
  if (!file && ev.session_id) {
    for (const d of fs.readdirSync(PROJ)) { const f = path.join(PROJ, d, ev.session_id + '.jsonl'); if (fs.existsSync(f)) { file = f; break; } }
  }
  if (!file) return;
  await processChat(file, ev);
}

async function backfill() {
  const t0 = Date.now(); let n = 0;
  const dirs = fs.readdirSync(PROJ).filter(d => { try { return fs.statSync(path.join(PROJ, d)).isDirectory(); } catch { return false; } });
  for (const d of dirs) for (const f of fs.readdirSync(path.join(PROJ, d))) {
    if (!f.endsWith('.jsonl')) continue;
    await processChat(path.join(PROJ, d, f), 'backfill'); n++;
  }
  console.log(`read ${n} chats in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}

// ---------- weekly locked copy to Google Drive ----------
function keychainPass(create) {
  try { return execFileSync('security', ['find-generic-password', '-s', 'workdesk-backup', '-a', 'backup', '-w'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch {
    if (!create) throw new Error('no backup password in Keychain (workdesk-backup)');
    const p = [...randomBytes(24)].map(b => 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'[b % 57]).join('');
    execFileSync('security', ['add-generic-password', '-s', 'workdesk-backup', '-a', 'backup', '-w', p, '-U']);
    return p;
  }
}
function driveDir() {
  const base = path.join(HOME, 'Library', 'CloudStorage');
  const g = fs.readdirSync(base).find(d => d.startsWith('GoogleDrive-'));
  if (!g) throw new Error('Google Drive folder not found');
  const d = path.join(base, g, 'My Drive', 'Workdesk backups');
  fs.mkdirSync(d, { recursive: true });
  return d;
}
async function backup() {
  const pass = keychainPass(true), dir = driveDir();
  const day = new Date().toISOString().slice(0, 10);
  const out = path.join(dir, `workdesk-${day}.tgz.enc`);
  const tar = spawnSync('tar', ['-czf', '-', '-C', DATA, 'slim', 'chats', ...(fs.existsSync(path.join(DATA, 'desk.json')) ? ['desk.json'] : [])], { maxBuffer: 1 << 30 });
  if (tar.status !== 0) throw new Error('tar failed: ' + tar.stderr);
  const enc = spawnSync('openssl', ['enc', '-aes-256-cbc', '-pbkdf2', '-iter', '200000', '-salt', '-pass', 'env:WD_PASS', '-out', out], { input: tar.stdout, env: { ...process.env, WD_PASS: pass } });
  if (enc.status !== 0) throw new Error('openssl failed: ' + enc.stderr);
  // keep the newest 8 weekly copies (only files this script made)
  const mine = fs.readdirSync(dir).filter(f => /^workdesk-\d{4}-\d\d-\d\d\.tgz\.enc$/.test(f)).sort();
  for (const f of mine.slice(0, Math.max(0, mine.length - 8))) fs.rmSync(path.join(dir, f));
  const sz = fs.statSync(out).size;
  fs.writeFileSync(path.join(DATA, 'last-backup.json'), JSON.stringify({ at: new Date().toISOString(), file: out, bytes: sz }));
  console.log(`backup ${out} ${(sz / 1e6).toFixed(1)} MB`);
}
function restore(file, to) {
  const pass = keychainPass(false);
  fs.mkdirSync(to, { recursive: true });
  const dec = spawnSync('openssl', ['enc', '-d', '-aes-256-cbc', '-pbkdf2', '-iter', '200000', '-pass', 'env:WD_PASS', '-in', file], { env: { ...process.env, WD_PASS: pass }, maxBuffer: 1 << 30 });
  if (dec.status !== 0) throw new Error('could not unlock: ' + dec.stderr);
  const x = spawnSync('tar', ['-xzf', '-', '-C', to], { input: dec.stdout });
  if (x.status !== 0) throw new Error('tar failed: ' + x.stderr);
  console.log('restored into ' + to);
}

const mode = process.argv[2];
try {
  mkdirs();
  if (mode === 'hook') await hook();
  else if (mode === 'backfill') await backfill();
  else if (mode === 'backup') await backup();
  else if (mode === 'restore') restore(process.argv[3], process.argv[4]);
  else console.log('usage: recorder.mjs hook|backfill|backup|restore <file> <folder>');
} catch (e) {
  try { fs.appendFileSync(path.join(DATA, 'errors.log'), new Date().toISOString() + ' ' + mode + ' ' + (e && e.stack || e) + '\n'); } catch {}
  if (mode !== 'hook') { console.error(String(e && e.message || e)); process.exitCode = 1; }
}
if (mode === 'hook') process.exitCode = 0;
