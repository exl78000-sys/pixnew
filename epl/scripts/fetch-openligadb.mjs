#!/usr/bin/env node
/* OpenLigaDB 的德甲進球者 → data/raw/openligadb-bundesliga/{季}.json。一季一個請求,不用金鑰。
 *
 *   npm run de1:goals
 *
 * 抓不到、或這一輪回來的場次比上一份少,就保留上一份(「重抓後整份覆寫會把資料弄丟」那條坑)。
 * 結束碼永遠 0:外部來源不通不該擋部署。轉換與核對在 lib/openligadb.mjs。 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { OPENLIGADB_URL, slimSeason } from './lib/openligadb.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const OPENLIGADB_DIR = join(ROOT, 'data', 'raw', 'openligadb-bundesliga');

export async function fetchOpenLiga({ season, outDir = OPENLIGADB_DIR, log = console.log }) {
  const file = join(outDir, `${season}.json`);
  const old = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
  const keep = why => { log(`  ⚠ OpenLigaDB 德甲 ${season}:${why} —— 保留上一份(${old ? `${old.matches.length} 場、${old.fetchedAt}` : '沒有上一份'})`); return old; };
  let body;
  try {
    const res = await fetch(OPENLIGADB_URL('bl1', season.slice(0, 4)), { signal: AbortSignal.timeout(30000),
      headers: { accept: 'application/json', 'user-agent': 'war-room/1.0 (football analysis side project)' } });
    if (!res.ok) return keep(`HTTP ${res.status}`);
    body = await res.json();
  } catch (e) { return keep(e.message); }
  const matches = slimSeason(body);
  if (!matches?.length) return keep('回應不是比賽清單');
  if (old && matches.length < old.matches.length) return keep(`這一輪只有 ${matches.length} 場`);
  const out = { _note: 'OpenLigaDB(ODbL)德甲逐場進球;產生:npm run de1:goals。', source: OPENLIGADB_URL('bl1', season.slice(0, 4)),
    season, fetchedAt: new Date().toISOString(), matches };
  mkdirSync(outDir, { recursive: true });
  writeFileSync(file, JSON.stringify(out));
  const done = matches.filter(m => m.finished);
  log(`  ✓ OpenLigaDB 德甲 ${season}:${matches.length} 場・已完賽 ${done.length}・進球 ${done.reduce((n, m) => n + m.goals.length, 0)} 筆`);
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await fetchOpenLiga({ season: '2026-27' });
