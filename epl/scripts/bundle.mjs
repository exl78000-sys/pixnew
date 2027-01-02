#!/usr/bin/env node
// 把整個平台(CSS + 所有頁面程式 + 全部資料)打包成單一 HTML 檔。
// 用途:寄給別人、丟上任何靜態空間、或直接用瀏覽器開 —— 不需要伺服器。
// 用法: npm run bundle  → dist/warroom.html
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { readMatchReports } from './lib/match-archive.mjs';
import { inlineImages } from './lib/image-files.mjs';
import { matchPackOf, readPackSources } from './lib/match-pack.mjs';
import { officialBodyEntries } from './lib/official-files.mjs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = join(ROOT, 'web');
/* 新增頁面時**這裡也要加**,否則單檔版點那個分頁會是空白 ——
   分頁模式與單檔模式是兩條路徑,只改一邊測不出來。 */
/* 這是**第三份**頁面清單(core.js 還有 PAGES 與 SITE_PAGES)。加新頁時忘了改這裡,
   那一頁不會壞 —— 只會從單檔版靜靜消失,而分頁版一切正常。
   `npm test` 有一條守著:這份清單要涵蓋 web/ 底下的每一個 .html。 */
const PAGES = ['overview', 'index', 'live', 'fixtures', 'analysis', 'teams', 'tactics', 'players', 'coaches', 'news', 'model', 'knowledge', 'cups', 'intl', 'ucl', 'ucl-match', 'cup-match', 'allplayers', 'duel', 'explore', 'predict'];

// 單檔版把所有模組併成同一個 <script type="module">:
//   core.js 去掉 export 變成模組層宣告,再組一個 C 物件給各頁面用;
//   各頁面去掉 import 那行後包成 async function,由路由決定執行哪一個。
//
// 匯出清單一定要從原始碼解析,不能手寫 —— 手寫的清單會跟著 core.js 漂移,
// 少一個名字就是某個頁面在單檔版上整頁掛掉(而多頁版還好好的)。
function coreExports(src) {
  const names = new Set();
  for (const m of src.matchAll(/^export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1]);
  for (const m of src.matchAll(/^export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1]);
  for (const m of src.matchAll(/^export\s+class\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1]);
  return [...names];
}

async function main() {
  /* 字型 2026-09-26 起是獨立檔(assets/fonts/*.woff2;fonts.css 用 url('../fonts/…') 指過去,HTML 直接 <link>)。
     單檔版沒有外部檔,這裡把 .woff2 讀回來內嵌成 data URI、接在 app.css 前面 —— 跟以前 @import 攤平的效果一樣。 */
  const fontsCss = (await readFile(join(WEB, 'assets', 'css', 'fonts.css'), 'utf8'))
    .replace(/url\('\.\.\/fonts\/([^']+)'\)/g, (m, file) => {
      const buf = readFileSync(join(WEB, 'assets', 'fonts', file));
      return `url(data:font/woff2;base64,${buf.toString('base64')})`;
    });
  const css = fontsCss + '\n' + await readFile(join(WEB, 'assets', 'css', 'app.css'), 'utf8');
  const coreSrc = await readFile(join(WEB, 'assets', 'js', 'core.js'), 'utf8');
  const exportNames = coreExports(coreSrc);
  const core = coreSrc.replace(/^export /gm, '');

  /* 頁面之間共用的模組(不是 core、也不是某一頁)。單檔版沒有模組解析,
     所以要跟 core 一樣攤平成模組層宣告,並把頁面裡的 import 拿掉 ——
     漏掉的話單檔版會在該頁拋 "mountFixtureList is not defined"。 */
  /* 相依順序:sim-table 與 fixture-list 都只引用 core,彼此無關,
     所以這裡的順序不重要;真的出現「共用模組引用共用模組」時要照相依排。 */
  /* ucl-view 是歐冠視圖(2026-08-29 併進盃賽單頁時抽出來的),page-cups 引用它。
     忘了列在這裡的話分頁版一切正常、單檔版一開盃賽頁就 renderUclView is not defined ——
     實際發生過。下面有一條守門:頁面 import 的本地模組必須都在 SHARED 裡。 */
  const SHARED = [
  /* 關注球隊(2026-09-14)。`follow` 是儲存層、`follow-view` 是「我的球隊」那個分頁的版面。
     **follow 要排在最前面** —— 賽程表、積分榜、實時戰況、動態、盃賽都 import 它
     (共用模組引用共用模組,照相依排)。 */
  'follow', 'fixture-list', 'sim-table',
  /* 「如果…會怎樣」(2026-11-27):season-sim 是建站與瀏覽器共用的整季模擬,whatif-view 引用它與 follow;排在 live-board 前面 */
  'season-sim', 'whatif-view', 'glance', 'my-strip', 'share-card', 'today', 'search-core', 'search-view',
  /* 聯賽頁的比賽現況與積分榜(2026-11-07 實時戰況併進聯賽頁時抽出來的);它引用 follow 與 sim-table,排在它們後面 */
  'live-board', 'ucl-view', 'predict-core', 'predict-score',
  /* 戰術那幾段(2026-11-07 戰術頁併進球隊頁時抽出來的),page-teams 引用它 */
  'tactics-view',
  /* 國家隊(2026-11-07 國家隊頁併進盃賽頁時抽出來的,做法同 ucl-view),page-cups 引用它 */
  'intl-view',
  /* 動態(2026-11-07 動態頁併進比賽頁時抽出來的)與模型驗證(同一天模型驗證與足球知識合成「說明」頁時抽出來的);
     news-view 引用 follow,排在它後面 */
  'news-view', 'model-view',
  /* 探索頁的三個內容模組(併頁時抽出來的,做法同 ucl-view)。
     模擬遊玩 2026-09-16 起跑連續時間引擎:`game-sim` 是引擎、`game-live` 是它跟畫面之間的轉接層、
     `game-pitch` 畫球場、`game-view` 是版面 —— 照相依順序排(共用模組引用共用模組)。
     舊的回合制引擎與它的剪接式播放(`game-engine` / `game-playback` / `duel-anim`)2026-09-16 起
     不在這條清單裡、2026-09-25 連檔案一起拆了。 */
  'knowledge-view', 'allplayers-view', 'game-diag', 'game-rating', 'game-analysis', 'game-sim', 'game-pitch', 'game-live', 'game-view',
  /* 「我的」那一頁的兩個分頁(2026-09-14 併頁時抽出來的)。
     predict-view 引用 predict-score,所以排在它後面。 */
  'follow-view', 'predict-view'];

  /* 守門:掃每一頁 import 了哪些本地模組,不在 SHARED 清單就直接失敗 ——
     這種漏法測試抓不到(分頁版正常),只有 bundle 自己能守。 */
  {
    for (const p of PAGES) {
      const src = await readFile(join(WEB, 'assets', 'js', `page-${p}.js`), 'utf8');
      // 靜態的 `import {…} from './x.js'` 與動態的 `import('./x.js')` 都算(探索頁的 game-view 2026-09-26 起是動態的)
      for (const m of src.matchAll(/import \{[^}]*\} from '\.\/([\w-]+)\.js|import\('\.\/([\w-]+)\.js/g)) {
        const name = m[1] ?? m[2];
        if (name !== 'core' && !SHARED.includes(name)) {
          throw new Error(`page-${p}.js import 了 ${name}.js,但它不在 bundle 的 SHARED 清單裡`);
        }
      }
    }
  }
  /* 共用模組會攤平到頂層,跟 core 的匯出同名就是 SyntaxError ——
     而分頁版有模組作用域,完全看不出來(ucl-view 的 teamCell 實際踩過)。 */
  const coreNames = new Set([...coreSrc.matchAll(/export (?:function|const|class) ([A-Za-z_$][\w$]*)/g)].map(m => m[1]));
  /* 撞名不是只會撞 core —— **共用模組彼此也在同一個頂層作用域**,第一版只比 core 就漏掉這一半。
     2026-09-16 加 game-diag 時實測:它的 `pct` 撞 core(擋下來了),但 `r1` 撞 game-engine、
     `BOX_X` 撞 duel-anim **兩個都放行**,而單檔版一開就是 "Identifier 'r1' has already been declared"。
     所以邊比邊記:比完一支就把它的頂層名字放進池子,下一支要跟 core 與池子都比。 */
  const taken = new Map();   // 名字 → 哪一支先用的
  const sharedSrc = [];
  const exportsOf = new Map();   // 模組 → 它匯出的名字(動態 import() 換成 Promise 時要列出來;從原始碼解析,不手寫)
  for (const name of SHARED) {
    const src = await readFile(join(WEB, 'assets', 'js', `${name}.js`), 'utf8');
    exportsOf.set(name, coreExports(src));
    for (const m of src.matchAll(/^(?:export )?(?:async )?(?:function|const|let) ([A-Za-z_$][\w$]*)/gm)) {
      if (coreNames.has(m[1])) throw new Error(`${name}.js 的頂層識別字 ${m[1]} 跟 core.js 的匯出同名,單檔版會炸`);
      if (taken.has(m[1])) throw new Error(`${name}.js 的頂層識別字 ${m[1]} 跟 ${taken.get(m[1])}.js 同名,單檔版會炸`);
      taken.set(m[1], name);
    }
    /* 共用模組之間的具名 import 也要拆(game-view import predict-core / game-pitch / game-live / game-diag)。
       原本只拆 `import * as C`,具名的留著 → 單檔版一開就是
       「Identifier 'blendPair' has already been declared」(攤平後的函式跟 import 撞名)。
       2026-09-03 實測:對戰模擬併進探索頁之後單檔版的那一頁其實一直是壞的
       (duel-view 有同樣的 import),只是分頁版正常、沒有人用單檔版開那一頁。 */
    sharedSrc.push(src
      .replace(/^import \* as C from '\.\/core\.js(\?v=[0-9a-f]+)?';\s*/m, '')
      .replace(/^import \{[^}]*\} from '\.\/[\w-]+\.js(\?v=[0-9a-f]+)?';\s*/gm, '')
      .replace(/^export /gm, ''));
  }

  /* 動態 import() → 「馬上就有」的 Promise(單檔版沒有模組檔可載,而那個模組已經攤平在同一個作用域)。
     **core 與共用模組也會有**(2026-12-01:core 的全站搜尋點到才 import search-view)—— 原本只換頁面那一份,
     core 裡那一行留著,打包器自己的守門擋下來(「單檔版裡還有沒換掉的動態 import」)。三個地方走同一支。 */
  const inlineDynamic = (text, where) => text.replace(/import\('\.\/([\w-]+)\.js(\?v=[0-9a-f]+)?'\)/g, (m, name) => {
    const names = exportsOf.get(name);
    if (!names) throw new Error(`${where} 動態 import 了 ${name}.js,但它不在 bundle 的 SHARED 清單裡`);
    return `Promise.resolve({ ${names.join(', ')} })`;
  });
  const coreOut = inlineDynamic(core, 'core.js');
  for (let i = 0; i < sharedSrc.length; i++) sharedSrc[i] = inlineDynamic(sharedSrc[i], `${SHARED[i]}.js`);

  const pageSrc = {};
  for (const p of PAGES) {
    const src = await readFile(join(WEB, 'assets', 'js', `page-${p}.js`), 'utf8');
    pageSrc[p] = src
      .replace(/^import \* as C from '\.\/core\.js(\?v=[0-9a-f]+)?';\s*/m, '')
      .replace(/^import \{[^}]*\} from '\.\/[\w-]+\.js(\?v=[0-9a-f]+)?';\s*/gm, '');
    // 動態 import()(探索頁的 game-view,2026-09-26 起點到分頁才載)走上面那一支
    pageSrc[p] = inlineDynamic(pageSrc[p], `page-${p}.js`);
  }

  /* matchstats.json(4 MB)不進單檔版:沒有任何頁面直接載它 —— 單場用 reports.json 的 advanced、
     球隊頁用 team-stats.json,它是給 Obsidian vault 與逐場查詢用的。打進去只會讓單檔版多 9 MB。 */
  const SKIP_DATASETS = new Set(['matchstats', 'analysis', 'prob-history', 'fixture-grids', 'match-goals']);   // 後四份單場頁讀 match-pack/ 的逐場包
  /* 本季賽後報告 2026-09-26 起是逐場檔(`reports.json` 只剩索引)。單檔版要把**本季**的打進去,
     鍵用 'match-reports/{季}/{id}' —— 跟分頁版 loadFrom 組出來的名字一致,漏了的話單檔版的
     單場頁會說「還沒抓到」而分頁版明明有。往季照舊不打(一季十幾 MB,六個聯賽上百 MB)。 */
  const addMatchReports = (dir, into) => {
    const rr = readMatchReports(dir);
    if (!rr) return;
    for (const [key, body] of Object.entries(rr.reports)) into[`match-reports/${key.split('|')[0]}/${rr.index[key]}`] = body;
  };
  // 單場頁的逐場包(2027-01-02):鍵 'match-pack/{id}',直接從整季產物組,不依賴那個目錄在不在
  const addMatchPacks = (dir, into) => {
    const src = readPackSources(dir);
    for (const f of src.fixtures) into[`match-pack/${f.id}`] = matchPackOf(f, src);
  };
  const dataFiles = (await readdir(join(WEB, 'data'))).filter(f => f.endsWith('.json') && !SKIP_DATASETS.has(f.replace(/\.json$/, '')));
  const data = {};
  for (const f of dataFiles) data[f.replace(/\.json$/, '')] = JSON.parse(await readFile(join(WEB, 'data', f), 'utf8'));
  /* 模擬遊玩的側寫住在 web/data/game/(獨立管線的產物),鍵用 'game/pl' ——
     跟分頁版 loadFrom('pl', ['game/pl']) 組出來的路徑一致。漏了的話單檔版一開模擬遊玩就「載入失敗」。 */
  try {
    for (const f of (await readdir(join(WEB, 'data', 'game'))).filter(f => f.endsWith('.json'))) {
      data[`game/${f.replace(/\.json$/, '')}`] = JSON.parse(await readFile(join(WEB, 'data', 'game', f), 'utf8'));
    }
  } catch { /* 沒跑過 game:build 時單檔版就沒有這一頁的資料,頁面會照實講 */ }
  addMatchReports(join(WEB, 'data'), data);
  // 官方逐場本體(2026-09-27 起一場一檔):鍵 'official/HOME-AWAY',跟單場頁 loadFrom 組出來的名字一致
  for (const [k, v] of officialBodyEntries(join(WEB, 'data'))) data[k] = v;
  addMatchPacks(join(WEB, 'data'), data);
  const datasets = { pl: data };
  /* 單檔版預設只打包英超(2026-10-16,D4,使用者「先做 D3 D4」):六個聯賽 67 MB,其中另外五個聯賽佔四分之三,
     而單檔版本來就是離線備份用的。要全收:BUNDLE_LEAGUES=all,或逗號列出(BUNDLE_LEAGUES=es1,de1)。
     沒收的聯賽畫面上要講(導覽下拉、總覽),loadFrom 對它們不發請求。 */
  const want = (process.env.BUNDLE_LEAGUES ?? 'pl').split(',').map(x => x.trim()).filter(Boolean);
  const leaguesDir = join(WEB, 'data', 'leagues');
  try {
    for (const ent of await readdir(leaguesDir, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      if (!want.includes('all') && !want.includes(ent.name)) continue;
      const dir = join(leaguesDir, ent.name);
      const files = (await readdir(dir)).filter(f => f.endsWith('.json'));
      datasets[ent.name] = {};
      for (const f of files) {
        if (SKIP_DATASETS.has(f.replace(/\.json$/, ''))) continue;   // 各聯賽的 matchstats 一樣不進單檔版
        datasets[ent.name][f.replace(/\.json$/, '')] = JSON.parse(await readFile(join(dir, f), 'utf8'));
      }
      addMatchReports(dir, datasets[ent.name]);
      addMatchPacks(dir, datasets[ent.name]);
      for (const [k, v] of officialBodyEntries(dir)) datasets[ent.name][k] = v;
    }
  } catch { /* 沒有額外聯賽時維持只有英超 */ }
  const meta = data.meta;

  // 資料裡若出現 </script 會提前關掉標籤,要先拆開
  /* 產物裡的圖 2026-09-26 起是 assets/img/h/ 的獨立檔;單檔版沒有外部檔,這裡換回 data URI 內嵌
     (datasets.pl 跟 data 是同一個物件,兩邊各換一次,結果一樣)。 */
  /* 英超的資料只寫一份:datasets.pl 跟 data 是同一個物件,之前兩邊各 stringify 一次,
     英超那一塊在檔案裡出現兩遍(2026-10-16,D4)。頁面載入時再把 __DATA__ 指回 __DATASETS__.pl。 */
  const datasetsJson = JSON.stringify(inlineImages(datasets, { webDir: WEB })).replace(/<\/script/gi, '<\\/script');

  /* 單檔版也標 noindex —— 它可能被丟到任何靜態空間上,不該被收錄。
     charset 一定要有:沒有的話,任何不帶 charset 標頭的靜態伺服器(python -m http.server 就是)
     會把整頁中文讀成亂碼;雙擊開檔靠瀏覽器猜,猜錯也是亂碼。2026-09-03 實測補上。 */
  const html = `<!doctype html><meta charset="utf-8">
<meta name="robots" content="noindex, nofollow">
<title>英超戰情室</title>
<meta name="description" content="英超比賽分析平台:球員、戰術、教練、動態與賽果預測。">
<style>
${css}
</style>
<main class="wrap" id="app"><div class="loading">載入資料中…</div></main>
<script>window.__WARROOM_BUNDLE__ = true; window.__DATASETS__ = ${datasetsJson}; window.__DATA__ = window.__DATASETS__.pl;</script>
<script type="module">
${coreOut}

const C = { ${exportNames.join(', ')} };

${sharedSrc.join('\n')}

const PAGE_FNS = {
${PAGES.map(p => `  '${p}': async () => {\n${pageSrc[p].split('\n').map(l => '    ' + l).join('\n')}\n  },`).join('\n')}
};

// 單檔版沒有真的換頁,靠 hash 路由重新渲染:先清掉上一頁留下的節點再跑新頁
async function route() {
  const page = location.hash.slice(1).split('?')[0] || 'index';
  // 先收掉上一頁的計時器 —— 不收的話實時戰況頁的重畫計時器會在 30 秒後
  // 把你正在看的比賽分析整個蓋掉(網址沒變,畫面卻換了)
  clearPageTimers();
  document.querySelector('.topbar')?.remove();
  document.getElementById('dw')?.remove();
  document.getElementById('dbg')?.remove();
  const app = document.getElementById('app');
  app.innerHTML = '<div class="loading">載入中…</div>';
  window.scrollTo(0, 0);
  try {
    await (PAGE_FNS[page] ?? PAGE_FNS.index)();
  } catch (err) {
    app.innerHTML = '<div class="note">頁面載入失敗:' + esc(err.message) + '</div>';
    console.error(err);
  }
}
addEventListener('hashchange', route);
route();
</script>`;

  /* 守門:攤平之後不可以再有任何 import 行 —— 有就是上面那種撞名或找不到模組,
     而分頁版完全看不出來。 */
  const leftover = html.match(/^\s*import [^\n]*/gm);
  if (leftover) throw new Error(`單檔版裡還有沒拆掉的 import:${leftover.slice(0, 3).join(' | ')}`);
  // 動態的也一樣:留著的 import('./x.js') 在單檔版會去抓一個不存在的檔
  const dyn = html.match(/import\('\.\/[^)]*\)/g);
  if (dyn) throw new Error(`單檔版裡還有沒換掉的動態 import:${dyn.slice(0, 3).join(' | ')}`);
  await mkdir(join(ROOT, 'dist'), { recursive: true });
  const out = join(ROOT, 'dist', 'warroom.html');
  await writeFile(out, html);
  console.log(`✔ 單檔版完成 → dist/warroom.html(${(html.length / 1024 / 1024).toFixed(2)} MB)`);
  const datasetCount = Object.values(datasets).reduce((n, d) => n + Object.keys(d).length, 0);
  console.log(`  含 ${PAGES.length} 個頁面、${datasetCount} 份資料集(${Object.keys(datasets).length} 個聯賽)、${exportNames.length} 個共用函式、基準日 ${meta.asOf}`);
}

main().catch(err => { console.error('✗ 打包失敗:', err); process.exit(1); });
