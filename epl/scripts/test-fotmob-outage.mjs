/* FotMob 401 之後的守門(2026-12-05):
   ① 閘門(lib/fotmob-gate.mjs):被拒就記下來、一小時內不再發請求、成功一次就整個打開;只有 401 / 403 算被拒。
   ② football-data.org 補賽果(lib/league-matches.mjs 的 fdOrgScores + scoresBackfill):規矩跟 FotMob 那條同一份 ——
      重疊的場次逐場一致才採用、只補主來源沒有的、標暫定與來源;換季的快照不拿來補上一季。
   ③ 接線:每一支打 FotMob API 的抓取器都走閘門、四支 build 都把第四來源傳進去、畫面照實講(不寫死 FotMob)。 */
import { readFileSync, writeFileSync, mkdtempSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { nextFotmobStatus, gateClosed, fotmobFetch, fotmobOutageLine, BLOCK_TTL_MS, NO_SUBSTITUTE } from './lib/fotmob-gate.mjs';
import { fdOrgScores, scoresBackfill, fotmobBackfillLine } from './lib/league-matches.mjs';
import { normalizeMatches } from './lib/schedule-status.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let fail = 0;
const check = (c, label, detail = '') => { console.log(`  ${c ? '✓' : '✗'} ${label}${detail ? ` —— ${detail}` : ''}`); if (!c) fail++; };
const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

console.log('\n▶ FotMob 閘門');
const t0 = '2026-12-05T10:00:00.000Z', t1 = '2026-12-05T10:30:00.000Z', t2 = '2026-12-05T12:00:00.000Z';
const a = nextFotmobStatus({ lastOkAt: '2026-12-01T05:54:00Z' }, 401, t0);
check(a.blocked === true && a.firstBlockedAt === t0 && a.lastOkAt === '2026-12-01T05:54:00Z', '401 記成被拒,保留最後一次成功的時間');
const b = nextFotmobStatus(a, 401, t1);
check(b.firstBlockedAt === t0 && b.lastBlockedAt === t1, '連續被拒:firstBlockedAt 是第一次,不被後面的覆蓋');
const c = nextFotmobStatus(b, 200, t2);
check(c.blocked === false && c.firstBlockedAt === null && c.lastOkAt === t2, '成功一次就整個打開、清掉被拒的起點');
check(nextFotmobStatus(c, 403, t2).blocked === true, '403 也算被拒');
check(nextFotmobStatus(c, 404, t2).blocked === false, '404 不算被拒(那是某一場不存在,不是整個來源關了)');
check(gateClosed(b, Date.parse(t1) + 10 * 60e3) && !gateClosed(b, Date.parse(t1) + BLOCK_TTL_MS + 1), '被拒之後一小時內關、過了再試一次');
check(!gateClosed(c, Date.parse(t2)), '最後一次成功 → 不關');

/* 關著的時候真的不發請求:網址指向一個連不到的位址,閘門開著的話這一次會逾時或連線失敗 */
const dir = mkdtempSync(join(tmpdir(), 'fmgate-'));
const file = join(dir, 'status.json');
writeFileSync(file, JSON.stringify({ blocked: true, lastStatus: 401, lastBlockedAt: new Date().toISOString(), firstBlockedAt: new Date().toISOString() }));
const logs = [];
const r = await fotmobFetch('https://www.fotmob.com/api/data/leagues?id=47', { signal: AbortSignal.timeout(2000) }, { file, log: x => logs.push(x), paused: null });
/* 測試換掉 fetch 的時候,閘門不讀也不寫真的狀態檔 */
{
  const real = globalThis.fetch, f2 = join(dir, 'untouched.json');
  writeFileSync(f2, JSON.stringify({ blocked: true, lastStatus: 401, lastBlockedAt: new Date().toISOString() }));
  globalThis.fetch = async () => new Response('{"ok":1}', { status: 200 });
  const rr = await fotmobFetch('https://www.fotmob.com/api/data/leagues?id=47', {}, { file: f2, log: () => {} });
  globalThis.fetch = real;
  const after = JSON.parse(readFileSync(f2, 'utf8'));
  check(rr.status === 200 && after.blocked === true && after.lastStatus === 401, '測試換掉 fetch 時閘門不介入:假回應照樣拿到、真的狀態檔不被蓋掉');
}
check(r.status === 401 && r.statusText === 'fotmob gate closed', '閘門關著:直接回 401,不發請求', `${r.status} ${r.statusText}`);
await fotmobFetch('https://www.fotmob.com/api/data/matchDetails?matchId=1', {}, { file, log: x => logs.push(x), paused: null });
check(logs.length === 1 && /不再發請求/.test(logs[0]), '同一次執行只講一次(不是每個請求印一行)', String(logs.length));
/* 總開關:就算狀態檔說「現在是通的」也不發請求 —— 網址指向真的端點,有發的話沙箱會丟連線錯誤、runner 會拿到別的狀態 */
{
  const f3 = join(dir, 'open.json');
  writeFileSync(f3, JSON.stringify({ blocked: false, lastStatus: 200, lastOkAt: t0 }));
  const p = await fotmobFetch('https://www.fotmob.com/api/data/leagues?id=47', { signal: AbortSignal.timeout(2000) }, { file: f3, log: () => {}, paused: { since: 'x' } });
  check(p.statusText === 'fotmob paused' && readFileSync(f3, 'utf8').includes('"lastStatus":200'), '停掉自動重試:一個請求都不發,狀態檔也不動', p.statusText);
  check(/不再自動重試/.test(fotmobOutageLine({ status: 403, checkedAt: t1 }, 'x', null, '', { since: 'x' })) && !/不再自動重試/.test(fotmobOutageLine({ status: 403, checkedAt: t1 }, 'x', null, '', null)), '畫面跟著開關講「之後不再自動重試」');
}

/* 畫面那一句:數字只來自狀態檔與快取,不編 */
const line = fotmobOutageLine({ since: t0, lastOkAt: null, status: 401, checkedAt: t1 }, '賽後報告', '2026-12-01T05:54:14Z');
check(/HTTP 401/.test(line) && /停在 2026-12-01/.test(line) && /最後確認 2026-12-05/.test(line) && /不繞過/.test(line), '畫面那一句:狀態碼、資料停在哪天(快取的時間)、最後確認', line);
check(fotmobOutageLine(null, 'x') === null, '沒有被拒 → 不講任何事');
check(!/改由/.test(fotmobOutageLine({ status: 401, checkedAt: t1 }, '盃賽', null, NO_SUBSTITUTE)) && /沒有合法免費的替代來源/.test(fotmobOutageLine({ status: 401, checkedAt: t1 }, '盃賽', null, NO_SUBSTITUTE)), '沒有替代來源的區塊不說「改由誰補」');
check(/NO_SUBSTITUTE\)/.test(readFileSync(join(ROOT, 'scripts', 'build-intl.mjs'), 'utf8')) && /NO_SUBSTITUTE\)/.test(readFileSync(join(ROOT, 'scripts', 'build.mjs'), 'utf8')), '盃賽與國家隊用「沒有替代來源」那一句');

console.log('\n▶ football-data.org 補賽果');
const ours = () => [
  { home: 'AAA', away: 'BBB', date: '2026-11-29', played: true, fh: 2, fa: 1 },
  { home: 'CCC', away: 'DDD', date: '2026-12-04', played: false, fh: null, fa: null, kickoff: '2026-12-04T20:30:00+01:00' },
  { home: 'EEE', away: 'FFF', date: '2026-12-06', played: false, fh: null, fa: null },
  { home: 'GGG', away: 'HHH', date: '2026-12-07', played: false, fh: null, fa: null },
];
const snap = (over = {}) => ({ fetchedAt: '2026-12-05T08:00:00Z', matches: [
  { fdId: 1, home: 'AAA', away: 'BBB', utcDate: '2026-11-29T15:00:00Z', status: 'FINISHED', score: [2, 1] },
  { fdId: 2, home: 'CCC', away: 'DDD', utcDate: '2026-12-04T19:30:00Z', status: 'FINISHED', score: [0, 3] },
  { fdId: 3, home: 'EEE', away: 'FFF', utcDate: '2026-12-06T14:30:00Z', status: 'TIMED' },
  { fdId: 4, home: 'GGG', away: 'HHH', utcDate: '2026-12-07T14:30:00Z', status: 'POSTPONED' },
  ...(over.extra ?? []),
].map(m => (over.patch?.[m.fdId] ? { ...m, ...over.patch[m.fdId] } : m)) });
const zone = { summer: '+02:00', winter: '+01:00' };
let ms = ours();
const r1 = scoresBackfill(ms, fdOrgScores(snap(), '2026-27'), { season: '2026-27', zone, source: 'football-data.org' });
check(r1.filled === 1 && r1.checked === 1 && ms[1].played && ms[1].fh === 0 && ms[1].fa === 3, '主來源沒有的那一場補上、重疊的那一場核對一致', JSON.stringify(r1));
check(ms[1].scoreProvisional === true && ms[1].scoreSource === 'football-data.org', '補的標暫定、來源是 football-data.org');
check(ms[1].kickoff === '2026-12-04T20:30:00+01:00', '開球時間照當地時間(不留 UTC 的 Z)', ms[1].kickoff);
check(!ms[2].played && ms[3].status === 'postponed' && !ms[3].played, '未賽的不補比分;延期的帶狀態');
check(ms[2].kickoff === '2026-12-06T15:30:00+01:00' && r1.kickoffs === 1 && !ms[3].kickoff, '還沒踢、主來源沒時間的場次補上開球時間(延期的不補)', `${ms[2].kickoff} ${r1.kickoffs}`);
{
  const m2 = [{ home: 'P', away: 'Q', date: '2026-12-13', played: false }, { home: 'R', away: 'S', date: '2026-12-13', played: false }, { home: 'T', away: 'U', date: '2026-12-13', played: false, kickoff: '2026-12-13T18:30:00+01:00' }];
  const sn = { fetchedAt: 'x', matches: [
    { home: 'P', away: 'Q', utcDate: '2026-12-13T00:00:00Z', status: 'SCHEDULED' },   // 時間是佔位
    { home: 'R', away: 'S', utcDate: '2026-12-14T19:30:00Z', status: 'TIMED' },       // 日期不同 = 改期,不在這裡猜
    { home: 'T', away: 'U', utcDate: '2026-12-13T14:30:00Z', status: 'TIMED' },       // 主來源已經有時間,不覆蓋
  ] };
  const rk = scoresBackfill(m2, fdOrgScores(sn, '2026-27'), { season: '2026-27', zone, source: 'football-data.org' });
  check(rk.kickoffs === 0 && !m2[0].kickoff && !m2[1].kickoff && m2[2].kickoff === '2026-12-13T18:30:00+01:00',
    '開球時間只補「時間已確定、同一天、主來源沒有」的(佔位時間、改期、已有時間的都不動)', JSON.stringify(m2.map(m => m.kickoff ?? null)));
}
check(/football-data\.org 暫定補上/.test(fotmobBackfillLine('2026-27', r1)), 'log 那一行講的是 football-data.org,不是 FotMob');
ms = ours();
const r2 = scoresBackfill(ms, fdOrgScores(snap({ patch: { 1: { score: [1, 1] } } }), '2026-27'), { season: '2026-27', zone, source: 'football-data.org' });
check(r2.filled === 0 && r2.mismatches.length === 1 && !ms[1].played, '重疊的場次有一場對不上 → 整份不採用(鐵則五)');
check(fdOrgScores(snap(), '2025-26') === null, '快照不是這一季(換季那幾天)→ 不拿來補');
check(fdOrgScores(snap({ extra: [{ fdId: 9, home: 'X', away: 'Y', utcDate: '2027-08-15T14:00:00Z', status: 'TIMED' }] }), '2026-27') === null,
  '快照裡混了別季的場次 → 整份不用');

const unknown = new Set();
const norm = normalizeMatches([
  { id: 1, stage: 'REGULAR_SEASON', status: 'FINISHED', utcDate: 'd', homeTeam: { name: 'FC Internazionale Milano', shortName: 'Inter' }, awayTeam: { name: 'AC Milan', shortName: 'Milan' }, score: { duration: 'REGULAR', fullTime: { home: 2, away: 2 } } },
  { id: 2, stage: 'REGULAR_SEASON', status: 'TIMED', utcDate: 'd', homeTeam: { name: 'Nowhere FC', shortName: 'Nowhere' }, awayTeam: { name: 'AC Milan' }, score: { fullTime: { home: null, away: null } } },
  { id: 3, stage: 'REGULAR_SEASON', status: 'IN_PLAY', utcDate: 'd', homeTeam: { name: 'AC Milan' }, awayTeam: { name: 'FC Internazionale Milano', shortName: 'Inter' }, score: { duration: 'REGULAR', fullTime: { home: 1, away: 0 } } },
], n => ({ inter: 'INT', 'ac milan': 'MLN' }[n.toLowerCase()] ?? null), unknown);
check(norm.length === 2 && norm[0].home === 'INT' && norm[0].away === 'MLN', '全名對不上就比 shortName(Inter 那條坑)');
check(unknown.has('Nowhere FC'), '對不上的隊名收進 unknown 讓抓取器印出來');
check(JSON.stringify(norm[0].score) === '[2,2]' && !('score' in norm[1]), '只有完賽的帶比分(進行中的不帶)');

console.log('\n▶ 接線');
const FETCHERS = ['fetch-fotmob-scores.mjs', 'game/fetch-fotmob-epl.mjs', 'fetch-laliga-fotmob.mjs', 'fetch-fotmob-unavailable.mjs',
  'fetch-laliga-lineups.mjs', 'fetch-intl-fotmob.mjs', 'fetch-ucl-fotmob-leagues.mjs', 'fetch-fotmob-cups.mjs', 'fetch-league-teams-fotmob.mjs'];
/* 這一支同時抓 football-data.org 的 JSON 與 FotMob 的 PNG:JSON 那條走閘門(非 FotMob 原樣放行),圖片不走 */
const MIXED = ['fetch-competition-logos.mjs'];
const bare = FETCHERS.filter(f => /await fetch\(/.test(strip(readFileSync(join(ROOT, 'scripts', f), 'utf8'))));
check(!bare.length, `打 FotMob API 的 ${FETCHERS.length} 支抓取器都走閘門(沒有自己 fetch)`, bare.join('、'));
/* 清單會過期:凡是原始碼裡有 fotmob.com/api 的抓取器,都要在上面那份清單裡 */
const { readdirSync } = await import('node:fs');
const all = [...readdirSync(join(ROOT, 'scripts')).filter(f => /^fetch-.*\.mjs$/.test(f)), ...readdirSync(join(ROOT, 'scripts', 'game')).filter(f => /^fetch-.*\.mjs$/.test(f)).map(f => `game/${f}`)];
const apiUsers = all.filter(f => /fotmob\.com\/api|api\/data\//.test(readFileSync(join(ROOT, 'scripts', f), 'utf8')) && /fotmob/i.test(readFileSync(join(ROOT, 'scripts', f), 'utf8')));
const missing = apiUsers.filter(f => !FETCHERS.includes(f) && !MIXED.includes(f));
check(MIXED.every(f => /await fotmobFetch\(url, \{ signal: AbortSignal\.timeout\(30000\), headers: \{ accept: 'application\/json'/.test(readFileSync(join(ROOT, 'scripts', f), 'utf8'))), '賽事圖那一支抓 JSON 的那條走閘門');
check(!missing.length, '原始碼提到 FotMob API 的抓取器都在清單裡', missing.join('、'));
const src = f => readFileSync(join(ROOT, 'scripts', f), 'utf8');
check(/fdOrgLeague: L\.key/.test(src('lib/build-league.mjs')) && /fdOrgLeague: 'en2'/.test(src('build-championship.mjs')) && /fdOrgLeague: 'es1'/.test(src('lib/laliga-matches.mjs')),
  '德義法、英冠、西甲都把 football-data.org 傳進去');
check(['lib/build-league.mjs', 'build-championship.mjs', 'build-laliga.mjs', 'build.mjs'].every(f => /sourceAlerts: fotmobAlerts\(/.test(src(f))), '六個聯賽的 meta 都寫 sourceAlerts');
const idx = strip(readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-index.js'), 'utf8'));
check(/meta\.sourceAlerts[\s\S]{0,80}note warn/.test(idx), '聯賽首頁把 sourceAlerts 畫成警示(不收進摺疊)');
check(/sourceAlerts: fotmobAlerts\(null, '足總盃/.test(src('build.mjs')) && /out\.sourceAlerts = fotmobAlerts\(/.test(src('build-intl.mjs')), '盃賽與國家隊的產物也寫 sourceAlerts');
const jsOf = f => strip(readFileSync(join(ROOT, 'web', 'assets', 'js', f), 'utf8'));
check(/const sourceAlerts = fotmobAlerts\(null, '歐冠/.test(src('lib/ucl.mjs')) && /^    sourceAlerts,$/m.test(src('lib/ucl.mjs')) && /shared\.ucl\?\.sourceAlerts/.test(jsOf('page-cups.js')), '歐冠的單場詳情與球員榜也講(賽果走 football-data.org,警示在共用的 lib 裡,兩份 ucl.json 照樣相同)');
check(/cups\?\.sourceAlerts[\s\S]{0,200}note warn/.test(jsOf('page-cups.js')) && /D\.sourceAlerts[\s\S]{0,80}note warn/.test(jsOf('intl-view.js')), '盃賽頁(英格蘭盃賽分頁)與國家隊分頁畫警示');
const fl = ['fixture-list.js', 'page-overview.js'].map(f => strip(readFileSync(join(ROOT, 'web', 'assets', 'js', f), 'utf8'))).join('\n');
check(!/FotMob 的比分/.test(fl) && /provisionalTitle\(f\)/.test(fl), '「暫定」的說明照 scoreSource 講,不寫死 FotMob');
const wf = readFileSync(join(ROOT, '..', '.github', 'workflows', 'epl-live.yml'), 'utf8');
check(/epl\/data\/raw\/status-fotmob\.json/.test(wf), '部署回寫 status-fotmob.json(下一次部署才讀得到上一次的判斷)');

console.log(fail ? `\n✗ ${fail} 項沒過` : '\n✓ 全部通過');
process.exit(fail ? 1 : 0);
