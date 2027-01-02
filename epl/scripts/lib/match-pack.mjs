/* 單場頁的逐場包(2027-01-02)。

   為什麼:單場頁載 AI 文章、歷來交手、勝率曲線、比分機率格四份**整季**的產物(英超合計約 580 KB),而它只用其中一場;
   AI 文章與勝率曲線還會隨賽季變大 —— 12-31 起一輪踢完就超過 2 MB 的資料預算,部署連三輪被擋。
   跟賽後報告(match-reports/)、官方逐場(official/)同一條路:一場一檔 `match-pack/{場次 id}.json`。

   **包裡維持原本四份的形狀,只留這一場的鍵** —— 單場頁的查法一個字不用改,鍵也照舊由 pairOf / reportKey 決定。
   整季那四份照寫:Node 端(vault、測試)與球隊頁還在讀,只是單場頁不載。
   首頁(聯賽的比賽頁)只問「有沒有文章」,讀 `analysis-index.json`(同樣的鍵,值是 1)。 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pairOf } from './matchstats.mjs';

const only = (obj, key) => (obj && key in obj ? { [key]: obj[key] } : {});

export function matchPackOf(f, { analysis, h2h, probHistory, grids, matchGoals }) {
  const pair = pairOf(f);
  return {
    analysis: { pre: only(analysis?.pre, pair), post: only(analysis?.post, `${f.season}|${pair}`) },
    h2h: only(h2h, [f.home, f.away].sort().join('|')),
    'prob-history': { matches: only(probHistory?.matches, pair) },
    'fixture-grids': only(grids, f.id),
    /* 沒有賽後報告的場次的進球者(目前只有德甲,OpenLigaDB);沒有就不帶這個鍵 */
    ...(matchGoals?.matches?.[f.id] ? { 'match-goals': { source: matchGoals.source, sourceUrl: matchGoals.sourceUrl, fetchedAt: matchGoals.fetchedAt,
      check: matchGoals.check, goals: matchGoals.matches[f.id] } } : {}),
  };
}

const ones = o => Object.fromEntries(Object.keys(o ?? {}).map(k => [k, 1]));
export const analysisIndexOf = a => ({ pre: ones(a?.pre), post: ones(a?.post) });

export function readPackSources(dir) {
  const r = n => (existsSync(join(dir, `${n}.json`)) ? JSON.parse(readFileSync(join(dir, `${n}.json`), 'utf8')) : null);
  return { fixtures: r('fixtures') ?? [], analysis: r('analysis'), h2h: r('h2h'), probHistory: r('prob-history'), grids: r('fixture-grids'), matchGoals: r('match-goals') };
}

export function writeMatchPacks(dir) {
  const src = readPackSources(dir);
  const out = join(dir, 'match-pack');
  rmSync(out, { recursive: true, force: true });   // 整個重寫:換季後舊 id 不能留成孤兒
  mkdirSync(out, { recursive: true });
  let bytes = 0;
  for (const f of src.fixtures) {
    const s = JSON.stringify(matchPackOf(f, src));
    bytes += s.length;
    writeFileSync(join(out, `${f.id}.json`), s);
  }
  writeFileSync(join(dir, 'analysis-index.json'), JSON.stringify(analysisIndexOf(src.analysis)));
  return { files: src.fixtures.length, bytes };
}
