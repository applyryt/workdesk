#!/usr/bin/env node
// Workdesk bridge — the desk's Mac app runs this to see your Claude chats and talk to them.
//
//   node bridge.mjs index                         write ~/.workdesk/index.json (every chat + which are open right now)
//   node bridge.mjs send --id <chat> [--force]    send the text on stdin to that chat; prints one JSON line per event
//        [--mode plan|manual|acceptEdits] [--model opus|sonnet|haiku|fable]   this one reply only (default: your settings)
//        [--before-at <iso> --before-text <text> [--undo-files]]   edit an earlier message: a copy of the chat from just before that
//                                                   (--undo-files: first put files Claude changed since then back, like VS Code's rewind)
//                                                   message of yours gets the text on stdin instead (files stay as they are)
//   node bridge.mjs send --id <new uuid> --new --cwd <folder> --name <title>     start a new chat with the text on stdin
//        (a message goes to that chat's kept-running Claude, started like a VS Code tab; --force sends even when a VS Code tab has
//         the chat open, which --ask-if-vscode refuses otherwise; WD_KEEP=off = the old way, a new Claude for every message)
//   node bridge.mjs keeper --id <chat> --cwd <folder> [--new --name <title>] [--mode …] [--model …]   (send starts this) keeps
//                                                 one Claude running for that chat (~/.workdesk/live/); closes after an hour idle
//   node bridge.mjs release --id <chat>           the desk closed that chat: its kept Claude closes (after the reply it is on)
//   node bridge.mjs attach --id <chat>            follow a reply that is still running (after the desk reloads)
//   node bridge.mjs stop --id <chat>              stop the reply that is running in that chat
//   node bridge.mjs terminal --id <chat>          open that chat in Terminal (for steps that need your OK)
//   node bridge.mjs vscode --id <chat> [--prompt <text>]   open that chat fresh in VS Code (its own folder first), with everything in it,
//                                                 and the message typed in (not sent) when --prompt is given;
//                                                 refused when a VS Code tab already holds it (that tab can't refresh)
//   node bridge.mjs stt --file ~/.workdesk/voice/<x>.webm   your voice → text with Whisper on this Mac; the recording is deleted after
//   node bridge.mjs stt-serve                     keep Whisper loaded while the mic is used (stt_server.py), so words show while you speak
//   node bridge.mjs tail --id <chat> [--n 40]     the last messages of a chat from its slim copy (keys already hidden), for the phone view
//   node bridge.mjs perm-mcp --chat <chat>        (Claude Code starts this) a step that needs your OK waits here until you press
//                                                 Allow or Don't allow in the desk (~/.workdesk/asks/); it waits until you answer, like VS Code
//
// It only reads the recorder's rows and Claude Code's own session files; it never edits a chat's history.
// Chats run with your normal Claude Code settings (auto mode, your hooks, your always-ask list).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';
import crypto from 'node:crypto';

const HOME = os.homedir();
const HERE = path.dirname(fileURLToPath(import.meta.url));   // the folder Workdesk is installed in
const DATA = process.env.WD_HOME || path.join(HOME, '.workdesk');
const CHATS = path.join(DATA, 'chats');
const SESS = path.join(HOME, '.claude', 'sessions');
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Same key patterns as recorder.mjs, so keys never reach the desk.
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
function readJSON(p, d) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } }
function writeJSON(p, v) { const t = p + '.' + process.pid + '.tmp'; fs.writeFileSync(t, JSON.stringify(v)); fs.renameSync(t, p); }
function out(o) { process.stdout.write(JSON.stringify(o) + '\n'); }
function args(list) {
  const a = {};
  for (let i = 0; i < list.length; i++) {
    const k = list[i]; if (!k.startsWith('--')) continue;
    const n = list[i + 1]; if (n === undefined || n.startsWith('--')) a[k.slice(2)] = true; else { a[k.slice(2)] = n; i++; }
  }
  return a;
}

// The newest Claude Code on this Mac (the VS Code extension ships the newest one).
function cmpV(a, b) { for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i]; return 0; }
function claudeBin() {
  const found = [];
  const ext = path.join(HOME, '.vscode', 'extensions');
  try {
    for (const n of fs.readdirSync(ext)) {
      const m = /^anthropic\.claude-code-(\d+)\.(\d+)\.(\d+)/.exec(n); if (!m) continue;
      const b = path.join(ext, n, 'resources', 'native-binary', 'claude');
      if (fs.existsSync(b)) found.push({ v: [+m[1], +m[2], +m[3]], b });
    }
  } catch {}
  found.sort((x, y) => cmpV(y.v, x.v));
  if (found[0]) return found[0].b;
  for (const p of [path.join(HOME, '.local/bin/claude'), '/usr/local/bin/claude', '/opt/homebrew/bin/claude', path.join(HOME, '.npm-global/bin/claude')]) if (fs.existsSync(p)) return p;
  return null;
}

// Apps opened from the Dock get a short PATH; chats need your normal one (git, node, npm, python…).
function userPath() {
  const cache = path.join(DATA, 'path.txt');
  try { if (Date.now() - fs.statSync(cache).mtimeMs < 86400e3) return fs.readFileSync(cache, 'utf8').trim(); } catch {}
  let p = '';
  try {
    const o = execFileSync('/bin/zsh', ['-ilc', 'printf "__P__%s__P__" "$PATH"'], { timeout: 8000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    p = (/__P__([\s\S]*?)__P__/.exec(o) || [])[1] || '';
  } catch {}
  const base = ['/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin', path.join(HOME, '.local/bin'), path.join(HOME, '.npm-global/bin')];
  const all = [...new Set([...p.split(':'), ...String(process.env.PATH || '').split(':'), ...base].filter(Boolean))].join(':');
  try { fs.mkdirSync(DATA, { recursive: true, mode: 0o700 }); fs.writeFileSync(cache, all); } catch {}
  return all;
}
function runEnv() { const e = childEnv(); if (PAGES) e.CLAUDE_CODE_ENTRYPOINT = 'desktop'; return e; }
function childEnv() {
  const e = { ...process.env };
  for (const k of Object.keys(e)) if (k.startsWith('ELECTRON_') || k === 'CLAUDECODE' || k === 'CLAUDE_CODE_ENTRYPOINT' || k === 'CLAUDE_CODE_SSE_PORT') delete e[k];
  e.PATH = userPath(); e.HOME = HOME; e.SHELL = e.SHELL || '/bin/zsh'; e.LANG = e.LANG || 'en_US.UTF-8';
  return e;
}

// Chats open right now (VS Code tabs, terminals, desk runs), by chat id.
function liveSessions() {
  const m = {};
  let names = [];
  try { names = fs.readdirSync(SESS); } catch { return m; }
  const own = new Set(keepers().map(s => s.cpid));   // the desk's own kept-running Claudes are not "another window"
  for (const n of names) {
    if (!n.endsWith('.json')) continue;
    const d = readJSON(path.join(SESS, n), null);
    if (!d || !d.sessionId || !d.pid || own.has(d.pid)) continue;
    try { process.kill(d.pid, 0); } catch (e) { if (e.code !== 'EPERM') continue; }
    const prev = m[d.sessionId];
    const at = d.statusUpdatedAt || d.updatedAt || d.startedAt || 0;
    if (prev && prev.at > at) continue;
    m[d.sessionId] = { pid: d.pid, status: d.status || '', kind: d.kind || '', entry: d.entrypoint || '', at };
  }
  return m;
}

function index() {
  const t0 = Date.now();
  const live = liveSessions();
  const rows = [];
  let names = [];
  try { names = fs.readdirSync(CHATS); } catch {}
  for (const n of names) {
    if (!n.endsWith('.json')) continue;
    const r = readJSON(path.join(CHATS, n), null);
    if (!r || !r.id) continue;
    rows.push({
      id: r.id, title: r.title || '', name: r.name || '', first: String(r.firstPrompt || '').slice(0, 300), cwd: r.cwd || '',
      startedAt: r.startedAt || '', lastAt: r.lastAt || '', status: r.status || '', statusAt: r.statusAt || '', perm: r.perm || '', asks: !!r.asks,
      pendingAsk: r.pendingAsk || null, lastYou: String(r.lastYou || '').slice(0, 400), lastYouAt: r.lastYouAt || '',
      lastClaude: r.lastClaude || '', lastClaudeAt: r.lastClaudeAt || '', nYou: r.nYou | 0, nClaude: r.nClaude | 0, nSteps: r.nSteps | 0,
      lastRole: r.lastRole || '', days: r.days || {}, ended: r.ended || null, endReason: r.endReason || '', entry: r.entrypoint || '', lastEvent: r.lastEvent || '',
      lastEventAt: r.lastEventAt || '', has: !!(r.file && fs.existsSync(r.file)), live: live[r.id] || null,
    });
  }
  const runs = sweepRuns();
  for (const r of rows) if (runs[r.id]) r.run = runs[r.id];
  const ks = keepers(), bgs = {}, kept = new Set(ks.map(k => k.id));
  for (const k of ks) if (Array.isArray(k.bg) && k.bg.length) bgs[k.id] = { run: k.bgRun | 0, all: k.bg.length, self: !!k.self };
  for (const r of rows) {
    if (bgs[r.id]) r.bg = bgs[r.id];
    if (kept.has(r.id)) r.kept = true;   // the desk's own kept Claude runs this chat: a step waiting for your OK is in the desk, not another window
    // a Claude still running for this chat, with background steps from its last reply that have not reported back yet:
    // it writes again by itself when they finish, so the chat is not "finished" (read from the chat's file: works for any Claude)
    if (!(r.run && r.run.running)) { const w = liveAsks(r.id); if (w.length) r.okw = { n: w.length, what: String(w[0].what || '').slice(0, 300), tool: w[0].tool || '', at: w[0].at || '' }; }
    if (!(r.bg && r.bg.run) && (kept.has(r.id) || r.live)) { try { const f = chatFile(r.id), b = f && openBg(f, r.lastYouAt); if (b) r.bgf = b; } catch {} }
  }
  const bin = claudeBin();
  fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
  writeJSON(path.join(DATA, 'index.json'), { v: 1, at: new Date().toISOString(), home: HOME, bin: !!bin, rows });
  out({ ok: true, n: rows.length, live: Object.keys(live).length, bin: !!bin, ms: Date.now() - t0 });
}

// background steps (commands run in the background, background helpers) Claude started since your last message, not yet reported back
function openBg(file, sinceIso) {
  const txt = tailOf(file, 4 << 20); if (!txt) return null;
  const since = (Date.parse(sinceIso || 0) || 0) - 2000, now = Date.now(), open = new Map(), done = new Set();
  for (const line of txt.split('\n')) {
    if (line.includes('task-notification')) for (const m of line.matchAll(/<task-id>([\w-]+)<\/task-id>/g)) done.add(m[1]);
    if (line.includes('"TaskStop"') || line.includes('"KillShell"')) for (const m of line.matchAll(/"(?:task_id|shell_id)":"([\w-]+)"/g)) done.add(m[1]);
    if (!line.includes('"tool_result"') || !/running in background with ID: |Async agent launched/.test(line)) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type !== 'user' || o.isSidechain || !o.message || !Array.isArray(o.message.content)) continue;
    const at = Date.parse(o.timestamp || 0) || 0;
    for (const b of o.message.content) {
      if (!b || b.type !== 'tool_result') continue;
      const t = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map(x => (x && x.text) || '').join(' ') : '';
      let m = /running in background with ID: ([\w-]+)/.exec(t); if (m) { open.set(m[1], { kind: 'cmd', at }); continue; }
      m = /Async agent launched[\s\S]*?agentId: ([\w-]+)/.exec(t); if (m) open.set(m[1], { kind: 'agent', at });
    }
  }
  let n = 0, agents = 0, first = 0;
  for (const [k, v] of open) {
    if (done.has(k) || v.at < since || now - v.at > 6 * 3600e3) continue;
    if (v.kind === 'agent' && readJSON(path.join(file.replace(/\.jsonl$/, ''), 'subagents', 'agent-' + k + '.meta.json'), {}).finished) continue;
    n++; if (v.kind === 'agent') agents++; if (!first || v.at < first) first = v.at;
  }
  return n ? { n, agents, at: new Date(first).toISOString() } : null;
}
function readStdin() {
  return new Promise(res => { let s = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', d => s += d); process.stdin.on('end', () => res(s)); process.stdin.on('error', () => res(s)); });
}
function stepLine(b) {
  const i = b.input || {}, n = b.name || 'step';
  const pick = i.description || i.command || i.file_path || i.path || i.pattern || i.query || i.url || i.prompt || i.skill || '';
  return scrub(n + (pick ? ': ' + String(pick).replace(/\s+/g, ' ').slice(0, 140) : ''));
}

const RUNS = path.join(DATA, 'runs');
const sleep = ms => new Promise(r => setTimeout(r, ms));

// A reply sent from the desk runs outside VS Code, so Claude has no claude.ai page tools in it (VS Code supplies those
// itself). This tells Claude so, and how to hand that one step back: the desk turns the last line into
// a "Finish in VS Code" button that opens the chat with the message typed in.
// Page tools: Claude Code connects the claude.ai page tools (claude-artifacts) by itself only when it is told it runs in an app
// (CLAUDE_CODE_ENTRYPOINT claude-vscode / claude-jetbrains / desktop). Desk replies say "desktop" (the desk lives in the
// Claude desktop app; the desk treats only claude-vscode as a VS Code tab). Undocumented: WD_PAGES=off goes back to the old way.
const PAGES = process.env.WD_PAGES !== 'off';
const DESK_NOTE = PAGES
  ? "This reply was sent from the user's Workdesk app on the Mac (outside VS Code). Work as usual. The claude.ai page tools (mcp__claude-artifacts__*: making, updating and reading artifact pages, their saved data and comments) should be among your tools; load them with ToolSearch when you need them. " +
    "Steps that need the user's OK wait in the desk until the user answers. Deleting a claude.ai page cannot be done from here (it needs a confirm box only VS Code shows). " +
    "Only if a step needs those page tools and they are really not there, a tool says it needs user interaction, or the step truly needs the VS Code window itself (its editor, open files or selection): finish everything else, then make the very last line of your reply exactly: " +
    "NEEDS VS CODE: <the message the user should send in VS Code to finish that step, in plain words, on one line>. The desk turns that line into a Finish in VS Code button."
  : "This reply was sent from the user's Workdesk app on the Mac, so it runs outside VS Code. " +
  "The claude.ai page tools (mcp__claude-artifacts__*: making, updating or reading artifact pages and their saved data, including the user's answers on review pages) are NOT available in this run, and there is no other way to reach them from here. " +
  "Do every other part of the work as usual. If a step needs those tools, don't look for another way: finish everything else, then make the very last line of your reply exactly: " +
  "NEEDS VS CODE: <the message the user should send in VS Code to finish that step, in plain words, on one line>. The desk turns that line into a Finish in VS Code button. " +
  "The desk itself is the one exception: to change the desk, edit " + path.join(HERE, 'desk', 'index.html') + " (and bridge.mjs if needed), test it with node test/run.mjs, and tell the user to press Update the desk in the desk app; that needs no VS Code.";
function alive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }
function rmq(p) { try { fs.unlinkSync(p); } catch {} }

// The last answer of Claude's before a message of yours (found by its time, checked by its first words) in the chat's
// own file: Claude Code can resume a chat "at" an answer, and with --fork-session that makes a copy from there.
function rewindPoint(row, at, text) {
  const f = row && row.file;
  if (!f || !fs.existsSync(f)) return { ok: false, x: 'The desk could not find this chat\u2019s file, so it can\u2019t edit an earlier message.' };
  const want = Date.parse(at); if (!want) return { ok: false, x: 'That message has no time on it.' };
  const norm = t => String(t || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const lines = fs.readFileSync(f, 'utf8').split('\n');
  const by = new Map(); let hit = null, best = 3000;
  for (const ln of lines) {
    if (!ln.trim()) continue; let o; try { o = JSON.parse(ln); } catch { continue; }
    if (!o.uuid) continue; by.set(o.uuid, o);
    if (o.type !== 'user' || !o.message) continue;
    const c = o.message.content, txt = typeof c === 'string' ? c : Array.isArray(c) ? c.filter(b => b && b.type === 'text').map(b => b.text).join(' ') : '';
    if (!txt || (Array.isArray(c) && c.some(b => b && b.type === 'tool_result'))) continue;
    const d = Math.abs(Date.parse(o.timestamp || 0) - want);
    // a VS Code message can carry extra blocks (the open file, a selection) before your words, so look anywhere in it
    const hay = String(txt).replace(/\s+/g, ' '), key = norm(text).slice(0, 40);
    if (d <= best && (!text || hay.includes(key) || norm(text).startsWith(norm(txt).slice(0, 40)))) { best = d; hit = o; }
  }
  if (!hit) return { ok: false, x: 'The desk could not find that message in the chat, so nothing was changed.' };
  let p = hit.parentUuid, n = 0;
  while (p && n++ < 5000) { const o = by.get(p); if (!o) break; if (o.type === 'assistant') return { ok: true, uuid: o.uuid, msg: hit.uuid }; p = o.parentUuid; }
  return { ok: false, first: true, x: 'That is the first message of the chat. Start a new chat with the changed words instead.' };
}

// A reply runs on its own (detached), writing to ~/.workdesk/runs/<chat>.out, so closing or
// reloading the desk never stops Claude's work. The desk follows that file; `attach` follows it again.
async function send(a) {
  const id = String(a.id || '');
  if (!ID.test(id)) return out({ k: 'error', x: 'That chat id does not look right.' });
  const isNew = !!a.new;
  const row = readJSON(path.join(CHATS, id + '.json'), null);
  let cwd = typeof a.cwd === 'string' ? a.cwd : (row && row.cwd) || '';
  if (cwd.startsWith('~/')) cwd = path.join(HOME, cwd.slice(2));
  if (!cwd || !fs.existsSync(cwd)) cwd = HOME;
  const prompt = await readStdin();
  if (!prompt.trim()) return out({ k: 'error', x: 'Nothing to send.' });
  const bin = claudeBin();
  if (!bin) return out({ k: 'error', x: 'Claude Code was not found on this Mac.' });
  fs.mkdirSync(RUNS, { recursive: true, mode: 0o700 });
  const runFile = path.join(RUNS, id + '.json');
  const prev = readJSON(runFile, null);
  if (runOpen(prev)) return out({ k: 'busy', self: !!prev.self, x: prev.self ? 'Claude is working on this chat by itself right now (a helper finished).' : 'The desk is still sending your last message to this chat.' });
  if (!isNew) {
    if (row && row.file && !fs.existsSync(row.file)) return out({ k: 'gone', x: 'Claude Code removed this chat after 30 days. Continue it in a new chat from its saved copy.' });
    const lv = liveSessions()[id];
    if (lv && lv.status === 'busy' && !a.force) return out({ k: 'busy', x: 'This chat is working right now in another window. Try again when it stops.' });
    // (only for a desk that shows the "Send anyway" card: it says so with --ask-if-vscode; an older desk page just sends, as before)
    if (KEEP && a['ask-if-vscode'] && lv && lv.entry === 'claude-vscode' && !a.force && typeof a['before-at'] !== 'string')
      return out({ k: 'vscode-open', x: 'This chat is also open in a VS Code tab. That tab won’t show what you send here, and if you type in that tab later it won’t know about it. Close the tab in VS Code first, or send anyway.' });
  }
  // the usual way: the chat's kept-running Claude gets the message (editing an earlier message still makes a copy the old way)
  if (KEEP && typeof a['before-at'] !== 'string') return sendKeep(a, id, isNew, cwd, prompt);
  const argv = ['-p', '--output-format', 'stream-json', '--verbose'];
  if (isNew) { argv.push('--session-id', id); if (typeof a.name === 'string' && a.name.trim()) argv.push('-n', a.name.trim().slice(0, 80)); }
  else argv.push('--resume', id);
  // this one reply only: a mode (plan first / ask before each change) and a model
  if (typeof a.mode === 'string' && /^(plan|manual|acceptEdits)$/.test(a.mode)) argv.push('--permission-mode', a.mode);
  if (typeof a.model === 'string' && /^(opus|sonnet|haiku|fable|claude-[a-z0-9.-]{3,40})$/.test(a.model)) argv.push('--model', a.model);
  // edit an earlier message of yours: continue a COPY of the chat from the last answer before it (Claude Code's own
  // resume-at-message), so the old chat stays as it was; files Claude changed after that message stay changed
  if (!isNew && typeof a['before-at'] === 'string') {
    const pt = rewindPoint(row, a['before-at'], typeof a['before-text'] === 'string' ? a['before-text'] : '');
    if (!pt.ok) return out({ k: 'error', x: pt.x });
    // undo the file changes too (asked for): Claude Code's own file rewind on the chat as it was, to the state at that message
    if (a['undo-files']) {
      let r; try { r = spawnSync(bin, ['-p', '--resume', id, '--rewind-files', pt.msg, '--output-format', 'json'], { cwd, env: runEnv(), input: '', encoding: 'utf8', timeout: 120000 }); } catch (e) { r = { status: -1, stdout: '', stderr: String(e && e.message || e) }; }
      const said = String((r && r.stdout) || '') + ' ' + String((r && r.stderr) || '');
      if (!r || r.status !== 0 || !/rewound/i.test(said)) return out({ k: 'error', x: 'The desk couldn\u2019t undo the file changes, so nothing was sent and nothing changed: ' + scrub(said.replace(/\s+/g, ' ').trim()).slice(0, 220) });
      out({ k: 'undone' });
    }
    argv.push('--resume-session-at', pt.uuid, '--fork-session');
    if (typeof a.name === 'string' && a.name.trim()) argv.push('-n', a.name.trim().slice(0, 80));
  }
  // A step that needs your OK waits for your answer in the desk, instead of being refused because nobody can answer.
  argv.push('--mcp-config', JSON.stringify({ mcpServers: { wdperm: { command: process.execPath, args: [fileURLToPath(import.meta.url), 'perm-mcp', '--chat', id] } } }),
    '--permission-prompt-tool', 'mcp__wdperm__approve', '--append-system-prompt', DESK_NOTE);
  const log = path.join(RUNS, id + '.out'), elog = path.join(RUNS, id + '.err');
  const fo = fs.openSync(log, 'w', 0o600), fe = fs.openSync(elog, 'w', 0o600);
  let ch;
  try { ch = spawn(bin, argv, { cwd, env: Object.assign(runEnv(), { MCP_TOOL_TIMEOUT: String(ASK_MS + 5 * 60e3) }), detached: true, stdio: ['pipe', fo, fe] }); }
  finally { fs.closeSync(fo); fs.closeSync(fe); }
  let failed = null;
  ch.on('error', e => { failed = e; });
  ch.stdin.on('error', () => {});
  ch.stdin.end(prompt);
  await sleep(50);
  if (failed || !ch.pid) { rmq(log); rmq(elog); return out({ k: 'error', x: 'Could not start Claude Code: ' + scrub(failed ? failed.message : 'no process') }); }
  writeJSON(runFile, { pid: ch.pid, id, at: new Date().toISOString(), cwd, isNew });
  ch.unref();
  out({ k: 'start', id, cwd, pid: ch.pid });
  await follow(id, ch.pid, ch);
}

// ── One Claude kept running per chat ──
// A new Claude for every desk message re-read the notes file and added it to the chat again whenever it had changed (about 7,000–14,000
// new tokens a message, measured); a VS Code tab doesn't, because it keeps one Claude running. So the desk does the same now:
// `send` hands the message to a small helper (`keeper`) that keeps that chat's Claude running, started the way VS Code starts its tabs
// (ps). The helper lives on its own (closing or reloading the desk never stops it) and closes after an hour with nothing to do
// (Anthropic's cache lasts an hour, so keeping it longer saves nothing). Steps that need your OK come to it over Claude Code's own
// channel (stdio, the one VS Code uses), which also brings VS Code's "don't ask again" choices. WD_KEEP=off: one Claude per message.
const KEEPD = path.join(DATA, 'live');
const KEEP = process.env.WD_KEEP !== 'off';
const KEEP_IDLE = Math.max(5000, +process.env.WD_KEEP_IDLE_MS || 60 * 60e3);
// how many chats stay ready at once (about 470 MB each): WD_KEEP_MAX, else the desk's first-run answer in settings.json, else 8
const SETTINGS = (() => { try { return JSON.parse(fs.readFileSync(path.join(DATA, 'settings.json'), 'utf8')) || {}; } catch { return {}; } })();
const KEEP_MAX = Math.max(1, Math.min(30, +process.env.WD_KEEP_MAX || +SETTINGS.keepMax || 8));
const kf = (id, ext) => path.join(KEEPD, id + ext);
const MODE_OK = /^(plan|manual|acceptEdits|auto|dontAsk)$/;
const MODEL_OK = /^(opus|sonnet|haiku|fable|claude-[a-z0-9.-]{3,40})$/;
function keepState(id) { const s = readJSON(kf(id, '.json'), null); return s && s.pid && alive(s.pid) ? s : null; }
function keepers() {
  const l = []; let names = []; try { names = fs.readdirSync(KEEPD); } catch { return l; }
  for (const n of names) { if (!/^[0-9a-f-]{36}\.json$/.test(n)) continue; const s = readJSON(path.join(KEEPD, n), null); if (s && s.pid && alive(s.pid)) l.push(s); }
  return l;
}
function tellKeeper(id, msg) { try { fs.mkdirSync(KEEPD, { recursive: true, mode: 0o700 }); writeJSON(kf(id, '.in.' + Date.now() + '.' + crypto.randomBytes(3).toString('hex') + '.json'), msg); return true; } catch { return false; } }
// a reply still running? (a kept-running Claude stays alive after a reply, so for those: has this reply's answer come yet)
function runOpen(run) {
  if (!run || !run.pid || !alive(run.pid)) return false;
  if (!run.keep) return true;
  const s = readJSON(kf(run.id, '.json'), null);
  return !!(s && s.pid === run.pid && s.doneRid !== run.rid);
}
// your usual mode (what a chat runs in when the desk doesn't pick one): Claude Code's settings, the closest file wins
function usualMode(cwd) {
  let m = '';
  for (const f of [path.join(HOME, '.claude', 'settings.json'), path.join(cwd, '.claude', 'settings.json'), path.join(cwd, '.claude', 'settings.local.json')]) {
    const s = readJSON(f, null), v = s && s.permissions && s.permissions.defaultMode; if (typeof v === 'string' && MODE_OK.test(v)) m = v;
  }
  return m;
}
// the chat's own file, and the last message in it (yours or Claude's): tells whether someone went on with the chat somewhere else
function chatFile(id) {
  const row = readJSON(path.join(CHATS, id + '.json'), null);
  if (row && row.file && fs.existsSync(row.file)) return row.file;
  const P = path.join(HOME, '.claude', 'projects'); let names = []; try { names = fs.readdirSync(P); } catch { return ''; }
  for (const n of names) { const f = path.join(P, n, id + '.jsonl'); if (fs.existsSync(f)) return f; }
  return '';
}
function lastUuid(id) {
  const f = chatFile(id); if (!f) return '';
  let fd; try { fd = fs.openSync(f, 'r'); } catch { return ''; }
  try {
    const size = fs.fstatSync(fd).size;
    for (let want = 256 << 10; ; want *= 4) {
      const n = Math.min(size, want), b = Buffer.alloc(n); fs.readSync(fd, b, 0, n, size - n);
      const lines = b.toString('utf8').split('\n'); if (n < size) lines.shift();
      for (let i = lines.length - 1; i >= 0; i--) {
        const l = lines[i]; if (!l.includes('"uuid"') || !(l.includes('"type":"user"') || l.includes('"type":"assistant"'))) continue;
        try { const o = JSON.parse(l); if ((o.type === 'user' || o.type === 'assistant') && o.uuid && !o.isSidechain) return o.uuid; } catch {}
      }
      if (n >= size || want > (64 << 20)) return '';
    }
  } finally { fs.closeSync(fd); }
}

async function sendKeep(a, id, isNew, cwd, prompt) {
  const mode = typeof a.mode === 'string' && /^(plan|manual|acceptEdits)$/.test(a.mode) ? a.mode : '';
  const model = typeof a.model === 'string' && MODEL_OK.test(a.model) ? a.model : '';
  let s = keepState(id), kept = !!s;
  if (!s) {
    // at most KEEP_MAX at once: the one unused longest closes first
    const idle = keepers().filter(k => !k.busy && !(k.bgRun > 0)).sort((x, y) => (x.lastAt || 0) - (y.lastAt || 0)), all = keepers().length;   // never one whose helpers are working
    for (let i = 0; i < all - KEEP_MAX + 1 && i < idle.length; i++) tellKeeper(idle[i].id, { t: 'quit', why: 'limit' });
    fs.mkdirSync(KEEPD, { recursive: true, mode: 0o700 });
    const kid = spawn(process.execPath, [fileURLToPath(import.meta.url), 'keeper', '--id', id, '--cwd', cwd, ...(isNew ? ['--new'] : []),
      ...(isNew && typeof a.name === 'string' && a.name.trim() ? ['--name', a.name.trim().slice(0, 80)] : []), ...(mode ? ['--mode', mode] : []), ...(model ? ['--model', model] : [])],
      { cwd: HOME, env: process.env, detached: true, stdio: ['ignore', 'ignore', fs.openSync(kf(id, '.log'), 'a', 0o600)] });   // its own errors, if any
    kid.on('error', () => {}); kid.unref();
    const t0 = Date.now();
    while (Date.now() - t0 < 20000) { s = keepState(id); if (s && s.cpid) break; if (kid.exitCode !== null) break; await sleep(100); }
    if (!s || !s.cpid) return out({ k: 'error', x: 'Could not start Claude Code for this chat. Try again in a moment.' });
  }
  const rid = crypto.randomBytes(6).toString('hex');
  let off = 0; try { off = fs.statSync(kf(id, '.out')).size; } catch {}
  const run = { pid: s.pid, id, at: new Date().toISOString(), cwd, isNew, keep: true, rid, off };
  writeJSON(path.join(RUNS, id + '.json'), run);
  if (!tellKeeper(id, { t: 'msg', rid, text: prompt, mode, model })) { rmq(path.join(RUNS, id + '.json')); return out({ k: 'error', x: 'The desk could not hand your message to Claude.' }); }
  out({ k: 'start', id, cwd, pid: s.pid, kept });
  await followKeep(id, run);
}
async function followKeep(id, run) {
  const log = kf(id, '.out'), st = { result: null, chat: id }, ask = askScanner(id);
  let off = run.off | 0, buf = '', init = false;
  const pump = () => {
    const r = readFrom(log, off); off = r.off; buf += r.s; let i;
    while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue; if (line.includes('"subtype":"init"')) init = true; parseLine(line, st); }
  };
  for (;;) {
    pump(); ask();
    if (st.result) break;
    if (!alive(run.pid)) { await sleep(250); pump(); if (!st.result && buf.trim()) parseLine(buf, st); break; }
    await sleep(300);
  }
  // Claude Code went on in a copy of the chat (it was busy somewhere else): say so, like a one-off reply does
  const s = readJSON(kf(id, '.json'), null); if (!init && s && s.sid && s.sid !== id) out({ k: 'init', sid: s.sid });
  finishKeep(id, run, st);
}
function finishKeep(id, run, st) {
  if (!st.result) {
    const e = readFrom(kf(id, '.err'), 0).s.trim().split('\n').slice(-4).join(' ');
    st.result = { ok: false, sub: 'stopped', denials: [], turns: 0, ms: 0, at: new Date().toISOString(), x: scrub(e).slice(0, 600) || 'Claude Code stopped before it finished.' };
    out(Object.assign({ k: 'done' }, st.result));
  }
  writeJSON(path.join(RUNS, id + '.done.json'), st.result);
  const cur = readJSON(path.join(RUNS, id + '.json'), null); if (cur && cur.rid === run.rid) rmq(path.join(RUNS, id + '.json'));
  if (!alive(run.pid) && !keepState(id)) { rmq(kf(id, '.out')); rmq(kf(id, '.err')); }
  // the kept Claude lives on after a reply, and a helper of it may still be waiting for your OK: keep those (they go when answered)
  if (!alive(run.pid)) clearAsks(id); else clearDeadAsks(id);
  out({ k: 'exit', code: 0 });
}

async function keeper(a) {
  const id = String(a.id || ''); if (!ID.test(id)) process.exit(1);
  fs.mkdirSync(KEEPD, { recursive: true, mode: 0o700 });
  const sf = kf(id, '.json');
  { const p = readJSON(sf, null); if (p && p.pid && p.pid !== process.pid && alive(p.pid)) process.exit(0); }   // one per chat
  let cwd = typeof a.cwd === 'string' && a.cwd ? a.cwd : HOME; if (!fs.existsSync(cwd)) cwd = HOME;
  const bin = claudeBin(); if (!bin) process.exit(1);
  const S = { v: 1, pid: process.pid, cpid: 0, id, cwd, sid: '', want: MODE_OK.test(a.mode || '') ? a.mode : '', model: MODEL_OK.test(a.model || '') ? a.model : '',
    startedAt: new Date().toISOString(), lastAt: Date.now(), busy: false, rid: '', doneRid: '', starts: 0, why: [], self: false, bg: [], bgRun: 0 };
  let isNew = !!a.new, ch = null, cbuf = '', errTail = '', closing = false, ready = false, quitAfter = false, closedOnDesk = false;
  const name = typeof a.name === 'string' ? a.name.trim().slice(0, 80) : '';
  const outF = kf(id, '.out'), errF = kf(id, '.err');
  fs.writeFileSync(outF, '', { mode: 0o600 });
  const ofd = fs.openSync(outF, 'a');
  const put = l => { try { fs.writeSync(ofd, l + '\n'); } catch {} };
  const save = () => { if (!closing) { try { writeJSON(sf, S); } catch {} } };
  const seen = new Set(), ctl = new Map(), cancelled = new Set(), asking = new Set();
  const dbg = process.env.WD_KEEP_DEBUG ? (...x) => { try { fs.appendFileSync(kf(id, '.log'), new Date().toISOString().slice(11, 23) + ' ' + x.map(v => typeof v === 'string' ? v : JSON.stringify(v)).join(' ').slice(0, 600) + '\n'); } catch {} } : () => {};
  const toCh = o => { if (!ch) return; if (o.type !== 'user') dbg('->', o); try { ch.stdin.write(JSON.stringify(o) + '\n'); } catch {} };
  const stopLine = x => JSON.stringify({ type: 'result', subtype: 'stopped', is_error: true, result: x || 'Claude Code stopped before it finished.' });
  const errWords = () => scrub(errTail.trim().split('\n').slice(-3).join(' ')).slice(0, 500);
  function control(subtype, extra, ms = 10000) {
    return new Promise(res => {
      if (!ch) return res(null);
      const rq = 'wd_' + crypto.randomBytes(6).toString('hex');
      const t = setTimeout(() => { ctl.delete(rq); res(null); }, ms);
      ctl.set(rq, r => { clearTimeout(t); res(r); });
      toCh({ type: 'control_request', request_id: rq, request: Object.assign({ subtype }, extra || {}) });
    });
  }
  // helpers (agents and commands Claude runs in the background): what VS Code lists under the chat, from Claude Code's own task events
  const BG = new Map(); let bgT = 0, bgDirty = false;
  const bgRun = () => { let n = 0; for (const t of BG.values()) if (t.st === 'run' && Date.now() - t.start < 12 * 3600e3) n++; return n; };
  const bgSt = v => /^(completed|done|success)$/.test(v) ? 'done' : /^(failed|error)$/.test(v) ? 'failed' : /^(killed|stopped|cancelled|canceled|interrupted)$/.test(v) ? 'stopped' : '';
  function bgSave(now) {
    bgDirty = true; if (!now && Date.now() - bgT < 1000) return;
    bgT = Date.now(); bgDirty = false;
    const L = [...BG.values()].sort((x, y) => ((y.st === 'run') - (x.st === 'run')) || (x.st === 'run' ? x.start - y.start : (y.end || 0) - (x.end || 0)));
    while (L.length > 40) { const i = L.map(t => t.st).lastIndexOf('done'); BG.delete(L.splice(i < 0 ? L.length - 1 : i, 1)[0].id); }
    S.bg = L.map(t => ({ id: t.id, kind: t.kind, desc: t.desc, st: t.st, start: t.start, end: t.end, now: t.now, tools: t.tools, tok: t.tok })); S.bgRun = bgRun(); save();
  }
  function onTask(o) {
    const sub = o.subtype, tid = String(o.task_id || '');
    const get = mk => { let t = BG.get(tid); if (!t && mk && tid) { t = { id: tid, kind: 'agent', desc: '', st: 'run', start: Date.now(), end: 0, now: '', tools: 0, tok: 0, bg: false }; BG.set(tid, t); } return t; };
    const kindOf = v => v === 'local_agent' ? 'agent' : v === 'local_bash' ? 'command' : String(v || 'task').slice(0, 20);
    if (sub === 'background_tasks_changed' && Array.isArray(o.tasks)) {
      const ids = new Set();
      for (const x of o.tasks) {
        if (!x || !x.task_id) continue; ids.add(String(x.task_id));
        let t = BG.get(String(x.task_id)); if (!t) { t = { id: String(x.task_id), kind: 'agent', desc: '', st: 'run', start: Date.now(), end: 0, now: '', tools: 0, tok: 0, bg: true }; BG.set(t.id, t); }
        t.bg = true; t.kind = kindOf(x.task_type); if (x.description) t.desc = scrub(String(x.description)).slice(0, 160); if (+x.start_time) t.start = +x.start_time;
      }
      for (const t of BG.values()) if (t.bg && t.st === 'run' && !ids.has(t.id)) { t.st = 'done'; t.end = Date.now(); }   // gone from the list: it ended
      return bgSave(true);
    }
    if (sub === 'task_started') {
      if (!(o.task_type === 'local_agent' || o.is_backgrounded)) return;   // a plain command in the reply is a step, not a helper
      const t = get(true); t.kind = kindOf(o.task_type); if (o.description) t.desc = scrub(String(o.description)).slice(0, 160); if (o.is_backgrounded) t.bg = true;
      return bgSave(true);
    }
    if (sub === 'task_progress') {
      const t = get(!!o.subagent_type); if (!t) return;
      if (o.description) t.now = scrub(String(o.description)).slice(0, 140);
      const u = o.usage || {}; if (u.tool_uses >= 0) t.tools = u.tool_uses | 0; if (u.total_tokens >= 0) t.tok = u.total_tokens | 0;
      return bgSave(false);
    }
    if (sub === 'task_updated' || sub === 'task_notification') {
      const t = get(false); if (!t) return;
      const v = bgSt(String(sub === 'task_updated' ? ((o.patch || {}).status || '') : (o.status || '')).toLowerCase());
      if (v) { t.st = v; t.end = +((o.patch || {}).end_time) || t.end || Date.now(); }
      return bgSave(true);
    }
  }
  // Claude started a reply by itself (a helper or a background command finished): the desk follows it like one you sent,
  // so it shows "Claude is working", Stop, and any step that needs your OK
  function selfTurn() {
    S.busy = true; S.self = true; S.rid = 'self' + crypto.randomBytes(5).toString('hex'); S.lastAt = Date.now();
    let off = 0; try { off = fs.fstatSync(ofd).size; } catch {}
    try { fs.mkdirSync(RUNS, { recursive: true, mode: 0o700 }); writeJSON(path.join(RUNS, id + '.json'), { pid: process.pid, id, at: new Date().toISOString(), cwd, isNew: false, keep: true, rid: S.rid, off, self: true }); } catch {}
    save();
  }
  function onLine(l) {
    let o; try { o = JSON.parse(l); } catch { put(l); return; }
    if (o.type === 'control_request' || o.type === 'control_response' || o.type === 'control_cancel_request') dbg('<-', o);
    if (o.type === 'control_request') { onAsk(o); return; }   // the desk reads waiting steps from the ask files, not from here
    if (o.type === 'control_response') { const r = o.response || {}, f = ctl.get(r.request_id); if (f) { ctl.delete(r.request_id); f(r.subtype === 'success' ? (r.response || {}) : null); } return; }
    if (o.type === 'control_cancel_request') { cancelled.add(o.request_id); return; }
    if (!S.busy && !closing && (o.type === 'user' || o.type === 'assistant') && !o.parent_tool_use_id && o.uuid && !seen.has(o.uuid)) selfTurn();
    put(l); S.lastAt = Date.now();
    if (o.type === 'system' && o.subtype === 'init') { if (o.session_id) S.sid = o.session_id; save(); }
    if (o.type === 'system') onTask(o);
    if ((o.type === 'user' || o.type === 'assistant') && o.uuid) { seen.add(o.uuid); if (o.type === 'user') isNew = false; }
    if (o.type === 'result') {
      S.busy = false; S.self = false; S.doneRid = S.rid; S.bgRun = bgRun(); save();
      // chat closed on the desk (its helpers finish first), or Claude Code went on in a copy
      if ((quitAfter && !bgRun()) || (S.sid && S.sid !== id)) setTimeout(shutdown, 1500);
    }
  }
  // a step that needs your OK: the same Allow card as before (ask files), plus VS Code's "don't ask again" choices
  async function onAsk(o) {
    const rq = o.request || {}, rid = o.request_id;
    if (rq.subtype !== 'can_use_tool') {
      try { fs.appendFileSync(errF, 'not handled: ' + String(rq.subtype) + '\n'); } catch {}
      return toCh({ type: 'control_response', response: { subtype: 'error', request_id: rid, error: 'The desk can’t answer ' + String(rq.subtype) + ' here.' } });
    }
    if (closedOnDesk) return toCh({ type: 'control_response', response: { subtype: 'success', request_id: rid, response: { behavior: 'deny', message: 'The user closed this chat on the desk, so this step was not run. Stop here; don\u2019t start new work in this chat.' } } });
    asking.add(rid); S.lastAt = Date.now();
    let d;
    try {
      d = await askOwner({ chat: id, pid: process.pid, tool: String(rq.tool_name || ''), input: rq.input && typeof rq.input === 'object' ? rq.input : {}, tuid: rq.tool_use_id,
        sugg: Array.isArray(rq.permission_suggestions) ? rq.permission_suggestions : null, gone: () => cancelled.has(rid) || closing });
    } catch { d = { behavior: 'deny', message: 'The desk could not ask the user about this step.' }; }
    finally { asking.delete(rid); S.lastAt = Date.now(); }
    if (cancelled.has(rid) || closing) return;
    // a mode you picked here (a plan you approved, "allow all edits") is this chat's mode from now on
    const sm = d.behavior === 'allow' && Array.isArray(d.updatedPermissions) && d.updatedPermissions.find(p => p && p.type === 'setMode' && p.destination === 'session');
    if (sm && MODE_OK.test(sm.mode)) { S.want = sm.mode === usualMode(cwd) ? '' : sm.mode; save(); }
    toCh({ type: 'control_response', response: { subtype: 'success', request_id: rid, response: d } });
  }
  function start() {
    const argv = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--replay-user-messages',
      '--max-thinking-tokens', '31999', '--setting-sources', 'user,project,local', '--permission-prompt-tool', 'stdio'];
    if (isNew) { argv.push('--session-id', id); if (name) argv.push('-n', name); } else argv.push('--resume', id);
    if (S.want) argv.push('--permission-mode', S.want);
    if (S.model) argv.push('--model', S.model);
    argv.push('--append-system-prompt', DESK_NOTE);
    if (!isNew) { const u = lastUuid(id); if (u) seen.add(u); }   // what this Claude has read: the chat as it is right now
    cbuf = ''; errTail = ''; ready = false;
    const c = spawn(bin, argv, { cwd, env: runEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
    ch = c; S.cpid = c.pid || 0; S.starts++; save();
    c.stdin.on('error', () => {});
    c.stdout.on('data', d => { if (ch !== c) return; cbuf += d; let i; while ((i = cbuf.indexOf('\n')) >= 0) { const l = cbuf.slice(0, i); cbuf = cbuf.slice(i + 1); if (l.trim()) onLine(l); } });
    c.stderr.on('data', d => { errTail = (errTail + d).slice(-4000); });
    c.on('error', () => {});
    c.on('exit', () => {
      try { fs.writeFileSync(errF, errTail.slice(-2000), { mode: 0o600 }); } catch {}
      if (c._quiet) return;
      if (ch === c) ch = null;
      if (S.busy) { put(stopLine(errWords())); S.busy = false; S.doneRid = S.rid; save(); }
      shutdown();
    });
  }
  const ended = c => new Promise(r => { if (!c || c.exitCode !== null || c.signalCode !== null) return r(); const t = setTimeout(() => { try { c.kill('SIGTERM'); } catch {} setTimeout(r, 1500); }, 5000); c.on('exit', () => { clearTimeout(t); r(); }); });
  async function restart(why) {
    S.why = S.why.concat(why).slice(-10);
    for (const r of asking) cancelled.add(r);
    const c = ch; if (c) { c._quiet = true; ch = null; try { c.stdin.end(); } catch {} await ended(c); }
    start();
  }
  // before the first message: let the connectors (claude.ai pages, Gmail …) finish connecting, or their tools arrive one message
  // late and the next message pays for the whole chat again (measured)
  async function settle() {
    if (ready) return; const t0 = Date.now();
    while (ch && Date.now() - t0 < 15000) { const r = await control('mcp_status', {}, 5000); if (!r || !Array.isArray(r.mcpServers) || !r.mcpServers.some(m => m && m.status === 'pending')) break; await sleep(500); }
    ready = true;
  }
  async function take(m) {
    const text = typeof m.text === 'string' ? m.text : ''; if (!text.trim()) return;
    const wantM = MODE_OK.test(m.mode || '') ? m.mode : '', wantMd = MODEL_OK.test(m.model || '') ? m.model : '';
    S.rid = String(m.rid || ''); S.busy = true; S.lastAt = Date.now(); quitAfter = false; closedOnDesk = false; save();   // a message from you: the chat is open again
    // someone went on with this chat somewhere else (a VS Code tab, a terminal): this Claude doesn't know those messages, so start it again
    const u = isNew ? '' : lastUuid(id);
    let again = !ch ? 'gone' : u && !seen.has(u) ? 'elsewhere' : '';
    if (!again && wantM !== S.want) { const to = wantM || usualMode(cwd); if (!(to && await control('set_permission_mode', { mode: to }))) again = 'mode'; }
    if (!again && wantMd !== S.model) { if (!await control('set_model', wantMd ? { model: wantMd } : {})) again = 'model'; }
    S.want = wantM; S.model = wantMd; save();
    if (again) await restart(again);
    await settle();
    if (!ch) { put(stopLine('Claude Code did not start: ' + errWords())); S.busy = false; S.doneRid = S.rid; save(); return; }
    toCh({ type: 'user', message: { role: 'user', content: text } });
  }
  function stopTurn() {
    if (!S.busy || !ch) return;
    for (const r of asking) cancelled.add(r);   // a step waiting for your OK stops waiting
    const c = ch, rid = S.rid;
    control('interrupt', {}, 8000);
    setTimeout(() => { if (S.busy && S.rid === rid && ch === c) { try { c.kill('SIGTERM'); } catch {} } }, 8000);
  }
  async function shutdown() {
    if (closing) return; closing = true;
    for (const r of asking) cancelled.add(r);
    const c = ch; ch = null; if (c) { c._quiet = true; try { c.stdin.end(); } catch {} await ended(c); }
    if (S.busy) { put(stopLine(errWords())); S.busy = false; S.doneRid = S.rid; }
    try { fs.closeSync(ofd); } catch {}
    const mine = readJSON(sf, null); if (mine && mine.pid === process.pid) rmq(sf);
    const run = readJSON(path.join(RUNS, id + '.json'), null);   // a desk reply still reading the output removes it when it's done
    if (!(run && run.keep && run.pid === process.pid)) { rmq(outF); rmq(errF); }
    try { if (!fs.statSync(kf(id, '.log')).size) rmq(kf(id, '.log')); } catch {}
    try { for (const n of fs.readdirSync(KEEPD)) if (n.startsWith(id + '.in.')) rmq(path.join(KEEPD, n)); } catch {}
    process.exit(0);
  }
  let inTick = false;
  async function tick() {
    if (inTick || closing) return; inTick = true;
    try {
      const mine = readJSON(sf, null); if (!mine || mine.pid !== process.pid) return shutdown();   // replaced or taken away
      let names = []; try { names = fs.readdirSync(KEEPD).filter(n => n.startsWith(id + '.in.') && n.endsWith('.json')).sort(); } catch {}
      const L = names.map(n => ({ p: path.join(KEEPD, n), m: readJSON(path.join(KEEPD, n), null) }));
      for (const x of L) if (!x.m || x.m.t === 'stop' || x.m.t === 'quit') {
        rmq(x.p); if (!x.m) continue;
        if (x.m.t === 'stop') { stopTurn(); continue; }
        if (x.m.why === 'closed') closedOnDesk = true;
        if (x.m.now && !S.busy) return shutdown();   // VS Code or a terminal takes the chat over (the desk asked you first if helpers were working)
        if (!S.busy && !asking.size && !bgRun()) return shutdown(); else quitAfter = true;   // helpers working: they finish first
      }
      if (bgDirty) bgSave(false);
      if (!S.busy) { const x = L.find(y => y.m && y.m.t === 'msg'); if (x) { rmq(x.p); await take(x.m); } }
      if (quitAfter && !S.busy && !asking.size && !bgRun() && Date.now() - S.lastAt > 20000) return shutdown();   // helpers done and Claude said its piece
      if (!S.busy && !asking.size && !bgRun() && Date.now() - S.lastAt > KEEP_IDLE) return shutdown();
    } finally { inTick = false; }
  }
  process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown); process.on('SIGHUP', () => {});
  process.on('uncaughtException', e => { try { fs.appendFileSync(kf(id, '.log'), new Date().toISOString() + ' ' + String(e && e.stack || e) + '\n'); } catch {} });
  start();
  setInterval(tick, 250);
  setInterval(save, 30000);
}

function parseLine(line, st) {
  let o; try { o = JSON.parse(line); } catch { return; }
  if (o.type === 'system' && o.subtype === 'init' && o.session_id) { const pg = (o.mcp_servers || []).find(x => x && x.name === 'claude-artifacts'); out({ k: 'init', sid: o.session_id, pages: pg ? pg.status : 'absent' }); return; }
  if (o.type === 'assistant' && o.message && Array.isArray(o.message.content)) {
    if (o.parent_tool_use_id) return; // helper agents' own steps
    for (const b of o.message.content) {
      if (b.type === 'text' && b.text && b.text.trim()) out({ k: 'text', x: scrub(b.text.trim()).slice(0, 20000) });
      else if (b.type === 'tool_use') out({ k: 'step', x: stepLine(b) });
    }
  } else if (o.type === 'result') {
    st.result = resultOf(o, st.chat);
    out(Object.assign({ k: 'done' }, st.result));
  }
}
function resultOf(o, chat) {
  const den = (o.permission_denials || []).filter(p => !(chat && p.tool_use_id && decided(chat, p.tool_use_id) === 'no')).slice(0, 8).map(p => {
    const i = p.tool_input || {}, what = i.command || i.file_path || i.path || i.url || '';
    return { tool: p.tool_name || '', x: stepLine({ name: p.tool_name, input: p.tool_input }), cmd: scrub(String(what)).slice(0, 300) };
  });
  return { ok: !o.is_error, sub: o.subtype || '', denials: den, turns: o.num_turns | 0, ms: o.duration_ms | 0, at: new Date().toISOString(),
    x: scrub(String(o.is_error ? (o.result || o.subtype || '') : '')).slice(0, 600) };
}
function readFrom(file, off) {
  let fd; try { fd = fs.openSync(file, 'r'); } catch { return { s: '', off }; }
  try {
    const size = fs.fstatSync(fd).size; if (size <= off) return { s: '', off };
    const b = Buffer.alloc(Math.min(size - off, 8 << 20)); const n = fs.readSync(fd, b, 0, b.length, off);
    return { s: b.slice(0, n).toString('utf8'), off: off + n };
  } finally { fs.closeSync(fd); }
}
function finish(id, st, code) {
  const elog = path.join(RUNS, id + '.err');
  if (!st.result) {
    const e = readFrom(elog, 0).s.trim().split('\n').slice(-4).join(' ');
    st.result = { ok: false, sub: 'stopped', denials: [], turns: 0, ms: 0, at: new Date().toISOString(), x: scrub(e).slice(0, 600) || 'Claude Code stopped before it finished.' };
    out(Object.assign({ k: 'done' }, st.result));
  }
  writeJSON(path.join(RUNS, id + '.done.json'), st.result);
  rmq(path.join(RUNS, id + '.json')); rmq(path.join(RUNS, id + '.out')); rmq(elog);
  clearAsks(id);
  out({ k: 'exit', code });
}
// tells the desk when a step starts or stops waiting for your OK
function askScanner(id) {
  const seen = new Set();
  return () => {
    const now = new Set();
    for (const d of pendingAsks(id)) { now.add(d.askId); if (!seen.has(d.askId)) { seen.add(d.askId); out({ k: 'ask', askId: d.askId, what: d.what, cmd: d.cmd, tool: d.tool, at: d.at, until: d.until, qs: d.qs, plan: d.plan, sugg: d.sugg, sm: d.sm }); } }
    for (const k of [...seen]) if (!now.has(k)) { seen.delete(k); out({ k: 'asked', askId: k }); }
  };
}
async function follow(id, pid, ch) {
  const log = path.join(RUNS, id + '.out');
  const st = { result: null, chat: id };
  const scanAsks = askScanner(id);
  let off = 0, buf = '', exited = false, code = null;
  if (ch) ch.on('exit', c => { exited = true; code = c; });
  const pump = () => {
    const r = readFrom(log, off); off = r.off; buf += r.s; let i;
    while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line.trim()) parseLine(line, st); }
  };
  for (;;) {
    pump(); scanAsks();
    if (exited || (!ch && !alive(pid))) { await sleep(250); pump(); if (buf.trim()) parseLine(buf, st); break; }
    await sleep(300);
  }
  finish(id, st, code);
}
async function attach(a) {
  const id = String(a.id || ''); if (!ID.test(id)) return out({ k: 'error', x: 'That chat id does not look right.' });
  const run = readJSON(path.join(RUNS, id + '.json'), null);
  if ((!run || !run.pid || (run.keep && !runOpen(run))) && a.asks && liveAsks(id).length) return followAsks(id);
  if (!run || !run.pid) return out({ k: 'exit', code: null, none: true });
  out({ k: 'start', id, pid: run.pid, attach: true });
  if (run.keep) await followKeep(id, run); else await follow(id, run.pid, null);
}
async function followAsks(id) {
  out({ k: 'start', id, pid: (liveAsks(id)[0] || {}).pid, attach: true, asks: true });
  const seen = new Set();
  for (;;) {
    const l = liveAsks(id), now = new Set();
    for (const d of l) { now.add(d.askId); if (!seen.has(d.askId)) { seen.add(d.askId); out({ k: 'ask', askId: d.askId, what: d.what, cmd: d.cmd, tool: d.tool, at: d.at, until: d.until, qs: d.qs, plan: d.plan, sugg: d.sugg, sm: d.sm }); } }
    for (const k of [...seen]) if (!now.has(k)) { seen.delete(k); out({ k: 'asked', askId: k }); }
    if (!l.length || runOpen(readJSON(path.join(RUNS, id + '.json'), null))) break;   // all answered, or Claude started a reply (the desk follows that)
    await sleep(400);
  }
  out({ k: 'done', ok: true, asks: true, at: new Date().toISOString() });
  out({ k: 'exit', code: 0 });
}
function stopRun(a) {
  const id = String(a.id || ''); if (!ID.test(id)) return out({ ok: false });
  const run = readJSON(path.join(RUNS, id + '.json'), null);
  if (!runOpen(run)) return out({ ok: false, x: 'Nothing is running in this chat.' });
  // a kept-running Claude: ask it to stop this reply (like Stop in VS Code); it stays ready for your next message
  if (run.keep) { tellKeeper(id, { t: 'stop' }); (async () => { const t0 = Date.now(); while (runOpen(run) && Date.now() - t0 < 12000) await sleep(200);
    if (runOpen(run)) { try { process.kill(run.pid, 'SIGTERM'); } catch {} } out({ ok: true }); })(); return; }
  try { process.kill(-run.pid, 'SIGINT'); } catch { try { process.kill(run.pid, 'SIGINT'); } catch {} }
  setTimeout(() => { if (alive(run.pid)) { try { process.kill(-run.pid, 'SIGTERM'); } catch { try { process.kill(run.pid, 'SIGTERM'); } catch {} } } out({ ok: true }); }, 3000);
}
// Runs the desk was not watching when they ended: keep their result, drop their raw output.
function sweepRuns() {
  const res = {}; let names = [];
  try { names = fs.readdirSync(RUNS); } catch { return res; }
  for (const n of names) {
    const m = /^(.{36})\.json$/.exec(n);
    if (m) {
      const run = readJSON(path.join(RUNS, n), null);
      if (run && run.keep) {   // a reply to a kept-running Claude: done once its answer is in the helper's output
        if (runOpen(run)) { res[m[1]] = { running: true, pid: run.pid, at: run.at }; continue; }
        const st = { result: null }, txt = readFrom(kf(m[1], '.out'), run.off | 0).s;
        for (const line of txt.split('\n')) { if (line.includes('"type":"result"')) { try { st.result = resultOf(JSON.parse(line), m[1]); break; } catch {} } }
        const saved = process.stdout.write; process.stdout.write = () => true;
        try { finishKeep(m[1], run, st); } finally { process.stdout.write = saved; }
        continue;
      }
      if (run && run.pid && alive(run.pid)) { res[m[1]] = { running: true, pid: run.pid, at: run.at }; continue; }
      const st = { result: null }, txt = readFrom(path.join(RUNS, m[1] + '.out'), 0).s;
      for (const line of txt.split('\n')) { if (line.includes('"type":"result"')) { try { st.result = resultOf(JSON.parse(line), m[1]); } catch {} } }
      const saved = process.stdout.write; process.stdout.write = () => true; // finish() prints; keep index output clean
      try { finish(m[1], st, null); } finally { process.stdout.write = saved; }
    }
  }
  for (const n of (fs.existsSync(RUNS) ? fs.readdirSync(RUNS) : [])) {
    const m = /^(.{36})\.done\.json$/.exec(n); if (!m || res[m[1]]) continue;
    const p = path.join(RUNS, n);
    try { if (Date.now() - fs.statSync(p).mtimeMs > 7 * 864e5) { rmq(p); continue; } } catch { continue; }
    const d = readJSON(p, null); if (d) res[m[1]] = { running: false, last: d };
  }
  return res;
}

// Steps that need your OK. Claude Code asks this tool (an MCP server it starts for each desk reply) instead of
// refusing the step. The tool writes ~/.workdesk/asks/<chat>.<random>.json, the desk shows Allow / Don't allow and
// writes <same>.answer.json, and the tool hands your answer back. Claude waits until you answer, like VS Code does
// (7 days at most, only so a forgotten step can't hold a reply open for ever; timers can't go past ~24 days).
const ASKS = path.join(DATA, 'asks');
const ASK_MS = Math.min(7 * 864e5, Math.max(1000, +process.env.WD_ASK_MS || 7 * 864e5));
const STEP_KIND = { Bash: 'Run a command', Write: 'Write a file', Edit: 'Change a file', MultiEdit: 'Change a file', NotebookEdit: 'Change a notebook', WebFetch: 'Open a web page', WebSearch: 'Search the web' };
// a step on a claude.ai page, in plain words (the Allow card)
function pageWhat(op, i) {
  const t0 = i.title || i.artifact_title || '', t = t0 ? ' \u201c' + String(t0).slice(0, 80) + '\u201d' : '';
  if (op === 'publish_version' || op === 'publish_files') return (i.slug ? 'Update the claude.ai page' : 'Make a new claude.ai page') + t;
  if (op === 'edit_version') return 'Update the claude.ai page' + t;
  if (op === 'delete_artifact') return 'Delete the claude.ai page' + t;
  if (op === 'create_from_type') return 'Make a new claude.ai page' + t;
  if (/^db_(write|str_replace|write_files)$/.test(op)) return 'Change saved data on a claude.ai page';
  if (/^reply_(shared_)?comment$/.test(op)) return 'Reply to a comment on a claude.ai page';
  if (op === 'resolve_comment') return 'Mark a comment as done on a claude.ai page';
  if (op === 'declare_capabilities') return 'Change what a claude.ai page is allowed to do';
  if (/asset|copy_file/.test(op)) return 'Change pictures or files on a claude.ai page';
  if (/^(pin|unpin)_artifact$/.test(op)) return (op === 'pin_artifact' ? 'Pin' : 'Unpin') + ' a claude.ai page';
  return 'Use claude.ai pages: ' + op.replace(/_/g, ' ');
}
// what the Allow card can show as "the exact step" for a page step: its fields, with long text (a whole page) shortened
function pageCmd(i) { const o = {}; for (const [k, v] of Object.entries(i || {})) o[k] = typeof v === 'string' && v.length > 300 ? v.slice(0, 120) + '\u2026 (' + v.length + ' characters)' : Array.isArray(v) && JSON.stringify(v).length > 600 ? '(' + v.length + ' items)' : v; return JSON.stringify(o, null, 1); }
function askWhat(tool, i) {
  if (i.description) return scrub(String(i.description)).slice(0, 300);
  const m = /^mcp__(.+?)__(.+)$/.exec(tool);
  if (m && m[1] === 'claude-artifacts') return scrub(pageWhat(m[2], i)).slice(0, 300);
  const base = STEP_KIND[tool] || (m ? 'Use ' + m[1].replace(/^claude_ai_/, '').replace(/_/g, ' ') + ': ' + m[2].replace(/_/g, ' ') : 'Use ' + tool);
  return scrub(base + (i.file_path ? ': ' + path.basename(String(i.file_path)) : i.url ? ': ' + String(i.url) : '')).slice(0, 300);
}
function pendingAsks(chat) {
  let names = []; try { names = fs.readdirSync(ASKS); } catch { return []; }
  const l = [];
  for (const n of names) {
    if (!n.startsWith(chat + '.') || !n.endsWith('.json') || n.endsWith('.answer.json')) continue;
    const d = readJSON(path.join(ASKS, n), null); if (d && d.askId) l.push(d);
  }
  return l.sort((x, y) => String(x.at).localeCompare(String(y.at)));
}
function decided(chat, tuid) { try { return fs.readFileSync(path.join(ASKS, chat + '.' + String(tuid).replace(/[^\w-]/g, '') + '.dec'), 'utf8').trim(); } catch { return ''; } }
function liveAsks(chat) { const now = Date.now(); return pendingAsks(chat).filter(d => d.pid && alive(d.pid) && !(Date.parse(d.until || 0) < now)); }
function clearDeadAsks(chat) { for (const d of pendingAsks(chat)) if (!d.pid || !alive(d.pid)) rmq(path.join(ASKS, d.askId + '.json')); }
function clearAsks(chat) { let names = []; try { names = fs.readdirSync(ASKS); } catch { return; } for (const n of names) if (n.startsWith(chat + '.')) rmq(path.join(ASKS, n)); }
function permMcp(a) {
  const chat = String(a.chat || ''); if (!ID.test(chat)) process.exit(1);
  const parent = process.ppid;   // the Claude Code reply that started this tool
  const send1 = o => process.stdout.write(JSON.stringify(o) + '\n');
  const reply = (id, body) => send1({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(body) }] } });
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('close', () => process.exit(0));
  rl.on('line', async line => {
    let m; try { m = JSON.parse(line); } catch { return; }
    if (m.method === 'initialize') return send1({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: (m.params && m.params.protocolVersion) || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'workdesk-approvals', version: '1.0' } } });
    if (m.method === 'tools/list') return send1({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'approve', description: 'Used by Claude Code itself to ask the user, in the desk, to allow a step. Do not call it yourself.',
      inputSchema: { type: 'object', properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } }, required: ['tool_name', 'input'] } }] } });
    if (m.method !== 'tools/call') { if (m.id !== undefined) send1({ jsonrpc: '2.0', id: m.id, result: {} }); return; }
    const g = (m.params && m.params.arguments) || {}, tool = String(g.tool_name || ''), input = g.input && typeof g.input === 'object' ? g.input : {};
    reply(m.id, await askOwner({ chat, pid: parent, tool, input, tuid: g.tool_use_id, sugg: null }));
  });
}

// "Don't ask again": Claude Code's own suggestions for a step (the ones VS Code shows), in plain words for the Allow card
function ruleWords(r) {
  const t = String(r && r.toolName || ''), c = String(r && r.ruleContent || '');
  if (t === 'Bash') return c ? (/:\*$/.test(c) ? 'commands that start with \u201c' + c.replace(/:\*$/, '') + '\u201d' : 'the command \u201c' + c + '\u201d') : 'every command';
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(t)) return c ? 'changes to ' + c : 'file changes';
  if (t === 'Read') return c ? 'reading ' + c : 'reading files';
  if (t === 'WebFetch') return c ? 'opening pages on ' + c.replace(/^domain:/, '') : 'opening web pages';
  const mm = /^mcp__(.+?)__(.+)$/.exec(t); if (mm) return mm[1] === 'claude-artifacts' ? pageWhat(mm[2], {}).replace(/^./, x => x.toLowerCase()) : mm[1].replace(/^claude_ai_/, '').replace(/_/g, ' ') + ': ' + mm[2].replace(/_/g, ' ');
  return t + (c ? ' ' + c : '');
}
function suggWords(list) {
  const where = d => d === 'session' ? ' in this chat' : d === 'localSettings' || d === 'projectSettings' ? ' in this project' : d === 'userSettings' ? ' in every chat' : '';
  const L = [];
  for (const x of list || []) {
    if (!x || typeof x !== 'object') continue;
    if (x.type === 'setMode') L.push(x.mode === 'acceptEdits' ? 'Claude makes file changes without asking' + where(x.destination) : 'This chat switches to ' + String(x.mode) + ' mode');
    else if ((x.type === 'addRules' || x.type === 'replaceRules') && Array.isArray(x.rules)) L.push((x.behavior === 'deny' ? 'Never allow ' : x.behavior === 'ask' ? 'Always ask before ' : 'No more asking for ') + x.rules.slice(0, 4).map(ruleWords).join(', ') + where(x.destination));
    else if (x.type === 'addDirectories' && Array.isArray(x.directories)) L.push('Claude can also work in ' + x.directories.slice(0, 3).join(', ') + where(x.destination));
  }
  return L.map(t => scrub(t).slice(0, 300)).slice(0, 4);
}
// One step waiting for your OK. Writes ~/.workdesk/asks/<chat>.<random>.json, waits for the desk's <same>.answer.json, and returns
// Claude Code's answer: {behavior:'allow', updatedInput[, updatedPermissions]} or {behavior:'deny', message}. Used by perm-mcp (one
// Claude per message) and by the kept-running helper (stdio, which also brings "don't ask again" suggestions in sugg).
async function askOwner({ chat, pid, tool, input, tuid, sugg, gone }) {
  tuid = String(tuid || '').replace(/[^\w-]/g, '').slice(0, 80);
  // Deleting a claude.ai page asks the user through a confirm box that only an app window (VS Code) can show: from a desk reply it
  // always fails ("requires user interaction", tested). Don't show an Allow card that can't work; send it to VS Code instead.
  if (tool === 'mcp__claude-artifacts__delete_artifact') return { behavior: 'deny', message: 'Deleting a claude.ai page needs a confirm box that only VS Code can show, so it cannot be done from the desk. Do not try another way. Finish everything else, then make the very last line of your reply exactly: NEEDS VS CODE: Delete the claude.ai page \u201c' + scrub(String(input.artifact_title || input.slug || '')).slice(0, 80) + '\u201d' };
  const askId = chat + '.' + crypto.randomBytes(9).toString('hex');
  const cmd = /^mcp__claude-artifacts__/.test(tool) ? pageCmd(input) : input.command != null ? String(input.command) : input.file_path || input.url || input.path || JSON.stringify(input);
  const f = path.join(ASKS, askId + '.json'), ans = path.join(ASKS, askId + '.answer.json');
  const sg = Array.isArray(sugg) && sugg.length && tool !== 'AskUserQuestion' && tool !== 'ExitPlanMode' ? sugg : null, words = sg ? suggWords(sg) : [];
  const smx = sg && sg.find(x => x && x.type === 'setMode' && x.destination === 'session');
  let res = 'late', ansd = null, note = '', setm = '', always = false;
  try {
    fs.mkdirSync(ASKS, { recursive: true, mode: 0o700 });
    const qs = tool === 'AskUserQuestion' && Array.isArray(input.questions) ? input.questions.slice(0, 6).map(q => ({ question: scrub(String(q && q.question || '')).slice(0, 600), header: scrub(String(q && q.header || '')).slice(0, 40), multiSelect: !!(q && q.multiSelect),
      options: (Array.isArray(q && q.options) ? q.options : []).slice(0, 8).map(o => ({ label: scrub(String(o && o.label || '')).slice(0, 200), description: scrub(String(o && o.description || '')).slice(0, 400) })) })) : undefined;
    const plan = tool === 'ExitPlanMode' && typeof input.plan === 'string' ? scrub(input.plan).slice(0, 30000) : undefined;
    writeJSON(f, { askId, chat, pid, tool, tuid, what: qs ? 'Claude asked you a question' : plan ? 'Claude made a plan' : askWhat(tool, input), cmd: qs || plan ? '' : scrub(String(cmd)).slice(0, 4000), qs, plan,
      sugg: words.length ? words : undefined, sm: smx && MODE_OK.test(smx.mode) ? smx.mode : undefined, at: new Date().toISOString(), until: new Date(Date.now() + ASK_MS).toISOString() });
    const t0 = Date.now();
    while (Date.now() - t0 < ASK_MS) {
      const d = readJSON(ans, null);
      if (d && typeof d.allow === 'boolean') { res = d.allow ? 'yes' : 'no'; if (d.answers && typeof d.answers === 'object') ansd = d.answers; if (typeof d.note === 'string') note = d.note.trim().slice(0, 4000); if (typeof d.mode === 'string' && /^(auto|acceptEdits|manual|default)$/.test(d.mode)) setm = d.mode; always = d.always === true; break; }
      if (!alive(pid) || (gone && gone())) { res = 'gone'; break; }
      await sleep(400);
    }
  } catch { res = 'late'; }
  rmq(f); rmq(ans);
  if (tuid && res !== 'gone') { try { fs.writeFileSync(path.join(ASKS, chat + '.' + tuid + '.dec'), res, { mode: 0o600 }); } catch {} }
  // a question: your picks go back as the tool's answers (the same way VS Code answers it)
  if (res === 'yes' && tool === 'AskUserQuestion') {
    // the desk saw each question with keys hidden: match its answers back to Claude's own words for each question
    const src = ansd || {}, A = {};
    (Array.isArray(input.questions) ? input.questions : []).forEach(q => { const k = String(q && q.question || ''), sk = scrub(k).slice(0, 600);
      const v = typeof src[k] === 'string' ? src[k] : typeof src[sk] === 'string' ? src[sk] : null; if (v != null) A[k] = String(v).slice(0, 2000); });
    return { behavior: 'allow', updatedInput: Object.assign({}, input, { answers: A }) };
  }
  // a plan you approved: the rest of this reply runs in the mode you picked (your usual one), not "ask before each edit"
  if (res === 'yes' && tool === 'ExitPlanMode' && setm) return { behavior: 'allow', updatedInput: input, updatedPermissions: [{ type: 'setMode', mode: setm, destination: 'session' }] };
  // "Don't ask again": Claude Code's own suggestion goes back with the yes, the way VS Code does it
  if (res === 'yes' && always && sg) return { behavior: 'allow', updatedInput: input, updatedPermissions: sg };
  if (res === 'yes') return { behavior: 'allow', updatedInput: input };
  if (res === 'no' && tool === 'ExitPlanMode') return { behavior: 'deny', message: 'The user wants changes to the plan before you start' + (note ? ': ' + note : '.') + ' Change the plan and show it again.' };
  if (res === 'no' && tool === 'AskUserQuestion') return { behavior: 'deny', message: 'The user chose not to answer this in the desk' + (note ? '. They wrote: ' + note : '') + '. Carry on with what you can, or ask in plain words.' };
  // "Tell Claude what to do instead" (VS Code's "No, and tell Claude what to do differently")
  if (res === 'no' && note) return { behavior: 'deny', message: 'The user doesn\u2019t want to proceed with this step as it is, so it was not run (nothing was written or changed). To tell you how to proceed, the user said:\n' + note };
  if (res === 'no') return { behavior: 'deny', message: 'The user said no to this step in the desk. Do not try it another way. Tell them in one line what you wanted to do and ask what they want instead.' };
  if (res === 'gone') return { behavior: 'deny', message: 'This step was stopped before the user answered.' };
  return { behavior: 'deny', message: 'The user did not answer in the desk within 7 days, so this step was not run. Finish what you can without it, and tell them clearly that this step is still waiting for their OK.' };
}

// A chat's helpers, for the desk's helper list: the kept Claude's live list, plus Claude Code's own file per helper agent
// (works for chats open in VS Code too). --task <id>: what that helper brought back.
function tailOf(f, n) { let fd; try { fd = fs.openSync(f, 'r'); } catch { return ''; } try { const size = fs.fstatSync(fd).size, k = Math.min(size, n), b = Buffer.alloc(k); fs.readSync(fd, b, 0, k, size - k); const s = b.toString('utf8'); return k < size ? s.slice(s.indexOf('\n') + 1) : s; } finally { fs.closeSync(fd); } }
function helperReport(f) {
  const lines = tailOf(f, 1 << 20).split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    let o; try { o = JSON.parse(lines[i]); } catch { continue; }
    if (o.type !== 'assistant' || !o.message || !Array.isArray(o.message.content)) continue;
    for (const b of o.message.content) if (b.type === 'tool_use' && /handback/i.test(b.name || '') && b.input && typeof b.input.message === 'string') return b.input.message;
    const t = o.message.content.filter(b => b.type === 'text' && b.text).map(b => b.text).join('\n\n').trim(); if (t) return t;
  }
  return '';
}
function helperNow(f) {
  const lines = tailOf(f, 64 << 10).split('\n');
  for (let i = lines.length - 1; i >= 0; i--) { let o; try { o = JSON.parse(lines[i]); } catch { continue; } const c = o.message && o.message.content; if (o.type === 'assistant' && Array.isArray(c)) for (let j = c.length - 1; j >= 0; j--) if (c[j].type === 'tool_use') return stepLine(c[j]); }
  return '';
}
function helpers(a) {
  const id = String(a.id || ''); if (!ID.test(id)) return out({ ok: false, x: 'That chat id does not look right.' });
  const ks = keepState(id), L = new Map();
  for (const t of (ks && Array.isArray(ks.bg) ? ks.bg : [])) L.set(t.id, Object.assign({}, t));
  const cf = chatFile(id), dir = cf ? path.join(path.dirname(cf), id, 'subagents') : '';
  let names = []; try { names = fs.readdirSync(dir).filter(n => /^agent-[\w-]+\.meta\.json$/.test(n)); } catch {}
  for (const n of names) {
    const tid = n.slice(6, -10), m = readJSON(path.join(dir, n), null) || {}, jf = path.join(dir, 'agent-' + tid + '.jsonl');
    let mt = 0; try { mt = fs.statSync(jf).mtimeMs; } catch {}
    let t = L.get(tid);
    if (!t) { if (!m.finished && Date.now() - mt > 15 * 60e3 && !ks) continue; t = { id: tid, kind: 'agent', desc: '', st: m.finished ? 'done' : Date.now() - mt < 15 * 60e3 ? 'run' : 'stopped', start: 0, end: m.finished ? mt : 0, now: '', tools: 0, tok: 0 }; }
    if (!t.desc) t.desc = scrub(String(m.description || '')).slice(0, 160);
    if (m.finished && t.st === 'run') { t.st = 'done'; t.end = t.end || mt; }
    if (t.st === 'run' && !t.now) t.now = helperNow(jf);
    t.has = !!mt; t.f = jf; L.set(tid, t);
  }
  if (typeof a.task === 'string') {
    const t = L.get(a.task); if (!t || !t.f) return out({ ok: false, x: 'That helper\u2019s notes are not on this Mac.' });
    return out({ ok: true, id: t.id, desc: t.desc, st: t.st, rep: scrub(helperReport(t.f)).slice(0, 30000) });
  }
  const day = Date.now() - 6 * 3600e3;
  const list = [...L.values()].filter(t => t.st === 'run' || (ks && (ks.bg || []).some(x => x.id === t.id)) || (t.end || 0) > day)
    .sort((x, y) => ((y.st === 'run') - (x.st === 'run')) || (x.st === 'run' ? (x.start || 0) - (y.start || 0) : (y.end || 0) - (x.end || 0))).slice(0, 40)
    .map(t => ({ id: t.id, kind: t.kind || 'agent', desc: t.desc || '', st: t.st, start: t.start || 0, end: t.end || 0, now: t.now || '', tools: t.tools | 0, tok: t.tok | 0, has: !!t.has }));
  out({ ok: true, list, run: list.filter(t => t.st === 'run').length, kept: !!ks });
}

// The desk closed a chat: its kept Claude closes now (or right after the reply it is on), freeing its memory.
function release(a) {
  const id = String(a.id || ''); if (!ID.test(id)) return out({ ok: false });
  const ks = keepState(id);
  out({ ok: true, had: !!(ks && tellKeeper(id, { t: 'quit', why: 'closed' })), helpers: (ks && ks.bgRun) | 0 });
}

function terminal(a) {
  const id = String(a.id || '');
  if (!ID.test(id)) return out({ ok: false, x: 'That chat id does not look right.' });
  const row = readJSON(path.join(CHATS, id + '.json'), null);
  let cwd = (row && row.cwd) || HOME; if (!fs.existsSync(cwd)) cwd = HOME;
  const bin = claudeBin(); if (!bin) return out({ ok: false, x: 'Claude Code was not found on this Mac.' });
  const sq = s => "'" + String(s).replace(/'/g, "'\\''") + "'";
  const cmd = 'cd ' + sq(cwd) + ' && ' + sq(bin) + ' --resume ' + id;
  const as = s => '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
  { const ks = keepState(id); if (ks && ks.bgRun > 0 && a['ask-if-helpers'] && !a.force) return out({ ok: false, helpers: ks.bgRun, x: ks.bgRun + (ks.bgRun === 1 ? ' helper is' : ' helpers are') + ' still working in this chat. Opening it in Terminal now stops ' + (ks.bgRun === 1 ? 'it' : 'them') + '.' }); }
  if (process.env.WD_TERM_DRYRUN) return out({ ok: true, dry: cmd });
  { const ks = keepState(id); if (ks && !ks.busy) tellKeeper(id, { t: 'quit', now: true }); }   // the terminal takes the chat over
  try {
    execFileSync('/usr/bin/osascript', ['-e', 'tell application "Terminal"', '-e', 'activate', '-e', 'do script ' + as(cmd), '-e', 'end tell'], { timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] });
    out({ ok: true });
  } catch (e) { out({ ok: false, x: 'Terminal did not open: ' + scrub(String(e.stderr || e.message)).slice(0, 300) }); }
}

function vscode(a) {
  const id = String(a.id || '');
  if (!ID.test(id)) return out({ ok: false, x: 'That chat id does not look right.' });
  const lv = liveSessions()[id];
  if (lv && lv.entry === 'claude-vscode') return out({ ok: false, open: true, x: 'This chat is already open in a VS Code tab, and that tab can\u2019t refresh. Close it in VS Code first, then press Open in VS Code again.' });
  const row = readJSON(path.join(CHATS, id + '.json'), null);
  let cwd = (row && row.cwd) || ''; if (cwd && !fs.existsSync(cwd)) cwd = '';
  // prompt last: the extension reads everything after prompt= as the message (it types it in; you press Enter)
  const pr = typeof a.prompt === 'string' ? a.prompt.replace(/\s+/g, ' ').trim().slice(0, 4000) : '';
  const url = 'vscode://anthropic.claude-code/open?session=' + id + (pr ? '&prompt=' + encodeURIComponent(pr) : '');
  { const ks = keepState(id); if (ks && ks.bgRun > 0 && a['ask-if-helpers'] && !a.force) return out({ ok: false, helpers: ks.bgRun, x: ks.bgRun + (ks.bgRun === 1 ? ' helper is' : ' helpers are') + ' still working in this chat. Opening it in VS Code now stops ' + (ks.bgRun === 1 ? 'it' : 'them') + '.' }); }
  if (process.env.WD_TERM_DRYRUN) return out({ ok: true, dry: { cwd, url } });
  { const ks = keepState(id); if (ks && !ks.busy) tellKeeper(id, { t: 'quit', now: true }); }   // VS Code takes the chat over: the desk's kept Claude closes
  try {
    // the chat's own folder first, so VS Code finds the chat there; then the chat itself
    if (cwd) { execFileSync('/usr/bin/open', ['-a', 'Visual Studio Code', cwd], { timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] }); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2500); }
    execFileSync('/usr/bin/open', [url], { timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] });
    out({ ok: true });
  } catch (e) { out({ ok: false, x: 'VS Code did not open: ' + scrub(String(e.stderr || e.message)).slice(0, 300) }); }
}

// The desk's mic: the page records in its own window, this writes it down with Whisper on this Mac (nothing leaves the Mac).
// The built-in dictation works only in Claude's main window, not in an installed app's window.
function whisperBin() {
  for (const p of ['/opt/homebrew/bin/whisper', '/usr/local/bin/whisper']) if (fs.existsSync(p)) return p;
  try { return execFileSync('/bin/zsh', ['-ilc', 'command -v whisper'], { encoding: 'utf8', timeout: 8000 }).trim().split('\n').pop() || null; } catch { return null; }
}
const NOISE = /^(you|thank you\.?|thanks for watching!?|bye\.?|\.+)$/i;   // what Whisper writes for silence
// The Python that Whisper is installed in (the first line of the whisper command).
function whisperPython() {
  const bin = whisperBin(); if (!bin) return null;
  try { const m = /^#!\s*(\S+)/.exec(fs.readFileSync(bin, 'utf8').split('\n')[0]); if (m && fs.existsSync(m[1])) return m[1]; } catch {}
  return null;
}
function sttServe() {
  const VOICE = path.join(DATA, 'voice'); fs.mkdirSync(VOICE, { recursive: true });
  const py = whisperPython(); if (!py) return out({ k: 'error', x: 'Whisper was not found on this Mac, so the mic can’t write down what you say.' });
  const ch = spawn(py, [path.join(path.dirname(fileURLToPath(import.meta.url)), 'stt_server.py'), VOICE], { stdio: 'inherit', env: childEnv() });
  ch.on('error', e => { out({ k: 'error', x: 'Whisper didn’t start: ' + String(e.message).slice(0, 160) }); process.exit(1); });
  ch.on('exit', c => process.exit(c || 0));
}
function stt(a) {
  const VOICE = path.join(DATA, 'voice');
  const f = path.resolve(String(a.file || ''));
  const base = f.replace(/\.[^./]+$/, '');
  try {
    if (!f.startsWith(VOICE + path.sep) || !/\.(webm|ogg|m4a|mp4|wav)$/.test(f) || !fs.existsSync(f)) return out({ ok: false, x: 'No recording to read.' });
    const bin = whisperBin(); if (!bin) return out({ ok: false, x: 'Whisper was not found on this Mac, so the mic can’t write down what you say.' });
    execFileSync(bin, [f, '--model', process.env.WD_STT_MODEL || 'base.en', '--language', 'en', '--fp16', 'False', '--output_format', 'txt', '--output_dir', VOICE, '--verbose', 'False'],
      { env: childEnv(), timeout: 180000, stdio: ['ignore', 'pipe', 'pipe'] });
    let text = ''; try { text = fs.readFileSync(base + '.txt', 'utf8'); } catch {}
    text = text.replace(/\s+/g, ' ').trim(); if (NOISE.test(text)) text = '';
    out({ ok: true, text });
  } catch (e) { out({ ok: false, x: 'Couldn’t turn the recording into text: ' + scrub(String(e.stderr || e.message)).slice(-240) }); }
  finally {
    rmq(f); rmq(base + '.txt');
    try { for (const n of fs.readdirSync(VOICE)) { const p = path.join(VOICE, n); if (Date.now() - fs.statSync(p).mtimeMs > 15 * 60e3) rmq(p); } } catch {}   // leftovers from a closed window
  }
}

// The last <n> messages of a chat (yours + Claude's, steps grouped), read from the end of its slim copy.
function tail(a) {
  const id = String(a.id || ''); if (!ID.test(id)) return out({ ok: false, x: 'No chat id.' });
  const n = Math.min(Math.max(parseInt(a.n, 10) || 40, 1), 150);
  const f = path.join(DATA, 'slim', id + '.jsonl');
  let buf = '';
  try {
    const fd = fs.openSync(f, 'r');
    try { const size = fs.fstatSync(fd).size, len = Math.min(size, 768 * 1024), b = Buffer.alloc(len); fs.readSync(fd, b, 0, len, size - len); buf = b.toString('utf8'); if (len < size) buf = buf.slice(buf.indexOf('\n') + 1); }
    finally { fs.closeSync(fd); }
  } catch { return out({ ok: true, items: [], x: 'No saved copy of this chat yet.' }); }
  const items = [];
  for (const line of buf.split('\n')) {
    if (!line.trim()) continue; let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.t === 'tool') { const x = scrub(String(o.x || '')).slice(0, 160), L = items[items.length - 1]; if (L && L.t === 'tools') { L.l.push(x); L.n++; } else items.push({ t: 'tools', l: [x], n: 1, at: o.at || '' }); }
    else if (o.t === 'you' || o.t === 'c') { const x = scrub(String(o.x || '')).trim(); if (x) items.push({ t: o.t, x: x.slice(0, 6000), at: o.at || '' }); }
  }
  let cnt = 0, i = items.length;
  while (i > 0 && cnt < n) { i--; if (items[i].t !== 'tools') cnt++; }
  out({ ok: true, items: items.slice(i).map(x => (x.t === 'tools' ? { t: 'tools', l: x.l.slice(-25), n: x.n, at: x.at } : x)) });
}

const [mode, ...rest] = process.argv.slice(2);
const a = args(rest);
try {
  if (mode === 'index') index();
  else if (mode === 'send') await send(a);
  else if (mode === 'keeper') await keeper(a);
  else if (mode === 'release') release(a);
  else if (mode === 'helpers') helpers(a);
  else if (mode === 'attach') await attach(a);
  else if (mode === 'stop') stopRun(a);
  else if (mode === 'terminal') terminal(a);
  else if (mode === 'vscode') vscode(a);
  else if (mode === 'stt') stt(a);
  else if (mode === 'stt-serve') sttServe();
  else if (mode === 'perm-mcp') permMcp(a);
  else if (mode === 'tail') tail(a);
  else out({ ok: false, x: 'Use: index | send --id <chat> | terminal --id <chat>' });
} catch (e) { out({ k: 'error', ok: false, x: scrub(e.message).slice(0, 400) }); }
