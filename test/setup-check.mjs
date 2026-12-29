// Checks for setup.mjs, on a made-up home folder only (HOME points at a throwaway folder).
//   node test/setup-check.mjs        KEEP=1 keeps the fake home (delete it after)
// It also proves your own ~/.claude/settings.json and ~/.workdesk were not touched.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeHome, CHATS } from './fixtures.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SETUP = path.join(HERE, '..', 'setup.mjs');
const RECORDER = path.join(HERE, '..', 'recorder.mjs');
const res = [];
const check = (name, ok, info = '') => { res.push({ name, ok: !!ok }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (info ? ' — ' + info : '')); };
const hash = f => { try { return crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'); } catch { return 'none'; } };
const REAL = os.homedir();
const realSettings = hash(path.join(REAL, '.claude', 'settings.json'));
const realDesk = (() => { try { return fs.readdirSync(path.join(REAL, '.workdesk', 'chats')).length; } catch { return -1; } })();

const TMP = fs.mkdtempSync('/private/tmp/wdsetup.');
const HOME = path.join(TMP, 'home');
makeHome(TMP, { bridge: false });
fs.rmSync(path.join(HOME, '.workdesk'), { recursive: true, force: true });   // a new user: no desk data yet
const SET = path.join(HOME, '.claude', 'settings.json');
// someone's own settings, with a hook of their own that must stay
const mine = { model: 'sonnet', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo my-own-hook' }] }] }, permissions: { allow: ['Bash(ls:*)'] } };
fs.writeFileSync(SET, JSON.stringify(mine, null, 2));

const run = (args, extra = {}) => spawnSync(process.execPath, [SETUP, ...args], { env: { ...process.env, HOME, WD_HOME: '', WD_PROJECTS: '', ...extra }, encoding: 'utf8', input: '' });
const D = path.join(HOME, '.workdesk');
const J = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const ours = s => Object.fromEntries(['SessionStart', 'UserPromptSubmit', 'Stop', 'Notification', 'SessionEnd'].map(ev => [ev, (s.hooks?.[ev] || []).flatMap(g => g.hooks || []).filter(h => h.command.includes(RECORDER)).length]));
const backups = () => fs.readdirSync(path.join(HOME, '.claude')).filter(f => /settings\.json\.workdesk-.*\.bak$/.test(f));

try {
  // 1. no one said yes (Claude Code running it without asking): nothing added to settings
  let r = run([]);
  check('Without --yes and no one to ask: hooks are NOT added', r.status === 0 && JSON.stringify(J(SET)) === JSON.stringify(mine) && /no one was asked/.test(r.stdout), r.stderr.trim());
  check('…but the desk files are made: config.json with this folder and Node', J(path.join(D, 'config.json')).bridge.endsWith('/bridge.mjs') && J(path.join(D, 'config.json')).node === process.execPath);
  check('…and the saved chats are read once (backfill)', fs.readdirSync(path.join(D, 'chats')).length === CHATS.length, fs.readdirSync(path.join(D, 'chats')).length + ' of ' + CHATS.length);
  check('The data folder is private (0700)', (fs.statSync(D).mode & 0o777) === 0o700, (fs.statSync(D).mode & 0o777).toString(8));

  // 2. with --yes and the answers from the person
  r = run(['--yes', '--areas', 'Orders & customers: order, refund, email | Website: site checkout code | Marketing: instagram blog', '--keep', '6', '--url', 'https://claude.ai/artifact/AbCdEf0123456789?x=1', '--no-backfill']);
  const s1 = J(SET);
  check('--yes adds one recorder hook for each of the 5 events', r.status === 0 && Object.values(ours(s1)).every(n => n === 1), JSON.stringify(ours(s1)) + ' ' + r.stderr.trim());
  check('Their own hook and settings stay', s1.model === 'sonnet' && s1.permissions.allow[0] === 'Bash(ls:*)' && s1.hooks.Stop.some(g => g.hooks.some(h => h.command === 'echo my-own-hook')));
  check('A backup of settings.json is saved first', backups().length === 1 && JSON.stringify(J(path.join(HOME, '.claude', backups()[0]))) === JSON.stringify(mine), backups().join(', '));
  check('The hook uses the full Node path (works without Node on PATH)', s1.hooks.SessionStart[0].hooks[0].command.startsWith(`"${process.execPath}"`) && s1.hooks.SessionStart[0].hooks[0].async === true);
  const su = J(path.join(D, 'setup.json'));
  check('Your areas are saved in order for the desk', su.areas.map(a => a.name).join('|') === 'Orders & customers|Website|Marketing' && su.areas[0].words === 'order refund email', JSON.stringify(su.areas));
  check('Chats at once: 6, phone off unless asked', su.keepMax === 6 && su.phone === false && J(path.join(D, 'settings.json')).keepMax === 6);
  check('The desk link is saved without the ?part', J(path.join(D, 'config.json')).url === 'https://claude.ai/artifact/AbCdEf0123456789');

  // 3. running it again changes nothing twice
  r = run(['--yes', '--no-backfill']);
  check('Running it again does not add the hooks twice', r.status === 0 && Object.values(ours(J(SET))).every(n => n === 1) && /already/.test(r.stdout) && backups().length === 1);
  check('…and keeps the link from before', J(path.join(D, 'config.json')).url === 'https://claude.ai/artifact/AbCdEf0123456789');

  // 4. the hook it added really works: a chat event is recorded
  const id = CHATS[0][0], proj = fs.readdirSync(path.join(HOME, '.claude', 'projects'))[0];
  const tr = path.join(HOME, '.claude', 'projects', proj, id + '.jsonl');
  fs.rmSync(path.join(D, 'chats', id + '.json'), { force: true });
  const h = spawnSync(process.execPath, [RECORDER, 'hook'], { env: { ...process.env, HOME, WD_HOME: '', WD_PROJECTS: '' }, input: JSON.stringify({ hook_event_name: 'Stop', session_id: id, transcript_path: fs.existsSync(tr) ? tr : '', cwd: '/x' }), encoding: 'utf8' });
  check('The recorder hook records a chat', h.status === 0 && fs.existsSync(path.join(D, 'chats', id + '.json')), h.stderr.trim().slice(0, 200));

  // 5. bad answers are refused, nothing half-done
  r = run(['--url', 'https://example.com/x', '--no-backfill', '--no-hooks']);
  check('A link that is not claude.ai is refused', r.status === 1 && /claude\.ai/.test(r.stderr));
  r = run(['--keep', '99', '--no-backfill', '--no-hooks']);
  check('Chats at once over 30 is refused', r.status === 1);
  r = run(['--colour', 'blue']);
  check('An unknown option is refused', r.status === 1 && /Unknown option/.test(r.stderr));
  r = run(['--areas', 'none', '--no-backfill', '--no-hooks']);
  check('--areas none = one area "Everything" on the desk', r.status === 0 && J(path.join(D, 'setup.json')).areas.length === 0);
  const good = fs.readFileSync(SET, 'utf8'); fs.writeFileSync(SET, '{ not json');
  r = run(['--yes', '--no-backfill']);
  check('A broken settings.json is never overwritten', r.status === 1 && fs.readFileSync(SET, 'utf8') === '{ not json');
  fs.writeFileSync(SET, good);

  // 6. --status for Claude Code
  r = run(['--status']);
  const st = JSON.parse(r.stdout);
  check('--status reports hooks, chats and link as JSON', st.hooks.Stop && st.chatsRecorded === CHATS.length && st.deskLink && st.mac === true);

  // 7. uninstall takes out only the recorder
  r = run(['--uninstall', '--yes']);
  const s2 = J(SET);
  check('--uninstall takes the recorder out and leaves their own hook', r.status === 0 && Object.values(ours(s2)).every(n => n === 0) && s2.hooks.Stop.some(g => g.hooks.some(h => h.command === 'echo my-own-hook')) && !s2.hooks.SessionStart, JSON.stringify(s2.hooks));
  check('…and deletes config.json and setup.json, keeps the chats', !fs.existsSync(path.join(D, 'config.json')) && !fs.existsSync(path.join(D, 'setup.json')) && fs.readdirSync(path.join(D, 'chats')).length > 0);
} finally {
  if (process.env.KEEP) console.log('Kept for a look: ' + TMP + ' (delete it after)');
  else fs.rmSync(TMP, { recursive: true, force: true });
}
check('Your own ~/.claude/settings.json was not touched', hash(path.join(REAL, '.claude', 'settings.json')) === realSettings);
check('Your own ~/.workdesk was not touched', (() => { try { return fs.readdirSync(path.join(REAL, '.workdesk', 'chats')).length; } catch { return -1; } })() === realDesk);
const bad = res.filter(r => !r.ok).length;
console.log(`\n${res.length - bad}/${res.length} checks passed`);
process.exit(bad ? 1 : 0);
