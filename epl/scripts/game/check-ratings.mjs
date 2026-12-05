#!/usr/bin/env node
/* 模擬遊玩球員評分的校準量測(2026-12-05)。**只印不擋**:全體平均、各位置平均、全場最佳、進球者比隊平均高多少 ——
   這幾個會隨引擎行為漂(引擎改了傳球分工,同位置的基準就要重量),所以不當 npm test 的紅線(CLAUDE.md:會漂的數字不當紅線)。
   目標(game-rating.js 檔頭):全體平均 6.6~7.0、各位置差距 ≤ 0.4、全場最佳 8 分上下、進球者高於隊平均。
   用法:npm run game:ratings -- [場數,預設 40] [起始種子,預設 500]。調權重時用另一段種子驗收(調的那 40 場是 100 起)。
   跑法照 check-strength:四個子行程並行,每個跑一段種子。 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { cpus } from 'node:os';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const [nArg, seedArg, childFrom, childN] = process.argv.slice(2);
const SM = await import(pathToFileURL(join(ROOT, 'web', 'assets', 'js', 'game-sim.js')));
const { matchRatings, NORM } = await import(pathToFileURL(join(ROOT, 'web', 'assets', 'js', 'game-rating.js')));
const profile = JSON.parse(readFileSync(join(ROOT, 'web', 'data', 'game', 'pl.json'), 'utf8'));
const PAIRS = [['ARS', 'LIV'], ['MCI', 'SUN'], ['NFO', 'CHE'], ['TOT', 'BHA'], ['AVL', 'EVE'], ['BRE', 'FUL'], ['CRY', 'BOU'], ['LEE', 'MUN']]
  .filter(([h, a]) => profile.teams[h] && profile.teams[a]);

function play(seed) {
  const [h, a] = PAIRS[seed % PAIRS.length];
  const s = SM.createSim({ profile, home: h, away: a, seed });
  const roles = {};
  while (!s.state().over) { s.advance(30); for (const p of s.state().players) roles[`${p.side}|${p.code}`] = p.role; }
  return matchRatings({ events: s.events(), pstats: s.state().pstats, roles });
}

if (childFrom === '--child') {
  const from = +childN.split(':')[0], n = +childN.split(':')[1];
  const out = [];
  for (let i = 0; i < n; i++) out.push(play(from + i));
  process.stdout.write(JSON.stringify(out));
  process.exit(0);
}

const N = +(nArg ?? 40), S0 = +(seedArg ?? 500), K = Math.min(4, cpus().length, N);
const chunks = Array.from({ length: K }, (_, i) => [S0 + Math.floor(i * N / K), Math.floor((i + 1) * N / K) - Math.floor(i * N / K)]);
const runs = await Promise.all(chunks.map(([f, n]) => new Promise((res, rej) => {
  const c = spawn(process.execPath, [fileURLToPath(import.meta.url), '0', '0', '--child', `${f}:${n}`]);
  let out = ''; c.stdout.on('data', d => { out += d; }); c.on('close', code => (code ? rej(new Error(`子行程 ${code}`)) : res(JSON.parse(out))));
})));
const games = runs.flat();
const all = [], byRole = {}, motm = [], scorer = [];
for (const r of games) {
  const vals = Object.values(r.players).filter(p => p.rating != null);
  for (const p of vals) { all.push(p.rating); (byRole[p.role] ??= []).push(p.rating); }
  if (r.motm) motm.push(r.players[r.motm].rating);
  for (const sd of ['home', 'away']) {
    const team = vals.filter(p => p.side === sd), avg = team.reduce((t, p) => t + p.rating, 0) / team.length;
    for (const p of team.filter(p => p.goals > 0)) scorer.push(p.rating - avg);
  }
}
const mean = a => a.reduce((t, x) => t + x, 0) / a.length;
const roleMeans = Object.fromEntries(Object.entries(byRole).map(([k, v]) => [k, mean(v)]));
const spread = Math.max(...Object.values(roleMeans)) - Math.min(...Object.values(roleMeans));
const mark = ok => (ok ? '✓' : '⚠');
console.log(`\n模擬遊玩球員評分(${games.length} 場、種子 ${S0}~${S0 + N - 1}、${all.length} 個評分)`);
console.log(`  ${mark(mean(all) >= 6.6 && mean(all) <= 7.0)} 全體平均 ${mean(all).toFixed(2)}(目標 6.6~7.0)`);
console.log(`  ${mark(spread <= 0.4)} 各位置平均 ${Object.entries(roleMeans).map(([k, v]) => `${k} ${v.toFixed(2)}`).join('・')},差距 ${spread.toFixed(2)}(目標 ≤ 0.4)`);
console.log(`  ${mark(mean(motm) >= 7.6 && mean(motm) <= 8.8)} 全場最佳平均 ${mean(motm).toFixed(2)}(目標 8 分上下)`);
console.log(`  ${mark(mean(scorer) > 0)} 進球者比隊平均高 ${mean(scorer).toFixed(2)}(目標 > 0)`);
console.log(`  同位置基準(NORM)是 2026-12-05 量的;引擎改了傳球 / 射門的分工就要重量:${Object.keys(NORM).join('、')}`);
console.log('  ⚠ 只印不擋 —— 這幾個數字會隨引擎行為漂。');
