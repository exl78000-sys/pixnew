/* 全站搜尋的索引(2026-12-01,N3)。掛在 npm run build 裡、各聯賽建完之後(build-ics 旁邊,同一個理由)。
   聯賽清單掃 web/data/leagues/。只放比對與連結要的欄位、寫成緊湊陣列:六個聯賽的 players-core 合計 1.6 MB,
   搜尋只要名字、隊碼與位置 —— 點開放大鏡才載這一份(search-view.js),不拖慢任何一頁的第一次畫面。
   比對用的 key 不存:瀏覽器載入時用 search-core.js 算(規則只有一份)。 */
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('../web/data/', import.meta.url).pathname;
const dirs = [['pl', ROOT], ...readdirSync(join(ROOT, 'leagues')).sort().map(k => [k, join(ROOT, 'leagues', k)])]
  .filter(([, d]) => existsSync(join(d, 'teams.json')) && existsSync(join(d, 'meta.json')));
const out = { builtAt: null, teams: [], players: [], matches: [] };
for (const [lg, d] of dirs) {
  const load = f => (existsSync(join(d, f)) ? JSON.parse(readFileSync(join(d, f), 'utf8')) : null);
  const meta = load('meta.json');
  out.builtAt ??= meta.builtAt;
  for (const t of load('teams.json')) out.teams.push([lg, t.code, t.en ?? t.code, t.zh ?? null, t.crest ?? null, t.of ?? null]);
  for (const p of load('players-core.json') ?? []) {
    if (!p?.code || !p.name) continue;
    out.players.push([lg, String(p.code), p.name, p.fullName && p.fullName !== p.name ? p.fullName : null, p.team ?? null, p.posZh ?? null]);
  }
  for (const f of (load('fixtures.json') ?? []).filter(f => f.season === meta.currentSeason)) {
    out.matches.push([lg, f.id, f.home, f.away, f.date ?? null, ...(f.played && f.fh != null ? [f.fh, f.fa] : [])]);
  }
}
writeFileSync(join(ROOT, 'search-index.json'), JSON.stringify(out));
console.log(`✔ 搜尋索引:${dirs.length} 個聯賽、${out.teams.length} 隊、${out.players.length} 名球員、${out.matches.length} 場本季比賽`);
