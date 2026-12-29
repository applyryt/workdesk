#!/usr/bin/env node
// Writes the page's fingerprint into desk/index.html (const WD_BUILD='…').
// Run it after EVERY change to desk/index.html:   node scripts/stamp.mjs
// The desk compares this value with the file on disk to know when to show "Update the desk",
// and the tests fail if it is out of date.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const f = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'index.html');
const R = /const WD_BUILD='[^']*';/;
const h = fs.readFileSync(f, 'utf8');
if (!R.test(h)) { console.error('No WD_BUILD line found in desk/index.html'); process.exit(1); }
const s = crypto.createHash('sha256').update(h.replace(R, "const WD_BUILD='';")).digest('hex').slice(0, 16);
const out = h.replace(R, "const WD_BUILD='" + s + "';");
if (process.argv.includes('--check')) {
  if (out !== h) { console.error('desk/index.html is not stamped. Run: node scripts/stamp.mjs'); process.exit(1); }
  console.log('stamp ok ' + s);
} else { fs.writeFileSync(f, out); console.log(s); }
