#!/usr/bin/env node
/* 模擬遊玩用的英超逐場資料(FotMob)—— 控球率、逐射門 xG 與情境、逐分鐘動能、事件、名單。
 *
 * 為什麼有這一支:模擬遊玩(2026-09-03 規劃)第 4 項「每場都有控球率,抓取過往資料」。
 * 英超在這之前**一場控球率都沒有**(football-data CSV、FPL、openfootball 都沒這欄)。
 * `probe-possession.mjs` 實測過兩個來源都有:FotMob(全場 + 上下半場)與官網後端
 * `/stats/match/{id}`(`possession_percentage`)。主來源選 FotMob —— 同一個請求還帶
 * 逐射門 xG / 情境 / 座標、逐分鐘動能、事件與名單,遊戲側寫全部用得到;官網那條
 * 當**獨立核對**(`--verify`),鐵則五。
 *
 * 規矩(跟西甲 FotMob 抓取一樣):
 * - 永久快取,抓過就不再抓(完賽資料不會變)。每次請求上限、單線、間隔 600ms。
 *   一場一個請求 —— CLAUDE.md 寫「先不要做」,**這次是使用者明確要求的**,上限照守。
 * - **比分核對過才收**:FotMob 的比分要跟本站賽果(openfootball,獨立來源)一致,
 *   對不上整場不收。
 * - 存的是**精簡萃取**不是原始 payload(一場原始約 200 KB;西甲那份轉換後仍 69 KB/場,
 *   380 場會到 26 MB)。這裡只留遊戲要的:球隊統計、上下半場控球、事件、射門、動能、名單。
 *   萃取規則改了就 +1 `EXTRACT_VERSION`,舊快取會被重抓(受上限節制)。
 * - 這份 raw 原本只給 `scripts/game/` 讀;2026-09-03 使用者決定把這批真資料接進真實管線
 *   (`lib/matchstats.mjs` 讀它產 matchstats / 賽後報告 / 球隊彙總),西甲、英冠(09-05)與歐冠(09-12)
 *   都走同一支。**真實管線讀的是 raw 檔,不 import 這裡**(模擬遊玩仍是獨立管線)。
 *
 *   npm run game:fetch -- --season=2025-26 --limit=400   # 回填整季
 *   npm run game:fetch                                   # 本季增量(預設 40 場)
 *   npm run game:fetch -- --verify=20                    # 拿官網端點核對 20 場控球
 *   npm run game:fetch -- --refresh --limit=30              # 萃取多了欄位時把本季重抓一次(不 +1 版本)
 *   npm run game:fetch -- --league=ucl                   # 歐冠(賽果來自 ucl.json,不抓熱區圖,一場一個請求)
 *   `--limit` 一律是**請求數**,不是場數。一場幾個請求看那個聯賽抓不抓熱區圖:
 *   英超與西甲抓(有人讀:439 / 641 人的 tracking.heat),一場兩個;
 *   英冠德義法與歐冠盃賽不抓(沒有任何消費端,2026-09-16 數過),一場一個。
 *   npm run game:fetch -- --dry-run
 */
import { fotmobFetch } from '../lib/fotmob-gate.mjs';   // FotMob 12-02 起回 401:被拒就不再敲門(lib/fotmob-gate.mjs)
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTeams } from '../lib/teams.mjs';
import { fotmobTeamStats, fotmobEvents, fotmobPos, fotmobPlayers } from '../lib/adapters/fotmob-match.mjs';
import { pairOf, isShootoutShot } from '../lib/matchstats.mjs';
import { rekeyByPair } from '../lib/pair-rekey.mjs';
import { bridgeTeams } from '../lib/adapters/fotmob-ucl.mjs';
import { uclResultsOf, UCL_RAW_DIR } from '../lib/ucl-details.mjs';
import { loadUclSeasons, uclIdentitySources } from '../lib/ucl.mjs';
import { markFinishedFromFixtures } from '../lib/fresh-played.mjs';
import { cupResultsOf, readCupStore } from '../lib/cup-details.mjs';
import { API as PL_API, PL_HEADERS } from '../lib/pulselive.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = k => process.argv.find(a => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=');
const BASE = 'https://www.fotmob.com';
const UA = 'pl-war-room/1.0 (football analysis side project)';
/* 兩聯賽共用(2026-09-04 加西甲):leagueId 是 probe 實測(英超 47、西甲 87),ccode3 影響 FotMob 回哪個地區的賽程。
   西甲的 raw 跟既有的 fotmob-la-liga(正式先發、賽後 detail)放同一個資料夾,檔名不撞。
   官網抽核只有英超有(pulselive);西甲沒有第二來源,產物照實標「未抽核」。 */
const LEAGUES = {
  pl: { id: 47, ccode3: 'GBR', dir: 'fotmob-epl', teamFile: 'teams.json', results: ['web', 'data', 'results.json'], verify: true, refetchOld: true },
  es1: { id: 87, ccode3: 'ESP', dir: 'fotmob-la-liga', teamFile: 'teams-la-liga.json', results: ['web', 'data', 'leagues', 'es1', 'results.json'], verify: false },
  // 英冠(2026-09-05):同一支抓取器,只是聯賽 id 48;pulselive 只有英超,所以 verify false
  /* 熱區圖:只有**真的有人讀那份資料**的聯賽才抓,那是第二個請求(一場的成本翻倍)。
     2026-09-16 數過消費端:`attachPlayerTracking`(把觸球熱區掛到球員身上)只在 `build.mjs`(英超)
     與 `build-laliga.mjs`(西甲)被呼叫 —— 英超 439 / 599 人、西甲 641 / 1,050 人有 `tracking.heat`,
     而英冠 1,338 人、德甲 856 人、義甲 1,023 人、法甲 966 人**全部是 0**;當時的另一個消費端 `duel-anim.js`
     只有模擬遊玩在用,而 `GAME_LEAGUES = ['pl']`、`web/data/game/` 底下只有 `pl.json`
     (那一支 2026-09-25 隨回合制一起拆了,現在唯一的消費端是球員頁的觸球熱區圖)。
     所以那四個聯賽每一場都在多花一個請求買一份沒有任何頁面在讀的資料(英冠 633 場裡 272 場、
     德義法各 27 / 40 / 36 場已經花掉了)。已經抓到的保留(下面讀 `store.matches[key]?.heat`),
     只是新抓的不帶;以後真要做它們的球員觸球熱區,那時候要 `--refresh` 整季重抓,那筆帳要算進去。 */
  en2: { id: 48, ccode3: 'GBR', dir: 'fotmob-championship', teamFile: 'teams-championship.json', results: ['web', 'data', 'leagues', 'en2', 'results.json'], verify: false, heat: false },
  /* 德甲(2026-09-15):同一支抓取器,只是聯賽 id 54。
     **那個 54 是證明出來的,不是猜的**,而且這裡特別容易挑錯:
     FotMob 的 GER 清單裡有一堆叫 Bundesliga 的東西(2. Bundesliga、Frauen Bundesliga、
     Bundesliga Qualification…),而**奧地利甲也叫 Bundesliga**(id 38,見
     `data/manual/ucl-league-teams.json` 的 at1)。挑錯的話照樣回得出 18 隊與逐場資料,
     畫面不報錯、整個聯賽是錯的。
     `probe-fotmob-bundesliga.mjs`(2026-09-15 runner 上跑)從 allLeagues 找 ccode=GER,
     再拿 id 抓一季賽程**逐隊比對本站名冊**:306 場、18 隊 18/18 全對,才敢寫下來。
     取樣兩場確認逐場詳情五塊齊全(stats / shotmap / lineup / events / playerStats)。
     pulselive 只有英超,所以 verify false。 */
  de1: { id: 54, ccode3: 'GER', dir: 'fotmob-bundesliga', teamFile: 'teams-bundesliga.json', results: ['web', 'data', 'leagues', 'de1', 'results.json'], verify: false, heat: false },
  /* 義甲與法甲(2026-09-15)。id 55 / 53 是 `probe-new-leagues.mjs` 證明出來的:
     從 allLeagues 找 ccode、再拿那個 id 抓一季賽程**逐隊比對 openfootball**
     (義甲 20 隊對上 19、法甲 18 隊對上 15,剩下的是上游短名,兩邊剩下的名字一樣多)。
     **不可以照名字挑**:義大利有 Serie B(86)與女足 Serie A(10178),而巴西也有 Serie A;
     法國有 Ligue 2(110)與 Première Ligue Féminine(9677)。挑錯照樣回得出 20 / 18 隊
     與完整的逐場資料,畫面不報錯、只是整個聯賽是錯的(德甲那次差點挑到奧地利甲)。 */
  it1: { id: 55, ccode3: 'ITA', dir: 'fotmob-serie-a', teamFile: 'teams-serie-a.json', results: ['web', 'data', 'leagues', 'it1', 'results.json'], verify: false, heat: false },
  fr1: { id: 53, ccode3: 'FRA', dir: 'fotmob-ligue-1', teamFile: 'teams-ligue-1.json', results: ['web', 'data', 'leagues', 'fr1', 'results.json'], verify: false, heat: false },
  /* 歐冠(2026-09-12):同一支抓取器,三個不同點 ——
     ① 聯賽 id 42 是 `probe-ucl-matchdetails.mjs` 走 FotMob 的 allLeagues 目錄用名字找到的,不是猜的;
        ccode3 不帶(國際賽事沒有國家)。
     ② 賽果來源是 football-data.org(獨立供應商)的 raw(`data/raw/football-data/ucl-*.json`,走 build 同一支 loadUclSeasons),不是 results.json;
        隊伍身分是 football-data 的 team id 字串(36 隊裡本站只有 8~11 支有隊碼,不替其餘造一個)。
     ③ FotMob id ↔ fd id 的橋用 `lib/adapters/fotmob-ucl.mjs` 的 bridgeTeams(互為第一名才配),
        而且要跟人工核過的 `ucl-team-ids.json` 一致(有交集的那幾隊);不一致的那隊整隊不抓。
     不抓熱區圖(那是模擬遊玩用的,歐冠沒有遊戲),所以一場一個請求。 */
  ucl: { id: 42, ccode3: null, dir: UCL_RAW_DIR, teamFile: null, results: null, ucl: ['data', 'raw', 'football-data', 'ucl-*.json'], verify: false, heat: false },
  /* 英格蘭盃賽(2026-09-13):同一支抓取器,跟前五組的差別有三個 ——
     ① **不打賽程端點。** 賽程與賽果來自倉庫裡的 `data/raw/fotmob-cups/{盃賽}.json`
        (`cups:fetch` 每次部署都在更新),而那份每一場本來就帶 FotMob 的比賽 id ——
        所以不必再打一次賽程端點去查 matchId,也不必做隊名對照。
        「抓取器的輸入靠一個沒進工作流的手動步驟」那條坑:這裡的輸入是排程會更新的東西。
     ② 隊伍身分是「隊碼,沒有隊碼就 fm{FotMob id}」(`cupTeamId`),盃賽的對手一半不在本站三個聯賽裡。
     ③ 配對鍵是**比賽 id** —— 盃賽有重賽,同一季同一組主客可能踢兩次。
     不抓熱區圖(模擬遊玩只做英超),所以一場一個請求。 */
  facup: { id: 132, ccode3: 'GBR', dir: 'fotmob-facup', teamFile: null, results: null, cup: 'facup', verify: false, heat: false },
  eflcup: { id: 133, ccode3: 'GBR', dir: 'fotmob-eflcup', teamFile: null, results: null, cup: 'eflcup', verify: false, heat: false },
};
const LG = LEAGUES[arg('league') ?? 'pl'];
if (!LG) { console.error(`未知聯賽 ${arg('league')};只有 ${Object.keys(LEAGUES).join('、')}`); process.exit(1); }
const LEAGUE_ID = LG.id;
const DIR = join(ROOT, 'data', 'raw', LG.dir);
/* 2 = 2026-09-15 起把對照表以外的球隊統計**值**存進 teamExtra(階段 C)。舊快取只有名字。
   只有英超(模擬遊玩用)因為版本落後而重抓(LEAGUES.pl.refetchOld);其他聯賽的舊快取照用,新抓的自然是新版。 */
export const EXTRACT_VERSION = 2;

const HARD_LIMIT = 800;           // 一次執行的請求硬上限:抓熱區圖的聯賽(英超西甲)一場兩個請求,回填一季 380 場要 760
const DEFAULT_LIMIT = 40;
const INTERVAL_MS = 600;
/* 退回過的場次 30 分鐘內不再試。比賽日迴圈每 2 分鐘叫一次這支(歐冠之夜),沒有這條的話
   「FotMob 標未完賽」或「比分不符」的那一場會每 2 分鐘燒兩個請求,5 小時 300 個。 */
const RETRY_MS = 30 * 60 * 1000;
const PER_MATCH = LG.heat === false ? 1 : 2;   // 一場幾個請求:詳情(+ 熱區圖)
const dryRun = process.argv.includes('--dry-run');
const limit = Math.min(HARD_LIMIT, Math.max(0, Number(arg('limit') ?? DEFAULT_LIMIT)));
const verifyN = Number(arg('verify') ?? 0);
const refresh = process.argv.includes('--refresh');   // 已快取的也重抓(萃取多了欄位、但不想 +1 版本重抓整季時用)
const retryNow = process.argv.includes('--retry');    // 不理 30 分鐘的退避(手動回填時人已經決定現在就試)
const sleep = ms => new Promise(r => setTimeout(r, ms));
const read = async p => { try { return JSON.parse(await readFile(p, 'utf8')); } catch { return null; } };
const round = (n, d = 3) => (Number.isFinite(Number(n)) ? Math.round(Number(n) * 10 ** d) / 10 ** d : null);
const numOrNull = v => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : null);

let used = 0;
async function get(url, headers = {}) {
  if (used >= HARD_LIMIT) return { error: `已達本次 ${HARD_LIMIT} 個請求上限` };
  used++;
  await sleep(INTERVAL_MS);
  try {
    const res = await fotmobFetch(url, { signal: AbortSignal.timeout(20000),
      headers: { accept: 'application/json', 'user-agent': UA, ...headers } });
    const text = await res.text();
    if (!res.ok) return { error: `HTTP ${res.status}` };
    let j;
    try { j = JSON.parse(text); } catch { return { error: '回應不是 JSON' }; }
    if (j?.error) return { error: `回了 200 但帶 error:${String(j.error).slice(0, 80)}` };   // 200 + error 那條坑
    return { json: j };
  } catch (e) { return { error: e.message }; }
}

/* 本季:results.json 裡最大的 season。不寫死年份,換季不用改碼。 */
function seasonsOf(results) { return [...new Set(results.map(r => r.season))].sort(); }
const fotmobSeason = s => { const y = Number(s.slice(0, 4)); return `${y}/${y + 1}`; };

const allMatchesOf = json => json?.fixtures?.allMatches ?? json?.matches?.allMatches ?? [];

/* FotMob 聯賽賽程 → 「主|客」→ matchId。`keyOf(隊物件)` 決定隊伍身分:三個聯賽是隊名走名冊的寬鬆對照
   (AFC Bournemouth 那類),歐冠是 FotMob id 過橋換成 football-data id。
   對不上的隊名印出來 —— tolerant 模式靜靜吞掉整隊是本站踩過的坑。 */
function indexFixtures(json, keyOf) {
  const byPair = new Map(), unknown = new Set();
  for (const item of allMatchesOf(json)) {
    const home = keyOf(item.home), away = keyOf(item.away);
    if (!home) unknown.add(item.home?.name);
    if (!away) unknown.add(item.away?.name);
    if (!home || !away || !item.id) continue;
    /* 同一組主客一季可能兩場(歐冠聯賽階段 + 淘汰賽),所以一個鍵放一串,查的時候用日期挑。
       第一版一個鍵一場(後寫的蓋掉先寫的):Arsenal vs Atlético 聯賽階段那場拿到的是五月淘汰賽的 matchId,
       日期核對擋下來 → 13 場全部「日期不一致」,而它們就在賽程裡。 */
    const k = `${home}|${away}`;
    if (!byPair.has(k)) byPair.set(k, []);
    byPair.get(k).push({ matchId: String(item.id), date: String(item.status?.utcTime ?? '').slice(0, 10),
      finished: item.status?.finished === true, scoreStr: item.status?.scoreStr ?? null });
  }
  return { byPair, unknown: [...unknown] };
}
/* 這一場在 FotMob 賽程裡是哪一筆:同一組主客只有一筆就是它(日期核對在呼叫端),有多筆就要日期完全一致。 */
function remoteOf(byPair, f) {
  const cands = byPair.get(`${f.home}|${f.away}`) ?? [];
  if (cands.length <= 1) return cands[0] ?? null;
  return cands.find(c => c.date === f.date) ?? { missing: `同一組主客有 ${cands.length} 場(${cands.map(c => c.date).join('、')}),沒有一場是 ${f.date}` };
}

/* 歐冠的橋:FotMob 賽程裡的隊(id → 名字)↔ ucl.json 裡的隊(fd id → 全名 + 簡稱)。
   bridgeTeams 只採「互為第一名」的組合;再拿人工核過的 ucl-team-ids.json 當守門 ——
   有交集的隊兩邊必須一致,不一致的整隊拿掉(寧可少抓一隊,也不要把 A 隊的比賽存成 B 隊的)。
   離線驗過:2026-27 的 36 隊全配上,而且跟人工表有交集的 17 隊全部一致(npm test 有一條守著)。 */
async function uclBridge(leagueJson, results) {
  const fm = new Map(), fd = new Map();
  for (const item of allMatchesOf(leagueJson)) for (const s of ['home', 'away']) {
    if (item[s]?.id != null) fm.set(String(item[s].id), [item[s].name, item[s].shortName].filter(Boolean));
  }
  for (const r of results) { fd.set(r.home, [r.homeFullName, r.homeName].filter(Boolean)); fd.set(r.away, [r.awayFullName, r.awayName].filter(Boolean)); }
  const { map, unmatched } = bridgeTeams(fm, fd);
  const manual = await read(join(ROOT, 'data', 'manual', 'ucl-team-ids.json'));
  const conflicts = [];
  let agreed = 0;
  for (const t of manual?.teams ?? []) {
    const got = map.get(String(t.fotmobId));
    if (got == null) continue;
    if (String(got) === String(t.fdId)) agreed++;
    else { conflicts.push({ fotmob: t.fotmobName, bridged: fd.get(String(got))?.[0], manual: t.fdName }); map.delete(String(t.fotmobId)); }
  }
  const bridge = {};
  for (const [fid, fdid] of map) bridge[fid] = { fdId: String(fdid), fotmob: fm.get(fid)?.[0] ?? null, fd: fd.get(String(fdid))?.[0] ?? null };
  return { keyOf: t => map.get(String(t?.id)) ?? null, bridge, unmatched, conflicts, agreed, teams: fm.size, fdTeams: fd.size };
}

/* 盃賽的「賽果」:倉庫裡的盃賽快取(FotMob 賽程端點抓的那份)。轉換在 lib/cup-details.mjs ——
   **build 那邊讀 raw 用的是同一個函式**,所以兩邊算出來的配對鍵一定一樣。
   各寫一份的話鍵會對不上,而症狀是「抓了卻沒有報告」,一個錯都不報。 */
async function cupResults() {
  const store = readCupStore(ROOT, LG.cup);
  return store ? cupResultsOf(store) : null;
}

/* 歐冠的「賽果」:可用賽季的所有場次(聯賽階段 + 淘汰賽),形狀跟 results.json 一樣。
   轉換在 lib/ucl-details.mjs(build 那邊讀 raw 也用同一份,兩邊才對得起來)。
   **讀 raw,不讀 web/data/ucl.json**(2026-11-05):那份是上一次 build 的產物,而部署裡這一步排在 build 之前 ——
   歐冠比賽夜的隔天早上,`npm run ucl` 已經把昨晚的賽果抓進 raw,這裡卻照舊讀到前一晚的產物
   (「已完賽 54」而 build 數到 72),昨晚那幾場一場都不去抓,npm test 的「累計涵蓋已完賽的每一場」
   就紅、部署被擋(11-04、11-05 兩個早上)。改走 build 自己的那一條(loadUclSeasons 讀 data/raw/football-data/),
   產物本來就是它的輸出,兩邊同步時結果逐字元相同。 */
async function uclResults() {
  const ucl = await loadUclSeasons(ROOT, await uclIdentitySources(ROOT));
  const seasons = (ucl?.seasons ?? []).filter(s => s.availability === 'available');
  return seasons.length ? seasons.flatMap(uclResultsOf) : null;
}

/* 精簡萃取。欄位全部是探測看過的(probe-possession 2026-09-03,ARS 3-0 COV),
   沒看過的不猜;球隊統計與事件直接用西甲那個轉換器(兩邊共用,不複製)。 */
function possessionByPeriod(raw) {
  const per = raw?.content?.stats?.Periods ?? {};
  const pick = p => {
    const row = (p?.stats ?? []).flatMap(g => g?.stats ?? []).find(r => r?.key === 'BallPossesion');
    return Array.isArray(row?.stats) ? row.stats.map(numOrNull) : null;
  };
  return { all: pick(per.All), h1: pick(per.FirstHalf), h2: pick(per.SecondHalf) };
}
/* 跑動 / 衝刺(2026-09-03 重探後加):球隊層 physical_metrics_* 與逐人 performance.totalDistanceCovered / topSpeed。
   實測:2026-27 每場都有;2025-26 有 282/380(缺的集中在 11 座主場,不是時間點);2024-25 沒有。
   萃取版本不 +1(2024-25 以前重抓也是 null),兩季各用 --refresh 重抓一次。沒有值一律 null,不是 0。 */
function physicalOf(raw, sideOf) {
  const rows = (raw?.content?.stats?.Periods?.All?.stats ?? []).flatMap(g => g?.stats ?? []);
  const pick = key => { const r = rows.find(x => x?.key === key); return Array.isArray(r?.stats) ? r.stats.map(numOrNull) : [null, null]; };
  const team = { distance: pick('physical_metrics_distance_covered'), sprintDistance: pick('physical_metrics_sprinting'), sprints: pick('physical_metrics_number_of_sprints'),
    walking: pick('physical_metrics_walking'), running: pick('physical_metrics_running') };
  const players = [];
  for (const k of ['homeTeam', 'awayTeam']) {
    const side = raw?.content?.lineup?.[k];
    for (const p of [...(side?.starters ?? []), ...(side?.subs ?? [])]) {
      const d = numOrNull(p.performance?.totalDistanceCovered), v = numOrNull(p.performance?.topSpeed);
      if (d == null && v == null) continue;
      players.push({ team: sideOf(side?.id), name: p.name ?? '', shirt: numOrNull(p.shirtNumber), distance: d, topSpeed: v, rating: numOrNull(p.performance?.rating) });
    }
  }
  const has = team.distance.some(v => v != null) || players.length > 0;
  return has ? { team, players } : null;
}
function extract(raw, fixture) {
  const homeCode = fixture.home, awayCode = fixture.away;
  const homeId = raw?.general?.homeTeam?.id, awayId = raw?.general?.awayTeam?.id;
  const sideOf = teamId => (Number(teamId) === Number(homeId) ? homeCode : Number(teamId) === Number(awayId) ? awayCode : null);
  const stats = fotmobTeamStats(raw);
  const events = fotmobEvents(raw, { homeCode, awayCode }).map(e => ({
    minute: e.minute, extra: e.extra, team: e.team, type: e.type, detail: e.detail, player: e.player,
    ...(e.type === 'subst' ? { injured: e.injured === true } : {}),
  }));
  const shots = (raw?.content?.shotmap?.shots ?? []).map(s => ({
    min: numOrNull(s.min), extra: numOrNull(s.minAdded), team: sideOf(s.teamId), player: s.playerName ?? null,
    type: s.eventType ?? null, situation: s.situation ?? null, xg: round(s.expectedGoals), xgot: round(s.expectedGoalsOnTarget),
    onTarget: s.isOnTarget === true, blocked: s.isBlocked === true, inBox: s.isFromInsideBox === true,
    ownGoal: s.isOwnGoal === true, x: round(s.x, 1), y: round(s.y, 1), foot: s.shotType ?? null,
    period: s.period ?? null,   // PK 大戰的十二碼也在 shotmap 裡(歐冠決賽實測),要靠這個(或分鐘 > 120)排除
  }));
  const momentum = (raw?.content?.momentum?.main?.data ?? []).map(d => [numOrNull(d.minute), numOrNull(d.value)]);
  const side = (s, code) => ({
    team: code, formation: s?.formation ?? null, coach: s?.coach?.name ?? null,
    xi: (s?.starters ?? []).map(p => ({ name: p.name ?? '', shirt: numOrNull(p.shirtNumber), pos: fotmobPos(p.positionId) })),
    bench: (s?.subs ?? []).map(p => ({ name: p.name ?? '', shirt: numOrNull(p.shirtNumber), pos: fotmobPos(p.positionId) })),
  });
  const lu = raw?.content?.lineup ?? {};
  const scoreStr = String(raw?.header?.status?.scoreStr ?? '').trim();
  const m = /^(\d+)\s*-\s*(\d+)$/.exec(scoreStr);
  const providerScore = m ? [Number(m[1]), Number(m[2])] : null;
  const shotGoals = shots.filter(s => s.type === 'Goal' && !isShootoutShot(s, { pens: !!fixture.pens })).length;   // 有踢 PK 的場次才有互射可排
  return {
    key: pairOf(fixture), ...(fixture.pair ? { pair: fixture.pair } : {}), season: fixture.season, date: fixture.date, matchId: null,
    home: homeCode, away: awayCode, score: [fixture.fh, fixture.fa], providerScore,
    teamStats: { [homeCode]: stats.home, [awayCode]: stats.away }, unmappedStats: stats.unmapped,
    teamExtra: { [homeCode]: stats.extra?.home ?? {}, [awayCode]: stats.extra?.away ?? {} },   // 對照表以外的值(階段 C)
    possession: possessionByPeriod(raw),
    events, shots, momentum,
    lineups: { [homeCode]: side(lu.homeTeam, homeCode), [awayCode]: side(lu.awayTeam, awayCode) },
    physical: physicalOf(raw, sideOf),
    /* 三路進攻佔比(左/中/右,全場與上下半場;探測 2026-09-03):供應商算的,本站只搬運。 */
    zones: raw?.content?.attackingZones ?? null,
    heatmapUrl: raw?.content?.heatmapUrl ?? null,
    /* shotmap 的進球數跟比分對不上就標出來 —— 不丟整場(控球還是對的),但用射門資料
       的人要知道那一場的射門不完整。 */
    checks: { shotmapGoals: shotGoals, shotmapComplete: shotGoals === fixture.fh + fixture.fa },
    /* 換人的 `injured` 是 2026-11-07 起才讀的。不 +1 EXTRACT_VERSION(那會讓舊場次被重抓,使用者不要大量抓),
       改在場次上標一個記號:有這個記號的場次,換人沒有 injured = 不是因傷;沒有記號的場次 = 不知道。 */
    injuryFlag: true,
    extractVersion: EXTRACT_VERSION, fetchedAt: new Date().toISOString(),
  };
}

/* 往季的 fixtureId 不在 pulselive 快取裡:打官網的賽季清單找到該季,再拉整季賽程(pageSize 100,4 頁)。
   隊伍對照用官方 club.abbr(= 本站隊碼,CLAUDE.md 驗過)。這一段只在 --verify 且非本季時跑,約 5 個請求。 */
async function pulseFixturesFor(season, teams) {
  const r = await get(`${PL_API}/competitions/1/compseasons?pageSize=30`, PL_HEADERS);
  const want = `${season.slice(0, 4)}/${season.slice(5, 7)}`;
  const cs = (r.json?.content ?? []).find(c => String(c.label ?? '').includes(want));
  if (!cs) { console.log(`  ⚠ 官網賽季清單找不到 ${want}`); return []; }
  const out = [];
  for (let page = 0; page < 5; page++) {
    const f = await get(`${PL_API}/fixtures?comps=1&compSeasons=${cs.id}&pageSize=100&page=${page}&sort=asc&statuses=C`, PL_HEADERS);
    const list = f.json?.content ?? [];
    for (const fx of list) {
      const [h, a] = fx.teams ?? [];
      const code = t => teams.codeOf(t?.team?.club?.abbr) ?? teams.codeOf(t?.team?.name) ?? null;
      const home = code(h), away = code(a);
      if (home && away && fx.id) out.push({ key: `${home}|${away}`, fixtureId: fx.id, homeId: h.team?.id, awayId: a.team?.id });
    }
    if (list.length < 100) break;
  }
  return out;
}

/* 逐人活動熱區(2026-09-03 探到):另一個端點,回每人一串 <circle cx cy> 的觸球位置(105×68 場地座標)。
   存的是**12×8 格的計數**加質心,不存逐點 —— 逐點一季約 5 MB,格子 1/3;動畫要的是「這個人平常在哪一區」,
   格子夠用。座標系跟 shotmap 一樣(x 往對方球門)。主客各自對回隊碼要靠 playerId 對 lineup 的 id。 */
const GRID_X = 6, GRID_Y = 4;   // 6×4 就夠:動畫要的是質心、離散度與大致區域;12×8 一季 14 MB
function heatOf(json, raw, sideOf) {
  const players = json?.players;
  if (!players || typeof players !== 'object') return null;
  /* 熱區的鍵是 **Opta id**(p168144 那種),不是名單裡的 FotMob 球員 id(Raya 是 562727)——
     實測對不上一個。playerStats 每筆同時有 id、optaId、teamId,用它對照;沒有 optaId 的退回 FotMob id。 */
  const idTeam = new Map();
  for (const e of Object.values(raw?.content?.playerStats ?? {})) {
    const who = { team: sideOf(e.teamId), name: e.name ?? '' };
    if (e.optaId != null) idTeam.set(String(e.optaId), who);
    if (e.id != null && !idTeam.has(String(e.id))) idTeam.set(String(e.id), who);
  }
  const out = [];
  for (const [key, svg] of Object.entries(players)) {
    const id = key.replace(/^p/, '');
    const who = idTeam.get(id);
    if (!who || typeof svg !== 'string') continue;
    const pts = [...svg.matchAll(/cx="([\d.]+)" cy="([\d.]+)"/g)].map(m => [Number(m[1]), Number(m[2])]).filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
    if (!pts.length) continue;
    const grid = new Array(GRID_X * GRID_Y).fill(0);
    let sx = 0, sy = 0;
    for (const [x, y] of pts) {
      const gx = Math.min(GRID_X - 1, Math.max(0, Math.floor(x / 105 * GRID_X))), gy = Math.min(GRID_Y - 1, Math.max(0, Math.floor(y / 68 * GRID_Y)));
      grid[gy * GRID_X + gx]++; sx += x; sy += y;
    }
    const cx = sx / pts.length, cy = sy / pts.length;
    const sd = Math.sqrt(pts.reduce((a, [x, y]) => a + (x - cx) ** 2 + (y - cy) ** 2, 0) / pts.length);
    // grid 存成逗號字串:陣列在縮排 JSON 裡一格一行,一場 61 KB、整季 24 MB;字串是 1/3
    out.push({ team: who.team, name: who.name, n: pts.length, cx: round(cx, 1), cy: round(cy, 1), spread: round(sd, 1), grid: grid.join(',') });
  }
  return out.length ? { gridX: GRID_X, gridY: GRID_Y, players: out } : null;
}

async function verify(store, results, n, teams) {
  /* 獨立來源:官網後端的 /stats/match/{fixtureId}。本季的 fixtureId 在 pulselive 快取裡,往季另外拉。 */
  const pulse = await read(join(ROOT, 'data', 'raw', 'pulselive', 'official.json'));
  const teamsById = pulse?.teams ?? {};
  let all = Object.values(pulse?.matches ?? {})
    .filter(m => m.fixtureId && m.homeId && m.awayId)
    .map(m => ({ key: `${teamsById[m.homeId]}|${teamsById[m.awayId]}`, fixtureId: m.fixtureId, homeId: m.homeId, awayId: m.awayId }));
  if (pulse?.season && pulse.season !== store.season) all = await pulseFixturesFor(store.season, teams);
  const candidates = all
    .filter(c => store.matches[c.key] && !(store.verification?.items ?? []).some(x => x.key === c.key));
  console.log(`\n▶ 用官網端點核對控球率:候選 ${candidates.length} 場,本次最多 ${n} 場`);
  const items = store.verification?.items ?? [];
  for (const c of candidates.slice(0, n)) {
    const r = await get(`${PL_API}/stats/match/${c.fixtureId}`, PL_HEADERS);
    if (!r.json) { console.log(`  ⚠ ${c.key}:${r.error}`); continue; }
    const pct = id => numOrNull((r.json.data?.[id]?.M ?? []).find(x => x.name === 'possession_percentage')?.value);
    const official = [pct(c.homeId), pct(c.awayId)];
    const fm = store.matches[c.key].possession?.all ?? [null, null];
    const diff = Math.max(Math.abs((fm[0] ?? 999) - (official[0] ?? 0)), Math.abs((fm[1] ?? 999) - (official[1] ?? 0)));
    const ok = Number.isFinite(diff) && diff <= 2;
    items.push({ key: c.key, fotmob: fm, official, diff: Number.isFinite(diff) ? diff : null, ok, at: new Date().toISOString() });
    console.log(`  ${ok ? '✓' : '✗'} ${c.key}:FotMob ${fm.join('-')}・官網 ${official.join('-')}`);
  }
  store.verification = { source: 'pulselive /stats/match possession_percentage', tolerance: 2,
    checked: items.length, agree: items.filter(x => x.ok).length, items };
}

async function main() {
  const teams = LG.teamFile ? loadTeams(ROOT, { file: LG.teamFile }) : null;
  let results = LG.results ? await read(join(ROOT, ...LG.results)) : LG.cup ? await cupResults() : await uclResults();
  if (!Array.isArray(results)) {
    console.log(`✗ 讀不到 ${LG.cup ? `data/raw/fotmob-cups/${LG.cup}.json(先跑 cups:fetch)` : (LG.results ?? LG.ucl).join('/')}`);
    return;
  }
  const seasons = seasonsOf(results);
  const season = arg('season') ?? seasons[seasons.length - 1];
  /* 六個聯賽的 results.json 是上一次 build 的產物 —— 2026-10-30 起倉庫裡那幾份不再更新,
     抓取器從那天起看不到新踢完的場次。用這一次部署抓到的 FotMob 賽程快取補上(理由與撞鍵規則在 lib/fresh-played.mjs)。 */
  if (LG.results) {
    const fresh = markFinishedFromFixtures(results, await read(join(DIR, 'scores.json')),
      { season, today: new Date().toISOString().slice(0, 10) });
    if (fresh.marked.length) console.log(`  產物還沒有、FotMob 賽程說已完賽:${fresh.marked.length} 場,一起列進待補`);
    for (const x of fresh.skipped) console.log(`  ⚠ ${x.key}:${x.reason} —— 不補,等產物跟上`);
    results = fresh.results;
  }
  const played = results.filter(r => r.season === season && r.played && r.date <= new Date().toISOString().slice(0, 10));
  await mkdir(DIR, { recursive: true });
  const STORE = join(DIR, `${season}-game-details.json`);
  /* 逐人統計(評分、射門、傳球、對抗、防守)另存一檔:一季約 4 MB,跟主檔分開,主檔才不會每季十幾 MB。
     用西甲那個轉換器的 fotmobPlayers(canonical 逐人物件),賽後報告的「球員評分與明細」卡直接吃。 */
  const PSTORE = join(DIR, `${season}-player-stats.json`);
  const pstore = (await read(PSTORE)) ?? { season, source: 'fotmob', matches: {} };
  pstore.matches ??= {};
  const store = (await read(STORE)) ?? { season, source: 'fotmob', extractVersion: EXTRACT_VERSION, matches: {}, attempts: {} };
  store.matches ??= {}; store.attempts ??= {};
  /* 舊格式的紀錄就地改鍵(規則與理由在 lib/pair-rekey.mjs):歐冠(2025-26 有 7 組)與英冠的升級附加賽
     (2025-26 五組;三組的 raw 存的是附加賽、聯賽那一場從來沒進來)。改完之後被蓋掉的那幾場在下面自然變成待補。
     逐人統計那一檔各自用自己的 date 判(兩檔是分開寫的)。 */
  {
    const pairs = new Set(results.filter(r => r.season === season && r.pair).map(r => r.pair));
    for (const [map, label, addPair] of [[store.matches, '逐場', true], [pstore.matches, '逐人統計', false]]) {
      const { moved, conflicts } = rekeyByPair(map, pairs, { addPair });
      for (const x of moved) console.log(`  · ${label}舊鍵 ${x.from} 改成 ${x.to}`);
      for (const x of conflicts) console.log(`  ⚠ ${label} ${x.from} 要改成 ${x.to},而那個鍵已經有一筆 —— 不動,兩筆都留著給人看`);
    }
  }
  /* 萃取版本落後就重抓 —— 但只在這個聯賽要(pl:模擬遊玩的側寫要新欄位)。全部聯賽一起重抓是幾千個請求,
     而那些欄位只有英超的側寫在用。 */
  const stale = k => LG.refetchOld === true && store.matches[k]?.extractVersion !== EXTRACT_VERSION;
  const recentlyTried = k => { const at = Date.parse(store.attempts[k]?.at ?? ''); return Number.isFinite(at) && Date.now() - at < RETRY_MS; };
  const wanted = played.filter(f => refresh || !store.matches[pairOf(f)] || stale(pairOf(f)));
  const pending = wanted.filter(f => refresh || retryNow || !recentlyTried(pairOf(f)))
    .sort((a, b) => a.date.localeCompare(b.date));
  const label = f => LG.results ? `${f.home}–${f.away}` : `${f.homeName ?? f.home}–${f.awayName ?? f.away}`;
  console.log(`\n▶ FotMob ${arg('league') ?? 'pl'} ${season}:已完賽 ${played.length} 場・快取 ${Object.keys(store.matches).length} 場・待補 ${pending.length} 場`
    + (wanted.length > pending.length ? `(另 ${wanted.length - pending.length} 場 30 分鐘內退回過,先不重試;--retry 可略過)` : '') + `・本次上限 ${limit}`);

  if (verifyN > 0 && !LG.verify) console.log('  這個聯賽沒有官網端點可抽核控球率,略過 --verify');
  if (verifyN > 0 && LG.verify) { await verify(store, results, verifyN, teams); }
  else if (pending.length && limit > 0) {
    /* 列的就是真的會抓的那幾場:跟 fetchPending 同一個切法(一個請求留給賽程端點、一場 PER_MATCH 個) */
    if (dryRun) { pending.slice(0, Math.floor((limit - 1) / PER_MATCH)).forEach(f => console.log(`  · ${f.date} ${label(f)}`)); return; }
    /* 盃賽:matchId 已經在 results 裡(賽程快取帶的),所以**整段賽程端點跳過** ——
       少一個請求,也少一次「帶 season 參數回最新那季」與隊名對照的風險(兩條都踩過)。 */
    const byPair = LG.cup ? null : await leagueIndex(results, season, store, teams);
    if (LG.cup || byPair) await fetchPending(pending, { byPair, store, pstore, season, label, teams, STORE, PSTORE });
  } else console.log(pending.length ? `  本次上限 ${limit} 個請求,不抓(待補 ${pending.length} 場留到下一次)` : '  沒有待補場次。');
  /* 這一輪看到了、但沒有處理的(請求上限、或賽程端點抓不到)—— 每輪整份重寫(2026-11-05)。
     npm test 用它分辨「抓取器看到了、這一輪沒輪到」與「抓取器根本沒看到」:後者才是 10-28 起那一週的病,
     前者是上游或配額,只回報、不擋部署。不寫進 attempts:那會改到重試的節奏。 */
  store.deferred = Object.fromEntries(pending.map(f => pairOf(f)).filter(k => !store.matches[k] && !store.attempts[k])
    .map(k => [k, LG.cup || verifyN > 0 || limit <= 0 ? '本次沒有處理' : '本次沒有處理(請求上限或賽程端點抓不到)']));

  store.updatedAt = new Date().toISOString();
  store.extractVersion = EXTRACT_VERSION;
  await writeFile(STORE, JSON.stringify(store, null, 1));
  pstore.updatedAt = store.updatedAt;
  await writeFile(PSTORE, JSON.stringify(pstore));
  const n = Object.keys(store.matches).length;
  const incomplete = Object.values(store.matches).filter(m => !m.checks?.shotmapComplete).length;
  console.log(`  快取共 ${n} 場・逐人統計 ${Object.keys(pstore.matches).length} 場・shotmap 進球數對不上比分 ${incomplete} 場・本次請求 ${used}/${HARD_LIMIT}`
    + (store.verification ? `・官網核對 ${store.verification.agree}/${store.verification.checked} 場在 ±${store.verification.tolerance} 以內` : ''));
}

/* 賽程端點 → 「主|客」查表(三個聯賽 + 歐冠)。抽成函式只是為了讓盃賽那條路整段跳過。 */
async function leagueIndex(results, season, store, teams) {
    const league = await get(`${BASE}/api/data/leagues?id=${LEAGUE_ID}${LG.ccode3 ? `&ccode3=${LG.ccode3}` : ''}&season=${encodeURIComponent(fotmobSeason(season))}`,
      { referer: `${BASE}/` });
    if (!league.json) { console.log(`✗ 聯賽賽程抓不到:${league.error}`); return; }
    /* 帶 season 參數的賽程端點在上游還沒建那一季時會回「最新那季」(盃賽那條坑)——
       不驗就把上季的比賽存成本季。只在端點有講它回了哪一季時驗;格式不認得就印出來、照常走。 */
    const selected = league.json?.details?.selectedSeason ?? null;
    if (typeof selected === 'string' && /^\d{4}\/\d{4}$/.test(selected) && selected !== fotmobSeason(season)) {
      console.log(`✗ 賽程端點回的是 ${selected},不是要的 ${fotmobSeason(season)}(上游還沒建這一季),這次不抓`); return;
    }
    if (selected && selected !== fotmobSeason(season)) console.log(`  · 端點的 selectedSeason 是「${selected}」(格式不認得,照常走)`);
    let keyOf = t => teams.codeOf(t?.name);
    if (!LG.results) {
      // 橋只拿**這一季**的 36 隊去配(results 有三季 54 隊;多出來的候選只會讓互為第一名更難成立)
      const b = await uclBridge(league.json, results.filter(r => r.season === season));
      console.log(`  歐冠隊伍橋:FotMob ${b.teams} 隊 ↔ football-data ${b.fdTeams} 隊,配上 ${Object.keys(b.bridge).length} 隊`
        + `・人工對照表有交集 ${b.agreed + b.conflicts.length} 隊、一致 ${b.agreed}`);
      if (b.unmatched.length) console.log(`  ⚠ 過不了橋的 FotMob 隊:${b.unmatched.map(u => `${u.fotmob}(最像 ${u.best ?? '—'} ${u.score})`).join('、')}`);
      if (b.conflicts.length) console.log(`  ⚠ 橋跟人工對照表不一致,整隊不抓:${b.conflicts.map(c => `${c.fotmob}:橋 ${c.bridged} / 人工 ${c.manual}`).join('、')}`);
      store.bridge = b.bridge;
      keyOf = b.keyOf;
    }
    const { byPair, unknown } = indexFixtures(league.json, keyOf);
    if (unknown.length) console.log(`  ⚠ 對不上名冊的 FotMob 隊名:${unknown.join('、')}`);
    console.log(`  FotMob 賽程 ${byPair.size} 場可對照`);
    return byPair;
}

/* 逐場抓取。`byPair` 是 null 時走盃賽那條:matchId 直接用 results 帶的那個
   (賽程快取裡就有),所以不必查表、也不必核對日期與隊名 —— 少一層猜。 */
async function fetchPending(pending, { byPair, store, pstore, season, label, teams, STORE, PSTORE }) {
    let ok = 0, rejected = 0;
    for (const f of pending.slice(0, Math.floor((limit - 1) / PER_MATCH))) {   // 一場 PER_MATCH 個請求
      const key = pairOf(f);
      const remote = byPair ? remoteOf(byPair, f)
        : (f.matchId ? { matchId: String(f.matchId), date: f.date, finished: true } : null);
      const note = reason => { store.attempts[key] = { at: new Date().toISOString(), reason, matchId: remote?.matchId ?? null, label: label(f) }; rejected++; console.log(`  ⚠ ${f.date} ${label(f)}:${reason}`); };
      if (!remote) { note('FotMob 賽程找不到對應場次'); continue; }
      if (remote.missing) { note(`FotMob 賽程找不到對應場次:${remote.missing}`); continue; }
      if (remote.date && remote.date !== f.date) { note(`日期不一致(FotMob ${remote.date})`); continue; }
      if (!remote.finished) { note('FotMob 標未完賽'); continue; }
      const r = await get(`${BASE}/api/data/matchDetails?matchId=${remote.matchId}`, { referer: `${BASE}/` });
      if (!r.json) { note(r.error); continue; }
      const rec = extract(r.json, f);
      rec.matchId = remote.matchId;
      /* 歐冠:隊伍身分是 fd id 字串,人讀 raw 看不出是誰,把名字與 football-data 的比賽 id 一起存。
         讀取器(loadFotmobMatchStats)只挑它認得的欄位,多這兩個不影響三個聯賽。 */
      if (f.id != null) rec.fdMatchId = f.id;
      if (f.homeName || f.awayName) rec.names = { [f.home]: f.homeName ?? null, [f.away]: f.awayName ?? null };
      /* 逐人統計 → 另一個檔。隊碼對照走 general 的 teamId */
      {
        const homeId = r.json?.general?.homeTeam?.id, awayId = r.json?.general?.awayTeam?.id;
        const pl = fotmobPlayers(r.json, { homeId, awayId, homeCode: f.home, awayCode: f.away });
        const unmapped = pl.__unmapped ?? []; delete pl.__unmapped;
        pstore.matches[key] = { key, season, date: f.date, players: pl, unmapped };
      }
      /* 熱區圖:第二個請求。抓不到不擋整場(控球那些照收),heat 留 null 並記原因。
         已經有熱區的場次(--refresh 重抓時)直接沿用,不再多打一個請求。 */
      rec.heat = store.matches[key]?.heat ?? null;
      if (LG.heat !== false && rec.heatmapUrl && !rec.heat) {
        const h = await get(`${BASE}${rec.heatmapUrl}`, { referer: `${BASE}/` });
        if (h.json) rec.heat = heatOf(h.json, r.json, teamId => (Number(teamId) === Number(r.json?.general?.homeTeam?.id) ? f.home : Number(teamId) === Number(r.json?.general?.awayTeam?.id) ? f.away : null));
        else rec.heatError = h.error;
      }
      delete rec.heatmapUrl;
      if (!rec.providerScore || rec.providerScore[0] !== f.fh || rec.providerScore[1] !== f.fa) {
        note(`比分不符(FotMob ${rec.providerScore?.join('-') ?? '?'},本站 ${f.fh}-${f.fa})`); continue;
      }
      if (rec.possession.all?.some(v => v === null)) { note('沒有控球率欄位'); continue; }
      store.matches[key] = rec; delete store.attempts[key]; ok++;
      if (ok % 20 === 0) { await writeFile(STORE, JSON.stringify(store, null, 1)); await writeFile(PSTORE, JSON.stringify(pstore)); console.log(`  … 已收 ${ok} 場(中途存檔)`); }
    }
    console.log(`✔ 新增 ${ok} 場・退回 ${rejected} 場`);
}
main().catch(e => { console.error(e); process.exit(1); });
