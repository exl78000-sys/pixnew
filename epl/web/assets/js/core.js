// 共用資料存取與 UI 元件(原生 ES module,不需要打包)
const cache = new Map();

/* ── 這個聯賽還沒有這一頁 ───────────────
   西甲目前只補到賽程、積分與球隊,其餘資料集不是空的就是根本沒產出來。
   沒有這一段的話,讀者會撞上「載入失敗…請先執行 npm run build」或
   「執行 npm test 再 npm run build」—— 那是給開發者看的,而且理由是錯的:
   真正的原因是這個聯賽還沒有這份資料,不是誰忘了 build。

   要不要擋,看聯賽自己宣告的 open(導覽列開放哪幾頁)。導覽列沒掛的頁面
   仍然進得來 —— 有人存過網址、或從搜尋進來 —— 那時給一句實話。
   只擋導覽列上的主頁面:單場分析是從賽程表點進去的,西甲有比分、預測與
   風格對比,做得出來,不能一起擋掉。

   ESSENTIAL 是「這一頁靠什麼才畫得出來」,兩個用途:寫訊息給讀者,
   以及當保險 —— 萬一哪天把一頁加進 open、資料卻還沒落地,一樣擋下來。 */
const ESSENTIAL = {
  live: ['live'],
  tactics: ['tactics'],
  players: ['players', 'leaders'],
  news: ['news'],
  model: ['form'],
  // 知識頁的共識層在 knowledge.json 裡;沒有它整頁就只剩空殼,要當成缺口擋下來
  knowledge: ['knowledge'],
  // 盃賽頁沒有 cups.json 就整頁沒東西 —— 當成缺口擋下來,不要畫一個空殼
  cups: ['cups'],
};

const isEmpty = v => v == null
  || (Array.isArray(v) ? v.length === 0
    : typeof v === 'object' ? Object.keys(v).length === 0 : false);

// 「檔案根本不存在」與「讀取失敗」是兩件事,要分得開才能給對訊息。
const ABSENT = Symbol('absent');

export class LeagueGap extends Error {
  constructor(lg, page, needs) {
    super(`${LEAGUES[lg]?.zh ?? lg} 還沒有 ${page} 這一頁的資料`);
    this.name = 'LeagueGap';
    this.league = lg;
    this.page = page;
    this.needs = needs;
  }
}

/* ── 版面跳回舊版的防護 ──────────────────────────
   症狀:在導覽列點來點去,**有時候會跳成上一版的排版**。

   原因是 GitHub Pages 給 HTML 的快取是十分鐘,而且**每個檔案各自計時**:
   index.html 可能是五分鐘前抓的(舊的,指向 `core.js?v=舊`),
   teams.html 剛好過期所以是新的(指向 `core.js?v=新`)——
   兩份 HTML 都合法,但載到的是兩個版本的程式,於是同一次瀏覽裡
   一頁新版面、一頁舊版面。版本戳沒有造成這件事,但讓它變得看得見:
   以前是整站一起舊,現在是有的新有的舊。

   偵測方式:core.js 從**自己的網址**讀得到自己的戳
   (`import.meta.url` 是 `.../core.js`),
   而 meta.json 裡記著這次建置**應該**是哪一個戳。對不上就是這一頁的 HTML 過期了。

   對不上就重新載入一次,並用 sessionStorage 記下已經為這個戳重載過 ——
   沒有這道記號的話,萬一 meta.json 自己也是舊的,就會變成無限重載。
   單檔版沒有查詢字串也沒有快取問題,整段跳過。 */
const MY_STAMP = (() => {
  try { return new URL(import.meta.url).searchParams.get('v'); } catch { return null; }
})();

function checkStale(meta) {
  const want = meta?.assets?.core;
  if (!MY_STAMP || !want || want === MY_STAMP) return;
  const key = `warroom:reloaded:${want}`;
  try {
    if (sessionStorage.getItem(key)) {
      // 已經為這個戳重載過還是對不上 → 不再重載,只在 console 留線索
      console.warn(`[版本] 這一頁的 HTML 是舊的(core ${MY_STAMP},應為 ${want}),重載過仍未更新。`);
      return;
    }
    sessionStorage.setItem(key, '1');
  } catch { /* 隱私模式下 sessionStorage 會丟例外,那就不做這道防護 */ return; }
  console.warn(`[版本] 這一頁的 HTML 是舊的(core ${MY_STAMP},應為 ${want}),重新載入。`);
  location.reload();
}

/* 讀某一個聯賽的資料集。**跨聯賽的頁面(總覽)靠這一支** ——
   它跟 load() 的差別只有「哪一個聯賽」,所以讀取邏輯只留一份:
   單檔模式讀內嵌資料、分頁模式 fetch 並快取、404 分成「沒 build」與「還沒補到」。
   複製一份到總覽頁的話,哪天改了快取或路徑規則,那一頁會悄悄用舊的規則。

   回傳 { data, absent } —— 缺了哪幾份由呼叫端決定要不要當成錯誤:
   load() 會擋下來,總覽頁只是少畫一塊。 */
/* 跨聯賽球員搜尋原本在這裡(crossLeaguePlayers,只回「其他聯賽找到 N 筆」的名單)。
   2026-11-07 球員頁改成勾選搜尋範圍之後,整張合併表與「未勾選的聯賽另有幾筆」都在 allplayers-view.js,
   共用同一份快取 —— 這裡再留一份的話,同一個 players-core 會被兩份快取各載一次。 */
// 各聯賽資料檔在站上的路徑(英超是預設聯賽,放根目錄;其他聯賽在 leagues/ 底下)
export const dataPath = (lg, name) => (lg === 'pl' ? `data/${name}.json` : `data/leagues/${lg}/${name}.json`);

export async function loadFrom(lg, names) {
  const out = {};
  const absent = [];
  await Promise.all(names.map(async n => {
    /* 單檔打包版的資料直接內嵌在頁面裡,不用發請求。
       用 `in` 而不是取值比對 undefined —— 打包時沒收進來的資料集要認得出來,
       不然單檔模式會退回去 fetch 一個不存在的路徑,錯誤訊息就變成網路錯誤。 */
    const bundled = globalThis.__DATASETS__?.[lg] ?? (lg === 'pl' ? globalThis.__DATA__ : undefined);
    /* 單檔版只打包英超(2026-10-16,D4):沒打包的聯賽不去 fetch(file:// 下只會是網路錯誤),
       直接說「不在這份檔案裡」。 */
    if (!bundled && globalThis.__WARROOM_BUNDLE__) { absent.push(n); return; }
    if (bundled) {
      if (n in bundled) out[n] = bundled[n]; else absent.push(n);
      return;
    }
    const key = `${lg}:${n}`;
    const path = dataPath(lg, n);
    if (!cache.has(key)) cache.set(key, fetch(path).then(r => {
      // 英超是預設聯賽,它的資料集少一份就真的是沒 build,維持原本的開發者訊息。
      // 其他聯賽的 404 是「還沒補到這裡」,交給呼叫端判斷該說哪一句。
      if (r.status === 404 && lg !== 'pl') return ABSENT;
      if (!r.ok) throw new Error(`讀取 ${path} 失敗(${r.status})`);
      return r.json();
    }));
    const v = await cache.get(key);
    if (v === ABSENT) absent.push(n); else out[n] = v;
  }));
  return { data: out, absent };
}

export async function load(...names) {
  const lg = league();
  const page = currentPage();
  // 聯賽沒開放這一頁的話,連請求都不用發 —— 否則瀏覽器 console 會留下
  // 一串我們自己預期中的 404,看起來像出了事。
  if (closedPage(lg, page)) throw new LeagueGap(lg, page, ESSENTIAL[page] ?? []);
  const { data: out, absent } = await loadFrom(lg, names);

  // 拿到 meta 就順手比對版本 —— 對不上代表這一頁的 HTML 是舊的快取
  if (out.meta) checkStale(out.meta);

  const gap = dataGap(lg, page, names, out, absent);
  if (gap) throw gap;
  if (absent.length) throw new Error(`讀取 ${absent.join('、')} 失敗(404)`);
  return out;
}

/* ── 賽後報告的逐場檔 ────────────────────
   `reports.json` 只有索引(往季 2026-09-16 起、本季 2026-09-26 起):
   `index` 是「季|主|客」→ 場次 id,本體在 `match-reports/{季}/{id}.json`,點開那一場才載。
   之前本季整份內嵌 3.2 MB,首頁載它只問「這場有沒有」、單場頁只用其中一場。
   走 loadFrom 不走 load:單檔版沒打包往季的逐場檔,404 不是錯誤,要分得出來。
   賽程表(fixture-list)與單場頁(page-analysis)都用這兩支,不各自拼路徑。
   鍵是 `reportKey`:同一季同一組主客會踢兩場的(英冠的升級附加賽)帶 `pair`(主|客|日期),
   跟 build 那一側(scripts/lib/matchstats.mjs 的 pairOf)同一個規則 —— 少了它附加賽會查到聯賽那一場的報告。
   賽後文章(analysis.post)也是同一把鍵,所以匯出給頁面用。 */
/* 不帶季的那一把(賽前文章 analysis.pre、勝率曲線 prob-history 的鍵 —— 那兩份本來就只有本季):
   聯賽場次照舊是「主|客」,附加賽是「主|客|日期」。2026-10-03 起,本季附加賽(2027 年 5 月)之前補的。 */
export const pairKey = f => f.pair ?? `${f.home}|${f.away}`;
export const reportKey = f => `${f.season}|${pairKey(f)}`;
export const hasMatchReport = (reports, f) => !!reports?.index?.[reportKey(f)];
export async function loadMatchReport(reports, f, lg = league()) {
  const id = reports?.index?.[reportKey(f)] ?? null;
  if (!id) return null;
  const name = `match-reports/${f.season}/${id}`;
  const { data } = await loadFrom(lg, [name]);
  return data?.[name] ?? null;
}

/* 判斷「這個聯賽有沒有這一頁」。抽成獨立函式是為了能在 npm test 裡直接驗 ——
   判錯的話讀者就會看到錯的訊息,這種事不能只靠開瀏覽器用眼睛看。

   兩個條件任一成立就算缺口:
     closed —— 聯賽的 open 沒掛這一頁(只看導覽列上的主頁面;
               單場分析是從賽程表點進去的,西甲做得出來,不能一起擋)
     hollow —— 保險。宣告開放了、ESSENTIAL 的資料卻缺檔或是空的。 */
export function closedPage(lg, page) {
  const open = LEAGUES[lg]?.open;
  return Boolean(open) && PAGES.some(([p]) => p === page) && !open.includes(page);
}

export function dataGap(lg, page, names, data, absent = []) {
  const need = ESSENTIAL[page] ?? [];
  const hollow = need.some(n => names.includes(n) && (absent.includes(n) || isEmpty(data[n])));
  return closedPage(lg, page) || hollow ? new LeagueGap(lg, page, need) : null;
}

/* ── 路由 ───────────────────────────── */
// 多頁模式:teams.html?code=ARS   單檔模式:#teams?code=ARS
export const BUNDLE = !!globalThis.__WARROOM_BUNDLE__;

export function league() {
  const params = BUNDLE
    ? new URLSearchParams((location.hash.split('?')[1] ?? ''))
    : new URLSearchParams(location.search);
  /* 認得的聯賽由 LEAGUES 決定,不要在這裡再列一次 ——
     第一版寫死成「是不是 es1」,加第三個聯賽時網址帶 ?league=en2
     會靜靜退回英超:頁面正常顯示、只是顯示的是另一個聯賽的資料。 */
  const v = params.get('league');
  return v && Object.hasOwn(LEAGUES, v) && bundledLeague(v) ? v : 'pl';
}
/* 單檔版只含打包時收進來的聯賽(預設只有英超);分頁版全部都在。 */
export const bundledLeague = lg => !globalThis.__WARROOM_BUNDLE__ || lg === 'pl' || !!globalThis.__DATASETS__?.[lg];

/* league 三種寫法,意思不一樣:
   - 沒給:繼承目前聯賽(站內連結的預設)。
   - 明確給 'pl':就是英超,**不繼承**;網址不帶 league(pl 是預設值,保持乾淨)。
   - 明確給別的聯賽:照給。
   踩過的坑(2026-09-05):總覽頁把英超寫成 `league: null`,想表達「英超」,但 null 在這裡
   等於「沒給」→ 站在西甲時繼承成 es1 → 英超場次 id 拿去西甲賽程找,進去是另一場比賽。 */
export function link(page, params = {}) {
  const values = { ...params };
  const explicitPl = values.league === 'pl';
  if (values.league == null && league() !== 'pl') values.league = league();
  if (explicitPl) delete values.league;
  const q = new URLSearchParams(Object.entries(values).filter(([, v]) => v != null)).toString();
  return BUNDLE ? `#${page}${q ? '?' + q : ''}` : `${page}.html${q ? '?' + q : ''}`;
}
export const go = (page, params) => { location.href = link(page, params); };
/* 連到某一頁裡的某一區(2026-11-07,動態併進比賽頁時加的)。分頁版是一般的 #錨點;
   單檔版的 hash 本身就是路由(#index?league=…),再接一個 #news 會讓路由讀到「index#news」這一頁 ——
   所以單檔版改帶 ?at=news。讀的那一邊一律用 anchorTarget(),不要自己看 location.hash。 */
export const anchorLink = (page, anchor, params = {}) =>
  (BUNDLE ? link(page, { ...params, at: anchor }) : `${link(page, params)}#${anchor}`);
export const anchorTarget = () => (BUNDLE ? qs('at') : (location.hash.slice(1) || null));

export const qs = k => {
  if (BUNDLE) {
    const h = location.hash.slice(1), i = h.indexOf('?');
    return i < 0 ? null : new URLSearchParams(h.slice(i + 1)).get(k);
  }
  return new URLSearchParams(location.search).get(k);
};

export const currentPage = () => (BUNDLE
  ? location.hash.slice(1).split('?')[0] || 'index'
  : (location.pathname.split('/').pop() || 'index.html').replace(/\.html$/, '') || 'index');

/* ── 球隊 ───────────────────────────── */
let TEAMS = new Map();
// 顯示用的名稱登錄要涵蓋所有出現過的球隊(含已降級的),不然歷史表格會只剩三碼代號
export function registerTeams(list) {
  for (const t of list) TEAMS.set(t.code, { ...(TEAMS.get(t.code) ?? {}), ...t });
  return TEAMS;
}
export const team = code => TEAMS.get(code) ?? { code, en: code, zh: code, colors: ['#444', '#888'] };
// 顯示一律用英文隊名;中文名保留給球隊詳情頁做對照
export const name = code => team(code).en ?? team(code).zh ?? code;
export const zh = code => team(code).zh ?? code;

const luminance = hex => {
  const h = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/* 賽事標記(英超/西甲/英冠/歐冠/足總盃/聯賽盃)。
   站上沒有賽事的圖像資產 —— 隊徽有、賽事沒有;官方 logo 又是商標。
   所以用**站內自己的色塊 + 縮寫**當圖像,跟沒有隊徽時的 .badge 同一套語言,
   讀者掃一眼就分得出是哪個賽事。之後真的有圖(runner 從 football-data.org 的 emblem 抓,見 fetch-competition-logos.mjs)
   就接 `logo` 欄位,compBadge 會優先畫圖;沒有圖不留空,色塊本身就是設計(鐵則三)。
   **鍵跟 LEAGUES 與盃賽的 key 一致**,加聯賽或盃賽時這裡也要加一筆 —— 漏掉的那一個
   不會壞,只會靜靜沒有圖像,所以 npm test 有一條守著。 */
export const COMPETITIONS = {
  pl:     { zh: '英超',   short: 'PL',  bg: '#7c3aed', fg: '#fff' },
  es1:    { zh: '西甲',   short: 'LL',  bg: '#f26522', fg: '#fff' },
  en2:    { zh: '英冠',   short: 'CH',  bg: '#2563eb', fg: '#fff' },
  de1:    { zh: '德甲',   short: 'BL',  bg: '#d20515', fg: '#fff' },
  /* 義甲與法甲(2026-09-15)。色票取各聯賽官方識別色,而且要跟同一排的其他賽事分得開:
     義甲深藍 #0b1f4b 跟歐冠的 #1e3a8a 差得夠遠、法甲深靛 #091c3e 也是。
     `npm test` 有一條守著「COMPETITIONS 涵蓋每個聯賽」—— 漏掉的那一個不會壞,
     只會靜靜退回縮寫色塊,而且只有跟別頁並排才看得出來。 */
  it1:    { zh: '義甲',   short: 'SA',  bg: '#0b1f4b', fg: '#fff' },
  fr1:    { zh: '法甲',   short: 'L1',  bg: '#091c3e', fg: '#dae025' },
  ucl:    { zh: '歐冠',   short: 'UCL', bg: '#1e3a8a', fg: '#fff' },
  facup:  { zh: '足總盃', short: 'FA',  bg: '#c8102e', fg: '#fff' },
  eflcup: { zh: '聯賽盃', short: 'EFL', bg: '#0d9488', fg: '#fff' },
  /* 國家隊(2026-11-07,盃賽頁的第四個分頁)。不是一個賽事而是八個(世界盃資格賽、國家聯賽…),所以不借任何一個的識別色,
     用本站自己的石板灰 + NT(national teams);分頁上跟其他三格同一種長相。 */
  intl:   { zh: '國家隊', short: 'NT',  bg: '#475569', fg: '#fff' },
};
/* label: true → 色塊後面接中文名;給字串 → 接那個字串;不給 → 只有色塊。
   沒登記的鍵**不編一個色塊**:有 label 就退回原本的文字 pill,沒有就空字串。 */
/* 把 competitions.json 的 logo 掛上去。只掛已登記的鍵 —— 沒登記的賽事不會因為有一張圖
   就長出一個項目(那等於前端自己編了一個賽事)。頁面載入 'competitions' 之後呼叫一次。 */
export function registerCompetitions(data) {
  for (const [key, uri] of Object.entries(data?.logos ?? {})) {
    // 圖是 assets/img/h/ 的相對路徑(分頁版,2026-09-26 起)或 data URI(單檔版);其他字串一律不掛
    if (COMPETITIONS[key] && typeof uri === 'string' && (uri.startsWith('data:image/') || uri.startsWith('assets/img/'))) COMPETITIONS[key].logo = uri;
  }
  return COMPETITIONS;
}
/* 盃賽比分的快速通道(2026-09-08)。

   cups.json 有 1.8 MB,而且只從部署後的站台讀 —— 比賽日迴圈每 3 分鐘把新比分推回 repo,
   畫面卻要等下一次部署(最多 12 小時)。所以 build 另外寫一份只有比分的小檔(cups-live.json,約 10 KB),
   前端載完 cups.json 之後用它覆蓋。跟 live.json 同一條路:先讀 raw(資料一進 repo 就看得到),
   raw 不通或本機開啟時退回站上那份。

   **只覆蓋比分相關的欄位**,不動隊伍、輪次、隊徽 —— 那些不會在比賽中改變。 */
export async function fetchCupsLive(cups) {
  // 網址在 cups.json 自己身上(跨聯賽的一份),不是各聯賽的 meta
  return fetchFeed([cups?.liveFeed, 'data/cups-live.json']);
}

/* 即時 feed 的抓取,全站一份(2026-09-12)。

   之前實時戰況頁、單場分析頁、盃賽各寫一份 fetch 迴圈,而只有盃賽那份有逾時。
   第一順位一律是 raw.githubusercontent.com(跨網域;資料一進 repo 就看得到,不用等部署),
   **而且一定要有逾時**:連不通時瀏覽器不會馬上放棄 —— 實測 ERR_CONNECTION_RESET 花了 12.9 秒
   才回來,而在那之前備援那一條根本輪不到。比分覆蓋等超過幾秒就沒有意義了。
   失敗(逾時、連不通、非 2xx)就換下一個來源;全部失敗回 null,呼叫端維持原畫面。
   `?t=` 是給 raw 的 CDN 與瀏覽器快取用的:同一個網址每 20 秒要拿到不同內容。 */
export async function fetchFeed(urls, { timeoutMs = 4000 } = {}) {
  for (const url of urls) {
    if (!url) continue;
    try {
      const res = await fetch(`${url}${url.includes('?') ? '&' : '?'}t=${Date.now()}`,
        { cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) });
      if (res.ok) return await res.json();
    } catch { /* 逾時或連不通都一樣:換下一個來源 */ }
  }
  return null;
}

/* 某個聯賽的即時 feed 網址,依序:raw 那份(meta.liveFeed,只有在 Actions 建置時才有)、
   站上自己的那份(退路;本機開啟時只有這一條)。三頁都從這裡拿,不要各自拼路徑 ——
   分析頁第一版把退路寫死成英超的 live.json,西甲站在那一頁拿到的是英超的比分。 */
export const liveFeeds = (meta, lg = league()) => [meta?.liveFeed, dataPath(lg, 'live')].filter(Boolean);

export function applyCupsLive(cups, live) {
  const rows = new Map((live?.matches ?? []).map(m => [String(m.id), m]));
  if (!rows.size) return 0;
  /* **小檔比 cups.json 舊就不覆蓋。** 小檔走 raw(讀倉庫那份),而倉庫那份可能比部署上去的
     cups.json 舊 —— 上一次比賽日迴圈是昨晚、今天早上又部署過,就是這種情況。
     不比的話會拿昨晚的「進行中 1-0」蓋掉今天的「終場 2-1」,而畫面看起來完全正常。 */
  const t = s => Date.parse(s ?? '');
  if (Number.isFinite(t(cups?.builtAt)) && Number.isFinite(t(live?.builtAt)) && t(live.builtAt) < t(cups.builtAt)) return 0;
  let changed = 0;
  for (const cup of cups?.cups ?? []) for (const s of cup.seasons ?? []) {
    if (!s.current) continue;
    for (const r of s.rounds ?? []) for (const m of r.matches ?? []) {
      const row = rows.get(String(m.id));
      if (!row) continue;
      // 比分沒變就不算一次更新 —— 呼叫端用它決定要不要重畫
      const before = JSON.stringify([m.state, m.played, m.liveScore, m.final, m.pens, m.pensWinner]);
      m.state = row.state; m.played = row.played; m.liveScore = row.liveScore;
      m.final = row.final; m.pens = row.pens; m.pensWinner = row.pensWinner; m.aet = row.aet;
      if (JSON.stringify([m.state, m.played, m.liveScore, m.final, m.pens, m.pensWinner]) !== before) changed++;
    }
  }
  return changed;
}

// 盃賽現在有沒有場次在踢(決定要不要繼續輪詢)
export const cupsHaveLive = cups => (cups?.cups ?? []).some(c => (c.seasons ?? []).some(s =>
  s.current && (s.rounds ?? []).some(r => (r.matches ?? []).some(m => m.state === 'LIVE'))));

/* 盃賽頁預設停在哪一個賽事(2026-09-09)。

   原本寫死歐冠。結果 9/8 聯賽盃之夜的隔天早上,讀者打開盃賽頁看到的是歐冠那一頁 ——
   而歐冠昨晚那六場當時還在「已開賽・等待資料」,聯賽盃第三輪的五個終場比分則躺在
   第二個分頁後面。使用者的回報就是「目前沒有盃賽賽果」。

   **第一版寫成「離現在最近的一場比賽」,實測沒有用**:昨晚歐冠與聯賽盃都有 19:00 UTC
   開球的場次,兩邊差距一模一樣(7.67 小時),平手退回第一個 = 歐冠 = 原樣。
   改成問一個更貼近讀者的問題:**哪一邊現在真的有東西可看?**

     1. 有場次進行中的優先
     2. 其次比「最後一場已完賽的比賽」誰比較晚 —— 昨晚的例子裡聯賽盃五場都 played,
        歐冠六場的賽果還沒抓到(played 全 false),所以聯賽盃勝出,正好是該顯示的那一個
     3. 都沒踢過就比誰的下一場比較快開賽(球季剛開始時)
     4. 完全平手保留傳入順序的第一個 —— 呼叫端把歐冠放第一個(使用者指定的分頁順序)

   一樣**沒有任何時間門檻**:不用「最近 N 小時內」那種寫法,N 選多少都會在某個時間點錯。

   收集用遞迴,認的是「帶 kickoff 字串的物件」:歐冠的場次在 leagueMatches[] 與
   rounds[].ties[].legs[],英格蘭盃賽在 rounds[].matches[],三種巢狀不一樣。
   進行中兩家寫法也不同(盃賽 state='LIVE'、歐冠 status='IN_PLAY'/'PAUSED'),兩種都認。 */
export function matchMoments(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) { for (const x of node) matchMoments(x, out); return out; }
  const t = typeof node.kickoff === 'string' ? Date.parse(node.kickoff) : NaN;
  if (Number.isFinite(t)) {
    out.push({ t, played: node.played === true,
      live: node.state === 'LIVE' || node.status === 'IN_PLAY' || node.status === 'PAUSED' });
  }
  for (const v of Object.values(node)) if (v && typeof v === 'object') matchMoments(v, out);
  return out;
}

/* 一季歐冠的**全部**場次:聯賽階段(`leagueMatches[]`)+ 淘汰賽(`rounds[].ties[].legs[]`)。

   收在這裡而不是各頁自己列舉,因為列舉區塊是 CLAUDE.md 記過的坑:
   「只讀了資料的其中一個區塊,而少掉的那些剛好是最有資訊的」——
   跨聯賽評分的橋第一版就是只讀 leagueMatches,少掉 45 場淘汰賽,
   回測從通過變成沒通過,而畫面完全正常。

   這一條在**九月看不出來**:本季 rounds 是 0(淘汰賽二月才有),
   所以只讀 leagueMatches 的四個地方今天跟這個函式結果一樣。
   二月之後才會靜靜少掉淘汰賽那幾場 —— 不報錯、測不出來、畫面正常。 */
export const uclSeasonMatches = s => [
  ...(s?.leagueMatches ?? []),
  ...(s?.rounds ?? []).flatMap(r => (r.ties ?? []).flatMap(t => t.legs ?? [])),
];

/* 歐冠聯賽階段預設停在哪一輪(2026-09-12)。

   使用者的回報是「完全看不到小組賽比完的比分」—— 第 1 輪 18 場 9/10 踢完,
   原本的規則是「還沒踢完的最小輪次」,於是頁面直接跳到第 2 輪(10/13),
   而且沒有輪次切換鈕:18 個終場比分就從畫面上消失了。這是「東西在但沒有按鈕」
   那一族。

   規則跟 defaultCup 同一套精神,**沒有時間門檻**:
     1. 有場次進行中的那一輪
     2. 否則,離現在最近的那一輪 —— 比的是「最後一場完賽距今」與「下一場開賽距今」
        兩者中較小的那個
     3. 平手時**有賽果的那一輪贏**(結果比倒數有資訊),再平手取較小的輪次
   9/12 這一天:第 1 輪距今 2 天、第 2 輪 31 天 → 第 1 輪;10/12 反過來 → 第 2 輪。
   `matches` 是 leagueMatches[](要有 matchday);算不出來回 null,呼叫端自己退路。 */
export function defaultMatchday(now, matches) {
  const byMd = new Map();
  for (const m of matches ?? []) {
    if (m?.matchday == null) continue;
    if (!byMd.has(m.matchday)) byMd.set(m.matchday, []);
    byMd.get(m.matchday).push(m);
  }
  let best = null;
  for (const [md, list] of byMd) {
    const ms = matchMoments(list);
    if (!ms.length) continue;
    const done = ms.filter(m => m.played).map(m => m.t);
    const next = ms.filter(m => !m.played && m.t >= now).map(m => m.t);
    const live = ms.some(m => m.live) ? 1 : 0;
    const sinceDone = done.length ? now - Math.max(...done) : Infinity;
    const untilNext = next.length ? Math.min(...next) - now : Infinity;
    const dist = Math.min(sinceDone, untilNext);
    if (!Number.isFinite(dist) && !live) continue;
    // 距離相同時「有賽果」那邊贏:sinceDone <= untilNext 代表最近的那一刻是已完賽
    const r = { md, live, dist, doneWins: sinceDone <= untilNext ? 1 : 0 };
    if (!best || r.live > best.live
      || (r.live === best.live && r.dist < best.dist)
      || (r.live === best.live && r.dist === best.dist && r.doneWins > best.doneWins)
      || (r.live === best.live && r.dist === best.dist && r.doneWins === best.doneWins && r.md < best.md)) best = r;
  }
  return best?.md ?? null;
}

export function defaultCup(now, entries) {
  const rank = node => {
    const ms = matchMoments(node);
    if (!ms.length) return null;
    const done = ms.filter(m => m.played).map(m => m.t);
    const next = ms.filter(m => !m.played && m.t >= now).map(m => m.t);
    return {
      live: ms.some(m => m.live) ? 1 : 0,
      lastDone: done.length ? Math.max(...done) : -Infinity,
      nextUp: next.length ? Math.min(...next) : Infinity,
    };
  };
  let best = null;
  for (const e of entries) {
    const r = rank(e.node);
    if (!r) continue;
    if (!best || r.live > best.r.live
      || (r.live === best.r.live && r.lastDone > best.r.lastDone)
      || (r.live === best.r.live && r.lastDone === best.r.lastDone && r.nextUp < best.r.nextUp)) {
      best = { key: e.key, r };
    }
  }
  return best?.key ?? entries[0]?.key ?? null;
}

export function compBadge(key, { label = null, size = '' } = {}) {
  const c = COMPETITIONS[key];
  if (!c) return label ? `<span class="pill tiny">${esc(String(label === true ? key : label))}</span>` : '';
  const px = size === 'lg' ? 30 : 22;
  const mark = c.logo
    ? `<img class="comp-badge logo ${size}" src="${c.logo}" alt="${esc(c.zh)}" title="${esc(c.zh)}" width="${px}" height="${px}" loading="lazy">`
    : `<span class="comp-badge ${size}${c.short.length > 2 ? ' n3' : ''}" style="background:${c.bg};color:${c.fg}"
        title="${esc(c.zh)}" aria-label="${esc(c.zh)}">${c.short}</span>`;
  const text = label === true ? c.zh : label;
  return text ? `<span class="comp-cell">${mark}<span>${esc(text)}</span></span>` : mark;
}

/* 總覽「即將到來」勾選哪些賽事(2026-09-26,使用者:「總攬可以勾選要看到即將到來的賽事類別 例如 英超 歐冠」)。

   **存的是讀者改過的那幾格(`{ 賽事鍵: true / false }`),不是「要顯示的」整份清單。**
   存整份的話,以後多一個賽事(足總盃 2026-27 上游還沒發布、下一個聯賽),存過選擇的人
   永遠看不到它:它不在清單裡就等於沒勾,而那一格會安靜地空著 —— 本站記過好幾次的
   「手寫清單靜靜漏掉新成員」,只是這一次清單在讀者的瀏覽器裡、我們改不到。
   只存改過的,新賽事就照它自己的預設。

   這個鍵存在讀者的瀏覽器裡,**發布之後就是契約**(「我的預測」那條坑):要改格式只能用加的。
   localStorage 在無痕視窗與擋掉網站資料時會直接拋例外,讀不到當成沒改過、寫不進去回 false,
   畫面要講出「存不起來」(關注球隊那一套)。 */
export const UPCOMING_PICKS_KEY = 'warroom:upcoming-comps:v1';

/* 只收布林值:壞掉的 JSON、舊形狀、字串 'false' 這種一律當成沒改過 ——
   'false' 是真值,照收的話讀者取消勾選的那一格會被當成勾著。 */
export function parseCompPicks(raw) {
  try {
    const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const picks = obj && typeof obj === 'object' && !Array.isArray(obj) ? obj.picks : null;
    if (!picks || typeof picks !== 'object' || Array.isArray(picks)) return {};
    return Object.fromEntries(Object.entries(picks).filter(([, v]) => typeof v === 'boolean'));
  } catch { return {}; }
}
export function readCompPicks() {
  try { return parseCompPicks(localStorage.getItem(UPCOMING_PICKS_KEY)); } catch { return {}; }
}
export function writeCompPicks(picks) {
  try {
    localStorage.setItem(UPCOMING_PICKS_KEY, JSON.stringify({ v: 1, picks, updatedAt: new Date().toISOString() }));
    return true;
  } catch { return false; }
}
/* 要顯示的賽事鍵。`comps` 是 [{ key, on }](on = 沒改過時勾不勾,沒寫就是勾);
   讀者改過的照讀者。存著的鍵裡**不在 comps 的不理、也不刪** —— 那個賽事這一季不在
   (足總盃本季還沒發布),等它回來時讀者的選擇還在。 */
export function shownComps(comps, picks = {}) {
  return new Set((comps ?? [])
    .filter(c => (typeof picks?.[c.key] === 'boolean' ? picks[c.key] : c.on !== false))
    .map(c => c.key));
}

/* 國家隊一場比賽的一邊叫什麼(國家隊頁與總覽共用 —— 各寫一份的話,改了一邊另一邊會悄悄過期)。
   三種形狀:認得的隊印中文名(查不到就是英文 key)、還沒決定的參與者(海灣盃四強的 1A、Winner SF 1)
   印產物給的說法、對不上身分的照印上游的名字。`teams` 是 intl.json 的 teams。 */
export const intlSideName = (t, teams) => (t?.key ? (teams?.[t.key]?.zh ?? t.key) : t?.tbd ? t.label : t?.name ?? '待定');
export function badge(code, size = '') {
  const t = team(code);
  // 有隊徽就用隊徽(已內嵌為 data URI);沒有才退回配色方塊
  if (t.crest) return `<img class="crest ${size}" src="${t.crest}" alt="${t.en ?? code}" title="${t.en ?? code}" loading="lazy" width="26" height="26">`;
  const bg = t.colors?.[0] ?? '#444';
  const fg = luminance(bg) > 0.55 ? '#12091a' : '#fff';
  return `<span class="badge ${size}" style="background:${bg};color:${fg}">${code}</span>`;
}
// 球員頭貼:有圖用圖,沒圖退回隊徽。
// 缺圖是常態(新援、年輕球員常常沒照片),所以「沒有」必須是設計的一部分,不是例外狀況。
export function playerPhoto(player, size = 34) {
  const alt = esc(player.name ?? '');
  // 有圖沒圖都必須佔一樣的空間,否則同一張表裡行高會忽高忽低
  const box = `width:${size}px;height:${size}px`;
  if (player.photo) {
    // data-team 是給「圖載不出來」那條退路用的(見下面的 error 監聽)
    return `<img class="pphoto" src="${player.photo}" alt="${alt}" title="${alt}"
      ${player.team ? `data-team="${esc(player.team)}"` : ''} loading="lazy" style="${box}">`;
  }
  return `<span class="pphoto fallback" style="${box}" title="${alt}">${badge(player.team)}</span>`;
}

/* 依球員 code 查頭貼。**用註冊表而不是把 photoOf 一路傳下去** ——
   比賽事件與表現那幾塊在 core.js 裡,呼叫點有分析頁、實時戰況頁與首頁賽程卡三處,
   每一處都加一個參數的話,漏掉的那一處會靜靜沒有頭貼而畫面完全正常(跟隊伍註冊表同一個道理)。

   **沒註冊就是沒頭貼,不是壞掉。** 實時戰況頁刻意不載球員檔(3 MB,那是它的決定),
   有的聯賽沒有球員層或沒有頭貼 —— 那幾種情況下小卡只印名字,版面不留空位。 */
let PLAYER_PHOTOS = new Map();
export function registerPlayerPhotos(list) {
  const entries = list instanceof Map ? [...list.entries()]
    : (list ?? []).map(x => Array.isArray(x) ? x : [x?.code, x?.photo]);
  for (const [code, val] of entries) {
    if (code == null) continue;
    // 傳整個球員物件也接受 —— 呼叫端手上常常就是球員清單
    const photo = typeof val === 'string' ? val : val?.photo ?? null;
    if (photo) PLAYER_PHOTOS.set(String(code), photo);
  }
}
export const photoFor = code => (code == null ? null : PLAYER_PHOTOS.get(String(code)) ?? null);

/* 「頭貼 + 可點的名字」一份。比賽事件、本場最佳、供應商事件三處共用 ——
   各寫一份的話,改了一邊另一邊會悄悄過期。

   `fallback`:沒頭貼時要不要用隊徽補位。**比賽事件那幾列不要**(那一列本來就有隊徽,
   補一個等於同一個徽章印兩次);**本場最佳要**(那張卡沒有別的地方標隊伍)。 */
export function playerChip(p, { size = 20, fallback = 'none' } = {}) {
  const nm = esc(p?.name ?? p?.player ?? '不詳');
  const code = p?.code ?? p?.playerCode ?? null;
  const label = code != null
    ? `<button class="player-name-btn" type="button" data-player-code="${esc(code)}"
         aria-label="查看 ${nm} 球員資料">${nm}</button>`
    : nm;
  /* **點擊的身分與查頭貼的鍵是兩件事,不能混。** 西甲的事件只有 FotMob 的 `playerId`,
     拿它當 `data-player-code` 的話,點下去會找一個站內不存在的球員 —— 現在是純文字(不可點),
     那是對的。所以頭貼另外走 photoKey,`code` 維持原樣。 */
  const photo = p?.photo ?? photoFor(code) ?? photoFor(p?.photoKey);
  const box = `width:${size}px;height:${size}px`;
  const pic = photo
    ? `<img class="pphoto chip" src="${esc(photo)}" alt="" loading="lazy" style="${box}"
        ${fallback === 'crest' && p?.team ? `data-team="${esc(p.team)}"` : ''}>`
    : fallback === 'crest' && p?.team
      ? `<span class="pphoto chip fallback" style="${box}">${badge(p.team)}</span>` : '';
  return `<span class="player-chip">${pic}${label}</span>`;
}

export function teamCell(code, { link: withLink = true, label: custom = null } = {}) {
  const label = custom ?? name(code);
  const inner = `<span class="team-cell">${badge(code)}<span class="nm">${label}</span></span>`;
  return withLink ? `<a href="${link('teams', { code })}" style="color:inherit;text-decoration:none">${inner}</a>` : inner;
}

// 緊湊文字區(比分、近期賽果、交手紀錄)不適合塞隊徽,但隊名仍應能進球隊頁。
// 跟 teamCell 分開,避免每個 call site 自己拼網址或漏掉單檔版的 hash 路由。
export function teamLink(code, { label: custom = null } = {}) {
  return `<a href="${link('teams', { code })}" style="color:inherit;text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:2px">${esc(custom ?? name(code))}</a>`;
}

/* ── 盃賽的球隊身分(跨聯賽)────────────────────
   **不能靠「目前站在哪個聯賽」的名冊。** 盃賽頁三個聯賽都看得到,而 registerTeams 註冊的是
   目前聯賽那一份:站在西甲打開聯賽盃,27 支英格蘭球隊一支都沒註冊 —— team() 回的是樁,
   於是 badge() 退回灰色代碼方塊、name() 印出三個字母,而同一張表裡第九級的 Fleetwood Town
   有真隊徽與全名(實測 es1 74 個代碼方塊、en2 36 個)。總覽的盃賽列是同一個根因的另一面:
   它只查 crests 查表,而那份**刻意只收本站沒有隊碼的球隊**,所以有隊碼的兩邊反而一張都沒有。
   單場頁更糟:site.colors 拿到樁的 ['#444','#888'],兩隊在球場圖與射門圖上是同一個灰。

   一律走這裡:英超目錄的 clubs.json 是本站的**英格蘭球會名冊**(盃賽出現的 27 支有隊碼球隊
   全在、隊徽齊全),盃賽 crests 查表補上本站沒有隊碼的那些。兩者都不退回隊碼 ——
   讀者看到的永遠是一支看得出來是誰的球隊。

   **刻意不 registerTeams**:隊碼跨聯賽會重複(Burnley 在英超與英冠都是 BUR),
   全域登錄是後蓋前,把英超那份註冊進去會蓋掉目前聯賽的同碼球隊。所以回一張表、就地查。 */
export async function cupClubs() {
  const { data } = await loadFrom('pl', ['clubs']);
  return new Map((data.clubs ?? []).map(t => [t.code, t]));
}
export const cupCrest = (side, { clubs, crests } = {}) =>
  (side?.code ? clubs?.get(side.code)?.crest : null) ?? crests?.[side?.sourceId] ?? null;
/* 英格蘭盃賽的輪次名(FotMob 給英文:Round 1~5、Quarter-Finals、Semi-Finals、Final)。
   2026-11-17 之前整站直接印英文,盃賽頁手機寬度的狀態欄還被切成「晉級 Quarte…」。
   只翻**見過的**寫法,其餘照上游原樣(跟國家隊 intlRoundZh 同一條規矩:沒見過的不猜)。 */
const CUP_STAGE_ZH = { 'Quarter-Finals': '八強', 'Semi-Finals': '四強', Final: '決賽' };
export const cupStageZh = s => {
  if (s == null) return s;
  const m = /^Round (\d+)$/.exec(s);
  return m ? `第 ${m[1]} 輪` : (CUP_STAGE_ZH[s] ?? s);
};

export const cupName = (side, { clubs } = {}) =>
  (side?.code ? clubs?.get(side.code)?.en : null) ?? side?.name ?? side?.code ?? '?';

/* 背號的來源標記。
   FPL 快照缺的那幾個是後來補的,補的來源可信度不一樣:
   官方名單是英超自己公布的,不用特別說;FotMob 那幾筆只有單一來源、
   沒有第二個來源背書,所以標一個小記號,滑上去說明它是哪裡來的。
   標記只在「補進來的」身上出現 —— 533 筆 FPL 原本就有的不加雜訊。 */
export function numberSourceMark(p) {
  if (p?.squadNumberSource !== 'fotmob') return '';
  return '<span class="dim tiny" title="這個背號來自 FotMob 的單一來源補件,沒有第二個來源核對過">*</span>';
}

/* ── 格式 ───────────────────────────── */
/* 沒有值(null / undefined / NaN)印「—」不印「NaN%」(2026-11-01:英超已完賽場次的賽前快照只存勝平負與 xG,
   沒有大 2.5 球,賽程表與首頁那一欄整排印 NaN%)。缺值本來就該在畫面上看得出是缺值,不是一個像答案的字串。 */
export const pct = (v, d = 1) => (v == null || !Number.isFinite(Number(v)) ? '—' : `${(v * 100).toFixed(d)}%`);
export const fx = (v, d = 2) => (v === null || v === undefined || Number.isNaN(v) ? '—' : Number(v).toFixed(d));
export const signed = (v, d = 1) => (v > 0 ? '+' : '') + fx(v, d);
export const dateZh = s => (s ? `${s.slice(5, 7)}/${s.slice(8, 10)}` : '—');
export const dateFull = s => (s ? s.replace(/-/g, '/') : '—');
export const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export const formRun = arr => `<span class="form-run">${(arr ?? []).map(f => `<i class="frm ${f}">${f}</i>`).join('')}</span>`;

/* 顯示用比賽分鐘(分析頁與實時頁共用 —— 各寫一份的話修了一頁另一頁照舊凍住,
   實測就是這樣發生的)。FPL 的 minutes 塊狀跳、官方鐘只隨 feed 每 2 分鐘進來,
   所以拿 feed 抓取時刻當錨、用本機時間往前推,照實標成推算。
   兩個防倒退/歸零的規則,都是使用者實際看到過的症狀:
   - 錨取官方鐘與 FPL 分鐘的**較大者**:兩個都是「至少踢到這裡」的下界,
     剛開賽的官方鐘快取還停在賽前的 00'00,單獨信它會變 0 分鐘。
   - 不跨 45/90 界線:中場多久、補時多長沒有資料,越線停在 45+/90+。
   資料源明講「中場」(FotMob 的 `HT`,build 的 `lib/live-minute.mjs` 轉成 `period: 'HT'`)時就講中場 ——
   原本那個字串沒有數字,被當成第 0 分,整個中場印「第 0 分鐘」還往上走(2026-09-25 從 git 歷史的快照量到)。
   `ht` 讓呼叫端不必自己拼「第 X 分鐘」:一律走 minuteText()。 */
export function liveMinute(m, fetchedAt) {
  if (m.period === 'HT') return { disp: '中場', src: '資料源:中場休息', est: false, ht: true };
  const off = typeof m.clock === 'string' ? m.clock.match(/^(\d+)\s*(?:\+(\d+))?/) : null;
  /* 錨定時刻取「快照抓取」與「開球」較晚者。快照在開賽前抓的話(分鐘還是 0),
     開球前的死時間不能算進比賽分鐘 —— 實測 TOT|NEW:快照 16:02、開球 16:30,
     從快照起算把 28 分鐘白算進去,開賽 15 分時畫面已經 43(超過真實時間)。 */
  const fetchT = fetchedAt ? Date.parse(fetchedAt) : NaN;
  const ko = m.kickoff ? Date.parse(m.kickoff) : NaN;
  const anchorT = Number.isFinite(fetchT) ? (Number.isFinite(ko) ? Math.max(fetchT, ko) : fetchT) : NaN;
  const elapsed = Number.isFinite(anchorT) ? Math.max(0, (Date.now() - anchorT) / 60000) : 0;
  const offEff = off ? Number(off[1]) + (off[2] ? Number(off[2]) : 0) : null;
  const fpl = m.minute ?? 0;
  if (off && off[2] != null && offEff >= fpl) {   // 補時中且官方鐘沒落後:只推進補時的部分
    return { disp: `${Number(off[1])}+${Number(off[2]) + Math.floor(elapsed)}`,
      src: `官方比賽鐘 ${m.clock}`, est: elapsed >= 1 };
  }
  const useOff = offEff != null && offEff >= fpl;
  const base = useOff ? offEff : fpl;
  const est = base + elapsed;
  const disp = base <= 45 && est >= 45 ? '45+' : est >= 90 ? '90+' : String(Math.floor(est));
  // 標籤不寫死 FPL —— 西甲的分鐘來自 SportMonks,寫 FPL 是把來源講錯
  return { disp, src: useOff ? `官方比賽鐘 ${m.clock}` : `資料源分鐘 ${m.minute}`, est: elapsed >= 1 };
}
/* 「第 X 分鐘」/「中場休息」—— 每一個畫分鐘的地方都走這裡,不各自拼字(中場那個字塞進「第 … 分鐘」會變成「第 中場 分鐘」)。 */
export const minuteText = mn => (mn?.ht ? '中場休息' : `第 ${mn?.disp ?? '—'} 分鐘`);

/* 外部來源的網址進 href 之前一定要過這裡。
   esc() 擋得住「跳出屬性」,擋不住 scheme —— `javascript:alert(1)` escape 之後
   仍然是一個合法的 href。這些網址的來源是 RSS(外部)與人工交付的收件匣,
   都不是我們能控制的字串。只放行 http/https,其餘一律回 null 讓呼叫端不要出連結。 */
export function safeUrl(u) {
  const s = String(u ?? '').trim();
  if (!s) return null;
  try {
    const url = new URL(s, 'https://x.invalid');
    return (url.protocol === 'http:' || url.protocol === 'https:') ? s : null;
  } catch { return null; }
}

export function probBar(p) {
  const seg = (cls, v, label) => `<span class="${cls}" style="flex:${Math.max(0.001, v)}" title="${label} ${pct(v)}">${v >= 0.13 ? pct(v, 0) : ''}</span>`;
  return `<span class="prob">${seg('h', p.home, '主勝')}${seg('d', p.draw, '和局')}${seg('a', p.away, '客勝')}</span>`;
}

export const bar = (v, max = 100, cls = '') =>
  `<span class="bar ${cls}"><i style="width:${Math.max(0, Math.min(100, (v / max) * 100))}%"></i></span>`;

/* ── 資料時效 ───────────────────────── */
// 這個站的資料來自好幾條不同節奏的管線:即時比分幾分鐘一次、賽程每天一次、
// 上季統計整季不動、教練名冊是人工整理的。全部混在同一頁時,讀者無從判斷
// 哪一塊是新的。所以每一頁的標題下面都標出「這一頁的數字有多新」。

export const ageText = (iso, now = Date.now()) => {
  if (!iso) return '未知';
  const min = Math.round((now - new Date(iso).getTime()) / 60000);
  if (min < 0) return '剛剛';
  if (min < 2) return '剛剛';
  if (min < 90) return `${min} 分鐘前`;
  const hr = Math.round(min / 60);
  if (hr < 36) return `${hr} 小時前`;
  return `${Math.round(hr / 24)} 天前`;
};

/* 一個資料來源的時效標記。
   kind: live(分鐘級)/ daily(每日重建)/ season(整季固定)/ manual(人工維護) */
const KIND = {
  live: { cls: 'accent', zh: '即時' },
  daily: { cls: 'info', zh: '每日更新' },
  season: { cls: '', zh: '整季固定' },
  manual: { cls: 'warn', zh: '人工維護' },
};

export function stamp(label, { iso = null, kind = 'daily', note = null } = {}) {
  const k = KIND[kind] ?? KIND.daily;
  const when = iso ? `${ageText(iso)}` : null;
  return `<span class="stamp" title="${esc(note ?? '')}">
    <span class="pill tiny ${k.cls}">${k.zh}</span>
    <span class="tiny dim">${esc(label)}${when ? `・${when}` : ''}</span></span>`;
}

// 頁面標題下的那一列時效標記
/* 漸進式載入的骨架(2026-09-26,B3):導覽列與頁首先畫,區塊等資料到了再填。
   只是佔位,不寫任何數字 —— 骨架上不能有看起來像答案的東西。 */
export const skel = (lines = 3) => `<div class="card skel-card" aria-busy="true">${'<div class="skel line"></div>'.repeat(lines)}</div>`;

export const stampRow = items =>
  `<div class="stamp-row">${items.filter(Boolean).join('')}</div>`;

/* ── 頁內分頁(2026-09-30,方案 B)──────────
   盤點時頁內的分頁 / 篩選有六種以上的長相(盃賽的帶圖示按鈕、單場頁的整條切換列、動態 12 顆篩選、國家隊 6 + 7 顆…),
   各頁各自拼。收成這一支:同一種長相、role="tab" + aria-selected、超過 max 個選項的把多的收進「更多」。

   **只管畫,不管事件**:每一格照頁面原本綁事件用的那個 data 屬性輸出(attr,例如 data-comp / data-season),
   頁面原本的 onclick / 委派一行都不用改。點擊之後的 .on / aria-selected 與「更多」的收合由下面那個委派處理,
   頁面自己再 toggle .on 也無妨(結果一樣)。
   items:[{ key, label, html?, extra? }] —— html 給帶圖示的標籤(已跳脫好的),extra 是附加的屬性字串。 */

export function tabs(items, active, { attr = 'data-tab', label = '', max = 0, cls = '', itemCls = '', id = '' } = {}) {
  const btn = it => {
    const on = String(it.key) === String(active);
    return `<button type="button" class="seg-item${itemCls ? ' ' + itemCls : ''}${on ? ' on' : ''}" role="tab" aria-selected="${on}"
      ${attr}="${esc(it.key)}"${it.extra ?? ''}>${it.html ?? esc(it.label)}</button>`;
  };
  let shown = items, rest = [];
  if (max && items.length > max) {
    shown = items.slice(0, max - 1);
    rest = items.slice(max - 1);
    // 選中的那一格在「更多」裡的話拉出來 —— 看不到自己選了什麼是最糟的
    const ai = rest.findIndex(it => String(it.key) === String(active));
    if (ai >= 0) { shown = [...shown, rest[ai]]; rest = rest.filter((_, i) => i !== ai); }
  }
  const more = rest.length
    ? `<details class="seg-more"><summary class="seg-item">更多 ${rest.length}</summary><div class="seg-more-list">${rest.map(btn).join('')}</div></details>`
    : '';
  return `<div class="seg${cls ? ' ' + cls : ''}"${id ? ` id="${esc(id)}"` : ''} role="tablist"${label ? ` aria-label="${esc(label)}"` : ''}>${shown.map(btn).join('')}${more}</div>`;
}
/* ── 版面整理(2026-11-12,使用者:「目標更直觀介面」)──────────
   量過全站 15 種頁面:手機上國家隊頁 21,278px、球隊總覽 18,495px(一屏 800px)而只有球隊總覽有跳轉鈕;
   聯賽首頁、球員頁的手機第一屏整個是「頁首介紹 + 時效標記」;模型頁的灰字說明 6,181 字常駐展開。
   各頁的標記本來就一致(.page-head、.stamp-row、.section > h2、.note),所以收成一支,畫完之後整理 DOM:
     ① 頁首介紹收成一行、時效標記只留種類(點「時效明細」看全部);
     ② (同一天拿掉:使用者不要第三層,吸附的區段鈕列也算一層)
     ③ 長說明(.note、p.small)收成兩行,點「展開」看全文。
   **.note.warn 與 .note.bad 不收** —— 那是「真的該處理了」的狀態(資料過期、核對沒過),鐵則四要它直接在畫面上;
   收起來的也一個字都沒刪,只是預設不展開。展開過的在這次瀏覽裡記著(頁面每 20 秒重畫一次的那幾頁才不會一直彈回去)。
   由 #app 的 MutationObserver 觸發:整理自己造成的變動會再觸發一次,所以每一步都要冪等(data-tidy 標記、區段鈕比對簽名)。 */
const TIDY_OPEN = new Set();
const tidyKey = el => `${typeof location !== 'undefined' ? location.pathname + location.search + location.hash : ''}|${el.textContent.trim().slice(0, 48)}`;
function tidyClamp(el, lines) {
  if (el.dataset.tidy || !el.textContent.trim()) return;   // 空的是晚一拍才填的(盃賽頁首的介紹),填了會再觸發一次
  el.dataset.tidy = '1';
  if (el.closest('.clamp, details, .drawer, [data-no-tidy]')) return;
  el.style.setProperty('--clamp-lines', lines);
  el.classList.add('clamp');
  // 看得到的量實際高度;看不到的(收起來的分頁裡)量不到,退回看字數
  const over = el.offsetParent ? el.scrollHeight > el.clientHeight + 6 : el.textContent.trim().length > 60 * lines;
  if (!over) { el.classList.remove('clamp'); return; }
  const open = TIDY_OPEN.has(tidyKey(el));
  el.classList.toggle('open', open);
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'clamp-more'; b.dataset.tidyMore = '1';
  b.setAttribute('aria-expanded', String(open));
  b.textContent = open ? '收起' : '展開說明';
  el.insertAdjacentElement('afterend', b);
}
export function tidyPage(root = typeof document !== 'undefined' ? document.getElementById('app') : null) {
  if (!root) return;
  for (const head of root.querySelectorAll('.page-head')) {
    const p = head.querySelector('p');   // 不限直接子元素:盃賽頁的介紹包在一層會換內容的 div 裡
    if (p) tidyClamp(p, 1);
  }
  // 時效標記不一定在 .page-head 裡(國家隊分頁的在盃賽頁首之後),所以整個 #app 找
  for (const row of root.querySelectorAll('.stamp-row:not([data-tidy])')) {
    row.dataset.tidy = '1';
    if (row.querySelectorAll('.stamp').length < 2) continue;
    row.classList.add('compact');
    // 收起來只剩種類,同一種只留一顆(「每日更新 每日更新」講的是同一句話);點「時效明細」照樣全列
    const kinds = new Set();
    for (const st of row.querySelectorAll('.stamp')) {
      const k = st.querySelector('.pill')?.textContent.trim();
      if (kinds.has(k)) st.classList.add('dup'); else kinds.add(k);
    }
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'clamp-more'; b.dataset.tidyStamps = '1'; b.setAttribute('aria-expanded', 'false');
    b.textContent = '時效明細';
    row.appendChild(b);
  }
  // 分頁列比畫面寬時,選中的那一格要看得到(手機上盃賽的「國家隊」原本被切掉一半)。同一格只捲一次,不跟讀者的手搶
  for (const seg of root.querySelectorAll('.seg')) {
    const on = seg.querySelector(':scope > .on');
    if (!on || seg.scrollWidth <= seg.clientWidth + 2 || seg.dataset.shown === on.textContent) continue;
    seg.dataset.shown = on.textContent;
    seg.scrollLeft += on.getBoundingClientRect().right - seg.getBoundingClientRect().right + 24;
  }
  for (const el of root.querySelectorAll('.note:not(.warn):not(.bad):not([data-tidy]), p.small:not([data-tidy])')) tidyClamp(el, 2);
  /* 頁首標了 data-fold-detail 的頁(模型驗證:14 張表、手機 13,898px):每一區先給結論與圖,明細點了才展開 ——
     八列以上的表只露前六列(用 class 收,排序重畫 tbody 也不會跑掉),卡片裡的長段落收成三行。
     **只給標了的頁**:球隊總表、積分榜、球員表那種「表就是內容」的頁不可以收。 */
  if (root.querySelector('[data-fold-detail]')) {
    for (const el of root.querySelectorAll('.card > p:not([data-tidy]), .card > div.small:not([data-tidy])')) tidyClamp(el, 3);
    root.querySelectorAll('table').forEach((tb, i) => {
      const n = tb.tBodies[0]?.rows.length ?? 0;
      if (tb.dataset.tidy || !n) return;   // 還沒填的表(C.table 晚一拍才畫)下一輪再看
      tb.dataset.tidy = '1';
      if (n < 8) return;
      const key = `${location.pathname}${location.search}|table|${i}`;
      tb.dataset.tidyKey = key;
      tb.classList.add('tfold');
      tb.classList.toggle('open', TIDY_OPEN.has(key));
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'clamp-more'; b.dataset.tidyRows = '1';
      b.textContent = tb.classList.contains('open') ? '只看前 6 列' : `顯示全部 ${n} 列`;
      (tb.closest('.table-wrap, .tbl-wrap') ?? tb).insertAdjacentElement('afterend', b);
      b._table = tb;
    });
  }
  /* 不長「區段鈕列」(2026-11-12 使用者:不要第三層子分頁)。同一天稍早這裡會在頁首下面插一排吸附的區段鈕,
     手機上就是導覽、聯賽分頁之外再疊一排,擠掉正文 —— 已拿掉,頁面的層級只到聯賽分頁為止。 */
}
/* 測試會塞一個只有幾個方法的假 document 進來載這支模組,所以看的是「真的有 DOM」而不是「有 document 這個名字」 */
if (typeof document !== 'undefined' && typeof document.getElementById === 'function' && typeof MutationObserver !== 'undefined' && !globalThis.__tidy) {
  globalThis.__tidy = true;
  let pending = false;
  const kick = () => { if (!pending) { pending = true; requestAnimationFrame(() => { pending = false; tidyPage(); }); } };
  const start = () => {
    const app = document.getElementById('app');
    if (!app) return;
    new MutationObserver(kick).observe(app, { childList: true, subtree: true });
    kick();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  document.addEventListener('click', e => {
    const more = e.target.closest?.('[data-tidy-more]');
    if (more) {
      const el = more.previousElementSibling, open = !el.classList.contains('open');
      el.classList.toggle('open', open);
      more.setAttribute('aria-expanded', String(open));
      more.textContent = open ? '收起' : '展開說明';
      TIDY_OPEN[open ? 'add' : 'delete'](tidyKey(el));
      return;
    }
    const rows = e.target.closest?.('[data-tidy-rows]');
    if (rows?._table) {
      const tb = rows._table, open = !tb.classList.contains('open');
      tb.classList.toggle('open', open);
      rows.textContent = open ? '只看前 6 列' : `顯示全部 ${tb.tBodies[0]?.rows.length ?? 0} 列`;
      TIDY_OPEN[open ? 'add' : 'delete'](tb.dataset.tidyKey);
      return;
    }
    const st = e.target.closest?.('[data-tidy-stamps]');
    if (st) {
      const compact = st.parentElement.classList.toggle('compact');
      st.setAttribute('aria-expanded', String(!compact));
      st.textContent = compact ? '時效明細' : '收起';
      return;
    }
  });
}

if (typeof document !== 'undefined' && !globalThis.__segClick) {
  globalThis.__segClick = true;
  document.addEventListener('click', e => {
    const b = e.target.closest?.('.seg .seg-item[role="tab"]');
    const seg = b?.closest('.seg');
    if (seg) for (const x of seg.querySelectorAll('.seg-item[role="tab"]')) {
      const on = x === b;
      x.classList.toggle('on', on);
      x.setAttribute('aria-selected', String(on));
    }
    /* 選到「更多」裡的那一格時,「更多」的標題換成它的名字並亮起來 —— 不然收起來之後外面看不出選了什麼 */
    const more = seg?.querySelector('.seg-more');
    if (more) {
      const sm = more.querySelector('summary'), inMore = more.contains(b);
      sm.classList.toggle('on', inMore);
      sm.textContent = inMore ? `${b.textContent.trim()} ▾` : `更多 ${more.querySelectorAll('.seg-item[role="tab"]').length}`;
    }
    // 「更多」:選了就收起來;點外面也收
    for (const d of document.querySelectorAll('.seg-more[open]')) if (!d.contains(e.target) || b) d.removeAttribute('open');
  });
}

/* ── 導覽列 ─────────────────────────── */
// open 是「這個聯賽的導覽列開放哪幾頁」。西甲已補到外電動態與實時頁模板，
// 其餘資料仍空的頁面先不掛上去 —— 但網址仍然進得來,
// 進來時由 LeagueGap 給一句實話,不是一個空白頁。
export const LEAGUES = {
  pl: { zh: '英超', brand: '英超戰情室', en: 'PL WAR ROOM', open: null },
  es1: { zh: '西甲', brand: '西甲戰情室', en: 'LA LIGA WAR ROOM', open: ['overview', 'index', 'teams', 'players', 'tactics', 'news', 'live', 'model', 'cups', 'intl', 'explore', 'predict'] },
  /* 英冠掛「球隊與比賽」那一層,加上 2026-09-15 起的**球員層**。
     沒有的是「整季的球員資料源」(Understat 只做五大聯賽、FPL 只有英超,兩者都實測過)——
     但逐場資料每一場都帶雙方的逐人統計,加起來就是整季,所以球員頁開了;
     它做不到的(球員 xG 模型、身價、年齡、傷停)由頁面自己講。實時仍然沒有,不掛上導覽列。
     戰術 2026-10-02 起有了:FotMob 逐場統計照 Understat 的形狀加總(陣型單位是先發場次,頁面照單位印)。
     **外電是 2026-08-28 補上的** —— BBC 與 Guardian 的英冠 feed 實測可用;
     Sky 那一個看名字像英冠、實際回的是英超內容,所以不用(理由記在 feeds-championship.json)。
     網址仍然進得來,由 LeagueGap 講一句實話,不是給一個空白頁。
     歐冠與足球知識也不掛:英冠球隊不打歐冠,而足球知識的對照數字要靠球員名單。 */
  en2: {
    zh: '英冠', brand: '英冠戰情室', en: 'CHAMPIONSHIP WAR ROOM',
    /* 總覽是**跨聯賽**的入口(它自己就在列各聯賽做到哪一層),所以每個聯賽都掛。
       導覽列的 open 過濾對 SITE_PAGES 也生效 —— 不列的話,從英冠點進總覽之後
       導覽列上就找不到「總覽」了,而那一頁明明正開著。 */
    /* 盃賽也開:英冠球隊本來就打足總盃與聯賽盃,層級標籤還是靠英冠名冊做的。
       球員搜尋(allplayers)也開 —— 它查的是**其他聯賽**的球員,跟英冠自己
       沒有球員源不衝突;頁面上會照實列出英冠缺席的原因。 */
    /* players 2026-09-15 開:球員層由逐場統計累加而來(見 build-championship.mjs 檔頭)。
       它**不是** Understat / FPL 那一層(沒有球員 xG 模型、身價、年齡、傷停),頁面自己把界線寫在最上面。 */
    open: ['overview', 'index', 'teams', 'tactics', 'players', 'model', 'news', 'cups', 'intl', 'explore', 'predict'],
    /* 缺口頁的預設說法是「資料還在補」—— 那對英冠是**錯的**,
       它不是還在補,是沒有來源(Understat 不做英冠、FPL 只有英超,兩者都實測過)。
       說成「還在補」等於暗示以後會有,而我們知道不會。 */
    gapNote: '英冠沒有「整季」的球員級免費資料源 —— Understat 不涵蓋這個聯賽、FPL 只有英超,兩者都實測過。'
      + '球員頁畫得出來,因為那一層是拿逐場統計累加的。球員 xG 模型與傷停沒有來源,不是還在補,是做不出來;'
      /* 即時比分**不是**沒有來源:FotMob 賽程端點給得出來(西甲就是走它)。2026-10-13 使用者決定英冠不接
         (比賽時段輪詢的請求量),所以這一句講的是決定,不是「做不出來」—— 兩句對讀者的意義不同。 */
      + '即時比分則是刻意不接(比賽時段要一直輪詢資料源),比分等每天兩次的更新。',
  },
  /* 德甲(2026-09-15 加的第四個聯賽)。先做「球隊與比賽」那一層,同日接上球員層 ——
     賽程、賽果、積分榜、近況、交手、單場機率、賽季模擬、走查回測(RPS 0.1966 對基準線 0.2337)。
     **它缺的東西跟英冠缺的不是同一種**:英冠是「Understat 不涵蓋這個聯賽」(永遠不會有),
     德甲是五大聯賽之一、Understat 有它,只是還沒接 —— 所以缺口頁要說「還沒接」,不是「做不到」。
     盃賽頁不掛:那一頁的兩個英格蘭盃賽跟德甲無關,而歐冠分頁的球隊身分走 football-data,
     德甲球隊在那裡本來就看得到 —— 為了一個分頁把兩個不相干的分頁也掛上去是雜訊。
     球員搜尋(allplayers)掛:它查的是**其他聯賽**的球員,跟德甲自己還沒有球員層不衝突。 */
  de1: {
    zh: '德甲', brand: '德甲戰情室', en: 'BUNDESLIGA WAR ROOM',
    /* players 2026-09-15 開:球員層走 Understat(整季彙總,一季一個請求)。
       它**不是**英超那一層 —— 沒有背號、頭貼、出生日期、身價與傷停,
       也沒有西甲那層 SportMonks 補充,所以年齡是 null。頁面自己把界線寫出來。
       實時仍然沒有,不掛上去。戰術 2026-10-02 起有了(Understat 上季的球隊情境統計,逐場比分核對過)。 */
    open: ['overview', 'intl', 'cups', 'index', 'teams', 'tactics', 'players', 'news', 'model', 'explore', 'predict'],
    /* 盃賽頁只看歐冠(2026-10-02,使用者同意的提案):那一頁原本是歐冠 + 兩個英格蘭盃賽,9/15 因為英格蘭盃賽跟這個聯賽無關
       而整頁不掛 —— 但這個聯賽的球隊本來就在歐冠裡。掛上去、只留歐冠分頁(page-cups.js 讀這個標記)。 */
    cupsOnly: 'ucl',
    gapNote: '德甲目前做到球隊、比賽與球員那一層,還沒有的是陣容、傷停與即時比分 —— '
      + '球員層走 Understat(它涵蓋五大聯賽),所以剩下這幾頁是還沒做,不是做不出來。',
  },
  /* 義甲與法甲(2026-09-15 加的第五、六個聯賽)。三層的來源都在 runner 上實測過
     (probe-new-leagues.mjs):openfootball + football-data.co.uk I1/F1、
     Understat `Serie_A` / `Ligue_1`、FotMob 聯賽 id 55 / 53。
     **它們缺的跟英冠缺的不是同一種** —— 跟德甲一樣是「還沒抓」,不是「沒有來源」。
     open 清單照德甲那一份:實時沒有,不掛上去;戰術 2026-10-02 起有了;盃賽 2026-10-02 起掛上、只看歐冠(cupsOnly)。 */
  it1: {
    zh: '義甲', brand: '義甲戰情室', en: 'SERIE A WAR ROOM',
    open: ['overview', 'intl', 'cups', 'index', 'teams', 'tactics', 'players', 'news', 'model', 'explore', 'predict'],
    /* 盃賽頁只看歐冠(2026-10-02,使用者同意的提案):那一頁原本是歐冠 + 兩個英格蘭盃賽,9/15 因為英格蘭盃賽跟這個聯賽無關
       而整頁不掛 —— 但這個聯賽的球隊本來就在歐冠裡。掛上去、只留歐冠分頁(page-cups.js 讀這個標記)。 */
    cupsOnly: 'ucl',
    /* 義甲法甲的缺口說法原本停在「只做到球隊那一層、球員層還沒抓」—— 球員頁與賽後報告接上之後沒有回來改,
       於是站在義甲的戰術 / 實時 / 動態頁,讀者被告知「球員層還沒抓」,而導覽列上就掛著球員頁
       (「有哪一句還在講我們沒有它」第七次;2026-09-24 全站掃描抓到)。說法跟德甲那一份對齊。 */
    gapNote: '義甲目前做到球隊、比賽與球員那一層,還沒有的是陣容、傷停與即時比分 —— '
      + '球員層走 Understat(它涵蓋五大聯賽),所以剩下這幾頁是還沒做,不是做不出來。',
  },
  fr1: {
    zh: '法甲', brand: '法甲戰情室', en: 'LIGUE 1 WAR ROOM',
    open: ['overview', 'intl', 'cups', 'index', 'teams', 'tactics', 'players', 'news', 'model', 'explore', 'predict'],
    /* 盃賽頁只看歐冠(2026-10-02,使用者同意的提案):那一頁原本是歐冠 + 兩個英格蘭盃賽,9/15 因為英格蘭盃賽跟這個聯賽無關
       而整頁不掛 —— 但這個聯賽的球隊本來就在歐冠裡。掛上去、只留歐冠分頁(page-cups.js 讀這個標記)。 */
    cupsOnly: 'ucl',
    gapNote: '法甲目前做到球隊、比賽與球員那一層,還沒有的是陣容、傷停與即時比分 —— '
      + '球員層走 Understat(它涵蓋五大聯賽),所以剩下這幾頁是還沒做,不是做不出來。',
  },
};

/* 導覽列分兩組:

     跨聯賽    足球知識 —— 陣型、背號、位置分工。跟看的是英超還是西甲無關,
               所以排在最左邊、跟下面那一組用一條分隔線隔開。
     這個聯賽  首頁、實時戰況、球隊…… 換聯賽的時候換的是這一組的內容。

   標籤可以是字串,也可以是「拿聯賽算出來」的函式 ——
   首頁要顯示「英超首頁 / 西甲首頁」,那是唯一會隨聯賽變的一個。 */
const SITE_PAGES = [
  /* 總覽排最左邊 —— 它是「本站有哪些聯賽、各做到哪一層」的入口,
     不屬於任何一個聯賽。**只放在這一組**:同一頁兩邊都放的話,
     導覽列會出現兩個一樣的分頁(左邊一個右邊一個),而且不會有任何地方報錯。 */
  ['overview', '總覽'],

  /* 盃賽(歐冠 + 足總盃 + 聯賽盃)收成一頁、三個頁內分頁 —— 2026-08-29 併的。
     它是跨聯賽的:歐冠兩邊看到同一份,英格蘭盃賽的層級標籤也涵蓋英冠球隊。
     ucl.html 保留為轉址,舊連結不斷。 */
  /* 德義法(LEAGUES[lg].cupsOnly)以前這一格叫「歐冠」—— 那時點進去只有歐冠。2026-11-07 國家隊併進來之後,
     每個聯賽的這一頁都至少有歐冠 + 國家隊兩個分頁,標籤一律「盃賽」(cupsOnly 仍然代表「不列英格蘭盃賽」)。 */
  ['cups', '盃賽'],
  /* 國家隊(2026-09-24):賽程、賽果、本站的國家隊 Elo 與勝率。資料是英超目錄那一份(data/intl.json)。
     2026-11-07 併進盃賽頁的一個分頁(cups.html?cup=intl),intl.html 只剩轉址 —— 這一筆留著是頁名登錄(轉址那一瞬間的標題)。 */
  ['intl', '國家隊'],
  /* 探索(2026-09-03):足球知識、對戰模擬、球員搜尋收成一頁的三個頁內分頁。
     這三個都是跨聯賽的,原本各佔導覽列一格 —— 加上總覽、盃賽、我的預測,
     跨聯賽那一組就有六格,手機上那一列本來就要橫向捲,六格等於永遠只看得到一半。
     舊的 knowledge/duel/allplayers 三個網址保留為轉址。 */
  ['explore', '探索'],
  /* 我的預測(2026-09-02):一輪一輪自己猜,賽季結束跟模型與市場比。
     跨聯賽(頁內自己選),而且**只讀不寫** —— 預測存在使用者自己的瀏覽器,
     不進本站資料、不回饋模型。只放這一組,PAGES 再放一次會出現兩個分頁。 */
  /* 2026-09-14 起這一頁有兩個分頁(我的球隊、我的預測),所以標籤改成「我的」——
     **不是多加一格**:跨聯賽這一組已經四格,手機那一列本來就要橫向捲。
     兩個分頁的共通點是「存在你自己瀏覽器裡、build 不讀、不回饋進模型」。 */
  ['predict', '我的'],

];

/* 導覽改成五區(2026-09-30,方案 B;使用者:「分頁按鈕過多、很分散」)。

   原本的分法是「跨聯賽 / 這個聯賽 / 分析組」—— 那是**資料來源**的分法,讀者看不見:桌機上兩組被推到左右兩端、
   聯賽切換只影響右半邊卻獨佔一行,手機上兩組擠進同一條橫捲列而右邊被切掉,「分析」那五頁內容前面是 255px 的導覽。
   現在照**讀者要做的事**分五區,每個聯賽同一組:比賽、球隊、球員、賽事、更多。頂列五格,子列是目前那一區的頁
   (只有一頁的區不畫子列);聯賽切換收成品牌旁邊的一個下拉(2026-11-07 起併進賽事子列的「聯賽」格);手機上五區搬到固定在底部的一列。

   - 網址一個都沒改:區只是把既有的頁分組。探索的三個分頁(知識 / 模擬 / 球員搜尋)各自掛進該去的區,
     連結帶 ?view=,explore.html 本身照舊是它們的宿主。
   - 某聯賽沒開的頁照舊不列(LEAGUES.open 過濾);一區一頁都沒開就整區不出現。
   - `also`:不在導覽上、但屬於這一區的頁(單場分析、歐冠單場都屬於「賽事」)—— 站在那裡時那一區要亮。
   - PAGES / SITE_PAGES 還在,它們是**頁名登錄**(標籤、缺口頁、closedPage 用),不再決定導覽列長什麼樣。 */
/* 「比賽」區拿掉、併進「賽事」(2026-11-07,使用者:「把比賽拿掉移至 賽事 聯賽 實時戰況」):那一區只有聯賽首頁與實時戰況兩頁,
   而總覽(賽事區第一格)本來就是看比賽的地方 —— 即將到來、最近賽果都在那裡。頂列從五格變四格。
   聯賽首頁在這一區標「聯賽」(它在別處的頁名仍是「英超首頁」);順序:總覽 → 聯賽 → 盃賽 → 國家隊
   (實時戰況同一天稍後也併進聯賽頁,見 live-board.js)。
   單場分析與賽程表(also)跟著搬過來,站在那裡時亮「賽事」。 */
/* 「球隊」「球員」兩區也拿掉、併進聯賽頁(2026-11-07,使用者:「球隊球員也進到聯賽頁裡」,選了「聯賽頁加分頁」):
   那幾頁都是「某一個聯賽的」東西,讀者先挑聯賽、再看這個聯賽的比賽 / 球隊 / 戰術 / 球員 —— 跟導覽的順序一致。
   頂列剩「賽事、更多」;站在聯賽的任何一頁(LEAGUE_TABS)時,「聯賽」那一格亮,下面多一排聯賽分頁。
   網址一個都沒改(teams.html、players.html… 照舊),舊書籤不斷。 */
/* `flat`(2026-11-07,使用者:「把賽事裡三項 移出來至賽事位置」):這一區沒有自己的按鈕與子列,三格直接排在頂列
   (桌機)/ 底部列(手機)原本「賽事」那個位置 —— 頂列從「賽事 更多」變成「總覽 聯賽 盃賽 更多」。
   區還留著:它仍然是「這一頁屬於哪裡」的單位(navState 的 here、also)。
   flat 的每一格自己帶 icon(底部列要畫)與 also(站在不在導覽上的頁時亮哪一格)。 */
const SECTIONS = [
  { key: 'comp', label: '賽事', icon: 'trophy', flat: true,
    /* 總覽排第一(2026-10-03,使用者要求):它是全站的入口;盃賽在後 */
    /* 實時戰況 2026-11-07 併進「聯賽」那一頁(live.html 只剩轉址),所以不在導覽上;放在 also 讓轉址那一瞬間亮對的區 */
    /* 國家隊 2026-11-07 併進盃賽頁(分頁 ?cup=intl),導覽上不再有它;intl.html 是轉址,放 also 讓那一瞬間亮對的區 */
    items: [{ page: 'overview', icon: 'grid' }, { page: 'index', label: '聯賽', icon: 'shield' },
      { page: 'cups', icon: 'trophy', also: ['ucl', 'ucl-match', 'cup-match', 'intl'] }],
    also: ['live', 'analysis', 'fixtures', 'ucl', 'ucl-match', 'cup-match', 'intl'] },
  /* 「更多」改成「我的」(2026-11-07,使用者選了「建議一 + 建議二」):動態、模型驗證、足球知識讀的都是**目前聯賽**的資料
     (news.json / 各聯賽的回測 / knowledge.json),搬進聯賽分頁(LEAGUE_TABS);剩下的兩頁都是「自己動手、存在自己瀏覽器」的東西 ——
     我的球隊與預測、模擬遊玩 —— 所以這一區叫「我的」。 */
  { key: 'mine', label: '我的', icon: 'person',
    items: [{ page: 'predict', label: '球隊與預測' }, { page: 'explore', view: 'duel', label: '模擬遊玩' }], also: [] },
];
/* 聯賽分頁:站在其中任何一頁時,賽事子列的「聯賽」格亮、下面畫這一排。also 是不在分頁上、但屬於那一格的頁
   (單場分析與賽程表屬於「比賽」、教練屬於「球隊」)。 */
const LEAGUE_TABS = [
  /* news:動態 2026-11-07 併進比賽頁(news.html 只剩轉址),站在轉址那一瞬間亮「比賽」 */
  { page: 'index', label: '比賽', also: ['live', 'analysis', 'fixtures', 'news'] },
  { page: 'teams', also: ['coaches', 'tactics'] },   // 戰術 2026-11-07 併進球隊頁(tactics.html 只剩轉址),站在那一頁時亮「球隊」
  { page: 'players' },   // 含「全部聯賽」(?scope=all,原本的球員搜尋 2026-11-07 併進來)
  /* 動態、模型驗證、足球知識 2026-11-07 從「更多」搬進來:三頁讀的都是目前聯賽的資料,放在聯賽底下讀者才看得出它跟著聯賽變。
     同一天再併(使用者選了「建議二 + 建議三」):動態併進「比賽」頁底的摺疊區(上面 also 的 news);
     模型驗證與足球知識合成一格「說明」—— model.html 是宿主,頁內兩個分頁(?view=knowledge 是知識)。
     knowledge 放 also:舊的 knowledge.html 轉址那一瞬間亮這一格。換聯賽時停在同一分頁、同一個 view(pickTarget)。 */
  /* 2026-11-07 最後一輪(使用者:「說明兩頁移動到上一層」):「說明」那一格裡還有一排頁內分頁(模型驗證 / 足球知識),
     那是全站唯一排到第三層的地方。兩頁各自回到聯賽分頁:同一個 model.html,靠 view 分(沒帶 view = 模型驗證),
     不另開 knowledge.html —— 那一頁不在各聯賽的 open 清單裡,放回來的話五個聯賽要各改一次清單。
     knowledge 放 also:舊的 knowledge.html 轉址那一瞬間亮「知識」。 */
  { page: 'model', view: 'model', label: '模型' },
  { page: 'model', view: 'knowledge', label: '知識', also: ['knowledge'] },
];
// 模型頁不帶 view 時是模型驗證(page-model.js 的預設)—— 導覽列要亮同一個
const MODEL_DEFAULT_VIEW = 'model';
// 探索頁現在只剩模擬遊玩(足球知識 2026-11-07 搬去 model.html?view=knowledge)—— 不帶 view 時就是它,導覽列要亮「我的 → 模擬遊玩」
const EXPLORE_DEFAULT_VIEW = 'duel';
/* 五區的小圖示(只在手機底部列畫)。線條圖、吃 currentColor,不引入圖示庫。 */
const NAV_ICON = {
  grid: '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>',
  shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/>',
  person: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6 8-6s8 2 8 6"/>',
  trophy: '<path d="M8 4h8v5a4 4 0 0 1-8 0zM8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M9 20h6"/>',
  dots: '<circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
};
/* 目前這一頁屬於哪一區、亮哪一格。npm test 直接呼叫它驗「每一頁都找得到自己的區」。 */
export function navState(page = currentPage(), view = qs('view'), lg = league()) {
  const L = LEAGUES[lg] ?? LEAGUES.pl;
  const allow = p => (L.open ? L.open.includes(p) : true);
  const v = page === 'explore' ? (view ?? EXPLORE_DEFAULT_VIEW)
    : page === 'model' ? (view === 'knowledge' ? 'knowledge' : MODEL_DEFAULT_VIEW) : null;
  const sections = SECTIONS
    .map(s => ({ ...s, items: s.items.filter(it => allow(it.page)) }))
    .filter(s => s.items.length);
  const ltabs = LEAGUE_TABS.filter(t => allow(t.page));
  const ltab = ltabs.find(t => (t.page === page && (!t.view || t.view === v)) || t.also?.includes(page)) ?? null;
  // 站在聯賽的任何一頁 = 站在「聯賽」那一格(所以球隊頁、球員頁也亮賽事 → 聯賽)
  const isHere = it => (it.page === page && (!it.view || it.view === v)) || (it.page === 'index' && !!ltab) || !!it.also?.includes(page);
  const here = sections.find(s => s.items.some(isHere)) ?? sections.find(s => s.also.includes(page)) ?? null;
  return { sections, here, isHere, ltabs, ltab };
}

const PAGES = [
  /* 「總覽」與「賽程與預測」合併成一頁。分成兩頁時,讀者看完積分榜想看下一輪
     對誰要再點一次而且整頁重載,而兩頁的頁首、時效標籤與模型說明本來就在講
     同一件事 —— 等於同一段話維護兩份。 */
  ['index', L => `${L.zh}首頁`],
  ['live', '實時戰況'],
  /* 教練不再獨立成頁 —— 教練是球隊的屬性,詳細資料在球隊頁的單隊區塊,
     跨教練的場均勝點排行在球隊總覽頁下方。 */
  ['teams', '球隊'],
  ['tactics', '戰術'],
  ['players', '球員'],
  ['news', '動態'],
  ['model', '模型驗證'],   // ?view=knowledge 是足球知識(同一頁,2026-11-07 起各自是聯賽分頁的一格)
  /* 盃賽移去 SITE_PAGES(跨聯賽那一組)了 —— 兩邊都放的話導覽列會出現兩個。
     原本「西甲不顯示英格蘭盃賽」的決定由新的形式取代:單一「盃賽」入口,
     預設分頁是歐冠(西甲讀者要的),英格蘭那兩個是清楚標示的頁內分頁。 */
  /* 歐冠不放在這裡 —— 它在上面的 SITE_PAGES(跨聯賽那一組)。
     **兩份清單都放的話,導覽列會出現兩個「歐冠」**,一個在左邊一個在右邊。
     足球知識同理,所以這裡也只有註解沒有項目。 */
  /* 足球知識:陣型、背號、位置分工。這一頁的內容大半是**足球共識**不是本站的統計,
     所以它自己會把兩層分開標示。兩個聯賽都能開 —— 共識是共用的,
     對照用的數字各聯賽算自己的。 */
];
/* 分頁標籤。**有些標籤是函式**(首頁要顯示「英超首頁 / 西甲首頁 / 英冠首頁」),
   原本這裡直接回傳,於是缺口頁的「現在看得到的」那一排把函式的原始碼印了出來:
   `L => \`${L.zh}首頁\``。導覽列自己有解開,這一支沒有 —— 同一件事兩個地方各做一次
   的典型後果。現在解開收在這裡,兩邊都用它。 */
export const pageLabel = (p, lg = league()) => {
  const l = (PAGES.find(([n]) => n === p) ?? SITE_PAGES.find(([n]) => n === p))?.[1] ?? p;
  return typeof l === 'function' ? l(LEAGUES[lg] ?? LEAGUES.pl) : l;
};

export function nav() {
  /* 資料缺口的畫面也要有導覽列,而它是在 catch 裡補畫的 ——
     沒有這道防護的話,錯誤發生在 nav() 之後就會疊出第二條列。

     這裡**看 DOM 而不是用布林旗標**。原本是 `if (navDone) return;`,
     而單檔版的 hash 路由每次換頁都會 `.topbar?.remove()` ——
     旗標在第一頁就被設成 true,之後永遠 return,
     結果**單檔版第一頁之後整條導覽列都不見了**(實測 bars: 1 → 0)。
     旗標記的是「這次載入畫過了」,DOM 記的才是「現在畫面上有沒有」。 */
  if (document.querySelector('.topbar')) return;
  const here = currentPage();
  const lg = league();
  const L = LEAGUES[lg] ?? LEAGUES.pl;
  const { sections, here: hereSection, isHere, ltabs, ltab } = navState(here, qs('view'), lg);
  document.title = document.title.replace(/(?:英超|西甲)戰情室/, L.brand);
  const itemLink = it => link(it.page, it.view && !(it.page === 'model' && it.view === MODEL_DEFAULT_VIEW) ? { view: it.view } : {});
  const itemLabel = it => it.label ?? pageLabel(it.page, lg);
  const secLink = s => itemLink(s.items[0]);
  const icon = k => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${NAV_ICON[k] ?? ''}</svg>`;

  /* 聯賽切換就是「聯賽」那一格(2026-11-07,使用者:「聯賽選擇按鈕 整合進聯賽」,選了「只在聯賽格切換」):
     那一格寫目前聯賽(「英超 ▾」),點開是六個聯賽。同一天稍後「賽事」那一區攤平到頂列(flat),
     所以這顆按鈕長在頂列(桌機)與底部列(手機)—— 兩個位置都是「聯賽」那一格,清單只有一份。
     站在聯賽的某一分頁時,換聯賽停在同一分頁(球隊頁 → 那個聯賽的球隊頁;code / id 不帶,兩聯賽的隊碼與場次 id 不共用);
     目標聯賽沒開那一頁、或站在聯賽以外的頁(總覽、盃賽),一律到那個聯賽的聯賽頁。 */
  const isLeagueItem = it => it.page === 'index';
  const pickTarget = k => {
    const t = ltab && ltab.page !== 'index' && (!LEAGUES[k].open || LEAGUES[k].open.includes(ltab.page)) ? ltab : null;
    /* 分頁本身沒定 view、而目前就站在那一頁的話,帶著目前的 view 走(切 view 的頁換聯賽後停在同一個 view) */
    let vw = t?.view ?? (t && t.page === here ? qs('view') : null);
    if (t?.page === 'model' && vw === MODEL_DEFAULT_VIEW) vw = null;   // 預設那一個不寫進網址
    return t ? link(t.page, { league: k, ...(vw ? { view: vw } : {}) }) : link('index', { league: k });
  };
  /* 清單掛在 body(position: fixed),不放在任何一條列裡:頂列有 backdrop-filter(會變成 fixed 的定位基準)、
     底部列在螢幕最下面(清單要往上開)、手機的子列是橫捲 + mask(放在裡面會被裁掉)。位置由下面的 JS 依按下的那顆按鈕擺。 */
  const leagueList = `<div class="league-list" id="leagueList" role="menu" hidden>${Object.entries(LEAGUES).filter(([k]) => bundledLeague(k)).map(([k, v]) =>
      `<a role="menuitem" data-lg="${k}" href="${pickTarget(k)}" class="${lg === k ? 'on' : ''}"${lg === k ? ' aria-current="true"' : ''}>${v.zh}</a>`).join('')}${
        BUNDLE && Object.keys(LEAGUES).some(k => !bundledLeague(k))
          ? '<span class="hint" style="display:block;padding:6px 10px">單檔版只含英超;其他聯賽請開網站</span>' : ''}</div>`;
  const pickBtn = (it, inner) => `<button type="button" class="league-pick${isHere(it) ? ' on' : ''}" aria-haspopup="menu" aria-expanded="false" aria-controls="leagueList" aria-label="聯賽:${L.zh}(切換聯賽)"${isHere(it) ? ' aria-current="page"' : ''}>${inner}</button>`;
  const flatItem = it => (isLeagueItem(it)
    ? pickBtn(it, `${esc(L.zh)}<span class="caret" aria-hidden="true"></span>`)
    : `<a href="${itemLink(it)}" class="${isHere(it) ? 'on' : ''}"${isHere(it) ? ' aria-current="page"' : ''}>${esc(itemLabel(it))}</a>`);

  // 頂列:攤平的那一區每一格直接排上來,其餘的區一格(更多)。站在不在導覽上的頁(單場分析)時,它所屬的那一格亮
  const top = sections.map(s => (s.flat ? s.items.map(flatItem).join('')
    : `<a href="${secLink(s)}" class="${s === hereSection ? 'on' : ''}"${s === hereSection ? ' aria-current="true"' : ''}>${s.label}</a>`)).join('');
  // 子列:目前那一區有兩頁以上才畫(只有一頁的區,子列只是把頂列那一格再印一次);攤平的區沒有子列 —— 它的格子已經在頂列上
  const sub = hereSection && !hereSection.flat && hereSection.items.length > 1
    ? `<div class="subbar"><div class="inner"><span class="sub-label">${hereSection.label}</span>
        <nav class="tabs sub" aria-label="${hereSection.label}">${hereSection.items.map(it =>
          `<a href="${itemLink(it)}" class="${isHere(it) ? 'on' : ''}"${isHere(it) ? ' aria-current="page"' : ''}>${esc(itemLabel(it))}</a>`).join('')}</nav>
      </div></div>`
    : '';
  // 聯賽分頁那一排:只在站在聯賽的某一頁時畫,左邊標聯賽名(「這一排是英超的」)
  const lgbar = ltab
    ? `<div class="subbar lgbar"><div class="inner"><span class="sub-label">${esc(L.zh)}</span>
        <nav class="tabs sub" aria-label="${esc(L.zh)}分頁">${ltabs.map(t => {
          const on = t === ltab;
          return `<a href="${itemLink(t)}" class="${on ? 'on' : ''}"${on ? ' aria-current="page"' : ''}>${esc(t.label ?? pageLabel(t.page, lg))}</a>`;
        }).join('')}</nav>
      </div></div>`
    : '';
  document.body.insertAdjacentHTML('afterbegin', `
    <header class="topbar"><div class="inner">
      ${/* 站名連到**總覽**(2026-09-30,使用者要求):品牌是每一頁都在同一個位置的那一個連結,給全站的入口最合適。 */''}
      <a class="brand" href="${link('overview')}" title="回總覽"><span class="dot"></span>${L.brand}<small>${L.en}</small></a>
      <nav class="tabs sections" aria-label="主選單">${top}</nav>
      <button type="button" class="nav-search" data-open-search aria-label="搜尋隊名、球員或比賽(快捷鍵 /)" title="搜尋(/)">${icon('search')}</button>
    </div>${sub}${lgbar}</header>`);
  /* 手機的底部列(桌機 display:none):跟頂列同一組格子 —— 總覽、聯賽(切換鈕)、盃賽、更多。
     單檔版換頁時連同 .topbar 一起拿掉(bundle.mjs),這裡先清舊的(含清單),不會疊兩條。 */
  document.querySelector('.bottombar')?.remove();
  /* 清單的連結在打開那一刻重算:頁內分頁會用 replaceState 改網址(2026-11-07 那時說明頁的「足球知識」是這樣,之後回到聯賽分頁;規則留著給以後的頁內分頁),
     而清單是 nav() 當下畫的 —— 不重算的話,在足球知識換聯賽會回到模型驗證。點擊監聽只註冊一次(globalThis 守著),
     所以它呼叫的是「最近一次 nav() 留下的」這一支,單檔版換頁後也是對的那一頁。 */
  globalThis.__leagueHrefs = () => {
    for (const a of document.querySelectorAll('#leagueList a[data-lg]')) a.setAttribute('href', pickTarget(a.dataset.lg));
  };
  document.getElementById('leagueList')?.remove();
  const bottomItem = it => (isLeagueItem(it)
    ? pickBtn(it, `${icon(it.icon)}<span>${esc(L.zh)}</span>`)
    : `<a href="${itemLink(it)}" class="${isHere(it) ? 'on' : ''}">${icon(it.icon)}<span>${esc(itemLabel(it))}</span></a>`);
  document.body.insertAdjacentHTML('beforeend', `<nav class="bottombar" aria-label="主選單">${sections.map(s => (s.flat ? s.items.map(bottomItem).join('')
    : `<a href="${secLink(s)}" class="${s === hereSection ? 'on' : ''}">${icon(s.icon)}<span>${s.label}</span></a>`)).join('')}</nav>${
      sections.some(s => s.items.some(isLeagueItem)) ? leagueList : ''}`);

  /* 全站搜尋(2026-12-01,N3):頂列的放大鏡,或在沒有打字的地方按 `/`。面板與索引點到才載(動態 import);
     委派掛在 document 一次就好(單檔版每次換頁都重畫導覽列)。面板那支不 import core(見它的檔頭),要用的交進去。 */
  if (!globalThis.__siteSearch) {
    globalThis.__siteSearch = true;
    const openIt = () => import('./search-view.js?v=82a6a0f7').then(m => m.openSearch({ esc, link, loadFrom, LEAGUES, allowLeague: bundledLeague }));
    document.addEventListener('click', e => { if (e.target.closest?.('[data-open-search]')) openIt(); });
    document.addEventListener('keydown', e => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target;
      if (t?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t?.tagName ?? '')) return;   // 在打字的地方 / 就是 /
      e.preventDefault();
      openIt();
    });
  }

  /* 聯賽格的下拉:點按鈕開關、點外面或按 Esc 收起。委派掛在 document 一次就好(單檔版每次換頁都重畫導覽列)。
     清單是 body 底下的 fixed 元素,打開時照按下的那顆按鈕擺:頂列的往下開,底部列的往上開。 */
  if (!globalThis.__leaguePick) {
    globalThis.__leaguePick = true;
    const close = () => {
      const list = document.getElementById('leagueList');
      if (list && !list.hidden) { list.hidden = true; document.querySelectorAll('.league-pick').forEach(x => x.setAttribute('aria-expanded', 'false')); }
    };
    document.addEventListener('click', e => {
      const btn = e.target.closest?.('.league-pick');
      const list = document.getElementById('leagueList');
      if (btn && list) {
        if (!list.hidden) return close();
        globalThis.__leagueHrefs?.();
        const b = btn.getBoundingClientRect();
        list.hidden = false;
        if (btn.closest('.bottombar')) { list.style.top = 'auto'; list.style.bottom = `${innerHeight - b.top + 6}px`; }
        else { list.style.bottom = 'auto'; list.style.top = `${b.bottom + 6}px`; }
        list.style.left = `${Math.max(8, Math.min(b.left, innerWidth - list.offsetWidth - 8))}px`;
        btn.setAttribute('aria-expanded', 'true');
        return;
      }
      if (list && !list.contains(e.target)) close();
    });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
    addEventListener('scroll', close, { passive: true });
  }

  /* 手機上子列是一條橫向捲動列,作用中的那一格可能在可視範圍外 —— 把它捲進視野。
     `block: 'nearest'` 是必要的:預設會連垂直方向一起捲,整頁會跳。 */
  document.querySelectorAll('.subbar nav.tabs.sub').forEach(n => {
    n.querySelector('a.on, .league-pick.on')?.scrollIntoView({ inline: 'center', block: 'nearest' });
    /* 右緣淡出是在說「右邊還有」—— 整排都放得下時(聯賽分頁四格)它只會把最後一格淡掉,看起來像壞掉 */
    n.classList.toggle('fits', n.scrollWidth <= n.clientWidth + 1);
  });

  /* 手機上往下捲就收品牌列(2026-09-27,C1)。量過:375px 寬的導覽列 131px 而且 sticky,佔 812px 螢幕的 16%,
     捲到哪裡都跟著;品牌那一行(站名 + 切換聯賽)在讀內容時用不到。往下捲超過 120px 就加 `compact`
     (CSS 把品牌列收起,分頁列留著),往上捲一點或回到頂端就放回來。(切換聯賽 2026-11-07 起在子列的「聯賽」格,收合時仍看得到。)
     桌機不收(高度本來就只有 61px)。監聽只掛一次:單檔版每次換頁都重畫導覽列,handler 每次都重新找 .topbar。
     順便把導覽列的實際高度寫進 --topbar-h:分析頁那條 sticky 的分頁列以前寫死 top: 61px(桌機的高度),
     手機上一直是錯的,現在收合時高度還會變。 */
  if (!globalThis.__topbarScroll) {
    globalThis.__topbarScroll = true;
    let lastY = window.scrollY;
    /* 收合 / 展開會讓導覽列的高度變 50px 上下,而它是 sticky、佔版面 —— 瀏覽器的捲動錨定(Chrome、Firefox)
       會補一次 scrollY 讓內容不跳,那一次 scroll 事件看起來就像「往上 / 往下捲了 50px」,
       於是又切回去、又補一次……實測 2026-11-07 手機寬度每一頁捲動後 2 秒內切 13~19 次、停不下來,
       頁面上的按鈕一直在動(Playwright 點不到「元素不穩定」才發現的)。自己切換之後的下一個 scroll 事件只重設基準、不判方向。 */
    let settling = false;
    const compactMq = matchMedia('(max-width: 700px)');
    const setH = () => {
      const bar = document.querySelector('.topbar');
      if (bar) document.documentElement.style.setProperty('--topbar-h', `${bar.offsetHeight}px`);
    };
    /* 不走 requestAnimationFrame:背景分頁裡 rAF 是停的,scroll 事件照發 —— 用 rAF 節流的話換回前景時
       導覽列停在錯的狀態。這個 handler 只在狀態真的變時碰 DOM(toggle 回傳有沒有變),量高度也只在那時量。 */
    const onScroll = () => {
      const bar = document.querySelector('.topbar');
      if (!bar) return;
      const y = window.scrollY;
      if (settling) { settling = false; lastY = y; return; }
      let want = bar.classList.contains('compact');
      if (!compactMq.matches) { want = false; lastY = y; }
      else {
        const down = y > lastY + 4, up = y < lastY - 4;
        if (y < 40 || up) want = false;
        else if (down && y > 120) want = true;
        if (down || up) lastY = y;
      }
      if (want !== bar.classList.contains('compact')) { bar.classList.toggle('compact', want); setH(); settling = compactMq.matches; }
    };
    addEventListener('scroll', onScroll, { passive: true });
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(setH);
      const watch = () => { const bar = document.querySelector('.topbar'); if (bar) ro.observe(bar); };
      watch();
      globalThis.__topbarWatch = watch;   // 單檔版換頁後重畫的導覽列要重新觀察
    }
    setH();
  } else globalThis.__topbarWatch?.();
}

/* sources 給跨聯賽的頁(盃賽)用:那一頁的資料不是目前聯賽的 meta.sources 給的,
   印英超的來源等於署錯名。有給就整份換掉,沒給就照聯賽的。
   `use` 放在 title,滑過去看得到這個來源供了什麼(鐵則:每個數字都查得到出處)。 */
export function foot(meta, { sources = null } = {}) {
  const list = sources?.length ? sources : meta.sources;
  return `<footer class="foot wrap">
    資料建置於 ${meta.builtAt.slice(0, 16).replace('T', ' ')} UTC・基準日 ${meta.asOf}・
    來源:${list.map(s => `<a href="${s.url}" target="_blank" rel="noopener"${s.use ? ` title="${esc(s.use)}"` : ''}>${esc(s.name)}</a>`).join('、')}<br>
    模型:${meta.model.type}${meta.model.backtest.available
      ? `(回測 RPS ${meta.model.backtest.rps},優於基準線 ${meta.model.backtest.baselineRps})` : '(尚未回測)'}。
    預測僅供分析參考,不構成任何投注建議。
  </footer>`;
}

/* ── 倒數計時 ───────────────────────── */
// 開賽時間存的是 UTC,這裡一律換算成觀看者所在時區顯示。
export const kickoffLocal = iso => {
  if (!iso) return '—';
  const d = new Date(iso);
  // 不同年份的比賽(例如重播上季)要把年份標出來,不然 8/15 會被誤認為今年
  const opts = { month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false };
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
  return d.toLocaleString('zh-TW', opts);
};
export const tzName = () => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return '本地時間'; }
};

/* seconds: false(2026-11-07,使用者:「倒數不用秒」,總覽那張表):寫成「2 天 21 時 59 分」——
   不寫成「2 天 21:59」,因為少了秒之後 21:59 看起來像一個時刻(晚上九點五十九),而它是剩多久。 */
export function countdownText(iso, now = Date.now(), { seconds = true } = {}) {
  const diff = new Date(iso).getTime() - now;
  if (diff <= 0) return { text: '已開賽・等待資料', past: true };
  const s = Math.floor(diff / 1000);
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60), sec = s % 60;
  const pad = n => String(n).padStart(2, '0');
  const soon = diff < 3600000;
  if (!seconds) {
    const text = d > 0 ? `${d} 天 ${h} 時 ${m} 分` : h > 0 ? `${h} 時 ${m} 分` : m > 0 ? `${m} 分` : '不到 1 分';
    return { text, past: false, soon };
  }
  return { text: d > 0 ? `${d} 天 ${pad(h)}:${pad(m)}:${pad(sec)}` : `${pad(h)}:${pad(m)}:${pad(sec)}`, past: false, soon };
}

export const countdown = (iso, { seconds = true } = {}) =>
  /* 不帶秒的那一種不用等寬字型:「天 時 分」是中文字,等寬字型會把每個字撐成兩格寬 —— 數字用 tabular-nums 對齊就夠了 */
  `<span class="cd ${seconds ? 'mono' : 'cd-min'}" data-kickoff="${iso}"${seconds ? '' : ' data-sec="0"'}>${countdownText(iso, Date.now(), { seconds }).text}</span>`;

let cdTimer = null;
/* ── 換頁時要收乾淨的計時器 ───────────────
   單檔版是 hash 路由:只換 #app 的內容,不會真的重新載入頁面。
   所以上一頁 setInterval 出來的計時器會活下來,30 秒後把你正在看的內容整個蓋掉 ——
   網址還停在原本那頁,但畫面已經變成別頁,看起來就像「自己跳走」。
   頁面要用 pageInterval() 註冊,路由切換前呼叫 clearPageTimers() 收掉。 */
let pageTimers = [];
export function pageInterval(fn, ms) {
  const id = setInterval(fn, ms);
  pageTimers.push(id);
  return id;
}
export function clearPageTimers() {
  for (const id of pageTimers) clearInterval(id);
  pageTimers = [];
  if (cdTimer) { clearInterval(cdTimer); cdTimer = null; }
}

export function startCountdowns() {
  const tick = () => {
    const now = Date.now();
    for (const el of document.querySelectorAll('.cd[data-kickoff]')) {
      const { text, past, soon } = countdownText(el.dataset.kickoff, now, { seconds: el.dataset.sec !== '0' });
      el.textContent = text;
      el.classList.toggle('past', past);
      el.classList.toggle('soon', !!soon);
    }
  };
  if (cdTimer) clearInterval(cdTimer);
  tick();
  cdTimer = setInterval(tick, 1000);
}

/* 「開賽倒數」要顯示哪幾場:**開球順序上第一段連續同輪的場次**,其餘交給摘要行。

   為什麼不是「取前 N 場」:一輪有幾場是聯賽決定的(英超西甲 10 場、英冠 12 場)。
   原本寫死 slice(0, 8),於是**每一輪都固定有兩場沒有倒數**,而且被切掉的是開球最晚的
   那兩場 —— 2026-27 第 2 輪就是 Man Utd vs Ipswich 與 Aston Villa vs Arsenal,
   那四支球隊的球迷在那一頁找不到自己的比賽什麼時候開打。
   量過:固定筆數會把一輪切一半的時間比例是 英超 22% / 西甲 65% / 英冠 69%。
   **加上「第幾輪」的標題也救不了**,只會讓不完整的那一組看起來完整。

   為什麼不是「湊滿一輪的場數再停」(這一版之前的做法):那一輪只剩幾場時,
   它會把下一輪**整輪**拉進來,最多 19~23 張倒數卡,而其中十張是七天以後的事。
   量過:超過一輪份量的時間比例是 22% / 65% / 69%。

   現在的規則沒有任何 magic number:**同一輪連到哪就到哪**。
   卡片數上限自然等於一輪的場數,下限是 1(只剩一場,或是一場改期的補賽)。
   剩下的不是藏起來,是由呼叫端在下面補一行摘要(下一批幾號開始、幾場)。

   改期的補賽會自成一段(它的輪次跟前後都不同),所以會單獨顯示一張卡 ——
   那是對的:2026-05-13 的 Man City vs Crystal Palace 屬於第 31 輪,
   而那一輪其他九場在 3/21 就踢完了。畫面要能講出「這是補賽」,不是硬塞進別輪。

   fixtures 要**先依開球時間排好**。 */
export function countdownFixtures(upcoming) {
  // 先切成「開球順序上連續同輪」的段
  const runs = [];
  for (const f of upcoming) {
    const last = runs.at(-1);
    if (last && last[0].round === f.round) last.push(f);
    else runs.push([f]);
  }
  /* 收到哪一段為止,取決於這一段是**提前**還是**延後**(2026-09-01 修):
     - 延後(補賽):輪次比後面那一段**小** —— 它是從更早的一輪拖過來的孤兒,
       自成一段就對了(2025-26 第 31 輪 MCI vs CRY 晚了 53 天)。
     - 提前:輪次比後面那一段**大** —— 它插到更早的一輪前面,**它不是下一輪**。
       就此打住的話,真正的下一輪整輪都會掉進溢位那一行。實測西甲 2026-27:
       第 6 輪的 RSO vs CEL 移到 9/3 開踢(同輪其餘九場在 9/16),於是 9/5~9/7
       的第 4 輪十場全部沒有倒數卡 —— 讀者找不到明天的皇馬。
     兩種都是「一段連續同輪」,差別只在跟後面那一段比大小,所以不需要任何
     magic number,也不需要知道一輪有幾場。 */
  const out = [];
  for (let i = 0; i < runs.length; i++) {
    out.push(...runs[i]);
    const cur = runs[i][0].round, next = runs[i + 1]?.[0]?.round;
    if (cur == null || next == null || cur <= next) break;
  }
  return out;
}

/* ── 依賽程推導比賽狀態 ─────────────── */
// 就算完全沒有即時資料源,光靠開賽時間也能知道「現在有哪幾場正在踢」。
// 注意:這裡算的是「開賽後經過幾分鐘」(含中場休息),不是比賽時鐘的分鐘數,
// 所以顯示時要講清楚,不能假裝知道現在是第幾分鐘。
export const MATCH_WINDOW_MIN = 115;   // 90 分鐘 + 中場 15 + 傷停,寬估

/* 即時快照夠新才可以拿它蓋掉賽程推算(2026-09-12)。
   靜態站上的 live.json 可能是幾小時前那次部署的,拿它說「現在正在踢」就是假話。
   這條跟 `live-window.mjs` 的「信 feed 的前提是它夠新」是同一個道理,只是在前端。 */
export const FEED_FRESH_MIN = 15;
export const feedFresh = (live, now = Date.now()) => {
  const t = Date.parse(live?.fetchedAt ?? '');
  return Number.isFinite(t) && now - t < FEED_FRESH_MIN * 60000;
};

/* 第三個參數 m 是**這一場的即時快照**(夠新的時候才給,見 feedFresh)。

   2026-09-12 使用者回報:「比賽途中其實就有資料,有比分結果,結束卻歸零、寫沒賽果」。
   原因是這個函式只看賽程時間與 `fixture.played`:
     - `played` 要等社群賽果檔(openfootball / football-data.co.uk),那是**天**為單位
     - FPL 的 `finished` 要等加分算完,實測完場後還會 `started && !finished` 二十幾分鐘
   所以比賽踢完 115 分鐘之後,場次從 inplay 掉進 awaiting(「還沒有賽果」),
   而那一區的卡片只讀 `provisional` 與官方狀態 —— **live.json 裡的比分就在同一頁上,沒有被畫出來**。
   讀者看到的就是比分消失、還被告知「本站還沒拿到比分」。

   快照知道的比兩邊都新,所以它說完場就是完場、它說還在踢就還在踢(不受 115 分鐘限制:
   真有延長到 120 分以上的情況,而快照是實況)。`fromLive` 讓畫面講得出比分的出處(鐵則四)。 */
/* 中止 / 延期 / 取消(2026-10-19):build 從 FotMob 的 `cancelled` 帶來 `status`。它不是「接下來的比賽」,
   也不是「時間上早該結束、還沒拿到賽果」—— 西甲 RAY–ATH 10/10 中止,九天後還排在首頁「接下來的比賽」第一個。 */
export const SUSPENDED_ZH = { abandoned: '比賽中止・待補賽', postponed: '延期・待補賽', cancelled: '取消' };
export const isSuspended = f => !f.played && !!f.status && f.status in SUSPENDED_ZH;
export function scheduleState(fixture, now = Date.now(), m = null) {
  if (isSuspended(fixture)) return { phase: 'suspended', status: fixture.status };
  if (!fixture.kickoff) return { phase: fixture.played ? 'finished' : 'unknown' };
  const t = new Date(fixture.kickoff).getTime();
  const elapsed = Math.floor((now - t) / 60000);
  if (fixture.played) return { phase: 'finished', elapsed };
  if (m?.finished) return { phase: 'finished', elapsed, fromLive: true };
  if (m?.started) return { phase: 'inplay', elapsed, fromLive: true };
  if (elapsed < 0) return { phase: 'upcoming', elapsed };
  if (elapsed < MATCH_WINDOW_MIN) return { phase: 'inplay', elapsed };
  return { phase: 'awaiting', elapsed };   // 時間上早該結束,但還沒拿到賽果
}

// 開賽後經過的時間,轉成人看得懂的描述
export function elapsedText(elapsed) {
  if (elapsed < 0) return '尚未開賽';
  if (elapsed <= 47) return `開賽後約 ${elapsed} 分鐘`;
  if (elapsed <= 62) return '約中場休息';
  if (elapsed <= MATCH_WINDOW_MIN) return `開賽後約 ${elapsed} 分鐘(下半場)`;
  return `開賽後 ${Math.floor(elapsed / 60)} 小時`;
}

/* ── 抽屜 ───────────────────────────── */
let drawerEl, bgEl;
const closeDrawer = () => {
  drawerEl?.classList.remove('open');
  bgEl?.classList.remove('open');
};
// Esc 只綁一次。綁在重建抽屜的分支裡的話,每換一次頁就多一個監聽器,
// 而且舊的那個關的是已經被移除的節點 —— 越積越多又都沒作用。
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeDrawer(); });
/* 頭貼載不出來時的退路(2026-09-09)。

   西甲的頭貼是**遠端網址**(SportMonks CDN),不是內嵌的 base64 —— 圖被下架、CDN 不通、
   讀者的網路擋掉,任何一種都會在畫面上留一個破圖框。**破圖框比沒有圖糟**:
   讀者會以為站壞了,而這一頁其他地方都好好的。

   用 capture 階段監聽:`error` 事件**不會冒泡**,只有 capture 抓得到。
   一條涵蓋全站所有 `.pphoto`(包含球員頁本來就有的那些)。
   有 data-team 的退回隊徽(尺寸不變、行高不跳);沒有的整個拿掉 —— 比賽事件那幾列本來就有隊徽。 */
document.addEventListener('error', e => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement)) return;
  /* 教練頭貼是 Wikimedia 的遠端網址,同一個問題:載不到就留一個破圖框。
     退回「姓名首字的圓框」—— 跟本來就沒有照片時畫的是同一個東西,讀者分不出差別。 */
  if (img.classList?.contains('coach-photo')) {
    const span = document.createElement('span');
    span.className = 'coach-avatar'; span.setAttribute('aria-hidden', 'true');
    span.textContent = (img.alt || '教').slice(0, 1);
    img.replaceWith(span); return;
  }
  if (!img.classList?.contains('pphoto')) return;
  const code = img.dataset.team;
  if (!code) { img.remove(); return; }
  const span = document.createElement('span');
  span.className = `pphoto${img.classList.contains('chip') ? ' chip' : ''} fallback`;
  span.style.cssText = img.style.cssText;
  span.innerHTML = badge(code);
  img.replaceWith(span);
}, true);


export function drawer(title, html) {
  // 換頁後舊節點會被移除,這裡要偵測並重建,否則抽屜開不起來
  if (drawerEl && !document.body.contains(drawerEl)) drawerEl = null;
  if (!drawerEl) {
    document.body.insertAdjacentHTML('beforeend',
      `<div class="drawer-bg" id="dbg"></div><aside class="drawer" id="dw">
        <div class="dh"><strong id="dwt"></strong><button class="x" id="dwx">×</button></div>
        <div class="db" id="dwb"></div></aside>`);
    drawerEl = document.getElementById('dw');
    bgEl = document.getElementById('dbg');
    bgEl.onclick = closeDrawer;
    document.getElementById('dwx').onclick = closeDrawer;
  }
  document.getElementById('dwt').innerHTML = title;
  document.getElementById('dwb').innerHTML = html;
  drawerEl.classList.add('open');
  bgEl.classList.add('open');
  drawerEl.scrollTop = 0;
}

/* 球員連結:點任何帶 data-player-code 的東西 → 直接進球員的完整頁(players.html?code=…)。
   2026-09-04 之前是開半邊抽屜(簡版詳情),使用者要求只留完整頁 —— 兩份內容差不多,兩份就會分岔。
   resolvePlayer 參數留著不用(呼叫端還在傳),頁面自己會找人。 */
export function bindPlayerLinks(root, resolvePlayer = null, options = {}) {   // eslint-disable-line no-unused-vars
  if (!root) return;
  if (root.__playerLinkClick) root.removeEventListener('click', root.__playerLinkClick);
  if (root.__playerLinkKeydown) root.removeEventListener('keydown', root.__playerLinkKeydown);

  const activate = trigger => {
    const code = trigger?.dataset?.playerCode;
    if (!code) return;
    go('players', { code });
  };
  root.__playerLinkClick = event => {
    const trigger = event.target.closest?.('[data-player-code]');
    if (!trigger || !root.contains(trigger)) return;
    event.preventDefault();
    event.stopPropagation();
    activate(trigger);
  };
  root.__playerLinkKeydown = event => {
    const trigger = event.target.closest?.('[data-player-code]');
    if (!trigger || trigger.tagName === 'BUTTON' || !['Enter', ' '].includes(event.key)) return;
    event.preventDefault();
    activate(trigger);
  };
  root.addEventListener('click', root.__playerLinkClick);
  root.addEventListener('keydown', root.__playerLinkKeydown);
}

/* 西甲的頭貼要靠「當季 + 隊碼 + 背號」才接得起來(2026-09-09)。

   **為什麼不能直接用 id**:西甲的賽後報告來自 FotMob,球員用 FotMob id(如 592412);
   站內的球員檔是 Understat code + SportMonks id。兩邊**沒有任何共同的 id**,
   而球員檔裡確實有 727 張頭貼 —— 拿不到不是因為沒有圖,是因為沒有對照表。

   **背號是可以當鍵的,姓名不行。** 同一隊同一季的背號是唯一的(實測當季 427 人裡
   381 組唯一、只有 1 組撞號);而姓名配對這個站已經出過事(Gustavo Nunes 配到 Matheus Nunes)。
   所以:**背號當鍵、姓名當守門**。實測 1,426 筆對得到,其中 **10 筆姓名對不起來** ——
   那 10 筆是季中背號換人(`Diego Rico(OSA #15)` 會拿到 `Raul Moro` 的臉),一律不採用。

   球員檔含兩季,所以要先收斂到當季 —— 不收斂的話撞號會從 1 組變成 265 組。 */
const photoNameTokens = s => String(s ?? '')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .split(/[^a-z]+/).filter(x => x.length > 2);

export function shirtPhotoIndex(players) {
  const list = Array.isArray(players) ? players : [];
  const seasons = [...new Set(list.map(p => p?.season).filter(Boolean))].sort();
  const cur = seasons.at(-1);
  const byShirt = new Map();
  for (const p of list) {
    if (!cur || p?.season !== cur || p?.squadNumber == null || !p?.team || !p?.photo) continue;
    const k = `${p.team}|${p.squadNumber}`;
    byShirt.set(k, byShirt.has(k) ? null : p);   // 撞號的整組作廢,不挑一個
  }
  return byShirt;
}

export function photoByShirt(index, { team, shirt, name } = {}) {
  if (!index || team == null || shirt == null) return null;
  const hit = index.get(`${team}|${shirt}`);
  if (!hit?.photo) return null;
  // 姓名只當守門:對不起來就當作沒查到(季中背號換人)
  const a = photoNameTokens(name), b = photoNameTokens(hit.name);
  return a.some(x => b.includes(x)) ? hit.photo : null;
}

// 賽後報告為了壓小資料檔沒有重複儲存 base64 頭貼；開頁時再依 code 與球員庫合併。
export function reportWithPlayerPhotos(m, players) {
  if (!m?.sides) return m;
  const byCode = players instanceof Map ? players : new Map((players ?? []).flatMap(p => [
    ...(p?.code != null ? [[String(p.code), p]] : []),
    ...(p?.sportmonksId != null ? [[String(p.sportmonksId), p]] : []),
  ]));
  /* 背號索引只在傳進來的是「原始球員清單」時建得起來(需要 season / squadNumber / team)。
     傳 Map 進來的呼叫端拿不到這一條 —— 那是英超,它本來就用 code 對得到。 */
  const byShirt = shirtPhotoIndex(Array.isArray(players) ? players : []);
  const decorate = (p, teamCode = null) => {
    if (!p) return p;
    // 賽後報告保留供應商 providerId；球員主檔則同時有 Understat code
    // 與 SportMonks sportmonksId。兩者都能找到時，統一回傳網站內部 code，
    // 讓頭貼與 data-player-code 點擊都能回到同一個球員詳情。
    const full = p.code != null ? byCode.get(String(p.code))
      : p.providerId != null ? byCode.get(String(p.providerId)) : null;
    // id 對不到時才走背號(西甲);英超走不到這裡,它的 code 本來就對得到
    const photo = p.photo ?? full?.photo
      ?? photoByShirt(byShirt, { team: p.team ?? teamCode, shirt: p.shirt, name: p.name });
    /* **把接到的頭貼註冊起來。** 事件時間軸只有 `playerId`(沒有 shirt、也沒有 code),
       而 playerId 就是這裡的 providerId —— 實測 719 筆有 id 的事件裡 717 筆對得到名單。
       不註冊的話,同一場比賽的評分表有頭貼、事件卻沒有,而且看不出為什麼。 */
    if (photo && p.providerId != null) registerPlayerPhotos([[String(p.providerId), photo]]);
    return { ...p, code: p.code ?? full?.code ?? null, photo: photo ?? null };
  };
  // 防線：即使使用者的 reports.json 仍是修正前的快取，也不准把一隊失球數
  // 複製成每位球員的 ⚽。事件兩隊合計能對回終場比分時，事件是唯一的射手來源；
  // 事件不完整則只接受「球員進球加總 = 最終比分」的舊統計，否則全數隱藏。
  const identities = p => {
    const name = String(p?.name ?? p?.player ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
    const id = p?.providerId ?? p?.playerId;
    return [...new Set([id != null ? `id:${id}` : null, name ? `name:${name}` : null].filter(Boolean))];
  };
  const addEventCount = (map, player) => {
    for (const key of identities(player)) map.set(key, (map.get(key) ?? 0) + 1);
  };
  const eventCountFor = (map, player) => identities(player).map(key => map.get(key) ?? 0).find(Boolean) ?? 0;
  const scores = { [m.home]: Number(m.hs), [m.away]: Number(m.as) };
  const eventCount = { [m.home]: 0, [m.away]: 0 };
  const scorers = new Map(), assisters = new Map();
  for (const event of m.advanced?.events ?? []) {
    if (event?.type !== 'Goal' || !(event.team in eventCount)) continue;
    eventCount[event.team]++;
    addEventCount(scorers, { providerId: event.playerId, name: event.player });
    if (event.assistId != null || event.assist) {
      addEventCount(assisters, { providerId: event.assistId, name: event.assist });
    }
  }
  const verifiedEvents = eventCount[m.home] === scores[m.home] && eventCount[m.away] === scores[m.away];
  const reconcileSide = (code, source) => {
    const used = [...(source.xi ?? []), ...(source.bench ?? [])];
    const legacyTotal = used.reduce((total, player) => total + Number(player.goals ?? 0), 0);
    const legacyIsCoherent = legacyTotal === scores[code];
    const reconcilePlayer = player => {
      const goals = verifiedEvents ? eventCountFor(scorers, player) : (legacyIsCoherent ? Number(player.goals ?? 0) : 0);
      const assists = verifiedEvents ? eventCountFor(assisters, player) : Number(player.assists ?? 0);
      return { ...player, goals, assists };
    };
    const xi = (source.xi ?? []).map(reconcilePlayer);
    const bench = (source.bench ?? []).map(reconcilePlayer);
    const byId = new Map([...xi, ...bench].filter(p => p.providerId != null).map(p => [String(p.providerId), p]));
    return {
      ...source, xi, bench,
      rows: source.rows?.map(row => row.map(p => byId.get(String(p.providerId)) ?? reconcilePlayer(p))) ?? null,
      goals: [...xi, ...bench].reduce((total, player) => total + player.goals, 0),
      assists: [...xi, ...bench].reduce((total, player) => total + player.assists, 0),
      scorers: [...xi, ...bench].filter(p => p.goals).map(p => ({ name: p.name, goals: p.goals })),
      assisters: [...xi, ...bench].filter(p => p.assists).map(p => ({ name: p.name, assists: p.assists })),
    };
  };
  const safeSides = Object.fromEntries(Object.entries(m.sides).map(([code, source]) => [code, reconcileSide(code, source)]));
  /* **不要寫 `.map(decorate)`** —— map 會把 index 當成第二個參數傳進去,
     而第二個參數是隊碼。隊碼是背號索引的一半,拿到 0/1/2 就永遠查不到。 */
  const side = (s, code = null) => ({
    ...s,
    xi: (s.xi ?? []).map(p => decorate(p, code)),
    bench: (s.bench ?? []).map(p => decorate(p, code)),
    rows: s.rows?.map(row => row.map(p => decorate(p, code))) ?? null,
  });
  // 賽後陣容卡的 `sides` 是已對過終場比分／事件的發布層；細項表原始
  // `advanced.players` 可能來自較舊的供應商快取。用發布層覆寫位置、進球、
  // 助攻，避免同一位球員在球場圖正確、評分表卻又顯示成門將或 3 球。
  const publishedPlayer = new Map(Object.values(safeSides).flatMap(side => [
    ...(side.xi ?? []), ...(side.bench ?? []),
  ]).filter(p => p?.providerId != null).map(p => [String(p.providerId), p]));
  const advanced = m.advanced ? {
    ...m.advanced,
    players: Object.fromEntries(Object.entries(m.advanced.players ?? {}).map(([teamCode, list]) => [
      teamCode, list.map(p => {
        const published = publishedPlayer.get(String(p.providerId));
        return {
          ...decorate(p, teamCode), team: teamCode,
          ...(published ? {
            pos: published.pos,
            goals: { ...(p.goals ?? {}), total: published.goals, assists: published.assists },
          } : {}),
        };
      }),
    ])),
  } : null;
  return {
    ...m,
    sides: Object.fromEntries(Object.entries(safeSides).map(([code, s]) => [code, side(s, code)])),
    ...(advanced ? { advanced } : {}),
  };
}

/* ── 賽後 / 場中報告(實時戰況頁與賽程頁共用)──── */
/* 賽後報告的七張卡。`order` 可以挑要哪幾張、以及順序 ——
   西甲那一頁要把「完整比賽事件」提到最前面、外電與本站分析插在中間,
   再接戰術、陣容、數據(使用者指定的順序)。
   **不要為此複製一份出去**:複製之後改了一邊另一邊會悄悄過期(CLAUDE.md)。
   不給 order 就是原本的順序,英超那一頁的輸出一個字都沒變。 */
/* momentum 與 shotmap 是 2026-09-03 加的(FotMob 逐場資料接進真實管線):沒有那兩份資料時卡片回空字串,
   順序表列著也不會畫出空卡。 */
export const MATCH_REPORT_ORDER = ['tactics', 'lineups', 'compare', 'teamStats', 'momentum', 'shotmap', 'players', 'events', 'best'];

export function matchReportCards(m, { order = null } = {}) {
  const H = m.sides[m.home], A = m.sides[m.away];

  /* 一隊的陣容卡。有官方排位就照官方畫(3-4-2-1 就畫成 3-4-2-1),
     沒有才退回 FPL 四粗類分排 —— 那會把三中衛體系畫成 6-3-1。 */
  const sideBoard = (code, S) => {
    const official = S.shape?.source === 'official';
    // 用 chartColor 不是 colors[0]:主色可能是近黑(Fulham/Newcastle),畫在球場上會隱形
    const colour = team(code).chartColor ?? team(code).colors?.[0] ?? '#00ff85';
    return `<div>
      <div class="row small" style="gap:7px;margin-bottom:6px">${badge(code)}<b>${name(code)}</b>
        <span class="pill ${official ? 'accent' : ''}">${S.shape.label}</span>
        ${official ? '<span class="pill accent tiny">官方</span>' : ''}</div>
      <div class="tiny dim" style="margin-bottom:6px">${S.shape.shapeZh}
        ${S.seasonShape && !official ? `・上季常態 ${S.seasonShape.label}` : ''}</div>
      <div class="center" style="margin-bottom:8px">${pitch(S.xi, {
        color: colour, label: `${name(code)} 站位`, officialRows: S.rows ?? null,
        photos: true, playerLinks: true, reverseRows: true,
      })}</div>
      ${xiHtml(S)}</div>`;
  };
  const line = (l, hv, av) => `<div class="stat-line"><b class="mono">${hv}</b><span class="small muted">${l}</span><b class="mono">${av}</b></div>`;
  const xiHtml = s => {
    // 名單已公布但還沒開踢時 s.xi 是空的 —— 改列官方排位裡的人,不要留一片空白
    const list = s.xi.length ? s.xi : (s.rows ?? []).flat();
    return `<div class="xi">
    ${list.map(p => `<div class="p"><span><span class="pos">${p.role ?? p.pos}</span>${playerButton(p)}
      ${p.goals ? ` <span style="color:var(--accent)">⚽${p.goals > 1 ? p.goals : ''}</span>` : ''}
      ${p.assists ? ` <span class="dim">🅰${p.assists > 1 ? p.assists : ''}</span>` : ''}
      ${p.red ? ' <span style="color:var(--loss)">🟥</span>' : p.yellow ? ' <span style="color:var(--draw)">🟨</span>' : ''}</span>
      <span class="dim mono tiny">${p.minutes == null ? '' : p.minutes + "'"}</span></div>`).join('')}
    ${s.bench.length ? `<div class="tiny dim" style="margin-top:6px">替補上場(時間為推估)</div>
      ${s.bench.map(p => `<div class="p sub"><span><span class="pos">${p.pos}</span>${playerButton(p)}
        ${p.goals ? ` <span style="color:var(--accent)">⚽${p.goals > 1 ? p.goals : ''}</span>` : ''}
        ${p.assists ? ' <span class="dim">🅰</span>' : ''}</span>
        <span class="dim mono tiny">≈${p.onAbout}' 上</span></div>`).join('')}` : ''}
  </div>`;
  };
  const playerButton = p => p?.code
    ? `<button class="player-name-btn" type="button" data-player-code="${esc(p.code)}" aria-label="查看 ${esc(p.name)} 球員資料">${esc(p.name)}</button>`
    : esc(p?.name);
  /* 隊碼要用傳的:s 是 sides[code] 的內容,它自己不帶自己的 code,
     而沒頭貼時要退回隊徽(這張卡沒有別的地方標隊伍)。 */
  const bestHtml = (s, metric = 'bps', code = null) => s.best.map(b => {
    const p = [...s.xi, ...s.bench].find(x => x.name === b.name) ?? b;
    return `<div class="stat-line"><span class="small">${playerChip({ ...p, team: p.team ?? code }, { size: 24, fallback: 'crest' })}
      <span class="dim tiny">${b.pos} ${b.minutes ?? '—'}'</span></span><b class="mono">${metric === 'rating' ? fx(b.rating, 1) : b.bps}</b></div>`;
  }).join('');

  const advancedParts = () => {
    const d = m.advanced;
    if (!d) {
      return {
        teamStats: m.finished ? `<div class="card"><h3>完整賽後數據</h3>
      <div class="note info">這場的球隊統計、事件與逐射門資料尚未寫入永久快取。
      目前下方仍顯示已取得的 FPL 賽後資料；未取得的欄位不會用估算值代替。</div></div>` : '',
        players: '', events: '', momentum: '', shotmap: '',
      };
    }

    const hs = d.teamStats?.[m.home] ?? {}, as = d.teamStats?.[m.away] ?? {};
    const value = (v, suffix = '') => v === null || v === undefined ? '—' : `${v}${suffix}`;
    const stat = (label, key, suffix = '') => hs[key] == null && as[key] == null ? ''
      : line(label, value(hs[key], suffix), value(as[key], suffix));
    const metric = (label, v, suffix = '') => `<span><small>${label}</small><b>${value(v, suffix)}</b></span>`;
    const ratio = (a, b) => a == null && b == null ? '—' : `${value(a)}/${value(b)}`;
    const ratingClass = v => v == null ? '' : v >= 7.5 ? 'accent' : v < 6 ? 'bad' : 'info';
    const person = (p, code) => {
      const withTeam = { ...p, team: code };
      return `<details class="rating-player">
        <summary>${playerPhoto(withTeam, 38)}<span class="rating-name">${playerButton(p)}
          <small>${esc(p.pos ?? '—')}・${value(p.minutes, "'")}${p.captain ? '・隊長' : ''}</small></span>
          <span class="pill ${ratingClass(p.rating)} mono">${p.rating == null ? '未評分' : fx(p.rating, 1)}</span></summary>
        <div class="player-metric-grid">
          ${metric('進球', p.goals?.total)}${metric('助攻', p.goals?.assists)}
          ${metric('射正 / 射門', ratio(p.shots?.on, p.shots?.total))}${metric('越位', p.offsides)}
          ${metric('傳球', p.passes?.total)}${metric('關鍵傳球', p.passes?.key)}${metric('傳球成功率', p.passes?.accuracy, '%')}
          ${metric('對抗成功 / 總數', ratio(p.duels?.won, p.duels?.total))}
          ${metric('盤帶成功 / 嘗試', ratio(p.dribbles?.success, p.dribbles?.attempts))}
          ${metric('抄截', p.tackles?.interceptions)}${metric('攔阻', p.tackles?.blocks)}${metric('鏟球', p.tackles?.total)}
          ${metric('被犯規', p.fouls?.drawn)}${metric('犯規', p.fouls?.committed)}
          ${metric('黃 / 紅牌', ratio(p.cards?.yellow, p.cards?.red))}${metric('撲救', p.goals?.saves)}
          ${metric('失球', p.goals?.conceded)}${metric('撲出點球', p.penalty?.saved)}
        </div>
      </details>`;
    };
    const playerSide = code => {
      const rows = [...(d.players?.[code] ?? [])].sort((a, b) => (b.rating ?? -1) - (a.rating ?? -1));
      return `<div><div class="row small" style="gap:7px;margin-bottom:8px">${badge(code)}<b>${name(code)}</b></div>
        ${rows.length ? rows.map(p => person(p, code)).join('') : '<div class="tiny dim">供應商沒有這隊的球員資料</div>'}</div>`;
    };
    const eventIcon = type => ({ Goal: '⚽', Card: '▰', subst: '↔', Var: 'VAR' }[type] ?? '•');
    const eventType = type => ({ Goal: '進球', Card: '牌', subst: '換人', Var: 'VAR' }[type] ?? type ?? '事件');
    // 跟官方時間軸同一個小卡;這一列也已經有隊名,所以一樣不補隊徽
    const eventPlayer = e => playerChip({ name: e.player, code: e.playerCode, photoKey: e.playerId, team: e.team }, { size: 20 });
    /* FotMob 的 comments 有時候是 `{ localizedKey, defaultText }` 而不是字串,
       直接 esc() 會在畫面上印「**[object Object]**」—— 三個聯賽合計 57 列(2026-09-09 數的),
       每一列都是牌事件的原因(Dangerous play 之類)。**不拋錯,只是印垃圾**,
       而 npm test 看不到版面,所以它在站上待了一段時間沒有人發現。
       物件取 defaultText;取不到就整個不印 —— 寧可少一句,也不要印一句沒有意義的。 */
    const eventText = v => (v == null ? '' : typeof v === 'object' ? (v.defaultText ?? '') : String(v));
    const timeline = (d.events ?? []).map(e => `<div class="match-event ${e.team === m.away ? 'away' : ''}">
      <b class="mono event-minute">${esc(e.label || '—')}</b><span class="event-icon">${eventIcon(e.type)}</span>
      <span><b>${eventType(e.type)}</b>${e.team ? `・${esc(name(e.team))}` : ''}${e.player ? `・${eventPlayer(e)}` : ''}
      ${e.assist ? `<small>相關球員：${esc(e.assist)}</small>` : ''}
      ${/* FotMob 烏龍球:team 已翻成得分方,踢進去的人在 ownGoalBy 那一隊 —— 兩邊都寫,讀者才不會以為是得分方自己的球員 */''}
      ${e.ownGoal ? `<small>烏龍球${e.ownGoalBy ? `・${esc(name(e.ownGoalBy))} 球員踢進自家球門` : ''}</small>`
        : eventText(e.detail) ? `<small>${esc(eventText(e.detail))}</small>` : ''}${eventText(e.comments) ? `<small>${esc(eventText(e.comments))}</small>` : ''}</span></div>`).join('');

    const sourceLabel = d.source === 'sportmonks' ? 'SportMonks' : d.source === 'fotmob' ? 'FotMob' : 'API-Football';
    const hasPlayers = Object.values(d.players ?? {}).some(list => list?.length);
    /* 逐分鐘動能(FotMob):正值主隊、負值客隊,每分鐘一格。這是供應商算的指標,不是本站算的。 */
    const momentumHtml = () => {
      const pts = (d.momentum ?? []).filter(x => Array.isArray(x) && x.length === 2);
      if (!pts.length) return '';
      const W = 560, Hh = 90, mid = Hh / 2, mx = Math.max(1, ...pts.map(([, v]) => Math.abs(v)));
      const bars = pts.map(([min, v]) => {
        const h = (Math.abs(v) / mx) * (mid - 4), x = (min / 95) * W;
        return `<rect x="${x.toFixed(1)}" y="${(v >= 0 ? mid - h : mid).toFixed(1)}" width="${(W / 95 - 1).toFixed(1)}" height="${h.toFixed(1)}" fill="${v >= 0 ? 'var(--win, #00ff85)' : 'var(--loss, #ff4d6d)'}" opacity=".85"><title>${min}' ${v > 0 ? name(m.home) : name(m.away)} ${Math.abs(v)}</title></rect>`;
      }).join('');
      return `<div class="card"><div class="row" style="justify-content:space-between"><h3>比賽動能</h3><span class="pill accent tiny">${sourceLabel}</span></div>
        <div class="row small dim" style="justify-content:space-between"><span>▲ ${name(m.home)}</span><span>▼ ${name(m.away)}</span></div>
        <svg viewBox="0 0 ${W} ${Hh}" width="100%" style="display:block;margin:6px 0"><line x1="0" y1="${mid}" x2="${W}" y2="${mid}" stroke="var(--line)"/><line x1="${(45 / 95 * W).toFixed(1)}" y1="0" x2="${(45 / 95 * W).toFixed(1)}" y2="${Hh}" stroke="var(--line)" stroke-dasharray="3 3"/>${bars}</svg>
        <div class="tiny dim">供應商的逐分鐘動能指標(正=主隊壓迫、負=客隊),本站只搬運不重算。虛線是中場。</div></div>`;
    };
    /* 射門圖(FotMob shotmap):半場圖,兩隊各攻一邊;圓的大小是 xG、實心是進球。座標是供應商的 0–100 場地座標。 */
    const shotmapHtml = () => {
      /* PK 大戰的十二碼也在 FotMob 的 shotmap 裡(歐冠決賽:7 球、分鐘 122~130;Atleti vs Real 從 120 起跳),
         畫上去會像多了七次射門、xG 多算七次。跟 lib/matchstats.mjs 的 isShootoutShot 同一條規則:period 是
         PenaltyShootout,或(舊 raw 沒有 period)**這一場有踢 PK**(d.pens)而且分鐘 ≥ 120 的 Penalty。 */
      const shootout = s => s.period === 'PenaltyShootout' || (s.period == null && d.pens === true && Number(s.min) >= 120 && s.situation === 'Penalty');
      const allShots = (d.shots ?? []).filter(s => Number.isFinite(s.x) && Number.isFinite(s.y));
      /* 沒有隊伍的射門不畫(2026-10-03):半場是照「是不是主隊」分的,null 會一律落到客隊那一半 ——
         足總盃 Macclesfield 三場就是這樣,其中兩場他們是主隊。讀取器先用同一場的名單對回(lib/matchstats.mjs 的
         repairShotTeams,對回的標 teamFrom),對不回的才會走到這裡,畫面照實講幾腳。 */
      const sided = allShots.filter(s => s.team === m.home || s.team === m.away);
      const noSide = allShots.length - sided.length;
      const shots = sided.filter(s => !shootout(s));
      const pens = sided.length - shots.length;
      const viaLineup = shots.filter(s => s.teamFrom === 'lineup').length;
      if (!shots.length) return '';
      const W = 560, Hh = 360;
      const colour = code => team(code).chartColor ?? team(code).colors?.[0] ?? '#00ff85';
      const dot = s => {
        const isHome = s.team === m.home;
        /* 供應商座標:x 是離自家球門的距離(0–105?)—— 實測 x≈90 在對方禁區,所以主隊畫右半、客隊鏡射到左半 */
        const px = isHome ? (s.x / 105) * W : W - (s.x / 105) * W;
        const py = (s.y / 68) * Hh;
        const r = 3 + Math.sqrt(Math.max(0, s.xg ?? 0)) * 16;
        const goal = s.type === 'Goal';
        return `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${r.toFixed(1)}" fill="${colour(s.team)}" fill-opacity="${goal ? 0.95 : 0.3}" stroke="${goal ? '#fff' : colour(s.team)}" stroke-width="${goal ? 2 : 1}"><title>${s.min}' ${esc(s.player ?? '')} xG ${(s.xg ?? 0).toFixed(2)}${goal ? ' ⚽' : ` ${s.type ?? ''}`}</title></circle>`;
      };
      const box = (x0, w) => `<rect x="${x0}" y="${((68 / 2 - 20.16) / 68 * Hh).toFixed(1)}" width="${w}" height="${(40.32 / 68 * Hh).toFixed(1)}" fill="none" stroke="var(--line)"/>`;
      /* 烏龍球畫在圖上(實心、在射手自己那一隊的位置),但不算射門:球隊統計的射門數本來就不含它
         (射門圖逐隊數扣掉烏龍球 = 球隊統計,3,283 場裡 3,280 場成立),算進來的話同一頁兩個數字差 1 */
      const ogs = shots.filter(s => s.ownGoal).length;
      const sum = code => { const mine = shots.filter(s => s.team === code && !s.ownGoal); return `${mine.length} 射門・xG ${mine.reduce((a, s) => a + (s.xg ?? 0), 0).toFixed(2)}`; };
      return `<div class="card"><div class="row" style="justify-content:space-between"><h3>射門圖</h3><span class="pill accent tiny">${sourceLabel}・逐射門 xG</span></div>
        <div class="row small dim" style="justify-content:space-between"><span>${name(m.home)} → 攻右・${sum(m.home)}</span><span>${sum(m.away)}・攻左 ← ${name(m.away)}</span></div>
        <svg viewBox="0 0 ${W} ${Hh}" width="100%" style="display:block;margin:6px 0;background:#0a1018;border-radius:8px">
          <rect x="1" y="1" width="${W - 2}" height="${Hh - 2}" fill="none" stroke="var(--line)"/><line x1="${W / 2}" y1="0" x2="${W / 2}" y2="${Hh}" stroke="var(--line)"/>
          ${box(1, (16.5 / 105 * W).toFixed(1))}${box((W - 16.5 / 105 * W).toFixed(1), (16.5 / 105 * W).toFixed(1))}${shots.map(dot).join('')}</svg>
        <div class="tiny dim">圓的大小是該次射門的 xG,實心是進球;把游標移到圓上看分鐘、射手與 xG。${pens ? `PK 大戰的 ${pens} 球不在圖上、也不算進 xG。` : ''}${ogs ? `烏龍球 ${ogs} 球畫在圖上(射手那一隊的顏色),但不算射門。` : ''}${viaLineup ? `其中 ${viaLineup} 腳的隊伍是本站用這一場的正式名單對回的(供應商射門圖用的隊伍代碼跟賽程對不上;對回之後兩隊的射門數跟球隊統計一致)。` : ''}${noSide ? `<b>有 ${noSide} 腳射門對不到隊伍,沒有畫在圖上,也不算進兩隊的射門與 xG。</b>` : ''}${d.shotmapComplete === false ? '<b>這場 shotmap 的進球數跟比分對不上,射門清單不完整。</b>' : ''}</div></div>`;
    };
    return {
      teamStats: `<div class="card"><div class="row" style="justify-content:space-between;align-items:flex-start">
        <h3>完整球隊攻守數據</h3><span class="pill accent tiny">${sourceLabel}・完賽永久快取</span></div>
      <div class="row small dim" style="justify-content:space-between;margin-bottom:4px"><span>${name(m.home)}</span><span>${name(m.away)}</span></div>
      ${stat('控球率', 'possession', '%')}${stat('總射門', 'shots')}${stat('射正', 'shotsOn')}
      ${stat('射偏', 'shotsOff')}${stat('被封阻射門', 'blockedShots')}${stat('角球', 'corners')}
      ${stat('越位', 'offsides')}${stat('犯規', 'fouls')}${stat('門將撲救', 'saves')}
      ${stat('傳球', 'passes')}${stat('成功傳球', 'passesAccurate')}${stat('傳球成功率', 'passAccuracy', '%')}
      ${stat('期望進球 xG', 'xG')}
      ${d.possession?.h1 ? line('上半場控球', value(d.possession.h1[0], '%'), value(d.possession.h1[1], '%')) + line('下半場控球', value(d.possession.h2?.[0], '%'), value(d.possession.h2?.[1], '%')) : ''}
      ${(() => {
        /* 跑動 / 衝刺(FotMob 追蹤資料,不是每場都有)。沒有的場次一行都不畫,並在下面講清楚是「這場沒有」。 */
        const ph = d.physical?.team;
        if (!ph?.distance?.some(v => v != null)) return '';
        const km = v => (v == null ? '—' : `${(v / 1000).toFixed(1)} km`);
        const top = code => [...(d.physical.players ?? [])].filter(p => p.team === code).sort((a, b) => (b.distance ?? 0) - (a.distance ?? 0)).slice(0, 3)
          .map(p => `${esc(p.name)} ${km(p.distance)}`).join('、');
        const fast = code => [...(d.physical.players ?? [])].filter(p => p.team === code && p.topSpeed != null).sort((a, b) => b.topSpeed - a.topSpeed)[0];
        return `${line('跑動距離', km(ph.distance[0]), km(ph.distance[1]))}${line('衝刺距離', ph.sprintDistance?.[0] == null ? '—' : `${ph.sprintDistance[0]} m`, ph.sprintDistance?.[1] == null ? '—' : `${ph.sprintDistance[1]} m`)}${line('衝刺次數', value(ph.sprints?.[0]), value(ph.sprints?.[1]))}
          <div class="tiny" style="margin-top:6px">跑最多:${top(m.home) || '—'}<span class="dim"> ／ </span>${top(m.away) || '—'}</div>
          ${fast(m.home) || fast(m.away) ? `<div class="tiny">最高速度:${fast(m.home) ? `${esc(fast(m.home).name)} ${fast(m.home).topSpeed.toFixed(1)} km/h` : '—'}<span class="dim"> ／ </span>${fast(m.away) ? `${esc(fast(m.away).name)} ${fast(m.away).topSpeed.toFixed(1)} km/h` : '—'}</div>` : ''}`;
      })()}
      <div class="tiny dim" style="margin-top:10px">${d.possessionVerified ? '控球率已用英超官網後端的統計端點抽核(見資料界線)。' : d.source === 'fotmob' ? '控球率是供應商的數字,這個聯賽沒有第二來源可抽核。' : ''}${d.coverage?.distance ? '跑動距離、衝刺與最高速度是供應商的追蹤資料,本站只搬運;不是每場都有(2025-26 有 282/380 場)。' : '這場沒有跑動距離、衝刺與速度資料(供應商不是每場都給,2025-26 缺 97 場,集中在 11 座主場),不推估。'}</div>
    </div>`,
      /* 沒有逐人資料(FotMob 精簡萃取)就整張不畫 —— 一張「供應商沒有這隊的球員資料」的卡沒有資訊量 */
      players: hasPlayers ? `<div class="card"><h3>球員評分與明細</h3><div class="grid g2 advanced-players">${playerSide(m.home)}${playerSide(m.away)}</div>
      <div class="tiny dim" style="margin-top:10px">點球員姓名可開啟球員頁；展開每列可看完整進攻、組織、防守與紀律欄位。</div></div>` : '',
      events: `<div class="card"><h3>完整比賽事件</h3>${timeline || '<div class="tiny dim">供應商沒有回傳事件時間軸</div>'}</div>`,
      momentum: momentumHtml(), shotmap: shotmapHtml(),
    };
  };

  const adv = advancedParts();
  const parts = {
    tactics: m.notes.length ? `<div class="card"><h3>戰術解讀</h3>
      ${m.notes.map(n => `<div class="stat-line"><span class="small">・${esc(n.text)}</span></div>`).join('')}
    </div>` : '',
    teamStats: adv.teamStats,
    players: adv.players,
    events: adv.events,
    momentum: adv.momentum ?? '',
    shotmap: adv.shotmap ?? '',
    lineups: `<div class="card"><h3>實際排出的陣容</h3>
      <div class="grid g2">
        ${sideBoard(m.home, H)}
        ${sideBoard(m.away, A)}
      </div>
      ${/* 這句話要看**報告是哪條路建的**(m.source),不是看 advanced 是哪家供應商。
           供應商路徑(buildProviderMatchReport:西甲、英冠、歐冠)的名單來自那家供應商;
           英超那條(FPL + pulselive)的名單才是英超官方的,而它的 advanced 也可能是 FotMob ——
           原本用 advanced.source 判斷,於是英冠與西甲的 FotMob 場次都印著「英超官方公布的正式名單」,
           畫面完全正常。這是「前端把聯賽的事實寫死」那條坑:寫死的不是數字,是「這是英超」。 */''}
      <div class="tiny dim" style="margin-top:10px">${H.shape.source === 'official' || A.shape.source === 'official'
        ? m.source
          ? `標<span class="pill accent tiny">正式</span>的陣型與每一排球員,來自 ${{ sportmonks: 'SportMonks', fotmob: 'FotMob', 'api-football': 'API-Football' }[m.source] ?? m.source} 的完賽名單,球場圖依供應商的排位畫。`
          : `標<span class="pill accent tiny">官方</span>的陣型與每一排的人,都是<b>英超官方公布的正式名單</b>,球場圖照那個排位畫。`
        : `陣型是依 FPL 的位置分類統計先發人數 —— 它只分門將/後衛/中場/前鋒四類,
           邊鋒會被算進中場、翼衛會被算進後衛,所以三中衛體系可能會顯示成「6-3-1」這種數字。
           官方名單一公布就會自動換成官方陣型。`}
        球場圖是<b>站位示意</b>,不是球員追蹤資料;換人時間由出場分鐘反推,標示 ≈ 者為推估值。</div>
    </div>`,
    compare: `<div class="card"><h3>數據對比</h3>
      <div class="row small dim" style="justify-content:space-between;margin-bottom:4px">
        <span>${name(m.home)}</span><span>${name(m.away)}</span></div>
      ${line('進球', m.hs ?? 0, m.as ?? 0)}
      ${line('期望進球 xG', H.xG ?? '—', A.xG ?? '—')}
      ${H.xA != null || A.xA != null ? line('期望助攻 xA', H.xA ?? '—', A.xA ?? '—') : ''}
      ${line('黃牌', H.yellow, A.yellow)}
      ${line('紅牌', H.red, A.red)}
      ${line('使用球員', H.used, A.used)}
      ${H.keeper && A.keeper ? line('門將撲救', H.keeper.saves ?? '—', A.keeper.saves ?? '—') : ''}
      ${H.keeper?.stopped != null && A.keeper?.stopped != null ? line('門將少失球', signed(H.keeper.stopped, 2), signed(A.keeper.stopped, 2)) : ''}
    </div>`,
    best: (() => {
      /* 有供應商逐人評分(FotMob / SportMonks)就用它排前三;沒有才退回 FPL 表現分(BPS)。
         2026-09-04 起英超的 advanced 帶逐人評分,但 sides.best 是 FPL 那套算的,兩份要分開挑。 */
      const d = m.advanced;
      const rated = d?.coverage?.ratings === true && Object.values(d.players ?? {}).some(l => l?.some(p => p.rating != null));
      const topBy = code => [...(d?.players?.[code] ?? [])].filter(p => p.rating != null && (p.minutes ?? 0) > 0)
        .sort((a, b) => b.rating - a.rating).slice(0, 3)
        .map(p => `<div class="stat-line"><span class="small">${playerChip({ ...p, team: p.team ?? code, photoKey: p.providerId }, { size: 24, fallback: 'crest' })}
          <span class="dim tiny">${esc(p.pos && p.pos !== '?' ? p.pos : '')} ${p.minutes ?? '—'}'</span></span><b class="pill ${p.rating >= 7.5 ? 'accent' : 'info'} mono">${fx(p.rating, 1)}</b></div>`).join('');
      const src = d?.source === 'sportmonks' ? 'SportMonks' : d?.source === 'fotmob' ? 'FotMob' : 'API-Football';
      /* 沒有評分、也沒有 FPL 表現分的話這張卡只剩標題 —— **整張不要畫**(鐵則三)。
         實測:足總盃第一輪那 36 場上游沒有逐人資料(英甲對英乙那種場次),而 FPL 只涵蓋英超聯賽,
         所以兩邊都空 → 畫面上出現一張只有「本場最佳(FPL 表現分)」一行字的卡。
         一張永遠空白的卡比不畫更糟,讀者會以為壞了。 */
      const fplBest = !rated && (bestHtml(H, 'bps', m.home) || bestHtml(A, 'bps', m.away));
      if (!rated && !fplBest) return '';
      return `<div class="card"><h3>${rated ? `本場最佳(${src} 評分)` : '本場最佳(FPL 表現分)'}</h3>
      <div class="grid g2">
        <div>${rated ? topBy(m.home) : bestHtml(H, 'bps', m.home)}</div>
        <div>${rated ? topBy(m.away) : bestHtml(A, 'bps', m.away)}</div>
      </div>
    </div>`;
    })(),
  };
  return (order ?? MATCH_REPORT_ORDER).map(key => parts[key] ?? '').join('\n\n');
}

/* ── 可排序表格 ─────────────────────── */
/* rowClickable:哪幾列可以點。不給就是「有 onRow 就全部可點」——
   既有呼叫端的行為完全不變。
   會需要它是因為歐冠的球隊表現在列出全部 36 隊,但本站只有其中 8~11 支有球隊頁;
   其餘的套上 clickable 會看起來能點卻沒有地方去(鐵則三:不要做出壞掉的樣子)。 */
/* 折疊式欄位(2026-09-12,使用者選的做法)。欄位標了 fold(數字越大越先收)的,
   視窗放不下時依序收起,直到表格塞得進容器;收起的欄名列在表格上方,點一個就把那一欄放回來,
   「展開全部」則回到橫向捲動。**哪幾欄可以收由呼叫端標,收幾欄由量出來的寬度決定** ——
   不在前端寫死「1200px 收三欄」那種數字:視窗寬度、字型、球隊名長短都會讓它失準
   (英冠的隊名就比英超長 80px)。決策抽成純函式讓 npm test 測得到,DOM 那一層只負責量與套用。
   widths 是各欄量到的自然寬度、total 是表格的自然寬度(相加只是估的,真的排版差幾個 px
   由呼叫端再補收一欄)。keep 是讀者點回來的欄,跳過不收 —— 那是他明講要看的。 */
export function foldPlan({ cols, widths, available, total = null, keep = new Set() }) {
  const hide = [];
  let w = total ?? Object.values(widths).reduce((a, b) => a + b, 0);
  if (w <= available) return hide;
  const foldable = cols.filter(c => c.fold).sort((a, b) => b.fold - a.fold);
  for (const c of foldable) {
    if (w <= available) break;
    if (keep.has(c.key)) continue;
    hide.push(c.key);
    w -= widths[c.key] ?? 0;
  }
  return hide;
}

/* `rowClass(列)` 讓呼叫端給某幾列加 class(2026-09-14 為了關注球隊加的)。
   為什麼不讓呼叫端自己在某一欄的 render 裡加標記:**那只會標到一格**,
   而「這一列是我的球隊」要整列看得出來。重排序之後也要跟著走,所以在 render 裡算。 */
/* pageSize(2026-09-26,B5):長表先畫前 N 列,表格下方一列「再顯示 N 列 / 全部顯示」。
   球員總表 617 列一次畫是 1,312 張圖、16,755 個節點,而讀者在前 100 列之外要的多半是搜尋或排序。
   **排序仍照整份排**(排完才切前 N 列),讀者換排序時已展開的列數保留;limit 是硬切(沒有按鈕),兩個可以並用。 */
/* card(2026-11-07,使用者:「手機介面優化」):手機寬度(≤ 640px)改畫成一列一張的卡片,桌機照舊是表。
   為什麼:賽程表那種「主隊 | 比分 | 客隊 | 機率」的表在 390px 寬只看得到主隊,客隊與比分被擠到橫捲的另一端 ——
   收欄(fold)救不了,因為擠掉的正是不能收的那幾欄。卡片由呼叫端給(`card: (列) => html`),
   排序與「再顯示」跟表同一份(同一個 render 畫兩種);切換只靠 CSS 媒體查詢,不用 JS 量寬度。
   卡片模式沒有表頭可以點,所以手機上的排序就是預設那一種 —— 這幾張表的預設本來就是讀者要的(開賽時間)。 */
export function table(rows, cols, { sortKey = null, desc = true, onRow = null, rowClickable = null, limit = null, rowClass = null, pageSize = null, card = null } = {}) {
  const id = `t${Math.random().toString(36).slice(2, 8)}`;
  let state = { key: sortKey, desc };
  let shown = pageSize;        // 讀者按「再顯示」會加大;null 就是全部
  const foldable = cols.filter(c => c.fold).sort((a, b) => b.fold - a.fold);
  const keep = new Set();      // 讀者點回來的欄
  let expanded = false;        // 讀者按了「展開全部」:不收,表格橫向捲動
  let lastW = null;

  /* 量寬度、套 foldPlan、畫上方那一列。每次 render 之後跑一次(重排序會重畫整張表),
     容器寬度變了再跑一次(下面的 ResizeObserver)。 */
  const fit = () => {
    const el = document.getElementById(id);
    if (!el) return;
    const wrap = el.querySelector('.table-wrap'), tbl = wrap.querySelector('table'), bar = el.querySelector('.table-fold');
    const setHidden = keys => tbl.querySelectorAll('[data-k]').forEach(c => c.classList.toggle('fold-hidden', keys.has(c.dataset.k)));
    setHidden(new Set());                                   // 先全部放出來再量,量到的才是自然寬度
    let hidden = new Set();
    /* clientWidth 是 0 代表容器還沒顯示(收合的分頁、display:none 的區塊),那時量到的全是假的,
       什麼都不收 —— 等它顯示出來 ResizeObserver 會再叫一次 */
    if (foldable.length && !expanded && wrap.clientWidth > 0 && tbl.scrollWidth > wrap.clientWidth + 1) {
      const widths = Object.fromEntries([...tbl.querySelectorAll('thead th')].map(th => [th.dataset.k, th.offsetWidth]));
      hidden = new Set(foldPlan({ cols, widths, available: wrap.clientWidth, total: tbl.scrollWidth, keep }));
      setHidden(hidden);
      // 相加是估的,真的排版可能差幾個 px:還是放不下就再收下一欄
      for (const c of foldable) {
        if (tbl.scrollWidth <= wrap.clientWidth + 1) break;
        if (hidden.has(c.key) || keep.has(c.key)) continue;
        hidden.add(c.key); setHidden(hidden);
      }
    }
    const labelOf = k => cols.find(c => c.key === k)?.label ?? k;
    if (hidden.size) {
      bar.hidden = false;
      bar.innerHTML = `<span>視窗放不下,先收起 ${hidden.size} 欄(點欄名放回來):</span>`
        + [...hidden].map(k => `<button class="btn tiny" type="button" data-unfold="${esc(k)}">${labelOf(k)}</button>`).join('')
        + `<button class="btn tiny" type="button" data-expand>展開全部</button>`
        + (state.key && hidden.has(state.key) ? `<span class="dim">目前依「${labelOf(state.key)}」排序</span>` : '');
    } else if (expanded) {
      bar.hidden = false;
      bar.innerHTML = `<span>已展開全部欄位,表格可橫向捲動。</span><button class="btn tiny" type="button" data-collapse>收起放不下的欄</button>`;
    } else { bar.hidden = true; bar.innerHTML = ''; }
    bar.querySelectorAll('[data-unfold]').forEach(b => { b.onclick = () => { keep.add(b.dataset.unfold); fit(); }; });
    const ex = bar.querySelector('[data-expand]'); if (ex) ex.onclick = () => { expanded = true; fit(); };
    const co = bar.querySelector('[data-collapse]'); if (co) co.onclick = () => { expanded = false; keep.clear(); fit(); };
    lastW = wrap.clientWidth;
  };

  const render = () => {
    let data = [...rows];
    if (state.key) {
      const col = cols.find(c => c.key === state.key);
      const get = col.sortValue ?? col.value;
      data.sort((a, b) => {
        const x = get(a), y = get(b);
        if (typeof x === 'string' || typeof y === 'string') return state.desc ? String(y).localeCompare(String(x)) : String(x).localeCompare(String(y));
        return state.desc ? (y ?? -Infinity) - (x ?? -Infinity) : (x ?? Infinity) - (y ?? Infinity);
      });
    }
    if (limit) data = data.slice(0, limit);
    const total = data.length;
    const paged = !!pageSize && total > shown;
    if (paged) data = data.slice(0, shown);
    // 表格預設靠右(數字才好比對),但隊伍欄的內容是 flex 排版,一定靠左顯示 ——
    // 表頭若還是靠右,標題就會飄到欄位的另一端,離自己的資料好幾百 px。
    // 這裡直接看第一列渲染出來的內容判斷,call site 不用逐一標註。
    const cellHtml = (c, r, i) => (c.render ? c.render(r, i) : c.value(r));
    const isLeft = c => c.left ?? (data.length > 0 && /class="team-cell"/.test(String(cellHtml(c, data[0], 0))));
    const cls = (c, extra = '') => [c.num ? 'num' : '', isLeft(c) ? 'left' : '', extra].filter(Boolean).join(' ');

    const head = cols.map(c =>
      `<th class="${cls(c, c.sortable === false ? '' : 'sortable') + (state.key === c.key ? ' sorted' : '')}" data-k="${c.key}" title="${c.title ?? ''}">${c.label}${state.key === c.key ? (state.desc ? ' ▾' : ' ▴') : ''}</th>`).join('');
    const body = data.map((r, i) =>
      `<tr class="${[onRow && (!rowClickable || rowClickable(r)) ? 'clickable' : '',
        rowClass ? (rowClass(r) ?? '') : ''].filter(Boolean).join(' ')}" data-i="${rows.indexOf(r)}">${cols.map(c =>
        `<td class="${cls(c)}" data-k="${c.key}">${cellHtml(c, r, i)}</td>`).join('')}</tr>`).join('');
    /* 表格在第一次 render 之前就被換掉的話,這一份已經不在 DOM 裡了:英超球員頁的下拉同時掛 oninput 與
       onchange,選一次會連畫兩張表,第一張排進 microtask 的 render 跑的時候容器早就被第二張蓋掉 →
       `null.querySelector` 拋錯(2026-09-24 全站點擊掃描抓到;畫面正常,因為第二張照常畫出來)。 */
    const el = document.getElementById(id);
    if (!el) return;
    el.querySelector('table').innerHTML = `<thead><tr>${head}</tr></thead><tbody>${body}</tbody>`;
    el.querySelectorAll('th.sortable').forEach(th => {
      th.onclick = () => {
        const k = th.dataset.k;
        state = { key: k, desc: state.key === k ? !state.desc : true };
        render();
      };
    });
    const cardsEl = el.querySelector('.table-cards');
    if (card && cardsEl) {
      cardsEl.innerHTML = data.map(r => {
        const click = onRow && (!rowClickable || rowClickable(r));
        return `<div class="${['tcard', click ? 'clickable' : '', rowClass ? (rowClass(r) ?? '') : ''].filter(Boolean).join(' ')}" data-i="${rows.indexOf(r)}"${
          click ? ' role="link" tabindex="0"' : ''}>${card(r)}</div>`;
      }).join('');
    }
    if (onRow) {
      el.querySelectorAll('tbody tr, .tcard.clickable').forEach(tr => {
        const row = rows[+tr.dataset.i];
        if (rowClickable && !rowClickable(row)) return;
        tr.onclick = () => onRow(row);
        if (tr.classList.contains('tcard')) tr.onkeydown = e => { if (e.key === 'Enter') onRow(row); };
      });
    }
    // 「再顯示 / 全部顯示」那一列:只在真的有沒畫的列時出現;數字從資料算,不寫死
    const more = el.querySelector('.table-more');
    if (more) {
      if (paged) {
        more.hidden = false;
        more.innerHTML = `<span>先畫前 ${data.length} 列,共 ${total} 列。</span>`
          + `<button class="btn tiny" type="button" data-more>再顯示 ${Math.min(pageSize, total - data.length)} 列</button>`
          + `<button class="btn tiny" type="button" data-all>全部顯示</button>`;
        more.querySelector('[data-more]').onclick = () => { shown += pageSize; render(); };
        more.querySelector('[data-all]').onclick = () => { shown = total; render(); };
      } else { more.hidden = true; more.innerHTML = ''; }
    }
    fit();
  };

  queueMicrotask(() => {
    render();
    /* 兩種情況要重算(讀者的「展開全部」與點回來的欄都保留):
       1. 容器寬度變了(視窗縮放)。
       2. **表格自己變寬了** —— 第一次 fit 跑在字型與隊徽載入之前,量到的表格比最後窄幾個 px,
          於是「只差 5px 放不下」的那種沒有被收(英超首頁賽程表 1200px 實測:1163 對 1158,一欄都沒收)。
          這條只在「還有欄可以收」時才重算,不然收無可收的手機寬度會無限重跑:
          fit 自己會讓表格先變寬再變窄,觀察器一定會被叫,用這個條件停住。 */
    const box = document.getElementById(id);
    const wrap = box?.querySelector('.table-wrap'), tbl = wrap?.querySelector('table');
    if (!wrap || !foldable.length || typeof ResizeObserver !== 'function') return;
    const canFoldMore = () => foldable.some(c => !keep.has(c.key)
      && !tbl.querySelector(`th[data-k="${c.key}"]`)?.classList.contains('fold-hidden'));
    const ro = new ResizeObserver(() => {
      if (wrap.clientWidth !== lastW) { fit(); return; }
      if (!expanded && tbl.scrollWidth > wrap.clientWidth + 1 && canFoldMore()) fit();
    });
    ro.observe(wrap); ro.observe(tbl);
  });
  return `<div class="table-box${card ? ' has-cards' : ''}" id="${id}"><div class="table-fold small dim" hidden></div><div class="table-wrap"><table></table></div>${
    card ? '<div class="table-cards"></div>' : ''}<div class="table-more small dim" hidden></div></div>`;
}

/* ── 雷達圖 ─────────────────────────── */
export function radar(series, { size = 300, labels = null, max = 100, levels = false } = {}) {
  const axes = labels ?? series[0].values.map(v => v.label);
  const n = axes.length;
  const cx = size / 2, cy = size / 2, R = size * 0.34;
  const pt = (i, r) => {
    const a = (Math.PI * 2 * i) / n - Math.PI / 2;
    return [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
  };
  const rings = [0.25, 0.5, 0.75, 1].map(f =>
    `<polygon points="${axes.map((_, i) => pt(i, R * f).map(v => v.toFixed(1)).join(',')).join(' ')}"
      fill="none" stroke="#2b1f3d" stroke-width="1"/>`).join('');
  const spokes = axes.map((_, i) => {
    const [x, y] = pt(i, R);
    return `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="#2b1f3d" stroke-width="1"/>`;
  }).join('');
  const shapes = series.map(s => {
    const pts = s.values.map((v, i) => pt(i, R * Math.max(0.02, (v.value ?? 0) / max)).map(x => x.toFixed(1)).join(',')).join(' ');
    // dash 給疊層比較用(例如「近 10 場」疊在「上季」上):虛線 + 淡一點的填色,兩層都看得清
    const dash = s.dash ? ` stroke-dasharray="${s.dash}"` : '';
    return `<polygon points="${pts}" fill="${s.color}${s.dash ? '14' : '22'}" stroke="${s.color}" stroke-width="2" stroke-linejoin="round"${dash}/>` +
      s.values.map((v, i) => {
        const [x, y] = pt(i, R * Math.max(0.02, (v.value ?? 0) / max));
        return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2.6" fill="${s.color}"/>`;
      }).join('');
  }).join('');
  /* levels:把 0~100 的百分位換成 10 級分(每 10 分一級,10 最高)標在軸旁 ——
     使用者回饋:百分位小數不好讀,級分一眼看得出高低。多層時照 series 順序
     用 → 串起來(上季→近況),位移方向直接寫在軸上。 */
  const levelOf = v => Math.min(10, Math.floor((v ?? 0) / 10) + 1);
  const text = axes.map((a, i) => {
    const [x, y] = pt(i, R + 26);
    const anchor = Math.abs(x - cx) < 6 ? 'middle' : x > cx ? 'start' : 'end';
    const lv = levels
      ? ` <tspan fill="#e8e3f2" font-weight="700">${series.map(s => levelOf(s.values[i]?.value)).join('→')}</tspan>`
      : '';
    return `<text x="${x.toFixed(1)}" y="${(y + 4).toFixed(1)}" fill="#a99cc4" font-size="11.5" text-anchor="${anchor}">${a}${lv}</text>`;
  }).join('');
  const legend = series.length > 1
    ? `<div class="row small" style="justify-content:center;margin-top:4px">${series.map(s =>
        `<span class="row" style="gap:5px"><i style="width:11px;height:11px;border-radius:3px;background:${s.color};display:inline-block"></i>${s.name}</span>`).join('')}</div>`
    : '';
  // 左右各留白,否則「定位球威脅」這種長標籤會被 viewBox 切掉
  const padX = 58, padY = 14;
  return `<svg class="radar" viewBox="${-padX} ${-padY} ${size + padX * 2} ${size + padY * 2}" role="img">${rings}${spokes}${shapes}${text}</svg>${legend}`;
}

/* ── 比分機率熱圖 ───────────────────── */
export function scoreHeat(grid, homeCode, awayCode) {
  const maxP = Math.max(...grid.flat());
  const colour = p => {
    const t = Math.pow(p / maxP, 0.6);
    return `rgba(0,255,133,${(t * 0.85).toFixed(3)})`;
  };
  const head = `<tr><th></th>${grid[0].map((_, y) => `<th class="num tiny">${y}</th>`).join('')}</tr>`;
  const rowsHtml = grid.map((row, x) =>
    `<tr><th class="num tiny">${x}</th>${row.map((p, y) =>
      `<td><div class="cell" style="background:${colour(p)}" title="${x}-${y}:${(p * 100).toFixed(1)}%">${(p * 100).toFixed(0)}</div></td>`).join('')}</tr>`).join('');
  return `<div class="small dim center" style="margin-bottom:6px">縱軸 ${name(homeCode)} 進球 × 橫軸 ${name(awayCode)} 進球(數字為 %)</div>
    <table class="heat">${head}${rowsHtml}</table>`;
}

/* 圖表的畫布大小。圖是照畫布畫好再整張縮放的:1000 寬的畫布塞進 330px 的手機卡片,11.5 的字只剩 3.8px,
   讀不到刻度也讀不到圖例(2027-01-02 量到)。手機改用跟卡片差不多寬的畫布,縮放比接近 1,字就是原本的大小。
   nh 是手機上的高度。Node(測試、打包)沒有 innerWidth,走桌機那一份。 */
export const chartNarrow = () => typeof innerWidth === 'number' && innerWidth <= 640;
export const chartBox = (w, h, nh) => (chartNarrow() ? { w: 340, h: nh } : { w, h });

/* ── 散點圖 ─────────────────────────── */
export function scatter(points, { w: w0 = 1000, h: h0 = 470, xLabel = '', yLabel = '', invertY = false, quadrants = true } = {}) {
  const { w, h } = chartBox(w0, h0, 340);
  const pad = chartNarrow() ? { l: 28, r: 8, t: 12, b: 34 } : { l: 58, r: 22, t: 20, b: 46 };
  const xs = points.map(p => p.x), ys = points.map(p => p.y);
  const pad10 = (lo, hi) => { const d = (hi - lo) * 0.12 || 1; return [lo - d, hi + d]; };
  const [x0, x1] = pad10(Math.min(...xs), Math.max(...xs));
  const [y0, y1] = pad10(Math.min(...ys), Math.max(...ys));
  const X = v => pad.l + ((v - x0) / (x1 - x0)) * (w - pad.l - pad.r);
  const Y = v => {
    const t = (v - y0) / (y1 - y0);
    return pad.t + (invertY ? t : 1 - t) * (h - pad.t - pad.b);
  };
  const mx = (Math.min(...xs) + Math.max(...xs)) / 2, my = (Math.min(...ys) + Math.max(...ys)) / 2;
  const q = quadrants ? `
    <line x1="${X(mx)}" y1="${pad.t}" x2="${X(mx)}" y2="${h - pad.b}" stroke="#2b1f3d" stroke-dasharray="4 4"/>
    <line x1="${pad.l}" y1="${Y(my)}" x2="${w - pad.r}" y2="${Y(my)}" stroke="#2b1f3d" stroke-dasharray="4 4"/>` : '';
  // 標籤防重疊:同一區域已經有標籤就往下推,避免兩隊的代號疊在一起
  const placed = [];
  const dots = points.map(p => {
    const cx = X(p.x), cy = Y(p.y);
    let ly = cy + 4;
    while (placed.some(q => Math.abs(q.x - (cx + 9)) < 34 && Math.abs(q.y - ly) < 11)) ly += 11;
    placed.push({ x: cx + 9, y: ly });
    return `<g><circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="6" fill="${p.color}" stroke="#0b0710" stroke-width="1.5">
      <title>${p.label}</title></circle>
      ${Math.abs(ly - (cy + 4)) > 2 ? `<line x1="${(cx + 7).toFixed(1)}" y1="${cy.toFixed(1)}" x2="${(cx + 9).toFixed(1)}" y2="${(ly - 3).toFixed(1)}" stroke="#3d2f52" stroke-width="1"/>` : ''}
      <text x="${(cx + 9).toFixed(1)}" y="${ly.toFixed(1)}" font-size="10.5" fill="#a99cc4">${p.code}</text></g>`;
  }).join('');
  return `<svg class="scatter" viewBox="0 0 ${w} ${h}" role="img">
    <rect x="${pad.l}" y="${pad.t}" width="${w - pad.l - pad.r}" height="${h - pad.t - pad.b}" fill="#ffffff05" stroke="#2b1f3d"/>
    ${q}${dots}
    <text x="${w / 2}" y="${h - 10}" text-anchor="middle" fill="#6f6389" font-size="12">${xLabel}</text>
    <text x="14" y="${h / 2}" text-anchor="middle" fill="#6f6389" font-size="12" transform="rotate(-90 14 ${h / 2})">${yLabel}</text>
  </svg>`;
}

/* ── 校準圖 ─────────────────────────────
   問題:「模型說 70% 會贏的比賽,實際是不是真的贏了 70%?」
   形式:預測值對實際值的散點 + y=x 參考線;點的大小代表樣本數。
   單一序列,所以不需要類別配色,也不需要圖例(標題已說明是什麼)。 */
export function calibrationChart(bins, { w: w0 = 620, h: h0 = 620 } = {}) {
  const { w, h } = chartBox(w0, h0, 340);
  const pad = { l: 62, r: 20, t: 20, b: 56 };
  const X = v => pad.l + v * (w - pad.l - pad.r);
  const Y = v => h - pad.b - v * (h - pad.t - pad.b);
  const pts = bins.filter(b => b.n > 0 && b.predicted !== null);
  const maxN = Math.max(...pts.map(b => b.n), 1);

  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const grid = ticks.map(t => `
    <line x1="${X(t).toFixed(1)}" y1="${pad.t}" x2="${X(t).toFixed(1)}" y2="${h - pad.b}" stroke="var(--line-soft)" stroke-width="1"/>
    <line x1="${pad.l}" y1="${Y(t).toFixed(1)}" x2="${w - pad.r}" y2="${Y(t).toFixed(1)}" stroke="var(--line-soft)" stroke-width="1"/>
    <text x="${X(t).toFixed(1)}" y="${h - pad.b + 20}" text-anchor="middle" font-size="11.5" fill="var(--ink-3)">${t * 100}%</text>
    <text x="${pad.l - 10}" y="${(Y(t) + 4).toFixed(1)}" text-anchor="end" font-size="11.5" fill="var(--ink-3)">${t * 100}%</text>`).join('');

  // 完美校準就是這條對角線 —— 參考線要收斂,不能搶過資料
  const diag = `<line x1="${X(0)}" y1="${Y(0)}" x2="${X(1)}" y2="${Y(1)}"
    stroke="var(--ink-3)" stroke-width="1.5" stroke-dasharray="5 5"/>
    <text x="${X(0.72)}" y="${(Y(0.72) - 10).toFixed(1)}" font-size="11.5" fill="var(--ink-3)"
      transform="rotate(-45 ${X(0.72)} ${Y(0.72)})">完美校準</text>`;

  const dots = pts.map(b => {
    const r = 5 + 9 * Math.sqrt(b.n / maxN);
    return `<circle cx="${X(b.predicted).toFixed(1)}" cy="${Y(b.actual).toFixed(1)}" r="${r.toFixed(1)}"
      fill="var(--accent)" fill-opacity="0.75" stroke="var(--panel-solid)" stroke-width="2">
      <title>預測 ${(b.predicted * 100).toFixed(1)}% → 實際 ${(b.actual * 100).toFixed(1)}%(${b.n} 個預測)</title></circle>`;
  }).join('');

  return `<svg class="chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="校準圖:預測機率對實際發生率">
    <rect x="${pad.l}" y="${pad.t}" width="${w - pad.l - pad.r}" height="${h - pad.t - pad.b}"
      fill="none" stroke="var(--line)"/>
    ${grid}${diag}${dots}
    <text x="${(pad.l + w - pad.r) / 2}" y="${h - 12}" text-anchor="middle" font-size="12.5" fill="var(--ink-2)">模型預測的機率</text>
    <text x="16" y="${h / 2}" text-anchor="middle" font-size="12.5" fill="var(--ink-2)"
      transform="rotate(-90 16 ${h / 2})">實際發生的比例</text>
  </svg>`;
}

/* ── 逐輪折線圖 ─────────────────────────
   單一序列 + 一條基準線參考,同樣不需要圖例。 */
export function roundChart(rows, { w: w0 = 1000, h: h0 = 340, baseline = null, valueKey = 'rps', lower = true } = {}) {
  const { w, h } = chartBox(w0, h0, 250);
  // 頂端留一條給基準線圖例用的空白帶,標註就不會壓到折線
  const pad = { l: chartNarrow() ? 46 : 58, r: chartNarrow() ? 10 : 22, t: baseline === null ? 20 : 42, b: 46 };
  const vals = rows.map(r => r[valueKey]);
  const lo = Math.min(...vals, baseline ?? Infinity) * 0.92;
  const hi = Math.max(...vals, baseline ?? -Infinity) * 1.06;
  const X = i => pad.l + (i / Math.max(1, rows.length - 1)) * (w - pad.l - pad.r);
  const Y = v => h - pad.b - ((v - lo) / (hi - lo || 1)) * (h - pad.t - pad.b);

  const yTicks = 4;
  const grid = [...Array(yTicks + 1)].map((_, i) => {
    const v = lo + (i / yTicks) * (hi - lo);
    return `<line x1="${pad.l}" y1="${Y(v).toFixed(1)}" x2="${w - pad.r}" y2="${Y(v).toFixed(1)}"
        stroke="var(--line-soft)" stroke-width="1"/>
      <text x="${pad.l - 10}" y="${(Y(v) + 4).toFixed(1)}" text-anchor="end" font-size="11.5" fill="var(--ink-3)">${v.toFixed(3)}</text>`;
  }).join('');

  // SVG 沒有測字寬的辦法,用中日韓全形 / 半形分開估,圖例才不會自己疊在一起
  const textW = t => [...t].reduce((a, c) => a + (c.codePointAt(0) > 0x2e80 ? 11.5 : 6.3), 0);
  const legendHint = lower ? '・越低越好,壓在線下才算有用' : '・越高越好';
  const legendW = textW(`基準線 ${(baseline ?? 0).toFixed(4)}${legendHint}`);

  // 基準線畫在圖上,說明放到頂端的空白帶當圖例,兩者不會互相遮擋
  const base = baseline === null ? '' : `
    <line x1="${pad.l}" y1="${Y(baseline).toFixed(1)}" x2="${w - pad.r}" y2="${Y(baseline).toFixed(1)}"
      stroke="var(--loss)" stroke-width="1.5" stroke-dasharray="6 4"/>
    <line x1="${(w - pad.r - legendW - 34).toFixed(1)}" y1="14" x2="${(w - pad.r - legendW - 8).toFixed(1)}" y2="14"
      stroke="var(--loss)" stroke-width="1.5" stroke-dasharray="6 4"/>
    <text x="${w - pad.r}" y="18" text-anchor="end" font-size="11.5"><tspan fill="var(--loss)"
      >基準線 ${baseline.toFixed(4)}</tspan><tspan fill="var(--ink-3)">${legendHint}</tspan></text>`;

  const d = rows.map((r, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(r[valueKey]).toFixed(1)}`).join(' ');
  const dots = rows.map((r, i) => `<circle cx="${X(i).toFixed(1)}" cy="${Y(r[valueKey]).toFixed(1)}" r="4"
      fill="${r[valueKey] <= (baseline ?? Infinity) ? 'var(--accent)' : 'var(--loss)'}"
      stroke="var(--panel-solid)" stroke-width="1.5">
      <title>第 ${r.round} 輪・${r.games} 場・RPS ${r.rps}・命中率 ${(r.hitRate * 100).toFixed(0)}%</title></circle>`).join('');

  // 最後一輪一定標;離它不到三格的那個刻度不標,手機上會疊在一起
  const xLabels = rows.filter((_, i) => (i % 5 === 0 && rows.length - 1 - i >= 3) || i === rows.length - 1)
    .map(r => `<text x="${X(rows.indexOf(r)).toFixed(1)}" y="${h - pad.b + 20}" text-anchor="middle"
      font-size="11.5" fill="var(--ink-3)">${r.round}</text>`).join('');

  return `<svg class="chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="每一輪的預測準度">
    ${grid}${base}
    <path d="${d}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round"/>
    ${dots}${xLabels}
    <text x="${(pad.l + w - pad.r) / 2}" y="${h - 10}" text-anchor="middle" font-size="12.5" fill="var(--ink-2)">輪次</text>
  </svg>`;
}

/* ── 統計格 ───────────────────────────
   一組數字,每個自己帶標籤。用來取代「勝 / 和 / 負 → 26 / 7 / 5」——
   斜線串起來的數字要讀者自己數到第幾個才知道是哪一項。

   顏色只給**狀態**(勝/負),而且一定跟標籤一起出現,不靠顏色單獨表意;
   和局不上色 —— 用 --draw 的橘色會讓「和局」看起來像警告。 */
// 值是 0 的時候不上色 —— 紅色的 0 會把視線引到「什麼都沒發生」那一格
const isZero = v => v === 0 || /^[+-]?0(\.0+)?$/.test(String(v ?? ''));

export function statCells(cells, { align = 'center', compact = false } = {}) {
  const list = cells.filter(Boolean);
  if (!list.length) return '';
  const cls = ['stat-cells', align === 'left' ? 'left' : '', compact ? 'compact' : ''].filter(Boolean).join(' ');
  return `<div class="${cls}">${list.map(c => `
    <div class="sc"${c.title ? ` title="${esc(c.title)}"` : ''}>
      <div class="v"${c.tone && !isZero(c.value) ? ` style="color:var(--${c.tone})"` : ''}>${c.value ?? '—'}${
        c.unit ? `<span class="u">${c.unit}</span>` : ''}</div>
      <div class="l">${c.label}</div></div>`).join('')}</div>`;
}

/* 勝 / 和 / 負。站上至少四個地方在畫同一組數字(球隊卡、交手紀錄、
   近期五場、逐季表),各寫一次的話順序與顏色遲早會走鐘。 */
export const record = (w, d, l, opts) => statCells([
  { label: '勝', value: w, tone: 'win' },
  { label: '和', value: d },
  { label: '負', value: l, tone: 'loss' },
], opts);

/* 兩個維度的數字排成矩陣。head 是欄名,rows 是 [列名, ...值]。 */
export function statMatrix(head, rows) {
  return `<table class="stat-matrix">
    <thead><tr><th></th>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(([name, ...vals]) => `<tr><td>${name}</td>${
      vals.map(v => `<td>${v ?? '—'}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

/* ── Elo 走勢折線圖 ───────────────────
   原本是一條沒有座標軸的 sparkline:看得出「有起伏」,但看不出起伏多大、
   也看不出那是三個月還是兩季之間的事 —— 沒有刻度的折線圖可以把 5 分的波動
   畫得跟 200 分一樣劇烈。所以補上兩條軸,並在 x 軸放幾個日期節點。
   線改細(1.25)是因為加了格線與刻度之後,粗線會壓過刻度、反而更難讀。 */
export function eloTrend(points, { w: w0 = 760, h: h0 = 232, color = 'var(--accent)' } = {}) {
  const { w, h } = chartBox(w0, h0, 210);
  const rows = points.filter(p => Number.isFinite(p.r));
  if (rows.length < 2) return '';
  const pad = { l: chartNarrow() ? 42 : 62, r: chartNarrow() ? 8 : 16, t: 20, b: 46 };
  const vals = rows.map(p => p.r);
  const lo = Math.min(...vals), hi = Math.max(...vals);
  // 上下各留一成的空間,否則最高點與最低點會貼在圖框上看不出來
  const span = (hi - lo) || 20;
  const y0 = lo - span * 0.12, y1 = hi + span * 0.12;
  const X = i => pad.l + (i / (rows.length - 1)) * (w - pad.l - pad.r);
  const Y = v => h - pad.b - ((v - y0) / (y1 - y0)) * (h - pad.t - pad.b);

  const yTicks = 3;
  const grid = [...Array(yTicks + 1)].map((_, i) => {
    const v = y0 + (i / yTicks) * (y1 - y0);
    return `<line x1="${pad.l}" y1="${Y(v).toFixed(1)}" x2="${w - pad.r}" y2="${Y(v).toFixed(1)}"
        stroke="var(--line-soft)" stroke-width="1"/>
      <text x="${pad.l - 8}" y="${(Y(v) + 4).toFixed(1)}" text-anchor="end"
        font-size="11.5" fill="var(--ink-3)">${Math.round(v)}</text>`;
  }).join('');

  /* x 軸節點:等距取 4 個再加上最後一筆。跨年時標到年份,同年只標月日 ——
     全部標成 2026/05 會塞不下,全部只標 05/24 又分不出是哪一季。 */
  const idx = [...new Set([0, ...[1, 2, 3].map(k => Math.round((k / 4) * (rows.length - 1))), rows.length - 1])];
  let lastYear = null;
  const xLabels = idx.map(i => {
    const d = rows[i].date ? new Date(rows[i].date) : null;
    if (!d || Number.isNaN(d.getTime())) return '';
    const yr = d.getUTCFullYear();
    const text = yr === lastYear
      ? `${d.getUTCMonth() + 1}/${d.getUTCDate()}`
      : `${yr}/${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    lastYear = yr;
    const anchor = i === 0 ? 'start' : i === rows.length - 1 ? 'end' : 'middle';
    return `<line x1="${X(i).toFixed(1)}" y1="${h - pad.b}" x2="${X(i).toFixed(1)}" y2="${h - pad.b + 4}"
        stroke="var(--line)" stroke-width="1"/>
      <text x="${X(i).toFixed(1)}" y="${h - pad.b + 16}" text-anchor="${anchor}"
        font-size="11.5" fill="var(--ink-3)">${text}</text>`;
  }).join('');

  const d = rows.map((p, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(p.r).toFixed(1)}`).join(' ');
  // 60 個點畫成實心圓會糊成一團,所以只留最後一點可見,其餘做成透明的滑鼠感應區
  const hits = rows.map((p, i) => `<circle cx="${X(i).toFixed(1)}" cy="${Y(p.r).toFixed(1)}" r="7" fill="transparent"
      ><title>${p.date ? `${p.date}・` : ''}Elo ${p.r}</title></circle>`).join('');

  return `<svg class="chart" viewBox="0 0 ${w} ${h}" role="img"
      aria-label="Elo 走勢,${rows.length} 場,由 ${rows[0].r} 到 ${rows.at(-1).r}"
      style="width:100%;height:auto">
    ${grid}
    <line x1="${pad.l}" y1="${pad.t}" x2="${pad.l}" y2="${h - pad.b}" stroke="var(--line)" stroke-width="1"/>
    <line x1="${pad.l}" y1="${h - pad.b}" x2="${w - pad.r}" y2="${h - pad.b}" stroke="var(--line)" stroke-width="1"/>
    <path d="${d}" fill="none" stroke="${color}" stroke-width="1.5"
      stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="${X(rows.length - 1).toFixed(1)}" cy="${Y(rows.at(-1).r).toFixed(1)}" r="3.5" fill="${color}"/>
    ${hits}${xLabels}
    <text x="${pad.l - 8}" y="${pad.t - 6}" text-anchor="end" font-size="11.5" fill="var(--ink-2)">Elo</text>
    <text x="${w - pad.r}" y="${h - 6}" text-anchor="end" font-size="11.5" fill="var(--ink-2)">比賽日期</text>
  </svg>`;
}

// 缺口畫面要說「這一頁靠什麼」,而讀者不認得 shapes、leaders 這些檔名。
export const DATASET_ZH = {
  live: '即時比賽資料',
  formation: '官方陣型',
  shapes: '攻守分型',
  players: '球員資料',
  leaders: '球員排行榜',
  news: '球隊動態',
  form: '走查回測結果',
  tactics: '戰術資料',
  knowledge: '足球知識的共識層',
  // 缺這一條的話缺口頁會印「這一頁得靠 cups 才畫得出來」—— 把內部鍵給讀者看
  cups: '英格蘭盃賽賽果',
};

/* ── 官方進球時間軸 ─────────────────── */
/* 進球子類型只認三種:一般、十二碼(P)、烏龍球(O)。
   這是實際在官方 event 的 description 裡見過、而且核對過的全部 ——
   O 是拿名單核對的(踢進的人在對方名單裡)。沒見過的代碼一律不給標籤,
   寧可少講一句,也不要編一個看起來很合理的分類出來。

   烏龍球的顯示要特別小心:球算給得分方(team),踢進去的人卻在失球那一隊
   (scorerTeam)。兩邊都標出來,不然讀者會以為我們把人記到錯的隊上。 */
const GOAL_TAG = { penalty: ['十二碼', 'info'], own: ['烏龍球', 'bad'] };

/* 比賽時間軸。**一個渲染器**,不是「進球一份、牌與換人另一份」——
   同一條時間軸畫兩次的話,改了一邊另一邊會悄悄過期(這個專案在戰術風格卡踩過)。
   不傳 timeline 就跟以前一模一樣,只有進球。

   換人**按「分鐘 + 隊伍」分組,不配對誰換誰** —— 官方事件流沒有欄位把 ON 與 OFF
   連起來,而同一分鐘同一隊可以換兩人。配錯人比不配對糟得多。 */
/* 排序要用**補時後的實際分鐘**,不是 `min`(2026-09-12 看畫面才發現的)。
   官方把補時全部記成第 90 分,補時幾分只在 label 裡(`90+7'00`)。
   照 min 排的話 90+7 的進球會跑到 90+1 的黃牌**前面** —— 實測 SUN vs ARS 就是這樣:
   Saka 90+7 的十二碼排在三張 90+1/90+3 的牌上面,時間軸自己不按時間。
   解析不出來就退回 min(不要因為 label 缺了就整條時間軸亂掉)。 */
const absMin = (label, min) => {
  const m = /^(\d+)(?:\+(\d+))?/.exec(String(label ?? ''));
  return m ? Number(m[1]) + Number(m[2] ?? 0) : (min ?? 0);
};

export function goalTimeline(goals, { home, away, timeline = null, note = null } = {}) {
  const rows = (goals ?? []).filter(g => g && g.min != null)
    .map(g => ({ t: 'goal', min: absMin(g.label, g.min), ord: 0, g }));

  for (const c of timeline?.cards ?? []) {
    if (c?.min == null) continue;
    rows.push({ t: 'card', min: absMin(c.label, c.min), ord: 1, c });
  }
  /* 同一分鐘同一隊的換人收成一列。用 Map 保順序,才不會因為物件的鍵排序而跳動。 */
  const subGroups = new Map();
  for (const x of timeline?.subs ?? []) {
    if (x?.min == null) continue;
    // 分組也要用補時後的分鐘:90+1 與 90+7 的換人是兩次,不是同一次(min 都是 90)
    const k = `${absMin(x.label, x.min)}|${x.team ?? '?'}`;
    if (!subGroups.has(k)) subGroups.set(k, { t: 'sub', min: absMin(x.label, x.min), ord: 2, team: x.team, on: [], off: [] });
    const grp = subGroups.get(k);
    (x.dir === 'off' ? grp.off : grp.on).push(x);
  }
  rows.push(...subGroups.values());

  /* 半場標記只取 PE(時段結束)—— PS 一律是 0 與 45,沒有資訊。
     PE 的 label 帶補時(45+3),那是唯一講得出「上半場踢了幾分鐘補時」的來源。 */
  for (const p of timeline?.periods ?? []) {
    if (p?.type !== 'PE' || p.min == null) continue;
    rows.push({ t: 'period', min: absMin(p.label, p.min), ord: 3, p });
  }

  if (!rows.length) return '';
  rows.sort((a, b) => a.min - b.min
    || a.ord - b.ord
    || (a.t === 'goal' && b.t === 'goal' ? (a.g.hs + a.g.as) - (b.g.hs + b.g.as) : 0));

  /* 牌與換人的人名帶頭貼。**這一列本來就有隊徽,所以不補位** ——
     沒頭貼時只印名字,補一個隊徽等於同一個徽章在同一列印兩次。 */
  const who = e => playerChip({ name: e.player, code: e.playerCode, team: e.team }, { size: 20 });
  const minCell = l => esc(l ? String(l).replace(/'\d+$/, "'") : '');

  /* 罰不罰下由**產物**講(`sendsOff`,build 時依代碼表算),不要在前端列代碼:
     原本寫死 `kindRaw === 'R'`,所以 2026-09-12 出現的 `YR`(兩黃罰下)會畫成一個小方塊 ▪、
     用黃牌的顏色 —— 而那個人是被罰下的。舊產物沒有 sendsOff,退回認 R。 */
  const sentOff = c => (c.sendsOff ?? c.kindRaw === 'R');
  const renderCard = c => `<div class="goal-line ${c.team === away ? 'away' : ''}">
      <b class="gl-min">${minCell(c.label ?? `${c.min}'`)}</b>
      <span class="gl-icon">${sentOff(c) ? '🟥' : c.kindRaw === 'Y' ? '🟨' : '▪'}</span>
      <span>${c.team ? `${badge(c.team)} <b>${esc(name(c.team))}</b>・` : ''}${who(c)}
        <span class="pill tiny ${sentOff(c) ? 'bad' : 'warn'}">${esc(c.kind ?? c.kindRaw ?? '牌')}</span></span>
      <b class="gl-score mono dim">—</b>
    </div>`;

  /* 換人的排版(2026-09-12,使用者:「換人事欄有點亂,參考 FotMob 呈現」)。

     原本是一行文字:「上 A 、 B 下 C 、 D」—— 名字與方向擠在一起,讀者要自己斷句,
     兩個人以上時尤其難讀(實測 ARS 45 分鐘一次換兩人就是這個樣子)。

     改成 FotMob 那種**上下兩行、綠上紅下**:進場一行、退場一行,箭頭帶顏色,
     名字用既有的頭貼 chip。**但仍然不配對誰替誰** —— 官方事件流沒有把 ON 與 OFF
     連起來的欄位,FotMob 是它自己有配對資料才畫成一組。我們照分鐘與隊伍分組,
     同一分鐘換兩人就是兩個名字並排,不暗示誰對誰(配錯人比不配對糟得多)。 */
  const renderSub = g => `<div class="goal-line sub-line ${g.team === away ? 'away' : ''}">
      <b class="gl-min">${minCell(g.on[0]?.label ?? g.off[0]?.label ?? `${g.min}'`)}</b>
      <span class="gl-icon">⇄</span>
      <span class="gl-subs">
        ${g.team ? `<span class="sub-team">${badge(g.team)} <b>${esc(name(g.team))}</b></span>` : ''}
        ${/* **一個人一行、各自帶箭頭。** 第一版是「一個方向一行、名字並排」,
             400px 下換行之後第二個名字就跟箭頭分家了 —— 讀者看不出他是上還是下
             (實測 ARS 45 分鐘換兩人正是這個畫面)。每人一行就不會有這個問題,
             而 FotMob 也是一行一個人。 */''}
        ${g.on.map(x => `<span class="sub-row on"><span class="sub-arrow">▲</span>${who(x)}</span>`).join('')}
        ${g.off.map(x => `<span class="sub-row off"><span class="sub-arrow">▼</span>${who(x)}</span>`).join('')}
      </span>
      <b class="gl-score mono dim">—</b>
    </div>`;

  const renderPeriod = p => `<div class="goal-line period">
      <b class="gl-min">${minCell(p.label ?? `${p.min}'`)}</b>
      <span class="gl-icon">⏸</span>
      <span class="dim">${p.phase === '1' ? '上半場結束' : '全場結束'}</span>
      <b class="gl-score mono dim"></b>
    </div>`;

  return `<div class="goal-lines">${rows.map(r => {
    if (r.t === 'card') return renderCard(r.c);
    if (r.t === 'sub') return renderSub(r);
    if (r.t === 'period') return renderPeriod(r.p);
    const g = r.g;
    return renderGoalRow(g, { home, away });
  }).join('')}</div>
  ${/* 2026-09-03 精簡:抓取方式與進球判定的實作細節拿掉(那是我們怎麼做,
       不是讀者看這場需要知道的);**留下兩條會影響判讀的界線** ——
       子類型只到十二碼與烏龍球、換人不配對誰替誰。 */''}
  <div class="tiny dim" style="margin-top:10px">${note ?? '官方比賽事件。子類型只分得出十二碼與烏龍球。'}
    ${timeline ? '換人<b>只列誰上誰下、不配對誰替誰</b> —— 官方資料沒有把兩者連起來的欄位。' : ''}</div>`;
}

// 一顆進球一列。抽出來是為了讓上面那支只管「怎麼排序與合併」,不管「怎麼畫」。
function renderGoalRow(g, { away } = {}) {
  const tag = GOAL_TAG[g.kind];
  const own = g.kind === 'own';
  /* 射手的頭貼比助攻大一點:那一列的主角是他。烏龍球的 team 是得分方,
     踢進去的人在 scorerTeam —— 頭貼查的是**人**(code),不受這個影響。 */
  const scorer = playerChip({ name: g.scorer, code: g.scorerCode, team: g.scorerTeam ?? g.team }, { size: 22 });
  const assist = (g.assist || g.assistCode)
    ? playerChip({ name: g.assist, code: g.assistCode, team: g.team }, { size: 18 }) : '';
  return `<div class="goal-line ${g.team === away ? 'away' : ''}">
    <b class="gl-min">${esc(g.label ? g.label.replace(/'\d+$/, "'") : `${g.min}'`)}</b>
    <span class="gl-icon">⚽</span>
    <span>${badge(g.team)} <b>${esc(name(g.team))}</b>・${scorer}
      ${tag ? `<span class="pill ${tag[1]} tiny">${tag[0]}</span>` : ''}
      ${own && g.scorerTeam ? `<small>${esc(name(g.scorerTeam))} 的球員踢進自家球門,這球算給 ${esc(name(g.team))}</small>` : ''}
      ${assist ? `<small>助攻 ${assist}</small>` : ''}</span>
    <b class="gl-score mono">${g.hs}<span class="dim">:</span>${g.as}</b>
  </div>`;
}

/* 勝率曲線:主勝/和/客勝三條線隨比賽時間變化。
   資料是本站模型每 2 分鐘算一次的 in-play 機率(prob-history.json),
   **不是市場盤口** —— 說明文字由這裡固定帶著,呼叫端不用每次自己寫。

   進球標記不用另外傳:每個樣本帶著當下比分,比分變了就是有人進球
   (跟 goalsOf 的判定是同一個道理)。

   `kick`(2026-09-25):即時模型在第 0 分會說什麼(build 從凍結的賽前 λ 算,prob-history 的 kick)。
   第 0 分那個點是賽前頁的機率(Poisson 與 Elo 的平均),比賽中的點只用 Poisson —— 兩者之間本來就有一步。
   連成一條線的話,那一步看起來像「開賽頭幾分鐘發生了什麼」;所以有 kick 時線從 kick 起畫,
   賽前機率畫成圓點、用第 0 分上一段直的點線接過去,說明寫出這一場那一步多大。 */
export function probCurve(pts, { home, away, kick = null } = {}) {
  if (!Array.isArray(pts) || pts.length < 3) return '';
  const W = 560, H = 190, L = 34, R = 10, T = 12, B = 22;
  const maxMin = Math.max(90, pts.at(-1)[0]);
  const x = m => L + ((W - L - R) * m) / maxMin;
  const y = p => T + (H - T - B) * (1 - p);
  const anchored = pts[0][0] === 0;
  const hasKick = anchored && Array.isArray(kick) && kick.length === 3 && kick.every(Number.isFinite);
  const line = hasKick ? [[0, kick[0], kick[1], kick[2]], ...pts.slice(1)] : pts;
  const path = i => line.map((s, k) => `${k ? 'L' : 'M'}${x(s[0]).toFixed(1)},${y(s[i]).toFixed(1)}`).join('');
  const COLORS = ['var(--accent)', 'var(--ink-3)', 'var(--accent-3)'];
  const step = hasKick ? Math.max(...[1, 2, 3].map(i => Math.abs(pts[0][i] - kick[i - 1]))) : null;
  const preMarks = hasKick ? [1, 2, 3].map(i => `<line x1="${x(0)}" y1="${y(pts[0][i]).toFixed(1)}" x2="${x(0)}" y2="${y(kick[i - 1]).toFixed(1)}"
        stroke="${COLORS[i - 1]}" stroke-width="1.4" stroke-dasharray="1.5 2.5"/>
      <circle cx="${x(0)}" cy="${y(pts[0][i]).toFixed(1)}" r="3" fill="var(--panel-solid)" stroke="${COLORS[i - 1]}" stroke-width="1.4"/>`).join('') : '';

  // 比分變化 = 進球。標在變化後那個樣本的分鐘上。
  const goals = [];
  for (let k = 1; k < pts.length; k++) {
    const [min, , , , hs, as] = pts[k];
    const [, , , , ph, pa] = pts[k - 1];
    if (hs > ph) goals.push({ min, side: 'H', score: `${hs}-${as}` });
    if (as > pa) goals.push({ min, side: 'A', score: `${hs}-${as}` });
  }

  const last = pts.at(-1);
  const gridY = [0, 0.25, 0.5, 0.75, 1];
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="勝率隨比賽時間變化"
      style="width:100%;height:auto;display:block">
    ${gridY.map(g => `<line x1="${L}" y1="${y(g)}" x2="${W - R}" y2="${y(g)}"
        stroke="var(--line-soft)" stroke-width="1"/>
      <text x="${L - 5}" y="${y(g) + 3.5}" text-anchor="end" font-size="9" fill="var(--ink-3)">${g * 100}</text>`).join('')}
    ${[15, 30, 45, 60, 75, 90].filter(m => m <= maxMin).map(m =>
      `<text x="${x(m)}" y="${H - 7}" text-anchor="middle" font-size="9" fill="var(--ink-3)">${m}'</text>`).join('')}
    ${goals.map(g => `<line x1="${x(g.min)}" y1="${T}" x2="${x(g.min)}" y2="${H - B}"
        stroke="${g.side === 'H' ? 'var(--accent)' : 'var(--accent-3)'}" stroke-dasharray="2 3" stroke-width="1" opacity=".6"/>
      <text x="${x(g.min)}" y="${T - 2}" text-anchor="middle" font-size="9">⚽</text>`).join('')}
    <path d="${path(1)}" fill="none" stroke="var(--accent)" stroke-width="2"/>
    <path d="${path(3)}" fill="none" stroke="var(--accent-3)" stroke-width="2"/>
    <path d="${path(2)}" fill="none" stroke="var(--ink-3)" stroke-width="1.4" stroke-dasharray="4 3"/>
    ${preMarks}
  </svg>
  <div class="row tiny" style="gap:14px;margin-top:6px;flex-wrap:wrap">
    <span><i style="display:inline-block;width:14px;height:3px;background:var(--accent);vertical-align:middle"></i>
      ${esc(name(home ?? ''))} 勝 <b class="mono">${pct(last[1], 0)}</b></span>
    <span><i style="display:inline-block;width:14px;height:3px;background:var(--ink-3);vertical-align:middle"></i>
      和 <b class="mono">${pct(last[2], 0)}</b></span>
    <span><i style="display:inline-block;width:14px;height:3px;background:var(--accent-3);vertical-align:middle"></i>
      ${esc(name(away ?? ''))} 勝 <b class="mono">${pct(last[3], 0)}</b></span>
    <span class="dim">虛線 = 進球</span>
  </div>
  <div class="tiny dim" style="margin-top:6px">這是<b>本站模型</b>的即時機率,不是市場盤口 ——
    模型整季表現與跟市場的差距攤在<a href="${link('model')}">模型驗證頁</a>。
    比賽中約每 2 分鐘一個點(${pts.length} 點)。${hasKick
      ? `第 0 分的圓點是賽前機率(Poisson 與 Elo 兩個模型的平均);比賽中只用 Poisson 那一個,
         所以開球時那一段直的點線是<b>換算法</b>,不是場上發生了什麼(這一場約 ${(step * 100).toFixed(1)} 個百分點)。
         為什麼不把平均帶進場中,量過的結果在<a href="${link('model')}">模型驗證頁</a>。`
      : anchored ? '第 0 分是賽前機率(Poisson 與 Elo 兩個模型的平均);比賽中只用 Poisson,所以開球那一段的落差是換算法,不是場上發生了什麼。' : ''}</div>`;
}

export function fail(err) {
  if (err instanceof LeagueGap) return gapScreen(err);
  document.querySelector('.wrap')?.insertAdjacentHTML('beforeend',
    `<div class="note">載入失敗:${esc(err.message)}<br>請先執行 <span class="mono">npm run build</span>,並用 <span class="mono">npm run serve</span> 開啟(直接用 file:// 開會被瀏覽器擋住)。</div>`);
  console.error(err);
}

/* 資料缺口不是故障,是「還沒做到這裡」。畫面要回答三件事:
   缺什麼、為什麼還不給、現在可以去哪 —— 不要出現 build、404 這種讀者無關的字眼。
   導覽列照常畫,不然這一頁看起來像整個站掛了。 */
function gapScreen({ league: lg, page, needs }) {
  nav();
  const L = LEAGUES[lg] ?? LEAGUES.pl;
  const app = document.getElementById('app') ?? document.querySelector('.wrap');
  if (!app) return;
  const what = (needs ?? []).map(n => DATASET_ZH[n] ?? n).join('、');
  /* 只列導覽列上真的有的頁。open 清單**曾經**留著 allplayers / duel / knowledge(2026-10-02 拿掉了,npm test 守著)—— 那幾個是「探索」裡的分頁
     (舊網址留著轉址),沒有自己的標籤,原本就在這一排印成英文鍵名「allplayers」「duel」(2026-09-24 全站掃描)。 */
  const open = (L.open ?? PAGES.map(([n]) => n))
    .filter(p => [...PAGES, ...SITE_PAGES].some(([n]) => n === p))
    .map(p => `<a class="pill" href="${esc(link(p))}">${esc(pageLabel(p))}</a>`).join('');
  app.innerHTML = `
    <div class="page-head">
      <h1>${esc(L.zh)}還沒有「${esc(pageLabel(page))}」這一頁</h1>
      <p>${what ? `這一頁得靠${esc(what)}才畫得出來。` : ''}
         ${L.gapNote
           ? esc(L.gapNote)
           : `${esc(L.zh)}的${needs?.length > 1 ? '這幾份' : '這份'}資料還在補。`}
         寧可先不給,也不要拿半套的數字撐版面 —— 那會讓人以為是真的。</p>
    </div>
    <div class="card">
      <h3>${esc(L.zh)}現在看得到的</h3>
      <div class="tags">${open}</div>
      <p class="dim" style="margin-top:16px">
        英超的<a href="${esc(link(page, { league: 'pl' }))}">${esc(pageLabel(page))}</a>是完整的,可以先過去看。</p>
    </div>`;
  console.info(`[資料缺口] ${lg}/${page}`);
}

/* ── 戰術視圖:球場 ─────────────────── */
// 把一份先發名單畫到球場上。位置只有 GK/DEF/MID/FWD 四類(FPL 的分類粒度就到這裡),
// 所以這是「站位示意」不是真實的平均位置熱圖 —— 標題必須講清楚,不能讓讀者以為
// 我們有球員追蹤資料。同一排的人平均分布,排與排之間依人數多寡調整縱向間距。
const ROW_Y = { GK: 92, DEF: 74, MID: 50, FWD: 26 };
const ROW_Y_PHOTO = { GK: 89, DEF: 70, MID: 46, FWD: 20 };

// 有官方排位時,排數不固定(4-2-3-1 是五排、4-4-2 是四排),y 座標得現算。
// 第一排是門將擺最下面,最後一排是最前面的攻擊線。
function rowYs(n, photos) {
  const gk = photos ? ROW_Y_PHOTO.GK : ROW_Y.GK;
  const top = photos ? ROW_Y_PHOTO.FWD : ROW_Y.FWD;
  if (n <= 1) return [gk];
  return Array.from({ length: n }, (_, i) => gk - ((gk - top) * i) / (n - 1));
}

// officialRows:官方公布的每一排有誰。給了就照它畫 ——
// 否則只能用 FPL 的四個粗類分排,會把 4-1-4-1 畫成 4-4-2。
export function pitch(xi, { w = 300, color = '#00ff85', label = null, photos = false, badge: showBadge = null, officialRows = null, playerLinks = false, reverseRows = false } = {}) {
  // 排位本身湊滿 11 人就照它畫。原本這裡要求「排位人數 == xi 人數」,
  // 但名單已公布、比賽還沒開踢時 xi 是空的(FPL 要開賽後才給出場資料),
  // 條件就永遠不成立 —— 球場會整片空白。排位是完整的就夠了,不必等 xi。
  const rowTotal = Array.isArray(officialRows) ? officialRows.reduce((n, r) => n + r.length, 0) : 0;
  const useOfficial = Array.isArray(officialRows) && officialRows.length > 1 && rowTotal === 11;
  const ys = useOfficial ? rowYs(officialRows.length, photos) : null;
  // PulseLive 官方排位每排是「右路 → 左路」，球場圖則是守門員在下、攻擊朝上，
  // 因此官方原始排位要水平鏡射，RB/RW 才會出現在球員的右側。
  const orientedRows = reverseRows ? officialRows?.map(list => [...list].reverse()) : officialRows;
  const rows = useOfficial
    ? Object.fromEntries(orientedRows.map((list, i) => [`r${i}`, list]))
    : (() => {
        const r = { GK: [], DEF: [], MID: [], FWD: [] };
        for (const p of xi) (r[p.pos] ?? r.MID).push(p);
        return r;
      })();

  const line = 'rgba(255,255,255,.14)';
  const marks = `
    <rect x="2" y="2" width="96" height="96" fill="none" stroke="${line}" stroke-width=".5"/>
    <line x1="2" y1="50" x2="98" y2="50" stroke="${line}" stroke-width=".4"/>
    <circle cx="50" cy="50" r="9" fill="none" stroke="${line}" stroke-width=".4"/>
    <rect x="28" y="2" width="44" height="14" fill="none" stroke="${line}" stroke-width=".4"/>
    <rect x="28" y="84" width="44" height="14" fill="none" stroke="${line}" stroke-width=".4"/>
    <rect x="40" y="2" width="20" height="5" fill="none" stroke="${line}" stroke-width=".3"/>
    <rect x="40" y="93" width="20" height="5" fill="none" stroke="${line}" stroke-width=".3"/>`;

  // 有頭貼時改用大一點的圓形照片(官方陣容圖那種樣式);沒有頭貼的球員畫成有位置字母的圓
  const uid = `pt${Math.random().toString(36).slice(2, 8)}`;
  const R = photos ? 5.6 : 3.2;

  let seq = -1;
  const dots = Object.entries(rows).flatMap(([key, list], rowIx) => list.map((p, i) => {
    const x = ((i + 1) / (list.length + 1)) * 96 + 2;
    // 圓圈裡標的字:有角色就用角色(DM/CB/FB/W/AM/ST),那才對得上他站的那一排;
    // 沒有才退回 FPL 的粗類 —— 那個會讓防守中場也寫成 MID
    const pos = useOfficial ? (p.role ?? p.pos ?? 'MID') : key;
    const y = useOfficial ? ys[rowIx] : (photos ? ROW_Y_PHOTO : ROW_Y)[key];
    // 一排塞越多人,名字就得越短越小,否則五個中場的名字會疊在一起
    const slot = 96 / (list.length + 1);
    const size = photos ? Math.min(3.4, Math.max(2.3, slot / 5.0)) : Math.min(3.2, Math.max(2.1, slot / 5.2));
    const maxChars = Math.max(4, Math.floor(slot / (size * 0.62)));
    const raw = (p.name ?? '').split(' ').at(-1);
    const short = raw.length > maxChars ? raw.slice(0, maxChars - 1) + '·' : raw;
    const evt = p.red ? '🟥' : p.goals > 0 ? '⚽' : p.doubt ? '⚠' : '';
    // 名字預設放圓點下方;只有真的會掉出球場外才翻到上方 ——
    // 一律翻上去會讓門將的名字撞到後衛那一排
    const below = y + R + 3.4;
    const ty = below > 99 ? y - (R + 2.2) : below;
    seq++;
    const tip = `${esc(p.name ?? '')}・${pos}${p.minutes != null ? `・${p.minutes} 分鐘` : ''}${p.doubt ? '・出賽有疑慮' : ''}`;

    // 沒有頭貼(或不用頭貼模式)就畫實心圓,並在圓內標位置字母,才不會變成一片無資訊的點
    const fallback = `<circle cx="${x.toFixed(1)}" cy="${y}" r="${R}" fill="${color}"
        fill-opacity="${photos && p.photo ? 0 : 0.92}" stroke="${color}" stroke-opacity=".85" stroke-width=".8"/>
      ${photos && !p.photo ? `<text x="${x.toFixed(1)}" y="${(y + 1.6).toFixed(1)}" text-anchor="middle"
        font-size="3.4" font-weight="700" fill="#0d1a12">${pos}</text>` : ''}`;

    const playerAttrs = playerLinks && p.code
      ? ` class="pitch-player" data-player-code="${esc(p.code)}" role="button" tabindex="0" aria-label="查看 ${esc(p.name)} 球員資料"`
      : '';
    return `<g${playerAttrs}><title>${tip}</title>
      ${photos && p.photo ? `<g transform="translate(${x.toFixed(1)},${y})">
        <clipPath id="${uid}-${seq}"><circle cx="0" cy="0" r="${R}"/></clipPath>
        <image href="${p.photo}" x="${-R}" y="${-R}" width="${R * 2}" height="${R * 2}"
          preserveAspectRatio="xMidYMid slice" clip-path="url(#${uid}-${seq})"/>
        <circle cx="0" cy="0" r="${R}" fill="none" stroke="${color}" stroke-opacity=".9" stroke-width=".8"/>
      </g>` : fallback}
      <text x="${x.toFixed(1)}" y="${ty.toFixed(1)}" text-anchor="middle" font-size="${size.toFixed(2)}"
        fill="var(--ink)" stroke="#0d1a12" stroke-width="1.2"
        paint-order="stroke" stroke-linejoin="round">${esc(short)}${evt}</text></g>`;
  })).join('');

  return `<svg class="pitch" viewBox="0 0 100 100" role="img"
    aria-label="${esc(label ?? '陣型站位示意')}" style="width:100%;max-width:${w}px;height:auto">
    <rect x="0" y="0" width="100" height="100" rx="2" fill="#0d1a12"/>
    ${marks}${dots}</svg>`;
}

/* ── 兩隊對照條 ─────────────────────────
   每一列一個指標,主隊的條從中線往左長、客隊往右長,左右各一個數字。
   長度是「該列」內的相對值(每列各自 normalize)—— 不同列的單位不同,
   本來就不該共用一條軸;每列自己是一組完整的比較。

   顏色只做一件事:標示是哪一隊。誰比較好是用粗體 + ▲ 表示,不是用顏色 ——
   因為「名次」和「失球」是越低越好,用顏色表示好壞會跟隊伍顏色打架。
   配色由 build 時算好(見 scripts/lib/colour.mjs):兩隊同色系時會自動拉開,
   702 種對戰組合都通過色盲分離、一般視覺分離與對比檢查。 */
/* 歐冠的「賽前對比」要比哪幾項(2026-09-09,使用者要求的階段 A)。

   **這不是預測,是兩邊各自的現況並排。** 歐冠的勝率是另一層(階段 C 的跨聯賽 Elo,
   只給兩隊都有跨聯賽評分的場次),這張表刻意不碰它,原因:
   本站的域內模型是用聯賽調的,而且英超的 Elo 與西甲的 Elo 是**各自訓練**出來的,
   兩個 1650 不是同一把尺,直接相減就是編數字(鐵則二)。

   所以這裡只放**各自聯賽裡算出來的原始事實**:名次、場均得分、每場進失球、
   主客場、零封率。**一個模型輸出都不放** —— Elo、實力值、勝率一律不進這張表,
   放進去讀者就會拿兩把不同的尺相減,而那正是這一頁刻意不做的事。

   `pos` 直接讀欄位,不用陣列索引 —— 產物剛好是照積分排的,但那是巧合不是約定。

   抽成純函式是為了測得到:測試看不到 DOM,留在 view 裡就只能用正則掃原始碼。 */
export function uclCompareRows(h, a) {
  if (!h || !a) return [];
  const rate = (n, p) => (p > 0 ? n / p : null);
  /* **一場都還沒踢的時候,場均是「沒有」不是 0。** 積分榜的 ppg / avgGF 在 p=0 時給 0,
     照著印出來會變成「這一隊主場場均得分 0.00」—— 讀者會讀成「主場很爛」,
     而事實是**還沒踢過主場**。球季剛開始時這一定會遇到:實測 2026-27 第 1 輪,
     Como 1907 還沒踢過主場、RB Leipzig 還沒踢過客場,那一列印出 0.00 vs 0.00。
     這是「0 是一個看起來很像答案的數字」那條坑,`versus` 對 null 會印「—」。 */
  const per = (v, p) => (p > 0 ? v : null);
  return [
    { label: '聯賽名次', h: h.pos, a: a.pos, digits: 0, better: 'low', hint: '各自聯賽裡的名次' },
    { label: '場均得分', h: per(h.ppg, h.p), a: per(a.ppg, a.p), digits: 2, better: 'high' },
    { label: '每場進球', h: per(h.avgGF, h.p), a: per(a.avgGF, a.p), digits: 2, better: 'high' },
    { label: '每場失球', h: per(h.avgGA, h.p), a: per(a.avgGA, a.p), digits: 2, better: 'low' },
    /* 這一場是誰主誰客是已知的,所以比的是**會實際發生的那一半**:
       主隊的主場成績 vs 客隊的客場成績。比兩邊的全場平均會把主客場優勢洗掉。 */
    { label: '主場 / 客場 場均得分', h: per(h.home?.ppg, h.home?.p), a: per(a.away?.ppg, a.away?.p),
      digits: 2, better: 'high', hint: '主隊只算主場、客隊只算客場' },
    { label: '零封場次比例', h: rate(h.cleanSheets, h.p), a: rate(a.cleanSheets, a.p),
      digits: 0, unit: '%', better: 'high' },
  ].map(r => (r.unit === '%' ? { ...r, h: r.h == null ? null : r.h * 100, a: r.a == null ? null : r.a * 100 } : r));
}

export function versus(rows, { home, away, colors, note = null } = {}) {
  const cH = colors?.home ?? '#00ff85', cA = colors?.away ?? '#04f5ff';
  const swatch = c => `<span style="display:inline-block;width:10px;height:10px;border-radius:2px;
    background:${c};vertical-align:-1px"></span>`;

  const line = r => {
    const { label, h, a, unit = '', digits = 2, better = 'high', hint = '' } = r;
    const has = h !== null && h !== undefined && a !== null && a !== undefined;
    /* 條長代表的是「這一列誰比較好」,不是數值大小。
       「越低越好」的項目(名次、失球)要取倒數,否則第 16 名的條會比第 5 名長 ——
       圖形會跟旁邊的 ▲ 互相矛盾,那比沒有圖還糟。

       倒數有一個會爆掉的情況:值是 0(例如「傷停佔上場時間 0%」)。
       1/0 會變成無限大,於是 0 那一邊畫滿、另一邊只剩一根針 ——
       方向雖然對,比例卻荒謬。所以分母加一個跟資料同量級的緩衝 eps,
       讓 0 仍然明顯較好、但不會壓成一根針。 */
    const w = v => {
      if (better !== 'low') return Math.abs(v);
      const eps = (Math.max(Math.abs(h ?? 0), Math.abs(a ?? 0)) || 1) * 0.08;
      return 1 / (Math.abs(v) + eps);
    };
    const max = has ? Math.max(w(h), w(a)) || 1 : 1;
    // 下限拉到 6%:條太短會看不出是「短」還是「沒有資料」
    const pct = v => (has ? Math.max(6, (w(v) / max) * 100) : 0);
    const win = !has ? null : better === 'high' ? (h > a ? 'h' : h < a ? 'a' : null)
      : (h < a ? 'h' : h > a ? 'a' : null);
    const val = (v, side) => {
      if (v === null || v === undefined) return '<span class="dim">—</span>';
      const s = fx(v, digits) + unit;
      return win === side ? `<b>${s} <span class="vs-win" title="這一項較佳">▲</span></b>` : s;
    };
    const tip = side => esc(`${side === 'h' ? name(home) : name(away)}・${label}`
      + `:${side === 'h' ? fx(h, digits) : fx(a, digits)}${unit}`
      + (better === 'low' ? '(越低越好)' : ''));
    // 條的外側是圓角、貼中線的一端是方的 —— 兩條加起來才像從同一條基線長出去
    return `<div class="vs-row">
      <div class="vs-val right">${val(h, 'h')}</div>
      <div class="vs-track left"><span class="vs-bar" style="width:${pct(h)}%;background:${cH}" title="${tip('h')}"></span></div>
      <div class="vs-label">${esc(label)}${better === 'low' ? '<span class="vs-dir" title="這一項越低越好">↓</span>' : ''}
        ${hint ? `<span class="tiny dim">${esc(hint)}</span>` : ''}</div>
      <div class="vs-track right"><span class="vs-bar" style="width:${pct(a)}%;background:${cA}" title="${tip('a')}"></span></div>
      <div class="vs-val left">${val(a, 'a')}</div>
    </div>`;
  };

  return `<div class="vs">
    <div class="vs-head">
      <div class="vs-team">${swatch(cH)} <b>${esc(name(home))}</b></div>
      <div class="tiny dim">▲ = 該項較佳・<span class="vs-dir">↓</span> = 越低越好</div>
      <div class="vs-team right"><b>${esc(name(away))}</b> ${swatch(cA)}</div>
    </div>
    ${rows.map(line).join('')}
    ${note ? `<div class="tiny dim" style="margin-top:10px">${note}</div>` : ''}
  </div>`;
}

/* ── 賽前缺陣名單(傷停)───────────────────
   英冠 2026-10-31 起(FotMob matchDetails 的 lineup.unavailable,開賽前 24 小時內每場抓一次;產物 unavailable.json)。
   單場頁與球隊頁共用這一支 —— 各寫一份的話,改了一邊另一邊會悄悄過期。
   list 是 null 代表上游這一場沒給這一隊的名單(不知道),[] 代表名單上沒有人(上游說沒人缺陣):兩句話不同。
   類型與回歸時間只印 build 翻過的(typeZh / returnZh),沒翻的照原文印 —— 沒見過的寫法不猜。 */
export function absenceRows(list) {
  if (list == null) return '<div class="dim small">這一場上游沒有給這一隊的缺陣名單。</div>';
  if (!list.length) return '<div class="dim small">賽前名單上沒有人缺陣。</div>';
  return list.map(p => {
    const doubt = p.expectedReturn === 'Doubtful';
    const what = p.typeZh ?? p.type ?? '原因不明';
    const back = p.returnZh ?? p.expectedReturn ?? '';
    return `<div class="stat-line">
      <span class="small">${esc(p.name ?? '—')}${p.season ? ` <span class="tiny dim">本季 ${p.season.matches} 場・${p.season.minutes} 分鐘</span>` : ' <span class="tiny dim">本季還沒出賽</span>'}</span>
      <span class="small"><span class="pill ${doubt ? 'warn' : 'bad'} tiny">${esc(what)}</span> <span class="tiny dim">${esc(back)}</span></span>
    </div>`;
  }).join('');
}
export const absenceNote = e => `FotMob 賽前缺陣名單,${kickoffLocal(e.fetchedAt)} 抓的(開賽前 24 小時內每一場抓一次)。`
  /* 聯賽名從目前聯賽讀(2026-11-19 德義法接上之前這裡寫死「英冠」,德甲頁就印著英冠) */
  + `單一來源 —— ${LEAGUES[league()]?.zh ?? '這個聯賽'}沒有第二份傷停可以核對;「出賽成疑」的人不一定缺陣。`;

/* 「暫定」比分的說明(2026-12-05):原本三個地方寫死「FotMob 的比分」,FotMob 12-02 起 401 之後補比分的換成
   football-data.org —— 寫死來源是「寫死的不是聯賽名,是資料來源」那條坑。照產物的 scoreSource 講。 */
const PROV_SRC = { fotmob: 'FotMob', 'football-data.org': 'football-data.org' };
export const provisionalTitle = f => `${PROV_SRC[f?.scoreSource] ?? '即時來源'} 的比分;社群賽果檔還沒到,到了會逐場核對`;
