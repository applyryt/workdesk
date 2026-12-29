#!/usr/bin/env node
// Workdesk setup. Run it from this folder:   node setup.mjs
//
// People: it tells you what it will change and asks before it touches anything outside this folder.
// Claude Code: ask the person the questions in INSTALL.md first, then pass their answers as flags.
//   Pass --yes only after the person said yes to adding the recorder to their Claude Code settings.
//
//   node setup.mjs                          set up, asking before each change
//   node setup.mjs --yes                    set up without asking (the person already agreed)
//   node setup.mjs --areas "Website: site checkout code | Marketing: instagram blog"
//                                           your areas, in priority order (the desk then skips its own questions)
//   node setup.mjs --areas none             no areas: all chats in one area called "Everything"
//   node setup.mjs --keep 8                 how many chats stay ready at once (1 to 30)
//   node setup.mjs --phone / --no-phone     turn the phone link on at the start, or not (default: not)
//   node setup.mjs --url <link>             this desk's own claude.ai link (for the phone's QR code)
//   node setup.mjs --no-hooks               don't add the recorder to Claude Code settings
//   node setup.mjs --no-backfill            don't read your saved chats now
//   node setup.mjs --status                 show what is set up (JSON), change nothing
//   node setup.mjs --uninstall              take the recorder out of Claude Code settings
//
// What it changes:
//   ~/.workdesk/config.json      where this folder and Node are (the desk page reads it)
//   ~/.workdesk/settings.json    chats at once (only with --keep)
//   ~/.workdesk/setup.json       your answers for the desk's first run (only with --areas)
//   ~/.claude/settings.json      5 hooks that run recorder.mjs (only after you say yes; a backup is saved first)
// Then it reads your saved Claude Code chats once (recorder.mjs backfill) into ~/.workdesk.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import readline from 'node:readline/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOME = os.homedir();
const DATA = process.env.WD_HOME || path.join(HOME, '.workdesk');
const CLAUDE = path.join(HOME, '.claude');
const SETTINGS = path.join(CLAUDE, 'settings.json');
const RECORDER = path.join(HERE, 'recorder.mjs');
const EVENTS = ['SessionStart', 'UserPromptSubmit', 'Stop', 'Notification', 'SessionEnd'];
const URL_OK = /^https:\/\/claude\.ai\/[\w\-\/]+$/;

// ---------- flags ----------
const argv = process.argv.slice(2);
const flag = n => argv.includes('--' + n);
const val = n => { const i = argv.indexOf('--' + n); return i >= 0 && i + 1 < argv.length && !argv[i + 1].startsWith('--') ? argv[i + 1] : null; };
const KNOWN = ['yes', 'areas', 'keep', 'phone', 'no-phone', 'url', 'no-hooks', 'no-backfill', 'status', 'uninstall', 'help'];
const WITH_VALUE = ['areas', 'keep', 'url'];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (!a.startsWith('--') || !KNOWN.includes(a.slice(2))) stop(`Unknown option: ${a}\nRun: node setup.mjs --help`);
  if (WITH_VALUE.includes(a.slice(2))) { if (val(a.slice(2)) === null) stop(`${a} needs a value. Run: node setup.mjs --help`); i++; }
}
if (flag('help')) { console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\nimport ')[0].replace(/^#!.*\n/, '').replace(/^\/\/ ?/gm, '')); process.exit(0); }

function stop(msg) { console.error('\nStopped: ' + msg + '\n'); process.exit(1); }
const say = s => console.log(s);
const ok = s => console.log('  ✓ ' + s);
const note = s => console.log('  · ' + s);
const warn = s => console.log('  ! ' + s);

function readJson(f, fallback) {
  if (!fs.existsSync(f)) return fallback;
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return { __bad: e.message }; }
}
function writeJson(f, obj, mode = 0o600) {
  const tmp = f + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', { mode });
  fs.renameSync(tmp, f);
}
const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
const cmdFor = () => `"${process.execPath}" "${RECORDER}" hook`;
const isOurs = h => h && typeof h.command === 'string' && h.command.includes(`"${RECORDER}"`);
function hookState(s) {
  const out = {};
  for (const ev of EVENTS) out[ev] = !!(s && s.hooks && Array.isArray(s.hooks[ev]) && s.hooks[ev].some(g => g && Array.isArray(g.hooks) && g.hooks.some(isOurs)));
  return out;
}
const chatCount = () => { try { return fs.readdirSync(path.join(DATA, 'chats')).filter(f => f.endsWith('.json')).length; } catch { return 0; } };
const memKeep = () => { const gb = Math.round(os.totalmem() / 2 ** 30); return gb <= 8 ? 4 : gb <= 16 ? 8 : gb <= 32 ? 12 : 16; };

async function askYes(q) {
  if (flag('yes')) return true;
  if (!process.stdin.isTTY) return false;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const a = (await rl.question('  ? ' + q + ' [y/N] ')).trim().toLowerCase();
  rl.close();
  return a === 'y' || a === 'yes';
}

// ---------- --status ----------
if (flag('status')) {
  const cfg = readJson(path.join(DATA, 'config.json'), null);
  const s = readJson(SETTINGS, null);
  console.log(JSON.stringify({
    folder: HERE, dataFolder: DATA, mac: process.platform === 'darwin', node: process.versions.node,
    claudeCode: fs.existsSync(CLAUDE), config: cfg && !cfg.__bad ? cfg : null,
    hooks: s && !s.__bad ? hookState(s) : null, chatsRecorded: chatCount(),
    setupAnswers: fs.existsSync(path.join(DATA, 'setup.json')), deskLink: (cfg && cfg.url) || null,
  }, null, 2));
  process.exit(0);
}

// ---------- checks ----------
say('\nWorkdesk setup\n');
if (process.platform !== 'darwin') stop('Workdesk runs on macOS for now. This computer is ' + process.platform + '.');
const major = +process.versions.node.split('.')[0];
if (major < 18) stop(`Workdesk needs Node 18 or newer. This is Node ${process.versions.node}. Get a newer one from https://nodejs.org`);
ok(`macOS, Node ${process.versions.node}`);
if (/["$`\\]/.test(HERE + process.execPath)) stop(`Move this folder to a path without quotes, $ or backslashes. It is: ${HERE}`);
for (const f of ['bridge.mjs', 'recorder.mjs', 'desk/index.html']) if (!fs.existsSync(path.join(HERE, f))) stop(`${f} is missing from ${HERE}. Download the folder again.`);
if (fs.existsSync(path.join(CLAUDE, 'projects'))) ok('Claude Code has chats on this Mac');
else warn('No Claude Code chats found yet (~/.claude/projects). The desk fills in once you use Claude Code.');

// ---------- --uninstall ----------
if (flag('uninstall')) {
  const s = readJson(SETTINGS, null);
  if (s && s.__bad) stop(`~/.claude/settings.json could not be read (${s.__bad}). Nothing was changed.`);
  const had = s ? Object.values(hookState(s)).some(Boolean) : false;
  if (had) {
    if (!(await askYes('Take the Workdesk recorder out of ~/.claude/settings.json?'))) stop('nothing changed. Run again with --yes once you agree.');
    const bak = SETTINGS + '.workdesk-' + stamp() + '.bak';
    fs.copyFileSync(SETTINGS, bak);
    for (const ev of EVENTS) {
      if (!Array.isArray(s.hooks[ev])) continue;
      s.hooks[ev] = s.hooks[ev].map(g => g && Array.isArray(g.hooks) ? { ...g, hooks: g.hooks.filter(h => !isOurs(h)) } : g).filter(g => !(g && Array.isArray(g.hooks) && !g.hooks.length));
      if (!s.hooks[ev].length) delete s.hooks[ev];
    }
    if (s.hooks && !Object.keys(s.hooks).length) delete s.hooks;
    writeJson(SETTINGS, s, 0o644);
    ok('Recorder taken out of ~/.claude/settings.json (backup: ' + path.basename(bak) + ')');
  } else note('The recorder was not in ~/.claude/settings.json');
  for (const f of ['config.json', 'setup.json']) { try { fs.rmSync(path.join(DATA, f)); ok('Deleted ~/.workdesk/' + f); } catch {} }
  say(`
Your desk's saved data is still in ${DATA}.
  To delete it too:   rm -rf "${DATA}"
  To remove the desk: in Claude, delete the Workdesk artifact (and the app, if you installed it).
`);
  process.exit(0);
}

// ---------- answers from flags ----------
let keep = null;
if (val('keep') !== null) { keep = Math.round(+val('keep')); if (!(keep >= 1 && keep <= 30)) stop('--keep must be a number from 1 to 30.'); }
let url = null;
if (val('url') !== null) { url = val('url').trim().split(/[?#]/)[0]; if (!URL_OK.test(url)) stop(`--url must be this desk's claude.ai link (it starts with https://claude.ai/). Got: ${val('url')}`); }
let areas = null;
if (val('areas') !== null) {
  const raw = val('areas').trim();
  areas = /^(none|skip|-)?$/i.test(raw) ? [] : raw.split('|').map(p => {
    const i = p.indexOf(':');
    const name = (i >= 0 ? p.slice(0, i) : p).trim().slice(0, 40), words = (i >= 0 ? p.slice(i + 1) : '').replace(/,/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
    return { name, words };
  }).filter(a => a.name);
  if (areas.length > 12) stop('Pick 12 areas or fewer.');
}
if (flag('phone') && flag('no-phone')) stop('Pass --phone or --no-phone, not both.');

// ---------- ~/.workdesk ----------
fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
try { fs.chmodSync(DATA, 0o700); } catch {}
const cfgFile = path.join(DATA, 'config.json');
const old = readJson(cfgFile, {});
const cfg = { ...(old.__bad ? {} : old), bridge: path.join(HERE, 'bridge.mjs'), node: process.execPath };
if (url) cfg.url = url;
writeJson(cfgFile, cfg);
ok(`~/.workdesk/config.json: this folder and Node${cfg.url ? ', and your desk link' : ''}`);
if (keep !== null) {
  const sf = path.join(DATA, 'settings.json'), s0 = readJson(sf, {});
  writeJson(sf, { ...(s0.__bad ? {} : s0), keepMax: keep });
  ok(`Chats ready at once: ${keep}`);
}
if (areas !== null) {
  writeJson(path.join(DATA, 'setup.json'), { areas, keepMax: keep || memKeep(), phone: flag('phone'), at: new Date().toISOString() });
  ok(`Your answers for the desk: ${areas.length ? areas.map(a => a.name).join(' → ') : 'one area, "Everything"'}; phone link ${flag('phone') ? 'on' : 'off for now'}`);
} else if (flag('phone')) note('--phone is used with --areas. Without them, the desk asks its own questions when it first opens.');

// ---------- Claude Code hooks ----------
let hooksOn = false;
if (flag('no-hooks')) note('Recorder not added (--no-hooks). The desk only sees chats from the last backfill.');
else {
  const s = readJson(SETTINGS, {});
  if (s.__bad) stop(`~/.claude/settings.json could not be read (${s.__bad}). Fix it, or run with --no-hooks. Nothing else was changed there.`);
  const state = hookState(s), missing = EVENTS.filter(ev => !state[ev]);
  const stale = EVENTS.some(ev => (s.hooks?.[ev] || []).some(g => (g?.hooks || []).some(h => isOurs(h) && h.command !== cmdFor())));
  if (!missing.length && !stale) { ok('Recorder already in ~/.claude/settings.json'); hooksOn = true; }
  else {
    say(`
  To keep the desk up to date, Claude Code runs the recorder when a chat starts, when you send a
  message, when a reply ends, when Claude needs your OK, and when a chat closes. It only reads the
  chat files on this Mac and writes small notes to ~/.workdesk. It never changes a chat.
  This adds ${missing.length || 5} hook${(missing.length || 5) === 1 ? '' : 's'} to ~/.claude/settings.json (a backup is saved next to it):
    ${cmdFor()}
`);
    if (await askYes('Add the recorder to your Claude Code settings?')) {
      fs.mkdirSync(CLAUDE, { recursive: true });
      if (fs.existsSync(SETTINGS)) { const bak = SETTINGS + '.workdesk-' + stamp() + '.bak'; fs.copyFileSync(SETTINGS, bak); note('Backup: ~/.claude/' + path.basename(bak)); }
      s.hooks = s.hooks && typeof s.hooks === 'object' ? s.hooks : {};
      for (const ev of EVENTS) {
        const list = Array.isArray(s.hooks[ev]) ? s.hooks[ev] : [];
        let found = false;
        for (const g of list) if (g && Array.isArray(g.hooks)) g.hooks = g.hooks.map(h => { if (!isOurs(h)) return h; if (found) return null; found = true; return { ...h, command: cmdFor() }; }).filter(Boolean);
        if (!found) list.push({ hooks: [{ type: 'command', command: cmdFor(), timeout: 60, async: true }] });
        s.hooks[ev] = list.filter(g => !(g && Array.isArray(g.hooks) && !g.hooks.length));
      }
      writeJson(SETTINGS, s, 0o644);
      ok('Recorder added to ~/.claude/settings.json. Chats you open from now on show on the desk.');
      hooksOn = true;
    } else {
      warn(process.stdin.isTTY || flag('yes') ? 'Recorder not added. The desk only sees chats from the backfill below.'
        : 'Recorder not added: no one was asked. Claude Code: ask the person, then run again with --yes.');
    }
  }
}

// ---------- read saved chats once ----------
if (!flag('no-backfill')) {
  note('Reading your saved Claude Code chats (this can take a minute)…');
  const r = spawnSync(process.execPath, [RECORDER, 'backfill'], { stdio: ['ignore', 'pipe', 'pipe'], env: process.env, encoding: 'utf8' });
  if (r.status === 0) ok(`${chatCount()} chats ready for the desk`);
  else warn('Reading saved chats did not finish: ' + String(r.stderr || r.stdout || '').trim().split('\n').pop());
}

// ---------- next steps ----------
say(`
Done${hooksOn ? '' : ' (without the recorder)'}.

Next:
  1. The desk page is a Claude artifact. If Claude Code set this up for you, it makes the page now.
     Otherwise: in Claude, make an artifact from desk/index.html (see INSTALL.md, "By hand").
  2. Open the desk's link in the Claude desktop app and choose "Install as app".
  3. In the app, press "Connect my chats" and allow full access.${cfg.url ? '' : `
  4. For the phone: run  node setup.mjs --url <your desk's link>  (or paste the link in the desk's phone dialog).`}
`);
