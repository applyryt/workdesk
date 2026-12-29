// Real check of the kept-ready Claude Code chats, on THROWAWAY chats only. Not run by CI: it needs Claude Code
// installed and signed in, and it spends a few cents of Claude use (it uses Haiku).
//   node test/keeper-check.mjs
// Uses its own WD_HOME and a temp project, Haiku to keep it cheap, then deletes everything it made (the chats' files in
// ~/.claude/projects, session-env, file-history, the temp folders). Never touches a real chat.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url)), BRIDGE = path.join(HERE, '..', 'bridge.mjs');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wdkeep.')));
const WD = path.join(TMP, 'wd'), PROJ = path.join(TMP, 'proj');
fs.mkdirSync(WD); fs.mkdirSync(PROJ);
const ENV = { ...process.env, WD_HOME: WD, WD_KEEP_IDLE_MS: '60000' };
delete ENV.WD_KEEP;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const res = [];
const check = (name, ok, info = '') => { res.push({ name, ok: !!ok }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (info ? ' — ' + info : '')); };
const ids = [];
const fakes = [];

// run a bridge command; collect its events (one JSON line each)
function bridge(args, input = '', { env = ENV, killAfter = 0 } = {}) {
  return new Promise(res => {
    const p = spawn(process.execPath, [BRIDGE, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    const ev = []; let buf = '', err = '';
    p.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { ev.push(JSON.parse(l)); } catch {} } });
    p.stderr.on('data', d => { err += d; });
    p.on('exit', code => { for (const e of ev) if (e.k === 'init' && e.sid && !ids.includes(e.sid)) ids.push(e.sid); res({ ev, code, err }); });   // a copy Claude Code made gets cleaned up too
    p.stdin.end(input);
    if (killAfter) setTimeout(() => { try { p.kill('SIGKILL'); } catch {} }, killAfter);
    p.ev = ev;
  });
}
const state = id => { try { return JSON.parse(fs.readFileSync(path.join(WD, 'live', id + '.json'), 'utf8')); } catch { return null; } };
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const words = r => r.ev.filter(e => e.k === 'text').map(e => e.x).join(' ');
const done = r => r.ev.find(e => e.k === 'done') || {};
// answer the next step that waits for an OK (like pressing a button on the desk), never the same one twice (the desk clears the card
// when you press; a first version of this check answered one card twice within 0.4 s, so "no" was overwritten by "allow")
const answered = new Set();
async function answerNext(id, ans, ms = 90000) {
  const A = path.join(WD, 'asks'), t0 = Date.now();
  while (Date.now() - t0 < ms) {
    let names = []; try { names = fs.readdirSync(A); } catch {}
    const n = names.find(x => x.startsWith(id + '.') && x.endsWith('.json') && !x.endsWith('.answer.json') && !answered.has(x));
    if (n) { answered.add(n); const d = JSON.parse(fs.readFileSync(path.join(A, n), 'utf8')); fs.writeFileSync(path.join(A, d.askId + '.answer.json'), JSON.stringify(Object.assign({ at: new Date().toISOString() }, ans))); return d; }
    await sleep(200);
  }
  return null;
}

try {
  const id = crypto.randomUUID(); ids.push(id);
  const M = ['--model', 'haiku'];
  // 1. a new chat: the helper starts, answers, and stays running
  let r = await bridge(['send', '--id', id, '--new', '--cwd', PROJ, '--name', 'keeper check', ...M], 'Reply with just the word apple.');
  const s1 = state(id) || {};
  check('new chat: answered', done(r).ok && /apple/i.test(words(r)), words(r).slice(0, 60));
  check('new chat: Claude still running after the answer', s1 && alive(s1.pid) && alive(s1.cpid), s1 ? 'helper ' + s1.pid + ', Claude ' + s1.cpid : 'no state');
  check('reply events end with exit', r.ev.length && r.ev[r.ev.length - 1].k === 'exit');

  // 2. a second message goes to the SAME Claude
  r = await bridge(['send', '--id', id, ...M], 'Reply with just the word banana.');
  const s2 = state(id) || {};
  check('second message: same Claude, no restart', done(r).ok && /banana/i.test(words(r)) && s2.cpid === s1.cpid && s2.starts === 1, 'kept=' + (r.ev.find(e => e.k === 'start') || {}).kept);

  // 3. it is not "open in another window" to the desk
  await bridge(['index']);
  const idx = JSON.parse(fs.readFileSync(path.join(WD, 'index.json'), 'utf8')), row = idx.rows.find(x => x.id === id);
  check('desk does not see its own Claude as another window', row && !row.live, row ? 'live=' + JSON.stringify(row.live) : 'no row');

  // 4. a different model for one message: switched in place
  r = await bridge(['send', '--id', id, '--model', 'sonnet'], 'Reply with just the word cherry.');
  const s3 = state(id) || {};
  check('model change: no restart', done(r).ok && /cherry/i.test(words(r)) && s3.cpid === s1.cpid && s3.model === 'sonnet');

  // 5. a step that needs your OK, said no to with what to do instead
  // (your usual auto mode lets Claude write files in the project without asking, so this part runs in "Ask before edits")
  let pr = bridge(['send', '--id', id, ...M, '--mode', 'manual'], 'Use the Write tool to create the file c.txt in the current folder containing just: hi. Do nothing else.');
  let a = await answerNext(id, { allow: false, note: 'Name the file d.txt instead.' }, 40000);
  check('step asks for OK (Write)', !!a, a ? a.what : 'no ask');
  check('ask carries VS Code’s don’t-ask-again choice', a && Array.isArray(a.sugg) && a.sugg.length > 0, a && a.sugg ? a.sugg.join(' | ') : '');
  const a2 = await answerNext(id, { allow: true }, 40000);
  r = await pr;
  // what the desk controls: Claude gets your words as the answer to that step (VS Code's wording). Whether Claude then does it is the model's call.
  const chatF = fs.readdirSync(path.join(os.homedir(), '.claude', 'projects', PROJ.replace(/[^A-Za-z0-9]/g, '-'))).map(n => path.join(os.homedir(), '.claude', 'projects', PROJ.replace(/[^A-Za-z0-9]/g, '-'), n)).find(f => f.endsWith(id + '.jsonl'));
  const gotNote = chatF && fs.readFileSync(chatF, 'utf8').split('\n').some(l => l.includes('tool_result') && l.includes('To tell you how to proceed, the user said') && l.includes('Name the file d.txt instead.'));
  check('"tell Claude instead": Claude gets your words', gotNote);
  check('"tell Claude instead": Claude did it (made d.txt, not c.txt)', fs.existsSync(path.join(PROJ, 'd.txt')) && !fs.existsSync(path.join(PROJ, 'c.txt')), 'second ask: ' + (a2 ? path.basename(a2.cmd) : 'none'));

  // 6. don't ask again
  pr = bridge(['send', '--id', id, ...M, '--mode', 'manual'], 'Use the Write tool to create e.txt containing just: one. Do nothing else.');
  a = await answerNext(id, { allow: true, always: true }, 40000);
  r = await pr;
  const s4 = state(id) || {};
  check('"don’t ask again" applied', a && fs.existsSync(path.join(PROJ, 'e.txt')) && done(r).ok, 'mode now: ' + (s4.want || 'usual') + ', sm=' + (a && a.sm));
  // the desk then sends with that mode (it takes the mode the choice set), so the next file change doesn't ask
  pr = bridge(['send', '--id', id, ...M, ...(a && a.sm ? ['--mode', a.sm] : [])], 'Use the Write tool to create f.txt containing just: two. Do nothing else.');
  const a3 = await answerNext(id, { allow: true }, 25000);
  r = await pr;
  check('next file change did not ask', !a3 && fs.existsSync(path.join(PROJ, 'f.txt')), a3 ? 'asked: ' + a3.what : '');

  // 7. Stop: the reply ends, Claude stays running
  pr = bridge(['send', '--id', id, ...M], 'Run this exact bash command and nothing else: sleep 25');
  await sleep(6000);
  const t0 = Date.now(); await bridge(['stop', '--id', id]);
  r = await pr; const s5 = state(id) || {};
  check('stop ends the reply fast', Date.now() - t0 < 12000 && done(r).ok === false, (Date.now() - t0) + ' ms, ' + done(r).sub);
  check('after stop: same Claude still running', s5 && alive(s5.cpid) && s5.cpid === s1.cpid && !s5.busy);

  // 8. the desk reloads in the middle of a reply: the reply goes on, attach picks it up
  bridge(['send', '--id', id, ...M], 'Run this exact bash command: sleep 6 — then reply with just the word done.', { killAfter: 2500 });
  await sleep(3500);
  r = await bridge(['attach', '--id', id]);
  check('reload: attach gets the answer', done(r).ok && /done/i.test(words(r)), words(r).slice(-40));

  // 9. someone continues the chat elsewhere (like a VS Code tab): the next desk message restarts Claude so it knows
  const BIN = (() => { const e = path.join(os.homedir(), '.vscode', 'extensions'); const l = fs.readdirSync(e).filter(n => /^anthropic\.claude-code-\d/.test(n)).sort().reverse(); for (const n of l) { const b = path.join(e, n, 'resources', 'native-binary', 'claude'); if (fs.existsSync(b)) return b; } return 'claude'; })();
  await new Promise(res => { const env = { ...ENV }; delete env.CLAUDECODE; delete env.CLAUDE_CODE_ENTRYPOINT; delete env.CLAUDE_CODE_SSE_PORT;
    const p = spawn(BIN, ['-p', '--resume', id, '--model', 'haiku', 'Reply with just the word mango.'], { cwd: PROJ, env, stdio: ['ignore', 'ignore', 'ignore'] }); p.on('exit', res); });
  r = await bridge(['send', '--id', id, ...M], 'What single word did you reply with just before this message? Reply with just that word.');
  const s6 = state(id) || {};
  check('continued elsewhere: restarted and knows it', /mango/i.test(words(r)) && s6.starts === 2 && (s6.why || []).includes('elsewhere'), words(r).slice(0, 40) + ' · starts ' + s6.starts + ' · ' + (s6.why || []).join(','));

  // 10. open in a VS Code tab: refused unless sent anyway
  const dummy = spawn('/bin/sleep', ['120'], { stdio: 'ignore' }); fakes.push(dummy);
  const sf = path.join(os.homedir(), '.claude', 'sessions', 'wdtest-' + dummy.pid + '.json');
  fs.writeFileSync(sf, JSON.stringify({ pid: dummy.pid, sessionId: id, entrypoint: 'claude-vscode', status: 'idle', startedAt: Date.now() })); fakes.push(sf);
  r = await bridge(['send', '--id', id, ...M], 'Reply with just the word fig.');
  check('open in VS Code: an older desk page (no --ask-if-vscode) just sends, as before', done(r).ok && /fig/i.test(words(r)));
  r = await bridge(['send', '--id', id, '--ask-if-vscode', ...M], 'Reply with just the word kiwi.');
  check('open in VS Code: refused with a warning', r.ev[0] && r.ev[0].k === 'vscode-open', r.ev[0] && r.ev[0].k);
  r = await bridge(['send', '--id', id, '--force', ...M], 'Reply with just the word kiwi.');
  check('open in VS Code: Send anyway works', done(r).ok && /kiwi/i.test(words(r)));
  fs.rmSync(sf, { force: true }); dummy.kill();

  // 11. WD_KEEP=off: the old way still works (one Claude per message)
  r = await bridge(['send', '--id', id, ...M], 'Reply with just the word plum.', { env: { ...ENV, WD_KEEP: 'off' } });
  check('WD_KEEP=off: old way answers', done(r).ok && /plum/i.test(words(r)));

  // 11b. the desk closes the chat while Claude works: the reply finishes, then that chat's kept Claude closes
  pr = bridge(['send', '--id', id, ...M], 'Run this exact bash command: sleep 5 — then reply with just the word done.');
  await sleep(2500);
  const sR = state(id) || {};
  await bridge(['release', '--id', id]);
  r = await pr;
  { const tR = Date.now(); while (Date.now() - tR < 10000 && alive(sR.pid)) await sleep(300); }
  check('closing the chat mid-reply: the reply finishes, then its Claude closes', done(r).ok && /done/i.test(words(r)) && sR.pid && !alive(sR.pid) && !alive(sR.cpid));
  r = await bridge(['send', '--id', id, ...M], 'Reply with just the word lime.');
  check('after closing: the next message starts a new Claude', done(r).ok && /lime/i.test(words(r)) && (r.ev.find(e => e.k === 'start') || {}).kept === false);

  // 11c. background steps and helpers: the desk follows Claude when it writes by itself, and never shuts it while they work
  { const id2 = crypto.randomUUID(); ids.push(id2);
    let stopAuto = false; (async () => { while (!stopAuto) await answerNext(id2, { allow: true }, 1000); })();   // allow any step it asks about
    const runOf = () => { try { return JSON.parse(fs.readFileSync(path.join(WD, 'runs', id2 + '.json'), 'utf8')); } catch { return null; } };
    const waitFor = async (f, ms) => { const t = Date.now(); while (Date.now() - t < ms) { const v = f(); if (v) return v; await sleep(400); } return null; };
    const last = x => x.ev[x.ev.length - 1] || {};
    r = await bridge(['send', '--id', id2, '--new', '--cwd', PROJ, '--name', 'keeper helpers check', ...M], 'Use the Bash tool with run_in_background set to true to run exactly this command: sleep 15; echo kiwi-done\nThen reply with just the word started. Later, when you are told the background command finished, reply with just the word finished-kiwi.');
    const b1 = state(id2) || {};
    check('background step: the reply ends, its Claude counts 1 step working', done(r).ok && b1.bgRun >= 1 && (b1.bg || []).some(t => t.st === 'run'), 'bgRun=' + b1.bgRun + ' ' + JSON.stringify((b1.bg || []).map(t => [t.kind, t.st, t.desc])).slice(0, 160));
    await bridge(['index']);
    { const row = JSON.parse(fs.readFileSync(path.join(WD, 'index.json'), 'utf8')).rows.find(x => x.id === id2);
      check('background step: the chat list says Claude is still working', row && ((row.bg && row.bg.run >= 1) || (row.bgf && row.bgf.n >= 1)), row ? JSON.stringify({ bg: row.bg, bgf: row.bgf }) : 'no row'); }
    const vo = last(await bridge(['vscode', '--id', id2, '--ask-if-helpers'], '', { env: { ...ENV, WD_TERM_DRYRUN: '1' } }));
    check('Open in VS Code while a step works: asks first', vo.ok === false && vo.helpers >= 1, JSON.stringify(vo).slice(0, 120));
    const sr = await waitFor(() => { const x = runOf(); return x && x.self ? x : null; }, 45000);
    check('Claude writes by itself when the step finishes: the desk sees a reply starting', !!sr, sr ? sr.rid : 'no reply started');
    if (sr) { r = await bridge(['attach', '--id', id2]); check('…and the desk follows it to the end (finished-kiwi)', done(r).ok && /finished-kiwi/i.test(words(r)), words(r).slice(0, 60)); }
    const b2 = state(id2) || {};
    check('after that: the same Claude still running, nothing working', alive(b2.pid) && alive(b2.cpid) && b2.cpid === b1.cpid && !b2.busy && !b2.bgRun, 'busy=' + b2.busy + ' bgRun=' + b2.bgRun);
    // a background helper: listed, its report readable, and closing the chat waits for it
    r = await bridge(['send', '--id', id2, ...M], 'Use the Agent tool with run_in_background set to true, subagent_type general-purpose, model haiku, description "Fruit check", and this prompt: "Run the bash command sleep 20, then reply with just the words pear report." Then reply with just: helper started. Later, when the helper is done, reply with just the word helper-back.');
    const b3 = state(id2) || {};
    check('background helper: counted as working', done(r).ok && b3.bgRun >= 1, 'bgRun=' + b3.bgRun);
    let ho = last(await bridge(['helpers', '--id', id2]));
    check('helpers list: shows it working', ho.ok && (ho.list || []).some(t => /Fruit check/.test(t.desc) && t.st === 'run'), JSON.stringify((ho.list || []).map(t => [t.desc, t.st])).slice(0, 200));
    const ro = last(await bridge(['release', '--id', id2]));
    await sleep(3000);
    check('closing the chat while a helper works: its Claude is NOT shut down', ro.helpers >= 1 && alive(b3.pid) && alive(b3.cpid), 'helpers=' + ro.helpers + ' alive=' + alive(b3.pid));
    { const t = Date.now(); while (Date.now() - t < 120000 && alive(b3.pid)) await sleep(500); }
    check('…and it closes once the helper is back', !alive(b3.pid) && !alive(b3.cpid));
    ho = last(await bridge(['helpers', '--id', id2]));
    const ht = (ho.list || []).find(t => /Fruit check/.test(t.desc));
    check('helper back: listed as done', ht && ht.st === 'done', ht ? ht.st : JSON.stringify(ho).slice(0, 160));
    if (ht) { const rp = last(await bridge(['helpers', '--id', id2, '--task', ht.id])); check('"What it found": the helper’s report', rp.ok && /pear report/i.test(rp.rep || ''), String(rp.rep || rp.x || '').slice(0, 80)); }
    stopAuto = true;
  }

  // 12. closes after the idle time (60 s here, an hour for real) and cleans up after itself
  const s7 = state(id); const t1 = Date.now();
  while (Date.now() - t1 < 95000 && s7 && alive(s7.pid)) await sleep(1000);
  await bridge(['index']);   // what the open desk does every 20 s: finishes replies nobody was following (here: the helper chat's last one)
  const left = fs.existsSync(path.join(WD, 'live')) ? fs.readdirSync(path.join(WD, 'live')) : [];
  check('closes when idle, leaves nothing behind', s7 && !alive(s7.pid) && !alive(s7.cpid) && !left.length, ((Date.now() - t1) / 1000).toFixed(0) + ' s, left: ' + left.join(','));
} catch (e) { check('ran without crashing', false, String(e && e.stack || e)); }
finally {
  // stop any helper still running, then delete everything this check made
  try { for (const n of fs.readdirSync(path.join(WD, 'live'))) { if (!/^[0-9a-f-]{36}\.json$/.test(n)) continue; const s = JSON.parse(fs.readFileSync(path.join(WD, 'live', n), 'utf8')); try { process.kill(s.pid, 'SIGTERM'); } catch {} try { process.kill(s.cpid, 'SIGTERM'); } catch {} } } catch {}
  for (const f of fakes) { if (typeof f === 'string') fs.rmSync(f, { force: true }); else try { f.kill(); } catch {} }
  await sleep(1500);
  const C = path.join(os.homedir(), '.claude');
  const projDir = path.join(C, 'projects', PROJ.replace(/[^A-Za-z0-9]/g, '-'));
  fs.rmSync(projDir, { recursive: true, force: true });
  fs.rmSync(path.join('/private/tmp', 'claude-' + process.getuid(), PROJ.replace(/[^A-Za-z0-9]/g, '-')), { recursive: true, force: true });   // background steps' output files
  for (const id of ids) for (const d of ['session-env', 'file-history', 'todos']) fs.rmSync(path.join(C, d, id), { recursive: true, force: true });
  try { for (const n of fs.readdirSync(path.join(C, 'todos'))) if (ids.some(id => n.startsWith(id))) fs.rmSync(path.join(C, 'todos', n), { force: true }); } catch {}
  fs.rmSync(TMP, { recursive: true, force: true });
  const real = path.join(os.homedir(), '.workdesk');
  const leaked = ids.filter(id => fs.existsSync(path.join(real, 'chats', id + '.json')) || fs.existsSync(path.join(real, 'live', id + '.json')));
  check('cleanup: nothing left in the real desk or Claude folders', !leaked.length && !fs.existsSync(projDir) && !fs.existsSync(TMP));
  const bad = res.filter(x => !x.ok).length;
  console.log(`\n${res.length - bad}/${res.length} checks passed`);
  process.exit(bad ? 1 : 0);
}
