#!/usr/bin/env node
// 走查回測(walk-forward):只用「比賽日之前」的資料建模,再預測該輪比賽。
// 用來驗證預測引擎沒有偷看未來,而且真的比亂猜好。
import { fotmobOutage } from './lib/fotmob-gate.mjs';   // FotMob 被拒中時,只靠它的那幾條改成只回報
import { FEED_PATHS } from './lib/live-branch.mjs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { writeFileSync, mkdirSync, readFileSync, existsSync, readdirSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { uclPhotos as uclPhotosFn } from './lib/ucl.mjs';
import { bridgeUclTeamIds } from './lib/ucl-ids.mjs';
import { createHash } from 'node:crypto';
import { loadTeams } from './lib/teams.mjs';
import { attachFixtureGrids } from './lib/fixture-grids.mjs';
import { analysisIndexOf, matchPackOf, readPackSources } from './lib/match-pack.mjs';
// 導覽五區的 navState(2026-09-30):core.js 要先有假的 document 才載得進來,所以在下面那一節載入後才指派
let NAV_CORE = null;
import { isCupTbd } from './lib/adapters/fotmob-cups.mjs';
import { matchPerson as loanMatchPerson, yearShifted as loanYearShifted } from './verify-loans.mjs';
import { normName, matchOne as nameMatchOne } from './lib/names.mjs';
import { loadMatches } from './lib/adapters/index.mjs';
import { COMPETITION, CURRENT_SEASON } from './lib/sources.mjs';
import { fitPoisson, applyPromotedPrior, predict } from './lib/poisson.mjs';
import { buildElo, eloProbs } from './lib/elo.mjs';
import { uclSeasonMatches } from './lib/ucl-elo.mjs';
import { round } from './lib/util.mjs';
import { simulateSeason } from './lib/simulate.mjs';
import { simZoneIssues } from './lib/sim-zones.mjs';
import { h2hIssues } from './lib/h2h-check.mjs';
import { formIssues } from './lib/form-check.mjs';
import { inPlay, remainingFraction } from './lib/inplay.mjs';
import { loadInplayCurve, validCurve, reconcile as reconcileEvents, happened, goalTimingCurve, pairedScores, outcome0, anchorLambdas, splitLambdas, kickStep } from './lib/inplay-tuning.mjs';
import { appendSamples, historyForSite } from './lib/prob-history.mjs';
import { fotmobMinute } from './lib/live-minute.mjs';
import { inplayCalibration } from './lib/inplay-calibration.mjs';
import {
  preMatchBundle, postMatchBundle, templateFor, verify, generateReport, ReportCache,
} from './lib/report/index.mjs';
import { attachCodes } from './lib/adapters/pulselive.mjs';
import { oddsIndex, devig, parseOddsCsv, FD_NAMES, pickMarket } from './lib/odds.mjs';
import { pickPair, oklch, contrast, deltaE, THRESHOLDS, intoBand } from './lib/colour.mjs';
import {
  buildFormIndex, formDelta, goalForm, h2hDelta, recentForm, formSummary, adjustLambdas, TUNED,
} from './lib/form.mjs';
import { teamAvailability, cardWatch } from './lib/availability.mjs';
import { finalCacheIssues, fixtureScoreOf, goalsOf, minuteOf, shouldRefreshFinal } from './fetch-official.mjs';
import { loadGoals, reconcile } from './lib/adapters/fpl-goals.mjs';
import { GOAL_SEASONS, LAST_SEASON } from './lib/sources.mjs';
import { teamGoals, goalRowsFromMatchStats, verifiedCodeMap } from './lib/goals.mjs';
import { officialTeamFix, applyTeamFix } from './lib/official-team-fix.mjs';
import { matchOne as namesMatchOne } from './lib/names.mjs';
import { extractAppearances } from './fetch-fpl-appearances.mjs';
import { playedPrematch, prematchKey } from './lib/played-prematch.mjs';
import { buildPlayerLogs } from './lib/matchstats.mjs';
// 走查回測的實作抽到 lib,英超與西甲跑同一份 —— 複製一份會讓兩個聯賽的數字慢慢不能比
import { walkForward, rps, outcome, logLoss, pairedDiff } from './lib/backtest.mjs';
import { shirtsFromOfficial, shirtsFromManual, backfillSquadNumbers } from './lib/squadnumbers.mjs';
import { numberProfile, traditionVsData, formationUsage, formationFromLineups } from './lib/knowledge.mjs';
import { normaliseFotmobCupMatch, buildCupTeamIndex, KNOWN_REASONS, stageOf, fotmobSeason, crossCheckWithSportmonks, parseCupDetail, withCupDetails } from './lib/adapters/fotmob-cups.mjs';
import { groupByStage, winnerOf, runsByTeam, championOf } from './lib/cups.mjs';
import { teamRecord } from './lib/table.mjs';
import { loadExpertOpinions, validateExpertOpinions } from './lib/experts.mjs';
import { normaliseMatchDetail } from './lib/adapters/api-football.mjs';
import { nameTokens as uclNameTokens } from './lib/adapters/fotmob-ucl.mjs';
import { checkScores, toFeedItems, forLeague, KNOWN_STATUS } from './lib/adapters/curated-news.mjs';
import { readDelivery, mergeDelivery, pruneArchive, coverageOf, overlay, emptyArchive } from './lib/curated-archive.mjs';
import { tierKey, lookupTier } from './lib/adapters/england-tiers.mjs';
import { mergeCupSeasons } from './lib/cup-seasons.mjs';
import { readMatchReports } from './lib/match-archive.mjs';
import { isImageRef, IMG_DIR } from './lib/image-files.mjs';
import { PRELOAD_SCRIPT, PRELOAD_START, PRELOAD_END, preloadScriptFor } from './stamp-assets.mjs';
import { readOfficialMatches } from './lib/official-files.mjs';
import { overviewFrom } from './lib/overview.mjs';
import { overviewSharedFrom, overviewSharedCounts, RECENT_DAYS } from './lib/overview-shared.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TEST_SEASON = '2025-26';
const TRAIN_FROM = ['2023-24', '2024-25'];

/* 即時勝率的時間曲線(2026-09-25)。守的是**寫法與一致性**,不守「一定要通過」——
   通過與否是資料說了算(把目標達成寫成紅線那條坑);這裡只要求:
   ① 沒有曲線時行為跟改之前一個字元都不差(恆等元);② 有曲線時補時不再歸零;
   ③ build 用不用曲線只由同一支 loadInplayCurve 決定,產物講的等於實際的;
   ④ 每一個算即時勝率的呼叫點都有傳曲線(少一個,那一頁就還是舊算法 —— 「四個地方同時有它」那條坑)。 */
/* 開球那一步(2026-09-25):賽前頁是 Poisson 與 Elo 的平均、即時勝率只用 Poisson —— 兩者之間本來就有一步。
   量過兩種把平均帶進場中的做法都沒有更準,所以模型不改;要守的是「量的方法對、畫面把那一步講成換算法」。
   同一輪還修了 FotMob 的分鐘字串:中場 `HT` 原本被讀成第 0 分(整個中場印「第 0 分鐘」)。 */
async function checkInplayKickoff() {
  const results = [];
  const ok = (name, pass, detail = '') => results.push([name, !!pass, detail]);
  const strip = src => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  // ① FotMob 分鐘字串:樣本都是倉庫 git 歷史裡比賽夜回寫的快照(Marseille–PSG、Valencia–Real Sociedad 那幾場)
  const Z = '‎', Q = '’';
  const ko = '2026-09-20T19:00:00Z', at = min => new Date(Date.parse(ko) + min * 60000).toISOString();
  const fm = (lt, el) => fotmobMinute(lt, { kickoff: ko, fetchedAt: at(el) });
  ok('分鐘字串:中場 `HT` = 第 45 分 + 中場旗標(原本被讀成第 0 分)', fm('HT', 55).minute === 45 && fm('HT', 55).period === 'HT');
  ok('分鐘字串:上半場補時(開球後 48.4 分鐘看到 49’)= 第 45 分', fm(`49${Z}${Q}${Z}`, 48.4).minute === 45 && fm(`49${Z}${Q}${Z}`, 48.4).period == null);
  ok('分鐘字串:中場之後的 47’(開球後 66.3 分鐘)= 下半場第 47 分', fm(`47${Z}${Q}${Z}`, 66.3).minute === 47);
  ok('分鐘字串:61’ 以上不搬回 45(抓取時間歪了也不會)、一般分鐘照讀、完賽 = 90、沒有字串 = 0',
    fm(`61${Z}${Q}${Z}`, 50).minute === 61 && fm(`23${Z}${Q}${Z}`, 23).minute === 23
    && fotmobMinute(`96${Z}${Q}${Z}`, { finished: true }).minute === 90 && fotmobMinute(null).minute === 0);
  ok('分鐘字串:沒有開球時間或抓取時間就不猜(照讀數字)', fotmobMinute(`47${Z}${Q}${Z}`, {}).minute === 47);
  const builds = ['build-laliga.mjs', 'build-championship.mjs'].map(f => [f, strip(readFileSync(join(ROOT, 'scripts', f), 'utf8'))]);
  ok('西甲、英冠的即時快照都走共用的 fotmobMinute(不各自寫一份),而且把中場旗標帶進產物',
    builds.every(([, src]) => /fotmobMinute\(m\.liveTime/.test(src) && !/const minuteOf\b/.test(src) && /period: mm\.period/.test(src)),
    builds.filter(([, src]) => !/fotmobMinute\(m\.liveTime/.test(src) || /const minuteOf\b/.test(src) || !/period: mm\.period/.test(src)).map(([f]) => f).join('、'));

  // ② 顯示:中場講中場,每一個畫分鐘的地方都走 minuteText(core.js 載入時會掛鍵盤事件,跟其他節一樣先給一個假的 document)
  globalThis.document ??= { addEventListener() {} };
  const V = await import('../web/assets/js/core.js');
  NAV_CORE = V;
  const htMin = V.liveMinute({ period: 'HT', minute: 45 }, new Date().toISOString());
  ok('liveMinute:資料源說中場就是中場(不從 45 往上推)', htMin.ht === true && V.minuteText(htMin) === '中場休息');
  ok('minuteText:一般分鐘照舊是「第 X 分鐘」', V.minuteText(V.liveMinute({ minute: 30 }, null)) === '第 30 分鐘');
  /* C.pct 沒有值印「—」(2026-11-01:英超賽前快照沒有大 2.5 球,賽程表整排印 NaN%) */
  ok('C.pct:沒有值(undefined / null / NaN)印「—」,有值照舊', V.pct(undefined) === '—' && V.pct(null) === '—' && V.pct(NaN) === '—'
    && V.pct(0.4173, 0) === '42%' && V.pct(0) === '0.0%', [V.pct(undefined), V.pct(0)].join(' / '));
  const pages = ['page-analysis.js', 'live-board.js', 'page-overview.js'].map(f => [f, strip(readFileSync(join(ROOT, 'web', 'assets', 'js', f), 'utf8'))]);
  const selfBuilt = pages.filter(([, src]) => /第 \$\{[^}]*disp\} 分鐘/.test(src) || /第 \$\{u\.live\.minute\} 分鐘/.test(src)).map(([f]) => f);
  ok('畫分鐘的三頁都走 C.minuteText,沒有人自己拼「第 X 分鐘」(中場會變成「第 中場 分鐘」)',
    !selfBuilt.length && pages.every(([, src]) => /C\.minuteText\(/.test(src)), selfBuilt.join('、'));

  // ③ 開球那一步的量測工具
  let maxDiff = 0;
  for (const lh of [0.3, 0.9, 1.4, 2.2, 3.5]) for (const la of [0.2, 0.8, 1.3, 2.0]) {
    const r = outcome0(lh, la), p = inPlay({ lambdaHome: lh, lambdaAway: la, minute: 0 });
    maxDiff = Math.max(maxDiff, Math.abs(r[0] - p.home), Math.abs(r[1] - p.draw), Math.abs(r[2] - p.away));
  }
  ok('outcome0 = inPlay 在第 0 分的機率(只差捨入)', maxDiff < 6e-5, `最大差 ${maxDiff.toExponential(1)}`);
  const pre = { home: 0.52, draw: 0.27, away: 0.21 };
  const a = anchorLambdas(1.5, 1.2, pre), ra = outcome0(a.lh, a.la);
  ok('完全對齊:解出來的 λ\' 在第 0 分重現賽前的主勝與客勝', a.err < 1e-8 && Math.abs(ra[0] - pre.home) < 1e-8 && Math.abs(ra[2] - pre.away) < 1e-8);
  const sp = splitLambdas(1.5, 1.2, pre), rs = outcome0(sp.lh, sp.la);
  ok('只拿強弱:總進球不動、「主勝 − 客勝」等於賽前', Math.abs(sp.lh + sp.la - 2.7) < 1e-9 && Math.abs(rs[0] - rs[2] - (pre.home - pre.away)) < 1e-6);
  ok('kickStep = 賽前 vs 第 0 分,三個裡差最多的那一個', Math.abs(kickStep(1.5, 1.2, pre) - Math.max(...outcome0(1.5, 1.2).map((v, i) => Math.abs(v - [pre.home, pre.draw, pre.away][i])))) < 1e-12);

  // ④ 調參檔的 kickoff:只量、不上線、第二種的驗收只在調參季過了門檻才跑
  const tp = join(ROOT, 'data', 'inplay-tuning.json');
  if (existsSync(tp)) {
    const K = JSON.parse(readFileSync(tp, 'utf8')).kickoff;
    ok('調參檔有開球那一步的量測(兩季的步幅、兩種做法)', !!(K?.step?.tuning?.matches && K?.anchor?.tuning && K?.split?.tuning));
    if (K) {
      ok('開球那一步:只量不上線(adopted 一律 false,要上線得有人改程式)', K.adopted === false);
      const gate = K.split.tuning && K.split.tuning.diff < 0 && K.split.tuning.z != null && K.split.tuning.z <= -2;
      ok('只拿強弱那一種:調參季沒過 2 SE 就不跑驗收(事先定的規則)',
        gate ? K.split.validation != null : (K.split.validation == null && K.split.validationSkipped === 'tuning-not-significant'),
        `調參 z ${K.split.tuning?.z}・驗收 ${K.split.validation ? '有' : '沒跑'}`);
      const av = K.anchor.validation;
      ok('完全對齊的 passes 跟它自己的數字一致', K.anchor.passes === (!!av && av.matches >= 150 && av.diff < 0 && av.z != null && av.z <= -2));
      ok('完全對齊:解方程的誤差是 0(λ\' 真的重現了賽前機率)', K.anchor.maxSolveError != null && K.anchor.maxSolveError < 1e-6, `${K.anchor.maxSolveError}`);
    }
  }

  // ⑤ 勝率曲線的 kick:就是即時模型在第 0 分會說的話;第 0 分那個點(賽前平均)一個字都不動
  const store = { season: '2026-27', matches: {
    'A|B': { pts: [[0, 0.55, 0.25, 0.2, 0, 0], [2, 0.5, 0.27, 0.23, 0, 0], [30, 0.6, 0.25, 0.15, 1, 0]], pre: { xgHome: 1.6, xgAway: 1.1 }, done: false },
    'C|D': { pts: [[0, 0.4, 0.3, 0.3, 0, 0], [2, 0.4, 0.3, 0.3, 0, 0], [30, 0.4, 0.3, 0.3, 0, 0]], done: false },
    'E|F': { pts: [[6, 0.4, 0.3, 0.3, 0, 0], [8, 0.4, 0.3, 0.3, 0, 0], [30, 0.4, 0.3, 0.3, 0, 0]], pre: { xgHome: 1.2, xgAway: 1.2 }, done: false },
  } };
  const site = historyForSite(store);
  const k0 = inPlay({ lambdaHome: 1.6, lambdaAway: 1.1, minute: 0 });
  ok('勝率曲線的 kick = 用凍結的賽前 λ 跑 inPlay 的第 0 分', JSON.stringify(site.matches['A|B'].kick) === JSON.stringify([k0.home, k0.draw, k0.away]));
  ok('勝率曲線:第 0 分那個點(賽前平均)原樣留著,沒有賽前 λ 或沒有第 0 分的不給 kick',
    JSON.stringify(site.matches['A|B'].pts[0]) === JSON.stringify([0, 0.55, 0.25, 0.2, 0, 0]) && !('kick' in site.matches['C|D']) && !('kick' in site.matches['E|F']));

  // ⑥ 畫面:有 kick 時線從 kick 起畫、賽前是圓點加一段直的點線、說明講換算法與這一場的步幅
  const pts = store.matches['A|B'].pts, kick = site.matches['A|B'].kick;
  /* probCurve 的說明裡有連到模型頁的連結,link() 會讀網址列 —— 暫時給一個,用完拿掉(跟聯賽那一節同一招) */
  const hadLoc = 'location' in globalThis;
  if (!hadLoc) globalThis.location = { search: '', hash: '' };
  let withK, noK, notAnchored;
  try {
    withK = V.probCurve(pts, { home: 'ARS', away: 'CHE', kick });
    noK = V.probCurve(pts, { home: 'ARS', away: 'CHE' });
    notAnchored = V.probCurve(store.matches['E|F'].pts, { home: 'ARS', away: 'CHE' });
  } finally { if (!hadLoc) delete globalThis.location; }
  const yOf = p => (12 + (190 - 12 - 22) * (1 - p)).toFixed(1);
  const stepPP = (100 * Math.max(...[1, 2, 3].map(i => Math.abs(pts[0][i] - kick[i - 1])))).toFixed(1);
  ok('勝率曲線:有 kick 時主勝那條線從 kick 起畫(不是從賽前平均)', withK.includes(`M34.0,${yOf(kick[0])}`) && !withK.includes(`M34.0,${yOf(pts[0][1])}`));
  ok('勝率曲線:賽前三個機率畫成圓點、各一段直的點線,說明寫出這一場的步幅', (withK.match(/<circle /g) ?? []).length === 3 && withK.includes('換算法') && withK.includes(`約 ${stepPP} 個百分點`));
  ok('勝率曲線:沒有 kick 仍講換算法(不畫圓點);第一點不是第 0 分就不講', !/<circle /.test(noK) && noK.includes('換算法') && !notAnchored.includes('第 0 分'));
  const pa = strip(readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-analysis.js'), 'utf8'));
  ok('單場頁把 kick 傳進勝率曲線', /C\.probCurve\(rec\.pts, \{[^}]*kick: rec\.kick/.test(pa));
  /* 單場頁頁首(2026-11-22):已賽只能畫賽前快照。原本畫 `p`(已賽 = 事後擬合)而旁邊寫「沒有事後修改」。
     守三件事:頁首的機率條讀 headP、headP 在已賽時先取 prediction、「沒有事後修改」那句只在 headIsPre 時出現。 */
  const head = pa.slice(pa.indexOf('id="headScore"'), pa.indexOf('id="headScore"') + 2500);
  ok('單場頁頁首:已賽畫賽前快照(不是事後擬合),「沒有事後修改」只跟快照一起出現',
    /const headP = f\.played \? \(pre \?\? p\) : p;/.test(pa) && /C\.probBar\(headP\)/.test(head) && !/C\.probBar\(p\)/.test(head)
      && /headIsPre \? '以上是開賽前凍結的機率,沒有事後修改'/.test(head) && (pa.match(/沒有事後修改/g) ?? []).length === 1);

  // ⑦ 模型頁:那一節的數字全部從 kickoff 讀,結論也跟著資料(不寫死「沒有更準」)
  const pm = strip(readFileSync(join(ROOT, 'web', 'assets', 'js', 'model-view.js'), 'utf8'));
  const kn = pm.slice(pm.indexOf('function kickoffNote('), pm.indexOf('function inplayCalibSection('));
  ok('模型頁的開球那一節讀 kickoff、結論看 passed(),不寫死數字', kn.length > 100 && /T\.kickoff/.test(kn) && /passed\(A\.validation\)/.test(kn)
    && !/\d+\.\d+ 個(百分點|標準誤)/.test(kn) && /\$\{kickoffNote\(T\)\}/.test(pm));

  for (const [name, pass, detail] of results) console.log(`  ${pass ? '✔' : '✗'} ${name}${!pass && detail ? `(${detail})` : detail && pass ? `(${detail})` : ''}`);
  return results.filter(r => !r[1]).length;
}

async function checkInplayCurve() {
  const results = [];
  const ok = (name, pass, detail = '') => results.push([name, !!pass, detail]);
  const S = Array.from({ length: 91 }, (_, c) => c === 0 ? 1 : Math.max(0.05, 1 - c / 95));   // 捏的合格曲線:S[90] > 0
  const L = { lambdaHome: 1.8, lambdaAway: 1.1 };

  // ① 恆等元:不傳曲線 = 原本的線性,逐鍵比對(timing 之外)
  let same = 0, total = 0;
  for (const minute of [0, 1, 30, 45, 77, 89, 90, 95]) for (const [hs, as] of [[0, 0], [1, 0], [0, 2]]) for (const finished of [false, true]) {
    total++;
    const a = inPlay({ ...L, hs, as, minute, finished });
    const lin = Math.max(0, Math.min(1, (90 - minute) / 90));
    const f = finished ? 0 : minute <= 0 ? 1 : lin;
    if (a.timing === 'linear' && a.remaining === Math.round(f * 1000) / 1000) same++;
  }
  ok('不傳曲線 = 原本的線性(剩餘份額逐格相同、timing 標 linear)', same === total, `${same} / ${total}`);
  ok('不傳曲線時,補時中領先一球仍被算成必勝(舊行為原樣保留)', inPlay({ ...L, hs: 1, minute: 90 }).home === 1);

  // ② 有曲線:補時不歸零、開賽 = 1、完賽 = 0、內插、90 之後停在 S[90]
  const ip90 = inPlay({ ...L, hs: 1, minute: 90, curve: S });
  ok('有曲線:時鐘到 90 分(補時中)領先一球不再是必勝', ip90.home < 1 && ip90.draw > 0 && ip90.timing === 'curve', `主 ${ip90.home}・和 ${ip90.draw}`);
  ok('有曲線:開賽剩 1、完賽剩 0、90 分之後停在 S[90]',
    remainingFraction(0, false, S) === 1 && remainingFraction(60, true, S) === 0
    && remainingFraction(97, false, S) === S[90] && remainingFraction(90, false, S) === S[90]);
  ok('有曲線:分鐘帶小數時兩格之間線性內插', Math.abs(remainingFraction(30.5, false, S) - (S[30] + S[31]) / 2) < 1e-12);

  // validCurve:長度、單調、S[0] = 1、S[90] > 0
  const bad = [S.slice(0, 90), [0.9, ...S.slice(1)], S.map((x, i) => i === 50 ? S[49] + 0.01 : x), S.map((x, i) => i === 90 ? 0 : x)];
  ok('validCurve 擋下四種壞曲線(長度 / S[0] / 不單調 / 補時是 0),放行合格的', validCurve(S) && bad.every(b => !validCurve(b)));

  // loadInplayCurve:只有「通過 + 形狀合格」才回傳
  const fakeFs = obj => ({
    existsSync: () => obj !== undefined, join: (...xs) => xs.join('/'),
    readFileSync: () => JSON.stringify(obj),
  });
  ok('loadInplayCurve:檔案不在 / 沒通過 / 曲線壞掉 → null;通過 → 曲線',
    loadInplayCurve('/x', fakeFs(undefined)) === null
    && loadInplayCurve('/x', fakeFs({ curve: { S }, validation: { passes: false } })) === null
    && loadInplayCurve('/x', fakeFs({ curve: { S: bad[2] }, validation: { passes: true } })) === null
    && loadInplayCurve('/x', fakeFs({ curve: { S }, validation: { passes: true } }))?.length === 91);

  // 事件的時間語意:45+2 在下半場開球前、90+3 在所有檢查點之後
  ok('事件時間:37′ 在 c = 37 已發生;45+2′ 在 c = 45 還沒、c = 46 已發生;90+3′ 在 c = 90 還沒',
    happened({ minute: 37, extra: null }, 37) && !happened({ minute: 37, extra: null }, 36)
    && !happened({ minute: 45, extra: 2 }, 45) && happened({ minute: 45, extra: 2 }, 46)
    && !happened({ minute: 90, extra: 3 }, 90));
  // 逐場核對:烏龍球翻成得分方才對得上比分;對不上就整場不收
  const og = [{ minute: 10, extra: null, side: 'h', own: false }, { minute: 50, extra: null, side: 'h', own: true }];
  ok('reconcile:烏龍球翻成得分方(1-1)才對得上;加不回比分的整場不收',
    reconcileEvents(og, 1, 1)?.filter(g => g.side === 'a').length === 1 && reconcileEvents(og, 3, 0) === null);
  const cur = goalTimingCurve([{ goals: [{ minute: 20, extra: null }, { minute: 45, extra: 2 }, { minute: 90, extra: 4 }, { minute: 70, extra: null }] }]);
  ok('goalTimingCurve:S(0) = 1、S(45) 含上半場補時、S(90) = 下半場補時的份額',
    cur.S[0] === 1 && cur.S[45] === 0.75 && cur.S[46] === 0.5 && cur.S[90] === 0.25 && cur.secondHalfStoppage === 1);
  const pd = pairedScores([0.2, 0.2, 0.2], [0.1, 0.1, 0.1]);
  ok('pairedScores:差 = b − a、SE 用場算', Math.abs(pd.diff + 0.1) < 1e-12 && pd.matches === 3 && pd.se < 1e-12);

  // ③ 調參結果本身要自洽:通過的定義跟 tune-inplay 寫的一樣
  const tp = join(ROOT, 'data', 'inplay-tuning.json');
  const T = existsSync(tp) ? JSON.parse(readFileSync(tp, 'utf8')) : null;
  if (T) {
    const V = T.validation ?? {};
    const expect = V.matches >= V.minMatches && V.diff < 0 && V.z != null && V.z <= -2 && validCurve(T.curve?.S);
    ok('inplay-tuning:passes 跟定義一致(驗收場數夠、差為負而且超過 2 個 SE、曲線合格)', V.passes === expect,
      `passes ${V.passes}・${V.matches} 場・z ${V.z}`);
    ok('inplay-tuning:驗收季都在調參季之後(調參與驗收不同季)', (T.validSeasons ?? []).length > 0 && T.validSeasons.every(s => s > T.tuneSeason));
    ok('inplay-tuning:局面乘數只量不上線(adopted 一律 false,要上線得有人改程式)', !T.gameState || T.gameState.adopted === false);
    const g = T.curve;
    ok('inplay-tuning:曲線的份額跟它自己的計數對得上', g && Math.abs(g.S[90] - g.secondHalfStoppageShare) < 1e-3
      && Math.abs(g.S[46] - (1 - g.firstHalfShare)) < 0.05, g ? `S[90] ${g.S[90]} / 補時 ${g.secondHalfStoppageShare}` : '');
  } else {
    console.log('  (沒有 data/inplay-tuning.json —— npm run tune:inplay 還沒跑過,build 維持線性)');
  }
  const inUse = loadInplayCurve(ROOT, { readFileSync, existsSync, join });
  const prodPath = join(ROOT, 'web', 'data', 'inplay-tuning.json');
  const prod = existsSync(prodPath) ? JSON.parse(readFileSync(prodPath, 'utf8')) : null;
  ok('產物講的等於實際的:web/data/inplay-tuning.json 的 inUse = build 讀到的曲線有沒有', prod && prod.inUse === !!inUse,
    prod ? `inUse ${prod.inUse}・實際 ${!!inUse}` : '產物不在');
  const gp = join(ROOT, 'web', 'data', 'game', 'pl.json');
  if (existsSync(gp)) {
    const game = JSON.parse(readFileSync(gp, 'utf8'));
    /* 這一條在**本機**常常紅、而 CI 不會:`data/inplay-tuning.json` 每次部署的回寫都重算(曲線第 4 位小數在漂),
       `web/data/game/pl.json` 卻是手動提交的產物。紅的時候把原因寫在訊息裡 —— 2026-10-06 為了確認它跟自己的改動無關,
       花了一輪 stash 掉再跑才看出來。通過的時候不印,免得每次都多一行。 */
    const sameCurve = JSON.stringify(game.inplayCurve ?? null) === JSON.stringify(inUse ?? null);
    ok('遊戲側寫帶的曲線 = 實時頁用的那一條(勝率條寫著「跟實時頁同一顆引擎」)', sameCurve,
      sameCurve ? '' : '產物比輸入舊:本機先 `node scripts/game/build-game.mjs`(不提交)再測;部署先 build 再測,CI 不會因此紅');
  }

  // ④ 每一個算即時勝率的呼叫點都有傳曲線(剝註解之後逐個呼叫取括號內的內容)
  const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const callArgs = (src, fn) => {
    const out = []; let at = -1;
    while ((at = src.indexOf(`${fn}(`, at + 1)) >= 0) {
      if (/function\s+$/.test(src.slice(Math.max(0, at - 9), at))) continue;   // 定義那一行不算
      let depth = 0, i = at + fn.length;
      for (; i < src.length; i++) { if (src[i] === '(') depth++; else if (src[i] === ')' && --depth === 0) break; }
      out.push(src.slice(at, i + 1));
    }
    return out;
  };
  const sites = [
    ['scripts/build.mjs', 'buildMatchReport'], ['scripts/live-server.mjs', 'buildMatchReport'],
    ['scripts/build-laliga.mjs', 'buildLiveProviderReport'], ['scripts/build-championship.mjs', 'buildLiveProviderReport'],
    ['scripts/fetch-laliga-live.mjs', 'buildLiveProviderReport'],
  ];
  const missing = [];
  let calls = 0;
  for (const [f, fn] of sites) for (const c of callArgs(strip(readFileSync(join(ROOT, f), 'utf8')), fn)) { calls++; if (!/inplayCurve:/.test(c)) missing.push(`${f}:${fn}`); }
  ok('每一個算即時勝率的呼叫點都傳了 inplayCurve(漏一個,那一頁的勝率還是補時歸零)', calls >= 6 && !missing.length,
    missing.length ? `漏了:${missing.join('、')}` : `${calls} 個呼叫點`);
  const libs = ['scripts/lib/matchreport.mjs', 'scripts/lib/postmatch-report.mjs'].map(f => strip(readFileSync(join(ROOT, f), 'utf8')));
  ok('兩支報告產生器都把曲線傳進 inPlay', libs.every(src => callArgs(src, 'inPlay').every(c => /curve:\s*inplayCurve/.test(c)) && callArgs(src, 'inPlay').length > 0));
  const gv = strip(readFileSync(join(ROOT, 'web', 'assets', 'js', 'game-view.js'), 'utf8'));
  ok('遊戲的勝率條把側寫的曲線傳進 inPlaySim', callArgs(gv, 'inPlaySim').length > 0 && callArgs(gv, 'inPlaySim').every(c => /curve:\s*profile\.inplayCurve/.test(c)));

  // 勝率曲線的累積檔記下每一場是哪一種時間算法;校準那一節照模型分開數
  const liveOut = (timing, finished) => ({ available: true, season: '2026-27', matches: [{ home: 'ARS', away: 'CHE', started: true, finished, hs: 1, as: 0,
    preMatch: { home: 0.5, draw: 0.25, away: 0.25 }, inplay: { minute: finished ? 90 : 50, home: 0.7, draw: 0.2, away: 0.1, ...(timing ? { timing } : {}) } }] });
  let store = appendSamples(null, liveOut('curve', false));
  store = appendSamples(store, { ...liveOut('linear', true), matches: [{ ...liveOut('linear', true).matches[0], inplay: { minute: 90, home: 1, draw: 0, away: 0, timing: 'linear' } }] });
  ok('勝率曲線:一場只記第一個點的 timing(之後的點換了版本也不改)', store.matches['ARS|CHE'].timing === 'curve');
  const oldRec = { season: '2026-27', matches: { 'A|B': { pts: [[0, 0.4, 0.3, 0.3, 0, 0], [30, 0.5, 0.3, 0.2, 1, 0], [90, 1, 0, 0, 1, 0]], done: true } } };
  ok('校準:沒有 timing 的舊紀錄一律當 linear,照模型分開數', inplayCalibration(oldRec).byTiming?.linear === 1);

  for (const [name, pass, detail] of results) console.log(`  ${pass ? '✔' : '✗'} ${name}${!pass && detail ? `(${detail})` : detail && pass ? `(${detail})` : ''}`);
  return results.filter(r => !r[1]).length;
}

function checkApiFootball(T) {
  const homeName = T.byCode.get('ARS')?.en ?? 'Arsenal';
  const awayName = T.byCode.get('CHE')?.en ?? 'Chelsea';
  const raw = {
    fixture: { id: 123, date: '2026-08-22T14:00:00Z', status: { short: 'FT' } },
    teams: { home: { name: homeName }, away: { name: awayName } },
    goals: { home: 2, away: 1 },
    lineups: [
      { team: { name: homeName }, formation: '4-3-3', coach: { name: 'Home Coach' },
        startXI: Array.from({ length: 11 }, (_, i) => ({ player: { id: 100 + i, name: `Home ${i + 1}`, number: i + 1, pos: i ? 'D' : 'G', grid: i ? `2:${i}` : '1:1' } })), substitutes: [] },
      { team: { name: awayName }, formation: '4-2-3-1', coach: { name: 'Away Coach' },
        startXI: Array.from({ length: 11 }, (_, i) => ({ player: { id: 200 + i, name: `Away ${i + 1}`, number: i + 1, pos: i ? 'M' : 'G', grid: i ? `2:${i}` : '1:1' } })), substitutes: [] },
    ],
    statistics: [{ team: { name: homeName }, statistics: [
      { type: 'Ball Possession', value: '61%' }, { type: 'Total Shots', value: 17 },
      { type: 'Passes %', value: '88%' }, { type: 'expected_goals', value: '2.14' },
    ] }, { team: { name: awayName }, statistics: [
      { type: 'Ball Possession', value: '39%' }, { type: 'Total Shots', value: 8 },
    ] }],
    players: [{ team: { name: homeName }, players: [{
      player: { id: 7, name: 'Test Player', photo: 'https://example.com/p.png' },
      statistics: [{
        games: { minutes: 90, number: 7, position: 'M', rating: '7.4', captain: false, substitute: false },
        shots: { total: 3, on: 2 }, goals: { total: 1, assists: 1 },
        passes: { total: 52, key: 3, accuracy: '86%' }, tackles: { total: 2, blocks: 1, interceptions: 2 },
        duels: { total: 9, won: 6 }, dribbles: { attempts: 4, success: 3 },
        fouls: { drawn: 2, committed: 1 }, cards: { yellow: 0, red: 0 },
      }],
    }] }],
    events: [{ time: { elapsed: 45, extra: 2 }, team: { name: homeName }, player: { id: 7, name: 'Test Player' }, type: 'Goal', detail: 'Normal Goal' }],
  };
  const d = normaliseMatchDetail(raw, { codeOf: T.codeOf, season: '2026-27' });
  const p = d?.players?.ARS?.[0];
  const cases = [
    ['完賽資料對到正確球隊', d?.key === 'ARS|CHE' && d.status === 'FT'],
    ['百分比與 xG 轉成數值', d?.teamStats?.ARS?.possession === 61 && d.teamStats.ARS.xG === 2.14],
    ['球員評分與完整攻守欄位保留', p?.rating === 7.4 && p.shots.on === 2 && p.passes.key === 3 && p.duels.won === 6 && p.tackles.interceptions === 2],
    ['事件含補時、球員與類型', d?.events?.[0]?.label === "45+2'" && d.events[0].playerId === 7 && d.events[0].type === 'Goal'],
    ['正式陣容、陣型與比分保留', d?.coverage?.lineups === true && d.lineups.ARS.formation === '4-3-3'
      && d.lineups.ARS.xi.length === 11 && d.score.home === 2 && d.score.away === 1],
    ['速度/距離/衝刺明確標成不可用', d?.coverage?.speed === false && d.coverage.distance === false && d.coverage.sprints === false
      && d.unavailable.join('|') === 'speed|distance|sprints'],
  ];
  let fail = 0;
  for (const [name, ok] of cases) { console.log(`  ${ok ? '✔' : '✗'} ${name}`); if (!ok) fail++; }
  return fail;
}

function summarise(name, rows) {
  const n = rows.length;
  const acc = rows.filter(r => r.hit).length / n;
  return {
    模型: name,
    場次: n,
    RPS: round(rows.reduce((a, r) => a + r.rps, 0) / n, 4),
    LogLoss: round(rows.reduce((a, r) => a + r.ll, 0) / n, 4),
    命中率: `${round(acc * 100, 1)}%`,
  };
}

/* AI 報告層的檢查分三塊:
   1. 模板產出的每一篇都要能通過數字驗證(模板自己也不准編數字)
   2. 驗證器擋得住編造的數字與 bundle 沒有的主題
   3. LLM 產出沒通過驗證時,確實會退回模板版而不是照登
*/
async function checkReports() {
  const rd = f => JSON.parse(readFileSync(join(ROOT, 'web', 'data', f), 'utf8'));
  let fixtures, teams, h2h, tactics, reports;
  try {
    [fixtures, teams, h2h, tactics] = ['fixtures.json', 'teams.json', 'h2h.json', 'tactics.json'].map(rd);
    // 報告本體是逐場檔(2026-09-26 起本季也是);讀回來的形狀跟以前整份內嵌時一樣
    reports = readMatchReports(join(ROOT, 'web', 'data'));
    if (!reports) throw new Error('沒有 reports.json');
  } catch {
    console.log('  ⚠ 找不到前端資料集,跳過(請先跑 npm run build)');
    return 0;
  }
  const byCode = new Map(teams.map(t => [t.code, t]));
  const tacBy = new Map(tactics.map(t => [t.code, t]));
  const bundles = [];
  for (const f of fixtures.filter(x => !x.played)) {
    bundles.push(preMatchBundle({
      fixture: f, home: byCode.get(f.home), away: byCode.get(f.away),
      h2h: h2h[[f.home, f.away].sort().join('|')] ?? null,
      tacticsHome: tacBy.get(f.home), tacticsAway: tacBy.get(f.away),
      asOf: '2026-01-01', seasonLabel: 'test',
    }));
  }
  for (const r of Object.values(reports.reports)) {
    bundles.push(postMatchBundle({
      report: r, home: byCode.get(r.home) ?? { en: r.home, zh: r.home },
      away: byCode.get(r.away) ?? { en: r.away, zh: r.away },
      asOf: '2026-01-01', seasonLabel: 'test',
    }));
  }
  const unverified = bundles.filter(b => !verify(templateFor(b).paragraphs.join('\n'), b.facts).ok);

  const facts = [{ id: 'p', label: '主勝', value: 0.45, text: '45%' }];
  const cases = [
    [`模板 ${bundles.length} 篇全部通過數字驗證`, unverified.length === 0,
      unverified.slice(0, 3).map(b => `${b.key}:${verify(templateFor(b).paragraphs.join('\n'), b.facts).reason}`).join(' / ')],
    ['擋得住編造的數字', !verify('主勝 45%,近 7 場不敗。', facts).ok, ''],
    ['擋得住 bundle 沒有的主題', !verify('主勝 45%,但傷兵滿營。', facts).ok, ''],
    ['4-4-2 不會被誤判成負數', verify('陣型是 4-4-2。', [{ id: 'a', label: 'x', value: 4, text: '4' }, { id: 'b', label: 'y', value: 2, text: '2' }]).ok, ''],
  ];

  // LLM 造假的完整流程:給一個會編數字的假模型,結果必須是模板版而不是它寫的
  const liar = async () => ({
    ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: '主隊近 17 場不敗,勝率高達 91%。' }] }),
    text: async () => '',
  });
  const out = await generateReport(bundles[0], { env: { ANTHROPIC_API_KEY: 'test-key' }, fetchImpl: liar });
  cases.push(['LLM 編數字時會退回模板版', out.source === 'template' && /未通過數字驗證/.test(out.note ?? ''), out.note ?? '']);

  const honest = async () => ({
    ok: true, status: 200,
    json: async () => ({ model: 'test', content: [{ type: 'text', text: templateFor(bundles[0]).paragraphs.join('\n\n') }] }),
    text: async () => '',
  });
  const ok2 = await generateReport(bundles[0], { env: { ANTHROPIC_API_KEY: 'test-key' }, fetchImpl: honest });
  cases.push(['LLM 只引用有據數字時會被採用', ok2.source === 'llm', ok2.note ?? '']);

  // 快取存在的意義就是省錢:同一份 bundle 只該打一次 API
  let calls = 0;
  const counted = async (...a) => { calls++; return honest(...a); };
  const cache = new ReportCache(ROOT);
  const env = { ANTHROPIC_API_KEY: 'test-key' };
  await generateReport(bundles[0], { cache, env, fetchImpl: counted });
  const second = await generateReport(bundles[0], { cache, env, fetchImpl: counted });
  cases.push(['同一份資料只打一次 LLM', calls === 1 && second.cached === true, `實際呼叫 ${calls} 次`]);

  // 資料變了就必須重寫,否則讀者會看到跟數字對不上的舊文章
  calls = 0;
  await generateReport(bundles[1], { cache, env, fetchImpl: counted });
  cases.push(['資料變了就重新產生', calls === 1, `實際呼叫 ${calls} 次`]);

  let fail = 0;
  for (const [name, pass, detail] of cases) {
    console.log(`  ${pass ? '✔' : '✗'} ${name}${pass || !detail ? '' : ` —— ${detail}`}`);
    if (!pass) fail++;
  }
  return fail;
}

function checkExpertOpinions() {
  const good = {
    version: 1, updatedAt: '2026-08-25', matches: {
      '2026-27|ARS|COV': [{
        id: 'verified-example', category: 'expert', expert: 'Test Expert', role: '評論員', publisher: 'Test Publisher',
        publishedAt: '2026-08-22T12:00:00Z', url: 'https://example.com/analysis', sourceType: 'article',
        summary: '這是一段經過人工核對、只用來測試資料驗證器的完整摘要內容。',
        topics: ['壓迫'], evidence: ['與實際 xG 對照'], reviewedAt: '2026-08-25T10:00:00Z', verified: true,
      }, {
        id: 'draft-example', category: 'legend', expert: 'Draft Expert', role: '名宿', publisher: 'Test Publisher',
        publishedAt: '2026-08-22T13:00:00Z', url: 'https://example.com/draft', sourceType: 'broadcast',
        summary: '這是一段欄位完整但尚未經人工核對的草稿,不可以送到前端顯示。', verified: false,
      }],
    },
  };
  const out = validateExpertOpinions(good, { validMatchKeys: new Set(['2026-27|ARS|COV']) });
  const throws = raw => { try { validateExpertOpinions(raw); return false; } catch { return true; } };
  const directQuote = structuredClone(good);
  directQuote.matches['2026-27|ARS|COV'][0].quote = '不應接受的直接引言';
  const missingSource = structuredClone(good);
  missingSource.matches['2026-27|ARS|COV'][0].url = '';
  const badCategory = structuredClone(good);
  badCategory.matches['2026-27|ARS|COV'][0].category = 'fan';
  const sharedSource = structuredClone(good);
  sharedSource.matches['2026-27|ARS|COV'][1] = {
    ...sharedSource.matches['2026-27|ARS|COV'][0], id: 'same-page-other-person',
    category: 'news', expert: 'Other Person', url: 'https://example.com/analysis', verified: true,
  };
  const actual = loadExpertOpinions(ROOT);
  const publicRows = Object.values(actual.matches).flat();
  const cases = [
    ['已核對真人觀點會發布', out.counts.opinions === 1 && out.matches['2026-27|ARS|COV']?.length === 1],
    ['未核對草稿不會送到前端', out.counts.drafts === 1 && !out.matches['2026-27|ARS|COV'].some(x => x.id === 'draft-example')],
    ['缺原始來源會被擋住', throws(missingSource)],
    ['不支援的分類會被擋住', throws(badCategory)],
    ['同一篇原始頁可以收錄不同具名人物', !throws(sharedSource)],
    ['第一版直接引言會被擋住', throws(directQuote)],
    ['目前公開資料全部是具名、已分類且已核對的真人來源', publicRows.every(x => x.human && x.verified && x.expert && x.url && ['news', 'legend', 'expert'].includes(x.category))],
  ];
  let fail = 0;
  for (const [name, ok] of cases) { console.log(`  ${ok ? '✔' : '✗'} ${name}`); if (!ok) fail++; }
  return fail;
}

async function main() {
  const T = loadTeams(ROOT);
  const load = season => loadMatches({ root: ROOT, competition: COMPETITION, season, codeOf: T.codeOf });
  const past = TRAIN_FROM.flatMap(load);
  const test = load(TEST_SEASON).filter(m => m.played);
  const codes = [...new Set(test.flatMap(m => [m.home, m.away]))].sort();
  const rounds = [...new Set(test.map(m => m.round))].sort((a, b) => a - b);

  // 賽季基準線:英超長期的主/和/客分佈
  const BASE = { home: 0.44, draw: 0.25, away: 0.31 };

  // 市場基準:讀當季的博彩收盤賠率(去水錢後的隱含機率)。
  // 有就在同一批比賽上比「模型 vs 市場」;沒有(檔案不存在)這一段就整個略過。
  let odds = null;
  try {
    const csv = readFileSync(join(ROOT, 'data', 'raw', 'football-data-couk', `${TEST_SEASON}.csv`), 'utf8');
    odds = oddsIndex(csv, { codeOf: T.codeOf });
    console.log(`  市場基準:讀到 ${odds.byMatch.size} 場賠率(${TEST_SEASON})`);
  } catch { /* 沒有賠率檔就不比市場 */ }

  const wf = walkForward({ past, test, baseline: BASE, odds });
  const { perMatch } = wf;
  const { dc, el, base, blend, mkt, blendMkt } = wf.rows;

  console.log(`\n▶ 走查回測 ${TEST_SEASON}(訓練資料只到每輪開賽前)\n`);
  console.table([
    summarise('Dixon-Coles Poisson', dc),
    summarise('Elo', el),
    summarise('兩者平均', blend),
    summarise('基準線(固定機率)', base),
  ]);
  if (mkt.length) {
    console.log('\n▶ 模型 vs 市場(同一批有賠率的比賽)');
    console.table([summarise('兩者平均(模型)', blendMkt), summarise('博彩收盤(市場)', mkt)]);
  }
  // 產物由共用實作組出來,這裡只補「哪一季、什麼時候跑的」
  const report = {
    ranAt: new Date().toISOString(), season: TEST_SEASON, trainSeasons: TRAIN_FROM, ...wf.report,
  };
  mkdirSync(join(ROOT, 'data'), { recursive: true });
  writeFileSync(join(ROOT, 'data', 'backtest.json'), JSON.stringify(report, null, 2));
  writeFileSync(join(ROOT, 'data', 'backtest-matches.json'), JSON.stringify({
    season: TEST_SEASON, ranAt: report.ranAt, matches: perMatch,
  }));
  console.log(`→ 已寫入 data/backtest.json 與 backtest-matches.json(${perMatch.length} 場走查預測)`);

  // 即時勝率模型的自我檢查:性質對不對比數字漂亮更重要
  console.log('\n▶ 即時勝率模型自我檢查');
  const L = { lambdaHome: 1.8, lambdaAway: 1.1 };
  const checks = [
    ['機率總和為 1', Math.abs(((x => x.home + x.draw + x.away)(inPlay({ ...L }))) - 1) < 1e-3],
    ['領先時間越晚勝率越高', inPlay({ ...L, hs: 1, minute: 80 }).home > inPlay({ ...L, hs: 1, minute: 45 }).home],
    ['完賽後收斂成實際結果', inPlay({ ...L, hs: 2, as: 1, minute: 90, finished: true }).home === 1],
    ['紅牌會壓低該隊勝率', inPlay({ ...L, minute: 20, redHome: 1 }).home < inPlay({ ...L, minute: 20 }).home],
  ];
  let inplayFail = 0;
  for (const [name, ok] of checks) { console.log(`  ${ok ? '✔' : '✗'} ${name}`); if (!ok) inplayFail++; }

  console.log('\n▶ 即時勝率的時間曲線(補時、進球分佈;驗收過才用)');
  const inplayCurveFail = await checkInplayCurve();
  console.log('\n▶ 即時勝率:開球那一步與中場的分鐘(只量不改模型;中場不再是第 0 分)');
  const inplayKickFail = await checkInplayKickoff();

  // AI 報告層:重點不是文字好不好看,是「數字有沒有被編造」這條線守不守得住
  console.log('\n▶ AI 報告層自我檢查');
  const reportFail = await checkReports();

  console.log('\n▶ 真人專家觀點自我檢查');
  const expertFail = checkExpertOpinions();

  console.log('\n▶ API-Football 完賽資料自我檢查');
  const apiFootballFail = checkApiFootball(T);

  // 官方名單對照:配錯人比對不上更糟 —— 對不上只是少張頭貼,配錯是把數據掛到別人身上
  console.log('\n▶ 官方名單球員對照自我檢查');
  const nameFail = checkOfficialNames();

  // 市場基準去水錢:算錯的話整段「模型 vs 市場」都是騙人的
  // 隊名對照:同一個來源在不同賽季會換寫法,對不上就是靜靜漏資料
  console.log('\n▶ 隊名對照自我檢查');
  const teamFail = checkTeamNames(T);

  console.log('\n▶ 賠率去水錢自我檢查');
  const oddsFail = checkOdds();

  // 兩隊對照的配色:紅隊對紅隊的話圖表等於沒有顏色,而且色盲讀者要分得出來
  console.log('\n▶ 兩隊對照配色自我檢查');
  const colourFail = checkColours(T);

  // 近況/交手的特徵:最重要的一項是「它現在不准動到預測」
  console.log('\n▶ 近況與交手特徵自我檢查');
  const formFail = checkForm(past, test);

  console.log('\n▶ 傷停與拿牌自我檢查');
  const availFail = checkAvailability();

  // 兩隊對照條:條長必須跟 ▲ 說的是同一件事
  console.log('\n▶ 兩隊對照條長自我檢查');
  const barFail = await checkBars();

  console.log('\n▶ 跨聯賽連結自我檢查');
  const linkFail = await checkLinks();

  console.log('\n▶ 資料缺口判斷自我檢查');
  const gapFail = await checkDataGap();

  console.log('\n▶ 盃賽頁預設分頁自我檢查');
  const cupDefaultFail = await checkCupDefault();

  console.log('\n▶ 歐冠預設輪次自我檢查');
  const matchdayFail = await checkMatchdayDefault();

  console.log('\n▶ FPL 官方 API 補賽果自我檢查(整季,不只當前輪)');
  const liveFillFail = await checkLiveFill();

  console.log('\n▶ 中止 / 延期 / 取消的比賽自我檢查');
  const suspendedFail = await checkSuspended();

  console.log('\n▶ 折疊式表格自我檢查');
  const foldFail = await checkFoldPlan();

  console.log('\n▶ 球員頭貼小卡自我檢查');
  const chipFail = await checkPlayerChip();

  console.log('\n▶ 歐冠賽前對比自我檢查');
  const uclCmpFail = await checkUclCompare();

  console.log('\n▶ 官方進球事件解析自我檢查');
  const goalFail = checkGoalEvents();

  console.log('\n▶ 進球子類型自我檢查');
  const kindFail = await checkGoalKinds();

  console.log('\n▶ 比賽事件時間軸自我檢查');
  const timelineFail = await checkTimeline();

  console.log('\n▶ 逐場進球明細自我檢查');
  const detailFail = checkGoalDetails(T);

  console.log('\n▶ Understat 進球情境自我檢查');
  const situationFail = checkGoalSituations();

  console.log('\n▶ 進球資料集「不知道 vs 是 0」自我檢查');
  const nullFail = checkGoalsDataset();

  console.log('\n▶ 背號回填自我檢查');
  const shirtFail = checkSquadNumbers();

  console.log('\n▶ 兩聯賽回測共用實作自我檢查');
  const btFail = checkBacktestShared();

  console.log('\n▶ 足球知識層自我檢查');
  const knFail = checkKnowledge();

  console.log('\n▶ 英格蘭盃賽');
  const cupFail = checkCups();

  console.log('\n▶ 關注球隊');
  const followFail = await checkFollow();

  console.log('\n▶ 總覽「即將到來」的賽事勾選');
  const picksFail = await checkUpcomingPicks();

  console.log('\n▶ 盃賽的球隊身分(跨聯賽)');
  const cupIdFail = await checkCupIdentity();

  console.log('\n▶ 人工整理外電');
  const curatedFail = checkCuratedNews();

  console.log('\n▶ 歐冠');
  const uclFail = checkUcl();

  console.log('\n▶ 歐冠賽後報告');
  const uclDetailFail = await checkUclDetails();

  console.log('\n▶ 租借紀錄(人工交付,必須核對過才發布)');
  const loanFail = checkLoans();

  console.log('\n▶ 資產版本戳(部署後看不看得到更新)');
  const stampFail = checkAssetStamps();

  console.log('\n▶ 賽季模擬的名額(降級、直升、附加賽照各聯賽的規則數)');
  const simZoneFail = checkSimZones();

  console.log('\n▶ 歷來交手(六個聯賽;聯賽清單掃目錄)');
  const h2hFail = checkH2H();

  console.log('\n▶ 近況的形狀與內容(六個聯賽;聯賽清單掃目錄)');
  const formShapeFail = checkFormShape();

  console.log('\n▶ CI 失敗通知的判定(真的執行內嵌腳本:紅 = 不是 success 也不是 skipped 的一切)');
  const notifyFail = await checkNotifyVerdict();

  const better = report.models.blend.rps < report.models.baseline.rps;
  console.log(better ? '\n✔ 預測引擎優於基準線' : '\n✗ 預測引擎未勝過基準線,請檢查參數');
  if (!better || notifyFail || inplayFail || inplayCurveFail || inplayKickFail || reportFail || expertFail || apiFootballFail || nameFail || oddsFail || colourFail || formFail || availFail || barFail || linkFail || teamFail || gapFail || cupDefaultFail || matchdayFail || liveFillFail || suspendedFail || foldFail || chipFail || uclCmpFail || goalFail || kindFail || timelineFail || detailFail || situationFail || nullFail || shirtFail || btFail || knFail || cupFail || followFail || picksFail || cupIdFail || uclFail || uclDetailFail || curatedFail || loanFail || stampFail || simZoneFail || h2hFail || formShapeFail) process.exitCode = 1;
}

/* 建置後的 goals.json:守兩件真的踩過的事。

   一、**沒進過球的球隊不能從資料集消失。**
   codes 原本只從 records 的 team 欄位取,一支「還沒進球、只失球」的球隊
   (Coventry 首輪 0-3)整隊查無資料,球隊頁連整段都不出現 ——
   看起來像壞掉,實際答案是「進 0 失 3」。逐隊對回賽果就抓得到。

   二、**「不知道」不能靜靜變成 0。**
   FotMob 的逐球事件沒有上場分鐘、也沒有先發/替補。第一版 `p.min += null`
   讓分鐘變成 0、`if (r.start)` 把 null 判成替補,產出的是
   「Arsenal 三球全由替補打進,每個人上場 0 分鐘」—— 畫面上看起來像真資料。
   所以 startKnown/minKnown 是 false 的賽季,那些欄位必須是 null 而不是 0。 */
function checkGoalsDataset() {
  const LEAGUES = [
    ['英超', join(ROOT, 'web', 'data', 'goals.json'), join(ROOT, 'web', 'data', 'fixtures.json')],
    ['西甲', join(ROOT, 'web', 'data', 'leagues', 'es1', 'goals.json'),
      join(ROOT, 'web', 'data', 'leagues', 'es1', 'fixtures.json')],
  ];
  const cases = [];
  let any = false;
  for (const [label, gPath, fPath] of LEAGUES) {
    let G, F;
    try {
      G = JSON.parse(readFileSync(gPath, 'utf8'));
      F = JSON.parse(readFileSync(fPath, 'utf8'));
    } catch { cases.push([`${label} 進球資料集`, true, '(還沒建置,略過)']); continue; }
    any = true;
    const fixtures = (F.fixtures ?? F).filter(m => m.played);

    for (const season of G.seasons) {
      const S = G.data[season];
      // 逐隊對回賽果。goals.json 只收「已核對」的場次,所以拿同一批場次來比:
      // 用 vs 裡出現過的對手組合反推是繞路,直接比整季總和即可 ——
      // 兩邊都涵蓋同一批比賽時,總和必須一模一樣。
      const acc = new Map();
      const bump = (c, gf, ga) => {
        const v = acc.get(c) ?? { gf: 0, ga: 0 };
        v.gf += gf; v.ga += ga; acc.set(c, v);
      };
      /* **只比對明細真的涵蓋到的那幾場。**
         逐球明細是人工交付的,只收核對通過的場次;賽程則會先一步拿到新賽果。
         兩邊涵蓋的比賽不同時,整季總和本來就不會一樣 ——
         第一版直接比整季總和,於是每次有新賽果落地、明細還沒跟上,
         這條就變紅,看起來像上游資料錯了,其實只是涵蓋範圍不同。
         matchKeys 是 build 記下來的涵蓋清單;沒有這個欄位(往季走 openfootball,
         整季都有)就照舊比整季。 */
      const covered = Array.isArray(S.matchKeys) ? new Set(S.matchKeys) : null;
      const seasonFixtures = fixtures.filter(m => m.season === season
        && (!covered || covered.has(`${m.home}|${m.away}`)));
      for (const m of seasonFixtures) {
        bump(m.home, m.fh, m.fa); bump(m.away, m.fa, m.fh);
      }
      if (covered) {
        const all = fixtures.filter(m => m.season === season).length;
        /* 賽程檔只放本季;往季(西甲 2026-10-31 起收兩季)沒有對照組,印成略過,不是通過也不是失敗 */
        if (all) cases.push([`${label} ${season} 明細涵蓋清單對得回賽程(${seasonFixtures.length}/${all} 場)`,
          seasonFixtures.length === covered.size,
          `清單 ${covered.size} 場,賽程裡找得到 ${seasonFixtures.length} 場`]);
        else cases.push([`${label} ${season} 明細涵蓋清單對得回賽程`, true, '', `(賽程檔沒有 ${season},略過)`]);
      }
      /* 賽程檔只放本季,往季的比較就沒有對照組。**這種情況要印成「略過」
         而不是通過** —— 「0 隊全對」是空的綠燈,正是這個專案最怕的東西。
         往季的比分核對由上面的「逐場進球明細」用 openfootball 做。 */
      if (!acc.size) {
        cases.push([`${label} ${season} 逐隊進失球對回賽果`, true,
          '', `(賽程檔沒有 ${season},由逐場進球明細那節核對)`]);
      } else {
      const bad = [];
      for (const [code, v] of acc) {
        const t = S.teams[code];
        if (!t) { if (v.gf || v.ga) bad.push(`${code} 整隊不見(${v.gf}-${v.ga})`); continue; }
        if (t.for !== v.gf || t.against !== v.ga) bad.push(`${code} ${t.for}-${t.against}≠${v.gf}-${v.ga}`);
      }
      cases.push([`${label} ${season} 逐隊進失球對回賽果(${acc.size} 隊${covered ? `・限明細涵蓋的 ${covered.size} 場` : ''})`,
        bad.length === 0, bad.slice(0, 3).join(' / ')]);
      }

      // 沒有 start 的賽季:先發/替補與整季佔比一律 null
      if (S.startKnown === false) {
        const teams = Object.values(S.teams);
        const zeroed = teams.filter(t => t.starterGoals !== null || t.subGoals !== null);
        const players = teams.flatMap(t => t.players);
        const pZero = players.filter(p => p.startG !== null || p.subG !== null);
        cases.push(
          [`${label} ${season} 沒有先發欄位 → 球隊的先發/替補進球是 null 不是 0`,
            zeroed.length === 0 && S.subShare === null,
            `${zeroed.length} 隊被填了數字・subShare=${S.subShare}`],
          [`${label} ${season} 沒有先發欄位 → 球員的先發/替補進球是 null 不是 0`,
            pZero.length === 0, `${pZero.length} 人被填了數字`],
        );
      }
      /* 有上場分鐘的季(fullAppearances,西甲 2026-10-31 起):每 90 分就是 g / min × 90,而且分鐘是全部出場 ——
         至少不少於他有進球的那幾場(那是舊寫法的值,會讓每 90 分被高估) */
      if (S.minKnown === true) {
        const players = Object.values(S.teams).flatMap(t => t.players);
        const bad = players.filter(p => p.min == null || (p.min >= 450 ? p.g90 !== Math.round(p.g / p.min * 9000) / 100 : p.g90 !== null));
        cases.push([`${label} ${season} 有上場分鐘 → 每 90 分 = 進球 ÷ 分鐘 × 90(不足 450 分不給)`, bad.length === 0 && S.fullAppearances === true,
          `${bad.length} 人對不上・fullAppearances=${S.fullAppearances}`]);
      }
      if (S.minKnown === false) {
        const players = Object.values(S.teams).flatMap(t => t.players);
        const zeroed = players.filter(p => p.min !== null);
        const per90 = players.filter(p => p.g90 !== null || p.a90 !== null);
        cases.push([`${label} ${season} 沒有上場分鐘 → min 與每 90 分鐘一律 null`,
          zeroed.length === 0 && per90.length === 0,
          `min 被填 ${zeroed.length} 人・per90 被填 ${per90.length} 人`]);
      }
      // 有 start 的賽季:先發 + 替補 = 本隊球員自己進的球(不含對手烏龍)
      if (S.startKnown === true) {
        const bad2 = Object.entries(S.teams)
          .filter(([, t]) => t.starterGoals + t.subGoals !== t.for - t.ownFor)
          .map(([c, t]) => `${c} ${t.starterGoals}+${t.subGoals}≠${t.for - t.ownFor}`);
        cases.push([`${label} ${season} 先發進球 + 替補進球 = 本隊球員進球`,
          bad2.length === 0, bad2.slice(0, 3).join(' / ')]);
      }
    }
  }
  if (!any) return 0;
  let fail = 0;
  for (const [name, pass, detail, skip] of cases) {
    if (skip) { console.log(`  ⚠ ${name} —— ${skip}`); continue; }
    console.log(`  ${pass ? '✔' : '✗'} ${name}${pass || !detail ? '' : ` —— ${detail}`}`);
    if (!pass) fail++;
  }
  return fail;
}

/* 背號回填。三條都是「配錯號碼比留空更糟」的具體形狀:
   同一 code 跨場號碼打架、同隊同名分不出是誰、兩個來源互相矛盾 ——
   遇到任何一種都必須留空,不能挑一個填。 */
/* 走查回測的共用實作。這一節守的是「兩個聯賽的數字可以放在一起看」——
   如果哪天有人把西甲的回測複製成第二份實作,協議一旦分岔,
   RPS 差 0.01 就分不出是聯賽的差異還是實作的差異。

   另外守 pairedDiff:它是「這個優勢穩不穩」的唯一根據,
   算錯的話頁面上那句「幾個標準誤」就是錯的。 */
/* 足球知識層。這一頁大半是**共識**不是本站的統計,所以檢查的重點不是數字對不對,
   而是**兩層有沒有混在一起、每一條共識查不查得到出處**:

   · 每一條共識都要掛得到來源 id,掛不到就是隨口說的
   · 陣型的站位圖每一排加起來要是 11 人,而且要跟 bands 對得上
   · 背號分佈的母體要排除「沒有背號」與「沒有位置」的人,而且要報出排除了幾個 ——
     母體悄悄變小跟編數字是同一件事 */
function checkKnowledge() {
  const cases = [];
  let guide = null;
  try { guide = JSON.parse(readFileSync(join(ROOT, 'data', 'manual', 'football-knowledge.json'), 'utf8')); }
  catch { console.log('  ⚠ 找不到共識層資料,略過'); return 0; }

  const ids = new Set((guide._sources ?? []).map(s => s.id));
  const orphan = [];
  const chk = (o, label) => { for (const id of o.sources ?? []) if (!ids.has(id)) orphan.push(`${label}:${id}`); };
  chk(guide.numberOrigin, 'numberOrigin');
  guide.numbers.forEach(n => chk(n, `#${n.n}`));
  guide.positions.forEach(p => chk(p, p.key));
  guide.formations.forEach(f => chk(f, f.key));
  cases.push(['每一條共識都掛得到來源', orphan.length === 0, orphan.join('、')]);
  cases.push(['每個來源都有短名與網址',
    (guide._sources ?? []).every(s => s.id && s.url && s.short), '']);

  const badRows = guide.formations.filter(f => {
    const flat = (f.rows ?? []).reduce((n, r) => n + r.length, 0);
    const bands = (f.rows ?? []).slice(1).map(r => r.length);
    return flat !== 11 || JSON.stringify(bands) !== JSON.stringify(f.bands);
  }).map(f => f.label);
  cases.push(['每個陣型的站位圖都是 11 人且跟 bands 一致', badRows.length === 0, badRows.join('、')]);

  // 母體:沒有背號、沒有位置的都不能算進去,而且要報出來
  const roster = [
    { squadNumber: 1, pos: 'GK' }, { squadNumber: 1, pos: 'GK' },
    { squadNumber: 9, pos: 'FWD' }, { squadNumber: 9, pos: 'MID' },
    { squadNumber: 9, pos: null },        // 沒有位置 → 不列入
    { squadNumber: null, pos: 'DEF' },    // 沒有背號 → 不列入
    { squadNumber: 99, pos: 'DEF' },      // 超出上限 → 不列入分佈
  ];
  const prof = numberProfile(roster, { maxNumber: 26 });
  const nine = prof.rows.find(r => r.n === 9);
  cases.push(
    ['沒有位置的人不列入分佈,但要算進 droppedNoPos',
      nine.total === 2 && prof.coverage.droppedNoPos === 1],
    ['沒有背號的人不算進 withNumber',
      prof.coverage.withNumber === 6 && prof.coverage.players === 7],
    ['最多的位置與佔比算得對', nine.topPos === 'FWD' || nine.topPos === 'MID' ? nine.topShare === 0.5 : false],
    ['超出上限的號碼不進分佈', !prof.rows.some(r => r.n === 99)],
  );

  const trad = traditionVsData(guide.numbers, prof);
  cases.push(
    ['傳統說法逐號對得上實際分佈', trad.find(t => t.n === 1)?.actual?.total === 2],
    ['沒有樣本的號碼回 null,不硬湊', trad.find(t => t.n === 13)?.actual === null],
  );

  const usage = formationUsage([
    { code: 'AAA', formation: { list: [{ name: '4-4-2', minutes: 300, share: 60 }, { name: '4-3-3', minutes: 200, share: 40 }] } },
    { code: 'BBB', formation: { list: [{ name: '4-4-2', minutes: 500, share: 100 }] } },
  ]);
  cases.push(
    ['陣型使用分鐘逐隊加總', usage.rows[0].label === '4-4-2' && usage.rows[0].minutes === 800],
    ['佔比用全部分鐘當分母', usage.rows[0].share === 0.8],
    ['用最多的隊排在前面', usage.rows[0].topTeams[0].code === 'BBB'],
  );

  const fromLineups = formationFromLineups({
    a: { home: { formation: '4-2-3-1' }, away: { formation: '4-4-2' } },
    b: { home: { formation: '4-2-3-1' }, away: {} },
  });
  cases.push(
    ['正式名單的陣型逐份計數', fromLineups.total === 3 && fromLineups.rows[0].count === 2],
    ['沒有陣型的那一邊不算進母體', fromLineups.rows.reduce((n, r) => n + r.count, 0) === 3],
    ['沒有任何名單時回 null,不回空表', formationFromLineups({}) === null],
  );

  // 產物:兩個聯賽都要有,而且共識層要嵌得進去(前端只載入一組資料集)
  for (const [label, f] of [['英超', ['web', 'data', 'knowledge.json']],
    ['西甲', ['web', 'data', 'leagues', 'es1', 'knowledge.json']]]) {
    try {
      const k = JSON.parse(readFileSync(join(ROOT, ...f), 'utf8'));
      cases.push(
        [`${label}產物帶著共識層`, k.guide?.formations?.length === guide.formations.length],
        [`${label}產物的背號母體有報涵蓋率`, k.numbers?.coverage?.players > 0],
      );
    } catch { cases.push([`${label}知識產物還沒建置,略過`, true]); }
  }

  let fail = 0;
  for (const [name, ok, detail] of cases) {
    console.log(`  ${ok ? '✔' : '✗'} ${name}${ok || !detail ? '' : ` —— ${detail}`}`);
    if (!ok) fail++;
  }
  return fail;
}

function checkBacktestShared() {
  const cases = [];

  // 完美預測 RPS = 0;把機率押錯邊 RPS 最大
  cases.push(
    ['完美預測 RPS = 0', rps({ home: 1, draw: 0, away: 0 }, 0) === 0],
    ['押錯到另一端 RPS = 1', rps({ home: 1, draw: 0, away: 0 }, 2) === 1],
    ['RPS 懲罰「差很遠」多於「差一點」',
      rps({ home: 1, draw: 0, away: 0 }, 2) > rps({ home: 1, draw: 0, away: 0 }, 1)],
    ['outcome:主勝 0、和 1、客勝 2',
      outcome({ fh: 2, fa: 1 }) === 0 && outcome({ fh: 1, fa: 1 }) === 1 && outcome({ fh: 0, fa: 1 }) === 2],
    ['logLoss 對正確結果給越高機率越小',
      logLoss({ home: 0.9, draw: 0.05, away: 0.05 }, 0) < logLoss({ home: 0.4, draw: 0.3, away: 0.3 }, 0)],
  );

  // pairedDiff:兩組完全一樣 → 差距 0;better 每場都好一點點 → 差距正、標準誤 0
  const same = [{ rps: 0.2 }, { rps: 0.3 }, { rps: 0.25 }];
  const d0 = pairedDiff(same, same);
  const better = same.map(r => ({ rps: r.rps - 0.02 }));
  const d1 = pairedDiff(better, same);
  cases.push(
    ['一模一樣的兩組 → 差距 0', d0.diff === 0],
    ['每場都好 0.02 → 差距 0.02、標準誤 0', d1.diff === 0.02 && d1.se === 0],
    ['正負號:better 真的比較好時 diff 為正', d1.diff > 0],
    ['長度不同回 null', pairedDiff(same, same.slice(1)) === null],
  );

  /* 走查不准偷看未來。用一組**造出來的**賽果驗:
     若實作不小心把整季都餵進 fit,第 1 輪就會知道後面發生的事。
     這裡只檢查「每一輪的訓練集不含該輪與其後的比賽」這個不變式,
     用 minBefore=0 讓每一輪都會被預測。 */
  const teams = ['AAA', 'BBB', 'CCC', 'DDD'];
  const test = [];
  let rd = 0;
  for (let i = 0; i < 12; i++) {
    rd = Math.floor(i / 2) + 1;
    const h = teams[i % 4], a = teams[(i + 1) % 4];
    test.push({ season: 'X', date: `2020-01-${String(rd).padStart(2, '0')}`, round: rd,
      home: h, away: a, fh: (i % 3), fa: ((i + 1) % 3), played: true });
  }
  const past = test.map(m => ({ ...m, season: 'W', round: m.round, date: '2019-01-01' }));
  const wf = walkForward({ past, test, baseline: { home: 0.4, draw: 0.3, away: 0.3 }, minBefore: 0, iters: 60 });
  cases.push(
    ['每一場都有預測', wf.perMatch.length === test.length],
    ['機率三者加總為 1',
      wf.perMatch.every(m => Math.abs(m.pred.home + m.pred.draw + m.pred.away - 1) < 1e-3)],
    ['沒有賠率時「模型 vs 市場」整段標成不可用', wf.report.market.available === false],
    ['基準線原樣回傳,不會被改寫', wf.report.baselineProbs.home === 0.4],
  );

  /* 已完賽場次的回測賽前預測(lib/played-prematch.mjs,2026-10-31):一批 = 一個 ISO 週。
     改掉某一週一場的比分:那一週與之前的預測一個都不能變(同一週彼此不互看、更早的不偷看),之後的週要變。
     第三條是負向對照的一半 —— 改了比分卻什麼都沒變的話,這個測試等於沒在比 */
  {
    const T4 = ['AAA', 'BBB', 'CCC', 'DDD'];
    const pastP = [], cur = [];
    /* 上季:四隊雙循環踢九次(108 場 —— walkForward 的訓練集少於 100 場就整批不預測,少了的話下面三條全是空的綠燈) */
    for (let k = 0; k < 9; k++) T4.forEach((h, i) => T4.forEach((w, j) => {
      if (i !== j) pastP.push({ home: h, away: w, fh: (i + j + k) % 3, fa: (i * j + k) % 2, played: true, date: `2025-0${1 + (k % 9)}-15` });
    }));
    /* 本季:四週,每週兩場(2026-08-03 是週一) */
    const days = ['2026-08-03', '2026-08-05', '2026-08-10', '2026-08-12', '2026-08-17', '2026-08-19', '2026-08-24', '2026-08-26'];
    days.forEach((d, i) => cur.push({ home: T4[i % 4], away: T4[(i + 1) % 4], fh: (i * 2) % 3, fa: i % 2, played: true, date: d }));
    cur.push({ home: 'AAA', away: 'CCC', played: false, date: '2026-08-31', fh: null, fa: null });
    const a = playedPrematch({ past: pastP, current: cur });
    const changed = cur.map((m, i) => (i === 2 ? { ...m, fh: 5, fa: 0 } : m));    // 第 2 週的第一場(08-10):同週的 08-12 那一場不准看到它
    const b = playedPrematch({ past: pastP, current: changed });
    const same = k => JSON.stringify(a.byKey.get(k)) === JSON.stringify(b.byKey.get(k));
    const keys = cur.filter(m => m.played).map(prematchKey);
    cases.push(['回測賽前預測:八場已完賽都有、未賽那一場不給', !a.byKey.has(prematchKey(cur[8])) && a.byKey.size === 8, `${a.byKey.size} 場`],
      ['回測賽前預測:改第 2 週一場的比分,第 1、2 週的預測不變(不偷看同週與之後)', keys.slice(0, 4).every(same)],
      ['回測賽前預測:第 3 週以後的預測跟著變(負向對照 —— 不然上一條沒在比東西)', keys.slice(4).some(k => !same(k))],
      ['回測賽前預測:機率加總為 1', [...a.byKey.values()].every(p => Math.abs(p.home + p.draw + p.away - 1) < 1e-3)]);
  }
  /* 逐場紀錄的「↑ 替補上場」(2026-10-31):轉換器原本寫死 false,三個月一筆都沒有 —— 整份是 0 跟「沒有人替補上場」長得一模一樣。
     守兩件事:有替補的列、而且佔比像足球(一隊一場最多 5 人換上,實測約四分之一);替補上場的人不會踢滿全場 */
  {
    const files = [join(ROOT, 'web', 'data', 'player-logs.json'),
      ...readdirSync(join(ROOT, 'web', 'data', 'leagues')).map(d => join(ROOT, 'web', 'data', 'leagues', d, 'player-logs.json'))].filter(existsSync);
    for (const f of files) {
      const rows = Object.values(JSON.parse(readFileSync(f, 'utf8')).logs ?? {}).flat();
      if (!rows.length) continue;
      const sub = rows.filter(r => r.sub === true), share = sub.length / rows.length;
      const full = sub.filter(r => r.min >= 95);
      const label = f.replace(join(ROOT, 'web', 'data') + '/', '');
      cases.push([`${label}:替補上場佔 ${(share * 100).toFixed(1)}%(10~45%)、沒有替補踢滿全場`, share >= 0.10 && share <= 0.45 && full.length === 0,
        `${sub.length}/${rows.length}・踢滿 ${full.length}`]);
    }
  }
  /* 進球表的頭貼(2026-10-31):這張表原本從來不傳頭貼,每一列都是隊徽。西甲的進球表代碼是 FotMob id,
     要 players-list 帶著 fotmobId 才對得到;少了它不報錯,只是整張表退回隊徽 */
  {
    const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-teams.js'), 'utf8');
    cases.push(['球隊頁進球表傳頭貼(依這一季來源選 FotMob id 或本站代碼)', /photo: photoOfGoal\(p\.code\)/.test(src) && /p\.fotmobId : p\.code/.test(src)]);
    for (const d of readdirSync(join(ROOT, 'web', 'data', 'leagues'))) {
      const pp = join(ROOT, 'web', 'data', 'leagues', d, 'players.json'), lp = join(ROOT, 'web', 'data', 'leagues', d, 'players-list.json');
      if (!existsSync(pp) || !existsSync(lp)) continue;
      const P = JSON.parse(readFileSync(pp, 'utf8')), L = JSON.parse(readFileSync(lp, 'utf8'));
      const a = (Array.isArray(P) ? P : P.players ?? []).filter(p => p.fotmobId).length, b = (Array.isArray(L) ? L : []).filter(p => p.fotmobId).length;
      if (a) cases.push([`${d} players-list 帶著 fotmobId(${b} / players.json ${a})`, a === b]);
    }
  }
  /* 產物:每個聯賽的 fixtures.json 掛著的 prematch 只能在已完賽、而且沒有快照預測的場次上(有快照就用快照,
     那是當時真的顯示過的那一份) */
  {
    const dirs = readdirSync(join(ROOT, 'web', 'data', 'leagues')).filter(d => existsSync(join(ROOT, 'web', 'data', 'leagues', d, 'fixtures.json')));
    for (const d of ['', ...dirs.map(x => `leagues/${x}/`)]) {
      const p = join(ROOT, 'web', 'data', `${d}fixtures.json`);
      if (!existsSync(p)) continue;
      const fx = JSON.parse(readFileSync(p, 'utf8'));
      const pm = fx.filter(f => f.prematch);
      const bad = pm.filter(f => !f.played || f.prediction || f.prematch.method !== 'walk-forward'
        || Math.abs(f.prematch.home + f.prematch.draw + f.prematch.away - 1) > 1e-3);
      cases.push([`${d || '(英超)'}fixtures:回測賽前預測只掛在已完賽、沒有快照的場次(${pm.length} 場)`, bad.length === 0,
        bad.slice(0, 3).map(f => f.id).join(', ')]);
    }
  }

  // 產物:兩個聯賽的回測都要用同一組欄位,不然模型頁得寫兩套
  const KEYS = ['games', 'models', 'calibration', 'byRound', 'surprises', 'baselineProbs', 'vsBaseline'];
  for (const [label, f] of [['英超', 'backtest.json'], ['西甲', 'backtest-laliga.json']]) {
    try {
      const r = JSON.parse(readFileSync(join(ROOT, 'data', f), 'utf8'));
      const missing = KEYS.filter(k => !(k in r));
      cases.push([`${label}產物有共用實作的全部欄位`, missing.length === 0]);
      cases.push([`${label}模型贏過基準線`, r.models.blend.rps < r.models.baseline.rps]);
    } catch { cases.push([`${label}回測產物還沒產生,略過`, true]); }
  }

  let fail = 0;
  for (const [name, ok] of cases) { console.log(`  ${ok ? '✔' : '✗'} ${name}`); if (!ok) fail++; }
  return fail;
}

function checkSquadNumbers() {
  const cases = [];
  const side = (xi, subs = []) => ({ xi, subs });

  // 一、同一 code 在兩場的背號不同 → 多半是名單對照把兩個人配成同一位,兩筆都丟
  const unstable = shirtsFromOfficial({ matches: {
    'A|B': { home: side([{ code: '1', shirt: 7 }, { code: '2', shirt: 9 }]), away: side([]) },
    'C|D': { home: side([{ code: '1', shirt: 21 }]), away: side([]) },
  } });
  cases.push(['同一球員跨場背號不一致 → 兩筆都不採用',
    !unstable.shirts.has('1') && unstable.shirts.get('2') === 9 && unstable.unstable.includes('1')]);

  // 二、FotMob 交付只有「隊碼 + 顯示名」,同隊同名兩位就不猜
  const roster = [
    { code: 'a1', team: 'ARS', name: 'White' },
    { code: 'b1', team: 'BOU', name: 'Silva' },
    { code: 'b2', team: 'BOU', name: 'Silva' },
  ];
  const man = shirtsFromManual({ hit: new Map([
    ['ARS|White', { squadNumber: 4 }],
    ['BOU|Silva', { squadNumber: 14 }],
  ]) }, roster);
  cases.push(['同隊同名兩位 → 背號不填,並記下原因',
    man.shirts.get('a1') === 4 && !man.shirts.has('b1') && !man.shirts.has('b2')
      && man.ambiguous.some(x => x.startsWith('BOU:Silva'))]);

  // 三、兩個來源都有值但互相矛盾 → 兩邊都不採用(不是挑官方的)
  const players = [
    { code: 'x', team: 'T', name: 'X', squadNumber: null },
    { code: 'y', team: 'T', name: 'Y', squadNumber: null },
    { code: 'z', team: 'T', name: 'Z', squadNumber: null },
    { code: 'w', team: 'T', name: 'W', squadNumber: 21 },
  ];
  const r = backfillSquadNumbers(players, {
    official: new Map([['x', 5], ['z', 8], ['w', 47]]),
    manual: new Map([['x', 6], ['y', 11], ['z', 8]]),
  });
  const byCode = Object.fromEntries(players.map(p => [p.code, p]));
  cases.push(
    ['官方與補件矛盾 → 兩邊都不填', byCode.x.squadNumber === null && r.disagree.includes('x')],
    ['只有補件有 → 填,並標來源', byCode.y.squadNumber === 11 && byCode.y.squadNumberSource === 'fotmob'],
    ['兩邊一致 → 填,來源記官方', byCode.z.squadNumber === 8 && byCode.z.squadNumberSource === 'official' && r.agree === 1],
    ['FPL 已有值不覆蓋,但要把衝突報出來',
      byCode.w.squadNumber === 21 && r.conflicts.some(c => c.code === 'w' && c.official === 47)],
  );

  // 四、實際產物:標了來源的一定有號碼,沒補過的不該帶來源欄位
  try {
    const built = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'players.json'), 'utf8'));
    const bad = built.filter(p => p.squadNumberSource && p.squadNumber == null);
    const src = built.filter(p => p.squadNumberSource).length;
    cases.push([`產物:${src} 人的背號是補進來的,每一筆都真的有號碼`, bad.length === 0]);
  } catch { cases.push(['產物:還沒建置 players.json,略過', true]); }

  let fail = 0;
  for (const [name, ok] of cases) { console.log(`  ${ok ? '✔' : '✗'} ${name}`); if (!ok) fail++; }
  return fail;
}

function checkGoalSituations() {
  let raw, tactics;
  try {
    raw = JSON.parse(readFileSync(join(ROOT, 'data', 'raw', 'understat', `${LAST_SEASON}-team-situations.json`), 'utf8'));
    tactics = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'tactics.json'), 'utf8'));
  } catch {
    console.log('  ✗ 找不到原始或建置後的進球情境資料');
    return 1;
  }
  const teams = Object.values(raw.teams ?? {});
  const reconciled = teams.every(t => {
    const rows = Object.values(t.situations ?? {});
    return t.validation?.ok
      && rows.reduce((n, s) => n + s.goals, 0) === t.validation.expectedGoals
      && rows.reduce((n, s) => n + s.against.goals, 0) === t.validation.expectedConceded;
  });
  const ars = raw.teams?.ARS;
  const arsTactics = tactics.find(t => t.code === 'ARS');
  const cases = [
    ['20 隊資料完整', raw.complete && teams.length === 20],
    ['五類進失球逐隊對上獨立賽果', reconciled],
    ['Arsenal 角球進球對上官方 19 球', ars?.situations?.FromCorner?.goals === 19 && raw.validation?.arsenalOfficialCheck?.ok],
    ['定位球雷達改用 xG/場', arsTactics?.setPieces?.available
      && arsTactics.setPieces.xG90 === round(ars.nonPenaltySetPiece.xG / ars.matches, 3)
      && arsTactics.radar.some(a => a.label === '定位球威脅' && a.raw === arsTactics.setPieces.xG90)],
  ];
  let fail = 0;
  for (const [name, ok] of cases) { console.log(`  ${ok ? '✔' : '✗'} ${name}`); if (!ok) fail++; }
  return fail;
}

/* 逐場進球明細。這份資料是外部協作抽回來的,所以檢查要當它可能有錯來寫。

   最重要的一條是**比分核對**:每場「我方球員進球 + 對手烏龍球」必須等於實際比分。
   這是拿 openfootball 的賽果來核的 —— 跟 FPL 是兩個獨立來源,對得上才算數。
   交回來的第一版就是靠這條抓到 15 + 24 場對不上,追下去才發現球員隊伍
   取自季末快照、轉隊的人整季的球都記到新東家(Rashford 替曼聯進的 2 球
   被記成維拉的)。adapter 現在會在載入時修掉,這條檢查守著它別再壞。 */
function checkGoalDetails(T) {
  const cases = [];
  let any = false;
  for (const season of GOAL_SEASONS) {
    const ms = loadMatches({ root: ROOT, competition: COMPETITION, season, codeOf: T.codeOf });
    const g = loadGoals({ root: ROOT, season, matches: ms });
    if (!g) { cases.push([`${season} 進球明細`, true, '(檔案不存在,略過)']); continue; }
    any = true;
    const rec = reconcile(g.records, ms);
    cases.push(
      [`${season} 比分與賽果完全相符(${rec.ok}/${rec.checked} 場)`, rec.mismatches.length === 0,
        rec.mismatches.slice(0, 3).map(m => `${m.date} ${m.home} ${m.real} ${m.away}→${m.got}`).join(' / ')],
      [`${season} 每一筆都對得回賽程`, g.orphan === 0, `${g.orphan} 筆對不到`],
    );
    /* 全部出場(2026-10-31):補的列不混進 records(records 是「有進球或助攻的列」),每一列都對得回賽程,
       同一人同一天不會跟明細重複;每隊每場上場人數在 11~18(五次換人 + 最多兩次腦震盪換人;17 人實際出現過) */
    if (g.appearances) {
      const dup = g.appearances.filter(a => g.records.some(r => r.code === a.code && r.date === a.date)).length;
      const per = new Map();
      for (const r of [...g.records, ...g.appearances]) { const k = `${r.date}|${r.team}`; per.set(k, (per.get(k) ?? 0) + 1); }
      const bad = [...per].filter(([, n]) => n < 11 || n > 18);
      cases.push([`${season} 全部出場:${g.appearances.length} 列不混進明細、不重複、每一列對得回賽程`,
        g.appearances.every(a => a.g === 0 && a.a === 0 && a.og === 0) && dup === 0 && g.appOrphan === 0, `重複 ${dup}・對不到 ${g.appOrphan}`],
        [`${season} 全部出場:每隊每場上場 11~18 人(${per.size} 個隊-場)`, bad.length === 0, bad.slice(0, 3).map(([k, n]) => `${k} ${n}`).join('、')]);
    }
    // 烏龍球必須算給對手,不是算給踢進去的那一隊
    const og = g.records.filter(r => r.og > 0);
    if (og.length) {
      const one = og[0];
      const t = teamGoals(g.records, one.team);
      const opp = teamGoals(g.records, one.opp);
      cases.push([`${season} 烏龍球算給對手(${one.team} 的烏龍記成 ${one.opp} 的進球)`,
        t.ownAgainst > 0 && opp.ownFor > 0, `ownAgainst=${t.ownAgainst} ownFor=${opp.ownFor}`]);
    }
  }
  /* 上場分鐘只在完整出場紀錄時給(2026-10-31):只收有進球或助攻那幾場的列,分鐘會少算 → 每 90 分被高估。
     捏一個人:兩場各 90 分、只有一場進球。完整紀錄 → 180 分;沒說是完整 → null(不是 90) */
  {
    const rows = [
      { team: 'AAA', opp: 'BBB', code: 'p1', g: 1, a: 0, og: 0, min: 90, start: true },
      { team: 'AAA', opp: 'CCC', code: 'p1', g: 0, a: 0, og: 0, min: 90, start: true },
      { team: 'AAA', opp: 'CCC', code: 'p2', g: 0, a: 0, og: 0, min: 90, start: false },
    ];
    const full = teamGoals(rows, 'AAA', { fullAppearances: true }).players;
    const part = teamGoals(rows.filter(r => r.g || r.a), 'AAA').players;
    cases.push(['完整出場紀錄:分鐘是全部出場(沒進球的那場也算),沒有進球助攻的人不上榜',
      full.length === 1 && full[0].min === 180 && full[0].games === 2, JSON.stringify(full)],
    ['只有進球那幾場的紀錄:分鐘與場次是 null,不是「進球那幾場」的值',
      part.length === 1 && part[0].min === null && part[0].games === null, JSON.stringify(part)]);
  }
  /* 英超本季進球表的身分(2026-10-31):FotMob id 接回 FPL 代碼,只在進球、先發、分鐘都對得上 FPL 本季累計時接。
     名字對上而數字對不上的不接(轉隊的人 FPL 累計含前東家);兩個 FotMob id 對到同一個代碼也不接 */
  {
    const roster = [
      { code: 'P1', name: 'Smith', fullName: 'John Smith', team: 'AAA', current: { goals: 1, starts: 1, minutes: 90 } },
      { code: 'P2', name: 'Jones', fullName: 'Tom Jones', team: 'AAA', current: { goals: 2, starts: 1, minutes: 90 } },
      { code: 'P3', name: 'Brown', fullName: 'Ann Brown', team: 'AAA', current: { goals: 0, starts: 0, minutes: 30 } },
    ];
    const row = (code, name, g, min, start) => ({ team: 'AAA', opp: 'BBB', code, name, g, a: 0, og: 0, min, start });
    const r = verifiedCodeMap([row('11', 'John Smith', 1, 88, true), row('22', 'Tom Jones', 1, 90, true), row('33', 'Ann Brown', 0, 10, false)],
      roster, { matchOne: namesMatchOne });
    cases.push(['身分接回:進球、先發、分鐘(±10)都對才接', r.map.get('AAA|11') === 'P1', JSON.stringify([...r.map])],
      ['身分接回:名字對上而進球對不上 → 不接', !r.map.has('AAA|22') && r.why.goals === 1, JSON.stringify(r.why)],
      ['身分接回:分鐘差超過 10 → 不接', !r.map.has('AAA|33') && r.why.minutes === 1, JSON.stringify(r.why)]);
    const twin = verifiedCodeMap([row('11', 'John Smith', 1, 45, true), row('44', 'John Smith', 1, 45, true)],
      [{ ...roster[0], current: { goals: 1, starts: 1, minutes: 90 } }], { matchOne: namesMatchOne, tol: 100 });
    cases.push(['身分接回:兩個 FotMob id 對到同一個代碼 → 兩個都不接', twin.map.size === 0, JSON.stringify([...twin.map])]);
  }
  /* 比賽日 FPL 累計比 FotMob 多幾場(不同批):那一隊落後 k 場時核對是區間,k = 0 時仍然要相等 */
  {
    const roster = [{ code: 'P1', name: 'Smith', fullName: 'John Smith', team: 'AAA', current: { goals: 2, starts: 2, minutes: 180 } }];
    const rows = [{ team: 'AAA', opp: 'BBB', code: '11', name: 'John Smith', g: 1, a: 0, og: 0, min: 90, start: true }];
    const lagging = verifiedCodeMap(rows, roster, { matchOne: namesMatchOne, pending: { AAA: 1 } });
    const same = verifiedCodeMap(rows, roster, { matchOne: namesMatchOne });
    const tooFar = verifiedCodeMap(rows, [{ ...roster[0], current: { goals: 3, starts: 3, minutes: 270 } }], { matchOne: namesMatchOne, pending: { AAA: 1 } });
    cases.push(['身分接回:這一隊 FotMob 落後一場 → FPL 多一場的量也算對上', lagging.map.get('AAA|11') === 'P1', JSON.stringify(lagging.why)],
      ['身分接回:沒有落後時仍然要相等', !same.map.has('AAA|11')],
      ['身分接回:多出來的超過落後的場數 → 不接', !tooFar.map.has('AAA|11'), JSON.stringify(tooFar.why)]);
  }
  /* 身分接回的三條退路(2026-11-01):① 全名比不到(簡稱退路;FPL 全名多掛了姓的走全名開頭退路)② 暑假轉隊、FPL 名冊還掛舊東家 ——
     只有另一個獨立來源(官方名單)證實他替這一隊上過名單才去整份名冊找 ③ 同一個 FotMob id 在另一隊已接上的列補上 */
  {
    const roster = [
      { code: 'P1', name: 'Endo', fullName: 'Endo Wataru', team: 'AAA', current: { goals: 1, starts: 1, minutes: 90 } },
      { code: 'P2', name: 'Bruno G.', fullName: 'Bruno Guimarães Rodriguez Moura', team: 'AAA', current: { goals: 0, starts: 1, minutes: 90 } },
      { code: 'P3', name: 'Konsa', fullName: 'Ezri Konsa Ngoyo', team: 'OLD', current: { goals: 0, starts: 1, minutes: 90 } },
      { code: 'P4', name: 'Ndiaye', fullName: 'Iliman Ndiaye', team: 'CCC', current: { goals: 0, starts: 2, minutes: 180 } },
      { code: 'P5', name: 'Sangaré', fullName: 'Ibrahim Sangaré', team: 'AAA', current: { goals: 0, starts: 0, minutes: 10 } },
    ];
    const row = (team, code, name, g, min, start) => ({ team, opp: 'ZZZ', code, name, g, a: 0, og: 0, min, start });
    const rows = [row('AAA', '1', 'Wataru Endo', 1, 90, true), row('AAA', '2', 'Bruno Guimarães', 0, 90, true),
      row('AAA', '3', 'Ezri Konsa', 0, 90, true), row('AAA', '5', 'Ibrahim Mbaye', 0, 10, false),
      row('CCC', '4', 'Iliman Ndiaye', 0, 90, true), row('CCC', '4', 'Iliman Ndiaye', 0, 90, true), row('DDD', '4', 'Iliman Ndiaye', 0, 90, true)];
    const confirm = (name, team) => name === 'Ezri Konsa' && team === 'AAA';
    const r = verifiedCodeMap(rows, roster, { matchOne: namesMatchOne, elsewhere: confirm });
    const noConfirm = verifiedCodeMap(rows, roster, { matchOne: namesMatchOne });
    cases.push(['身分接回:全名比不到 → 簡稱退路接上(Wataru Endo ↔ Endo / 名冊是姓在前的 Endo Wataru)', r.map.get('AAA|1') === 'P1', JSON.stringify([...r.map])],
      ['身分接回:FotMob 名字是 FPL 全名的開頭 → 接上(Bruno Guimarães ↔ Bruno Guimarães Rodriguez Moura)', r.map.get('AAA|2') === 'P2'],
      ['身分接回:只有名字的一部分相同不算(Ibrahim Mbaye ≠ Ibrahim Sangaré)', !r.map.has('AAA|5')],
      ['身分接回:FPL 名冊還掛舊東家、官方名單證實已轉來 → 接上並列在 moved', r.map.get('AAA|3') === 'P3' && r.moved.length === 1 && r.moved[0].fplTeam === 'OLD', JSON.stringify(r.moved)],
      ['身分接回:沒有獨立來源證實轉隊 → 不去別隊找', !noConfirm.map.has('AAA|3') && noConfirm.moved.length === 0],
      ['身分接回:同一個 FotMob id 在另一隊已接上 → 這一隊的列也補上', r.map.get('DDD|4') === 'P4' && r.map.get('CCC|4') === 'P4' && r.sameId === 1, JSON.stringify([...r.map])]);
  }
  /* 所屬球隊以英超官方正式名單為準(2026-11-01,lib/official-team-fix.mjs):FPL 名冊的 team 欄對暑假轉隊的人還是舊東家。
     只在「這一隊的名冊找不到這個名字、整份名冊唯一配得上的人掛在別隊、他在舊隊沒有更晚的官方出場」時改 */
  {
    const roster = [
      { code: 'K', name: 'Konsa', fullName: 'Ezri Konsa Ngoyo', team: 'AVL', squadNumber: 4 },
      { code: 'S', name: 'Saka', fullName: 'Bukayo Saka', team: 'ARS', squadNumber: 7 },
      { code: 'N', name: 'Ndiaye', fullName: 'Iliman Ndiaye', team: 'EVE' },
      { code: 'B', name: 'Back', fullName: 'Rhys Back', team: 'CHE' },
      { code: 'J1', name: 'J.Smith', fullName: 'John Smith', team: 'LEE' },
    ];
    const m = (kickoff, home, away, h, a) => ({ kickoff, home: { xi: h.map(name => ({ name })), subs: [] }, away: { xi: a.map(name => ({ name })), subs: [] } });
    const lineups = { matches: {
      'ARS|CHE': m('2026-09-01T15:00:00Z', 'ARS', 'CHE', ['Ezri Konsa', 'Bukayo Saka'], ['Rhys Back']),
      'EVE|MCI': m('2026-08-20T15:00:00Z', 'EVE', 'MCI', ['Iliman Ndiaye'], []),
      'MCI|BUR': m('2026-09-10T15:00:00Z', 'MCI', 'BUR', ['Iliman Ndiaye'], []),
      'CHE|ARS': m('2026-10-01T15:00:00Z', 'CHE', 'ARS', ['R. Back'], ['Bukayo Saka']),
      'AVL|BHA': m('2026-09-05T15:00:00Z', 'AVL', 'BHA', [], ['Rhys Back']),
      'TOT|NEW': m('2026-09-06T15:00:00Z', 'TOT', 'NEW', ['John Smith'], ['Unknown Kid', 'J. Smith']),
    } };
    const r = officialTeamFix(roster, lineups);
    const fx = Object.fromEntries(r.fixes.map(f => [f.code, f]));
    cases.push(['所屬球隊:這一隊名冊找不到、整份唯一的那個人掛在別隊 → 改成官方的隊', fx.K?.from === 'AVL' && fx.K?.to === 'ARS', JSON.stringify(r.fixes)],
      ['所屬球隊:季中轉隊照官方最近一次出場的隊(Ndiaye EVE → MCI)', fx.N?.to === 'MCI'],
      ['所屬球隊:名冊那一隊有更晚的官方出場 → 不改(「Rhys Back」9/5 在 BHA,「R. Back」10/1 又替 CHE 上場)', !fx.B && r.skipped.some(x => x.name === 'Rhys Back' && /更晚/.test(x.why)), JSON.stringify(r.skipped)],
      ['所屬球隊:名字在名冊那一隊找得到 → 不改(Saka)', !fx.S],
      ['所屬球隊:兩個官方名字配到同一個人 → 兩個都不改(John Smith 在 TOT、J. Smith 在 NEW)', !fx.J1 && r.skipped.some(x => /同一個人/.test(x.why)), JSON.stringify(r.skipped)],
      ['所屬球隊:名冊裡沒有這個人 → 不改、記進 skipped', r.skipped.some(x => x.name === 'Unknown Kid')]);
    const copy = roster.map(p => ({ ...p }));
    applyTeamFix(copy, r.fixes);
    const k = copy.find(p => p.code === 'K');
    /* 規則 2:這一隊的名冊配得到(這裡走全名開頭退路),就不去整份名冊找 —— 整份名冊裡可能另有一個全名剛好一樣的人,
       找下去會把**別隊的另一個人**搬過來 */
    const r2 = officialTeamFix([
      { code: 'G1', name: 'Bruno G.', fullName: 'Bruno Guimarães Rodriguez Moura', team: 'ARS' },
      { code: 'G2', name: 'Guimarães', fullName: 'Bruno Guimarães', team: 'NEW' },
    ], { matches: { 'ARS|CHE': m('2026-09-01T15:00:00Z', 'ARS', 'CHE', ['Bruno Guimarães'], []) } });
    cases.push(['所屬球隊:這一隊的名冊配得到 → 不去整份名冊找(不會把 NEW 另一個同名的人搬到 ARS)', r2.fixes.length === 0, JSON.stringify(r2.fixes)]);
    cases.push(['所屬球隊:套上之後 team 是官方的、fplTeam 留舊的、背號清掉(舊東家的號碼)', k.team === 'ARS' && k.fplTeam === 'AVL' && k.teamSource === 'official' && k.squadNumber === null, JSON.stringify(k)]);
  }
  /* 產物:改過的人在球員主檔帶 teamSource / fplTeam,meta 的清單跟它一致(畫面照 meta 講人數) */
  {
    const meta = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'meta.json'), 'utf8'));
    const pl = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'players.json'), 'utf8'));
    const list = (pl.players ?? pl).filter(p => p.teamSource);
    const fix = meta.playerTeamFix;
    cases.push(['所屬球隊:meta.playerTeamFix 的人數 = 球員主檔帶 teamSource 的人數,而且每一個都真的換了隊',
      fix && fix.count === list.length && list.every(p => p.teamSource === 'official' && p.fplTeam && p.fplTeam !== p.team)
        && list.every(p => fix.players.some(f => f.code === String(p.code) && f.to === p.team && f.from === p.fplTeam)),
      `meta ${fix?.count} / 主檔 ${list.length}`]);
  }
  /* 英超往季的全部出場(fetch-fpl-appearances.mjs):對手 id 由已核對的明細反推,一個 id 兩種說法就整季不寫;
     明細的每一列都要在出場列裡、分鐘與先發相同 */
  {
    const players = [{ id: '1', code: '501' }, { id: '2', code: '502' }];
    const csvRow = (element, opp, date, min, starts, home = 'True') => ({ element, opponent_team: opp, kickoff_time: `${date}T15:00:00Z`, minutes: String(min), starts: String(starts), was_home: home, round: '1' });
    const rows = [csvRow('1', '7', '2025-08-16', 90, 1), csvRow('2', '7', '2025-08-16', 20, 0), csvRow('1', '8', '2025-08-23', 0, 0, 'False'), csvRow('2', '8', '2025-08-23', 90, 1, 'False')];
    const recs = [{ code: '501', date: '2025-08-16', opp: 'BBB', min: 90, start: true }, { code: '502', date: '2025-08-23', opp: 'CCC', min: 90, start: true }];
    const ok = extractAppearances(rows, { players, goalRecords: recs });
    cases.push(['全部出場:沒上場的列不收、對手 id 從明細反推', !ok.error && ok.rows.length === 3 && ok.rows.every(r => ['BBB', 'CCC'].includes(r[2])), JSON.stringify(ok)]);
    const clash = extractAppearances(rows, { players, goalRecords: [...recs, { code: '502', date: '2025-08-16', opp: 'CCC', min: 20, start: false }] });
    cases.push(['全部出場:同一個對手 id 有兩種說法 → 整季不寫', !!clash.error, clash.error ?? '']);
    const off = extractAppearances(rows, { players, goalRecords: [{ ...recs[0], min: 89 }, recs[1]] });
    cases.push(['全部出場:明細的分鐘跟出場列不同 → 整季不寫', !!off.error && /分鐘/.test(off.error), off.error ?? '']);
  }
  /* 逐場紀錄的姓名配對(2026-10-31):全名比不到時退回「姓 = 簡稱而且唯一」,但那會把 Juan Riquelme Angulo 對到 Nilson Angulo
     (同一場兩人都上場 → 一場兩列)。名字的首字母要對得上全名的某一個字,或互相包含(日本球員姓在前、Tino ↔ Valentino 都要放行)。 */
  {
    const roster = [{ code: '1', name: 'Angulo', fullName: 'Nilson Angulo', team: 'SUN' }, { code: '2', name: 'Endo', fullName: 'Endo Wataru', team: 'LIV' },
      { code: '3', name: 'Livramento', fullName: 'Tino Livramento', team: 'NEW' }];
    const pl = (name, minutes) => ({ name, minutes, goals: { total: 0, assists: 0 } });
    const stats = { matches: { 'S|SUN|LIV': { season: 'S', date: '2026-10-01', key: 'S|SUN|LIV', home: 'SUN', away: 'LIV', score: [1, 0], shots: [],
      players: { SUN: [pl('Juan Riquelme Angulo', 9), pl('Nilson Angulo', 73)], LIV: [pl('Wataru Endo', 10)] } },
      'S|NEW|SUN': { season: 'S', date: '2026-10-08', key: 'S|NEW|SUN', home: 'NEW', away: 'SUN', score: [0, 0], shots: [],
      players: { NEW: [pl('Valentino Livramento', 90)], SUN: [] } } } };
    const b = buildPlayerLogs(roster, stats);
    const n = c => (b.logs[c] ?? []).length;
    cases.push(['逐場紀錄:姓相同而名字對不上的人不認(Juan Riquelme Angulo ≠ Nilson Angulo),一人一場一列',
      n('1') === 1 && b.logs['1'][0].min === 73, JSON.stringify(b.logs['1'])],
    ['逐場紀錄:姓在前的全名與暱稱照樣配得上(Endo Wataru、Tino ↔ Valentino)', n('2') === 1 && n('3') === 1, `${n('2')} / ${n('3')}`]);
  }
  /* FotMob 逐場逐人 → 進球明細(西甲 2026-10-31)。捏一場 HHH 2:1 AAA:HHH 一人進一球、AAA 一人烏龍(事件的 team 是
     踢進自家門的那一隊 —— 跟 aggregatePlayers 同一個語意,不是得分方)、AAA 一人進一球。
     先發看名單:背號與姓名都對上 → true;背號對到別人 → null(不是 true) */
  {
    const base = {
      home: 'HHH', away: 'AAA', score: [2, 1],
      players: {
        HHH: [{ providerId: 1, name: 'Ann One', shirt: 9, minutes: 90, goals: { total: 1, assists: 0 } },
              { providerId: 2, name: 'Bob Two', shirt: 7, minutes: 20, goals: { total: 0, assists: 1 } }],
        AAA: [{ providerId: 3, name: 'Cid Three', shirt: 10, minutes: 90, goals: { total: 1, assists: 0 } },
              { providerId: 4, name: 'Dan Four', shirt: 5, minutes: 90, goals: { total: 0, assists: 0 } }],
      },
      events: [{ type: 'Goal', ownGoal: true, team: 'AAA' }],
      lineups: { HHH: { xi: [{ name: 'Ann One', shirt: 9 }], bench: [{ name: 'Bob Two', shirt: 7 }] },
                 AAA: { xi: [{ name: 'Someone Else', shirt: 10 }, { name: 'Dan Four', shirt: 5 }], bench: [] } },
    };
    const r = goalRowsFromMatchStats([base]);
    const row = id => r.rows.find(x => x.code === String(id));
    const ogRow = r.rows.find(x => x.code == null);
    cases.push(['逐人統計 + 對手烏龍 = 比分 → 收這一場', r.matchKeys.length === 1 && r.excluded.length === 0, JSON.stringify(r.excluded)],
      ['烏龍球記在踢進自家門的那一隊(AAA)', ogRow?.team === 'AAA' && ogRow.og === 1 && r.ownGoals === 1, JSON.stringify(ogRow)],
      ['先發 / 替補看名單:背號 + 姓名都對上才判', row(1)?.start === true && row(2)?.start === false && row(4)?.start === true,
        JSON.stringify([row(1)?.start, row(2)?.start, row(4)?.start])],
      ['名單上同一個背號是別人 → 不判(null),不是先發', row(3)?.start === null, String(row(3)?.start)]);
    const flipped = goalRowsFromMatchStats([{ ...base, events: [{ type: 'Goal', ownGoal: true, team: 'HHH' }] }]);
    cases.push(['烏龍的隊伍寫反 → 比分對不上,整場不收', flipped.matchKeys.length === 0 && flipped.excluded.length === 1,
      JSON.stringify(flipped.excluded)]);
  }
  if (!any) return 0;

  /* 隊伍修正:用一筆刻意寫錯 team 的紀錄,驗證 adapter 會從賽程反推回正確的隊伍。
     (這正是 Rashford 那個 bug 的形狀:對手與主客都對,只有 team 是錯的。) */
  const season = GOAL_SEASONS[0];
  const ms = loadMatches({ root: ROOT, competition: COMPETITION, season, codeOf: T.codeOf });
  const g = loadGoals({ root: ROOT, season, matches: ms });
  if (g) {
    const sample = g.records.find(r => r.g > 0);
    const m = ms.find(x => x.date === sample.date && (x.home === sample.team || x.away === sample.team));
    cases.push(['球員的隊伍是從賽程反推的,不是照抄檔案裡的欄位',
      Boolean(m) && (sample.home ? m.home : m.away) === sample.team,
      `${sample.date} ${sample.team} vs ${sample.opp}`]);
  }

  let fail = 0;
  for (const [name, pass, detail] of cases) {
    console.log(`  ${pass ? '✔' : '✗'} ${name}${pass || !detail ? '' : ` —— ${detail}`}`);
    if (!pass) fail++;
  }
  return fail;
}

/* 官方進球事件的解析。
   踩過兩次雷,兩條都要有測試守著:

   1. 官方的 event.type 是代碼(G/B/S/PS/PE)不是英文字。第一次用 /goal/i
      去比對就得到「0 顆進球」,差點誤報成「官方不給進球事件」。
   2. 改用 type === 'G' 之後,對上真實資料才發現 Brighton 4-0 Aston Villa
      只抓到 3 顆 —— 少的那顆是**烏龍球,型別不是 G**。
      所以現在改用「比分變了就是進球」判定,不需要事先知道所有型別代碼。

   測資用實測回來的真實事件形狀,不要自己編一個好看的。 */
function checkGoalEvents() {
  const events = [
    { clock: { secs: 0, label: "00'00" }, phase: '1', type: 'PS', time: { millis: 1000 }, score: { homeScore: 0, awayScore: 0 } },
    { id: 183587, personId: 72371, teamId: 4, assistId: 49293, clock: { secs: 60, label: "01'00" }, phase: '1', type: 'G', description: 'G', time: { millis: 2000 }, score: { homeScore: 0, awayScore: 1 } },
    { id: 227665, personId: 51229, teamId: 4, clock: { secs: 300, label: "05'00" }, phase: '1', type: 'B', description: 'Y', time: { millis: 2500 }, score: { homeScore: 0, awayScore: 1 } },
    { id: 391374, personId: 63741, teamId: 4, clock: { secs: 3900, label: "65'00" }, phase: '2', type: 'S', description: 'ON', time: { millis: 5000 }, score: { homeScore: 1, awayScore: 2 } },
    // 刻意亂序:後進的球放前面,驗證會被排回時間順序
    { id: 9, personId: 999, teamId: 4, clock: { secs: 5600, label: "90+4'00" }, phase: '2', type: 'G', description: 'P', time: { millis: 9000 }, score: { homeScore: 2, awayScore: 2 } },
    // 真實事故測資:PE 的寫入時間比同比分的真正 G 早,不能讓 PE 先占走這顆球
    { id: 8, clock: { secs: 5600, label: "90+4'00" }, phase: '2', type: 'PE', time: { millis: 8999 }, score: { homeScore: 2, awayScore: 2 } },
    { id: 183594, personId: 128976, teamId: 34, assistId: 6712, clock: { secs: 1380, label: "23'00" }, phase: '1', type: 'G', description: 'G', time: { millis: 3000 }, score: { homeScore: 1, awayScore: 1 } },
    // 烏龍球:型別不是 G,踢進自家門的是客隊球員(teamId 34),但分要算給主隊
    { id: 77, personId: 88888, teamId: 34, clock: { secs: 2600, label: "43'00" }, phase: '1', type: 'OG', description: 'O', time: { millis: 4000 }, score: { homeScore: 1, awayScore: 2 } },
  ];
  const g = goalsOf(events);
  const own = g.find(x => x.type === 'OG');
  const cases = [
    ['比分變了就算進球,出牌與換人不算', g.length === 4, `抓到 ${g.length} 筆`],
    ['烏龍球也算進去(型別不是 G,只認 G 會漏掉)', Boolean(own), g.map(x => x.type).join()],
    ['烏龍球算給得分的那一隊,不是踢進去的那一隊',
      own?.side === 'A' && own?.team === 34, `side=${own?.side} team=${own?.team}`],
    ['助攻者跟著那一顆球', g[0].person === 72371 && g[0].assist === 49293, JSON.stringify(g[0])],
    ['沒有助攻者時是 null,不是 0 或 undefined', g.at(-1).assist === null, String(g.at(-1).assist)],
    ['亂序的事件會排回時間順序', g.map(x => x.min).join() === '1,23,43,90', g.map(x => x.min).join()],
    ['傷停時間算進該半場的最後一分鐘', minuteOf("90+4'00") === 90, String(minuteOf("90+4'00"))],
    ['type 與 description 原封不動保留,不自己翻譯',
      g.at(-1).kind === 'P' && g.at(-1).type === 'G', `${g.at(-1).type}/${g.at(-1).kind}`],
    ['同比分的 PE 比 G 早寫入時,仍由真正 G 提供射手',
      g.at(-1).person === 999 && g.at(-1).type === 'G', JSON.stringify(g.at(-1))],
    /* 收口(2026-08-31):認領資格走白名單。黑名單擋不掉沒見過的代碼 ——
       紅牌 R 不在黑名單、又帶 personId,真正的進球事件若剛好缺 personId
       (烏龍球實際發生過),射手就會被安到吃牌的人身上;而品質檢查抓不到,
       因為 person 不是 null,只是錯的人。認不出是進球就留 null 讓它重抓。 */
    ['無射手的烏龍球撞上同比分的紅牌:寧可留 null,不把吃牌的人當射手', (() => {
      const gg = goalsOf([
        { id: 1, type: 'OG', description: 'O', teamId: 34, clock: { label: "12'00" }, time: { millis: 1000 },
          score: { homeScore: 1, awayScore: 0 } },                     // 烏龍球,沒有 personId
        { id: 2, type: 'R', personId: 55555, teamId: 34, clock: { label: "20'00" }, time: { millis: 2000 },
          score: { homeScore: 1, awayScore: 0 } },                     // 同比分下的紅牌,有 personId
      ]);
      return gg.length === 1 && gg[0].person === null && gg[0].side === 'H';
    })(), ''],
    ['白名單:沒見過的代碼不得認領進球(不給分類那條規則)', (() => {
      const gg = goalsOf([
        { id: 1, type: 'ZZ', personId: 4242, clock: { label: "30'00" }, time: { millis: 1000 },
          score: { homeScore: 0, awayScore: 1 } },
      ]);
      return gg.length === 1 && gg[0].person === null;
    })(), ''],
    ['進球當下比分有帶出來', g[0].hs === 0 && g[0].as === 1, `${g[0].hs}-${g[0].as}`],
    ['沒有 events 也不會炸', goalsOf(undefined).length === 0, ''],
    ['沒有比分的事件不會被誤判成進球',
      goalsOf([{ type: 'G', personId: 1 }]).length === 0, ''],
    ['完賽快取有空射手時要重抓',
      shouldRefreshFinal({ final: true, goals: [{ person: null, hs: 1, as: 0 }] }, { home: 1, away: 0 }), ''],
    ['完賽快取完整時不用重抓',
      !shouldRefreshFinal({ final: true, goals: [{ person: 1, hs: 1, as: 0 }] }, { home: 1, away: 0 }), ''],
    ['完賽重試遵守 nextRetryAt,不會在比賽日每兩分鐘狂打', (() => {
      const cached = { final: true, goals: [{ person: null, hs: 1, as: 0 }], quality: { nextRetryAt: '2026-08-31T12:10:00.000Z' } };
      return !shouldRefreshFinal(cached, { home: 1, away: 0 }, Date.parse('2026-08-31T12:00:00.000Z'))
        && shouldRefreshFinal(cached, { home: 1, away: 0 }, Date.parse('2026-08-31T12:11:00.000Z'));
    })(), ''],
    ['比分與進球數不一致會列為品質問題',
      finalCacheIssues({ goals: [{ person: 1, hs: 1, as: 0 }] }, { home: 2, away: 0 }).includes('goal-count-mismatch'), ''],
    ['官方賽程的主客比分可正規化',
      JSON.stringify(fixtureScoreOf({ teams: [{ score: 4 }, { score: { current: 3 } }] })) === '{"home":4,"away":3}', ''],
  ];
  let fail = 0;
  for (const [name, pass, detail] of cases) {
    console.log(`  ${pass ? '✔' : '✗'} ${name}${pass || !detail ? '' : ` —— ${detail}`}`);
    if (!pass) fail++;
  }
  return fail;
}

/* 比賽事件時間軸:牌、換人與半場標記(2026-08-29 加)。

   這批資料本來就跟進球一起回來,只是以前整批丟掉了 —— 零額外請求。

   三件要守住的事:
   1. **換人不配對「誰換誰」。** 官方事件流沒有欄位把 ON 與 OFF 連起來,
      而同一分鐘同一隊可以換兩人(實測 FUL vs CHE 第 65 分,四筆事件時間完全相同)。
      配錯人比不配對糟得多。
   2. **沒見過的代碼不分類。** 目前見過 Y 與 R;R 是拿 FPL 逐球員資料獨立核對過的
      (BHA vs AVL 第 40 分,FPL 說 AVL 的 Gomes 紅牌 1、上場 39 分)。
      第三種出現時 kind 是 null、原碼留在 kindRaw。
   3. **隊伍用名單反查,不看 teamId** —— 跟進球那裡同一套。
   4. **沒有 personId 的事件留著、team 給 null,不當成錯。** 上游對教練/板凳人員吃牌
      不給 personId(2026-09-05 NEW vs BOU 71'),反查無從查起;
      只有「有 person 卻查不到」才是本站的 bug。 */
async function checkTimeline() {
  const { timelineOf } = await import('./fetch-official.mjs');
  const { namedTimeline } = await import('../scripts/lib/adapters/pulselive.mjs');

  const events = [
    { type: 'PS', clock: { label: "00'00", secs: 0 }, phase: '1' },
    { type: 'B', clock: { label: "09'00", secs: 540 }, phase: '1', personId: 1, teamId: 100, description: 'Y' },
    { type: 'B', clock: { label: "40'00", secs: 2400 }, phase: '1', personId: 1, teamId: 100, description: 'R' },
    { type: 'PE', clock: { label: "45+3'00", secs: 2880 }, phase: '1' },
    { type: 'PS', clock: { label: "45'00", secs: 2700 }, phase: '2' },
    // 同一分鐘同一隊換兩人 —— 四筆的順序不可以被拿來配對
    { type: 'S', clock: { label: "65'00", secs: 3900 }, phase: '2', personId: 2, teamId: 100, description: 'ON' },
    { type: 'S', clock: { label: "65'00", secs: 3900 }, phase: '2', personId: 3, teamId: 100, description: 'OFF' },
    { type: 'S', clock: { label: "65'00", secs: 3900 }, phase: '2', personId: 4, teamId: 100, description: 'ON' },
    { type: 'S', clock: { label: "65'00", secs: 3900 }, phase: '2', personId: 5, teamId: 100, description: 'OFF' },
    { type: 'B', clock: { label: "70'00", secs: 4200 }, phase: '2', personId: 9, teamId: 200, description: 'ZZ' },
    /* 沒有 personId 的牌 —— 上游對教練/板凳人員吃牌就是這樣寫(NEW vs BOU 71',2026-09-05 實際發生)。
       要留著、不能丟;反查不到隊伍就是 null。 */
    { type: 'B', clock: { label: "71'00", secs: 4260 }, phase: '2', teamId: 100, description: 'Y' },
    { type: 'PE', clock: { label: "90+5'00", secs: 5700 }, phase: '2' },
  ];
  const t = timelineOf(events);
  const H = { xi: [{ id: 1, name: '主隊吃牌', code: 'h1' }, { id: 3, name: '被換下', code: 'h3' }, { id: 5, name: '被換下二', code: 'h5' }],
    subs: [{ id: 2, name: '換上一', code: 'h2' }, { id: 4, name: '換上二', code: 'h4' }] };
  const A = { xi: [{ id: 9, name: '客隊怪牌', code: 'a9' }], subs: [] };
  const n = namedTimeline(t, H, A, 'HOM', 'AWY');

  const cases = [
    ['牌抓得到', t.cards.length === 4, String(t.cards.length)],
    ['換人抓得到', t.subs.length === 4, String(t.subs.length)],
    ['半場標記只有 PS/PE 四筆', t.periods.length === 4, String(t.periods.length)],
    ['黃牌與紅牌都分類得出來',
      t.cards[0].kind === '黃牌' && t.cards[1].kind === '紅牌', ''],
    /* 這一條是核心:沒見過的代碼**不可以**自己補一個中文名。 */
    ['沒見過的牌代碼不分類,原碼留著',
      t.cards[2].kind === null && t.cards[2].kindRaw === 'ZZ', JSON.stringify(t.cards[2])],
    ['補時的 label 保留得到(45+3)',
      t.periods.some(p => p.label === "45+3'00"), ''],
    ['隊伍用名單反查,不是 teamId',
      n.cards[0].team === 'HOM' && n.cards[2].team === 'AWY', ''],
    ['球員名字對得上', n.cards[0].player === '主隊吃牌' && n.subs[0].player === '換上一', ''],
    /* **沒有任何欄位宣稱誰替誰。** 有的話就是在猜。 */
    ['換人沒有「誰替誰」的欄位',
      n.subs.every(x => !('replaces' in x) && !('replacedBy' in x) && !('pairedWith' in x)), ''],
    ['上場與下場分得出來',
      n.subs.filter(x => x.dir === 'on').length === 2
      && n.subs.filter(x => x.dir === 'off').length === 2, ''],
    ['沒有 events 也不會炸', timelineOf(undefined).cards.length === 0, ''],
    ['沒有 timeline 時 namedTimeline 回 null', namedTimeline(null, H, A, 'HOM', 'AWY') === null, ''],
    /* 2026-09-05 deploy 被擋兩天的教訓:轉換器的註解從 08-29 就寫著「教練吃牌 → 留著、team null」,
       但沒有測試守它,而資料層的斷言又要求每一筆都查得到隊伍 —— 同一筆提交裡自相矛盾,
       一週後第一張板凳牌出現就炸。這一條把註解裡那句話變成有測試守的。 */
    ['沒有 personId 的牌要留著,team 是 null 不是丟掉',
      n.cards[3]?.person === null && n.cards[3]?.team === null && n.cards[3]?.kind === '黃牌',
      JSON.stringify(n.cards[3] ?? null)],
  ];

  /* 正式資料裡出現沒見過的代碼就要紅 —— 先核對過才放行(跟進球子類型同一套規矩)。 */
  const off = readOfficialMatches(join(ROOT, 'web', 'data'));   // 索引 + 逐場本體併回原形(2026-09-27 起本體一場一檔)
  const unknownCards = new Set(), unknownDirs = new Set();
  /* 「查不到隊伍」要分兩種,結論完全不同:
       有 person 卻查不到 → 名單或反查壞了,是本站的 bug,要紅
       根本沒有 person   → 上游對教練/板凳人員吃牌就是不給 personId,反查無從查起;
                           照 namedTimeline 的設計留著、team 給 null,前端印「不詳」。
     2026-09-05 NEW vs BOU 71' 的黃牌是第二種,舊斷言把它當第一種,deploy 因此被擋了兩天、
     手動重跑 4 次都一樣 —— 重抓也沒用,上游回的就是同一筆。 */
  let cardN = 0, subN = 0, personless = 0;
  const unresolved = [];
  for (const [key, m] of Object.entries(off.matches ?? {})) {
    for (const c of m.timeline?.cards ?? []) {
      cardN++; if (!c.kind) unknownCards.add(c.kindRaw);
      if (!c.team) { if (c.person == null) personless++; else unresolved.push(`${key} ${c.label} person ${c.person}`); }
    }
    for (const x of m.timeline?.subs ?? []) {
      subN++; if (!x.dir) unknownDirs.add(x.dirRaw);
      if (!x.team) { if (x.person == null) personless++; else unresolved.push(`${key} ${x.label} person ${x.person}`); }
    }
  }
  if (personless) console.log(`  · 沒有 personId 的牌/換人 ${personless} 筆(上游沒給人,照規矩留著、隊伍為 null)`);
  cases.push(
    /* YR(兩黃罰下)是 2026-09-12 出現的第三種代碼,核對過才放行的 ——
       SUN vs ARS 90+6' 那筆,**同一個人 28' 已經吃過一張 Y**;獨立核對用 FPL 的記法差異:
       官方這一隊 5 張 Y + 1 張 YR、FPL 4 張黃 + 1 張紅,差的正好是被罰下那人的黃牌。
       這兩條守著它別再退回「沒見過」,也守著分類是在 build 時重算的(舊快取才跟得上)。 */
    /* 補時的排序(2026-09-12,改換人排版時看畫面才發現的既有 bug)。
       官方把補時全部記成第 90 分,補時第幾分只在 label 裡 —— 照 min 排,
       90+7 的進球會排在 90+1 的黃牌前面。實測 SUN vs ARS 就是這樣。 */
    /* 歐冠單場頁(2026-09-13,使用者:「歐冠沒有賽前賽後完整頁?現在用折疊打開會頁面太長」)。
       量過:聯賽階段一輪 18 場,清單本身 5,460px;展開一場 +6,033px(一份報告比整份清單還長),
       展開四場 28,559px。內容沒錯,錯的是位置 —— 搬到 `ucl-match.html?id=…`。
       這三條守著:清單裡不再展開、單場頁不自己重畫報告、入口從清單與總覽都連得到。 */
    ['歐冠清單裡不再內嵌展開,按鈕是連到單場頁的連結', (() => {
      const v = readFileSync(join(ROOT, 'web', 'assets', 'js', 'ucl-view.js'), 'utf8');
      return /C\.link\('ucl-match', \{ id: m\.id \}\)/.test(v)
        && !/data-cmp-slot/.test(v) && !/data-cmp=/.test(v);
    })()],
    ['歐冠單場頁用的是 ucl-view 既有的那兩個繪製函式,不自己再寫一份', (() => {
      const pg = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-ucl-match.js'), 'utf8');
      const v = readFileSync(join(ROOT, 'web', 'assets', 'js', 'ucl-view.js'), 'utf8');
      return /renderUclPost\(slot, match\)/.test(pg) && /renderUclCompare\(slot, match\)/.test(pg)
        && /export const renderUclPost/.test(v) && /export const initUcl|export function initUcl/.test(v)
        // 共用模組不可以用 `export { a as b }`:單檔版把 export 剝掉之後那是語法錯誤
        && !/^export \{/m.test(v);
    })()],
    ['歐冠單場頁的入口:清單與總覽都連得到,而且 id 從資料來', (() => {
      const ov = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-overview.js'), 'utf8');
      const bundle = readFileSync(join(ROOT, 'scripts', 'bundle.mjs'), 'utf8');
      return /C\.link\('ucl-match', \{ id: m\.id \}\)/.test(ov) && /'ucl-match'/.test(bundle);
    })()],
    ['時間軸用補時後的實際分鐘排序(90+7 要排在 90+1 後面)', (() => {
      const core2 = readFileSync(join(ROOT, 'web', 'assets', 'js', 'core.js'), 'utf8');
      if (!/const absMin = \(label, min\) =>/.test(core2)) { console.log('      core.js 沒有 absMin'); return false; }
      // 分組鍵也要用它,不然 90+1 與 90+7 的換人會被當成同一次
      return /t: 'goal', min: absMin\(g\.label, g\.min\)/.test(core2)
        && /t: 'card', min: absMin\(c\.label, c\.min\)/.test(core2)
        && /absMin\(x\.label, x\.min\)\}\|\$\{x\.team/.test(core2);
    })()],
    ['換人排版是上下兩行、綠上紅下,而且仍然不宣稱誰替誰', (() => {
      const core2 = readFileSync(join(ROOT, 'web', 'assets', 'js', 'core.js'), 'utf8');
      const css = readFileSync(join(ROOT, 'web', 'assets', 'css', 'app.css'), 'utf8');
      return /class="sub-row on"/.test(core2) && /class="sub-row off"/.test(core2)
        && /\.sub-row\.on \.sub-arrow \{ color: var\(--win\)/.test(css)
        && /\.sub-row\.off \.sub-arrow \{ color: var\(--loss\)/.test(css)
        && /不配對誰替誰/.test(core2);
    })()],
    ['YR(兩黃罰下)已核對放行,而且標成會離場', (() => {
      const yr = Object.values(off.matches ?? {}).flatMap(m => m.timeline?.cards ?? []).filter(c => c.kindRaw === 'YR');
      if (!yr.length) return true;                       // 還沒出現過就不強求
      return yr.every(c => c.kind === '兩黃罰下' && c.sendsOff === true);
    })()],
    ['牌的分類在 build 時依原碼重算(新代碼放行後,舊快取自動跟上)', (() => {
      const ad = readFileSync(join(ROOT, 'scripts', 'lib', 'adapters', 'pulselive.mjs'), 'utf8');
      return /kind: CARD_KINDS\[e\.kindRaw\]/.test(ad) && /sendsOff: CARD_SENDS_OFF\.has\(e\.kindRaw\)/.test(ad);
    })()],
    ['時間軸用產物的 sendsOff 決定紅牌圖示,不在前端列代碼', (() => {
      const core2 = readFileSync(join(ROOT, 'web', 'assets', 'js', 'core.js'), 'utf8');
      return /const sentOff = c => \(c\.sendsOff \?\? c\.kindRaw === 'R'\)/.test(core2)
        && !/c\.kindRaw === 'R' \? '🟥'/.test(core2);
    })()],
    ['正式資料裡沒有沒見過的牌代碼', unknownCards.size === 0, [...unknownCards].join('、')],
    ['正式資料裡沒有沒見過的換人代碼', unknownDirs.size === 0, [...unknownDirs].join('、')],
    ['正式資料裡有 person 的事件都查得到隊伍', unresolved.length === 0, unresolved.join(' / ')],
    ['產物裡真的有牌與換人', cardN > 0 && subN > 0, `牌 ${cardN}・換人 ${subN}`],
  );

  /* **進行中的場次要重抓。** 原本的條件是「有陣容就跳過」,而陣容賽前一小時就有了,
     於是整場比賽都不會再更新事件 —— 進球、牌與換人要等完賽才一次補上。
     比賽日的迴圈每 2 分鐘叫一次 fetch-official 就是為了拿這些,跳過等於那一步白跑。 */
  {
    const src = readFileSync(join(ROOT, 'scripts', 'fetch-official.mjs'), 'utf8');
    cases.push(
      ['進行中的場次不會被「已有陣容」跳過',
        /const live = f\.status === 'L'/.test(src) && /!done && !live && cached\.home/.test(src), ''],
      ['牌與換人有存進快取', /timeline: timelineOf\(/.test(src) || /timelineOf\(d\.events\)/.test(src), ''],
    );
  }

  let fail = 0;
  for (const [name, pass, detail] of cases) {
    console.log(`  ${pass ? '✔' : '✗'} ${name}${pass || !detail ? '' : ` —— ${detail}`}`);
    if (!pass) fail++;
  }
  return fail;
}

/* 進球子類型:一般 / 十二碼 / 烏龍球。

   接手文件曾經寫「description 還沒集滿,不要猜一個對照表寫死」。現在集到三種了
   —— G 一般、P 十二碼、O 烏龍球,O 是拿名單核對的(踢進的人在對方名單裡)——
   所以開始顯示。但界線要守住:**沒見過的代碼一律 null**,不能因為
   「看起來應該是某某」就補一個進去,那就變成編數據了。

   烏龍球另外有一個容易寫反的地方:球算給得分方(team),
   踢進去的人卻在失球那一隊的名單裡。查名字要跨兩隊一起查,
   只查得分方會查成「不詳」。 */
async function checkGoalKinds() {
  const { namedGoals } = await import('../scripts/lib/adapters/pulselive.mjs');
  const H = { xi: [{ id: 1, name: '主隊射手', code: 'h1' }, { id: 2, name: '主隊助攻', code: 'h2' }], subs: [] };
  const A = { xi: [{ id: 9, name: '客隊自擺烏龍', code: 'a9' }], subs: [{ id: 8, name: '客隊替補', code: null }] };
  const raw = [
    { side: 'H', person: 1, assist: 2, min: 10, label: "10'00", kind: 'G', hs: 1, as: 0 },
    { side: 'H', person: 9, assist: null, min: 20, label: "20'00", kind: 'O', hs: 2, as: 0 },
    { side: 'A', person: 8, assist: null, min: 30, label: "30'00", kind: 'P', hs: 2, as: 1 },
    { side: 'A', person: 8, assist: null, min: 40, label: "40'00", kind: 'ZZ', hs: 2, as: 2 },
  ];
  const g = namedGoals(raw, H, A, 'HOM', 'AWY');
  const [normal, own, pen, unknown] = g;

  const cases = [
    ['一般進球不給子類型標籤', normal.kind === null, String(normal.kind)],
    ['P 認成十二碼', pen.kind === 'penalty', String(pen.kind)],
    ['O 認成烏龍球', own.kind === 'own', String(own.kind)],
    ['沒見過的代碼一律 null,不憑空補分類', unknown.kind === null, String(unknown.kind)],
    ['沒見過的代碼仍留下原碼,將來要再分類查得到', unknown.kindRaw === 'ZZ', String(unknown.kindRaw)],
    ['烏龍球算給得分的那一隊', own.team === 'HOM', String(own.team)],
    ['烏龍球標得出踢進去的人是哪一隊的', own.scorerTeam === 'AWY', String(own.scorerTeam)],
    ['烏龍球的射手查得到名字(要跨兩隊查,只查得分方會變不詳)',
      own.scorer === '客隊自擺烏龍', String(own.scorer)],
    ['助攻跟著那一顆球', normal.assist === '主隊助攻' && normal.assistCode === 'h2', JSON.stringify(normal)],
    ['沒有助攻時是 null', pen.assist === null, String(pen.assist)],
    ['對不上我方球員庫時仍給名字,code 是 null,不編一個 code',
      pen.scorer === '客隊替補' && pen.scorerCode === null, JSON.stringify(pen)],
    ['沒有進球事件時回空陣列,不是 null', namedGoals([], H, A, 'HOM', 'AWY').length === 0, ''],
  ];

  // 真實資料也要照同一套規則:目前見過的代碼只有 G/P/O,多出來的一定要先核對過再放行
  const store = join(ROOT, 'web', 'data', 'official.json');
  if (existsSync(store)) {
    /* 只驗 final 的場次 —— 進行中的比賽官方事件是流式進來的,剛進的球
       射手欄可能晚幾分鐘才補上(2026-08-29 LIV|NFO 進行中實際踩到:
       0:1 那顆 scorer 還是 null,測試假紅)。暫態不是資料錯。 */
    const live = Object.values(JSON.parse(readFileSync(store, 'utf8')).matches ?? {})
      .filter(m => m.final)
      .flatMap(m => m.goals ?? []);
    const seen = [...new Set(live.map(x => x.kindRaw))].filter(Boolean).sort();
    cases.push(
      ['正式資料裡沒有沒核對過的子代碼', seen.every(k => ['G', 'P', 'O'].includes(k)), seen.join()],
      ['正式資料每一顆進球都查得到射手', live.every(x => x.scorer), `${live.filter(x => !x.scorer).length} 顆查不到`],
    );
  }

  let fail = 0;
  for (const [name, pass, detail] of cases) {
    console.log(`  ${pass ? '✔' : '✗'} ${name}${pass || !detail ? '' : ` —— ${detail}`}`);
    if (!pass) fail++;
  }
  return fail;
}

/* 隊名對照。踩過的雷:openfootball 在 2018-19 寫 "Manchester United"、
   2020-21 起改寫 "Manchester United FC",對照不到就被 tolerant 模式靜靜吞掉,
   曼聯的歷來交手因此少了兩季,而畫面上完全看不出來。
   所以這裡把「同一支隊的各種寫法」直接列出來當測資。 */
function checkTeamNames(T) {
  const same = [
    ['MUN', ['Manchester United', 'Manchester United FC', 'Man Utd', 'Man United']],
    ['MCI', ['Manchester City', 'Manchester City FC', 'Man City']],
    ['BOU', ['AFC Bournemouth', 'Bournemouth', 'Bournemouth FC']],
    ['BHA', ['Brighton & Hove Albion', 'Brighton & Hove Albion FC', 'Brighton and Hove Albion', 'Brighton']],
    ['NFO', ['Nottingham Forest', 'Nottingham Forest FC', "Nott'm Forest"]],
    ['TOT', ['Tottenham Hotspur', 'Tottenham Hotspur FC', 'Spurs', 'Tottenham']],
    ['WHU', ['West Ham United', 'West Ham United FC', 'West Ham']],
    ['WOL', ['Wolverhampton Wanderers', 'Wolverhampton Wanderers FC', 'Wolves']],
  ];
  const bad = [];
  for (const [code, names] of same) {
    for (const n of names) if (T.codeOf(n) !== code) bad.push(`${n} → ${T.codeOf(n)}(應為 ${code})`);
  }
  /* 賠率來源(football-data.co.uk)自己有一份隊名對照表。
     兩份對照表遲早會走鐘,所以這裡直接拿它的 27 個隊名去打 codeOf ——
     哪天有一邊漏了新球隊,這條會先叫。 */
  const fdBad = Object.entries(FD_NAMES).filter(([n, c]) => T.codeOf(n) !== c)
    .map(([n, c]) => `${n} → ${T.codeOf(n)}(應為 ${c})`);
  // 反向:不在名冊裡的球隊必須回 null,不能被寬鬆比對硬湊給某一隊
  const gone = ['Watford FC', 'Norwich City', 'West Bromwich Albion FC', 'Cardiff City', 'Huddersfield Town'];
  const wrong = gone.filter(n => T.codeOf(n) !== null).map(n => `${n} → ${T.codeOf(n)}`);

  const cases = [
    [`同一隊的 ${same.reduce((a, x) => a + x[1].length, 0)} 種寫法都對得上`, bad.length === 0, bad.slice(0, 3).join(' / ')],
    [`賠率來源的 ${Object.keys(FD_NAMES).length} 個隊名 codeOf 也認得`, fdBad.length === 0, fdBad.slice(0, 3).join(' / ')],
    ['已降級、名冊裡沒有的球隊回 null,不會硬湊', wrong.length === 0, wrong.join(' / ')],
  ];
  let fail = 0;
  for (const [name, pass, detail] of cases) {
    console.log(`  ${pass ? '✔' : '✗'} ${name}${pass || !detail ? '' : ` —— ${detail}`}`);
    if (!pass) fail++;
  }
  return fail;
}

/* 兩隊對照條(core.js 的 versus)。
   這個元件踩過兩次雷,兩次都是「圖跟字互相矛盾」:
     1. 「越低越好」的項目沒取倒數,第 16 名的條比第 5 名長;
     2. 取了倒數之後,值是 0 的那一邊變成 1/0,把對面壓成一根針。
   兩次都是眼睛看出來的,那就把它變成算得出來的 —— 直接讀元件吐出的
   width 百分比,檢查它跟 ▲ 標的方向一致。

   core.js 是給瀏覽器用的,模組載入時會綁一個 keydown。這裡補一個最小的
   document 樁就能在 Node 裡載入真正的元件 —— 抄一份到測試裡是沒有意義的,
   抄本不會跟著壞。 */
/* 跨聯賽連結:站在西甲時,總覽頁連到英超的場次必須真的是英超。
   link() 對 league 的三種寫法(沒給／明確 pl／明確別的)意思不同,這裡把三種都釘住。
   location 在 Node 裡沒有,補一個只有 search 的樁 —— league() 只讀這個。 */
async function checkLinks() {
  globalThis.document ??= { addEventListener() {} };
  const V = await import('../web/assets/js/core.js');
  const at = search => { globalThis.location = { search, hash: '' }; };
  const cases = [];
  at('?league=es1');
  cases.push(['站在西甲,沒給 league 就繼承 es1', V.link('teams') === 'teams.html?league=es1', V.link('teams')]);
  cases.push(['站在西甲,明確給 pl 就是英超,網址不帶 league', V.link('analysis', { id: 'x', league: 'pl' }) === 'analysis.html?id=x', V.link('analysis', { id: 'x', league: 'pl' })]);
  cases.push(['站在西甲,明確給 en2 照給', V.link('teams', { league: 'en2' }) === 'teams.html?league=en2', V.link('teams', { league: 'en2' })]);
  at('');
  cases.push(['站在英超,明確給 pl 也不帶 league', V.link('index', { league: 'pl' }) === 'index.html', V.link('index', { league: 'pl' })]);
  cases.push(['站在英超,沒給 league 就是英超', V.link('index') === 'index.html', V.link('index')]);
  delete globalThis.location;
  // 總覽頁不准再用「pl 就不給」那種寫法
  const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-overview.js'), 'utf8');
  cases.push(['總覽頁的連結一律明講聯賽', !/lg === 'pl' \? (null|C\.link)/.test(src), '']);
  let fail = 0;
  for (const [name, pass, detail] of cases) {
    console.log(`  ${pass ? '✔' : '✗'} ${name}${pass || !detail ? '' : ` —— 得到 ${detail}`}`);
    if (!pass) fail++;
  }
  return fail;
}

/* CI 失敗通知的判定(notify-ci.yml 內嵌的 github-script,2026-10-06)。

   2026-10-05 20:18 UTC 的排程部署(#610):deploy 與 ignition-watch 兩個 job 從頭到尾沒有 runner 領走
   (「The job was not acquired by Runner of type hosted even after multiple attempts」,沒有 step、沒有 log)。
   呼叫端傳進來的 needs 結論是 `abandoned` —— 不是 failure、也不是 cancelled,而判定寫成
   「failure 或 cancelled 才算紅」。結果:整個 run 標紅、站沒部署,**通知自己報 success、一張 Issue 都沒開**。
   這支通知存在的理由就是「紅了不能靜靜過去」,卻被一個沒列進清單的結論值繞過去 ——
   失敗通知自己的失敗,是最安靜的一種。

   測的是**真的執行那段內嵌腳本**(從 YAML 抽出來、餵假的 github / context):掃字串守不住「判定對不對」——
   既有那幾條只掃字串的斷言,#610 當天全是綠的(負向對照:把舊的黑名單貼回去,它們一條都沒紅,
   紅的全是這一節)。第一組 fixture 是 #610 當天 job log 裡逐字的 RESULTS。 */
async function checkNotifyVerdict() {
  const results = [];
  const ok = (name, pass, detail = '') => results.push([name, !!pass, detail]);

  const lines = readFileSync(join(ROOT, '..', '.github', 'workflows', 'notify-ci.yml'), 'utf8').split('\n');
  const head = lines.findIndex(l => /^\s*script: \|\s*$/.test(l));
  let src = null;
  if (head >= 0) {
    const rest = lines.slice(head + 1);
    const first = rest.find(l => l.trim() !== '') ?? '';
    const indent = first.length - first.trimStart().length;
    const body = [];
    for (const l of rest) {
      if (l.trim() === '') { body.push(''); continue; }
      if (l.length - l.trimStart().length < indent) break;
      body.push(l.slice(indent));
    }
    src = body.join('\n');
  }
  ok('抽得出內嵌腳本(`script: |` 區塊)', src && /const key = process\.env\.KEY/.test(src));

  if (src) {
    const AsyncFn = Object.getPrototypeOf(async () => {}).constructor;
    const exec = new AsyncFn('github', 'context', 'core', 'process', src);
    const run = async ({ needs, existing = null, jobs = [], jobsThrow = false }) => {
      const rec = { created: [], comments: [], closed: [], warnings: [] };
      const github = {
        paginate: async () => { if (jobsThrow) throw new Error('boom'); return jobs; },
        rest: {
          actions: { listJobsForWorkflowRun() {} },
          issues: {
            listForRepo: async () => ({ data: existing ? [existing] : [] }),
            create: async a => { rec.created.push(a); return { data: { number: 99 } }; },
            createComment: async a => { rec.comments.push(a); },
            update: async a => { if (a.state === 'closed') rec.closed.push(a); },
          },
        },
      };
      const context = { repo: { owner: 'o', repo: 'r' }, serverUrl: 'https://github.com', runId: 1, ref: 'refs/heads/x' };
      const core = { warning: m => rec.warnings.push(m) };
      /* 腳本丟例外也要變成一條紅的斷言,不可以讓整支 test.mjs 當掉(當掉的話只剩一段堆疊、沒有 ✗ 可數) */
      try { await exec(github, context, core, { env: { KEY: 'epl-live', RESULTS: JSON.stringify(needs) } }); }
      catch (e) { rec.threw = e.message; }
      return rec;
    };
    const J = (build, tests, deploy, watch) => ({
      build: { result: build, outputs: { pages_enabled: 'true' } },
      'game-tests': { result: tests, outputs: {} },
      deploy: { result: deploy, outputs: {} },
      'ignition-watch': { result: watch, outputs: {} },
    });
    // Actions API 對沒領到 runner 的 job 的寫法(2026-10-05 實測:steps 是空的、conclusion 是 cancelled)
    const stepsOk = [{ name: 'x', conclusion: 'success' }];
    const jobs610 = [
      { name: 'build', conclusion: 'success', steps: stepsOk },
      { name: 'game-tests', conclusion: 'success', steps: stepsOk },
      { name: 'ignition-watch', conclusion: 'cancelled', steps: [] },
      { name: 'deploy', conclusion: 'cancelled', steps: [] },
      { name: 'notify / notify', conclusion: null, steps: [] },
    ];
    const needs610 = J('success', 'success', 'abandoned', 'abandoned');   // #610 當天 log 裡逐字的 RESULTS

    const r610 = await run({ needs: needs610, jobs: jobs610 });
    const issue = r610.created[0] ?? {};
    ok('#610 的 needs(deploy / ignition-watch = abandoned)要開一張 Issue', r610.created.length === 1, `開了 ${r610.created.length} 張`);
    ok('…標題帶呼叫端,內文兩個 job 都列、講明 abandoned 不是程式或測試紅',
      /epl-live/.test(issue.title ?? '') && /deploy/.test(issue.body ?? '') && /ignition-watch/.test(issue.body ?? '')
      && /abandoned/.test(issue.body ?? '') && /不是程式或測試紅/.test(issue.body ?? ''));
    ok('…標籤是 ci-failure + ci:<key>(幾支 workflow 不會互相關掉對方的 Issue)',
      JSON.stringify(issue.labels) === JSON.stringify(['ci-failure', 'ci:epl-live']));

    for (const v of ['failure', 'cancelled', 'abandoned', 'some-future-value']) {
      const r = await run({ needs: J('success', 'success', v, 'success'), jobs: jobs610 });
      ok(`結論 ${v}${v === 'some-future-value' ? '(沒見過的值,白名單寫法才會紅)' : ''} 算紅 → 開 Issue`,
        r.created.length === 1, `開了 ${r.created.length} 張`);
    }

    const rSkip = await run({ needs: J('success', 'success', 'skipped', 'skipped') });
    ok('success / skipped 不算紅(Pages 沒開時 deploy 是 skipped)→ 不開、不留言、不關',
      rSkip.created.length + rSkip.comments.length + rSkip.closed.length === 0);

    const open = { number: 7 };
    const rBack = await run({ needs: J('success', 'success', 'success', 'success'), existing: open });
    ok('全綠且有未關的 Issue → 留言「已恢復」並關掉',
      rBack.comments.length === 1 && /已恢復/.test(rBack.comments[0].body) && rBack.closed.length === 1 && rBack.created.length === 0);

    const rAgain = await run({ needs: needs610, jobs: jobs610, existing: open });
    ok('又紅了且已有未關的 Issue → 留言、不重複開',
      rAgain.comments.length === 1 && /又紅了/.test(rAgain.comments[0].body) && rAgain.created.length === 0 && rAgain.closed.length === 0);

    const rBlind = await run({ needs: needs610, jobsThrow: true });
    ok('讀不到逐步結果(jobs API 丟例外)時仍開 Issue,只報 job 層的結論(通知不可以被加分項帶走)',
      rBlind.created.length === 1 && rBlind.warnings.length === 1 && /abandoned/.test(rBlind.created[0].title),
      rBlind.threw ? `腳本丟了例外:${rBlind.threw}` : `開了 ${rBlind.created.length} 張・警告 ${rBlind.warnings.length} 則`);
    ok('任何一種輸入腳本都不丟例外', ![r610, rSkip, rBack, rAgain, rBlind].some(r => r.threw),
      [r610, rSkip, rBack, rAgain, rBlind].filter(r => r.threw).map(r => r.threw).join(';'));
  }

  let fail = 0;
  for (const [name, pass, detail] of results) {
    console.log(`  ${pass ? '✔' : '✗'} ${name}${pass || !detail ? '' : ` —— ${detail}`}`);
    if (!pass) fail++;
  }
  return fail;
}

/* 盃賽頁預設停在哪一個賽事(core.js 的 defaultCup)。

   使用者的回報是「目前沒有盃賽賽果」—— 而聯賽盃第三輪的五個終場比分其實都在,
   只是這一頁寫死開在歐冠,而歐冠昨晚那六場當時還沒抓到賽果。

   **第一版改成「離現在最近的一場比賽」,實測沒有用**:兩個賽事昨晚都有 19:00 UTC
   的場次,差距一模一樣,平手退回第一個 = 歐冠 = 原樣。所以這裡把那個平手case
   釘死 —— 只驗「最後結果是 eflcup」的話,第一版也會過。 */
async function checkCupDefault() {
  globalThis.document ??= { addEventListener() {} };
  const V = await import('../web/assets/js/core.js');
  const at = iso => Date.parse(iso);
  // 昨晚的真實形狀:兩邊都有 19:00 開球,但只有聯賽盃那邊 played
  const ucl = { leagueMatches: [
    { kickoff: '2026-09-08T16:45:00Z', played: false, status: 'SCHEDULED' },
    { kickoff: '2026-09-08T19:00:00Z', played: false, status: 'SCHEDULED' },
    { kickoff: '2026-09-09T16:45:00Z', played: false, status: 'SCHEDULED' },
  ] };
  const efl = { rounds: [{ matches: [
    { kickoff: '2026-09-08T18:45:00Z', played: true, state: 'FT' },
    { kickoff: '2026-09-08T19:00:00Z', played: true, state: 'FT' },
  ] }] };
  const ents = (u = ucl, e = efl) => [{ key: 'ucl', node: u }, { key: 'eflcup', node: e }];
  const morningAfter = at('2026-09-09T02:40:00Z');

  const cases = [
    ['聯賽盃之夜的隔天早上,預設停在聯賽盃(有賽果的那一個)',
      V.defaultCup(morningAfter, ents()) === 'eflcup', V.defaultCup(morningAfter, ents())],
    /* 這一條是第一版會紅的那一條:兩邊最近的一場都是 9/8 19:00,「離現在最近」分不出來 */
    ['兩邊最近的一場開球時間相同時,仍然分得出誰有賽果',
      Math.min(...V.matchMoments(ucl).map(m => Math.abs(morningAfter - m.t)))
        === Math.min(...V.matchMoments(efl).map(m => Math.abs(morningAfter - m.t)))],
    ['歐冠的賽果落地之後,平手就回到歐冠(使用者指定的分頁順序)',
      V.defaultCup(at('2026-09-09T06:00:00Z'), ents(
        { leagueMatches: ucl.leagueMatches.map(m => m.kickoff.startsWith('2026-09-08')
          ? { ...m, played: true, status: 'FINISHED' } : m) })) === 'ucl'],
    ['有場次進行中的賽事最優先(兩家的旗標寫法不同,都要認)',
      V.defaultCup(morningAfter, ents(
        { leagueMatches: [{ kickoff: '2026-09-09T02:00:00Z', played: false, status: 'IN_PLAY' }] })) === 'ucl'],
    ['都還沒踢過就比誰的下一場比較快開賽',
      V.defaultCup(at('2026-09-01T00:00:00Z'), [
        { key: 'ucl', node: { leagueMatches: [{ kickoff: '2026-09-30T19:00:00Z', played: false }] } },
        { key: 'eflcup', node: { rounds: [{ matches: [{ kickoff: '2026-09-02T19:00:00Z', played: false }] }] } },
      ]) === 'eflcup'],
    /* 足總盃 2026-27 要等十一月才發布,本季那一格是空的 —— 空的不能被選中,
       也不能讓整個判斷回傳 null(那會讓分頁一個都沒選上) */
    ['沒有本季資料的賽事不會被選中',
      V.defaultCup(morningAfter, [{ key: 'facup', node: undefined }, { key: 'eflcup', node: efl }]) === 'eflcup'],
    ['三個都沒有資料時退回第一個,不回 null',
      V.defaultCup(morningAfter, [{ key: 'ucl', node: null }, { key: 'facup', node: undefined }]) === 'ucl'],
    /* rounds 上有 firstKickoff / lastKickoff,收集時不能把它們當成場次 */
    ['收集場次只認鍵名剛好是 kickoff 的,不誤收 firstKickoff / lastKickoff',
      V.matchMoments({ rounds: [{ firstKickoff: '2026-01-01T00:00:00Z', lastKickoff: '2026-01-02T00:00:00Z',
        matches: [{ kickoff: '2026-01-01T12:00:00Z', played: true }] }] }).length === 1],
  ];

  let fail = 0;
  for (const [name, pass, detail] of cases) {
    console.log(`  ${pass ? '✔' : '✗'} ${name}${pass || !detail ? '' : ` —— 得到 ${detail}`}`);
    if (!pass) fail++;
  }
  return fail;
}

/* 歐冠聯賽階段預設停在哪一輪(core.js 的 defaultMatchday,2026-09-12)。

   使用者的回報是「完全看不到小組賽比完的比分」:第 1 輪 18 場 9/10 踢完,
   原本的規則「還沒踢完的最小輪次」把頁面直接跳到 10/13 的第 2 輪,而且沒有切換鈕。
   跟 defaultCup 那一課一樣,**平手 case 要單獨釘**:只驗「9/12 回第 1 輪」的話,
   一個寫成「離最近的一場最近」而不管有沒有賽果的版本也會過。 */
async function checkMatchdayDefault() {
  globalThis.document ??= { addEventListener() {} };
  const V = await import('../web/assets/js/core.js');
  /* 盃賽輪次名(2026-11-17):整站原本直接印 FotMob 的英文。見過的翻,沒見過的照原樣 */
  const stageCases = [];
  {
    const z = V.cupStageZh;
    stageCases.push(['盃賽輪次:Round N / 八強 / 四強 / 決賽 翻成中文,沒見過的照上游原樣', z('Round 4') === '第 4 輪' && z('Quarter-Finals') === '八強' && z('Semi-Finals') === '四強'
      && z('Final') === '決賽' && z('Preliminary Round') === 'Preliminary Round' && z(null) == null]);
    const cupJs = ['page-cups.js', 'page-overview.js', 'page-cup-match.js']
      .map(f => readFileSync(join(ROOT, 'web/assets/js', f), 'utf8')).join('\n');
    stageCases.push(['盃賽頁、總覽、盃賽單場頁印輪次都經過 cupStageZh(不直接印上游英文)',
      !/C\.esc\((?:round|champ|r|first)\.(?:stage|nextStage|lastPlayedStage|out)\)/.test(cupJs)]);
  }
  /* 圖表在手機上要換小畫布(2027-01-02):照 1000 寬畫再整張縮小,刻度的字只剩 3.8px。
     真的拿手機寬度各畫一次,量畫布寬與最小的字;桌機的畫布不准跟著變小。 */
  {
    const was = globalThis.innerWidth;
    const rows = [...Array(38)].map((_, i) => ({ round: i + 1, rps: 0.2 + (i % 5) / 50, games: 10, hitRate: 0.5 }));
    const draw = () => ({
      散點: V.scatter([{ x: 1, y: 1, code: 'A' }, { x: 2, y: 3, code: 'B' }], { w: 560, h: 460 }),
      校準: V.calibrationChart([{ n: 5, predicted: 0.4, actual: 0.5 }], { w: 520, h: 520 }),
      逐輪: V.roundChart(rows, { baseline: 0.22 }),
      Elo: V.eloTrend([{ r: 1500, date: '2026-08-01' }, { r: 1520, date: '2026-09-01' }]),
    });
    // 手機卡片內寬約 328px;字在畫面上的大小 = font-size × 328 ÷ 畫布寬
    const tiny = o => Object.entries(o).filter(([, svg]) => {
      const w = +svg.match(/viewBox="0 0 (\d+)/)[1];
      return Math.min(...[...svg.matchAll(/font-size="([\d.]+)"/g)].map(m => +m[1])) * 328 / w < 9;
    }).map(([k]) => k);
    globalThis.innerWidth = 390;
    const phone = tiny(draw());
    globalThis.innerWidth = 1280;
    const desk = Object.values(draw()).map(v => +v.match(/viewBox="0 0 (\d+)/)[1]);
    if (was === undefined) delete globalThis.innerWidth; else globalThis.innerWidth = was;
    stageCases.push([`圖表在手機上的字不小於 9px${phone.length ? `(太小:${phone.join('、')})` : ''}`, phone.length === 0]);
    stageCases.push(['圖表在桌機維持原本的畫布', desk.join() === '560,520,1000,760']);
    const mv = readFileSync(join(ROOT, 'web/assets/js/model-view.js'), 'utf8');
    stageCases.push(['模型頁的「模型 vs 市場」圖也走 chartBox', /function vsChart[\s\S]{0,120}C\.chartBox\(/.test(mv)]);
  }
  const at = iso => Date.parse(iso);
  const md1 = [
    { matchday: 1, kickoff: '2026-09-08T16:45:00Z', played: true, status: 'FINISHED' },
    { matchday: 1, kickoff: '2026-09-10T19:00:00Z', played: true, status: 'FINISHED' },
  ];
  const md2 = [
    { matchday: 2, kickoff: '2026-10-13T16:45:00Z', played: false, status: 'TIMED' },
    { matchday: 2, kickoff: '2026-10-14T19:00:00Z', played: false, status: 'TIMED' },
  ];
  const all = [...md1, ...md2];
  const cases = [
    ['第 1 輪剛踢完兩天、第 2 輪一個月後:停在第 1 輪(讀者要看的是剛踢完的比分)',
      V.defaultMatchday(at('2026-09-12T02:00:00Z'), all) === 1, V.defaultMatchday(at('2026-09-12T02:00:00Z'), all)],
    ['第 2 輪開踢前一天:停在第 2 輪',
      V.defaultMatchday(at('2026-10-12T12:00:00Z'), all) === 2, V.defaultMatchday(at('2026-10-12T12:00:00Z'), all)],
    /* 平手:最後一場完賽距今 = 下一場開賽距今。有賽果的那一輪要贏 —— 這一條就是釘平手的 */
    ['最後一場完賽與下一場開賽離現在一樣遠時,有賽果的那一輪贏',
      V.defaultMatchday(at('2026-09-26T19:00:00Z'), [
        { matchday: 1, kickoff: '2026-09-20T19:00:00Z', played: true },
        { matchday: 2, kickoff: '2026-10-02T19:00:00Z', played: false },
      ]) === 1],
    ['有場次進行中的那一輪最優先(即使另一輪剛踢完)',
      V.defaultMatchday(at('2026-10-13T17:30:00Z'), [
        ...md1, { matchday: 2, kickoff: '2026-10-13T16:45:00Z', played: false, status: 'IN_PLAY' },
      ]) === 2],
    ['整季都還沒踢:停在最先開踢的那一輪', V.defaultMatchday(at('2026-09-01T00:00:00Z'), md2) === 2],
    ['整季都踢完了:停在最後踢完的那一輪',
      V.defaultMatchday(at('2027-06-01T00:00:00Z'), all.map(m => ({ ...m, played: true, status: 'FINISHED' }))) === 2],
    ['沒有任何開球時間就回 null,讓呼叫端自己退路',
      V.defaultMatchday(at('2026-09-12T00:00:00Z'), [{ matchday: 1, played: false }]) === null],
    ['空陣列回 null', V.defaultMatchday(at('2026-09-12T00:00:00Z'), []) === null],
  ];
  /* 畫面那一端:每一輪都要有入口,而且舊規則不准留著 */
  const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'ucl-view.js'), 'utf8');
  cases.push(
    ['歐冠賽程區走 core.js 的 defaultMatchday(不自己再寫一套規則)', /C\.defaultMatchday\(/.test(src)],
    ['每一輪都有切換鈕(data-md)—— 東西在但沒有按鈕那一族', /data-md=/.test(src) && /\[data-md\]/.test(src)],
    ['舊規則「還沒踢完的最小輪次」已經拿掉', !/Math\.min\(\.\.\.open\)/.test(src)],
  );
  cases.push(...stageCases);
  let fail = 0;
  for (const [name, pass, detail] of cases) {
    console.log(`  ${pass ? '✔' : '✗'} ${name}${pass || detail === undefined ? '' : ` —— 得到 ${detail}`}`);
    if (!pass) fail++;
  }
  return fail;
}

/* FPL 官方 API 補賽果(2026-10-19,使用者回報「比賽頁 接下來比賽日期錯誤」)。
   坑:補賽果只看 `live.json` 的當前輪,openfootball 落後超過一輪時中間那一輪永遠補不到 ——
   第 6 輪十場 10/10~12 踢完,10/19 首頁「接下來的比賽」最前面還掛著它們(「已開賽・等待資料」)。
   守:① 非當前輪的已完賽場次會從 `seasonFixtures` 補上;② 上游已有的比分不被覆寫;③ 沒完賽的不補;
   ④ 同一場兩份都有時,當前輪那一份贏(它比較新);⑤ 示範資料不補;⑥ 開球時間涵蓋整季;
   ⑦ 抓取端真的有抓整季那一份(掃原始碼,剝註解)。 */
async function checkLiveFill() {
  const { fillFromLive, liveKickoffs } = await import('./lib/live-fill.mjs');
  const mk = () => [
    { home: 'ARS', away: 'LEE', round: 6, played: false, fh: null, fa: null },
    { home: 'LIV', away: 'MCI', round: 6, played: true, fh: 9, fa: 9 },           // 上游已經有(故意寫怪比分,看有沒有被覆寫)
    { home: 'EVE', away: 'CHE', round: 7, played: false, fh: null, fa: null },
    { home: 'TOT', away: 'COV', round: 7, played: false, fh: null, fa: null },
  ];
  const live = {
    source: 'fpl-api', demo: false, round: 7,
    fixtures: [
      { key: 'EVE|CHE', kickoff: '2026-10-17T11:30:00Z', finished: true, hs: 0, as: 2 },
      { key: 'TOT|COV', kickoff: '2026-10-19T19:00:00Z', finished: false, hs: null, as: null },
    ],
    seasonFixtures: [
      { key: 'ARS|LEE', event: 6, kickoff: '2026-10-10T11:30:00Z', finished: true, hs: 2, as: 1 },
      { key: 'LIV|MCI', event: 6, kickoff: '2026-10-11T15:30:00Z', finished: true, hs: 0, as: 3 },
      { key: 'EVE|CHE', event: 7, kickoff: '2026-10-17T11:00:00Z', finished: true, hs: 1, as: 1 },   // 舊的一份,當前輪那份要贏
      { key: 'TOT|COV', event: 7, kickoff: '2026-10-19T19:00:00Z', finished: false, hs: null, as: null },
    ],
  };
  const m1 = mk(); const filled = fillFromLive(m1, live);
  const by = k => m1.find(m => `${m.home}|${m.away}` === k);
  const m2 = mk(); const none = fillFromLive(m2, { ...live, demo: true });
  const ko = liveKickoffs(live);
  const src = readFileSync(join(ROOT, 'scripts', 'lib', 'live.mjs'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const cases = [
    ['非當前輪(第 6 輪)的已完賽場次從整季那一份補上', by('ARS|LEE').played && by('ARS|LEE').fh === 2 && by('ARS|LEE').fa === 1, JSON.stringify(by('ARS|LEE'))],
    ['上游已經有的比分不被覆寫', by('LIV|MCI').fh === 9 && by('LIV|MCI').fa === 9, JSON.stringify(by('LIV|MCI'))],
    ['同一場兩份都有時,當前輪那一份贏(0-2,不是整季那份的 1-1)', by('EVE|CHE').fh === 0 && by('EVE|CHE').fa === 2, JSON.stringify(by('EVE|CHE'))],
    ['沒完賽的不補', !by('TOT|COV').played],
    ['補了哪幾場有回報(兩場)', filled.length === 2, filled.length],
    ['示範資料不補', none.length === 0 && !m2[0].played],
    ['開球時間涵蓋整季,同一場以當前輪那一份為準', ko.get('ARS|LEE') === '2026-10-10T11:30:00Z' && ko.get('EVE|CHE') === '2026-10-17T11:30:00Z', [...ko].join(' ')],
    ['抓取端真的有抓整季那一份(/fixtures/ 不帶 event,寫進 seasonFixtures)', src.includes('`${API}/fixtures/`') && src.includes('seasonFixtures')],
  ];
  let fail = 0;
  for (const [name, pass, detail] of cases) {
    console.log(`  ${pass ? '✔' : '✗'} ${name}${pass || detail === undefined ? '' : ` —— 得到 ${detail}`}`);
    if (!pass) fail++;
  }
  return fail;
}

/* 中止 / 延期 / 取消(2026-10-19,查「其他聯賽有沒有同樣的漏洞」時發現)。
   坑:FotMob 標 `cancelled` 的比賽原本在補比分時直接跳過,賽程上它只是「沒有比分」——
   西甲 RAY–ATH 10/10 中止,九天後還排在首頁「接下來的比賽」第一個、寫「已開賽・等待資料」。
   守:① 補比分時把狀態記到比賽上(Ab → abandoned、P… → postponed、其他 → cancelled),已有比分的不動;
   ② `scheduleState` 對它回 suspended(不是 awaiting —— 實時戰況頁不該把它當成「等賽果」);
   ③ 三個聯賽 build 的 slimMatch 都把 status 帶出去(白名單式,漏一個就靜靜消失);
   ④ 首頁「接下來的比賽」排除它,而且另外一行講出來。 */
async function checkSuspended() {
  globalThis.document ??= { addEventListener() {} };
  const { fotmobBackfill } = await import('./lib/league-matches.mjs');
  const V = await import('../web/assets/js/core.js');
  const ms = [
    { home: 'RAY', away: 'ATH', played: false, fh: null, fa: null },
    { home: 'GET', away: 'RAY', played: false, fh: null, fa: null },
    { home: 'BAR', away: 'RMA', played: true, fh: 2, fa: 1 },
    { home: 'SEV', away: 'BET', played: false, fh: null, fa: null },
    { home: 'ALA', away: 'MAL', played: false, fh: null, fa: null, date: '2026-10-25', kickoff: null },
  ];
  const r = fotmobBackfill(ms, { season: '2026-27', matches: [
    { home: 'RAY', away: 'ATH', finished: true, cancelled: true, score: [0, 0], reason: 'Ab' },
    { home: 'GET', away: 'RAY', finished: false, cancelled: true, score: null, reason: 'PPD' },
    { home: 'BAR', away: 'RMA', finished: true, cancelled: true, score: [2, 1], reason: 'Can' },
    { home: 'SEV', away: 'BET', finished: true, cancelled: false, score: [1, 0], reason: 'FT' },
    { home: 'ALA', away: 'MAL', finished: true, cancelled: false, score: [1, 1], reason: 'FT', date: '2026-10-23', utcTime: '2026-10-23T19:00:00Z' },
  ] }, { season: '2026-27' });
  const by = k => ms.find(m => `${m.home}|${m.away}` === k);
  /* 給了 zone:FotMob 的 UTC 換成當地時間(2026-10-31,法甲那條「柏林的兩種偏移」10-26 與 10-31 兩次擋部署的根因)。
     一場沒有開球時間的補比分(15:00Z → 16:00+01:00)、一場改期到深夜(23:30Z 是當地隔天 00:30) */
  const mz = [
    { home: 'NAN', away: 'LYO', played: false, fh: null, fa: null, date: '2026-11-01', kickoff: null },
    { home: 'PSG', away: 'OM', played: false, fh: null, fa: null, date: '2026-08-29', kickoff: null },
  ];
  fotmobBackfill(mz, { season: '2026-27', matches: [
    { home: 'NAN', away: 'LYO', finished: true, cancelled: false, score: [0, 0], reason: 'FT', date: '2026-11-01', utcTime: '2026-11-01T15:00:00Z' },
    { home: 'PSG', away: 'OM', finished: true, cancelled: false, score: [2, 0], reason: 'FT', date: '2026-08-30', utcTime: '2026-08-30T23:30:00Z' },
  ] }, { season: '2026-27', zone: { summer: '+02:00', winter: '+01:00' } });
  const bz = k => mz.find(m => `${m.home}|${m.away}` === k);
  const now = Date.parse('2026-10-19T12:00:00Z');
  const srcOf = f => readFileSync(join(ROOT, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const idx = srcOf('web/assets/js/page-index.js');
  const cases = [
    ['中止(Ab)記成 abandoned,而且沒有被當成 0-0 的比分', by('RAY|ATH').status === 'abandoned' && !by('RAY|ATH').played, JSON.stringify(by('RAY|ATH'))],
    ['延期(P…)記成 postponed', by('GET|RAY').status === 'postponed', by('GET|RAY').status],
    ['已經有比分的不動(不加 status、比分不變)', !by('BAR|RMA').status && by('BAR|RMA').fh === 2, JSON.stringify(by('BAR|RMA'))],
    ['正常完賽的照樣補比分', by('SEV|BET').played && by('SEV|BET').fh === 1 && r.filled === 2, JSON.stringify(by('SEV|BET'))],
    /* 2026-10-24 #682/#683:改期提前的比賽,主來源日期還在未來 → 補完又被「基準日之後當未賽」清掉 */
    ['改期的比賽補比分時日期與開球跟著 FotMob(ALA–MAL 10/25 → 10/23)',
      by('ALA|MAL').played && by('ALA|MAL').date === '2026-10-23' && by('ALA|MAL').kickoff === '2026-10-23T19:00:00Z', JSON.stringify(by('ALA|MAL'))],
    ['給了 zone 時 FotMob 補的開球換成當地時間(不留 UTC 的 Z)',
      bz('NAN|LYO').kickoff === '2026-11-01T16:00:00+01:00', JSON.stringify(bz('NAN|LYO'))],
    ['深夜開球的日期跟著當地日期走(23:30Z = 當地隔天 01:30+02:00)',
      bz('PSG|OM').kickoff === '2026-08-31T01:30:00+02:00' && bz('PSG|OM').date === '2026-08-31', JSON.stringify(bz('PSG|OM'))],
    ['三支 build 補 FotMob 賽果時都給了 zone',
      /zone: L\.timezone/.test(srcOf('scripts/lib/build-league.mjs')) && /zone: LONDON/.test(srcOf('scripts/build-championship.mjs'))
        && /zone: MADRID/.test(srcOf('scripts/build-laliga.mjs'))],
    ['西甲 / 英冠 build 把未來場次清成未賽時,暫定旗標一起清',
      ['scripts/build-laliga.mjs', 'scripts/build-championship.mjs', 'scripts/lib/build-league.mjs'].every(f => /m\.date > AS_OF && m\.played\)[\s\S]{0,160}delete m\.scoreProvisional/.test(srcOf(f)))],
    ['scheduleState 對中止的比賽回 suspended(不是 awaiting)',
      V.scheduleState({ played: false, status: 'abandoned', kickoff: '2026-10-10T12:00:00Z' }, now).phase === 'suspended'],
    ['沒有 status 的未賽、開球已過的仍然是 awaiting(行為沒被改到)',
      V.scheduleState({ played: false, kickoff: '2026-10-10T12:00:00Z' }, now).phase === 'awaiting'],
    ['三個聯賽 build 的 slimMatch 都把 status 帶出去',
      ['scripts/build-laliga.mjs', 'scripts/build-championship.mjs', 'scripts/lib/build-league.mjs'].every(f => srcOf(f).includes('if (m.status) out.status = m.status;'))],
    /* 「接下來的比賽」那張卡 2026-11-07 併掉了(跟開賽倒數講同一件事),中止 / 延期那一行搬到比賽現況(live-board.js):
       倒數用的 upcoming 由 scheduleState 篩(中止的回 suspended,不會進倒數),另外一行講出來 */
    ['聯賽頁的開賽倒數排除中止 / 延期,而且另外一行講出來', (() => {
      const lb = readFileSync(join(ROOT, 'web', 'assets', 'js', 'live-board.js'), 'utf8');
      return lb.includes("phased.filter(x => x.s.phase === 'upcoming')") && lb.includes('fixtures.filter(f => C.isSuspended(f))')
        && lb.includes('C.SUSPENDED_ZH[f.status]');
    })()],
  ];
  let fail = 0;
  for (const [name, pass, detail] of cases) {
    console.log(`  ${pass ? '✔' : '✗'} ${name}${pass || detail === undefined ? '' : ` —— 得到 ${detail}`}`);
    if (!pass) fail++;
  }
  return fail;
}

/* 折疊式表格(2026-09-12,使用者選的做法):視窗放不下時依優先序收欄。
   決策是純函式 foldPlan(量寬度那一層在 DOM,測不到),這裡守規則本身;
   再用正則守「兩張會放不下的表真的標了 fold」與「元件真的有收欄那條路」。
   寬度用 1200px 視窗實際量到的數字(英超球員總表)。 */
async function checkFoldPlan() {
  globalThis.document ??= { addEventListener() {} };
  const V = await import('../web/assets/js/core.js');
  const cols = [
    { key: 'name' }, { key: 'team' }, { key: 'age', fold: 6 }, { key: 'num', fold: 7 },
    { key: 'goals' }, { key: 'ga', fold: 3 }, { key: 'xgi', fold: 2 }, { key: 'xgi90', fold: 1 },
    { key: 'yellow', fold: 4 }, { key: 'red', fold: 5 },
  ];
  const widths = { name: 190, team: 145, age: 45, num: 45, goals: 45, ga: 70, xgi: 52, xgi90: 66, yellow: 45, red: 45 };
  const total = Object.values(widths).reduce((a, b) => a + b, 0);   // 748
  const plan = (available, keep) => V.foldPlan({ cols, widths, available, total, keep: new Set(keep ?? []) });
  const cases = [
    ['放得下就一欄都不收', plan(800).length === 0],
    ['差 98px:先收背號、年齡,還差 8px 再收紅牌,塞得下就停', JSON.stringify(plan(650)) === JSON.stringify(['num', 'age', 'red']),
      JSON.stringify(plan(650))],
    ['讀者點回來的欄(keep)跳過,改收下一欄', JSON.stringify(plan(650, ['age'])) === JSON.stringify(['num', 'red', 'yellow']),
      JSON.stringify(plan(650, ['age']))],
    ['沒標 fold 的欄永遠不收:再窄也只收那七欄', plan(100).length === 7 && !plan(100).some(k => ['name', 'team', 'goals'].includes(k))],
    ['收的順序照 fold 由大到小,不照欄位順序',
      JSON.stringify(plan(100)) === JSON.stringify(['num', 'age', 'red', 'yellow', 'ga', 'xgi', 'xgi90']), JSON.stringify(plan(100))],
    ['沒給 total 就把各欄相加當表格寬度', V.foldPlan({ cols, widths, available: 700 }).length === 2],
  ];
  const core = readFileSync(join(ROOT, 'web', 'assets', 'js', 'core.js'), 'utf8');
  const players = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-players.js'), 'utf8');
  const fl = readFileSync(join(ROOT, 'web', 'assets', 'js', 'fixture-list.js'), 'utf8');
  const css = readFileSync(join(ROOT, 'web', 'assets', 'css', 'app.css'), 'utf8');
  cases.push(
    ['表格元件量寬度後套 foldPlan,而且每一格都帶 data-k(收欄靠它找格子)',
      /foldPlan\(\{ cols, widths, available: wrap\.clientWidth/.test(core) && /<td class="\$\{cls\(c\)\}" data-k="\$\{c\.key\}">/.test(core)],
    ['收起的欄名列在表格上方、點一個放回來;「展開全部」與「收起」都有',
      /data-unfold=/.test(core) && /data-expand/.test(core) && /data-collapse/.test(core)],
    ['容器寬度變了會重算(ResizeObserver);容器還沒顯示(寬度 0)時不亂收',
      /ResizeObserver/.test(core) && /wrap\.clientWidth > 0/.test(core)],
    ['球員總表七欄標了 fold(背號、年齡、紅牌、黃牌、進球參與、xGI、xGI/90)',
      /'squadNumber'[^\n]*fold: 7/.test(players) && /'age'[^\n]*fold: 6/.test(players) && /'red'[^\n]*fold: 5/.test(players)
      && /'yellow'[^\n]*fold: 4/.test(players) && /'ga'[^\n]*fold: 3/.test(players) && /'xGI'[^\n]*fold: 2/.test(players)
      && /'xgi90'[^\n]*fold: 1/.test(players)],
    ['賽程表四欄標了 fold(難度、大 2.5、模型、倒數);球隊與比分不收',
      /'diff'[^\n]*fold: 4/.test(fl) && /'over'[^\n]*fold: 3/.test(fl) && /'hit'[^\n]*fold: 2/.test(fl) && /'cd'[^\n]*fold: 1/.test(fl)
      && !/'home'[^\n]*fold:/.test(fl) && !/'score'[^\n]*fold:/.test(fl)],
    ['CSS 有 fold-hidden 與折疊列的樣式', /\.fold-hidden \{ display: none/.test(css) && /\.table-fold/.test(css)],
  );
  let fail = 0;
  for (const [name, pass, detail] of cases) {
    console.log(`  ${pass ? '✔' : '✗'} ${name}${pass || detail === undefined ? '' : ` —— 得到 ${detail}`}`);
    if (!pass) fail++;
  }
  return fail;
}

/* 比賽事件與本場最佳的球員頭貼(core.js 的 playerChip,2026-09-09 使用者要求)。

   這一塊最容易出的錯不是「畫不出來」,是**畫錯人或畫出空白格**:
   頭貼查表用 code,而三個聯賽的 id 體系不一樣(英超站內 code、西甲 FotMob id、英冠沒有球員層)。
   所以測試守的是「沒有的時候長什麼樣」跟「有的時候接的是哪一個 code」,不是「一定有」。 */
/* 歐冠的賽前對比(2026-09-09,使用者要求的階段 A)。

   這一塊最容易犯的錯不是畫不出來,是**畫出一個看起來像預測的東西**:
   歐冠沒有勝率預測,理由是英超與西甲的模型各自訓練、兩把尺不能相減(鐵則二)。
   所以測試守的是「這張表裡不准有模型輸出」與「該有的界線有沒有講」。 */
async function checkUclCompare() {
  globalThis.document ??= { addEventListener() {} };
  const V = await import('../web/assets/js/core.js');
  const view = readFileSync(join(ROOT, 'web', 'assets', 'js', 'ucl-view.js'), 'utf8');
  const core = readFileSync(join(ROOT, 'web', 'assets', 'js', 'core.js'), 'utf8');
  const h = { pos: 2, p: 10, ppg: 2.1, avgGF: 2.3, avgGA: 0.9, cleanSheets: 5,
    home: { p: 5, ppg: 2.4 }, away: { p: 5, ppg: 1.8 } };
  const a = { pos: 5, p: 10, ppg: 1.7, avgGF: 1.6, avgGA: 1.2, cleanSheets: 3,
    home: { p: 5, ppg: 2.0 }, away: { p: 5, ppg: 1.4 } };
  const rows = V.uclCompareRows(h, a);
  const by = l => rows.find(r => r.label === l);

  /* 本季實際有幾場「兩隊都在本站資料裡」—— 只回報,不擋(涵蓋率會隨抽籤與升降級變動) */
  const uclPath = join(ROOT, 'web', 'data', 'ucl.json');
  if (existsSync(uclPath)) {
    const u = JSON.parse(readFileSync(uclPath, 'utf8'));
    const cur = (u.seasons ?? []).find(s => s.current);
    const ms = cur?.leagueMatches ?? [];
    const both = ms.filter(m => m.home?.code && m.away?.code).length;
    console.log(`  · 歐冠本季兩隊都在本站資料裡的場次:${both} / ${ms.length}(有賽前對比的就是這些,只回報)`);
  }

  const cases = [
    ['名次是「越低越好」(不然第 5 名的條會比第 2 名長)', by('聯賽名次')?.better === 'low'],
    ['每場失球是「越低越好」', by('每場失球')?.better === 'low'],
    /* 主客場那一列比的是**會實際發生的那一半**:比兩邊的全場平均會把主客場優勢洗掉 */
    ['主客場那一列:主隊取主場、客隊取客場',
      by('主場 / 客場 場均得分')?.h === h.home.ppg && by('主場 / 客場 場均得分')?.a === a.away.ppg],
    ['零封換算成百分比(不是場數)',
      by('零封場次比例')?.h === 50 && by('零封場次比例')?.unit === '%'],
    ['沒踢過的隊不會被除以零', (() => {
      const r = V.uclCompareRows({ ...h, p: 0, cleanSheets: 0 }, a);
      return r.find(x => x.label === '零封場次比例')?.h === null;
    })()],
    /* 積分榜的 ppg 在 0 場時給 0,照著印會變成「主場場均得分 0.00」——
       讀者讀成「主場很爛」,而事實是還沒踢過主場。實測 2026-27 第 1 輪就遇到
       (Como 1907 還沒踢過主場)。這是「0 是一個看起來很像答案的數字」那條坑。 */
    ['還沒踢過主場的隊,那一列是「沒有」不是 0', (() => {
      const r = V.uclCompareRows({ ...h, home: { p: 0, ppg: 0 } }, a);
      return r.find(x => x.label === '主場 / 客場 場均得分')?.h === null;
    })()],
    ['真的踢過而拿 0 分的,照實印 0(跟「還沒踢過」要分得出來)', (() => {
      const r = V.uclCompareRows({ ...h, home: { p: 1, ppg: 0 } }, a);
      return r.find(x => x.label === '主場 / 客場 場均得分')?.h === 0;
    })()],
    /* 階段 B:只有積分榜的三個聯賽也算「有資料」,不然加了等於沒加 */
    ['兩種來源都算數:本站聯賽的隊碼,或只有積分榜的 byTeamId',
      /const statsFor = t =>/.test(view) && /standings\?\.byTeamId/.test(view)
      && /const comparable = m => !m\?\.played && !!statsFor\(m\?\.home\) && !!statsFor\(m\?\.away\)/.test(view)],
    ['只有積分榜的球隊不給球隊頁連結(連過去是空頁)',
      /registered\(t\?\.code\) \? C\.name\(t\.code\) : \(t\?\.name/.test(view)],
    /* 解析與計算都用共用函式:openfootball 的比分有兩種格式,自己數會數錯 */
    ['積分榜走共用的 adapter 與 buildTable,不自己解析比分', (() => {
      const lib = readFileSync(join(ROOT, 'scripts', 'lib', 'ucl-standings.mjs'), 'utf8');
      return /from '\.\/adapters\/openfootball\.mjs'/.test(lib) && /from '\.\/table\.mjs'/.test(lib)
        && !/score\.ft/.test(lib);
    })()],
    /* 聯賽清單只能有一份。抓取器與計算端各寫一份的話,加聯賽時一定會漏掉一邊 ——
       抓了卻不算、或算了卻沒抓,而畫面上只會少幾場對比,不會報錯。
       (第一版真的寫了兩份,加荷葡時才發現。) */
    ['聯賽清單只有一份:抓取器 import lib 的,不自己再寫一份', (() => {
      const f = readFileSync(join(ROOT, 'scripts', 'fetch-ucl-leagues.mjs'), 'utf8');
      return /import \{ UCL_LEAGUES \} from '\.\/lib\/ucl-standings\.mjs'/.test(f)
        && !/UCL_LEAGUES = \[/.test(f);
    })()],
    /* **這一條是這張表的重點,階段 C 之後仍然成立**:這張表是「兩個聯賽各自的
       原始數字」,一個模型輸出都不能有。名次、場均這些在兩個聯賽之間本來就不可比,
       混一個 Elo 或勝率進來,讀者就會連帶以為旁邊的名次也是同一把尺。
       勝率預測有了(階段 C),但它是**另外一塊**、有自己的出處說明。 */
    ['對比裡沒有任何模型輸出(Elo / 實力 / 勝率)',
      !rows.some(r => /elo|實力|勝率|預測|xG/i.test(r.label))],
    ['界線有寫在畫面上:表格不是同一把尺、表裡沒有模型輸出',
      /不是同一把尺/.test(view) && /這張表裡一個模型輸出都沒有/.test(view)],
    /* 勝率是另外一塊,而且要帶著出處與樣本界線(鐵則四)。
       沒有這一條的話,哪天有人把機率條搬進表格裡,上面那條還是綠的。 */
    ['勝率預測是獨立的一塊,而且帶著回測數字與樣本界線',
      /function predictionBlock/.test(view) && /賽前勝率/.test(view)
        && /回測/.test(view) && /樣本只有兩季多/.test(view)],
    /* 沒有評分的球隊要講得出為什麼沒有預測,不是靜靜少一塊(鐵則三 + 鐵則四) */
    /* 原因**變了**就要跟著改:以前是「本站沒有它們的賽果來源」,
       現在資料抓到了,但域內賽果收了會讓模型變差(量過),所以只用來辨識球隊 ——
       於是沒踢過歐冠的隊就還沒有評分。講舊理由等於在畫面上講一件不成立的事。 */
    ['沒有預測的場次講得出原因(還沒踢過歐冠,所以還沒有評分)',
      /不給預測/.test(view) && /還沒踢過本季歐冠/.test(view) && /踢過就會有/.test(view)],
    ['樣本太小要講(球季剛開始時場均數字還會大幅變動)', /樣本很小/.test(view)],
    /* 兩隊都要有資料才給按鈕 —— 一欄空著就是留一個永遠空白的欄位(鐵則三)。
       階段 B 之後「有資料」多了一種來源(只有積分榜的三個聯賽),條件見下面那條。 */
    /* 兩個聯賽的 table.json 各約 100 KB,而整頁只有一兩場用得到。
       2026-09-13 展開搬到單場頁之後,這件事更徹底:盃賽頁**完全不會**載到它,
       只有讀者真的點進某一場才載。這一條守「載入還是在 renderCompare 裡面,不是在畫清單時」。 */
    ['聯賽積分榜只在畫對比時才載入(清單頁完全不抓)',
      /async function standingsOf\(/.test(view) && /await C\.loadFrom\(/.test(view.slice(view.indexOf('async function renderCompare')))],
    /* 這個檔下面已經有一個 leagueTable(積分榜渲染器);同名會靜靜蓋掉,不拋錯 */
    ['資料載入器沒有跟積分榜渲染器撞名',
      /async function standingsOf\(/.test(view) && !/async function leagueTable\(/.test(view)],
    ['對比的欄位選擇抽在 core.js(測試看不到 DOM)', /export function uclCompareRows/.test(core)],
  ];

  let fail = 0;
  for (const [name, pass, detail] of cases) {
    console.log(`  ${pass ? '✔' : '✗'} ${name}${pass || !detail ? '' : ` —— 得到 ${detail}`}`);
    if (!pass) fail++;
  }
  return fail;
}

async function checkPlayerChip() {
  globalThis.document ??= { addEventListener() {} };
  const V = await import('../web/assets/js/core.js');
  V.registerTeams([{ code: 'ARS', en: 'Arsenal', colors: ['#EF0107'] }]);
  V.registerPlayerPhotos([['c1', 'data:image/png;base64,AAA']]);
  V.registerPlayerPhotos(new Map([['c2', { photo: 'data:image/png;base64,BBB' }]]));

  const withPhoto = V.playerChip({ name: 'Saka', code: 'c1', team: 'ARS' });
  const noPhoto = V.playerChip({ name: 'Rice', code: 'c9', team: 'ARS' });
  const crest = V.playerChip({ name: 'Rice', code: 'c9', team: 'ARS' }, { fallback: 'crest' });
  const noCode = V.playerChip({ name: '不詳' });
  const core = readFileSync(join(ROOT, 'web', 'assets', 'js', 'core.js'), 'utf8');

  /* 英超官方事件的 playerCode 就是站內 code —— 頭貼會不會出現全看這件事。
     **只回報不擋**:上游先出現一位球員檔還沒有的新援是正常的,拿它當紅線就是
     「上游時差寫成 CI 紅線」那條坑。 */
  let coverage = '(沒有官方事件資料)';
  const offPath = join(ROOT, 'web', 'data', 'official.json');
  const plPath = join(ROOT, 'web', 'data', 'players.json');
  if (existsSync(offPath) && existsSync(plPath)) {
    const off = readOfficialMatches(join(ROOT, 'web', 'data'));
    const raw = JSON.parse(readFileSync(plPath, 'utf8'));
    const codes = new Set((raw.players ?? raw).map(p => String(p.code)));
    const evCodes = Object.values(off.matches ?? {}).flatMap(m => [
      ...(m.goals ?? []).flatMap(g => [g.scorerCode, g.assistCode]),
      ...(m.timeline?.cards ?? []).map(c => c.playerCode),
      ...(m.timeline?.subs ?? []).map(x => x.playerCode),
    ]).filter(Boolean).map(String);
    const hit = evCodes.filter(c => codes.has(c)).length;
    coverage = `${hit} / ${evCodes.length}`;
    console.log(`  · 英超官方事件的 playerCode 在球員檔找得到:${coverage}(只回報,不擋)`);
  }

  /* 西甲走的是背號那一條。同樣只回報 —— 覆蓋率會隨球員檔與背號更新而變動,
     拿它當紅線就是「把會隨資料變動的數字當 CI 紅線」那條坑。 */
  const esPlayers = join(ROOT, 'web', 'data', 'leagues', 'es1', 'players.json');
  const esReports = join(ROOT, 'web', 'data', 'leagues', 'es1', 'reports.json');
  if (existsSync(esPlayers) && existsSync(esReports)) {
    const raw = JSON.parse(readFileSync(esPlayers, 'utf8'));
    const ix = V.shirtPhotoIndex(raw.players ?? raw);
    const reps = readMatchReports(join(ROOT, 'web', 'data', 'leagues', 'es1')) ?? {};
    let tot = 0, got = 0;
    for (const m of Object.values(reps.reports ?? {})) {
      for (const [code, list] of Object.entries(m.advanced?.players ?? {})) {
        for (const pl of list) {
          tot++;
          if (V.photoByShirt(ix, { team: code, shirt: pl.shirt, name: pl.name })) got++;
        }
      }
    }
    console.log(`  · 西甲賽後名單靠背號接到頭貼:${got} / ${tot}(只回報,不擋)`);
  }

  /* 西甲的頭貼靠「當季 + 隊碼 + 背號」接(FotMob id 與站內 code 之間沒有對照表)。
     這幾條守的是**那一條接法本身**,不需要網路。 */
  const roster = [
    { season: '2026-27', team: 'OSA', squadNumber: 15, name: 'Raul Moro', photo: 'p-moro' },
    { season: '2026-27', team: 'OSA', squadNumber: 9, name: 'Ante Budimir', photo: 'p-budimir' },
    { season: '2026-27', team: 'RAC', squadNumber: 8, name: 'André Almeida', photo: 'p-almeida' },
    { season: '2026-27', team: 'RAC', squadNumber: 8, name: '撞號的另一個人', photo: 'p-x' },
    { season: '2025-26', team: 'OSA', squadNumber: 15, name: '上一季的 15 號', photo: 'p-old' },
    { season: '2026-27', team: 'OSA', squadNumber: 7, name: '沒有頭貼的人' },
  ];
  const idx = V.shirtPhotoIndex(roster);
  const byShirt = (team, shirt, name) => V.photoByShirt(idx, { team, shirt, name });

  const cases = [
    ['有頭貼就畫頭貼', /<img class="pphoto chip"/.test(withPhoto) && withPhoto.includes('base64,AAA')],
    ['背號接得到當季的人', byShirt('OSA', 9, 'Ante Budimir') === 'p-budimir'],
    /* 球員檔含兩季。不收斂到當季的話,撞號會從 1 組變成 265 組(實測) */
    ['只收當季 —— 上一季的同號不會被拿來用', byShirt('OSA', 15, '上一季的 15 號') === null],
    ['撞號的整組作廢,不挑一個', byShirt('RAC', 8, 'André Almeida') === null],
    /* 這一條是真實案例:季中背號換人,不擋的話 Diego Rico 會拿到 Raul Moro 的臉。
       實測 1,426 筆對得到的裡面有 10 筆是這種 —— **對錯人比對不到糟得多** */
    ['姓名對不起來就當作沒查到(季中背號換人)', byShirt('OSA', 15, 'Diego Rico') === null],
    ['姓名對得起來才給', byShirt('OSA', 15, 'Raul Moro') === 'p-moro'],
    ['沒有頭貼的人不算對到', byShirt('OSA', 7, '沒有頭貼的人') === null],
    /* 點擊的身分與查頭貼的鍵是兩件事:西甲事件只有 FotMob id,拿它當 data-player-code
       會連到一個站內不存在的球員 */
    ['photoKey 只用來查頭貼,不會變成可點的身分', (() => {
      V.registerPlayerPhotos([['fm-999', 'data:image/png;base64,CCC']]);
      const c = V.playerChip({ name: 'Lemar', photoKey: 'fm-999', team: 'ARS' });
      return c.includes('base64,CCC') && !/player-name-btn|data-player-code/.test(c);
    })()],
    ['registerPlayerPhotos 也吃 Map 與球員物件', V.photoFor('c2') === 'data:image/png;base64,BBB'],
    /* 比賽事件那一列本來就有隊徽 —— 沒頭貼時再補一個,同一個徽章會在同一列印兩次 */
    ['沒頭貼而且不補位時,只有名字(不留空格子、也不重複印隊徽)',
      !/pphoto/.test(noPhoto) && noPhoto.includes('Rice')],
    ['本場最佳那張卡沒頭貼時退回隊徽(那張卡沒有別的地方標隊伍)',
      /pphoto chip fallback/.test(crest) && /class="badge/.test(crest)],
    ['沒有 code 的人不給點擊按鈕(點了也查不到球員頁)',
      !/player-name-btn/.test(noCode) && noCode.includes('不詳')],
    ['有 code 的人保留點擊按鈕(頭貼不能把球員抽屜弄丟)',
      /data-player-code="c1"/.test(withPhoto)],
    /* 五個渲染點共用同一個小卡。各寫一份的話,改了一邊另一邊會悄悄過期 */
    ['進球、助攻、牌、換人、本場最佳都走同一個 playerChip',
      (core.match(/playerChip\(/g) ?? []).length >= 6
      && !/const scorer = g\.scorerCode/.test(core) && !/const who = e => \(e\.playerCode/.test(core)],
    /* FotMob 的 comments 有時是 { localizedKey, defaultText };直接 esc 會印 [object Object] */
    ['供應商事件的 comments 是物件時取 defaultText,不直接 esc',
      /const eventText = /.test(core) && !/esc\(e\.comments\)/.test(core)],
  ];

  let fail = 0;
  for (const [name, pass, detail] of cases) {
    console.log(`  ${pass ? '✔' : '✗'} ${name}${pass || !detail ? '' : ` —— 得到 ${detail}`}`);
    if (!pass) fail++;
  }
  return fail;
}

async function checkBars() {
  globalThis.document ??= { addEventListener() {} };
  const V = await import('../web/assets/js/core.js');

  // 每一列拆出:主隊條長、客隊條長、▲ 標在哪一邊
  const parse = html => html.split('class="vs-row"').slice(1).map(chunk => {
    const w = [...chunk.matchAll(/width:([\d.]+)%/g)].map(m => Number(m[1]));
    const vals = chunk.split('vs-track');            // [主隊值, 主隊條…, 標籤+客隊條, 客隊值]
    const homeWin = /vs-win/.test(vals[0]);
    const awayWin = /vs-win/.test(vals[vals.length - 1]);
    return { h: w[0], a: w[1], win: homeWin ? 'h' : awayWin ? 'a' : null };
  });

  const rows = [
    { label: '越低越好・一邊是 0', h: 0, a: 7.3, better: 'low' },
    { label: '越低越好・兩邊都 0', h: 0, a: 0, better: 'low' },
    { label: '越低越好・名次', h: 5, a: 16, better: 'low' },
    { label: '越低越好・失球', h: 10, a: 5, better: 'low' },
    { label: '越高越好・一邊是 0', h: 0, a: 3 },
    { label: '越高越好・勝點', h: 1.4, a: 0.8 },
    { label: '一邊沒有資料', h: null, a: 2 },
  ];
  const out = parse(V.versus(rows, { home: 'AAA', away: 'BBB' }));

  const named = rows.map((r, i) => ({ ...r, ...out[i] }));
  const withWin = named.filter(r => r.win);
  const agree = withWin.every(r => (r.win === 'h' ? r.h >= r.a : r.a >= r.h));
  const inRange = named.filter(r => r.h != null && r.a != null && r.h !== 0)
    .every(r => r.h >= 6 && r.h <= 100 && r.a >= 6 && r.a <= 100);
  const zeroRow = named[0];
  const bothZero = named[1];
  const noData = named[6];

  const cases = [
    ['條長方向跟 ▲ 一致', agree,
      withWin.filter(r => (r.win === 'h' ? r.h < r.a : r.a < r.h)).map(r => r.label).join('、')],
    ['條長都在 6%~100% 之間', inRange, named.map(r => `${r.h}/${r.a}`).join(' ')],
    ['值是 0 時對面不會被壓成一根針', zeroRow.a >= 6, `對面只有 ${zeroRow.a}%`],
    ['兩邊都 0 時一樣長', bothZero.h === bothZero.a, `${bothZero.h} vs ${bothZero.a}`],
    ['沒有資料就不畫條', noData.h === 0 && noData.a === 0, `${noData.h} vs ${noData.a}`],
  ];

  let fail = 0;
  for (const [name, pass, detail] of cases) {
    console.log(`  ${pass ? '✔' : '✗'} ${name}${pass || !detail ? '' : ` —— ${detail}`}`);
    if (!pass) fail++;
  }
  return fail;
}

/* 資料缺口判斷(core.js 的 dataGap)。
   西甲的戰術頁與球員頁曾經吐出「載入失敗…請先執行 npm run build」——
   訊息對象是開發者,而且理由是錯的:真正的原因是西甲還沒有那份資料。
   現在由 dataGap 判斷該不該擋,判錯就直接變成讀者看到的錯訊息,
   所以這裡把每一種情況都釘死。

   特別要守住兩條相反方向的:
     · 導覽列沒掛的主頁面要擋(不然又回到開發者訊息)
     · 單場分析**不能**擋 —— 它是從賽程表點進去的,西甲有比分、預測與
       風格對比,真的做得出來,一起擋掉等於砍掉一個能用的功能。 */
async function checkDataGap() {
  globalThis.document ??= { addEventListener() {} };
  const V = await import('../web/assets/js/core.js');
  const W = await import('./live-window.mjs');
  const full = { formation: { a: 1 }, shapes: { a: 1 }, players: [1], leaders: { a: 1 }, news: [1], live: { a: 1 }, form: { a: 1 } };
  const g = (lg, page, names, data = full, absent = []) => V.dataGap(lg, page, names, data, absent);

  const cases = [
    ['西甲的戰術頁已開放,只依賴可核對的 Understat 球隊資料', !g('es1', 'tactics', ['tactics'], { tactics: [1] })],
    ['西甲的球員頁已開放,不擋', !g('es1', 'players', ['players', 'leaders'])],
    ['球員頁開放了但資料是空的,保險仍然會擋',
      !!g('es1', 'players', ['players', 'leaders'], { ...full, players: [] })],
    ['西甲的動態頁已開放,資料存在時不擋', !g('es1', 'news', ['news'], { ...full, news: [1] })],
    ['西甲的動態頁資料空的仍擋', !!g('es1', 'news', ['news'], { ...full, news: [] })],
    ['西甲的實時戰況頁已開放,沒有即時來源時仍可顯示模板', !g('es1', 'live', ['live'], { ...full, live: { available: false } })],
    /* 模型頁對西甲開了 —— 但它沒有回測數字,所以「開」的意思是
       「照實說明為什麼還不能回測,並攤開模型設定」,不是「假裝有驗證結果」。
       守兩件事:有 form 就不擋;form 缺了保險照樣擋(不然會開出一個真的空頁)。 */
    ['西甲的模型驗證頁已開放', !g('es1', 'model', ['form'])],
    ['模型頁開放了但 form 缺了,保險仍然會擋',
      !!g('es1', 'model', ['form'], { ...full, form: {} })],
    ['西甲的單場分析不擋', !g('es1', 'analysis', ['players', 'shapes'], { players: [], shapes: {} })],
    ['西甲已開放的賽程頁不擋', !g('es1', 'fixtures', ['fixtures'], { fixtures: [1] })],
    ['西甲已開放的球隊頁不擋(球員是空的也一樣)', !g('es1', 'teams', ['players'], { players: [] })],
    ['西甲的足球知識頁已開放,共識層在就不擋',
      !g('es1', 'knowledge', ['knowledge'], { knowledge: { guide: { formations: [1] } } })],
    ['知識頁的共識層是空的仍然擋(保險)',
      !!g('es1', 'knowledge', ['knowledge'], { knowledge: {} })],
    ['英超每一頁都不擋', ['index', 'live', 'fixtures', 'teams', 'tactics', 'players', 'news', 'model']
      .every(p => !g('pl', p, Object.keys(full)))],
    ['宣告開放但資料是空的仍然擋(保險)', !!g('pl', 'news', ['news'], { ...full, news: [] })],
    ['資料集缺檔也算缺口', !!g('pl', 'players', ['players', 'leaders'], { players: [1] }, ['leaders'])],
    ['缺口訊息不出現 build / 404 這些字',
      !/build|404|npm/i.test(g('es1', 'news', ['news'], { ...full, news: [] }).message)],
    ['缺口帶得出這一頁需要什麼',
      g('es1', 'news', ['news'], { ...full, news: [] }).needs.join() === 'news'],

    /* ── 英冠(2026-08-28 加的第三個聯賽)──
       做不到的那幾頁不是「還在補」—— 沒有來源。缺口頁的文案要講得出這個差別。
       **2026-09-15 球員頁開了**:球員層由逐場統計累加(build-championship.mjs 檔頭)。
       這一條原本釘的是「球員頁要擋」,而那句話已經不成立 —— 改成釘「開了,但資料真的空的仍然要擋」,
       那才是這一節真正要守的事(宣告開放而拿不到資料時不可以給空白頁)。 */
    ['英冠的球員頁開了(逐場累加),但資料空的仍然擋(保險)',
      !g('en2', 'players', ['players', 'leaders'], { players: [1], leaders: { boards: {} } })
      && !!g('en2', 'players', ['players', 'leaders'], { players: [], leaders: { boards: {} } })],
    /* 2026-10-02 戰術頁開了(FotMob 逐場照 Understat 形狀加總)—— 同球員頁那一條的改法:釘「開了,但資料空的仍然擋」 */
    ['英冠的戰術頁開了(FotMob 逐場),但資料空的仍然擋(保險)',
      !g('en2', 'tactics', ['tactics'], { tactics: [1] }) && !!g('en2', 'tactics', ['tactics'], { tactics: [] })],
    ['英冠的實時頁要擋', !!g('en2', 'live', ['live'])],
    ['英冠的首頁、球隊、模型、動態不擋',
      ['index', 'teams', 'model', 'news'].every(p => !g('en2', p, Object.keys(full)))],
    /* 動態頁是 2026-08-28 補的:BBC 與 Guardian 的英冠 feed 實測可用。
       但它跟其他三頁一樣要有保險 —— 宣告開放而資料是空的仍然要擋。 */
    ['英冠的動態頁資料空的仍然擋(保險)',
      !!g('en2', 'news', ['news'], { ...full, news: [] })],
    ['英冠的缺口說法是「沒有來源」不是「還在補」',
      /實測|做不出來/.test(V.LEAGUES.en2.gapNote ?? '')],
    /* 導覽列上已經掛著球員頁的聯賽,缺口頁不准再說「球員層還沒抓 / 只做到球隊那一層」——
       義甲法甲那兩句在球員層接上之後掛了一週(2026-09-24 全站掃描)。守的是**配對**:看 open 有沒有 players,
       不列聯賽名(下一個聯賽照樣被檢查)。 */
    ...Object.entries(V.LEAGUES).filter(([, L]) => (L.open ?? []).includes('players') && L.gapNote).map(([k, L]) =>
      [`${L.zh}(${k})球員頁已開,缺口說法不再說球員層還沒有`,
        !/做到球隊那一層|球員層.{0,40}還沒抓|還沒有球員/.test(L.gapNote), L.gapNote.slice(0, 40)]),

    /* **分頁標籤有些是函式**(首頁要顯示「英超首頁 / 西甲首頁 / 英冠首頁」)。
       pageLabel 原本直接回傳,於是缺口頁把函式的原始碼印在畫面上:
       `L => \`${L.zh}首頁\``。實際看到才發現的,所以補一條守著。 */
    ['pageLabel 解得開函式標籤', V.pageLabel('index', 'en2') === '英冠首頁'
      && V.pageLabel('index', 'pl') === '英超首頁'],
    ['pageLabel 不會把程式碼吐給讀者',
      !['index', 'teams', 'model', 'ucl', 'knowledge', 'cups']
        .some(p => /=>|\$\{/.test(V.pageLabel(p, 'en2')))],
    /* ── 開賽倒數(2026-08-28 修)──
       原本是 upcoming.slice(0, 8),而一輪有 10 場(英冠 12 場),
       所以**每一輪都固定有兩場沒有倒數**,被切掉的還是開球最晚的那兩場。
       實測 2026-27 第 2 輪:Man Utd vs Ipswich 與 Aston Villa vs Arsenal
       在整個「開賽倒數」區都找不到。

       規則是「開球順序上第一段連續同輪」——沒有任何 magic number,
       卡片數上限自然等於一輪的場數。量過三種做法「把一輪切一半」的時間比例:
       固定筆數 22%/65%/69%、湊滿一輪再停 0%/13%/0%、現行 0%/13%/0%,
       而現行的卡片上限從 19~23 降到 10~12。 */
    ['一輪 10 場就顯示 10 場',
      V.countdownFixtures([...Array(10)].map((_, i) => ({ id: i, round: 2 }))
        .concat([...Array(10)].map((_, i) => ({ id: 10 + i, round: 3 })))).length === 10],
    ['英冠一輪 12 場就顯示 12 場',
      V.countdownFixtures([...Array(12)].map((_, i) => ({ id: i, round: 2 }))
        .concat([{ id: 'x', round: 3 }])).length === 12],
    /* 改期的補賽自成一段(輪次跟前後都不同),單獨顯示一張卡 —— 那是對的:
       2025-26 第 31 輪的 Man City vs Crystal Palace 晚了 53 天才踢,
       同輪其他九場早就結束。剩下的不是藏起來,由呼叫端補一行摘要。 */
    ['改期的補賽自成一段,不會把下一輪拖進來', (() => {
      const rows = [{ id: 'late', round: 31 }, ...[...Array(10)].map((_, i) => ({ id: i, round: 36 }))];
      const out = V.countdownFixtures(rows);
      return out.length === 1 && out[0].id === 'late';
    })()],
    ['永遠不會把一輪切一半', (() => {
      const rows = [...[...Array(4)].map((_, i) => ({ id: i, round: 2 })),
        ...[...Array(10)].map((_, i) => ({ id: 10 + i, round: 3 }))];
      const out = V.countdownFixtures(rows);
      // 第 2 輪只剩 4 場就是它全部;第 3 輪一場都不混進來(那一輪要嘛全給要嘛不給)
      return out.length === 4 && out.every(f => f.round === 2);
    })()],
    /* 反過來的情況:**提前**開踢的場次(輪次比後面那一段大)。2026-09-01 修 ——
       西甲 2026-27 第 6 輪的 RSO vs CEL 移到 9/3,同輪其餘九場在 9/16,
       於是「第一段連續同輪」在它那裡就停住,9/5~9/7 的第 4 輪十場全掉進溢位那一行。
       畫面上是「第 6 輪・1 場」加一行小字,讀者找不到明天的皇馬。 */
    ['提前開踢的場次不會把真正的下一輪擠掉', (() => {
      const rows = [{ id: 'early', round: 6 }, ...[...Array(10)].map((_, i) => ({ id: i, round: 4 }))];
      const out = V.countdownFixtures(rows);
      return out.length === 11 && out[0].id === 'early' && out.filter(f => f.round === 4).length === 10;
    })()],
    ['連續兩場提前開踢也照收', (() => {
      const rows = [{ id: 'a', round: 8 }, { id: 'b', round: 6 },
        ...[...Array(10)].map((_, i) => ({ id: i, round: 4 }))];
      return V.countdownFixtures(rows).length === 12;
    })()],
    ['沒有未賽場次時回空陣列', V.countdownFixtures([]).length === 0],

    /* ── 球隊頁的「接下來的賽程」(2026-08-28 修)──
       原本排在最後(陣容那一大塊後面)而且連到 index 的速覽抽屜 ——
       全站其他每一處單場連結都是 analysis 的完整單場頁。 */
    ['球隊頁的未來賽程連到單場分析,不是首頁', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-teams.js'), 'utf8');
      const blk = src.slice(src.indexOf('function nextFixturesBlock'), src.indexOf('function detail('));
      return /C\.link\('analysis'/.test(blk);
    })()],
    ['球隊頁的未來賽程排在陣容之前(排在最後等於沒有)', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-teams.js'), 'utf8');
      /* 兩個都只在版面樣板裡出現一次,直接比位置就夠 ——
         不要拿 ${C.foot(meta)} 之類的當範圍錨點,那一段在別的函式裡也有。 */
      const a = src.indexOf('${nextFixturesBlock(');
      const b = src.indexOf('${squadSection(');
      return a > 0 && b > 0 && a < b;
    })()],
    ['球隊頁的倒數會走(有叫 startCountdowns)', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-teams.js'), 'utf8');
      return /C\.startCountdowns\(\)/.test(src);
    })()],
    /* 「看完整賽程」連的是首頁那張賽程表(它本來就有球隊/賽季/輪次/狀態四個篩選),
       **不是另外做一頁** —— 做第二份的話改了一邊另一邊會悄悄過期。 */
    ['球隊頁的完整賽程連到既有的賽程表並帶球隊', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-teams.js'), 'utf8');
      const blk = src.slice(src.indexOf('function nextFixturesBlock'), src.indexOf('function detail('));
      return /C\.link\('index', \{ team: t\.code \}\)/.test(blk);
    })()],
    /* 深連結進來要**同時**放開輪次篩選 —— 輪次預設是「下一輪」,
       只設球隊的話「看完整賽程」會只剩一場,那就是說了不算。 */
    /* 「本季還有 N 場」不可以數 upcoming —— upcoming 只收**有開球時間**的場次
       (scheduleState 對沒有 kickoff 的回 unknown),而上游是逐月公布時間的:
       實測西甲 339/380、英冠 264/552 目前還沒有時間。拿 upcoming 去講,
       西甲會顯示「本季還有 11 場」,而它其實還有三百多場。 */
    ['實時頁的「本季還有幾場」數的是未賽場次,不是有開球時間的場次', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'live-board.js'), 'utf8');
      return /const unplayedCount = fixtures\.filter\(f => !f\.played\)\.length/.test(src)
        && /本季還有 \$\{unplayedCount\} 場未賽/.test(src);
    })()],
    /* ── 還沒開賽卻寫「還沒有賽果」(2026-09-20,使用者回報「比賽時間錯誤」)────────
       上一條是**踢完了**卻說沒賽果,這一條是**還沒踢**就說早該結束 —— 同一區、相反方向。
       根因不在前端:`scheduleState` 的 `elapsed < 0 → upcoming` 一直是對的,
       錯的是**輸入的 kickoff**。它原本唯一的來源是鏡像的 `fpl/{季}-fixtures.csv`,
       而那一份在倉庫裡從 2026-08-23 第一個 commit 之後就沒變過(`fetch.mjs` 檔案存在就跳過;
       `epl-live.yml` 雖然 `--force`,回寫清單裡卻沒有 `data/raw/fpl/`)。
       於是轉播改期看不見:9/20 兩場從 9/19 14:00Z 移到 9/20 13:00Z,
       本站還記著舊的 → 開賽前 23 小時就被判成 awaiting。

       守的是**性質**不是那兩場(那兩場踢完就不在了):官方 API 涵蓋到的場次,
       產物的 kickoff 必須等於官方那一份。負向對照 = 把優先序改回鏡像優先。 */
    ['英超的開球時間以官方 API 為準(鏡像的季初快照看不見轉播改期)', (() => {
      const livePath = join(ROOT, 'data', 'raw', 'live.json');
      if (!existsSync(livePath)) return true;        // 沒有快照不是失敗(沙箱)
      const live = JSON.parse(readFileSync(livePath, 'utf8'));
      if (live.demo) return true;                     // 重播模式的時間本來就不是現況
      const fx = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'fixtures.json'), 'utf8'));
      const list = Array.isArray(fx) ? fx : (fx.fixtures ?? fx.matches ?? []);
      const by = new Map(list.map(f => [`${f.home}|${f.away}`, f]));
      const bad = (live.fixtures ?? []).filter(m => {
        const f = by.get(m.key);
        return m.kickoff && f && f.kickoff !== m.kickoff;
      });
      return bad.length === 0;
    })()],
    /* ── 踢完了卻寫「還沒有賽果」(2026-09-12,使用者在比賽剛結束時回報)────────
       「比賽途中其實就有資料,有比分結果,結束卻歸零、寫沒賽果」。
       原因:`scheduleState` 只看賽程時間與 `fixture.played`,而那兩個都落後 ——
       `played` 等社群賽果檔(天為單位)、FPL 的 `finished` 等加分算完(實測晚二十幾分鐘)。
       於是開賽 115 分鐘後場次從 inplay 掉進 awaiting,而那一區當時完全不讀 live.json:
       **比分就在同一頁的資料裡,畫面上卻消失了。**
       修法是讓夠新的即時快照決定 phase,而且 awaiting 的卡片也要印快照比分。 */
    /* 同一個空窗的第二處:**單場分析頁**(2026-09-12,使用者第二次回報:
       「比賽完後只剩賽前分析?比賽中資訊在哪?」)。
       即時面板原本寫 `m.started && !m.finished`,所以 FPL 一翻 finished 就把整塊清掉 ——
       而那時 `f.played` 還是 false(社群賽果檔以天為單位),所以賽後分頁也不存在。
       重現過:那段空窗裡整頁只有「賽前分析」一個分頁,大字是**賽前預期進球**,
       比分一個字都沒有,而 live.json 裡就有 0:2。 */
    ['單場頁:完場不清空即時面板(踢完到賽果落地之間,那是唯一有比分的地方)', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-analysis.js'), 'utf8');
      return /const shown = m && m\.started \? m : null;/.test(src)
        && /cur = \(shown && !shown\.finished\) \? \{ m, fetchedAt \} : null;/.test(src)
        && /innerHTML = shown \? livePanelHtml/.test(src)
        && !/cur = \(m && m\.started && !m\.finished\)/.test(src);
    })()],
    ['單場頁:終場版講得出出處與抓取時間,而且不印沒有意義的即時勝率', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-analysis.js'), 'utf8');
      return /const done = m\.finished === true;/.test(src)
        && /\$\{ip && !done \?/.test(src)                       // 完場不畫即時勝率(剩餘 0、下一球 0%)
        && /C\.ageText\(fetchedAt\)/.test(src)                   // 幾分鐘前抓的
        && /終場戰況/.test(src);
    })()],
    ['單場頁:兩套版面的頁首都有 id,快照才補得進去(而且不會一邊終場一邊「開賽後 N 小時」)', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-analysis.js'), 'utf8');
      const ids = src.match(/id="headScore"/g) ?? [];
      return ids.length === 2 && (src.match(/id="headNote"/g) ?? []).length === 2
        && /id="headPhase"/.test(src) && /ph\.textContent = shown\.finished/.test(src);
    })()],
    ['即時快照說完場,就算賽程還沒記成 played 也算完賽', (() => {
      const now = Date.parse('2026-09-12T16:00:00Z');
      const f = { kickoff: '2026-09-12T14:00:00Z', played: false };
      const s2 = V.scheduleState(f, now, { started: true, finished: true, hs: 1, as: 0 });
      return s2.phase === 'finished' && s2.fromLive === true;
    })()],
    ['快照說還在踢就還在踢 —— 不受 115 分鐘的推算限制(FPL 的 finished 比完場晚)', (() => {
      const now = Date.parse('2026-09-12T16:05:00Z');     // 開賽後 125 分鐘
      const f = { kickoff: '2026-09-12T14:00:00Z', played: false };
      return V.scheduleState(f, now, { started: true, finished: false }).phase === 'inplay'
        && V.scheduleState(f, now, null).phase === 'awaiting';   // 沒有快照時行為不變
    })()],
    ['快照太舊就不採用(靜態站上的 live.json 可能是上次部署那份)', (() => {
      const now = Date.parse('2026-09-12T16:00:00Z');
      const mins = m => new Date(now - m * 60000).toISOString();
      return V.feedFresh({ fetchedAt: mins(5) }, now) === true
        && V.feedFresh({ fetchedAt: mins(40) }, now) === false
        && V.feedFresh({}, now) === false && V.feedFresh(null, now) === false;
    })()],
    ['實時頁:快照夠新才拿來定 phase,而且重播模式不採用', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'live-board.js'), 'utf8');
      return /const fresh = C\.feedFresh\(live, now\) && !live\.demo/.test(src)
        && /C\.scheduleState\(f, now, fresh \? liveByKey\.get/.test(src);
    })()],
    ['實時頁:「還沒有賽果」的卡片會印快照比分,而且不跟「剛結束」重複', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'live-board.js'), 'utf8');
      const i = src.indexOf('<h2>還沒有賽果</h2>');
      if (i < 0) { console.log('      找不到「還沒有賽果」那一區'); return false; }
      const blk = src.slice(i, i + 2600);
      return /lscore \? `<b class="mono">\$\{lscore\.hs\}/.test(blk)      // 有比分就印
        && /即時快照的比分/.test(blk)                                        // 而且講出處(鐵則四)
        && /!recentIds\.has\(x\.f\.id\)/.test(src);                       // 不跟剛結束重複
    })()],
    ['實時頁:「剛結束」收快照說完場的場次(賽程的 played 還沒跟上)', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'live-board.js'), 'utf8');
      return /const liveDone = fx =>/.test(src) && /if \(!fx\.played && !liveDone\(fx\)\) return false;/.test(src);
    })()],
    ['沒有開球時間的場次確實不會進倒數(三個聯賽都有這種場次)', (() => {
      /* 上游是**逐月**公布開球時間的,所以「有日期沒時間」的場次一定存在。
         清單掃目錄,加聯賽時不必回來改(資產戳那條的同一個教訓)。 */
      const dirs = readdirSync(join(ROOT, 'web', 'data', 'leagues'), { withFileTypes: true })
        .filter(e => e.isDirectory()).map(e => `data/leagues/${e.name}`);
      const has = dirs.map(d => {
        const f = JSON.parse(readFileSync(join(ROOT, 'web', d, 'fixtures.json'), 'utf8'));
        return f.some(x => !x.kickoff && !x.played);
      });
      // 英超目前全有時間,其餘聯賽一定有沒時間的 —— 這條是在守「這件事真的存在」
      return has.length >= 3 && has.every(Boolean);
    })()],
    ['賽程表讀得到 ?team=,而且會把輪次篩選一起放開', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'fixture-list.js'), 'utf8');
      const i = src.indexOf("C.qs('team')");
      if (i < 0) return false;
      const blk = src.slice(i, i + 700);
      return /selectIds\.round/.test(blk) && /\.value = ''/.test(blk)
        && /options\].some/.test(blk);   // 隊碼對不上就當沒帶,不要靜靜篩成空的
    })()],

    /* ── 跨聯賽總覽頁(2026-08-29 加)──
       它是「本站有哪些聯賽、各做到哪一層」的入口。三件事要守住:
       只放在 SITE_PAGES(兩邊都放會出現兩個一樣的分頁)、每個聯賽都掛得上、
       而且不可以自己列一份聯賽清單。 */
    ['總覽只在 SITE_PAGES,不在 PAGES(兩邊都放會出現兩個一樣的分頁)', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'core.js'), 'utf8');
      const site = src.slice(src.indexOf('const SITE_PAGES = ['), src.indexOf('const SECTIONS = ['));
      const pages = src.slice(src.indexOf('const PAGES = ['), src.indexOf('const ESSENTIAL_') >= 0
        ? src.indexOf('const ESSENTIAL_') : src.indexOf('export function nav'));
      return /'overview'/.test(site) && !/\['overview'/.test(pages);
    })()],
    ['每個聯賽的導覽列都掛得上總覽', Object.entries(V.LEAGUES)
      .every(([, L]) => !L.open || L.open.includes('overview'))],
    ['總覽不會被當成某個聯賽的缺口頁擋掉',
      Object.keys(V.LEAGUES).every(lg => !V.closedPage(lg, 'overview'))],
    ['總覽的聯賽清單從註冊表長出來,不寫死', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-overview.js'), 'utf8');
      return /Object\.keys\(C\.LEAGUES\)/.test(src)
        && !/\{\s*id:\s*'pl'/.test(src) && !/id === 'pl'/.test(src);
    })()],
    /* 讀取邏輯只留一份 —— 總覽自己再寫一次 fetch 的話,哪天改了快取或路徑規則,
       那一頁會悄悄用舊的規則。 */
    ['總覽走共用的 loadFrom,沒有自己再寫一份 fetch', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-overview.js'), 'utf8');
      return /C\.loadFrom\(/.test(src) && !/\bfetch\(/.test(src);
    })()],
    /* 「即將到來」是 7 天的窗。窗裡沒東西時那一區只剩一句話,而窗外的摘要**第一版只走盃賽與歐冠**
       —— 2026-09-21 國際賽週實測:六個聯賽的下一場 10/09~10/10 全都在資料裡,畫面一個字都沒講,
       讀者看到的是「一個月沒有足球」。守的是**每個區塊都要被走到**(「只讀了資料的其中一個區塊」),
       以及「還有幾場」數的是 `!played` 而不是「有開球時間」(上游逐月公布時間,拿後者當分母
       西甲會講出「還有 11 場」而它其實還有 360 場)。 */
    ['窗外的下一批摘要走聯賽、盃賽與歐冠三個區塊,而且聯賽那一段數的是還沒踢的場次', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-overview.js'), 'utf8');
      const i = src.indexOf('const beyondOf =');
      if (i < 0) return false;
      const body = src.slice(i, src.indexOf('const upcomingHtml', i));
      const league = /for \(const \{ lg, data \} of leagues\)/.test(body)
        && /\.filter\(f => !f\.played && f\.date >=/.test(body);
      const cup = /for \(const cup of cupList\)/.test(body);
      const ucl = /uclSeasonMatches\(uclSeason\)/.test(body);
      // 空狀態不准再寫死「只有盃賽」——那是「我們只有 X」那種會過期的宣稱
      const empty = !/之後的盃賽/.test(src);
      return league && cup && ucl && empty;
    })()],
    /* 英冠沒有球員頁,給連結等於把讀者送去缺口頁 —— 判斷走 closedPage,
       不要在總覽頁再列一次哪個聯賽有哪些頁。 */
    /* 賽事色塊的註冊表要涵蓋每一個聯賽與三個盃賽 —— 漏掉的那一個不會壞,只會靜靜沒有圖像。
       沒登記的鍵不編色塊:有文字就退回原本的 pill,沒有就空字串。 */
    ['COMPETITIONS 涵蓋每個聯賽與三個盃賽;compBadge 對沒登記的鍵不編圖像', (() => {
      const keys = Object.keys(V.COMPETITIONS ?? {});
      return Object.keys(V.LEAGUES).every(lg => keys.includes(lg))
        && ['ucl', 'facup', 'eflcup'].every(k => keys.includes(k))
        && V.compBadge('nope') === '' && /class="pill tiny"/.test(V.compBadge('nope', { label: '未知' }))
        && /comp-badge/.test(V.compBadge('pl')) && /英超/.test(V.compBadge('pl', { label: true }));
    })()],
    /* **抓 logo 的那一支也有一份手寫的聯賽清單**,而上面那條只守 core.js 那一份。
       2026-09-21 實測:德甲義甲法甲 9/15 上線,`fetch-competition-logos.mjs` 沒人回來加 ——
       `competitions.json` 六張圖裡沒有它們,總覽頁那三個聯賽從上線起印的是縮寫色塊,
       而畫面完全正常、測試全綠。「手寫的聯賽清單」第六次,所以這裡也拿目錄逐個比對。
       守的是**清單**不是**圖**:圖要 runner 上跑那一步才會進倉庫(沙箱連不到),
       用「每個聯賽都要有 logo」當紅線的話,新聯賽上線到下一次抓圖之間會假紅。 */
    ['抓 logo 的清單涵蓋 web/data/leagues 底下每一個聯賽(加上英超與三個盃賽)', (() => {
      const src = readFileSync(join(ROOT, 'scripts', 'fetch-competition-logos.mjs'), 'utf8');
      const block = src.slice(src.indexOf('const COMPETITIONS = ['), src.indexOf('const fresh ='));
      const keys = new Set([...block.matchAll(/\{ key: '([a-z0-9]+)'/g)].map(m => m[1]));
      const onDisk = readdirSync(join(ROOT, 'web', 'data', 'leagues'), { withFileTypes: true })
        .filter(e => e.isDirectory()).map(e => e.name);
      const missing = [...onDisk, 'pl', 'ucl', 'facup', 'eflcup'].filter(k => !keys.has(k));
      /* 只回報:哪幾個聯賽還沒抓到圖。這一行會隨資料變,所以不是紅線(docs:check 的 drifts 同一個分法)。 */
      const logos = existsSync(join(ROOT, 'web', 'data', 'competitions.json'))
        ? Object.keys(JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'competitions.json'), 'utf8')).logos ?? {}) : [];
      const noLogo = [...keys].filter(k => !logos.includes(k));
      console.log(`    賽事 logo:清單 ${keys.size} 個・倉庫裡有圖 ${logos.length} 個・還沒抓到 ${noLogo.join('、') || '—'}`);
      if (missing.length) console.log(`    ✗ 抓取器的清單少了:${missing.join('、')}`);
      return missing.length === 0;
    })()],
    /* 真圖:competitions.json 一定要在(沒抓到就 logos 空,前端退回色塊,檔案不在會 404);
       registerCompetitions 只掛已登記的鍵,不會因為有一張圖就長出一個賽事。 */
    ['competitions.json 存在;有 logo 就是本站的 PNG 圖檔、鍵都在 COMPETITIONS 裡', (() => {
      const p = join(ROOT, 'web', 'data', 'competitions.json');
      if (!existsSync(p)) return false;
      const c = JSON.parse(readFileSync(p, 'utf8'));
      const keys = Object.keys(c.logos ?? {});
      return typeof c.note === 'string' && (keys.length ? true : /尚未抓/.test(c.note))
        && keys.every(k => k in (V.COMPETITIONS ?? {}) && isImageRef(c.logos[k], { webDir: join(ROOT, 'web') }, 'png'));
    })()],
    ['registerCompetitions:已登記的鍵掛上 logo 後 compBadge 畫圖;沒登記的鍵不會被創出來', (() => {
      const before = Object.keys(V.COMPETITIONS).length;
      V.registerCompetitions({ logos: { en2: 'data:image/png;base64,AAAA', nope: 'data:image/png;base64,AAAA', pl: 'not-a-data-uri' } });
      const okImg = /<img[^>]+class="comp-badge logo/.test(V.compBadge('en2'));
      const plStillSpan = /<span class="comp-badge/.test(V.compBadge('pl'));
      delete V.COMPETITIONS.en2.logo;
      return okImg && plStillSpan && Object.keys(V.COMPETITIONS).length === before;
    })()],
    ['總覽、盃賽、搜尋球員都載 competitions 並註冊 logo', (() =>
      ['page-overview.js', 'page-cups.js', 'allplayers-view.js'].every(f => {
        const src = readFileSync(join(ROOT, 'web', 'assets', 'js', f), 'utf8');
        return /'competitions'/.test(src) && /C\.registerCompetitions\(/.test(src);
      }))()],
    /* 「賽事」欄的內容是圖 + 字的 flex 排版,一定靠左顯示;表頭若照預設靠右,標題就飄到另一端
       (使用者要求靠左,2026-09-07)。table() 只對隊伍欄自動判斷,賽事欄要自己標 left。 */
    ['總覽與搜尋球員的「賽事」欄靠左', (() =>
      [['page-overview.js', /label: '賽事'[^\n]*left: true/], ['allplayers-view.js', /label: '賽事'[^\n]*left: true/]]
        .every(([f, re]) => re.test(readFileSync(join(ROOT, 'web', 'assets', 'js', f), 'utf8'))))()],
    /* 使用者 2026-09-07:西甲進行中的比賽點不進分析頁、總覽已開賽的要顯示比數。
       根因是西甲 live.json 沒帶 fixtureId / round(英超那份有),實時頁的卡片退回 href="#"。
       三處守著:build 產物帶 fixtureId、實時頁有對回賽程的保險、總覽載 live 並印比數。 */
    ['西甲與英冠的即時快照帶 fixtureId 與 round(跟英超同約定)', (() =>
      ['build-laliga.mjs', 'build-championship.mjs'].every(f =>
        /fixtureId: fixture\.id \?\? null, round: fixture\.round \?\? null/.test(readFileSync(join(ROOT, 'scripts', f), 'utf8'))))()],
    ['實時戰況頁:產物沒帶 fixtureId 的用賽程對回來(不是退回 href="#")', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'live-board.js'), 'utf8');
      return /fxByPair/.test(src) && /m\.fixtureId == null\) m\.fixtureId = fx\.id/.test(src);
    })()],
    /* 2026-09-26(A4)起總覽只載 overview.json,即時快照是它裡面的 live 鍵(lib/overview.mjs 的 slimLive);
       這裡改守「摘要帶著比分與分鐘的欄位」+「總覽還在印比數」—— 摘要少了 hs / minute 就會靜靜退回「等待資料」。 */
    ['總覽:每個聯賽的即時快照跟著 overview.json 來,已開賽的場次印比數與分鐘(沒有快照才寫「等待資料」)', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-overview.js'), 'utf8');
      const ov = readFileSync(join(ROOT, 'scripts', 'lib', 'overview.mjs'), 'utf8');
      return /loadFrom\(lg, \['overview'\]\)/.test(src) && /live: slimLive\(live\)/.test(ov)
        && ['hs', 'as', 'minute', 'clock', 'period', 'kickoff', 'started', 'finished', 'fetchedAt'].every(k => new RegExp(`\\b${k}:`).test(ov))
        && /u\.live\.hs/.test(src) && /C\.liveMinute\(m, lv\.fetchedAt\)/.test(src) && /C\.countdown\(u\.kick[,)]/.test(src);
    })()],
    /* 盃賽比分的快速通道(2026-09-08)。

       比賽日迴圈每 3 分鐘把新比分推回 repo,但**畫面讀的是部署後的站台** ——
       cups.json 有 1.8 MB、只在部署時重建,所以比分要等最多 12 小時才看得到。
       live.json 早就有這條路(meta.liveFeed 直接讀 raw),盃賽照抄:另寫一份只有比分的小檔。
       網址放在 cups.json 自己身上而不是 meta —— cups.json 是跨聯賽的一份,
       放 meta 的話站在西甲就拿不到(實測過:那時只能退回讀部署後的舊檔)。 */
    ['盃賽有比分快速通道:小檔存在、比 cups.json 小得多、網址在 cups.json 上', (() => {
      const cp = join(ROOT, 'web', 'data', 'cups.json'), lp = join(ROOT, 'web', 'data', 'cups-live.json');
      if (!existsSync(cp)) return true;                       // 還沒 build 出盃賽就不判
      if (!existsSync(lp)) { console.log('      cups-live.json 不存在'); return false; }
      const cups = JSON.parse(readFileSync(cp, 'utf8')), live = JSON.parse(readFileSync(lp, 'utf8'));
      const bigger = statSync(cp).size, smaller = statSync(lp).size;
      const hasFeedField = 'liveFeed' in cups;
      const ids = new Set(live.matches.map(m => String(m.id)));
      // 小檔涵蓋本季每一場(覆蓋是照 id 對的,漏一場那一場就永遠停在部署時的比分)
      const current = (cups.cups ?? []).flatMap(c => (c.seasons ?? []).filter(s => s.current))
        .flatMap(s => (s.rounds ?? []).flatMap(r => r.matches ?? []));
      const missing = current.filter(m => !ids.has(String(m.id))).length;
      if (!hasFeedField) console.log('      cups.json 沒有 liveFeed 欄位');
      if (missing) console.log(`      小檔漏了本季 ${missing} 場`);
      if (smaller > bigger / 4) console.log(`      小檔沒有小多少:${smaller} vs ${bigger}`);
      /* 小檔**不可以比 cups.json 舊**。前端靠 builtAt 擋「拿昨晚的『進行中 1-0』蓋掉
         今天的『終場 2-1』」,而擋下去就等於這條通道沒有作用。

         **第一版寫成「兩個 builtAt 必須相同」,而那條在倉庫裡撐不過一次部署**
         (2026-09-09 紅出來):`epl-live.yml` 的回寫清單有 cups-live.json、**沒有** cups.json
         (那份 1 MB,故意不回寫),所以每次部署完倉庫裡的小檔就比 cups.json 新。
         部署上去的那一份兩者當然同一次建置 —— 但這裡讀的是倉庫,不是部署產物。
         斷言只能守「在倉庫這個狀態下必須成立」的事:小檔比較新是正常的,比較舊才是壞的。 */
      const t = x => Date.parse(x ?? '');
      const notStale = Number.isFinite(t(cups.builtAt)) && Number.isFinite(t(live.builtAt))
        && t(live.builtAt) >= t(cups.builtAt);
      if (!notStale) console.log(`      小檔比 cups.json 舊(這條通道會被前端擋掉):${live.builtAt} < ${cups.builtAt}`);
      return hasFeedField && missing === 0 && smaller < bigger / 4 && notStale;
    })()],
    /* 小檔的第一順位是跨網域的 raw。連不通時瀏覽器不會馬上放棄 —— 實測
       ERR_CONNECTION_RESET 花了 **12.9 秒**才回來,而第一版把它 await 在第一次繪製之前,
       所以那 13 秒畫面上只有「載入資料中…」,**而且不報錯**,看起來就像頁面壞掉。
       兩條都要守:抓取本身有逾時、畫面不等它。 */
    ['即時 feed 的抓取全站一份(C.fetchFeed)而且有逾時;盃賽小檔走同一份', (() => {
      const core = readFileSync(join(ROOT, 'web', 'assets', 'js', 'core.js'), 'utf8');
      const a = core.indexOf('export async function fetchCupsLive'), b = core.indexOf('export async function fetchFeed');
      if (a < 0 || b < 0) { console.log('      core.js 少了 fetchCupsLive 或 fetchFeed'); return false; }
      // 逾時要在共用那份裡;盃賽那份只准是薄包裝(自己再寫一份 fetch 迴圈就會漏掉逾時,第一版就是這樣)
      return /AbortSignal\.timeout\(/.test(core.slice(b, b + 900)) && /return fetchFeed\(/.test(core.slice(a, b))
        && !/await fetch\(/.test(core.slice(a, b));
    })()],
    /* 兩頁都是直線腳本,所以「原始碼裡誰先出現」就是「誰先執行」。
       第一版把覆蓋 await 在繪製之前,這一條就是釘住那個順序。
       (只驗「有沒有 await」不行 —— 覆蓋本來就要 await,差別在它在繪製的前面還是後面。)
       **總覽的錨是頂層敘述(`\n  overlayCupsLive();`,try 裡縮兩格)**(2026-09-26):
       勾選那一輪把輪詢包成 ensurePolling、定義在 render() 之前,函式本體裡就有
       `await overlayCupsLive();` —— 那是定義不是執行,照「第一次出現」找會把它當成覆蓋先跑。 */
    ['盃賽頁、總覽、實時頁與單場面板都是「先畫再覆蓋」:繪製的呼叫在覆蓋之前', (() =>
      [['page-cups.js', '\n  renderComp();', 'overlayLive();'],
       ['page-overview.js', '\n  render();', '\n  overlayCupsLive();'],
       ['page-overview.js', '\n  render();', '\n  overlayLeagueLive()'],
       ['live-board.js', '\n  renderPage();', 'overlayLive();'],
       ['page-analysis.js', 'renderLive(findIn(live), live?.fetchedAt);', 'overlayLive();']].every(([f, draw, overlay]) => {
        const src = readFileSync(join(ROOT, 'web', 'assets', 'js', f), 'utf8');
        const a = src.indexOf(draw), b = src.indexOf(overlay);
        if (a < 0 || b < 0) { console.log(`      ${f}:找不到 ${a < 0 ? draw.trim() : overlay}`); return false; }
        if (a > b) console.log(`      ${f}:覆蓋跑在繪製前面`);
        return a < b;
      }))()],
    /* 重新整理後比分退回部署快照(2026-09-12,使用者在比賽中回報)。
       第一次畫面讀的是 Pages 上那份 live.json(部署當下的快照),而輪詢的第一次在 20 秒後 ——
       頭 20 秒比分退回部署時的狀態,離部署越久退得越多。修法是畫完立刻覆蓋一次再交給輪詢;
       這一條釘住那個序列(直線腳本的原始碼順序就是執行順序)。 */
    ['實時頁與單場面板畫完立刻覆蓋一次、再交給輪詢(重新整理不會退回部署快照 20 秒)', (() =>
      [['live-board.js', 'overlayLive();\n  C.pageInterval(overlayLive, POLL_MS);'],
       ['page-analysis.js', 'overlayLive();\n    C.pageInterval(overlayLive, 20000);']].every(([f, seq]) => {
        const src = readFileSync(join(ROOT, 'web', 'assets', 'js', f), 'utf8');
        if (!src.includes(seq)) console.log(`      ${f}:找不到「先覆蓋一次再輪詢」的序列`);
        return src.includes(seq);
      }))()],
    /* 三個地方各寫一份 fetch 迴圈,只有盃賽那份有逾時;分析頁第一版的退路還寫死英超的路徑。
       抓取與路徑都收進 core,這裡守「沒有人自己再寫一份」。 */
    ['三頁的即時 feed 都走共用的 C.fetchFeed 與 C.liveFeeds,沒有自己再寫 fetch 迴圈或拼路徑', (() => {
      const bad = [];
      for (const f of ['live-board.js', 'page-analysis.js', 'page-overview.js']) {
        const src = readFileSync(join(ROOT, 'web', 'assets', 'js', f), 'utf8');
        if (!/C\.fetchFeed\(/.test(src) || !/C\.liveFeeds\(/.test(src)) bad.push(`${f}:沒用共用函式`);
        if (/await fetch\(/.test(src)) bad.push(`${f}:自己寫了 fetch`);
        if (/data\/leagues\/\$\{[^}]+\}\/live\.json/.test(src) || /'data\/live\.json'/.test(src)) bad.push(`${f}:自己拼 live.json 路徑`);
      }
      for (const b of bad) console.log(`      ${b}`);
      return bad.length === 0;
    })()],
    /* 總覽的「即將到來」原本是算一次的字串常數:盃賽小檔覆蓋後 render() 畫的還是舊字串,
       盃賽的即時比分在這一頁從來沒出現過(接聯賽的即時比分時才發現)。表要在 render() 裡重算。 */
    ['總覽的「即將到來」在 render() 裡重算,覆蓋才進得了畫面(不是算一次的字串常數)', (() => {
      const ov = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-overview.js'), 'utf8');
      const r = ov.indexOf('const render = () => {');
      return r >= 0 && !/const upcomingBlock\b/.test(ov) && ov.slice(r).includes('${upcomingHtml()}')
        && /const upcomingHtml = \(\) => \{ const all = buildUpcoming\(\)/.test(ov);
    })()],
    ['盃賽頁與總覽都走共用的覆蓋函式,而且盃賽頁用 pageInterval 輪詢(不是裸 setInterval)', (() => {
      const core = readFileSync(join(ROOT, 'web', 'assets', 'js', 'core.js'), 'utf8');
      const cups = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-cups.js'), 'utf8');
      const ov = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-overview.js'), 'utf8');
      // 覆蓋前要比時間戳(舊的不覆蓋)
      if (!/t\(live\.builtAt\) < t\(cups\.builtAt\)/.test(core)) { console.log('      applyCupsLive 沒有擋舊檔'); return false; }
      return /export function applyCupsLive/.test(core) && /export async function fetchCupsLive/.test(core)
        && [cups, ov].every(s => /C\.applyCupsLive\(/.test(s) && /C\.fetchCupsLive\(/.test(s))
        && /C\.pageInterval\(async \(\) => \{[\s\S]{0,200}fetchCupsLive/.test(cups)
        && !/setInterval\(/.test(cups);
    })()],
    /* 三聯賽的產物欄位契約(2026-09-08)。

       這一節守的是同一類坑的**第三次**:「產物的欄位名是跟前端的約定」。
       en2 那次是自己給 meta 取名字(同一輪犯四次);es1 那次是即時快照少了 fixtureId
       (實時頁的卡片退回 href="#",使用者點進行中的比賽進不去)。兩次都是**一個聯賽有、
       另一個沒有**,而且不會拋錯、測試也不會紅 —— 只有畫面上少一塊。

       做法跟 test-championship 那一節一樣:逐欄位比對,差異要嘛不存在、要嘛在下面
       這張「已知而且解釋得出來」的表裡。新增欄位只加給一個聯賽時,這條會紅 ——
       那正是要有人來決定「另一個聯賽要不要也給」的時候。 */
    ['各聯賽的 fixtures 欄位一致(差異都要在已知清單裡)', (() => {
      const load = p => (existsSync(join(ROOT, 'web', 'data', ...p)) ? JSON.parse(readFileSync(join(ROOT, 'web', 'data', ...p), 'utf8')) : null);
      /* 聯賽清單掃目錄 —— 寫死的話新聯賽會**靜靜不被比對**,而這一節存在的理由
         正是「一個聯賽有、另一個沒有」不會有任何地方報錯。 */
      const sets = { pl: load(['fixtures.json']) };
      for (const e of readdirSync(join(ROOT, 'web', 'data', 'leagues'), { withFileTypes: true })) {
        if (e.isDirectory()) sets[e.name] = load(['leagues', e.name, 'fixtures.json']);
      }
      /* 已知而且解釋得出來的差異:
         time —— 英超的 FPL 鏡像給的當地開球時間字串,另兩個聯賽的來源沒有這個欄位;
                 前端一律讀 kickoff(ISO),time 只有英超自己的舊版面在用。
         provisional —— 西甲賽程物件上的「未賽但即時來源已記到終場」;英超走官方 FPL,沒有這回事。
         scoreSource / scoreProvisional —— **英超以外每一個聯賽**的主來源都是社群靜態檔,
                 它慢好幾天,所以有一條「獨立來源核對後補比分」的路(lib/league-matches),
                 補進來的場次要標出處與「暫定」。英超走官方 FPL,比分當天就有,
                 沒有這條路 —— 不是漏給,是它不需要。
                 **這裡刻意不寫死聯賽清單**:第一版寫 ['es1','en2'],加德甲之後在 CI 上紅了 ——
                 而本機是綠的,因為沙箱抓不到 football-data.co.uk,本機的德甲根本沒有補過比分,
                 那個欄位當然不會出現。分界線是「主來源是不是官方 feed」,那只有英超,
                 所以條件寫成「英超以外的都可以有」。
         status —— 中止 / 延期 / 取消(2026-10-19),同一條補比分的路從 FotMob 帶來;**只有那一季剛好有
                 這種比賽的聯賽才會出現**(現在只有西甲 RAY–ATH),所以跟 scoreSource 同一個條件。 */
      const fieldsOf = rows => new Set((rows ?? []).flatMap(r => Object.keys(r)));
      const have = Object.fromEntries(Object.entries(sets).filter(([, v]) => Array.isArray(v)).map(([k, v]) => [k, fieldsOf(v)]));
      const leagues = Object.keys(have);
      if (leagues.length < 2) return true;                       // 還沒 build 出來就不判
      const exceptPl = leagues.filter(k => k !== 'pl');
      const KNOWN = { time: ['pl'], provisional: ['es1'], scoreSource: exceptPl, scoreProvisional: exceptPl, status: exceptPl };
      const all = new Set(leagues.flatMap(k => [...have[k]]));
      const problems = [];
      for (const field of all) {
        const missing = leagues.filter(k => !have[k].has(field));
        if (!missing.length) continue;
        const only = leagues.filter(k => have[k].has(field));
        const allowed = KNOWN[field];
        if (allowed && only.every(k => allowed.includes(k))) continue;
        problems.push(`${field}(只有 ${only.join('/')} 有)`);
      }
      if (problems.length) console.log(`      欄位差異:${problems.join('、')}`);
      return problems.length === 0;
    })()],
    /* 盃賽比賽日(2026-09-08):今晚聯賽盃第三輪 16 場、8 支英超隊,而那些場次**不在英超賽程裡** ——
       進場判斷只看 fixtures.json 的話,比賽日工作流根本不會進場,盃賽比分要等 12 小時一次的部署。
       三處守著:進場判斷把盃賽算進去、抓取器的 --live 自己守門、畫面印進行中的比分。 */
    ['進場判斷把本季盃賽場次算進去(只收本站認得的球隊)', (() => {
      const src = readFileSync(join(ROOT, 'scripts', 'live-window.mjs'), 'utf8');
      return /export function cupFixtures/.test(src) && /m\.home\?\.code \|\| m\.away\?\.code/.test(src)
        // 盃賽只走「用開賽時間推」那一半:feed 是英超專用形狀,不能拿它否定盃賽場次
        && /\[\.\.\.fixtures, \.\.\.cupFixtures\(\), \.\.\.uclFixtures\(\)\], live: null/.test(src)
        // 讀 raw 不是產物:cups.json 不進版控,倉庫那份在 build 之前是舊的
        && /'data', 'raw', 'fotmob-cups'/.test(src);
    })()],
    ['盃賽抓取器的 --live 自己守門:比賽窗外一個請求都不發', (() => {
      const src = readFileSync(join(ROOT, 'scripts', 'fetch-fotmob-cups.mjs'), 'utf8');
      return /import \{ inMatchWindow \}/.test(src) && /不發請求/.test(src) && /TTL_LIVE_MS/.test(src);
    })()],
    ['比賽日迴圈會抓盃賽,而且盃賽的 raw 有進提交清單', (() => {
      const y = readFileSync(join(ROOT, '..', '.github', 'workflows', 'epl-matchday.yml'), 'utf8');
      return /npm run cups:live/.test(y) && /git add -f[^\n]*fotmob-cups/.test(y) && /diff --quiet[^\n]*fotmob-cups/.test(y);
    })()],
    ['盃賽頁與總覽都印進行中的比分(state LIVE + liveScore),不編分鐘', (() =>
      ['page-cups.js', 'page-overview.js'].every(f => {
        const src = readFileSync(join(ROOT, 'web', 'assets', 'js', f), 'utf8');
        return /state === 'LIVE'/.test(src) && /liveScore/.test(src);
      }))()],
    /* 一場比賽的時間窗只能有一份(進場判斷與盃賽抓取器都要問) */
    ['比賽時間窗抽成共用的 inMatchWindow,盃賽與歐冠抓取器都不自己寫一份', (() => {
      const w = readFileSync(join(ROOT, 'scripts', 'live-window.mjs'), 'utf8');
      return /export const inMatchWindow/.test(w)
        && ['fetch-fotmob-cups.mjs', 'fetch-ucl.mjs'].every(f => {
          const c = readFileSync(join(ROOT, 'scripts', f), 'utf8');
          return /import \{ inMatchWindow \}/.test(c) && !/LEAD_MIN|TAIL_MIN/.test(c);
        });
    })()],
    /* 歐冠比賽日(2026-09-09):9/8 那六場 21:00 踢完,而 `npm run ucl` 只掛在 12 小時一次的
       部署上 —— raw 最後抓的時間是 16:11(六場都還 SCHEDULED),下一次 04:09,
       於是盃賽頁的預設分頁整整七小時印「已開賽・等待資料」。跟盃賽同三處守著。 */
    ['進場判斷把歐冠場次也算進去(讀 raw、只認 available 的賽季)', (() => {
      const src = readFileSync(join(ROOT, 'scripts', 'live-window.mjs'), 'utf8');
      return /export function uclFixtures/.test(src)
        && /'data', 'raw', 'football-data'/.test(src)
        // 拿不到的賽季會落一份 matches: [] 的空殼,收進來只是雜訊
        && /availability !== 'available'/.test(src);
    })()],
    ['歐冠抓取器的 --live 自己守門,而且比賽中不會把整季清空', (() => {
      const src = readFileSync(join(ROOT, 'scripts', 'fetch-ucl.mjs'), 'utf8');
      return /不發任何請求/.test(src)
        // 2 分鐘一輪的迴圈裡,一次暫時性的 403/404 會把 144 場寫成 []
        && /if \(LIVE\) continue;/.test(src)
        // 積分榜不重抓,但要把上一份帶過去 —— 寫成 null 名次會掉回我們自己排的
        && /standings = prev\?\.standings/.test(src);
    })()],
    ['比賽日迴圈會抓歐冠,而且歐冠的 raw 有進提交清單', (() => {
      const y = readFileSync(join(ROOT, '..', '.github', 'workflows', 'epl-matchday.yml'), 'utf8');
      return /npm run ucl:live/.test(y)
        && /git add -f[^\n]*raw\/football-data\//.test(y)
        && /diff --quiet[^\n]*raw\/football-data\//.test(y);
    })()],
    /* 西甲賽後報告的鏈(2026-09-08):match-details 那條要從手動跑的陣容快取拿 matchId,
       所以 9/3 SportMonks 退訂後新場次一場都沒有。改成逐場資料也能當來源、抓取器也讀逐場資料。 */
    ['西甲賽後報告吃得到逐場資料(game:fetch 那條,跟英冠同一個 toCanonicalDetail)', (() => {
      const src = readFileSync(join(ROOT, 'scripts', 'build-laliga.mjs'), 'utf8');
      return /toCanonicalDetail/.test(src) && /fotmobStats\.matches\?\.\[key\]/.test(src);
    })()],
    ['西甲賽後抓取器的 matchId 改讀逐場資料,不再依賴手動跑的陣容快取', (() => {
      const src = readFileSync(join(ROOT, 'scripts', 'fetch-laliga-fotmob.mjs'), 'utf8');
      return /GAME_DETAILS/.test(src) && /game-details\.json/.test(src);
    })()],
    ['總覽只連得進去的頁才給連結', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-overview.js'), 'utf8');
      return /C\.closedPage\(/.test(src);
    })()],
    ['總覽對沒有球員來源的聯賽不顯示 0', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-overview.js'), 'utf8');
      return /capabilities\?\.players === false/.test(src) && /沒有來源/.test(src);
    })()],
    /* bundle.mjs 自己維護第三份頁面清單。忘了加的話那一頁不會壞,
       只會從單檔版靜靜消失,而分頁版一切正常 —— 實際發生過(總覽)。 */
    ['單檔版的頁面清單涵蓋 web/ 底下每一個 .html', (() => {
      const src = readFileSync(join(ROOT, 'scripts', 'bundle.mjs'), 'utf8');
      const list = /const PAGES = \[([^\]]*)\]/.exec(src)?.[1] ?? '';
      const inBundle = new Set([...list.matchAll(/'([a-z0-9-]+)'/g)].map(m => m[1]));
      const onDisk = readdirSync(join(ROOT, 'web')).filter(f => f.endsWith('.html'))
        .map(f => f.replace(/\.html$/, ''));
      const missing = onDisk.filter(p => !inBundle.has(p));
      return missing.length === 0;
    })()],
    ['overview.html 存在且載入 page-overview.js', (() => {
      const html = readFileSync(join(ROOT, 'web', 'overview.html'), 'utf8');
      return /page-overview\.js/.test(html);
    })()],

    /* ── 比賽日進場判斷(2026-08-29 修)──
       **原本會讓整個高頻更新失效。** live-window 只要讀得到 data/raw/live.json
       就信它,而那是**上一次抓的快照** —— 進場前根本還沒抓。
       實測:Crystal Palace vs Man City 開賽 10 分鐘,而快照是 199 分鐘前的第 1 輪
       (全部 finished),於是回報「不進場,下一場還有 979 分鐘」,手動觸發也進不去。 */
    ['即時資料過期時,改用開賽時間判斷「正在踢」', (() => {
      const now = Date.parse('2026-08-28T19:10:00Z');
      const r = W.decideWindow({
        now,
        fixtures: [{ home: 'CRY', away: 'MCI', kickoff: '2026-08-28T19:00:00Z', played: false },
          { home: 'LIV', away: 'NFO', kickoff: '2026-08-29T11:30:00Z', played: false }],
        // 199 分鐘前的快照,內容是上一輪、全部踢完
        live: { demo: false, fetchedAt: '2026-08-28T15:52:00Z', fixtures: [{ started: true, finished: true }] },
      });
      return r.active === true && r.liveCount === 1 && /開賽時間/.test(r.reason);
    })()],
    ['即時資料夠新時就信它(輪詢迴圈裡剛抓完的那一份)', (() => {
      const now = Date.parse('2026-08-28T19:10:00Z');
      const r = W.decideWindow({
        now,
        fixtures: [{ home: 'CRY', away: 'MCI', kickoff: '2026-08-28T19:00:00Z', played: false }],
        live: { demo: false, fetchedAt: '2026-08-28T19:09:00Z', fixtures: [{ started: true, finished: false }] },
      });
      return r.active === true && /即時資料源/.test(r.reason);
    })()],
    /* 迴圈的退出條件靠這個:最後一場剛踢完,feed 已經說 finished,
       但依開賽時間算還在 TAIL_MIN 內 —— 這時要信 feed 才不會空轉。 */
    ['最後一場剛結束時要收工,不要靠開賽時間空轉', (() => {
      const now = Date.parse('2026-08-28T20:50:00Z');
      const r = W.decideWindow({
        now,
        fixtures: [{ home: 'CRY', away: 'MCI', kickoff: '2026-08-28T19:00:00Z', played: false }],
        live: { demo: false, fetchedAt: '2026-08-28T20:49:00Z', fixtures: [{ started: true, finished: true }] },
      });
      return r.active === false;
    })()],
    ['沒有 fetchedAt 的即時資料當成過期', (() => {
      const now = Date.parse('2026-08-28T19:10:00Z');
      const r = W.decideWindow({
        now,
        fixtures: [{ home: 'CRY', away: 'MCI', kickoff: '2026-08-28T19:00:00Z', played: false }],
        live: { demo: false, fixtures: [{ started: true, finished: true }] },
      });
      return r.active === true && /開賽時間/.test(r.reason);
    })()],
    ['完全沒有即時資料時也判斷得出正在踢', (() => {
      const now = Date.parse('2026-08-28T19:10:00Z');
      const r = W.decideWindow({ now, live: null,
        fixtures: [{ home: 'CRY', away: 'MCI', kickoff: '2026-08-28T19:00:00Z', played: false }] });
      return r.active === true;
    })()],
    ['已完賽的場次不算「正在踢」(補賽改期才不會空轉)', (() => {
      const now = Date.parse('2026-08-28T19:10:00Z');
      const r = W.decideWindow({ now, live: null,
        fixtures: [{ home: 'CRY', away: 'MCI', kickoff: '2026-08-28T19:00:00Z', played: true }] });
      return r.active === false;
    })()],
    ['下一場還很久就不進場', (() => {
      const now = Date.parse('2026-08-28T19:10:00Z');
      const r = W.decideWindow({ now, live: null,
        fixtures: [{ home: 'LIV', away: 'NFO', kickoff: '2026-08-29T11:30:00Z', played: false }] });
      return r.active === false && /下一場還有/.test(r.reason);
    })()],
    /* 進場判斷要認得每個有即時來源的聯賽。原本只讀英超的檔案,
       西甲那支 workflow 因此沒有守衛 —— 排程一開就是不分晝夜每次都打 SportMonks。 */
    ['進場判斷走註冊表,西甲與英超各讀自己的檔', (() => {
      const src = readFileSync(join(ROOT, 'scripts', 'live-window.mjs'), 'utf8');
      return /const LEAGUES = \{/.test(src) && /leagues', 'es1', 'fixtures\.json'/.test(src)
        && /sportmonks-la-liga/.test(src);
    })()],
    ['不認得的聯賽回 active:false,不會誤判成英超',
      W.liveWindow(Date.now(), 'zzz').active === false],
    /* 三支 workflow 的排程 2026-08-29 開回來。西甲那支同時補了守衛 ——
       沒有守衛的「每 5 分鐘」等於沒比賽也每天打 576 次 API。
       (別在 block comment 裡寫 cron 的星號斜線寫法,那會提早把註解關掉。) */
    /* 原本比對的是字面的 `--league=es1`。2026-09-16 那支 workflow 改成逐聯賽迴圈
       (`--league=$lg`,涵蓋 es1/en2/de1/it1/fr1),那個字面就不在了 ——
       **守的東西沒有變**:有沒有問過 live-window、有沒有照它的結果決定進不進場。
       所以比對放寬到「有帶 --league 問」,而不是問了哪一個。 */
    ['比賽日 workflow 有「沒比賽就結束」的守衛', (() => {
      const src = readFileSync(join(ROOT, '..', '.github', 'workflows', 'laliga-matchday.yml'), 'utf8');
      return /live-window\.mjs --league=/.test(src)
        && /steps\.win\.outputs\.active == 'true'/.test(src);
    })()],
    ['三支 workflow 都有排程', (() => {
      return ['epl-live.yml', 'epl-matchday.yml', 'laliga-matchday.yml'].every(f =>
        /cron:/.test(readFileSync(join(ROOT, '..', '.github', 'workflows', f), 'utf8')));
    })()],
    /* **push 觸發刻意不恢復。** 原本 push 到 claude/** 就跑一次完整建置與部署,
       那是關掉排程的主因(高頻更新與部署互相排隊)。 */
    ['部署那支不吃 push 觸發', (() => {
      const src = readFileSync(join(ROOT, '..', '.github', 'workflows', 'epl-live.yml'), 'utf8');
      const on = src.slice(src.indexOf('\non:'), src.indexOf('\npermissions:'));
      return !/^\s*push:/m.test(on);
    })()],
    ['快開賽了就先睡到賽前 75 分再進場', (() => {
      const now = Date.parse('2026-08-28T19:10:00Z');
      const r = W.decideWindow({ now, live: null,
        fixtures: [{ home: 'LIV', away: 'NFO', kickoff: '2026-08-28T21:00:00Z', played: false }] });
      return r.active === true && r.sleepSec === Math.round((110 - 75) * 60);
    })()],

    /* ── 2026-08-29 全案掃描抓到的三處(都是「寫死的事實碰上第三個聯賽」)── */
    ['vault 的走查回測檔走註冊表,不是「不是英超就讀西甲」', (() => {
      const src = readFileSync(join(ROOT, 'scripts', 'build-obsidian.mjs'), 'utf8');
      return /join\(ROOT, 'data', lg\.wf\)/.test(src)
        && /wf: 'backtest-championship-matches\.json'/.test(src)
        && !/backtest-laliga-matches\.json'\s*\)/.test(src.split('const LEAGUES')[1].split('];')[1] ?? '');
    })()],
    /* **手寫的聯賽清單漏過三次**(資產戳漏英冠三個月、加德甲時又找到三份)。
       `build-obsidian.mjs` 的 LEAGUES 不能改成掃目錄 —— `wf` 的檔名沒有規律 ——
       所以在這裡守:`web/data/leagues/` 有的聯賽,vault 一個都不准少,
       而且它指的那個走查回測逐場檔要真的存在(檔名打錯的話那個聯賽的
       賽前預測會靜靜掛不上,vault 看起來完全正常)。 */
    ['vault 的聯賽清單涵蓋 web/data/leagues 底下每一個聯賽', (() => {
      const src = readFileSync(join(ROOT, 'scripts', 'build-obsidian.mjs'), 'utf8');
      const listed = [...src.matchAll(/\{ key: '([a-z0-9]+)', zh: '[^']+', dir: '[^']+', wf: '([^']+)' \}/g)];
      const keys = new Set(listed.map(m => m[1]));
      const onDisk = readdirSync(join(ROOT, 'web', 'data', 'leagues'), { withFileTypes: true })
        .filter(e => e.isDirectory()).map(e => e.name);
      const missing = onDisk.filter(k => !keys.has(k));
      const noFile = listed.filter(m => !existsSync(join(ROOT, 'data', m[2]))).map(m => m[1]);
      if (missing.length || noFile.length) {
        console.log(`    vault 少了:${missing.join('、') || '—'}・回測檔不存在:${noFile.join('、') || '—'}`);
      }
      return keys.has('pl') && missing.length === 0 && noFile.length === 0;
    })()],
    /* `local-sync.mjs`(本機一次同步)原本手寫聯賽順序,加義甲法甲時沒有人回來改 ——
       跑 `npm run local:sync` 只重建四個聯賽,義甲法甲停在舊產物而畫面完全正常。
       現在它掃 `web/data/leagues/`,用 package.json 的 `{聯賽}:build` 當對照表
       (檔名推不出來:es1 → laliga、en2 → championship、de1 → bundesliga…),
       兩種都不是的當場失敗。這裡守的是那張對照表沒有漏人。 */
    ['local:sync 重建 web/data/leagues 底下每一個聯賽', (() => {
      const src = readFileSync(join(ROOT, 'scripts', 'local-sync.mjs'), 'utf8');
      const scanned = /readdirSync\(join\(ROOT, 'web', 'data', 'leagues'\)/.test(src);
      const explicit = ((src.match(/EXPLICIT = new Set\(\[([^\]]*)\]/) ?? [])[1] ?? '')
        .match(/'([a-z0-9]+)'/g)?.map(x => x.replace(/'/g, '')) ?? [];
      const scripts = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts;
      const onDisk = readdirSync(join(ROOT, 'web', 'data', 'leagues'), { withFileTypes: true })
        .filter(e => e.isDirectory()).map(e => e.name);
      const uncovered = onDisk.filter(k => !explicit.includes(k) && !scripts[`${k}:build`]);
      /* 英超那一步要走 `npm run build`(三支的串接),不是直接指 scripts/build.mjs ——
         直接指的話 `stamp-assets.mjs` 不會跑,六個聯賽的 meta.assets 全變 undefined。
         實際發生過:跑完 local:sync 再 npm test 紅 12 條,而這一支的註解從以前就在講資產戳。 */
      const stamps = /await npm\('build'\)/.test(src) && !/run\('scripts\/build\.mjs'\)/.test(src);
      /* 資產戳是那一串的最後一步寫的,所以每一個聯賽都要排在它前面 —— 明確跑的那幾個也是。 */
      const laligaFirst = src.indexOf('build-laliga.mjs') > 0 && src.indexOf('build-laliga.mjs') < src.indexOf("npm('build')");
      if (!scanned || uncovered.length || !laligaFirst || !stamps) {
        console.log(`    掃目錄:${scanned}・沒涵蓋到:${uncovered.join('、') || '—'}・西甲排在英超前:${laligaFirst}・英超走 npm run build(含資產戳):${stamps}`);
      }
      return scanned && uncovered.length === 0 && laligaFirst && stamps;
    })()],
    ['分析頁的「整季 N 場」從回測資料來,不寫死 380', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-analysis.js'), 'utf8');
      return /整季 \$\{mk\.games\} 場/.test(src) && !/整季 380 場/.test(src);
    })()],
    ['首頁的「重跑上季 N 輪」從賽制來,不寫死 38(英冠是 46)', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-index.js'), 'utf8');
      return /roundsPerSeason/.test(src) && !/重跑上季 38 輪/.test(src);
    })()],

    /* ── 勝率曲線的累積器(2026-08-29 加)──
       inPlay 每 2 分鐘算一次就丟,這裡守「存下來」那一段的行為。 */
    ...await (async () => {
      const { appendSamples, historyForSite } = await import('./lib/prob-history.mjs');
      const mk = (over = {}) => ({
        available: true, demo: false, season: '2026-27',
        matches: [{ home: 'CRY', away: 'MCI', started: true, finished: false, hs: 0, as: 0,
          preMatch: { home: 0.45, draw: 0.28, away: 0.27 },
          inplay: { minute: 10, home: 0.4, draw: 0.3, away: 0.3 }, ...over }],
      });
      let st = appendSamples(null, mk());
      // 快照當下的值 —— store 是原地修改的,留引用的話會被後面的呼叫改掉
      const first = JSON.parse(JSON.stringify(st.matches['CRY|MCI'].pts));
      st = appendSamples(st, mk({ inplay: { minute: 10, home: 0.41, draw: 0.3, away: 0.29 } }));
      const sameMin = JSON.parse(JSON.stringify(st.matches['CRY|MCI'].pts));
      st = appendSamples(st, mk({ inplay: { minute: 12, home: 0.38, draw: 0.3, away: 0.32 }, hs: 0, as: 1 }));
      st = appendSamples(st, mk({ finished: true, inplay: { minute: 90, home: 0, draw: 0, away: 1 }, hs: 0, as: 1 }));
      const done = st.matches['CRY|MCI'];
      const after = appendSamples(st, mk({ inplay: { minute: 95, home: 0.5, draw: 0.5, away: 0 } }));
      const demo = appendSamples(null, { ...mk(), demo: true });
      const newSeason = appendSamples(st, { ...mk(), season: '2027-28' });
      /* 賽前 xG 跟錨點同一刻凍結;沒有 xG 的舊錨點回 null,不是 0(2026-09-03) */
      const { preMatchSnapshots } = await import('./lib/prob-history.mjs');
      const withXg = appendSamples(null, mk({ preMatch: { home: 0.45, draw: 0.28, away: 0.27, xgHome: 1.73, xgAway: 1.02 } }));
      const snapXg = preMatchSnapshots(withXg).get('CRY|MCI');
      const snapNo = preMatchSnapshots(st).get('CRY|MCI');
      return [
        ['第一個點是賽前機率(第 0 分)', first[0][0] === 0 && first[0][1] === 0.45, JSON.stringify(first[0])],
        ['賽前 xG 跟錨點同一刻凍結,快照帶出來', snapXg?.xgHome === 1.73 && snapXg?.xgAway === 1.02, JSON.stringify(snapXg)],
        ['沒存 xG 的舊錨點回 null,不是 0', !!snapNo && snapNo.xgHome === null && snapNo.xgAway === null, JSON.stringify(snapNo)],
        ['同一分鐘留最新的一點,不疊', sameMin.length === 2 && sameMin[1][1] === 0.41, String(sameMin.length)],
        ['完賽補收斂點並封存', done.done === true && done.pts.at(-1)[0] === 90 && done.pts.at(-1)[3] === 1, ''],
        ['封存之後不再追加(賽後重跑不會疊點)',
          after.matches['CRY|MCI'].pts.length === done.pts.length, ''],
        ['重播(demo)不累積', demo === null, ''],
        ['換季就重開', newSeason.season === '2027-28' && !newSeason.matches['CRY|MCI'].done, ''],
        ['少於 3 點的場次不進產物',
          Object.keys(historyForSite({ season: 'x', matches: { a: { pts: [[0, 1, 0, 0, 0, 0]], done: false } } }).matches).length === 0, ''],
      ];
    })(),
    ['每個聯賽都有 prob-history 產物(缺一份分析頁會 404)',
      ['data', ...readdirSync(join(ROOT, 'web', 'data', 'leagues'), { withFileTypes: true })
        .filter(e => e.isDirectory()).map(e => `data/leagues/${e.name}`)]
        .every(d => existsSync(join(ROOT, 'web', d, 'prob-history.json'))), ''],
    /* 沒有隊色的聯賽(德甲義甲法甲還沒交付)chartColor 曾經全是 `#NaNNaNNaN`:intoBand(undefined) 算成 NaN,
       而那是非 null 字串,`?? '#9aa0aa'` 永遠輪不到。畫面上是 SVG 拿到無效顏色、線條直接不見,不報錯。 */
    ['intoBand:沒有顏色回 null(讓呼叫端的備案接得到),有顏色照舊',
      intoBand(undefined) === null && intoBand(null) === null && intoBand('') === null
        && /^#[0-9a-f]{6}$/i.test(intoBand('#DB0007') ?? ''), String(intoBand(undefined))],
    ...(() => {
      const bad = [];
      for (const d of ['data', ...readdirSync(join(ROOT, 'web', 'data', 'leagues'), { withFileTypes: true })
        .filter(e => e.isDirectory()).map(e => `data/leagues/${e.name}`)]) {
        for (const f of ['teams.json', 'clubs.json']) {
          const path = join(ROOT, 'web', d, f);
          if (!existsSync(path)) continue;
          const j = JSON.parse(readFileSync(path, 'utf8'));
          const list = Array.isArray(j) ? j : (j.teams ?? j.clubs ?? []);
          for (const t of list) if (t.chartColor != null && !/^#[0-9a-f]{6}$/i.test(t.chartColor)) bad.push(`${d}/${f} ${t.code} ${t.chartColor}`);
        }
      }
      return [['每個聯賽的 chartColor 都是有效的六位色碼(或 null)', bad.length === 0, bad.slice(0, 4).join('; ')]];
    })(),
    /* 缺口頁「現在看得到的」那一排原本把 allplayers / duel 印成英文鍵名 —— 它們是「探索」裡的分頁,沒有標籤。 */
    ['缺口頁「現在看得到的」只列有標籤的頁(不印 allplayers / duel 這種鍵名)',
      /\.filter\(p => \[\.\.\.PAGES, \.\.\.SITE_PAGES\]\.some\(\(\[n\]\) => n === p\)\)/
        .test(readFileSync(join(ROOT, 'web', 'assets', 'js', 'core.js'), 'utf8')), ''],
    /* C.table 的第一次 render 排在 microtask 裡。英超球員頁的下拉同時掛 oninput 與 onchange,選一次連畫兩張表,
       第一張的 render 跑的時候容器已經被第二張蓋掉 → null.querySelector 拋錯(2026-09-24 點擊掃描抓到)。 */
    ['C.table:容器已經不在 DOM 裡時 render 直接收手,不拋錯',
      /const el = document\.getElementById\(id\);\s*if \(!el\) return;\s*el\.querySelector\('table'\)/
        .test(readFileSync(join(ROOT, 'web', 'assets', 'js', 'core.js'), 'utf8')), ''],
    /* Understat 那條球員頁用上游的隊名查隊碼。德甲的 Augsburg / Schalke 04 / St. Pauli 在名冊上是
       「FC Augsburg」之類,前端逐字比對不到 → 球隊欄印上游原名、沒有隊徽、點下去是不存在的隊碼
       (2026-09-24 全站掃描)。前端改成也收 build 對好的 `teamCodes`;這裡守**兩邊加起來每個隊名都查得到**,
       負向對照:把前端那一段拿掉,德甲就會回到三個查不到。 */
    ...(() => {
      const pageSrc = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-players.js'), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      const usesCodes = /p\.teamCodes\[i\]/.test(pageSrc);
      const norm = v => String(v ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      const miss = [];
      for (const e of readdirSync(join(ROOT, 'web', 'data', 'leagues'), { withFileTypes: true })) {
        if (!e.isDirectory()) continue;
        const d = join(ROOT, 'web', 'data', 'leagues', e.name);
        const L = existsSync(join(d, 'leaders.json')) ? JSON.parse(readFileSync(join(d, 'leaders.json'), 'utf8')) : null;
        if (L?.source !== 'Understat') continue;
        const players = JSON.parse(readFileSync(join(d, 'players.json'), 'utf8'));
        const keys = new Set();
        for (const f of ['clubs.json', 'teams.json']) {
          if (!existsSync(join(d, f))) continue;
          for (const t of JSON.parse(readFileSync(join(d, f), 'utf8'))) for (const v of [t.code, t.en, t.zh, t.of, t.understat, ...(t.alias ?? [])]) if (norm(v)) keys.add(norm(v));
        }
        if (usesCodes) for (const p of players) if (p.teams?.length === p.teamCodes?.length) p.teams.forEach((n, i) => { if (p.teamCodes[i]) keys.add(norm(n)); });
        for (const p of players) for (const n of p.teams ?? []) if (!keys.has(norm(n)) && !miss.includes(`${e.name}:${n}`)) miss.push(`${e.name}:${n}`);
      }
      return [['Understat 球員頁:每個上游隊名都查得到隊碼(名冊 + build 對好的 teamCodes)', usesCodes && miss.length === 0,
        usesCodes ? miss.slice(0, 5).join('、') : '前端沒有收 teamCodes']];
    })(),

    /* ── 近 10 場風格位移(A 層,2026-08-29 加)── */
    ...await (async () => {
      const { styleTrendFor, teamMatchRows, attachTrendPercentiles, seasonRuler } = await import('./lib/style-trend.mjs');
      const csv = 'Div,Date,HomeTeam,AwayTeam,FTHG,FTAG,HS,AS,HST,AST,HC,AC,HY,AY,HR,AR\n'
        + 'E0,10/08/2025,Alpha,Beta,2,1,15,8,6,3,7,2,1,2,0,0\n'
        + 'E0,17/08/2025,Beta,Alpha,0,0,10,12,2,5,4,6,3,1,1,0\n';
      const rows = teamMatchRows(csv, { codeOf: n => ({ Alpha: 'AAA', Beta: 'BBB' }[n] ?? null) });
      const aaa = rows.get('AAA');
      const mk = n => Array.from({ length: n }, (_, i) => ({
        date: `2026-0${1 + Math.floor(i / 28)}-${String((i % 28) + 1).padStart(2, '0')}`,
        sf: 10, sa: 10, stf: 4, sta: 4, cf: 5, ca: 5, cards: 2, gf: 1, ga: 1, htgf: 1, htga: 0 }));
      const full = styleTrendFor({ lastRows: mk(38), curRows: mk(2) });
      const promoted = styleTrendFor({ lastRows: [], curRows: mk(6) });
      const thin = styleTrendFor({ lastRows: [], curRows: mk(3) });
      return [
        ['季檔逐場解析:主客展開、欄位對邊', aaa?.length === 2
          && aaa[0].sf === 15 && aaa[0].sa === 8 && aaa[1].sf === 12 && aaa[1].home === false,
          JSON.stringify(aaa?.[1] ?? null)],
        ['視窗取最近 10 場且跨季', full && full.recent.games === 10 && full.currentSeasonGames === 2, ''],
        ['上季完整才給基準與位移', full && full.baseline?.games === 38 && full.delta != null, ''],
        /* 升班馬拿英冠基準比會把「聯賽變強」誤讀成「打法變了」—— 基準一定是 null。 */
        ['升班馬沒有上季基準,delta 為 null', promoted && promoted.baseline === null && promoted.delta === null, ''],
        ['不足 5 場整包 null(三場的平均是雜訊)', thin === null, ''],
        /* 疊層雷達的級分(2026-08-29 加,同日依使用者建議改成**固定尺**)。
           第一版是近況池跟基準池分開 —— 兩個池各自會動,「6→9」分不出是
           你變了還是別隊變了。現在兩層共用同一把尺:上季全季全部球隊的分布
           (含降級隊)。被射門/被射正/牌反向:雷達慣例是越外越好。 */
        ...(() => {
          const lo = styleTrendFor({ lastRows: mk(38), curRows: mk(2) });                    // sa=10
          const hi = styleTrendFor({ lastRows: mk(38).map(r => ({ ...r, sa: 20 })), curRows: [] }); // 被射門多
          const noBase = styleTrendFor({ lastRows: [], curRows: mk(6) });
          const m = new Map([['LO', lo], ['HI', hi], ['NB', noBase]]);
          /* 尺含一支「已降級」的隊(REL):它不在 m 裡,但在上季 CSV 裡 —— 尺要算它 */
          const ruler = seasonRuler(new Map([
            ['LO', mk(38)], ['HI', mk(38).map(r => ({ ...r, sa: 20 }))], ['REL', mk(38).map(r => ({ ...r, sf: 20 }))],
          ]));
          attachTrendPercentiles(m, { ruler });
          const inRange = t => Object.values(t.recentPct).every(v => v >= 0 && v <= 100);
          return [
            ['疊層級分:每隊都有 recentPct 且 0~100、尺含降級隊', ruler.teams === 3
              && [...m.values()].every(t => t.recentPct && inRange(t)), ''],
            ['防守壓制反向:被射門多的隊 suppress 級分較低', hi.recentPct.suppress < lo.recentPct.suppress,
              `hi=${hi.recentPct.suppress} lo=${lo.recentPct.suppress}`],
            /* 兩層同一把尺:同一個值不管在哪一層,百分位必須一樣 ——
               這就是「箭頭只有一個意思」的那條性質 */
            ['兩層同尺:近況值等於上季值時,兩層百分位相同', lo.recentPct.suppress === lo.baselinePct.suppress
              && lo.recentPct.volume === lo.baselinePct.volume, ''],
            ['沒有上季基準的隊 baselinePct 為 null、尺大小照實記', noBase.baselinePct === null
              && noBase.pctPool.ruler === 3, ''],
            /* xG 三軸(2026-08-29):逐場 xG join 齊才用 XG 組,半套不硬用 */
        ...(() => {
          const mkXg = n => mk(n).map((r, i) => ({ ...r, xg: 1.5, xga: 1.2, date: r.date + '' }));
          const full = styleTrendFor({ lastRows: mkXg(38), curRows: mkXg(2) });
          const holey = styleTrendFor({ lastRows: mkXg(38), curRows: [...mkXg(1), { ...mk(1)[0], xg: null, xga: null }] });
          const m2 = new Map([['XX', full], ['YY', holey]]);
          const ruler2 = seasonRuler(new Map([['XX', mkXg(38)], ['YY', mkXg(38)]]));
          attachTrendPercentiles(m2, { ruler: ruler2 });
          return [
            ['xG 視窗完整 → XG 組(前三軸與主雷達同名)', full.recent.xg === 1.5
              && m2.get('XX').axesMode === 'xg' && m2.get('XX').axes[0].key === 'atk'
              && m2.get('XX').axes[0].label === '進攻火力', ''],
            ['xG 缺一場 → 整組退回實測軸,不用半套平均', holey.recent.xg === null
              && m2.get('YY').axesMode === 'measured' && m2.get('YY').axes.some(a => a.key === 'volume'), ''],
            ['尺記錄 xG 完整視窗數', ruler2.xgWindows === ruler2.windows && ruler2.windows > 0, ''],
            /* xG 缺口要記下來交給畫面(2026-11-07):Understat 11-02 起停更,視窗一跨過去就退回實測軸 ——
               畫面不可以講成「這個聯賽沒有來源」。分三種:有接、缺在最後幾場(上游還沒跟上)/ 有接、零星缺 / 根本沒接(不記) */
            ...(() => {
              const stale = styleTrendFor({ lastRows: mkXg(38), curRows: [...mkXg(2), ...mk(3).map(r => ({ ...r, date: '2026-12-0' + r.date.slice(-1), xg: null, xga: null }))] });
              const none = styleTrendFor({ lastRows: mk(38), curRows: mk(2) });
              return [
                ['xG 缺在最後幾場 → xgGap 記缺幾場、最後一場有 xG 的日期、trailing', stale.xgGap?.missing === 3
                  && stale.xgGap.total === 10 && stale.xgGap.trailing === true && stale.xgGap.lastXgDate === mkXg(2).at(-1).date,
                  JSON.stringify(stale.xgGap)],
                ...(() => {
                  const sporadic = styleTrendFor({ lastRows: mkXg(38), curRows: [
                    { ...mk(1)[0], date: '2026-11-01', xg: null, xga: null }, { ...mkXg(1)[0], date: '2026-11-08' }] });
                  return [['xG 零星缺一場(後面還有 xG)→ trailing 是 false', sporadic.xgGap?.missing === 1
                    && sporadic.xgGap.trailing === false && sporadic.xgGap.lastXgDate === '2026-11-08', JSON.stringify(sporadic.xgGap)]];
                })(),
                ['完整 → 沒有 xgGap;沒接 xG 的聯賽 → 也沒有(那是另一句話)', full.xgGap === null && none.xgGap === null, ''],
              ];
            })(),
          ];
        })(),
        /* 球隊頁的位移卡:有接 xG 但視窗缺場要講「只到某天」,不可以講成「沒有來源」;沒接的聯賽講「這張卡沒接」 */
        ['球隊頁:xG 缺口與「沒接」是兩句話', (() => {
          const pt = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-teams.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
          return /: st\.xgGap\s*\?/.test(pt) && /只到 \$\{C\.dateFull\(st\.xgGap\.lastXgDate\)\}/.test(pt)
            && !/逐場 xG 在這個聯賽沒有來源/.test(pt) && !/逐場 xG 只有本季有免費來源/.test(pt);
        })()],
        /* 德義法的位移雷達(2026-11-07 修):尺要用 `{ ruler }` 傳、而且是逐隊的 Map ——
           原本直接傳 seasonRuler(攤平的陣列),函式拿不到 ruler 就 return,9/15 上線起一張雷達都沒畫 */
        ['德義法的位移雷達有級分(尺用 { ruler } 傳)', (() => {
          const bl = readFileSync(join(ROOT, 'scripts', 'lib', 'build-league.mjs'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
          return /attachTrendPercentiles\(styleTrendBy, \{ ruler: seasonRuler\(lastRows\) \}\)/.test(bl);
        })()],
        ['產物:英超與西甲的位移雷達用 XG 組、英冠維持實測組', (() => {

          const pl = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'teams.json'), 'utf8'));
          const en = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'leagues', 'en2', 'teams.json'), 'utf8'));
          /* 「XG 組」或「有接 xG、只是視窗裡缺幾場」都算對(2026-11-07):原本只數 XG 組 ≥ 15,
             Understat 停更、這週的比賽一進季檔,二十隊全部退回實測軸 —— 那是上游時差,不是本站的錯,
             而這一條擋部署(「上游時差寫成 CI 紅線」那條坑)。紅線守的是「沒有一隊靜靜掉成實測軸而不講為什麼」。 */
          const plXg = pl.filter(t => t.styleTrend?.axesMode === 'xg' || t.styleTrend?.xgGap).length;
          const enOk = en.filter(t => t.styleTrend).every(t => t.styleTrend.axesMode === 'measured');
          return plXg >= 15 && enOk;
        })()],
        ['逐場 xG 快取:每隊逐場比分已對回本站賽果(rejected 空)', (() => {
          const st = JSON.parse(readFileSync(join(ROOT, 'data', 'raw', 'understat', 'team-dates.json'), 'utf8'));
          const last = st.seasons['2025-26'];
          return Object.keys(last).length >= 20 && Object.values(last).every(t => t.verified)
            && (st.rejected ?? []).length === 0;
        })()],
        ['沒有上季 CSV(尺是空的)就不給級分,前端只畫表', (() => {
              const solo = new Map([['X', styleTrendFor({ lastRows: [], curRows: mk(6) })]]);
              attachTrendPercentiles(solo, { ruler: seasonRuler(new Map()) });
              return solo.get('X').recentPct === undefined;
            })(), ''],
          ];
        })(),
      ];
    })(),
    ['產物:多數球隊有位移資料、每隊有雷達覆蓋標註', (() => {
      const teams = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'teams.json'), 'utf8'));
      const withTrend = teams.filter(t => t.styleTrend).length;
      const withCov = teams.filter(t => t.radarCoverage).length;
      return withTrend >= 15 && withCov >= 18;
    })()],
    ['位移卡與雷達標註都講了「不進模型」與換帥警語', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-teams.js'), 'utf8');
      return /不影響模型勝率/.test(src) && /它描述的是前任的打法/.test(src);
    })()],
    /* 位移雷達不准疊在主雷達上:主雷達那六軸是 xG 系,近 10 場沒有逐場 xG 來源。
       位移卡自己畫、自己一組軸(逐場可測的欄位),core.radar 用 dash 分層。 */
    ['位移卡有疊層雷達:上季實線、近況虛線、反向軸有說明', (() => {
      const pg = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-teams.js'), 'utf8');
      const core = readFileSync(join(ROOT, 'web', 'assets', 'js', 'core.js'), 'utf8');
      return /st\.recentPct/.test(pg) && /dash: '6 5'/.test(pg) && /反向/.test(pg)
        && /stroke-dasharray/.test(core);
    })()],
    /* 使用者要求:百分位改 10 級分呈現。級分只是顯示層(每 10 分一級,10 最高),
       底層還是百分位 —— 隊數與說明都要跟著資料,不寫死 20。 */
    /* 位移標籤與軸序(2026-08-29,使用者要求跟主雷達對得起來):
       攻擊軸在上、防守在右下與下;標籤只給級分動 ≥2 的軸,±1 是雜訊不追。 */
    ['位移雷達:軸組由資料決定(st.axes)、XG 組照主雷達位置重排、位移標籤 ≥2 級', (() => {
      const pg = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-teams.js'), 'utf8');
      return /st\.axes \?\?/.test(pg) && /'atk', 'fin', 'defx'/.test(pg)
        && /Math\.abs\(x\.d\) >= 2/.test(pg) && /打法沒有明顯位移/.test(pg)
        && /同名同義/.test(pg);
    })()],
    ['雷達軸標 10 級分:兩張雷達都開、說明講了級分、隊數不寫死', (() => {
      const pg = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-teams.js'), 'utf8');
      const core = readFileSync(join(ROOT, 'web', 'assets', 'js', 'core.js'), 'utf8');
      const calls = pg.match(/C\.radar\([^;]*?levels: true/gs) ?? [];
      return calls.length >= 2 && /levelOf/.test(core)
        && /Math\.min\(10, Math\.floor\(\(v \?\? 0\) \/ 10\) \+ 1\)/.test(core)
        && /\$\{teams\.length\} 隊/.test(pg) && !/20 隊中的百分位/.test(pg);
    })()],
    ['產物:西甲球隊也有位移資料(SP1 逐場統計)', (() => {
      const teams = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'leagues', 'es1', 'teams.json'), 'utf8'));
      const withTrend = teams.filter(t => t.styleTrend);
      return withTrend.length >= 15 && withTrend.every(t => t.styleTrend.recentPct);
    })()],
    /* 使用者回饋:點對戰要直接進分析,不要先開抽屜再點一次。
       抽屜只留給沒有分析頁的場次(往季賽果)。 */
    ['賽程表點列直達分析頁,沒有分析的才開抽屜', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'fixture-list.js'), 'utf8');
      return /f\.season === meta\.currentSeason && f\.played\) \|\| hasFullAnalysis\(f\)/.test(src)
        && /location\.href = C\.link\('analysis', \{ id: f\.id \}\)/.test(src);
    })()],
    /* 總覽的「即將到來」(2026-08-29,使用者要求):全部聯賽 + 盃賽合在一張表。
       天數窗不用固定筆數(固定筆數會把一輪切一半);盃賽只列本站名冊球隊的場次
       (足總盃資格賽一輪幾百場低級別比賽);占位的 00:00Z 標時間待定。 */
    ['總覽有「即將到來」:7 天窗、盃賽過濾低級別、占位時間標待定、倒數會走', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-overview.js'), 'utf8');
      return /即將到來/.test(src) && /7 \* 86400000/.test(src)
        && /covered\(m\.home\) && !covered\(m\.away\)/.test(src)
        && /T00:00:00Z/.test(src) && /時間待定/.test(src)
        && /startCountdowns/.test(src);
    })()],
    /* 隊徽 + 整列可點(使用者要求)。**聯賽**的隊徽從各聯賽自己的名冊拿 ——
       隊碼跨聯賽重複(BUR),全域登錄是後蓋前。
       **盃賽那幾列不一樣**:這一條以前釘 `cupCrests[m.home?.sourceId]`,而那張查表
       刻意只收本站沒有隊碼的球隊 —— 於是英超與英冠球隊的盃賽場次在這張表上
       **一張隊徽都沒有**,旁邊第九級的球隊反而有,而且一個錯都不報。
       (歐冠那幾列早就做對了:uclCrest 先看 code 再看 external。)改走共用的 C.cupCrest。 */
    ['總覽即將到來:聯賽隊徽走各聯賽名冊、盃賽走共用的 cupCrest、整列點擊進分析', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-overview.js'), 'utf8');
      return /hCrest: h\?\.crest/.test(src) && /hCrest: C\.cupCrest\(m\.home, cupIdent\)/.test(src)
        && /onRow: u => \{ if \(u\.link\) location\.href = u\.link; \}/.test(src);
    })()],
    /* 使用者指定:總覽的即將賽程不列英冠(一輪 12 場會蓋過主要聯賽;盃賽裡英冠球隊的場次照列)。
       **2026-09-26 起這是「預設不勾」,不是寫死的排除** —— 使用者要了勾選(「總攬可以勾選要看到
       即將到來的賽事類別」),英冠成了勾選列上的一格。這一條以前釘的是 `if (UPCOMING_HIDE.has(lg)) continue;`,
       照那個寫法讀者勾了也看不到;改的時候在這裡寫明,不要看到「測試紅了」就把寫法改回去。
       勾選本身的規則在 checkUpcomingPicks。 */
    ['總覽即將到來:英冠預設不勾(使用者先前的決定),而且是預設不是寫死的排除', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-overview.js'), 'utf8');
      return /UPCOMING_DEFAULT_OFF = new Set\(\['en2'\]\)/.test(src)
        && /on: !UPCOMING_DEFAULT_OFF\.has\(lg\)/.test(src)
        && !/UPCOMING_DEFAULT_OFF\.has\(lg\)\) continue/.test(src)
        && !/UPCOMING_HIDE/.test(src);
    })()],
    /* 賽事圖像(使用者要求):即將到來的每一列用 compBadge 標賽事,而且歐冠也在表裡 ——
       以前只列英格蘭盃賽,歐冠週的比賽在總覽上看不到。

       **2026-09-15 改掉這一條原本釘的東西**:它釘的是 `uclSeason?.leagueMatches`,
       而那正是 bug —— 淘汰賽的場次在 `rounds[].ties[].legs[]`,只讀聯賽階段的話
       二月起十六強不會出現在這張表,而九月測不出來(本季 rounds 是 0)。
       現在釘共用的 `C.uclSeasonMatches`。舊斷言釘著 bug 本身這件事本站踩過
       (盃賽隊徽那次),所以在這裡寫明,不要看到「測試紅了」就把寫法改回去。 */
    ['總覽即將到來:賽事用 compBadge 標、歐冠(含淘汰賽)也列進來', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-overview.js'), 'utf8');
      return /C\.compBadge\(u\.compKey/.test(src) && /compKey: 'ucl'/.test(src)
        && /C\.uclSeasonMatches\(uclSeason\)/.test(src) && /'ucl-teams'/.test(src);
    })()],

    /* ── 教練職涯史核對器(B 層,2026-08-29)── */
    ...await (async () => {
      const { verifyCareers } = await import('./verify-coach-careers.mjs');
      const { createHash } = await import('node:crypto');
      const ctx = {
        rosters: { pl: new Map([['CHE', { name: 'Calum McFarlane', since: null }],
          ['AVL', { name: 'Unai Emery', since: '2022-10-24' }]]),
          es1: new Map([['RMA', { name: 'José Mário Dos Santos Mourinho Félix', since: null }]]),
          en2: new Map([['LIN', { name: 'Chris Cohen & Tom Shaw', since: '2026-05-29' }]]) },
        teamCodes: { pl: new Map(), es1: new Map(), en2: new Map() },
        seasons: { pl: [], es1: [], en2: [] }, membership: { pl: new Map(), es1: new Map(), en2: new Map() },
      };
      ctx.allClubNames = ['derby county', 'aston villa'];
      /* 成員資格的小宇宙:pl 只有 2026-27 一季,而 WOL 不在裡面 —— 用來測開放式任期 */
      ctx.teamCodes.pl = new Map([['wolverhampton wanderers', 'WOL']]);
      ctx.seasons.pl = ['2024-25', '2026-27'];
      ctx.membership.pl = new Map([['2024-25', new Set(['WOL'])], ['2026-27', new Set(['AVL'])]]);
      const run = coaches => verifyCareers({ coaches }, ctx);
      const wrong = run([{ league: 'pl', team: 'CHE', name: 'Xabi Alonso', current: {}, previous: [] }]);
      /* 西班牙雙姓:最後一個 token 不是姓氏的全部。第一版拿它當姓,冤枉了四筆 —— 對錯人比對不到糟。 */
      const variant = run([{ league: 'es1', team: 'RMA', name: 'José Mourinho', current: {}, previous: [] }]);
      const duo = run([{ league: 'en2', team: 'LIN', name: 'Tom Shaw', current: {}, previous: [] }]);
      const selfContra = run([{ league: 'pl', team: 'AVL', name: 'Unai Emery', firstHeadCoachJob: true,
        current: { club: 'Aston Villa' }, previous: [], note: 'Derby County 官方公告寫明那是他的第一份管理工作' }]);
      /* 「官方稱這是他的第一份工作」講的是現職、沒點名別隊 —— 不能定罪(冤枉過 Arteta) */
      const firstOk = run([{ league: 'pl', team: 'AVL', name: 'Unai Emery', firstHeadCoachJob: true,
        current: { club: 'Aston Villa' }, previous: [], note: '官方任命報導明確稱這是他的第一份管理工作' }]);
      const dayVsMonth = run([{ league: 'en2', team: 'LIN', name: 'Chris Cohen',
        current: { club: 'Lincoln City', from: '2026-05-29' }, previous: [] }]);
      /* 開放式任期(to null):只核對起始賽季。拿未來賽季的成員資格去否定會冤枉真紀錄 */
      const openEnd = run([{ league: 'pl', team: 'AVL', name: 'Unai Emery', current: { club: 'Aston Villa' },
        previous: [{ club: 'Wolverhampton Wanderers', competition: 'Premier League', from: '2024-12-19', to: null }] }]);
      return [
        ['職涯核對:與官方名冊不同人 → 定罪', wrong.pl.verdict === 'rejected'
          && wrong.pl.convictions.some(c => c.includes('不是同一人')), ''],
        ['職涯核對:西班牙雙姓變體不冤枉(Mourinho ≠ Félix 姓)', variant.es1.convictions.length === 0
          && variant.es1.labelIssues.length === 1, JSON.stringify(variant.es1.convictions)],
        ['職涯核對:雙教頭「甲 & 乙」拆開對,單人名字配得上', duo.en2.convictions.length === 0, ''],
        ['職涯核對:宣稱第一份工作、note 點名別隊 → 自我矛盾定罪', selfContra.pl.verdict === 'rejected', ''],
        ['職涯核對:「第一份」指的是現職、沒點名別隊 → 不定罪(冤枉過 Arteta)',
          firstOk.pl.convictions.length === 0, JSON.stringify(firstOk.pl.convictions)],
        ['職涯核對:本站 since 是日精度時 ±14 天容忍', dayVsMonth.en2.convictions.length === 0, ''],
        ['職涯核對:離任日 null 只核對起始賽季,不拿未來賽季冤枉(Pereira 的 Wolves)',
          openEnd.pl.convictions.length === 0 && openEnd.pl.notes.some(n => n.includes('只核對了起始賽季')),
          JSON.stringify(openEnd.pl.convictions)],
        /* 聯賽標錯的跨聯賽偵測:任期落在持有賽季、球隊卻不在宣稱聯賽的登錄表、
           反而在另一個聯賽找得到 → 定罪(Mowbray 的 WBA 標成英超,實際在英冠)。
           任期在持有賽季之外的同樣情況只記無法核對,不冤枉。 */
        ...(() => {
          ctx.teamCodes.en2.set('west bromwich albion', 'WBA');
          const mk = (from, to) => run([{ league: 'en2', team: 'LIN', name: 'Chris Cohen', current: { club: 'Lincoln City' },
            previous: [{ club: 'West Bromwich Albion', competition: 'Premier League', from, to }] }]);
          const inHeld = mk('2025-01-17', '2025-04-21');   // pl 持有 2024-25
          const outside = mk('2018-01-01', '2018-04-01');  // 持有賽季之外
          return [
            ['職涯核對:聯賽標錯(持有賽季內、隊在別的聯賽)→ 定罪',
              inHeld.en2.verdict === 'rejected' && inHeld.en2.convictions.some(c => c.includes('從未出現在該聯賽')),
              JSON.stringify(inHeld.en2.convictions)],
            ['職涯核對:同樣情況但任期在持有賽季外 → 只記無法核對', outside.en2.convictions.length === 0
              && outside.en2.notes.some(n => n.includes('無法核對')), ''],
          ];
        })(),
        ['職涯核對:收件匣在的話,核對產物要在而且 sha 對得上', (() => {
          const inboxPath = join(ROOT, 'data', 'manual', 'coach-careers.json');
          if (!existsSync(inboxPath)) return true;
          const vPath = join(ROOT, 'data', 'coach-careers-verified.json');
          if (!existsSync(vPath)) return false;
          const v = JSON.parse(readFileSync(vPath, 'utf8'));
          return v.inboxSha256 === createHash('sha256').update(readFileSync(inboxPath, 'utf8')).digest('hex');
        })()],
        /* 產物:核對通過的職涯要真的掛上教練卡。風格是本站從季檔算的 ——
           場均值要附同期聯賽平均與場次;沒有逐場來源的聯賽只列任期事實。
           斷言綁「形狀」不綁人名,重交付換人也不會歪。

           **守的是「名冊上有這一隊,就一定要掛上」,不是「published 有幾筆就要掛幾筆」。**
           原本比的是總數,於是 2026-09-14 的 CI 紅在一件跟 build 無關的事上:
           LaLiga 官方教練那一步 19/20 頁(一頁 404),名冊少一位教練 →
           掛上 16 筆對 published 17 筆 → 整個部署被擋。掛不上的原因是
           **那一隊今天不在名冊上**,不是本站把它弄丟了。
           (抓取器那一頭也修了:這一輪失敗的球隊保留上一輪那一筆。兩邊都要,
           因為保留只在「上一輪抓到過」時有用。)
           所以拆成三件事:名冊上有的必須掛上(紅線)、掛上的形狀要對(紅線)、
           名冊上沒有的只印一行(上游缺口)。 */
        ['產物:通過的前任期掛上各聯賽 coaches.json,含風格或缺席原因', (() => {
          const vPath = join(ROOT, 'data', 'coach-careers-verified.json');
          if (!existsSync(vPath)) return true;
          const v = JSON.parse(readFileSync(vPath, 'utf8'));
          const okOne = c =>
            (c.career.style && c.career.style.games >= 5 && c.career.style.perGame.sf > 0
              && c.career.style.leagueAvg.sf > 0)
            || (!c.career.style && typeof c.career.styleUnavailable === 'string' && c.career.styleUnavailable.length > 0);
          const files = { pl: 'web/data/coaches.json', es1: 'web/data/leagues/es1/coaches.json', en2: 'web/data/leagues/en2/coaches.json' };
          const absent = [];
          for (const [lg, f] of Object.entries(files)) {
            // 掛得上的條件跟 attachCareers 一樣:同一個隊碼、而且真的有前任期
            const pub = (v.published ?? []).filter(r => r.league === lg && r.previous?.length);
            const data = JSON.parse(readFileSync(join(ROOT, ...f.split('/')), 'utf8'));
            const arr = data.coaches ?? data;
            const byTeam = new Map(arr.map(c => [c.team, c]));
            const withCareer = arr.filter(c => c.career);
            if (!withCareer.every(okOne)) return false;
            for (const rec of pub) {
              const co = byTeam.get(rec.team);
              if (!co) { absent.push(`${lg}/${rec.team}`); continue; }   // 名冊上沒這一隊 → 上游缺口
              if (!co.career) return false;                              // 名冊上有卻沒掛 → 本站的 bug
            }
            // 掛上的不可以多於 published(多出來的代表掛了沒核對過的)
            if (withCareer.length > pub.length) return false;
          }
          if (absent.length) {
            console.log(`  · 教練名冊上暫時沒有這幾隊,前任期掛不上(上游缺口,不擋):${absent.join('、')}`);
          }
          return true;
        })()],
        /* 外國聯賽的任期風格(2026-08-29 靜態季檔回填):人工對照表 + 三道守門 */
        ...await (async () => {
          const { tenureStyle } = await import('./lib/coach-career.mjs');
          const ok = tenureStyle(ROOT, { club: 'RB Leipzig', competition: 'Bundesliga', country: 'Germany',
            from: '2022-09-08', to: '2025-03-30' });
          const wrongCountry = tenureStyle(ROOT, { club: 'X', competition: 'Serie A', country: 'Brazil',
            from: '2022-01-01', to: '2023-01-01' });
          const noAlias = tenureStyle(ROOT, { club: 'Foo FC', competition: 'Bundesliga', country: 'Germany',
            from: '2022-01-01', to: '2023-01-01' });
          return [
            ['外國任期:萊比錫 90 場德甲、附同期聯賽平均', ok.style?.games === 90
              && ok.style.leagueZh === '德甲' && ok.style.leagueAvg.sf > 0, JSON.stringify(ok.reason ?? '')],
            ['外國任期:同名聯賽 country 對不上 → 拒算(義甲 ≠ 巴甲)',
              !wrongCountry.style && /不同名同姓|拒算/.test(wrongCountry.reason), wrongCountry.reason ?? ''],
            ['外國任期:沒有人工對照 → 照實說,不模糊比對',
              !noAlias.style && /人工對照/.test(noAlias.reason), noAlias.reason ?? ''],
            /* 拼字錯/層級錯要跟涵蓋不足分開講:Ramis 的 Espanyol 被交付標成西甲,
               實際當季在西乙 —— 新守門讓它現形,而不是偽裝成資料缺口 */
            ['外國任期:隊不在季檔 → 講「找不到」不講「涵蓋不足」', (() => {
              const r = tenureStyle(ROOT, { club: 'RCD Espanyol', competition: 'La Liga', country: 'Spain',
                from: '2023-11-01', to: '2024-03-01' });
              return !r.style && /找不到/.test(r.reason);
            })(), ''],
          ];
        })(),
        ['前端:教練卡有前任期區塊,講了「球隊表現 ≠ 教練個人風格」與跨聯賽不可比', (() => {
          const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-teams.js'), 'utf8');
          return /careerBlock/.test(src) && /球隊表現 ≠ 教練個人風格/.test(src)
            && /不可直接互比/.test(src) && /只列核對過的任期事實/.test(src);
        })()],
      ];
    })(),

    /* ── 球員核心契約(跨聯賽統一層,2026-08-29)──
       聯集 + null(沒有資料 ≠ 0)、不帶照片、兩邊鍵集合逐鍵相同。 */
    ['球員核心:兩聯賽鍵集合相同、賽季列鍵相同', (() => {
      const pl = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'players-core.json'), 'utf8'));
      const es = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'leagues', 'es1', 'players-core.json'), 'utf8'));
      const k = r => JSON.stringify(Object.keys(r).sort());
      const sk = r => JSON.stringify(Object.keys(r.seasons.find(Boolean) ?? {}).sort());
      const plS = pl.find(r => r.seasons.length), esS = es.find(r => r.seasons.length);
      return pl.length > 400 && es.length > 400 && k(pl[0]) === k(es[0]) && sk(plS) === sk(esS);
    })()],
    ['球員核心:null 政策(西甲身價/狀態全 null、英超逐場射門 null、無照片)', (() => {
      const pl = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'players-core.json'), 'utf8'));
      const es = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'leagues', 'es1', 'players-core.json'), 'utf8'));
      return es.every(r => r.price === null && r.status === null)
        && pl.every(r => r.seasons.every(s => s.shots === null && s.keyPasses === null))
        && pl.every(r => !('photo' in r)) && es.every(r => !('photo' in r));
    })()],
    /* 核心層的數字要對得回富資料 —— 統一層不是另一份事實,是同一份的映射 */
    ['球員核心:進球總和對得回各聯賽的 players.json', (() => {
      const plFull = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'players.json'), 'utf8'));
      const pl = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'players-core.json'), 'utf8'));
      const meta = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'meta.json'), 'utf8'));
      const coreCur = pl.reduce((n, r) => n + (r.seasons.find(s => s.season === meta.currentSeason)?.goals ?? 0), 0);
      const fullCur = plFull.reduce((n, p) => n + ((p.current?.minutes > 0 ? p.current.goals : 0) ?? 0), 0);
      const esFull = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'leagues', 'es1', 'players.json'), 'utf8'));
      const es = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'leagues', 'es1', 'players-core.json'), 'utf8'));
      const esCore = es.reduce((n, r) => n + r.seasons.reduce((m, s) => m + (s.goals ?? 0), 0), 0);
      const esFullSum = esFull.reduce((n, p) => n + (p.minutes > 0 ? (p.goals ?? 0) : 0), 0);
      return coreCur === fullCur && esCore === esFullSum;
    })()],
    /* ── 跨聯賽球員搜尋頁(2026-08-29,使用者要求:掛盃賽右邊,各聯賽自己的照舊)── */
    ['總球員頁:只在 SITE_PAGES、聯賽從註冊表來、不混排、空欄不畫', (() => {
      const core = readFileSync(join(ROOT, 'web', 'assets', 'js', 'core.js'), 'utf8');
      /* 2026-09-03 併進「探索」單頁:內容搬到 allplayers-view.js,
         page-allplayers.js 只剩轉址。導覽列由 explore 那一格承載。 */
      const pg = readFileSync(join(ROOT, 'web', 'assets', 'js', 'allplayers-view.js'), 'utf8');
      const redirect = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-allplayers.js'), 'utf8');
      const bundle = readFileSync(join(ROOT, 'scripts', 'bundle.mjs'), 'utf8');
      const sitePagesBlock = core.slice(core.indexOf('const SITE_PAGES'), core.indexOf('const PAGES'));
      return sitePagesBlock.includes("'explore'")                      // 導覽列上是 explore,不是三格
        && !sitePagesBlock.includes("['allplayers'")                   // 舊的那一格已經拿掉
        && /location\.replace/.test(redirect)                          // 舊網址保留轉址(書籤不斷)
        && /'allplayers-view'/.test(bundle)                            // 單檔版清單(靜靜消失那條坑)
        && /Object\.keys\(C\.LEAGUES\)/.test(pg)                       // 註冊表,不寫死聯賽
        && /不可直接互比/.test(pg)                                     // xG/xA 模型不同的警語
        && /聯賽籤/.test(pg)                                           // 合併表:每列標出處
        && /photoBy/.test(pg) && /crestBy/.test(pg)                    // 頭貼懶載入、隊徽分聯賽表(隊碼會撞)
        && /gapNote/.test(pg)                                          // 英冠缺席講原因
        && /!= null/.test(pg) && /'—'/.test(pg);                       // null 不畫成 0
    })()],
    /* 三個渲染器(FPL / Understat / 逐場累加)共用同一份跨聯賽搜尋 —— 複製會悄悄過期。
       2026-09-15 加英冠那一個時把數字從 2 改成 3:**釘的是「每個渲染器都有」**,
       所以用渲染器的數量當基準,不要寫死一個會過期的常數。
       2026-11-07 改成勾選搜尋範圍:每個渲染器都有勾選框、掛載點、本聯賽的表包在 #localPool,重畫表格後都呼叫 applyScope;
       合併表與「未勾選的聯賽另有幾筆」都走 allplayers-view 的同一份快取(core 不再留一份 crossLeaguePlayers)。 */
    ['跨聯賽搜尋:勾選範圍、懶載入、不合併同人、跨池警語、每個渲染器都共用同一份', (() => {
      const core = readFileSync(join(ROOT, 'web', 'assets', 'js', 'core.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      const pg = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-players.js'), 'utf8');
      const av = readFileSync(join(ROOT, 'web', 'assets', 'js', 'allplayers-view.js'), 'utf8');
      const renderers = (pg.match(/id="xleague"/g) ?? []).length;   // 每個渲染器的版面各放一個掛載點
      return renderers >= 3
        && (pg.match(/\$\{scopeChecks\(\)\}/g) ?? []).length === renderers
        && (pg.match(/<div id="localPool">/g) ?? []).length === renderers
        && (pg.match(/^\s*applyScope\(\);$/gm) ?? []).length === renderers
        && !/crossLeaguePlayers|_playersCoreCache/.test(core) && !/crossLeaguePlayers/.test(pg)
        && /export async function otherHits/.test(av) && /otherHits\(q, unchecked\)/.test(pg)
        && /同名不代表同一人/.test(av) && /不可直接互比/.test(av);
    })()],

    /* ── 中場/戰況講評(2026-08-29,使用者要求)──
       規則生成、每句只引用算好的數字;FPL 分鐘在中場停 45 → 43~50 標中場。 */
    ...await (async () => {
      const { buildMatchReport } = await import('./lib/matchreport.mjs');
      const mkFix = minute => ({
        key: 'AAA|BBB', home: 'AAA', away: 'BBB', kickoff: '2026-08-29T11:30:00Z',
        started: true, finished: false, minutes: minute, hs: 0, as: 1,
        lineups: { AAA: [], BBB: [] },
      });
      const args = { prediction: { home: 0.5, draw: 0.25, away: 0.25, xgHome: 1.8, xgAway: 1.0 },
        tactics: new Map(), zh: c => c };
      const ht = buildMatchReport({ fixture: mkFix(45), ...args });
      const mid = buildMatchReport({ fixture: mkFix(30), ...args });
      const done = buildMatchReport({ fixture: { ...mkFix(90), finished: true }, ...args });
      /* 富數據夾具:場上數據句(威脅/防守負荷/撲救/BPS)要從 FPL 合計長出來 */
      const mkP = (name, pos, o = {}) => ({ name, pos, code: name, starts: 1, minutes: 60,
        xG: 0, xA: 0, goals: 0, assists: 0, yellow: 0, red: 0, saves: 0, conceded: 0, xGC: 0,
        bps: 0, threat: 0, creativity: 0, influence: 0, tackles: 0, recoveries: 0, cbi: 0, ...o });
      const rich = buildMatchReport({ fixture: { ...mkFix(60), lineups: {
        AAA: [mkP('GkA', 'GK', { saves: 4, influence: 20 }),
          mkP('DefA', 'DEF', { tackles: 8, recoveries: 12, cbi: 10, influence: 15, yellow: 1 })],
        BBB: [mkP('GkB', 'GK', { influence: 5 }),
          mkP('AtkB', 'FWD', { threat: 55, creativity: 30, influence: 40, bps: 31, yellow: 1 }),
          mkP('MidB', 'MID', { threat: 10, influence: 10, yellow: 1 })],
      } }, ...args, official: { clock: "70'00" } });
      return [
        ['講評:43~50 分標中場、其餘標戰況、完場不給', ht.liveSummary?.kind === 'ht'
          && mid.liveSummary?.kind === 'live' && done.liveSummary == null, ''],
        ['講評:句子引用比分/勝率位移/下一球(全是算好的數字)', (() => {
          const t = ht.liveSummary.paragraphs.join('');
          return /上半場結束/.test(t) && /0:1/.test(t) && /百分點/.test(t) && /下一球/.test(t);
        })(), ''],
        ['講評:場上數據句(威脅/防守負荷/撲救/牌/BPS)從 FPL 合計長出來', (() => {
          const t = rich.liveSummary.paragraphs.join('');
          return /進攻威脅值 0:65/.test(t) && t.includes('AtkB(55)')
            && /搶斷\+回收\+解圍 30 對 0/.test(t) && /GkA 4 次/.test(t)
            && /3 張黃牌/.test(t) && t.includes('AtkB(BBB,31 分)');
        })(), ''],
        ['講評:指數還是 0 的比賽不長場上數據句(0:0 是雜訊不是資訊)', (() => {
          const t = ht.liveSummary.paragraphs.join('');
          return !/威脅值/.test(t) && !/防守端/.test(t) && !/BPS/.test(t);
        })(), ''],
        ['講評:官方比賽鐘進 feed(FPL 分鐘塊狀跳,顯示要靠它當錨)', rich.clock === "70'00" && ht.clock == null, ''],
        ['講評:sides.stats 是全隊加總且欄位齊(前端場上數據表吃這份)', (() => {
          const s = rich.sides.AAA.stats, b = rich.sides.BBB.stats;
          return s.tackles === 8 && s.recoveries === 12 && s.cbi === 10 && s.influence === 35
            && b.threat === 65 && b.topThreat?.name === 'AtkB' && s.topThreat === null;
        })(), ''],
        ['講評:前端掛在實時抽屜、標自動生成', (() => {
          const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'live-board.js'), 'utf8');
          return /liveSummary/.test(src) && /中場講評/.test(src) && /自動生成/.test(src);
        })()],
        /* 原本守「rebase 失敗要 abort、推不出去要重置」(2026-08-29 卡死那課)。2026-10-30 起迴圈不再推預設分支,
           也就沒有 rebase:本機提交只是記帳,推的是 live-data.mjs 用暫存 index 拼出來的那一則,撞了就重抓重做。
           卡死那課的性質換成「迴圈裡沒有任何會留下半途狀態的 git 操作」。 */
        ['比賽日迴圈:不在迴圈裡 rebase / pull,也不推預設分支(卡死那課換了形狀)', (() =>
          ['epl-matchday.yml', 'laliga-matchday.yml'].every(f => {
            const wf = readFileSync(join(ROOT, '..', '.github', 'workflows', f), 'utf8');
            return !/git pull --rebase|git rebase |reset --hard/.test(wf) && !/git push[^\n]*GITHUB_REF_NAME/.test(wf);
          }))()],
      ];
    })(),

    /* ── 租借往來卡(2026-08-29 深夜)──
       跨聯賽單一份掛英超目錄、等級走到畫面上、核對器內部輸出不外洩。 */
    ['租借往來:單一份資料、等級分開標、evidence 不進前端', (() => {
      const loans = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'loans.json'), 'utf8'));
      const pg = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-teams.js'), 'utf8');
      return loans.records.length > 500
        && loans.records.every(r => !('evidence' in r) && ['confirmed', 'consistent'].includes(r.verdict))
        && !existsSync(join(ROOT, 'web', 'data', 'leagues', 'es1', 'loans.json'))   // 跨聯賽只有一份
        && /loadFrom\('pl', \['loans'\]\)/.test(pg)
        && /已確認/.test(pg) && /無矛盾/.test(pg) && /兩者可信度不同/.test(pg)
        && /if \(!recs\.length\) return ''/.test(pg);   // 沒紀錄不留空卡
    })()],

    /* ── 即時機率的校準量測(2026-08-29,只量不改模型)──
       Brier 對照「賽前凍結」、0 分錨點與 90+ 收斂點不計、落後方專表、
       樣本不足要明講。數學用合成資料驗到小數。 */
    ...await (async () => {
      const { inplayCalibration } = await import('./lib/inplay-calibration.mjs');
      const store = { season: '2026-27', matches: {
        'AAA|BBB': { done: true, pts: [
          [0, 0.5, 0.3, 0.2, 0, 0],      // 賽前錨點:不計
          [10, 0.6, 0.25, 0.15, 1, 0],   // 主隊領先
          [80, 0.9, 0.08, 0.02, 1, 0],
          [90, 1, 0, 0, 1, 0],           // 收斂點:不計(抄答案)
        ] },
        'CCC|DDD': { done: false, pts: [[0, 0.4, 0.3, 0.3, 0, 0], [10, 0.4, 0.3, 0.3, 0, 0], [20, 0.4, 0.3, 0.3, 0, 0]] },
      } };
      const r = inplayCalibration(store);
      const near = (x, y) => Math.abs(x - y) < 1e-9;
      return [
        ['校準:未完賽不計、0 分錨點與 90 收斂點不計', r.matches === 1 && r.points === 2, ''],
        ['校準:Brier 算得對(0.6/0.25/0.15 對主勝 → 0.245;凍結 0.38)', (() => {
          const c = r.cells.find(x => x.band === '1-15' && x.state === 'lead');
          return c && near(c.brier, 0.245) && near(c.brierPre, 0.38) && c.matches === 1;
        })(), ''],
        ['校準:落後方表(模型給 0.15、實際 0 翻盤)', (() => {
          const t = r.trailing.find(x => x.band === '1-15');
          return t && near(t.avgProb, 0.15) && t.comebackRate === 0 && t.n === 1;
        })(), ''],
        ['校準:樣本不足要明講(verdict=insufficient、門檻 30 場)',
          r.verdict === 'insufficient' && r.minMatches === 30, ''],
        ['校準:build 產出資料集、模型頁有量測節與不足警語', (() => {
          const pm = readFileSync(join(ROOT, 'web', 'assets', 'js', 'model-view.js'), 'utf8');
          const b = readFileSync(join(ROOT, 'scripts', 'build.mjs'), 'utf8');
          /* 2026-09-25 起即時勝率改過一次(時間曲線,走 tune:inplay 另外驗收的那條路),
             所以這一節的提示不能再寫「只量不改模型」—— 它自己仍然只量(本季比賽中記下來的點),
             改模型的依據在上面那一節(從 inplay-tuning 讀)。 */
          return /樣本還不夠下結論/.test(pm) && /凍結不動/.test(pm) && /本季比賽中記下來的點・只量/.test(pm)
            && !/只量不改模型/.test(pm.replace(/\/\*[\s\S]*?\*\//g, ''))
            && /loadFrom\('pl', \['inplay-tuning'\]\)/.test(pm) && /function inplayCurveSection/.test(pm)
            && /inplay-calibration/.test(b)
            && existsSync(join(ROOT, 'web', 'data', 'inplay-calibration.json'));
        })(), ''],
      ];
    })(),

    ['模擬遊玩(取代對戰模擬):只掛探索頁、誠實界線寫在畫面上、種子可重播、只開英超', (() => {
      const core = readFileSync(join(ROOT, 'web', 'assets', 'js', 'core.js'), 'utf8');
      /* 2026-09-03 對戰模擬重製成「模擬遊玩」(獨立管線,見 scripts/game/ 與 game-*.js)。
         內容在 game-view.js;view 鍵留 duel,舊書籤不斷。 */
      const pg = readFileSync(join(ROOT, 'web', 'assets', 'js', 'game-view.js'), 'utf8');
      const pc = readFileSync(join(ROOT, 'web', 'assets', 'js', 'predict-core.js'), 'utf8');
      const bundleSrc = readFileSync(join(ROOT, 'scripts', 'bundle.mjs'), 'utf8');
      const explore = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-explore.js'), 'utf8');
      const sitePagesBlock = core.slice(core.indexOf('const SITE_PAGES'), core.indexOf('const SECTIONS'));
      const pagesBlock = core.slice(core.indexOf('const PAGES = ['), core.indexOf('export const pageLabel'));
      return sitePagesBlock.includes("['explore', '探索']")
        && sitePagesBlock.indexOf("'cups'") < sitePagesBlock.indexOf("'explore'")   // 盃賽旁邊
        && !sitePagesBlock.includes("['duel'")                        // 舊的三格都拿掉了
        && /renderGame/.test(explore) && /clearPageTimers/.test(explore)  // 換分頁要收計時器
        && !pagesBlock.includes("'duel'")
        && !existsSync(join(ROOT, 'web', 'assets', 'js', 'duel-view.js'))   // 舊 view 已移除,不留兩份
        /* 只開英超:明確清單,不是「不是某聯賽就開」的二元式 */
        && /GAME_LEAGUES = \['pl'\]/.test(pg) && /GAME_LEAGUES\.includes\(lg\)/.test(pg)
        /* 生圖素材(2026-08-30):各壓在 300KB 內、img 全掛 onerror 隱藏 ——
           單檔版沒有圖檔,要優雅降級不是破圖。hero 那張 2026-09-03 拿掉了。 */
        && !existsSync(join(ROOT, 'web', 'assets', 'img', 'duel-hero.webp'))
        && ['pitch', 'goal', 'halftime', 'fulltime', 'dice'].every(n => {
          const f = join(ROOT, 'web', 'assets', 'img', `duel-${n}.webp`);
          return existsSync(f) && statSync(f).size < 300 * 1024;
        })
        && !/img src="assets\/img\/duel-[^"]*"(?![^>]*(?:onerror|\$\{HIDE\}))/.test(pg)
        /* ── 2026-09-16 階段 3:畫面換成連續時間引擎 ──
           斷言比**性質**不比寫法(CLAUDE.md):這裡守的是「頁面跑的是連續引擎、而且沒有剪接」,
           不是某一支函式叫什麼。舊的回合制那三支(duel-anim / game-engine / game-playback)
           2026-09-25 連同它們的測試一起拆了 —— 頁面九天沒有 import 它們,而它們的測試兩次擋住部署。 */
        && (() => {
          const live = readFileSync(join(ROOT, 'web', 'assets', 'js', 'game-live.js'), 'utf8');
          const pitch = readFileSync(join(ROOT, 'web', 'assets', 'js', 'game-pitch.js'), 'utf8');
          const importsOf = src => [...src.matchAll(/from '\.\/([a-z0-9-]+)\.js/g)].map(m => m[1]);
          const viewImports = importsOf(pg);
          return /createLiveMatch/.test(pg) && /mountPitch/.test(pg)
            && viewImports.includes('game-live') && viewImports.includes('game-pitch')
            && /'game-live'/.test(bundleSrc) && /'game-pitch'/.test(bundleSrc) && /'game-sim'/.test(bundleSrc)
            /* 轉接層只翻譯,不自己做模型決定:它不可以有亂數 */
            && !/Math\.random|rng\(/.test(live)
            /* 球場只畫,不決定誰跑去哪:它不可以 import 引擎 */
            && !importsOf(pitch).length
            && /seededRng\(state\.seed \^|state\.seed/.test(pg);
        })()
        /* 誠實界線:遊戲不是預測、哪些是真的那張圖例、而且要講出「沒有剪接」 */
        && /不是本站預測/.test(pg) && /沒有 Dixon-Coles/.test(pg) && /這張圖哪些是真的/.test(pg)
        && /沒有劇本、沒有剪接/.test(pg) && /inPlaySim/.test(pg)
        && /seededRng/.test(pc) && /mulberry32/.test(pc)            // 種子亂數,同種子重播同一場
        /* 戰術指令:面板在畫面上、標「本季實際」、**而且要講出哪幾軸還沒掛上來** ——
           留幾個拉了沒反應的按鈕比沒有更糟,所以那句話本身是紅線。

           **比性質不比寫法。** 第一版釘死字面「還沒接上新引擎的指令」,而 2026-09-19
           把直接度掛上畫面那一輪順手把文案改好了(「還沒掛上來的指令」)—— 它要守的事
           **一件都沒少**,這條卻紅了,而且紅在開發分支上沒有人看(那一則沒有合併進
           部署分支,所以 CI 沒紅)。本站記過「測試釘死實作的寫法,重構之後紅在
           『行為沒變』上」,而這是它的文案版。
           現在守三件事:① 名單從 `TACTIC_TODO` **算出來**(不是手寫,加一軸不會忘);
           ② 那個名單**真的被插進畫面的字串**;③ 同一句話裡要出現「指令」與「還沒」。 */
        && /setTactics/.test(pg) && /本季實際/.test(pg)
        && /LIVE_TACTICS/.test(pg) && /TACTIC_TODO\.map\(/.test(pg)
        && (() => {
          const at = pg.indexOf('${C.esc(todo)}');
          if (at < 0) return false;
          const near = pg.slice(Math.max(0, at - 120), at + 40);
          return near.includes('指令') && near.includes('還沒');
        })()
        /* ── 2026-09-17 階段 2c:控球接上真實值 ──
           守兩件事:(1) 引擎真的讀了側寫的 `possession`(POSS_K 與 keep 都在);
           (2) 「目標控球率」的式子**只有一份**,在引擎裡 —— 畫面跟它要,不自己再算一次。
           第二條是本站付過代價的那一類:同一個轉換抄兩份,改了一邊另一邊會悄悄過期。
           盯的是**那個數字綁到誰**(`const pTarget = match.possTarget()`),不是「畫面裡有沒有出現
           possession 這個字」—— 球隊資訊卡本來就在印兩隊的真實控球率,那不是重算目標值。
           負向對照驗過:把原本那兩行(自己從側寫算 pTarget)貼回去,這條就紅。
           掃之前剝註解:講這條規則的註解自己就寫著 possTarget。 */
        && (() => {
          const strip = src => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
          const sim = strip(readFileSync(join(ROOT, 'web', 'assets', 'js', 'game-sim.js'), 'utf8'));
          const live = strip(readFileSync(join(ROOT, 'web', 'assets', 'js', 'game-live.js'), 'utf8'));
          const view = strip(pg);
          /* 2026-10-03 讀法收進 possAt(中立場要用主客場加權平均),字面的 `possession?.home?.mean` 不在了 ——
             守的還是同一件事:控球的輸入來自側寫的 possession,而且 pmRaw 真的走它。 */
          return /const POSS_K = [0-9.]+;/.test(sim)
            && /const possAt = [^\n]*\n\s*const p = teamOf\(code\)\?\.possession;/.test(sim) && /const pmRaw = possAt\(/.test(sim)
            && /possTarget:/.test(sim) && /possTarget:/.test(live)
            && /const pTarget = match\.possTarget\(\);/.test(view);
        })()
        /* 播放:時間倍率,不是剪接。速度清單在 game-live(純資料,測得到) */
        && /LIVE_SPEEDS/.test(pg) && /export const LIVE_SPEEDS/.test(readFileSync(join(ROOT, 'web', 'assets', 'js', 'game-live.js'), 'utf8'))
        && !/planPlayback|modeFor|skipSeq/.test(pg) && /跳到結果/.test(pg)
        /* 計時器走 pageInterval(裸 setInterval 是老坑);rAF 自己要收 */
        && /cancelAnimationFrame/.test(pg)
        && /C\.pageInterval/.test(pg) && !pg.includes(' setInterval(');
    })()],

    /* ── 歐冠賽程表(2026-09-03 加)──────────────────────────
       144 場一直都在 `leagueMatches` 裡(開球時間 31 種、matchday 1~8),
       但盃賽頁只畫了一張全 0 的積分榜 —— **抓到了卻沒接上**,跟外電那次一樣。
       而且頁首還寫著「上游還沒有開球時間與輪次」,那句話已經是假的。 */
    ...(() => {
      const uv = readFileSync(join(ROOT, 'web', 'assets', 'js', 'ucl-view.js'), 'utf8');
      const ucl = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'ucl.json'), 'utf8'));
      const cur = (ucl.seasons ?? []).find(x => (x.played ?? 0) < (x.total ?? 0));
      const games = cur?.leagueMatches ?? [];
      return [
        ['歐冠賽程表有畫出來,而且帶倒數',
          /function leagueFixtures/.test(uv) && /C\.countdown\(m\.kickoff\)/.test(uv)
          && /C\.startCountdowns\(\)/.test(uv)],
        /* 2026-09-12 改規則:原本守的是「還沒踢完的最小輪次」,而那條規則讓第 1 輪踢完後
           18 個比分從畫面上消失(頁面跳到一個月後的第 2 輪、又沒有切換鈕)。
           現在預設由 core.js 的 defaultMatchday 決定(離現在最近;進行中優先;平手時有賽果的贏),
           規則本身在 checkMatchdayDefault 那一節逐條驗,這裡只守「畫面走的是那一份」。 */
        ['預設輪次走 core.js 的 defaultMatchday,而且每一輪都有切換鈕',
          /C\.defaultMatchday\(/.test(uv) && /data-md=/.test(uv)],
        /* 掃的是**頁首那段介紹**,不是整個檔案 —— `drawView` 裡也有同一句話,
           但那條路徑只在「上游真的只給了抽籤」時走(availability === 'draw-only'),
           在那個狀態下那句話是對的。整份掃會把還沒發生的狀態一起判死。 */
        ['頁首不再說「上游還沒有開球時間與輪次」(那句話已經不成立)', (() => {
          const i = uv.indexOf('<p class="small muted">');
          const intro = uv.slice(i, uv.indexOf('</p>', i));
          return i > 0 && !/開球時間與輪次/.test(intro) && /沒得交叉核對/.test(intro);
        })()],
        ['進行中那一季的賽程確實有開球時間與輪次(不是佔位值)',
          games.length === 0 || (games.every(m => m.kickoff && m.matchday != null)
            && new Set(games.map(m => m.kickoff)).size > 1),
          games.length ? `${games.length} 場・${new Set(games.map(m => m.kickoff)).size} 種開球時間` : '(沒有進行中的賽季)'],
        // 以前這條是 /沒有勝率預測/ —— 階段 C 之後只靠一段註解在撐,守的東西早就不成立
        ['賽程表講清楚勝率只給兩隊都有跨聯賽評分的場次', /勝率只給兩隊都有跨聯賽評分的場次/.test(uv)],
      ];
    })(),

    /* ── 上季最終戰績搬家(2026-09-03 加)────────────────────── */
    ...(() => {
      const idx = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-index.js'), 'utf8');
      const tm = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-teams.js'), 'utf8');
      return [
        /* 2026-11-07 起它是「各隊總表」(上季戰績 + 戰術欄,戰術頁併進球隊頁時併的) */
        ['上季最終戰績(各隊總表)在球隊頁,不在首頁',
          /<h2>各隊總表<\/h2>/.test(tm) && !/<h2>(上季最終戰績|各隊總表)<\/h2>/.test(idx)],
        ['球隊頁有載入 table 資料集(忘了加的話整段靜靜不畫)',
          /'form', 'table'\)/.test(tm) && /form, table \} =/.test(tm)],
        /* 上季戰績搬走之後首頁一度不載 table;2026-11-07 實時戰況併進首頁,本季積分榜跟著來,
           table 又載回來了 —— 守的是「載它是為了積分榜」,不是「不准載」(上季戰績仍只在球隊頁,上面那一條守著)。 */
        ['首頁載 table 是給合併進來的積分榜用的(live-board 畫)', /'table'/.test(idx) && /mountLiveBoard\(/.test(idx)
          && /function mountLiveBoard\(el, \{ meta, fixtures, table,/.test(readFileSync(join(ROOT, 'web', 'assets', 'js', 'live-board.js'), 'utf8'))],
        ['沒有那份資料就整段不畫,不留空殼', /if \(!rows\.length\) return ''/.test(tm)],
      ];
    })(),

    /* ── 探索單頁(2026-09-03 加)──────────────────────────────
       足球知識 / 對戰模擬 / 球員搜尋併成一頁三個分頁。做法照歐冠併進盃賽:
       內容抽成 view 模組,舊網址保留轉址。 */
    ...(() => {
      const core = readFileSync(join(ROOT, 'web', 'assets', 'js', 'core.js'), 'utf8');
      const ex = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-explore.js'), 'utf8');
      const bundle = readFileSync(join(ROOT, 'scripts', 'bundle.mjs'), 'utf8');
      const site = core.slice(core.indexOf('const SITE_PAGES'), core.indexOf('const SECTIONS'));
      const olds = ['knowledge', 'duel', 'allplayers'];
      return [
        ['三個舊分頁不再各佔導覽列一格',
          olds.every(k => !site.includes(`['${k}',`)) && site.includes("['explore', '探索']")],
        ['三個舊網址都保留轉址(書籤與外連不斷)',
          olds.every(k => /location\.replace/.test(
            readFileSync(join(ROOT, 'web', 'assets', 'js', `page-${k}.js`), 'utf8')))],
        /* 對戰模擬 2026-09-03 重製成模擬遊玩,view 模組叫 game-view */
        ['三個 view 模組都進了單檔版的共用清單(忘了改的話會從單檔版靜靜消失)',
          ['knowledge-view', 'game-view', 'allplayers-view'].every(k => bundle.includes(`'${k}'`)) && bundle.includes("'explore'")],
        /* 那三個模組原本是整頁的主人(app.innerHTML = ...),直接讓它們寫進
           這一頁的 #app 會把分頁列一起蓋掉,所以要給內層容器。 */
        ['每個 view 拿到的是內層容器,不是整頁的 #app',
          /const body = document\.getElementById\('exploreBody'\)/.test(ex)
          && /v\.render\(body\)/.test(ex)],
        /* 對戰模擬有 rAF 迴圈與 pageInterval;不收的話換到別的分頁它還在背景跑
           (單檔版的 hash 路由踩過同一個坑)。 */
        ['換分頁前會收掉上一頁的計時器', /C\.clearPageTimers\(\)/.test(ex)],
        ['網址跟著分頁走,但用 replaceState(上一頁要回到上一個頁面)',
          /searchParams\.set\('view'/.test(ex) && /history\.replaceState/.test(ex)
          && !/history\.pushState/.test(ex)],
      ];
    })(),

    /* ── 手機版面(2026-09-03 加)──────────────────────────────
       測試看不到 DOM,所以這裡守的是**結構與規則**;實際版面是用 375px 的
       瀏覽器量出來的(導覽列 245 → 132px、盃賽頁 docW 567 → 375)。 */
    ...(() => {
      const core = readFileSync(join(ROOT, 'web', 'assets', 'js', 'core.js'), 'utf8');
      const css = readFileSync(join(ROOT, 'web', 'assets', 'css', 'app.css'), 'utf8');
      const ucl = readFileSync(join(ROOT, 'web', 'assets', 'js', 'ucl-view.js'), 'utf8');
      const cups = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-cups.js'), 'utf8');
      const mobile = css.slice(css.indexOf('@media (max-width: 700px)'));
      return [
        /* 2026-09-30 方案 B:頂列五區 + 聯賽下拉;手機上五區搬到固定在底部的一列,頂列只剩品牌與下拉一行,
           子列是一條橫向捲動列。原本「分析」那五頁內容前是 198 + 57 = 255px 的導覽(量過)。 */
        ['導覽是頂列 + 子列(聯賽切換在「聯賽」那一格),手機另畫底部列',
          /<nav class="tabs sections"/.test(core) && /class="league-pick/.test(core)
          && /<nav class="bottombar"/.test(core) && /class="subbar"/.test(core)],
        /* 2026-11-07 使用者:「聯賽選擇按鈕 整合進聯賽」(選了「只在聯賽格切換」):品牌旁的下拉拿掉,
           賽事子列的「聯賽」格寫目前聯賽、點開六個聯賽,各連到那個聯賽的聯賽頁。三件事一起守:
           ① 品牌列不再有切換鈕;② 按鈕只長在賽事那一區的 index 格、清單項目連到 link('index', { league });
           ③ 清單掛在子列的 nav 外面(手機上 nav 是橫捲 + mask,清單放在裡面會被裁掉),而且 CSS 讓 hidden 真的藏得住
           (.league-list 是 display:grid,不補 [hidden] 那一行清單會永遠開著)。 */
        /* 同一天稍後(使用者:「把賽事裡三項 移出來至賽事位置」)賽事區攤平:總覽、聯賽、盃賽直接排在頂列 / 底部列,
           沒有「賽事」那一格也沒有它的子列。聯賽切換跟著那一格走,所以按鈕在頂列與底部列各一顆、清單只有一份。三件事一起守:
           ① 品牌列的樣板裡沒有切換鈕;② 按鈕只長在 index 那一格(頂列與底部列都走 pickBtn)、清單項目連到 pickTarget;
           ③ 清單掛在 body(fixed —— 頂列的 backdrop-filter 會變成 fixed 的定位基準、底部列要往上開),CSS 讓 hidden 藏得住。 */
        ['聯賽切換就是「聯賽」那一格:品牌列沒有切換鈕、頂列與底部列的按鈕都走同一支、清單只有一份而且掛在 body',
          (() => {
            const navFn = core.slice(core.indexOf('export function nav()'), core.indexOf('export function foot('));
            const head = navFn.slice(navFn.indexOf("insertAdjacentHTML('afterbegin'"), navFn.indexOf('</header>'));
            return !/league-menu|leagueMenu|league-pick/.test(head)
              && /const isLeagueItem = it => it\.page === 'index';/.test(navFn)
              && /const flatItem = it => \(isLeagueItem\(it\)\s*\? pickBtn\(/.test(navFn)
              && /const bottomItem = it => \(isLeagueItem\(it\)\s*\? pickBtn\(/.test(navFn)
              && /href="\$\{pickTarget\(k\)\}"/.test(navFn)
              && /<\/nav>\$\{\s*sections\.some\(s => s\.items\.some\(isLeagueItem\)\) \? leagueList : ''\}/.test(navFn)
              && (navFn.match(/id="leagueList"/g) ?? []).length === 1
              && /\.league-list \{ position: fixed;/.test(css)
              && /\.league-list\[hidden\] \{ display: none; \}/.test(css)
              && !/leagueSwitchLink/.test(core);
          })()],
        ['賽事區攤平:頂列 / 底部列直接排它的格子,不畫「賽事」那一格也不畫它的子列',
          (() => {
            const navFn = core.slice(core.indexOf('export function nav()'), core.indexOf('export function foot('));
            return /const top = sections\.map\(s => \(s\.flat \? s\.items\.map\(flatItem\)/.test(navFn)
              && /const sub = hereSection && !hereSection\.flat && hereSection\.items\.length > 1/.test(navFn)
              && /sections\.map\(s => \(s\.flat \? s\.items\.map\(bottomItem\)/.test(navFn)
              && NAV_CORE.navState('overview', null, 'pl').sections.find(s => s.key === 'comp')?.flat === true;
          })()],
        ['攤平的格子各自亮對:球隊 / 單場分析亮聯賽、盃賽單場 / 歐冠 / 國家隊轉址亮盃賽、總覽亮總覽',
          (() => {
            const lit = (pg, lg = 'pl', view = null) => { const st = NAV_CORE.navState(pg, view, lg);
              return st.sections.find(s => s.flat)?.items.filter(st.isHere).map(it => it.page).join(); };
            return lit('teams') === 'index' && lit('analysis') === 'index' && lit('players', 'de1') === 'index'
              && ['cup-match', 'ucl-match', 'ucl', 'intl', 'cups'].every(p => lit(p) === 'cups')
              && lit('overview') === 'overview' && lit('news') === 'index' && lit('predict') === '' && lit('explore', 'pl', 'duel') === '';
          })()],
        ['站名連到總覽(2026-09-30,使用者要求)',
          /<a class="brand" href="\$\{link\('overview'\)\}"/.test(core)],
        ['桌機不畫底部列;手機藏頂列五區、底部列 fixed、內容留出底部列的高度',
          /\.bottombar \{ display: none; \}/.test(css.slice(0, css.indexOf('@media (max-width: 700px)')))
          && /nav\.tabs\.sections \{ display: none; \}/.test(mobile)
          && /\.bottombar \{[\s\S]*?position: fixed/.test(mobile)
          && /body \{ padding-bottom: calc\(60px/.test(mobile)],
        ['手機上子列是可橫向捲動的單行',
          /\.subbar nav\.tabs\.sub \{[\s\S]*?flex-wrap: nowrap; overflow-x: auto/.test(mobile)],
        /* 併成一條之後作用中的分頁可能在可視範圍外 —— 看不到自己在哪一頁,
           比要多捲一下糟得多。block:'nearest' 是必要的,不然整頁會跳。 */
        ['作用中的分頁會捲進視野,而且不會連垂直方向一起捲',
          /a\.on(, \.league-pick\.on)?'\)\s*\?\.scrollIntoView\(\{ inline: 'center', block: 'nearest' \}\)/.test(core)],
        /* 盃賽/歐冠的對戰列原本把欄寬寫在 inline style(78+128+96=302),
           375px 上只剩不到 40px 給兩個隊名,整列撐到 475、整頁橫向捲動。 */
        ['對戰列的欄寬用 class 不用 inline style(手機才覆寫得掉)',
          /class="stat-line tie-leg"/.test(ucl) && !/min-width:78px/.test(ucl)
          && /leg-when|leg-score|leg-ko/.test(ucl)],
        /* `.stat-line` 也是單一 class,同權重時靠源順序決勝 —— 實測踩到:
           手機規則寫了 display:grid,但計算出來仍然是 flex。 */
        ['對戰列的手機規則權重高過 .stat-line(不能只靠源順序)',
          /\.stat-line\.tie-leg \{\s*display: grid/.test(mobile)],
        /* 2026-09-11 放寬:英格蘭盃賽裡本站認不得的球隊是 span 不是 a,原本只寫 `a > span`
           的話那些格子照自己的寬度撐出去(足總盃 400px 視窗 108 列溢出)。
           層級標籤 .pill 不截,截的只有隊名那個 span。 */
        ['隊名截斷的規則下在文字節點上,而且不限連結(inline-flex 的 ellipsis 對自己無效)',
          /\.stat-line\.tie-leg \.leg-home > \* > span:not\(\.pill\)/.test(css)],
        /* 球員榜(盃賽頁 + 歐冠頁)。原本一列是一個 flex,隊伍那一格照自己的內容算寬度 ——
           隊徽的 x 就跟著隊名長短跳(足總盃進球榜 12 列量到 10 個不同的 x、散佈 38px),
           而且**數值欄**的位數一變又會把隊伍欄往左推。守的是**性質**不是某個像素值:
           一張榜是一個 grid(欄寬由整張榜的資料決定),而且兩個消費端都不准自己在列上
           寫 flex 的欄寬 —— 兩份各寫一份的話,改了一邊另一邊會悄悄過期。 */
        ['球員榜是一張 grid(欄寬由整張榜算,不是逐列各自算)',
          /\.lead-board \{ display: grid; grid-template-columns:/.test(css)
          && /\.lead-board > \*:nth-last-child\(-n\+4\)/.test(css)],
        /* **這一條 2026-09-21 改過寫法,守的性質一個字都沒變。** 原本數 `<span ` 要剛好 4 個,
           而歐冠的列加了頭貼之後那一格裡多包一個 span —— 它紅了,紅的是寫法不是性質
           (一張榜仍然是一個 grid、仍然四欄、兩個消費端仍然沒有各寫一份欄寬)。
           釘死寫法的測試會在「加東西但性質不變」時紅,那種紅久了就沒有人看。
           改成**逐格問角色**:名次 / 球員名 / 隊伍 / 數值各一格,而且頭貼要**包在球員名那一格裡** ——
           它變成第五欄的話,兩個消費端就不再是同一個 grid 了(那才是這一條真正要擋的)。 */
        ['盃賽與歐冠的球員榜共用 .lead-board,而且一列剛好四格(名次/球員/隊伍/數值)',
          [cups, ucl].every(src => {
            const seg = src.slice(src.indexOf('<div class="lead-board">'));
            if (!seg.startsWith('<div class="lead-board">')) return false;
            const row = seg.slice(0, seg.indexOf('`).join(\'\')'));
            const one = re => (row.match(re) ?? []).length === 1;
            if (!(one(/class="tiny dim mono"/) && one(/lead-name/) && one(/lead-team/) && one(/lead-val/))) return false;
            if (/<div class="stat-line"/.test(row)) return false;
            if (!/lead-face/.test(row)) return true;              // 盃賽沒有頭貼,到這裡就通過
            return row.indexOf('lead-face') > row.indexOf('lead-name')
              && row.lastIndexOf('lead-face') < row.indexOf('lead-team');
          })],
        /* 頭貼(2026-09-21)。三件事:**逐張榜**自己判斷有沒有臉(往季的榜列上沒有 pid,
           不該排出十二個空框)、查頭貼用的是 `pid` 而**不是** `teamId`(那是兩個 id 空間,
           今天上午才修掉混用的坑),以及頭貼那一格的尺寸是固定的 ——
           有圖沒圖都一樣寬,名字才對得成一直線(不然它就退回這一輪之前的樣子)。 */
        ['歐冠球員榜的頭貼:逐張榜判斷、用 pid 查、沒有圖也佔同樣的寬',
          /b\.rows\.some\(r => faceOf\(r\)\)/.test(ucl)
          && /faceOf = r => \(r\.pid != null/.test(ucl)
          && !/faceOf[\s\S]{0,120}teamId/.test(ucl)
          && /\.lead-face \{[^}]*width: 22px[^}]*flex: 0 0 22px/.test(css)],
        ['球員榜的隊伍欄靠左而且單行截斷(隊徽才對得成一直線)',
          /\.lead-team > \* > span:not\(\.pill\)/.test(css) && /\.lead-team \.crest \{ width: 20px/.test(css)
          && !/max-width:110px|max-width:88px/.test(cups + ucl)],
      ];
    })(),

    /* ── 已完賽場次的市場盤口(2026-09-02 加)────────────────────
       `fixtures.csv` 只涵蓋未來幾天,比賽踢完就從那個檔掉出去 —— 於是
       「模型 vs 市場」的對照會隨時間**憑空消失**。實測那天:三個聯賽 86 場
       已完賽全部拿得到收盤賠率,而畫面上只有 32 場(英超 10/20、西甲 10/30、
       英冠 12/36),資料一直躺在 repo 的賽季檔裡。 */
    ...await (async () => {
      const { seasonMarket } = await import('./lib/odds.mjs');
      const rows = [
        ['英超', '', 'football-data-couk', 'E0'],
        ['西甲', 'leagues/es1/', 'football-data-couk-la-liga', 'SP1'],
        ['英冠', 'leagues/en2/', 'football-data-couk-championship', 'E1'],
      ].map(([zh, dir, raw, div]) => {
        const csv = join(ROOT, 'data', 'raw', raw, `${CURRENT_SEASON}.csv`);
        const fx = JSON.parse(readFileSync(join(ROOT, 'web', 'data', dir, 'fixtures.json'), 'utf8'));
        const teams = JSON.parse(readFileSync(join(ROOT, 'web', 'data', dir, 'teams.json'), 'utf8'));
        const codes = new Set(teams.map(t => t.code));
        const codeOf = n => null;   // 用內建對照表就好,這裡只要解得出多少場
        const sm = existsSync(csv) ? seasonMarket(readFileSync(csv, 'utf8'), { codeOf, div }) : { byMatch: {} };
        return { zh, fx, sm, codes };
      });
      /* 撞鍵(英冠季末附加賽由聯賽裡的四隊互打)兩場都不採用 ——
         挑一個當答案就是在兩個對不上的來源裡選一個喜歡的。 */
      const dupCsv = 'Div,Date,HomeTeam,AwayTeam,FTHG,FTAG,AvgCH,AvgCD,AvgCA\n'
        + 'E1,01/05/2026,Leeds,Hull,1,0,2,3.4,3.8\n'
        + 'E1,15/05/2026,Leeds,Hull,2,3,2.1,3.3,3.6\n'
        + 'E1,02/05/2026,Burnley,Leeds,0,0,2.5,3.2,3\n';
      const dup = seasonMarket(dupCsv, { codeOf: () => null, div: 'E1' });
      const buildSrc = ['build.mjs', 'build-laliga.mjs', 'build-championship.mjs']
        .map(f => readFileSync(join(ROOT, 'scripts', f), 'utf8'));
      return [
        ['賽季檔撞鍵時兩場都不採用,而且回報是哪一組',
          dup.dupes.includes('LEE|HUL') && !('LEE|HUL' in dup.byMatch) && ('BUR|LEE' in dup.byMatch)],
        ['三支 build 都讀本季賽季檔的盤口',
          buildSrc.every(src => /seasonMarket\(/.test(src) && /seasonMarketBy/.test(src))],
        ['三支 build 都走共用的 pickMarket(已賽收盤優先、未到就標開盤)',
          buildSrc.every(src => /pickMarket\(\{ played: m\.played/.test(src) && !/m\.played\s*\?\s*seasonMarketBy/.test(src))],
        /* 上游時差:剛踢完、賽季檔還沒更新到這場時,只能掛開盤價,但要標 closingPending 並在來源講明。
           2026-09-05 這條原本寫成「已完賽一律收盤」,IPS vs LIV 踢完就紅、deploy 被擋 12 小時。 */
        ['pickMarket:已賽有收盤用收盤;沒有就用開盤並標 closingPending',
          (() => {
            const closing = { source: 'Pinnacle 收盤', probs: {} }, open = { source: '市場平均開盤', probs: {} };
            const a = pickMarket({ played: true, key: 'A|B', seasonBy: { 'A|B': closing }, upcomingBy: { 'A|B': open } });
            const b = pickMarket({ played: true, key: 'A|B', seasonBy: {}, upcomingBy: { 'A|B': open } });
            const c = pickMarket({ played: false, key: 'A|B', seasonBy: { 'A|B': closing }, upcomingBy: { 'A|B': open } });
            return a === closing && b.closingPending === true && /收盤價未到/.test(b.source) && c === open
              && pickMarket({ played: true, key: 'X|Y' }) === null;
          })()],
        ...rows.map(r => [`${r.zh}:賽季檔解得出來的已完賽場次,產物裡都要掛上市場`,
          Object.keys(r.sm.byMatch).every(k => {
            const [h, a] = k.split('|');
            const f = r.fx.find(x => x.home === h && x.away === a && x.played);
            return !f || !!f.market;      // 對不到賽程的不管(隊名對照另有守門)
          })]),
        ['已完賽場次的盤口是收盤價,或明標「收盤價未到」', rows.every(r => r.fx.filter(f => f.played && f.market)
          .every(f => (/收盤/.test(f.market.source) && !f.market.closingPending) || (f.market.closingPending === true && /收盤價未到/.test(f.market.source))))],
      ];
    })(),

    /* ── 我的預測(2026-09-02 加)──────────────────────────────
       玩家自己猜比分、賽季末跟模型與市場比。這一層會出的錯是**比較的兩邊
       不是同一批比賽**,以及**把「沒有資料」印成 0** —— 兩種都不會拋錯,
       畫面上看起來還很正常。所以計分抽成純函式,在這裡逐條釘死。
       另外守一條界線:這個功能**完全不碰模型**,預測只存在使用者的瀏覽器。 */
    ...await (async () => {
      const ps = await import(pathToFileURL(join(ROOT, 'web', 'assets', 'js', 'predict-score.js')));
      // predict-view 連帶載入 core.js,而它在模組層就 addEventListener
      globalThis.document ??= { addEventListener() {} };
      const pv = await import(pathToFileURL(join(ROOT, 'web', 'assets', 'js', 'predict-view.js')));
      const uclJson = join(ROOT, 'web', 'data', 'ucl.json');
      const uclSeasons = existsSync(uclJson) ? (JSON.parse(readFileSync(uclJson, 'utf8')).seasons ?? []) : [];
      const koSeasons = uclSeasons.filter(x => (x.rounds ?? []).length);
      const uclId = x => (x?.code ? `c:${x.code}` : `u:${x?.id}`);
      const core = readFileSync(join(ROOT, 'web', 'assets', 'js', 'core.js'), 'utf8');
      const bundle = readFileSync(join(ROOT, 'scripts', 'bundle.mjs'), 'utf8');
      const LG = (await import('../web/assets/js/core.js')).LEAGUES;
      /* 2026-09-14:「我的預測」變成「我的」那一頁的第二個分頁,內容搬進 predict-view.js
         (page-predict.js 只剩分頁與容器)。下面這些掃原始碼的斷言要跟著搬 ——
         不搬的話它們掃的是一個 70 行的主機檔,**每一條都會紅**,
         而紅的原因跟它們想守的事一點關係都沒有。 */
      const page = readFileSync(join(ROOT, 'web', 'assets', 'js', 'predict-view.js'), 'utf8')
        + readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-predict.js'), 'utf8');
      const fx = [
        { season: 'S', home: 'A', away: 'B', played: true, fh: 2, fa: 0, kickoff: '2026-01-01T12:00:00Z' },
        { season: 'S', home: 'C', away: 'D', played: true, fh: 1, fa: 1, kickoff: '2026-01-02T12:00:00Z' },
        { season: 'S', home: 'E', away: 'F', played: false, kickoff: '2026-06-01T12:00:00Z' },
      ];
      const rec = (over = {}) => ({
        pick: 'home', fh: 2, fa: 0, savedAt: '2026-01-01T10:00:00Z',
        kickoff: '2026-01-01T12:00:00Z', model: { home: 0.5, draw: 0.3, away: 0.2 }, market: null, ...over,
      });
      // 兩場已完賽:第一場猜對(主勝)、第二場猜錯(猜主勝、實際和局);都沒有盤口
      const noMarket = ps.scorePredictions({
        'S|A|B': rec(),
        'S|C|D': rec({ kickoff: '2026-01-02T12:00:00Z', savedAt: '2026-01-02T10:00:00Z' }),
      }, fx);
      // 同兩場,但都有盤口
      const withMarket = ps.scorePredictions({
        'S|A|B': rec({ market: { home: 0.6, draw: 0.25, away: 0.15 } }),
        'S|C|D': rec({ kickoff: '2026-01-02T12:00:00Z', savedAt: '2026-01-02T10:00:00Z',
          market: { home: 0.2, draw: 0.5, away: 0.3 } }),
      }, fx);
      const late = ps.scorePredictions({ 'S|A|B': rec({ savedAt: '2026-01-01T13:00:00Z' }) }, fx);
      return [
        ['勝負由比分推導', ps.outcomeOf(2, 0) === 'home' && ps.outcomeOf(1, 1) === 'draw'
          && ps.outcomeOf(0, 3) === 'away'],
        ['機率最高的那一邊就是它的選擇', ps.pickOf({ home: 0.2, draw: 0.3, away: 0.5 }) === 'away'
          && ps.pickOf(null) === null],
        ['RPS:押中且 100% 確定就是 0,押錯到底就是 1',
          ps.rps({ home: 1, draw: 0, away: 0 }, 'home') === 0
          && ps.rps({ home: 1, draw: 0, away: 0 }, 'away') === 1],
        ['開賽後才存的不算預測', ps.isEligible(rec()) === true
          && ps.isEligible(rec({ savedAt: '2026-01-01T13:00:00Z' })) === false],
        ['開賽後才存的會被排除,而且照實回報筆數',
          late.ignored === 1 && late.vsModel === null],
        /* 這一條是實際踩到的:兩場都沒有盤口,畫面卻印「市場 0.0%」——
           null 被當成「沒猜中」。沒有資料要顯示成沒有,不是 0
           (docs:check 那條「0 是一個看起來很像答案的數字」的同一種錯)。 */
        ['整批沒有盤口時,市場命中率是 null 不是 0',
          noMarket.vsModel.n === 2 && noMarket.vsModel.you === 0.5
          && noMarket.vsModel.market === null && noMarket.vsModel.marketRps === null],
        /* 這一組刻意讓市場全對(第二場它押和局,而實際就是和局)、你只對一半 ——
           三邊拿的是同一批比賽,所以差距是真的差距,不是樣本不同造成的。 */
        ['有盤口時才算得出市場命中率,而且三邊同一批',
          withMarket.vsAll.n === 2 && withMarket.vsAll.you === 0.5
          && withMarket.vsAll.model === 0.5 && withMarket.vsAll.market === 1
          && Number.isFinite(withMarket.vsAll.marketRps)],
        ['三邊比較只算三邊都有的場次(不是拿兩批不同的比賽在比)',
          noMarket.vsAll === null && withMarket.vsAll.n === 2],
        ['沒踢完的預測不算分,但要報出還有幾場在等',
          ps.scorePredictions({ 'S|E|F': rec({ kickoff: '2026-06-01T12:00:00Z',
            savedAt: '2026-05-01T00:00:00Z' }) }, fx).pending === 1],
        ['對不到賽程的紀錄整筆忽略(換季或改期)',
          ps.scorePredictions({ 'S|X|Y': rec() }, fx).rows.length === 0],
        /* 三份頁面清單少一份的話:新頁不會壞,只會從單檔版靜靜消失,
           或導覽列上根本不出現(而多頁版一切正常)。 */
        /* 2026-09-14:標籤改成「我的」(那一頁有兩個分頁:我的球隊、我的預測)。
           **頁面鍵仍是 `predict`** —— 改鍵的話三份清單、舊網址與書籤全部要跟著動。 */
        ['我的(球隊 + 預測)掛在跨聯賽那一組、三份清單都有',
          /\['predict', '我的'\]/.test(core)
          && core.slice(core.indexOf('const SITE_PAGES'), core.indexOf('const SECTIONS')).includes("'predict'")
          && !core.slice(core.indexOf('const PAGES = ['), core.indexOf('export const pageLabel')).includes("['predict'")
          && /'explore', 'predict'\]/.test(bundle)
          && /'predict-score'/.test(bundle)
          /* **不要數出現次數**(第一版寫 `.length === 2`,加德甲就紅在「多了一個」)——
             那是「把目標達成寫成 CI 紅線」的近親。它想守的其實是
             「每一個聯賽的導覽列都掛得到這一頁」,所以逐個聯賽問註冊表。 */
          && Object.values(LG).length >= 3
          /* 沒有 open 清單 = 全部開放(英超就是這樣),不是「沒掛」。 */
          && Object.values(LG).every(l => l.open == null || l.open.includes('predict'))],
        /* **界線**:預測不進本站資料。build 不讀它、產物裡沒有它。 */
        ['build 完全不讀預測資料', ['build.mjs', 'build-laliga.mjs', 'build-championship.mjs', 'build-bundesliga.mjs']
          .every(f => !/predict-score|warroom:predictions/.test(
            readFileSync(join(ROOT, 'scripts', f), 'utf8')))],
        ['預測只存在瀏覽器,產物裡不會出現',
          !readdirSync(join(ROOT, 'web', 'data')).some(f => f.endsWith('.json')
            && readFileSync(join(ROOT, 'web', 'data', f), 'utf8').includes('warroom:predictions'))],
        /* 開放範圍(2026-09-03 使用者指定:英超、西甲、歐冠)。
           **必須是明確清單** —— 「不是英冠就開放」那種二元式在只有幾個聯賽時
           看起來完全正確,加第四個就會靜靜把它放進來(`league()` 那條坑)。 */
        ['只開放指定的賽事,而且是明確清單不是二元式',
          /const OPEN_LEAGUES = \['pl', 'es1'\]/.test(page)
          && /uclPool\(\)/.test(page)
          && !/Object\.keys\(C\.LEAGUES\)/.test(page)],
        /* 歐冠**只有部分場次**有模型(兩隊都有跨聯賽評分才有,ucl-elo.json 的 fixtures),
           而且沒有盤口。第一版寫成 noModel: true、prediction 全 null —— 階段 C 之後那是假的,
           而說明卡還印著「這個賽事沒有本站的勝率預測」(「只有一個」那句寫死在畫面上,第三次)。 */
        ['歐冠的預測從 ucl-elo 逐場讀(有就給、沒有就 null),沒有盤口,說明卡的場數從資料來',
          /'ucl-elo'/.test(page) && /predBy\.get\(m\.id\)/.test(page) && /prediction: predOf\(m\), market: null/.test(page)
          && /noMarket: true/.test(page) && !/noModel: true/.test(page) && /modelCover/.test(page) && /c\.has === c\.total/.test(page)
          && !/這個賽事沒有本站的勝率預測,也沒有盤口/.test(page)],
        ['歐冠的總表分「只算模型有預測的場次」與「全部」兩張,場數一樣時只印一張',
          /你 vs 模型\(只算模型有預測的場次\)/.test(page) && /你的命中率\(全部已完賽的預測\)/.test(page)
          && /s\.solo\.n !== s\.vsModel\.n/.test(page)],
        ['歐冠的隊伍識別碼用隊碼或來源 id,不用隊名(名字拼法會變)',
          /const idOf = side => \(side\?\.code \? `c:\$\{side\.code\}` : `u:\$\{side\?\.id\}`\)/.test(page)],
        ['沒有對手的賽事仍要算得出你自己的命中率', (() => {
          const fx2 = [{ season: 'S', home: 'A', away: 'B', played: true, fh: 2, fa: 0,
            kickoff: '2026-01-01T12:00:00Z' }];
          const out = ps.scorePredictions({ 'S|A|B': { pick: 'home', fh: 2, fa: 0,
            savedAt: '2026-01-01T10:00:00Z', kickoff: '2026-01-01T12:00:00Z',
            model: null, market: null } }, fx2);
          // 沒有模型 → vsModel 是 null,但 solo 要算得出來(不然畫面全空)
          return out.vsModel === null && out.solo?.n === 1 && out.solo.you === 1
            && out.solo.model === null && out.solo.market === null;
        })()],
        ['儲存時把當下的模型與市場凍結進紀錄(不事後重算)',
          /model: P \? \{ home: P\.home/.test(page) && /market: f\.market\?\.probs/.test(page)],
        /* 倒數與自動上鎖(2026-09-02 加)。上鎖是**就地改那一張卡**,不是整頁重畫 ——
           掃描每秒都在跑,重畫會把其他場次還沒按儲存的輸入洗掉。 */
        ['每一場與這一輪都有截止倒數', /C\.countdown\(f\.kickoff\)/.test(page)
          && /下一場截止還有 \$\{C\.countdown/.test(page) && /C\.startCountdowns\(\)/.test(page)],
        ['開賽的當下就地上鎖,不整頁重畫(會洗掉別場沒存的輸入)',
          /card\.dataset\.locked = '1'/.test(page)
          && /card\.querySelectorAll\('input, \[data-pick\]'\)/.test(page)
          && !/lockTimer = C\.pageInterval\(\(\) => \{\s*render\(\)/.test(page)],
        ['掃描的計時器每次重畫都先收掉(不然會累積成十幾個一起跑)',
          /if \(lockTimer\) clearInterval\(lockTimer\)/.test(page)],
        ['這一輪的截止倒數用還沒開賽裡最早的那一場,全開踢就不畫',
          /!locked\(f\) && f\.kickoff/.test(page) && /if \(!open\.length\) return ''/.test(page)],

        /* ── 歐冠淘汰賽(2026-09-15)───────────────────────────
           這一頁本來只讀 `leagueMatches`,所以二月起的附加賽到決賽 45 場一場都填不到。
           本季 `rounds` 是 0,**用本季驗等於什麼都沒驗** —— 下面一律用有淘汰賽的舊賽季。 */
        ['我的預測收整份歐冠(聯賽階段 + 淘汰賽),不列舉區塊',
          /C\.uclSeasonMatches\(cur\)/.test(page)
          && !/leagueMatches/.test(page.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''))],
        ['歐冠的輪次:淘汰賽接在聯賽階段後面,每一場都有輪次、每一輪都有名字', (() => {
          if (!koSeasons.length) return true;      // 沒有帶淘汰賽的賽季就沒得驗
          return koSeasons.every(S => {
            const games = pv.uclRoundIndex(S), all = [...(S.leagueMatches ?? []),
              ...(S.rounds ?? []).flatMap(r => (r.ties ?? []).flatMap(t => t.legs ?? []))];
            const { roundOf, zh } = games;
            if (all.some(m => roundOf(m) == null)) return false;          // 有場次沒有輪次 → 選單上永遠到不了
            if ([...new Set(all.map(roundOf))].some(r => !zh.get(r))) return false;   // 有輪次沒有名字 → 印出編出來的號碼
            const lg = all.filter(m => m.stage === 'LEAGUE_STAGE').map(roundOf);
            const ko = all.filter(m => m.stage && m.stage !== 'LEAGUE_STAGE').map(roundOf);
            // 淘汰賽的號碼一定大過聯賽階段的(不然十六強會排在第 1 輪旁邊)
            return Math.min(...ko) > Math.max(...lg)
              && zh.get(Math.min(...ko)) === (S.rounds[0].zh ?? S.rounds[0].stage);
          });
        })()],
        /* 單場決勝的決賽,上游兩季寫法不同(2025-26 是 null、2024-25 是 0)——
           「null 才不標」會讓 2024-25 決賽印出「第 0 回合」。沒見過的值一律不分類。 */
        ['兩回合制的場次標首 / 次回合,單場決勝的不標(matchday 是 0 或 null 都一樣)', (() => {
          if (!koSeasons.length) return true;
          return koSeasons.every(S => {
            const { legOf } = pv.uclRoundIndex(S);
            const legs = (S.rounds ?? []).flatMap(r => (r.ties ?? []).flatMap(t => (t.legs ?? []).map(l => [t, l])));
            return legs.every(([t, l]) => (t.twoLegged
              ? legOf(l) === (l.matchday === 1 ? '首回合' : '次回合')
              : legOf(l) === null));
          });
        })()],
        /* **鍵是存在使用者瀏覽器裡的契約。** 既有場次的鍵一個字元都不能變,
           否則人家填過的預測全部變成對不到的孤兒,而且一個錯都不報。 */
        ['既有場次的鍵沒有變(localStorage 裡的紀錄還對得到)',
          ps.matchKey({ season: 'S', home: 'A', away: 'B' }) === 'S|A|B'
          && ps.matchKey({ season: 'S', home: 'A', away: 'B', keySuffix: null }) === 'S|A|B'],
        ['帶 keySuffix 的場次跟不帶的分得開',
          ps.matchKey({ season: 'S', home: 'A', away: 'B', keySuffix: 'LAST_16' }) === 'S|A|B|LAST_16'],
        /* 「主隊|客隊」在歐冠一季會撞:同一組對戰聯賽階段一次、淘汰賽再一次,主客方向還相同。
           撞到的話兩場比賽共用一筆預測。**這一條同時驗「不帶 stage 真的會撞」** ——
           只驗「帶了不撞」的話,哪天資料變成本來就不撞,這條會變成在驗一件不存在的事。 */
        ['歐冠一季的預測鍵唯一,而且不帶 stage 真的會撞', (() => {
          if (!koSeasons.length) return true;
          return koSeasons.every(S => {
            const all = [...(S.leagueMatches ?? []),
              ...(S.rounds ?? []).flatMap(r => (r.ties ?? []).flatMap(t => t.legs ?? []))];
            const key = (m, withStage) => ps.matchKey({ season: S.label, home: uclId(m.home), away: uclId(m.away),
              keySuffix: withStage && m.stage && m.stage !== 'LEAGUE_STAGE' ? m.stage : null });
            const withS = new Set(all.map(m => key(m, true)));
            const plain = new Set(all.map(m => key(m, false)));
            return withS.size === all.length && plain.size < all.length;
          });
        })()],
      ];
    })(),

    /* ── 賽前機率不能是事後擬合的(2026-09-01 加)────────────────
       build 的模型擬合在「歷史 + 本季已完賽」上,**含這一場**。原本那組機率
       被掛到已完賽的 fixture 上、標成「賽前模型」,單場分析頁再據此下結論
       (「模型賽前最看好的就是這個結果」、「模型 vs 市場誰比較準」)——
       用看過結果的模型回答那兩個問題,答案一定偏向已經發生的結果。
       Elo 尤其直接:那場的比分就進了參數。
       現在 prediction 只放真正的賽前機率(未賽 = 目前模型,已賽 = 開賽前
       凍結的快照,拿不到就 null),事後擬合那組另外放 postFit。 */
    ...await (async () => {
      const { preMatchSnapshots } = await import('./lib/prob-history.mjs');
      const leagues = [['英超', ''], ['西甲', 'leagues/es1/'], ['英冠', 'leagues/en2/']];
      const rows = leagues.map(([zh, dir]) => {
        const fx = JSON.parse(readFileSync(join(ROOT, 'web', 'data', dir, 'fixtures.json'), 'utf8'));
        const played = fx.filter(f => f.played);
        return { zh, fx, played };
      });
      const snap = preMatchSnapshots({ matches: {
        ok: { pts: [[0, 0.5, 0.3, 0.2], [7, 0.6, 0.25, 0.15]] },
        noAnchor: { pts: [[7, 0.6, 0.25, 0.15]] },       // 第一點不是第 0 分 = 沒接到賽前錨點
        empty: { pts: [] },
      } });
      const pa = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-analysis.js'), 'utf8');
      return [
        ['已完賽場次的 prediction 一定是「開賽前凍結的快照」,不是事後擬合',
          rows.every(r => r.played.every(f => !f.prediction || f.prediction.snapshot === true))],
        /* 2026-09-03 起錨點連賽前 xG 一起凍結,所以快照**可以**帶 xG —— 但只能跟 snapshot:true 一起出現
           (那是開賽前凍結的),沒存的場次是 null,不可以是賽後重算的數字(postFit 那一組另放)。 */
        ['已完賽場次的賽前 xG 只會以凍結快照的形式出現(沒存就 null,不拿 postFit 冒充)',
          rows.every(r => r.played.every(f => !f.prediction
            || (f.prediction.snapshot === true && (f.prediction.xgHome == null || Number.isFinite(f.prediction.xgHome)))))],
        ['未賽場次的 prediction 是完整那一組,而且沒有 postFit',
          rows.every(r => r.fx.filter(f => !f.played && f.prediction)
            .every(f => f.prediction.snapshot !== true && !f.postFit))],
        ['postFit 只出現在已完賽場次', rows.every(r => r.fx.every(f => !f.postFit || f.played))],
        ['preMatchSnapshots 只收第一點是第 0 分的場次',
          snap.size === 1 && snap.has('ok') && !snap.has('noAnchor')],
        ['沒有賽前快照時,那兩張推論卡整個不畫(不能拿事後數字回答)',
          /if \(!p\) return `\$\{phaseFlow\(f, report, p\)\}/.test(pa)],
        ['賽前分頁對已完賽場次要標明那不是當時的預測',
          /不是當時的賽前預測/.test(pa) && /f\.postFit \? '目前模型・非賽前預測'/.test(pa)],
        ['兩個聯賽的綜合對比走同一個 phaseComparison(不各寫一份)',
          (pa.match(/\$\{phaseComparison\(f, /g) ?? []).length === 2
            && (pa.match(/function phaseComparison/g) ?? []).length === 1],
      ];
    })(),

    /* ── fitPoisson 的擬合目標(2026-09-04)── 帶 tfh/tfa 才改變擬合;沒帶跟原本一個位元都不差(golden 另守) */
    ...(() => {
      const codes = ['A', 'B', 'C'];
      const mk = (h, a, fh, fa, extra = {}) => ({ played: true, home: h, away: a, fh, fa, date: '2025-09-01', ...extra });
      const base = [mk('A', 'B', 3, 0), mk('B', 'C', 1, 1), mk('C', 'A', 0, 2), mk('A', 'C', 2, 1), mk('B', 'A', 0, 1), mk('C', 'B', 1, 0)];
      const opt = { refDate: '2025-09-02', iters: 300 };
      const m0 = fitPoisson(base, codes, opt);
      const m1 = fitPoisson(base.map(m => ({ ...m, tfh: m.fh, tfa: m.fa })), codes, opt);
      const m2 = fitPoisson(base.map(m => ({ ...m, tfh: m.fh * 0.5 + 0.9, tfa: m.fa * 0.5 + 0.9 })), codes, opt);
      const same = (x, y) => x.att.every((v, i) => v === y.att[i]) && x.def.every((v, i) => v === y.def[i]) && x.mu === y.mu;
      return [
        ['擬合目標等於進球時,結果跟不帶目標一個位元都不差', same(m0, m1)],
        ['擬合目標不同時攻守強度真的跟著變', !same(m0, m2)],
        /* ρ 讀真實進球(tau 的 0/1 判斷只對整數有意義);但它挑的是在擬合出來的 λ 下最好的值,λ 變了 ρ 可以變,
           所以驗的是原始碼:fitRho 裡比的是 m.fh / m.fa,不是擬合目標 */
        ['ρ 的擬合讀真實進球,不讀擬合目標', (() => {
          const src = readFileSync(join(ROOT, 'scripts', 'lib', 'poisson.mjs'), 'utf8');
          const body = src.slice(src.indexOf('function fitRho'), src.indexOf('export function lambdas'));
          return /tau\(m\.fh, m\.fa/.test(body) && !/\byh\b|\bya\b|tfh|tfa/.test(body);
        })()],
      ];
    })(),

    /* ── 逐場統計(FotMob)接進真實管線(2026-09-03)────────────────
       產物 matchstats.json 的每一場比分要等於 results.json(獨立來源);控球相加 100;
       彙總要對得回逐場重算;本季賽後報告掛的 advanced 來源標 fotmob 且 coverage 照實
       (沒有逐人評分)。 */
    ...(() => {
      const msPath = join(ROOT, 'web', 'data', 'matchstats.json');
      if (!existsSync(msPath)) return [['matchstats.json 存在(先跑 npm run build)', false]];
      const ms = JSON.parse(readFileSync(msPath, 'utf8'));
      const results = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'results.json'), 'utf8'));
      const score = new Map(results.map(r => [`${r.season}|${r.home}|${r.away}`, [r.fh, r.fa]]));
      const list = Object.values(ms.matches);
      const teamsJson = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'teams.json'), 'utf8'));
      const teamStats = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'team-stats.json'), 'utf8'));
      const reports = readMatchReports(join(ROOT, 'web', 'data'))?.reports ?? {};
      const fmReports = Object.values(reports).filter(r => r.advanced?.source === 'fotmob');
      const mci = list.filter(m => m.home === 'MCI').map(m => m.possession.all[0]);
      const mean = Math.round((mci.reduce((a, b) => a + b, 0) / mci.length) * 100) / 100;
      return [
        ['逐場統計至少涵蓋上季整季(≥ 380 場)', list.length >= 380, String(list.length)],
        ['每一場比分等於本站賽果(獨立來源)', list.every(m => { const t = score.get(m.key); return t && t[0] === m.score[0] && t[1] === m.score[1]; })],
        ['每一場兩隊控球相加 = 100', list.every(m => m.possession.all[0] + m.possession.all[1] === 100)],
        ['控球率有第二來源的抽核紀錄且全部通過', Object.values(ms.verification).some(v => v && v.checked >= 10 && v.agree === v.checked)],
        ['逐隊彙總對得回逐場重算(MCI 主場控球均值)', ms.teams.MCI.home.possession.mean === mean && ms.teams.MCI.home.games === mci.length, `${ms.teams.MCI.home.possession.mean} vs ${mean}`],
        ['team-stats.json 的逐隊彙總跟產物一致,沒資料的隊不留空鍵', teamsJson.every(t => (teamStats[t.code] ? teamStats[t.code].games === ms.teams[t.code]?.games : !ms.teams[t.code]?.games))],
        /* 2026-09-04 起逐人統計與評分也進來了:coverage 照實標 true,每隊至少 14 人(11 先發 + 上場替補),評分要有 */
        ['本季賽後報告掛上 FotMob 的 advanced(球隊統計、事件、逐人統計與評分)', fmReports.length > 0 && fmReports.every(r => r.advanced.coverage.playerStatistics === true && r.advanced.coverage.ratings === true && r.advanced.teamStats[r.home]?.possession != null && Array.isArray(r.advanced.events) && (r.advanced.players?.[r.home]?.length ?? 0) >= 14 && r.advanced.players[r.home].some(p => p.rating != null)), String(fmReports.length)],
        ['賽後報告的逐人統計對到本站球員代碼(每隊至少 8 人有 code)', fmReports.every(r => [r.home, r.away].every(c => (r.advanced.players?.[c] ?? []).filter(p => p.code).length >= 8)), fmReports.map(r => [r.home, r.away].map(c => (r.advanced.players?.[c] ?? []).filter(p => p.code).length).join('/')).slice(0, 4).join(' ')],
        ['shotmap 進球數對不上比分的場次有標記', list.every(m => m.shotmapComplete === (m.shots.filter(s => s.type === 'Goal').length === m.score[0] + m.score[1]))],
        /* 跑動 / 衝刺:供應商不是每場都給(2025-26 有 282/380)。本季每場都要有;沒有的場次是 null 不是 0;彙總只算有資料的場次。 */
        ['本季每場都有跑動距離(FotMob 追蹤資料)', list.filter(m => m.season === ms.seasons.at(-1)).every(m => m.physical?.team?.distance?.every(v => Number.isFinite(v) && v > 50000))],
        ['沒有追蹤資料的場次是 null,不是 0', list.every(m => m.physical === null || m.physical.team.distance.every(v => v === null || v > 0))],
        ['逐隊跑動彙總只算有資料的場次', Object.values(ms.teams).every(t => !t.physical || t.physical.games <= t.games && t.physical.distancePerGame > 50000)],
        ['賽後報告的 coverage.distance 跟資料一致', fmReports.every(r => r.advanced.coverage.distance === !!r.advanced.physical?.team?.distance?.some(v => v != null))],
        /* 逐人跑動與熱區掛到球員主檔(players.json 的 tracking):上場多的人大多要配得到;熱區格是 6×4 = 24 格 */
        ...(() => {
          const pl = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'players.json'), 'utf8'));
          const regular = pl.filter(p => (p.last?.minutes ?? 0) + (p.current?.minutes ?? 0) >= 900);
          const withTr = regular.filter(p => p.tracking?.distancePerGame != null);
          return [
            ['上場 900 分鐘以上的球員多數有場均跑動(≥ 75%)', withTr.length >= regular.length * 0.75, `${withTr.length}/${regular.length}`],
            ['熱區格是 6×4、質心在球場內', pl.every(p => !p.tracking?.heat || (p.tracking.heat.grid.length === 24 && p.tracking.heat.cx >= 0 && p.tracking.heat.cx <= 105 && p.tracking.heat.cy >= 0 && p.tracking.heat.cy <= 68))],
            ['沒有追蹤資料的球員沒有 tracking 鍵(不留空欄位)', pl.every(p => p.tracking === undefined || p.tracking.distancePerGame != null || p.tracking.heat || p.tracking.rating)],
            ['上場 900 分鐘以上的球員多數有 FotMob 平均評分(≥ 75%)', regular.filter(p => p.tracking?.rating).length >= regular.length * 0.75, `${regular.filter(p => p.tracking?.rating).length}/${regular.length}`],
            /* 逐場紀錄(2026-09-04):每列對得回 matchstats 的那一場;每人每場最多一列;上場多的人多數有紀錄 */
            ...(() => {
              const lg = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'player-logs.json'), 'utf8'));
              const all = Object.entries(lg.logs).flatMap(([code, rows]) => rows.map(r => ({ ...r, code })));
              const dup = new Set(); let dupCount = 0;
              for (const r of all) { const k = `${r.code}|${r.key}`; if (dup.has(k)) dupCount++; dup.add(k); }
              return [
                ['逐場紀錄每列都對得回逐場統計的那一場(key 已含賽季)', all.every(r => ms.matches[r.key])],
                ['每人每場最多一列', dupCount === 0, String(dupCount)],
                ['上場 900 分鐘以上的球員多數有逐場紀錄(≥ 75%)', regular.filter(p => lg.logs[String(p.code)]?.length).length >= regular.length * 0.75, `${regular.filter(p => lg.logs[String(p.code)]?.length).length}/${regular.length}`],
                ['逐場紀錄的分鐘與評分合理(0 < 分鐘 ≤ 120,評分 3–10 或 null)', all.every(r => r.min > 0 && r.min <= 120 && (r.rating == null || (r.rating >= 3 && r.rating <= 10)))],
              ];
            })(),
          ];
        })(),
      ];
    })(),

    ['單場分析頁的相關外電:與已核對專家觀點分開、警語講清楚不保證是本場', (() => {
      const pa = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-analysis.js'), 'utf8');
      return /function relatedNewsSection/.test(pa)
        && /提到這兩隊的外電/.test(pa)                       // 標題不寫「本場新聞」
        && /不保證是在講這一場/.test(pa)                     // 警語
        && /兩隊都提到/.test(pa)                             // 標的是事實(兩隊都提到),不是推論
        && /C\.safeUrl\(n\.link\)/.test(pa)                 // 外部連結一樣要過 scheme 檢查
        && /'form', 'news'/.test(pa)                 // 有載入 news
        // 不可以混進已核對那一區 —— 那一區的價值就在嚴格
        && pa.indexOf('function relatedNewsSection') !== pa.indexOf('function expertOpinionSection');
    })()],

    /* ── 外電對到球隊(2026-09-01)──
       RSS 外電原本完全沒有 team 欄位:實測英超 50 則裡 43 則明確提到球隊,
       但球隊篩選、球隊頁、單場分析頁通通看不到,看起來像「比賽新聞沒抓」。 */
    ...await (async () => {
      const { buildTeamMatchers, tagNewsTeams } = await import('./lib/news-tag.mjs');
      const teams = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'teams.json'), 'utf8'));
      const M = buildTeamMatchers(teams);
      const items = [
        { title: 'Man City open talks with Chelsea over Fernandez move', body: 'Manchester City are in talks.' },
        { title: "Who has made Troy's Premier League team of the week?", body: 'A round-up.' },
        { title: 'Spurs and Forest agree deal', body: '' },
        { title: '人工整理的一則', body: '', team: 'LIV' },
        { title: 'Villarreal sign a striker', body: 'Spanish club news.' },
      ];
      const n = tagNewsTeams(items, M);
      return [
        ['外電對隊:標題主詞排第一(Man City 在前,不是先命中的 body 詞組)',
          items[0].team === 'MCI' && items[0].teams.join() === 'MCI,CHE', JSON.stringify(items[0].teams)],
        ['外電對隊:沒提到特定球隊的不硬掛', !items[1].team, JSON.stringify(items[1].teams ?? null)],
        ['外電對隊:媒體慣用簡稱認得(Spurs / Forest)',
          (items[2].teams ?? []).includes('TOT') && items[2].teams.includes('NFO'), JSON.stringify(items[2].teams)],
        ['外電對隊:人工交付已標好的不覆蓋', items[3].team === 'LIV' && !items[3].teams, ''],
        ['外電對隊:詞界比對,Villarreal 不會被當成 Villa', !items[4].team, JSON.stringify(items[4].teams ?? null)],
        ['外電對隊:對到多支球隊的詞組整個丟掉(不猜)', (() => {
          const fake = buildTeamMatchers([
            { code: 'AAA', en: 'Same Name' }, { code: 'BBB', en: 'Same Name' }, { code: 'CCC', en: 'Unique Name' },
          ]);
          return fake.every(m => m.code === 'CCC');
        })(), ''],
        ['外電對隊:三支 build 都接上、前端篩選吃 teams 陣列', (() => {
          const builds = ['build.mjs', 'build-laliga.mjs', 'build-championship.mjs']
            .map(f => readFileSync(join(ROOT, 'scripts', f), 'utf8'));
          const pg = readFileSync(join(ROOT, 'web', 'assets', 'js', 'news-view.js'), 'utf8');
          return builds.every(b => /tagNewsTeams\(/.test(b))
            && /teamsOf\(n\)\.includes\(t\)/.test(pg) && /news\.flatMap\(teamsOf\)/.test(pg);
        })(), ''],
      ];
    })(),

    /* ── 外電譯文改走人工交付(2026-09-01,使用者決定不接 API 金鑰)── */
    ['外電譯文:人工交付有待翻清單、核對器與流程文件', (() => {
      const todo = readFileSync(join(ROOT, 'scripts', 'news-todo.mjs'), 'utf8');
      const merge = readFileSync(join(ROOT, 'scripts', 'merge-news-zh.mjs'), 'utf8');
      const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
      return existsSync(join(ROOT, 'data', 'manual', 'README-news-zh.md'))
        && pkg.scripts['news:todo'] && pkg.scripts['news:zh']
        && /只列\*\*還沒有譯文\*\*的/.test(todo)          // 不叫人翻第二次
        && /人名與球隊名保留原文英文/.test(todo)             // 提示詞的界線
        && /不要猜/.test(todo)
        && /data', 'manual', 'news-zh\.json/.test(merge)     // 收件匣
        && /data', 'raw', cfg\.zh/.test(merge);              // 發布到 build 讀的那一份
    })()],
    ['外電譯文:核對器擋掉四種結構錯誤,而且退回的逐筆印出來', (() => {
      const m = readFileSync(join(ROOT, 'scripts', 'merge-news-zh.mjs'), 'utf8');
      return /對不到現存外電/.test(m) && /譯文跟原文一模一樣/.test(m)
        && /標題裡沒有中文字/.test(m) && /譯者標記無法翻譯/.test(m)
        && /rejected\.slice\(0, 12\)/.test(m)
        && /翻譯的正確性沒辦法自動驗/.test(m);   // 講清楚它不驗什麼
    })()],
    /* 同一篇外電同時在兩個聯賽的 feed 裡(BBC 的西甲關鍵字篩選常跟英超重疊):譯文要寫進**每一份**有它的快取。
       第一版一個 key 只記一個聯賽(後讀的蓋掉先讀的),另一邊靜靜留著英文 —— 2026-09-12 實測 45 則交付、45 則核對通過、
       畫面上 43 則有中文,而核對器回報「收下 80、退回 0」。 */
    ['外電譯文:同一篇出現在幾個聯賽就寫進幾份快取', (() => {
      const m = readFileSync(join(ROOT, 'scripts', 'merge-news-zh.mjs'), 'utf8');
      return /origin\.get\(k\)\.push\(\{ league: lg, item: it \}\)/.test(m)
        && /for \(const s of srcs\) \(accepted\[s\.league\] \?\?= \{\}\)\[key\] = entry/.test(m);
    })()],
    ['外電譯文:譯者身分照實標(人工 vs 機器不可混為一談)', (() => {
      const lib = readFileSync(join(ROOT, 'scripts', 'lib', 'news-zh.mjs'), 'utf8');
      const news = readFileSync(join(ROOT, 'web', 'assets', 'js', 'news-view.js'), 'utf8');
      const ana = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-analysis.js'), 'utf8');
      return /translatedByHuman/.test(lib)
        && /把機器翻譯講成人工翻譯是說謊/.test(lib)
        && /translatedByHuman \? '人工翻譯' : '機器翻譯'/.test(news)
        && /translatedByHuman \? '人工翻譯' : '機器翻譯'/.test(ana);
    })()],

    /* ── 外電翻譯:三個聯賽共用一條管線(2026-09-01)──
       原本只做西甲,英超那 45 則根本沒有翻譯管線 —— 動態頁一直是英文標題,
       看起來像「翻譯壞了」,其實是沒接。 */
    ['外電翻譯:三聯賽共用一支腳本與一支掛載函式(不各寫一份)', (() => {
      const lib = readFileSync(join(ROOT, 'scripts', 'lib', 'news-zh.mjs'), 'utf8');
      const tr = readFileSync(join(ROOT, 'scripts', 'translate-news.mjs'), 'utf8');
      const builds = ['build.mjs', 'build-laliga.mjs', 'build-championship.mjs']
        .map(f => readFileSync(join(ROOT, 'scripts', f), 'utf8'));
      const wf = readFileSync(join(ROOT, '..', '.github', 'workflows', 'epl-live.yml'), 'utf8');
      return /NEWS_FILES/.test(lib) && ['pl', 'es1', 'en2'].every(k => new RegExp(`\\b${k}:`).test(lib))
        && /--league=/.test(tr) && /NEWS_FILES\[LEAGUE\]/.test(tr)
        && builds.every(b => /attachNewsZh\(ROOT, '(pl|es1|en2)'/.test(b))
        && /laliga:news:translate/.test(wf) && /en2:news:translate/.test(wf)
        && /news-zh\.json/.test(wf) && /news-championship-zh\.json/.test(wf);
    })()],
    ['外電翻譯:快取鍵用內容雜湊,不用 RSS 的 id(序號會位移)', (() => {
      const lib = readFileSync(join(ROOT, 'scripts', 'lib', 'news-zh.mjs'), 'utf8');
      return /createHash\('sha1'\)/.test(lib) && /item\.title/.test(lib) && /序號會隨新文章進來位移/.test(lib);
    })()],
    ['外電翻譯:譯文附在原文旁,不取代原文(機器翻譯要能對照)', (() => {
      const lib = readFileSync(join(ROOT, 'scripts', 'lib', 'news-zh.mjs'), 'utf8');
      const pg = readFileSync(join(ROOT, 'web', 'assets', 'js', 'news-view.js'), 'utf8');
      return /titleZh/.test(lib) && /translatedBy/.test(lib)
        && /機器翻譯/.test(pg) && !/titleZh[^\n]*取代/.test(lib);
    })()],

    /* ── 隱私與安全(2026-09-01,使用者要求:個人使用、不讓人搜到)── */
    ['不被搜尋引擎收錄:robots.txt + 每一頁 noindex + 單檔版也標', (() => {
      const robots = join(ROOT, 'web', 'robots.txt');
      if (!existsSync(robots)) return false;
      const r = readFileSync(robots, 'utf8');
      const pages = readdirSync(join(ROOT, 'web')).filter(f => f.endsWith('.html'));
      const allTagged = pages.every(f =>
        /<meta name="robots" content="noindex, nofollow">/.test(readFileSync(join(ROOT, 'web', f), 'utf8')));
      const bundle = readFileSync(join(ROOT, 'scripts', 'bundle.mjs'), 'utf8');
      return /User-agent: \*/.test(r) && /Disallow: \//.test(r)
        && pages.length >= 16 && allTagged
        && /name="robots" content="noindex/.test(bundle);
    })()],
    ['外部網址進 href 之前一定要過 safeUrl(esc 擋不住 javascript: scheme)', (() => {
      const core = readFileSync(join(ROOT, 'web', 'assets', 'js', 'core.js'), 'utf8');
      const news = readFileSync(join(ROOT, 'web', 'assets', 'js', 'news-view.js'), 'utf8');
      const teams = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-teams.js'), 'utf8');
      // 外部來源:RSS 的 link、人工交付的 source、Understat 的 sourceUrl
      const risky = /href="\$\{C\.esc\((?!C\.safeUrl)[^)]*(link|source|sourceUrl)[^)]*\)\}"/;
      return /export function safeUrl/.test(core)
        && /url\.protocol === 'http:' \|\| url\.protocol === 'https:'/.test(core)
        && /C\.safeUrl\(n\.link\)/.test(news)
        && /C\.safeUrl\(r\.source\)/.test(teams)
        && !risky.test(news) && !risky.test(teams);
    })()],

    /* ── 點火器 Worker 與比賽日迴圈的收工判斷(2026-08-31)──
       實測 AVL vs ARS 19:00 開球、迴圈 19:00 整收工,整場零輪詢;
       而 decideWindow 當下回的是 active:true —— 問題在外層那道
       `!= "true"`:管線任何閃失都被當成「比賽都結束了」。 */
    /* CI 紅了要通知(2026-09-04 建立、2026-09-10 抽成可重用):
       失敗開 Issue、成功關掉。抽出來的理由是**另外三支排程 workflow 原本一聲都不吭** ——
       比賽日迴圈、西甲即時、每日外電紅了沒有人會知道,而它們都是無人看顧的排程。
       複製三份的話改一份另外三份會悄悄過期(姓名配對那條坑),所以邏輯只有一份。 */
    ['CI 失敗通知:邏輯只有一份(notify-ci.yml),失敗開 Issue、成功關', (() => {
      const w = readFileSync(join(ROOT, '..', '.github', 'workflows', 'notify-ci.yml'), 'utf8');
      return /workflow_call/.test(w) && /issues: write/.test(w) && /actions: read/.test(w)
        && /issues\.create\(/.test(w) && /state: 'closed'/.test(w)
        /* 標籤要**帶呼叫端的識別字** —— 幾支共用一個 ci-failure 的話,
           一支還紅著、另一支跑成功就會把它關掉。 */
        && /`ci:\$\{key\}`/.test(w)
        /* 判定只看呼叫端傳進來的 needs 結論;讀逐步結果是加分項,
           失敗了不可以把整個通知帶走(CI 紅了反而更沒有人知道)。 */
        && /JSON\.parse\(process\.env\.RESULTS/.test(w) && /catch \(e\)/.test(w)
        /* **inputs 的 description 裡不能出現 GitHub 的運算式語法。**
           它會被當成要求值的運算式,而 `needs` 在 workflow_call 的 inputs 這一層
           不存在 → 整份 workflow parse 失敗、連跑都跑不起來。症狀不是「通知壞掉」
           而是「整支 workflow 消失」——實測手動觸發直接被拒,錯誤指到那一行。 */
        && !w.split('\n').filter(l => /^\s*description:/.test(l)).some(l => l.includes('${' + '{'));
    })()],
    ['四支排程 workflow 都接上失敗通知,而且 needs 涵蓋自己的每一個 job', (() => {
      const WFS = ['epl-live.yml', 'epl-matchday.yml', 'laliga-matchday.yml', 'laliga-news-daily.yml'];
      return WFS.every(f => {
        const w = readFileSync(join(ROOT, '..', '.github', 'workflows', f), 'utf8');
        if (!/^  notify:$/m.test(w)) return false;
        if (!/uses: \.\/\.github\/workflows\/notify-ci\.yml/.test(w)) return false;
        if (!/if: always\(\)/.test(w)) return false;
        // 判定要用呼叫端自己的 needs 結論,不是讓被呼叫的那支去猜
        if (!/results: \$\{\{ toJSON\(needs\) \}\}/.test(w)) return false;
        /* **needs 要列齊** —— 漏掉一個 job 的話那個 job 紅了不會有人知道,
           而畫面上(Actions 頁)看起來一切正常。 */
        /* **只掃 `jobs:` 底下** —— `on:` 底下的 `workflow_dispatch:` / `schedule:`
           縮排一模一樣,整份掃會把它們也當成 job,然後這條永遠紅。 */
        const body = w.slice(w.indexOf('\njobs:\n'));
        const jobs = [...body.matchAll(/^  ([a-z][a-z0-9_-]*):$/gm)].map(m => m[1]).filter(j => j !== 'notify');
        const needs = (/^  notify:[\s\S]*?needs: \[([^\]]*)\]/m.exec(w) ?? [])[1] ?? '';
        const listed = needs.split(',').map(x => x.trim()).filter(Boolean);
        return jobs.every(j => listed.includes(j));
      });
    })()],
    /* 抽出來就不可以留舊的複本。留著的話兩份會分岔,而分岔的症狀是
       「有一支 workflow 的通知行為跟別人不一樣」—— 沒有人會發現。 */
    ['沒有第二份通知邏輯(其他 workflow 不自己開 Issue)', (() => {
      const dir = join(ROOT, '..', '.github', 'workflows');
      const others = readdirSync(dir).filter(f => f.endsWith('.yml') && f !== 'notify-ci.yml');
      return others.every(f => !/issues\.create\(|listJobsForWorkflowRun/.test(readFileSync(join(dir, f), 'utf8')));
    })()],
    ['比賽日迴圈:判斷不出還有沒有比賽時要繼續跑,不能當成結束', (() => {
      const wfs = ['epl-matchday.yml', 'laliga-matchday.yml']
        .map(f => readFileSync(join(ROOT, '..', '.github', 'workflows', f), 'utf8'));
      /* **比的是性質,不是寫法。** 原本釘死「`ACTIVE=$(node …live-window`」與
         「`console.log("unknown")`」這兩個字面,而西甲那支 2026-09-16 改成
         逐聯賽的 shell 迴圈(inline node 拿掉了)—— 字面沒了,性質一個都沒少。
         釘死寫法的測試會在「重構但行為不變」時紅,那種紅久了就沒有人看。
         這裡守三件事:有 ACTIVE 這個狀態、有「判斷不出來」的值、**只有明確 false 才收工**。 */
      return wfs.every(w => /\bACTIVE=/.test(w)
        && /unknown/.test(w)                                   // 解不出來要有一個「不知道」的值
        && /if \[ "\$ACTIVE" = "false" \]; then/.test(w)       // 只有明確 false 才收工
        && !/!= "true" \]; then\n\s*echo "  比賽都結束了/.test(w));
    })()],
    ['比賽日迴圈的截止時間從進場那一刻算(睡醒再加滿會撞 timeout-minutes 被取消、寄紅信)', (() => {
      /* 2026-10-25:兩支都是「先睡到開賽前,再 END = 現在 + 固定時數」。進場可以睡到 75 分鐘,
         睡久一點就超過 timeout-minutes,GitHub 取消 job,notify-ci 把 cancelled 當紅開 Issue(#481、#510)。
         守的是性質:T0 在 sleep 之前、END 從 T0 算,而且 END 的秒數比 timeout-minutes 少至少 10 分鐘。 */
      return ['epl-matchday.yml', 'laliga-matchday.yml'].every(f => {
        const w = readFileSync(join(ROOT, '..', '.github', 'workflows', f), 'utf8');
        const t0 = w.indexOf('T0=$(date +%s)'), sl = w.indexOf('sleep "$SLEEP"');
        const end = Number(w.match(/END=\$\(\( T0 \+ (\d+) \)\)/)?.[1]);
        const tmo = Number(w.match(/timeout-minutes:\s*(\d+)/)?.[1]);
        return t0 >= 0 && sl > t0 && end > 0 && tmo > 0 && end <= (tmo - 10) * 60 && !/END=\$\(\( \$\(date \+%s\)/.test(w);
      });
    })()],
    /* 即時比分分支(2026-10-30,補齊規劃 D3 方案 A)。流程本身由 test-live-data.mjs 拿假遠端跑一遍;
       這裡守的是**接線**:少接一處的話,live-data 分支照樣有東西、畫面照樣有比分,
       而累積檔或歐冠逐場快取會在某一次部署靜靜沒被併回(或被重設丟掉)。 */
    ['即時分支:兩支迴圈開工先 overlay --commit、推的是 live-data.mjs push', (() =>
      ['epl-matchday.yml', 'laliga-matchday.yml'].every(f => {
        const wf = readFileSync(join(ROOT, '..', '.github', 'workflows', f), 'utf8');
        const ov = wf.indexOf('live-data.mjs overlay --commit'), loop = wf.indexOf('while [ "$(date +%s)" -lt "$END" ]');
        return ov > 0 && loop > ov && /live-data\.mjs push/.test(wf);
      }))()],
    ['即時分支:部署在第一次抓取之前 overlay、回寫成功之後才 reset', (() => {
      const wf = readFileSync(join(ROOT, '..', '.github', 'workflows', 'epl-live.yml'), 'utf8');
      const ov = wf.indexOf('run: node scripts/live-data.mjs overlay'), fe = wf.indexOf('run: npm run fetch');
      const rs = wf.indexOf('live-data.mjs reset'), wb = wf.indexOf('name: 回寫即時資料');
      return ov > 0 && fe > ov && rs > wb && wb > 0 && /if \[ "\$ABSORBED" = "1" \]; then\n\s*\(cd epl && node scripts\/live-data\.mjs reset\)/.test(wf);
    })()],
    /* 重設會把 live-data 換成「部署工作樹上的版本」——迴圈推上去的 raw 要是**不在回寫清單裡**,
       它就只在 live-data 上,重設那一刻就沒了。所以迴圈推的每個非 feed 路徑都要被回寫清單涵蓋。 */
    ['即時分支:迴圈推上 live-data 的每個 raw 路徑,部署的回寫清單都涵蓋', (() => {
      const dir = join(ROOT, '..', '.github', 'workflows');
      const live = readFileSync(join(dir, 'epl-live.yml'), 'utf8');
      const wbBlock = live.slice(live.indexOf('name: 回寫即時資料'), live.indexOf('live-data.mjs reset'));
      const wbPaths = [...wbBlock.matchAll(/(epl\/[\w./*-]+)/g)].map(m => m[1]);
      const covered = p => wbPaths.some(w => w === p || (w.endsWith('/') && p.startsWith(w)));
      const pushed = [];
      for (const f of ['epl-matchday.yml', 'laliga-matchday.yml']) {
        const wf = readFileSync(join(dir, f), 'utf8');
        const blk = wf.slice(wf.indexOf('live-data.mjs push'), wf.indexOf('; then', wf.indexOf('live-data.mjs push')));
        pushed.push(...[...blk.matchAll(/(epl\/[\w./-]+)/g)].map(m => m[1]).filter(p => !p.startsWith('epl/scripts/')));
        /* 西甲那支的 $SCORE_PATHS 是從 raw_of 拼的:把對照表展開 */
        if (/\$SCORE_PATHS/.test(blk)) for (const m of wf.matchAll(/\b[a-z]{2}\d\) echo (fotmob-[\w-]+) ;;/g)) pushed.push(`epl/data/raw/${m[1]}/scores.json`);
      }
      const raw = pushed.filter(p => !FEED_PATHS.includes(p));
      const miss = raw.filter(p => !covered(p));
      if (miss.length) console.log(`      回寫清單沒涵蓋:${miss.join('、')}`);
      return raw.length >= 10 && miss.length === 0;
    })()],
    ['即時分支:迴圈推的 feed 都在重設要帶的 FEED_PATHS 裡,builds 的 liveFeed 都從 live-branch 組', (() => {
      const dir = join(ROOT, '..', '.github', 'workflows');
      const feeds = ['epl-matchday.yml', 'laliga-matchday.yml'].flatMap(f =>
        [...readFileSync(join(dir, f), 'utf8').matchAll(/(epl\/web\/data\/[\w./-]+\.json)/g)].map(m => m[1]));
      const builds = ['build.mjs', 'build-laliga.mjs'].map(f => readFileSync(join(ROOT, 'scripts', f), 'utf8'));
      return feeds.length >= 3 && feeds.every(p => FEED_PATHS.includes(p))
        && builds.every(b => /liveFeed: liveFeedUrl\(/.test(b) && !/raw\.githubusercontent\.com\/\$\{process\.env\.GITHUB_REPOSITORY\}/.test(b));
    })()],
    /* 新加的探測要排在 **`latest` job 的**最後一步。2026-09-21 踩到:我把它加在**檔尾**,
       而檔尾是 `all` job —— 勾 quick 時 `all` 整個 skipped,於是 run #39 報 success、
       十一個步驟全綠,而那一步**根本沒有執行**。症狀跟「新加的探測排在 workflow 前面 →
       讀不到輸出」同一家族,差別在那次是輸出被擠掉、這次是**連跑都沒跑**。
       守的是註解與位置一致(註解寫的是意圖,先假設註解是對的)。 */
    ['探測:宣告「這是 latest job 的最後一步」的那一步,真的是 latest 的最後一步', (() => {
      const w = readFileSync(join(ROOT, '..', '.github', 'workflows', 'probe-apis.yml'), 'utf8');
      const MARK = '這是 latest job 的最後一步';
      if ((w.match(new RegExp(MARK, 'g')) ?? []).length !== 1) return false;  // 只能有一處宣告
      const from = w.indexOf('\n  latest:\n'), to = w.indexOf('\n  all:\n');
      if (from < 0 || to < 0 || to < from) return false;
      const body = w.slice(from, to);
      const at = body.indexOf(MARK);
      if (at < 0) return false;                                               // 宣告要在 latest job 裡
      // 宣告之後只剩它自己那一步
      return (body.slice(at).match(/^ {6}- name: /gm) ?? []).length === 1;
    })()],
    ['點火器 Worker:無狀態、窗口比工作流程寬、不複製 live-window 的判斷', (() => {
      const root = join(ROOT, '..', 'infra', 'ignition-worker');
      if (!existsSync(join(root, 'src', 'worker.js'))) return false;
      const w = readFileSync(join(root, 'src', 'worker.js'), 'utf8');
      const toml = readFileSync(join(root, 'wrangler.toml'), 'utf8');
      const lw = readFileSync(join(ROOT, 'scripts', 'live-window.mjs'), 'utf8');
      const num = (src, name) => Number(new RegExp(`${name}\\s*=\\s*(\\d+)`).exec(src)?.[1]);
      return /runState/.test(w)
        /* 問不到 ≠ 忙:token 過期時要告警,不能靜靜地永遠不派送 */
        && /return 'unknown'/.test(w) && /authHealth/.test(w)
        && /token 失效/.test(w)
        /* 公開網址唯讀:workers.dev 誰都打得到,而 /status 會真的派送 */
        && /const dryRun = !env\.STATUS_KEY/.test(w)
        && /actions\/workflows\/\$\{workflow\}\/dispatches/.test(w)
        && /status=\$\{status\}/.test(w)                        // 冪等:先問有沒有在跑
        && !/GITHUB_TOKEN[^\n]*console\.log/.test(w)             // 絕不把 token 印出來
        && num(w, 'PRE_MIN') > num(lw, 'LEAD_MIN')                // 窗口要比工作流程寬
        && num(w, 'POST_MIN') > num(lw, 'TAIL_MIN')
        && /crons = \["\*\/5 \* \* \* \*"\]/.test(toml)
        && !/GITHUB_TOKEN\s*=/.test(toml);                        // 機密不進版控
    })()],
    /* ── 點火器的 PAT 到期提醒 + 每日心跳(2026-09-12)──
       到期之後 Worker 派不動任何東西,所以提醒一定在到期前;吵的管道是派送 ignition-alert.yml
       → notify-ci 開 Issue(已驗過的那條 Issue → email 鏈)。心跳版還沒部署前,看門狗不能先紅。 */
    ['點火器 Worker:讀到期標頭、剩不到兩週就吵、每天派送一次回報(inputs 帶 outcome 與說明)', (() => {
      const w = readFileSync(join(ROOT, '..', 'infra', 'ignition-worker', 'src', 'worker.js'), 'utf8');
      return /github-authentication-token-expiration/.test(w)
        && /EXPIRY_WARN_DAYS\s*=\s*\d+/.test(w) && /daysLeft/.test(w)
        && /HEARTBEAT_WORKFLOW = 'ignition-alert\.yml'/.test(w)
        && /\{ outcome: bad \? 'fail' : 'ok', detail \}/.test(w)
        && /\.\.\.\(inputs \? \{ inputs \} : \{\}\)/.test(w)            // 派送要帶 inputs
        && /await heartbeat\(env, auth, log, dryRun\)/.test(w)             // /status 沒帶 key 不派
        && !/expiresAt[^\n]*console\.log/.test(w);
    })()],
    ['ignition-alert.yml:手動派送、outcome 不是 ok 就紅、走 notify-ci(key ignition)、description 沒有運算式', (() => {
      const y = readFileSync(join(ROOT, '..', '.github', 'workflows', 'ignition-alert.yml'), 'utf8');
      return /workflow_dispatch:/.test(y) && /options: \[ok, fail\]/.test(y)
        && /if \[ "\$OUTCOME" = "fail" \]; then[\s\S]*exit 1/.test(y)
        && /uses: \.\/\.github\/workflows\/notify-ci\.yml/.test(y) && /key: ignition/.test(y)
        && /results: \$\{\{ toJSON\(needs\) \}\}/.test(y)
        && !y.split('\n').filter(l => /^\s*description:/.test(l)).some(l => l.includes('${' + '{'));
    })()],
    ['epl-live.yml:點火器心跳看門狗獨立成 job、不擋部署、沒有心跳紀錄時不判斷、兩天沒心跳才紅', (() => {
      const y = readFileSync(join(ROOT, '..', '.github', 'workflows', 'epl-live.yml'), 'utf8');
      // deploy 等 build 與 game-tests(2026-09-26 起模擬引擎測試並行跑),不等看門狗 —— 看門狗紅了照樣部署
      const deployNeeds = /^  deploy:\n    needs: \[build, game-tests\]$/m.test(y);
      return /^  ignition-watch:$/m.test(y) && deployNeeds
        && /workflow_id: 'ignition-alert\.yml'/.test(y)
        && /if \(!runs\.length\) \{ core\.info\(/.test(y)
        && /hours > 48\) core\.setFailed/.test(y)
        && /needs: \[build, game-tests, deploy, ignition-watch\]/.test(y);
    })()],

    /* ── 外電 RSS:先篩再切(2026-08-31)──
       max 是「這個來源最多收幾則」,不是「只看前幾則」。原本先 slice 再 filter,
       對「綜合 feed + 關鍵字」那種來源等於只拿最新 max 則去比對:
       西甲那筆 BBC 綜合足球 80 則裡有 2 則跟西甲有關,但程式只看前 8 則,
       每天穩定收 0 則而且不會報錯。實測修好後西甲從 8 則變 42 則。 */
    ...await (async () => {
      const { parseFeed } = await import('./fetch-news.mjs');
      const item = (n, title) => `<item><title>${title}</title>`
        + `<description>d${n}</description><link>http://x/${n}</link>`
        + `<pubDate>Mon, 31 Aug 2026 10:00:00 GMT</pubDate></item>`;
      // 20 則裡只有最後一則命中關鍵字 —— 先切再篩的話會是 0
      const xml = [...Array(19)].map((_, i) => item(i, `Premier League story ${i}`)).join('')
        + item(99, 'Barcelona close to deal for Arsenal forward');
      const hit = parseFeed(xml, 'probe', 8, ['barcelona']);
      const noKw = parseFeed(xml, 'probe', 8, []);
      /* 段落邊界(2026-09-24):Guardian 的 description 是跳脫過的 <p>…</p><p>…</p>,
         刪掉標籤而不留空白的話兩段的字會黏在一起(「own goalManchester United」)。 */
      const glued = parseFeed(`<item><title>t</title><description>&lt;p&gt;Martínez’s own goal&lt;/p&gt;&lt;p&gt;Manchester United are &lt;a href="x"&gt;rocking&lt;/a&gt;, again&lt;br/&gt;Next&lt;/p&gt;</description>`
        + `<link>http://x/1</link><pubDate>Mon, 31 Aug 2026 10:00:00 GMT</pubDate></item>`, 'probe', 8, []);
      /* 數字實體(2026-09-26):`&#160;` 原本原樣留著,站上印出字面的「&#160;」 */
      const ent = parseFeed(`<item><title>Arsenal&#8217;s win</title><description>talks&#160;from bigger clubs&#x2019; interest&amp;#160;x</description>`
        + `<link>http://x/2</link><pubDate>Mon, 31 Aug 2026 10:00:00 GMT</pubDate></item>`, 'probe', 8, []);
      return [
        ['外電:數字實體解成字元(&#160; 變成空白、&#8217; 變成撇號),不留字面的 &#…;',
          ent[0]?.title === 'Arsenal’s win' && ent[0]?.body === 'talks from bigger clubs’ interest x', `${ent[0]?.title}|${ent[0]?.body}`],
        ['外電:段落 / 換行標籤變成空白(兩段的字不黏在一起),行內標籤不留空白',
          glued[0]?.body === 'Martínez’s own goal Manchester United are rocking, again Next', glued[0]?.body],
        ['外電:關鍵字篩選在切之前(綜合 feed 才收得到少數命中的那幾則)',
          hit.length === 1 && /Barcelona/.test(hit[0].title), `${hit.length} 則`],
        ['外電:沒有關鍵字時 max 照舊是上限', noKw.length === 8, `${noKw.length} 則`],
        ['外電:import 不會觸發抓取(有直接執行守衛)', (() => {
          const src = readFileSync(join(ROOT, 'scripts', 'fetch-news.mjs'), 'utf8');
          return /process\.argv\[1\] && fileURLToPath\(import\.meta\.url\) === process\.argv\[1\]/.test(src);
        })(), ''],
      ];
    })(),

    /* ── 升班隊的上季成績(2026-08-31,使用者要求)──
       lastSeason 是空的(去年不在這個聯賽),但原聯賽的資料本站有。
       形狀必須跟 lastSeason 一樣(前端重用同一塊),而且不可互比要寫在畫面上。 */
    ['升班隊上季:掛原聯賽成績、形狀與 lastSeason 相同、兩者不同時出現', (() => {
      const teams = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'teams.json'), 'utf8'));
      const alt = teams.filter(t => t.lastSeasonElsewhere);
      if (!alt.length) return false;
      const ref = teams.find(t => t.lastSeason)?.lastSeason ?? {};
      return alt.every(t => !t.lastSeason && t.inLastSeason === false)
        && alt.every(t => Object.keys(ref).every(k => k in t.lastSeasonElsewhere))
        && alt.every(t => t.lastSeasonElsewhere.league && t.lastSeasonElsewhere.leagueKey
          && Number.isInteger(t.lastSeasonElsewhere.pos) && t.lastSeasonElsewhere.teams > 20);
    })()],
    ['升班隊上季:名次是原聯賽全隊排的(不是只排缺的那幾支)', (() => {
      const teams = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'teams.json'), 'utf8'));
      const alt = teams.filter(t => t.lastSeasonElsewhere).map(t => t.lastSeasonElsewhere);
      // 只排自己人的話名次會是 1..n;英冠 24 隊,附加賽升上來的名次一定 >3
      return alt.length > 1 && alt.some(r => r.pos > alt.length) && alt.every(r => r.p >= 40);
    })()],
    ['升班隊上季:畫面標明不可互比、且說清楚模型沒拿它換算', (() => {
      const pg = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-teams.js'), 'utf8');
      return /升班前所屬聯賽/.test(pg) && /不可跟本聯賽直接互比/.test(pg)
        && /模型也<b>沒有<\/b>拿這些數字換算/.test(pg);
    })()],
    ['升班隊上季:兩個 build 共用同一支,不各寫一份', (() => {
      const lib = readFileSync(join(ROOT, 'scripts', 'lib', 'prev-league.mjs'), 'utf8');
      const b = readFileSync(join(ROOT, 'scripts', 'build.mjs'), 'utf8');
      return /previousLeagueRecords/.test(lib) && /PREV_LEAGUE_SOURCES/.test(lib)
        && /from '\.\/lib\/prev-league\.mjs'/.test(b)
        && /升級附加賽/.test(lib);   // 名次要跟英冠站上的一致,附加賽不能算
    })()],

    /* ── 對戰模擬:前端預測核心的 golden(2026-08-30)──
       predict-core.js 是 lib/poisson + lib/elo 的瀏覽器移植;
       這裡拿三個聯賽**每一場未賽**的 fixtures.json 預測逐場重算比對,
       任何一邊漂移(改了 lib 沒改移植、或反過來)都會紅。 */
    ...await (async () => {
      const { blendPair } = await import('../web/assets/js/predict-core.js');
      const out = [];
      for (const [lg, dir] of [['pl', 'web/data'], ['es1', 'web/data/leagues/es1'], ['en2', 'web/data/leagues/en2']]) {
        const meta = JSON.parse(readFileSync(join(ROOT, dir, 'meta.json'), 'utf8'));
        const teams = JSON.parse(readFileSync(join(ROOT, dir, 'teams.json'), 'utf8'));
        const fixtures = JSON.parse(readFileSync(join(ROOT, dir, 'fixtures.json'), 'utf8'));
        const eloBy = new Map(teams.map(t => [t.code, t.elo]));
        const sim = meta.model.sim;
        let n = 0, bad = 0, badKey = '';
        for (const f of fixtures) {
          if (f.played || !f.prediction) continue;
          const p = blendPair(sim, f.home, f.away, eloBy.get(f.home), eloBy.get(f.away));
          if (!p) continue;
          n++;
          const s = f.prediction;
          const same = p.home === s.home && p.draw === s.draw && p.away === s.away
            && p.xgHome === s.xgHome && p.xgAway === s.xgAway
            && (!s.topScores || (p.topScores[0].s === s.topScores[0].s && p.topScores[0].p === s.topScores[0].p))
            && (!s.elo || p.elo.home === s.elo.home);
          if (!same) { bad++; if (!badKey) badKey = `${f.home}|${f.away}`; }
        }
        out.push([`模擬 golden:${lg} 前端重算 ${n} 場未賽預測全部一致`,
          n > 50 && bad === 0, bad ? `${bad} 場不一致(首例 ${badKey})` : `只有 ${n} 場`]);
      }
      /* 播放模式的 in-play 引擎:inPlaySim 對 lib/inplay.mjs 的 inPlay,
         120 個情境(λ×比分×分鐘×紅牌×完場)逐鍵完全一致 */
      const { inPlay } = await import('./lib/inplay.mjs');
      const { inPlaySim } = await import('../web/assets/js/predict-core.js');
      let ipBad = 0, ipN = 0;
      /* 有曲線、沒曲線各比一次(2026-09-25 起實時頁用時間曲線;遊戲側寫帶著同一條)。
         曲線用倉庫裡那一份,沒有就捏一條合格的 —— 比的是兩邊的算法,不是曲線本身。 */
      const tunedS = (() => { try { return JSON.parse(readFileSync(join(ROOT, 'data', 'inplay-tuning.json'), 'utf8')).curve?.S ?? null; } catch { return null; } })();
      const curveS = tunedS ?? Array.from({ length: 91 }, (_, c) => (c === 0 ? 1 : Math.max(0.05, 1 - c / 95)));
      for (const curve of [null, curveS])
        for (const lambdaHome of [0.8, 1.42, 2.68]) for (const lambdaAway of [0.7, 1.65])
          for (const [hs, as] of [[0, 0], [1, 0], [1, 2], [3, 3]])
            for (const minute of [0, 30, 45, 77, 90, 93])
              for (const args of [{}, { redHome: 1 }, { finished: true }]) {
                ipN++;
                const a = inPlay({ lambdaHome, lambdaAway, hs, as, minute, ...args, ...(curve ? { curve } : {}) });
                const b = inPlaySim({ lambdaHome, lambdaAway, hs, as, minute, ...args, ...(curve ? { curve } : {}) });
                if (JSON.stringify(a) !== JSON.stringify(b)) ipBad++;
              }
      out.push([`模擬 golden:播放模式的 in-play 引擎與實時頁逐鍵一致(${ipN} 情境,有曲線與沒曲線)`, ipBad === 0, `${ipBad} 個情境不一致`]);
      return out;
    })(),

    /* ── 單場即時中樞(2026-08-29,使用者要求:每場自己一頁)──
       分析頁比賽中就是即時頁(面板+講評+輪詢),完場自動消失由賽後接手;
       實時頁的進行中卡瘦身、直達單場頁 —— 單場的家始終只有分析頁一個。 */
    ['單場即時:分析頁有即時面板與輪詢、實時頁卡片直達', (() => {
      const pa = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-analysis.js'), 'utf8');
      const pl = readFileSync(join(ROOT, 'web', 'assets', 'js', 'live-board.js'), 'utf8');
      return /id="livePanel"/.test(pa) && /livePanelHtml/.test(pa) && /liveSummary/.test(pa)
        && /m\.started && !m\.finished/.test(pa) && /20000/.test(pa)
        && /場上數據/.test(pa) && /沒有免費的即時來源/.test(pa)
        && /act\(sh\) \+ act\(sa\) > 0/.test(pa)
        /* 走鐘:分鐘顯示以 feed 抓取時刻為錨往前推,每秒更新、不跨 45/90 界線。
           共用一份在 core(各寫一份的話修了分析頁、實時頁照舊凍住 —— 實際發生),
           錨取官方鐘與 FPL 分鐘的較大者(剛開賽的官方鐘快取停在 00'00 → 變 0 那次),
           feed 只進不退(CDN 新舊副本交替 → 倒數那次),兩頁各自有守門。 */
        && (() => {
          const core = readFileSync(join(ROOT, 'web', 'assets', 'js', 'core.js'), 'utf8');
          return /export function liveMinute/.test(core)
            && /'45\+'/.test(core) && /'90\+'/.test(core) && /offEff >= fpl/.test(core)
            /* 賽前舊快照不算死時間:錨取快照與開球較晚者(TOT|NEW 超前真實時間那次) */
            && /Math\.max\(fetchT, ko\)/.test(core)
            && !/function liveMinute/.test(pa) && !/function liveMinute/.test(pl)   // 不准各自再寫一份
            && /C\.liveMinute\(/.test(pa) && /C\.liveMinute\(/.test(pl)
            && /data-liveclock/.test(pa) && /data-liveclock/.test(pl)
            && /}, 1000\)/.test(pa) && /}, 1000\)/.test(pl)
            && /Date\.parse\(fetchedAt\) < Date\.parse\(cur\.fetchedAt\)/.test(pa)
            && /Date\.parse\(stamp\) < Date\.parse\(lastStamp\)/.test(pl);
        })()
        && /點開看講評、勝率曲線與場上資訊/.test(pl)
        && pl.includes(`href="\${C.link('analysis', { id: m.fixtureId })}"`);
    })()],

    /* ── 延賽/改期偵測(探勘缺口 G,2026-08-29)──
       狀態轉入延期集合、utcDate 變更、延期後回排定 = 改期,三種事件;
       快照 diff 以 fdId 對齊(主客組合在有附加賽的聯賽不唯一,老坑)。 */
    ...await (async () => {
      const { diffSnapshots, attachScheduleStatus, normalizeMatches } = await import('./lib/schedule-status.mjs');
      const prev = [
        { fdId: 1, home: 'AAA', away: 'BBB', utcDate: '2026-09-01T14:00:00Z', status: 'TIMED' },
        { fdId: 2, home: 'CCC', away: 'DDD', utcDate: '2026-09-02T14:00:00Z', status: 'POSTPONED' },
        { fdId: 3, home: 'EEE', away: 'FFF', utcDate: '2026-09-03T14:00:00Z', status: 'TIMED' },
      ];
      const next = [
        { fdId: 1, home: 'AAA', away: 'BBB', utcDate: '2026-09-01T14:00:00Z', status: 'POSTPONED' },
        { fdId: 2, home: 'CCC', away: 'DDD', utcDate: '2026-10-15T19:45:00Z', status: 'TIMED' },
        { fdId: 3, home: 'EEE', away: 'FFF', utcDate: '2026-09-03T16:30:00Z', status: 'TIMED' },
      ];
      const ev = diffSnapshots(prev, next);
      const fix = [{ home: 'AAA', away: 'BBB', played: false, kickoff: '2026-09-01T14:00:00+00:00' },
        { home: 'EEE', away: 'FFF', played: false, kickoff: '2026-09-03T14:00:00+00:00' }];
      const n = attachScheduleStatus(fix, next);
      const norm = normalizeMatches([
        { id: 9, stage: 'PLAYOFFS', homeTeam: { name: 'X' }, awayTeam: { name: 'Y' }, utcDate: 'd', status: 'TIMED' },
        { id: 8, stage: 'REGULAR_SEASON', homeTeam: { name: 'Alpha FC' }, awayTeam: { name: 'Beta' }, utcDate: 'd', status: 'TIMED' },
      ], nm => ({ alpha: 'AAA', beta: 'BBB' }[nm.toLowerCase().replace(' fc', '')] ?? null));
      return [
        ['延賽偵測:轉延期 / 延期後改期 / 換時間 三種事件都抓到',
          ev.length === 3 && ev.some(e => e.kind === 'postponed' && e.fdId === 1)
          && ev.some(e => e.kind === 'rescheduled' && e.fdId === 2 && e.to === '2026-10-15T19:45:00Z')
          && ev.some(e => e.kind === 'rescheduled' && e.fdId === 3), JSON.stringify(ev)],
        ['延賽偵測:只標有事的場次,沒事不加欄位', n === 1
          && fix[0].officialStatus === 'POSTPONED' && fix[0].officialStatusZh === '延期'
          && !('officialStatus' in fix[1]), ''],
        ['延賽偵測:附加賽不收、隊名對不到就跳過', norm.length === 1 && norm[0].home === 'AAA', ''],
        ['延賽偵測:接線(builds 掛 + 實時頁講官方狀態 + CI 抓取與回寫)', (() => {
          const b1 = readFileSync(join(ROOT, 'scripts', 'build.mjs'), 'utf8');
          const b2 = readFileSync(join(ROOT, 'scripts', 'build-championship.mjs'), 'utf8');
          const lv = readFileSync(join(ROOT, 'web', 'assets', 'js', 'live-board.js'), 'utf8');
          const wf = readFileSync(join(ROOT, '..', '.github', 'workflows', 'epl-live.yml'), 'utf8');
          return /attachScheduleStatus\(fixtures/.test(b1) && /attachScheduleStatus\(fixtures/.test(b2)
            && /officialStatusZh/.test(lv) && /schedule:status/.test(wf)
            && /epl\/data\/raw\/schedule-status\.json/.test(wf);
        })()],
      ];
    })(),

    /* ── 教練基本檔案核對器(2026-08-29)。核心是來源真偽:
       交付的 53 個戰術來源網址實測 41 個 404 —— 編造網址的筆定罪,整聯賽退。 ── */
    ...await (async () => {
      const { verifyProfiles } = await import('./verify-coach-profiles.mjs');
      const ctx = {
        rosters: { pl: new Map([['ARS', { name: 'Mikel Arteta', zh: '阿爾特塔', formation: '4-3-3' }]]),
          es1: new Map(), en2: new Map() },
        controls: { pl: new Map([['ARS', { zh: '阿爾特塔', formation: '4-3-3' }]]), es1: new Map(), en2: new Map() },
        urlStatus: { 'https://dead.example/x': 404, 'https://ok.example/y': 200 },
      };
      ctx.urlStatus['https://blocked.example/z'] = 403;
      const run = coaches => verifyProfiles({ coaches }, ctx);
      const mk = extra => ({ league: 'pl', team: 'ARS', name: 'Mikel Arteta', zh: '阿爾特塔', ...extra });
      const fabricated = run([mk({ formation: '4-3-3', style: ['高位壓迫'],
        sources: ['https://dead.example/x', 'https://dead.example/x'] })]);
      const secondDead = run([mk({ formation: '4-3-3', style: ['高位壓迫'],
        sources: ['https://ok.example/y', 'https://dead.example/x'] })]);
      const botBlocked = run([mk({ formation: '4-3-3', style: ['高位壓迫'],
        sources: ['https://ok.example/y', 'https://blocked.example/z'] })]);
      const honest = run([mk({ formation: null, style: [], sources: ['https://ok.example/y', 'https://ok.example/y'] })]);
      const zhWrong = run([{ league: 'pl', team: 'ARS', name: 'Mikel Arteta', zh: '亞提達',
        formation: null, style: [], sources: ['https://ok.example/y', 'https://ok.example/y'] }]);
      return [
        /* 政策分三級:主張的來源全死 → 定罪;第二來源死 → labelIssue(該修不誆人);
           403/5xx 是站方擋爬蟲或伺服器錯,不當「不存在」的證據(第一版冤枉過曼城官網) */
        ['檔案核對:主張的來源全 404 → 定罪、整聯賽退', fabricated.pl.verdict === 'rejected'
          && fabricated.pl.convictions.some(c => c.includes('主張沒有依據')), ''],
        ['檔案核對:主來源活著、第二來源死 → labelIssue 不定罪', secondDead.pl.verdict === 'accepted'
          && secondDead.pl.labelIssues.some(c => c.includes('來源失聯')), JSON.stringify(secondDead.pl.convictions)],
        ['檔案核對:403 擋爬蟲不當不存在的證據', botBlocked.pl.verdict === 'accepted', ''],
        ['檔案核對:誠實的 null + 真來源 → 通過', honest.pl.verdict === 'accepted', JSON.stringify(honest.pl.convictions)],
        ['檔案核對:對照題譯名不符 → 定罪', zhWrong.pl.verdict === 'rejected', ''],
        /* 掛載:只補 null 不覆蓋;雙教頭聯名紀錄不收單人譯名 */
        ...await (async () => {
          const { attachProfiles } = await import('./lib/coach-profiles.mjs');
          void attachProfiles;   // 掛載邏輯用純函式難注入檔案系統,改驗產物 + 原始碼守則
          const src = readFileSync(join(ROOT, 'scripts', 'lib', 'coach-profiles.mjs'), 'utf8');
          return [
            ['檔案掛載:只補 null、不覆蓋既有整理、雙教頭不收單人譯名',
              /!co\.zh && rec\.zh/.test(src) && /!co\.formation && rec\.formation/.test(src)
              && /joint/.test(src) && /includes\('&'\)/.test(src), ''],
          ];
        })(),
        ['產物:通過的檔案補進名冊(pl 換帥教練有譯名與國籍)', (() => {
          const vPath = join(ROOT, 'data', 'coach-profiles-verified.json');
          if (!existsSync(vPath)) return true;
          const v = JSON.parse(readFileSync(vPath, 'utf8'));
          for (const lg of ['pl', 'es1', 'en2']) {
            if (v.blocks?.[lg]?.verdict !== 'accepted') continue;
            const p = lg === 'pl' ? 'web/data/coaches.json' : `web/data/leagues/${lg}/coaches.json`;
            const arr = JSON.parse(readFileSync(join(ROOT, ...p.split('/')), 'utf8'));
            const coaches = arr.coaches ?? arr;
            for (const rec of v.published.filter(r => r.league === lg)) {
              const co = coaches.find(c => c.team === rec.team);
              if (!co) continue;
              if (String(co.name ?? '').includes('&')) continue;   // 雙教頭只補陣型風格
              if (rec.zh && !co.zh) return false;
              if (rec.nat && !co.nat) return false;
            }
          }
          return true;
        })()],
        ['檔案核對:收件匣在的話,核對產物 sha 要對得上', (() => {
          const inboxPath = join(ROOT, 'data', 'manual', 'coach-profiles.json');
          if (!existsSync(inboxPath)) return true;
          const vPath = join(ROOT, 'data', 'coach-profiles-verified.json');
          if (!existsSync(vPath)) return false;
          const v = JSON.parse(readFileSync(vPath, 'utf8'));
          return v.inboxSha256 === createHash('sha256').update(readFileSync(inboxPath, 'utf8')).digest('hex');
        })()],
      ];
    })(),

    /* 往季逐場檔本身:**一處掃六個聯賽**,不要每個聯賽一份複本(手寫清單那條坑)。
       索引與檔案是分開存的,對不上就是「按鈕在但點了沒東西」,而畫面完全正常。 */
    ['往季逐場檔:索引與檔案對得起來(掃每一個聯賽)', (() => {
      const dirs = [{ key: 'pl', dir: join(ROOT, 'web', 'data') },
        ...readdirSync(join(ROOT, 'web', 'data', 'leagues'), { withFileTypes: true })
          .filter(e => e.isDirectory()).map(e => ({ key: e.name, dir: join(ROOT, 'web', 'data', 'leagues', e.name) }))];
      const bad = [];
      let seen = 0;
      for (const { key, dir } of dirs) {
        const rp = join(dir, 'reports.json');
        if (!existsSync(rp)) continue;
        const arc = JSON.parse(readFileSync(rp, 'utf8')).archive;
        if (!arc) continue;
        seen++;
        const ad = join(dir, 'match-reports', arc.season);
        const onDisk = existsSync(ad) ? readdirSync(ad).filter(f => f.endsWith('.json')) : [];
        if (arc.count !== arc.ids.length || arc.count !== onDisk.length) {
          bad.push(`${key}:索引 ${arc.count}/${arc.ids.length}、檔案 ${onDisk.length}`);
          continue;
        }
        const miss = arc.ids.filter(x => !onDisk.includes(`${x}.json`));
        if (miss.length) bad.push(`${key}:${miss.length} 個 id 沒有檔案`);
        /* 逐場檔要**自足**(單場頁只載這一個檔就要畫得出頁首與比分),
           而且不准有建置時間戳 —— 部署一天兩次整份重寫,有時間戳就每次往 git 塞 2,299 個新 blob。 */
        const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'));
        /* 比分與主客要對得回 results.json。報告產生器自己核過一次,這裡守的是**寫檔那一步
           有沒有把某一場的報告掛到另一場的 id 上** —— 英冠的附加賽就會撞鍵,
           那幾場依設計不寫;真的寫錯的話讀者看到的是「另一場比賽」,而畫面完全正常。 */
        const res = JSON.parse(readFileSync(join(dir, 'results.json'), 'utf8'));
        const resBy = new Map(res.filter(m => m.season === arc.season).map(m => [m.id, m]));
        const NEED = ['id', 'season', 'round', 'date', 'home', 'away', 'hs', 'as', 'sides', 'advanced'];
        for (const x of arc.ids.slice(0, 12)) {
          const r = JSON.parse(readFileSync(join(ad, `${x}.json`), 'utf8'));
          const lack = NEED.filter(k => r[k] === undefined);
          if (lack.length) bad.push(`${key}/${x}:缺 ${lack.join('、')}`);
          if (JSON.stringify(r).includes(meta.builtAt)) bad.push(`${key}/${x}:帶了建置時間戳`);
          const m = resBy.get(x);
          if (!m) bad.push(`${key}/${x}:results.json 裡沒有這個 id`);
          else if (m.home !== r.home || m.away !== r.away || m.fh !== r.hs || m.fa !== r.as) {
            bad.push(`${key}/${x}:掛錯場次(檔 ${r.home} ${r.hs}-${r.as} ${r.away} vs 賽果 ${m.home} ${m.fh}-${m.fa} ${m.away})`);
          }
        }
      }
      if (bad.length) console.log(`    ${bad.slice(0, 6).join(' / ')}`);
      /* seen 是「有往季索引的聯賽數」。**不寫死等於 6** —— 哪天某個聯賽沒有上季 raw
         就會紅在「還沒補齊」上(「把目標達成寫成 CI 紅線」那條坑)。只要有就得對。 */
      console.log(`    往季逐場檔:${seen} 個聯賽有索引`);
      return bad.length === 0;
    })()],
    /* ── 回測拆出部署主線(2026-09-26,D1)──
       workflow 只能有一個回測步驟(npm run backtests,五支並行),不可以再有 xx:backtest 的串行步驟;
       npm test 那一步要帶 --skip-backtests(不然同一批回測算兩遍);而 backtest-all 挑的清單必須是
       lib/test-steps.mjs 的那一份(手寫第二份的話加聯賽會漏一邊)。 */
    ['部署 workflow:五個聯賽回測一步並行、模擬引擎測試另開 job 並行、npm test 帶兩個 skip 旗標、清單只有一份', (() => {
      const wf = readFileSync(join(ROOT, '..', '.github', 'workflows', 'epl-live.yml'), 'utf8');
      const bt = readFileSync(join(ROOT, 'scripts', 'backtest-all.mjs'), 'utf8');
      const steps = readFileSync(join(ROOT, 'scripts', 'lib', 'test-steps.mjs'), 'utf8');
      const all = readFileSync(join(ROOT, 'scripts', 'test-all.mjs'), 'utf8');
      const serial = wf.match(/npm run [a-z0-9]+:backtest\b/g) ?? [];
      const listed = [...steps.matchAll(/\['scripts\/(backtest-[\w-]+\.mjs)'/g)].map(m => m[1]);
      return /run: npm run backtests\b/.test(wf) && serial.length === 0
        && /run: npm test -- --skip-backtests --skip-game/.test(wf)
        && /^  game-tests:$/m.test(wf) && /run: node scripts\/game\/test-game\.mjs/.test(wf)
        && /from '\.\/lib\/test-steps\.mjs'/.test(bt) && !/backtest-laliga\.mjs'/.test(bt)
        && /isGameStep/.test(all) && /--skip-game/.test(all)
        && listed.length >= 5 && new Set(listed).size === listed.length;
    })()],
    /* ── 總覽摘要 + 漸進式載入(2026-09-26,A4 + B3)──
       總覽每個聯賽只載 overview.json(賽程沒有預測、名冊沒有 matchStats、即時快照沒有 advanced),
       而且導覽列與頁首要在第一次 await 之前就畫。守:每個聯賽都有這一份、形狀是瘦的、大小合理;
       總覽頁不再載整份 teams / fixtures;兩頁的 C.nav() 在第一個 await C.load 之前。 */
    ['每個聯賽都有 overview.json,而且是瘦的(賽程沒有 prediction、名冊沒有 matchStats、live 沒有 advanced)', (() => {
      const dirs = [{ key: 'pl', dir: join(ROOT, 'web', 'data') },
        ...readdirSync(join(ROOT, 'web', 'data', 'leagues'), { withFileTypes: true })
          .filter(e => e.isDirectory()).map(e => ({ key: e.name, dir: join(ROOT, 'web', 'data', 'leagues', e.name) }))];
      const bad = [];
      for (const { key, dir } of dirs) {
        const p = join(dir, 'overview.json');
        if (!existsSync(p)) { bad.push(`${key}:沒有 overview.json`); continue; }
        const raw = readFileSync(p, 'utf8');
        const o = JSON.parse(raw);
        for (const k of ['meta', 'teams', 'fixtures', 'news', 'live']) if (!(k in o)) bad.push(`${key}:少 ${k}`);
        if (/"prediction"|"matchStats"|"advanced"|"sides"/.test(raw)) bad.push(`${key}:帶了整份產物才有的欄位`);
        if (raw.length > 120 * 1024) bad.push(`${key}:${Math.round(raw.length / 1024)} KB,不像摘要`);
        const fx = JSON.parse(readFileSync(join(dir, 'fixtures.json'), 'utf8'));
        if ((o.fixtures ?? []).length !== fx.length) bad.push(`${key}:賽程 ${o.fixtures?.length} 場 ≠ fixtures.json ${fx.length}`);
        const tm = JSON.parse(readFileSync(join(dir, 'teams.json'), 'utf8'));
        if ((o.teams ?? []).length !== tm.length) bad.push(`${key}:名冊 ${o.teams?.length} 隊 ≠ teams.json ${tm.length}`);
      }
      if (bad.length) console.log(`    ${bad.slice(0, 6).join(' / ')}`);
      return bad.length === 0;
    })()],
    ['總覽只載 overview.json,不再載整份 teams / fixtures / news / live;總覽與首頁的導覽列在第一個 await 之前就畫', (() => {
      const ov = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-overview.js'), 'utf8');
      const ix = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-index.js'), 'utf8');
      const firstAwait = s => s.search(/await C\.load(From)?\(/);
      return /loadFrom\(lg, \['overview'\]\)/.test(ov) && !/\['meta', 'teams', 'fixtures', 'news', 'live'\]/.test(ov)
        && ov.indexOf('C.nav()') > 0 && ov.indexOf('C.nav()') < firstAwait(ov)
        && ix.indexOf('C.nav()') > 0 && ix.indexOf('C.nav()') < firstAwait(ix)
        && /C\.skel\(/.test(ov) && /C\.skel\(/.test(ix);
    })()],
    /* ── 跨聯賽摘要(2026-09-26,A4b)──
       總覽的盃賽 / 歐冠 / 歐冠球隊 / 歐冠勝率 / 國家隊只讀 overview-shared.json(build 最後從那五份產物抽,
       lib/overview-shared.mjs)。守:那一份在、五個鍵都在、沒帶整份才有的區塊、未賽場次的數目跟來源一樣
       (少一場就是「即將到來」靜靜少一列);總覽不再整載那五份;總覽的 HTML 預載它而不是 teams.json。 */
    ['overview-shared.json 是瘦的,而且盃賽 / 歐冠 / 國家隊的未賽場次數跟來源一樣', (() => {
      const D = join(ROOT, 'web', 'data');
      const p = join(D, 'overview-shared.json');
      if (!existsSync(p)) { console.log('    沒有 overview-shared.json'); return false; }
      const raw = readFileSync(p, 'utf8');
      const o = JSON.parse(raw);
      const bad = [];
      for (const k of ['cups', 'ucl', 'uclTeams', 'uclElo', 'intl']) if (!(k in o)) bad.push(`少 ${k}`);
      if (/"results"|"standings"|"ranking"|"leaderPool"|"squads"|"table"|"ft90"/.test(raw)) bad.push('帶了整份產物才有的區塊');
      if (raw.length > 200 * 1024) bad.push(`${Math.round(raw.length / 1024)} KB,不像摘要`);
      const pending = m => !m.played || m.state === 'LIVE' || m.status === 'IN_PLAY' || m.status === 'PAUSED';
      const cupsSrc = JSON.parse(readFileSync(join(D, 'cups.json'), 'utf8'));
      const cupN = j => (j?.cups ?? []).reduce((n, c) => n + (c.seasons ?? []).filter(s => s.current).reduce((m, s) =>
        m + (s.rounds ?? []).reduce((k, r) => k + (r.matches ?? []).filter(pending).length, 0), 0), 0);
      if (cupN(o.cups) !== cupN(cupsSrc)) bad.push(`盃賽未賽 ${cupN(o.cups)} ≠ 來源 ${cupN(cupsSrc)}`);
      const uclSrc = JSON.parse(readFileSync(join(D, 'ucl.json'), 'utf8'));
      const uclN = j => (j?.seasons ?? []).filter(s => s.current).reduce((n, s) => n + (s.leagueMatches ?? []).filter(pending).length
        + (s.rounds ?? []).reduce((m, r) => m + (r.ties ?? []).reduce((k, t) => k + (t.legs ?? []).filter(pending).length, 0), 0), 0);
      if (uclN(o.ucl) !== uclN(uclSrc)) bad.push(`歐冠未賽 ${uclN(o.ucl)} ≠ 來源 ${uclN(uclSrc)}`);
      if ((o.ucl?.seasons ?? []).length !== (uclSrc.seasons ?? []).length) bad.push('歐冠的賽季數跟來源不同(「哪幾季完整」那句會講錯)');
      if (existsSync(join(D, 'intl.json'))) {
        const intlSrc = JSON.parse(readFileSync(join(D, 'intl.json'), 'utf8'));
        if ((o.intl?.fixtures ?? []).length !== (intlSrc.fixtures ?? []).length) bad.push(`國家隊 ${o.intl?.fixtures?.length} 場 ≠ 來源 ${intlSrc.fixtures?.length}`);
        if (Object.keys(o.intl?.teams ?? {}).length !== Object.keys(intlSrc.teams ?? {}).length) bad.push('國家隊的隊名對照少了');
      }
      if (bad.length) console.log(`    ${bad.join(' / ')}`);
      return bad.length === 0;
    })()],
    /* ── 總覽左右兩欄:即將到來 | 最近賽果(2026-11-07)──
       使用者:「即將到來比賽分左右邊 右邊顯示已完賽比分」。右邊那一欄的比分全部從摘要來,所以守三件事:
       ① 摘要的形狀(單元):踢完的才帶比分、最近 RECENT_DAYS 天的才留、未賽的照舊、國家隊的賽果鍵不叫 results;
       ② 摘要的比分跟來源逐場相同(資料):抄錯一個欄位(例如拿 ft90 / et 當比分)右邊就印錯,而畫面完全正常;
       ③ 頁面:兩欄、右欄跟左欄同一套勾選、PK 平手看 pens 判贏家。 */
    ['總覽摘要:踢完的帶比分、最近 RECENT_DAYS 天的才留、未賽照舊;聯賽摘要的暫定比分帶旗標', (() => {
      const now = Date.parse('2026-11-01T12:00:00Z');
      const d = days => new Date(now - days * 86400000).toISOString();
      const cups = { cups: [{ key: 'eflcup', zh: '聯賽盃', seasons: [{ label: '2026-27', current: true, total: 4, rounds: [{ stage: 'R4', matches: [
        { id: 'a', kickoff: d(-2), played: false, home: { name: 'A' }, away: { name: 'B' } },
        { id: 'b', kickoff: d(3), played: true, final: [1, 1], pens: [5, 3], aet: true, ft90: [1, 1], home: { name: 'A' }, away: { name: 'B' } },
        { id: 'c', kickoff: d(RECENT_DAYS + 2), played: true, final: [2, 0], home: { name: 'A' }, away: { name: 'B' } },
        { id: 'e', kickoff: d(1), played: true, state: 'LIVE', liveScore: [1, 0], home: { name: 'A' }, away: { name: 'B' } },
      ] }] }] }] };
      const ucl = { seasons: [{ label: '2026-27', current: true, availability: 'available', rounds: [], leagueMatches: [
        { id: 1, kickoff: d(2), played: true, final: [3, 2], home: { id: 9, code: 'ARS' }, away: { id: 8 } },
        { id: 2, kickoff: d(-3), played: false, home: { id: 9, code: 'ARS' }, away: { id: 8 } }] }] };
      const intl = { comps: [], families: [], model: {}, teams: {}, fixtures: [], results: [
        { comp: 'friendly', kickoff: d(1), final: [0, 2], check: 'notYet', home: { key: 'X' }, away: { key: 'Y' } },
        { comp: 'friendly', kickoff: d(RECENT_DAYS + 5), final: [1, 0], check: 'agree', home: { key: 'X' }, away: { key: 'Y' } }] };
      const o = overviewSharedFrom({ cups, ucl, intl, now });
      const ms = o.cups.cups[0].seasons[0].rounds[0].matches;
      const lm = o.ucl.seasons[0].leagueMatches;
      const n = overviewSharedCounts(o);
      const lg = overviewFrom({ meta: {}, teams: [], news: [], live: null, fixtures: [
        { id: 1, played: true, fh: 2, fa: 1 }, { id: 2, played: true, fh: 0, fa: 0, scoreProvisional: true },
        { id: 3, played: false, fh: null, fa: null }, { id: 4, played: false, provisional: { fh: 1, fa: 1, source: 'SportMonks' } }] });
      const [f1, f2, f3, f4] = lg.fixtures;
      return ms.map(m => m.id).join() === 'a,b,e'
        && ms[1].final.join() === '1,1' && ms[1].pens.join() === '5,3' && ms[1].aet === true && !('ft90' in ms[1])
        && !('final' in ms[0]) && ms[2].liveScore.join() === '1,0'
        && lm.length === 2 && lm[0].final.join() === '3,2' && !('final' in lm[1])
        && o.intl.recent.length === 1 && o.intl.recent[0].check === 'notYet' && !/"results"/.test(JSON.stringify(o))
        && n.cupPending === 2 && n.cupDone === 1 && n.uclPending === 1 && n.uclDone === 1 && n.intlRecent === 1
        && f1.fh === 2 && f1.fa === 1 && !('scoreProvisional' in f1) && f2.scoreProvisional === true
        && !('fh' in f3) && !('provisional' in f3) && f4.provisional.fh === 1 && !('fh' in f4);
    })()],
    ['總覽摘要的比分跟來源逐場相同(聯賽的 fh / fa、盃賽與歐冠的 final / pens、國家隊的 final)', (() => {
      const D = join(ROOT, 'web', 'data');
      const bad = [];
      const dirs = [{ key: 'pl', dir: D }, ...readdirSync(join(D, 'leagues'), { withFileTypes: true })
        .filter(e => e.isDirectory()).map(e => ({ key: e.name, dir: join(D, 'leagues', e.name) }))];
      for (const { key, dir } of dirs) {
        const p = join(dir, 'overview.json');
        if (!existsSync(p)) continue;   // 「沒有 overview.json」由上面那一條報
        const src = new Map(JSON.parse(readFileSync(join(dir, 'fixtures.json'), 'utf8')).map(f => [f.id, f]));
        const ov = JSON.parse(readFileSync(p, 'utf8')).fixtures ?? [];
        const withScore = ov.filter(f => f.fh != null).length;
        const srcScore = [...src.values()].filter(f => f.played && f.fh != null).length;
        if (withScore !== srcScore) bad.push(`${key}:摘要有比分 ${withScore} 場 ≠ 來源已完賽 ${srcScore}`);
        for (const f of ov) {
          const s = src.get(f.id);
          if (f.fh != null && (s?.fh !== f.fh || s?.fa !== f.fa)) bad.push(`${key} ${f.id}:${f.fh}-${f.fa} ≠ 來源 ${s?.fh}-${s?.fa}`);
          if (!!f.scoreProvisional !== !!(s?.played && s?.scoreProvisional)) bad.push(`${key} ${f.id}:暫定旗標跟來源不同`);
        }
      }
      const sp = join(D, 'overview-shared.json');
      if (existsSync(sp)) {
        const o = JSON.parse(readFileSync(sp, 'utf8'));
        const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
        const cupSrc = new Map(JSON.parse(readFileSync(join(D, 'cups.json'), 'utf8')).cups.flatMap(c => c.seasons.flatMap(s =>
          (s.rounds ?? []).flatMap(r => (r.matches ?? []).map(m => [`${c.key}|${m.id}`, m])))));
        for (const c of o.cups?.cups ?? []) for (const s of c.seasons) for (const r of s.rounds ?? []) for (const m of r.matches ?? []) {
          if (!m.final) continue;
          const x = cupSrc.get(`${c.key}|${m.id}`);
          if (!x || !same(x.final, m.final) || !same(Array.isArray(x.pens) ? x.pens : null, m.pens)) bad.push(`盃賽 ${m.id}:比分跟來源不同`);
        }
        const uclSrc = new Map(JSON.parse(readFileSync(join(D, 'ucl.json'), 'utf8')).seasons.filter(s => s.current)
          .flatMap(s => [...(s.leagueMatches ?? []), ...(s.rounds ?? []).flatMap(r => (r.ties ?? []).flatMap(t => t.legs ?? []))])
          .map(m => [m.id, m]));
        for (const s of o.ucl?.seasons ?? []) for (const m of [...(s.leagueMatches ?? []), ...(s.rounds ?? []).flatMap(r => (r.ties ?? []).flatMap(t => t.legs ?? []))]) {
          if (!m.final) continue;
          const x = uclSrc.get(m.id);
          if (!x || !same(x.final, m.final) || !same(Array.isArray(x.pens) ? x.pens : null, m.pens)) bad.push(`歐冠 ${m.id}:比分跟來源不同`);
        }
        if (existsSync(join(D, 'intl.json'))) {
          const res = JSON.parse(readFileSync(join(D, 'intl.json'), 'utf8')).results ?? [];
          for (const r of o.intl?.recent ?? []) {
            const x = res.find(y => y.kickoff === r.kickoff && y.home?.key === r.home?.key && y.away?.key === r.away?.key);
            if (!x || !same(x.final, r.final) || x.check !== r.check) bad.push(`國家隊 ${r.kickoff}:比分或核對狀態跟來源不同`);
          }
        }
      }
      if (bad.length) console.log(`    ${bad.slice(0, 6).join(' / ')}`);
      return bad.length === 0;
    })()],
    /* 使用者 2026-11-07:「第幾輪不用顯示 已縮減空間 倒數不用秒」。倒數不帶秒時寫成「幾天 幾時 幾分」——
       寫成 21:59 會看起來像一個時刻。帶秒的那一種(其他頁)一個字元都不變。 */
    ['總覽即將到來:沒有「輪次」欄、倒數不帶秒(「2 天 21 時 59 分」),其他頁的倒數照舊帶秒', await (async () => {
      const { countdownText } = await import('../web/assets/js/core.js');
      const ov = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-overview.js'), 'utf8');
      const now = Date.parse('2026-11-07T00:00:00Z');
      const at = ms => new Date(now + ms).toISOString();
      const H = 3600000, M = 60000;
      return countdownText(at(2 * 24 * H + 21 * H + 59 * M + 30000), now, { seconds: false }).text === '2 天 21 時 59 分'
        && countdownText(at(3 * H + 5 * M), now, { seconds: false }).text === '3 時 5 分'
        && countdownText(at(42 * M + 10000), now, { seconds: false }).text === '42 分'
        && countdownText(at(20000), now, { seconds: false }).text === '不到 1 分'
        && countdownText(at(2 * 24 * H + 21 * H + 59 * M + 30000), now).text === '2 天 21:59:30'
        && /C\.countdown\(u\.kick, \{ seconds: false \}\)/.test(ov) && !/label: '輪次'/.test(ov);
    })()],
    /* 手機介面(2026-11-07,使用者:「手機介面優化」)。390px 寬實測:總覽即將到來看不到「對戰」、聯賽賽程只看得到主隊、
       積分榜看不到「積分」、模擬表每一列被關注星號撐成兩行。守:
       ① C.table 的 card 選項會畫卡片、CSS 在 640px 以下藏表顯示卡片;賽程表與總覽即將到來都給了卡片;
       ② 積分榜類的表「球隊 / 賽 / 淨 / 積分」不收,其餘欄有收欄序;
       ③ 表格裡的隊名格是 inline-flex(前面掛星號時不換行)。 */
    ['手機:賽程表與總覽即將到來有卡片模式、積分榜保住積分、表格裡星號不把隊名擠到下一行', (() => {
      const core = readFileSync(join(ROOT, 'web', 'assets', 'js', 'core.js'), 'utf8');
      const css = readFileSync(join(ROOT, 'web', 'assets', 'css', 'app.css'), 'utf8');
      const js = f => readFileSync(join(ROOT, 'web', 'assets', 'js', f), 'utf8');
      const tableSrc = core.slice(core.indexOf('export function table('), core.indexOf('export function table(') + 12000);
      const cardOk = /pageSize = null, card = null \}/.test(tableSrc) && /class="table-cards"/.test(tableSrc) && /has-cards/.test(tableSrc)
        && /@media \(max-width: 640px\) \{\s*\.table-box\.has-cards \.table-wrap, \.table-box\.has-cards \.table-fold \{ display: none !important; \}\s*\.table-box\.has-cards \.table-cards \{ display: block; \}/.test(css)
        && /\.table-cards \{ display: none; \}/.test(css);
      const users = /\bcard: f =>/.test(js('fixture-list.js')) && /\bcard: u =>/.test(js('page-overview.js'));
      // 積分榜:這幾欄不能有 fold
      const standings = [['live-board.js', "document.getElementById('curTable')"], ['page-teams.js', 'function lastSeasonTable('], ['ucl-view.js', "{ key: 'p', label: '賽'"]];
      const keepOk = standings.every(([f, start]) => {
        const src = js(f); const i = src.indexOf(start); const blk = src.slice(i, src.indexOf('sortKey', i));
        const colOf = k => blk.match(new RegExp(`\\{ key: '${k}', label: '[^']*',([^\\n]*)`))?.[1] ?? null;
        return ['p', 'gd', 'pts'].every(k => colOf(k) != null && !/fold:/.test(colOf(k)))
          && ['w', 'gf', 'ga'].every(k => /fold: \d/.test(colOf(k) ?? ''));
      });
      const inline = /td \.team-cell \{ display: inline-flex; vertical-align: middle; \}/.test(css);
      return cardOk && users && keepOk && inline;
    })()],
    ['總覽「即將到來」分左右兩欄:右欄是最近賽果,跟左欄同一套勾選,PK 平手看 pens 判贏家', (() => {
      const ov = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-overview.js'), 'utf8');
      const css = readFileSync(join(ROOT, 'web', 'assets', 'css', 'app.css'), 'utf8');
      return /class="ov-split"/.test(ov) && /const buildRecent = \(\) =>/.test(ov)
        && /buildRecent\(\)\.filter\(r => shown\.has\(r\.compKey\)\)|recentAllRows\.filter\(r => shown\.has\(r\.compKey\)\)/.test(ov)
        // 盃賽與歐冠的比分只讀 final(分段欄位不是累計值)
        && /hs: m\.final\[0\], as: m\.final\[1\]/.test(ov) && !/m\.(ft90|et)\[/.test(ov)
        // 踢完的不留在左邊(即時快照說完場的、西甲掛著暫定終場比分的)
        && /if \(m\?\.finished \|\| f\.provisional\) continue;/.test(ov)
        && /r\.pens\[0\] > r\.pens\[1\]/.test(ov)
        && /\.ov-split \{[^}]*grid-template-columns: minmax\(0, 3fr\) minmax\(0, 2fr\)/.test(css);
    })()],
    ['總覽只載 overview-shared.json,不再整載 cups / ucl / ucl-teams / ucl-elo / intl;總覽的 HTML 預載它', (() => {
      const ov = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-overview.js'), 'utf8');
      const html = readFileSync(join(ROOT, 'web', 'overview.html'), 'utf8');
      const chain = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts.build;
      return /loadFrom\('pl', \['overview-shared'\]\)/.test(ov)
        && !/\['cups', 'ucl', 'ucl-teams'\]/.test(ov) && !/\['ucl-elo'\]/.test(ov) && !/loadFrom\('pl', \['intl'\]\)/.test(ov)
        && /href="data\/overview-shared\.json"/.test(html) && !/teams\.json/.test(html)
        && chain.indexOf('build-intl.mjs') < chain.indexOf('build-overview-shared.mjs')
        && chain.indexOf('build-overview-shared.mjs') < chain.indexOf('stamp-assets.mjs');
    })()],
    /* ── 探索頁的模擬遊玩點到才載(2026-09-26,B4)──
       game-view → game-live → game-sim(314 KB)只有「模擬遊玩」分頁用得到,原本三個分頁都揹著,而且 explore.html
       的 modulepreload 也一起預載。守:宿主是動態 import()(帶戳)、不再靜態 import;explore.html 不預載任何 game-*.js;
       stamp-assets 的 modulepreload 只收靜態 import;bundle 把 import() 換成攤平後的匯出、留著的會擋。 */
    ['探索頁的模擬遊玩是點到分頁才 import();explore.html 不預載引擎;單檔版把 import() 換成攤平後的匯出', (() => {
      const ex = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-explore.js'), 'utf8');
      const html = readFileSync(join(ROOT, 'web', 'explore.html'), 'utf8');
      const bundle = readFileSync(join(ROOT, 'scripts', 'bundle.mjs'), 'utf8');
      const stamp = readFileSync(join(ROOT, 'scripts', 'stamp-assets.mjs'), 'utf8');
      return /import\('\.\/game-view\.js\?v=[0-9a-f]{8}'\)/.test(ex) && !/from '\.\/game-view\.js/.test(ex)
        && !/modulepreload" href="assets\/js\/game-/.test(html)
        && bundle.includes('Promise.resolve({ ${names.join') && bundle.includes('沒換掉的動態 import')
        && stamp.includes("const staticImportsOf = f => shared.filter(s => srcs.get(f).includes(`from './${s}'`))");
    })()],
    /* ── 長表先畫前 100 列(2026-09-26,B5)──
       球員總表 617 列一次畫是 1,312 張圖、16,755 個節點。C.table 加 pageSize:排序仍照整份排、切前 N 列,
       下方一列「再顯示 / 全部顯示」;三個球員列表(FPL、Understat、累加)都掛 100。 */
    ['C.table 有 pageSize(先畫前 N 列 + 再顯示 / 全部顯示),三個球員列表都掛 100', (() => {
      const core = readFileSync(join(ROOT, 'web', 'assets', 'js', 'core.js'), 'utf8');
      const css = readFileSync(join(ROOT, 'web', 'assets', 'css', 'app.css'), 'utf8');
      const pp = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-players.js'), 'utf8');
      const sig = core.slice(core.indexOf('export function table('), core.indexOf('export function table(') + 260);
      return /pageSize = null/.test(sig) && /data-more/.test(core) && /data-all/.test(core) && /class="table-more/.test(core)
        && /\.table-box \.table-more/.test(css)
        && (pp.match(/pageSize: 100/g) ?? []).length >= 3;
    })()],
    /* ── 手機導覽列與觸控目標(2026-09-27,C1 + C2)──
       C1:往下捲收品牌列(nav() 掛一次 scroll 監聽、只在狀態變時碰 DOM;不用 rAF,背景分頁裡 rAF 是停的),
       導覽列的實際高度寫進 --topbar-h,分析頁那條 sticky 分頁列吃它(以前寫死 61px)。
       C2:手機上連結與按鈕形態的 pill、小按鈕、切換聯賽、勾選格、關注星、表格裡的球隊格拉到 36px。 */
    ['手機導覽列往下捲收品牌列、高度寫進 --topbar-h;觸控目標在 700px 以下拉到 36px', (() => {
      const core = readFileSync(join(ROOT, 'web', 'assets', 'js', 'core.js'), 'utf8');
      const css = readFileSync(join(ROOT, 'web', 'assets', 'css', 'app.css'), 'utf8');
      const mobile = css.slice(css.indexOf('@media (max-width: 700px)'));
      return /globalThis\.__topbarScroll/.test(core) && /classList\.toggle\('compact', want\)/.test(core)
        && /setProperty\('--topbar-h'/.test(core) && !/requestAnimationFrame\(\(\) => \{ ticking/.test(core)
        && /addEventListener\('scroll', onScroll, \{ passive: true \}\)/.test(core)
        && /\.topbar\.compact > \.inner \{ display: none; \}/.test(mobile)
        && /\.league-list a, a\.pill, button\.pill, \.btn\.tiny, \.comp-pick \{ min-height: 36px/.test(mobile)
        && /\.followstar \{ min-width: 36px; min-height: 36px/.test(mobile)
        && /\.analysis-switch \{[\s\S]{0,200}top: var\(--topbar-h, 61px\)/.test(css);
    })()],
    /* ── matchstats.json 不進 Pages 上傳物(2026-09-27,D2)──
       六份約 98 MB、沒有任何頁面會 fetch(單場用 match-reports、球隊頁用 team-stats.json)。
       守:部署工作流在「回寫」與「自我檢查」之後、「上傳網站」之前把它從 web/data 拿掉;前端仍然沒有人 fetch 它。 */
    ['部署工作流在上傳 Pages 之前拿掉 matchstats.json(回寫與測試之後),而且前端沒有人 fetch 它', (() => {
      const y = readFileSync(join(ROOT, '..', '.github', 'workflows', 'epl-live.yml'), 'utf8');
      const del = y.indexOf('find web/data -name matchstats.json -print -delete');
      const up = y.indexOf('actions/upload-pages-artifact');
      const back = y.indexOf('回寫即時資料');
      const test = y.indexOf('run: npm test -- --skip-backtests --skip-game');
      const noComments = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      const js = readdirSync(join(ROOT, 'web', 'assets', 'js')).filter(f => f.endsWith('.js'))
        .map(f => noComments(readFileSync(join(ROOT, 'web', 'assets', 'js', f), 'utf8')));
      const fetches = js.filter(s => /['"`]matchstats['"`]|matchstats\.json/.test(s)).length;
      return del > 0 && up > del && back > 0 && back < del && test > 0 && test < del && fetches === 0;
    })()],
    /* ── 單場頁的摘要(2026-09-27)──
       官方逐場本體一場一檔(official/{HOME}-{AWAY}.json),official.json 只剩索引;單場頁不載 live、名冊改讀 overview 的 teams。
       守:索引每一項都有 body 且本體檔在、本體併回來跟索引筆數一樣、索引裡沒有先發與時間軸(那是本體的東西);
       overview 的 teams 帶 colors 與 elo;單場頁的主清單沒有 'live' / 'teams'、有 'overview',而且走 official/ 那條路。 */
    ['官方逐場本體一場一檔、official.json 只剩索引;單場頁讀 live-lite(沒有 advanced)與 overview 的名冊,不載整份 live / teams', (() => {
      const dirs = [{ key: 'pl', dir: join(ROOT, 'web', 'data') },
        ...readdirSync(join(ROOT, 'web', 'data', 'leagues'), { withFileTypes: true })
          .filter(e => e.isDirectory()).map(e => ({ key: e.name, dir: join(ROOT, 'web', 'data', 'leagues', e.name) }))];
      const bad = [];
      for (const { key, dir } of dirs) {
        const p = join(dir, 'official.json');
        if (!existsSync(p)) continue;
        const raw = readFileSync(p, 'utf8');
        const idx = JSON.parse(raw);
        const n = Object.keys(idx.matches ?? {}).length;
        if (!n) continue;
        if (/"timeline"|"xi"|"rows"/.test(raw)) bad.push(`${key}:索引裡還有先發或時間軸`);
        const merged = readOfficialMatches(dir);
        if (merged.missingBodies.length) bad.push(`${key}:${merged.missingBodies.length} 場的本體檔不在`);
        const withBody = Object.values(merged.matches).filter(m => m?.home && m?.away).length;
        if (withBody !== n) bad.push(`${key}:本體併回來 ${withBody} 場 ≠ 索引 ${n} 場`);
        const ov = JSON.parse(readFileSync(join(dir, 'overview.json'), 'utf8'));
        if (!(ov.teams ?? []).every(t => 'colors' in t && 'elo' in t)) bad.push(`${key}:overview 的名冊沒有 colors / elo`);
      }
      // live-lite:每個聯賽都有、場次數跟 live.json 一樣、沒有 advanced(sides 要在,單場頁的實際先發靠它)
      for (const { key, dir } of dirs) {
        const lp = join(dir, 'live-lite.json');
        if (!existsSync(lp)) { bad.push(`${key}:沒有 live-lite.json`); continue; }
        const liteRaw = readFileSync(lp, 'utf8');
        const lite = JSON.parse(liteRaw), full = JSON.parse(readFileSync(join(dir, 'live.json'), 'utf8'));
        if ((lite.matches ?? []).length !== (full.matches ?? []).length) bad.push(`${key}:live-lite ${lite.matches?.length} 場 ≠ live ${full.matches?.length}`);
        if (/"advanced"/.test(liteRaw)) bad.push(`${key}:live-lite 還帶著 advanced`);
        if ((full.matches ?? []).some(m => m.sides) && !(lite.matches ?? []).some(m => m.sides)) bad.push(`${key}:live-lite 少了 sides`);
      }
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-analysis.js'), 'utf8');
      const mainLoad = /C\.load\(([^)]*)\)/.exec(src)?.[1] ?? '';
      if (/'live'|'teams'/.test(mainLoad) || !/'overview'/.test(mainLoad) || !/'live-lite'/.test(mainLoad)) bad.push('page-analysis.js 的主清單還有整份 live / teams,或沒有 overview / live-lite');
      if (!/const name = `official\/\$\{target\.home\}-\$\{target\.away\}`/.test(src)) bad.push('page-analysis.js 沒有走 official/ 逐場檔那條路');
      if (bad.length) console.log(`    ${bad.slice(0, 6).join(' / ')}`);
      return bad.length === 0;
    })()],
    /* ── 頁面資料預算(2026-09-27,E)──
       首頁與球員頁的資料集清單**從頁面原始碼解析**(C.load(...) 的字串引數),六個聯賽各自加總解壓後的大小。
       預算都是 1.5 MB:首頁 A1 / A4 之後六個聯賽 0.6–1.25 MB;球員頁 A6(列表只讀 players-list)之後 0.6–1.25 MB
       (英冠最大,它的 leaders 就 400 KB)。A6 之前球員頁是 1.7–1.8 MB,那時先設 2.0;只算主載入那一清單,點到才 loadFrom 的不算。 */
    /* ── 比分機率格拆出 fixtures.json(2026-09-30,A9)──
       fixtures.json 首頁、球隊頁、實時頁、我的預測都在載,grid 只有單場頁的熱圖讀 —— 每個聯賽一份 fixture-grids.json(場次 id → { prediction?, postFit? })。
       fixtures.json 不准再帶 grid;掛回去之後「有最可能比分就有 grid」要成立(拆之前的產物就是這樣);前端只有 page-analysis.js 讀它,而且在主清單。 */
    ['每個聯賽都有 fixture-grids.json、fixtures.json 不帶 grid,掛回去一場不少;只有單場頁載它', (() => {
      const dirs = [{ key: 'pl', dir: join(ROOT, 'web', 'data') },
        ...readdirSync(join(ROOT, 'web', 'data', 'leagues'), { withFileTypes: true })
          .filter(e => e.isDirectory()).map(e => ({ key: e.name, dir: join(ROOT, 'web', 'data', 'leagues', e.name) }))];
      const bad = [];
      const is6x6 = g => Array.isArray(g) && g.length === 6 && g.every(r => Array.isArray(r) && r.length === 6 && r.every(Number.isFinite));
      for (const { key, dir } of dirs) {
        if (!existsSync(join(dir, 'fixtures.json'))) continue;
        const raw = readFileSync(join(dir, 'fixtures.json'), 'utf8');
        if (/"grid"/.test(raw)) bad.push(`${key}:fixtures.json 還帶著 grid`);
        const p = join(dir, 'fixture-grids.json');
        if (!existsSync(p)) { bad.push(`${key}:沒有 fixture-grids.json`); continue; }
        const grids = JSON.parse(readFileSync(p, 'utf8'));
        const fx = attachFixtureGrids(JSON.parse(raw), grids);
        const ids = new Set(fx.map(f => f.id));
        const orphan = Object.keys(grids).filter(id => !ids.has(id));
        if (orphan.length) bad.push(`${key}:fixture-grids 有 ${orphan.length} 個對不到場次的 id(${orphan[0]})`);
        const shape = Object.values(grids).flatMap(g => [g.prediction, g.postFit]).filter(Boolean).filter(g => !is6x6(g)).length;
        if (shape) bad.push(`${key}:${shape} 張 grid 不是 6×6 的數字`);
        const miss = fx.filter(f => (f.prediction?.topScores && !f.prediction.grid) || (f.postFit?.topScores && !f.postFit.grid)).length;
        if (miss) bad.push(`${key}:${miss} 場有最可能比分卻掛不回 grid`);
      }
      const JS = join(ROOT, 'web', 'assets', 'js');
      const users = readdirSync(JS).filter(f => f.endsWith('.js') && /'fixture-grids'/.test(readFileSync(join(JS, f), 'utf8')));
      if (users.join() !== 'page-analysis.js') bad.push(`讀 fixture-grids 的是 ${users.join('、') || '沒有人'}(只該是 page-analysis.js,從逐場包拿)`);
      const pa = readFileSync(join(JS, 'page-analysis.js'), 'utf8');
      const mainLoad = (pa.match(/C\.load\(([^)]*)\)/) ?? [])[1] ?? '';
      // 2027-01-02 起四份整季的檔改成逐場包:主清單不准再載,而且一定要真的去載包(不然文章、交手、曲線、熱圖一起靜靜消失)
      if (/'fixture-grids'|'analysis'|'h2h'|'prob-history'/.test(mainLoad)) bad.push('page-analysis.js 的主清單又載回整季的文章 / 交手 / 曲線 / 機率格');
      if (!/loadFrom\(C\.league\(\), \[`match-pack\/\$\{target\.id\}`\]\)/.test(pa)) bad.push('page-analysis.js 沒有載逐場包');
      for (const f of ['build.mjs', 'build-laliga.mjs', 'build-championship.mjs', 'lib/build-league.mjs']) {
        if (!/splitFixtureGrids\(fixtures\)/.test(readFileSync(join(ROOT, 'scripts', f), 'utf8'))) bad.push(`${f} 寫 fixtures 沒有走 splitFixtureGrids`);
      }
      return [bad.length === 0, bad.slice(0, 6).join(';')];
    })()],
    /* ── 單場頁的逐場包(2027-01-02)──
       每一場的包要等於整季四份裡屬於它的那一份;全部的包合起來,本季該有的文章 / 曲線 / 機率格一筆都不能少。
       目錄不進版控:本機沒 build 過就講一聲略過,CI 一定要有。 */
    ['單場逐場包:每一場都有、內容等於整季產物的那一場、合起來一筆不少;文章索引的鍵跟文章一致', (() => {
      const dirs = [['pl', join(ROOT, 'web', 'data')], ...readdirSync(join(ROOT, 'web', 'data', 'leagues')).map(k => [k, join(ROOT, 'web', 'data', 'leagues', k)])];
      const bad = [];
      for (const [lg, dir] of dirs) {
        if (!existsSync(join(dir, 'match-pack'))) {
          if (process.env.CI) bad.push(`${lg}:沒有 match-pack/`); else console.log(`    ⚠ ${lg}:本機還沒有 match-pack/(跑一次 npm run build),略過`);
          continue;
        }
        const src = readPackSources(dir);
        const seen = { pre: 0, post: 0, curve: 0, grid: 0 };
        for (const f of src.fixtures) {
          const p = join(dir, 'match-pack', `${f.id}.json`);
          if (!existsSync(p)) { bad.push(`${lg}:${f.id} 沒有包`); continue; }
          const got = JSON.parse(readFileSync(p, 'utf8'));
          if (JSON.stringify(got) !== JSON.stringify(matchPackOf(f, src))) bad.push(`${lg}:${f.id} 的包跟整季產物不同`);
          seen.pre += Object.keys(got.analysis.pre).length; seen.post += Object.keys(got.analysis.post).length;
          seen.curve += Object.keys(got['prob-history'].matches).length; seen.grid += Object.keys(got['fixture-grids']).length;
        }
        const n = o => Object.keys(o ?? {}).length;
        const want = { pre: n(src.analysis?.pre), post: n(src.analysis?.post), curve: n(src.probHistory?.matches), grid: n(src.grids) };
        for (const k of Object.keys(want)) if (seen[k] !== want[k]) bad.push(`${lg}:${k} 整季 ${want[k]} 筆、逐場包合起來 ${seen[k]} 筆`);
        const ix = JSON.parse(readFileSync(join(dir, 'analysis-index.json'), 'utf8'));
        if (JSON.stringify(ix) !== JSON.stringify(analysisIndexOf(src.analysis))) bad.push(`${lg}:文章索引跟文章對不上`);
      }
      return [bad.length === 0, bad.slice(0, 6).join(';')];
    })()],
    ['總覽名冊帶上季名次與場均勝點,跟 teams.json 一致(單場頁的對比讀它)', (() => {
      const bad = [];
      for (const dir of [join(ROOT, 'web', 'data'), ...readdirSync(join(ROOT, 'web', 'data', 'leagues')).map(k => join(ROOT, 'web', 'data', 'leagues', k))]) {
        const r = f => JSON.parse(readFileSync(join(dir, f), 'utf8'));
        const ov = new Map(r('overview.json').teams.map(t => [t.code, t.lastSeason]));
        for (const t of r('teams.json')) if ((t.lastSeason?.pos ?? null) !== (ov.get(t.code)?.pos ?? null) || (t.lastSeason?.ppg ?? null) !== (ov.get(t.code)?.ppg ?? null)) bad.push(t.code);
      }
      return [bad.length === 0, bad.slice(0, 8).join('、')];
    })()],
    /* ── 逐場統計彙總拆出 teams.json(2026-09-28,A8)──
       teams.json 十幾頁在載,matchStats 只有球隊頁詳情讀 —— 每個聯賽一份 team-stats.json(隊碼 → 彙總,沒資料的隊不留鍵),
       teams.json 不准再帶 matchStats;前端只有 page-teams.js 讀 team-stats,而且走 loadFrom(詳情才載),不在主清單。 */
    ['每個聯賽都有 team-stats.json、teams.json 不帶 matchStats;只有球隊頁詳情 loadFrom 它', (() => {
      const dirs = [{ key: 'pl', dir: join(ROOT, 'web', 'data') },
        ...readdirSync(join(ROOT, 'web', 'data', 'leagues'), { withFileTypes: true })
          .filter(e => e.isDirectory()).map(e => ({ key: e.name, dir: join(ROOT, 'web', 'data', 'leagues', e.name) }))];
      const bad = [];
      for (const { key, dir } of dirs) {
        if (!existsSync(join(dir, 'teams.json'))) continue;
        const teamsRaw = readFileSync(join(dir, 'teams.json'), 'utf8');
        if (/"matchStats"/.test(teamsRaw)) bad.push(`${key}:teams.json 還帶著 matchStats`);
        const p = join(dir, 'team-stats.json');
        if (!existsSync(p)) { bad.push(`${key}:沒有 team-stats.json`); continue; }
        const st = JSON.parse(readFileSync(p, 'utf8'));
        const codes = new Set(JSON.parse(teamsRaw).map(t => t.code));
        for (const [c, v] of Object.entries(st)) {
          if (!codes.has(c)) bad.push(`${key}:team-stats 有 teams.json 沒有的隊 ${c}`);
          if (!(v?.games > 0)) bad.push(`${key}:team-stats 的 ${c} 是空的(沒資料不該留鍵)`);
        }
      }
      const JS = join(ROOT, 'web', 'assets', 'js');
      const users = readdirSync(JS).filter(f => f.endsWith('.js') && /'team-stats'/.test(readFileSync(join(JS, f), 'utf8')));
      if (users.join() !== 'page-teams.js') bad.push(`讀 team-stats 的是 ${users.join('、') || '沒有人'}(只該是 page-teams.js)`);
      const pt = readFileSync(join(JS, 'page-teams.js'), 'utf8');
      const mainLoad = (pt.match(/C\.load\(([^)]*)\)/) ?? [])[1] ?? '';
      if (/'team-stats'/.test(mainLoad) || !/loadFrom\(C\.league\(\), \['team-stats'\]\)/.test(pt)) bad.push('page-teams.js 要在詳情那條路 loadFrom team-stats,不是放進主清單');
      const builds = ['build.mjs', 'build-laliga.mjs', 'build-championship.mjs', 'lib/build-league.mjs'].map(f => readFileSync(join(ROOT, 'scripts', f), 'utf8')).join('\n');
      if (/\bt\.matchStats\s*=/.test(builds)) bad.push('有 build 還把 matchStats 掛回 teams');
      return [bad.length === 0, bad.slice(0, 6).join(';')];
    })()],
    /* ── 球員頁列表只讀 players-list(2026-09-27,A6)──
       每個聯賽一份、筆數跟 players.json 相同、沒帶雷達 / 追蹤 / 租借那些重欄位、比整份小得多;
       page-players.js 的主載入清單是 players-list,整份 players 只在 loadFrom(詳情與對比)那條路。 */
    ['每個聯賽都有 players-list.json:筆數跟 players.json 相同、沒帶重欄位、不到整份的六成;球員頁列表只讀它', (() => {
      const dirs = [{ key: 'pl', dir: join(ROOT, 'web', 'data') },
        ...readdirSync(join(ROOT, 'web', 'data', 'leagues'), { withFileTypes: true })
          .filter(e => e.isDirectory()).map(e => ({ key: e.name, dir: join(ROOT, 'web', 'data', 'leagues', e.name) }))];
      const bad = [];
      const HEAVY = /"radar"|"radarCurrent"|"tracking"|"loans"|"setPieces"|"dataSources"|"contractStart"/;
      for (const { key, dir } of dirs) {
        const p = join(dir, 'players-list.json');
        if (!existsSync(p)) { bad.push(`${key}:沒有 players-list.json`); continue; }
        const raw = readFileSync(p, 'utf8');
        const list = JSON.parse(raw);
        const fullRaw = readFileSync(join(dir, 'players.json'), 'utf8');
        const full = JSON.parse(fullRaw);
        const rows = Array.isArray(full) ? full : (full.players ?? []);
        if (!Array.isArray(list) || list.length !== rows.length) bad.push(`${key}:列表 ${list?.length} 筆 ≠ players ${rows.length}`);
        if (HEAVY.test(raw)) bad.push(`${key}:列表帶了整份才有的欄位`);
        /* 逐場累加那一層(英冠)沒有逐人頁,整份 players.json 本來就只有列表要的欄位 —— 列表跟整份一樣大是對的,
           不比大小;有整季來源的聯賽(FPL / Understat)列表要明顯小於整份 */
        const source = JSON.parse(readFileSync(join(dir, 'leaders.json'), 'utf8')).source;
        if (rows.length && source !== 'match-aggregate' && raw.length > fullRaw.length * 0.6) bad.push(`${key}:列表 ${Math.round(raw.length / 1024)} KB 不像摘要(整份 ${Math.round(fullRaw.length / 1024)} KB)`);
      }
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-players.js'), 'utf8');
      const mainLoad = /C\.load\(([^)]*)\)/.exec(src)?.[1] ?? '';
      if (!/'players-list'/.test(mainLoad) || /'players'/.test(mainLoad)) bad.push('page-players.js 的主載入清單不是 players-list');
      if (!/loadFrom\(C\.league\(\), \['players'\]\)/.test(src)) bad.push('page-players.js 沒有「點到才讀整份 players」那條路');
      /* 第二段:球隊頁、單場頁、實時頁、球員搜尋也都讀 players-list —— 整份 players 全站只剩球員頁的那一條 loadFrom。
         掃每一支 JS 的 C.load(...) / loadFrom(..., [...]) 清單,名字剛好是 'players' 的只准出現在 page-players.js。 */
      const jsDir2 = join(ROOT, 'web', 'assets', 'js');
      for (const f of readdirSync(jsDir2).filter(x => x.endsWith('.js') && x !== 'page-players.js')) {
        const s = readFileSync(join(jsDir2, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
        for (const m of s.matchAll(/(?:C\.load|loadFrom)\(([^)]*)\)/g)) {
          if (/'players'/.test(m[1])) bad.push(`${f} 還在整載 players.json`);
        }
      }
      if (bad.length) console.log(`    ${bad.slice(0, 6).join(' / ')}`);
      return bad.length === 0;
    })()],
    ['頁面資料預算:首頁 ≤ 1.5 MB、球員頁 ≤ 1.5 MB(六個聯賽,資料集清單從 C.load 解析)', (() => {
      const listOf = f => {
        const src = readFileSync(join(ROOT, 'web', 'assets', 'js', f), 'utf8');
        const names = new Set();
        for (const m of src.matchAll(/C\.load\(([^)]*)\)/g)) for (const s of m[1].matchAll(/'([\w-]+)'/g)) names.add(s[1]);
        return [...names];
      };
      // 單場頁 2026-09-27 起也算(不載 live、名冊改摘要、官方本體逐場檔之後量到英超約 1.5 MB;fixtures 429 KB 仍是整份)
      const budgets = [['page-index.js', 1.5], ['page-players.js', 1.5], ['page-analysis.js', 1.6]];   // 2.0 → 1.6:四份整季的檔改成逐場包之後
      const dirs = [['pl', join(ROOT, 'web', 'data')],
        ...readdirSync(join(ROOT, 'web', 'data', 'leagues'), { withFileTypes: true }).filter(e => e.isDirectory())
          .map(e => [e.name, join(ROOT, 'web', 'data', 'leagues', e.name)])];
      const bad = [];
      const worst = {};
      for (const [page, mb] of budgets) {
        const list = listOf(page);
        if (list.length < 3) { bad.push(`${page}:解析不到 C.load 清單`); continue; }
        for (const [lg, dir] of dirs) {
          const kb = list.reduce((n, name) => n + (existsSync(join(dir, `${name}.json`)) ? statSync(join(dir, `${name}.json`)).size : 0), 0) / 1024;
          worst[page] = Math.max(worst[page] ?? 0, kb);
          if (kb > mb * 1024) bad.push(`${page} ${lg}:${Math.round(kb)} KB > ${mb} MB`);
        }
      }
      console.log(`    首頁最大 ${Math.round(worst['page-index.js'] ?? 0)} KB、球員頁最大 ${Math.round(worst['page-players.js'] ?? 0)} KB`);
      if (bad.length) console.log(`    ${bad.join(' / ')}`);
      return bad.length === 0;
    })()],
    /* ── 預載(2026-09-26,B1)──
       每一頁的 <head> 由 stamp-assets 注入:這一頁模組圖裡每一支的 modulepreload(含現行的戳)、
       以及依 league 預載 meta / clubs / teams 的那段 script。守的是「每一頁都有、而且戳跟 import 一字不差」——
       戳對不上的話瀏覽器會抓兩份(預載的用不到),比沒有預載更糟。 */
    ['每一頁都注入了 modulepreload(遞移引用、戳跟 import 一致)與資料預載 script', (() => {
      const W2 = join(ROOT, 'web');
      const JS2 = join(W2, 'assets', 'js');
      const bad = [];
      let pages = 0;
      for (const f of readdirSync(W2).filter(x => x.endsWith('.html'))) {
        const html = readFileSync(join(W2, f), 'utf8');
        const page = /src="assets\/js\/(page-[\w-]+\.js)\?v=[0-9a-f]{8}"/.exec(html)?.[1];
        if (!page) { bad.push(`${f}:找不到頁面模組`); continue; }
        pages++;
        const s = html.indexOf(PRELOAD_START), e = html.indexOf(PRELOAD_END);
        if (s < 0 || e < s) { bad.push(`${f}:沒有預載區塊`); continue; }
        const block = html.slice(s, e);
        // 總覽那一頁預載的是六份 overview.json 與跨聯賽摘要(靜態 link),其他頁是依 league 的那段 script
        const leagues2 = readdirSync(join(W2, 'data', 'leagues'), { withFileTypes: true }).filter(x => x.isDirectory()).map(x => x.name).sort();
        const pageSrc = readFileSync(join(JS2, page), 'utf8');
        if (!block.includes(preloadScriptFor(page, leagues2, pageSrc))) bad.push(`${f}:資料預載那一段不是現行版本`);
        if (page === 'page-overview.js' && (block.includes(PRELOAD_SCRIPT) || /teams\.json/.test(block))) bad.push(`${f}:總覽不該預載目前聯賽的 teams.json`);
        // 依 league 的那段只預載這一頁真的載的:單場頁不讀 teams.json,預載清單裡就不該有它
        if (page === 'page-analysis.js' && /"teams"/.test(block)) bad.push(`${f}:單場頁不讀 teams.json,卻預載了它`);
        const links = new Set([...block.matchAll(/<link rel="modulepreload" href="assets\/js\/([^"]+)">/g)].map(m => m[1]));
        // 遞移引用:從頁面模組出發,把每一層 import 的 './x.js?v=…' 都收進來,每一支都要有一模一樣的 modulepreload
        const seen = new Set();
        const stack = [page];
        while (stack.length) {
          const cur = stack.pop();
          const src = readFileSync(join(JS2, cur), 'utf8');
          for (const m of src.matchAll(/from '\.\/([\w-]+\.js\?v=[0-9a-f]{8})'/g)) {
            const ref = m[1];
            if (seen.has(ref)) continue;
            seen.add(ref);
            if (!links.has(ref)) bad.push(`${f}:${cur} import 了 ${ref},但沒有對應的 modulepreload`);
            stack.push(ref.split('?')[0]);
          }
        }
        for (const l of links) if (!seen.has(l)) bad.push(`${f}:多預載了沒人 import 的 ${l}`);
        if (!seen.has(`core.js?v=${JSON.parse(readFileSync(join(W2, 'data', 'meta.json'), 'utf8')).assets?.core}`)) bad.push(`${f}:core.js 的戳跟 meta.assets.core 不一致`);
      }
      if (bad.length) console.log(`    ${bad.slice(0, 6).join(' / ')}`);
      console.log(`    預載:${pages} 頁`);
      return pages > 0 && bad.length === 0;
    })()],
    /* ── 字型改獨立檔(2026-09-26,B2)──
       fonts.css 不再內嵌 base64、不再由 app.css @import(要等 app.css 到了才被發現);
       每一頁 <link> 它、並 preload 兩個 .woff2。單檔版仍自足:bundle 把 .woff2 讀回來內嵌。 */
    ['字型是獨立的 .woff2:fonts.css 只指路徑、app.css 不 @import、每一頁 link + preload', (() => {
      const W2 = join(ROOT, 'web');
      const bad = [];
      const fonts = readFileSync(join(W2, 'assets', 'css', 'fonts.css'), 'utf8');
      if (/base64,/.test(fonts)) bad.push('fonts.css 還有 base64');
      const files = [...fonts.matchAll(/url\('\.\.\/fonts\/([^']+)'\)/g)].map(m => m[1]);
      if (!files.length) bad.push('fonts.css 沒有指到任何字型檔');
      for (const x of files) if (!existsSync(join(W2, 'assets', 'fonts', x))) bad.push(`字型檔不在:${x}`);
      // 只認真正的 @import 規則(行首),app.css 的註解裡本來就有這個字
      if (/^\s*@import\b/m.test(readFileSync(join(W2, 'assets', 'css', 'app.css'), 'utf8'))) bad.push('app.css 還有 @import');
      for (const f of readdirSync(W2).filter(x => x.endsWith('.html'))) {
        const html = readFileSync(join(W2, f), 'utf8');
        if (!/<link rel="stylesheet" href="assets\/css\/fonts\.css\?v=[0-9a-f]{8}">/.test(html)) bad.push(`${f}:沒有 link fonts.css(或沒戳)`);
        for (const x of files) if (!html.includes(`<link rel="preload" href="assets/fonts/${x}" as="font" type="font/woff2" crossorigin>`)) bad.push(`${f}:沒有 preload ${x}`);
      }
      if (bad.length) console.log(`    ${bad.slice(0, 6).join(' / ')}`);
      console.log(`    字型:${files.length} 個檔、fonts.css ${fonts.length} 位元組`);
      return bad.length === 0;
    })()],
    /* ── 圖片外置(2026-09-26,A2 + A3)──
       產物裡不准再有 data URI 的圖:一張圖存成 assets/img/h/<內容雜湊>.<ext>,產物只留路徑
       (players.json 3.3 MB 有 2 MB 是 572 張 base64 頭貼,gzip 壓不動;理由在 lib/image-files.mjs)。
       守兩件事:沒有內嵌圖、每個路徑都指得到檔。沒被引用的孤兒只回報不擋 ——
       只跑某一個聯賽的 build 時舊檔會留到下一次完整 build(prune-images 排在 npm run build 最後)。 */
    ['產物裡的圖都是 assets/img/h/ 的檔:沒有內嵌 data URI、每個路徑都指得到檔', (() => {
      const W2 = join(ROOT, 'web');
      const walk = d => readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
      const files = walk(join(W2, 'data')).filter(f => f.endsWith('.json') && !/match-reports|ucl-details|cup-details/.test(f));
      const bad = [];
      let refs = 0;
      const seen = new Set();
      for (const f of files) {
        const s = readFileSync(f, 'utf8');
        const rel = f.slice(W2.length + 1);
        const embedded = (s.match(/"data:image\//g) ?? []).length;
        if (embedded) bad.push(`${rel}:還有 ${embedded} 張內嵌圖`);
        for (const m of s.matchAll(/assets\/img\/h\/[0-9a-f]{16}\.[a-z]+/g)) {
          refs++;
          if (seen.has(m[0])) continue;
          seen.add(m[0]);
          if (!existsSync(join(W2, m[0]))) bad.push(`${rel}:${m[0]} 沒有檔`);
        }
      }
      const onDisk = existsSync(join(W2, IMG_DIR)) ? readdirSync(join(W2, IMG_DIR)).length : 0;
      if (bad.length) console.log(`    ${bad.slice(0, 6).join(' / ')}`);
      console.log(`    圖檔:${seen.size} 個被引用(${refs} 處)、磁碟上 ${onDisk} 個${onDisk > seen.size ? `(${onDisk - seen.size} 個沒人引用,npm run build 會清)` : ''}`);
      return bad.length === 0;
    })()],
    /* ── 本季賽後報告也是逐場檔(2026-09-26,A1)──
       reports.json 只剩索引(index:「季|主|客」→ 場次 id)。這一條守四件事:索引指到的檔案都在、
       每個 id 都對得回本季賽程(鍵也要對,不然是把某一場掛到另一場的網址上)、逐場檔自足、
       而且**索引本身不准變胖** —— 誰把報告本體塞回去,首頁又會揹 3 MB(量過:3.2 MB 只為了一個布林值)。 */
    ['本季逐場檔:索引與檔案對得起來、id 對得回賽程、reports.json 不超過 64 KB(掃每一個聯賽)', (() => {
      const dirs = [{ key: 'pl', dir: join(ROOT, 'web', 'data') },
        ...readdirSync(join(ROOT, 'web', 'data', 'leagues'), { withFileTypes: true })
          .filter(e => e.isDirectory()).map(e => ({ key: e.name, dir: join(ROOT, 'web', 'data', 'leagues', e.name) }))];
      const bad = [];
      let seen = 0, files = 0;
      for (const { key, dir } of dirs) {
        const rp = join(dir, 'reports.json');
        if (!existsSync(rp)) continue;
        const raw = readFileSync(rp, 'utf8');
        const idx = JSON.parse(raw);
        if (!idx.index || typeof idx.index !== 'object') { bad.push(`${key}:沒有 index`); continue; }
        if (raw.length > 64 * 1024) bad.push(`${key}:reports.json ${Math.round(raw.length / 1024)} KB,索引不該這麼大`);
        if (/"advanced"|"sides"/.test(raw)) bad.push(`${key}:索引裡有報告本體`);
        const entries = Object.entries(idx.index);
        if (idx.count !== entries.length) bad.push(`${key}:count ${idx.count} ≠ 索引 ${entries.length}`);
        if (!entries.length) continue;
        seen++;
        const fixtures = JSON.parse(readFileSync(join(dir, 'fixtures.json'), 'utf8'));
        const byId = new Map(fixtures.map(f => [f.id, f]));
        const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'));
        let read = 0;
        for (const [k, id] of entries) {
          const f = byId.get(id);
          if (!f) { bad.push(`${key}/${id}:賽程裡沒有這個 id`); continue; }
          if (`${f.season}|${f.home}|${f.away}` !== k) { bad.push(`${key}/${id}:鍵 ${k} 對不上賽程`); continue; }
          const fp = join(dir, 'match-reports', f.season, `${id}.json`);
          if (!existsSync(fp)) { bad.push(`${key}/${id}:沒有檔案`); continue; }
          files++;
          if (++read > 12) continue;   // 每個聯賽抽 12 場讀內容就夠,不必把幾百個檔全解析
          const r = JSON.parse(readFileSync(fp, 'utf8'));
          const lack = ['id', 'season', 'home', 'away', 'hs', 'as', 'sides'].filter(x => r[x] === undefined);
          if (lack.length) bad.push(`${key}/${id}:缺 ${lack.join('、')}`);
          if (meta.builtAt && JSON.stringify(r).includes(meta.builtAt)) bad.push(`${key}/${id}:帶了建置時間戳`);
          if (r.home !== f.home || r.away !== f.away) bad.push(`${key}/${id}:掛錯場次`);
          if (f.played && r.finished && (r.hs !== f.fh || r.as !== f.fa)) bad.push(`${key}/${id}:比分 ${r.hs}-${r.as} 對不上賽果 ${f.fh}-${f.fa}`);
        }
      }
      if (bad.length) console.log(`    ${bad.slice(0, 6).join(' / ')}`);
      console.log(`    本季逐場檔:${seen} 個聯賽有報告、${files} 個檔`);
      return bad.length === 0;
    })()],
    /* ── 往季賽後報告(2026-09-16)──
       上一季的報告不在本季的索引裡(那一份是首頁與單場頁**整份載**的,
       塞進去會從 1.6 MB 變成二十幾 MB),而是 `match-reports/{季}/{id}.json` 逐場檔。
       所以前端有兩處要對:賽程表要肯給往季的列連結、單場頁要認得往季的 id。 */
    ['賽程表的「有完整分析」不再只認本季 —— 往季看 reports.archive', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'fixture-list.js'), 'utf8');
      const i = src.indexOf('const hasFullAnalysis');
      if (i < 0) return false;
      const body = src.slice(i, i + 500);
      /* 舊寫法是 `f.season === meta.currentSeason && (...)` —— 整個條件被本季擋住。
         新寫法要分兩支,而且往季那一支要查 archive。 */
      return /archive\?\.ids/.test(src) && /archived\.has\(f\.id\)/.test(body)
        && !/hasFullAnalysis = f => f\.season === meta\.currentSeason &&/.test(src);
    })()],
    ['單場頁認得往季的 id,而且用 loadFrom 載逐場檔(load 會在 404 時 throw)', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-analysis.js'), 'utf8');
      return /reports\.archive\?\.ids/.test(src)
        && /renderArchivedMatch/.test(src)
        && /C\.loadFrom\(C\.league\(\), \[name\]\)/.test(src)
        /* 單檔版沒有打包逐場檔 —— 那不是壞掉,要講得出是哪一種(跟盃賽單場頁同一句) */
        && /單檔版沒有打包/.test(src);
    })()],
    /* 往季只畫賽後。`renderBasicMatch` 的賽前那幾塊吃的是**今天**的 Elo / 近況 / 名單,
       擺在一場去年的比賽旁邊每一個都是錯的 —— 這條守「沒有偷偷共用那條路」。 */
    ['往季單場頁不畫賽前(不拿今天的 Elo 冒充當時的賽前分析)', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-analysis.js'), 'utf8');
      const i = src.indexOf('async function renderArchivedMatch');
      if (i < 0) return false;
      const body = src.slice(i, src.indexOf('function renderBasicMatch'));
      return body.length > 200 && !/renderBasicMatch\(/.test(body)
        && !/C\.versus\(/.test(body) && !/probCurveCard\(/.test(body)
        && /不拿現在的數字冒充當時的賽前分析/.test(body);
    })()],
    /* ── 盃賽併頁 + 球隊完整賽程含盃賽(2026-08-29,使用者要求)── */
    ['球隊深連結預設只看未賽(「完整賽程」要的是未來)', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'fixture-list.js'), 'utf8');
      const i = src.indexOf("C.qs('team')");
      return i > 0 && /selectIds\.state/.test(src.slice(i, i + 900))
        && /'未賽'/.test(src.slice(i, i + 900));
    })()],
    ['球隊深連結附掛盃賽場次,而且只在帶 team 時才載 1.8MB 的 cups', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'fixture-list.js'), 'utf8');
      return /appendCupFixtures\(want\)/.test(src)
        && /loadFrom\('pl', \['cups', 'ucl'\]\)/.test(src);
    })()],
    /* 抽籤後上游常給「日期 + 00:00Z」占位 —— 半夜整點 UTC 不會有球賽,
       照印會變成「台北 08:00 開球」這種假時間。 */
    ['占位的 00:00Z 開球時間標成「時間待定」,不印假時間', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'fixture-list.js'), 'utf8');
      return /T00:00:00Z/.test(src) && /時間待定/.test(src);
    })()],
    ['盃賽名冊沒有隊碼時用隊名備援(英冠球隊在盃賽資料裡沒有 code)', (() => {
      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'fixture-list.js'), 'utf8');
      return /side\.code === code/.test(src) && /names\.has/.test(src);
    })()],
    ['英冠也開放盃賽(英冠球隊本來就打足總盃與聯賽盃)',
      V.LEAGUES.en2.open.includes('cups')],

    ['缺口訊息不會把資料集的內部鍵給讀者看',
      ['live', 'players', 'leaders', 'news', 'form', 'tactics', 'knowledge', 'cups']
        .every(k => /[\u4e00-\u9fff]/.test(V.DATASET_ZH?.[k] ?? ''))],
  ];

  let fail = 0;
  for (const [name, pass] of cases) {
    console.log(`  ${pass ? '✔' : '✗'} ${name}`);
    if (!pass) fail++;
  }
  return fail;
}

/* 近況與交手紀錄的特徵。
   這些特徵目前**沒有進模型**(TUNED 全 0),所以第一條也是最重要的一條檢查是:
   套用調整之後 λ 必須一模一樣。哪天有人手滑改了係數卻沒重跑 tune:form,
   這裡就會擋下來 —— 模型頁上寫著「這些沒有進模型」,那就得是真的。

   第二重要的是不准偷看未來:把未來的比賽塞進索引,算出來的值不能改變。
   走查回測的可信度整個押在這件事上。 */
function checkForm(past, test) {
  const all = [...past, ...test];
  const index = buildFormIndex(all);
  const code = test[0].home;
  const cut = test[Math.floor(test.length / 2)].date;

  // 只用 cut 之前的比賽另外建一個索引;兩邊在 cut 這個時間點算出來的值必須相同
  const partial = buildFormIndex(all.filter(m => m.date < cut));
  const leakOk = ['formH'].every(() => Math.abs(formDelta(index, code, cut) - formDelta(partial, code, cut)) < 1e-12)
    && Math.abs(goalForm(index, code, cut).gf - goalForm(partial, code, cut).gf) < 1e-12;

  const pairA = test[0].home, pairB = test[0].away;
  const hLate = h2hDelta(index, pairA, pairB, '9999-12-31');
  const hEarly = h2hDelta(index, pairA, pairB, '1990-01-01');

  const rows = recentForm(index, code, '9999-12-31', 5);
  const sum = formSummary(rows);
  const seasonRec = teamRecord(test, code);
  const first10 = teamRecord([...test].reverse(), code, { limit: 10 });
  const lam = { lh: 1.73, la: 1.21 };
  const feats = {
    formH: 1.2, formA: -0.8, gfH: 0.9, gaH: -0.3, gfA: 0.4, gaA: 0.7, h2h: 2.5,
  };
  const zero = adjustLambdas(lam, feats, TUNED);
  const nonZero = adjustLambdas(lam, feats, { bForm: 0.1, bGoal: 0.1, bH2h: 0.05 });

  const cases = [
    ['目前的係數不會動到 λ(這些特徵沒有進模型)',
      zero.lh === lam.lh && zero.la === lam.la,
      `λ 變成 ${zero.lh.toFixed(4)} / ${zero.la.toFixed(4)}`],
    ['係數不是 0 時確實會調整', nonZero.lh !== lam.lh && nonZero.la !== lam.la, ''],
    ['不偷看未來:未來的比賽不影響當下的特徵值', leakOk, ''],
    ['沒交手過回 0,不亂猜', hEarly.gd === 0 && hEarly.n === 0, ''],
    ['有交手紀錄時 n 會大於 0', hLate.n > 0, `n=${hLate.n}`],
    ['近五戰最多五場、由新到舊', rows.length <= 5 && rows.every((r, i) => i === 0 || r.date <= rows[i - 1].date), ''],
    ['近五戰的勝負與比分一致',
      rows.every(r => r.res === (r.gf > r.ga ? 'W' : r.gf === r.ga ? 'D' : 'L')), ''],
    ['彙總的勝點跟逐場對得起來', sum.pts === sum.w * 3 + sum.d && sum.w + sum.d + sum.l === rows.length, ''],
    ['近五戰勝率跟勝場數對得起來', sum.winPct === Math.round((sum.w / rows.length) * 1000) / 10, `${sum.winPct}%`],
    ['逐季攻守的勝和負與場次對得起來', seasonRec.w + seasonRec.d + seasonRec.l === seasonRec.p, ''],
    ['前 10 場不受輸入順序影響且最多 10 場', first10.p <= 10 && first10.p === Math.min(10, seasonRec.p), `p=${first10.p}`],
    ['前 10 場攻守平均跟總數對得起來', first10.p === 0 || (first10.avgGF === round(first10.gf / first10.p, 2) && first10.avgGA === round(first10.ga / first10.p, 2)), ''],
  ];

  let fail = 0;
  for (const [name, pass, detail] of cases) {
    console.log(`  ${pass ? '✔' : '✗'} ${name}${pass || !detail ? '' : ` —— ${detail}`}`);
    if (!pass) fail++;
  }
  return fail;
}

/* 傷停與拿牌。這一段沒有回測(上游不給歷史快照),所以檢查的是「算術對不對」,
   不是「有沒有預測力」—— 後者要等 snapshot-availability.mjs 累積夠了才談得上。 */
function checkAvailability() {
  const p = (code, status, minutes, xGI, yellow = 0, red = 0) => ({
    code, name: code, pos: 'MID', status, statusZh: status, news: '', chanceNext: null,
    last: { minutes, xGI, startRate: 1 },
    current: { minutes: 0, xGI: 0, yellow, red, startRate: 1 },
  });
  // 四個人各 900 分鐘,其中一個傷停 → 缺了 25% 的上場時間
  const squad = [
    p('A', 'a', 900, 4), p('B', 'a', 900, 4), p('C', 'a', 900, 4), p('D', 'i', 900, 8),
  ];
  const a = teamAvailability(squad, { teamMatches: 10 });

  const cases = [
    ['用上季當基準(本季場次不足)', a.baseline === 'last', a.baseline],
    ['缺陣佔上場時間算得對', Math.abs(a.missing.minutes - 0.25) < 1e-9, String(a.missing.minutes)],
    ['缺陣佔期望進球參與算得對', Math.abs(a.missing.threat - 0.4) < 1e-9, String(a.missing.threat)],
    ['沒有參考資料的球員會被標出來',
      teamAvailability([...squad, p('E', 'a', 0, 0)], { teamMatches: 10 }).noBaseline === 1, ''],
    ['4 張黃牌 → 再一張停 1 場', cardWatch(4, 10)?.away === 1 && cardWatch(4, 10)?.ban === 1, ''],
    ['5 張黃牌之後改看下一個門檻', cardWatch(5, 10)?.next === 10, ''],
    ['過了第 19 場,5 張的門檻就不再適用', cardWatch(4, 20)?.next === 10, ''],
    ['整季門檻都過了就沒有停賽風險', cardWatch(16, 38) === null, ''],
    ['有疑慮的人不算進「確定缺陣」',
      teamAvailability([p('A', 'a', 900, 4), p('B', 'd', 900, 4)], { teamMatches: 10 }).missing.minutes === 0, ''],
  ];

  /* 已經轉隊的人不是傷兵。把他算進「這場缺了多少戰力」會誤導 ——
     他不在隊上了,位置也多半有新援補上。所以他要整個移出母體。 */
  const gone = { ...p('X', 'u', 900, 4), news: 'Has joined Como permanently' };
  const withGone = teamAvailability([p('A', 'a', 900, 4), p('B', 'i', 900, 4), gone], { teamMatches: 10 });
  cases.push(
    ['轉隊的人不算傷停', withGone.outCount === 1 && withGone.out[0].name === 'B', `outCount=${withGone.outCount}`],
    ['轉隊的人移出母體(剩兩人,傷停就是一半)',
      Math.abs(withGone.missing.minutes - 0.5) < 1e-9, String(withGone.missing.minutes)],
    ['換血幅度單獨算(三人裡走一個 = 三分之一)',
      withGone.departed.count === 1 && Math.abs(withGone.departed.minutes - 1 / 3) < 1e-9,
      String(withGone.departed.minutes)],
    ['status=u 但看不出是轉隊時仍算缺陣',
      teamAvailability([p('A', 'a', 900, 4), { ...p('Y', 'u', 900, 4), news: 'Not in squad' }],
        { teamMatches: 10 }).outCount === 1, ''],
  );

  let fail = 0;
  for (const [name, pass, detail] of cases) {
    console.log(`  ${pass ? '✔' : '✗'} ${name}${pass || !detail ? '' : ` —— ${detail}`}`);
    if (!pass) fail++;
  }
  return fail;
}

/* 每一種對戰組合都要通過資料視覺化的可量測檢查。
   門檻與數學都照 dataviz 技能的驗證器:OKLab ΔE、Machado-Oliveira-Fernandes(2009)
   色盲模擬、WCAG 對比。眼睛看不出「這兩個紅差多少」,所以用算的。 */
function checkColours(T) {
  const codes = T.list.map(t => t.code);
  const S = '#171021';
  let band = 0, chroma = 0, cvd = 0, normal = 0, con = 0, n = 0;
  let wN = 99, wC = 99, wCon = 99, wNpair = null;
  for (const h of codes) for (const a of codes) {
    if (h === a) continue;
    n++;
    const p = pickPair(T.byCode.get(h).colors, T.byCode.get(a).colors, { surface: S });
    for (const c of [p.home, p.away]) {
      const o = oklch(c);
      if (o.L < 0.48 || o.L > 0.67) band++;          // 驗證器的深色模式明度區間
      if (o.C < THRESHOLDS.chroma) chroma++;
      const k = contrast(c, S);
      if (k < THRESHOLDS.contrast) con++;
      wCon = Math.min(wCon, k);
    }
    const dn = deltaE(p.home, p.away);
    const dc = Math.min(deltaE(p.home, p.away, 'protan'), deltaE(p.home, p.away, 'deutan'));
    if (dn < THRESHOLDS.normal) normal++;
    if (dc < THRESHOLDS.cvd) cvd++;
    if (dn < wN) { wN = dn; wNpair = `${h} vs ${a}`; }
    wC = Math.min(wC, dc);
  }
  const cases = [
    [`${n} 組對戰的明度都在區間內`, band === 0],
    ['彩度都夠(不會讀成灰色)', chroma === 0],
    [`色盲仍分得出來(最差 ΔE ${wC.toFixed(1)} ≥ ${THRESHOLDS.cvd})`, cvd === 0],
    [`一般視覺分得出來(最差 ΔE ${wN.toFixed(1)} ≥ ${THRESHOLDS.normal},${wNpair})`, normal === 0],
    [`對比都夠(最差 ${wCon.toFixed(2)} ≥ ${THRESHOLDS.contrast})`, con === 0],
    // 同色系的球隊一定要被拉開,否則這整套就沒有意義
    ['紅隊對紅隊會自動換色', (() => {
      const p = pickPair(T.byCode.get('LIV').colors, T.byCode.get('NFO').colors, { surface: S });
      return deltaE(p.home, p.away) >= THRESHOLDS.normal;
    })()],
    ['主隊保留自己的主色', (() => {
      const p = pickPair(T.byCode.get('LIV').colors, T.byCode.get('NFO').colors, { surface: S });
      return oklch(p.home).h > 10 && oklch(p.home).h < 45;   // 仍是紅色系
    })()],
  ];
  let fail = 0;
  for (const [name, ok] of cases) { console.log(`  ${ok ? '✔' : '✗'} ${name}`); if (!ok) fail++; }
  return fail;
}

function checkOdds() {
  const cases = [];
  // 加總為 1
  const p = devig(2.0, 3.5, 4.0);
  cases.push(['去水錢後三者加總為 1', p && Math.abs(p.home + p.draw + p.away - 1) < 1e-9]);
  // 賠率越低 → 機率越高(單調)
  cases.push(['賠率越低機率越高', p && p.home > p.draw && p.draw > p.away]);
  // overround 為正(莊家一定有水錢)
  cases.push(['水錢(overround)為正', p && p.overround > 0 && p.overround < 0.3]);
  // 壞賠率回 null,不會污染
  cases.push(['壞賠率回 null 不亂算', devig(0, 0, 0) === null && devig(1, 2, 3) === null]);
  // CSV 解析 + 隊名對照
  const csv = 'Div,Date,HomeTeam,AwayTeam,FTHG,FTAG,PSCH,PSCD,PSCA\n'
    + 'E0,16/08/25,Man United,Arsenal,1,2,3.10,3.40,2.30\n'
    + 'E0,16/08/25,Nowhere,Chelsea,0,0,2.0,3.0,4.0';
  const r = parseOddsCsv(csv, {});
  cases.push(['CSV 解析 + 隊名對照', r.matches.length === 1 && r.matches[0].home === 'MUN'
    && r.matches[0].away === 'ARS' && r.unmatched.includes('Nowhere')]);
  // 收盤優先於開盤:同一列給兩種,要挑收盤(PSCH)
  const csv2 = 'Div,Date,HomeTeam,AwayTeam,PSH,PSD,PSA,PSCH,PSCD,PSCA\n'
    + 'E0,16/08/25,Arsenal,Chelsea,9,9,9,1.50,4.00,7.00';
  const r2 = parseOddsCsv(csv2, {});
  cases.push(['收盤賠率優先於開盤', r2.matches[0]?.source === 'Pinnacle 收盤' && r2.matches[0]?.decimals.home === 1.5]);

  let fail = 0;
  for (const [name, ok] of cases) { console.log(`  ${ok ? '✔' : '✗'} ${name}`); if (!ok) fail++; }
  return fail;
}

function checkOfficialNames() {
  let players;
  try { players = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'players.json'), 'utf8')); }
  catch { console.log('  ⚠ 還沒有 web/data/players.json,略過'); return 0; }

  // 官方寫法 → 期望對到我們球員庫的哪一位(用 FPL 的 web name 表示)。
  // 挑的都是「三種寫法都不一樣」的難例:同隊三個 Gabriel、含重音、複姓、暱稱式 web name。
  const want = [
    ['ARS', 'Gabriel Magalhães', 'Gabriel'],
    ['ARS', 'Gabriel Martinelli', 'Martinelli'],
    ['ARS', 'Gabriel Jesus', 'G.Jesus'],
    ['ARS', 'Martin Ødegaard', 'Ødegaard'],
    ['ARS', 'Myles Lewis-Skelly', 'Lewis-Skelly'],
    ['ARS', 'David Raya', 'Raya'],
    ['ARS', 'Gabriel', null],          // 同隊三個 Gabriel,分不出來就該回 null,不准亂配
    ['ARS', 'Nobody Here', null],
  ];
  const byCode = new Map(players.map(p => [p.code, p]));
  let fail = 0;
  for (const [team, official, expect] of want) {
    const r = attachCodes({
      asOf: null, season: null,
      matches: { [`${team}|XXX`]: {
        home: { formation: null, xi: [{ name: official, shirt: null, pos: 'M' }], subs: [] },
        away: { formation: null, xi: [], subs: [] } } },
    }, players);
    const got = r.matches[`${team}|XXX`].home.xi[0].code;
    const gotName = got ? byCode.get(got)?.name ?? got : null;
    const ok = gotName === expect;
    if (!ok) fail++;
    console.log(`  ${ok ? '✔' : '✗'} ${official} → ${gotName ?? '(對不上)'}${ok ? '' : `,應該是 ${expect ?? '(對不上)'}`}`);
  }
  return fail;
}


/* 英格蘭盃賽。這一節守的是四件**真的踩過或差點踩到**的事。

   一、隊名寬鬆比對在盃賽會對錯球隊。
   二、延長賽與 PK 的比分不能被壓成一個數字。
   三、未賽場次不能被算成「踢了但沒贏」。
   四、沒見過的比分類別不給語意,而且要報出來。 */
/* ── 資產版本戳 ────────────────────────────────
   「部署了卻沒看到更新」的根因:HTML 直接寫 assets/js/page-index.js,
   沒有任何版本資訊,瀏覽器繼續端舊的那一份。
   最難察覺的是 **meta.json 是新的、JS 是舊的** ——
   頁尾顯示最新建置時間、版面卻是上一版,看起來像改動沒生效。
   這一節守著:戳有打上、每一頁都有、而且**對得回檔案內容**
   (對不回就是有人改了檔案卻忘記重跑 stamp)。 */
function checkAssetStamps() {
  let fail = 0;
  const ok = (cond, msg, extra = '') => { if (cond) console.log(`  ✓ ${msg}`); else { console.log(`  ✗ ${msg}${extra ? ` (${extra})` : ''}`); fail++; } };
  const W = join(ROOT, 'web');
  const stripV = t => t.replace(/(\.(?:js|css))\?v=[0-9a-f]{8}/g, '$1');
  const shortHash = t => createHash('sha256').update(t).digest('hex').slice(0, 8);

  const html = readFileSync(join(W, 'index.html'), 'utf8');
  ok(/href="assets\/css\/app\.css\?v=[0-9a-f]{8}"/.test(html), 'index.html 的 CSS 有版本戳');
  ok(/src="assets\/js\/page-index\.js\?v=[0-9a-f]{8}"/.test(html), 'index.html 的頁面 JS 有版本戳');
  ok(!/<title>總覽/.test(html), 'index.html 的 title 不再是「總覽」');

  const pageIndex = readFileSync(join(W, 'assets', 'js', 'page-index.js'), 'utf8');
  ok(/from '\.\/core\.js\?v=[0-9a-f]{8}'/.test(pageIndex), 'page-index 引用 core.js 時帶版本戳');
  ok(/from '\.\/fixture-list\.js\?v=[0-9a-f]{8}'/.test(pageIndex), 'page-index 引用共用模組時帶版本戳');

  const coreStamp = pageIndex.match(/core\.js\?v=([0-9a-f]{8})/)?.[1];
  const coreSrc = readFileSync(join(W, 'assets', 'js', 'core.js'), 'utf8');
  ok(coreStamp === shortHash(coreSrc), 'core.js 的戳對得回檔案內容', `${coreStamp} vs ${shortHash(coreSrc)}`);

  const cssStamp = html.match(/app\.css\?v=([0-9a-f]{8})/)?.[1];
  const cssSrc = stripV(readFileSync(join(W, 'assets', 'css', 'app.css'), 'utf8'));
  ok(cssStamp === shortHash(cssSrc), 'app.css 的戳對得回檔案內容', `${cssStamp} vs ${shortHash(cssSrc)}`);

  // 漏一頁的話,那一頁就是會「沒看到更新」的那一頁
  const pages = readdirSync(W).filter(f => f.endsWith('.html'));
  const missed = pages.filter(f => {
    const t = readFileSync(join(W, f), 'utf8');
    return /src="assets\/js\/[\w-]+\.js"/.test(t) || /href="assets\/css\/app\.css"/.test(t);
  });
  ok(missed.length === 0, `${pages.length} 頁全部打上版本戳`, missed.join('、'));

  /* **每一個戳都要對得回它指的那個檔案,不是只有 core.js 與 app.css。**
     這一條是 2026-09-14 補的,起因是我自己漏跑一次 `npm run stamp`:
     改完 `fixture-list.js` 之後直接 `npm test`,**全綠** —— 因為上面只驗了 core 與 css 兩個,
     而 analysis.html 指的 `page-analysis.js?v=7571c417` 已經對不上檔案內容了。
     那正是這整套機制要防的那個症狀:**meta.json 是新的、JS 是舊的**,
     頁尾顯示最新建置時間而版面是上一版。只驗兩個檔案的守門,守不住第三個。
     掃的是實際寫在檔案裡的每一筆引用(HTML 的 script/link + JS 之間的 import)。 */
  const jsDir = join(W, 'assets', 'js');
  const refFiles = [
    ...pages.map(f => ({ dir: W, f })),
    ...readdirSync(jsDir).filter(f => f.endsWith('.js')).map(f => ({ dir: jsDir, f })),
  ];
  const stale = [];
  let refs = 0;
  /* **`?v=` 後面一定是 8 位十六進位。** 這一條是 2026-09-14 補的:
     新加 import 時手寫了 `?v=0` 當佔位符,而 `stamp-assets` 是用**字面** `'./x.js'`
     去比對再加戳的 —— 帶了假戳就永遠命中不了,那一行的戳永遠是 0。
     而上面那條只掃「長度剛好 8 位」的戳,假戳它**看不到**(下面三個轉址頁
     就是這樣帶著 `?v=0` 待了很久:core.js 換版時它們載到的是快取的舊版)。 */
  const fake = [];
  for (const { dir, f } of refFiles) {
    const text = readFileSync(join(dir, f), 'utf8');
    /* **先把註解剝掉再掃。** 註解裡在講這條規則就會提到 `?v=` 的各種寫法,
       不剝的話這一條永遠紅,而紅的原因跟它想守的事一點關係都沒有
       (「測試掃原始碼,而自己的註解就是誤報來源」)。 */
    const bare = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    for (const m of bare.matchAll(/([\w-]+\.(?:js|css))\?v=([^'"\s>]*)/g)) {
      if (!/^[0-9a-f]{8}$/.test(m[2])) fake.push(`${f} → ${m[1]}?v=${m[2]}`);
    }
    for (const m of text.matchAll(/([\w-]+\.(?:js|css))\?v=([0-9a-f]{8})/g)) {
      const [, target, stamp] = m;
      const path = target.endsWith('.css') ? join(W, 'assets', 'css', target) : join(jsDir, target);
      if (!existsSync(path)) { stale.push(`${f} → ${target}(檔案不存在)`); continue; }
      refs++;
      // CSS 的雜湊算的是「拿掉戳之後」的內容(JS 的戳是寫進檔案裡的,所以連戳一起算)
      const body = target.endsWith('.css') ? stripV(readFileSync(path, 'utf8')) : readFileSync(path, 'utf8');
      if (shortHash(body) !== stamp) stale.push(`${f} → ${target}?v=${stamp} 實際 ${shortHash(body)}`);
    }
  }
  ok(stale.length === 0, `${refs} 筆資產引用的戳都對得回檔案內容`,
    stale.slice(0, 4).join('、') || '無');
  ok(fake.length === 0, '沒有假戳(?v= 後面一定是 8 位十六進位,不然 stamp 永遠命中不了)',
    fake.slice(0, 4).join('、') || '無');

  /* meta.json 要記著這次建置的戳,前端才有辦法知道「我現在跑的是不是最新那一版」。
     使用者實際遇到的症狀:在導覽列點來點去,有時候跳成上一版的排版 ——
     GitHub Pages 給 HTML 的快取是十分鐘而且每個檔案各自計時,
     所以同一次瀏覽裡可能一頁新、一頁舊。對不上就重載一次(core.js 的 checkStale)。
     這幾條守著 meta 裡的戳跟實際檔案對得起來 —— 對不上的話,
     每一次開頁都會白白重載一次。 */
  /* 英冠是後來加的,一開始漏在這個清單外 —— 於是它的 meta 少了戳三個月沒有人知道
     (2026-09-09 才由西甲那兩條紅出來)。所以清單**不再用手寫的** ——
     跟 stamp-assets.mjs 一樣掃 leagues/ 目錄,加第四個聯賽(德甲)時不必記得回來改這裡。
     手寫清單的代價已經付過一次,不要再付第二次。 */
  const metaTargets = ['meta.json', ...readdirSync(join(W, 'data', 'leagues'), { withFileTypes: true })
    .filter(e => e.isDirectory()).map(e => join('leagues', e.name, 'meta.json'))];
  ok(metaTargets.length >= 4, `資產戳的 meta 清單涵蓋每一個聯賽`, `${metaTargets.length} 份`);
  for (const f of metaTargets) {
    const path = join(W, 'data', f);
    if (!existsSync(path)) continue;
    const m = JSON.parse(readFileSync(path, 'utf8'));
    ok(m.assets?.core === coreStamp, `${f} 記的 core 戳跟實際檔案一致`, `${m.assets?.core} vs ${coreStamp}`);
    ok(m.assets?.css === cssStamp, `${f} 記的 css 戳跟實際檔案一致`, `${m.assets?.css} vs ${cssStamp}`);
  }

  /* 共用模組要真的被兩邊引用。這一條是在守「複製一份過去」——
     預測積分榜同時出現在積分與賽程頁與實時戰況頁,兩邊各寫一份的話
     改了一邊另一邊會悄悄變成另一個版本,而且畫面上看不出來。
     順帶守著 import 有沒有真的加上去:上一次改這裡時,
     版本戳讓 import 那一行不再是字面字串,replace 靜靜沒命中,
     頁面變成「載入失敗」而 npm test 全綠 —— 測試檢查不到版面。 */
  const liveSrc = readFileSync(join(W, 'assets', 'js', 'live-board.js'), 'utf8');
  ok(/import \{ mountSimTable \} from '\.\/sim-table\.js(\?v=[0-9a-f]{8})?';/.test(liveSrc),
    'live-board.js 有 import 共用的預測積分榜');
  ok(liveSrc.includes("mountSimTable('simTable'"), 'live-board.js 有呼叫它');
  /* 區塊順序(兩次使用者要求,不衝突):進行中 → 開賽倒數 → 剛結束。
     進行中那一區沒有比賽在踢時不存在,所以沒有比賽的日子開賽倒數仍是最上面(2026-08-31 的要求);
     有比賽在踢時它在倒數前面(2026-09-12 的要求)。掃的是樣板字串的順序,直線樣板的順序就是畫面順序。 */
  ok(liveSrc.indexOf('<h2><span class="livedot"></span>進行中</h2>') < liveSrc.indexOf('<h2>開賽倒數</h2>')
    && liveSrc.indexOf('<h2>開賽倒數</h2>') < liveSrc.indexOf('<h2>剛結束</h2>'),
    '實時戰況頁:進行中在開賽倒數前面、開賽倒數在剛結束前面');

  /* 兩張積分榜只畫在一個地方:2026-11-07 起是聯賽頁的 live-board.js(實時戰況併進來了)。
     守的是「同一份資料不要兩個地方畫」—— 首頁自己不再畫一份,sim.json 只為那一份載。 */
  const idx = readFileSync(join(W, 'assets', 'js', 'page-index.js'), 'utf8');
  ok(!idx.includes('本季目前戰績'), '首頁不重複「本季目前戰績」');
  ok(!idx.includes('mountSimTable'), '首頁自己不畫預測積分榜(live-board 畫,不複製)');
  ok(/'sim'/.test(idx) && /mountLiveBoard\(document\.getElementById\('liveBoard'\), \{[^}]*\bsim\b/.test(idx), '首頁載 sim.json 是交給 live-board 畫積分榜');

  /* 單檔版的 hash 路由每次換頁都會 `.topbar?.remove()`。
     nav() 若用布林旗標擋重複渲染,旗標在第一頁就被設成 true,
     之後永遠 return —— **第一頁之後整條導覽列都不見了**。
     旗標記的是「這次載入畫過了」,DOM 記的才是「現在畫面上有沒有」。 */
  const core = readFileSync(join(W, 'assets', 'js', 'core.js'), 'utf8');
  // 註解裡會提到 navDone(它就記在那段註解裡),所以要先把註解去掉再檢查程式本身
  const coreCode = core.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  ok(!/\bnavDone\b/.test(coreCode), 'nav() 不用布林旗標擋重複渲染(單檔版換頁會把導覽列砍掉)');
  ok(core.includes("if (document.querySelector('.topbar')) return;"), 'nav() 改看 DOM 判斷要不要畫');
  ok(core.includes("const SITE_PAGES"), '導覽列分成跨聯賽與聯賽兩組');
  ok(core.includes('checkStale'), 'core.js 有版本對不上時的自我修復');
  ok(core.includes('sessionStorage'), '重載有 sessionStorage 記號,不會無限重載');

  /* basic 分支退場(2026-09-12,使用者同意的方向)。

     `meta.edition === 'basic'` 問的是「是不是西甲」,而英冠沒有 edition ——
     這個二元式已經害過三次:分析頁整頁載入失敗、賽程表的難度欄整季 552 列全是「—」、
     市場賠率有 81 場卻不顯示。CLAUDE.md 那條坑的標準解法是**問資料有沒有那個欄位**。
     這一條守著不要長回來。掃之前要先剝註解 —— 講這件事的註解本身就寫著那個字串,
     不剝的話這條永遠紅,而紅的原因跟它要守的事無關(「測試掃原始碼,而自己的註解就是誤報來源」)。 */
  {
    const strip = src => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const jsDir = join(W, 'assets', 'js');
    const offenders = readdirSync(jsDir).filter(f => f.endsWith('.js'))
      .filter(f => /edition\s*[!=]==\s*'basic'/.test(strip(readFileSync(join(jsDir, f), 'utf8'))));
    if (offenders.length) console.log(`      還在用 edition === 'basic' 分岔:${offenders.join('、')}`);
    ok(offenders.length === 0, "前端沒有任何地方用 edition === 'basic' 分岔(要問資料有沒有那個欄位)");
    /* 戰術頁合併成一套版面(2026-09-13,basic 分支退場第二步)。

       分界線一路退:`edition === 'basic'`(是不是西甲)→ `tactics.some(t => t.squad)`
       (資料是哪一種)→ 現在沒有分界線。兩套版面的代價不是多寫一次,是**看不見的漏掉**:
       西甲的 shapes.json 裡 20 隊都有官方先發陣型,而舊的西甲分支從頭到尾沒讀它 ——
       資料躺在倉庫裡、畫面上一個字都沒有。這幾條守著不要長回第二套版面。 */
    /* 2026-11-07 戰術頁併進球隊頁:區塊在 tactics-view.js(只匯出、不碰 #app),順序由 page-teams 決定 */
    const tacSrc = readFileSync(join(jsDir, 'tactics-view.js'), 'utf8');
    const tac = strip(tacSrc);
    const teamsSrc = strip(readFileSync(join(jsDir, 'page-teams.js'), 'utf8'));
    ok(!/renderLaLigaTactics/.test(tac) && !/hasRoleData/.test(tac),
      '戰術區塊只有一套版面(沒有 renderLaLigaTactics,也沒有「資料是哪一種」的二元分岔)');
    ok(!/app\.innerHTML/.test(tac) && !/getElementById\('app'\)/.test(tac),
      '戰術區塊不自己組頁面(只匯出區塊,版面由球隊頁組)');
    /* 要讀哪幾份產物由 build 宣告。寫死 C.load('formation') 的話西甲每次進這一頁
       就多打一個 404(上一版就是這樣,`npm run sweep` 抓到的)。 */
    ok(/C\.load\('tactics', \.\.\.\(meta\.tacticsPage\?\.datasets \?\? \[\]\)\)/.test(teamsSrc),
      '戰術那幾段額外要讀的產物由 meta.tacticsPage.datasets 宣告,不是前端寫死再看 404');
    for (const [lg, dir] of [['pl', 'data'], ['es1', join('data', 'leagues', 'es1')]]) {
      const m = JSON.parse(readFileSync(join(W, dir, 'meta.json'), 'utf8'));
      const tp = m.tacticsPage ?? {};
      /* teamHint(「看單一球隊」那排連結的說明)2026-11-07 跟著那排連結拿掉了 —— 球隊頁最上面就是卡片 */
      ok(typeof tp.intro === 'string' && tp.intro.length > 10 && typeof tp.xgNote === 'string'
        && Array.isArray(tp.datasets),
        `${lg} 的戰術頁文案與產物清單由 build 寫(intro / xgNote / datasets)`);
      const missing = (tp.datasets ?? []).filter(n => !existsSync(join(W, dir, `${n}.json`)));
      ok(missing.length === 0,
        `${lg} 宣告的戰術頁產物都真的存在(列了不存在的就是每次多打一個 404)`, missing.join('、'));
    }
    /* 排序哨兵不可以印在畫面上。`value: x ?? -1` 配 `num: true` 直接收尾(沒有 render),
       表格就把 -1 印出來 —— 畫面上「角球進球 -1」,而它看起來完全像一個真數字。
       實測:西甲 VIL 與 OVI 的進球情境分類對不回整季總進球(產物依設計給 null),
       於是三欄印 -1、一欄印「null / null」。`npm run sweep` 只抓到後者 ——
       它掃字面的 null,-1 它看不出來,所以這一條用原始碼守。 */
    ok(!/\?\? -1,\s*num: true\s*\}/.test(tac),
      '戰術頁沒有「用了排序哨兵卻沒給 render」的欄位(那會在畫面上印 -1)');
    ok(/const cell = \(v, fmt/.test(tac),
      '戰術頁有一層 cell() 把沒有值的格子印成「—」,而且說得出為什麼');
    /* 同一份資料兩個渲染路徑,一個處理 null 一個沒處理 —— 球隊頁的「進球來源」卡
       早就寫了 `?? '—'`,而「上季數據風格」那一列漏了,所以只有那一格印 null / null。 */
    const teamsSrc2 = strip(readFileSync(join(jsDir, 'page-teams.js'), 'utf8'));
    ok(/sp\.goals == null \|\| sp\.conceded == null/.test(teamsSrc2) && /sp\.goals \?\? '—'/.test(teamsSrc2),
      '球隊頁兩條渲染路徑都處理定位球進失球的 null(分類對不回總進球時產物刻意給 null)');
    ok(!/相差 1/.test(teamsSrc2),
      '球隊頁不寫死「相差 1」—— 產物只給 goalsReliable 這個布林,差幾球它沒說');

    /* 「沒有這份資料」不可以輸出 0。後衛進球西甲沒有來源,而 setPieceProfile 原本
       預設 0 → 20 隊全印「0%」,看起來像整季後衛一球都沒進(鐵則一,而且是本站
       記過的「0 是一個看起來很像答案的數字」)。要嘛有非零值,要嘛整欄 null。 */
    for (const [lg, dir] of [['pl', 'data'], ['es1', join('data', 'leagues', 'es1')]]) {
      const rows = JSON.parse(readFileSync(join(W, dir, 'tactics.json'), 'utf8'));
      const vals = rows.map(t => t.setPieces?.defenderGoals);
      const allZero = vals.length > 0 && vals.every(v => v === 0);
      ok(!allZero, `${lg} 的後衛進球不是「沒資料卻填 0」(沒有來源時要給 null,欄位才會整個不出現)`);
    }
    // 這裡也要剝註解:講這件事的註解本身就寫著「目前資料界線」,不剝就自己誤報(第二次了)
    const idx = strip(readFileSync(join(jsDir, 'page-index.js'), 'utf8'));
    ok(!/目前資料界線[\s\S]{0,400}目前資料界線/.test(idx),
      '「目前資料界線」只有一條渲染路徑(西甲那張寫死的已經搬進 build 的 meta.boundaries)');
    for (const [lg, dir] of [['es1', join('data', 'leagues', 'es1')], ['en2', join('data', 'leagues', 'en2')]]) {
      const m = JSON.parse(readFileSync(join(W, dir, 'meta.json'), 'utf8'));
      ok(Array.isArray(m.boundaries) && m.boundaries.length > 0 && typeof m.intro === 'string' && m.intro.length > 10,
        `${lg} 的文案與資料界線由自己的 build 寫進 meta(intro + boundaries ${m.boundaries?.length ?? 0} 行)`);
    }
  }

  /* 剛結束的比賽留在最上面三天。這三條守的是兩件會靜靜出錯的事:

     一、**同一場出現兩次。** 頁尾的「已完賽」區如果還吃 done / finishedSchedule,
        剛結束的那幾場會同時出現在兩個區塊 —— 版面看起來沒壞,只是重複,
        而重複的比分讀者會以為是兩場不同的比賽。
     二、**115 分鐘這個數字被抄成第二份。** 賽末時間 = 開球 + MATCH_WINDOW_MIN,
        core 已經有這個常數;頁面自己再寫一個 115 的話,改了一邊另一邊不會跟著動。 */
  ok(/export const MATCH_WINDOW_MIN/.test(core), 'core.js 把賽末時間常數匯出去給頁面共用');
  ok(liveSrc.includes('C.MATCH_WINDOW_MIN'), '實時戰況頁用 core 的賽末時間,不自己再寫一份');
  ok(!/\b115\b/.test(liveSrc.replace(/\/\*[\s\S]*?\*\//g, '')), '實時戰況頁沒有另一份寫死的 115');
  ok(liveSrc.includes('const RECENT_MS = 3 * 24 * 3600 * 1000'), '「剛結束」的窗口是 3 天');
  /* 「已完賽」那一區 2026-11-07 拿掉了(聯賽頁的賽程表就有已賽場次,畫兩次讀者會以為是兩場),
     原本守它「扣掉剛結束」與「重播模式不排除」的兩條跟著退場 —— 守的東西不存在了(CLAUDE.md 那條 b)。
     改守:那一區真的不在了;重播模式的快照仍然不拿來對本季的場次(配對鍵可能撞上本季)。 */
  ok(!/<h2>已完賽/.test(liveSrc), '比賽現況不再有「已完賽」區(已賽的在同一頁的賽程表,不畫兩次)');
  ok(liveSrc.includes('matches.filter(m => !live.demo)') && liveSrc.includes('if (!live.demo) {'),
    '重播模式的快照不拿來對本季場次(別季比賽的配對鍵可能撞上本季)');

  /* 導覽五區(2026-09-30,方案 B;取代原本的 GROUPS 那一段)。SECTIONS 裡列的頁都必須真的存在於 PAGES / SITE_PAGES ——
     打錯一個字的話那一頁會從導覽列整個消失,而且不會有任何地方報錯。navState 直接呼叫(三個引數都給,不碰 location)。 */
  {
    const NV = NAV_CORE;
    const declared = [...core.matchAll(/^  \['([\w-]+)',/gm)].map(m => m[1]);
    const secBlock = core.slice(core.indexOf('const SECTIONS = ['), core.indexOf('const EXPLORE_DEFAULT_VIEW'));
    const secPages = [...secBlock.matchAll(/page: '([\w-]+)'/g)].map(m => m[1]);
    /* 只守「掃得到東西」(正則沒失效)。原本寫 >= 12 —— 每併一頁(實時戰況、戰術、國家隊)就要回來改一次,
       那是「數出現次數的斷言」那條坑;導覽該有哪幾格由下面逐區的斷言守 */
    ok(secPages.length > 0, `導覽各區收了 ${secPages.length} 個分頁`);
    const orphan = secPages.filter(p => !declared.includes(p));
    ok(orphan.length === 0, '五區裡的分頁都真的存在於 PAGES / SITE_PAGES', orphan.join('、'));
    const allPl = NV.navState('index', null, 'pl');
    /* 2026-11-07「比賽」區拿掉、聯賽首頁與實時戰況併進「賽事」;同一天「球隊」「球員」也併進聯賽頁的分頁(使用者要求)—— 頂列兩區 */
    /* 同一天稍後「更多」改成「我的」(動態、模型、知識搬進聯賽分頁),只剩球隊與預測、模擬遊玩 */
    ok(allPl.sections.length === 2 && allPl.sections.map(x => x.label).join() === '賽事,我的'
      && allPl.sections[1].items.map(it => it.page + (it.view ? ':' + it.view : '')).join() === 'predict,explore:duel',
      '英超兩區(賽事攤平、我的)、順序固定;「我的」只有球隊與預測、模擬遊玩');
    {
      /* 聯賽分頁:比賽 / 球隊 / 球員(球員搜尋同一天併進球員頁的「全部聯賽」、戰術併進「球隊」,都不再是一格)。站在其中任何一頁(含 also:單場分析、賽程表、教練)時,
         ① 「聯賽」那一格亮(here 是賽事、index 那一項 isHere);② 亮的分頁是對的那一格;③ 不屬於聯賽的頁(總覽、盃賽、足球知識)沒有分頁 */
      const tabOf = (pg, v = null) => { const st = NV.navState(pg, v, 'pl'); return st.ltab ? (st.ltab.label ?? st.ltab.page) : null; };
      const lit = (pg, v = null) => { const st = NV.navState(pg, v, 'pl'); return st.here?.key === 'comp' && st.here.items.some(it => it.page === 'index' && st.isHere(it)); };
      /* 動態、模型、知識 2026-11-07 也搬進來(讀的都是目前聯賽的資料);同一天再併:動態併進「比賽」(news.html 轉址 → also)、
         模型與知識一度合成「說明」,同一天稍後又各自回到聯賽分頁(使用者:「說明兩頁移動到上一層」——頁內那排分頁是全站唯一的第三層):
         同一個 model.html 靠 view 分,沒帶 view 是模型(亮「模型」不亮「知識」),knowledge.html 轉址 → also 亮知識。
         探索頁現在只剩模擬遊玩(不帶 view 也是它),不在聯賽底下;「我的」那一頁也不在 */
      ok(NV.navState('teams', null, 'pl').ltabs.map(t => t.label ?? t.page).join() === '比賽,teams,players,模型,知識'
        && tabOf('index') === '比賽' && tabOf('analysis') === '比賽' && tabOf('fixtures') === '比賽' && tabOf('live') === '比賽' && tabOf('news') === '比賽'
        && tabOf('teams') === 'teams' && tabOf('coaches') === 'teams' && tabOf('tactics') === 'teams' && tabOf('players') === 'players'
        && tabOf('model') === '模型' && tabOf('model', 'model') === '模型' && tabOf('model', 'knowledge') === '知識' && tabOf('knowledge') === '知識'
        && tabOf('overview') === null && tabOf('cups') === null && tabOf('explore', 'duel') === null && tabOf('explore', null) === null
        && tabOf('explore', 'knowledge') === null && tabOf('predict') === null
        && ['index', 'teams', 'tactics', 'players', 'coaches', 'analysis', 'news', 'model', 'knowledge'].every(pg => lit(pg)) && lit('model', 'knowledge')
        && !lit('overview') && !lit('cups') && !lit('explore', 'duel') && !lit('explore') && !lit('predict')
        && ['es1', 'en2', 'de1', 'it1', 'fr1'].every(lg => NV.navState('model', null, lg).ltabs.length === 5),
        '比賽(含動態)、球隊(含戰術)、球員、模型、知識是聯賽頁的分頁:站在那裡時「聯賽」那一格亮、分頁亮對的那一格;總覽 / 盃賽 / 模擬遊玩 / 我的沒有分頁');
      const navFn = core.slice(core.indexOf('export function nav()'), core.indexOf('export function foot('));
      ok(/const lgbar = ltab/.test(navFn) && /\$\{sub\}\$\{lgbar\}<\/header>/.test(navFn)
        && /const pickTarget = k =>/.test(navFn) && /ltab\.page !== 'index' && \(!LEAGUES\[k\]\.open \|\| LEAGUES\[k\]\.open\.includes\(ltab\.page\)\)/.test(navFn),
        '聯賽分頁畫在導覽列裡;換聯賽時停在同一分頁(目標聯賽沒開那一頁才回聯賽頁),不帶 code');
    }
    /* 同一天稍後實時戰況也併進聯賽頁(live.html 只剩轉址),國家隊也併進盃賽頁(intl.html 只剩轉址):子列三格,
       live 與 intl 放 also 讓轉址那一瞬間亮對 */
    ok(['pl', 'de1'].every(lg => NV.navState('index', null, lg).here?.items.map(it => it.label ?? it.page).join() === 'overview,聯賽,cups')
      && ['live', 'fixtures', 'intl'].every(p => NV.navState(p, null, 'pl').here?.key === 'comp'),
      '「賽事」區:總覽 → 聯賽(含比賽現況)→ 盃賽(含國家隊);轉址頁與賽程表都亮賽事');
    {
      /* 舊的實時戰況網址(書籤、外部連結)不能斷:live.html 轉到聯賽頁的 #live,而聯賽頁真的有那個錨點、而且掛著比賽現況 */
      const lvRaw = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-live.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      const ixRaw = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-index.js'), 'utf8');
      /* 2026-11-07 起走 anchorLink:單檔版的 hash 是路由,不能再接 #live(那樣路由讀到的頁是「index#live」) */
      ok(/location\.replace\(C\.anchorLink\('index', 'live'\)\)/.test(lvRaw) && !/C\.load\(/.test(lvRaw)
        && /id="live"/.test(ixRaw) && /id="liveBoard"/.test(ixRaw) && /mountLiveBoard\(document\.getElementById\('liveBoard'\)/.test(ixRaw),
        '實時戰況的舊網址轉到聯賽頁 #live(保留聯賽參數),聯賽頁有那個錨點並掛著比賽現況');
    }
    {
      /* 動態併進比賽頁、模型與知識合成「說明」(2026-11-07,使用者選了建議二 + 建議三)。舊網址一個都不能斷:
         ① news.html 轉到比賽頁的動態區(anchorLink —— 分頁版 #news、單檔版 ?at=news),比賽頁的摺疊區有那個 id、
            掛著完整的動態(news-view),第二段畫完才捲過去、摺疊先打開;
         ② knowledge.html 與 explore.html?view=knowledge 轉到 model.html?view=knowledge;
         ③ model.html 依 view 畫模型驗證或足球知識,**頁內不畫分頁列**(切換是導覽列的聯賽分頁 —— 第三層拿掉了,使用者「說明兩頁移動到上一層」);
         ④ 站內沒有人再連到 news.html(連過去會多轉一次址)。 */
      const js = f => readFileSync(join(ROOT, 'web', 'assets', 'js', f), 'utf8');
      const noC = t => t.replace(/\/\*[\s\S]*?\*\//g, '');
      const pn = noC(js('page-news.js')), ix = js('page-index.js'), pm = noC(js('page-model.js'));
      const pk = noC(js('page-knowledge.js')), pe = noC(js('page-explore.js')), core = js('core.js');
      ok(/location\.replace\(C\.anchorLink\('index', 'news'\)\)/.test(pn) && !/C\.load\(/.test(pn)
        && /<details class="card fold-card" id="news"/.test(ix) && /renderNewsView\(document\.getElementById\('newsBody'\)/.test(ix)
        && /const at = C\.anchorTarget\(\)/.test(ix) && /target\.tagName === 'DETAILS'\) target\.open = true/.test(ix)
        && /export const anchorLink = \(page, anchor, params = \{\}\) =>\s*\(BUNDLE \? link\(page, \{ \.\.\.params, at: anchor \}\)/.test(core),
        '動態的舊網址轉到比賽頁的動態區(單檔版用 ?at=),那裡掛著完整的動態、摺疊會自己打開');
      ok(/location\.replace\(C\.link\('model', \{ view: 'knowledge' \}\)\)/.test(pk)
        && /C\.qs\('view'\) === 'knowledge'\) location\.replace\(C\.link\('model', \{ view: 'knowledge' \}\)\)/.test(pe)
        && !/renderKnowledge/.test(pe)
        && /C\.qs\('view'\) === 'knowledge'/.test(pm) && /renderKnowledge\(app\)/.test(pm) && /renderModelView\(app\)/.test(pm)
        && !/C\.tabs\(/.test(pm),
        'model.html 依 view 畫模型或知識、頁內沒有分頁列;足球知識的兩個舊網址都轉到 ?view=knowledge');
      const linkers = readdirSync(join(ROOT, 'web', 'assets', 'js')).filter(f => f.endsWith('.js') && f !== 'core.js')
        .filter(f => /C\.link\('news'/.test(noC(js(f))));
      ok(linkers.length === 0, '站內沒有連結還指向 news.html(連過去只會多轉一次址)', linkers.join('、'));
    }
    const keys = allPl.sections.flatMap(x => x.items.map(it => it.page + (it.view ? ':' + it.view : '')));
    ok(new Set(keys).size === keys.length, '同一頁(含 view)不會出現在兩個地方', keys.join(' '));
    // 每個導覽上的頁,站在那裡時都有一區亮;單場分析與歐冠單場都亮「賽事」
    const lost = [...new Set(secPages)].filter(pg => !NV.navState(pg, null, 'pl').here);
    ok(lost.length === 0, '每一個導覽上的頁都找得到自己的區', lost.join('、'));
    ok(NV.navState('analysis', null, 'pl').here?.key === 'comp' && NV.navState('ucl-match', null, 'pl').here?.key === 'comp'
      && NV.navState('explore', null, 'pl').here?.key === 'mine' && NV.navState('explore', 'duel', 'pl').here?.key === 'mine'
      && NV.navState('predict', null, 'pl').here?.key === 'mine' && NV.navState('model', null, 'de1').here?.key === 'comp',
      '不在導覽上的頁與探索的分頁各自亮對的區');
    {
      /* 球員搜尋併進球員頁(2026-11-07,使用者:「球員 球員搜尋頁整合」→「把全部聯賽球員 整合進 聯賽全部球員搜尋部分 可勾選要搜尋範圍」):
         ① 頁首那一排「{聯賽}球員 / 全部聯賽」與 ?scope=all 的獨立分支都拿掉了,範圍改由「全部球員」那一節的勾選決定;
         ② ?scope=all 讀成「全部勾起來」(舊網址都落到這裡),範圍寫回網址用 replaceState;
         ③ 只勾本聯賽 = 本聯賽的完整表,勾了別的就換合併表、本聯賽專用的篩選收起來;
         ④ 舊網址(explore?view=allplayers、allplayers.html)都轉到 players?scope=all;探索頁不再有球員搜尋那個分頁 */
      const pp = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-players.js'), 'utf8');
      const ex = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-explore.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      const ap = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-allplayers.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      const ppCode = pp.replace(/\/\*[\s\S]*?\*\//g, '');
      ok(!/scopeBar|renderAllPlayers|allBody/.test(ppCode)
        && /if \(s === 'all'\) return new Set\(SCOPE_LGS\)/.test(ppCode)
        && /history\.replaceState/.test(ppCode) && !/history\.pushState/.test(ppCode)
        && /const localOnly = \(\) => scope\.size === 1 && scope\.has\(C\.league\(\)\)/.test(ppCode)
        && /querySelectorAll\('\.local-only, #localPool'\)/.test(ppCode)
        && /import \{ renderCrossLeague, otherHits, playerLeagues \} from '\.\/allplayers-view\.js(\?v=[0-9a-f]{8})?'/.test(pp),
        '球員頁:搜尋範圍由勾選決定(?scope=all = 全選、寫回網址),只勾本聯賽才畫本聯賽的表與篩選');
      ok(/if \(C\.qs\('view'\) === 'allplayers'\) location\.replace\(C\.link\('players', \{ scope: 'all' \}\)\)/.test(ex)
        && !/key: 'allplayers'/.test(ex) && !/renderAllPlayers/.test(ex)
        && /location\.replace\(C\.link\('players', \{ scope: 'all' \}\)\)/.test(ap),
        '球員搜尋的舊網址(探索分頁、allplayers.html)都轉到球員頁的全部聯賽;探索頁不再有那個分頁');
      /* 戰術併進球隊頁(2026-11-07,使用者:「球隊跟戰術 整合合一 不是分兩個子頁」→「照這個做,總表併成一張」):
         ① 球隊總覽一頁畫到底:卡片 → 各隊總表 → 戰術各組 → 教練,頁首跳轉鈕只捲動(不改網址 —— 單檔版的 # 是路由);
         ② 各隊總表 = 上季戰績的欄位 + tacticsColumns(戰術的總表與「看單一球隊」不再自己畫);
         ③ tactics.html 只剩轉址(#tactics 捲到戰術第一段;單檔版不接 #);④ 「球隊 / 戰術」切換拿掉 */
      const tm = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-teams.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      const tc = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-tactics.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      const tv = readFileSync(join(ROOT, 'web', 'assets', 'js', 'tactics-view.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      const ov = tm.slice(tm.indexOf('function overview(tx)'), tm.indexOf('function cardFormations('));
      const lt = tm.slice(tm.indexOf('function lastSeasonTable('), tm.indexOf('function coachNotes('));
      ok(/tacticsGroups\(\{ meta, \.\.\.tx \}\)/.test(ov) && /id="tm-\$\{g\.id\}"/.test(ov) && /data-jump="tm-\$\{j\.id\}"/.test(ov)
        && ov.indexOf('id="tm-cards"') < ov.indexOf('id="tm-table"') && ov.indexOf('id="tm-table"') < ov.indexOf('id="tm-${g.id}"')
        && ov.indexOf('id="tm-${g.id}"') < ov.indexOf('id="tm-coach"')
        && /mountTactics\(tx\)/.test(ov) && !/location\.hash\s*=(?!=)|history\.(push|replace)State/.test(ov),
        '球隊總覽一頁畫到底(卡片 → 總表 → 戰術各組 → 教練),跳轉鈕只捲動、不改網址');
      ok(/\.\.\.tacticsColumns\(T\)/.test(lt) && /<h2>各隊總表<\/h2>/.test(lt)
        && !/各隊攻守總表|teamLinksBlock|看單一球隊/.test(tv),
        '各隊總表 = 上季戰績 + 戰術欄;戰術那邊不再自己畫總表與「看單一球隊」');
      ok(/location\.replace\(C\.link\('teams'\) \+ \(C\.BUNDLE \? '' : '#tactics'\)\)/.test(tc)
        && !/teamsViewSwitch|viewSwitch/.test(core) && !/teamsViewSwitch/.test(tm),
        '戰術頁只剩轉址(單檔版不接 #);「球隊 / 戰術」切換拿掉');
    }
    {
      /* 版面整理(2026-11-12,core.js 的 tidyPage)。守性質,不守寫法:
         ① 「真的該處理了」的 .note.warn / .note.bad 不收(鐵則四:異常直接在畫面上);
         ② 收表格只給頁首標了 data-fold-detail 的頁,而標的只有模型頁 —— 球隊總表、積分榜那種「表就是內容」的頁被收掉,
            畫面照樣正常,只是少了十幾列;
         ③ 沒有真 DOM 就不掛(測試會塞假的 document 載這支模組);
         ④ 球隊詳情一頁到底、每個區塊各出現一次,全站不留第三層(頁內分頁列、吸附的區段鈕列都不要);
         ⑤ 單場頁賽前分頁:外電排在模型預測與陣容之後(使用者 2026-11-12 同意的順序)。 */
      const strip = x => x.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      const js = f => strip(readFileSync(join(ROOT, 'web', 'assets', 'js', f), 'utf8'));
      const co = js('core.js'), tmS = js('page-teams.js'), an = js('page-analysis.js');
      const tidy = co.slice(co.indexOf('export function tidyPage('), co.indexOf('!globalThis.__tidy'));
      ok(tidy.length > 200 && /\.note:not\(\.warn\):not\(\.bad\)/.test(tidy) && !/querySelectorAll\('\.note[,']/.test(tidy),
        '版面整理:.note.warn 與 .note.bad 不收(異常直接在畫面上)');
      const foldAt = tidy.indexOf("root.querySelector('[data-fold-detail]')"), tfoldAt = tidy.indexOf("classList.add('tfold')");
      const marked = readdirSync(join(ROOT, 'web', 'assets', 'js')).filter(f => f.endsWith('.js') && f !== 'core.js' && /data-fold-detail/.test(js(f)));
      ok(foldAt > 0 && tfoldAt > foldAt && tidy.split("classList.add('tfold')").length === 2 && marked.join() === 'model-view.js',
        '版面整理:收表格只在標了 data-fold-detail 的頁,而標的只有模型頁', marked.join('、'));
      ok(/typeof document\.getElementById === 'function' && typeof MutationObserver !== 'undefined' && !globalThis\.__tidy/.test(co),
        '版面整理:沒有真 DOM 就不掛(假 document 載模組不會炸)');
      /* 不留第三層(2026-11-12 使用者:手機上導覽、聯賽分頁之外再疊一排會擠掉正文)。球隊詳情一頁到底、區塊各出現一次;
         tidyPage 不長區段鈕列。同一天稍早做過的頁內分頁與吸附區段鈕已拿掉 —— 這條守著別再長回來。 */
      const det = tmS.slice(tmS.indexOf('${detailHead(t, co)}'), tmS.indexOf('C.startCountdowns()'));
      const blocks = ['kpiRow(t)', 'recentCard(t)', 'h2hCard(t, h2hDefault)', 'nextFixturesBlock(t, next, nextFew)', 'unavailableCard(t)', 'coachCard(co)',
        'scheduleBlock(t)', 'matchStatsBlock(t)', 'eloBlock(t)', 'squadSection(t)', 'loansCard(t)', 'lastSeasonBlock(t)', 'goalSection(t)', 'styleBlock(t)',
        'styleTrendCard(t)', 'goalSituationCard(t.tactics)', 'takersBlock(t.tactics)', 'seasonHistorySection(t)'];
      const off = blocks.filter(b => det.split(b).length !== 2);
      ok(det.length > 200 && off.length === 0 && !/C\.tabs\(|hidden/.test(det),
        '球隊詳情一頁到底:十八個區塊各出現一次,沒有頁內分頁', off.join('、'));
      const bareCss = readFileSync(join(ROOT, 'web', 'assets', 'css', 'app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      ok(!/sec-nav|data-own-nav/.test(co) && !/\.sec-nav|\.team-tabs/.test(bareCss) && !/data-own-nav|data-team-pane/.test(tmS),
        '全站不留第三層:tidyPage 不長區段鈕列,也沒有吸附的頁內分頁列');
      /* 國家隊在盃賽分頁底下:它的賽事篩選與積分榜的賽事選擇是下拉,不是再一排分頁鈕(手機上就是第三排) */
      const iv = js('intl-view.js');
      ok(!/C\.tabs\(/.test(iv) && /id="intlFam"/.test(iv) && /id="intlStand"/.test(iv),
        '國家隊的賽事篩選是下拉,不是盃賽分頁底下再一排分頁鈕');
      const pre = an.slice(an.indexOf('id="panel-pre"'), an.indexOf('id="panel-post"'));
      ok(pre.indexOf('lineupSection(f)') > 0 && pre.indexOf('opinionSections(f, expertRows)') > pre.indexOf('formSection(f)')
        && pre.indexOf('formSection(f)') > pre.indexOf('lineupSection(f)') && pre.indexOf('opinionSections(f, expertRows)') < pre.indexOf('這份分析怎麼來的'),
        '單場頁賽前分頁:模型與陣容 → 近況 → … → 外電 → 方法');
    }
    // 聯賽沒開的頁不列(例:德甲沒有戰術與實時)
    const bad = [];
    for (const lg of Object.keys(NV.LEAGUES)) {
      const open = NV.LEAGUES[lg].open;
      if (!open) continue;
      for (const x of NV.navState('index', null, lg).sections) for (const it of x.items) if (!open.includes(it.page)) bad.push(`${lg}:${it.page}`);
    }
    ok(bad.length === 0, '每個聯賽只列 open 清單裡的頁', bad.join('、'));
    /* open 清單裡每個名字都要是導覽登錄過的頁(2026-10-02 拿掉併進探索的 knowledge / allplayers / duel)。
       留著死名字不會壞,但下一個人會以為它們有作用 —— 待辦清單裡留著一件已經被否決的事,下一輪就會有人照著去做。 */
    const regd = new Set(declared);
    const dead = Object.entries(NV.LEAGUES).flatMap(([lg, L]) => (L.open ?? []).filter(p => !regd.has(p)).map(p => `${lg}:${p}`));
    ok(dead.length === 0, 'open 清單只有導覽登錄過的頁(沒有死名字)', dead.join('、'));
    /* 租借(2026-10-14):核對器擴到六個聯賽 + Understat 2024-25 名冊。發布的紀錄都帶 parentLeagueActual(本站逐季名冊推的,
       下游讀它不讀交付方的標籤);標籤錯的 labelIssue 都有標正結果(corrected 是聯賽或 null)。 */
    {
      const lv = JSON.parse(readFileSync(join(ROOT, 'data', 'loans-verified.json'), 'utf8'));
      ok(lv.records.every(r => 'parentLeagueActual' in r) && lv.labelIssues.every(x => 'corrected' in x),
        '租借:發布紀錄都帶本站推出的母隊聯賽、聯賽標籤錯的都有標正結果', `${lv.records.length} 筆發布・標籤錯 ${lv.labelIssues.length}`);
    }
    /* 動態頁頁首(2026-10-14):判斷看資料本身(全是外部 RSS 就講外電版),不看有沒有球員層 ——
       英冠與德義法有了球員層之後,原本那條條件讓它們全掉進英超的「FPL 官方欄位…上季 380 場」。 */
    {
      const pn = readFileSync(join(ROOT, 'web', 'assets', 'js', 'news-view.js'), 'utf8');
      ok(!/capabilities\?\.players === false/.test(pn) && pn.includes('news.every(n => n.link && n.source)'),
        '動態頁頁首看資料本身(全是外部 RSS 才講外電版),不看有沒有球員層');
    }
    ok(NV.navState('overview', null, 'pl').here?.items?.[0]?.page === 'overview' && NV.navState('overview', null, 'de1').here?.items?.[0]?.page === 'overview',
      '「賽事」區第一格是總覽(2026-10-03,使用者要求;點「賽事」就到總覽)');
    /* 德義法的盃賽頁不列英格蘭盃賽(2026-10-02):open 有 cups、標記 cupsOnly、頁面讀那個標記。
       導覽那一格 2026-11-07 起一律叫「盃賽」—— 國家隊併進來之後,德義法這一頁也有歐冠 + 國家隊兩個分頁,叫「歐冠」就不對了 */
    const ucl3 = ['de1', 'it1', 'fr1'];
    const cupsSrc = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-cups.js'), 'utf8');
    ok(ucl3.every(lg => NV.LEAGUES[lg].open.includes('cups') && NV.LEAGUES[lg].cupsOnly === 'ucl' && NV.pageLabel('cups', lg) === '盃賽')
      && NV.pageLabel('cups', 'pl') === '盃賽' && /cupsOnly === 'ucl'/.test(cupsSrc) && /const list = uclOnly \? \[\]/.test(cupsSrc)
      && !/document\.title = document\.title\.replace\('盃賽', '歐冠'\)/.test(cupsSrc),
      '德義法的盃賽頁不列英格蘭盃賽;導覽與頁首一律叫盃賽');
    // 五區裡的每一頁都要有對應的 html,否則導覽會連到 404
    const missingHtml = [...new Set(secPages)].filter(p => !existsSync(join(W, `${p}.html`)));
    ok(missingHtml.length === 0, '五區的每一頁都有對應的 html', missingHtml.join('、'));
  }
  return fail;
}

/* 歐冠。這一節守的是五件**真的踩過或差一點踩到**的事。

   一、上游的 fullTime 在 PK 場是**含 PK 的累加值**,不是比分。
   二、兩回合的總比分不可以把 PK 加進去。
   三、聯賽階段的名次要用官方那份,自己算的只拿來對帳。
   四、1-8 / 9-24 / 25-36 三段是**看實際參賽推出來的**,不是照名次假設的。
   五、導覽列的兩份清單都放同一頁的話,會出現兩個「歐冠」。 */
/* 人工整理的外電。守四件事:

   一、**比分核對真的會擋。** 交付方自己寫 verified:true 不算數(鐵則五),
      而且賽果會更新、這份檔案是靜態的 —— 只核對一次不夠。
   二、**不可以掛「機器翻譯」標記。** 中文摘要是人寫的,標成機器翻譯是講假話。
   三、**傳聞與已確認的交易要分開**,而且沒見過的 status 不給語意。
   四、**同一組對戰跨季會重複**,配錯季的話比分會全對不上(實際踩過)。 */
function checkCuratedNews() {
  let fail = 0;
  const ok = (cond, msg, extra = '') => { if (cond) console.log(`  ✓ ${msg}`); else { console.log(`  ✗ ${msg}${extra ? ` (${extra})` : ''}`); fail++; } };

  const src = join(ROOT, 'data', 'manual', 'news-curated.json');
  if (!existsSync(src)) { console.log('  (沒有 news-curated.json,略過)'); return 0; }
  const raw = JSON.parse(readFileSync(src, 'utf8'));

  /* ── 核對器本身會不會擋 ──
     用真的賽果造一則「比分寫錯」的摘要,必須被判成 conflict 並退回。
     這一條在守「核對不是裝飾」。 */
  const fixtures = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'leagues', 'es1', 'fixtures.json'), 'utf8'));
  const list = fixtures.fixtures ?? fixtures;
  const sample = list.find(m => m.played);
  const ctx = { codeOf: x => x, fixturesOf: () => list };
  const good = { competition: 'es1', date: sample.date ?? sample.kickoff?.slice(0, 10),
    matches: [{ home: sample.home, away: sample.away, score: `${sample.fh}-${sample.fa}` }] };
  const bad = { ...good, matches: [{ ...good.matches[0], score: `${sample.fh + 3}-${sample.fa}` }] };
  ok(checkScores(good, ctx).state === 'verified', '比分對得上 → verified');
  ok(checkScores(bad, ctx).state === 'conflict', '比分對不上 → conflict(核對真的會擋)');
  ok(toFeedItems([bad], ctx).items.length === 0 && toFeedItems([bad], ctx).rejected.length === 1,
    '判成 conflict 的整則不出,而且會被列進 rejected');

  /* 同一組對戰跨季重複時,要用報導日期收斂到對的那一季。
     實際踩過:第一版用 find(home && away) 抓到上一季那一場,
     西甲三則賽報全部被誤判成「比分不符」。 */
  const twoSeasons = [
    { ...sample, season: 'X', fh: sample.fh + 5, fa: sample.fa, date: '2000-01-01', kickoff: '2000-01-01T00:00:00Z' },
    sample,
  ];
  ok(checkScores(good, { codeOf: x => x, fixturesOf: () => twoSeasons }).state === 'verified',
    '同一組對戰有兩季時,用報導日期挑到對的那一場');

  /* ── 產物 ── */
  for (const [lg, path] of [['pl', join(ROOT, 'web', 'data', 'news.json')],
    ['es1', join(ROOT, 'web', 'data', 'leagues', 'es1', 'news.json')]]) {
    if (!existsSync(path)) continue;
    const feed = JSON.parse(readFileSync(path, 'utf8'));
    const cur = feed.filter(x => x.curated);
    ok(cur.length > 0, `${lg}:動態流裡有人工整理的項目`, String(cur.length));
    ok(cur.every(x => x.link && x.source), `${lg}:每一則都有原文連結與來源`);
    // titleZh / bodyZh 會讓前端掛上「機器翻譯」標記 —— 這一類不是機器翻譯
    ok(cur.every(x => !x.titleZh && !x.bodyZh), `${lg}:沒有用機器翻譯的欄位(標錯等於講假話)`);
    ok(cur.every(x => ['verified', 'unverified', 'none'].includes(x.scoreCheck)),
      `${lg}:比分核對狀態只有三種,不會有 conflict 漏出來`);
    ok(cur.every(x => !x.status || x.statusLabel), `${lg}:每個 status 都有給讀者看的說法(沒見過的不給語意)`);
    // 歐冠是跨聯賽的,兩邊都要看得到
    ok(cur.some(x => x.competition === 'ucl'), `${lg}:歐冠的項目也在這個聯賽的動態流裡`);
    ok(cur.every(x => x.competition === lg || x.competition === 'ucl'),
      `${lg}:不會混進另一個聯賽的項目`);
    const verified = cur.filter(x => x.scoreCheck === 'verified');
    ok(verified.length > 0, `${lg}:至少有一則的比分是真的核對過的`, String(verified.length));
  }

  // 來源檔裡沒見過的 status 要被抓出來
  const all = toFeedItems(raw.stories ?? [], { codeOf: () => null, fixturesOf: () => null });
  ok(all.unknownStatus.length === 0, '來源檔沒有未定義語意的 status', all.unknownStatus.join('、'));
  ok(Object.keys(KNOWN_STATUS).length >= 5, 'status 對照表有涵蓋傳聞與已確認兩類');
  ok((raw.stories ?? []).every(x => /^https:\/\//.test(x.link ?? '')), '來源檔每一則都有 https 連結');

  /* ── 誰整理的要照實標(2026-09-12 第二批起有 AI 整理的)──
     交付檔層級的 curator 要蓋到每一則上、一路傳到動態流的項目,前端據此標「AI 整理摘要」。
     歐冠的比分也要真的核對:隊伍身分是 football-data id,所以 checkScores 可以依賽事換一把隊名解析。 */
  {
    const d = readDelivery({ source: 'AI', curator: { kind: 'ai', model: 'm' },
      window: { from: '2026-01-01', to: '2026-01-07' },
      stories: [{ id: 'x', date: '2026-01-02', title: 'x' }, { id: 'y', date: '2026-01-03', title: 'y', curator: { kind: 'human' } }] });
    ok(d.curator?.kind === 'ai' && d.stories[0].curator?.model === 'm' && d.stories[1].curator?.kind === 'human',
      '交付檔的 curator 蓋到每一則上,一則自己有的不被蓋掉');
    const fed = toFeedItems(d.stories, { codeOf: () => null, fixturesOf: () => null }).items;
    ok(fed[0].curator?.kind === 'ai' && fed[1].curator?.kind === 'human', 'curator 一路傳到動態流的項目');
    const m = mergeDelivery(emptyArchive(), d, { now: '2026-01-08T00:00:00Z' });
    ok(m.archive.deliveries[0].curator?.kind === 'ai' && m.archive.stories.every(s => s.curator), '檔案庫的交付紀錄與每一則都記著 curator');
    const st = { competition: 'ucl', date: '2026-09-09', matches: [{ home: 'Barça', away: 'Feyenoord', score: '5-1' }] };
    const uclCtx = { fixtures: [{ date: '2026-09-09', home: '81', away: '675', fh: 5, fa: 1, played: true }],
      codeOf: n => ({ 'barça': '81', 'feyenoord': '675' })[String(n).toLowerCase()] ?? null };
    ok(checkScores(st, { codeOf: () => null, fixturesOf: c => (c === 'ucl' ? uclCtx.fixtures : null), codeOfFor: c => (c === 'ucl' ? uclCtx.codeOf : null) }).state === 'verified',
      '歐冠的比分用自己那一把隊名解析(football-data id)核對得到');
    const news = readFileSync(join(ROOT, 'web', 'assets', 'js', 'news-view.js'), 'utf8');
    ok(/curator\?\.kind === 'ai'/.test(news) && /AI 整理摘要/.test(news) && /沒有讀全文/.test(news),
      '前端:AI 整理的標「AI 整理摘要」並講清楚沒有讀全文;人整理的照舊');
    for (const [lg, path] of [['pl', join(ROOT, 'web', 'data', 'news.json')], ['es1', join(ROOT, 'web', 'data', 'leagues', 'es1', 'news.json')]]) {
      if (!existsSync(path)) continue;
      const cur = JSON.parse(readFileSync(path, 'utf8')).filter(x => x.curated);
      ok(cur.every(x => x.curator == null || (x.curator.kind && (x.curator.kind !== 'ai' || x.curator.model))),
        `${lg}:每一則的 curator 不是沒有,就是有 kind(AI 的還要有模型名)`);
      const uclVerified = cur.filter(x => x.competition === 'ucl' && x.scoreCheck === 'verified');
      ok(uclVerified.length > 0, `${lg}:歐冠聯賽階段的整理外電,比分真的對回本站賽果了`, String(uclVerified.length));
    }
  }

  /* 前端:輪次顯示順序。使用者要求「最新的在最上面、決賽在最上面」。
     盃賽那邊**要先切資格賽再倒**,順序反過來會把決賽切掉。 */
  const W = join(ROOT, 'web', 'assets', 'js');
  // 歐冠 2026-08-29 併進盃賽單頁:渲染在 ucl-view.js,page-ucl.js 只剩轉址
  const uclSrc = readFileSync(join(W, 'ucl-view.js'), 'utf8');
  const cupSrc = readFileSync(join(W, 'page-cups.js'), 'utf8');
  ok(/\[\.\.\.s\.rounds\]\.reverse\(\)/.test(uclSrc), '歐冠:輪次顯示時倒過來(決賽在最上面)');
  ok(uclSrc.indexOf('<h2>淘汰賽</h2>') < uclSrc.indexOf('<h2>聯賽階段</h2>'), '歐冠:淘汰賽排在聯賽階段前面');
  /* 淘汰賽還沒開始的半季(rounds 是空的),「走到哪一輪」全是同一格、「淘汰賽」只剩標題 —— 兩段都要看 rounds 才畫 */
  ok(/\$\{s\.rounds\.length && s\.runs\.length \? `<div class="section"><h2>各隊走到哪一輪/.test(uclSrc)
    && /\$\{s\.rounds\.length \? `<div class="section"><h2>淘汰賽/.test(uclSrc), '歐冠:沒有淘汰賽場次時不畫空標題與全同一格的表');
  /* 使用者 2026-11-28:「隊名不要中文」。球隊名冊(有 en 的那種)一律英文優先;國家隊、賽事、位置的 zh 不在此限 */
  for (const f of ['predict-view.js', 'game-view.js']) {
    const v = readFileSync(join(ROOT, 'web', 'assets', 'js', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    ok(!/zh \?\? [\w.()?]*\ben\b/.test(v), `${f}:隊名英文優先(全站維持英文隊名)`);
  }
  ok(uclSrc.indexOf('<h2>聯賽階段</h2>') < uclSrc.indexOf('leaderBoards(s)'), '歐冠:球員榜排在最後,不會夾在標題與內容之間');
  /* **先切再倒。** 切輪次的邏輯已經收進 visibleRounds();
     這裡守的是「reverse 套在 visibleRounds() 的結果上」——
     反過來(先 reverse 再切)會把決賽那幾輪切掉。 */
  ok(/visibleRounds\(season, showQualifying\)\.slice\(\)\.reverse\(\)/.test(cupSrc),
    '盃賽:先切掉資格賽再倒過來(順序反了會把決賽切掉)');

  /* ── 收件匣 → 檔案庫 ──
     交付檔一份只涵蓋一週。直接讀它的話,下一次交付會把上一週整批蓋掉,
     而且**不會有任何地方報錯** —— 舊的賽報就這樣靜靜消失。
     這一組守四件事:去重、firstSeen 不被後來的交付蓋掉、
     淘汰要連交付紀錄一起淘汰、涵蓋範圍要把斷檔講出來。 */
  {
    const A = join(ROOT, 'data', 'manual', 'news-curated-archive.json');
    ok(existsSync(A), '檔案庫存在(data/manual/news-curated-archive.json)');
    const arc = existsSync(A) ? JSON.parse(readFileSync(A, 'utf8')) : { stories: [], deliveries: [] };
    const ids = (arc.stories ?? []).map(s => s.id);
    ok(new Set(ids).size === ids.length, '檔案庫沒有重複的 id', `${ids.length} 則`);
    ok((arc.stories ?? []).every(s => /^\d{4}-\d{2}-\d{2}$/.test(s.firstSeen ?? '')),
      '每一則都記了 firstSeen(第一次收到是哪天)');
    ok((arc.stories ?? []).length >= (raw.stories ?? []).length,
      '檔案庫的則數不少於收件匣(收件匣已經併進去了)',
      `${(arc.stories ?? []).length} vs ${(raw.stories ?? []).length}`);

    const d1 = readDelivery({ source: 'X', retrievedAt: '2026-01-08T00:00:00Z',
      window: { from: '2026-01-01', to: '2026-01-07' },
      stories: [{ id: 'a', date: '2026-01-02', title: '一' }, { id: 'b', date: '2026-01-03', title: '二' }] });
    ok(d1.ok && d1.stories.length === 2, '交付檔讀得進來');
    const m1 = mergeDelivery(emptyArchive(), d1, { now: '2026-01-08T00:00:00Z' });
    ok(m1.added.length === 2 && m1.archive.stories.length === 2, '第一次交付:兩則都收');

    // 同一份再送一次 → 完全沒有變化(排程每 10 分鐘跑一次,會變的話 git log 全是雜訊)
    const m2 = mergeDelivery(m1.archive, d1, { now: '2026-01-09T00:00:00Z' });
    ok(!m2.changed && m2.unchanged.length === 2 && m2.archive.stories.length === 2,
      '同一份重送:不重複、也不算成有變化');

    // 第二週:一則新的、一則改過內容的舊的
    const d2 = readDelivery({ source: 'X', retrievedAt: '2026-01-15T00:00:00Z',
      window: { from: '2026-01-08', to: '2026-01-14' },
      stories: [{ id: 'b', date: '2026-01-03', title: '二(更正)' }, { id: 'c', date: '2026-01-10', title: '三' }] });
    const m3 = mergeDelivery(m1.archive, d2, { now: '2026-01-15T00:00:00Z' });
    ok(m3.archive.stories.length === 3, '第二次交付:舊的沒有被整批蓋掉(這就是這一層存在的理由)');
    ok(m3.added.length === 1 && m3.updated.length === 1, '新的算新增、改過的算更新');
    const b = m3.archive.stories.find(s => s.id === 'b');
    ok(b.title === '二(更正)' && b.firstSeen === '2026-01-08' && b.lastSeen === '2026-01-15',
      '更正會蓋掉內容,但 firstSeen 保留第一次看到的那天');

    /* 涵蓋範圍:兩段相鄰 → 併成一段;中間空著 → 要算出斷檔。
       不算斷檔的話,「1/1~1/31」看起來像連續 31 天,實際可能只有兩個週末。 */
    const cov = coverageOf(m3.archive);
    ok(cov.ranges.length === 1 && cov.from === '2026-01-01' && cov.to === '2026-01-14' && cov.days === 14,
      '相鄰的兩次交付併成一段連續區間', JSON.stringify(cov.ranges));
    ok(cov.gaps.length === 0, '連續就是沒有斷檔');
    const d4 = readDelivery({ source: 'X', retrievedAt: '2026-02-05T00:00:00Z',
      window: { from: '2026-02-01', to: '2026-02-04' },
      stories: [{ id: 'd', date: '2026-02-02', title: '四' }] });
    const m4 = mergeDelivery(m3.archive, d4, { now: '2026-02-05T00:00:00Z' });
    const cov2 = coverageOf(m4.archive);
    ok(cov2.ranges.length === 2 && cov2.gaps.length === 1
      && cov2.gaps[0].from === '2026-01-15' && cov2.gaps[0].to === '2026-01-31',
      '中間沒交付的那 17 天會被算成斷檔', JSON.stringify(cov2.gaps));
    ok(cov2.days === 18, '累計天數只算真的有收的那幾天,不是頭尾相減', String(cov2.days));

    /* 尾端斷檔:最後一次交付到基準日之間。第一版沒算這段 —— 2026-09-07 實測檔案庫停在 8/28,
       頁面卻印「這段期間沒有斷檔」,10 天沒收看不出來。
       m4 的三次交付涵蓋 7、7、4 天,節奏 = 7;尾端空的天數**超過** 7 才算逾期,剛好 7 不算。 */
    ok(coverageOf(m4.archive).trailingGap === null, '不給基準日就不算尾端(沒有「今天」無從算起)');
    ok(coverageOf(m4.archive, { asOf: '2026-02-04' }).trailingGap === null, '基準日就是最後一天 → 沒有尾端斷檔');
    ok(coverageOf(m4.archive, { asOf: '2026-02-03' }).trailingGap === null, '基準日在最後一天之前 → 沒有尾端斷檔');
    const t2 = coverageOf(m4.archive, { asOf: '2026-02-06' }).trailingGap;
    ok(t2 && t2.from === '2026-02-05' && t2.to === '2026-02-06' && t2.days === 2 && t2.cadence === 7 && !t2.overdue,
      '基準日之後 2 天:算出尾端 2 天、節奏 7、還在節奏內', JSON.stringify(t2));
    ok(coverageOf(m4.archive, { asOf: '2026-02-11' }).trailingGap.overdue === false,
      '尾端剛好等於節奏(7 天)不算逾期');
    const t3 = coverageOf(m4.archive, { asOf: '2026-02-12' }).trailingGap;
    ok(t3 && t3.days === 8 && t3.overdue === true, '尾端超過節奏(8 > 7)才算逾期', JSON.stringify(t3));
    const t4 = coverageOf(m4.archive, { asOf: '2026-02-20' }).trailingGap;
    ok(t4 && t4.days === 16 && t4.overdue, '16 天沒交付 → 逾期', JSON.stringify(t4));

    /* 淘汰:交付紀錄要一起淘汰,不然涵蓋範圍會宣稱收了一段其實已經刪掉的日子。
       跨過界線的那一次,from 要夾到界線上。 */
    const pr = pruneArchive(m4.archive, { asOf: '2026-02-05', keepDays: 25 });
    ok(pr.cutoff === '2026-01-11', '淘汰界線 = 基準日往前 keepDays 天', pr.cutoff);
    ok(pr.archive.stories.every(s => s.date >= pr.cutoff), '界線之前的則被淘汰');
    ok(pr.archive.deliveries.length === 2 && pr.droppedDeliveries === 1,
      '整段都在界線之前的交付紀錄也被淘汰(留著的話涵蓋範圍會宣稱收了已刪掉的日子)',
      `留 ${pr.archive.deliveries.length}・刪 ${pr.droppedDeliveries}`);
    const clamped = pr.archive.deliveries.find(x => x.clamped);
    ok(clamped && clamped.from === pr.cutoff,
      '跨過界線的那一次交付,from 夾到界線上(界線前的內容已經不在了)');

    /* 疊加:合併腳本與 build 是兩個步驟。新交付落地但還沒合併時,
       只讀檔案庫的話這一批**整批看不到**。 */
    const over = overlay(m1.archive.stories, [{ id: 'b', date: '2026-01-03', title: '二(收件匣版)' },
      { id: 'z', date: '2026-01-20', title: '新的' }]);
    ok(over.length === 3, '疊加:收件匣的新項目看得到');
    ok(over.find(s => s.id === 'b').title === '二(收件匣版)', '同一個 id 以收件匣為準');
    ok(over.find(s => s.id === 'b').firstSeen === '2026-01-08', '疊加時 firstSeen 仍然保留');
    ok(over[0].id === 'z', '疊加後照日期由新到舊排');

    // 壞掉的那幾則要被跳過,不是整份丟掉
    const dBad = readDelivery({ window: { from: '2026-01-01', to: '2026-01-07' },
      stories: [{ id: 'ok', date: '2026-01-02' }, { date: '2026-01-03' }, { id: 'x', date: '一月三號' }] });
    ok(dBad.stories.length === 1 && dBad.problems.length === 1,
      '沒有 id 或日期格式不對的被跳過,其他照收');
    ok(!readDelivery({ stories: [] }).ok, 'window 壞掉 → 整份不收(涵蓋範圍會說不清楚)');

    /* 產物:畫面上講的涵蓋範圍要跟檔案庫一致,而且兩個聯賽都要有。
       這一段是「涵蓋範圍不是編的」那條的守門員。 */
    const real = coverageOf(arc);
    for (const [lg, mp] of [['pl', join(ROOT, 'web', 'data', 'meta.json')],
      ['es1', join(ROOT, 'web', 'data', 'leagues', 'es1', 'meta.json')]]) {
      if (!existsSync(mp)) continue;
      const meta = JSON.parse(readFileSync(mp, 'utf8'));
      const c = meta.curatedNews;
      ok(c && c.days === real.days && c.from === real.from && c.to === real.to,
        `${lg}:meta 講的涵蓋範圍跟檔案庫算出來的一致`,
        c ? `${c.from}~${c.to} ${c.days}天` : '(沒有)');
      ok(c && c.gaps.length === real.gaps.length, `${lg}:斷檔數目一致`);
      /* 尾端那一段要用 build 的基準日算 —— 畫面上「之後 N 天沒有人整理」講的是到建置日為止,
         不是到讀者打開頁面那一刻(靜態站沒有「現在」)。 */
      const want = coverageOf(arc, { asOf: meta.asOf }).trailingGap;
      const got = c?.trailingGap ?? null;
      ok((want === null && got === null) || (want && got && want.days === got.days && want.overdue === got.overdue),
        `${lg}:meta 帶的尾端斷檔跟用建置日算出來的一致`,
        `meta ${JSON.stringify(got)} vs 算 ${JSON.stringify(want)}`);
    }
    const newsSrc = readFileSync(join(W, 'news-view.js'), 'utf8');
    ok(/meta\.curatedNews/.test(newsSrc) && /斷檔|沒有人整理/.test(newsSrc),
      '動態頁真的把涵蓋範圍與斷檔印出來(鐵則四)');
    ok(/trailingGap/.test(newsSrc) && /還沒收到/.test(newsSrc),
      '動態頁也把尾端斷檔印出來(最後一次整理之後沒收的那幾天)');
  }
  return fail;
}

/* ── 歐冠賽後報告(2026-09-12)──
   三件事要釘住:
   一、**隊伍的橋**:FotMob id ↔ football-data id 用 bridgeTeams(互為第一名),而且要跟人工核過的
       ucl-team-ids.json 一致。離線拿 FotMob 人工交付檔(跟賽程端點同一家、同樣的隊名)對 ucl.json 驗。
   二、**產物**:索引 + 逐場檔;每一場的比分要等於 ucl.json 的 final(獨立來源);xG 一種算法(逐射門加總,
       射門圖完整才給);拒收與不完整要進產物;兩個聯賽的索引結構一樣。
   三、**入口**:已完賽且有報告的場次要有鈕(「東西在但沒有按鈕」那條坑的第二次),而且查表條件跟畫鈕一致。
   沒有 raw 時(沙箱抓不到 FotMob)產物是 count 0 的索引 —— 結構照樣驗,數量只回報。 */
async function checkUclDetails() {
  let fail = 0;
  const ok = (cond, msg, extra = '') => { if (cond) console.log(`  ✓ ${msg}`); else { console.log(`  ✗ ${msg}${extra ? ` (${extra})` : ''}`); fail++; } };
  const W = join(ROOT, 'web');
  const uclPath = join(W, 'data', 'ucl.json');
  if (!existsSync(uclPath)) { console.log('  (沒有 ucl.json,略過)'); return 0; }
  const ucl = JSON.parse(readFileSync(uclPath, 'utf8'));
  const { uclResultsOf, uclDetails, UCL_RAW_DIR } = await import('./lib/ucl-details.mjs');
  const { bridgeTeams } = await import('./lib/adapters/fotmob-ucl.mjs');

  // ── 一、results 的形狀(抓取器與讀取器共用)──
  {
    const season = {
      label: '2099-00', availability: 'available',
      leagueMatches: [
        { id: 1, kickoff: '2099-09-08T19:00:00Z', stage: 'LEAGUE_STAGE', matchday: 1, played: true,
          home: { id: 11, name: 'A', fullName: 'A FC', code: 'AAA', league: 'pl' }, away: { id: 22, name: 'B', fullName: 'B SK', code: null, league: null }, final: [2, 1], pens: null },
        { id: 2, kickoff: '2099-10-01T19:00:00Z', stage: 'LEAGUE_STAGE', matchday: 2, played: false,
          home: { id: 22, name: 'B', fullName: 'B SK' }, away: { id: 11, name: 'A', fullName: 'A FC' }, final: null, pens: null },
      ],
      rounds: [{ stage: 'FINAL', ties: [{ legs: [
        { id: 3, kickoff: '2100-05-30T19:00:00Z', stage: 'FINAL', matchday: 1, played: true,
          home: { id: 11, name: 'A', fullName: 'A FC' }, away: { id: 22, name: 'B', fullName: 'B SK' }, final: [1, 1], et: [0, 0], pens: [4, 3] },
      ] }] }],
    };
    const rs = uclResultsOf(season);
    ok(rs.length === 3, 'results 同時收聯賽階段與淘汰賽(走整份,不列舉區塊)', `${rs.length} 場`);
    const r = rs.find(x => x.id === 1);
    ok(r && r.home === '11' && r.away === '22' && typeof r.home === 'string', '隊伍身分是 football-data id 字串', JSON.stringify(r));
    ok(r && r.fh === 2 && r.fa === 1 && r.played === true && r.date === '2099-09-08' && r.season === '2099-00', 'fh / fa / played / date / season 跟 results.json 同形');
    ok(r && r.homeCode === 'AAA' && r.awayCode === null && r.homeName === 'A' && r.awayFullName === 'B SK', '隊碼(有的才有)、名字與全名都帶出來');
    ok(r && r.pair === '11|22|2099-09-08', '配對鍵帶日期(主|客|日期)—— 同一組主客同一季會出現兩次(聯賽階段 + 淘汰賽)');
    {
      // 同一組主客兩場(聯賽階段 + 淘汰賽):鍵不能撞。2025-26 實際有 7 組,第一版用「主|客」當鍵,第二場被當成已快取跳過
      const twice = { ...season, rounds: [{ stage: 'LAST_16', ties: [{ legs: [
        { id: 9, kickoff: '2100-03-01T20:00:00Z', stage: 'LAST_16', matchday: 1, played: true,
          home: { id: 11, name: 'A', fullName: 'A FC' }, away: { id: 22, name: 'B', fullName: 'B SK' }, final: [0, 2] } ] }] }] };
      const keys = uclResultsOf(twice).map(x => `${x.season}|${x.pair}`);
      ok(new Set(keys).size === keys.length && keys.length === 3, '同一組主客兩場的鍵不撞', keys.join(' , '));
    }
    const { isShootoutShot, pairOf } = await import('./lib/matchstats.mjs');
    ok(isShootoutShot({ period: 'PenaltyShootout', min: 120, situation: 'Penalty' })
      && isShootoutShot({ min: 120, situation: 'Penalty' }, { pens: true }) && isShootoutShot({ min: 122, situation: 'Penalty' }, { pens: true })
      && !isShootoutShot({ min: 120, situation: 'Penalty' }) && !isShootoutShot({ min: 122, situation: 'RegularPlay' }, { pens: true })
      && !isShootoutShot({ min: 95, situation: 'Penalty' }, { pens: true }),
      'PK 大戰的十二碼:period 是 PenaltyShootout,或(舊 raw)這一場有踢 PK 而且分鐘 ≥ 120 的 Penalty;沒踢 PK 的場次不排');
    ok(pairOf({ home: 'ARS', away: 'CHE' }) === 'ARS|CHE' && pairOf({ home: '57', away: '78', pair: '57|78|2026-02-17' }) === '57|78|2026-02-17',
      'pairOf:三個聯賽退回主|客,歐冠用帶日期的 pair');
    ok(rs.find(x => x.id === 2)?.played === false, '未賽的場次 played false、比分 null');
    const f = rs.find(x => x.id === 3);
    ok(f && f.fh === 1 && f.fa === 1 && Array.isArray(f.pens), 'PK 場:比分讀 final(延長後平手),pens 另帶 —— 跟 FotMob 的 scoreStr 同一個語意');
    ok(uclResultsOf({ label: 'x', availability: 'draw-only', leagueMatches: [] }).length === 0, '只抽籤的賽季不產 results');
  }

  // ── 一、橋:FotMob 人工交付檔 ↔ ucl.json 的隊名,36/36 而且跟人工對照表一致 ──
  {
    const cur = (ucl.seasons ?? []).find(s => s.current && s.availability === 'available');
    const fmPath = cur ? join(ROOT, 'data', 'manual', `fotmob-ucl-${cur.label}.json`) : null;
    const idsPath = join(ROOT, 'data', 'manual', 'ucl-team-ids.json');
    if (!cur || !fmPath || !existsSync(fmPath)) {
      console.log('  · 本季沒有 FotMob 人工交付檔,橋的離線驗證略過(線上那條在抓取器的 log 裡)');
    } else {
      const fm = JSON.parse(readFileSync(fmPath, 'utf8'));
      const fmT = new Map(), fdT = new Map();
      for (const m of fm.matches ?? []) for (const s of ['home', 'away']) if (m[s]?.id != null) fmT.set(String(m[s].id), [m[s].name, m[s].shortName].filter(Boolean));
      for (const r of uclResultsOf(cur)) { fdT.set(r.home, [r.homeFullName, r.homeName].filter(Boolean)); fdT.set(r.away, [r.awayFullName, r.awayName].filter(Boolean)); }
      const { map, unmatched } = bridgeTeams(fmT, fdT);
      ok(fmT.size === fdT.size && map.size === fmT.size && unmatched.length === 0,
        `歐冠隊伍橋:FotMob ${fmT.size} 隊全部過得了橋(互為第一名)`, `配上 ${map.size}、過不了 ${unmatched.map(u => u.fotmob).join('、')}`);
      const uniq = new Set(map.values());
      ok(uniq.size === map.size, '橋是一對一(沒有兩支 FotMob 隊對到同一支 fd 隊)');
      if (existsSync(idsPath)) {
        const ids = JSON.parse(readFileSync(idsPath, 'utf8'));
        const overlap = (ids.teams ?? []).filter(t => map.has(String(t.fotmobId)));
        const bad = overlap.filter(t => String(map.get(String(t.fotmobId))) !== String(t.fdId));
        ok(overlap.length > 0 && bad.length === 0, `橋跟人工核過的 ucl-team-ids.json 一致(有交集 ${overlap.length} 隊)`,
          bad.map(t => `${t.fotmobName}:橋 ${map.get(String(t.fotmobId))} / 人工 ${t.fdId}`).join('、'));
      }
    }
  }

  // ── 抓取器:ucl 參數組、橋、不抓熱區、賽季守門、退回退避 ──
  {
    const src = readFileSync(join(ROOT, 'scripts', 'game', 'fetch-fotmob-epl.mjs'), 'utf8');
    ok(/ucl:\s*\{\s*id:\s*42,\s*ccode3:\s*null/.test(src), '抓取器有 ucl 參數組:id 42(allLeagues 目錄查到的)、不帶 ccode3');
    ok(/ucl: \{[^}]*heat: false/.test(src) && /LG\.heat !== false && rec\.heatmapUrl/.test(src), '歐冠不抓熱區圖(一場一個請求),而且是參數決定的');
    /* 熱區圖是第二個請求,一場的成本翻倍 —— 所以「有抓」的聯賽必須真的有人讀那份資料。
       2026-09-16 數出來英冠德義法各自 1,338 / 856 / 1,023 / 966 人裡有 tracking.heat 的是 0 人,
       已經花掉的請求:英冠 633 場裡 272 場、德義法各 27 / 40 / 36 場。
       兩邊都從實際的東西算,不列聯賽清單(「手寫的聯賽清單,加第五個聯賽時沒有人會記得回來改」)。
       **2026-09-25 起消費端只剩一個**:原本模擬遊玩也算一個(`GAME_LEAGUES` 那一條),而讀熱區的是
       退役的回合制播放 `duel-anim.js` —— 連續引擎一個字都沒讀,側寫也不再帶熱區。
       留著那一條豁免的話,哪天球員頁不畫熱區了,英超照樣靠「遊戲在讀」這個已經不成立的理由通過。 */
    {
      const lines = src.split('\n').filter(l => /^  \w+: \{ id: \d+/.test(l));
      const fetchesHeat = lines.filter(l => !/heat:\s*false/.test(l)).map(l => l.match(/^  (\w+):/)[1]);
      const readsHeat = k => {
        const f = k === 'pl' ? join(ROOT, 'web', 'data', 'players.json') : join(ROOT, 'web', 'data', 'leagues', k, 'players.json');
        if (!existsSync(f)) return false;
        const d = JSON.parse(readFileSync(f, 'utf8'));
        return (Array.isArray(d) ? d : d.players ?? []).some(x => x.tracking?.heat);
      };
      const orphan = fetchesHeat.filter(k => !readsHeat(k));
      ok(fetchesHeat.length > 0 && orphan.length === 0,
        `抓熱區圖的聯賽都真的有人讀那份資料(在抓的:${fetchesHeat.join('、')})`,
        `沒有任何消費端卻在抓(一場多花一個請求):${orphan.join('、')}`);
    }
    ok(/import \{ bridgeTeams \} from '\.\.\/lib\/adapters\/fotmob-ucl\.mjs'/.test(src) && /ucl-team-ids\.json/.test(src),
      '橋用 adapters/fotmob-ucl.mjs 的 bridgeTeams,而且拿人工對照表當守門');
    ok(/import \{ uclResultsOf, UCL_RAW_DIR \} from '\.\.\/lib\/ucl-details\.mjs'/.test(src), '賽果形狀跟 build 讀 raw 的是同一份(uclResultsOf)');
    ok(/selectedSeason/.test(src) && /不是要的/.test(src), '賽程端點的 selectedSeason 要驗(帶 season 參數會回最新那季)');
    ok(/RETRY_MS/.test(src) && /recentlyTried/.test(src), '退回過的場次有退避(比賽日迴圈每 2 分鐘叫一次)');
    ok(/import \{ pairOf, isShootoutShot \} from '\.\.\/lib\/matchstats\.mjs'/.test(src) && /store\.matches\[pairOf\(f\)\]/.test(src)
      && /const key = pairOf\(f\);/.test(src) && /byPair\.get\(`\$\{f\.home\}\|\$\{f\.away\}`\)/.test(src),
      '抓取器的快取鍵走 pairOf(歐冠帶日期),FotMob 賽程的查表仍是主|客');
    /* 改鍵的規則 2026-10-03 搬進 lib/pair-rekey.mjs(英冠的升級附加賽也要用,而且要拿捏造資料測 —— 行為由
       test-championship 第 3b 節驗);這裡守的是抓取器**兩個快取都在載入時走它**,少走一個的話逐人統計會留在舊鍵 */
    ok(/import \{ rekeyByPair \} from '\.\.\/lib\/pair-rekey\.mjs'/.test(src) && /rekeyByPair\(map, pairs, \{ addPair \}\)/.test(src)
      && /\[store\.matches, '逐場', true\]/.test(src) && /\[pstore\.matches, '逐人統計', false\]/.test(src),
      '舊格式(主|客)的紀錄在載入時就地改鍵(歐冠與英冠附加賽,逐場與逐人統計兩個快取都走 lib/pair-rekey.mjs)');
    ok(/byPair\.get\(k\)\.push\(/.test(src) && /cands\.find\(c => c\.date === f\.date\)/.test(src) && /remote\.missing/.test(src),
      'FotMob 賽程的查表一個鍵放一串,同一組主客多場時用日期挑(第一版後寫的蓋掉先寫的,13 場全部「日期不一致」)');
    ok(/const retryNow = process\.argv\.includes\('--retry'\)/.test(src) && /refresh \|\| retryNow \|\| !recentlyTried/.test(src)
      && /--retry/.test(readFileSync(join(ROOT, '..', '.github', 'workflows', 'ucl-backfill.yml'), 'utf8')),
      '手動回填帶 --retry,不理 30 分鐘的退避');
    ok(/period: s\.period \?\? null/.test(src) && /s\.type === 'Goal' && !isShootoutShot\(s, \{ pens: !!fixture\.pens \}\)/.test(src), '射門存 period,射門圖完整性不算 PK 大戰的球(有踢 PK 的場次才排)');
    ok(!/ccode3=\$\{LG\.ccode3\}&/.test(src), 'ccode3 沒有就不帶(以前寫死在網址裡)');
  }

  // ── 二、產物 ──
  const idxPath = join(W, 'data', 'ucl-details.json');
  const esIdxPath = join(W, 'data', 'leagues', 'es1', 'ucl-details.json');
  ok(existsSync(idxPath), 'ucl-details.json(索引)一定要在 —— 前端從 pl 載它,404 會讓整個盃賽頁載入失敗');
  if (existsSync(idxPath)) {
    const idx = JSON.parse(readFileSync(idxPath, 'utf8'));
    ok(idx.xg === 'shotmap' && typeof idx.xgNote === 'string', 'xG 只有一種算法:逐射門加總(索引講明)');
    ok(Array.isArray(idx.rejected) && Array.isArray(idx.incomplete), '拒收與不完整進產物(依設計不採用之後要留下紀錄)');
    ok(Array.isArray(idx.attempts) && idx.attempts.every(a => typeof a.key === 'string' && 'reason' in a), '抓取器層退回的場次(attempts)也進產物,而且有 key 與 reason —— 不然畫面只能把永遠抓不到的講成「還沒抓到」');
    ok(!JSON.stringify(idx).includes('builtAt'), '索引裡沒有 build 時間戳(兩個 build 要寫出同一份)');
    const byId = new Map();
    for (const m of uclSeasonMatches(ucl)) byId.set(String(m.id), m);
    const reports = Object.entries(idx.reports ?? {});
    let scoreOk = 0, fileOk = 0, xgOk = 0, keyOk = 0;
    for (const [id, r] of reports) {
      const m = byId.get(id);
      if (m && m.played && Array.isArray(m.final) && m.final[0] === r.score[0] && m.final[1] === r.score[1]
        && String(m.home.id) === r.home && String(m.away.id) === r.away) scoreOk++;
      const fp = join(W, 'data', 'ucl-details', r.season, `${id}.json`);
      if (!existsSync(fp)) continue;
      const rep = JSON.parse(readFileSync(fp, 'utf8'));
      fileOk++;
      if (rep.home === r.home && rep.away === r.away && rep.sides?.[r.home] && rep.sides?.[r.away] && rep.names?.[r.home] && rep.hs === r.score[0] && rep.as === r.score[1]) keyOk++;
      // 互射十二碼不算(跟產物同一條規則,pens 在報告上)
      const shots = (rep.advanced?.shots ?? []).filter(x => !(x.period === 'PenaltyShootout' || (x.period == null && rep.pens === true && Number(x.min) >= 120 && x.situation === 'Penalty')));
      const sum = code => Math.round(shots.filter(s => s.team === code).reduce((a, s) => a + (Number(s.xg) || 0), 0) * 100) / 100;
      const hx = rep.advanced?.teamStats?.[r.home]?.xG, ax = rep.advanced?.teamStats?.[r.away]?.xG;
      if (rep.shotmapComplete ? (hx === sum(r.home) && ax === sum(r.away) && rep.sides[r.home].xG === hx) : (hx === null && ax === null)) xgOk++;
    }
    console.log(`  · 歐冠賽後報告:索引 ${reports.length} 場・raw 快取 ${idx.cached ?? 0} 場・拒收 ${idx.rejected.length}・不完整 ${idx.incomplete.length}`
      + (reports.length ? '' : '(沙箱抓不到 FotMob;第一批要等 CI 跑過 game:fetch --league=ucl)'));
    ok(scoreOk === reports.length, '每一場報告的比分與主客都等於 ucl.json 那一場(football-data.org,獨立來源)', `${scoreOk}/${reports.length}`);
    ok(fileOk === reports.length, '索引裡每一場都有逐場檔', `${fileOk}/${reports.length}`);
    ok(keyOk === fileOk, '逐場檔的 home / away / sides / names 用同一組 fd id 鍵、比分跟索引一致', `${keyOk}/${fileOk}`);
    ok(xgOk === fileOk, 'xG:射門圖完整 → 兩隊都是逐射門加總(sides 與 teamStats 同一個數);不完整 → 兩隊都是 null', `${xgOk}/${fileOk}`);
    for (const r of idx.rejected) ok(typeof r.key === 'string' && typeof r.reason === 'string', `拒收紀錄有 key 與 reason:${r.key}`);
    const uclStore = join(ROOT, 'data', 'raw', UCL_RAW_DIR);
    if (existsSync(uclStore)) {
      /* raw 在的時候,能進報告的場次數要對得上:快取 − 拒收 − 不完整 = 報告。對不上代表有一場靜靜掉了 */
      ok(idx.cached - idx.rejected.length - idx.incomplete.length === idx.count,
        'raw 快取的每一場都有去處(報告 / 拒收 / 不完整),沒有靜靜掉隊的', `${idx.cached} − ${idx.rejected.length} − ${idx.incomplete.length} ≠ ${idx.count}`);
    }
    // 兩個聯賽的複本:結構一樣;內容不同只回報(兩條工作流寫入時間不同,跟 ucl.json 同一個規矩)
    ok(existsSync(esIdxPath), '西甲目錄也有 ucl-details.json(跨聯賽一份,兩個 build 各呼叫一次)');
    if (existsSync(esIdxPath)) {
      const es = JSON.parse(readFileSync(esIdxPath, 'utf8'));
      ok(JSON.stringify(Object.keys(idx).sort()) === JSON.stringify(Object.keys(es).sort()), '兩份索引的欄位結構一樣(不是各寫一份實作)');
      ok((idx.count ?? 0) >= (es.count ?? 0), '英超那份的報告數不比西甲少(完整管線最後寫的是它)', `pl ${idx.count} vs es1 ${es.count}`);
      if (readFileSync(idxPath, 'utf8') !== readFileSync(esIdxPath, 'utf8')) console.log('  · 兩份索引目前不同(兩條工作流寫入時間不同),只回報不擋');
      /* 逐場檔只放英超目錄:前端一律從 pl 載(renderPostMatch),es1 那份 26 MB 沒有任何人讀。
         索引仍然兩邊各一份(跨聯賽的產物要同一個函式產出)。 */
      const esDir = join(W, 'data', 'leagues', 'es1', 'ucl-details');
      const esFiles = existsSync(esDir) ? readdirSync(esDir).flatMap(sd => readdirSync(join(esDir, sd)).filter(f => /^\d+\.json$/.test(f))) : [];
      ok(esFiles.length === 0, '西甲目錄不放逐場檔(前端一律從 pl 載,那份沒有人讀)', `${esFiles.length} 個`);
      const view2 = readFileSync(join(W, 'assets', 'js', 'ucl-view.js'), 'utf8');
      ok(/C\.loadFrom\('pl', \[name\]\)/.test(view2), '逐場檔一律從 pl 目錄載');
    }
    // lib 自己跑一次要跟寫出來的索引一致(build 沒有另外加工)
    const again = uclDetails(ROOT, ucl);
    ok(JSON.stringify(again.index) === JSON.stringify(idx) || JSON.stringify({ ...again.index, retrievedAt: null }) === JSON.stringify({ ...idx, retrievedAt: null }),
      'build 寫出的索引就是 lib 算出來的(沒有另外加工)');
  }

  /* ── 盃賽賽後報告(2026-09-13)────────────────────────────────
     探測確認拿得到之後接線。這一節守四件跟歐冠不一樣的事(見 lib/cup-details.mjs 檔頭):
     身分(隊碼或 fm{FotMob id})、比分核對**不是獨立來源**、配對鍵是比賽 id、PK 互射要排掉。 */
  {
    const { cupResultsOf, cupDetails, readCupStore, cupTeamId, FOTMOB_CUP_DETAILS } = await import('./lib/cup-details.mjs');
    const idxPath = join(W, 'data', 'cup-details.json');
    ok(existsSync(idxPath), 'cup-details.json(索引)一定要在 —— 前端從 pl 載它,404 會讓整個盃賽頁載入失敗');
    const idx = existsSync(idxPath) ? JSON.parse(readFileSync(idxPath, 'utf8')) : null;
    if (idx) {
      /* 鐵則五的誠實話要在**產物**裡,不是前端寫死:盃賽的賽果本身就是 FotMob,
         所以比分核對是同一家供應商的一致性檢查。混成一句「已核對」就是抬高了它的份量。 */
      ok(idx.scoreCheck?.independent === false && typeof idx.scoreCheck?.note === 'string' && idx.scoreCheck.note.length > 20,
        '索引講明「比分核對不是獨立來源」並說出為什麼(盃賽賽果也來自 FotMob)');
      ok(idx.xg === 'shotmap' && typeof idx.xgNote === 'string', 'xG 只有一種算法(逐射門加總),說明在產物裡');

      const reports = Object.entries(idx.reports ?? {});
      let fileOk = 0, keyOk = 0, xgOk = 0, scoreOk = 0, pensOk = 0, sideOk = 0, viaLineup = 0;
      const cupsJson = JSON.parse(readFileSync(join(W, 'data', 'cups.json'), 'utf8'));
      const byId = new Map();
      for (const c of cupsJson.cups ?? []) for (const ss of c.seasons ?? []) for (const r of ss.rounds ?? []) for (const m of r.matches ?? []) byId.set(String(m.id), { cup: c.key, season: ss.label, m });
      for (const [id, r] of reports) {
        const src = byId.get(String(id));
        // 索引的比分、賽季與盃賽要對回 cups.json 那一場(抓錯場次就會在這裡露出來)
        if (src && src.cup === r.cup && src.season === r.season
          && Array.isArray(src.m.final) && src.m.final[0] === r.score[0] && src.m.final[1] === r.score[1]) scoreOk++;
        const fp = join(W, 'data', 'cup-details', r.cup, r.season, `${id}.json`);
        if (!existsSync(fp)) continue;
        fileOk++;
        const rep = JSON.parse(readFileSync(fp, 'utf8'));
        const ids = Object.keys(rep.names ?? {});
        // 身分:報告的 home / away 一定在 names 裡(前端用名字畫、用 id 查)
        if (ids.includes(rep.home) && ids.includes(rep.away) && ids.length === 2
          && rep.hs === r.score[0] && rep.as === r.score[1]) keyOk++;
        // xG:射門圖完整才有;不完整時兩隊都必須是 null(不退回供應商的球隊 xG 湊數)
        const xs = [rep.actual?.xGHome ?? null, rep.actual?.xGAway ?? null];
        if (rep.shotmapComplete === true ? xs.every(v => v != null) : xs.every(v => v == null)) xgOk++;
        // PK 場:比數要帶到報告(畫面要印「PK 4:2」,不是只印平手比分)
        if (!src?.m?.pens?.length || (Array.isArray(rep.pens) && rep.pens.length === 2)) pensOk++;
        /* 射門的隊伍(2026-10-03):每一腳都要落在兩隊之一 —— null 會被射門圖畫到客隊那一半(Macclesfield 三場就是這樣)。
           對不回的只准是讀取器記下來的那幾腳(shotTeamUnresolved),用名單對回的腳數要等於它自己的標記 */
        const sh = rep.advanced?.shots ?? [];
        const nulls = sh.filter(x => x.team !== rep.home && x.team !== rep.away).length;
        const via = sh.filter(x => x.teamFrom === 'lineup').length;
        viaLineup += via;
        if (nulls === (rep.advanced?.shotTeamUnresolved ?? 0) && via === (rep.advanced?.shotTeamFix?.repaired ?? 0)) sideOk++;
      }
      console.log(`  · 盃賽賽後報告:索引 ${reports.length} 場・raw 快取 ${idx.cached ?? 0} 場・拒收 ${idx.rejected.length}・不完整 ${idx.incomplete.length}`
        + (reports.length ? '' : '(沙箱抓不到 FotMob;第一批要等 cup-backfill 或部署跑過)'));
      ok(scoreOk === reports.length, '每一場報告的比分、賽季與盃賽都等於 cups.json 那一場', `${scoreOk}/${reports.length}`);
      ok(fileOk === reports.length, '索引裡每一場都有逐場檔', `${fileOk}/${reports.length}`);
      ok(keyOk === fileOk, '逐場檔的 home / away 都在 names 裡,而且比分跟索引一致', `${keyOk}/${fileOk}`);
      ok(xgOk === fileOk, 'xG:射門圖完整 → 有值;不完整 → null(一個聯賽一種算法)', `${xgOk}/${fileOk}`);
      ok(pensOk === fileOk, 'PK 場的比數有帶到報告(只印平手比分會把晉級講錯)', `${pensOk}/${fileOk}`);
      ok(sideOk === fileOk, '每一腳射門都落在兩隊之一;對不回的只有讀取器記下來的那幾腳,名單對回的腳數等於標記',
        `${sideOk}/${fileOk}・名單對回 ${viaLineup} 腳`);
      // 有 raw 的時候,每一場都要有去處:快取 − 拒收 − 不完整 = 報告
      if ((idx.cached ?? 0) > 0) {
        ok(idx.cached - idx.rejected.length - idx.incomplete.length === idx.count,
          'raw 快取的每一場都有去處(報告 / 拒收 / 不完整),沒有靜靜掉隊的',
          `${idx.cached} − ${idx.rejected.length} − ${idx.incomplete.length} ≠ ${idx.count}`);
      }
      /* lib 自己跑一次要跟寫出來的索引一致(build 沒有另外加工)。

         **比對時把 `retrievedAt` 拿掉**(2026-09-15,跟隔壁歐冠那一條同一個寫法):
         它是「raw 上一次抓到的時間」,抓取器每跑一次就會變。排程的資料更新 commit
         帶 `[skip ci]`,所以 raw 已經更新、產物還沒重建的狀態是**常態** ——
         嚴格比對在那個狀態下必紅,而紅的原因跟這條想守的事(build 有沒有另外加工)
         一點關係都沒有。CLAUDE.md 記過兩次同一件事:紅線只放在**資料**上,
         時間戳不當紅線(ucl.json 兩份複本那條、上游時差那條)。 */
      const again = cupDetails(ROOT).index;
      ok(JSON.stringify({ ...again, retrievedAt: null }) === JSON.stringify({ ...idx, retrievedAt: null }),
        'build 寫出的索引就是 lib 算出來的(沒有另外加工)');
    }

    /* ── 射門的隊伍用同一場的名單對回(repairShotTeams,2026-10-03)──────────
       真資料裡只有足總盃 Macclesfield 三場走得到這條路,而且那三場剛好每一腳都對得回 ——
       「同名在兩隊」「核對不過」「烏龍球算在射手那一隊」「PK 大戰不算」都碰不到,所以拿捏造的一場逐條驗 */
    {
      const { repairShotTeams } = await import('./lib/matchstats.mjs');
      const base = () => ({
        home: 'AAA', away: 'BBB',
        lineups: { AAA: { xi: [{ name: 'Ann' }, { name: 'Bea' }], bench: [{ name: 'Cid' }] }, BBB: { xi: [{ name: 'Dan' }, { name: 'Eve' }], bench: [] } },
        teamStats: { AAA: { shots: 2 }, BBB: { shots: 1 } },
        shots: [
          { player: 'Ann', team: null, min: 10 }, { player: 'Cid', team: null, min: 50 },
          { player: 'Dan', team: 'BBB', min: 30 },
          { player: 'Bea', team: null, min: 70, ownGoal: true },   // 烏龍球:算在射手那一隊、不算進射門數
        ],
      });
      const r1 = repairShotTeams(base());
      ok(r1.repaired === 3 && r1.unresolved === 0 && r1.shots.filter(x => x.teamFrom === 'lineup').map(x => x.team).join(',') === 'AAA,AAA,AAA'
        && r1.shots[2].teamFrom === undefined,
        '名單對回:射手只在一隊的名單 → 那一隊(烏龍球也是射手那一隊),原本有隊伍的那一腳不動也不標');
      const amb = base(); amb.lineups.BBB.bench.push({ name: 'Cid' });
      const r2 = repairShotTeams(amb);
      ok(r2.repaired === 0 && r2.unresolved === 3 && r2.shots.every((x, i) => x === amb.shots[i]),
        '同名在兩隊的名單 → 整場一腳都不改(不挑對得上的那幾腳用)');
      /* 上一條其實被核對那一道蘊含了(對不回的那一腳會讓逐隊射門數少 1),拿掉「整場不改」它照樣綠 ——
         所以補一個**只有**那一道擋得住的:對不回的是烏龍球(不算射門數,核對照樣過) */
      const ambOg = base(); ambOg.lineups.BBB.bench.push({ name: 'Bea' });
      const r2b = repairShotTeams(ambOg);
      ok(r2b.repaired === 0 && r2b.unresolved === 3 && r2b.shots.every((x, i) => x === ambOg.shots[i]),
        '對不回的只有烏龍球那一腳(射門數照樣對得上)→ 仍然整場不改');
      const bad = base(); bad.teamStats.AAA.shots = 3;
      const r3 = repairShotTeams(bad);
      ok(r3.repaired === 0 && r3.unresolved === 3, '對回之後逐隊射門數跟球隊統計對不上 → 整場不改');
      const noStats = base(); delete noStats.teamStats.BBB;
      ok(repairShotTeams(noStats).repaired === 0, '沒有球隊統計可以核對 → 不改(核對不了不等於核對過)');
      const so = base(); so.shots.push({ player: 'Eve', team: null, min: 121, situation: 'Penalty' });
      ok(repairShotTeams(so, { pens: true }).repaired === 4 && repairShotTeams(so, { pens: false }).repaired === 0,
        'PK 大戰的十二碼照樣對回隊伍、但不算進核對的射門數(沒踢 PK 的場次它就是一腳射門,核對不過)');
      const clean = base(); clean.shots = clean.shots.map(x => ({ ...x, team: x.team ?? 'AAA' }));
      const r6 = repairShotTeams(clean);
      ok(r6.shots === clean.shots && r6.repaired === 0 && r6.unresolved === 0, '射門都有隊伍的場次原樣回傳(同一個陣列)');
    }

    /* ── 盃賽球員榜(2026-09-15)──────────────────────────────
       逐場的逐人統計累加(跟歐冠 / 英冠共用 lib/season-players.mjs)。這一節守的是
       **這個賽事跟聯賽不一樣的三件事**,不是重驗累加器本身(那在英冠那一節與單元測試裡):
         1. 互射十二碼不可以算進進球(盃賽 PK 多,而射門圖是**會**列互射的)
         2. 涵蓋率要進產物 —— 低分級的場次供應商常常沒給逐人統計,不講的話讀者會以為全涵蓋
         3. 評分榜的門檻要比聯賽高,而且門檻要跟標題一致 */
    {
      const idxP = existsSync(idxPath) ? JSON.parse(readFileSync(idxPath, 'utf8')) : null;
      const players = idxP?.players ?? {};
      const seasons = Object.entries(players).flatMap(([cup, ss]) => Object.entries(ss).map(([season, p]) => ({ cup, season, p })));
      ok(seasons.length > 0, '盃賽索引帶球員榜(逐場逐人統計累加)', `${seasons.length} 個盃賽賽季`);
      ok(seasons.every(({ p }) => p.reconciled > 0 && p.reconciled <= p.withPlayers && p.withPlayers <= p.matches),
        '計數自己不矛盾:對回比分 ≤ 有逐人統計 ≤ 總場次',
        seasons.map(({ cup, season, p }) => `${cup} ${season} ${p.reconciled}/${p.withPlayers}/${p.matches}`).join('・'));
      /* 涵蓋率是**照實回報**不是紅線:足總盃低分級的場次本來就沒有逐人統計,
         把它寫成「一定要全涵蓋」的話,補不齊的那一天這條會紅在一件不是 bug 的事上。 */
      ok(seasons.every(({ p }) => Number.isFinite(p.noPlayerData) && Array.isArray(p.mismatched)),
        '沒有逐人統計的場次與對不上的場次都記在產物裡(依設計不計之後要留下紀錄)',
        seasons.map(({ cup, season, p }) => `${cup} ${season} 缺 ${p.noPlayerData}・對不上 ${p.mismatched.length}`).join('・'));
      ok(seasons.every(({ p }) => p.ratingMin >= 3
        && p.boards.every(b2 => !b2.minMatches || new RegExp(`出賽 ≥ ${b2.minMatches} 場`).test(b2.zh))),
        '評分榜的門檻比聯賽高(淘汰制),而且門檻跟榜的標題一致');
      ok(seasons.every(({ p }) => p.boards.length >= 4 && p.boards.every(b2 => b2.rows.length > 0 && b2.pool > 0)),
        '每一張榜都有母體人數與名次(母體要標,不然讀者會以為是完整名單)');
      /* **互射十二碼不算進球。** 這是盃賽特有的風險:射門圖會列互射(歐冠決賽那條坑),
         所以要確認球員的進球**不是**從射門圖來的。驗法:踢過 PK 的場次照樣對得回
         正規 + 延長的比分 —— 互射有被算進去的話那些場次會整批對不上。 */
      {
        const { cupResultsOf: cr, readCupStore: rs, FOTMOB_CUP_DETAILS: CUPS } = await import('./lib/cup-details.mjs');
        const { loadFotmobMatchStats: lf } = await import('./lib/matchstats.mjs');
        let pens = 0, pensOk = 0;
        for (const cup of CUPS) {
          const store = rs(ROOT, cup.key);
          if (!store) continue;
          const st = lf(ROOT, { results: cr(store, []), rawDir: cup.rawDir });
          for (const m of Object.values(st.matches)) {
            if (!m.pens || !m.players) continue;
            const has = Object.values(m.players).some(l => l?.some(p2 => Number.isFinite(p2.minutes) && p2.minutes > 0));
            if (!has) continue;
            pens++;
            const pg = t => (m.players[t] ?? []).reduce((x, p2) => x + (p2.goals?.total ?? 0), 0);
            const og = t => (m.events ?? []).filter(e => e.type === 'Goal' && (e.ownGoal || e.detail === 'Own Goal') && String(e.team) !== String(t)).length;
            if (pg(m.home) + og(m.home) === m.score[0] && pg(m.away) + og(m.away) === m.score[1]) pensOk++;
          }
        }
        ok(pens > 10 && pensOk === pens,
          '踢過 PK 的場次照樣對得回正規 + 延長的比分(互射十二碼沒有被算成進球)', `${pensOk}/${pens} 場`);
      }
      /* 畫面要講的三句話(盃賽的核對不是獨立來源 —— 不可以跟三個聯賽混成一句「已核對」) */
      const cupsPg = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-cups.js'), 'utf8');
      ok(/function cupLeaderBoards/.test(cupsPg) && /同一家供應商/.test(cupsPg)
        && /有逐人統計/.test(cupsPg) && /互射十二碼不算進球/.test(cupsPg),
        '盃賽頁的球員榜把涵蓋率、同一家供應商的核對、互射不算進球都寫在畫面上');
      /* 模組層的 const 要宣告在最上面(球員頁那一輪踩過暫時死區) */
      ok(cupsPg.indexOf('let CUP_PLAYERS') < cupsPg.indexOf('function cupLeaderBoards'),
        '盃賽頁的球員榜狀態宣告在模組最上面(const 不像函式宣告會提升)');
    }

    /* 報告的最低要求:盃賽三塊,聯賽與歐冠仍然五塊。
       足總盃前兩輪有 42 場上游只缺逐人那兩塊 —— 照五塊的契約會把有的四塊也丟掉,
       而那是「鐵則三被反過來用」:不要留空欄位,不等於把有的欄位也扔了。 */
    {
      const rep = readFileSync(join(ROOT, 'scripts', 'lib', 'postmatch-report.mjs'), 'utf8');
      ok(/export const FULL_COVERAGE = \['teamStatistics', 'playerStatistics', 'ratings', 'events', 'lineups'\]/.test(rep)
        && /require: need = FULL_COVERAGE/.test(rep),
        '報告的最低要求可以由呼叫端給,預設仍是五塊(聯賽與歐冠的契約沒有變)');
      const cupLib = readFileSync(join(ROOT, 'scripts', 'lib', 'cup-details.mjs'), 'utf8');
      ok(/const CUP_REQUIRED = \['teamStatistics', 'events', 'lineups'\]/.test(cupLib)
        && /require: CUP_REQUIRED/.test(cupLib),
        '盃賽放寬到三塊(球隊統計 + 事件 + 名單),缺的那幾塊另外記');
      const idx2 = existsSync(idxPath) ? JSON.parse(readFileSync(idxPath, 'utf8')) : null;
      const partials = Object.entries(idx2?.reports ?? {}).filter(([, r]) => r.partial);
      if (partials.length) {
        // 缺塊的報告:索引與逐場檔都要記著缺了什麼,而且三塊必要的都在
        let okPartial = 0;
        for (const [id, r] of partials) {
          const f = JSON.parse(readFileSync(join(W, 'data', 'cup-details', r.cup, r.season, `${id}.json`), 'utf8'));
          const cov = f.advanced?.coverage ?? {};
          if (Array.isArray(f.partial) && f.partial.length === r.partial.length
            && cov.teamStatistics && cov.events && cov.lineups) okPartial++;
        }
        ok(okPartial === partials.length,
          '缺塊的報告:partial 記在索引與逐場檔,而且三塊必要的資料都在', `${okPartial}/${partials.length}`);
        console.log(`  · 缺塊的報告 ${partials.length} 場(全部只缺逐人那兩塊);畫面印「上游這一場沒有…」`);
      }
      const cm = readFileSync(join(W, 'assets', 'js', 'page-cup-match.js'), 'utf8');
      ok(/rep\.partial \?\? \[\]/.test(cm), '單場頁把缺了哪幾塊印出來(不是讓讀者自己發現少了卡)');
      ok(/details\?\.rejected \?\? \[\]/.test(cm),
        '讀取器退回的場次也認得出來 —— 「還沒抓到」會再來,「上游沒有」不會,兩種不能混');
    }

    /* 一張只有標題的空卡比不畫更糟(鐵則三)。那 36 場既沒有供應商評分、
       也沒有 FPL 表現分(FPL 只涵蓋英超聯賽),本場最佳就畫成一行字。 */
    {
      const core2 = readFileSync(join(W, 'assets', 'js', 'core.js'), 'utf8');
      ok(/if \(!rated && !fplBest\) return '';/.test(core2),
        '本場最佳:沒有評分也沒有 FPL 表現分時整張卡不畫');
      const ms = readFileSync(join(ROOT, 'scripts', 'lib', 'matchstats.mjs'), 'utf8');
      /* 空的射門圖不算完整:0-0 又沒有任何射門時 `0 === 0` 也成立,
         於是索引說「完整」、畫面不印警語,而 xG 仍然是 null —— 兩個欄位自己矛盾。 */
      ok(/shotmapComplete: \(m\.shots \?\? \[\]\)\.length > 0 && shotGoals === truth\[0\] \+ truth\[1\]/.test(ms),
        '射門圖「完整」的前提是有射門(空的射門圖在 0-0 場次會假性通過)');
    }

    /* 配對鍵:**比賽 id**,不是「主|客」。盃賽有重賽,同一季同一組主客可能踢兩次 ——
       英冠附加賽與歐冠那兩條坑的盃賽版。唯一性在這裡真的數一次。 */
    for (const cup of FOTMOB_CUP_DETAILS) {
      const store = readCupStore(ROOT, cup.key);
      if (!store) continue;
      const rows = cupResultsOf(store);
      const pairIsId = rows.every(r => r.pair === r.id && r.pair === String(r.matchId));
      const keys = rows.map(r => `${r.season}|${r.pair}`);
      ok(pairIsId, `${cup.zh} 的配對鍵就是比賽 id(盃賽有重賽,主|客 不唯一)`);
      ok(new Set(keys).size === keys.length, `${cup.zh} 的鍵沒有重複`, `${keys.length - new Set(keys).size} 組撞鍵`);
      // 身分:有隊碼用隊碼,沒有就 fm{id} —— 不替第三、四級球隊編一個隊碼(鐵則三)
      const ids = new Set(rows.flatMap(r => [r.home, r.away]));
      ok([...ids].every(x => /^[A-Z]{3}$/.test(x) || /^fm\d+$/.test(x)),
        `${cup.zh} 的隊伍身分只有兩種形狀(隊碼 或 fm+FotMob id)`);
      const pairSame = rows.filter(r => r.homeCode && r.awayCode).length;
      if (rows.length) console.log(`  · ${cup.zh}:${rows.length} 場・已完賽 ${rows.filter(r => r.played).length}`
        + `・兩隊都有隊碼 ${pairSame} 場・用 fm id 的隊 ${[...ids].filter(x => x.startsWith('fm')).length} 支`);
    }
    ok(typeof cupTeamId({ code: 'CHE' }) === 'string' && cupTeamId({ code: 'CHE' }) === 'CHE'
      && cupTeamId({ sourceId: 8351 }) === 'fm8351' && cupTeamId({}) === null,
      'cupTeamId:有隊碼用隊碼、沒有就 fm+id、兩者都沒有回 null');

    // 抓取器跟 build 共用同一個 results 轉換(各寫一份 → 鍵對不上 → 「抓了卻沒有報告」)
    const fetcher = readFileSync(join(ROOT, 'scripts', 'game', 'fetch-fotmob-epl.mjs'), 'utf8');
    ok(/import \{ cupResultsOf, readCupStore \} from '\.\.\/lib\/cup-details\.mjs'/.test(fetcher),
      '抓取器的盃賽賽果走 lib/cup-details 的 cupResultsOf(跟 build 同一份)');
    ok(/facup: \{ id: 132/.test(fetcher) && /eflcup: \{ id: 133/.test(fetcher),
      '盃賽是同一支抓取器的第五、六組參數(不另寫一支)');
    ok(/const byPair = LG\.cup \? null : await leagueIndex/.test(fetcher),
      '盃賽不打賽程端點(matchId 在賽程快取裡就有,少一個請求也少一次隊名對照的風險)');
    /* 歐冠的賽果從 raw 讀(2026-11-05):web/data/ucl.json 是上一次 build 的產物,而部署裡抓取排在 build 之前 ——
       讀它的話歐冠比賽夜的隔天早上看不到昨晚那幾場,「累計涵蓋已完賽的每一場」紅、部署被擋(11-04、11-05)。 */
    {
      const f = fetcher.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      const body = f.slice(f.indexOf('async function uclResults('), f.indexOf('\n}\n', f.indexOf('async function uclResults(')));
      ok(/loadUclSeasons\(ROOT, await uclIdentitySources\(ROOT\)\)/.test(body),
        '歐冠逐場抓取器的賽果走 build 同一支 loadUclSeasons(讀 data/raw/football-data,不讀上一次 build 的產物)');
      ok(!/'web', 'data', 'ucl\.json'/.test(f), '歐冠逐場抓取器不讀 web/data/ucl.json');
    }
    /* 六個聯賽:抓取器的「已完賽」用這一次部署的 FotMob 賽程快取補(2026-11-05;產物從 10-28 起不再更新,
       抓取器整整一週看不到新場次)。規則在 lib/fresh-played.mjs,這裡守規則本身與「真的有接上」。 */
    {
      const { markFinishedFromFixtures: mark } = await import('./lib/fresh-played.mjs');
      const res = [{ season: '2026-27', home: 'AAA', away: 'BBB', played: true, fh: 1, fa: 0, date: '2026-10-01' }];
      const fx = (home, away, date, extra = {}) => ({ home, away, date, finished: true, cancelled: false, score: [2, 1], ...extra });
      const sc = { season: '2026-27', matches: [
        fx('AAA', 'BBB', '2026-10-01'),                       // 產物已經有 → 不補
        fx('CCC', 'DDD', '2026-11-01'),                       // 產物沒有、已完賽 → 補
        fx('EEE', 'FFF', '2026-11-09'),                       // 還沒到 today → 不補
        fx('GGG', 'HHH', '2026-11-01', { finished: false }), // 沒踢完 → 不補
        fx('III', 'JJJ', '2026-11-01', { cancelled: true }), // 取消 → 不補
        fx('KKK', 'LLL', '2026-05-10'), fx('KKK', 'LLL', '2026-05-20'),   // 同一組主客兩場(附加賽)→ 分不出,不補
      ] };
      const o = mark(res, sc, { season: '2026-27', today: '2026-11-05' });
      ok(o.marked.length === 1 && o.marked[0].key === 'CCC|DDD' && o.results.length === 2
        && o.results[1].played && o.results[1].fh === 2 && o.results[1].playedFrom === 'fotmob-fixtures',
        '抓取器補列:只補「FotMob 已完賽、產物沒有」的那一場,比分取 FotMob、標出處', JSON.stringify(o.marked));
      ok(o.skipped.length === 1 && o.skipped[0].key === 'KKK|LLL', '同一組主客 FotMob 有兩場已完賽(附加賽撞鍵)→ 不補、記在 skipped');
      ok(mark(res, { ...sc, season: '2025-26' }, { season: '2026-27', today: '2026-11-05' }).results === res, '賽程快取不是同一季 → 原樣不動');
      const f = fetcher.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      ok(/if \(LG\.results\) \{[\s\S]{0,200}markFinishedFromFixtures\(results, await read\(join\(DIR, 'scores\.json'\)\)/.test(f),
        '六個聯賽的逐場抓取器把這一次部署的 FotMob 賽程快取接進「已完賽」(不是只讀上一次的產物)');
      {
        const lf = readFileSync(join(ROOT, 'scripts', 'fetch-laliga-fotmob.mjs'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
        ok(/fixtures = fixtures\.map\(f => \{\s*if \(f\.played\) return f;\s*const sc = freshScore\.get/.test(lf) && lf.indexOf('fixtures = fixtures.map') < lf.indexOf('const pending = fixtures.filter'),
          '西甲賽後抓取器:產物還是「未賽」而這一次部署的逐場資料說踢完的,照逐場資料算已完賽(在挑待補之前)');
      }
      /* 比賽夜迴圈的進場判斷:開球時間用 FotMob 賽程快取覆蓋(倉庫裡的 fixtures.json 停在 10-28,西甲 11 月 30 場沒有開球時間)。 */
      {
        const { withFreshKickoffs: wk } = await import('./lib/fresh-played.mjs');
        const fxs = [
          { home: 'AAA', away: 'BBB', date: '2026-11-07', kickoff: null, played: false },
          { home: 'CCC', away: 'DDD', date: '2026-11-07', kickoff: '2026-11-07T12:00:00Z', played: false },
          { home: 'EEE', away: 'FFF', date: '2026-05-10', kickoff: null, played: false, pair: 'EEE|FFF|2026-05-10' },
          { home: 'GGG', away: 'HHH', date: '2026-11-07', kickoff: null, played: false },
        ];
        const sc = { matches: [
          { home: 'AAA', away: 'BBB', utcTime: '2026-11-07T20:00:00Z', date: '2026-11-07', finished: false },
          { home: 'CCC', away: 'DDD', utcTime: '2026-11-07T15:00:00Z', date: '2026-11-07', finished: true },
          { home: 'EEE', away: 'FFF', utcTime: '2026-05-10T14:00:00Z', date: '2026-05-10' }, { home: 'EEE', away: 'FFF', utcTime: '2026-01-10T14:00:00Z', date: '2026-01-10' },
          { home: 'GGG', away: 'HHH', utcTime: '2026-05-10T14:00:00Z', date: '2026-05-10' }, { home: 'GGG', away: 'HHH', utcTime: '2026-01-10T14:00:00Z', date: '2026-01-10' },
        ] };
        const o = wk(fxs, sc).fixtures;
        ok(o[0].kickoff === '2026-11-07T20:00:00Z' && o[1].kickoff === '2026-11-07T15:00:00Z' && o[1].played === true,
          '進場判斷的開球時間:產物沒有的補上、改了的換掉、踢完的標已完賽(來源是部署回寫的 FotMob 賽程快取)');
        ok(o[2].kickoff === '2026-05-10T14:00:00Z' && o[3].kickoff === null,
          '進場判斷的開球時間:附加賽照同一天配,一組主客有兩場而沒有日期可配的不碰');
        const { liveWindow } = await import('./live-window.mjs');
        for (const [lg, dir] of [['pl', 'fotmob-epl'], ['es1', 'fotmob-la-liga'], ['en2', 'fotmob-championship'], ['de1', 'fotmob-bundesliga'], ['it1', 'fotmob-serie-a'], ['fr1', 'fotmob-ligue-1']]) {
          const sp = join(ROOT, 'data', 'raw', dir, 'scores.json');
          if (!existsSync(sp)) continue;
          const scj = JSON.parse(readFileSync(sp, 'utf8'));
          const cnt = new Map();
          for (const m of scj.matches ?? []) cnt.set(`${m.home}|${m.away}`, (cnt.get(`${m.home}|${m.away}`) ?? 0) + 1);
          const next = (scj.matches ?? []).filter(m => !m.finished && !m.cancelled && m.utcTime && cnt.get(`${m.home}|${m.away}`) === 1
            && Date.parse(m.utcTime) > Date.parse(scj.fetchedAt ?? '')).sort((a, b) => a.utcTime.localeCompare(b.utcTime))[0];
          if (!next) continue;
          /* 快取過期就只回報(2026-12-05):FotMob 從 12-02 起每個端點都回 401,賽程快取停在 12-01 —— 它的「下一場」(COV–IPS)
             早就踢完了,站上別的來源知道,進場判斷看的是真正的下一場,這條就紅,部署連四天被擋、整站凍結。
             這條守的是「快取說要開賽了,迴圈會進場」,前提是快取還新;快取的下一場已經在現在之前,那是上游抓不到的事,
             不是本站算錯(「上游時差寫成 CI 紅線」那條坑)。 */
          if (Date.parse(next.utcTime) + 10 * 60e3 < Date.now()) {
            console.log(`  · ${lg}:FotMob 賽程快取過期(抓取於 ${scj.fetchedAt ?? '不明'},它的下一場 ${next.date} ${next.home}–${next.away} 已經過了),進場判斷這一條略過`);
            continue;
          }
          const w = liveWindow(Date.parse(next.utcTime) + 10 * 60e3, lg);
          ok(w.active === true, `${lg}:FotMob 賽程快取裡的下一場(${next.date} ${next.home}–${next.away})開賽 10 分鐘時,比賽夜迴圈會進場`, w.reason);
        }
      }
      /* 真資料守門:FotMob 說踢完超過 48 小時、逐場快取既沒有它也**從來沒試過**它 → 抓取器根本沒看到那一場(就是 10-28 起那一週)。
         試過而退回的(例如日期不一致)只回報 —— 那是另一件事,不是這一條要守的。時間以賽程快取抓的時間為準,不是跑測試的那一刻。 */
      for (const [lg, dir] of [['pl', 'fotmob-epl'], ['es1', 'fotmob-la-liga'], ['en2', 'fotmob-championship'], ['de1', 'fotmob-bundesliga'], ['it1', 'fotmob-serie-a'], ['fr1', 'fotmob-ligue-1']]) {
        const sp = join(ROOT, 'data', 'raw', dir, 'scores.json');
        if (!existsSync(sp)) continue;
        const scj = JSON.parse(readFileSync(sp, 'utf8'));
        const gp = join(ROOT, 'data', 'raw', dir, `${scj.season}-game-details.json`);
        if (!existsSync(gp)) continue;
        const store = JSON.parse(readFileSync(gp, 'utf8'));
        const ref = Date.parse(scj.fetchedAt ?? '');
        const keys = new Set([...Object.keys(store.matches ?? {}), ...Object.keys(store.attempts ?? {}), ...Object.keys(store.deferred ?? {})]);
        const hasKey = m => keys.has(`${m.home}|${m.away}`) || keys.has(`${m.home}|${m.away}|${m.date}`);
        const old = (scj.matches ?? []).filter(m => m.finished && !m.cancelled && Date.parse(m.utcTime ?? m.date) < ref - 48 * 3600e3);
        const never = old.filter(m => !hasKey(m));
        const tried = Object.keys(store.attempts ?? {}).length;
        const deferred = Object.keys(store.deferred ?? {}).length;
        ok(never.length === 0, `${lg}:FotMob 說踢完超過 48 小時的場次,逐場抓取器都看過(有快取、試過、或這一輪排隊中)`,
          `${never.length} / ${old.length} 場從沒看過:${never.slice(0, 4).map(m => `${m.date} ${m.home}–${m.away}`).join('、')}${tried ? `;另有 ${tried} 場試過退回(只回報)` : ''}${deferred ? `;${deferred} 場這一輪沒輪到(只回報)` : ''}`);
      }
    }

    // 前端:入口條件是「有報告」,報告卡片用共用的那一份,而且不自己長出「賽前分析」
    const strip2 = x => x.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const cupsSrc = readFileSync(join(W, 'assets', 'js', 'page-cups.js'), 'utf8');
    const cmSrc = readFileSync(join(W, 'assets', 'js', 'page-cup-match.js'), 'utf8');
    ok(/CUP_REPORTS\[String\(m\.id\)\]/.test(cupsSrc) && /C\.link\('cup-match', \{ id: m\.id \}\)/.test(cupsSrc),
      '清單裡的「賽後 →」只在索引有這一場時出現(按鈕的條件是有東西可看)');
    ok(!/只有賽果/.test(strip2(cupsSrc)), '盃賽頁不再寫「這一頁只有賽果」(2026-09-13 起有賽後報告)');
    ok(/C\.matchReportCards\(rep, \{ order: POST_ORDER \}\)/.test(cmSrc),
      '盃賽單場頁用 core.js 的 matchReportCards(不自己畫一份報告)');
    ok(/details\?\.xgNote/.test(cmSrc) && /scoreCheck\?\.independent === false/.test(cmSrc),
      'xG 的說明與「核對不是獨立來源」那句都從產物讀,不在前端寫死');
    ok(!/賽前/.test(strip2(cmSrc).replace(/賽前[^。]*沒有|沒有[^。]*賽前/g, '')),
      '盃賽單場頁沒有賽前勝率區塊(盃賽沒有通過回測的模型,憑空給就是編數字)');
    ok(/C\.loadFrom\('pl', \[name\]\)/.test(cmSrc) && /cup-details\/\$\{idx\.cup\}\/\$\{idx\.season\}\/\$\{id\}/.test(cmSrc),
      '逐場報告懶載入(一場一檔,從 pl 目錄)');
  }

  // ── 三、入口與前端 ──
  {
    const view = readFileSync(join(W, 'assets', 'js', 'ucl-view.js'), 'utf8');
    const cups = readFileSync(join(W, 'assets', 'js', 'page-cups.js'), 'utf8');
    const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    ok(/const expandable = m => \(m\?\.played \? !!detailOf\(m\) : \(comparable\(m\) \|\| !!predOf\(m\)\)\)/.test(view),
      '展開鈕的條件:已完賽看有沒有報告、未賽看有沒有對比或預測 —— 不再是 `!m.played && …`');
    ok(!/!m\?\.played && \(comparable/.test(strip(view)), '舊的 `!m.played && (comparable…)` 條件已經不在程式裡(註解不算)');
    /* 2026-09-13:清單裡不再展開,按鈕變成連到單場頁的連結(量過:展開四場 31.7 個螢幕)。
       單場頁在**所有賽季的聯賽階段 + 淘汰賽**裡用 id 找場次 —— 只找聯賽階段的話,
       淘汰賽那些會變成「連結在但點進去說找不到」。 */
    ok(/const uclAllMatches = s => allMatchesOf\(s\)/.test(view)
      && /uclAllMatches\(s\)\.find\(m => String\(m\.id\) === String\(id\)\)/.test(readFileSync(join(W, 'assets', 'js', 'page-ucl-match.js'), 'utf8')),
      '單場頁用 id 在聯賽階段 + 淘汰賽裡找(兩邊都涵蓋)');
    ok((view.match(/\$\{expandBtn\(m\)\}/g) ?? []).length >= 2,
      '聯賽階段賽程列與淘汰賽回合列都用同一份 expandBtn(各寫一份的話淘汰賽會少掉某一種鈕)');
    ok(/kind === 'post'\) await renderUclPost\(slot, match\)/.test(readFileSync(join(W, 'assets', 'js', 'page-ucl-match.js'), 'utf8')),
      '單場頁依種類分流:賽後報告 / 賽前對比');
    ok(/C\.matchReportCards\(rep, \{ order: POST_ORDER \}\)/.test(view), '賽後區塊沿用 core.js 的 matchReportCards(三個聯賽的單場頁同一套)');
    ok(/C\.loadFrom\('pl', \[name\]\)/.test(view) && /ucl-details\/\$\{idx\.season\}\/\$\{m\.id\}/.test(view), '逐場報告懶載入(一場一檔,從 pl 目錄)');
    ok(/C\.registerTeams\(\[entry\(m\.home, 0\), entry\(m\.away, 1\)\]\)/.test(view) && /NEUTRAL/.test(view),
      '畫之前把兩隊(fd id)登錄進隊伍註冊表;本站沒有的球隊用中性色,不編隊色');
    ok(/details\?\.xgNote/.test(view), '面板上 xG 的說明從索引讀,不在前端寫死');
    ok(/mine\(details\.attempts\)/.test(view) && /抓取器退回的/.test(view), '涵蓋率那段把缺的場次分成拒收 / 不完整 / 抓取器退回 / 還沒抓到四種講');
    ok(!/這一頁沒有勝率預測/.test(strip(view)), '歐冠頁不再寫「這一頁沒有勝率預測」(階段 C 之後就是假的)');
    ok(/'ucl-details'/.test(cups) && /uclDetails: shared\['ucl-details'\]/.test(cups), '盃賽頁載入索引並傳給 ucl-view');
    // core.js 陣容卡那句話要看報告是哪條路建的(m.source),不能看 advanced 是誰
    const core = readFileSync(join(W, 'assets', 'js', 'core.js'), 'utf8');
    ok(!/本站只做英超與西甲/.test(strip(view)), '歐冠頁的涵蓋率那段不再寫「本站只做英超與西甲」(英冠也是本站的聯賽)');
    /* 「只有一個」那句寫死在畫面上,第三次:盃賽頁**頁首**寫著「三個賽事都沒有勝率預測」,
       而同一頁的歐冠分頁掛著上百場勝率。歐冠那句改成從 ucl-elo 的場數來;
       字面那句只准留在「一場預測都沒有」的分支裡(回測沒過時它是真的)。 */
    ok(/\$\{uclPred\s*\?/.test(cups) && /:\s*`\$\{uclOnly \? '歐冠' : '三個賽事都'\}<b>沒有勝率預測<\/b>/.test(cups)
      && (strip(cups).match(/'三個賽事都'\}<b>沒有勝率預測/g) ?? []).length === 1,
      '盃賽頁頁首的「沒有勝率預測」只在歐冠一場預測都沒有時才印,有預測時印場數(從 ucl-elo 讀)');
    // 頁尾署名:跨聯賽的頁要講自己的來源,不是目前聯賽的 meta.sources(那是英超的 FPL、pulselive)
    ok(/export function foot\(meta, \{ sources = null \} = \{\}\)/.test(core) && /C\.foot\(meta, \{ sources: cupSources \}\)/.test(cups),
      '盃賽頁的頁尾來源從產物的 sources 讀(core.foot 接受覆蓋清單)');
    const srcOf = f => { try { return JSON.parse(readFileSync(join(W, 'data', f), 'utf8')).sources; } catch { return null; } };
    const wellFormed = list => Array.isArray(list) && list.length > 0 && list.every(s => s.name && /^https:\/\//.test(s.url) && s.use);
    ok(['ucl.json', 'cups.json', 'ucl-elo.json', 'ucl-standings.json'].every(f => wellFormed(srcOf(f))),
      '四份盃賽/歐冠產物都帶 sources(name / url / use)');
    ok(['football-data.org', 'FotMob'].every(n => (srcOf('ucl.json') ?? []).some(s => s.name === n))
      && (srcOf('cups.json') ?? []).some(s => s.name === 'FotMob'),
      'ucl.json 署名 football-data.org 與 FotMob;cups.json 署名 FotMob');
    const ov = readFileSync(join(W, 'assets', 'js', 'page-overview.js'), 'utf8');
    /* 2026-09-13:歐冠有單場頁之後,總覽的歐冠場次直接連過去(跟聯賽場次連分析頁同一件事)。
       盃賽仍然開盃賽頁的分頁 —— **不是因為盃賽沒有單場頁**(同日也做了),
       是因為這張表只列還沒踢的場次,而單場頁是賽後報告。id 缺了才退回盃賽頁。 */
    ok(/link: m\.id != null \? C\.link\('ucl-match', \{ id: m\.id \}\) : C\.link\('cups', \{ cup: 'ucl' \}\)/.test(ov)
      && /link: C\.link\('cups', \{ cup: cup\.key \}\)/.test(ov)
      && !/沒有分析頁\(模型是聯賽調的\)/.test(strip(ov)),
      '總覽:歐冠場次連單場頁、盃賽場次開盃賽頁的分頁,說明不再寫「沒有分析頁(模型是聯賽調的)」');
    ok(/\? m\.source\s*\n?\s*\? `標<span class="pill accent tiny">正式<\/span>的陣型與每一排球員,來自 \$\{\{ sportmonks/.test(core),
      '陣容卡的來源文案看 m.source(供應商路徑)—— 英冠與西甲的 FotMob 場次以前印著「英超官方公布的正式名單」');
    ok(!/m\.advanced && m\.advanced\.source !== 'fotmob'/.test(strip(core)), '舊的 advanced.source 判斷已拿掉');
  }

  // ── 第二來源的核對層級:抽籤檔只核配對(2026-09-12)──
  {
    const { crossCheckDraw, isDrawFile } = await import('./lib/adapters/fotmob-ucl.mjs');
    const fm = (h, a, extra = {}) => ({ matchId: `${h}-${a}`, date: '2099-09-08', kickoffUtc: '2099-09-08T19:00:00Z',
      home: { id: h, name: `Team ${h}`, shortName: `T${h}` }, away: { id: a, name: `Team ${a}`, shortName: `T${a}` },
      status: { finished: false, started: false, scoreStr: null, score: null, ...extra } });
    const fd = (h, a, stage = 'LEAGUE_STAGE') => ({ utcDate: '2099-10-01T19:00:00Z', stage,
      homeTeam: { id: h * 10, name: `Team ${h} FC`, shortName: `Team ${h}` }, awayTeam: { id: a * 10, name: `Team ${a} FC`, shortName: `Team ${a}` } });
    ok(isDrawFile([fm(1, 2), fm(3, 4)]), '沒有完賽、沒有比分的檔判定為抽籤檔');
    ok(!isDrawFile([fm(1, 2, { finished: true, score: { home: 1, away: 0 } })]), '有比分的檔不是抽籤檔(走逐場核對)');
    ok(!isDrawFile([]), '空檔不是抽籤檔');
    const good = crossCheckDraw([fm(1, 2), fm(3, 4)], [fd(1, 2), fd(3, 4)]);
    ok(good.aligned === 2 && good.problems.length === 0 && good.extra === 0 && good.teamsMatched === 4, '配對與主客方向都一致 → 全對、沒有多出來的', JSON.stringify(good));
    const flip = crossCheckDraw([fm(1, 2), fm(4, 3)], [fd(1, 2), fd(3, 4)]);
    ok(flip.aligned === 1 && flip.problems.length === 1 && flip.problems[0].kind === 'orientation', '主客相反要單獨報成 orientation(不是找不到)', JSON.stringify(flip.problems));
    const miss = crossCheckDraw([fm(1, 2), fm(1, 3)], [fd(1, 2), fd(3, 4)]);
    ok(miss.problems.some(p => p.kind === 'missing') && miss.extra === 1, '對照來源沒有的對戰報 missing;主來源多出來的計入 extra', JSON.stringify(miss));
    const ko = crossCheckDraw([fm(1, 2)], [fd(1, 2), fd(2, 1, 'LAST_16')]);
    ok(ko.extra === 0 && ko.aligned === 1, '主來源的淘汰賽場次不算「抽籤檔少了」(抽籤檔只有聯賽階段)');
    // 產物:抽籤檔的那一季 kind 是 draw、而且永遠不替球員榜背書
    for (const sn of ucl.seasons ?? []) {
      if (!sn.crossCheck) continue;
      ok(['draw', 'scores'].includes(sn.crossCheck.kind), `${sn.label}:第二來源核對有 kind`, sn.crossCheck.kind);
      if (sn.crossCheck.kind === 'draw') {
        /* 抽籤檔沒有比分可核,永遠不能替球員榜背書;抽籤那一季**可以有**球員榜,但只能來自本站逐場資料的累計
           (playerLayer.source = match-aggregate,逐場對回 football-data 的比分),不是交付檔。2026-09-15 起。 */
        ok((!sn.leaders && !sn.squads) || sn.playerLayer?.source === 'match-aggregate', `${sn.label}:抽籤檔不替球員榜背書(球員榜只能來自逐場累計)`);
        console.log(`  · ${sn.label}:第二來源是抽籤檔,配對 ${sn.crossCheck.aligned}/${sn.crossCheck.total}、主來源多出 ${sn.crossCheck.extra ?? 0}、${sn.crossCheck.passed ? '通過' : `沒過(${sn.crossCheck.problemCount} 處)`}(只回報)`);
      }
    }
    const view = readFileSync(join(W, 'assets', 'js', 'ucl-view.js'), 'utf8');
    ok(/s\.crossCheck\.kind === 'draw'/.test(view) && /抽籤對照通過/.test(view), '歐冠頁把抽籤檔的核對講成「抽籤對照」,不再印成逐場核對沒過');
    ok(/playerLayer\?\.source === 'match-aggregate'/.test(view), '歐冠頁球員榜的來源說明分得出交付檔與逐場累計');
    /* 逐場累計的核對規則(2026-09-15):球員進球 + 烏龍球 = 比分,烏龍球要記給**對方**(FotMob 事件的 team 是踢進自家門的人那一隊) */
    {
      const { aggregateSeasonPlayers, leadersFromAggregate } = await import('./lib/adapters/fotmob-ucl.mjs');
      const P = (t, name, goals, minutes = 90) => ({ providerId: name, name, minutes, rating: 7, goals: { total: goals, assists: 0 }, shots: { total: 1, on: 1 }, passes: { key: 0 }, tackles: {}, cards: {} });
      const pstore = { matches: {
        '1|2|2026-01-01': { players: { 1: [P(1, 'A', 2)], 2: [P(2, 'B', 0)] } },     // 2:1,B 隊的烏龍球記給 1 隊 → 3:0?不,設 1 隊 2 + 烏龍 1 = 3
        '3|4|2026-01-02': { players: { 3: [P(3, 'C', 1)], 4: [P(4, 'D', 0)] } },     // 球員進球 1:0,比分 2:0,沒有烏龍球事件 → 對不上,整場不計
      } };
      /* 測資照**真實資料的形狀**:烏龍球一律 detail === 'Own Goal' 且沒有射手(歐冠 2025-26 與英冠 626 場都是這樣)。
         2026-09-15 收緊之前這裡寫的是「沒有射手就算烏龍球」,那會讓一顆上游漏記射手的正常進球
         靜靜記到對手頭上;下面多一條專門守這件事。 */
      const details = { matches: {
        '1|2|2026-01-01': { names: { 1: 'One', 2: 'Two' }, events: [{ type: 'Goal', team: '2', detail: 'Own Goal', player: null }], shots: [], checks: { shotmapComplete: false } },
        '3|4|2026-01-02': { names: { 3: 'Three', 4: 'Four' }, events: [], shots: [], checks: { shotmapComplete: false } },
      } };
      const agg = aggregateSeasonPlayers(pstore, details, key => ({ '1|2|2026-01-01': [3, 0], '3|4|2026-01-02': [2, 0] }[key]));
      ok(agg.reconciled === 1 && agg.excluded.length === 1 && agg.excluded[0].key === '3|4|2026-01-02', '烏龍球記給對方之後對得回比分;對不上的整場不計', JSON.stringify(agg.excluded));
      ok(agg.players.length === 2 && !agg.players.some(p => p.name === 'C'), '被排除那一場的球員不計入');
      const L = leadersFromAggregate(agg);
      ok(L.find(b => b.key === 'goals')?.rows[0]?.name === 'A' && !L.find(b => b.key === 'rating'), '球員榜從累計來;評分榜要出賽 ≥ 2 場才有(這裡沒有)');
      /* 「沒有射手」**不等於**烏龍球:上游漏記射手的正常進球不可以記到對手頭上。
         那種場次應該對不回比分 → 整場不計並留下原因,而不是把球算給錯的隊(配錯人比配不到糟)。 */
      const noScorer = aggregateSeasonPlayers(
        { matches: { '5|6|2026-01-03': { players: { 5: [P(5, 'E', 0)], 6: [P(6, 'F', 0)] } } } },
        { matches: { '5|6|2026-01-03': { names: { 5: 'Five', 6: 'Six' }, events: [{ type: 'Goal', team: '5', detail: 'Normal Goal', player: null }], shots: [], checks: { shotmapComplete: false } }, } },
        () => [1, 0]);
      ok(noScorer.reconciled === 0 && noScorer.excluded.length === 1, '漏記射手的正常進球不算烏龍球:那一場對不回比分、整場不計', JSON.stringify(noScorer.excluded));
    }
    /* 累計器對回**另一份**資料:往季有 FotMob 的賽季總表交付檔(不同端點),拿 2025-26 的逐場累計跟它逐人比。
       實測 883/883 用 playerId 對上、進球相等 873、助攻 875、分鐘 ±10 分內 844;差的是季中換隊的人(累計按隊拆成兩筆)
       與被排除那一場(19|610)的球員。門檻放在實測值之下一點,守的是「算法沒歪」,不是精確值。 */
    {
      const rawDir = join(ROOT, 'data', 'raw', 'fotmob-ucl');
      const dl = join(ROOT, 'data', 'manual', 'fotmob-ucl-2025-26.json');
      if (existsSync(join(rawDir, '2025-26-player-stats.json')) && existsSync(dl)) {
        const { aggregateSeasonPlayers } = await import('./lib/adapters/fotmob-ucl.mjs');
        const P = JSON.parse(readFileSync(join(rawDir, '2025-26-player-stats.json'), 'utf8'));
        const G = JSON.parse(readFileSync(join(rawDir, '2025-26-game-details.json'), 'utf8'));
        const sn = (ucl.seasons ?? []).find(x => x.label === '2025-26');
        const all = [...(sn?.leagueMatches ?? []), ...(sn?.rounds ?? []).flatMap(r => r.ties.flatMap(t => t.legs))];
        const scoreOf = key => { const [h, a2, d] = key.split('|'); return all.find(x => String(x.home.id) === h && String(x.away.id) === a2 && x.kickoff.slice(0, 10) === d)?.final ?? null; };
        const agg = aggregateSeasonPlayers(P, G, scoreOf);
        const byId = new Map(JSON.parse(readFileSync(dl, 'utf8')).players.map(p => [p.playerId, p]));
        let n = 0, g = 0, as = 0, m = 0;
        for (const p of agg.players) { const q = byId.get(p.providerId); if (!q) continue; n++; if ((q.stats?.goals?.value ?? 0) === (p.stats.goals ?? 0)) g++; if ((q.stats?.goal_assist?.value ?? 0) === (p.stats.goal_assist ?? 0)) as++; if (Math.abs((q.stats?.mins_played?.value ?? 0) - p.minutes) <= 10) m++; }
        ok(n >= 800 && g / n >= 0.97 && as / n >= 0.97 && m / n >= 0.9, '2025-26 逐場累計對回交付檔的賽季總表(進球 / 助攻相等 ≥ 97%、分鐘 ±10 ≥ 90%)', `${n} 人:進球 ${g}、助攻 ${as}、分鐘 ${m}`);
        ok(agg.reconciled >= agg.matches - 2, '2025-26 逐場核對幾乎全過(對不上的最多 2 場,那是烏龍球記法之外的差異)', `${agg.reconciled}/${agg.matches}`);
      }
    }
  }

  // ── 工作流 ──
  {
    const live = readFileSync(join(ROOT, '..', '.github', 'workflows', 'epl-live.yml'), 'utf8');
    const md = readFileSync(join(ROOT, '..', '.github', 'workflows', 'epl-matchday.yml'), 'utf8');
    ok(/npm run game:fetch -- --league=ucl/.test(live) && /epl\/data\/raw\/fotmob-ucl\//.test(live), '部署工作流抓歐冠逐場資料,而且 raw 在回寫清單裡');
    ok(/npm run game:fetch -- --league=ucl --limit=20/.test(md) && (md.match(/epl\/data\/raw\/fotmob-ucl\//g) ?? []).length >= 2,
      '比賽日迴圈也抓(踢完就補),raw 在「有沒有變」與 git add 兩份清單裡');
    const gi = live.indexOf('npm run game:fetch -- --league=ucl'), ui = live.indexOf('run: npm run ucl');
    ok(ui > 0 && gi > ui, '部署工作流裡歐冠逐場抓取排在 npm run ucl(football-data 賽果)之後 —— 它的輸入是 ucl.json');
  }
  return fail;
}

function checkUcl() {
  let fail = 0;
  /* 認不得的球隊的隊徽。要釘住的:
     一、隊徽的 key 是 FotMob id,對照表是另一份檔;**有圖卻沒有對照**是紅線
         (那代表有人硬塞了一張不知道是誰的圖)。反過來「有對照、圖還沒抓」只回報 ——
         沙箱連不到圖片 CDN,寫成紅線的話本機永遠紅;而 npm test 擋 deploy,
         那會變成「要靠部署去抓的圖,被『還沒抓到』擋住不能部署」。(closingPending 同一套。)
     二、**有隊徽不等於有球隊頁** —— 網站上那些球隊只給圖不給連結。
     三、對照不到的球隊不可以偷偷生一張圖出來。
     四、落地的對照要對得回 **FotMob matchId 橋**(lib/ucl-ids.mjs 重新推一次)。
         那 40 組原本是「隊名 token 交集」配的,而那種比對漏掉過整支球隊
         (Pafos FC vs Paphos FC 一個共同 token 都沒有,於是被寫成「上游沒有這一支」)。 */
  {
    const okU = (cond, label, extra = '') => {
      if (!cond) fail++;
      console.log(`  ${cond ? '✔' : '✗'} ${label}${extra ? ` (${extra})` : ''}`);
    };
    const idp = join(ROOT, 'data', 'manual', 'ucl-team-ids.json');
    const crp = join(ROOT, 'data', 'manual', 'crests-ucl.json');
    if (existsSync(idp) && existsSync(crp)) {
      const map = JSON.parse(readFileSync(idp, 'utf8'));
      const crests = JSON.parse(readFileSync(crp, 'utf8')).crests ?? {};
      const mapIds = new Set((map.teams ?? []).map(t => String(t.fotmobId)));
      const crestIds = new Set(Object.keys(crests));
      const orphan = [...crestIds].filter(x => !mapIds.has(x));
      okU(orphan.length === 0,
        '每一張歐冠隊徽都查得到它是誰(沒有對照的圖是紅線)',
        `對照 ${mapIds.size} / 隊徽 ${crestIds.size}` + (orphan.length ? `,沒有對照的 ${orphan.join('、')}` : ''));
      const pending = (map.teams ?? []).filter(t => !crestIds.has(String(t.fotmobId)));
      console.log(`  · 對照有、圖還沒抓到的:${pending.length} 支`
        + (pending.length ? `(${pending.map(t => t.fdName).join('、')};跑 npm run ucl:crests)` : ''));
      /* 產物要照實把那個缺口講出來 —— 這一條是紅線,因為它是本站自己算的:
         畫面上少幾支隊徽可以,但產物說「一支都不缺」而實際上缺七支就是說謊。 */
      {
        const assets0 = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'ucl-teams.json'), 'utf8'));
        const got = [...(assets0.externalPending ?? [])].sort();
        const want = pending.map(t => t.fdName).sort();
        okU(got.length === want.length && got.every((v, i) => v === want[i]),
          '產物的 externalPending 等於「對照有、圖沒有」那一批',
          `產物 ${got.length} / 實際 ${want.length}`
            + (got.length === want.length ? '' : ' —— 隊徽剛落地而產物還沒重建?跑一次 npm run build'));
      }
      /* 這一條 2026-09-22 起有兩件事要講清楚,免得下一個人以為它在守什麼:
         一、unmapped 現在是 0(Paphos FC 被 matchId 橋解掉了)—— 所以它目前**沒有東西可守**,
             標籤把筆數印出來。
         二、就算 unmapped 不是 0,它也被上面那兩條**蘊含**了:要「對照不到的球隊有圖」,
             那個 FotMob id 就得有一張圖,而有圖就必須有對照(第一條)、而有對照就不能同時在
             unmapped(第三條)。負向對照實測:硬湊一筆出來會紅**兩條**,而且不是這一條單獨紅。
         留著它的理由只有一個:它把鐵則三那句意圖直接寫在畫面上,而且哪天上面兩條被放寬,
         它會是最後一道。**不要把它當成獨立的證據。** */
      /* 隊徽有了不等於畫得出來。`uclTeamCell` 對**沒有隊碼**的球隊是拿 `t.id` 去查
         externalCrest 的,所以傳進去的物件字面值少一個 `id` 就整欄不畫圖 ——
         積分榜從第一天起就是這樣(而隔壁「走到哪一輪」那張畫得出來)。
         守的是性質:**每一個帶 code 的物件字面值都要帶 id**,不是「某一支函式長什麼樣」。
         剝註解再掃 —— 講這條規則的註解自己就寫著 uclTeamCell 與 id。 */
      {
        const uvBare = readFileSync(join(ROOT, 'web', 'assets', 'js', 'ucl-view.js'), 'utf8')
          .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
        const lits = [...uvBare.matchAll(/uclTeamCell\(\{([^}]*)\}/g)].map(m => m[1]);
        const withCode = lits.filter(x => /\bcode\s*:/.test(x));
        const bad = withCode.filter(x => !/\bid\s*:/.test(x));
        okU(withCode.length > 0 && bad.length === 0,
          '每個傳給 uclTeamCell 的物件字面值都帶 id(少了就整欄不畫外部球隊的隊徽)',
          `帶 code 的字面值 ${withCode.length} 處` + (bad.length ? `,缺 id ${bad.length} 處:${bad.map(x => x.trim().slice(0, 40)).join(' / ')}` : ''));
        /* 資料那一頭也要有 id —— 前端傳得對而產物沒有,症狀一模一樣。 */
        const u = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'ucl.json'), 'utf8'));
        const rows = (u.seasons ?? []).flatMap(x => x.table?.rows ?? []);
        okU(rows.length > 0 && rows.every(r => r.id != null),
          '積分榜每一列都有 football-data 的 team id(前端拿它查外部球隊的隊徽)',
          `${rows.filter(r => r.id != null).length} / ${rows.length} 列`);
      }
      okU((map.unmapped ?? []).every(u => !crestIds.has(String(u.fotmobId ?? ''))),
        '對照不到的球隊沒有被硬補一張圖',
        (map.unmapped ?? []).length ? (map.unmapped ?? []).map(u => u.fdName).join('、')
          : 'unmapped 0 支 —— 這一條目前沒有東西可守');
      {
        const mapped = new Set((map.teams ?? []).map(t => t.fdId));
        const both = (map.unmapped ?? []).filter(u => mapped.has(u.fdId));
        okU(both.length === 0,
          '同一隊不會同時在 teams 與 unmapped(對照到了就要從 unmapped 拿掉)',
          both.map(u => u.fdName).join('、') || '無重疊');
      }
      /* matchId 橋:同一個 FotMob matchId 的主隊對主隊、客隊對客隊,完全不比隊名。
         橋推不出來的不算失敗(那一隊還沒踢、或逐場詳情還沒抓),推得出來就必須一致。 */
      {
        const br = bridgeUclTeamIds(ROOT);
        const checked = (map.teams ?? []).filter(t => br.pairs.has(t.fdId));
        const clash = checked.filter(t => br.pairs.get(t.fdId) !== t.fotmobId);
        okU(br.unmatchedMid === 0,
          'FotMob 逐場詳情的 matchId 全部在交付檔裡找得到(橋本身是好的)',
          `${br.matched} 場對上、${br.unmatchedMid} 場對不上`);
        okU(br.conflicts.length === 0, '橋沒有一個 id 對到兩個 id',
          br.conflicts.length ? JSON.stringify(br.conflicts.slice(0, 3)) : '無衝突');
        okU(checked.length > 0 && clash.length === 0,
          '落地的球隊 id 對照對得回 matchId 橋',
          `驗了 ${checked.length} / ${(map.teams ?? []).length} 組` + (clash.length ? `,不一致 ${clash.map(t => `${t.fdName} ${t.fotmobId}≠${br.pairs.get(t.fdId)}`).join('、')}` : ''));
        /* 橋推得出來、本站也認不得、ucl.json 有名字的,就該落地 —— 漏掉的話
           那一隊永遠不會被 ucl:crests 看到,而畫面上只是少一個隊徽,不報錯。 */
        const coded = new Set(), named = new Set();
        {
          const u = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'ucl.json'), 'utf8'));
          const walk = v => {
            if (Array.isArray(v)) { for (const x of v) walk(x); return; }
            if (!v || typeof v !== 'object') return;
            if (v.id != null && typeof v.name === 'string') { named.add(v.id); if (v.code) coded.add(v.id); }
            for (const x of Object.values(v)) walk(x);
          };
          walk(u);
        }
        const mappedFd = new Set((map.teams ?? []).map(t => t.fdId));
        const missed = [...br.pairs.keys()].filter(fd => !mappedFd.has(fd) && !coded.has(fd) && named.has(fd));
        okU(missed.length === 0, '橋推得出來而本站認不得的球隊都已經落地(跑 npm run ucl:ids)',
          missed.length ? missed.join('、') : '沒有漏的');
      }
      const assets = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'ucl-teams.json'), 'utf8'));
      okU((assets.external ?? []).every(t => t.crest && !t.code),
        '外部球隊只帶名字與隊徽,沒有隊碼(有隊碼就會被當成有球隊頁)',
        `${(assets.external ?? []).length} 支`);
      /* 2026-08-28 起「走到哪一輪」涵蓋全部球隊,不再只算本站認得的那 8~11 支。
         那些數字本來就在同一份資料裡,只是以前 runsByTeam 遇到沒有隊碼就 continue。 */
      const ucl = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'ucl.json'), 'utf8'));
      /* ── 球員榜的頭貼(2026-09-21)────────────────────────
         使用者選「只抓本季(40 人)」,而抓取是**一人一個請求**,所以這一組守的是
         「有沒有多抓、有沒有少寫」,不是「有幾張圖」——圖的張數在沙箱一定是 0
         (連不到圖片 CDN),寫成紅線的話本機永遠紅、runner 永遠綠。 */
      {
        const photosPath = join(ROOT, 'web', 'data', 'ucl-photos.json');
        okU(existsSync(photosPath), '歐冠頭貼的產物一定要在(沒有圖也要寫一份空的)',
          '缺了的話前端 C.loadFrom 會 404,畫面停在「載入資料中…」');
        if (existsSync(photosPath)) {
          const ph = JSON.parse(readFileSync(photosPath, 'utf8'));
          const cur = (ucl.seasons ?? []).find(x => x.current);
          const want = new Set();
          for (const b of cur?.leaders ?? []) for (const r of b.rows ?? []) if (r.pid != null) want.add(String(r.pid));
          okU(Number.isFinite(ph.want) && Number.isFinite(ph.count) && ph.count <= ph.want,
            '頭貼的計數自己不矛盾(有圖的不可能多過榜上的人)', `有圖 ${ph.count} / 榜上 ${ph.want}`);
          okU(ph.want === want.size, '產物記的「榜上幾人」就是本季榜上真的有 pid 的人數', `${ph.want} 人`);
          /* **只發布畫面會用到的那些。** 收件匣整份倒進產物的話,離開榜的人也會被發布 ——
             那是讀者永遠看不到的位元組,而 ucl.json 已經夠大了。

             **這一條單獨看守不住任何東西** —— 沙箱的收件匣是空的,「整份倒出來」等於倒出零,
             所以負向對照貼了那個 bug 之後紅了 **0 條**。真正守得住的是下面那個**純函式**的驗證
             (拿捏造的收件匣 + 捏造的榜跑一次);這一條留著是驗**實際出貨的那一份**。
             規則抽成純函式才測得到 —— 跟 `nameCheckVerdict`、`decideWindow` 同一條。 */
          okU(Object.keys(ph.photos ?? {}).every(id => want.has(id)),
            '出貨的那一份只收本季榜上那些人(收件匣是空的時候這一條是空話,看下一條)',
            `${Object.keys(ph.photos ?? {}).length} 張`);
          /* 兩個 build 各寫一次,內容要逐位元組相同(跟 ucl-teams / ucl-standings 同一條)。
             所以 uclPhotos 裡刻意沒有抓取時間戳 —— 有的話這一條每次都紅。 */
          const esPath = join(ROOT, 'web', 'data', 'leagues', 'es1', 'ucl-photos.json');
          okU(existsSync(esPath) && readFileSync(esPath, 'utf8') === readFileSync(photosPath, 'utf8'),
            '英超與西甲寫出的 ucl-photos.json 逐位元組相同(兩個 build 呼叫同一個函式)');
        }
        /* `uclPhotos` 的純函式驗證:捏一份收件匣(3 個人)與一份榜(只認得其中 2 個),
           看它挑出來的是哪些。**這一條才是真的在守「不要整份倒出來」** —— 上面那一條
           拿真產物驗,而真收件匣在沙箱是空的,空的集合怎麼倒都通過。 */
        {
          const tmp = join(tmpdir(), `ucl-photos-test-${process.pid}`);
          mkdirSync(join(tmp, 'data', 'manual'), { recursive: true });
          writeFileSync(join(tmp, 'data', 'manual', 'ucl-photos.json'),
            JSON.stringify({ _updated: '2026-09-21', photos: { 11: 'data:a', 22: 'data:b', 33: 'data:c' } }));
          const fakeUcl = { seasons: [
            { label: '舊季', leaders: [{ rows: [{ pid: 33 }] }] },                    // 往季的人不該被發布
            { label: '本季', current: true, leaders: [{ rows: [{ pid: 11 }, { pid: 22 }, { name: '沒有 pid 的人' }] }] },
          ] };
          const got = uclPhotosFn(tmp, fakeUcl);
          okU(got.want === 2 && got.count === 2
            && JSON.stringify(Object.keys(got.photos)) === JSON.stringify(['11', '22'])
            && got.updated === '2026-09-21',
            '頭貼只挑本季榜上有 pid 的那些(捏造的收件匣 3 人、榜認得 2 人)',
            `want ${got.want}・count ${got.count}・挑出 ${Object.keys(got.photos).join(',')}`);
          // 沒有收件匣也要回一份完整的形狀(空的產物,不是 undefined)
          const none = uclPhotosFn(join(tmp, '不存在'), fakeUcl);
          okU(none.want === 2 && none.count === 0 && JSON.stringify(none.photos) === '{}' && none.updated === null,
            '沒有收件匣時回的是「空的一份」而不是缺一份(前端 404 會停在載入中)');
          rmSync(tmp, { recursive: true, force: true });
        }
        /* 縮圖與轉檔只能有一份實作:兩支抓取器各寫一份的話,尺寸 / 背景色 / 品質退讓
           會分岔,而症狀是「兩邊的頭貼長得不一樣」而沒有人會發現(姓名配對那條坑的同一個病)。 */
        const jpegLib = readFileSync(join(ROOT, 'scripts', 'lib', 'photo-jpeg.mjs'), 'utf8');
        const fetchers = ['fetch-photos.mjs', 'fetch-ucl-photos.mjs']
          .map(f => readFileSync(join(ROOT, 'scripts', f), 'utf8'));
        okU(/from PIL import/.test(jpegLib)
          && fetchers.every(src => /from '\.\/lib\/photo-jpeg\.mjs'/.test(src) && !/from PIL import/.test(src)),
          'Pillow 的縮圖與轉檔只有一份(兩支抓取器都 import 共用模組,自己沒有第二份)');
      }

      for (const season of ucl.seasons ?? []) {
        const rows = season.table?.rows ?? [];
        if (!rows.length) continue;
        const expectedRuns = season.played > 0 ? rows.length : 0;
        okU((season.runs ?? []).length === expectedRuns,
          `歐冠 ${season.label}:${season.played > 0 ? '走到哪一輪涵蓋全部球隊' : '未開賽不產生虛構戰績列'}`,
          `runs ${(season.runs ?? []).length} / 預期 ${expectedRuns}`);
        okU((season.runs ?? []).every(r => r.id != null),
          `歐冠 ${season.label}:每一列都有球隊 id(沒有隊碼的也要在)`);

        const sq = season.squads;
        if (!sq) continue;
        /* 陣容只掛對照表裡有的球隊 —— 不做隊名比對,對不到就不掛。 */
        const mapped = new Set((map.teams ?? []).map(t => t.fdId));
        const known = new Set(rows.map(r => r.id));
        okU(Object.keys(sq.teams ?? {}).every(id => mapped.has(Number(id)) || known.has(Number(id))),
          `歐冠 ${season.label}:陣容只掛得到對照表認得的球隊`);
        /* **單位要跟著資料走。** total_scoring_att 是「每 90 分鐘射門」不是總數,
           把它標成總數就是編數字。所以來源宣告的欄位名要一起輸出。 */
        /* 交付檔那條路宣告的是每 90 分鐘(total_scoring_att);逐場累計那條路(2026-09-15)是總數(shots_total),兩邊都要把單位講出來 */
        okU(season.playerLayer?.source === 'match-aggregate' ? /total/.test(sq.statMeta?.shots_total ?? '') : sq.statMeta?.total_scoring_att === 'Shots per 90',
          `歐冠 ${season.label}:球員數據帶著來源宣告的單位`,
          sq.statMeta?.total_scoring_att ?? sq.statMeta?.shots_total ?? '(沒有 statMeta)');
        const players = Object.values(sq.teams ?? {}).flat();
        okU(players.every(x => x.minutes > 0),
          `歐冠 ${season.label}:陣容只收有實際出賽的球員`, `${players.length} 人`);
      }

      const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'ucl-view.js'), 'utf8');
      okU(/externalCrest/.test(src) && !/externalCrest[\s\S]{0,400}C\.link\(/.test(src),
        '歐冠頁對外部球隊不給連結(沒有球隊頁可以連)');
      /* 走到哪一輪現在列出 36 隊,但只有本站有球隊頁的那幾支可以點 ——
         其餘套上 clickable 會看起來能點卻沒有地方去。 */
      okU(/rowClickable:\s*r\s*=>\s*!!r\.code/.test(src),
        '歐冠頁:沒有球隊頁的球隊那一列不可點');
    }
  }
  const ok = (cond, msg, extra = '') => { if (cond) console.log(`  ✓ ${msg}`); else { console.log(`  ✗ ${msg}${extra ? ` (${extra})` : ''}`); fail++; } };

  /* 身分來源(2026-09-21)。以前只有 pl + es1,德義法 9/15 上線之後沒有人回來加 ——
     於是 Inter / Dortmund / PSG / Bayern 那一批在歐冠頁一直是「本站認不得的球隊」,
     而本站有它們的完整資料、球隊頁與隊徽。守三件:
       一、清單涵蓋 `web/data/leagues/` 底下每一個**會打歐冠**的聯賽(英冠刻意不在,
           它不打歐冠、而且隊碼會跟英超撞);
       二、兩個 build 都走共用的那一支,沒有人自己再拼一份 sources
           (兩份 ucl.json 必須同結構,各拼一份順序一歪就分岔);
       三、新認得的球隊**在自己聯賽的隊徽檔裡真的有圖** —— 沒有的話,那一隊會從
           「上游的真隊徽」退回灰方塊,那是 CLAUDE.md 記著要先確認的事。 */
  {
    const src = readFileSync(join(ROOT, 'scripts', 'lib', 'ucl.mjs'), 'utf8');
    const block = src.slice(src.indexOf('export const UCL_IDENTITY_LEAGUES'), src.indexOf('export async function uclIdentitySources'));
    const listed = [...block.matchAll(/league: '([a-z0-9]+)',\s*teams: '([^']+)',\s*crests: '([^']+)'/g)];
    const keys = new Set(listed.map(m => m[1]));
    const onDisk = readdirSync(join(ROOT, 'web', 'data', 'leagues'), { withFileTypes: true })
      .filter(e => e.isDirectory()).map(e => e.name);
    /* 不打歐冠的聯賽。列在這裡是為了「新增聯賽時這一條會紅」—— 預設是要加進去,
       不加的話要在這裡寫明理由,而不是靜靜地漏掉。 */
    const NO_UCL = new Set(['en2']);
    const missing = [...onDisk, 'pl'].filter(k => !keys.has(k) && !NO_UCL.has(k));
    ok(missing.length === 0, '歐冠的身分來源涵蓋每一個會打歐冠的聯賽(英冠除外)',
      missing.length ? `少了:${missing.join('、')}` : `${keys.size} 個`);
    const noFile = listed.filter(m => !existsSync(join(ROOT, 'data', 'manual', m[2]))
      || !existsSync(join(ROOT, 'data', 'manual', m[3]))).map(m => m[1]);
    ok(noFile.length === 0, '清單指的名冊與隊徽檔都存在', noFile.join('、') || '—');
    for (const f of ['build.mjs', 'build-laliga.mjs']) {
      const b = readFileSync(join(ROOT, 'scripts', f), 'utf8');
      ok(/loadUclSeasons\(ROOT, await uclIdentitySources\(ROOT\)\)/.test(b)
        && !/loadUclSeasons\(ROOT, \[/.test(b), `${f} 走共用的身分來源,沒有自己拼一份`);
    }
    // 三、有隊碼的球隊一定要查得到隊徽(不然畫面會從上游的真圖退回灰方塊)
    const assetsPath = join(ROOT, 'web', 'data', 'ucl-teams.json');
    if (existsSync(assetsPath)) {
      const a = JSON.parse(readFileSync(assetsPath, 'utf8'));
      const noCrest = (a.teams ?? []).filter(t => !t.crest).map(t => `${t.league}/${t.code}`);
      ok(noCrest.length === 0, '本站認得的歐冠球隊每一支都有隊徽', noCrest.join('、') || `${(a.teams ?? []).length} 支`);
    }
  }

  const W = join(ROOT, 'web');
  const uclPath = join(W, 'data', 'ucl.json');
  if (!existsSync(uclPath)) { console.log('  (沒有 ucl.json,略過)'); return 0; }
  const ucl = JSON.parse(readFileSync(uclPath, 'utf8'));

  /* 球員榜的隊徽(2026-09-21)。**釘住的是「榜上的 teamId 跟場次的 id 是同一個空間」** ——
     我一度憑印象寫下「那是 FotMob id,沒有橋就是編身分」,而量一次就推翻了:
     本季 21 組 (teamId, 隊名) 逐一比對,id 與名字都一樣、0 筆對不上。
     這一條是紅線不是回報:哪天上游換了 id 空間,榜上的隊徽會**靜靜全部消失**
     (查不到就退回只有名字,不報錯)。走整份收一次(含淘汰賽的 legs),
     只讀 leagueMatches 的話二月起才出現的球隊會被誤判成對不上。 */
  for (const season of ucl.seasons ?? []) {
    if (!season.leaders?.length) continue;
    const sideById = new Map();
    const walkLegs = v => {
      if (Array.isArray(v)) { for (const x of v) walkLegs(x); return; }
      if (!v || typeof v !== 'object') return;
      for (const t of [v.home, v.away]) if (t && typeof t === 'object' && t.id != null) sideById.set(String(t.id), t);
      for (const x of Object.values(v)) walkLegs(x);
    };
    walkLegs(season.leagueMatches ?? []); walkLegs(season.rounds ?? []);
    const ids = new Set();
    for (const b of season.leaders) for (const r of b.rows ?? []) ids.add(String(r.teamId));
    /* null 是**刻意的**:交付檔那一路給的是 FotMob 的 id,對照不到的就不掛 id
       (留一個別的空間的數字在那裡,下一個人會拿它去查別的東西)。
       所以紅線是「有 id 的一定對得上」,而不是「每一列都要有 id」。 */
    const unknown = [...ids].filter(id => id !== 'null' && !sideById.has(id));
    ok(unknown.length === 0, `${season.label} 球員榜的 teamId 跟場次的球隊 id 是同一個空間`,
      unknown.length ? `對不上 ${unknown.length} 個:${unknown.slice(0, 5).join('、')}` : `${[...ids].filter(x => x !== 'null').length} 支`);
    // 涵蓋率只回報:對照得到幾支、本站認得幾支,都會隨賽季與交付內容變
    const named = [...ids].filter(id => sideById.get(id)?.code).length;
    console.log(`    ${season.label} 球員榜上的球隊:${ids.size} 組,其中對得上 ${ids.size - (ids.has('null') ? 1 : 0) - unknown.length} 支、本站認得 ${named} 支(只回報)`);
  }

  /* 兩個聯賽必須是**同一份**。歐冠是跨聯賽的賽事,兩邊看到不一樣的東西
     代表有人複製了一份轉換邏輯過去,那份遲早會漂移。

     **但 `retrievedAt` 要排除。** 那不是資料,是「上游那份快取是什麼時候抓的」;
     而這兩個檔由**兩條不同的工作流**寫(epl-live 與 laliga-matchday),
     比賽夜兩邊會交錯推送,於是同一份資料的兩個複本帶著差幾分鐘的時間戳 ——
     實測 2026-09-09 比賽夜:pl 17:51:06、es1 17:41:54,**其餘 538,455 位元組完全相同**。
     那不是「各算一份」,是兩條流各自寫入的時間不同。

     這跟 cups.json / cups-live.json 那次是同一課:**紅線只放在資料上,不要放在時間戳上**
     —— 放在時間戳上的話,比賽夜每次都紅,而紅久了就沒有人看(比不檢查更糟)。 */
  const esPath = join(W, 'data', 'leagues', 'es1', 'ucl.json');
  if (existsSync(esPath)) {
    const strip = o => { const { retrievedAt, ...rest } = o; return JSON.stringify(rest); };
    const es = JSON.parse(readFileSync(esPath, 'utf8'));
    /* 排除 retrievedAt 之後仍然可能不同 —— 因為這兩個檔由**兩條工作流**各自寫
       (epl-live 寫 pl、laliga-matchday 寫 es1),比賽夜中間有新賽果落地時,
       晚寫的那份會多幾場。實測 2026-09-10:pl 540,694 vs es1 539,235 位元組。
       那不是「各算一份」,是兩條流看到的上游快取新舊不同,下一次完整部署就一致。
       所以守的是**真正要守的東西**:結構一樣(有人另寫一份實作的話欄位會歪)、
       而且 pl 不比 es1 舊(完整管線最後寫的是它)。逐位元組留給輸入固定的產物。 */
    const sameShape = JSON.stringify(Object.keys(ucl).sort()) === JSON.stringify(Object.keys(es).sort());
    ok(sameShape, '兩份 ucl.json 的欄位結構一樣(不是各寫一份實作)',
      `${Object.keys(ucl).sort().join(',')} vs ${Object.keys(es).sort().join(',')}`);
    const playedOf = j => ((j.seasons ?? []).find(x => x.current)?.leagueMatches ?? []).filter(m => m.played).length;
    ok(playedOf(ucl) >= playedOf(es), '英超那份的已完賽場次不比西甲少(完整管線最後寫的是它)',
      `pl ${playedOf(ucl)} 場 vs es1 ${playedOf(es)} 場`);
    if (strip(ucl) !== strip(es)) {
      console.log(`  · 兩份 ucl.json 目前不同(兩條工作流寫入時間不同:pl ${playedOf(ucl)} 場完賽 / es1 ${playedOf(es)} 場)`
        + ` —— 下一次完整部署會一致,只回報不擋`);
    }
    /* 時間戳雖然不當紅線,差太多仍然要講 —— 那代表其中一條流很久沒跑了。
       只回報不擋(跟 docs:check 的 drifts 同一個分法)。 */
    const gap = Math.abs(Date.parse(ucl.retrievedAt ?? 0) - Date.parse(es.retrievedAt ?? 0)) / 60000;
    if (Number.isFinite(gap) && gap > 60) {
      console.log(`  · 兩份 ucl.json 的 retrievedAt 差 ${Math.round(gap)} 分鐘(只回報不擋;超過一天代表某條流沒在跑)`);
    }
  }

  ok(ucl.teamCodeConflicts?.length === 0, '沒有兩支歐冠球隊對到同一個隊碼',
    JSON.stringify(ucl.teamCodeConflicts ?? []));

  /* ── 歐冠對比用的三個聯賽積分榜(德甲/義甲/法甲,2026-09-09 階段 B)──
     **不是接了三個新聯賽**:只抓賽果、只算積分榜、只給歐冠那一頁用,
     導覽列不掛、球隊也點不進去。這一組守著它別漂成「看起來像有那三個聯賽」。 */
  {
    const ap = join(W, 'data', 'ucl-standings.json');
    const bp = join(W, 'data', 'leagues', 'es1', 'ucl-standings.json');
    if (!existsSync(ap)) {
      console.log('  · 沒有 ucl-standings.json(需要 npm run ucl:leagues),這一節略過');
    } else {
      ok(existsSync(bp), '兩個聯賽都產出了 ucl-standings.json');
      ok(readFileSync(ap, 'utf8') === readFileSync(bp, 'utf8'),
        '英超與西甲的 ucl-standings.json 逐位元組相同(跨聯賽只能有一份)');
      const st = JSON.parse(readFileSync(ap, 'utf8'));
      /* 逐位元組相同的前提是裡面**沒有時間戳** —— 兩個 build 跑在不同秒數 */
      ok(!JSON.stringify(st).includes('builtAt') && !JSON.stringify(st).includes('retrievedAt'),
        'ucl-standings.json 裡沒有時間戳(不然兩個 build 永遠不會相同)');
      ok(st.source === 'openfootball', '積分榜來源是 openfootball(跟三個聯賽同一個來源、同一個 adapter)', st.source);

      /* 掛回歐冠球隊只認**精確的 fullName**。模糊比對會靜靜對錯球隊 ——
         這個站在盃賽頁踩過兩次(AFC Liverpool / Bournemouth FC)。 */
      const curU = (ucl.seasons ?? []).find(x => x.current);
      const byId = new Map();
      const walkU = v => {
        if (Array.isArray(v)) { for (const x of v) walkU(x); return; }
        if (!v || typeof v !== 'object') return;
        if (v.id != null && typeof v.fullName === 'string') byId.set(String(v.id), v);
        for (const x of Object.values(v)) walkU(x);
      };
      walkU(curU);
      const wrong = Object.entries(st.byTeamId ?? {})
        .filter(([id, r]) => byId.get(id)?.fullName !== r.name)
        .map(([id, r]) => `${byId.get(id)?.fullName ?? id} != ${r.name}`);
      ok(wrong.length === 0, '每一筆都是 fullName 精確命中(沒有模糊比對)', wrong.slice(0, 3).join('、'));
      ok(Object.values(st.byTeamId ?? {}).every(r => !r.code),
        '只有積分榜的球隊不帶本站隊碼(帶了就會有人拿去連結,而連過去是空頁)');
      /* p=0 時場均是「沒有」不是 0 —— 前端靠 home.p / away.p 分辨,所以那個欄位要留著 */
      ok(Object.values(st.byTeamId ?? {}).every(r => r.home?.p != null && r.away?.p != null),
        '主客場都留著場次數(場均在 0 場時是 0,跟「還沒踢過」是兩件事)');

      const msU = curU?.leagueMatches ?? [];
      const bothU = msU.filter(m => (m.home?.code || st.byTeamId?.[String(m.home?.id)])
        && (m.away?.code || st.byTeamId?.[String(m.away?.id)])).length;
      console.log(`  · 歐冠本季可做賽前對比的場次:${bothU} / ${msU.length}`
        + `(掛回 ${st.matched} 隊・${st.leagues.length} 個聯賽以外的 ${st.unmatched.length} 隊沒有,只回報)`);
    }
  }

  /* ── caveats 是純文字,而且兩個渲染路徑要一致 ──
     `model.caveats` 被兩個地方畫:首頁與模型頁。以前首頁**直接插入**、模型頁走 `esc()`,
     同一句話在兩頁的意義不一樣 —— 寫 `<b>` 的話一頁粗體、另一頁印出 `<b>`。
     而實際上兩頁都在印星號:英冠那條寫了 `**強調**`,而前端沒有 Markdown 處理器
     (跟「註解裡的 Markdown 掉進 HTML 字串」同一條坑,只是這次在**資料**裡,
     所以掃原始碼的那條測試看不到它)。

     契約定成**純文字**,兩邊都 esc()。這樣寫 caveat 的人不必知道它會被畫在哪裡。 */
  {
    const files = [['pl', join(W, 'data', 'meta.json')],
      ['es1', join(W, 'data', 'leagues', 'es1', 'meta.json')],
      ['en2', join(W, 'data', 'leagues', 'en2', 'meta.json')]];
    const bad = [];
    for (const [lg, p] of files) {
      if (!existsSync(p)) continue;
      /* **掃整份 meta,不是只掃 caveats。** 第一版只掃 caveats,漏了 `intro` 與
         `boundaries` —— 而英冠那兩個欄位裡就各有一句 `**強調**`,在首頁上印出星號。
         這些欄位都是 build 寫給畫面的文案,同一條契約要一起守。 */
      const walk = (v, path) => {
        if (typeof v === 'string') {
          if (/\*\*/.test(v)) bad.push(`${lg}.${path}: 有 **(前端沒有 Markdown 處理器)`);
          if (/<[a-z/][a-z]*>/i.test(v)) bad.push(`${lg}.${path}: 有 HTML 標籤(有的畫面會 esc,印出原字)`);
          return;
        }
        if (Array.isArray(v)) { v.forEach((x, i) => walk(x, `${path}[${i}]`)); return; }
        if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k);
      };
      walk(JSON.parse(readFileSync(p, 'utf8')), '');
    }
    ok(bad.length === 0, 'meta 裡給畫面看的文案全是純文字(沒有 ** 也沒有 HTML 標籤)',
      bad.slice(0, 4).join(' / '));
    const idx = readFileSync(join(W, 'assets', 'js', 'page-index.js'), 'utf8');
    ok(/caveats\.map\(c => `<div class="dim">・\$\{C\.esc\(c\)\}/.test(idx),
      '首頁畫 caveats 走 esc()(跟模型頁同一個處理,契約才只有一條)');
  }

  /* ── HTML 字串裡不可以有 Markdown 的 ** ──
     本專案的**註解**大量用 `**強調**`,那是寫作風格、沒問題。
     但同樣的寫法掉進 innerHTML 的樣板字串裡,前端**沒有任何 Markdown 處理器** ——
     畫面上就直接印出兩顆星號。不拋錯、不影響功能,而 npm test 看不到版面,
     所以它可以在站上待很久沒有人發現(跟 `[object Object]` 那條同一類)。
     2026-09-09 實測抓到 5 處,其中 3 處是既有的(盃賽輪次說明、總覽的共識層說明、
     歐冠賽程說明),2 處是同一輪自己寫的。 */
  {
    /* 先把註解拿掉再找 —— 不然整份都是誤報。
       `**` 也是次方運算子,所以只認「星號後面緊接著非空白非數字」的那種。 */
    const stripComments = src => src
      .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))
      .replace(/(^|[^:])\/\/[^\n]*/g, (m, p) => p + ' '.repeat(m.length - p.length));
    const hits = [];
    for (const f of readdirSync(join(W, 'assets', 'js')).filter(x => x.endsWith('.js'))) {
      const clean = stripComments(readFileSync(join(W, 'assets', 'js', f), 'utf8'));
      for (const m of (clean.match(/\*\*[^*\n\d\s][^*\n]{0,60}\*\*/g) ?? [])) hits.push(`${f}: ${m}`);
    }
    ok(hits.length === 0, '前端的 HTML 字串裡沒有 Markdown 的 **(前端沒有 Markdown 處理器,會直接印出星號)',
      hits.slice(0, 6).join(' / '));
  }

  /* ── 聯賽名不准寫死在共用版面裡(2026-09-15)──
     單場分析頁的頁首印著 `西甲 ${f.season}・第 N 輪`,而那一段是「不是英超」的
     那條分支 —— 所以**英冠與德甲的每一個單場頁都寫著「西甲」**,而畫面其他地方
     完全正常、一個錯都不報。這是「前端把聯賽的事實寫死」的第四種:
     寫死的既不是數字、也不是「我們只做 X」、也不是「這一批是誰」,是**聯賽自己的名字**。

     掃之前一定要剝註解 —— 講這件事的註解(包括這一段)本身就寫著那幾個聯賽名,
     不剝的話這條測試會永遠紅在自己身上(「測試掃原始碼,而自己的註解就是誤報來源」)。
     只掃**樣板字串裡**的聯賽名:`C.LEAGUES[...].zh` 那種從註冊表讀的寫法不會被掃到。 */
  {
    const stripComments = src => src
      .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))
      .replace(/(^|[^:])\/\/[^\n]*/g, (m, p) => p + ' '.repeat(m.length - p.length));
    /* 共用版面 = 三個以上聯賽都會走到的那幾支。core.js 例外:註冊表本身在那裡。 */
    const SHARED = ['page-analysis.js', 'page-teams.js', 'page-players.js', 'page-index.js', 'tactics-view.js'];
    /* ── 人工交付的把關(2026-09-16,推薦順序第二項)──
       德義法的隊色 / 城市 / 球場 / 教練要人工交付。收件匣還沒到,所以這裡守的是
       **管道本身是對的**:核對器在、build 只讀核對後的產物、三個聯賽都掛上了。
       交付一到就會被檢查,不必有人記得回來加。 */
    {
      const teamsSrc = readFileSync(join(ROOT, 'scripts', 'verify-league-teams.mjs'), 'utf8');
      const coachSrc = readFileSync(join(ROOT, 'scripts', 'verify-league-coaches.mjs'), 'utf8');
      const core = readFileSync(join(ROOT, 'scripts', 'lib', 'team-delivery.mjs'), 'utf8');
      const en2 = readFileSync(join(ROOT, 'scripts', 'verify-championship-teams.mjs'), 'utf8');
      const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts;

      ok(['de1', 'it1', 'fr1'].every(k => pkg[`${k}:verify-teams`] && pkg[`${k}:verify-coaches`]),
        '德義法三個聯賽都有球隊與教練的核對指令');
      /* 四道核對的實作只能有一份 —— 各寫一份會慢慢分岔,而分岔的症狀是
         「某個聯賽的把關比別人鬆」,沒有人會發現。 */
      ok(/from '\.\/lib\/team-delivery\.mjs'/.test(teamsSrc) && /from '\.\/lib\/team-delivery\.mjs'/.test(en2),
        '球隊交付的核對實作是共用的(英冠與德義法同一份)');
      ok(!/function crestColours/.test(teamsSrc) && !/function crestColours/.test(en2),
        '沒有人自己再寫一份隊徽取色');
      /* 「沒有對照組」要回 null —— 0 會被讀成「查了 0 支、全過」 */
      ok(/control = null/.test(core) && /controlTeams = control \? 0 : null/.test(core),
        '沒有對照組時 controlTeams 是 null 不是 0');
      ok(/control: null/.test(teamsSrc), '德義法明確宣告沒有對照組');
      /* 教練的獨立來源是逐場正式名單,而且查不動要記 unverified 不是 confirmed */
      ok(/lineups/.test(coachSrc) && /'unverified'/.test(coachSrc) && /'conflict'/.test(coachSrc),
        '教練核對用逐場正式名單當獨立來源,查不動記 unverified');
      /* build 只讀核對後的產物,而且 sha 對不上要整批不採用 */
      const bl = readFileSync(join(ROOT, 'scripts', 'lib', 'build-league.mjs'), 'utf8');
      ok(/deliveryFile/.test(bl) && /inboxSha !== sha/.test(bl) && !/deliveryInbox\b[^\n]*JSON\.parse/.test(bl),
        'build 只讀核對後的產物,收件匣改過沒重跑核對就整批不採用');
      for (const f of ['build-bundesliga.mjs', 'build-serie-a.mjs', 'build-ligue-1.mjs']) {
        ok(/deliveryInbox: '/.test(readFileSync(join(ROOT, 'scripts', f), 'utf8')), `${f} 掛了交付收件匣`);
      }
      /* 賽後報告的**建立母體**要走兩季(烏龍球對帳數的是報告裡的事件),發布的才只有本季。
         2026-09-16 回填上一季 992 場時踩到:raw 從 27 場變成 333 場,而對帳還印「涵蓋 0/306」——
         因為報告只建在 `fixtures`(只有本季)上,回填進來的那一季一場都沒被走到,
         看起來像回填沒有用。產物那一頭由 test-league 守,這裡守程式碼那一頭。 */
      ok(/for \(const f of \[\.\.\.lastMatches, \.\.\.curMatches\]\) \{/.test(bl)
        && /const publishedReports = /.test(bl) && /reports: publishedReports/.test(bl),
        '賽後報告建在兩季的已完賽場次上(對帳要數得到上一季),但只發布本季');
    }

    /* ── 比賽夜的即時路徑,每個聯賽都要接上(2026-09-16)──
       德義法原本只有 football-data.co.uk 補比分,而那份以**天**為節奏:比賽當晚畫面上
       是「等待賽果」,隔天才有。接 FotMob 賽程端點要**三個清單同時有它**,少一個就等於沒接:
         fetch-fotmob-scores.mjs  沒有 → 根本不會去抓
         live-window.mjs          沒有 → 回「不認得的聯賽」,比賽夜的迴圈不會為它進場
         laliga-matchday.yml      沒有 → 抓了也不會在比賽夜跑
       三個都是手寫清單,而本站在手寫聯賽清單上已經犯過四次。 */
    {
      const dirs = readdirSync(join(W, 'data', 'leagues'), { withFileTypes: true })
        .filter(e => e.isDirectory()).map(e => e.name);
      const all = ['pl', ...dirs];
      const scores = readFileSync(join(ROOT, 'scripts', 'fetch-fotmob-scores.mjs'), 'utf8');
      const win = readFileSync(join(ROOT, 'scripts', 'live-window.mjs'), 'utf8');
      const wf = readFileSync(join(ROOT, '..', '.github', 'workflows', 'laliga-matchday.yml'), 'utf8');
      const lgsLine = wf.match(/^\s*LGS="([^"]+)"/m)?.[1]?.trim().split(/\s+/) ?? [];
      const missScores = all.filter(k => !new RegExp(`^\\s*${k}:\\s*\\{`, 'm').test(scores));
      const missWin = all.filter(k => !new RegExp(`^\\s*${k}:\\s*\\{`, 'm').test(win));
      /* 比賽夜迴圈那一份不含英超 —— 英超有自己的 epl-matchday.yml */
      const missWf = dirs.filter(k => !lgsLine.includes(k));
      ok(missScores.length === 0, '每個聯賽都在 FotMob 賽果抓取器的表裡', missScores.join('、'));
      ok(missWin.length === 0, '每個聯賽都在 live-window 的表裡(不然比賽夜不會進場)', missWin.join('、'));
      ok(lgsLine.length > 0 && missWf.length === 0,
        '每個聯賽都在比賽夜迴圈的 LGS 裡', `LGS=${lgsLine.join(' ')}${missWf.length ? '・缺 ' + missWf.join('、') : ''}`);
    }

    /* ── 導覽列上有的頁,它要的產物就一定要在(2026-09-16,使用者回報「有的頁面進不去」)──
       「探索」掛在**每一個**聯賽的導覽列上,而它第一個分頁就 `C.load('knowledge')` ——
       那份產物只有英超與西甲寫了。英冠德甲義甲法甲點進去 404,而且畫面停在
       「載入資料中…」不動:連錯誤訊息都沒有,比報錯還難判斷是什麼壞了。
       `npm run sweep` 每次都說「全部乾淨」,因為它把那幾頁當成跨聯賽的、只在英超開一次。

       所以這裡守的是**配對**而不是「每個聯賽都要有 knowledge.json」:
       導覽列有那一頁,產物才必須在 —— 哪天某個聯賽不掛探索了,這條不會變成假紅線。 */
    {
      const raw = readFileSync(join(W, 'assets', 'js', 'core.js'), 'utf8');
      const src = stripComments(raw);
      const i = src.indexOf('export const LEAGUES = {');
      const blk = src.slice(i, src.indexOf('\n};', i));
      /* 頁 → 它會載入的產物。只列「載不到就整頁壞掉」的那些,不是全部。 */
      const NEEDS = { explore: 'knowledge.json' };
      const miss = [];
      let parsed = 0;
      for (const m of blk.matchAll(/^\s*([a-z0-9]+):\s*\{([\s\S]*?)\},?\s*$/gm)) {
        const [, lg, body] = m;
        const om = body.match(/open:\s*(null|\[[^\]]*\])/);
        if (!om) continue;
        parsed++;
        const dir = lg === 'pl' ? join(W, 'data') : join(W, 'data', 'leagues', lg);
        for (const [page, file] of Object.entries(NEEDS)) {
          const open = om[1] === 'null' || om[1].includes(`'${page}'`);
          if (open && !existsSync(join(dir, file))) miss.push(`${lg} 掛了 ${page} 卻沒有 ${file}`);
        }
      }
      /* 解析不到就等於沒驗 —— 註冊表改寫法時這條要自己紅,不是靜靜跳過 */
      ok(parsed >= 6, `LEAGUES 註冊表解析得到 open 清單(${parsed} 個聯賽)`, `${parsed}`);
      ok(miss.length === 0, '導覽列上有的頁,它要的產物就一定要在', miss.join('、'));
    }

    /* 抓取類的腳本也有同一種寫死。`fetch-crests.mjs` 的開場白原本是
       `LEAGUE === 'es1' ? '西甲' : '英超'` —— 德甲義甲法甲跑起來全部印
       「抓取 N 支**英超**球隊的隊徽」。不影響產物,但 log 是這一步唯一的輸出,
       而下一個人就是靠它判斷抓對了沒。聯賽名一律從 profile 讀。 */
    {
      const src = stripComments(readFileSync(join(ROOT, 'scripts', 'fetch-crests.mjs'), 'utf8'));
      ok(/PROFILE\.label/.test(src) && !/\?\s*'(西甲|英超|德甲|義甲|法甲)'\s*:\s*'(西甲|英超|德甲|義甲|法甲)'/.test(src),
        '隊徽抓取器的聯賽名從 profile 讀,不是「不是西甲就是英超」的二元式');
    }

    /* **聯賽名單不可以寫死在這裡。** 第一版寫 `['英超','西甲','英冠','德甲']`,
       而加義甲法甲時沒有人回來改 —— 這條測試就會**靜靜不再檢查新聯賽**,
       而它守的正是「新聯賽被印成別的聯賽」。
       名字從 `core.js` 的 `LEAGUES` 註冊表讀:那是前端唯一的聯賽名出處,
       而這一條掃的就是前端。(改掃產物的 `leagueLabel` 行不通 —— 西甲的 meta
       沒有那個欄位,掃出來會**少掉西甲**,比寫死還糟。) */
    const NAMES = [...readFileSync(join(W, 'assets', 'js', 'core.js'), 'utf8')
      .slice(readFileSync(join(W, 'assets', 'js', 'core.js'), 'utf8').indexOf('export const LEAGUES = {'))
      .matchAll(/^\s*[a-z0-9]+:\s*\{\s*zh:\s*'([^']+)'/gm)].map(m => m[1]);
    const hits = [];
    for (const f of SHARED) {
      const p = join(W, 'assets', 'js', f);
      if (!existsSync(p)) continue;
      const clean = stripComments(readFileSync(p, 'utf8'));
      /* 判準是「聯賽名後面緊接著一個插值」—— 那一定是在組畫面上的句子。
         一般字串(例如比較用的 `lg === 'es1'`)不會長這樣,所以不在此列。
         **不要再加「這一行要有反引號」那道條件**:樣板字串是跨行的,
         出事的那一行(`<p>西甲 ${f.season}…`)上面一個反引號都沒有 ——
         第一版就是這樣寫的,於是把 bug 原樣貼回去它照樣是綠的。 */
      for (const line of clean.split('\n')) {
        for (const n of NAMES) {
          if (new RegExp(`${n}\\s*\\$\\{`).test(line)) hits.push(`${f}: ${line.trim().slice(0, 70)}`);
        }
      }
    }
    ok(hits.length === 0, '共用版面的樣板字串沒有寫死聯賽名(要從 LEAGUES 註冊表讀)',
      hits.slice(0, 4).join(' / '));
    /* 球員頁的 Understat 渲染器西甲與德義法共用,而它的標題是 `<h1>西甲球員</h1>` —— 聯賽名後面接的是字不是插值,
       上面那條看不到;德甲、義甲、法甲的球員頁從上線起都印著「西甲球員」(2026-10-31 才發現)。
       這一段整段不准出現任何聯賽的字面名(剝掉註解後),一律從註冊表讀 */
    {
      const pp = stripComments(readFileSync(join(W, 'assets', 'js', 'page-players.js'), 'utf8'));
      const seg = pp.slice(pp.indexOf('function renderUnderstat'), pp.indexOf('function renderAggregate'));
      const lit = NAMES.filter(n => seg.includes(n));
      ok(seg.length > 1000 && lit.length === 0, '球員頁的 Understat 渲染器(西甲與德義法共用)不寫死聯賽名', lit.join('、'));
    }
  }

  /* ── 跨聯賽 Elo 與歐冠賽前預測(2026-09-09 階段 C)──
     做法是把八個聯賽的域內賽果 + 歐冠場次餵進**同一個 Elo 池**,歐冠場次就是橋。
     這一組守三件事:證據還在(回測通過才給預測)、界線還在(沒評分就不給)、
     以及**橋沒有靜靜變少**(第一版只讀 leagueMatches,淘汰賽那 45 場/季掉了,
     橋從 219 掉到 152、回測從通過變成不通過,而且完全不報錯)。 */
  {
    const ap = join(W, 'data', 'ucl-elo.json');
    const bp = join(W, 'data', 'leagues', 'es1', 'ucl-elo.json');
    if (!existsSync(ap)) {
      console.log('  · 沒有 ucl-elo.json(需要 npm run ucl:leagues + build),這一節略過');
    } else {
      ok(existsSync(bp), '兩個聯賽都產出了 ucl-elo.json');
      /* **這一份不能用逐位元組比。** 其他三份跨聯賽產物可以,因為它們的輸入是固定的快取;
         而 ucl-elo 的輸入(FotMob 那十六個聯賽)是**分批補進來的**,
         同時這兩個複本由兩條工作流各自寫(epl-live 寫 pl、laliga-matchday 寫 es1)——
         補到一半時 es1 那份是用比較少的聯賽算的,兩份必然不同。
         實測 2026-09-09:pl 池 15,413 場 / 35 隊,es1 池 10,780 場 / 34 隊。
         那不是「各算一份」,是兩條流看到的快取新舊不同,下一次完整部署就會一致。

         所以改守**真正要守的東西**:
         一、欄位結構一樣(有人另寫一份實作的話,欄位一定會歪 —— 那是這條斷言的本意);
         二、pl 那份不可以比 es1 舊(pl 是完整管線最後寫的,永遠應該最新)。
         逐位元組那條留給輸入固定的另外三份。 */
      const A = JSON.parse(readFileSync(ap, 'utf8')), B = JSON.parse(readFileSync(bp, 'utf8'));
      ok(JSON.stringify(Object.keys(A).sort()) === JSON.stringify(Object.keys(B).sort()),
        '兩份 ucl-elo.json 的欄位結構一樣(不是各寫一份實作)',
        `${Object.keys(A).sort().join(',')} vs ${Object.keys(B).sort().join(',')}`);
      ok(A.pool.matches >= B.pool.matches && A.coverage.ratedTeams >= B.coverage.ratedTeams,
        '英超那份不比西甲舊(完整管線最後寫的是它)',
        `pl 池 ${A.pool.matches}/${A.coverage.ratedTeams} 隊 vs es1 ${B.pool.matches}/${B.coverage.ratedTeams} 隊`);
      if (readFileSync(ap, 'utf8') !== readFileSync(bp, 'utf8')) {
        console.log(`  · 兩份 ucl-elo.json 目前不同(FotMob 快取還在分批補:pl ${A.pool.matches} 場 / es1 ${B.pool.matches} 場)`
          + `—— 補完之後下一次完整部署會一致,只回報不擋`);
      }
      const m = JSON.parse(readFileSync(ap, 'utf8'));
      ok(!JSON.stringify(m).includes('builtAt') && !JSON.stringify(m).includes('retrievedAt'),
        'ucl-elo.json 裡沒有時間戳(不然兩個 build 永遠不會相同)');

      /* **鐵則二:沒有回測證據就不給預測。** 這一條是整個階段 C 的守門 ——
         拿掉它的話,哪天池子縮水、改善掉到雜訊裡,畫面照樣印勝率。 */
      ok(m.fixtures.length === 0 || m.model?.passes === true,
        '有預測就代表回測通過(改善 > 2 倍成對標準誤)',
        `fixtures=${m.fixtures.length} passes=${m.model?.passes} 改善=${m.model?.improvement}±${m.model?.se}`);
      if (m.model) {
        ok(m.model.rps < m.model.baseline, '回測 RPS 低於基準線',
          `${m.model.rps} vs ${m.model.baseline}`);
        ok(m.model.improvement > 2 * m.model.se === m.model.passes,
          'passes 就是「改善 > 2SE」本身,不是另外一個判斷');
        /* 兩季各自都要贏。只看合計的話,一季大贏一季小輸也會過 —— 
           而那代表模型只在某一季的條件下有效。本季場次太少不算。 */
        const full = m.model.perSeason.filter(x => x.n >= 50);
        ok(full.length >= 2, '至少兩季有足夠樣本可以分開看', JSON.stringify(m.model.perSeason));
        ok(full.every(x => x.rps < x.baseline), '每一個完整賽季各自看也都贏過基準線',
          full.map(x => `${x.season} ${x.rps}/${x.baseline}`).join('、'));
      }

      /* **橋不可以靜靜變少。** 兩季完整的歐冠各 189 場,扣掉 PK 場與
         沒有評分的球隊之後,實測 219 場。低於 200 就是有東西掉了 —— 
         最可能的原因是又只讀了 leagueMatches(聯賽階段)而漏掉淘汰賽。 */
      ok(m.pool.bridges >= 200, '歐冠橋的場次沒有掉(淘汰賽也收進來了)', `bridges=${m.pool.bridges}`);
      /* 池子分兩層,兩層的紅線不一樣:
         **核心八個**(openfootball)是骨幹,四季齊全、每個都該有幾百場 —— 少了就是快取沒抓到;
         **FotMob 那十六個**是分批補的(每次部署最多 20 個請求),所以場次會由少變多,
         拿場次當紅線會在補完之前一直紅,而紅久了就沒有人看(那條坑本站踩過)。 */
      const CORE = ['pl', 'es1', 'en2', 'de1', 'it1', 'fr1', 'nl1', 'pt1'];
      const core = m.pool.leagues.filter(l => CORE.includes(l.key));
      ok(core.length === 8, '核心八個聯賽都在池子裡',
        core.map(l => l.key).join(' '));
      ok(core.every(l => l.played > 500),
        '核心八個聯賽每個都有夠多的賽果(少於 500 場代表某一季的快取沒抓到)',
        core.map(l => `${l.key}:${l.played}`).join(' '));
      /* **十六個 FotMob 聯賽的 played 是 0,那是刻意的**(FOTMOB_MODE='bridge':
         只註冊球隊、不收域內賽果)。所以「每個聯賽都要有比賽」只能套在核心八個上。
         它們真正要守的是**球隊有被註冊** —— 沒註冊的話橋收不進來,
         而症狀只是少幾支球隊的預測,不會報錯。 */
      ok(core.every(l => l.played > 0), '核心八個聯賽都有比賽進池子',
        core.filter(l => !l.played).map(l => l.key).join(' '));
      ok(m.pool.leagues.length > core.length,
        '十六個 FotMob 聯賽有註冊進來(即使不收域內賽果)',
        `${m.pool.leagues.length} 個聯賽`);
      /* 一份快取都沒有的聯賽**只回報不擋** —— 補完之前本來就會有。
         但要印出來,不然它只是安靜地從清單消失(挪威/哈薩克春秋制那次)。 */
      console.log(`  · 跨聯賽評分:${m.pool.leagues.length} 個聯賽在池子裡`
        + `・還沒有快取的 ${m.pool.missingLeagues.length}`
        + (m.pool.missingLeagues.length ? `(${m.pool.missingLeagues.join('、')})` : '')
        + `(分批補,只回報不擋)`);

      /* **鐵則三:沒有評分就不給預測,不給一個猜的數字。** */
      const rated = new Set(Object.keys(m.ratings));
      const bad = m.fixtures.filter(f => !rated.has(String(f.home)) || !rated.has(String(f.away)));
      ok(bad.length === 0, '每一場預測的兩隊都有跨聯賽評分', `${bad.length} 場沒有`);
      ok(m.fixtures.every(f => Math.abs(f.p[0] + f.p[1] + f.p[2] - 1) < 0.01),
        '每一場的三個機率加起來是 1');
      /* 涵蓋率**只回報不擋**。這一條原本寫成 `ratedTeams < totalTeams`
         ——「一定要有球隊沒評分」—— 於是 2026-09-11 涵蓋補到 36/36 的那一刻它就紅了
         (Fenerbahçe 與 Sabah FK 踢完歐冠第一場,bridge 模式下評分就長出來,
         正是產物 `reason: 'no-bridge'` 預告的事)。**把「目標達成」寫成紅線**,
         跟 CLAUDE.md 那條「會隨資料變動的數字不要當 CI 紅線」是同一個錯;
         更難堪的是下面那一段註解本來就在警告這件事,而它上面這一條沒跟著改。
         真正該守的是**計數自己不矛盾**:評分數不可能超過球隊數。 */
      ok(m.coverage.totalTeams > 0 && m.coverage.ratedTeams <= m.coverage.totalTeams,
        '跨聯賽評分的涵蓋率記得下來,而且計數不矛盾',
        `${m.coverage.ratedTeams}/${m.coverage.totalTeams}`);
      console.log(`  · 歐冠本季涵蓋:${m.coverage.ratedTeams}/${m.coverage.totalTeams} 隊有評分`
        + `・${m.fixtures.length} 場有預測(會隨球隊踢完第一場而補齊,只回報不擋)`);
      /* 清單要跟計數對得起來 —— 有球隊沒評分就一定要列得出是誰,
         不然畫面講不出「為什麼這一場沒有預測」(鐵則四)。
         **不是「一定要有沒評分的球隊」** —— 全部都有評分是好事,那條會在補齊時紅。 */
      const gap = (m.coverage.totalTeams ?? 0) - m.coverage.ratedTeams;
      ok(gap <= 0 || m.coverage.unrated.length > 0,
        '有球隊沒評分時,名單列得出是誰(畫面要講得出為什麼沒有預測)',
        `缺 ${gap} 隊、清單 ${m.coverage.unrated.length} 筆`);

      /* 已經踢過的場次不給預測 —— 那不是預測,是回顧 */
      const done = new Set(uclSeasonMatches((ucl.seasons ?? []).find(x => x.current) ?? {})
        .filter(x => x.played).map(x => x.id));
      ok(m.fixtures.every(f => !done.has(f.id)), '已完賽的場次沒有預測');

      /* ── 產物要把「事實」講清楚,不要留給前端自己推 ──
         模型頁要講「哪些聯賽只註冊球隊、不收賽果」。從 `played === 0` 反推的話,
         模式一換(例如改收 N 季)推法就靜靜過期,而畫面完全正常。 */
      ok(m.pool.leagues.every(l => typeof l.results === 'boolean'),
        '每個聯賽都標了 results(域內賽果有沒有進池子)',
        m.pool.leagues.filter(l => typeof l.results !== 'boolean').map(l => l.key).join(' ') || '全部都有');
      ok(m.pool.leagues.some(l => l.results === false),
        'bridge 模式下有聯賽是「只註冊、不收賽果」',
        `${m.pool.leagues.filter(l => l.results === false).length} 個`);
      ok(m.pool.fotmobMode === 'bridge', '產物記著現行的池子組態', String(m.pool.fotmobMode));

      /* 「沒有評分」有兩種,意義完全不同,而**前端分不出來**:
         `unmapped` 是對照表接不上(本站的 bug,要修),
         `no-bridge` 是接得上但還沒踢過歐冠(等比賽就好)。
         沒有這個欄位的話,畫面只能二選一講,講錯就是誤導讀者。 */
      ok(m.coverage.unrated.every(x => x.reason === 'unmapped' || x.reason === 'no-bridge'),
        '沒有評分的球隊都標了原因(對照表接不上 vs 還沒踢過歐冠)',
        m.coverage.unrated.map(x => `${x.name}:${x.reason}`).join('、') || '(沒有)');
      /* `unmapped` 是**本站的問題**,只回報不擋 —— 擋的話新球隊進歐冠就會紅,
         而那時候要修的是對照表,不是這條測試。 */
      const unmapped = m.coverage.unrated.filter(x => x.reason === 'unmapped');
      if (unmapped.length) {
        console.log(`  · 跨聯賽對照表接不上 ${unmapped.length} 支球隊`
          + `(${unmapped.map(x => x.name).join('、')})——要補 data/manual/ucl-league-teams.json`);
      }

      /* ── 量測紀錄跟著產物走,前端不要自己抄一份 ──
         `rejected` 與 `poolTrials` 是**紀錄**(當時量的),模型頁直接讀。
         前端另抄一份的話,改了 lib 這邊那邊會悄悄過期 —— 姓名配對那條坑同一個道理。 */
      ok((m.rejected ?? []).length >= 2 && m.rejected.every(r => r.gain != null && r.se != null && r.why),
        '產物帶著「測過沒通過的修正」與它們的數字(給模型頁讀)',
        (m.rejected ?? []).map(r => `${r.name} ${r.gain}±${r.se}`).join('、'));
      ok((m.poolTrials ?? []).length >= 3 && m.poolTrials.some(t => t.passes === false),
        '產物帶著「收不收域內賽果」的三次量測(含沒通過的那一次)',
        (m.poolTrials ?? []).map(t => `${t.gain}±${t.se}${t.passes ? '' : '(沒過)'}`).join('、'));
    }
  }

  /* ── 兩個沒有通過回測的修正,不要再加回來 ──
     逐聯賽 Elo 補正與機率銳化都試過:一季調、另一季驗收,分別只有
     0.0009 ± 0.0079 與 0.0030 ± 0.0021,而且參數本身跨季互相矛盾。
     兩個都是「直覺上應該有用」的典型。理由寫在 lib/ucl-elo.mjs 的檔頭,
     這一條守著那段說明不會在重構時被清掉 —— 沒有它,下一個人會再做一次。 */
  {
    const src = readFileSync(join(ROOT, 'scripts', 'lib', 'ucl-elo.mjs'), 'utf8');
    ok(/逐聯賽的 Elo 補正/.test(src) && /0\.0009/.test(src),
      'ucl-elo.mjs 檔頭記著「逐聯賽補正沒有通過」與實測數字');
    ok(/機率銳化/.test(src) && /0\.0030/.test(src),
      'ucl-elo.mjs 檔頭記著「機率銳化沒有通過」與實測數字');
    /* 十六個聯賽的域內賽果**收了會變差**,這是量過的(0.2114 vs 收四季的 0.2349)。
       沒有這一條的話,下一個人看到「快取都抓了卻沒用」會很自然地把它打開。 */
    ok(/域內收全部四季/.test(src) && /0\.2349/.test(src),
      'ucl-elo.mjs 檔頭記著「收域內賽果會變差」與五種配置的實測表');
    ok(/成對比較是關鍵/.test(src),
      'ucl-elo.mjs 檔頭講明成對比較(不同配置能預測的場次不同,直接比平均會高估)');
    ok(!/leagueOffset|OFFSET_BY_LEAGUE|sharpen/i.test(src),
      'ucl-elo.mjs 沒有偷偷把補正加回來');
    /* 配置只能是驗收通過的那一個。改成收域內賽果要先重跑驗收 —— 
       這一條擋的是「順手打開看看」,不是擋改動本身。 */
    ok(/FOTMOB_MODE = 'bridge'/.test(src),
      '十六個聯賽維持「只註冊、不收域內賽果」(驗收通過的那個配置)',
      (/FOTMOB_MODE = '([^']+)'/.exec(src) ?? [])[1]);
  }

  /* ── 模型頁要講得出歐冠那個模型 ──
     站上有**兩個**模型(域內 + 跨聯賽),而模型頁一度只講域內那一個 ——
     歐冠頁掛著上百場預測,讀者在唯一該講出處的那一頁一個字都查不到。
     而且最後一句還寫死著「本站目前只做聯賽」,那句在階段 C 之後就是假的。
     這一組守著:講了、資料從產物來、而且三個聯賽都看得到。 */
  {
    const src = readFileSync(join(ROOT, 'web', 'assets', 'js', 'model-view.js'), 'utf8');
    ok(/跨聯賽評分|歐冠/.test(src), '模型頁講到歐冠那個模型');
    /* **一律從 pl 讀**:這是跨聯賽的產物,英冠沒有自己的一份。
       寫成 C.league() 的話整節會從英冠的模型頁靜靜消失(不報錯)。 */
    ok(/loadFrom\('pl', \['ucl-elo'\]\)/.test(src),
      '模型頁的 ucl-elo 從 pl 讀(英冠沒有自己的一份,寫 C.league() 會靜靜消失)');
    /* 數字一個都不准寫死在前端 —— 產物已經帶著它們了(rejected / poolTrials / model)。
       抄一份的話改了 lib/ucl-elo.mjs 這邊會悄悄過期,而畫面完全正常。 */
    const hard = ['0.0009', '0.0030', '0.0063', '0.0149', '0.0265', '0.0285', '0.2082', '0.2368', '0.2349']
      .filter(n => src.includes(n));
    ok(hard.length === 0, '模型頁沒有把跨聯賽模型的數字寫死(全部從產物讀)', hard.join(' '));
    /* **要掃的是進畫面的字串,不是註解** —— 這一段的註解本來就在講那句話,
       不剝掉的話這條測試永遠紅,而紅的原因跟它想守的事一點關係都沒有。
       (`**強調**` 那條掃描器踩過同一個坑,所以那邊也是先剝再掃。) */
    const clean = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    ok(!/本站目前只做聯賽/.test(clean),
      '模型頁不再寫「本站目前只做聯賽」(跨聯賽評分上線之後那句是假的)');

    /* 歐冠頁要接得到模型頁 —— 有預測而查不到出處,正是這個站唯一不該出現的狀況。 */
    const uv = readFileSync(join(ROOT, 'web', 'assets', 'js', 'ucl-view.js'), 'utf8');
    ok(/link\('model'\)/.test(uv), '歐冠的勝率區塊連得到模型驗證頁');
  }

  /* ── 歐冠頁的名字與隊徽是跨聯賽的一份 ──
     以前名字與隊徽是查「目前這個聯賽的 clubs.json」,而兩份 clubs 的隊碼
     **完全沒有交集**,於是同一支球隊在兩頁長得不一樣:Barcelona 在英超頁
     叫上游的 `Barça`、沒有隊徽,在西甲頁才是 `FC Barcelona` ——
     而標題寫著「英超與西甲・共 N 支」。這一組守著它不會再漂回去。 */
  {
    const ap = join(W, 'data', 'ucl-teams.json');
    const bp = join(W, 'data', 'leagues', 'es1', 'ucl-teams.json');
    ok(existsSync(ap) && existsSync(bp), '兩個聯賽都產出了 ucl-teams.json');
    if (existsSync(ap) && existsSync(bp)) {
      ok(readFileSync(ap, 'utf8') === readFileSync(bp, 'utf8'),
        '英超與西甲的 ucl-teams.json 逐位元組相同(跨聯賽只能有一份)');
      const at = JSON.parse(readFileSync(ap, 'utf8'));

      /* ucl.json 裡出現過的每一個隊碼都要在這一份裡 ——
         漏掉的那一支會退回顯示上游的縮寫,而且**只在其中一頁**,
         那正是這次要修掉的症狀。整份走一遍收 code,不列舉區塊,
         否則以後多一個區塊就會有一批球隊靜靜地少掉名字。 */
      const codes = new Set();
      const walk = v => {
        if (Array.isArray(v)) { for (const x of v) walk(x); return; }
        if (!v || typeof v !== 'object') return;
        if (typeof v.code === 'string' && v.code) codes.add(v.code);
        for (const x of Object.values(v)) walk(x);
      };
      walk(ucl);
      const have = new Set(at.teams.map(t => t.code));
      const missing = [...codes].filter(c => !have.has(c));
      ok(missing.length === 0, 'ucl.json 裡的每一個隊碼在 ucl-teams.json 都查得到名字',
        missing.join('、'));
      ok(at.teams.every(t => t.en && t.en !== t.code),
        '每一支都有本站自己的隊名(不是退回代號)');
      ok(at.teams.every(t => t.crest), '每一支都有隊徽',
        at.teams.filter(t => !t.crest).map(t => t.code).join('、'));
      ok(at.teams.some(t => t.league === 'pl') && at.teams.some(t => t.league === 'es1'),
        '兩個聯賽的球隊都收進來了(不是只有其中一邊)');
      const codesSorted = at.teams.map(t => t.code);
      ok(JSON.stringify(codesSorted) === JSON.stringify([...codesSorted].sort()),
        '順序固定(排序不固定的話兩個 build 產出就不會逐位元組相同)');

      /* **登錄順序**:跨聯賽那一份要先登錄,本聯賽的後登錄。
         registerTeams 是逐欄位覆蓋,反過來的話本聯賽比較完整的那筆
         (配色、球場、chartColor)會被只帶名字與隊徽的那筆蓋掉一部分。 */
      const src = readFileSync(join(W, 'assets', 'js', 'ucl-view.js'), 'utf8');
      const iShared = src.indexOf('C.registerTeams(uclTeams');
      const iLocal = src.indexOf('C.registerTeams(clubs)');
      ok(iShared > 0 && iLocal > 0 && iShared < iLocal,
        '歐冠頁先登錄跨聯賽那一份、再登錄本聯賽的');
      ok(/'ucl-teams'/.test(readFileSync(join(W, 'assets', 'js', 'page-cups.js'), 'utf8')),
        '盃賽頁真的載了 ucl-teams(歐冠視圖靠它)');

      /* 本季旗標與逐季名單。搜尋球員頁要標「本季在歐冠」,靠這兩個欄位;
         沒有它們就只能拿三季合起來的名單標,會把上季踢過、本季沒進的也標上。 */
      const cur = (ucl.seasons ?? []).filter(s => s.current);
      ok(cur.length === 1 && cur[0].label === ucl.seasons[0].label,
        'ucl.json 恰好一季標 current,而且是最新的那一季', cur.map(s => s.label).join('、'));
      ok(at.currentSeason === cur[0]?.label, 'ucl-teams 的 currentSeason 跟 ucl.json 一致', String(at.currentSeason));
      ok(at.teams.every(t => Array.isArray(t.seasons) && t.seasons.length), '每一隊都記了出現在哪幾季');
      const codesInCur = new Set();
      (function walk(v) {
        if (Array.isArray(v)) { v.forEach(walk); return; }
        if (!v || typeof v !== 'object') return;
        if (typeof v.code === 'string' && v.code) codesInCur.add(v.code);
        Object.values(v).forEach(walk);
      })(cur[0] ?? {});
      const inCur = at.teams.filter(t => t.seasons.includes(at.currentSeason)).map(t => t.code);
      ok(inCur.every(c => codesInCur.has(c)) && [...codesInCur].every(c => inCur.includes(c)),
        '「本季在歐冠」的名單跟本季資料裡出現的隊碼完全一致(不多不少)',
        `名單 ${inCur.length}・資料 ${codesInCur.size}`);

      /* 預設賽季 = 本季(使用者要求)。舊規則「第一個有踢過比賽的賽季」在本季開打前會跳到上一季 ——
         點進歐冠先看到去年的冠軍,像是資料沒更新。兩個視圖同一條規則,而且舊規則不能回來。 */
      const uclViewSrc = readFileSync(join(W, 'assets', 'js', 'ucl-view.js'), 'utf8');
      const cupsSrc = readFileSync(join(W, 'assets', 'js', 'page-cups.js'), 'utf8');
      ok(/seasons\.find\(s => s\.current\)/.test(uclViewSrc) && !/find\(s => s\.played > 0\)/.test(uclViewSrc),
        '歐冠視圖預設停在本季,不再用「有踢過比賽」當規則');
      ok(/ss\.find\(s => s\.current\)/.test(cupsSrc) && !/find\(s => s\.played > 0\)/.test(cupsSrc),
        '英格蘭盃賽預設停在本季,同一條規則');
      ok(/C\.compBadge\(c\.key\)/.test(cupsSrc), '盃賽分頁按鈕帶賽事色塊');
      const apSrc = readFileSync(join(W, 'assets', 'js', 'allplayers-view.js'), 'utf8');
      ok(/C\.compBadge\(p\.league, \{ label: true \}\)/.test(apSrc) && /inUcl\.has\(/.test(apSrc) && /currentSeason/.test(apSrc),
        '搜尋球員:每列帶聯賽色塊,本季在歐冠的球隊多一個歐冠色塊');
    }
  }

  const avail = (ucl.seasons ?? []).filter(s => s.availability === 'available');
  ok(avail.length >= 2, '至少兩季可用', `${avail.length} 季`);

  for (const s of avail) {
    const raw = JSON.parse(readFileSync(join(ROOT, 'data', 'raw', 'football-data', `ucl-${s.label}.json`), 'utf8'));
    const completed = s.total > 0 && s.played === s.total;

    /* ── 一、PK 場的比分 ──────────────────────────
       原始回傳的 fullTime = regularTime + extraTime + penalties(6 場實測全部成立)。
       直接印 fullTime 的話,2025-26 決賽會顯示成「PSG 5-4 Arsenal」,
       實際上是 1-1、PK 4-3 —— 那不是少一個欄位,是把冠軍講錯。 */
    let sumBad = 0;
    for (const m of raw.matches) {
      const sc = m.score ?? {};
      if (!sc.duration || sc.duration === 'REGULAR') continue;
      for (const side of ['home', 'away']) {
        const sum = (sc.regularTime?.[side] ?? 0) + (sc.extraTime?.[side] ?? 0) + (sc.penalties?.[side] ?? 0);
        if (sum !== sc.fullTime?.[side]) sumBad++;
      }
    }
    ok(sumBad === 0, `${s.label}:上游的 fullTime 仍等於 regular+et+pk(這條變了就要重看轉換)`, `${sumBad} 處不符`);

    const pkMatches = s.rounds.flatMap(r => r.ties.flatMap(t => t.legs)).filter(m => m.pens);
    if (completed) ok(pkMatches.length > 0, `${s.label}:完賽球季有 PK 場可以驗`);
    for (const m of pkMatches) {
      const rawM = raw.matches.find(x => x.id === m.id);
      const ftPair = [rawM.score.fullTime.home, rawM.score.fullTime.away];
      ok(JSON.stringify(m.final) !== JSON.stringify(ftPair),
        `${s.label}:PK 場的比分不是 fullTime(${m.home.name} vs ${m.away.name})`,
        `final ${JSON.stringify(m.final)} / fullTime ${JSON.stringify(ftPair)}`);
      const expect = [(rawM.score.regularTime?.home ?? 0) + (rawM.score.extraTime?.home ?? 0),
        (rawM.score.regularTime?.away ?? 0) + (rawM.score.extraTime?.away ?? 0)];
      ok(JSON.stringify(m.final) === JSON.stringify(expect),
        `${s.label}:PK 場的比分 = 正規時間 + 延長(${m.home.name} vs ${m.away.name})`);
    }

    /* ── 二、總比分不含 PK ────────────────────────
       PK 是總比分打平之後才踢的,加進去等於算兩次。 */
    for (const r of s.rounds) {
      for (const t of r.ties) {
        if (!t.aggregate) continue;
        const byId = new Map(t.teams.map(x => [x.id, 0]));
        for (const m of t.legs) {
          if (!m.final) continue;
          byId.set(m.home.id, byId.get(m.home.id) + m.final[0]);
          byId.set(m.away.id, byId.get(m.away.id) + m.final[1]);
        }
        const want = t.teams.map(x => byId.get(x.id));
        if (JSON.stringify(want) !== JSON.stringify(t.aggregate)) {
          ok(false, `${s.label} ${r.zh}:總比分是兩回合相加、不含 PK`,
            `${JSON.stringify(t.aggregate)} vs ${JSON.stringify(want)}`);
        }
        // PK 分勝負的那幾組,總比分一定是平的
        if (t.decidedBy === 'penalties') {
          ok(t.aggregate[0] === t.aggregate[1],
            `${s.label} ${r.zh}:PK 分勝負的組別總比分是平的`, JSON.stringify(t.aggregate));
        }
      }
    }

    /* ── 三、晉級核對(這一層唯一的獨立驗證,鐵則五)──
       總比分算錯、PK 判錯、兩回合配錯,任何一種都會讓這條對不上。 */
    ok(s.advancementProblems.length === 0,
      `${s.label}:每一組的晉級者都真的出現在下一輪`, JSON.stringify(s.advancementProblems));

    // 兩回合配對:淘汰賽每一組剛好兩場,決賽一場
    for (const r of s.rounds) {
      const want = r.stage === 'FINAL' ? 1 : 2;
      const bad = r.ties.filter(t => t.legs.length !== want);
      ok(bad.length === 0, `${s.label} ${r.zh}:每一組 ${want} 場`,
        bad.map(t => t.teams.map(x => x.name).join(' vs ')).join('、'));
    }

    /* ── 四、積分榜 ───────────────────────────── */
    ok(s.table.order === 'official', `${s.label}:名次取自官方積分榜,不是本站排的`, s.table.order);
    /* **場次數一樣卻積分對不上**才是紅線 —— 那代表有人算錯。
       場次數不同的是上游時差(`matches` 先更新、`standings` 晚幾小時),
       記在 `pending` 裡只回報不擋:實測 2026-09-10 比賽夜,比賽區 12 場完賽而
       積分榜只算了 6 場,剛贏球的 Barça 官方還是 0 分 —— 拿它比會報成「積分不符」,
       而那不是不一致,是兩邊涵蓋的比賽不同批。守在這上面會擋住整晚的部署
       (「已完賽場次一律收盤價」那次的同一課)。 */
    ok(s.table.mismatches.length === 0,
      `${s.label}:場次數一致的球隊,積分與進失球跟官方逐隊相同`,
      JSON.stringify(s.table.mismatches.slice(0, 3)));
    if ((s.table.pending ?? []).length) {
      console.log(`  · ${s.label}:官方積分榜還沒算進 ${s.table.pending.length} 隊的最新場次`
        + `(${s.table.pending.slice(0, 3).map(x => `${x.team} 本站 ${x.ours} 場/官方 ${x.official} 場`).join('、')})`
        + ` —— 上游時差,只回報不擋`);
    }
    ok(s.table.rows.length === s.teams, `${s.label}:積分榜的隊數等於參賽隊數`, `${s.table.rows.length} vs ${s.teams}`);

    // 三段結局只有在淘汰賽名單實際出現後才知道；未開賽時不按規則硬猜。
    if (s.outcomesKnown) {
      ok(s.bandBroken === false, `${s.label}:直接晉級 / 附加賽 / 淘汰三段的名次連續`, JSON.stringify(s.bands));
      ok(s.bands.auto?.count + s.bands.playoff?.count + s.bands.out?.count === s.table.rows.length,
        `${s.label}:三段加起來剛好是全部球隊`);
    } else {
      ok(Object.values(s.bands).every(v => v === null), `${s.label}:淘汰賽名單未出現時不編造晉級區間`, JSON.stringify(s.bands));
      ok(s.table.rows.every(r => r.outcome === null), `${s.label}:淘汰賽名單未出現時不先判定球隊結局`);
    }

    // 沒見過的比分類別出現就要紅 —— 代表上游有我們沒核對過的東西
    ok(s.unknownDurations.length === 0, `${s.label}:沒有未核對的比分類別`, s.unknownDurations.join('、'));
    ok(completed ? s.champion !== null : s.champion === null, `${s.label}:冠軍狀態符合球季是否完賽`);
    if (s.played === 0) ok(s.runs.length === 0, `${s.label}:尚未開賽時不把任何球隊誤標成冠軍`);
  }

  /* ── 六、人工交付的 FotMob 檔 ──────────────────
     鐵則五:協作方自己回報「檢查全過」不算數,要拿獨立來源逐場核對。
     這裡的獨立來源是 football-data.org(完全不同的供應商)。 */
  for (const s2 of avail) {
    const cc = s2.crossCheck;
    if (!cc) { ok(false, `${s2.label}:應該要有第二來源核對結果`); continue; }
    ok(cc.teamsMatched === cc.teamsTotal, `${s2.label}:FotMob 的 36 隊全部對得上主來源`,
      `${cc.teamsMatched}/${cc.teamsTotal}`);
    const completed = s2.total > 0 && s2.played === s2.total;
    if (completed) {
      ok(cc.aligned === cc.total, `${s2.label}:${cc.total} 場的日期與主客全部對得上`, `${cc.aligned}/${cc.total}`);
      ok(cc.problemCount === 0, `${s2.label}:兩個來源的比分 0 場不一致`,
        cc.problems.slice(0, 3).map(p => p.text).join(' / '));
      ok(cc.passed, `${s2.label}:完賽球季的第二來源核對通過`);
    }
    // 核對沒過就不可以採用球員榜 —— 這條守的是「不要挑一個喜歡的答案」(逐場累計那條路自己逐場核對,不吃這一條)
    ok(cc.passed || !s2.leaders || s2.playerLayer?.source === 'match-aggregate', `${s2.label}:核對沒過時不採用第二來源的球員榜`);
    if (s2.playerLayer) {
      const L = s2.playerLayer;
      ok(L.source === 'match-aggregate' && L.reconciled === L.matches - L.excluded.length && L.reconciled > 0,
        `${s2.label}:逐場累計的球員層每一場都對回比分,對不上的列在 excluded`, `${L.reconciled}/${L.matches},excluded ${L.excluded.length}`);
      /* 涵蓋(2026-11-05 改):已完賽而沒有逐場資料的場次由 lib 列在 pending。開賽 48 小時內的只回報 ——
         比賽夜隔天早上的部署,FotMob 的逐場詳情還沒齊是上游時差,不是本站算錯(「上游時差寫成 CI 紅線」那條坑;
         11-04、11-05 兩個早上就是這樣擋掉部署的)。超過 48 小時還沒補到才是管線壞了,那才紅。
         另守帳目:涵蓋的 + 還沒到的 = 已完賽,一場都不能不見。 */
      const pend = L.pending ?? [];
      const nowMs = Date.parse(JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'meta.json'), 'utf8')).generatedAt ?? '') || Date.now();   // 以建置時間為準,不是跑測試的那一刻
      const stale = pend.filter(p => !(Date.parse(p.kickoff ?? '') > nowMs - 48 * 3600e3));
      ok(L.matches + pend.length === s2.played, `${s2.label}:已完賽的每一場不是累計了、就是列在 pending(帳目對得起來)`,
        `累計 ${L.matches} + 還沒到 ${pend.length} vs 已完賽 ${s2.played}`);
      /* FotMob 被拒中(2026-12-11 起擋了兩輪部署):歐冠的賽果走 football-data.org 照樣進來,逐場詳情只有 FotMob,
         於是 12-08 那一輪五場永遠補不到 —— 那不是管線壞了,是來源停了(「來源整個停掉的那一天,這條會變成什麼?」)。
         閘門記著被拒時只回報;閘門打開(或沒有狀態檔)就照舊是紅線。畫面由 ucl.json 的 sourceAlerts 講。 */
      const fmOut = fotmobOutage();
      if (fmOut && stale.length) console.log(`  ⚠ ${s2.label}:${stale.length} 場已完賽超過 48 小時、沒有逐場資料 —— FotMob 被拒中(HTTP ${fmOut.status},最後確認 ${String(fmOut.checkedAt).slice(0, 10)}),只回報:${stale.slice(0, 5).map(p => p.key).join('、')}`);
      else ok(stale.length === 0, `${s2.label}:已完賽超過 48 小時的場次都有逐場資料`, stale.slice(0, 5).map(p => p.key).join('、'));
      const fresh = pend.filter(p => !stale.includes(p));
      if (fresh.length) console.log(`  · ${s2.label}:${fresh.length} 場已完賽、逐場資料還沒到(48 小時內,只回報):${fresh.map(p => p.key).join('、')}`);
      ok(Object.keys(s2.squads?.teams ?? {}).length === s2.teamsTotal, `${s2.label}:36 隊都有逐隊陣容`, String(Object.keys(s2.squads?.teams ?? {}).length));
      ok(/average/.test(s2.squads?.statMeta?.rating ?? '') && /total/.test(s2.squads?.statMeta?.shots_total ?? ''), `${s2.label}:累計版的欄位標題把單位講清楚(評分是逐場平均、射門是總數)`);
    }
    if (s2.leaders) {
      ok(s2.leaders.length >= 4, `${s2.label}:球員榜有多個類別`, String(s2.leaders.length));
      ok(s2.leaders.every(b => b.rows.length && b.rows.every(r => Number.isFinite(r.value))),
        `${s2.label}:每一榜都有名次而且值是數字`);
      ok(s2.leaders.every(b => Number.isFinite(b.pool)), `${s2.label}:每一榜都標了母體人數(不是完整名單)`);
    }
  }

  /* 隊名橋兩個實際踩過的坑。
     一、PSV:football-data 那邊整個隊名就叫 "PSV",當停用詞會變成空 token。
     二、Inter / Brest:全名是 "FC Internazionale Milano" 與 "Stade Brestois 29",
        跟 FotMob 的簡稱一個共同 token 都沒有 —— 一定要連 shortName 一起比。 */
  {
    const nameTokens = uclNameTokens;
    ok(nameTokens('PSV').length > 0, '隊名橋:PSV 不會被正規化成空的');
    ok(nameTokens('PSV Eindhoven').some(t => nameTokens('PSV').includes(t)),
      '隊名橋:PSV 與 PSV Eindhoven 有共同 token');
    ok(nameTokens('Olympiacos').join() === nameTokens('Olympiakos').join(), '隊名橋:c/k 拼法一致');
    ok(nameTokens('Pafos FC').join() === nameTokens('Paphos FC').join(), '隊名橋:f/ph 拼法一致');
  }

  /* ── 七、只有抽籤的那一季 ─────────────────────
     **不可以顯示開球時間與輪次** —— 上游那 144 場全部是同一個佔位時間、
     輪次全是 null。把佔位時間端上畫面就是編數字(鐵則一)。 */
  const draw = (ucl.seasons ?? []).filter(x => x.availability === 'draw-only');
  for (const d of draw) {
    ok(d.singleSource === true, `${d.label}:標記成單一來源(沒有第二份可以核對)`);
    ok(d.draw?.check?.sane === true, `${d.label}:抽籤結構自洽`, JSON.stringify(d.draw?.check));
    ok(d.draw.check.homePerTeam.length === 1 && d.draw.check.awayPerTeam.length === 1
      && d.draw.check.homePerTeam[0] === d.draw.check.awayPerTeam[0],
      `${d.label}:每隊主客場次數一樣`, JSON.stringify(d.draw.check));
    ok(d.draw.check.repeatedPairs === 0, `${d.label}:沒有重複的對戰組合`);
    ok(d.draw.check.distinctOpponents.join() === d.draw.check.playedPerTeam.join(),
      `${d.label}:每個對手只碰一次`);
    const json = JSON.stringify(d.draw);
    ok(!/kickoff|utcDate|"date"/i.test(json), `${d.label}:抽籤資料裡沒有開球時間(上游只有佔位值)`);
    ok(!/roundName|matchday/i.test(json), `${d.label}:抽籤資料裡沒有輪次(上游全是 null)`);
    ok(d.played === 0 && !d.champion, `${d.label}:沒有比分也沒有冠軍`);
    ok(d.teamsKnown > 0, `${d.label}:本站認得的球隊有對到隊碼`, `${d.teamsKnown}/${d.teamsTotal}`);
  }

  /* ── 五、導覽列 ─────────────────────────────
     歐冠與足球知識都在 SITE_PAGES(跨聯賽那一組)。
     **兩份清單都放的話導覽列會出現兩個「歐冠」** —— 這個實際發生過。 */
  const core = readFileSync(join(W, 'assets', 'js', 'core.js'), 'utf8');
  const siteBlock = core.match(/const SITE_PAGES = \[([\s\S]*?)\];/)?.[1] ?? '';
  const pagesBlock = core.match(/const PAGES = \[([\s\S]*?)\];/)?.[1] ?? '';
  const stripComments = t => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  /* 2026-08-29:歐冠+足總盃+聯賽盃併成單一「盃賽」入口(使用者要求)。
     ucl.html 留轉址,SITE_PAGES 只掛 cups。 */
  ok(/'cups'/.test(siteBlock) && !/'ucl'/.test(stripComments(siteBlock)),
    '盃賽(含歐冠)在 SITE_PAGES,ucl 不再單獨掛');
  ok(!/'ucl'/.test(stripComments(pagesBlock)) && !/\['cups'/.test(stripComments(pagesBlock)),
    '歐冠與盃賽都不在 PAGES(兩邊都放會出現重複分頁)');
  ok(/es1[\s\S]{0,200}open: \[[^\]]*'cups'/.test(core), '西甲開放盃賽(預設分頁是歐冠)');
  ok(/page-ucl[\s\S]{0,400}location\.replace/.test(readFileSync(join(W, 'assets', 'js', 'page-ucl.js'), 'utf8').replace(/^/,'page-ucl ')),
    'ucl.html 保留為轉址(舊連結不斷)');

  const bundle = readFileSync(join(ROOT, 'scripts', 'bundle.mjs'), 'utf8');
  ok(/const PAGES = \[[^\]]*'ucl'/.test(bundle), '單檔版有收歐冠頁(漏了的話點進去是空白)');
  ok(existsSync(join(W, 'ucl.html')), 'ucl.html 存在');

  /* 盃賽對手的隊徽。**一支球隊只存一份,用 sourceId 查表。**
     第一版把 data URI 直接掛在每一個球隊格上,同一支球隊在一季裡出現很多次 ——
     487 個位置 × 8.8 KB,cups.json 從 741 KB 漲到 5.2 MB、
     單檔版從 16.9 MB 漲到 25.6 MB。同一張圖存了幾百遍,而畫面看不出差別。 */
  {
    const cupsPath = join(W, 'data', 'cups.json');
    if (existsSync(cupsPath)) {
      const cupsData = JSON.parse(readFileSync(cupsPath, 'utf8'));
      const lookup = cupsData.crests ?? {};
      ok(Object.keys(lookup).length > 0, '盃賽對手隊徽:有查表', String(Object.keys(lookup).length));
      ok(Object.values(lookup).every(v => isImageRef(v, { webDir: join(ROOT, 'web') }, 'png')),
        '盃賽對手隊徽:全部是本站的 PNG 圖檔(不熱連外站;2026-09-26 起是 assets/img/h/ 的檔)');
      // 場次裡不可以再夾帶隊徽 —— 那就是把同一張圖存幾百遍
      let inline = 0;
      for (const c of cupsData.cups ?? []) for (const s2 of c.seasons ?? []) {
        for (const r of s2.rounds ?? []) for (const m of r.matches ?? []) {
          for (const side of ['home', 'away']) if (m[side]?.crest) inline++;
        }
      }
      ok(inline === 0, '盃賽對手隊徽:沒有掛在每一場上(同一張圖只存一份)', `${inline} 處`);
      // 有隊徽 ≠ 有身分:那些球隊仍然沒有隊碼
      const withCrestButCoded = Object.keys(lookup).length && (cupsData.cups ?? []).some(c =>
        (c.seasons ?? []).some(s2 => (s2.rounds ?? []).some(r => (r.matches ?? []).some(m =>
          ['home', 'away'].some(side => m[side]?.code && lookup[m[side]?.sourceId])))));
      ok(!withCrestButCoded, '盃賽對手隊徽:只補本站沒有的球隊,不覆蓋本站自己那份');
      const cupSrc3 = readFileSync(join(W, 'assets', 'js', 'page-cups.js'), 'utf8');
      /* **這一條以前釘的是 `CUP_CRESTS[t.sourceId]`,而那正是 bug 的一半。**
         那張查表刻意只收本站沒有隊碼的球隊,所以「只查它」等於有隊碼的一支都查不到;
         有隊碼的那一半當時走 C.badge(code),而 badge 查的是**目前聯賽**的名冊 ——
         站在西甲整排變成灰色三字母代碼。現在兩半都走 C.cupCrest(見「盃賽的球隊身分」那一節)。 */
      ok(/C\.cupCrest\(t, CUP_IDENT\)/.test(cupSrc3), '盃賽頁:隊徽走共用的 cupCrest(有無隊碼同一條)');
      ok(!/t\.crest/.test(cupSrc3), '盃賽頁:不再讀每場夾帶的隊徽');
    }
  }

  /* 對手層級。**這一節守的是 CLAUDE.md 陷阱表那條在這裡的第二次出現。**

     第一版的隊名正規化把字首與字尾的 AFC/FC 都去掉,於是:
       AFC Liverpool(第九級)  → 對成 Liverpool FC   → 標成「英超」
       Bournemouth FC(第九級) → 對成 AFC Bournemouth → 標成「英超」
     兩支第九級的球隊被標成英超,而且畫面上看起來完全正常。
     **字尾的 FC/AFC 是法人形式,字首的 AFC 是球隊身分的一部分** —— 只能去字尾。 */
  {
    ok(tierKey('Barnsley') === tierKey('Barnsley FC'), '層級隊名:字尾 FC 去掉(同一支球隊)');
    ok(tierKey('Barrow') === tierKey('Barrow AFC'), '層級隊名:字尾 AFC 去掉(同一支球隊)');
    ok(tierKey('AFC Liverpool') !== tierKey('Liverpool FC'),
      '層級隊名:**字首的 AFC 不可以去掉**(AFC Liverpool 不是 Liverpool)');
    ok(tierKey('Bournemouth FC') !== tierKey('AFC Bournemouth'),
      '層級隊名:Bournemouth FC 不是 AFC Bournemouth');
    ok(tierKey('AFC Wimbledon') === tierKey('AFC Wimbledon'), '層級隊名:兩邊都有字首 AFC 時照樣對得上');

    const tierPath = join(ROOT, 'data', 'manual', 'team-tiers.json');
    if (existsSync(tierPath)) {
      const store = JSON.parse(readFileSync(tierPath, 'utf8'));
      ok(Object.keys(store.seasons ?? {}).length >= 2, '層級名單:至少兩季');
      ok(lookupTier(store, 'AFC Liverpool', '2025-26') === null,
        '層級名單:AFC Liverpool 查不到層級(它不是英超那支)');
      ok(lookupTier(store, 'Bournemouth FC', '2025-26') === null,
        '層級名單:Bournemouth FC 查不到層級');
      const pv = lookupTier(store, 'Port Vale', '2025-26');
      ok(pv?.zh === '英甲' && pv.exact === true, '層級名單:Port Vale 2025-26 是英甲(當季精確)', JSON.stringify(pv));
      const pv27 = lookupTier(store, 'Port Vale', '2026-27');
      ok(pv27?.exact === false, '層級名單:本季查不到就退回別季,而且標記成非當季', JSON.stringify(pv27));
    }

    const cupsPath2 = join(W, 'data', 'cups.json');
    if (existsSync(cupsPath2)) {
      const cd = JSON.parse(readFileSync(cupsPath2, 'utf8'));
      const KNOWN_TIERS = new Set(['英超', '英冠', '英甲', '英乙']);
      let tagged = 0, badTier = 0, codedWithTier = 0, staleNoSeason = 0;
      for (const c of cd.cups ?? []) for (const s2 of c.seasons ?? []) {
        for (const r of s2.rounds ?? []) for (const m of r.matches ?? []) {
          for (const side of ['home', 'away']) {
            const t = m[side];
            if (!t?.tier) continue;
            tagged++;
            if (!KNOWN_TIERS.has(t.tier)) badTier++;
            if (t.code) codedWithTier++;
            // 非當季的層級一定要帶賽季,不然就是拿別季的事實講這一季
            if (t.tierSeason && t.tierSeason === s2.label) staleNoSeason++;
          }
        }
      }
      ok(tagged > 0, '產物:盃賽對手有標層級', String(tagged));
      ok(badTier === 0, '產物:層級只有四種已知的說法', String(badTier));
      ok(codedWithTier === 0, '產物:本站認得的球隊不掛層級標籤(那一格用本站自己的身分)');
      ok(staleNoSeason === 0, '產物:tierSeason 只在「不是當季」時才出現');
      // AFC Liverpool 這種第九級球隊在產物裡一定沒有層級
      let trap = 0;
      for (const c of cd.cups ?? []) for (const s2 of c.seasons ?? []) {
        for (const r of s2.rounds ?? []) for (const m of r.matches ?? []) {
          for (const side of ['home', 'away']) {
            const t = m[side];
            if (['AFC Liverpool', 'Bournemouth FC'].includes(t?.name) && t?.tier) trap++;
          }
        }
      }
      ok(trap === 0, '產物:AFC Liverpool / Bournemouth FC 沒有被標成英超');
    }
  }

  /* 盃賽頁:預設顯示哪幾輪要走 visibleRounds(),不要再散在樣板裡。
     「本站球隊還沒進場」那一支只顯示最新一輪 —— 全攤開是幾百場資格賽。 */
  const cupSrc2 = readFileSync(join(W, 'assets', 'js', 'page-cups.js'), 'utf8');
  ok(/function visibleRounds\(/.test(cupSrc2), '盃賽頁:預設輪次由 visibleRounds() 決定');
  ok(/noKnownYet\) return season\.rounds\.slice\(-1\)/.test(cupSrc2),
    '盃賽頁:本站球隊還沒進場時只顯示最新一輪');
  ok(cupSrc2.includes('season.noKnownYet'), '盃賽頁:資格賽說明會分辨「還沒進場」與「前 N 輪」');
  return fail;
}

/* 租借紀錄:人工交付的東西一定要核對過才能發布(鐵則五)。

   2026-08-28 那一份交付的 2024-25 整批是偽造的 —— 把 2025-26 複製一份、年份 -1。
   Leeds United 2024-25 在英冠,而檔案裡有 6 筆「2024-25 英超 / 母隊 Leeds」。
   協作方不會回報這件事,畫面上也看起來完全正常,所以這幾條要釘死。 */
/* 賽季模擬的名額(2026-09-26)。

   模擬原本一律數「後 3 名」當降級、`top6Pct` 被畫面拿去當英冠的「附加賽區」:
   德甲法甲的「降級」於是含第 16 名(那是跨聯賽附加賽,資料界線寫的卻是「直接降級」),
   英冠的「附加賽區」含直升的前 2 名(WHU 印 99%,真正落在 3~6 名的是 20%)。
   兩個都不拋錯、畫面完全正常 —— 數字在講另一件事。

   這裡守三層:英超產物的名額、模擬函式本身(合成聯賽,名額參數真的有照著數、而且不多抽亂數)、
   前端(附加賽區讀 playoffPct、球隊頁的「前四」只在沒有直升的聯賽出現)。
   其餘五個聯賽的產物在各自的測試裡對(名額由那支測試獨立講一次,不從產物讀)。 */
function checkSimZones() {
  let fail = 0;
  const ok = (cond, msg, extra = '') => { if (cond) console.log(`  ✓ ${msg}`); else { console.log(`  ✗ ${msg}${extra ? ` (${extra})` : ''}`); fail++; } };
  const strip = x => x.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  // ── 一、英超的產物:後 3 名直接降級,沒有直升與附加賽 ──
  const simPath = join(ROOT, 'web', 'data', 'sim.json');
  if (existsSync(simPath)) {
    const issues = simZoneIssues(JSON.parse(readFileSync(simPath, 'utf8')), { relegated: 3 });
    ok(issues.length === 0, '英超模擬:降級是後 3 名、沒有直升與附加賽欄位,跟 posDist 對得上', issues.slice(0, 3).join(' / '));
  } else console.log('  (還沒建置 sim.json,產物那一條略過)');

  // ── 二、模擬函式本身(合成的 6 隊聯賽,雙循環 30 場,全部未賽)──
  const codes = ['A', 'B', 'C', 'D', 'E', 'F'];
  const fixtures = codes.flatMap(h => codes.filter(a => a !== h).map(a => ({ home: h, away: a })));
  const model = { idx: new Map(), promoted: [] };   // 查不到隊 → lambdas 給固定的 1.4 / 1.2
  const base = { model, fixtures, codes, played: [], runs: 3000, seed: 7 };
  const plain = simulateSeason(base);
  const explicit3 = simulateSeason({ ...base, relegated: 3 });
  ok(JSON.stringify(plain) === JSON.stringify(explicit3), '預設名額就是「後 3 名」(不給 = 給 3,輸出逐字相同)');
  const zoned = simulateSeason({ ...base, relegated: 2, relegationPlayoff: true, promotion: 1, promotionPlayoff: 3 });
  const zi = simZoneIssues(zoned, { relegated: 2, relegationPlayoff: true, promotion: 1, promotionPlayoff: 3 });
  ok(zi.length === 0, '名額參數真的照著數:後 2 名降級、第 4 名降級附加賽、第 1 名直升、第 2~3 名附加賽區', zi.slice(0, 3).join(' / '));
  /* 名額只改「數哪幾名」,不可以多抽一個亂數 —— 不然英超西甲義甲的產物會跟著漂(實測修正前後三份逐位元組相同) */
  const same = k => zoned.every((r, i) => JSON.stringify(r[k]) === JSON.stringify(plain[i][k]));
  ok(zoned.every((r, i) => r.code === plain[i].code) && ['expectedPoints', 'expectedPos', 'titlePct', 'top4Pct', 'top6Pct', 'posDist'].every(same),
    '換了名額,其餘欄位逐字不變(沒有多抽亂數)');
  ok(zoned.every((r, i) => r.relegationPct <= plain[i].relegationPct), '後 2 名的降級機率不高於後 3 名的(方向對)');
  const throws = f => { try { f(); return false; } catch { return true; } };
  ok(throws(() => simulateSeason({ ...base, relegated: 0 })), '直接降級名額不是正整數會拋錯');
  ok(throws(() => simulateSeason({ ...base, promotionPlayoff: 3 })), '沒有直升名額卻給附加賽區會拋錯');
  ok(throws(() => simulateSeason({ ...base, promotion: 2, promotionPlayoff: 2 })), '附加賽區的最後一名不大於直升名額會拋錯');
  /* 反向:故意拿「後 3 名」的產物去對「後 2 名」的名額,核對器必須報錯 —— 不然上面那些綠燈什麼都沒守 */
  ok(simZoneIssues(plain, { relegated: 2 }).length > 0, '核對器抓得到「降級數成後 3 名」(負向對照)');
  /* 全隊加總那一條會先抓到上面那種;這一條是總和不變、數字掛錯隊 —— 只有逐列比對得出來 */
  const rev = plain.map(r => r.relegationPct).reverse();
  ok(simZoneIssues(plain.map((r, i) => ({ ...r, relegationPct: rev[i] })), { relegated: 3 }).length > 0,
    '核對器逐列比:總和對得上、但降級機率掛錯隊也抓得到(負向對照)');
  ok(simZoneIssues(plain.map(r => ({ ...r, promotionPct: 50, playoffPct: r.top6Pct })), { relegated: 3, promotion: 1, promotionPlayoff: 3 }).length > 0,
    '核對器抓得到「附加賽區拿 top6Pct 充數」(負向對照)');

  // ── 三、前端 ──
  const js = f => strip(readFileSync(join(ROOT, 'web', 'assets', 'js', f), 'utf8'));
  const table = js('sim-table.js');
  ok(/key: 'playoffPct', label: '附加賽區'/.test(table) && !/key: 'top6Pct', label: '附加賽區'/.test(table),
    '預測積分榜的「附加賽區」讀 playoffPct,不是 top6Pct(那含直升的前 2 名)');
  ok(/sim\[0\]\?\.relegationPlayoffPct != null/.test(table) && /label: '降級附加賽'/.test(table),
    '預測積分榜有降級附加賽的聯賽才畫那一欄(看資料,不寫死聯賽)');
  const teamsSrc = js('page-teams.js');
  const i4 = teamsSrc.indexOf("{ label: '前四', value: `${s.top4Pct}`");
  ok(i4 > 0 && /s\.promotionPct != null/.test(teamsSrc.slice(Math.max(0, i4 - 400), i4)),
    '球隊頁的「前四」只在沒有直升的聯賽出現(英冠換成直升與附加賽區)');
  ok(/label: '附加賽區', value: `\$\{s\.playoffPct\}`/.test(teamsSrc), '球隊頁的附加賽區讀 playoffPct');
  return fail;
}

/* 歷來交手(2026-09-26)。英冠與德義法的 build 原本寫 `r?.matches?.length`(headToHead 沒有這個欄位),
   h2h.json 整份是 {} —— 單場頁對每一場都印「以來沒有在這個聯賽交手過」,不拋錯。
   六個聯賽一起守(不變量見 lib/h2h-check.mjs),**聯賽清單掃 web/data/leagues/**,不手寫。 */
function checkH2H() {
  let fail = 0;
  const ok = (cond, msg, extra = '') => { if (cond) console.log(`  ✓ ${msg}`); else { console.log(`  ✗ ${msg}${extra ? ` (${extra})` : ''}`); fail++; } };
  const base = join(ROOT, 'web', 'data');
  const dirs = [['pl', base], ...(existsSync(join(base, 'leagues')) ? readdirSync(join(base, 'leagues')) : [])
    .filter(d => existsSync(join(base, 'leagues', d, 'h2h.json'))).map(d => [d, join(base, 'leagues', d)])];
  for (const [lg, dir] of dirs) {
    const rd = n => JSON.parse(readFileSync(join(dir, `${n}.json`), 'utf8'));
    if (!['meta', 'fixtures', 'results', 'h2h'].every(n => existsSync(join(dir, `${n}.json`)))) { console.log(`  (${lg} 還沒建置,略過)`); continue; }
    const meta = rd('meta'), fx = rd('fixtures');
    const { issues, pairs, expected } = h2hIssues({ h2h: rd('h2h'), results: rd('results'), fixtures: fx.fixtures ?? fx, currentSeason: meta.currentSeason });
    ok(issues.length === 0 && (expected === 0 || pairs > 0),
      `${lg} 歷來交手 ${pairs} 組:results.json 裡碰過面的 ${expected} 組每一場都在、勝和負加得起來`, issues.slice(0, 3).join(' / '));
  }
  /* 負向對照:整份空掉、少一場、鍵沒排序,核對器都要抓得到 —— 不然上面的綠燈什麼都沒守 */
  const results = [
    { season: '2025-26', home: 'AAA', away: 'BBB', played: true, fh: 1, fa: 0 },
    { season: '2026-27', home: 'BBB', away: 'AAA', played: true, fh: 2, fa: 2 },
    { season: '2026-27', home: 'AAA', away: 'BBB', played: true, fh: 0, fa: 1, stage: '附加賽' },
  ];
  const fixtures = [{ season: '2026-27', home: 'AAA', away: 'BBB' }, { season: '2026-27', home: 'BBB', away: 'AAA' }];
  const list = results.slice(0, 2).map(({ season, home, away, fh, fa }) => ({ season, date: season, home, away, fh, fa }));
  const good = { 'AAA|BBB': { games: 2, aWin: 1, draw: 1, bWin: 0, aGoals: 3, bGoals: 2, list } };
  ok(h2hIssues({ h2h: good, results, fixtures, currentSeason: '2026-27' }).issues.length === 0, '核對器:對的那一份過得去(附加賽不算進交手)');
  ok(h2hIssues({ h2h: {}, results, fixtures, currentSeason: '2026-27' }).issues.length > 0, '核對器抓得到整份空掉(負向對照)');
  ok(h2hIssues({ h2h: { 'AAA|BBB': { ...good['AAA|BBB'], games: 1, draw: 0, list: list.slice(0, 1) } }, results, fixtures, currentSeason: '2026-27' }).issues.length > 0,
    '核對器抓得到少一場(負向對照)');
  ok(h2hIssues({ h2h: { 'BBB|AAA': good['AAA|BBB'] }, results, fixtures, currentSeason: '2026-27' }).issues.length > 0, '核對器抓得到鍵沒排序(負向對照)');
  return fail;
}

/* 近況(2026-09-26)。英冠與德義法的 build 原本把 form.teams 寫成陣列,前端照隊碼查不到 ——
   四個聯賽的球隊頁印「尚無近期賽果。」、單場頁的近況整塊不見,而資料明明在。
   六個聯賽一起守(不變量見 lib/form-check.mjs),聯賽清單掃目錄。 */
function checkFormShape() {
  let fail = 0;
  const ok = (cond, msg, extra = '') => { if (cond) console.log(`  ✓ ${msg}`); else { console.log(`  ✗ ${msg}${extra ? ` (${extra})` : ''}`); fail++; } };
  const base = join(ROOT, 'web', 'data');
  const dirs = [['pl', base], ...(existsSync(join(base, 'leagues')) ? readdirSync(join(base, 'leagues')) : [])
    .filter(d => existsSync(join(base, 'leagues', d, 'form.json'))).map(d => [d, join(base, 'leagues', d)])];
  for (const [lg, dir] of dirs) {
    if (!['meta', 'fixtures', 'results', 'form'].every(n => existsSync(join(dir, `${n}.json`)))) { console.log(`  (${lg} 還沒建置,略過)`); continue; }
    const rd = n => JSON.parse(readFileSync(join(dir, `${n}.json`), 'utf8'));
    const fx = rd('fixtures');
    const { issues, checked, skipped } = formIssues({ form: rd('form'), results: rd('results'), fixtures: fx.fixtures ?? fx, currentSeason: rd('meta').currentSeason });
    ok(issues.length === 0 && checked > 0, `${lg} 近況:以隊碼為鍵、每一隊加得起來,近五場逐場對回 results.json(${checked} 場${skipped ? `,早於賽果檔的 ${skipped} 場不判` : ''})`,
      issues.slice(0, 3).join(' / '));
  }
  /* 負向對照:陣列形狀(原本那個 bug)、加總錯、比分錯,核對器都要抓得到 */
  const results = [{ season: '2026-27', date: '2026-09-01', home: 'AAA', away: 'BBB', played: true, fh: 2, fa: 1 }];
  const fixtures = [{ season: '2026-27', home: 'AAA', away: 'BBB' }];
  const rowA = { date: '2026-09-01', season: '2026-27', opp: 'BBB', venue: 'H', gf: 2, ga: 1, res: 'W' };
  const rowB = { date: '2026-09-01', season: '2026-27', opp: 'AAA', venue: 'A', gf: 1, ga: 2, res: 'L' };
  const sumOf = r => ({ games: 1, w: r.res === 'W' ? 1 : 0, d: 0, l: r.res === 'L' ? 1 : 0, gf: r.gf, ga: r.ga });
  const good = { teams: { AAA: { recent: [rowA], summary: sumOf(rowA) }, BBB: { recent: [rowB], summary: sumOf(rowB) } } };
  const run = form => formIssues({ form, results, fixtures, currentSeason: '2026-27' }).issues.length;
  ok(run(good) === 0, '核對器:對的那一份過得去');
  ok(run({ teams: [{ code: 'AAA', matches: [rowA] }] }) > 0, '核對器抓得到陣列形狀(原本那個 bug,負向對照)');
  ok(run({ teams: { ...good.teams, AAA: { recent: [rowA], summary: { ...sumOf(rowA), w: 0 } } } }) > 0, '核對器抓得到加總錯(負向對照)');
  ok(run({ teams: { ...good.teams, AAA: { recent: [{ ...rowA, gf: 3 }], summary: sumOf({ ...rowA, gf: 3 }) } } }) > 0, '核對器抓得到比分對不回賽果(負向對照)');
  return fail;
}

function checkLoans() {
  let fail = 0;
  const ok = (cond, label, extra = '') => {
    if (!cond) fail++;
    console.log(`  ${cond ? '✓' : '✗'} ${label}${extra ? ` (${extra})` : ''}`);
  };
  const vp = join(ROOT, 'data', 'loans-verified.json');
  if (!existsSync(vp)) {
    console.log('  · 沒有 data/loans-verified.json,跳過(執行 npm run loans:verify 產生)');
    return 0;
  }
  const v = JSON.parse(readFileSync(vp, 'utf8'));
  const inbox = JSON.parse(readFileSync(join(ROOT, 'data', 'manual', 'loans.json'), 'utf8'));

  // 一、發布的只能是核對過的兩種等級
  ok(v.records.every(r => r.verdict === 'confirmed' || r.verdict === 'consistent'),
    '發布的紀錄只有 confirmed 與 consistent',
    [...new Set(v.records.map(r => r.verdict))].join('/'));

  // 二、被判定矛盾的絕對不可以出現在發布清單裡
  const rejectedKeys = new Set((v.rejected ?? []).filter(r => r.kind === 'data')
    .map(r => `${r.season}|${r.player}|${r.loanClub}`));
  ok(v.records.every(r => !rejectedKeys.has(`${r.season}|${r.player}|${r.loanClub}`)),
    '與獨立來源衝突而被退回的紀錄沒有混進發布清單', `退回中 data 類 ${rejectedKeys.size} 筆`);

  /* 三、2024-25 的處置。

     這一條改過一次:第一份交付的 2024-25 是偽造的(從 2025-26 複製、年份 -1),
     所以當時斷言「收件匣不可以有 2024-25」。2026-08-28 的重做版**重新抽取**了那一季,
     再用同一條擋就變成擋真資料了。

     所以現在守的不是「有沒有 2024-25」,而是**它有沒有那個偽造的特徵** ——
     年份平移的指紋(下面第五條在發布清單上守著),以及每一筆有沒有自己的來源。 */
  const withSource = inbox.records.filter(r => r.source);
  ok(withSource.length === inbox.records.length,
    '收件匣每一筆都帶自己的來源網址(交回來的東西要查得到出處)',
    `${withSource.length} / ${inbox.records.length}`);
  ok(!!(inbox._delivery || inbox._excluded?.reason),
    '收件匣寫明了這一份是什麼、前一版發生過什麼');

  // 四、年份平移的指紋不可以出現在發布清單裡(這正是偽造那批的特徵)
  const g = new Map();
  for (const r of v.records) {
    if (!r.date) continue;
    const k = `${r.player}|${r.parentClub}|${r.loanClub}`;
    if (!g.has(k)) g.set(k, []);
    g.get(k).push(r.date);
  }
  let shifted = 0;
  for (const dates of g.values()) {
    for (let i = 0; i < dates.length; i++) {
      for (let j = i + 1; j < dates.length; j++) {
        if (dates[i].slice(5) === dates[j].slice(5)) shifted++;
      }
    }
  }
  ok(shifted === 0, '發布清單裡沒有「月日相同、只差年份」的複本', `${shifted} 組`);

  // 五、掛到球員身上的租借,等級要跟著走(畫面才分得出兩種)
  for (const [label, rel] of [['英超', join('web', 'data', 'players.json')],
    ['西甲', join('web', 'data', 'leagues', 'es1', 'players.json')]]) {
    const pf = join(ROOT, rel);
    if (!existsSync(pf)) continue;
    const players = JSON.parse(readFileSync(pf, 'utf8'));
    const list = (Array.isArray(players) ? players : Object.values(players)).flatMap(x => x.loans ?? []);
    ok(list.every(l => l.verdict === 'confirmed' || l.verdict === 'consistent'),
      `${label} 球員身上的租借都帶著核對等級`, `${list.length} 筆`);
  }

  // 六、核對結果要跟得上收件匣。對不上代表有人改了交付內容卻沒重跑核對 ——
  //     build 會拿舊的核對結果背書新的資料,而且不會有任何地方報錯。
  const inboxSha = createHash('sha256')
    .update(readFileSync(join(ROOT, 'data', 'manual', 'loans.json'))).digest('hex');
  ok(v.inboxSha === inboxSha, '核對結果是從目前這一版收件匣產生的',
    v.inboxSha ? `記錄 ${String(v.inboxSha).slice(0, 8)} vs 實際 ${inboxSha.slice(0, 8)}` : '產物沒有記錄雜湊');

  /* 七、核對器本身還有沒有在運作。

     原本這裡寫「一定要有退回紀錄,否則多半是它壞了」—— 那條是錯的:
     2026-08-28 的重做版交付通過了每一項檢查,退回 0 筆是資料乾淨,不是核對器壞掉。
     改成直接測那兩支純函式,而且測的正是**真的出過錯的那兩件事**。 */

  // 姓名比對曾經「姓氏唯一就回傳」,於是 Gustavo Nunes 比到 Matheus Nunes(2861 分鐘),
  // 核對器再拿那個分鐘去指控真紀錄是假的。名字首字母不同就不可以配對。
  /* **只能有一份比對實作。** 2026-08-28 這段程式在 verify-loans.mjs 與 lib/loans.mjs
     各有一份;我修好核對器那一份,另一份沒動 —— 於是實際掛到球員身上的那一步
     仍在對錯人,而且畫面上看不出來。實測 20 筆掛錯(Ben Nelson 的租借掛到
     Reiss Nelson、Gustavo Nunes 的掛到 Matheus Nunes)。這一條守住不准再複製回去。 */
  for (const f of ['lib/loans.mjs', 'verify-loans.mjs']) {
    const src = readFileSync(join(ROOT, 'scripts', f), 'utf8');
    ok(src.includes("from './names.mjs'") || src.includes("from './lib/names.mjs'"),
      `${f} 的姓名配對走共用的 lib/names.mjs`);
    ok(!/const\s+norm\s*=\s*s\s*=>\s*String\([\s\S]{0,80}normalize\('NFD'\)/.test(src),
      `${f} 沒有自己再寫一份姓名正規化`);
  }

  /* NFD 分解不掉的字母會被整個刪掉:Đorđe Petrović → "or e petrovic"。
     那比配不到更糟 —— 剩下的殘骸有機會撞到別人。 */
  ok(normName('Đorđe Petrović') === normName('Djordje Petrovic'),
    '姓名正規化:Đ 照通用音譯換成 Dj(交付檔寫 Djordje)',
    `${normName('Đorđe Petrović')} vs ${normName('Djordje Petrovic')}`);
  ok(nameMatchOne([{ n: 'Đorđe Petrović' }, { n: 'Nikola Milenković' }], 'Djordje Petrovic',
    { nameOf: x => x.n })?.n === 'Đorđe Petrović',
    '姓名配對:Đorđe Petrović 配得到交付檔的 Djordje Petrovic');
  ok(normName('Ø') === 'o' && normName('ß') === 'ss', '姓名正規化:Ø / ß 也處理');

  /* 同一個人在資料裡有多筆(西甲是一人一季一筆,966 筆裡 266 組是跨季重複)——
     不收成一個候選的話,exact 會配到兩筆然後判定不唯一,同一個人反而永遠配不上。 */
  const twoSeasons = [{ id: 7, n: 'Rafa Mir' }, { id: 7, n: 'Rafa Mir' }, { id: 9, n: 'Otro Jugador' }];
  ok(nameMatchOne(twoSeasons, 'Rafa Mir', { nameOf: x => x.n, idOf: x => x.id })?.id === 7,
    '姓名配對:同一個人的多筆紀錄收成一個候選,不會因為「不唯一」而放棄');

  const fpl = [{ n: 'Matheus Nunes' }, { n: 'Konstantinos Tsimikas' }, { n: 'Harry Wilson' }, { n: 'Ben Wilson' }];
  const nameOf = x => x.n;
  ok(loanMatchPerson(fpl, 'Gustavo Nunes', nameOf) === null,
    '姓名比對:姓氏相同但名字不同 → 不配對(Gustavo Nunes ≠ Matheus Nunes)');
  ok(loanMatchPerson(fpl, 'Kostas Tsimikas', nameOf)?.n === 'Konstantinos Tsimikas',
    '姓名比對:同姓且名字首字母相同且唯一 → 配得上(Kostas ↔ Konstantinos)');
  ok(loanMatchPerson(fpl, 'Wilson', nameOf) === null,
    '姓名比對:只有姓氏、對得到多個人 → 回 null 而不是猜一個');

  // 年份平移偵測:整批複製的指紋。2026-08-28 第一份交付有 14 組。
  const shiftedFixture = loanYearShifted([
    { player: 'A', parentClub: 'X', loanClub: 'Y', date: '2024-08-31' },
    { player: 'A', parentClub: 'X', loanClub: 'Y', date: '2025-08-31' },
    { player: 'B', parentClub: 'X', loanClub: 'Y', date: '2025-01-10' },
  ]);
  ok(shiftedFixture.size === 2, '年份平移偵測:月日相同、差整數年的兩筆會被標記', `標記 ${shiftedFixture.size} 筆`);
  return fail;
}


/* ── 盃賽的球隊身分是跨聯賽的(2026-09-14)──────────────────────────
   使用者只寫了四個字:「聯賽杯 球隊隊徽」。量出來的是:**站在西甲打開聯賽盃,
   27 支英格蘭球隊一支都沒有隊徽** —— 整排是灰色三字母代碼方塊(es1 74 個、en2 36 個),
   而同一張表裡第九級的 Fleetwood Town 有真隊徽與全名。

   根因不是資料缺,是**三個消費端都拿「目前站在哪個聯賽」的名冊查身分**:
     · 盃賽頁    C.badge(code) / C.name(code) → team() 查不到回的是樁 → 灰方塊 + 三字母
     · 總覽      只查 cups.json 的 crests,而那份**刻意只收本站沒有隊碼的球隊**
                 → 有隊碼的那些在「即將到來」一張隊徽都沒有(歐冠那幾列早就做對了)
     · 單場頁    site.colors 拿到樁的 ['#444','#888'] → 兩隊在球場圖與射門圖上同一個灰

   三條都不拋錯、`npm test` 也看不到版面,所以守在這裡:資料查得到、程式走同一條查法、
   沒有人再退回目前聯賽的名冊。 */

/* ── 關注球隊(2026-09-14,使用者要求的新功能)────────────────────
   這一層會出的錯全部**不會拋錯**:標到另一支球隊、把「查不到」印成「沒有」、
   單檔版整份死掉、資產戳沒換。所以逐條釘在這裡。 */
async function checkFollow() {
  let fail = 0;
  const ok = (cond, label, extra = '') => {
    if (!cond) fail++;
    console.log(`  ${cond ? '✔' : '✗'} ${label}${extra ? ` (${extra})` : ''}`);
  };
  const src = f => readFileSync(join(ROOT, 'web', 'assets', 'js', f), 'utf8');
  const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

  /* 一、儲存層。**存的是 (聯賽, 隊碼) 配對** —— 隊碼跨聯賽重複
     (BUR 在英超與英冠都有,Leeds / Ipswich / Leicester 同理)。
     只存隊碼的話,關注英冠的 Burnley 會在英超的積分榜上標到另一支球隊,
     而畫面看起來完全正常。 */
  const store = new Map();
  globalThis.localStorage ??= {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
  };
  globalThis.document ??= { addEventListener() {} };
  const F = await import('../web/assets/js/follow.js');

  F.writeFollows([{ lg: 'pl', code: 'BUR' }]);
  ok(F.isFollowed('pl', 'BUR') && !F.isFollowed('en2', 'BUR'),
    '同一個隊碼在不同聯賽是兩筆(BUR:英超有、英冠沒有)');
  ok(F.followedIn('pl').has('BUR') && !F.followedIn('en2').has('BUR'),
    'followedIn 只回這個聯賽的');
  ok(F.followedAnywhere().has('BUR'), 'followedAnywhere 不分聯賽(盃賽用)');

  const t1 = F.toggleFollow('pl', 'BUR');
  ok(t1.on === false && t1.saved === true && F.followCount() === 0, '再切一次就取消');
  F.toggleFollow('es1', 'BAR'); F.toggleFollow('es1', 'BAR'); F.toggleFollow('es1', 'BAR');
  ok(F.followCount() === 1, '切換是開關不是累加', `${F.followCount()}`);

  // 壞資料不可以讓整頁掛掉:讀出來一律是乾淨的陣列
  store.set('warroom:follow:v1', '{壞掉的 json');
  ok(Array.isArray(F.readFollows()) && F.readFollows().length === 0, '壞掉的 JSON 讀成空陣列,不拋錯');
  store.set('warroom:follow:v1', JSON.stringify({ v: 1, teams: [{ lg: 'pl' }, { code: 'ARS' }, { lg: 'pl', code: 'ARS' }, { lg: 'pl', code: 'ARS' }] }));
  ok(F.readFollows().length === 1, '缺欄位的丟掉、重複的只留一筆', JSON.stringify(F.readFollows()));

  /* 寫不進去要**回報失敗**,不能靜靜當成功 —— 無痕視窗會直接拋例外,
     而使用者會以為自己關注成功了,下一頁卻什麼都沒有。 */
  const realSet = globalThis.localStorage.setItem;
  globalThis.localStorage.setItem = () => { throw new Error('QuotaExceeded'); };
  ok(F.writeFollows([{ lg: 'pl', code: 'ARS' }]) === false, '存不進去時 writeFollows 回 false');
  ok(F.toggleFollow('pl', 'ARS').saved === false, 'toggleFollow 也把存不進去傳出來');
  globalThis.localStorage.setItem = realSet;

  /* 二、單檔版。共用模組一律 `export const` / `export function` ——
     打包是把 `export ` 字首剝掉再攤平,`export { a as b }` 剝完是語法錯誤,
     整份單檔版會死掉,**而分頁版完全正常**(2026-09-13 踩過)。 */
  for (const f of ['follow.js', 'follow-view.js', 'predict-view.js']) {
    ok(!/^export \{/m.test(src(f)), `${f} 沒有 export { } 的寫法(單檔版會死)`);
  }
  const bundleSrc = readFileSync(join(ROOT, 'scripts', 'bundle.mjs'), 'utf8');
  for (const m of ['follow', 'follow-view', 'predict-view']) {
    ok(new RegExp(`'${m}'`).test(bundleSrc), `bundle 的 SHARED 有 ${m}`);
  }
  /* 相依順序:共用模組引用共用模組時,被引用的要排前面(攤平之後就是宣告順序)。 */
  const order = n => bundleSrc.indexOf(`'${n}'`);
  ok(order('follow') < order('fixture-list') && order('follow') < order('follow-view'),
    'follow 排在引用它的模組前面');
  ok(order('predict-score') < order('predict-view'), 'predict-score 排在 predict-view 前面');

  /* 三、六個消費端都走共用的那一份。自己再寫一份 localStorage 讀取的話,
     鍵改了、形狀改了就會有一個地方悄悄過期(姓名配對那條坑的形狀)。 */
  for (const f of ['page-teams.js', 'page-index.js', 'live-board.js', 'news-view.js',
    'sim-table.js', 'fixture-list.js', 'page-cups.js', 'follow-view.js', 'predict-view.js']) {
    ok(/from '\.\/follow\.js/.test(src(f)), `${f} 從 follow.js 拿關注狀態`);
  }
  const others = ['page-teams.js', 'page-index.js', 'live-board.js', 'news-view.js', 'sim-table.js',
    'fixture-list.js', 'page-cups.js', 'follow-view.js', 'predict-view.js']
    .filter(f => /warroom:follow/.test(strip(src(f))));
  ok(others.length === 0, '沒有人自己再讀一次 localStorage 的鍵', others.join('、'));

  /* 可以關注的聯賽從註冊表算,不手寫。手寫的 ['pl','es1','en2'] 在德義法有了球隊頁與 ☆ 之後沒有人回來改,
     於是在德甲球隊頁按 ☆ 會存進去、「我的球隊」卻寫「還沒有關注任何球隊」(2026-09-24 全站掃描)。
     守**配對**:球隊頁在導覽列上的聯賽(沒有 open 清單 = 全開),就一定要在可關注的名單裡。 */
  {
    const fv = strip(src('follow-view.js'));
    const m = fv.match(/const FOLLOW_LEAGUES = ([\s\S]*?);\n/);
    const derived = !!m && /C\.LEAGUES/.test(m[1]) && !/\[\s*'pl'/.test(m[1]);
    ok(derived, '可關注的聯賽從 C.LEAGUES 算,不是手寫清單', m?.[1]?.slice(0, 80) ?? '找不到 FOLLOW_LEAGUES');
    ok(!/三個聯賽/.test(fv), '「我的球隊」不再寫死「三個聯賽」');
  }

  /* 四、**聯賽頁一律帶聯賽,只有盃賽頁可以不分聯賽。**
     盃賽裡的 BUR 就是 Burnley 這間俱樂部,他今年在哪一級無關;
     但聯賽頁用 followedAnywhere 的話,關注英冠的 Burnley 會標到英超那一支身上。 */
  const anywhereUsers = ['page-teams.js', 'page-index.js', 'live-board.js', 'news-view.js',
    'sim-table.js', 'fixture-list.js', 'follow-view.js', 'predict-view.js']
    .filter(f => /followedAnywhere/.test(strip(src(f))));
  ok(anywhereUsers.length === 0, '只有盃賽頁用不分聯賽的查法', anywhereUsers.join('、'));
  ok(/followedAnywhere/.test(strip(src('page-cups.js'))), '盃賽頁用不分聯賽的查法(那裡隊碼就是俱樂部)');

  /* 五、**積分榜只標色,不改順序。** 那張表的順序就是名次,
     把關注的搬到最上面會讓第 14 名出現在第一列,讀者會以為排錯了。 */
  const sim = strip(src('sim-table.js'));
  ok(/rowClass: r => \(mine\.has\(r\.code\) \? 'followed' : ''\)/.test(sim),
    '積分榜用 rowClass 標色');
  ok(!/sort\([^)]*mine\.has/.test(sim), '積分榜沒有依關注重排序');
  ok(/rowClass/.test(readFileSync(join(ROOT, 'web', 'assets', 'js', 'core.js'), 'utf8')),
    'core.js 的 table 支援 rowClass(六個表共用一份)');

  /* 六、動態的「只看我的球隊」**不可以把沒有球隊標記的那些藏起來**。
     這一頁的外電有一部分標題裡沒有本站認得的隊名,產物就沒有 team 欄位;
     藏起來的話讀者會漏掉自己的隊的新聞,而畫面上看不出少了東西(鐵則四)。
     **也不准改成用隊名關鍵字去撈** —— United / City 會把 Leeds、Sheffield、
     Newcastle 混在一起(「對錯人比對不到糟得多」)。 */
  const newsSrc = strip(src('news-view.js'));
  ok(/untagged/.test(newsSrc), '動態把沒有球隊標記的收成一區');
  ok(/teamsOf\(n\)\.length === 0/.test(newsSrc), '「沒有標記」看的是產物的欄位,不是關鍵字比對');

  /* 七、**「沒有傷停來源」與「沒有人受傷」是兩件事。**
     西甲有球員層但沒有傷停來源(capabilities.injuries === false,
     players-core 的 status 全是 null)—— 只看陣列長度的話會印
     「目前沒有傷停或停賽回報」,而那是假的(「0 是一個看起來很像答案的數字」)。 */
  ok(/capabilities\?\.injuries !== false/.test(strip(src('follow-view.js'))), '傷停那一區看 capabilities.injuries,不是看陣列長度');
  ok(/capabilities\?\.players === false/.test(strip(src('follow-view.js'))), '沒有球員層的聯賽另外講(兩種原因分得開)');
  // 產物真的是這樣:西甲 status 全 null、英超有非 a 的
  for (const [lg, p, expect] of [['pl', 'web/data/players-core.json', true],
    ['es1', 'web/data/leagues/es1/players-core.json', false]]) {
    const path = join(ROOT, ...p.split('/'));
    if (!existsSync(path)) continue;
    const arr = JSON.parse(readFileSync(path, 'utf8'));
    const has = arr.some(x => x.status && x.status !== 'a');
    ok(has === expect, `${lg} 的球員狀態欄位${expect ? '有內容' : '全是 null(所以不能印「沒有傷停」)'}`);
  }

  /* 八、**「接下來」每個賽事各取 N 場,合併之後才是真正的前 N 場。**
     2026-09-15 使用者回報「Arsenal 第三場是錯的」:聯賽只取**一場**、
     盃賽與歐冠取全部,合併排序切三場 —— 於是第三格是 10/13 的歐冠,
     而 **10/10 的英超對 Leeds 被整場跳過**,因為它從頭到尾沒進候選名單。
     畫面上完全看不出來:三場都是真的比賽、時間也照順序,只是中間少了一場。

     守的是一條**不會過期的性質**:排進前 N 的那幾場,時間都不晚於任何被排除的場次。
     斷言「第三場是 10/10 對 Leeds」的話,下一輪踢完就紅了(「把目標達成寫成 CI 紅線」那條坑)。 */
  const FV = await import('../web/assets/js/follow-view.js');
  {
    const plFx = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'fixtures.json'), 'utf8'));
    const codes = [...new Set(plFx.flatMap(f => [f.home, f.away]))];
    const key = f => f.kickoff ?? `${f.date ?? '9999-99-99'}T99:99`;
    let skipped = 0, short = 0;
    for (const code of codes) {
      const un = plFx.filter(f => !f.played && (f.home === code || f.away === code));
      const top = FV.nextLeagueMatches(plFx, code, 3);
      if (top.length !== Math.min(3, un.length)) short++;
      if (!top.length) continue;
      const last = String(key(top.at(-1)));
      const ids = new Set(top.map(f => f.id));
      // 被排除卻比「最後一場入選的」還早 = 有場次被跳過
      if (un.some(f => !ids.has(f.id) && String(key(f)) < last)) skipped++;
    }
    ok(short === 0, `${codes.length} 支球隊的「接下來」都取到該取的場數`, `${short} 支不足`);
    ok(skipped === 0, '沒有任何一場被跳過(前 N 場的時間都不晚於被排除的)', `${skipped} 支有跳號`);
    // 一場都取不到不是回 null,是回空陣列 —— 呼叫端會 spread 它
    ok(Array.isArray(FV.nextLeagueMatches([], 'XXX')), '沒有場次時回空陣列不是 null');
  }
  const fvSrc = strip(src('follow-view.js'));
  ok(/slice\(0, NEXT_N\)/.test(fvSrc) && /nextLeagueMatches\(data\.fixtures, t\.code\)/.test(fvSrc),
    '「各取幾場」與「合併後留幾場」用同一個常數(NEXT_N)');
  ok(/\.\.\.\(pool\.next\[code\] \?\? \[\]\)/.test(fvSrc), '聯賽那一份是陣列,不是單一場次');

  /* 九、**賽事標籤要是圖示。** `compBadge` 有 logo 才畫真圖,而 logo 在
     `competitions.json` 裡 —— 沒有 registerCompetitions 就退回縮寫色塊(EFL / PL / LL),
     而總覽與盃賽頁有註冊,於是同一個東西在兩頁長得不一樣(使用者 2026-09-15 回報)。 */
  ok(/C\.registerCompetitions\(/.test(fvSrc), '我的球隊有註冊賽事 logo(不然賽事標籤是縮寫色塊)');

  /* 十、匯出/匯入與「存在這台瀏覽器」那句話要在畫面上(鐵則四) */
  ok(/FOLLOW_STORAGE_NOTE/.test(src('follow-view.js')) && /換一台裝置/.test(src('follow.js')),
    '「換一台裝置就看不到」寫在畫面上');
  ok(/fvExport/.test(fvSrc) && /fvImport/.test(fvSrc), '有匯出與匯入');

  /* 十之一、球隊與預測合成一頁(2026-11-07,使用者:「球隊與預測想辦法合成一頁,選隊伍摺疊起來用勾選」):
     ① 「我的」那一頁沒有分頁,兩段各自一個容器、同時畫;② 選球隊是摺疊(外層一個、每個聯賽一個),
     一隊一個勾選框,寫入走 follow.js 的 toggleFollow(跟 ☆ 同一份);重畫時摺疊開合要保留(不然勾一支就整個收起來);
     ③ 球隊那一段變了,預測那一段只切 ★ 不重畫(重畫會洗掉還沒按儲存的比分)。 */
  {
    const pp = strip(src('page-predict.js')), pv = strip(src('predict-view.js'));
    ok(!/C\.tabs\(/.test(pp) && /id="mineTeams"/.test(pp) && /id="minePredict"/.test(pp)
      && /renderFollowTeams\(document\.getElementById\('mineTeams'\)/.test(pp)
      && /renderPredict\(document\.getElementById\('minePredict'\)\)/.test(pp),
      '「我的」是一頁:球隊與預測兩段各自一個容器,沒有分頁');
    ok(/<details class="card fold-card" data-fold="pick"/.test(fvSrc) && /<details class="pick-league" data-fold="lg:/.test(fvSrc)
      && /type="checkbox" data-follow-cb=/.test(fvSrc) && !/pickteam">\$\{followStar/.test(fvSrc)
      && /toggleFollow\(lg, code\)/.test(fvSrc),
      '選球隊是摺疊 + 勾選(外層與每個聯賽各一個摺疊),寫入走共用的 toggleFollow');
    ok(/details\[data-fold\]\[open\]/.test(fvSrc) && /if \(open\.has\(d\.dataset\.fold\)\) d\.open = true/.test(fvSrc),
      '重畫時保留摺疊的開合');
    ok(/onChange: \(\) => predictCtl\?\.refreshStars\(\)/.test(pp) && /refreshStars\(\) \{/.test(pv)
      && /data-pstar=/.test(pv) && /onChange\?\.\(follows\)/.test(fvSrc),
      '關注變了,預測那一段只切 ★、不重畫');
  }

  /* 十一、**主客用位置,不用符號**(使用者的決定,2026-09-15):主隊在左、客隊在右。
     驗的是**順序**不是字串:兩區各寫一套符號(藥丸 / vs / @)本來就要讀者記兩種,
     而位置化之後唯一會出錯的是「誰在左邊」—— 那是邏輯,掃原始碼守不住。 */
  {
    const base = { oppCode: 'XOP', compBadge: '', prob: null, kickoff: null, date: '2026-10-10' };
    const me = { code: 'XME', name: 'Me FC' };
    const atHome = FV.matchLine({ ...base, home: true }, me);
    const away = FV.matchLine({ ...base, home: false }, me);
    // 退回的色塊隊徽長成 `>代碼</span>`,拿它定位才不會比到 title 裡那一份
    ok(atHome.indexOf('>XME<') < atHome.indexOf('>XOP<'), '我方是主隊時,我方畫在左邊');
    ok(away.indexOf('>XOP<') < away.indexOf('>XME<'), '我方是客隊時,主隊(對手)畫在左邊');
    ok(!/class="pill tiny">[主客]</.test(atHome + away), '沒有「主 / 客」藥丸');
    ok(!/>vs<|>@</.test(atHome + away), '沒有 vs / @ 符號');
  }
  ok(!/'vs' : '@'/.test(fvSrc), '最近賽果也不用 vs / @');
  ok(/C\.badge\(f\.home\)[\s\S]{0,160}C\.badge\(f\.away\)/.test(fvSrc),
    '最近賽果的隊徽是主隊在左、客隊在右');
  ok(/\$\{f\.fh\}-\$\{f\.fa\}/.test(fvSrc), '比分照主客順序(主隊進球在前),不是「我方在前」');
  ok((fvSrc.match(/左邊主隊/g) ?? []).length >= 2, '兩個區塊的抬頭都講了約定(接下來、最近賽果)');

  /* 十二、**歐冠要走整份,不列舉區塊。** 淘汰賽的場次在 `rounds[].ties[].legs[]`,
     跟聯賽階段不同層。這條在九月**看不出來**(本季 rounds 是 0,二月才有),
     所以只能守寫法 + 用**有淘汰賽的那一季**驗函式本身。
     CLAUDE.md 那條坑(跨聯賽評分的橋只讀 leagueMatches、少 45 場)就是同一個。 */
  {
    const CORE = await import('../web/assets/js/core.js');
    const uclPath = join(ROOT, 'web', 'data', 'ucl.json');
    if (existsSync(uclPath)) {
      const ucl = JSON.parse(readFileSync(uclPath, 'utf8'));
      const past = (ucl.seasons ?? []).find(x => (x.rounds ?? []).length);
      if (past) {
        const legs = (past.rounds ?? []).flatMap(r => (r.ties ?? []).flatMap(t => t.legs ?? []));
        const got = CORE.uclSeasonMatches(past);
        ok(legs.length > 0 && got.length === (past.leagueMatches?.length ?? 0) + legs.length,
          `一季歐冠收得到聯賽階段 + 淘汰賽(${past.leagueMatches?.length ?? 0} + ${legs.length})`,
          `收到 ${got.length}`);
      } else { console.log('  · 沒有帶淘汰賽的賽季可驗,略過'); }
    }
    for (const f of ['follow-view.js', 'page-overview.js']) {
      const t = strip(src(f));
      ok(/C\.uclSeasonMatches\(/.test(t), `${f} 用共用的那一份收歐冠場次`);
      ok(!/leagueMatches/.test(t), `${f} 沒有自己只讀 leagueMatches(淘汰賽會靜靜掉隊)`);
    }
    // 輪次說明要看 stage:淘汰賽的 legs 也有 matchday(1 / 2 = 首 / 次回合)
    ok(/LEAGUE_STAGE/.test(strip(src('page-overview.js'))),
      '總覽的輪次說明分得出聯賽階段與淘汰賽(不然十六強會標成「聯賽階段第 1 輪」)');
  }
  return fail;
}

/* 總覽「即將到來」的賽事勾選(2026-09-26,使用者:「總攬可以勾選要看到即將到來的賽事類別 例如 英超 歐冠」)。

   測試看不到 DOM,所以規則收在 core.js 的純函式(parseCompPicks / shownComps / 讀寫),這裡逐條驗;
   頁面那一頭守的是「表、窗外摘要、格子上的場數、新勾的聯賽補抓即時比分」都走同一份勾選。
   真的在瀏覽器裡點過(兩個時間點 × 兩個寬度、重新整理、鍵盤、無痕視窗)—— 變更紀錄 2026-09-26。 */
async function checkUpcomingPicks() {
  let fail = 0;
  const ok = (cond, label, extra = '') => {
    if (!cond) fail++;
    console.log(`  ${cond ? '✔' : '✗'} ${label}${!cond && extra ? ` —— 得到 ${extra}` : ''}`);
  };
  // 被測的函式拋例外時要記成一條 ✗,不是讓整支測試掛掉(掛掉的話負向對照數不到它)
  const tryOr = (fn, dflt) => { try { return fn(); } catch { return dflt; } };
  const src = f => readFileSync(join(ROOT, 'web', 'assets', 'js', f), 'utf8');
  const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  globalThis.document ??= { addEventListener() {} };
  const V = await import('../web/assets/js/core.js');
  const keys = set => [...(set ?? [])].sort().join(',');

  /* 一、要顯示哪幾個。**存的是讀者改過的那幾格**,沒改過的照預設 ——
     存整份「要顯示的」的話,以後多一個賽事,存過選擇的人永遠看不到它。 */
  const comps = [{ key: 'pl', on: true }, { key: 'en2', on: false }, { key: 'ucl' }];
  ok(keys(V.shownComps(comps, {})) === 'pl,ucl', '沒改過就照預設(英冠預設不勾;沒寫 on 的是勾)', keys(V.shownComps(comps, {})));
  ok(keys(V.shownComps(comps, { en2: true, pl: false })) === 'en2,ucl', '改過的照讀者,沒改過的那一格照預設',
    keys(V.shownComps(comps, { en2: true, pl: false })));
  ok(V.shownComps([...comps, { key: 'facup', on: true }], { pl: false, en2: true }).has('facup'),
    '讀者存過選擇之後才出現的賽事,照它自己的預設出現(足總盃 2026-27 上游還沒發布)');
  ok(keys(V.shownComps(comps, { zz: true })) === 'pl,ucl', '存著的鍵不在清單上的不理(不會冒出一個不存在的賽事)');
  ok(keys(V.shownComps(comps, { pl: 'false', en2: 1 })) === 'pl,ucl', '只認布林值:字串 "false" 與 1 都當成沒改過',
    keys(V.shownComps(comps, { pl: 'false', en2: 1 })));

  // 二、從瀏覽器讀進來的東西一律可能是壞的
  const bad = tryOr(() => V.parseCompPicks('{壞掉的 json'), 'threw');
  ok(bad !== 'threw' && Object.keys(bad).length === 0, '壞掉的 JSON 讀成沒改過,不拋錯', String(bad === 'threw' ? '拋了例外' : JSON.stringify(bad)));
  ok([null, '[1,2]', '"x"', JSON.stringify({ v: 1 })].every(r => Object.keys(tryOr(() => V.parseCompPicks(r), { x: 1 })).length === 0),
    'null、陣列、字串與沒有 picks 的舊形狀都讀成沒改過');
  const parsed = tryOr(() => V.parseCompPicks(JSON.stringify({ v: 1, picks: { pl: false, en2: true, x: 'y', z: null } })), null);
  ok(JSON.stringify(parsed) === JSON.stringify({ pl: false, en2: true }), '只留布林值', JSON.stringify(parsed));

  /* 三、存取。**這個鍵存在讀者的瀏覽器裡,發布之後就是契約** —— 改了名字,
     每個人存過的選擇都變成對不到的孤兒,而且一個錯都不報(「我的預測」那條坑)。 */
  ok(V.UPCOMING_PICKS_KEY === 'warroom:upcoming-comps:v1', '儲存鍵沒有改名(改了,讀者存過的勾選會全部失效)', V.UPCOMING_PICKS_KEY);
  const store = new Map();
  const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const fake = { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
  Object.defineProperty(globalThis, 'localStorage', { value: fake, configurable: true, writable: true });
  try {
    ok(tryOr(() => V.writeCompPicks({ es1: false, en2: true }), 'threw') === true
      && JSON.stringify(tryOr(() => V.readCompPicks(), null)) === JSON.stringify({ es1: false, en2: true }),
      '寫進去讀得回來(只存改過的那兩格)', store.get('warroom:upcoming-comps:v1'));
    /* 無痕視窗與擋掉網站資料時 localStorage 會**直接拋例外** —— 讀要當成沒改過,
       寫要回 false,畫面才講得出「存不起來」(靜靜失敗的話讀者會以為存了) */
    fake.setItem = () => { throw new Error('QuotaExceeded'); };
    ok(tryOr(() => V.writeCompPicks({ pl: false }), 'threw') === false, '存不進去時 writeCompPicks 回 false,不拋錯');
    fake.getItem = () => { throw new Error('SecurityError'); };
    const r = tryOr(() => V.readCompPicks(), 'threw');
    ok(r !== 'threw' && Object.keys(r).length === 0, '讀不到時 readCompPicks 當成沒改過,不拋錯');
  } finally {
    if (had) Object.defineProperty(globalThis, 'localStorage', had); else delete globalThis.localStorage;
  }

  /* 四、頁面接線。規則在 core,頁面要守的是**每一個會顯示賽事的地方都走同一份勾選** ——
     表濾了而窗外摘要沒濾,讀者取消的賽事就會從摘要冒出來;格子上的場數若從「濾過的」算,
     沒勾的那幾格永遠是 0,讀者看不出關掉的那裡面還有比賽。 */
  const ov = strip(src('page-overview.js'));
  const list = ov.match(/const upcomingComps = \[([\s\S]*?)\n  \];/)?.[1] ?? '';
  ok(/leagues\.map\(\(\{ lg \}\) =>/.test(list)
    && /\(shared\.ucl\?\.seasons \?\? \[\]\)\.some\(s => s\.current\) \?/.test(list)
    && /cupList\.filter\(c => \(c\.seasons \?\? \[\]\)\.some\(s => s\.current\)\)/.test(list)
    && !/key: '(pl|es1|en2|de1|it1|fr1|facup|eflcup)'/.test(list),
    '勾選清單從資料長出來(聯賽照載得到的、盃賽與歐冠要有本季),不是手寫', list.slice(0, 60));
  ok(/C\.readCompPicks\(\)/.test(ov) && /C\.writeCompPicks\(/.test(ov) && /C\.shownComps\(upcomingComps, picks\)/.test(ov)
    && !/warroom:upcoming-comps/.test(ov), '頁面走 core 的讀寫與判斷,沒有自己再讀一次那個鍵');
  /* 2026-12-01(N2)起首屏多一列「今天」:先濾勾選(upcomingAll),再扣掉上了首屏的(upcoming)才進表 ——
     表與首屏都只吃 upcomingAll,沒勾的賽事兩邊都不會出現 */
  ok(/const upcomingAll = all\.filter\(u => shown\.has\(u\.compKey\)\)/.test(ov)
    && /const upcoming = upcomingAll\.filter\(/.test(ov) && /pickToday\(\[\.\.\.upcomingAll,/.test(ov) && /C\.table\(upcoming,/.test(ov),
    '表只列勾著的賽事(首屏「今天」那一列也是)');
  const beyond = ov.slice(ov.indexOf('const beyondOf = (present, shown) =>'), ov.indexOf('const picksHtml'));
  ok(/beyondOf\(new Set\(upcomingAll\.map\(u => u\.compKey\)\), shown\)/.test(ov)
    && /!shown\.has\(lg\) \|\| present\.has\(lg\)/.test(beyond)
    && /!shown\.has\(cup\.key\) \|\| present\.has\(cup\.key\)/.test(beyond)
    && /!shown\.has\('ucl'\) \|\| present\.has\('ucl'\)/.test(beyond),
    '窗外的下一批也只講勾著的(聯賽、盃賽、歐冠三段都是)');
  ok(/picksHtml\(all, shown\)/.test(ov) && /const count = key => all\.filter\(u => u\.compKey === key\)\.length/.test(ov)
    && /const n = count\(c\.key\)/.test(ov) && /沒勾的賽事另有/.test(ov), '格子上的場數從全部場次算(沒勾的也算),沒勾的有場次時講出來');
  ok(/沒有勾選任何賽事/.test(ov) && /picksSaved = C\.writeCompPicks\(picks\)/.test(ov) && /存不起來/.test(ov),
    '全部取消時講「沒有勾選任何賽事」;存不起來(無痕視窗)時講出來');
  /* 單檔版換頁不會換掉 #app,掛在它上面的監聽每回到總覽一次就多一份 —— 所以掛在元素的屬性上 */
  ok(!/app\.addEventListener\(/.test(ov) && /el\.onchange = \(\) => setPicks\(/.test(ov),
    '勾選的事件掛在元素的 onchange 上,不在 #app 上 addEventListener(單檔版會一次比一次多)');
  /* 新勾的聯賽還沒拿過 raw 那份即時快照:不補抓的話,它印的是部署快照的比分,而沒有任何地方講它是舊的 */
  ok(/overlaid\.add\(lg\)/.test(ov) && /!overlaid\.has\(x\.lg\)/.test(ov) && /overlayLeagueLive\(late\)/.test(ov)
    && /async \(list = leagues\.filter\(x => shownNow\(\)\.has\(x\.lg\)\)\)/.test(ov),
    '即時比分只抓勾著的聯賽,之後才勾的補抓一次');

  /* 五、國家隊(2026-09-26,使用者:「國家隊也加進勾選」)。一格一個賽事家族,前面一格一次勾整組;
     名字走國家隊頁同一支 —— 各寫一份的話,「還沒決定的參與者」那種形狀改了一邊另一邊會悄悄過期。 */
  const teams = { Japan: { zh: '日本' } };
  ok(V.intlSideName({ key: 'Japan' }, teams) === '日本' && V.intlSideName({ key: 'Wales' }, teams) === 'Wales'
    && V.intlSideName({ name: '1A', key: null, tbd: true, label: 'A 組第 1 名' }, teams) === 'A 組第 1 名'
    && V.intlSideName({ name: 'Tahiti', key: null }, teams) === 'Tahiti' && V.intlSideName(null, teams) === '待定',
    'intlSideName:認得的印中文、字典裡沒有的印 key、還沒決定的印產物的說法、對不上的照印上游、沒有就是「待定」');
  const intlSrc = strip(src('intl-view.js'));
  ok(/const sideLabel = t => C\.intlSideName\(t, D\.teams\)/.test(intlSrc) && !/t\?\.tbd \? t\.label/.test(intlSrc),
    '國家隊頁的 sideLabel 走 core 那一支,沒有自己再寫一份');
  ok(/C\.intlSideName\(f\.home, intl\.teams\)/.test(ov) && /C\.intlSideName\(f\.away, intl\.teams\)/.test(ov),
    '總覽的國家隊列也走 core 那一支');
  ok(/const intlFams = \(intl\?\.families \?\? \[\]\)\.filter\(/.test(ov)
    && /intlFams\.map\(fam => \(\{ key: `intl:\$\{fam\.key\}`, label: fam\.zh, text: `國家隊・\$\{fam\.zh\}`, on: false, group: 'intl' \}\)\)/.test(ov),
    '國家隊一格一個家族(從產物的 families 長出來、有未賽場次才列),預設不勾');
  ok(/const intlOpen = f => f\.state !== 'CANCELLED'/.test(ov) && /if \(!intlOpen\(f\) \|\| !inWindow\(f\.kickoff\)\) continue;/.test(ov)
    && /compKey: `intl:\$\{fam\}`/.test(ov) && /pending: false, live: null, link: C\.link\('cups', \{ cup: 'intl' \}\)/.test(ov) && !/C\.link\('intl'/.test(ov),
    '國家隊的列:取消的不列、不印比分(一天兩次的快照不是即時)、點下去開盃賽頁的國家隊分頁(不繞 intl.html 轉址)');
  /* 整組那一格**不另外存**:另外存的話會有「整組勾著而底下全沒勾」這種自己跟自己矛盾的組合 */
  ok(/g\.onchange = \(\) => setPicks\(\{ \.\.\.picks,\s*\.\.\.Object\.fromEntries\(upcomingComps\.filter\(c => c\.group === 'intl'\)\.map\(c => \[c\.key, g\.checked\]\)\) \}\)/.test(ov)
    && /g\.indeterminate = g\.dataset\.some === '1'/.test(ov) && !/\[?['"`]intl['"`]\]?\s*:\s*(true|false|g\.checked)/.test(ov),
    '「國家隊」那一格一次勾整組、半勾從家族算出來,自己不存一個鍵');
  // 'intl-flags' 整份只出現兩次(載入那一行與取值那一行,都在 ensureFlags 裡);多一次就是有人在開頁時先載了
  ok(/ensureFlags\(shown\);/.test(ov) && /C\.loadFrom\('pl', \['intl-flags'\]\)/.test(ov)
    && (ov.match(/'intl-flags'/g) ?? []).length === 2,
    '國旗(187 KB)有人勾了國家隊才載,不是每個打開總覽的人都下載');
  const beyondIntl = ov.slice(ov.indexOf('const beyondOf = (present, shown) =>'), ov.indexOf('const picksHtml'));
  ok(/for \(const fam of intlFams\)/.test(beyondIntl) && /if \(!shown\.has\(k\) \|\| present\.has\(k\)\) continue;/.test(beyondIntl),
    '窗外的下一批也講勾著的國家隊家族');

  /* 六、表依時間排,不依字串排。英超、盃賽與歐冠寫 `…Z`,另外五個聯賽寫 `…+02:00`,國家隊寫 `….000Z` ——
     字典序只在同一種寫法裡成立。之前比字串,10/10 13:00Z 的義甲排在 14:00Z 的英超後面(截圖上看得到)。 */
  ok(/return rows\.sort\(\(a, b\) => Date\.parse\(a\.kick\) - Date\.parse\(b\.kick\)\);/.test(ov)
    && /key: 'kick', label: '開球\(台北\)', value: u => Date\.parse\(u\.kick\)/.test(ov)
    && !/a\.kick < b\.kick/.test(ov.slice(ov.indexOf('const buildUpcoming'), ov.indexOf('const beyondOf'))),
    '即將到來依開球「時間」排(列的順序與表頭排序都是),不比字串');
  return fail;
}

async function checkCupIdentity() {
  let fail = 0;
  const ok = (cond, label, extra = '') => {
    if (!cond) fail++;
    console.log(`  ${cond ? '✔' : '✗'} ${label}${extra ? ` (${extra})` : ''}`);
  };
  const cupsPath = join(ROOT, 'web', 'data', 'cups.json');
  if (!existsSync(cupsPath)) { console.log('  · 還沒 build 出盃賽,略過'); return 0; }
  const cups = JSON.parse(readFileSync(cupsPath, 'utf8'));
  const clubs = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'clubs.json'), 'utf8'));
  const byCode = new Map(clubs.map(t => [t.code, t]));
  const crests = cups.crests ?? {};

  /* 一、資料面:每一支出現在盃賽裡的球隊都查得出隊徽。
     有隊碼的走英超目錄的 clubs.json(本站的英格蘭球會名冊),沒有的走 cups.json 的 crests。
     **兩條路都不准退回隊碼** —— 退回隊碼就是畫面上那個灰方塊。 */
  const sides = new Map();
  for (const cup of cups.cups ?? []) {
    for (const s of cup.seasons ?? []) for (const r of s.rounds ?? []) for (const m of r.matches ?? []) {
      for (const k of ['home', 'away']) if (m[k]) sides.set(String(m[k].sourceId ?? m[k].name), m[k]);
    }
  }
  const every = [...sides.values()];
  /* 「勝者未定」的參與者不是球隊(2026-09-17)。下一輪抽籤先公布時,FotMob 會給一個
     名字是 `A/B`、自己帶一個 id 的參與者 —— 實測 `Manchester City/Norwich City#2244253`,
     而它讓這條斷言在 CI 上紅了(本機看不到:沙箱抓不到 FotMob,raw 裡根本沒有那一輪)。
     它沒有隊徽是**對的**,因為它不是球會。判斷走 adapter 那一份共用的認法,不要在這裡自己寫。 */
  const tbdOf = t => t.tbd ?? isCupTbd(t.name);
  const all = every.filter(t => !tbdOf(t));
  const tbd = every.filter(tbdOf);
  const noCrest = all.filter(t => !(t.code ? byCode.get(t.code)?.crest : null) && !crests[t.sourceId]);
  ok(noCrest.length === 0, `盃賽出現的 ${all.length} 支球隊都查得到隊徽`,
    noCrest.slice(0, 5).map(t => `${t.name}#${t.sourceId}`).join('、') || '無');
  /* 而勝者未定的那幾個要**真的被當成未定**:最危險的不是沒隊徽,是被編了隊碼 ——
     整串丟進寬鬆比對有機會對上其中一隊,那一格就會變成「曼城已經晉級」。
     負向對照驗過:把 tbd 的 code 填回去,這條就紅。 */
  ok(tbd.every(t => !t.code), `勝者未定的 ${tbd.length} 個參與者都沒有被編隊碼`,
    tbd.filter(t => t.code).slice(0, 5).map(t => `${t.name}→${t.code}`).join('、') || '無');
  if (tbd.length) console.log(`  · 盃賽有 ${tbd.length} 個「勝者未定」的參與者(下一輪抽籤已公布、上一輪還沒踢完),依設計不查隊徽也不編隊碼`);
  const coded = all.filter(t => t.code);
  const codedMiss = coded.filter(t => !byCode.has(t.code));
  ok(codedMiss.length === 0, `有隊碼的 ${coded.length} 支都在英超目錄的 clubs.json 裡`,
    codedMiss.map(t => t.code).join(' ') || '無');

  /* 二、「走到哪一輪」那張表的每一列都要帶得出身分。
     第一版只給 code,前端只能查目前聯賽的名冊 —— 這就是灰方塊那一排。 */
  const runs = (cups.cups ?? []).flatMap(c => (c.seasons ?? []).flatMap(s => s.runs ?? []));
  ok(runs.length > 0 && runs.every(r => r.name && r.sourceId),
    `runs 每一列都帶 name 與 sourceId(共 ${runs.length} 列)`,
    runs.filter(r => !r.name || !r.sourceId).slice(0, 3).map(r => r.code).join(' ') || '無');

  /* 三、程式面:三個消費端都走 core.js 的同一條查法。
     抄一份過去的話,改了一邊另一邊會悄悄過期 —— 這一輪三個檔案犯的是同一個錯。 */
  const src = f => readFileSync(join(ROOT, 'web', 'assets', 'js', f), 'utf8');
  const core = src('core.js');
  ok(/export async function cupClubs\(/.test(core) && /export const cupCrest =/.test(core) && /export const cupName =/.test(core),
    'core.js 有共用的 cupClubs / cupCrest / cupName');
  for (const f of ['page-cups.js', 'page-cup-match.js', 'page-overview.js']) {
    ok(/C\.cupClubs\(\)/.test(src(f)), `${f} 的盃賽身分從英超目錄載(C.cupClubs)`);
  }
  /* 四、沒有人再退回目前聯賽的名冊。
     盃賽頁的球隊格與「走到哪一輪」那張表都不准再用 C.name / C.teamCell ——
     它們查的是 team() 的全域登錄,而那份是**目前聯賽**註冊進去的。
     註解裡會提到這兩個名字(上面那段就在講),所以先把註解剝掉再掃。 */
  const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  const cupsSrc = strip(src('page-cups.js'));
  ok(!/C\.name\(/.test(cupsSrc) && !/C\.teamCell\(/.test(cupsSrc),
    '盃賽頁不再用 C.name / C.teamCell 查球隊身分');
  ok(!/cupCrests\[/.test(strip(src('page-overview.js'))),
    '總覽的盃賽列不再直接查 crests 表(有隊碼的那些查不到)');
  ok(!/C\.team\(code\)/.test(strip(src('page-cup-match.js'))),
    '單場頁不再拿 C.team(code) 當身分(查不到時回的是樁,兩隊會同一個灰)');
  /* 五、標題不准宣稱「英超球隊」。這張表收的是「有本站隊碼」的球隊,
     實際列出來的 27 支裡有 Hull City、Leeds、Coventry 這些英冠球隊,
     而旁邊就寫著「共 27 支」(英超只有 20 支)。 */
  ok(!/英超球隊走到哪一輪/.test(strip(src('page-cups.js'))),
    '「走到哪一輪」的標題不宣稱這些是英超球隊');
  /* 六、球隊賽程頁那句足總盃說明不准用「不是西甲就是英超」的二元式 */
  ok(!/C\.league\(\) !== 'es1'/.test(strip(src('fixture-list.js'))),
    '球隊頁的足總盃說明用集合判斷,不是 !== es1 的二元式');

  /* 七、查法本身:直接載 core.js 跑三種情況。
     **最關鍵的是第三種** —— 有隊碼但名冊裡查不到時要退回上游全名,不是退回隊碼。 */
  globalThis.document ??= { addEventListener() {} };
  const V = await import('../web/assets/js/core.js');
  const ident = { clubs: new Map([['ARS', { code: 'ARS', en: 'Arsenal', crest: 'data:site' }]]),
    crests: { 8650: 'data:cup' } };
  ok(V.cupCrest({ code: 'ARS', sourceId: '9999' }, ident) === 'data:site', '有隊碼:用本站的隊徽');
  ok(V.cupCrest({ code: null, sourceId: '8650' }, ident) === 'data:cup', '沒隊碼:用盃賽查表的隊徽');
  ok(V.cupCrest({ code: 'XXX', sourceId: '8650' }, ident) === 'data:cup',
    '有隊碼但名冊沒有:退回盃賽查表,不是回 null');
  ok(V.cupName({ code: 'ARS', name: 'Arsenal FC' }, ident) === 'Arsenal', '有隊碼:用本站的隊名');
  ok(V.cupName({ code: null, name: 'Fleetwood Town' }, ident) === 'Fleetwood Town', '沒隊碼:用上游的全名');
  ok(V.cupName({ code: 'XXX', name: 'Some Town' }, ident) === 'Some Town',
    '有隊碼但名冊沒有:退回上游全名,**不是退回隊碼**');
  ok(V.cupName({ code: 'XXX' }, ident) === 'XXX', '連上游名字都沒有才退回隊碼(最後一步)');
  return fail;
}

function checkCups() {
  let fail = 0;
  const ok = (cond, label, extra = '') => {
    if (!cond) fail++;
    console.log(`  ${cond ? '✔' : '✗'} ${label}${extra ? ` (${extra})` : ''}`);
  };

  /* 〇、比賽中那一趟不可以把上季寫掉(2026-09-15 真的發生,而且沒有任何地方報錯)。
     抓取器是整份覆寫,而 `--live` 為了省請求把要看的賽季縮成只有本季 ——
     上季沒進迴圈,於是被寫掉了:聯賽盃 2025-26 的 91 場連同
     `cup-details/eflcup/2025-26/` 91 個檔一起消失,`missingSeasons` 還是 `[]`
     (從迴圈的角度看什麼都沒缺),`npm test` 全綠。
     規則抽在 `lib/cup-seasons.mjs`,這裡逐條驗它 —— 掃原始碼守不住這種東西。 */
  {
    const prev = { seasons: [{ label: '2026-27', matches: [1] }, { label: '2025-26', matches: [1, 2] }] };
    const live = mergeCupSeasons({ prev, fetched: [{ label: '2026-27', matches: [1] }], want: ['2026-27'] });
    ok(live.seasons.length === 2 && live.kept.join() === '2025-26',
      '比賽中只看本季時,上季從快取原樣帶過來', `寫出 ${live.seasons.map(x => x.label).join('、')}`);
    ok(live.shrunk === null, '帶過來之後季數沒有變少');
    ok(live.seasons[0].label === '2026-27',
      '季別由新到舊(build 與前端都讀第一季當本季)', live.seasons.map(x => x.label).join('、'));
    /* 「這一輪不看」與「看了但沒拿到」要分開:後者抓取器自己會保留 old 並記 missingSeasons,
       在合併這一層再補一次,會把「抓失敗」蓋成「一切正常」。 */
    const failed = mergeCupSeasons({ prev, fetched: [{ label: '2025-26', matches: [1, 2] }], want: ['2026-27', '2025-26'] });
    ok(failed.kept.length === 0, '看了卻沒拿到的季不在這一層補(那是抓取器的 missingSeasons 要講的)');
    ok(failed.shrunk?.before === 2 && failed.shrunk?.after === 1,
      '季數真的變少時要回報 shrunk(呼叫端據此整份不寫)', JSON.stringify(failed.shrunk));
    ok(mergeCupSeasons({ prev: null, fetched: [{ label: '2026-27', matches: [] }], want: ['2026-27'] }).shrunk === null,
      '第一次抓(沒有快取)不算變少');
  }

  /* 一、嚴格比對:AFC Liverpool 不可以對成 Liverpool。
     這不是假想 —— 上游真的兩支都有(SportMonks 時代 id 8 與 id 19711;FotMob 一樣兩支都在),
     而寬鬆比對會把它們塌成同一支。 */
  const teams = JSON.parse(readFileSync(join(ROOT, 'data', 'manual', 'teams.json'), 'utf8')).teams;
  const strict = buildCupTeamIndex(teams);
  ok(strict('Liverpool') === 'LIV', '嚴格比對:Liverpool → LIV');
  ok(strict('AFC Liverpool') === null, '嚴格比對:AFC Liverpool 不對應到任何隊', '第九級的另一支球隊');
  ok(strict('AFC Bournemouth') === 'BOU', '嚴格比對:AFC Bournemouth → BOU');
  ok(strict('Bournemouth FC') === null, '嚴格比對:Bournemouth FC 不對應到任何隊');
  ok(strict('  liverpool  ') === 'LIV', '嚴格比對仍然吃得下大小寫與前後空白');
  const codeOf = strict;

  /* 二、FotMob 的形狀(2026-09-07 探測實測的欄位,run 34143104759):
     scoreStr 是最終比分、reason.short 只有 FT / AET / Pen、PK 比數與勝方不在賽程端點。
     三層比分不能被壓成一個數字:PK 場的最終比分是平手比分,勝方另外補。 */
  const fm = (over = {}, status = {}) => ({
    round: '3', roundName: 3, pageUrl: '/matches/x#1', id: '1',
    home: { name: 'Liverpool', shortName: 'Liverpool', id: '8650' },
    away: { name: 'AFC Bournemouth', shortName: 'Bournemouth', id: '8678' },
    status: { utcTime: '2026-01-10T15:00:00Z', timezone: '', finished: true, started: true, cancelled: false, awarded: false,
      scoreStr: '1 - 1', reason: { short: 'Pen', long: 'After penalties' }, ...status },
    ...over,
  });
  const pen = normaliseFotmobCupMatch(fm(), { codeOf });
  ok(pen.played === true && JSON.stringify(pen.final) === '[1,1]', 'PK 場:最終比分是平手比分 1-1,不是 PK 比數');
  ok(pen.pens === null && pen.pensWinner === null, 'PK 場:賽程端點沒有 PK 比數與勝方 → 都是 null,不猜');
  ok(pen.state === 'FT_PEN' && pen.stateKnown === true, 'PK 場:state 是 FT_PEN');
  ok(winnerOf(pen) === null, 'PK 場沒補到勝方 → winnerOf 回 null(不拿平手比分猜)');
  ok(pen.aet === null, 'PK 場:打沒打延長不知道(足總盃延長後 PK、聯賽盃直接 PK 是規則不是資料)→ null');
  ok(pen.home.code === 'LIV' && pen.away.code === 'BOU' && pen.home.sourceId === '8650', '兩隊對得到隊碼,sourceId 是 FotMob 的 id(字串)');
  ok(/teamlogo\/8678\.png$/.test(pen.away.imageUrl), '隊徽網址照 FotMob 的 teamlogo 規則(抓圖時再驗 PNG)');
  ok(pen.ht === null && pen.ft90 === null && pen.et === null, '這個端點沒有半場/90 分/延長分段比分 → 都是 null,不留假值');
  const penWith = normaliseFotmobCupMatch(fm(), { codeOf, details: { pens: [4, 2] } });
  ok(JSON.stringify(penWith.pens) === '[4,2]' && penWith.pensWinner === 'home' && winnerOf(penWith) === 'home',
    '單場詳情補到 PK 比數 → pens 與勝方都有,勝方由 PK 決定');
  const penWinnerOnly = normaliseFotmobCupMatch(fm(), { codeOf, details: { pensWinner: 'away' } });
  ok(penWinnerOnly.pens === null && penWinnerOnly.pensWinner === 'away' && winnerOf(penWinnerOnly) === 'away',
    '只補到勝方沒有比數 → pensWinner 有、pens 仍 null');
  const penIgnored = normaliseFotmobCupMatch(fm({}, { scoreStr: '2 - 0', reason: { short: 'FT' } }), { codeOf, details: { pens: [4, 2] } });
  ok(penIgnored.pens === null && penIgnored.pensWinner === null, '不是 PK 場的話,詳情裡的 PK 欄位不會被掛上去');
  const aet = normaliseFotmobCupMatch(fm({}, { scoreStr: '2 - 1', reason: { short: 'AET', long: 'After extra time' } }), { codeOf });
  ok(aet.aet === true && aet.state === 'AET' && JSON.stringify(aet.final) === '[2,1]' && winnerOf(aet) === 'home',
    'AET:延長賽 true,比分是延長後的,勝方由比分決定');
  const ft = normaliseFotmobCupMatch(fm({}, { scoreStr: '0 - 3', reason: { short: 'FT', long: 'Full-Time' } }), { codeOf });
  ok(ft.aet === false && ft.state === 'FT' && winnerOf(ft) === 'away', 'FT:沒延長,勝方由比分決定');
  // 三、未賽場次:不能被算成「踢了但沒贏」
  const ns = normaliseFotmobCupMatch(fm({}, { finished: false, started: false, scoreStr: undefined, reason: undefined, awarded: undefined }), { codeOf });
  ok(ns.played === false && ns.final === null && ns.aet === null && ns.state === 'NS', '未賽:played false、比分 null(不是 0-0)、延長 null');
  const live = normaliseFotmobCupMatch(fm({}, { finished: false, started: true, scoreStr: '1 - 0', reason: undefined }), { codeOf });
  ok(live.played === false && live.state === 'LIVE' && JSON.stringify(live.liveScore) === '[1,0]' && live.final === null,
    '進行中:不算已賽,比分放 liveScore 不放 final');
  const cancelled = normaliseFotmobCupMatch(fm({}, { finished: false, started: false, cancelled: true, scoreStr: undefined, reason: undefined }), { codeOf });
  ok(cancelled.played === false && cancelled.state === 'CANCELLED', '取消:played false、state CANCELLED');
  // 四、沒見過的 reason 不給語意,而且要報出來
  const weird = normaliseFotmobCupMatch(fm({}, { scoreStr: '2 - 0', reason: { short: 'Abd', long: 'Abandoned' } }), { codeOf });
  ok(weird.unknownReasons.includes('Abd') && weird.stateKnown === false, '沒見過的 reason 會被記錄、標成未知');
  ok(weird.aet === null && weird.pens === null && weird.pensWinner === null, '沒見過的 reason 不給延長/PK 的語意');
  ok(weird.played === true && JSON.stringify(weird.final) === '[2,0]', '但最終比分是上游明講的(finished + scoreStr),照收');
  for (const r of ['FT', 'AET', 'Pen']) ok(KNOWN_REASONS.has(r), `reason 白名單含 ${r}`);
  ok(KNOWN_REASONS.size === 3, 'reason 白名單只有實抓見過的三個(新的要核對過才加)');
  // 輪次名:數字印成 Round N(格式),字串照抄(不自己取名),都沒有就 null
  ok(stageOf({ roundName: 3, round: '3' }) === 'Round 3', '輪次:數字 → "Round N"');
  ok(stageOf({ roundName: 'Quarter-Finals', round: '1/4' }) === 'Quarter-Finals', '輪次:字串照抄,不自己取名');
  ok(stageOf({ round: '5' }) === 'Round 5' && stageOf({}) === null, '輪次:只有 round 數字字串也吃;都沒有 → null(前端歸「未分輪」)');
  ok(fotmobSeason('2026-27') === '2026/2027', '賽季寫法換算 2026-27 → 2026/2027');

  /* 單場詳情(matchDetails):第二輪探測(run 34144192458)三場真實比賽驗過的位置 ——
     PK 比數在 header.status.reason.penalties、輸家隊名在 whoLostOnPenalties、有沒有打延長看 halfs.firstExtraHalfStarted。
     實測 QPR 1-1 Millwall(聯賽盃 2026-27 R1):penalties [0,2]、輸家 QPR、firstExtraHalfStarted ""(聯賽盃直接 PK)。 */
  const detailPen = { header: { teams: [{ name: 'Queens Park Rangers', id: 10172, score: 1 }, { name: 'Millwall', id: 10004, score: 1 }],
    status: { finished: true, scoreStr: '1 - 1', reason: { short: 'Pen', long: 'Pen 0 - 2', penalties: [0, 2] },
      whoLostOnPenalties: 'Queens Park Rangers', halfs: { firstExtraHalfStarted: '', secondExtraHalfStarted: '' } } } };
  const pd = parseCupDetail(detailPen);
  ok(JSON.stringify(pd.pens) === '[0,2]' && pd.pensWinner === 'away' && pd.extraTime === false && pd.homeId === '10172' && pd.awayId === '10004',
    '單場詳情:PK 比數、輸家、有沒有延長、隊 id 都讀到(QPR 1-1 Millwall PK 0-2,沒延長)', JSON.stringify(pd));
  ok(JSON.stringify(pd.score) === '[1,1]', '單場詳情:最終比分從 header.teams[].score 讀,給呼叫端核對用');
  const detailAet = { header: { teams: [{ name: 'Buxton', id: 161824, score: 2 }, { name: 'Chatham Town', id: 282368, score: 1 }],
    status: { reason: { short: 'AET', long: 'After extra time' }, whoLostOnPenalties: null, halfs: { firstExtraHalfStarted: '01.11.2025 18:02:17' } } } };
  const ad = parseCupDetail(detailAet);
  ok(ad.pens === null && ad.pensWinner === null && ad.extraTime === true, '單場詳情:AET 場沒有 PK 欄位、延長 true(Buxton 2-1 Chatham)');
  const conflict = parseCupDetail({ header: { teams: [{ name: 'A', id: 1, score: 1 }, { name: 'B', id: 2, score: 1 }],
    status: { reason: { short: 'Pen', penalties: [4, 3] }, whoLostOnPenalties: 'A', halfs: { firstExtraHalfStarted: 'x' } } } });
  ok(conflict.conflict === true && conflict.pensWinner === null, '單場詳情:PK 比數說主隊贏、輸家欄卻寫主隊 → conflict,不挑一個當答案');
  const loserOnly = parseCupDetail({ header: { teams: [{ name: 'A', id: 1, score: 0 }, { name: 'B', id: 2, score: 0 }],
    status: { reason: { short: 'Pen' }, whoLostOnPenalties: 'B', halfs: {} } } });
  ok(loserOnly.pens === null && loserOnly.pensWinner === 'home' && loserOnly.extraTime === null, '單場詳情:只有輸家沒有比數 → 勝方有、比數 null;halfs 沒那個鍵 → 延長不知道');
  ok(parseCupDetail({}) === null && parseCupDetail({ header: { status: {}, teams: [{}] } }) === null, '單場詳情:沒有 header.status 或不是兩隊 → null');
  const penFull = withCupDetails(pen, { pens: [0, 2], pensWinner: 'away', extraTime: false });
  ok(JSON.stringify(penFull.pens) === '[0,2]' && penFull.pensWinner === 'away' && penFull.aet === false && winnerOf(penFull) === 'away',
    '掛上詳情:比數、勝方、延長 false(聯賽盃直接 PK)都進場次');
  ok(withCupDetails(ft, { pens: [4, 2] }) === ft, '掛上詳情:不是 PK 場就原樣回傳');
  ok(pen.pens === null, '掛上詳情是純函式,原本的場次沒被改');

  // 五、晉級表(FotMob 形狀)
  const r3 = normaliseFotmobCupMatch(fm({ id: '2' }, { scoreStr: '3 - 0', reason: { short: 'FT' } }), { codeOf });
  const r4 = normaliseFotmobCupMatch(fm({ id: '3', roundName: 4, round: '4', away: { name: 'Tottenham Hotspur', shortName: 'Spurs', id: '8586' } },
    { utcTime: '2026-02-14T15:00:00Z', finished: false, started: false, scoreStr: undefined, reason: undefined, awarded: undefined }), { codeOf });
  const runs = runsByTeam(groupByStage([r3, r4]));
  const liv = runs.find(r => r.code === 'LIV');
  ok(liv.played === 1 && liv.wins === 1, '晉級表:已賽只算 1 場、勝 1', `${liv.played}/${liv.wins}`);
  ok(liv.nextStage === 'Round 4' && liv.out === null, '晉級表:未賽的那場記成「下一場」而不是輸掉');
  const tot = runs.find(r => r.code === 'TOT');
  ok(tot?.played === 0 && tot?.nextStage === 'Round 4', '晉級表:只有未賽場次的球隊 played 是 0');
  const runsPen = runsByTeam(groupByStage([pen]));
  ok(runsPen.find(r => r.code === 'LIV')?.wins === 0 && runsPen.find(r => r.code === 'LIV')?.out === null,
    '晉級表:PK 勝方還沒補到的場次,兩隊都不算贏也不算出局');

  // 輪次排序用開球時間,不是名稱對照表
  const rounds = groupByStage([
    { stage: 'Final', kickoff: '2026-05-16T16:30:00Z', played: true, final: [1, 0] },
    { stage: 'Round 1', kickoff: '2025-08-13T18:45:00Z', played: true, final: [2, 1] },
    { stage: 'Semi-Finals', kickoff: '2026-04-26T17:15:00Z', played: true, final: [3, 0] },
  ]);
  ok(rounds.map(r => r.stage).join(' → ') === 'Round 1 → Semi-Finals → Final',
    '輪次依開球時間排序', rounds.map(r => r.stage).join(' → '));
  ok(groupByStage([pen, penWith]).at(0).shootouts === 2, '分輪統計:PK 場次數也算沒補到比數的那些(看 state)');

  // 冠軍:最後一輪只有一場而且分得出勝負才給
  const champ = championOf(groupByStage([penWith]));
  ok(champ?.team?.code === 'LIV', '冠軍由最後一輪的單場決定(PK 補到比數也算數)');
  ok(championOf(groupByStage([pen])) === null, 'PK 決賽勝方還沒補到 → 不給冠軍(不猜)');
  const noChamp = championOf(groupByStage([
    { stage: 'Semi-finals', kickoff: '2026-04-26T17:15:00Z', played: true, final: [1, 1] },
    { stage: 'Semi-finals', kickoff: '2026-04-27T16:30:00Z', played: true, final: [2, 0] },
  ]));
  ok(noChamp === null, '最後一輪不只一場 → 不給冠軍');

  /* 六、跟 SportMonks 舊快取逐場核對(鐵則五)。
     隊名寫法兩邊不完全一樣(Chelmsford ↔ Chelmsford City),靠 token 重疊對上;
     但 AFC Liverpool 絕不能對到 Liverpool —— 對不上要算「無法核對」,不是「不一致」也不是對錯人。 */
  const sm = (h, a, kickoff, final, pens = null) => ({ home: { name: h }, away: { name: a }, kickoff, final, pens, played: final != null });
  const cc = crossCheckWithSportmonks([
    normaliseFotmobCupMatch(fm({ id: 'a', home: { name: 'Chelmsford', id: '1' }, away: { name: 'Braintree Town', id: '2' } }, { utcTime: '2025-11-01T15:00:00Z', scoreStr: '4 - 1', reason: { short: 'FT' } }), { codeOf }),
    normaliseFotmobCupMatch(fm({ id: 'b', home: { name: 'Salford City', id: '3' }, away: { name: 'Lincoln City', id: '4' } }, { utcTime: '2025-11-01T15:00:00Z', scoreStr: '1 - 1', reason: { short: 'Pen' } }), { codeOf }),
    normaliseFotmobCupMatch(fm({ id: 'c', home: { name: 'Luton Town', id: '5' }, away: { name: 'Forest Green Rovers', id: '6' } }, { utcTime: '2025-10-31T19:30:00Z', scoreStr: '4 - 3', reason: { short: 'FT' } }), { codeOf }),
    normaliseFotmobCupMatch(fm({ id: 'd', home: { name: 'AFC Liverpool', id: '7' }, away: { name: 'Marine', id: '8' } }, { utcTime: '2025-08-02T14:00:00Z', scoreStr: '0 - 1', reason: { short: 'FT' } }), { codeOf }),
    normaliseFotmobCupMatch(fm({ id: 'e', home: { name: 'Grimsby Town', id: '9' }, away: { name: 'Manchester United', id: '10' } }, { utcTime: '2025-08-27T19:00:00Z', finished: false, started: false, scoreStr: undefined, reason: undefined }), { codeOf }),
  ], [
    sm('Chelmsford City', 'Braintree Town', '2025-11-01T15:00:00Z', [4, 1]),
    sm('Salford City', 'Lincoln City', '2025-11-01T15:00:00Z', [1, 1], [4, 2]),
    sm('Luton Town', 'Forest Green Rovers', '2025-10-31T19:30:00Z', [3, 3]),
    sm('Liverpool', 'Marine', '2025-08-02T14:00:00Z', [0, 1]),
    sm('Grimsby Town', 'Manchester United', '2025-08-27T19:00:00Z', [2, 2], [12, 11]),
  ]);
  ok(cc.matched === 4 && cc.loose === 1, '核對:名字鍵相同的直接對上;Chelmsford ↔ Chelmsford City 靠 token 重疊對上(算 loose)', `${cc.matched}/${cc.loose}`);
  ok(cc.agree === 2, '核對:比分一致且 PK 有無一致的算 agree;一邊還沒踢完的不比', String(cc.agree));
  ok(cc.disagree.length === 1 && cc.disagree[0].id === 'c', '核對:比分不同的記成不一致', JSON.stringify(cc.disagree));
  ok(cc.unverified === 1, '核對:AFC Liverpool 不會對到 Liverpool(字首 AFC 是球隊身分)→ 無法核對,不是對錯人', String(cc.unverified));
  const ccPens = crossCheckWithSportmonks([normaliseFotmobCupMatch(fm({ id: 'f' }, { scoreStr: '1 - 1', reason: { short: 'FT' } }), { codeOf })],
    [sm('Liverpool', 'AFC Bournemouth', '2026-01-10T15:00:00Z', [1, 1], [5, 4])]);
  ok(ccPens.disagree.length === 0 && ccPens.pensMismatch.length === 1 && ccPens.agree === 1,
    '核對:比分相同但一邊有 PK 一邊沒有 → 記成 pensMismatch 不擋(SM 的 PK 列實測會缺:Newport 2-2 Gillingham),比分才是紅線',
    `disagree ${ccPens.disagree.length} / pensMismatch ${ccPens.pensMismatch.length}`);
  const ccDay = crossCheckWithSportmonks([normaliseFotmobCupMatch(fm({ id: 'g' }, { utcTime: '2026-01-11T00:30:00Z', scoreStr: '2 - 0', reason: { short: 'FT' } }), { codeOf })],
    [sm('Liverpool', 'AFC Bournemouth', '2026-01-10T23:30:00Z', [2, 0])]);
  ok(ccDay.matched === 1 && ccDay.agree === 1, '核對:跨日邊界(±1 天)也對得上');

  // 產物:cups.json 若存在,逐項對回原始快取
  const cupsPath = join(ROOT, 'web', 'data', 'cups.json');
  if (!existsSync(cupsPath)) {
    console.log('  · 尚未產生 cups.json(先跑 npm run cups:fetch 再 build),跳過產物檢查');
    return fail;
  }
  const cups = JSON.parse(readFileSync(cupsPath, 'utf8'));
  ok(cups.source === 'FotMob', '產物:來源標成 FotMob(SportMonks 已退訂)', String(cups.source));
  ok(cups.cups?.length >= 1, `產物:至少一個盃賽`, `${cups.cups?.length} 個`);
  for (const cup of cups.cups ?? []) {
    const rawPath = join(ROOT, 'data', 'raw', 'fotmob-cups', `${cup.key}.json`);
    ok(existsSync(rawPath), `產物:${cup.zh} 有 FotMob 原始快取`);
    if (!existsSync(rawPath)) continue;
    const raw = JSON.parse(readFileSync(rawPath, 'utf8'));
    for (const season of cup.seasons ?? []) {
      const rawSeason = raw.seasons.find(s => s.label === season.label);
      ok(!!rawSeason, `產物:${cup.zh} ${season.label} 在原始快取裡`);
      if (!rawSeason) continue;
      const rounded = season.rounds.reduce((a, r) => a + r.total, 0);
      ok(rounded === rawSeason.matches.length,
        `產物:${cup.zh} ${season.label} 分輪之後場次沒有增減`,
        `${rounded} vs ${rawSeason.matches.length}`);
      ok(season.total === rawSeason.matches.length, `產物:${cup.zh} ${season.label} 總場次對得回原始快取`);
      // 鐵則五:跟 SportMonks 舊快取有不一致的賽季,build 不該發布
      ok(!(season.crossCheck?.disagree?.length), `產物:${cup.zh} ${season.label} 跟 SportMonks 舊快取沒有不一致`,
        `${season.crossCheck?.disagree?.length ?? 0} 場`);
      /* 本站球隊還沒進場的賽季:整季都收起來,而且預設只顯示最新一輪。
         **findIndex 找不到回的是 -1 不是 0** —— 原本 `firstKnown > 0 ? … : 0` 把 -1 當成 0(踩過)。 */
      if (season.firstKnownRound < 0) {
        ok(season.noKnownYet === true, `產物:${cup.zh} ${season.label} 標記成「本站球隊還沒進場」`);
        ok(season.qualifyingRounds === season.rounds.length,
          `產物:${cup.zh} ${season.label} 整季都收起來`, `${season.qualifyingRounds} vs ${season.rounds.length}`);
      } else {
        ok(season.noKnownYet !== true, `產物:${cup.zh} ${season.label} 有本站球隊,不算「還沒進場」`);
      }
      // 沒見過的 reason 如果真的出現,這裡要紅 —— 代表上游有我們沒核對過的東西
      ok(!season.unknownReasons?.length, `產物:${cup.zh} ${season.label} 沒有未核對的完賽狀態`,
        (season.unknownReasons ?? []).join('、') || '無');
      // PK 勝方補到幾場只回報不擋:單場詳情是分批抓的,抓完之前畫面標「勝方待查」
      if (season.pensPending) console.log(`  · ${cup.zh} ${season.label}:${season.pensPending} 場 PK 的勝方還沒補到(分批抓,不擋)`);
    }
  }
  return fail;
}

await main();
