// Workdesk checks: the desk on the Mac and the phone view, on made-up chats (test/fixtures.mjs) with fake Claude runs.
//   node test/run.mjs            (makes a fake home in /private/tmp, runs the checks, deletes it)
//   KEEP=1 node test/run.mjs     (keeps the fake home + screenshots so you can look at them; delete them after)
//   PLAYWRIGHT=/path/to/node_modules/playwright if Playwright isn't installed in this folder
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { makeHome } from './fixtures.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');
const TMP = fs.mkdtempSync('/private/tmp/wdtest.');
const HOME = makeHome(TMP), SHOTS = path.join(TMP, 'shots');
const PORT = 47000 + Math.floor(Math.random() * 900);
const BASE = `http://127.0.0.1:${PORT}`;
const res = [];
const check = (name, ok, info = '') => { res.push({ name, ok: !!ok, info }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (info ? ' — ' + info : '')); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 8000, step = 150) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await sleep(step); } return null; }
const dbGet = () => fetch(BASE + '/api/db').then(r => r.json());
const dbSet = (p, data) => fetch(BASE + '/api/db', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op: 'set', p, data }) });

// 1. a fake home with made-up chats, a desk that is already set up (its areas are added below), and the phone link saved
fs.mkdirSync(SHOTS);
const DESK_LINK = 'https://claude.ai/artifact/TestDeskLink0123456789';
fs.writeFileSync(path.join(HOME, '.workdesk', 'desk.json'), JSON.stringify({ v: 1, setup: 1, deskUrl: DESK_LINK, phone: { awake: true, on: true } }));
// the COPY of the desk page where the desk looks for a newer version of itself (the checks change this copy)
const DF = path.join(HOME, 'workdesk', 'desk', 'index.html');
const BUILD = /const WD_BUILD='[^']*';/;
const stampOf = h => crypto.createHash('sha256').update(h.replace(BUILD, "const WD_BUILD='';")).digest('hex').slice(0, 16);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

const srv = spawn(process.execPath, [path.join(HERE, 'server.mjs')], { env: { ...process.env, FAKE_HOME: HOME, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'pipe'] });
srv.stderr.on('data', d => process.stderr.write('[server] ' + d));
await until(() => fetch(BASE + '/api/db').then(r => r.ok), 8000);
const browser = await chromium.launch();
const errs = { mac: [], phone: [] };
try {
  // ---------- Mac ----------
  const mctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const M = await mctx.newPage(); await M.addInitScript(() => { window.$ = id => document.getElementById(id); }); M.on('pageerror', e => errs.mac.push(String(e)));
  // ideas that the old desk split into 3 cards: they should come back as the one idea that was said
  const RAW = 'Make a video about our winter candles. Also post a carousel on Friday. And email the list about it.', T0 = new Date().toISOString();
  const T1 = new Date().toISOString().replace('T', ' ').slice(0, 19);
  for (const [i, [name, words]] of [['Orders & customers', 'order orders refund wholesale email packing schedule'], ['Website', 'site checkout code script database bug'], ['Marketing', 'instagram post posts blog logo ideas']].entries())
    await dbSet('branches/barea' + i, { id: 'barea' + i, name, color: i, words, added: T1, rank: i + 1 });
  const seed = (id, title, text, order) => dbSet('ideas/' + id, { id, title, text, raw: RAW, dept: 'mkt', deptName: 'Marketing', by: 'auto', sure: false, status: 'open', chat: null, sorted: true, sortedBy: 'claude', order, added: T0 });
  await seed('iseedsplit', 'Video about winter candles', 'Make a video about our winter candles', 0);
  await seed('iseedsplit-1', 'Carousel on Friday', 'Post a carousel on Friday', 1);
  await seed('iseedsplit-2', 'Email the list', 'Email the list about the video', 2);
  await M.goto(BASE + '/mac');
  check('Mac: desk connects to the chat copy', await until(() => M.evaluate(() => document.body.classList.contains('live') && __T.chats.some(c => c.real)), 20000));
  const st = await until(async () => { const d = (await dbGet()).docs, h = d['phone/state']; const rows = Object.keys(d).filter(k => k.startsWith('phone_chats/')).map(k => d[k]); return h && rows.length && rows.length === h.ids.length ? { h, rows } : null; }, 10000);
  check('Mac: shares the open chats for the phone (one row each)', !!st, st ? st.rows.length + ' chats' : 'no phone rows');
  const KEY = /\b(?:sk|rk)_live_[A-Za-z0-9]{10,}|\bAKIA[0-9A-Z]{16}\b|\bghp_[A-Za-z0-9]{30,}|\bsk-ant-[A-Za-z0-9_-]{20,}|whsec_[A-Za-z0-9]{20,}|BEGIN [A-Z ]*PRIVATE KEY/;
  check('Mac: no key-like text in what is shared', st && !KEY.test(JSON.stringify(st.rows)));
  check('Mac: keeps the Mac awake (caffeinate -i -t 300)', await until(() => M.evaluate(() => __fake.caf.length > 0 && __fake.caf[0].join(' ') === '-i -t 300')));
  check('Mac: "Use on your phone" shows on the desk', await M.isVisible('#phoneDesk'));
  { const d = await until(async () => { const x = (await dbGet()).docs; return x['ideas/iseedsplit'] && x['ideas/iseedsplit'].text === RAW && !x['ideas/iseedsplit-1'] && !x['ideas/iseedsplit-2'] ? x : null; }, 8000);
    check('Ideas: an idea split into 3 cards earlier is put back as one card, in the words you said', !!d); }
  await M.evaluate(() => { go('work', false); select('ideas'); }); await sleep(300);
  { const ideaN = async () => Object.keys((await dbGet()).docs).filter(k => k.startsWith('ideas/')).length, n0 = await ideaN();
    const SAID = 'Film a video about packing orders. Then cut it into three clips. Also post it on Monday.';
    await M.fill('#ideaText', SAID); await M.click('#ideaAdd');
    const ok1 = await until(async () => (await ideaN()) === n0 + 1, 4000); await sleep(2500);
    const d = (await dbGet()).docs, mine = Object.keys(d).filter(k => k.startsWith('ideas/')).map(k => d[k]).filter(r => r.text === SAID);
    check('Ideas: a new idea is saved as ONE card, words unchanged, nothing else added', ok1 && (await ideaN()) === n0 + 1 && mine.length === 1 && !mine[0].dept, (await ideaN()) - n0 + ' new card(s)');
    await M.screenshot({ path: path.join(SHOTS, 'mac-ideas.png') }); }
  await M.evaluate(() => go('desk', false)); await sleep(300);
  await M.click('#phoneDesk');
  check('Mac: phone dialog has QR, link and awake box', await until(() => M.evaluate(() => !$('phoneOv').hidden && !!document.querySelector('.qrbox svg path') && $('phLink').textContent === 'https://claude.ai/artifact/TestDeskLink0123456789' && $('phAwake').checked && /Phone link is on/.test($('phState').textContent))));
  await M.screenshot({ path: path.join(SHOTS, 'mac-phone-dialog.png') });
  await M.click('#phX');

  // the chat the checks use: open, idle, not in another window
  const X = await M.evaluate(() => { const ok = c => c.real && c.has !== false && !(c.lv && c.lv.status === 'busy') && !(__T.RUN[c.id] && !__T.RUN[c.id].done) && !c.sched && !c.quiet;
    const l = __T.chats.filter(ok); return ((l.find(c => c.s === 'n' && !c.lv) || l.find(c => !c.lv) || l.find(c => c.s === 'n') || l[0]) || {}).id; });   // a chat no window has open, so a real session can't start working on it mid-test
  check('Mac: found an idle chat to test with', !!X, X);
  const openX = async () => { await M.evaluate(id => { go('work', false); __T.openChat(id); }, X); await sleep(300); };
  const idle = () => until(() => M.evaluate(id => !__T.RUN[id], X), 25000);
  const sendMac = async (script, text) => { await idle(); await M.evaluate(s => { __fake.script = s; }, script); await openX(); await M.fill('#reply', text); await M.click('#send'); };

  await sleep(3000); const w0 = (await dbGet()).writes;
  await sendMac('slow', 'Test message from the desk check');
  check('Mac: after Send, one small row says Claude is working', await until(() => M.evaluate(() => { const r = document.querySelector('#askCard .run'); return r && /Claude is working/.test(r.textContent) && $('runNow').textContent.length > 0 && r.getBoundingClientRect().height < 64; }), 3000));
  check('Mac: reply box stays open while Claude works', await M.evaluate(() => !$('compose').hidden && $('reply').getBoundingClientRect().height > 20));
  await M.fill('#reply', 'Follow-up typed while Claude works'); await M.click('#send');
  check('Mac: a message typed while Claude works waits (shown once, not sent yet)', await until(() => M.evaluate(() => /Follow-up typed while Claude works/.test(($('askCard').querySelector('.qline') || {}).textContent || '') && !__fake.sent.some(s => /Follow-up typed/.test(s.text)) && $('reply').value === ''), 2000));
  check('Mac: no repeated "Working…" line in the chat', await M.evaluate(() => !document.querySelector('#tin .m-work')));
  check('Mac: row has Stop; "Next: …" shows (right side) when another chat needs you', await M.evaluate(() => { const r = document.querySelector('#askCard .run'), b = $('navNext'), needOther = __T.needs().some(c => c.id !== __T.cur); return !!r.querySelector('[data-stop]') && !r.querySelector('.nextln') && (!b.hidden) === needOther; }));
  check('Mac: the Back/Next row sits right ABOVE the text box, as wide as the box, Next on the right, a short name', await M.evaluate(() => { const b = $('navNext'); if (b.hidden) return true; const row = $('navRow').getBoundingClientRect(), r = b.getBoundingClientRect(), box = $('compose').getBoundingClientRect(); return /^Next: /.test(b.textContent) && row.bottom <= box.top + 1 && box.top - row.bottom < 40 && Math.abs(row.width - box.width) < 2 && Math.abs(r.right - box.right) < 2 && r.height >= 36 && r.height <= 56 && b.querySelector('.nt').textContent.length <= 34; }));
  await M.screenshot({ path: path.join(SHOTS, 'mac-working-1440.png') });
  { const go = await M.$('#navNext:not([hidden])'); if (go) { const want = await go.getAttribute('data-go'); await go.click(); check('Mac: clicking the line opens that chat', await until(() => M.evaluate(w => __T.cur === w, want), 2000)); await M.screenshot({ path: path.join(SHOTS, 'mac-next-opened.png') }); await openX(); } }
  const c1 = await M.textContent('#runClock'); await sleep(1300); const c2 = await M.textContent('#runClock');
  check('Mac: the clock counts up', c1 !== c2, c1 + ' → ' + c2);
  check('Mac: the row follows the steps', await until(() => M.evaluate(() => /Reading notes\.md|Update the notes file/.test($('runNow').textContent)), 3000), await M.textContent('#runNow'));
  await M.setViewportSize({ width: 1000, height: 760 }); await sleep(250);
  check('Mac: card fits at 1000 px', await M.evaluate(() => { const r = document.querySelector('#askCard .run'); return r && r.scrollWidth <= r.clientWidth + 1; }));
  await M.screenshot({ path: path.join(SHOTS, 'mac-working-1000.png') });
  await M.setViewportSize({ width: 1440, height: 900 });
  check('Mac: when Claude finishes, the waiting message goes by itself', await until(() => M.evaluate(() => __fake.sent.some(s => /Follow-up typed while Claude works/.test(s.text))), 12000));
  await idle();
  check('Mac: when Claude finishes, the row goes and the reply box is there', await until(() => M.evaluate(() => !document.querySelector('#askCard .run') && !document.querySelector('.qline') && !$('compose').hidden), 9000));
  const w1 = (await dbGet()).writes;
  const changed = Object.keys(w1).filter(k => k.startsWith('phone_chats/') && w1[k] !== w0[k]);
  check('Mac: while Claude works, only that chat’s row is rewritten', changed.length >= 1 && changed.every(k => k === 'phone_chats/' + X), changed.join(', ') + ' · writes to that row: ' + ((w1['phone_chats/' + X] || 0) - (w0['phone_chats/' + X] || 0)));
  check('Mac: the fake run got the message', await M.evaluate(() => __fake.sent.some(s => /Test message from the desk check/.test(s.text))));

  { await openX(); const nSent = () => M.evaluate(() => __fake.sent.length), s0 = await nSent();
    await M.fill('#reply', 'Follow-up typed while Claude works'); await M.click('#send');
    check('Mac: the same words again within 10 minutes → asks first', (await until(() => M.evaluate(() => !$('toast').hidden && /same message/.test($('toast').textContent) && !!document.querySelector('#toast .tact')), 2000)) && (await nSent()) === s0);
    await M.click('#toast .tact');
    check('Mac: "Send again" sends it', await until(async () => (await nSent()) === s0 + 1, 3000));
    await until(() => M.evaluate(() => !!document.querySelector('#askCard .run')), 3000);
    await M.fill('#reply', 'Follow-up typed while Claude works'); await M.click('#send');
    check('Mac: the same words while Claude is on them → not sent or saved twice', await until(() => M.evaluate(() => /already working on this same message/.test($('toast').textContent) && !document.querySelector('.qline')), 2000) && (await nSent()) === s0 + 1);
    await idle(); }
  await sendMac('long', 'Long test');
  await until(() => M.evaluate(() => !!document.querySelector('#askCard .run [data-stop]')), 3000);
  await M.click('#askCard .run [data-stop]');
  check('Mac: Stop Claude stops the run', await until(() => M.evaluate(id => __fake.stopIds.includes(id), X), 3000));
  await until(() => M.evaluate(() => !document.querySelector('#askCard .run')), 9000);

  await sendMac('ask', 'Ask test');
  check('Mac: a held step shows Allow / Don’t allow (reply box stays)', await until(() => M.evaluate(() => !!document.querySelector('#askCard .okq [data-okyes]') && !!document.querySelector('#askCard .okq [data-okno]') && !$('compose').hidden), 4000));
  check('Mac: the Allow card has VS Code’s choices (don’t ask again, tell Claude instead)', await M.evaluate(() => { const b = document.querySelector('#askCard .okq'); return !!(b && b.querySelector('[data-okalways]') && b.querySelector('[data-okfix]') && /Don’t ask again means: No more asking for commands/.test(b.textContent)); }));
  await M.screenshot({ path: path.join(SHOTS, 'mac-allow.png') });
  await M.click('#askCard [data-okyes]');
  check('Mac: Allow writes the answer', await until(() => M.evaluate(() => __fake.answers.some(a => a.data.allow === true && !a.data.always)), 3000));
  await until(() => M.evaluate(() => !document.querySelector('#askCard .run,#askCard .okq')), 9000);
  await sendMac('ask', 'Ask test: don’t ask again');
  await until(() => M.evaluate(() => !!document.querySelector('#askCard .okq [data-okalways]')), 4000);
  await M.click('#askCard [data-okalways]');
  check('Mac: Allow, and don’t ask again → the answer says so', await until(() => M.evaluate(() => __fake.answers.some(a => a.data.allow === true && a.data.always === true)), 3000));
  await until(() => M.evaluate(() => !document.querySelector('#askCard .run,#askCard .okq')), 9000);
  await sendMac('ask', 'Ask test: do this instead');
  await until(() => M.evaluate(() => !!document.querySelector('#askCard .okq [data-okfix]')), 4000);
  await M.click('#askCard [data-okfix]');
  await M.fill('#askCard .oknote', 'Leave the folder, just list it');
  await M.click('#askCard [data-oksend]');
  check('Mac: Tell Claude what to do instead → no, with your words', await until(() => M.evaluate(() => __fake.answers.some(a => a.data.allow === false && a.data.note === 'Leave the folder, just list it')), 3000));
  await until(() => M.evaluate(() => !document.querySelector('#askCard .run,#askCard .okq')), 9000);
  // the chat is also open in a VS Code tab: the message waits for Send anyway
  { const v0 = await M.evaluate(() => __fake.sent.length);
    await sendMac('vso', 'VS Code tab test');
    check('Mac: chat also open in a VS Code tab → Send anyway card, words stay in the box', await until(() => M.evaluate(n => !!document.querySelector('#askCard [data-a="__vsgo"]') && $('reply').value === 'VS Code tab test' && !__T.RUN[__T.cur] && __fake.sent[n].args.includes('--ask-if-vscode'), v0), 4000));
    await M.screenshot({ path: path.join(SHOTS, 'mac-vscode-tab.png') });
    await M.click('#askCard [data-a="__vsgo"]');
    check('Mac: Send anyway sends it (with --force) and empties the box', await until(() => M.evaluate(n => __fake.sent.slice(n).some(x => x.args.includes('--force') && /VS Code tab test/.test(x.text)) && $('reply').value === '', v0), 4000));
    await until(() => M.evaluate(() => !document.querySelector('#askCard .run,#askCard .okq,#askCard [data-a="__vsgo"]')), 9000); }

  // ---------- a question from Claude (its multiple-choice box) ----------
  await sendMac('question', 'Question test');
  check('Mac: a question from Claude shows its options (reply box stays)', await until(() => M.evaluate(() => { const b = document.querySelector('#askCard .qask'); return b && /Which color\?/.test(b.textContent) && b.querySelectorAll('[data-qv]').length === 2 && !$('compose').hidden; }), 5000));
  check('Mac: the chat shows "Claude asked you" in the list', await M.evaluate(id => __T.byId(id).s === 'n' && /Claude asked you/.test(__T.byId(id).why || ''), X));
  await M.screenshot({ path: path.join(SHOTS, 'mac-question.png') });
  await M.click('#askCard [data-qv="Blue"]');
  check('Mac: one tap answers a one-question box (answer goes back as Claude’s own answers)', await until(() => M.evaluate(() => __fake.answers.some(a => a.data.allow === true && a.data.answers && a.data.answers['Which color?'] === 'Blue')), 3000));
  check('Mac: after answering, the chat shows what you picked', await until(() => M.evaluate(() => /You answered: Blue/.test($('tin').textContent) || /You picked/.test($('tin').textContent)), 4000));
  await idle();
  await sendMac('qmulti', 'Two questions test');
  await until(() => M.evaluate(() => !!document.querySelector('#askCard .qask [data-qsend]')), 5000);
  await M.click('#askCard [data-qv="M"]');
  await M.click('#askCard [data-qsend]');
  check('Mac: Send with a question still open → says which one, sends nothing', await until(() => M.evaluate(() => /Answer this one first: Which days/.test($('toast').textContent) && !__fake.answers.some(a => a.data.answers && a.data.answers['Which size?'])), 2000));
  await M.check('#askCard input[value="Mon"]'); await M.check('#askCard input[value="Wed"]'); await M.fill('#askCard .qother[data-qi="1"]', 'Sat too');
  await M.click('#askCard [data-qsend]');
  check('Mac: two questions (one pick-any + your own words) go back together', await until(() => M.evaluate(() => __fake.answers.some(a => a.data.answers && a.data.answers['Which size?'] === 'M' && a.data.answers['Which days?'] === 'Mon, Wed, Sat too')), 3000));
  await idle();

  // ---------- mode and model, and a plan to approve ----------
  await openX();
  check('Mac: reply box has a mode and a model picker', await M.evaluate(() => !$('copts').hidden && $('pkMode').options.length === 4 && $('pkModel').options.length === 5 && !$('picBtn').hidden));
  await M.selectOption('#pkMode', 'plan'); await M.selectOption('#pkModel', 'sonnet');
  check('Mac: the choice is kept for this chat and says what it does', await M.evaluate(id => (__T.META.pick || {})[id] && __T.META.pick[id].m === 'plan' && __T.META.pick[id].md === 'sonnet' && /plans first/.test($('pkHint').textContent), X));
  await sendMac('plan', 'Plan test');
  check('Mac: the reply runs with that mode and model', await until(() => M.evaluate(() => { const s = __fake.sent[__fake.sent.length - 1]; return s && /Plan test/.test(s.text) && s.args.join(' ').includes('--mode plan --model sonnet'); }), 3000));
  check('Mac: a plan shows to read, with Go ahead / Change the plan', await until(() => M.evaluate(() => { const b = document.querySelector('#askCard .plan'); return b && /Plan: make hi\.txt/.test(b.querySelector('.planbox').textContent) && !!b.querySelector('[data-plango]') && !!b.querySelector('[data-planfix]'); }), 5000));
  await M.screenshot({ path: path.join(SHOTS, 'mac-plan.png') });
  await M.click('#askCard [data-planfix]'); await M.fill('#askCard .plannote', 'Call it hello.txt instead'); await M.click('#askCard [data-plansend]');
  check('Mac: Change the plan sends your note back (nothing is done)', await until(() => M.evaluate(() => __fake.answers.some(a => a.data.allow === false && a.data.note === 'Call it hello.txt instead')), 3000));
  check('Mac: the chat stays in plan mode until a plan is approved', await M.evaluate(id => __T.META.pick[id].m === 'plan', X));
  await idle();
  await sendMac('plan', 'Plan test 2');
  await until(() => M.evaluate(() => !!document.querySelector('#askCard .plan [data-plango]')), 5000);
  await M.click('#askCard [data-plango]');
  check('Mac: Go ahead approves the plan; the rest runs in the usual mode', await until(() => M.evaluate(() => __fake.answers.some(a => a.data.allow === true && a.data.mode === 'auto')), 3000));
  check('Mac: after Go ahead the chat leaves plan mode (model stays)', await until(() => M.evaluate(id => { const p = (__T.META.pick || {})[id] || {}; return !p.m && p.md === 'sonnet' && $('pkMode').value === ''; }, X), 3000));
  await idle(); await openX(); await M.selectOption('#pkModel', '');
  check('Mac: back to the usual model', await M.evaluate(id => !(__T.META.pick || {})[id], X));
  await M.evaluate(() => openNew());
  check('Mac: New chat window has the mode and model pickers too', await M.evaluate(() => !$('nPick').hidden && $('nMode').options.length === 4 && $('nModel').options.length === 5));
  await M.click('#nX');

  // ---------- the desk updates itself ----------
  { const real = fs.readFileSync(DF, 'utf8');
    check('Desk file carries its own stamp (so the desk knows when it changed)', (BUILD.exec(real) || [''])[0] === "const WD_BUILD='" + stampOf(real) + "';");
    await M.evaluate(() => dispatchEvent(new Event('focus'))); await sleep(800);
    check('Mac: no "Update the desk" while the file on the Mac is this desk', await M.evaluate(() => $('updBtn').hidden && !document.querySelector('#railUpd')));
    fs.writeFileSync(DF, real + '\n<!-- test: sk_live_' + 'A'.repeat(24) + ' -->\n');
    await M.evaluate(() => dispatchEvent(new Event('focus')));
    check('Mac: a changed desk file → "Update the desk" shows in the left menu', await until(() => M.evaluate(() => !!document.querySelector('#railUpd')), 5000));
    await M.click('#railUpd');
    check('Mac: refuses to update with key-like text in the file (nothing published)', await until(() => M.evaluate(() => /looks like a key/.test($('toast').textContent) && !__fake.pubHtml), 4000));
    const next = real + '\n<!-- changed by a test -->\n'; fs.writeFileSync(DF, next);
    await M.evaluate(() => dispatchEvent(new Event('focus'))); await sleep(800);
    await M.click('#railUpd');
    const pub = await until(() => M.evaluate(() => __fake.pubHtml), 5000);
    check('Mac: Update the desk publishes the file from the Mac, stamped', !!pub && pub.includes('<!-- changed by a test -->') && pub.includes("const WD_BUILD='" + stampOf(next) + "';"));
    check('Mac: it notes what it updated to (desk.json)', await M.evaluate(e => !!__T.META.upd && __T.META.upd.to === e, stampOf(next)));
    fs.writeFileSync(DF, real); }

  // ---------- phone ----------
  const pctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const P = await pctx.newPage(); await P.addInitScript(() => { window.$ = id => document.getElementById(id); }); P.on('pageerror', e => errs.phone.push(String(e)));
  await P.goto(BASE + '/phone');
  check('Phone: shows the phone view', await until(() => P.evaluate(() => document.body.classList.contains('phonev') && !!$('vPhone')), 8000));
  check('Phone: says the Mac is connected', await until(() => P.evaluate(() => /Your Mac is connected/.test($('pvMac').textContent)), 4000));
  const counts = await P.evaluate(() => { const l = __T.PV.st.chats; return { need: l.filter(o => o.s === 'n' || o.ok).length, all: l.length, rows: document.querySelectorAll('.pvrow').length, tab: document.querySelector('[data-pt="need"] b').textContent }; });
  check('Phone: Needs you list matches', counts.rows === counts.need && +counts.tab === counts.need, JSON.stringify(counts));
  check('Phone: every row says what it needs in one short line', await P.evaluate(() => { const r = document.querySelectorAll('.pvrow'); return [...r].every(x => (x.querySelector('.pvl') || {}).textContent); }));
  await P.screenshot({ path: path.join(SHOTS, 'phone-list.png') });
  { const first = await P.$('.pvrow.need'); if (first) { await first.tap(); await sleep(1500); await P.screenshot({ path: path.join(SHOTS, 'phone-need.png') }); await P.tap('[data-pback]'); await sleep(300); } }
  await P.tap('[data-pt="all"]');
  check('Phone: All open lists every open chat', await until(() => P.evaluate(n => document.querySelectorAll('.pvrow').length === n, counts.all), 2000));
  check('Phone: no sideways scroll (list)', await P.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await P.tap(`[data-pc="${X}"]`);
  check('Phone: chat opens with its latest messages', await until(() => P.evaluate(() => document.querySelectorAll('#pvT .md,#pvT .m-you').length > 0), 3000));
  check('Phone: more of the chat loads from the Mac', await until(() => P.evaluate(id => !!__T.PV.hist[id] && !document.querySelector('.pvold'), X), 8000));
  check('Phone: no sideways scroll (chat)', await P.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  check('Phone: the chat starts with what Claude needs (or says nothing is needed)', await P.evaluate(id => { const o = __T.PV.st.chats.find(c => c.id === id), t = $('pvCard').textContent; return (o.s === 'n' || o.ok) ? /What Claude needs from you/.test(t) : /Nothing needed|Claude is working/.test(t); }, X));
  await P.screenshot({ path: path.join(SHOTS, 'phone-chat.png') });

  const sendPhone = async (script, text) => { await idle(); await until(() => P.evaluate(id => { const o = __T.PV.st.chats.find(c => c.id === id); return o && !o.run && !o.ok && !$('pvComp').hidden; }, X), 15000); await M.evaluate(s => { __fake.script = s; }, script); await P.fill('#pvText', text); await P.tap('#pvSend'); };
  await sendPhone('slow', 'Reply from the phone check');
  check('Phone: shows "Sending to your Mac…"', await until(() => P.evaluate(() => /Sending to your Mac|Sent\. Claude/.test(($('pvSt') || {}).textContent || '')), 2000));
  check('Phone: the Mac sent it to the chat', await until(() => M.evaluate(() => __fake.sent.some(s => /Reply from the phone check/.test(s.text))), 8000));
  check('Phone: shows Claude working + Stop, reply box stays', await until(() => P.evaluate(() => !!document.querySelector('#pvCard .run [data-pk="stop"]') && !$('pvComp').hidden), 6000));
  await P.screenshot({ path: path.join(SHOTS, 'phone-working.png') });
  check('Phone: the Mac confirmed it (status line hides behind the working card)', await until(() => P.evaluate(id => { const c = __T.PV.cmds[__T.PV.lastCmd[id]]; return c && c.done && c.ok && !document.querySelector('#pvSt'); }, X), 6000));
  check('Phone: reply box comes back when Claude finishes', await until(() => P.evaluate(() => !document.querySelector('#pvCard .run') && !$('pvComp').hidden), 14000));

  await sendPhone('ask', 'Phone ask test');
  check('Phone: a held step shows Allow / Don’t allow (and VS Code’s other choices)', await until(() => P.evaluate(() => !!document.querySelector('#pvCard .okq [data-okyes]') && !!document.querySelector('#pvCard .okq [data-okalways]') && !!document.querySelector('#pvCard .okq [data-okfix]')), 9000));
  await P.screenshot({ path: path.join(SHOTS, 'phone-allow.png') });
  check('Phone: no sideways scroll (Allow card)', await P.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await P.tap('#pvCard [data-okyes]');
  check('Phone: Allow reaches the Mac', await until(() => M.evaluate(() => __fake.answers.filter(a => a.data.allow === true).length >= 2), 8000));
  check('Phone: says it was allowed', await until(() => P.evaluate(() => /Allowed/.test(($('pvSt') || {}).textContent || '')), 6000));
  await until(() => P.evaluate(() => !document.querySelector('#pvCard .run,#pvCard .okq') && !$('pvComp').hidden), 14000);

  await sendPhone('ask', 'Phone deny test');
  await until(() => P.evaluate(() => !!document.querySelector('#pvCard .okq [data-okno]')), 9000);
  await P.tap('#pvCard [data-okno]');
  check('Phone: Don’t allow reaches the Mac', await until(() => M.evaluate(() => __fake.answers.some(a => a.data.allow === false && !a.data.note)), 8000));
  await until(() => P.evaluate(() => !document.querySelector('#pvCard .run,#pvCard .okq') && !$('pvComp').hidden), 14000);

  await sendPhone('ask', 'Phone always test');
  await until(() => P.evaluate(() => !!document.querySelector('#pvCard .okq [data-okalways]')), 9000);
  await P.tap('#pvCard [data-okalways]');
  check('Phone: Allow, and don’t ask again reaches the Mac', await until(() => M.evaluate(() => __fake.answers.filter(a => a.data.allow === true && a.data.always === true).length >= 2), 8000));
  await until(() => P.evaluate(() => !document.querySelector('#pvCard .run,#pvCard .okq') && !$('pvComp').hidden), 14000);

  await sendPhone('ask', 'Phone instead test');
  await until(() => P.evaluate(() => !!document.querySelector('#pvCard .okq [data-okfix]')), 9000);
  await P.tap('#pvCard [data-okfix]');
  await P.fill('#pvCard .oknote', 'Only list the folder');
  await P.tap('#pvCard [data-oksend]');
  check('Phone: Tell Claude what to do instead reaches the Mac', await until(() => M.evaluate(() => __fake.answers.some(a => a.data.allow === false && a.data.note === 'Only list the folder')), 8000));
  await until(() => P.evaluate(() => !document.querySelector('#pvCard .run,#pvCard .okq') && !$('pvComp').hidden), 14000);

  { const v0 = await M.evaluate(() => __fake.sent.length);
    await sendPhone('vso', 'Phone VS Code tab test');
    check('Phone: chat also open in a VS Code tab → Send anyway card', await until(() => P.evaluate(() => !!document.querySelector('#pvCard [data-pk="vsgo"]') && /Phone VS Code tab test/.test($('pvCard').textContent)), 9000));
    await P.screenshot({ path: path.join(SHOTS, 'phone-vscode-tab.png') });
    await P.tap('#pvCard [data-pk="vsgo"]');
    check('Phone: Send anyway sends it from the Mac (with --force)', await until(() => M.evaluate(n => __fake.sent.slice(n).some(x => x.args.includes('--force') && /Phone VS Code tab test/.test(x.text)), v0), 8000));
    await until(() => P.evaluate(() => !document.querySelector('#pvCard .run,#pvCard .okq,#pvCard [data-pk="vsgo"]') && !$('pvComp').hidden), 14000); }

  await sendPhone('question', 'Phone question test');
  check('Phone: a question from Claude shows its options', await until(() => P.evaluate(() => { const b = document.querySelector('#pvCard .qask'); return b && /Which color\?/.test(b.textContent) && b.querySelectorAll('[data-qv]').length === 2; }), 9000));
  await P.screenshot({ path: path.join(SHOTS, 'phone-question.png') });
  await P.tap('#pvCard [data-qv="Red"]');
  check('Phone: one tap answers it on the Mac', await until(() => M.evaluate(() => __fake.answers.some(a => a.data.answers && a.data.answers['Which color?'] === 'Red')), 8000));
  check('Phone: says the answer was sent', await until(() => P.evaluate(() => /Answer sent/.test(($('pvSt') || {}).textContent || '') || !document.querySelector('#pvCard .qask')), 6000));
  await until(() => P.evaluate(() => !document.querySelector('#pvCard .run,#pvCard .okq') && !$('pvComp').hidden), 14000);
  check('Phone: has a mode and a model picker', await P.evaluate(() => !$('pvPk').hidden && $('pvMode').options.length === 4 && $('pvModel').options.length === 5));
  await P.selectOption('#pvMode', 'plan');
  await sendPhone('plan', 'Phone plan test');
  check('Phone: the reply runs in the picked mode (and the Mac keeps it for this chat)', await until(() => M.evaluate(id => { const s = __fake.sent[__fake.sent.length - 1]; return s && /Phone plan test/.test(s.text) && s.args.join(' ').includes('--mode plan') && (__T.META.pick || {})[id] && __T.META.pick[id].m === 'plan'; }, X), 8000));
  check('Phone: a plan shows to read, with Go ahead', await until(() => P.evaluate(() => { const b = document.querySelector('#pvCard .plan'); return b && /Plan: make hi\.txt/.test(b.textContent) && !!b.querySelector('[data-plango]'); }), 9000));
  await P.screenshot({ path: path.join(SHOTS, 'phone-plan.png') });
  check('Phone: no sideways scroll (plan)', await P.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await P.tap('#pvCard [data-plango]');
  check('Phone: Go ahead approves the plan on the Mac', await until(() => M.evaluate(() => __fake.answers.filter(a => a.data.allow === true && a.data.mode === 'auto').length >= 2), 8000));
  check('Phone: the chat leaves plan mode after Go ahead', await until(() => P.evaluate(() => $('pvMode').value === ''), 9000) && await M.evaluate(id => !((__T.META.pick || {})[id] || {}).m, X));
  await until(() => P.evaluate(() => !document.querySelector('#pvCard .run,#pvCard .okq') && !$('pvComp').hidden), 14000);

  await sendPhone('long', 'Phone stop test');
  await until(() => P.evaluate(() => !!document.querySelector('#pvCard .run [data-pk="stop"]')), 9000);
  const n1 = await P.textContent('#pvCard .run small'); await sleep(6000); const n2 = await P.textContent('#pvCard .run small').catch(() => '');
  check('Phone: "Now:" keeps moving during a long run', n1 && n2 && n1 !== n2, n1 + ' → ' + n2);
  await P.fill('#pvText', 'Phone message while Claude works'); await P.tap('#pvSend');
  check('Phone: can type while Claude works; the Mac keeps it until Claude finishes', (await until(() => M.evaluate(id => ((__T.META.q || {})[id] || []).some(x => /Phone message while Claude works/.test(x.text)), X), 8000)) && !(await M.evaluate(() => __fake.sent.some(s => /Phone message while Claude works/.test(s.text)))));
  check('Phone: shows it will send when Claude finishes', await until(() => P.evaluate(() => /will send when Claude finishes/.test($('pvQ').textContent)), 6000));
  await P.screenshot({ path: path.join(SHOTS, 'phone-working.png') });
  await M.evaluate(() => { __fake.script = 'normal'; });
  await P.tap('#pvCard [data-pk="stop"]');
  check('Phone: Stop reaches the Mac', await until(() => M.evaluate(id => __fake.stopIds.filter(x => x === id).length >= 2, X), 8000));
  check('Phone: after Claude stops, the waiting message is sent', await until(() => M.evaluate(() => __fake.sent.some(s => /Phone message while Claude works/.test(s.text))), 12000));
  await until(() => P.evaluate(() => !document.querySelector('#pvCard .run')), 14000);

  await idle();
  await openX(); await M.click('#chMore'); await M.click('[data-pop="vsc"]');
  { const inVS = await M.evaluate(id => { const c = __T.byId(id); return !!(c.lv && c.lv.entry === 'claude-vscode'); }, X);
    check('Mac: ⋯ → Open in VS Code' + (inVS ? ' (tab open → asks to close it first)' : ''), inVS ? await until(() => M.evaluate(() => /already open in a VS Code tab/.test($('toast').textContent)), 3000) : await until(() => M.evaluate(id => __fake.vscode.includes(id), X), 3000)); }
  check('Mac: "Use on your phone" is in the left menu', await M.evaluate(() => { go('work', false); return !!document.querySelector('#railPhone'); }));
  // old or unknown requests are refused
  await dbSet('phone_cmd/test-old', { id: 'test-old', k: 'reply', chat: X, text: 'old one', at: new Date(Date.now() - 13 * 36e5).toISOString() });
  await dbSet('phone_cmd/test-dup', { id: 'test-dup', k: 'reply', chat: X, text: 'Phone message while Claude works', typed: true, at: new Date().toISOString() });
  await dbSet('phone_cmd/test-taken', { id: 'test-taken', k: 'reply', chat: X, text: 'taken one', at: new Date().toISOString(), taken: new Date().toISOString() });
  await dbSet('phone_cmd/test-nochat', { id: 'test-nochat', k: 'reply', chat: '00000000-0000-4000-8000-000000000000', text: 'x', at: new Date().toISOString() });
  const acks = await until(async () => { const d = (await dbGet()).docs; return d['phone_cmd/test-old']?.done && d['phone_cmd/test-nochat']?.done ? [d['phone_cmd/test-old'], d['phone_cmd/test-nochat']] : null; }, 8000);
  check('Mac: refuses a request older than 12 hours', acks && !acks[0].ok && /12 hours/.test(acks[0].x), acks && acks[0].x);
  check('Mac: refuses a request for an unknown chat', acks && !acks[1].ok, acks && acks[1].x);
  check('Mac: the old request was never sent', await M.evaluate(() => !__fake.sent.some(s => s.text === 'old one')));
  { const d = await until(async () => { const x = (await dbGet()).docs; return x['phone_cmd/test-dup']?.done && x['phone_cmd/test-taken']?.done ? x : null; }, 8000);
    check('Mac: the same phone message twice within 10 minutes is not sent again', d && !d['phone_cmd/test-dup'].ok && /same message/.test(d['phone_cmd/test-dup'].x) && (await M.evaluate(() => __fake.sent.filter(s => /Phone message while Claude works/.test(s.text)).length)) === 1, d && d['phone_cmd/test-dup'].x);
    check('Mac: a phone request already started before a restart is never run twice', d && !d['phone_cmd/test-taken'].ok && /restarted/.test(d['phone_cmd/test-taken'].x) && !(await M.evaluate(() => __fake.sent.some(s => s.text === 'taken one'))), d && d['phone_cmd/test-taken'].x); }

  // ---------- two replies back to back: the second starts while the desk is still tidying up after the first ----------
  { await idle(); await openX();
    await M.evaluate(() => { __fake.script = 'normal'; });
    await M.evaluate(id => { liveSend(__T.byId(id), 'Back-to-back first', 'Back-to-back first', true); }, X);
    await until(() => M.evaluate(id => !!__T.RUN[id] && __T.RUN[id].done, X), 8000);
    await M.evaluate(id => { __fake.script = 'vsc'; liveSend(__T.byId(id), 'Back-to-back second', 'Back-to-back second', true); }, X);
    check('Mac: a reply that starts while the last one is being tidied up is followed to its end', await until(() => M.evaluate(id => !__T.RUN[id] && !!__T.META.vsc[id], X), 15000));
    await M.evaluate(id => { delete __T.META.vsc[id]; }, X); await sleep(300); }

  // ---------- a step that needs VS Code (claude.ai pages) ----------
  await sendMac('vsc', 'Make the review page');
  await idle();
  { const ok = await until(() => M.evaluate(() => !!document.querySelector('#askCard [data-a="__vsc"]') && /Put the new scripts on the review page/.test($('askCard').textContent)), 9000);
    const why = ok ? '' : await M.evaluate(id => { const c = __T.byId(id); return JSON.stringify({ vsc: __T.META.vsc, run: !!__T.RUN[id], cur: __T.cur === id, view: __T.view, s: c.s, lv: c.lv, lastAt: c.row && c.row.lastAt, den: __T.META.den[id], q: (__T.META.q || {})[id], sent: __fake.sent.slice(-3).map(x => x.script + ':' + x.text.slice(0, 50)), card: ($('askCard').textContent || '').slice(0, 160) }); }, X);
    check('Mac: a reply ending "NEEDS VS CODE: …" shows Finish in VS Code', ok, why); }
  check('Mac: that chat now needs you (blue dot)', await M.evaluate(id => __T.byId(id).s === 'n', X));
  check('Phone: says it needs VS Code on the Mac', await until(() => P.evaluate(() => /Needs VS Code on your Mac/.test($('pvCard').textContent) && /review page/.test($('pvCard').textContent)), 8000));
  await M.screenshot({ path: path.join(SHOTS, 'mac-needs-vscode.png') }); await P.screenshot({ path: path.join(SHOTS, 'phone-needs-vscode.png') });
  { const inVS = await M.evaluate(id => { const c = __T.byId(id); return !!(c.lv && c.lv.entry === 'claude-vscode'); }, X);
    await M.click('#askCard [data-a="__vsc"]');
    if (inVS) check('Mac: Finish in VS Code (chat open in an old VS Code tab → asks to close it first)', await until(() => M.evaluate(() => /old VS Code tab/.test($('toast').textContent)), 3000));
    else check('Mac: Finish in VS Code opens the chat with the message typed in', await until(() => M.evaluate(() => __fake.vcmds.some(c => / --prompt 'Put the new scripts on the review page'$/.test(c)) && !__T.META.vsc[__T.cur]), 3000));
    if (inVS) { await M.click('#askCard [data-a="__vscx"]'); }
    check('Mac: after that, the card goes', await until(() => M.evaluate(() => !document.querySelector('#askCard [data-a="__vsc"]')), 3000));
    check('Phone: the VS Code card goes too (within a few seconds)', await until(() => P.evaluate(() => !/Needs VS Code on your Mac/.test($('pvCard').textContent)), 6000)); }

  // ---------- a photo from the phone ----------
  await until(() => P.evaluate(id => { const o = __T.PV.st.chats.find(c => c.id === id); return o && !o.run && !o.ok && !$('pvComp').hidden; }, X), 15000);
  check('Phone: has an Add photo button', await until(() => P.evaluate(() => !!$('pvPicBtn') && !$('pvPicBtn').hidden), 4000));
  await P.setInputFiles('#pvFile', { name: 'a.png', mimeType: 'image/png', buffer: PNG });
  check('Phone: a picked photo shows small above the box', await until(() => P.evaluate(() => document.querySelectorAll('#pvPics .pvthumb:not(.up)').length === 1), 6000));
  await P.tap('#pvPics [data-pxdel]');
  check('Phone: × takes it away (and off the servers)', await until(async () => (await P.evaluate(() => !document.querySelector('#pvPics .pvthumb'))) && (await fetch(BASE + '/api/asset', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"op":"list"}' }).then(r => r.json())).n === 0, 4000));
  await P.setInputFiles('#pvFile', { name: 'b.png', mimeType: 'image/png', buffer: PNG });
  await until(() => P.evaluate(() => document.querySelectorAll('#pvPics .pvthumb:not(.up)').length === 1), 6000);
  await P.screenshot({ path: path.join(SHOTS, 'phone-photo.png') });
  await P.fill('#pvText', 'What is wrong on this screen?'); await P.tap('#pvSend');
  const sentPic = await until(() => M.evaluate(() => (__fake.sent.find(s => /What is wrong on this screen\?/.test(s.text)) || {}).text), 10000);
  const upDir = path.join(HOME, '.workdesk/uploads'), upFiles = fs.existsSync(upDir) ? fs.readdirSync(upDir) : [];
  check('Phone → Mac: the photo is saved on the Mac and the chat gets its path', !!sentPic && upFiles.length === 1 && sentPic.includes(path.join(upDir, upFiles[0])) && fs.statSync(path.join(upDir, upFiles[0])).size > 50, upFiles.join(','));
  check('Mac: the photo is taken off Claude’s servers once the Mac has it', await until(async () => (await fetch(BASE + '/api/asset', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"op":"list"}' }).then(r => r.json())).n === 0, 4000));
  check('Phone: the photo clears from the box after sending', await P.evaluate(() => !document.querySelector('#pvPics .pvthumb')));
  await idle();

  // ---------- a picture on the Mac ----------
  { await openX();
    await M.setInputFiles('#picFile', { name: 'shot.png', mimeType: 'image/png', buffer: PNG });
    check('Mac: a picked picture shows small above the box', await until(() => M.evaluate(() => document.querySelectorAll('#picRow .pvthumb:not(.up)').length === 1), 5000));
    const macPics = () => (fs.existsSync(upDir) ? fs.readdirSync(upDir) : []).filter(n => n.includes('-mac-'));
    check('Mac: it is saved on the Mac right away', macPics().length === 1, macPics().join(','));
    await M.click('#picRow [data-mxdel]');
    check('Mac: × takes it away (and deletes the saved copy)', await until(async () => (await M.evaluate(() => !document.querySelector('#picRow .pvthumb'))) && macPics().length === 0, 3000));
    await M.setInputFiles('#picFile', { name: 'shot2.png', mimeType: 'image/png', buffer: PNG });
    await until(() => M.evaluate(() => document.querySelectorAll('#picRow .pvthumb:not(.up)').length === 1), 5000);
    await M.screenshot({ path: path.join(SHOTS, 'mac-picture.png') });
    await M.evaluate(() => { __fake.script = 'normal'; });
    await M.fill('#reply', 'What is on this picture?'); await M.click('#send');
    const sent = await until(() => M.evaluate(() => (__fake.sent.find(s => /What is on this picture\?/.test(s.text)) || {}).text), 5000);
    check('Mac: the chat gets the picture’s place on the Mac', !!sent && macPics().length === 1 && sent.includes(path.join(upDir, macPics()[0])) && /Read tool/.test(sent), macPics().join(','));
    check('Mac: the picture clears from the box after sending', await M.evaluate(() => !document.querySelector('#picRow .pvthumb')));
    await idle(); }

  // ---------- close a chat: a button right under the model choice in every open chat (Mac and phone), with Undo ----------
  { await idle(); await openX();
    check('Mac: an open chat has Close chat right under the model choice (not up top)', await M.evaluate(() => { const b = $('chClose'), r = b.getBoundingClientRect(), m = $('pkModel').getBoundingClientRect(); return !b.hidden && /Close chat/.test(b.textContent) && !$('chHead').contains(b) && !$('copts').hidden && r.top >= m.bottom && r.top - m.bottom < 40 && r.bottom <= innerHeight; }));
    await M.screenshot({ path: path.join(SHOTS, 'mac-close-button.png') });
    await M.click('#chClose');
    check('Mac: Close chat closes it (under Closed chats) and lets its kept Claude go', await until(() => M.evaluate(id => __T.closed.includes(id) && !!__T.META.closed[id] && /Closed “/.test($('toast').textContent) && __fake.released.includes(id), X), 3000));
    await M.click('.ri[data-sel="closed"]');
    check('Mac: Closed chats show the area each was closed from', await until(() => M.evaluate(id => { const r = document.querySelector(`.rb[data-id="${id}"]`), t = r && r.querySelector('.btag'); return !!t && t.textContent.trim().length > 0 && !!t.querySelector('.bi svg') && [...document.querySelectorAll('.rb[data-id]')].every(b => b.querySelector('.btag')); }, X), 3000));
    await M.screenshot({ path: path.join(SHOTS, 'mac-closed-tags.png') });
    await M.click('#toast .tact');
    check('Mac: Undo opens it again', await until(() => M.evaluate(id => !__T.closed.includes(id) && !__T.META.closed[id], X), 3000));
    await until(() => P.evaluate(id => (__T.PV.st.chats || []).some(c => c.id === id), X), 10000);
    if (await P.evaluate(() => !!document.querySelector('[data-pback]'))) await P.tap('[data-pback]');
    await P.tap('[data-pt="all"]'); await P.tap(`[data-pc="${X}"]`);
    check('Phone: an open chat has Close chat right under the model choice, above the message box', await until(() => P.evaluate(() => { const b = document.querySelector('#pvClose'); if (!b || b.closest('.pvch')) return false; const r = b.getBoundingClientRect(), m = $('pvModel').getBoundingClientRect(), t = $('pvText').getBoundingClientRect(); return /Close chat/.test(b.textContent) && r.top >= m.bottom && r.top - m.bottom < 40 && r.left < m.right && r.right > m.left && r.bottom <= t.top; }), 5000));
    await P.screenshot({ path: path.join(SHOTS, 'phone-close-button.png') });
    check('Phone: no sideways scroll (Close chat under the model)', await P.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await P.tap('#pvClose');
    check('Phone: back to the list right away, with Undo', await until(() => P.evaluate(() => !document.querySelector('#pvClose') && /Closed “/.test($('toast').textContent) && !!document.querySelector('#toast .tact')), 3000));
    check('Phone: Close reaches the Mac (closed, kept Claude let go)', await until(() => M.evaluate(id => __T.closed.includes(id) && __fake.released.filter(x => x === id).length >= 2, X), 8000));
    await P.tap('#toast .tact');
    check('Phone: Undo opens it again on the Mac', await until(() => M.evaluate(id => !__T.closed.includes(id), X), 8000));
    await until(() => P.evaluate(id => (__T.PV.st.chats || []).some(c => c.id === id), X), 10000);
    await P.tap('[data-pt="all"]'); await P.tap(`[data-pc="${X}"]`); }   // the phone back inside the chat, as the next checks expect

  // ---------- helpers, wait for next reply, being told (and taken) when another chat needs you, next-chat bar, links ----------
  { await idle(); await openX();
    const CH = id => path.join(HOME, '.workdesk', 'chats', id + '.json');
    const rowSet = (id, patch) => { const r = JSON.parse(fs.readFileSync(CH(id), 'utf8')); Object.assign(r, patch); fs.writeFileSync(CH(id), JSON.stringify(r)); };
    const freshReply = (id, text, asks) => { const at = new Date().toISOString(); rowSet(id, { lastClaude: text, lastClaudeAt: at, lastAt: at, lastRole: 'claude', asks: !!asks, status: 'waiting', pendingAsk: null, perm: '' }); };
    const refresh = () => M.evaluate(() => __T.refreshLive());
    const others = await M.evaluate(x => __T.chats.filter(c => c.real && c.has !== false && c.id !== x && !c.sched && !__T.closed.includes(c.id) && !(c.lv && c.lv.status === 'busy') && !__T.RUN[c.id] && c.row).slice(0, 3).map(c => c.id), X);
    const [B, C, D] = others;
    // 1. wait for Claude's next reply
    check('Mac: "Wait for next reply" sits next to Close chat', await M.evaluate(() => { const w = $('chWait'), c = $('chClose'); return !w.hidden && /Wait for next reply/.test(w.textContent) && Math.abs(w.getBoundingClientRect().top - c.getBoundingClientRect().top) < 4; }));
    await M.click('#chWait');
    check('Mac: waiting takes the chat out of Needs you and says so', await until(() => M.evaluate(id => !!__T.META.wait[id] && __T.byId(id).s === 'w' && /Waiting for Claude’s next reply/.test($('askCard').textContent) && /Stop waiting/.test($('chWait').textContent) && !__T.needs().some(c => c.id === id), X), 3000));
    await M.screenshot({ path: path.join(SHOTS, 'mac-wait.png') });
    check('Mac: while waiting, "Next: …" is in the row above the box', await until(() => M.evaluate(() => { const b = $('navNext'); return !__T.needs().length || (!b.hidden && b.getBoundingClientRect().bottom <= $('compose').getBoundingClientRect().top + 1); }), 3000));
    // 2. another chat needs you while the one you're in needs nothing → pop-up, then it takes you there, then back after you answer
    await M.evaluate(() => { $('reply').value = ''; });
    freshReply(B, 'Can you check the new page and tell me if it looks right?', true); await refresh();
    check('Mac: another chat needs you → a pop-up names it and counts down', await until(() => M.evaluate(b => { const e = $('apop'); return !e.hidden && /Claude needs you/.test(e.textContent) && e.textContent.includes(__T.byId(b).n.slice(0, 20)) && /Taking you there in/.test(e.textContent); }, B), 6000));
    await M.screenshot({ path: path.join(SHOTS, 'mac-alert.png') });
    check('Mac: …and takes you there (the chat you were in needed nothing)', await until(() => M.evaluate(b => __T.cur === b, B), 6000));
    check('Mac: "← Back to …" (left side of the row above the box) shows where you were, with a short name', await until(() => M.evaluate(x => { const b = $('navBack'), r = b.getBoundingClientRect(), box = $('compose').getBoundingClientRect(), nm = __T.byId(x).n; return !b.hidden && /^←Back to /.test(b.textContent) && b.textContent.includes(nm.slice(0, 15)) && b.querySelector('.nt').textContent.length <= 36 && Math.abs(r.left - box.left) < 2 && r.bottom <= box.top + 1 && ($('navNext').hidden || $('navNext').getBoundingClientRect().left >= r.right); }, X), 2000));
    await M.screenshot({ path: path.join(SHOTS, 'mac-back.png') });
    await M.evaluate(() => { __fake.script = 'normal'; });
    await M.fill('#reply', 'Looks right'); await M.click('#send');
    check('Mac: after you answer there, it takes you back', await until(() => M.evaluate(x => __T.cur === x && /Back to/.test($('toast').textContent), X), 5000));
    // 3. typing in the chat you're in: no jump, only the pop-up
    await M.evaluate(() => { __T.JUMP.at = 0; });
    await M.fill('#reply', 'I am typing'); await M.type('#reply', ' now');
    freshReply(C, 'Should I send the email to the list today?', true); await refresh();
    check('Mac: while you type, the pop-up shows but doesn’t move you', await until(() => M.evaluate(c => { const e = $('apop'); return !e.hidden && e.textContent.includes(__T.byId(c).n.slice(0, 20)) && !/Taking you there/.test(e.textContent) && /Later/.test(e.textContent); }, C), 6000));
    await sleep(4000);
    check('Mac: …and you stay where you are', await M.evaluate(x => __T.cur === x, X));
    await M.click('#apop [data-ap="stay"]');
    check('Mac: Later closes the pop-up', await until(() => M.evaluate(() => $('apop').hidden), 2000));
    await M.fill('#reply', ''); await M.evaluate(x => { __T.JUMP.at = 0; }, X);
    // 4. a step that needs your OK in another chat → taken there, Allow, back
    await sleep(6500);   // no typing for a moment
    await M.evaluate(c => { __fake.script = 'ask'; __T.openChat(c); }, C);
    await M.fill('#reply', 'Please do the cleanup'); await M.click('#send');
    await M.evaluate(x => __T.openChat(x), X);
    check('Mac: an OK needed in another chat → the pop-up says what', await until(() => M.evaluate(() => !$('apop').hidden && /wants your OK/.test($('apop').textContent)), 6000));
    check('Mac: …it takes you to the Allow card', await until(() => M.evaluate(c => __T.cur === c && !!document.querySelector('#askCard .okq [data-okyes]'), C), 7000));
    await M.click('#askCard [data-okyes]');
    check('Mac: after Allow, back to where you were', await until(() => M.evaluate(x => __T.cur === x && /Back to/.test($('toast').textContent), X), 5000));
    await until(() => M.evaluate(c => !__T.RUN[c], C), 15000);
    await M.evaluate(() => { __fake.script = 'normal'; __T.JUMP.at = 0; });
    // 5. helpers: a chat whose helpers are working
    const Z = crypto.randomUUID(), PJ = path.join(HOME, '.claude', 'projects', '-fake'), now = Date.now();
    fs.mkdirSync(path.join(PJ, Z, 'subagents'), { recursive: true });
    fs.writeFileSync(path.join(PJ, Z + '.jsonl'), JSON.stringify({ type: 'user', uuid: 'u1', timestamp: new Date(now - 60e3).toISOString(), message: { role: 'user', content: 'Study the videos in batches' } }) + '\n' + JSON.stringify({ type: 'assistant', uuid: 'a1', timestamp: new Date(now - 50e3).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'I started 3 helpers. I’ll put it together when they come back.' }] } }) + '\n');
    fs.writeFileSync(path.join(PJ, Z, 'subagents', 'agent-hdone1.meta.json'), JSON.stringify({ agentType: 'general-purpose', description: 'Study batch 03', finished: true }));
    fs.writeFileSync(path.join(PJ, Z, 'subagents', 'agent-hdone1.jsonl'), JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'SubagentHandback', input: { message: 'Found 3 hooks: **one**, two, three.' } }] } }) + '\n');
    const zRow = { id: Z, name: 'Helper test chat', title: '', firstPrompt: 'Study the videos in batches', cwd: HOME, startedAt: new Date(now - 60e3).toISOString(), lastAt: new Date(now - 50e3).toISOString(), lastClaude: 'I started 3 helpers. I’ll put it together when they come back.', lastClaudeAt: new Date(now - 50e3).toISOString(), lastYou: 'Study the videos in batches', lastYouAt: new Date(now - 60e3).toISOString(), lastRole: 'claude', nYou: 1, nClaude: 1, nSteps: 3, status: 'waiting', file: path.join(PJ, Z + '.jsonl') };
    fs.writeFileSync(CH(Z), JSON.stringify(zRow));
    const LV = path.join(HOME, '.workdesk', 'live'); fs.mkdirSync(LV, { recursive: true });
    const keepZ = (bg) => fs.writeFileSync(path.join(LV, Z + '.json'), JSON.stringify({ v: 1, pid: srv.pid, cpid: 0, id: Z, cwd: HOME, sid: Z, busy: false, rid: '', doneRid: '', starts: 1, why: [], self: false, bg, bgRun: bg.filter(t => t.st === 'run').length, lastAt: Date.now() }));
    keepZ([{ id: 'hrun1', kind: 'agent', desc: 'Study batch 01', st: 'run', start: now - 120e3, end: 0, now: 'Running grep "hook" notes.txt', tools: 7, tok: 9000 },
      { id: 'hrun2', kind: 'agent', desc: 'Study batch 02', st: 'run', start: now - 100e3, end: 0, now: 'Bash: python3 count.py', tools: 4, tok: 5000 },
      { id: 'hdone1', kind: 'agent', desc: 'Study batch 03', st: 'done', start: now - 110e3, end: now - 20e3, now: '', tools: 9, tok: 12000 }]);
    await refresh();
    check('Mac: a chat whose helpers are working is NOT in Needs you, and says so', await until(() => M.evaluate(z => { const c = __T.byId(z); return c && c.s === 'w' && /2 of 3 helpers working/.test(c.ask) && !__T.needs().some(x => x.id === z); }, Z), 8000));
    await M.evaluate(z => __T.openChat(z), Z);
    check('Mac: the chat shows its helpers like VS Code (3 helpers · 2 working · 1 done)', await until(() => M.evaluate(() => /3 helpers · 2 working · 1 done/.test($('hlpBar').textContent) && /Nothing needed from you/.test($('hlpBar').textContent)), 8000));
    await M.click('#hlpBar [data-hopen]');
    check('Mac: open the list → each helper with what it is doing now', await until(() => M.evaluate(() => { const r = [...document.querySelectorAll('#hlpBar .hrow')]; return r.length === 3 && /Study batch 01/.test(r[0].textContent) && /grep/.test(r[0].textContent) && r.some(x => x.classList.contains('h-done') && x.querySelector('[data-hrep]')); }), 8000));
    await M.screenshot({ path: path.join(SHOTS, 'mac-helpers.png') });
    await M.click('#hlpBar [data-hrep]');
    check('Mac: "What it found" shows what the helper brought back', await until(() => M.evaluate(() => !$('hlpOv').hidden && /Found 3 hooks/.test($('hlpBody').textContent) && !!$('hlpBody').querySelector('b')), 8000));
    await M.screenshot({ path: path.join(SHOTS, 'mac-helper-report.png') });
    await M.click('#hlpX');
    // phone: the same helpers
    await until(() => P.evaluate(z => (__T.PV.st.chats || []).some(c => c.id === z && c.hb), Z), 10000);
    if (await P.evaluate(() => !!document.querySelector('[data-pback]'))) await P.tap('[data-pback]');
    await P.tap('[data-pt="all"]'); await P.tap(`[data-pc="${Z}"]`);
    check('Phone: the chat shows its helpers (3 helpers · 2 working)', await until(() => P.evaluate(() => /3 helpers · 2 working/.test(($('pvHlp') || {}).textContent || '')), 6000));
    await P.tap('#pvHlp [data-ph="open"]');
    check('Phone: open the list → the helpers, from the Mac', await until(() => P.evaluate(() => document.querySelectorAll('#pvHlp .hrow').length === 3), 10000));
    await P.screenshot({ path: path.join(SHOTS, 'phone-helpers.png') });
    check('Phone: no sideways scroll with the helper list', await P.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await P.tap('#pvHlp [data-ph="rep"]');
    check('Phone: "What it found" shows the helper’s answer', await until(() => P.evaluate(() => /Found 3 hooks/.test(($('pvRep') || {}).textContent || '')), 10000));
    await P.tap('#pvRep [data-ph="repx"]');
    // helpers finish and Claude writes → you are told
    await M.evaluate(x => __T.openChat(x), X);
    await P.tap('[data-pback]'); await P.tap('[data-pt="all"]'); await P.tap(`[data-pc="${X}"]`);
    keepZ([{ id: 'hrun1', kind: 'agent', desc: 'Study batch 01', st: 'done', start: now - 120e3, end: Date.now(), now: '', tools: 7, tok: 9000 }, { id: 'hrun2', kind: 'agent', desc: 'Study batch 02', st: 'done', start: now - 100e3, end: Date.now(), now: '', tools: 4, tok: 5000 }, { id: 'hdone1', kind: 'agent', desc: 'Study batch 03', st: 'done', start: now - 110e3, end: now - 20e3, now: '', tools: 9, tok: 12000 }]);
    freshReply(Z, 'All 3 helpers are back. I put the skill together.', false); await refresh();
    check('Mac: helpers done and Claude replied → the desk tells you', await until(() => M.evaluate(z => !$('apop').hidden && /Claude replied/.test($('apop').textContent) && $('apop').textContent.includes('Helper test chat'), Z), 8000));
    await M.click('#apop [data-ap="stay"]');
    // 6. the phone: told and taken there, then back
    await M.evaluate(() => { __fake.script = 'normal'; });
    await until(() => P.evaluate(x => __T.PV.open === x, X), 3000);
    await P.evaluate(() => { document.activeElement && document.activeElement.blur(); __T.PV.jump.at = 0; __T.PV.alq = []; __T.PV.al = null; });
    check('Phone: while waiting, "Next: …" is in the row right above the box (right side)', await until(() => P.evaluate(() => { const b = document.querySelector('#pvNav .nnext'); if (!b) return !__T.PV.st || !(__T.PV.st.chats || []).some(o => o.s === 'n'); const r = b.getBoundingClientRect(), box = $('pvComp').getBoundingClientRect(); return r.bottom <= box.top + 1 && box.top - r.bottom < 40 && Math.abs(r.right - box.right) < 2; }), 4000));
    await P.screenshot({ path: path.join(SHOTS, 'phone-nextbar.png') });
    freshReply(D, 'Please approve the new prices?', true); await refresh();
    check('Phone: another chat needs you → a pop-up names it and counts down', await until(() => P.evaluate(d => { const e = $('pvApop'); return e && !e.hidden && /Claude needs you/.test(e.textContent) && /Taking you there/.test(e.textContent) && e.textContent.includes(((__T.PV.st.chats || []).find(o => o.id === d) || {}).n.slice(0, 18)); }, D), 10000));
    await P.screenshot({ path: path.join(SHOTS, 'phone-alert.png') });
    check('Phone: the pop-up sits below the title bar (Back stays free to tap)', await P.evaluate(() => { const e = $('pvApop'), hd = document.querySelector('#vPhone .pvch,#vPhone .pvh'); return !e || e.hidden || !hd || e.getBoundingClientRect().top >= hd.getBoundingClientRect().bottom; }));
    check('Phone: …and opens that chat, with "← Back to" on the left of the row above the box', await until(() => P.evaluate(d => { const b = $('pvBack2'); if (__T.PV.open !== d || !b) return false; const r = b.getBoundingClientRect(), box = $('pvComp').getBoundingClientRect(); return /Back to/.test(b.textContent) && Math.abs(r.left - box.left) < 2 && r.bottom <= box.top + 1; }, D), 7000));
    await P.screenshot({ path: path.join(SHOTS, 'phone-back.png') });
    await P.fill('#pvText', 'Approved'); await P.tap('#pvSend');
    check('Phone: after you answer there, back to where you were', await until(() => P.evaluate(x => __T.PV.open === x && /Back to/.test($('toast').textContent), X), 6000));
    // 7. Claude's next reply ends the wait
    freshReply(X, 'Here is the new draft.', false); await refresh();
    check('Mac: Claude’s next reply ends the wait', await until(() => M.evaluate(x => !__T.META.wait[x] && __T.byId(x).s !== 'w', X), 8000));
    // 8. links open in your default browser
    await M.evaluate(() => { const d = document.createElement('div'); d.id = 'lnkTest'; d.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:99999;background:#fff;padding:8px'; d.innerHTML = __T.md('Everything is on one page: https://claude.ai/artifact/TestLinkAbcDef123456'); document.body.appendChild(d); });
    await M.click('#lnkTest a');
    check('Mac: a link in a message opens in your default browser (not inside the desk)', await until(() => M.evaluate(() => __fake.opened.some(c => /^\/usr\/bin\/open 'https:\/\/claude\.ai\/artifact\/TestLinkAbcDef123456'$/.test(c))), 3000) && mctx.pages().length === 1);
    await M.evaluate(() => $('lnkTest').remove());
    // 9. Claude said "I'll tell you when it's live" and a background step is still running: working, not "finished"
    { const t0 = Date.now(), iso = ms => new Date(ms).toISOString(), line = o => fs.appendFileSync(path.join(PJ, Z + '.jsonl'), JSON.stringify(o) + '\n');
      keepZ([]);
      line({ type: 'user', uuid: 'u2', timestamp: iso(t0), message: { role: 'user', content: 'Okay, you can push them.' } });
      line({ type: 'user', uuid: 'u3', timestamp: iso(t0 + 1000), message: { role: 'user', content: [{ tool_use_id: 'toolu_bg1', type: 'tool_result', content: 'Command running in background with ID: bgtest1x. Output is being written to: /tmp/x/tasks/bgtest1x.output.' }] } });
      line({ type: 'assistant', uuid: 'a3', timestamp: iso(t0 + 2000), message: { role: 'assistant', content: [{ type: 'text', text: 'I’m on it. GitHub is still running its checks. I’ll tell you as soon as it’s live.' }] } });
      rowSet(Z, { lastYou: 'Okay, you can push them.', lastYouAt: iso(t0), lastClaude: 'I’m on it. GitHub is still running its checks. I’ll tell you as soon as it’s live.', lastClaudeAt: iso(t0 + 2000), lastAt: iso(t0 + 2000), lastRole: 'claude', asks: false, status: 'waiting' });
      await refresh();
      check('Mac: a background step still running → "Claude is still working", not "finished", not in Needs you', await until(() => M.evaluate(z => { const c = __T.byId(z); return c && c.s === 'w' && /Claude is still working: a background step is running/.test(c.ask) && !__T.needs().some(x => x.id === z); }, Z), 8000));
      await M.evaluate(z => __T.openChat(z), Z);
      check('Mac: that chat’s card says Claude is still working (no "Claude finished")', await until(() => M.evaluate(() => /still working/.test($('askCard').textContent) && !/Claude finished/.test($('askCard').textContent)), 4000));
      await M.screenshot({ path: path.join(SHOTS, 'mac-bg-working.png') });
      await M.evaluate(x => __T.openChat(x), X);
      line({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(Date.now()), content: '<task-notification>\n<task-id>bgtest1x</task-id>\n<status>completed</status>\n</task-notification>' });
      freshReply(Z, 'It’s live. The new page is up.', false); await refresh();
      check('Mac: the background step finished and Claude wrote → the desk tells you', await until(() => M.evaluate(() => !$('apop').hidden && /Claude replied/.test($('apop').textContent) && $('apop').textContent.includes('Helper test chat')), 8000));
      await M.click('#apop [data-ap="stay"]'); }
    // 10. a helper asks for your OK after Claude's reply ended: the Allow card still shows
    { const AD = path.join(HOME, '.workdesk', 'asks'), askId = Z + '.f7e6a2bd0cadf67cbc'; fs.mkdirSync(AD, { recursive: true });
      // an old idle VS Code tab of the same chat is open, and Claude Code noted "needs your permission"
      const SD = path.join(HOME, '.claude', 'sessions'); fs.mkdirSync(SD, { recursive: true });
      fs.writeFileSync(path.join(SD, 'oldtab.json'), JSON.stringify({ sessionId: Z, pid: srv.pid, status: 'idle', kind: 'interactive', entrypoint: 'claude-vscode', startedAt: Date.now() - 4 * 864e5 }));
      rowSet(Z, { status: 'permission', statusAt: new Date().toISOString(), lastEventAt: new Date().toISOString(), perm: 'Claude needs your permission to use Bash' }); await refresh();
      check('Mac: the desk’s own Claude runs the chat → never "only that window can answer it" (old VS Code tab open)', await until(() => M.evaluate(z => { const c = __T.byId(z); return c && c.row && c.row.kept && !(c.q && c.q.k === 'perm2'); }, Z), 6000));
      const ask = { askId, chat: Z, pid: srv.pid, tool: 'Bash', what: 'Remove my scratch folder', cmd: 'rm -rf /private/tmp/wd-nothing-here/body_merge', at: new Date().toISOString(), until: new Date(Date.now() + 864e5).toISOString() };
      fs.writeFileSync(path.join(AD, askId + '.json'), JSON.stringify(ask));
      await M.evaluate(a => { __fake.okw = { [a.chat]: { askId: a.askId, what: a.what, cmd: a.cmd, tool: a.tool, at: a.at, until: a.until } }; __T.JUMP.at = 0; }, ask);
      await refresh();
      check('Mac: a helper’s OK with no reply running → the chat needs you, and the desk follows it', await until(() => M.evaluate(z => { const c = __T.byId(z); return c && c.s === 'n' && (__fake.attachAsks || []).includes(z) && __T.RUN[z] && __T.RUN[z].ask && /Remove my scratch folder/.test(c.ask); }, Z), 10000));
      await M.evaluate(z => __T.openChat(z), Z);
      check('Mac: the Allow card shows for it', await until(() => M.evaluate(() => /Remove my scratch folder/.test($('askCard').textContent) && !!$('askCard').querySelector('[data-okyes]')), 4000));
      await M.screenshot({ path: path.join(SHOTS, 'mac-helper-ok.png') });
      await M.click('#askCard [data-okyes]');
      check('Mac: Allow sends the answer for that step', await until(() => M.evaluate(id => __fake.answers.some(a => a.askId === id && a.data.allow === true), askId), 4000));
      fs.rmSync(path.join(AD, askId + '.json'), { force: true }); fs.rmSync(path.join(AD, askId + '.answer.json'), { force: true });
      check('Mac: then the chat is not waiting on you any more', await until(async () => { await refresh(); return M.evaluate(z => { const c = __T.byId(z); return !(__T.RUN[z] && !__T.RUN[z].done) && c.s !== 'n'; }, Z); }, 10000));
      fs.rmSync(path.join(SD, 'oldtab.json'), { force: true }); rowSet(Z, { status: 'waiting', perm: '' }); await refresh();
      await M.evaluate(x => __T.openChat(x), X); }
    await idle();
    fs.rmSync(path.join(LV, Z + '.json'), { force: true }); fs.rmSync(CH(Z), { force: true }); await refresh();
    if (await P.evaluate(x => __T.PV.open !== x, X)) { if (await P.evaluate(() => !!document.querySelector('[data-pback]'))) await P.tap('[data-pback]'); await P.tap('[data-pt="all"]'); await P.tap(`[data-pc="${X}"]`); } }

  // ---------- edit an earlier message (last: it closes the test chat) ----------
  { await openX();
    const AT = '2026-12-28T10:00:00.000Z';
    await M.evaluate(([id, at]) => { const c = __T.byId(id); c.h = (c.h || []).concat([{ t: 'you', x: 'Edit me test', at, ed: 1 }, { t: 'c', x: 'An answer to edit.' }]); livePaintThread(c); }, [X, AT]);
    check('Mac: your earlier messages have Edit', await until(() => M.evaluate(at => !!document.querySelector(`#tin [data-edit="${at}"]`), AT), 3000));
    await M.evaluate(at => document.querySelector(`#tin [data-edit="${at}"]`).click(), AT);
    check('Mac: Edit opens your words to change, and says what happens', await until(() => M.evaluate(() => !$('edOv').hidden && $('edText').value === 'Edit me test' && /Closed chats/.test($('edOv').textContent) && /Leave it off to keep the files as they are now/.test($('edOv').textContent)), 2000));
    await M.screenshot({ path: path.join(SHOTS, 'mac-edit.png') });
    check('Mac: Edit has "Also undo the file changes", off unless you tick it', await M.evaluate(() => !!$('edUndo') && !$('edUndo').checked && /undo the file changes/.test($('edOv').textContent)));
    await M.fill('#edText', 'Edited words test'); await M.check('#edUndo'); await M.click('#edGo');
    check('Mac: the edit goes back to just before that message', await until(() => M.evaluate(at => { const s = __fake.sent[__fake.sent.length - 1]; return s && s.text === 'Edited words test' && s.args.includes('--before-at') && s.args[s.args.indexOf('--before-at') + 1] === at && s.args[s.args.indexOf('--before-text') + 1] === 'Edit me test' && s.args.includes('--undo-files'); }, AT), 3000));
    check('Mac: with the box ticked, the chat says the file changes were undone', await until(() => M.evaluate(() => /file changes Claude made after that message were undone/.test($('tin').textContent)), 3000));
    check('Mac: while it runs, what came after the edited message is left out', await until(() => M.evaluate(() => !/Edit me test|An answer to edit/.test($('tin').textContent) && /Edited words test/.test($('tin').textContent)), 3000));
    check('Mac: when it finishes, the chat as it was is closed (kept under Closed chats)', await until(() => M.evaluate(id => __T.closed.includes(id) && !!__T.META.closed[id] && __T.META.moved[id] === __fake.copyId, X), 12000));
    check('Mac: says what happened', await until(() => M.evaluate(() => /Edited, and the file changes after it were undone\. The chat goes on from your new message/.test($('toast').textContent)), 3000)); }

  // Mac goes away → the phone says so
  await M.close();
  const s0 = (await dbGet()).docs['phone/state'];
  await dbSet('phone/state', { ...s0, at: new Date(Date.now() - 10 * 60e3).toISOString() });
  await P.tap('[data-pback]');
  check('Phone: says when the Mac stopped checking in', await until(() => P.evaluate(() => /last checked in at/.test($('pvMac').textContent) && $('pvMac').classList.contains('old')), 4000));
  await P.screenshot({ path: path.join(SHOTS, 'phone-mac-away.png') });

  check('No page errors (Mac)', !errs.mac.length, errs.mac.slice(0, 3).join(' | '));
  check('No page errors (phone)', !errs.phone.length, errs.phone.slice(0, 3).join(' | '));
} catch (e) { check('test run finished', false, String(e && e.stack || e).slice(0, 600)); }
finally {
  await browser.close(); srv.kill();
  const f = res.filter(r => !r.ok).length;
  console.log(`\n${res.length - f}/${res.length} passed`);
  if (process.env.KEEP) console.log('kept: ' + TMP); else fs.rmSync(TMP, { recursive: true, force: true });
}
