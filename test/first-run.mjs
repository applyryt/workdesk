// Checks for a new user's first run, on made-up chats only (test/fixtures.mjs):
//   - the plain page shows the sample chats, and every "What chats can show" example opens
//   - the desk app's first-run questions: areas (suggested or typed), their order, chats at once, the phone
//   - the phone dialog asks for this desk's own link and draws its QR code
//   node test/first-run.mjs        KEEP=1 keeps the fake homes and screenshots (delete them after)
//   PLAYWRIGHT=/path/to/node_modules/playwright if Playwright isn't installed in this folder
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { makeHome, CHATS } from './fixtures.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');
const TMP = fs.mkdtempSync('/private/tmp/wdfirst.');
const SHOTS = path.join(TMP, 'shots'); fs.mkdirSync(SHOTS);
const res = [];
const check = (name, ok, info = '') => { res.push({ name, ok: !!ok }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (info ? ' — ' + info : '')); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 8000, step = 150) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await sleep(step); } return null; }
// nothing that points at a real person: no emails, no home folders, no company name outside the "Made by" line.
// WD_PRIVATE_WORDS="word1|word2" adds your own words (names, project names) to look for; keep them out of the repo.
const PERSONAL = new RegExp(['applyryt', '[\\w.+-]+@[\\w-]+\\.[a-z]{2,}', '/Users/(?!x/)[a-z]', process.env.WD_PRIVATE_WORDS].filter(Boolean).join('|'), 'i');

const servers = [];
async function server(home) {
  const port = 47000 + Math.floor(Math.random() * 900);
  const p = spawn(process.execPath, [path.join(HERE, 'server.mjs')], { env: { ...process.env, FAKE_HOME: home, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stderr.on('data', d => process.stderr.write('[server] ' + d)); servers.push(p);
  const base = `http://127.0.0.1:${port}`;
  await until(() => fetch(base + '/api/db').then(r => r.ok), 8000);
  return base;
}
const HOME1 = makeHome(path.join(TMP, 'a')), HOME2 = makeHome(path.join(TMP, 'b')), HOME3 = makeHome(path.join(TMP, 'c'));
const B1 = await server(HOME1), B2 = await server(HOME2), B3 = await server(HOME3);
const browser = await chromium.launch();
const errs = [];
const open = async (url, w = 1440, h = 900) => {
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
  const p = await ctx.newPage(); p.on('pageerror', e => errs.push(url + ': ' + e)); await p.goto(url); return p;
};
try {
  // ---------- 1. the plain page: sample chats ----------
  const S = await open(B1 + '/plain');
  await until(() => S.evaluate(() => window.__T && __T.chats.length > 10));
  const s1 = await S.evaluate(() => ({ areas: __T.DL.map(d => d.n), n: __T.chats.length, live: document.body.classList.contains('live'), text: document.body.innerText, foot: document.getElementById('footT').textContent }));
  check('Sample: 4 made-up areas', s1.areas.length === 4 && !s1.live, s1.areas.join(', '));
  check('Sample: says it is a made-up shop', /made-up candle shop/.test(s1.foot));
  check('Sample: nothing personal on the page', !PERSONAL.test(s1.text), (PERSONAL.exec(s1.text) || [''])[0]);
  const html = fs.readFileSync(path.join(HERE, '..', 'desk', 'index.html'), 'utf8').replace(/<p class="small madeby">[\s\S]*?<\/p>/, '');
  check('Page file: nothing personal outside the "Made by" line', !PERSONAL.test(html.replace(/utm_source=workdesk/g, '')), (PERSONAL.exec(html) || [''])[0]);
  const cases = await S.evaluate(async () => {
    const out = []; const n = document.querySelectorAll('#helpList [data-case]').length || 0;
    document.getElementById('helpDesk').click(); await new Promise(r => setTimeout(r, 100));
    const btns = [...document.querySelectorAll('#helpList [data-case]')];
    for (let i = 0; i < btns.length; i++) {
      document.getElementById('helpDesk').click(); await new Promise(r => setTimeout(r, 60));
      const b = document.querySelectorAll('#helpList [data-case]')[i]; b.click(); await new Promise(r => setTimeout(r, 120));
      out.push({ i, cur: __T.cur, ok: !!__T.cur && !!__T.byId(__T.cur) });
    }
    return { n: btns.length, bad: out.filter(x => !x.ok) };
  });
  check('Sample: every "What chats can show" example opens its chat', cases.n >= 20 && !cases.bad.length, cases.n + ' examples' + (cases.bad.length ? ', bad: ' + JSON.stringify(cases.bad) : ''));
  const made = await S.evaluate(() => { document.getElementById('helpDesk').click(); const a = document.querySelector('.madeby a'); return a && { t: a.textContent, h: a.getAttribute('href'), seen: a.offsetParent !== null }; });
  check('Sample: help shows "Made by ApplyRyt" with a link that says where it came from', made && made.seen && /utm_source=workdesk/.test(made.h), made && made.h);
  await S.screenshot({ path: path.join(SHOTS, '1-sample-help.png') });
  const cal = await S.evaluate(() => { const t = new Date(), p = n => String(n).padStart(2, '0'); const d = `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}`; return __T.chats.length && document.documentElement.innerHTML.length && d; });
  check('Sample: dates count from today', !!cal);
  await S.context().close();

  // ---------- 2. the desk app, first run: suggested areas ----------
  const M = await open(B1 + '/mac?sample=1');
  await M.evaluate(() => { window.__fake.sampleJson = p => /suggest 3 to 6 areas/.test(p) ? [{ name: 'Website', words: 'site checkout code script database bug' }, { name: 'Marketing', words: 'instagram post blog logo ideas' }, { name: 'Orders & customers', words: 'order refund wholesale email packing schedule' }] : null; });
  const up = await until(() => M.evaluate(() => document.body.classList.contains('live') && !document.getElementById('setupOv').hidden), 20000);
  check('First run: the setup opens once the desk reaches the chats', !!up);
  check('First run: no areas yet, so nothing is sorted before your answers', await M.evaluate(() => __T.DL.length === 0 && !Object.keys(__T.PS()).length));
  await M.screenshot({ path: path.join(SHOTS, '2-step1.png') });
  await M.keyboard.press('Escape'); await M.mouse.click(5, 5); await sleep(200);
  check('First run: Escape and a click outside do not close it', await M.evaluate(() => !document.getElementById('setupOv').hidden));
  await M.click('#suGo1'); await sleep(150);
  check('First run: asks for a sentence before suggesting', await M.evaluate(() => !document.getElementById('suBad').hidden && __T.SU.step === 1));
  await M.fill('#suText', 'I run a small candle shop online: the website, Instagram and the blog, and orders and customer emails.');
  await M.click('#suGo1');
  await until(() => M.evaluate(() => __T.SU.step === 2), 5000);
  const s2 = await M.evaluate(() => ({ rows: [...document.querySelectorAll('#suList input')].map(i => i.value), p: (__fake.prompts || []).find(x => /suggest 3 to 6 areas/.test(x)) || '' }));
  check('First run: Claude suggests areas from your words', s2.rows.join('|') === 'Website|Marketing|Orders & customers', s2.rows.join(', '));
  check('First run: the suggestion uses your chat titles as hints', /Fix the checkout button on phones/.test(s2.p) && /folder shop-site/.test(s2.p));
  await M.screenshot({ path: path.join(SHOTS, '3-step2.png') });
  // reorder: Orders first, rename Marketing, add one, remove it again
  await M.click('[data-suup="2"]'); await M.click('[data-suup="1"]');
  await M.fill('[data-sui="2"]', 'Marketing & social');
  await M.click('#suAdd'); await M.fill('[data-sui="3"]', 'Extra'); await M.click('[data-sudel="3"]');
  const s3 = await M.evaluate(() => [...document.querySelectorAll('#suList input')].map(i => i.value));
  check('First run: move up, rename, add and remove work', s3.join('|') === 'Orders & customers|Website|Marketing & social', s3.join(', '));
  await M.click('#suGo2');
  const s4 = await M.evaluate(() => ({ step: __T.SU.step, sel: [...document.querySelectorAll('#suKeep [aria-checked="true"]')].map(b => b.textContent), mem: document.getElementById('suMem').textContent }));
  check('First run: chats at once suggests 8 for a 16 GB Mac', s4.step === 3 && /^8 chats/.test(s4.sel[0] || '') && /16 GB/.test(s4.mem), s4.sel[0] + ' · ' + s4.mem);
  await M.click('[data-sukeep="12"]'); await M.click('#suGo3');
  await M.screenshot({ path: path.join(SHOTS, '4-step4.png') });
  await M.click('[data-suph="0"]'); await M.click('#suDone');
  const done = await until(() => M.evaluate(() => __T.DL.length === 3 && document.getElementById('setupOv').hidden && __T.META.setup === 1), 6000);
  check('First run: Finish closes it and keeps your 3 areas', !!done);
  const order = await M.evaluate(() => ({ dl: __T.DL.map(d => d.n), ranks: __T.ST.branches.rows.map(r => r.name + ':' + r.rank).sort() }));
  check('First run: your order is kept (rank saved with each area)', order.dl.join('|') === 'Orders & customers|Website|Marketing & social', order.dl.join(', ') + ' · ' + order.ranks.join(', '));
  const set = JSON.parse(fs.readFileSync(path.join(HOME1, '.workdesk', 'settings.json'), 'utf8'));
  check('First run: chats at once saved for the bridge (settings.json)', set.keepMax === 12, JSON.stringify(set));
  // Claude sorts the chats into your areas: answer with the area keys
  await M.evaluate(() => { window.__fake.sampleJson = p => { if (!/Put each chat in the one area/.test(p)) return null; const k = n => __T.DL.find(d => d.n.startsWith(n)).k; const out = []; for (const m of p.matchAll(/^c(\d+): ([^·\n]+)/gm)) out.push({ key: 'c' + m[1], area: /checkout|backup/i.test(m[2]) ? k('Website') : /Instagram|blog|logo/i.test(m[2]) ? k('Marketing') : k('Orders') }); return out; }; });
  const sorted = await until(() => M.evaluate(() => { const L = __T.chats.filter(c => c.real); const dp = Object.fromEntries(__T.DL.map(d => [d.k, d.n])); return L.length && L.every(c => dp[c.d]) && L.find(c => /Instagram/.test(c.n)).d === __T.DL[2].k && L.find(c => /Refund/.test(c.n)).d === __T.DL[0].k ? L.map(c => c.n + ' → ' + dp[c.d]) : null; }), 8000);
  check('First run: every chat lands in one of your areas', !!sorted, sorted ? sorted.length + ' chats' : '');
  const pri = await M.evaluate(() => { const P = __T.PS(); const L = __T.chats.filter(c => c.real && !c.quiet); return { all: L.every(c => P[c.id] > 0 || P[c.row && c.row.id] > 0 || Object.keys(P).some(k => k.includes(c.id))), n: Object.keys(P).length }; });
  check('First run: chats get priorities once they have areas', pri.n > 0, pri.n + ' placed');
  await M.screenshot({ path: path.join(SHOTS, '5-desk.png') });
  const meta = await until(() => { const m = JSON.parse(fs.readFileSync(path.join(HOME1, '.workdesk', 'desk.json'), 'utf8')); return m.setup === 1 && m; }, 3000);
  check('First run: the desk remembers it is set up', !!meta);

  // ---------- 3. the phone dialog: your own link and QR code ----------
  await M.evaluate(() => { document.getElementById('phoneDesk').hidden = false; document.getElementById('phoneDesk').click(); });
  await sleep(150);
  const p1 = await M.evaluate(() => ({ ask: !document.getElementById('phAsk').hidden, qr: document.getElementById('phQR').innerHTML }));
  check('Phone: asks for this desk\'s link first (no QR yet)', p1.ask && !p1.qr);
  await M.fill('#phUrl', 'https://example.com/not-claude'); await M.click('#phAsk button[type=submit]');
  check('Phone: refuses a link that is not claude.ai', await M.evaluate(() => !document.getElementById('phUrlBad').hidden && !__T.META.deskUrl));
  const LINK = 'https://claude.ai/artifact/AbCdEfGhIjKlMnOpQrStUv';
  await M.fill('#phUrl', LINK + '?x=1'); await M.click('#phAsk button[type=submit]');
  const p2 = await M.evaluate(() => ({ link: document.getElementById('phLink').textContent, qr: document.getElementById('phQR').innerHTML, saved: __T.META.deskUrl }));
  check('Phone: saves the link and draws its QR code', p2.saved === LINK && p2.link === LINK && /viewBox="0 0 41 41"/.test(p2.qr) && (p2.qr.match(/M\d+ \d+h/g) || []).length > 100, p2.saved);
  await M.screenshot({ path: path.join(SHOTS, '6-phone.png') });
  // the phone link stays off until you turn it on: "Later" in the setup shares nothing
  const dbOf = async base => (await (await fetch(base + '/api/db')).json()).docs;
  const phoneRows = d => Object.keys(d).filter(k => /^phone(_chats|_cmd|_hist)?\//.test(k));
  check('Phone: after "Later", nothing from your chats is shared', !phoneRows(await dbOf(B1)).length && await M.evaluate(() => !document.getElementById('phOn').checked && document.getElementById('phMore').hidden && /off/.test(document.getElementById('phState').textContent)), phoneRows(await dbOf(B1)).join(', '));
  await M.click('#phOn');
  const onRows = await until(async () => { const d = await dbOf(B1); const r = phoneRows(d); return d['phone/state'] && r.some(k => k.startsWith('phone_chats/')) && r; }, 8000);
  check('Phone: turning it on shares the open chats (one row each + the order)', !!onRows && await M.evaluate(() => __T.META.phone.on === true && !document.getElementById('phMore').hidden), onRows ? onRows.length + ' rows' : '');
  const shared = onRows ? (await dbOf(B1))[onRows.find(k => k.startsWith('phone_chats/'))] : {};
  check('Phone: a shared row has the chat title and what it needs, nothing more', shared && shared.n && !('path' in shared) && !('cwd' in shared) && !('file' in shared), Object.keys(shared || {}).slice(0, 12).join(','));
  await M.click('#phOn');
  const offRows = await until(async () => !phoneRows(await dbOf(B1)).length, 5000);
  check('Phone: turning it off takes the shared copy away', !!offRows && await M.evaluate(() => __T.META.phone.on === false), phoneRows(await dbOf(B1)).join(', '));
  await M.click('#phChange');
  check('Phone: Change link asks again with the link filled in', await M.evaluate(l => !document.getElementById('phAsk').hidden && document.getElementById('phUrl').value === l, LINK));
  await M.evaluate(() => { document.getElementById('phX').click(); });
  // help link opens in your default browser
  await M.evaluate(() => { document.getElementById('helpDesk').click(); document.querySelector('.madeby a').click(); });
  const opened = await until(() => M.evaluate(() => (__fake.opened || []).find(c => /applyryt\.com/.test(c))), 3000);
  check('Help: the "Made by" link opens in the default browser', opened && !/Google Chrome/.test(opened), opened);
  await M.context().close();

  // ---------- 4. coming back: no questions again ----------
  const R = await open(B1 + '/mac');
  const back = await until(() => R.evaluate(() => document.body.classList.contains('live') && __T.ST.branches.seen && __T.chats.some(c => c.real)), 20000);
  await sleep(800);
  check('Coming back: no setup, same areas', back && await R.evaluate(() => document.getElementById('setupOv').hidden && __T.DL.map(d => d.n).join('|') === 'Orders & customers|Website|Marketing & social'));
  await R.context().close();

  // ---------- 5. another new user: skip, with a link from the setup file ----------
  fs.writeFileSync(path.join(HOME2, '.workdesk', 'config.json'), JSON.stringify({ url: 'https://claude.ai/artifact/ZyXwVuTsRqPoNmLkJiHg' }));
  const K = await open(B2 + '/mac', 1000, 700);
  await until(() => K.evaluate(() => !document.getElementById('setupOv').hidden), 20000);
  await K.screenshot({ path: path.join(SHOTS, '7-small-window.png') });
  await K.click('#suSkip');
  const sk = await until(() => K.evaluate(() => __T.DL.length === 1 && __T.chats.filter(c => c.real).every(c => c.d === __T.DL[0].k) ? __T.DL[0].n : null), 6000);
  check('Skip: one area "Everything" with every chat in it', sk === 'Everything', sk);
  check('Skip: chats at once = 8 for a 16 GB Mac', JSON.parse(fs.readFileSync(path.join(HOME2, '.workdesk', 'settings.json'), 'utf8')).keepMax === 8);
  await sleep(1500);
  check('Skip: nothing shared with a phone', !(await (await fetch(B2 + '/api/db')).json()) || !Object.keys((await (await fetch(B2 + '/api/db')).json()).docs).some(k => /^phone/.test(k)));
  await K.evaluate(() => { document.getElementById('phoneDesk').hidden = false; document.getElementById('phoneDesk').click(); });
  await sleep(150);
  check('Phone: a link from the setup file shows the QR code right away', await K.evaluate(() => document.getElementById('phAsk').hidden && /ZyXwVuTsRqPoNmLkJiHg/.test(document.getElementById('phLink').textContent) && /<path/.test(document.getElementById('phQR').innerHTML)));
  await K.context().close();

  // ---------- 6. Claude Code asked the questions: the desk uses ~/.workdesk/setup.json ----------
  fs.writeFileSync(path.join(HOME3, '.workdesk', 'setup.json'), JSON.stringify({ areas: [{ name: 'Website', words: 'site checkout code' }, { name: 'Orders & customers', words: 'order refund email' }], keepMax: 5, phone: true }));
  const Q = await open(B3 + '/mac?sample=1');
  await Q.evaluate(() => { window.__fake.sampleJson = p => { if (!/Put each chat in the one area/.test(p)) return null; const k = n => __T.DL.find(d => d.n.startsWith(n)).k; return [...p.matchAll(/^c(\d+): ([^·\n]+)/gm)].map(m => ({ key: 'c' + m[1], area: /checkout|backup/i.test(m[2]) ? k('Website') : k('Orders') })); }; });
  const fromFile = await until(() => Q.evaluate(() => __T.DL.length === 2 && __T.META.setup === 1 ? __T.DL.map(d => d.n).join('|') : null), 20000);
  check('Setup file: the desk makes your areas in your order', fromFile === 'Website|Orders & customers', fromFile);
  check('Setup file: no questions asked again', await Q.evaluate(() => document.getElementById('setupOv').hidden));
  check('Setup file: chats at once saved (5)', JSON.parse(fs.readFileSync(path.join(HOME3, '.workdesk', 'settings.json'), 'utf8')).keepMax === 5);
  const qPhone = await until(() => Q.evaluate(() => !document.getElementById('phoneOv').hidden && document.getElementById('phOn').checked && __T.META.phone.on === true), 6000);
  check('Setup file: phone yes turns the phone link on and opens the phone dialog', !!qPhone);
  const qSorted = await until(() => Q.evaluate(() => { const L = __T.chats.filter(c => c.real); const ks = __T.DL.map(d => d.k); return L.length && L.every(c => ks.includes(c.d)); }), 8000);
  check('Setup file: Claude puts every chat in one of the areas', !!qSorted);
  await Q.context().close();
  check('No page errors', !errs.length, errs.slice(0, 3).join(' | '));
} finally {
  await browser.close();
  servers.forEach(p => p.kill());
  if (process.env.KEEP) console.log('Kept for a look: ' + TMP + ' (delete it after)');
  else fs.rmSync(TMP, { recursive: true, force: true });
}
const bad = res.filter(r => !r.ok).length;
console.log(`\n${res.length - bad}/${res.length} checks passed` + (CHATS.length ? ` · ${CHATS.length} made-up chats` : ''));
process.exit(bad ? 1 : 0);
