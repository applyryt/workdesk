// Stand-in for the Claude app inside the test page: window.claude.use('db') = shared test store,
// use('desktop') = a fake Mac app (only on /mac). Claude runs are FAKE: nothing reaches a real chat.
(() => {
  const MODE = __MODE__, HOME = __HOME__;
  const post = (u, b) => fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then(r => r.json());
  const clone = x => (x == null ? x : JSON.parse(JSON.stringify(x)));
  // saved data (shared by the Mac page and the phone page through the test server)
  let V = 0, D = {}; const subs = new Set();
  const sDoc = p => ({ exists: !!D[p], id: p.split('/').pop(), data: () => clone(D[p]) });
  const sCol = c => { const docs = Object.keys(D).filter(p => p.startsWith(c + '/') && p.split('/').length === 2).map(sDoc); return { docs, size: docs.length, empty: !docs.length }; };
  async function poll() { try { const r = await fetch('/api/db').then(r => r.json()); if (r.v !== V) { V = r.v; D = r.docs; subs.forEach(f => f()); } } catch (e) {} setTimeout(poll, 250); }
  poll();
  const watch = f => { subs.add(f); setTimeout(f, 30); return () => subs.delete(f); };
  const db = {
    collection: c => ({ onSnapshot: (ok) => watch(() => ok(sCol(c))), get: async () => sCol(c) }),
    doc: p => ({
      onSnapshot: (ok) => { let last; return watch(() => { const j = JSON.stringify(D[p] || null); if (j === last) return; last = j; ok(sDoc(p)); }); },
      get: async () => sDoc(p),
      set: async d => { D[p] = clone(d); await post('/api/db', { op: 'set', p, data: d }); },
      delete: async () => { delete D[p]; await post('/api/db', { op: 'delete', p }); },
    }),
  };
  // fake Claude runs
  const F = window.__fake = { script: 'normal', sent: [], caf: [], spawned: [], answers: [], stopIds: [], waits: {}, vscode: [], vcmds: [], pubHtml: null, assetDel: [], released: [], opened: [] };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  function proc(bin, args) {
    const L = { data: [], exit: [], error: [] };
    const p = { stdout: { on: (e, f) => e === 'data' && L.data.push(f) }, stderr: { on: () => {} }, on: (e, f) => (L[e] || (L[e] = [])).push(f),
      stdin: { write: async t => { p._in = (p._in || '') + t; }, end: async () => { p._ended = true; if (p._go) p._go(); } } };
    const emit = o => L.data.forEach(f => f(JSON.stringify(o) + '\n'));
    const exit = () => L.exit.forEach(f => f(0));
    F.spawned.push({ bin, args });
    if (/caffeinate$/.test(bin)) { F.caf.push(args); return p; }
    const mode = args[1];
    // following a step that waits for your OK with no reply running (a helper asked after Claude's reply ended)
    if (mode === 'attach' && args.includes('--asks')) {
      const id = args[args.indexOf('--id') + 1]; (F.attachAsks = F.attachAsks || []).push(id);
      (async () => { await sleep(100); emit({ k: 'start', id, pid: 4242, attach: true, asks: true });
        const d = F.okw && F.okw[id];
        if (d) { emit(Object.assign({ k: 'ask' }, d)); F.waits[id] = { stop: () => {} }; await new Promise(r => { F.waits[id].ans = r; }); emit({ k: 'asked', askId: d.askId }); }
        await sleep(100); emit({ k: 'done', ok: true, asks: true, at: new Date().toISOString() }); await sleep(50); exit(); })();
      return p;
    }
    if (mode !== 'send') return p;
    const id = args[args.indexOf('--id') + 1], script = F.script;
    p._go = async () => {
      F.sent.push({ id, text: p._in || '', script, args: args.slice(1) });
      // the chat is open in a VS Code tab: the bridge refuses unless the desk says send anyway (--force)
      if (script === 'vso' && !args.includes('--force')) { await sleep(120); emit({ k: 'vscode-open', x: 'This chat is also open in a VS Code tab.' }); await sleep(50); exit(); return; }
      let stopped = false; F.waits[id] = { stop: () => { stopped = true; } };
      await sleep(150); emit({ k: 'start', pid: 4242 });
      if (args.includes('--before-at')) { if (args.includes('--undo-files')) emit({ k: 'undone' }); F.copyId = crypto.randomUUID(); emit({ k: 'init', sid: F.copyId, pages: 'connected' }); }   // editing an earlier message: Claude Code goes on in a copy
      await sleep(350); emit({ k: 'step', x: 'Bash: Update the notes file' });
      if (script === 'ask') {
        const askId = id + '.a1b2c3d4e5f6a7b8c9';
        await sleep(300); emit({ k: 'ask', askId, what: 'Delete the empty test folder', cmd: 'rm -rf /private/tmp/wd-nothing-here', tool: 'Bash', until: new Date(Date.now() + 18e5).toISOString(), sugg: ['No more asking for commands that start with \u201crm -rf /private/tmp/wd-nothing-here\u201d in this project'] });
        await new Promise(r => { F.waits[id].ans = r; });
        emit({ k: 'asked', askId });
        await sleep(200); emit({ k: 'step', x: 'Bash: rm -rf /private/tmp/wd-nothing-here' });
      }
      // a question Claude asks (its own multiple-choice box), and a plan to approve
      if (script === 'question' || script === 'qmulti' || script === 'plan') {
        const askId = id + '.e1b2c3d4e5f6a7b8c9', qs = script === 'question' ? [{ question: 'Which color?', header: 'Color', multiSelect: false, options: [{ label: 'Red', description: 'Pick red' }, { label: 'Blue', description: 'Pick blue' }] }]
          : [{ question: 'Which size?', header: 'Size', multiSelect: false, options: [{ label: 'S', description: '' }, { label: 'M', description: '' }, { label: 'L', description: '' }] }, { question: 'Which days?', header: 'Days', multiSelect: true, options: [{ label: 'Mon', description: '' }, { label: 'Tue', description: '' }, { label: 'Wed', description: '' }] }];
        await sleep(300);
        if (script === 'plan') emit({ k: 'ask', askId, what: 'Claude made a plan', cmd: '', tool: 'ExitPlanMode', plan: '# Plan: make hi.txt\n\n1. Make the file\n2. Check it says hi', until: new Date(Date.now() + 18e5).toISOString() });
        else emit({ k: 'ask', askId, what: 'Claude asked you a question', cmd: '', tool: 'AskUserQuestion', qs, until: new Date(Date.now() + 18e5).toISOString() });
        await new Promise(r => { F.waits[id].ans = r; });
        emit({ k: 'asked', askId });
        const a = (F.answers[F.answers.length - 1] || {}).data || {};
        await sleep(200); emit({ k: 'text', x: script === 'plan' ? (a.allow ? 'Starting the plan.' : 'Changing the plan: ' + (a.note || '')) : a.allow ? 'You picked: ' + JSON.stringify(a.answers || {}) : 'You did not answer.' });
        await sleep(200); emit({ k: 'done', ok: true, at: new Date().toISOString(), denials: [] });
        await sleep(100); exit(); return;
      }
      if (script === 'long') { for (let i = 0; i < 400 && !stopped; i++) { await sleep(300); emit({ k: 'step', x: 'Read: /Users/x/project/file' + i + '.js' }); } }
      else { await sleep(600); emit({ k: 'step', x: 'Read: /Users/x/project/notes.md' }); await sleep(script === 'slow' ? 4000 : 600); }
      if (!stopped) emit({ k: 'text', x: script === 'vsc' ? 'I wrote the new scripts into the folder.\n\nNEEDS VS CODE: Put the new scripts on the review page' : 'Done. I updated the notes file.' });
      await sleep(200); emit({ k: 'done', ok: !stopped, at: new Date().toISOString(), denials: [] });
      await sleep(100); exit();
    };
    return p;
  }
  const fsx = {
    exists: p => post('/api/fs', { op: 'exists', p }).then(r => !!r.v),
    readFile: p => post('/api/fs', { op: 'read', p }).then(r => { if (r.err) throw new Error(r.err); return r.v; }),
    writeFile: async (p, d) => {
      const m = /\/asks\/(.+)\.answer\.json$/.exec(p);
      if (d instanceof Uint8Array) { let b = ''; for (let i = 0; i < d.length; i += 8192) b += String.fromCharCode.apply(null, d.subarray(i, i + 8192)); const r = await post('/api/fs', { op: 'writeb64', p, data: btoa(b) }); if (r.err) throw new Error(r.err); return; }
      const r = await post('/api/fs', { op: 'write', p, data: d }); if (r.err) throw new Error(r.err);
      if (m) { F.answers.push({ askId: m[1], data: JSON.parse(d) }); const id = m[1].split('.')[0]; if (F.waits[id] && F.waits[id].ans) F.waits[id].ans(); }
    },
    rename: (a, b) => post('/api/fs', { op: 'rename', p: a, q: b }).then(r => { if (r.err) throw new Error(r.err); }),
    mkdir: p => post('/api/fs', { op: 'mkdir', p }),
    rm: p => post('/api/fs', { op: 'rm', p }),
  };
  const desk = {
    os: { homedir: async () => HOME, totalmem: async () => 16 * 2 ** 30 }, fs: fsx,
    childProcess: {
      exec: async cmd => { if (/^\/usr\/bin\/open /.test(cmd)) { F.opened.push(cmd); return { code: 0, stdout: '', stderr: '' }; } const rl = / release --id '([0-9a-f-]{36})'/.exec(cmd); if (rl) { F.released.push(rl[1]); return { code: 0, stdout: '{"ok":true}\n', stderr: '' }; } const v = / vscode --id '([0-9a-f-]{36})'/.exec(cmd); if (v) { F.vscode.push(v[1]); F.vcmds.push(cmd); return { code: 0, stdout: '{"ok":true}\n', stderr: '' }; } const m = / stop --id '([0-9a-f-]{36})'/.exec(cmd); if (m) { F.stopIds.push(m[1]); if (F.waits[m[1]]) F.waits[m[1]].stop(); return { code: 0, stdout: '{"ok":true}\n', stderr: '' }; } return post('/api/exec', { cmd }); },
      spawn: (bin, args) => proc(bin, args),
    },
    permissions: { state: async () => 'granted', request: async () => ({ 'full-access': 'granted', notifications: 'granted', 'menu-bar': 'granted' }), manage: async () => {} },
    window: { show: async () => {}, place: async () => {}, getOptions: async () => ({ applied: { minWidth: 900, minHeight: 600 } }), setOptions: async () => {} },
    app: { dock: { setBadge: async () => {}, setIcon: async () => {} } }, tray: { set: async () => {} }, notification: { show: async () => {} },
    install: { state: async () => 'installed', request: async () => 'installed', open: async () => {} },
  };
  // photos (assets) and the desk publishing itself (artifact): stand-ins kept by the test server
  const b64 = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = rej; r.readAsDataURL(blob); });
  const assets = {
    upload: async blob => { const r = await post('/api/asset', { op: 'upload', type: blob.type || 'application/octet-stream', b64: await b64(blob) }); if (r.err) throw new Error(r.err); return r; },
    delete: async id => { F.assetDel.push(id); await post('/api/asset', { op: 'delete', id }); },
    list: async () => post('/api/asset', { op: 'list' }),
  };
  const artifact = { publish: async html => { F.pubHtml = html; return { ok: true }; } };
  // Claude's quick answers (sample): only with ?sample=1, and only what the test gives in __fake.sampleJson
  const sample = Object.assign(async () => '', { json: async (p, o) => { (F.prompts = F.prompts || []).push(p); return F.sampleJson ? F.sampleJson(p, o) : null; } });
  const withSample = /[?&]sample=1\b/.test(location.search);
  window.claude = { use: async n => (n === 'db' ? db : n === 'desktop' && MODE === 'mac' ? desk : n === 'assets' ? assets : n === 'artifact' && MODE === 'mac' ? artifact : n === 'sample' && withSample ? sample : null) };
})();
