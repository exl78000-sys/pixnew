/* 單場頁的逐場包(理由在 lib/match-pack.mjs)。掛在 npm run build 裡、各聯賽都建完之後;聯賽清單掃目錄。 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { writeMatchPacks } from './lib/match-pack.mjs';

const ROOT = new URL('../web/data/', import.meta.url).pathname;
const dirs = [['pl', ROOT], ...readdirSync(join(ROOT, 'leagues')).sort().map(k => [k, join(ROOT, 'leagues', k)])]
  .filter(([, d]) => existsSync(join(d, 'fixtures.json')));
let files = 0;
for (const [, d] of dirs) files += writeMatchPacks(d).files;
console.log(`✔ 單場逐場包:${dirs.length} 個聯賽、${files} 場`);
