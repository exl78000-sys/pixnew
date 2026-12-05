#!/usr/bin/env node
/* 國家隊:賽程、賽果、評分與勝率 → web/data/intl.json(2026-09-24)
 *
 * 兩個來源,分工不重疊:
 *   martj42/international_results  歷史賽果(只收踢完的)→ **評分池**。評分只從它算。
 *   FotMob(八個賽事)              賽程與這一窗的賽果 → 畫面上的場次。
 * FotMob 的每一場已完賽都跟 martj42 逐場對(lib/intl.mjs 的 crossCheckIntl),判決留在產物裡、畫面照印。
 *
 * 四條界線(每一條都是鐵則的直接後果):
 *   1. **勝率只給驗收過的模型**:每次建置用當下的資料重算一次驗收(參數固定在 data/intl-elo-params.json),
 *      改善沒有大過兩倍成對標準誤就整批不給(`intlPasses`)。
 *   2. **評分只從 martj42 算**,不拿 FotMob 還沒被核對的新賽果去改評分(鐵則五)。martj42 落後的那幾天,
 *      每一場的兩隊「評分之後又踢了幾場」寫進產物(`lag`),畫面講出來 —— 不確定性寫在畫面上(鐵則四)。
 *      落後的代價(`model.lag`)量**實際**落後的天數(建置日 − 評分截止日,intlLagDays),不是固定的一個情境。
 *   3. **中立場是推的**:FotMob 賽程沒有這個欄位。第一版一律當名單上的主隊在主場(代價在調參時量過,
 *      neutralUnknown);2026-09-25 起用開賽前的 martj42 推一個機率 q(lib/intl.mjs 的 makeVenueModel,
 *      參數在調參期挑)。**每次建置重算推論的驗收**,沒過門檻就整批退回一律主場 —— q = 0 時勝率跟第一版逐位元組相同。
 *      每一場用了多少 q、憑什麼推的寫進產物(`venue`),畫面講出來(鐵則四:推論要標成推論)。
 *   4. **id 沒證明過的賽事整個不收**(proofFromCheck;抓取器也算一次,但它算的只是要不要多抓上一季 ——
 *      這裡用當下的對照表重算,判決以這裡為準)。
 *
 *   npm run intl:build        (也掛在 npm run build 裡,排在資產戳之前)
 */
import { fotmobAlerts, NO_SUBSTITUTE } from './lib/fotmob-gate.mjs';   // FotMob 12-02 起 401:畫面講明哪些東西停了
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { mkdir, writeFile, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  parseIntlResults, parseShootouts, runIntlElo, backtestIntl, frequencyBaseline, pairedGain, calibration,
  tournamentClass, provisionalMatches, crossCheckIntl, proofFromCheck, makeVenueModel, venueProbs, venueBacktest,
  intlLagCost, intlLagDays, intlTeamHistory, intlH2H, intlStandings,
  INTL_HOLDOUT, INTL_MIN_GAMES, intlPasses,
} from './lib/intl.mjs';
import { loadIntlTeamTable, makeIntlResolver, intlFlagPlan } from './lib/intl-teams.mjs';
import { decodePNG } from './lib/png.mjs';
import {
  FOTMOB_INTL, INTL_FAMILIES, INTL_NOT_FETCHED, INTL_LEGEND_ZH, isIntlTbd, intlTbdLabel, intlRoundZh, intlGroupZh,
} from './lib/adapters/fotmob-intl.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'web', 'data', 'intl.json');
/* 球隊頁的明細另外一份:只有點進某一隊時才載(兩百多隊的走勢與交手紀錄約四、五百 KB,
   放進 intl.json 的話每一個打開國家隊頁的人都要多下載一次)。 */
const OUT_TEAMS = join(ROOT, 'web', 'data', 'intl-teams.json');
const OUT_FLAGS = join(ROOT, 'web', 'data', 'intl-flags.json');
import { externalizeImages } from './lib/image-files.mjs';   // 國旗落成 assets/img/h/ 的獨立檔(2026-09-26,A3)
/* 走勢圖從這一天起畫:一隊一年十場上下,八年多 ≈ 八十個點 —— 夠看出起伏,又不會把 1872 年起的
   幾百場都塞進去(那段跟現在的球隊已經沒什麼關係)。 */
const TREND_FROM = '2018-01-01';
const RECENT_N = 12;
const H2H_LAST = 5;
/* 排名只列「還在踢」的隊:最後一場在評分截止日之前兩年內。解散的隊(蘇聯、南斯拉夫)與
   很久沒踢的隊評分凍在當年,列進來會讓排名看起來像歷史榜。 */
const ACTIVE_DAYS = 730;
/* 取消的場次只留最近一週的:上游整季的取消都留著(友誼賽 2026 有 20 場,三月與六月的),
   全部放進「接下來」那一份只是讓產物變胖,讀者要的是「這一週有哪一場不踢了」。 */
const CANCELLED_KEEP_DAYS = 7;
const iso = t => { const x = Date.parse(t ?? ''); return Number.isFinite(x) ? new Date(x).toISOString() : null; };
/* 組別:字母(非洲盃資格賽 A~L)印「A 組」,數字(歐國聯、中北美國聯)印「第 1 組」 */
const groupZh = g => (g == null || g === '' ? null : /^\d+$/.test(String(g)) ? `第 ${g} 組` : `${g} 組`);

const r1 = x => Math.round(x * 10) / 10;
// FotMob 賽事 → 它在 martj42 裡的賽事名(中立場推論用;adapter 的 `tournament`)
const COMP_TOURNAMENT = new Map(FOTMOB_INTL.map(c => [c.key, c.tournament]));
const r4 = x => Math.round(x * 1e4) / 1e4;
const r5 = x => Math.round(x * 1e5) / 1e5;
const dayMs = 86400000;

/* 純函式:所有輸入都由呼叫端給,方便 npm test 拿捏造的資料驗每一條分岔。 */
export function assembleIntl({ mj, shootouts = new Map(), mjMeta = null, params, table, raws, builtAt, flags = null }) {
  const P = params.params;
  const minGames = params.minGames ?? INTL_MIN_GAMES;
  const resolver = makeIntlResolver(table, new Set(mj.flatMap(m => [m.home, m.away])));
  const lastDate = mj.at(-1)?.date ?? null;

  // ── 模型:評分(到 martj42 最後一場)與每次建置重算的驗收 ──
  const { rating, games, last } = runIntlElo(mj, P);
  const hold = backtestIntl(mj, P, { from: INTL_HOLDOUT.from, minGames });
  const sub = f => { const rows = hold.filter(r => f(r.m)); return pairedGain(rows, frequencyBaseline(rows)); };
  const all = pairedGain(hold, frequencyBaseline(hold));
  const pack = g => g && { n: g.n, model: r4(g.model), baseline: r4(g.baseline), gain: r4(g.gain), se: r4(g.se), z: r1(g.z) };
  const passed = intlPasses(all);
  /* 評分落後的代價(每次建置重算):量**實際**的落後 —— 評分截止日(martj42 最後一場)到建置日的整天數(intlLagDays)。
     2026-10-05 之前這裡固定量 7 天:martj42 停了六週,畫面還在回答「一週的代價有沒有大過兩倍標準誤」。
     為什麼不拿未核對的賽果做暫定更新,見 lib/intl.mjs 的 intlLagCost */
  const lagDays = intlLagDays(lastDate, builtAt);
  const lagRaw = lagDays == null ? null : intlLagCost(mj, P, { from: INTL_HOLDOUT.from, minGames, days: lagDays });
  const packLag = x => x && { n: x.n, cost: r4(x.cost), se: r4(x.se), z: x.z == null ? null : r1(x.z) };
  const lag = lagRaw && { days: lagRaw.days, all: packLag(lagRaw.all), affected: packLag(lagRaw.affected),
    passes: intlPasses(lagRaw.affected && { gain: lagRaw.affected.cost, se: lagRaw.affected.se }) };
  /* 中立場的賽前推論:參數在 params.venue(tune-intl 用調參期挑的),**這裡每次重算驗收**,沒過就不用。
     推論只看開賽前 lag 天以前的 martj42,所以未賽那幾場跟驗收那一批用的是同一條規則。 */
  const V = params.venue ?? null;
  const venueRaw = V ? venueBacktest(mj, P, V, { from: INTL_HOLDOUT.from, minGames }) : null;
  const venuePassed = Boolean(venueRaw && intlPasses(venueRaw.inferred));
  const guessVenue = venuePassed ? makeVenueModel(mj, V) : null;
  const packV = g => g && { n: g.n, gain: r5(g.gain), se: r5(g.se), z: g.z == null ? null : r1(g.z) };

  // ── 賽事:讀快取、用當下的對照表重算 id 證明 ──
  const comps = [];
  const matches = [];      // 收進來的賽事本季全部場次(含已完賽),帶 comp
  const unknownNames = new Map();
  for (const comp of FOTMOB_INTL) {
    const raw = raws[comp.key] ?? null;
    const base = { key: comp.key, id: comp.id, zh: comp.zh, short: comp.short, en: comp.en, family: comp.family };
    if (!raw) { comps.push({ ...base, status: 'missing', why: '還沒抓到(抓取器要在 runner 上跑,沙箱連不到 FotMob)' }); continue; }
    const pool = [...raw.matches, ...(raw.proof?.matches ?? [])];
    const proof = proofFromCheck(crossCheckIntl(pool, mj, resolver.keyOf), comp.expect);
    for (const m of pool) for (const t of [m.home, m.away]) {
      if (t?.name && !isIntlTbd(t.name) && !resolver.keyOf(t.name)) {
        const u = unknownNames.get(t.name) ?? { name: t.name, n: 0, comps: new Set() };
        u.n++; u.comps.add(comp.short); unknownNames.set(t.name, u);
      }
    }
    const counts = { total: raw.matches.length };
    for (const m of raw.matches) counts[m.state] = (counts[m.state] ?? 0) + 1;
    comps.push({
      ...base, status: proof.ok ? 'ok' : 'excluded', why: proof.why, fmName: raw.fmName, season: raw.season,
      retrievedAt: raw.retrievedAt, counts,
      proof: { matched: proof.matched, expectHits: proof.expectHits, agree: proof.agree, tournaments: proof.tournaments.slice(0, 5),
        proofSeason: raw.proof ? { season: raw.proof.season, n: raw.proof.matches.length } : null },
    });
    if (!proof.ok) continue;
    for (const m of raw.matches) matches.push({ ...m, kickoff: iso(m.kickoff), comp: comp.key });
  }

  // 同一場比賽不該出現在兩個賽事裡;真的出現就留第一個,並記下來(不靜靜吞掉)
  const seen = new Set();
  const dupes = [];
  const uniq = matches.filter(m => { if (seen.has(m.id)) { dupes.push(m.id); return false; } seen.add(m.id); return true; });

  // ── 已完賽:逐場核對 ──
  const finished = uniq.filter(m => m.state === 'FT' && Array.isArray(m.final));
  const checks = new Map(crossCheckIntl(finished, mj, resolver.keyOf).map(r => [r.fm.id, r]));
  /* 暫定更新(lib/intl.mjs 的 provisionalMatches):啟用條件 = 驗收通過 且 落後的代價大過兩倍標準誤,每次建置重算。
     只影響未賽場次的勝率;排名與 teams[].rating 仍是只用 martj42 的 `rating`。 */
  const provOn = Boolean(passed && lag?.passes);
  const provRaw = provisionalMatches(finished, checks, {
    tournamentOf: f => COMP_TOURNAMENT.get(f.comp) ?? null,
    neutralOf: f => {
      if (!guessVenue) return null;
      const c = checks.get(f.id);
      const v = guessVenue({ home: c.home, tournament: COMP_TOURNAMENT.get(f.comp), date: c.date });
      return v ? v.q >= 0.5 : null;
    },
  });
  const prov = provOn && provRaw.matches.length ? provRaw : { matches: [], skipped: provRaw.skipped };
  const elo2 = prov.matches.length ? runIntlElo([...mj, ...prov.matches], P) : { rating, games };
  const provCount = new Map();
  for (const m of prov.matches) for (const k of [m.home, m.away]) provCount.set(k, (provCount.get(k) ?? 0) + 1);
  // 評分沒算到的已完賽場次(martj42 還沒收 / 查不到):每一隊幾場
  const lagOf = new Map();
  for (const m of finished) {
    const c = checks.get(m.id);
    if (!c || (c.status !== 'notYet' && c.status !== 'unmatched')) continue;
    for (const k of [c.home, c.away]) if (k) lagOf.set(k, (lagOf.get(k) ?? 0) + 1);
  }
  const side = t => (isIntlTbd(t?.name)
    ? { name: t.name, key: null, tbd: true, label: intlTbdLabel(t.name) }
    : { name: t?.name ?? null, key: resolver.keyOf(t?.name) });
  const labels = m => ({ roundZh: intlRoundZh(m.comp, m.round), groupZh: groupZh(m.group) });
  const results = finished.map(m => {
    const c = checks.get(m.id);
    const out = { id: m.id, comp: m.comp, kickoff: m.kickoff, home: side(m.home), away: side(m.away), ...labels(m),
      final: m.final, reason: m.reason, awarded: m.awarded, check: c?.status ?? 'noKey' };
    if (c?.mj && c.status !== 'agree') {
      // 另一個來源的比分,**轉成 FotMob 的主客方向**,畫面才能並排
      out.other = c.swapped ? [c.mj.fa, c.mj.fh] : [c.mj.fh, c.mj.fa];
    }
    if (m.reason === 'Pen') {
      // PK 勝方:FotMob 的賽程端點沒有;martj42 的 shootouts.csv 有(只在兩邊對上的場次查)
      const s = c?.mj ? shootouts.get(`${c.mj.date}|${c.mj.home}|${c.mj.away}`) : null;
      out.pensWinner = s?.winner ?? null;
    }
    return out;
  }).sort((a, b) => Date.parse(b.kickoff) - Date.parse(a.kickoff));

  // ── 未賽:勝率 ──
  const keepFrom = Date.parse(builtAt) - CANCELLED_KEEP_DAYS * dayMs;
  const fixtures = uniq.filter(m => m.state !== 'FT' && !(m.state === 'CANCELLED' && Date.parse(m.kickoff) < keepFrom)).map(m => {
    const h = side(m.home), a = side(m.away);
    const out = { id: m.id, comp: m.comp, kickoff: m.kickoff, home: h, away: a, state: m.state, ...labels(m),
      reason: m.reason, reasonLong: m.reasonLong,
      // 中止的比賽上游會給「中止當下」的比分(友誼賽 Denmark v Ukraine 2-1 Abandoned)—— 照印,標清楚那不是終場
      ...(m.state === 'CANCELLED' && Array.isArray(m.final) ? { stoppedAt: m.final } : {}),
      lag: [h.key ? lagOf.get(h.key) ?? 0 : null, a.key ? lagOf.get(a.key) ?? 0 : null],
      prov: [h.key ? provCount.get(h.key) ?? 0 : null, a.key ? provCount.get(a.key) ?? 0 : null] };
    if (m.state === 'CANCELLED') return { ...out, prob: null, why: m.reason === 'Ab' ? '比賽中止' : '比賽取消' };
    const why = h.tbd || a.tbd ? '對戰組合還沒決定(上一階段還沒踢完)'
      : !passed ? '模型這一次重算的驗收沒有通過門檻(改善要大過兩倍標準誤),整批不給勝率'
      : !h.key || !a.key ? `隊名「${!h.key ? h.name : a.name}」對不上身分,本站沒有它的評分`
      : (games.get(h.key) ?? 0) < minGames || (games.get(a.key) ?? 0) < minGames
        ? `評分樣本不足:${[h, a].filter(t => (games.get(t.key) ?? 0) < minGames).map(t => `${t.key} 只有 ${games.get(t.key) ?? 0} 場`).join('、')}(要 ${minGames} 場,跟回測同一個門檻)`
      : null;
    if (why) return { ...out, prob: null, why };
    const rh = elo2.rating.get(h.key), ra = elo2.rating.get(a.key);
    /* 中立場的機率 q(推論沒過驗收就是 null → 一律主場,跟第一版一樣)。日期用開球時間的 UTC 日期;
       沒有開球時間的(上游還沒公布)用建置當天 —— 推論只看 lag 天以前的資料,差幾天不影響它看到什麼 */
    const v = guessVenue ? guessVenue({ home: h.key, tournament: COMP_TOURNAMENT.get(m.comp), date: (m.kickoff ?? builtAt).slice(0, 10) }) : null;
    const p = venueProbs(rh, ra, v?.q ?? 0, P);
    return { ...out, prob: [r4(p.home), r4(p.draw), r4(p.away)], elo: [Math.round(rh), Math.round(ra)],
      venue: v && { q: Math.round(v.q * 1000) / 1000, basis: v.basis, n: v.n, k: v.k }, why: null };
  }).sort((a, b) => Date.parse(a.kickoff) - Date.parse(b.kickoff));

  // ── 分組積分榜:積分由本站用已完賽的賽果算,上游的表只拿來取名單、官方排序與核對(lib/intl.mjs 的 intlStandings)──
  const standings = [];
  for (const comp of FOTMOB_INTL) {
    const raw = raws[comp.key];
    if (comps.find(c => c.key === comp.key)?.status !== 'ok' || !raw?.groups?.length) continue;
    const groups = intlStandings(raw.groups, raw.matches)
      .sort((x, y) => String(x.name).localeCompare(String(y.name), 'en', { numeric: true }))
      .map(g => ({
        name: g.name, zh: intlGroupZh(g.name), status: g.status, orderBy: g.orderBy, counted: g.counted, live: g.live,
        legend: g.legend.map(l => ({ key: l.key, zh: INTL_LEGEND_ZH[l.key]?.zh ?? null, en: l.title, tone: INTL_LEGEND_ZH[l.key]?.tone ?? null, idx: l.idx })),
        rows: g.rows.map(r => ({
          pos: r.pos, key: resolver.keyOf(r.name), name: r.name, p: r.p, w: r.w, d: r.d, l: r.l, gf: r.gf, ga: r.ga, gd: r.gd, pts: r.pts,
          check: r.check, ...(r.check === 'agree' ? {} : { up: r.up }),
          ...(r.deduction != null ? { deduction: r.deduction } : {}), ...(r.live ? { live: r.live } : {}),
        })),
      }));
    standings.push({ comp: comp.key, retrievedAt: raw.retrievedAt, groups });
  }

  // ── 評分排名 ──
  /* **只列國際足總會員**(2026-09-25)。第一版把澤西島排到第 37、北賽普勒斯第 54 —— martj42 也收了
     島嶼運動會、CONIFA 這類非會員的比賽,那些隊大多只跟彼此踢,評分是在另一個小圈子裡累積的,
     跟會員比不起來。會員用「**踢過世界盃(含資格賽)**」認:只有會員能報名,資料本身就證明得了,
     不必另外抄一份會員名單。俄羅斯被禁賽、兩年只踢友誼賽,照這一條仍是會員 —— 用「兩年內踢過正式賽」
     當門檻的話會把它錯排掉(量過)。
     不列排名的非會員分兩種,畫面分開講:**主要跟會員交手**的(中北美國聯的瓜德羅普、馬丁尼克……)
     評分可以比,比賽照常給勝率;**大多只跟彼此踢**的,評分只是那個小圈子裡的相對位置。 */
  const members = new Set();
  for (const m of mj) if (m.tournament === 'FIFA World Cup' || m.tournament === 'FIFA World Cup qualification') { members.add(m.home); members.add(m.away); }
  const cutoff = lastDate ? new Date(Date.parse(`${lastDate}T00:00:00Z`) - ACTIVE_DAYS * dayMs).toISOString().slice(0, 10) : '';
  const active = [...rating].filter(([k]) => (games.get(k) ?? 0) >= minGames && (last.get(k) ?? '') >= cutoff);
  const ranking = active.filter(([k]) => members.has(k))
    .sort((x, y) => y[1] - x[1]).map(([k, r], i) => ({ rank: i + 1, key: k, rating: Math.round(r), games: games.get(k), last: last.get(k) }));
  // 不列排名的非會員:兩年內的比賽有一半以上是對會員踢的 → 評分跟會員接得上
  const vsMembers = new Map();
  for (const m of mj) {
    if (m.date < cutoff) continue;
    for (const [t, o] of [[m.home, m.away], [m.away, m.home]]) {
      if (members.has(t)) continue;
      const x = vsMembers.get(t) ?? { n: 0, members: 0, tours: new Map() };
      x.n++; if (members.has(o)) x.members++;
      x.tours.set(m.tournament, (x.tours.get(m.tournament) ?? 0) + 1);
      vsMembers.set(t, x);
    }
  }
  const nonMembers = active.filter(([k]) => !members.has(k)).map(([k, r]) => {
    const x = vsMembers.get(k) ?? { n: 0, members: 0, tours: new Map() };
    // 那兩年踢的是什麼賽事(畫面講「小圈子」時舉例用,從資料讀,不憑印象寫)
    const tours = [...x.tours].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([t]) => t);
    return { key: k, rating: Math.round(r), n: x.n, vsMembers: x.members, linked: x.n > 0 && x.members / x.n >= 0.5, tours };
  }).sort((a, b) => b.rating - a.rating);
  const rankOf = new Map(ranking.map(r => [r.key, r.rank]));

  // 畫面會提到的每一隊:中文名、評分與名次(一份字典,場次裡只放鍵)
  const keys = new Set([...ranking.map(r => r.key), ...nonMembers.map(r => r.key),
    ...fixtures.flatMap(f => [f.home.key, f.away.key]), ...results.flatMap(r => [r.home.key, r.away.key]),
    ...standings.flatMap(s => s.groups.flatMap(g => g.rows.map(r => r.key)))].filter(Boolean));
  const teams = {};
  for (const k of [...keys].sort()) {
    teams[k] = { zh: resolver.zhOf(k), rating: rating.has(k) ? Math.round(rating.get(k)) : null,
      games: games.get(k) ?? 0, last: last.get(k) ?? null, rank: rankOf.get(k) ?? null, member: members.has(k) };
  }
  /* 國旗(2026-09-25):哪一隊掛哪一面由 intlFlagPlan 決定 —— 屬地在國旗集裡用宗主國的旗的(瓜德羅普 = 法國三色旗),
     非會員那一邊不給。沒有國旗的三種原因分開記,畫面照講(鐵則四)。 */
  let flagInfo = null, flagImgs = null;
  if (flags?.flags) {
    const plan = intlFlagPlan({ keys: Object.keys(teams), flagCodeOf: resolver.flagCodeOf, flags: flags.flags,
      isMember: k => members.has(k), pixelsOf: img => decodePNG(Buffer.from(String(img).split(',')[1] ?? '', 'base64')) });
    // 圖本身另外一份產物(intl-flags.json):總覽頁也載 intl.json,只為了一張小卡不該多下載兩百 KB 的國旗
    flagImgs = Object.fromEntries(Object.entries(plan.byKey).map(([k, f]) => [k, f.img]));
    flagInfo = { source: flags.source ?? null, size: flags.size ?? null, count: Object.keys(plan.byKey).length,
      noCode: plan.noCode, notFetched: plan.notFetched,
      // 跟哪一隊同一面旗(畫面要講「瓜德羅普在國旗集裡就是法國的旗」,不是只印一個 fr)
      sameAs: plan.sameAs.map(x => ({ ...x, asKey: Object.keys(teams).find(k => resolver.flagCodeOf(k) === x.as) ?? null })),
      excluded: Object.entries(table.flag ?? {}).filter(([, v]) => v === null).map(([k]) => ({ key: k, why: table._flagEvidence?.[k] ?? null }))
        .filter(x => teams[x.key]) };
  }

  const checkCounts = {};
  for (const r of results) checkCounts[r.check] = (checkCounts[r.check] ?? 0) + 1;
  const standingsCounts = {};
  for (const g of standings.flatMap(s => s.groups)) standingsCounts[g.status] = (standingsCounts[g.status] ?? 0) + 1;
  return {
    builtAt,
    model: {
      method: 'World Football Elo 形式:預期分數用 400 分一個數量級的 logistic、主場加分只給非中立場、進球差加權、K 依賽事分級',
      params: P, minGames, passed, gate: '改善要大過兩倍的成對標準誤',
      tune: params.tune && { from: params.tune.from, to: params.tune.to, n: params.tune.n, rps: params.tune.rps, tried: params.tune.tried, edges: params.tune.edges },
      tunedAt: params.ranAt ?? null,
      holdout: all && { from: INTL_HOLDOUT.from, to: hold.at(-1)?.m.date ?? null, ...pack(all),
        competitive: pack(sub(m => tournamentClass(m.tournament) !== 'friendly')),
        friendly: pack(sub(m => tournamentClass(m.tournament) === 'friendly')) },
      calibration: calibration(hold).map(b => ({ ...b, predicted: r4(b.predicted), actual: r4(b.actual) })),
      neutralUnknown: params.neutralUnknown ?? null,
      venue: V && {
        N: V.N, alpha: V.alpha, W: V.W, lag: V.lag, prior: V.prior,
        tune: V.tune && { from: V.tune.from, to: V.tune.to, n: V.tune.n, tried: V.tune.tried, rps: V.tune.rps, rpsHome: V.tune.rpsHome },
        holdout: venueRaw && { from: INTL_HOLDOUT.from, ...packV(venueRaw.inferred), oracle: packV(venueRaw.oracle),
          byGroup: Object.fromEntries(Object.entries(venueRaw.byGroup).map(([g, x]) => [g, { inferred: packV(x.inferred), oracle: packV(x.oracle) }])) },
        passes: venuePassed,
      },
      ratingsAsOf: lastDate,
      lag,
      /* 暫定更新:只影響未賽場次的勝率(fixtures[].elo / prob);排名與 teams[].rating 仍只用 martj42 */
      provisional: { active: prov.matches.length > 0, gate: '驗收通過,而且評分落後的代價大過兩倍標準誤(每次建置重算)',
        gateOk: provOn, n: prov.matches.length, from: prov.matches[0]?.date ?? null, to: prov.matches.at(-1)?.date ?? null,
        neutralGuessed: prov.matches.filter(m => m.neutral).length, skipped: prov.skipped,
        teams: provCount.size },
    },
    sources: [
      { key: 'martj42', name: 'martj42/international_results', url: 'https://github.com/martj42/international_results',
        role: '歷史賽果:1872 年至今的男子 A 級國際賽,只收踢完的比賽。排名與球隊評分只從它算;未賽場次的勝率在它落後太多時另外加上它還沒收錄的 FotMob 賽果(暫定,見模型說明)。',
        lastDate, rows: mjMeta?.files?.['results.csv']?.rows ?? mj.length, retrievedAt: mjMeta?.retrievedAt ?? null },
      { key: 'fotmob', name: 'FotMob', url: 'https://www.fotmob.com', role: '賽程與這一窗的賽果(八個賽事,一個賽事一個請求)' },
      { key: 'cldr', name: 'Unicode CLDR', url: 'https://cldr.unicode.org', role: '國名的中文(標準資料,不是翻譯);足球慣用名不同的由本站覆寫' },
      ...(flagInfo?.source ? [{ key: 'flags', name: flagInfo.source.name, url: flagInfo.source.url,
        role: `國旗(${flagInfo.source.license} 授權,v${flagInfo.source.version};本站縮成 ${flagInfo.size?.join('×')} 內嵌)` }] : []),
    ],
    comps,
    // 只列有賽事收進來的家族 —— 沒有場次的按鈕按下去是空的(「按鈕在但點了沒東西」)
    families: INTL_FAMILIES.filter(f => comps.some(c => c.family === f.key && c.status === 'ok')),
    notFetched: INTL_NOT_FETCHED,
    fixtures,
    results,
    checkCounts,
    standings,
    standingsCounts,
    ranking,
    nonMembers,
    teams,
    flags: flagInfo,
    // 不進 intl.json:main() 另外寫成 intl-flags.json(見上面的註解)
    flagImgs,
    unknownNames: [...unknownNames.values()].sort((a, b) => b.n - a.n).map(u => ({ name: u.name, n: u.n, comps: [...u.comps] })),
    dupes,
  };
}

/* 球隊頁的明細(web/data/intl-teams.json):評分走勢、最近幾場(每一場的評分變化)、接下來那幾場的歷來交手。
   全部來自 martj42 與同一條 Elo —— 零新請求。**交手紀錄只當資訊,不進模型**(畫面講)。 */
export function assembleIntlTeams({ mj, params, main, builtAt }) {
  const P = params.params;
  const keys = Object.keys(main.teams);
  const { trend, recent } = intlTeamHistory(mj, P, { keys, from: TREND_FROM, recentN: RECENT_N });
  const pairs = main.fixtures.filter(f => f.state !== 'CANCELLED' && f.home.key && f.away.key).map(f => [f.home.key, f.away.key]);
  const h2h = intlH2H(mj, pairs, { lastN: H2H_LAST });
  const teams = {};
  for (const k of keys) teams[k] = { trend: trend.get(k) ?? [], recent: recent.get(k) ?? [] };
  return {
    builtAt, ratingsAsOf: main.model.ratingsAsOf, trendFrom: TREND_FROM, recentN: RECENT_N, h2hLast: H2H_LAST,
    teams,
    // 沒交手過的那一組也留著(值是 null):畫面才分得出「沒交手過」與「沒算到」
    h2h: Object.fromEntries([...h2h].sort(([a], [b]) => (a < b ? -1 : 1))),
  };
}
export function loadRaws(dir) {   // 2026-10-05 匯出:npm run intl:lag 用同一份讀法,不另外寫一份
  const out = {};
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir).filter(x => x.endsWith('.json'))) {
    try {
      const j = JSON.parse(readFileSync(join(dir, f), 'utf8'));
      const comp = FOTMOB_INTL.find(c => c.key === j.key);
      // 別的 id 的快取(對照表換過 id)不收 —— 那不是這個賽事的資料
      if (comp && j.id === comp.id && Array.isArray(j.matches)) out[j.key] = j;
    } catch { /* 壞檔當沒有,抓取器下一輪會重寫 */ }
  }
  return out;
}

async function main() {
  const mjPath = join(ROOT, 'data', 'raw', 'intl', 'results.csv');
  if (!existsSync(mjPath)) { console.log('  國家隊:沒有 data/raw/intl/results.csv(先跑 npm run intl:results),本次不產出 intl.json'); return; }
  const mj = parseIntlResults(readFileSync(mjPath, 'utf8'));
  const soPath = join(ROOT, 'data', 'raw', 'intl', 'shootouts.csv');
  const shootouts = existsSync(soPath) ? parseShootouts(readFileSync(soPath, 'utf8')) : new Map();
  const metaPath = join(ROOT, 'data', 'raw', 'intl', 'meta.json');
  const mjMeta = existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, 'utf8')) : null;
  const params = JSON.parse(readFileSync(join(ROOT, 'data', 'intl-elo-params.json'), 'utf8'));
  const flagsPath = join(ROOT, 'data', 'manual', 'intl-flags.json');
  const flags = existsSync(flagsPath) ? JSON.parse(readFileSync(flagsPath, 'utf8')) : null;
  const out = assembleIntl({ mj, shootouts, mjMeta, params, table: loadIntlTeamTable(ROOT),
    raws: loadRaws(join(ROOT, 'data', 'raw', 'fotmob-intl')), builtAt: new Date().toISOString(), flags });
  /* FotMob 401(2026-12-05):賽程與這一窗的賽果只有 FotMob 一個來源,畫面講明停在哪一天(各賽事快取裡最新的那一份) */
  out.sourceAlerts = fotmobAlerts(null, '國家隊的賽程與最近的賽果', out.comps.map(c => c.retrievedAt).filter(Boolean).sort().at(-1) ?? null, NO_SUBSTITUTE);

  const h = out.model.holdout;
  console.log(`▶ 國家隊:martj42 ${mj.length} 場(到 ${out.model.ratingsAsOf})・驗收 ${h?.n} 場 改善 ${h?.gain} ± ${h?.se}(${h?.z} SE)→ ${out.model.passed ? '通過,給勝率' : '沒通過,整批不給勝率'}`);
  for (const c of out.comps) {
    console.log(`  ${c.status === 'ok' ? '✓' : c.status === 'excluded' ? '✗' : '·'} ${c.zh}:${c.status === 'missing' ? c.why
      : `季 ${c.season}・${c.counts.total} 場・證明 對上 ${c.proof.matched}${c.proof.proofSeason ? `(含上一季 ${c.proof.proofSeason.season})` : ''}${c.why ? ` —— ${c.why}` : ''}`}`);
  }
  const withProb = out.fixtures.filter(f => f.prob).length;
  const lg = out.model.lag;
  if (lg?.affected) console.log(`  評分實際落後 ${lg.days} 天(截止 ${out.model.ratingsAsOf})的代價:受影響的 ${lg.affected.n} 場每場 RPS +${lg.affected.cost} ± ${lg.affected.se}(${lg.affected.z} SE)`
    + `・全部 ${lg.all.n} 場 +${lg.all.cost} → ${lg.passes ? '大過兩倍標準誤 → 未賽場次的勝率加上 martj42 還沒收錄的 FotMob 賽果(暫定,排名不含)' : '沒有大過兩倍標準誤,不拿未核對的賽果做暫定更新'}`);
  const pv = out.model.provisional;
  if (pv) console.log(`  暫定更新:${pv.active ? `啟用 —— ${pv.n} 場(${pv.from} ~ ${pv.to})・${pv.teams} 隊・推論中立場 ${pv.neutralGuessed} 場・判決比分略過 ${pv.skipped.awarded} 場` : pv.gateOk ? '門檻過了,但沒有 martj42 還沒收錄的賽果可加' : '門檻沒過,不啟用'}`);
  else if (lg) console.log(`  評分實際落後 ${lg.days} 天(截止 ${out.model.ratingsAsOf}):沒有受影響的場次可量`);
  const vn = out.model.venue;
  if (vn?.holdout) {
    const used = out.fixtures.filter(f => f.venue);
    const byBasis = {};
    for (const f of used) byBasis[f.venue.basis] = (byBasis[f.venue.basis] ?? 0) + 1;
    console.log(`  中立場推論:驗收 ${vn.holdout.n} 場 對一律主場 +${vn.holdout.gain} ± ${vn.holdout.se}(${vn.holdout.z} SE;拿賽後的中立場欄位當答案 +${vn.holdout.oracle.gain})`
      + ` → ${vn.passes ? `套用 ${used.length} 場(${JSON.stringify(byBasis)}・q ≥ 0.5 的 ${used.filter(f => f.venue.q >= 0.5).length} 場)` : '沒有大過兩倍標準誤,退回一律主場'}`);
  } else console.log('  中立場推論:參數檔沒有 venue(npm run tune:intl),一律當主場');
  const sg = out.standings.flatMap(s => s.groups);
  if (sg.length) console.log(`  分組積分榜 ${out.standings.length} 個賽事 ${sg.length} 組:${JSON.stringify(out.standingsCounts)}`
    + (sg.some(g => g.live.length) ? `・上游算進了進行中的比賽 ${[...new Set(sg.flatMap(g => g.live))].length} 場` : ''));
  const bad = sg.filter(g => g.status === 'mismatch');
  if (bad.length) console.log(`  ⚠ 積分對不上(場數一樣):${bad.map(g => g.name).join('、')}`);
  console.log(`  未賽 ${out.fixtures.length} 場(給勝率 ${withProb})・已完賽 ${out.results.length} 場(核對 ${JSON.stringify(out.checkCounts)})・排名 ${out.ranking.length} 隊`
    + `(另有非會員 ${out.nonMembers.length} 隊不列:跟會員交手為主 ${out.nonMembers.filter(x => x.linked).length}、大多只跟彼此踢 ${out.nonMembers.filter(x => !x.linked).length})`);
  const fl = out.flags;
  if (fl) console.log(`  國旗 ${fl.count}/${Object.keys(out.teams).length} 隊・沒有的:沒有國碼 ${fl.noCode.length}、國旗集的圖還沒抓 ${fl.notFetched.length}`
    + `、跟別的碼同一面旗(屬地用宗主國的旗)${fl.sameAs.length}${fl.sameAs.length ? `(${fl.sameAs.map(x => `${x.key}=${x.as}`).join('、')})` : ''}`
    + (fl.notFetched.length ? ` ← 跑 npm run intl:flags 補:${fl.notFetched.map(x => x.key).join('、')}` : ''));
  else console.log('  國旗:沒有 data/manual/intl-flags.json(npm run intl:flags),這一次不掛國旗');
  if (out.unknownNames.length) console.log(`  ⚠ 隊名對不上身分 ${out.unknownNames.length} 個:${out.unknownNames.slice(0, 12).map(u => `${u.name}×${u.n}`).join('、')}`);
  if (out.dupes.length) console.log(`  ⚠ 同一場出現在兩個賽事:${out.dupes.join('、')}(留第一個)`);

  await mkdir(dirname(OUT), { recursive: true });
  const { flagImgs, ...main } = out;
  const tmp = `${OUT}.tmp`;
  await writeFile(tmp, JSON.stringify(main) + '\n');
  await rename(tmp, OUT);
  console.log(`✔ web/data/intl.json(${(JSON.stringify(main).length / 1024).toFixed(0)} KB)`);
  /* 國旗的圖:只有國家隊頁(與它的球隊頁)載。沒有國旗檔也寫一份空的 —— 404 會讓前端走「讀取失敗」那條路 */
  // 國旗跟隊徽一樣落成獨立圖檔,產物只留路徑(理由在 lib/image-files.mjs)
  const flagsOut = externalizeImages({ builtAt: out.builtAt, size: out.flags?.size ?? null, flags: flagImgs ?? {} }, { webDir: join(ROOT, 'web') });
  const tmp3 = `${OUT_FLAGS}.tmp`;
  await writeFile(tmp3, JSON.stringify(flagsOut) + '\n');
  await rename(tmp3, OUT_FLAGS);
  console.log(`✔ web/data/intl-flags.json(${(JSON.stringify(flagsOut).length / 1024).toFixed(0)} KB;${Object.keys(flagsOut.flags).length} 面)`);

  const teams = assembleIntlTeams({ mj, params, main, builtAt: out.builtAt });
  const tmp2 = `${OUT_TEAMS}.tmp`;
  await writeFile(tmp2, JSON.stringify(teams) + '\n');
  await rename(tmp2, OUT_TEAMS);
  const withH2h = Object.values(teams.h2h).filter(Boolean).length;
  console.log(`✔ web/data/intl-teams.json(${(JSON.stringify(teams).length / 1024).toFixed(0)} KB;${Object.keys(teams.teams).length} 隊・交手 ${withH2h}/${Object.keys(teams.h2h).length} 組有紀錄)`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch(e => { console.error(`✗ 國家隊建置失敗:${e.stack ?? e.message}`); process.exitCode = 1; });
}
