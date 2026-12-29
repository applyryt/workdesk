// Made-up chats for the checks: a fake home folder with a small online shop's Claude Code chats.
// Nothing here comes from a real chat. makeHome(dir) returns the fake home; delete dir when done.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ago = m => new Date(Date.now() - m * 60e3).toISOString();
const day = iso => iso.slice(0, 10);

// id, title, folder, what you said, Claude's last words, how it stands, minutes ago
export const CHATS = [
  ['a1f0c001-0000-4000-8000-000000000001', 'Fix the checkout button on phones', 'shop-site',
    'The checkout button is hidden behind the cookie banner on phones. Fix it.',
    'Found it: the cookie banner sits on top of the button. I moved the banner up and checked it on 3 phone sizes.\n\nWant me to put it live?', 'waiting', 20],
  ['a1f0c001-0000-4000-8000-000000000002', 'Weekly Instagram post ideas', 'marketing',
    'Give me post ideas for next week. We have the new winter candles.',
    'Here are 5 post ideas for next week:\n\n1. Behind the scenes: pouring the winter candles\n2. A customer photo of the gift set\n3. How long a candle lasts\n4. Our 3 best smells for winter\n5. A short video of packing an order\n\nWhich 3 should I write?', 'waiting', 120],
  ['a1f0c001-0000-4000-8000-000000000003', 'Reply to wholesale order email', 'shop-admin',
    'Answer the wholesale email from the gift shop. They want 200 candles.',
    'I wrote the reply with the wholesale prices. Next I want to save it as a draft in your email.', 'permission', 40],
  ['a1f0c001-0000-4000-8000-000000000004', 'Packing schedule for January', 'shop-admin',
    'Make the packing schedule for January. Two people, Monday to Friday.',
    'The January packing schedule is done: two people, Monday to Friday, with the busy days after the 15th covered. It is in schedule-january.md.', 'waiting', 26 * 60],
  ['a1f0c001-0000-4000-8000-000000000005', 'Blog post about candle care', 'marketing',
    'Write a blog post about how to make a candle last longer.',
    '', 'working', 1],
  ['a1f0c001-0000-4000-8000-000000000006', 'Database backup script', 'shop-site',
    'Write a script that backs up the shop database every night.',
    'Starting with the backup script.', 'stopped', 180],
  ['a1f0c001-0000-4000-8000-000000000007', 'Refund for order 1042', 'shop-admin',
    'Order 1042 arrived broken. What should we do?',
    'The photos show the candle arrived broken. The order was $35.\n\nSend the full refund of $35?', 'waiting', 24 * 60],
  ['a1f0c001-0000-4000-8000-000000000008', 'Old logo ideas', 'marketing',
    'Show me some logo ideas.',
    'Here are 3 logo ideas. Tell me if you want more.', 'waiting', 20 * 24 * 60],
];

export function makeHome(dir, { bridge = true } = {}) {
  const HOME = path.join(dir, 'home');
  const D = path.join(HOME, '.workdesk'), P = path.join(HOME, '.claude', 'projects');
  for (const d of [path.join(D, 'chats'), path.join(D, 'slim'), P]) fs.mkdirSync(d, { recursive: true });
  for (const [id, title, folder, you, claude, status, min] of CHATS) {
    const cwd = path.join(HOME, folder), slug = cwd.replace(/[^A-Za-z0-9]/g, '-');
    fs.mkdirSync(cwd, { recursive: true }); fs.mkdirSync(path.join(P, slug), { recursive: true });
    const file = path.join(P, slug, id + '.jsonl');
    const t0 = ago(min + 5), t1 = ago(min);
    const lines = [{ type: 'user', sessionId: id, cwd, timestamp: t0, message: { role: 'user', content: you } }];
    if (claude) lines.push({ type: 'assistant', sessionId: id, cwd, timestamp: t1, message: { role: 'assistant', content: [{ type: 'text', text: claude }] } });
    fs.writeFileSync(file, lines.map(l => JSON.stringify(l)).join('\n') + '\n');
    const row = {
      id, file, title, firstPrompt: you, cwd, startedAt: t0, lastAt: t1, offset: 0, days: { [day(t0)]: 1 }, nYou: 1, nClaude: claude ? 1 : 0, nSteps: 0,
      status, statusAt: t1, lastYou: you, lastYouAt: t0, lastRole: claude && status !== 'stopped' ? 'claude' : 'you',
      lastClaude: claude, lastClaudeAt: claude ? t1 : '', lastEvent: 'Stop', lastEventAt: status === 'working' ? new Date().toISOString() : t1,
      asks: /\?\s*$/.test(claude.trim()), ended: null,
    };
    if (status === 'permission') row.perm = 'Claude needs your permission to use Gmail';
    fs.writeFileSync(path.join(D, 'chats', id + '.json'), JSON.stringify(row));
    const slim = [{ t: 'you', x: you, at: t0 }];
    if (claude) slim.push({ t: 'c', x: claude, at: t1 });
    fs.writeFileSync(path.join(D, 'slim', id + '.jsonl'), slim.map(l => JSON.stringify(l)).join('\n') + '\n');
  }
  if (bridge) {   // where the desk looks for its helper and its own page (a copy, so update checks can change it)
    const W = path.join(HOME, 'workdesk');
    fs.mkdirSync(path.join(W, 'desk'), { recursive: true });
    fs.symlinkSync(path.join(HERE, '..', 'bridge.mjs'), path.join(W, 'bridge.mjs'));
    fs.copyFileSync(path.join(HERE, '..', 'desk', 'index.html'), path.join(W, 'desk', 'index.html'));
  }
  return HOME;
}
