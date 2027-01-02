/* OpenLigaDB 德甲進球者(2027-01-02)的守門:核對規則用捏造的場次各驗一次(真資料現在 0 場被退,走不到那幾條),
   產物再逐場對回本站賽果。 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { slimMatch, verifyGoals, goalLabel, toTimelineGoals, compareWithFotmob, buildMatchGoals } from './lib/openligadb.mjs';
import { matchPackOf } from './lib/match-pack.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let fail = 0;
const check = (c, label, detail = '') => { console.log(`  ${c ? '✓' : '✗'} ${label}${detail ? ` —— ${detail}` : ''}`); if (!c) fail++; };

console.log('\n▶ 德甲進球者(OpenLigaDB)');
const f = { id: 'x-1', season: '2026-27', date: '2026-12-12', home: 'AAA', away: 'BBB', played: true, fh: 2, fa: 1 };
const G = (h, a, min, name, x = {}) => ({ h, a, min, name, pen: false, og: false, ...x });
const ok = { utc: '2026-12-12T14:30:00Z', finished: true, home: 'A', away: 'B', score: [2, 1],
  goals: [G(1, 0, 10, 'X. One'), G(1, 1, 46, 'Y. Two', { og: true }), G(2, 1, 93, 'Z. Three', { pen: true })] };
const v = x => verifyGoals({ ...ok, ...x }, f);
check(v({}) === null, '對得上的場次通過');
check(/比分/.test(v({ score: [3, 1] }) ?? ''), '終場比分跟本站不同 → 不收');
check(/日期/.test(v({ utc: '2026-08-12T14:30:00Z' }) ?? ''), '日期差太多 → 不收');
check(/完賽/.test(v({ finished: false }) ?? ''), '還沒標完賽 → 不收');
check(/只記了/.test(v({ goals: ok.goals.slice(0, 2) }) ?? ''), '少記一球 → 不收');
check(/遞增/.test(v({ goals: [ok.goals[0], ok.goals[0], ok.goals[2]] }) ?? ''), '同一球記兩次 → 不收');
check(/缺射手/.test(v({ goals: [G(1, 0, 10, null), ...ok.goals.slice(1)] }) ?? ''), '有進球缺名字 → 不收');
check(/缺射手/.test(v({ goals: [G(1, 0, null, 'X'), ...ok.goals.slice(1)] }) ?? ''), '有進球缺分鐘 → 不收');
check(goalLabel(90) === "90'" && goalLabel(93) === "90+3'" && goalLabel(46) === "46'", '分鐘:93 是 90+3;46 照原樣(分不出 45+1 與下半場)');

const t = toTimelineGoals(ok, f, (team, n) => (team === 'AAA' && n === 'X. One' ? { code: 7, name: 'Xavier One' } : null));
check(t[0].scorer === 'Xavier One' && t[0].scorerCode === 7 && t[2].scorer === 'Z. Three' && t[2].scorerCode === null, '名冊對得上換全名,對不上照原樣、不可點');
check(t[1].team === 'BBB' && t[1].scorerTeam === 'AAA' && t[1].kind === 'own', '烏龍球算給得分方,踢進去的人掛在對面那一隊');
check(t[2].kind === 'penalty' && t[2].hs === 2 && t[2].as === 1, '十二碼與當下比分');

const ev = (minute, extra, player) => ({ type: 'Goal', minute, extra, player });
const c = compareWithFotmob(ok, [ev(11, null, 'Xavier One'), ev(45, 1, null), ev(90, 3, 'Other Man')]);
check(c.goals === 3 && c.minuteNear === 3 && c.named === 2 && c.sameScorer === 1, '跟 FotMob 比:補時合起來算、烏龍球不進射手的分母', JSON.stringify(c));
check(compareWithFotmob(ok, [ev(11, null, 'A')]) === null, '兩邊球數不同就不比');

const raw = { season: '2026-27', fetchedAt: 'x', matches: [ok] };
const code = n => ({ A: 'AAA', B: 'BBB' })[n] ?? null;
const B = (o = {}) => buildMatchGoals({ raw, fixtures: [f], codeOf: code, hasReport: () => false, resolve: () => null, ...o });
check(B().count === 1 && B({ hasReport: () => true }).count === 0, '有賽後報告的場次不重複給');
const bad = B({ raw: { ...raw, matches: [{ ...ok, score: [0, 0] }] } });
check(bad.count === 0 && bad.refused.length === 1 && bad.refused[0].id === 'x-1', '沒過核對的進 refused,看得到是哪一場');
check(B({ codeOf: n => (n === 'A' ? 'AAA' : null) }).unknownTeams.join() === 'B', '對不上名冊的隊名會被列出來');
check(B({ raw: null }) === null, '沒有快取就沒有產物');
const s = slimMatch({ matchID: 1, team1: { teamName: 'A' }, team2: { teamName: 'B' }, matchIsFinished: true, goals: [],
  matchResults: [{ resultTypeID: 1, pointsTeam1: 9, pointsTeam2: 9 }, { resultTypeID: 2, pointsTeam1: 2, pointsTeam2: 1 }] });
check(s.score.join() === '2,1', '比分取終場,不取半場');

const dir = join(ROOT, 'web', 'data', 'leagues', 'de1');
const read = n => JSON.parse(readFileSync(join(dir, `${n}.json`), 'utf8'));
if (!existsSync(join(dir, 'match-goals.json'))) check(!existsSync(join(ROOT, 'data', 'raw', 'openligadb-bundesliga', '2026-27.json')), '沒有產物 = 也沒有快取');
else {
  const P = read('match-goals'), fx = new Map(read('fixtures').map(x => [x.id, x])), rep = read('reports');
  const rows = Object.entries(P.matches);
  check(P.count === rows.length, `產物的場數對得回內容(${P.count} 場,沒過核對 ${P.refused.length} 場)`);
  const wrong = rows.filter(([id, g]) => { const m = fx.get(id); return !m?.played || (g.at(-1)?.hs ?? 0) !== m.fh || (g.at(-1)?.as ?? 0) !== m.fa || g.length !== m.fh + m.fa; });
  check(!wrong.length, '每一場:球數與最後比分等於本站賽果', wrong.slice(0, 3).map(x => x[0]).join('、'));
  const both = rows.filter(([id]) => { const m = fx.get(id); return rep.index[`${m.season}|${m.home}|${m.away}`]; });
  check(!both.length, '沒有一場同時有賽後報告', both.slice(0, 3).map(x => x[0]).join('、'));
  check(rows.every(([, g]) => g.every(x => x.scorer && x.label && x.min != null)), '每一球都有人名與時間');
  const [id] = rows.find(([, g]) => g.length) ?? [];
  if (id) check(matchPackOf(fx.get(id), { matchGoals: P })['match-goals']?.goals?.length === P.matches[id].length, '逐場包帶著它');
  const k = P.check;
  console.log(`    跟 FotMob 重疊 ${k.matches} 場:射手相同 ${k.sameScorer}/${k.named}、分鐘差 1 以內 ${k.minuteNear}/${k.goals}(只回報)`);
}
const page = readFileSync(join(ROOT, 'web', 'assets', 'js', 'page-analysis.js'), 'utf8');
check(/rep \? '' : backupGoalsCard\(f\)/.test(page) && /社群填寫/.test(page), '單場頁只在沒有報告時畫,而且講明是社群填寫');
if (fail) { console.log(`✗ ${fail} 條失敗`); process.exitCode = 1; }
