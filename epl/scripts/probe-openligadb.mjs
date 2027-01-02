#!/usr/bin/env node
/* OpenLigaDB 德甲進球者真跑一次抓取器(2 個請求:本季與上季),外加 FotMob 照實試 2 個請求。
 *
 *   npm run probe:openligadb
 *
 * 唯讀:只寫 runner 暫存目錄,把抓回來的檔 gzip + base64 印在 log 最後(undump-probe-log.mjs 還原、比對 sha256)。
 * FotMob 那一段用本站自己的名字、不帶瀏覽器標頭:問的是「還要不要授權、它怎麼說」,不是找路繞過去。 */
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { fetchOpenLiga } from './fetch-openligadb.mjs';

const UA = { accept: 'application/json', 'user-agent': 'war-room/1.0 (football analysis side project)' };
/* 2027-01-02 停掉自動重試之後,預設不問 FotMob;要手動確認一次就帶 FOTMOB_RETRY=1 */
if (process.env.FOTMOB_RETRY === '1') console.log('▶ FotMob 現在回什麼(2 個請求)');
for (const u of process.env.FOTMOB_RETRY !== '1' ? [] : ['https://www.fotmob.com/api/data/leagues?id=54', 'https://www.fotmob.com/robots.txt']) {
  try {
    const r = await fetch(u, { headers: UA, signal: AbortSignal.timeout(15000) });
    const t = await r.text();
    console.log(`  ${u} → HTTP ${r.status}・${r.headers.get('content-type')}・${t.length} 字・www-authenticate ${r.headers.get('www-authenticate') ?? '無'}`);
    console.log(`    ${t.slice(0, u.endsWith('robots.txt') ? 900 : 300).replace(/\n/g, '\n    ')}`);
  } catch (e) { console.log(`  ${u} → ${e.message}`); }
}

const out = mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), 'openligadb-'));
console.log('\n▶ OpenLigaDB 抓取器');
for (const season of ['2026-27', '2025-26']) await fetchOpenLiga({ season, outDir: out });

for (const f of readdirSync(out).sort()) {
  const buf = readFileSync(join(out, f));
  const chunks = gzipSync(buf, { level: 9 }).toString('base64').match(/.{1,3000}/g) ?? [];
  console.log(`DUMP-BEGIN ${f} ${buf.length} ${createHash('sha256').update(buf).digest('hex')} ${chunks.length}`);
  chunks.forEach((c, i) => console.log(`DUMP ${f} ${i} ${c}`));
  console.log(`DUMP-END ${f}`);
}
console.log('✔ 探測結束(沒有寫倉庫裡的任何檔)');
