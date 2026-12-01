/* 總覽首屏「今天看什麼」(2026-11-28,N2)的守門:標籤規則逐條、「今天」照讀者時區、今天沒比賽就換下一個比賽日、
   產物帶得出標籤要的欄位(名次跟站上積分榜同一份)。時區那一段開子行程換 TZ 跑。 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { matchTag, pickToday, dayKey, MIN_PLAYED, TAG_RULES } from '../web/assets/js/today.js';

let fail = 0;
const check = (c, label, detail = '') => { console.log(`  ${c ? '✓' : '✗'} ${label}${detail ? ` —— ${detail}` : ''}`); if (!c) fail++; };

if (process.argv[2] === '--tz-child') {
  // 2026-12-05 16:30Z:台北是 12/6 00:30、倫敦是 12/5 16:30。「現在」= 2026-12-05 15:00Z
  const r = pickToday([{ kick: '2026-12-05T16:30:00Z', live: null }], Date.parse('2026-12-05T15:00:00Z'));
  console.log(JSON.stringify({ isToday: r.isToday, day: r.day }));
  process.exit(0);
}
console.log('\n▶ 總覽首屏:今天看什麼');

const st = (rows) => new Map(rows.map(([code, pos, pts, p = 10]) => [code, { pos, pts, p }]));
const S = st([['A', 1, 30], ['B', 3, 25], ['C', 5, 21], ['D', 6, 20], ['E', 14, 12], ['F', 15, 11]]);
check(matchTag({ home: 'A', away: 'B', standings: S }) === 'top', '兩隊都在前四 → 強強對話');
check(matchTag({ home: 'C', away: 'D', standings: S }) === 'close', '名次差 ≤ 2、積分差 ≤ 3 → 排名直接對話');
check(matchTag({ home: 'B', away: 'C', standings: S }) === null, '名次差 2 但積分差 3 以上 → 沒有標籤', `B 25 vs C 21 → ${matchTag({ home: 'B', away: 'C', standings: S })}`);
check(matchTag({ home: 'A', away: 'E', standings: S, prob: { h: 0.55, d: 0.25, a: 0.30 } }) === 'upset', '名次低 8 名以上的一方勝率 ≥ 30% → 冷門機會');
check(matchTag({ home: 'E', away: 'A', standings: S, prob: { h: 0.30, d: 0.25, a: 0.45 } }) === 'upset', '冷門機會看的是名次低的那一邊(主客都行)');
check(matchTag({ home: 'A', away: 'E', standings: S, prob: { h: 0.62, d: 0.2, a: 0.18 } }) === null, '弱方勝率不到 30% → 沒有標籤');
/* 名次低的那一隊反而被看好(主場、近況)時,「弱方」照名次認,不是照勝率認 —— 照勝率認的話這場兩邊都不到 30%,標籤就消失了 */
check(matchTag({ home: 'E', away: 'A', standings: S, prob: { h: 0.38, d: 0.34, a: 0.28 } }) === 'upset', '「弱方」照名次認,不是照勝率認');
check(matchTag({ home: 'A', away: 'B', standings: st([['A', 1, 6, 2], ['B', 2, 6, 2]]) }) === null, `早季(踢不到 ${MIN_PLAYED} 場)名次是雜訊,不貼名次的標籤`);
check(matchTag({ home: 'A', away: 'B' }) === null && matchTag({ home: 'A', away: 'B', prob: { h: 0.3, d: 0.3, a: 0.4 } }) === null, '沒有積分榜就沒有標籤(盃賽、歐冠、舊產物)');
check(Object.values(TAG_RULES).every(t => t.label && t.rule.length > 10), '每個標籤都有白話的規則可以印在畫面上');

const now = Date.parse('2026-12-05T10:00:00Z');
const rows = [
  { kick: '2026-12-04T19:00:00Z', live: { finished: false } },                 // 昨天開球、還在踢(跨午夜)
  { kick: dayKey(now) === '2026-12-05' ? '2026-12-05T15:00:00Z' : '2026-12-05T15:00:00Z', live: null },
  { kick: '2026-12-07T15:00:00Z', live: null },
  { kick: '2026-12-05T00:00:00Z', pending: true, live: null },                  // 只有日期:不算
];
const t = pickToday(rows, now);
check(t.isToday && t.rows.length === 2 && t.rows[0].live, '今天 = 今天開球的 + 正在踢的(正在踢的排最前,只有日期的不算)', `${t.rows.length} 場`);
const n = pickToday(rows.slice(2), now);
check(!n.isToday && n.rows.length === 1 && n.day === dayKey(Date.parse('2026-12-07T15:00:00Z')), '今天沒有比賽 → 換成下一個比賽日,講是哪一天', n.day);
check(pickToday([], now).rows.length === 0, '整個窗都沒有比賽 → 空的(畫面不畫這一區)');

const tz = z => JSON.parse(spawnSync(process.execPath, [new URL(import.meta.url).pathname, '--tz-child'], { env: { ...process.env, TZ: z }, encoding: 'utf8' }).stdout);
const tpe = tz('Asia/Taipei'), lon = tz('Europe/London');
check(!tpe.isToday && tpe.day === '2026-12-06' && lon.isToday, '「今天」照讀者的時區算(台北凌晨 00:30 開球那場是明天的)', `台北 ${tpe.day}、倫敦 ${lon.isToday ? '今天' : lon.day}`);

/* 產物:overview.json 的 standings 等於 table.json 的順序;未賽場次的 prob 等於 fixtures 的賽前勝率 */
const ROOT = new URL('../web/data/', import.meta.url).pathname;
const dirs = [['pl', ROOT], ...readdirSync(join(ROOT, 'leagues')).sort().map(k => [k, join(ROOT, 'leagues', k)])]
  .filter(([, d]) => existsSync(join(d, 'overview.json')));
for (const [lg, d] of dirs) {
  const o = JSON.parse(readFileSync(join(d, 'overview.json'), 'utf8'));
  /* 本機的產物可能是舊的(倉庫裡的 web/data 不隨部署更新);CI 先 build 再測,那裡缺了就是 bug,不准略過 */
  if (!o.standings) {
    check(!process.env.CI, `${lg}:overview.json 帶積分榜名次(CI 上一定要有)`, '本機舊產物,略過');
    continue;
  }
  const table = JSON.parse(readFileSync(join(d, 'table.json'), 'utf8')).current;
  check(o.standings.length === table.length && o.standings.every((r, i) => r.code === table[i].code && r.pos === i + 1 && r.pts === table[i].pts),
    `${lg}:首屏用的名次就是站上積分榜那一份`);
  const fx = new Map(JSON.parse(readFileSync(join(d, 'fixtures.json'), 'utf8')).map(f => [f.id, f]));
  const bad = o.fixtures.filter(f => f.prob && Math.abs(f.prob.h - fx.get(f.id)?.prediction?.home) > 0.0006);
  check(!bad.length && o.fixtures.some(f => f.prob), `${lg}:首屏的勝率是站上的賽前勝率`, `${bad.length} 場對不上`);
}
const src = readFileSync(new URL('../web/assets/js/page-overview.js', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
/* 呼叫了卻沒 import 的話,頁面整個停在骨架(2026-11-28 實際發生:import 那一行帶版本戳,字面 replace 靜靜沒命中) */
const todayImport = src.match(/^import \{([^}]*)\} from '\.\/today\.js(\?v=[0-9a-f]{8})?';$/m)?.[1] ?? '';
check(['pickToday', 'matchTag', 'TAG_RULES'].every(n => new RegExp(`\\b${n}\\b`).test(todayImport)), '總覽真的 import 了 today.js(不是只呼叫)');
check(/pickToday\(/.test(src) && /matchTag\(/.test(src) && /TAG_RULES\[r\.tag\]\.rule/.test(src), '總覽走 today.js 的規則,標籤旁邊印規則');
console.log(fail ? `\n✗ 今天看什麼:${fail} 條沒過` : '\n✓ 今天看什麼:全部通過');
process.exit(fail ? 1 : 0);
