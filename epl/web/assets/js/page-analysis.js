import * as C from './core.js?v=f4350209';
import { matchCardSpec, shareCard } from './share-card.js?v=0157ec35';

const app = document.getElementById('app');

try {
  /* 球員讀 players-list(2026-09-27,A6 第二段):這一頁只用 code / sportmonksId → 頭貼、關鍵球員的幾個數字、傷停,
     整份 players.json(1.2 MB)沒有地方用。形狀同名同層,下面的 playerEntries / squadCard / squadHtml 一個字沒改。 */
  /* 單場頁的摘要(2026-09-27):
     - 名冊讀 overview.json 的 teams(隊碼 / 名字 / 隊徽 / 隊色 / Elo,就是這一頁用到的),不再整載 teams.json(385 KB,
       matchStats 一隊 12 KB 這裡沒有地方用);兩隊的戰術從 tactics.json 拿(跟 teams[].tactics 是同一份,逐字相同)。
     - 官方逐場資料只讀索引 official.json,這一場的本體(先發 / 進球 / 時間軸)另外 loadFrom 一檔(official/{HOME}-{AWAY})。
     - 即時快照讀 live-lite.json(live.json 去掉每場 41 KB 的 advanced —— 那是實時頁報告抽屜用的,這一頁只用 sides 的先發與場上數據):
       646 KB → 兩百多 KB;即時面板之後照舊走 feed(C.liveFeeds)覆蓋。 */
  const data = await C.load('meta', 'clubs', 'overview', 'fixtures', 'players-list', 'tactics', 'reports', 'experts', 'lineups', 'live-lite', 'shapes', 'official', 'form', 'news');
  const { meta, clubs, overview, fixtures, 'players-list': players, tactics, reports, experts, lineups, 'live-lite': live, shapes, official, form } = data;
  const teams = overview?.teams ?? [];
  /* 賽前缺陣名單:只有 meta.unavailable 有值的聯賽(英冠、德義法)才去載,其他聯賽不發這個請求 */
  const unavail = meta.unavailable ? (await C.loadFrom(C.league(), ['unavailable'])).data.unavailable ?? null : null;
  C.registerTeams(clubs); C.registerTeams(teams);
  C.nav();
  /* 完整版(renderMatch)吃的是英超才有的東西:FPL 球員欄位、傷停、預估先發、官方事件。
     以前用 `edition === 'basic'` 判斷,英冠沒有 edition → 走了英超那條路 → 已完賽場次一律炸在
     `p.xgHome`(英冠沒有賽前快照也沒有 postFit)。「不是西甲」不等於「是英超」,照註冊表問。 */
  const basic = C.league() !== 'pl';

  const teamBy = new Map(teams.map(t => [t.code, t]));
  const tacBy = new Map(tactics.map(t => [t.code, t]));
  const preArticleFor = f => analysis.pre[C.pairKey(f)] ?? null;   // 附加賽帶日期,跟聯賽那一場分開
  const reportKey = C.reportKey;   // 「季|主|客」;附加賽帶 pair(主|客|日期)—— 跟 build 同一把鍵,寫在 core.js
  const postArticleFor = f => analysis.post[reportKey(f)] ?? null;
  /* 賽後報告本體 2026-09-26 起是逐場檔(本季與往季同一條路):`reports.json` 只剩索引
     (`index`:「季|主|客」→ 場次 id),點開這一場才載那一個檔。整份內嵌時這一頁與首頁各揹 3.2 MB,
     而這一頁只用其中一場。載入器在 core.js(賽程表的速覽抽屜也用同一支)。 */
  const loadReport = f => C.loadMatchReport(reports, f);
  const expertsFor = f => experts.matches[reportKey(f)] ?? [];
  // 這幾個會在 renderMatch 裡用到,必須在呼叫點之前就初始化好 —— 放在下面的
  // 函式區只會撞上 TDZ(函式宣告會提升,const 不會)
  // 西甲賽後報告使用 SportMonks providerId；英超與球員頁使用網站 code。
  // 同一份索引收兩個鍵，避免賽後球員頭貼／詳情因來源 ID 不同而斷線。
  const playerEntries = players.flatMap(x => [
    ...(x.code != null ? [[String(x.code), x]] : []),
    ...(x.sportmonksId != null ? [[String(x.sportmonksId), x]] : []),
  ]);
  const photoByCode = new Map(playerEntries.map(([code, x]) => [code, x.photo ?? null]));
  const playerByCode = new Map(playerEntries);
  const photoOf = code => photoByCode.get(code) ?? null;
  /* 比賽事件與本場最佳的頭貼走 core.js 的註冊表(那幾塊在 core.js 裡,沒辦法用 photoOf)。
     兩份是同一批資料,只是一份用傳的、一份用註冊的。 */
  C.registerPlayerPhotos(photoByCode);

  // 網址可以用 ?id=(跟賽程頁一致)或 ?home=&away=(人看得懂,可以直接手打)
  const id = C.qs('id');
  const hq = C.qs('home'), aq = C.qs('away');
  const target = id ? fixtures.find(f => f.id === id)
    : hq && aq ? fixtures.find(f => f.home === hq && f.away === aq) : null;
  /* 這一場的逐場包(2027-01-02):AI 文章、歷來交手、勝率曲線、比分機率格原本是四份整季的檔(約 580 KB),這一頁只用一場。
     包裡維持四份原本的形狀、只留這一場的鍵,所以下面的查法都沒變;往季的場次沒有包,四樣本來就查不到。 */
  const pack = target
    ? (await C.loadFrom(C.league(), [`match-pack/${target.id}`]).catch(() => null))?.data[`match-pack/${target.id}`] ?? {} : {};
  const analysis = pack.analysis ?? { pre: {}, post: {} };
  const h2h = pack.h2h ?? {};
  {
    // 比分機率格掛回 prediction.grid / postFit.grid(2026-09-30 起 fixtures.json 不帶);沒有就不畫熱圖
    const g = target && pack['fixture-grids']?.[target.id];
    if (g?.prediction && target.prediction) target.prediction.grid = g.prediction;
    if (g?.postFit && target.postFit) target.postFit.grid = g.postFit;
  }
  /* 往季的場次**不在 `fixtures` 裡**(那一份只有本季),但 2026-09-16 起它們有賽後報告。
     索引在 `reports.archive.ids`(只有 id —— 報告本身是 `match-reports/{季}/{id}.json`
     逐場檔,點開這一場才載;整份內嵌的話首頁會從 1.6 MB 變成二十幾 MB)。
     不在索引裡的 id 才是真的沒有這一場,那時候才導回賽程表。 */
  const archivedId = !target && id && (reports.archive?.ids ?? []).includes(id) ? id : null;
  /* 這一場的官方本體(正式先發、進球、牌與換人):索引說有(body)才載那一檔;讀不到就當沒有(跟以前「official 沒這一場」同一個意思)。
     舊產物(還沒拆檔)的索引項就是本體本身,照用。 */
  const officialRec = await (async () => {
    if (!target) return null;
    const idx = official?.matches?.[`${target.home}|${target.away}`] ?? null;
    if (!idx?.body) return idx;
    const name = `official/${target.home}-${target.away}`;
    try { return (await C.loadFrom(C.league(), [name])).data[name] ?? null; } catch { return null; }
  })();

  /* 這一頁只處理「一場比賽」。沒指定是哪一場就導回賽程表 ——
     以前這裡有自己的列表,但它是賽程表的子集(只有未開賽且有文章的場次,
     還沒有篩選),兩個入口只會讓人猶豫該點哪一個。 */
  if (target) await renderMatch(target);
  else if (archivedId) await renderArchivedMatch(archivedId);
  else location.replace(C.link('index'));

  /* ── 單場分析 ────────────────────────────── */
  async function renderMatch(f) {
    if (basic) { await renderBasicMatch(f); return; }
    /* 兩個不同的東西,以前混在同一個欄位裡:
       - `pre` 是**真的賽前機率**:未賽 = 目前模型,已賽 = 開賽前凍結的快照,
         拿不到就是 null。只有它有資格出現在「賽前 → 市場 → 賽後」那一節。
       - `p` 是拿來畫「模型怎麼看」的完整那一組。已賽時它是**事後擬合**的
         (模型擬合資料含本場結果),所以下面會標明它不是當時的預測。 */
    const pre = f.prediction;
    const p = f.postFit ?? f.prediction;
    /* 頁首那一組(2026-11-22):已賽時**只能是賽前快照**。原本畫的是 `p`(已賽 = 事後擬合,含本場結果),
       旁邊卻寫「賽前模型預期」「以上是賽前的機率,沒有事後修改」—— NEW–ARS 頁首 20 / 24 / 55%、
       下面「01・賽前模型」19 / 24 / 57%,同一頁兩組「賽前」,而頁首那一組其實是事後的。
       沒有快照的已賽場次照舊畫 `p`,但字要講它是事後擬合。 */
    const headP = f.played ? (pre ?? p) : p;
    const headIsPre = !f.played || !!pre;
    const preArt = preArticleFor(f);
    const postArt = postArticleFor(f);
    const postReport = await loadReport(f);
    const expertRows = expertsFor(f);
    const H = teamBy.get(f.home), A = teamBy.get(f.away);
    const th = tacBy.get(f.home), ta = tacBy.get(f.away);
    const rec = h2h[[f.home, f.away].sort().join('|')] ?? null;
    const state = C.scheduleState(f);

    const cmp = (label, hv, av, d = 2, better = 'high') => {
      const win = hv === null || av === null ? null : better === 'high' ? (hv > av ? 'h' : hv < av ? 'a' : null)
        : (hv < av ? 'h' : hv > av ? 'a' : null);
      const mark = side => (win === side ? 'style="color:var(--accent)"' : '');
      return `<div class="stat-line"><b class="mono" ${mark('h')}>${C.fx(hv, d)}</b>
        <span class="small muted">${label}</span><b class="mono" ${mark('a')}>${C.fx(av, d)}</b></div>`;
    };

    /* 頁首的聯賽名一律從註冊表讀。**這裡原本寫死「西甲」** —— 而這條分支是
       「不是英超」的那一條,所以英冠與德甲的每一個單場頁都印著「西甲 2026-27」,
       而畫面其他地方完全正常。這是「前端把聯賽的事實寫死」的又一次,
       只是寫死的既不是數字也不是能力,是**聯賽自己的名字**。 */
    app.innerHTML = `
    <div class="page-head">
      <a class="small dim" href="${C.link('index')}">← 回積分與賽程</a>
      <h1 style="margin-top:6px">${C.teamLink(f.home)} <span class="dim">vs</span> ${C.teamLink(f.away)}</h1>
      <p>${f.season} 賽季第 ${f.round} 輪・${C.kickoffLocal(f.kickoff)}(${C.tzName()})</p>
      ${C.stampRow([
        C.stamp('勝率與預期進球', { iso: meta.builtAt, kind: 'daily', note: '每次 build 重算' }),
        C.stamp(`${meta.lastSeason} 全季統計`, { kind: 'season', note: '戰術指標與關鍵球員來自上季' }),
        preArt ? C.stamp('賽前本文', { iso: meta.builtAt, kind: 'daily', note: preArt.source === 'llm' ? 'AI 撰寫,數字經過驗證' : '由統計結果自動生成' }) : null,
        postArt ? C.stamp('賽後本文', { iso: meta.builtAt, kind: 'daily', note: postArt.source === 'llm' ? 'AI 撰寫,數字經過驗證' : '由統計結果自動生成' }) : null,
        expertRows.length ? C.stamp(`真人觀點 ${expertRows.length} 筆`, { iso: experts.updatedAt, kind: 'manual', note: '具名來源,人工核對後才發布' }) : null,
      ])}
    </div>

    ${/* 已完賽的場次也會走到這一頁(實時戰況頁的每張比賽卡都連過來)。
         那時候大字要放真的比分,不是賽前的預期進球 —— 而且「開賽後 90 小時」
         這種文字對一場三天前踢完的比賽毫無意義。 */ ''}
    <div class="card">
      <div class="scoreline" style="margin:4px 0 14px">
        <div class="side">${C.badge(f.home, 'big')}<b>${C.teamLink(f.home)}</b></div>
        ${/* 有 id 才補得進去:賽程還沒把這場記成 played 時(社群賽果檔以天為單位),
              大字會是**賽前預期進球**,而比賽已經踢完了 —— 使用者回報的
              「比賽完後只剩賽前分析」就是這個畫面。即時快照回來時由 renderLive 蓋掉。 */''}
        <div class="sc" id="headScore" style="font-size:20px">${f.played
          ? `${f.fh} <span class="dim">:</span> ${f.fa}`
          : `${headP.xgHome} <span class="dim">:</span> ${headP.xgAway}`}</div>
        <div class="side away">${C.badge(f.away, 'big')}<b>${C.teamLink(f.away)}</b></div>
      </div>
      <div class="center small dim" id="headNote" style="margin-bottom:10px">${f.played
        ? (headIsPre ? `最終比分・賽前模型預期 ${headP.xgHome ?? '—'} : ${headP.xgAway ?? '—'}` : `最終比分・目前模型(事後擬合)預期 ${headP.xgHome} : ${headP.xgAway}`)
        : '模型預期進球'}</div>
      ${C.probBar(headP)}
      <div class="row small dim" style="justify-content:space-between;margin-top:6px">
        <span>主勝 ${C.pct(headP.home, 0)}</span><span>和局 ${C.pct(headP.draw, 0)}</span><span>客勝 ${C.pct(headP.away, 0)}</span></div>
      <div class="tiny dim center" style="margin-top:6px">${!f.played ? ''
        : headIsPre ? '以上是開賽前凍結的機率,沒有事後修改'
        : '這一場沒有保存賽前快照 —— 以上是目前模型的事後擬合(含本場結果),不是當時的預測'}</div>
      <div class="spread" style="margin-top:14px">
        <span class="small">${f.played ? (() => {
          const ZH = { home: '主勝', draw: '和局', away: '客勝' };
          const real = f.fh > f.fa ? 'home' : f.fh === f.fa ? 'draw' : 'away';
          const pick = [['home', p.home], ['draw', p.draw], ['away', p.away]].sort((x, y) => y[1] - x[1])[0];
          return pick[0] === real
            ? `<span class="pill accent tiny">模型命中${ZH[real]} ${C.pct(p[real], 0)}</span>`
            : `<span class="pill tiny">模型失準・給${ZH[real]} ${C.pct(p[real], 0)}</span>`;
        })() : state.phase === 'upcoming'
          ? `開賽倒數 ${C.countdown(f.kickoff)}`
          : `<span class="pill warn tiny" id="headPhase">${C.elapsedText(state.elapsed)}</span>`}</span>
        ${/* 實時戰況 2026-11-07 併進聯賽頁(每個聯賽都有,沒有即時來源的照樣有依賽程推的進行中與開賽倒數),
              所以不用再問 closedPage(…'live') —— 連到聯賽頁的「比賽現況」那一區。 */''}
        <span class="head-acts">${f.played
          ? `<a class="pill info tiny" href="#panel-post" data-view="post">看賽後分析 ↓</a>`
          : `<a class="pill info tiny" href="${C.link('index')}#live">看本輪比賽現況 →</a>`}
        <button class="pill" type="button" id="shareCardBtn">分享圖卡</button></span>
      </div>
      <div class="tiny dim" id="shareMsg" aria-live="polite" style="text-align:right"></div>
    </div>

    ${/* **比賽進行中也要看得到事件。** 時間軸原本只畫在 f.played 的賽後分頁裡,
          而 fixtures.json 的 played 要等 openfootball 更新(它比官方慢好幾個小時) ——
          結果是:官方那邊早就有進球、牌與換人了,畫面上一片空白。
          所以 played 還是 false、但官方已經有事件時,把時間軸提到分頁之前直接顯示。 */''}
    ${!f.played ? `<div id="livePanel"></div>` + goalsCard(f, { live: true }) + probCurveCard(f) : ''}

    ${C.tabs([
      ...(f.played ? [{ key: 'compare', label: '綜合對比', extra: ' aria-controls="panel-compare"' }] : []),
      { key: 'pre', label: '賽前分析', extra: ' aria-controls="panel-pre"' },
      ...(f.played ? [{ key: 'post', label: '賽後分析', extra: ' aria-controls="panel-post"' }] : []),
    ], null, { attr: 'data-view', cls: 'analysis-switch', itemCls: 'analysis-tab', id: 'analysis-views', label: '分析階段' }).replace(/<\/div>$/, '')}
    </div>

    ${f.played ? `<section class="analysis-panel" id="panel-compare" role="tabpanel">
      ${phaseComparison(f, postReport, pre)}
    </section>` : ''}

    <section class="analysis-panel" id="panel-pre" role="tabpanel">
    ${/* 未賽的場次:外電與專家觀點放賽前分頁(2026-09-03)。賽前才是外電最有用的時候
         (轉會、傷停、教練談話),原本只掛在已完賽面板裡。已完賽的照舊在賽後分頁,不重複畫。 */''}
    ${articleCard(preArt, '賽前觀察', 'pre')}

    ${f.postFit ? `<div class="note warn" style="margin-top:12px"><b>這一場已經踢完,下面這組機率是「目前模型」的看法,不是當時的賽前預測。</b>
      模型擬合的資料<b>含本場結果</b>(Elo 更是逐場更新的),所以它偏向已經發生的那個結果 ——
      不能拿它說「模型早就看好了」。${pre
        ? `本場真正的賽前機率(開賽前凍結的快照)是
          <b class="mono">${C.pct(pre.home, 0)} / ${C.pct(pre.draw, 0)} / ${C.pct(pre.away, 0)}</b>,
          在<a href="#panel-compare" data-view="compare">綜合對比</a>那一頁。`
        : '本場<b>沒有</b>賽前機率快照 —— 開賽前沒有抓到即時樣本,那個數字就是不存在,本站不補。'}</div>` : ''}

    <div class="section"><h2>模型預測</h2>
      <span class="hint">${f.postFit ? '目前模型・非賽前預測' : '兩套方法交叉驗證'}</span></div>
    <div class="card">
      <div class="stat-line"><span class="small">Dixon-Coles Poisson(看進失球的量)</span>
        <span class="mono small">${C.pct(p.poisson.home, 0)} / ${C.pct(p.poisson.draw, 0)} / ${C.pct(p.poisson.away, 0)}</span></div>
      <div class="stat-line"><span class="small">Elo 實力評分(看贏球的結果)</span>
        <span class="mono small">${C.pct(p.elo.home, 0)} / ${C.pct(p.elo.draw, 0)} / ${C.pct(p.elo.away, 0)}</span></div>
      <div class="stat-line"><span class="small"><b>取平均(本站採用)</b></span>
        <span class="mono small"><b>${C.pct(p.home, 0)} / ${C.pct(p.draw, 0)} / ${C.pct(p.away, 0)}</b></span></div>
      <div class="tiny dim" style="margin-top:8px">
        為什麼取平均:${meta.model.backtest.available
          ? `回測 ${meta.model.backtest.games} 場,平均後的 RPS ${meta.model.backtest.rps} 比單獨使用任一個都低。`
          : '回測顯示兩者平均最穩。'}
        <a href="${C.link('model')}">看完整驗證 →</a></div>
    </div>

    <div class="section"><h2>專業市場機率</h2>
      <span class="hint">去除莊家水錢後的三向市場共識</span></div>
    ${professionalMarketCard(f, p)}
    ${f.market ? marketNote(f, p) : ''}

    <div class="grid g2" style="margin-top:16px">
      <div class="card"><h3>其他機率</h3>
        <div class="stat-line"><span class="small">大於 2.5 球</span><b class="mono">${C.pct(p.over25)}</b></div>
        <div class="stat-line"><span class="small">雙方都進球</span><b class="mono">${C.pct(p.btts ?? 0)}</b></div>
        <div class="stat-line"><span class="small">${C.name(f.home)} 零封</span><b class="mono">${C.pct(p.csHome)}</b></div>
        <div class="stat-line"><span class="small">${C.name(f.away)} 零封</span><b class="mono">${C.pct(p.csAway)}</b></div>
        <div class="small dim" style="margin-top:10px">最可能比分
          ${(p.topScores ?? []).map(s => `<span class="pill">${s.s} <span class="dim">·</span> ${C.pct(s.p, 0)}</span>`).join(' ')}</div>
      </div>
      <div class="card"><h3>數據對比</h3>
        ${C.versus([
          { label: 'Elo 實力評分', h: H.elo, a: A.elo, digits: 0 },
          { label: '上季聯賽名次', h: H.lastSeason?.pos ?? null, a: A.lastSeason?.pos ?? null, digits: 0, better: 'low' },
          { label: '上季場均勝點', h: H.lastSeason?.ppg ?? null, a: A.lastSeason?.ppg ?? null },
          { label: '每場期望進球', h: th?.attack.xG90 ?? null, a: ta?.attack.xG90 ?? null, hint: 'xG' },
          { label: '每場期望失球', h: th?.defence.xGA90 ?? null, a: ta?.defence.xGA90 ?? null, hint: 'xGA', better: 'low' },
          { label: '領先守成率', h: th?.resilience.leadHoldPct ?? null, a: ta?.resilience.leadHoldPct ?? null, digits: 1, unit: '%' },
          { label: '落後翻盤率', h: th?.resilience.trailRescuePct ?? null, a: ta?.resilience.trailRescuePct ?? null, digits: 1, unit: '%' },
        ], {
          home: f.home, away: f.away, colors: f.colors,
          note: `<b>條長代表「這一列誰比較好」,不是數值大小</b> ——
            標了 <span class="vs-dir">↓</span> 的項目(名次、失球)越低越好,條長會取倒數,
            否則第 16 名的條會比第 5 名長,圖形反而跟 ▲ 打架。實際數值就在條的外側。
            每一列各自比較,不共用同一條軸(單位本來就不同)。
            ${sameHue(f) ? '' : `<br><b>${C.name(f.away)}這一邊沒有用它的主色</b> ——
              兩隊主色太接近(英超九隊是紅的、六隊是深藍的),同色系會讓圖表等於沒有顏色,
              所以自動換成可分辨的替代色。隊名、色塊與左右位置才是識別依據。`}
            ${promoted(f).length ? `<br>${promoted(f).join('、')} 是升班馬,沒有上季英超資料,所以那幾列是空的 ——
              模型改用「聯盟後段先驗」估計其實力,不確定性比其他球隊大。` : ''}`,
        })}
      </div>
    </div>

    ${lineupSection(f)}

    ${formSection(f)}

    ${p.grid ? `<div class="section"><h2>比分機率分佈</h2><span class="hint">顏色越亮代表越可能</span></div>
      <div class="card">${C.scoreHeat(p.grid, f.home, f.away)}</div>` : ''}

    ${!(th && ta) ? `<div class="note" style="margin-top:16px">
      ${promoted(f).join('、')} 沒有上季英超的全季統計,因此無法做戰術風格對比。
      等本季累積足夠場次後,這一段會自動出現。</div>` : ''}
    ${th && ta ? `<div class="section"><h2>戰術風格對比</h2><span class="hint">上季全季統計的百分位</span></div>
      <div class="card">
        ${/* 雷達圖跟上面的對照條用同一組隊色,兩張圖才對得起來 */ ''}
        ${C.radar([
          { name: C.name(f.home), color: f.colors?.home ?? '#00ff85', values: th.radar },
          { name: C.name(f.away), color: f.colors?.away ?? '#04f5ff', values: ta.radar },
        ], { size: 340 })}
        <div class="stat-line" style="margin-top:10px"><span class="small">${C.teamCell(f.home, { link: false })}</span>
          <span class="row tiny" style="gap:5px">${th.tags.slice(0, 3).map(t => `<span class="pill accent">${C.esc(t)}</span>`).join('')}
            <span class="mono dim">${th.formation.label}</span></span></div>
        <div class="stat-line"><span class="small">${C.teamCell(f.away, { link: false })}</span>
          <span class="row tiny" style="gap:5px">${ta.tags.slice(0, 3).map(t => `<span class="pill info">${C.esc(t)}</span>`).join('')}
            <span class="mono dim">${ta.formation.label}</span></span></div>
        <div class="tiny dim" style="margin-top:6px">標籤是上季全季統計歸納出的風格,右側為平均站位。</div>
      </div>` : ''}


    <div class="grid g2" style="margin-top:16px">
      <div class="card"><h3>歷來交手</h3><div class="tiny dim" style="margin:-4px 0 8px">涵蓋 ${meta.h2hSeasons?.length ?? 0} 個賽季(${C.esc(meta.h2hSeasons?.[0] ?? "?")} 起)</div>${h2hHtml(f, rec)}</div>
      <div class="card"><h3>關鍵球員(上季 xGI/90)</h3>
        <div class="grid g2">${squadHtml(f.home)}${squadHtml(f.away)}</div>
      </div>
    </div>

    ${/* 外電與專家觀點排在本站自己的內容之後(2026-11-12,使用者同意的順序:
         勝率 → 陣容 → 近況與傷停 → 比分分佈 → 外電 → 方法)。原本在分頁最上面,
         讀者點進單場頁先看到的是一長串機器比對的外電標題,模型預測要捲過它才到。
         已完賽的照舊在賽後分頁,不重複畫。 */''}
    ${!f.played ? opinionSections(f, expertRows) : ''}

    <div class="card" style="margin-top:16px">
      <h2>這份分析怎麼來的</h2>
      ${/* 2026-09-03 精簡(使用者:網頁上解釋文字過多)。
           **界線留著、方法論拿掉** —— 「文章的數字對不上就退回模板」那一段
           是做法不是界線,它屬於模型頁;這裡只留讀者當下需要知道的:
           來源、模型是什麼、以及它不知道什麼。 */''}
      <div class="small muted" style="display:grid;gap:6px">
        <div><b>模型:</b>${meta.model.type} ・
          <a href="${C.link('model')}">回測與校準</a></div>
        <div><b>不知道的事:</b>${meta.model.caveats[0]}</div>
        <div class="tiny dim">來源:${meta.sources.map(s => `<a href="${s.url}" target="_blank" rel="noopener">${s.name}</a>`).join('、')}
          ・基準日 ${meta.asOf}</div>
      </div>
    </div>
    </section>

    ${f.played ? `<section class="analysis-panel post-report-grid" id="panel-post" role="tabpanel">
      ${goalsCard(f)}
      ${probCurveCard(f)}
      ${opinionSections(f, expertRows)}
      ${articleCard(postArt, '賽後結論', 'post')}
      ${postReport ? C.matchReportCards(C.reportWithPlayerPhotos(postReport, players))
        : '<div class="note">這場尚未取得逐球員與實際 xG 資料，因此目前只能對照最終比分與賽前機率。</div>'}
    </section>` : ''}
    ${C.foot(meta)}`;
    /* 分享圖卡(N7):圖上的字串就是上面頁首印出來的那幾個(同一個 C.pct、同一組 headP),不另外算。 */
    document.getElementById('shareCardBtn')?.addEventListener('click', async () => {
      const msg = document.getElementById('shareMsg');
      const spec = matchCardSpec({
        home: C.name(f.home), away: C.name(f.away), homeCrest: H?.crest ?? null, awayCrest: A?.crest ?? null,
        sub: `${C.LEAGUES[C.league()]?.zh ?? ''} ${f.season}・第 ${f.round} 輪・${f.kickoff ? `${C.kickoffLocal(f.kickoff)}(${C.tzName()})` : C.dateFull(f.date)}`,   // 圖離開本站之後沒有人知道是哪個時區
        played: !!f.played, preFrozen: headIsPre,
        score: f.played ? `${f.fh} : ${f.fa}` : null,
        xg: headP?.xgHome != null && headP?.xgAway != null ? `${headP.xgHome} : ${headP.xgAway}` : null,
        probs: headP ? { home: C.pct(headP.home, 0), draw: C.pct(headP.draw, 0), away: C.pct(headP.away, 0) } : null,
      });
      if (!spec) { msg.textContent = '這一場沒有可以畫的數字。'; return; }
      msg.textContent = '產生中…';
      const how = await shareCard(spec, `${f.season}-${f.home}-${f.away}.png`);
      msg.textContent = { shared: '', cancelled: '', downloaded: '已下載圖檔', failed: '這個瀏覽器畫不出圖檔' }[how] ?? '';
    });

    setupAnalysisTabs(f.played ? 'compare' : 'pre');

    mountLivePanel(f);

    setupExpertPagers();
    C.bindPlayerLinks(document, code => playerByCode.get(code), { meta, mode: 'current' });
    C.startCountdowns();
  }

  /* ── 往季單場(2026-09-16)────────────────────
     上一季的賽後報告走逐場檔,這裡只畫**賽後**。

     為什麼不順便畫賽前那幾塊:`renderBasicMatch` 的對比、近五場、關鍵球員與戰術雷達
     吃的全是**今天**的資料(現在的 Elo、現在的近況、現在的名單)。把今天的數字擺在
     一場去年的比賽旁邊,每一個都是錯的,而畫面完全正常 —— 那正是本站最怕的那種謊。
     當時的賽前狀態本站沒有存,所以不假裝有,由畫面講出來(鐵則四)。

     卡片一律走 `C.matchReportCards`(三個聯賽、歐冠、盃賽同一套),不自己再畫一份。 */
  async function renderArchivedMatch(matchId) {
    app.innerHTML = '<div class="card"><div class="tiny dim">載入賽後報告中…</div></div>';
    const name = `match-reports/${reports.archive.season}/${matchId}`;
    /* 走 loadFrom 不是 load:load() 回的是資料本身、而且 404 會 throw ——
       往季逐場檔在單檔版裡本來就不存在(沒打包),那不是錯誤,要分得出來。
       盃賽單場頁載它的逐場檔也是這樣寫的。 */
    const { data, absent } = await C.loadFrom(C.league(), [name]);
    const rep0 = data?.[name] ?? null;
    if (!rep0) {
      /* 單檔版沒有打包逐場檔(一季十幾 MB,六個聯賽就上百)—— 跟盃賽單場頁同一句話。
         那不是壞掉,要講得出是哪一種,不然讀者會以為站壞了。 */
      app.innerHTML = `<div class="page-head"><a class="small dim" href="${C.link('index')}">← 回積分與賽程</a></div>
        <div class="card"><div class="note">${(absent ?? []).length
          ? '單檔版沒有打包往季的逐場賽後報告(一季十幾 MB);分頁版才有。'
          : '這一場的往季賽後報告讀不到。'}</div></div>`;
      return;
    }
    const rep = C.reportWithPlayerPhotos(rep0, players);
    const part = (keys, head, hint) => {
      const html = C.matchReportCards(rep, { order: keys }).trim();
      return html ? `<div class="section" style="margin-top:18px"><h2>${head}</h2>
        <span class="hint">${hint}</span></div>${html}` : '';
    };
    app.innerHTML = `
    <div class="page-head">
      <a class="small dim" href="${C.link('index')}">← 回積分與賽程</a>
      <h1 style="margin-top:6px">${C.teamLink(rep.home)} <span class="dim">vs</span> ${C.teamLink(rep.away)}</h1>
      <p>${C.esc(C.LEAGUES[C.league()]?.zh ?? '')} ${C.esc(rep.season)}${
        rep.round ? `・第 ${rep.round} 輪` : rep.stage ? `・${C.esc(rep.stage)}` : ''}・${rep.date ? C.dateFull(rep.date) : ''}
        <span class="pill tiny">往季</span></p>
    </div>
    <div class="card">
      <div class="scoreline" style="margin:4px 0 10px">
        <div class="side">${C.badge(rep.home, 'big')}<b>${C.teamLink(rep.home)}</b></div>
        <div class="sc" style="font-size:22px">${rep.hs} <span class="dim">:</span> ${rep.as}</div>
        <div class="side away">${C.badge(rep.away, 'big')}<b>${C.teamLink(rep.away)}</b></div>
      </div>
      <div class="center tiny dim">這是<b>往季</b>的一場比賽,只有賽後資料 ——
        本站沒有保存當時的賽前狀態(Elo、近況、名單都是會變的東西),所以不拿現在的數字冒充當時的賽前分析。</div>
    </div>
    ${part(['events'], '進球與比賽事件', '供應商回傳的完整事件時間軸')}
    ${part(['tactics'], '戰術', '由本場已核對數據自動生成,不是人寫的評論')}
    ${part(['lineups'], '陣容', '正式先發、陣型與站位')}
    ${part(['compare', 'teamStats', 'players', 'best'], '數據', '球隊統計與球員評分')}`;
    /* 球員名字可以點進球員頁(跟本季那兩條同一個呼叫)。往季離隊的人在站上沒有頁面,
       那時候 players.html 自己會講,不在這裡先擋掉 —— 擋掉的話讀者連名字都點不動,
       分不出「這個人沒有頁面」與「這一塊壞了」。 */
    C.bindPlayerLinks(document, code => playerByCode.get(code), { meta, mode: 'current' });
  }

  async function renderBasicMatch(f) {
    const report = await loadReport(f);
    // 賽後那七張卡現在分四段畫,頭貼只投影一次就好(每段各投影一次是白做工)
    const rep = report ? C.reportWithPlayerPhotos(report, players) : null;
    const expertRows = expertsFor(f);
    const lineup = officialRec;
    const H = teamBy.get(f.home), A = teamBy.get(f.away);
    const ht = tacBy.get(f.home), at = tacBy.get(f.away);   // teams[].tactics 跟 tactics.json 逐字相同,名冊那一份已經瘦身
    // 跟英超那一頁同一套:pre 是真的賽前機率,p 是拿來畫「模型怎麼看」的那一組
    const p = f.postFit ?? f.prediction;
    const rec = h2h[[f.home, f.away].sort().join('|')] ?? null;
    const val = (obj, path) => path.reduce((v, key) => v?.[key], obj) ?? null;
    const comparison = C.versus([
      { label: 'Elo', h: H?.elo ?? null, a: A?.elo ?? null, digits: 0 },
      { label: '上季名次', h: H?.lastSeason?.pos ?? null, a: A?.lastSeason?.pos ?? null, digits: 0, better: 'low' },
      { label: '場均勝點', h: H?.lastSeason?.ppg ?? null, a: A?.lastSeason?.ppg ?? null },
      { label: 'xG / 場', h: val(ht, ['attack', 'xG90']), a: val(at, ['attack', 'xG90']) },
      { label: 'xGA / 場', h: val(ht, ['defence', 'xGA90']), a: val(at, ['defence', 'xGA90']), better: 'low' },
      { label: '定位球 xG / 場', h: val(ht, ['setPieces', 'xG90']), a: val(at, ['setPieces', 'xG90']), digits: 3 },
    ], {
      home: f.home, away: f.away, colors: f.colors,
      note: `${meta.lastSeason} 球隊層級資料只供背景對比；下方賽後數字才是這一場的真實資料。`,
    });

    // 西甲初版沒有英超那種傷停／預估先發資料，但已經有模型、盤口、近況、
    // 交手、上季戰術與本季球員彙總。賽前頁把這些已核對欄位集中呈現，缺少的
    // 快照仍明確標示，不用賽後結果倒推。
    const recentCard = code => {
      const t = form?.teams?.[code];
      if (!t) return `<div class="card"><h3>${C.esc(C.name(code))} 近況</h3><div class="dim small">尚無近期資料</div></div>`;
      const runs = (t.recent ?? []).map(r => `<i class="frm ${r.res}" title="${C.esc(`${r.date}・${r.venue === 'H' ? '主' : '客'}場對 ${C.name(r.opp)}・${r.gf}-${r.ga}`)}">${r.res}</i>`).join('');
      return `<div class="card">
        <h3>${C.teamCell(code, { link: false })} 近況</h3>
        <div class="row" style="gap:8px;align-items:center;margin-bottom:8px">
          <span class="form-run">${runs || '<span class="dim small">—</span>'}</span>
          <span class="small dim">${t.summary?.w ?? 0}勝 ${t.summary?.d ?? 0}和 ${t.summary?.l ?? 0}負・進 ${t.summary?.gf ?? 0} 失 ${t.summary?.ga ?? 0}</span>
        </div>
        ${(t.recent ?? []).map(r => `<div class="stat-line">
          <span class="small dim mono">${C.dateFull(r.date)}</span>
          <span class="small">${r.venue === 'H' ? '主' : '客'} vs ${C.teamLink(r.opp)} <b class="mono">${r.gf}-${r.ga}</b></span></div>`).join('')}
        <div class="tiny dim" style="margin-top:8px">近五場資料只供賽前參照，不併入本站模型機率。</div>
      </div>`;
    };
    const recent = form?.teams?.[f.home] && form?.teams?.[f.away] ? `
      <div class="section" style="margin-top:18px"><h2>近期狀態</h2><span class="hint">近五場・不調整模型</span></div>
      <div class="card">${C.versus([
        { label: '近五戰場均勝點', h: form.teams[f.home].summary?.ppg, a: form.teams[f.away].summary?.ppg },
        { label: '近五戰進球', h: form.teams[f.home].summary?.gf, a: form.teams[f.away].summary?.gf, digits: 0 },
        { label: '近五戰失球', h: form.teams[f.home].summary?.ga, a: form.teams[f.away].summary?.ga, digits: 0, better: 'low' },
      ], { home: f.home, away: f.away, colors: f.colors, note: '近況是獨立參考欄位，沒有偷偷加權到上方機率。' })}</div>
      <div class="grid g2">${recentCard(f.home)}${recentCard(f.away)}</div>` : '';
    /* 賽前缺陣名單(英冠 2026-10-31 起;有 meta.unavailable 的聯賽才載)。
       未賽而還沒抓到:講什麼時候會抓,不留空殼;已完賽而沒抓過:整節不畫(那一場不是在接上之後踢的)。 */
    const ua = unavail?.fixtures?.[f.id];
    const unavailBlock = !unavail ? '' : ua ? `
      <div class="section" style="margin-top:18px"><h2>傷停</h2><span class="hint">FotMob 賽前缺陣名單・單一來源</span></div>
      <div class="grid g2">${[f.home, f.away].map(code => `<div class="card">
        <h3>${C.teamCell(code, { link: false })} 缺陣</h3>${C.absenceRows(code === f.home ? ua.home : ua.away)}</div>`).join('')}</div>
      <div class="tiny dim" style="margin-top:6px">${C.absenceNote(ua)}</div>`
      : f.played ? '' : `
      <div class="section" style="margin-top:18px"><h2>傷停</h2><span class="hint">FotMob 賽前缺陣名單・單一來源</span></div>
      <div class="note info">這一場的賽前缺陣名單還沒抓 —— 開賽前 ${unavail.windowH} 小時內的部署才抓(部署 12 小時一次),抓到之後出現在這裡。</div>`;
    /* 球員清單有兩種合法形狀(看 meta.players.source 分岔,跟球員頁同一個分法):Understat(西甲、德義法)是攤平的
       goals / assists / xGI;逐場累加(英冠)放在 stats 底下、沒有 xGI。2026-10-31 之前這張卡只讀前一種 ——
       英冠每一個人都印「0 球・0 助・xGI —」、排序也失效(Swansea 的 Josh Tymon 本季 2 助攻,卡上是 0),
       那是在畫面上編數字。逐場累加這一種的人沒有能點進去的球員頁鍵,所以不做成可點。 */
    const aggShape = meta.players?.source === 'match-aggregate';
    const sq = aggShape
      ? { g: x => x.stats?.goals ?? 0, a: x => x.stats?.goal_assist ?? 0, x2: x => x.stats?.expected_goals ?? null, x2Label: 'xG', tie: '助攻' }
      : { g: x => x.goals ?? 0, a: x => x.assists ?? 0, x2: x => x.xGI ?? null, x2Label: 'xGI', tie: 'xGI' };
    const squadCard = code => {
      const rows = players.filter(x => x.team === code && x.season === f.season && (x.minutes ?? 0) >= 90)
        .sort((a, b) => sq.g(b) - sq.g(a) || (aggShape ? sq.a(b) - sq.a(a) : (sq.x2(b) ?? 0) - (sq.x2(a) ?? 0))).slice(0, 5);
      return `<div class="card"><h3>${C.teamCell(code, { link: false })} 關鍵球員</h3>
        ${rows.length ? rows.map(x => `<div class="stat-line${aggShape ? '' : ' clickable'}"${aggShape ? '' : ` data-player-code="${C.esc(x.code ?? x.id)}" tabindex="0" role="button"`}>
          <span class="row small" style="gap:7px">${C.playerPhoto({ ...x, team: code }, 28)}<span>${C.esc(x.name)} <span class="dim tiny">${C.esc(x.posZh ?? (aggShape ? { G: '門將', D: '後衛', M: '中場', F: '前鋒' }[x.pos] ?? '' : ''))}</span></span></span>
          <span class="mono small">${sq.g(x)} 球・${sq.a(x)} 助・${sq.x2Label} ${C.fx(sq.x2(x), 2)}</span></div>`).join('')
          : '<div class="dim small">本季尚無足夠出場資料</div>'}
        <div class="tiny dim" style="margin-top:8px">${aggShape ? '' : '點擊球員可開啟完整資料;'}排序以本季進球,再以${sq.tie}輔助${aggShape ? '(xG 是逐射門加總,只算射門圖完整的場次)' : ''}。</div>
      </div>`;
    };
    const tacticsBlock = ht?.radar && at?.radar ? `
      <div class="section" style="margin-top:18px"><h2>戰術風格背景</h2><span class="hint">${meta.lastSeason} 整季資料</span></div>
      <div class="card">${C.radar([
        { name: C.name(f.home), color: f.colors?.home ?? '#00ff85', values: ht.radar },
        { name: C.name(f.away), color: f.colors?.away ?? '#04f5ff', values: at.radar },
      ], { size: 320 })}
        <div class="stat-line"><span>${C.teamCell(f.home, { link: false })}</span><span class="tiny">${(ht.tags ?? []).slice(0, 3).map(t => `<span class="pill accent">${C.esc(t)}</span>`).join(' ')} <span class="mono dim">${C.esc(ht.formation?.label ?? '—')}</span></span></div>
        <div class="stat-line"><span>${C.teamCell(f.away, { link: false })}</span><span class="tiny">${(at.tags ?? []).slice(0, 3).map(t => `<span class="pill info">${C.esc(t)}</span>`).join(' ')} <span class="mono dim">${C.esc(at.formation?.label ?? '—')}</span></span></div>
        <div class="tiny dim" style="margin-top:8px">雷達與定位球指標來自上季整季統計，作為賽前背景，不代表本場實際表現。</div>
      </div>` : '';
    /* 已賽場次的這一組是**事後擬合**的(模型擬合資料含本場結果),
       跟英超那一頁講同一句話 —— 不標的話讀者會以為是當時的預測。 */
    const postFitNote = f.postFit ? `<div class="note warn" style="margin-top:12px">
      <b>這一場已經踢完,下面這組機率是「目前模型」的看法,不是當時的賽前預測。</b>
      模型擬合的資料含本場結果(Elo 更是逐場更新的),所以它偏向已經發生的那個結果。
      ${f.prediction
        ? `本場真正的賽前機率(開賽前凍結的快照)是
          <b class="mono">${C.pct(f.prediction.home, 0)} / ${C.pct(f.prediction.draw, 0)} / ${C.pct(f.prediction.away, 0)}</b>,
          在綜合對比那一頁。`
        : '本場<b>沒有</b>賽前機率快照,那個數字就是不存在,本站不補。'}</div>` : '';
    const preForecast = p ? `${postFitNote}
      <div class="section"><h2>模型預測</h2><span class="hint">${f.postFit ? '目前模型・非賽前預測' : 'Dixon-Coles Poisson + Elo 平均'}</span></div>
      <div class="card">
        ${C.probBar(p)}
        <div class="row small dim" style="justify-content:space-between;margin-top:6px"><span>主勝 ${C.pct(p.home, 0)}</span><span>和局 ${C.pct(p.draw, 0)}</span><span>客勝 ${C.pct(p.away, 0)}</span></div>
        <div class="grid g2" style="margin-top:12px"><div class="stat-line"><span class="small">預期進球</span><b class="mono">${C.fx(p.xgHome, 2)} : ${C.fx(p.xgAway, 2)}</b></div><div class="stat-line"><span class="small">雙方進球</span><b class="mono">${C.pct(p.btts, 0)}</b></div><div class="stat-line"><span class="small">大於 2.5 球</span><b class="mono">${C.pct(p.over25, 0)}</b></div><div class="stat-line"><span class="small">零封</span><b class="mono">${C.pct(p.csHome, 0)} / ${C.pct(p.csAway, 0)}</b></div></div>
        <div class="small dim" style="margin-top:10px">最可能比分：${(p.topScores ?? []).slice(0, 4).map(s => `<span class="pill">${C.esc(s.s)}・${C.pct(s.p, 0)}</span>`).join(' ')}</div>
        <div class="tiny dim" style="margin-top:8px">預測在開賽前生成；完賽後不重新收斂成 100% 或回填結果。</div>
      </div>
      <div class="section"><h2>專業市場機率</h2><span class="hint">有盤口才顯示，未把市場當資金流向</span></div>
      ${professionalMarketCard(f, p)}${f.market ? marketNote(f, p) : ''}`
      : `<div class="note info"><b>本場沒有保存可驗證的賽前機率快照。</b>已完賽場次只保留正式比分；不使用賽後重建數字冒充當時的預測。</div>`;
    /* 比分機率分佈原本塞在「模型預測」那張卡裡面,英超是獨立一節 ——
       這一頁的欄位順序要跟英超一致,所以拉出來自成一節。沒有 grid 就整節不畫
       (已完賽的西甲場次沒有賽前快照,那不是缺欄位,是本來就沒有那份資料)。 */
    /* 賽後分頁的六段(比分在頁首,不在分頁裡)。使用者指定的順序:
         比分 → 進球/事件 → 外電 → 本站分析 → 戰術 → 陣容 → 數據
       每一段的標題**只有內容非空才畫** —— 標題單獨站在那裡等於告訴讀者
       「這裡壞了」,而實際上是這一場沒有那份資料(鐵則三)。
       賽後報告那七張卡由 core 的 order 參數挑,不複製一份出來排。 */
    const part = (keys, head, hint) => {
      const html = rep ? C.matchReportCards(rep, { order: keys }).trim() : '';
      return html ? `<div class="section" style="margin-top:18px"><h2>${head}</h2>
        <span class="hint">${hint}</span></div>${html}` : '';
    };
    const lineupBoards = [lineupCard(lineup, f, report),
      rep ? C.matchReportCards(rep, { order: ['lineups'] }).trim() : ''].filter(Boolean).join('\n');
    const post = {
      // goalsCard 是英超官方事件那一份,西甲目前沒有 —— 它自己會回空字串
      events: `${goalsCard(f)}${rep ? '' : backupGoalsCard(f)}${part(['events'], '進球與比賽事件', '供應商回傳的完整事件時間軸')}`,
      ours: probCurveCard(f),
      tactics: part(['tactics'], '戰術', '由本場已核對數據自動生成,不是人寫的評論'),
      lineups: lineupBoards ? `<div class="section" style="margin-top:18px"><h2>陣容</h2>
        <span class="hint">正式先發、陣型與站位</span></div>${lineupBoards}` : '',
      stats: rep ? part(['compare', 'teamStats', 'players', 'best'], '數據', '球隊統計與球員評分')
        : `<div class="section" style="margin-top:18px"><h2>數據</h2>
          <span class="hint">球隊統計與球員評分</span></div>${missingReportCard()}`,
    };
    const scoreGrid = p?.grid ? `
      <div class="section" style="margin-top:18px"><h2>比分機率分佈</h2><span class="hint">顏色越亮代表越可能</span></div>
      <div class="card">${C.scoreHeat(p.grid, f.home, f.away)}</div>` : '';

    app.innerHTML = `
    <div class="page-head">
      <a class="small dim" href="${C.link('index')}">← 回積分與賽程</a>
      <h1 style="margin-top:6px">${C.teamLink(f.home)} <span class="dim">vs</span> ${C.teamLink(f.away)}</h1>
      <p>${C.LEAGUES[C.league()]?.zh ?? ''} ${f.season}・第 ${f.round} 輪・${f.kickoff ? C.kickoffLocal(f.kickoff) : C.dateFull(f.date)}</p>
      ${C.stampRow([
        C.stamp('正式比分', { iso: meta.builtAt, kind: 'daily' }),
        report ? C.stamp('完整賽後資料', { iso: report.advanced?.fetchedAt, kind: 'season', note: '完賽後抓取一次並永久快取' }) : null,
      ])}
    </div>
    <div class="card">
      <div class="scoreline" style="margin:4px 0 10px">
        <div class="side">${C.badge(f.home, 'big')}<b>${C.teamLink(f.home)}</b></div>
        <div class="sc" id="headScore" style="font-size:22px">${f.played ? `${f.fh} <span class="dim">:</span> ${f.fa}`
          : f.provisional ? `${f.provisional.fh} <span class="dim">:</span> ${f.provisional.fa}` : '未開賽'}</div>
        <div class="side away">${C.badge(f.away, 'big')}<b>${C.teamLink(f.away)}</b></div>
      </div>
      ${!f.played && f.provisional ? `<div class="center" style="margin-bottom:6px"><span class="pill warn tiny">終場・暫定</span></div>` : ''}
      <div class="center tiny dim" id="headNote">${f.played
        ? '這場沒有保存可驗證的賽前機率快照，因此不拿賽後重建機率冒充賽前預測。'
        : f.provisional
          ? `暫定比分來自 ${C.esc(f.provisional.source)}(本站直播時顯示的同一來源);獨立賽果(openfootball/football-data)核對通過後才會進積分榜、模型與完整賽後資料。`
          : '賽前機率請回賽程頁查看。'}</div>
    </div>
    ${!f.played ? `<div id="livePanel"></div>` : ''}

    ${f.played ? `${C.tabs([
      { key: 'compare', label: '綜合對比', extra: ' aria-controls="panel-compare"' },
      { key: 'pre', label: '賽前分析', extra: ' aria-controls="panel-pre"' },
      { key: 'post', label: '賽後分析', extra: ' aria-controls="panel-post"' },
    ], null, { attr: 'data-view', cls: 'analysis-switch', itemCls: 'analysis-tab', id: 'analysis-views', label: '分析階段' }).replace(/<\/div>$/, '')}
    </div>` : ''}

    ${/* 三個分頁的欄位順序**照英超那一份排**(2026-09-01)。以前是各排各的,
          同一個站在兩個聯賽之間換頁會找不到同一個東西在哪。
          做不到的欄位就不畫,不留空殼:西甲的本站文章 2026-09-04 起有了(賽前 20 場、
          賽後每一場有報告的),沒有的場次 articleCard 自己回空字串;official 沒有進球事件
          (goalsCard 自己會回空字串)。 */''}
    ${f.played ? `<section class="analysis-panel" id="panel-compare" role="tabpanel">
      ${/* 跟英超共用同一個函式:有賽前快照就畫完整的比較,沒有它自己會說明
             為什麼不畫 —— 兩邊各寫一份的話,改了一邊另一邊會悄悄過期。 */''}
      ${phaseComparison(f, report, f.prediction)}
      <div class="section" style="margin-top:18px"><h2>球隊背景對比</h2><span class="hint">${meta.lastSeason} 整季資料</span></div>
      <div class="card">${comparison}</div>
    </section>` : ''}

    <section class="analysis-panel" id="panel-pre" role="tabpanel">
      <div class="section"><h2>賽前分析</h2><span class="hint">${meta.lastSeason} 球隊背景・不調整賽後結論</span></div>
      ${/* 本站文章(2026-09-04 起西甲也有):跟英超同一個 articleCard、同一個位置 */''}
      ${articleCard(preArticleFor(f), '賽前觀察', 'pre')}
      ${preForecast}
      <div class="card" style="margin-top:16px">${comparison}</div>
      ${scoreGrid}
      ${tacticsBlock}
      ${recent}
      ${unavailBlock}
      <div class="grid g2" style="margin-top:16px">
        <div class="card"><h3>歷來交手</h3>
          <div class="tiny dim" style="margin:-4px 0 8px">${meta.h2hSeasons?.[0] ?? ''} 起的可核對紀錄</div>
          ${h2hHtml(f, rec)}</div>
        <div class="card"><h3>賽前關鍵球員</h3>
          <div class="tiny dim" style="margin:-4px 0 8px">本季已取得的整季彙總</div>
          <div class="grid g2">${squadCard(f.home)}${squadCard(f.away)}</div></div>
      </div>
      ${/* 未賽場次的外電與專家觀點:排在本站自己的內容之後(同英超那一頁,2026-11-12) */''}
      ${!f.played ? opinionSections(f, expertRows) : ''}
      <div class="card" style="margin-top:16px">
        <h2>這份分析怎麼來的</h2>
        <div class="small muted" style="display:grid;gap:8px">
          <div><b>資料來源:</b>${meta.sources.map(s => `<a href="${s.url}" target="_blank" rel="noopener">${s.name}</a>`).join('、')}。
            基準日 ${meta.asOf},建置於 ${meta.builtAt.slice(0, 16).replace('T', ' ')} UTC。</div>
          <div><b>模型:</b>${meta.model.type}。<a href="${C.link('model')}">回測與校準結果</a>是公開的。</div>
          <div><b>不知道的事:</b>${meta.model.caveats[0]}</div>
        </div>
      </div>
    </section>

    ${/* 賽後分頁的順序是使用者指定的:比分 → 進球/事件 → 外電 → 本站分析 →
          戰術 → 陣容 → 數據。比分在頁首(分頁上方那張大卡),其餘依序在這裡。
          賽後報告那七張卡本來是綁死一串的,現在由 core 的 order 參數挑 ——
          不複製一份出來排,那樣改了一邊另一邊會悄悄過期。 */''}
    <section class="analysis-panel" id="panel-post" role="tabpanel">
      ${post.events}
      ${opinionSections(f, expertRows)}
      ${articleCard(postArticleFor(f), '賽後結論', 'post')}
      ${post.ours}
      ${post.tactics}
      ${post.lineups}
      ${post.stats}
    </section>
    ${C.foot(meta)}`;
    C.bindPlayerLinks(document, code => playerByCode.get(code), { meta, mode: 'current' });
    setupAnalysisTabs(f.played ? 'compare' : 'pre');
    setupExpertPagers();
    mountLivePanel(f);
  }

  function lineupCard(match, f, report = null) {
    if (!match?.home?.xi?.length || !match?.away?.xi?.length) return '';
    const sourceName = source => source === 'laliga.com' ? '西甲官方 LaLiga.com' : 'FotMob / enetpulse';
    const sourceHint = source => source === 'laliga.com'
      ? '官方公布的先發、替補、陣型與頭像；本站未補入第三方評分'
      : '官方先發、陣型、站位與完賽評分';
    // 正式先發的站位與下方賽後報告是不同資料集；把已核對的射手結果
    // 只讀地投影到這張戰術圖，避免下方有 ⚽、上方先發圖卻沒有的矛盾。
    const keyOf = name => String(name ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const scorerMap = code => {
      const exact = new Map(), surname = new Map();
      for (const player of [...(report?.sides?.[code]?.xi ?? []), ...(report?.sides?.[code]?.bench ?? [])]) {
        if (!player.goals) continue;
        const full = keyOf(player.name), last = full.split(' ').at(-1);
        if (full) exact.set(full, (exact.get(full) ?? 0) + player.goals);
        if (last) {
          const hit = surname.get(last) ?? { goals: 0, names: new Set() };
          hit.goals += player.goals;
          hit.names.add(full);
          surname.set(last, hit);
        }
      }
      return player => {
        const full = keyOf(player.name);
        const short = surname.get(full.split(' ').at(-1));
        return exact.get(full) ?? (short?.names.size === 1 ? short.goals : 0);
      };
    };
    const board = (sourceSide, code, reverseRows = false) => {
      const scoreOf = scorerMap(code);
      const withGoals = player => ({ ...player, goals: scoreOf(player) });
      const side = {
        ...sourceSide,
        xi: sourceSide.xi.map(withGoals),
        rows: sourceSide.rows?.map(row => row.map(withGoals)) ?? null,
      };
      const top = [...side.xi].filter(p => p.rating !== null && p.rating !== undefined)
        .sort((a, b) => b.rating - a.rating).slice(0, 3);
      return `<div class="card">
        <div class="spread" style="margin-bottom:4px">
          <span class="row" style="gap:8px">${C.badge(code)}<b>${C.name(code)}</b></span>
          <span class="pill accent tiny">${C.esc(side.formation)}</span>
        </div>
        ${C.pitch(side.xi, { photos: true, officialRows: side.rows, reverseRows,
          color: C.team(code).colors?.[0] ?? '#00ff85', label: `${C.name(code)} ${side.formation}` })}
        <div class="tiny dim" style="margin-top:6px">先發評分：${top.length
          ? top.map(p => `${C.esc(p.name)} ${C.fx(p.rating, 1)}`).join('・') : '此來源沒有評分'}</div>
      </div>`;
    };
    const sources = [match, match.home, match.away].map(x => x?.source).filter(Boolean);
    const source = sources.includes('laliga.com') ? 'laliga.com' : 'fotmob/enetpulse';
    const coverage = match.coverage ?? {};
    const boundary = source === 'laliga.com'
      ? '西甲官網未提供第三方球員評分與座標；球場分行依官網陣型及先發順序呈現，不把推估評分或站位寫入資料。'
      : '本卡是已核對的完賽正式先發、陣型、位置與評分；目前來源沒有球員頭貼，完整球隊統計、事件與替補細節由下方 SportMonks 賽後報告卡提供，不用估算值補上。';
    /* 標題是 h3 不是 h2 —— 它現在掛在賽後分頁的「陣容」那一節底下,
       跟「實際排出的陣容」是同一層。用 h2 的話會出現兩個並排的大標。 */
    return `<h3 style="margin:14px 0 4px">本場正式先發</h3>
      <div class="tiny dim" style="margin-bottom:8px">${sourceName(source)}・${C.dateFull(match.date)}・${sourceHint(source)}</div>
      <div class="grid g2">${board(match.home, f.home)}${board(match.away, f.away, true)}</div>
      <div class="note" style="margin-top:10px"><b>資料界線：</b>${boundary}
        ${coverage.photos ? '本場頭像直接使用官方圖片網址。' : ''}</div>`;
  }

  /* 沒有賽後資料時,要分清楚是「還沒抓到」還是「這個方案根本拿不到」。
     這兩句話對讀者的意義完全相反,所以這裡有三種狀態,不是兩種:

     1. blocked —— 主要來源一場都發不出來。這一季真的拿不到。
     2. backupBlocked —— 主要來源拿得到(已發布 count 場),備援補不了缺口。
        這一場是「還沒抓到」。
     3. 都沒有 —— 單純還沒輪到這一場。

     2 原本被歸進 1:只要還有場次沒發布就把備援的方案限制當成整季結論,
     於是 16/20 的狀態下,剛完賽那幾場的頁面寫著「換方案之前都不會出現」,
     而隔壁 16 場的球隊統計、正式陣容、事件與評分全都在。 */
  function missingReportCard() {
    const b = reports?.blocked;
    if (b) {
      return `<div class="card"><div class="note warn"><b>這一季的完整賽後資料目前拿不到。</b>
          本站使用的資料源方案不含本賽季,所以這不是「還沒抓到」——
          在換成涵蓋本賽季的方案之前,球隊統計、正式陣容、事件與球員評分都不會出現。</div>
        <div class="tiny dim" style="margin-top:10px">上方的比分、預測與兩隊風格對比不受影響,那些不靠這個資料源。</div></div>`;
    }
    /* 主要來源已經發布過場次,只是這一場還沒快取到 —— 這是「還沒抓到」。
       備援(API-Football)方案不含本賽季、補不了缺口這件事仍要講,
       但它不能升格成「整季拿不到」:那句話會蓋掉隔壁十幾場已經發布的完整賽後資料。 */
    const backup = reports?.backupBlocked;
    /* 來源停了(FotMob 要授權)就照實講,不可以說「還沒抓到、等下一次」—— 那會讓讀者等一個不會來的東西 */
    if (meta.sourceAlerts?.length && reports?.count) {
      return `<div class="card"><div class="note warn"><b>這一場沒有完整的賽後資料。</b>
          提供球隊統計、陣容與評分的來源已停止開放,所以這幾項暫時不會出現;不會用估算值補上。</div>
        <div class="tiny dim" style="margin-top:10px">${C.esc(meta.sourceAlerts[0])}</div></div>`;
    }
    return `<div class="card"><div class="note info"><b>這場尚待永久快取。</b>
        必須同時取得球隊統計、兩隊正式陣容、事件、球員數據與至少一筆評分,且比分核對一致才會發布。缺任何一項都不會用估算值補上。${
          reports?.count ? `本季已有 ${reports.count} 場發布完整賽後資料,所以這是「還沒抓到」,不是拿不到。` : ''}</div>
      ${backup ? `<div class="tiny dim" style="margin-top:10px">備援來源的方案不含本賽季,補不了這個缺口;缺的場次等主要來源的下一次快取。</div>` : ''}
      <div class="tiny dim" style="margin-top:10px">開頁不會呼叫 API；資料由本機同步或手動流程在完賽後抓取一次並永久保存。</div></div>`;
  }

  /* 官方進球事件。有名單就一定有這批事件 —— 兩者來自同一個請求,
     所以這一段不需要任何額外抓取。沒有就不畫,不留空卡片。 */
  /* 勝率曲線。資料是比賽日的迴圈每 2 分鐘累積的 in-play 機率 ——
     沒有累積到的場次(累積器上線前踢的、或迴圈沒開)就沒有,不補造。 */
  /* 即時面板(2026-08-29,使用者要求:每場自己一頁,實時頁多場並列會亂)。
     比賽進行中,這一頁就是單場即時頁:比分、即時勝率、下一球、講評,
     跟實時頁同一個 feed(比賽日迴圈每 2 分鐘推)、每 20 秒輪詢;
     完場自動消失,由賽後分析接手 —— 單場的家始終只有這一頁。
     事件時間軸(進球/牌/換人)吃的是 official.json,重新整理才會更新;
     面板上的比分與機率不用重新整理。 */
  /* 即時面板輪詢(英超與西甲兩條版面**共用這一支** —— 各寫一份的話修了一邊
     另一邊悄悄過期,es1 版面第一版就是這樣整個漏掉面板的)。
     feed 與實時頁同一套:raw 分支檔比 Pages 新(比賽日迴圈高頻推),
     失敗退回本站檔 —— 退路要退到**自己聯賽**的 live.json,不寫死路徑。 */
  function mountLivePanel(f) {
    if (f.played) return;
    const findIn = l => (l?.matches ?? []).find(x => x.home === f.home && x.away === f.away);
    const feeds = C.liveFeeds(meta);   // raw 優先、退路是**自己聯賽**的 live.json;路徑規則在 core,不在這裡拼
    let cur = null;   // 最新一份 {m, fetchedAt},給走鐘用
    const renderLive = (m, fetchedAt) => {
      /* feed 只進不退:raw CDN 會新舊副本交替回應,拿到較舊的那份時
         比分、場上數據、分鐘全部會倒退(實測「分鐘倒數」就是這條)。
         舊的一律不採用 —— 走鐘照舊從上一份的錨往前推,等下一份新的。 */
      if (cur && m && fetchedAt && cur.fetchedAt
        && Date.parse(fetchedAt) < Date.parse(cur.fetchedAt)) return;
      const el = document.getElementById('livePanel');
      /* **完場不要把面板清掉**(2026-09-12,使用者:「比賽完後只剩賽前分析,比賽中資訊在哪?」)。
         原本寫 `m.started && !m.finished`,所以 FPL 一翻 finished,整塊比分、場上數據、
         陣型、講評就從畫面上消失 —— 而賽後報告要等下一次部署(最久 12 小時),
         這段空窗裡讀者看到的是一頁賽前分析,連比分都沒有。
         有開踢就有東西可講:進行中畫即時版、完場畫終場版,官方賽果到了才由賽後分頁接手。 */
      const shown = m && m.started ? m : null;
      cur = (shown && !shown.finished) ? { m, fetchedAt } : null;   // 走鐘只在進行中
      if (el) el.innerHTML = shown ? livePanelHtml(shown, f.colors, fetchedAt) : '';
      /* 頁首那張比分卡也要跟著走:賽程還沒把它記成 played 時它印「未開賽」,而下面的即時面板已經在第 26 分鐘 ——
         同一頁自己跟自己矛盾(使用者 2026-09-07 看到的)。有 id 的分支才動(西甲);英超的頁首另有自己的處理。 */
      const hs = document.getElementById('headScore'), hn = document.getElementById('headNote');
      if (shown && hs && shown.hs != null && shown.as != null) {
        hs.innerHTML = `${shown.hs} <span class="dim">:</span> ${shown.as}`;
        if (hn) {
          const ph = document.getElementById('headPhase');
          // 同一頁不可以一邊寫「終場」一邊寫「開賽後 2 小時」(使用者看過這種自相矛盾)
          if (ph) ph.textContent = shown.finished ? '終場(即時快照)' : C.elapsedText(Math.floor((Date.now() - Date.parse(shown.kickoff)) / 60000));
          hn.innerHTML = shown.finished
            ? `<span class="pill warn tiny">終場・即時快照</span> 官方賽果還沒到(來源以天為單位更新),所以這場還沒進積分榜與模型;完整賽後報告會在下一次部署出現。`
            : '<span class="pill bad tiny"><span class="livedot"></span>進行中</span> 比分來自即時快照;完賽後獨立賽果核對通過才會進積分榜與模型。';
        }
      }
    };
    renderLive(findIn(live), live?.fetchedAt);
    /* 先畫再覆蓋(2026-09-12):data.live 是 Pages 上那份 —— 部署當下的快照。
       只靠 20 秒後的第一次輪詢,重新整理的頭 20 秒比分會退回部署時的狀態(使用者回報的)。
       畫完立刻拿一次;抓取走共用的 C.fetchFeed(raw 優先、有逾時、失敗退回站上那份)。 */
    const overlayLive = async () => {
      const j = await C.fetchFeed(feeds);
      if (j) renderLive(findIn(j), j.fetchedAt);
    };
    overlayLive();
    C.pageInterval(overlayLive, 20000);
    /* 走鐘:面板 20 秒才重畫一次,分鐘顯示在兩次之間自己往前走 ——
       「一直停在 75 分」就是這條鏈(FPL 分鐘塊狀跳 + 迴圈高頻 + CDN)疊出來的。
       只改字,不重畫面板。 */
    C.pageInterval(() => {
      if (!cur) return;
      const t = C.minuteText(C.liveMinute(cur.m, cur.fetchedAt));
      document.querySelectorAll('[data-liveclock]').forEach(n => { n.textContent = t; });
    }, 1000);
  }

  /* 顯示用分鐘走 C.liveMinute(跟實時頁共用 —— 各寫一份的話修了這頁那頁照舊凍住) */
  function livePanelHtml(m, colors, fetchedAt) {
    const H = m.sides?.[m.home], A = m.sides?.[m.away];
    const ip = m.inplay;
    const mn = C.liveMinute(m, fetchedAt);
    /* 場上數據表:FPL 即時逐人欄位的全隊加總。開關看「有沒有任何一項動起來」——
       實測中場時 FPL 的三個指數還是 0、防守計數已有值,只看指數會把真資料藏掉。
       全零(剛開賽)整卡不出,零和的列(兩邊都還是 0)個別藏。 */
    const sh = H?.stats, sa = A?.stats;
    const act = s => s.threat + s.creativity + s.influence + s.tackles + s.recoveries + s.cbi;
    const statRows = sh && sa && (act(sh) + act(sa) > 0) ? [
      { label: '場上 xG', h: H.xG, a: A.xG, digits: 2, hint: '期望進球(FPL 即時)' },
      /* 官方統計(pulselive /stats/match,2026-10-11):沒抓到就整三列不出現,不用估計值補。
         總射門 = 射正 + 射偏 + 被封阻(零值上游不給,缺 = 0);進行中的數字沒有獨立來源可核對 */
      ...(H.shots && A.shots ? [
        { label: '射門', h: H.shots.total, a: A.shots.total, digits: 0, hint: '射正 + 射偏 + 被封阻(英超官方統計)' },
        { label: '射正', h: H.shots.on, a: A.shots.on, digits: 0, hint: '英超官方統計' },
        { label: '被封阻', h: H.shots.blocked, a: A.shots.blocked, digits: 0, hint: '射門被場上球員擋下(英超官方統計)' },
      ] : []),
      { label: '威脅值', h: sh.threat, a: sa.threat, digits: 0, hint: 'FPL 官方進攻威脅指數' },
      { label: '創造力', h: sh.creativity, a: sa.creativity, digits: 0, hint: 'FPL 官方創造機會指數' },
      { label: '影響力', h: sh.influence, a: sa.influence, digits: 0, hint: 'FPL 官方比賽影響指數' },
      { label: '搶斷', h: sh.tackles, a: sa.tackles, digits: 0 },
      { label: '回收球權', h: sh.recoveries, a: sa.recoveries, digits: 0 },
      { label: '解圍+攔截+封堵', h: sh.cbi, a: sa.cbi, digits: 0 },
      { label: '門將撲救', h: H.keeper?.saves ?? 0, a: A.keeper?.saves ?? 0, digits: 0 },
      { label: '黃牌', h: H.yellow, a: A.yellow, digits: 0, better: 'low' },
    ].filter(r => r.label === '場上 xG' || r.better === 'low' || (r.h + r.a) > 0) : null;
    const bestLine = side => (side?.best ?? []).filter(b => b.bps > 0).slice(0, 3)
      .map(b => `${C.esc(b.name)} ${b.bps}`).join('、');
    /* 完場版與進行中版共用這一份:差別只在時間怎麼講、要不要即時勝率。
       各寫一份的話,改了一邊另一邊會悄悄過期(本專案最常見的那種過期)。 */
    const done = m.finished === true;
    return `<div class="section"><h2>${done ? '終場戰況' : '即時戰況'}</h2>
        <span class="hint">${done
          ? '比分與場上數據來自即時快照・官方賽果與完整賽後報告還沒到'
          : `<span class="livedot"></span> <span data-liveclock>${C.minuteText(mn)}</span>・每 20 秒自動更新`}</span></div>
      <div class="card">
        <div class="spread">${done
          ? '<span class="pill warn">終場</span>'
          : `<span class="pill bad"><span class="livedot"></span><span data-liveclock>${C.minuteText(mn)}</span></span>`}
          <span class="tiny dim">${C.kickoffLocal(m.kickoff)}</span></div>
        <div class="tiny dim" style="margin-top:4px">${done
          ? `${C.esc(live?.sourceLabel ?? live?.source ?? '即時來源')}・${C.ageText(fetchedAt)}抓的。獨立賽果核對通過後才會進積分榜與模型,球隊統計、正式陣容與球員評分會在下一次部署出現。`
          : mn.ht ? `${mn.src}・下半場開踢後分鐘會接著走` : `${mn.src}・分鐘由抓取後的實際時間推進(推算;中場與補時長度沒有資料,顯示停在 45+/90+)`}</div>
        <div class="scoreline" style="margin:14px 0">
          <div class="side">${C.badge(m.home)}<b>${C.name(m.home)}</b></div>
          <div class="sc">${m.hs ?? '-'} : ${m.as ?? '-'}</div>
          <div class="side away">${C.badge(m.away)}<b>${C.name(m.away)}</b></div>
        </div>
        ${(() => {
          /* 兩段各自守門:西甲的即時來源沒有陣容(label 是 —)也沒有場上 xG(null)——
             印出「— vs —・xG null:null」比不印糟 */
          const shapeOk = H?.shape?.label && A?.shape?.label && H.shape.label !== '—' && A.shape.label !== '—';
          const xgOk = H?.xG != null && A?.xG != null;
          const bits = [shapeOk ? `實際陣型 ${H.shape.label} vs ${A.shape.label}` : '',
            xgOk ? `場上 xG ${H.xG} : ${A.xG}` : ''].filter(Boolean);
          return bits.length ? `<div class="tiny dim center" style="margin-bottom:6px">${bits.join('・')}</div>` : '';
        })()}
        ${/* 完場之後即時勝率沒有意義(剩餘時間 0、下一球 0%),印出來是一行雜訊。
              賽前機率在上面那張卡已經有了,這裡不重複。 */''}
        ${ip && !done ? `${C.probBar(ip)}
          <div class="tiny dim center" style="margin-top:6px">剩餘時間期望進球 ${ip.xgRestHome} : ${ip.xgRestAway}
            ・下一球 ${C.name(m.home)} ${C.pct(ip.nextGoal.home, 0)} / ${C.name(m.away)} ${C.pct(ip.nextGoal.away, 0)}</div>` : ''}
        ${(H?.scorers?.length || A?.scorers?.length) ? `<div class="tiny" style="margin-top:8px">
          ⚽ ${[...(H?.scorers ?? []).map(x => `${C.esc(x.name)}${x.goals > 1 ? ' ×' + x.goals : ''}`),
               ...(A?.scorers ?? []).map(x => `${C.esc(x.name)}${x.goals > 1 ? ' ×' + x.goals : ''}`)].join('、')}</div>` : ''}
      </div>
      ${statRows ? `<div class="card" style="margin-top:10px"><h3>場上數據 <span class="pill tiny">${done ? '終場' : '每 20 秒更新'}</span></h3>
        ${C.versus(statRows, { home: m.home, away: m.away, colors,
          note: `全隊加總自 FPL 的即時逐球員數據${H?.shots && A?.shots
            ? `;射門、射正與被封阻來自英超官方統計(${m.shotsMeta?.final ? '終場' : '場中'},${C.ageText(m.shotsMeta?.fetchedAt)}抓的${m.shotsMeta?.final ? '' : ';場中的數字沒有第二個來源可以核對'})`
            : ''}。控球率、傳球數與角球${H?.shots && A?.shots ? '' : '、射門次數'}沒有免費的即時來源,所以不顯示 —— 缺的欄位不會用估計值補。` })}
        ${bestLine(H) || bestLine(A) ? `<div class="tiny dim" style="margin-top:8px">目前表現分(BPS)前三 ——
          ${C.name(m.home)}:${bestLine(H) || '—'}・${C.name(m.away)}:${bestLine(A) || '—'}</div>` : ''}
      </div>` : ''}
      ${m.liveSummary ? `<div class="card" style="margin-top:10px"><h3>${m.liveSummary.kind === 'ht' ? '中場講評' : `戰況講評 <span class="dim tiny">第 ${m.liveSummary.minute} 分鐘</span>`}
          <span class="pill tiny">自動生成</span></h3>
        <div style="display:grid;gap:8px;line-height:1.8">
          ${m.liveSummary.paragraphs.map(t => `<p class="small" style="margin:0">${C.esc(t)}</p>`).join('')}</div>
        <div class="tiny dim" style="margin-top:8px">每一句只引用模型與官方名單算出的數字;完場後由賽後分析接手。</div>
      </div>` : ''}`;
  }

  function probCurveCard(f) {
    const rec = pack['prob-history']?.matches?.[C.pairKey(f)];
    if (!rec) return '';
    return `<div class="section"><h2>勝率變化</h2>
        <span class="hint">本站模型的即時機率・比賽中約每 2 分鐘一點</span></div>
      <div class="card">${C.probCurve(rec.pts, { home: f.home, away: f.away, kick: rec.kick ?? null })}</div>`;
  }

  function goalsCard(f, { live = false } = {}) {
    const rec = officialRec;
    const goals = rec?.goals ?? [];
    const timeline = rec?.timeline ?? null;
    const extras = (timeline?.cards?.length ?? 0) + (timeline?.subs?.length ?? 0);
    if (!goals.length && !extras) return '';
    /* 牌與換人跟進球是**同一個請求**帶回來的,以前整批丟掉了。
       標題跟著內容走:只有進球時不要說「完整事件」。 */
    return `<div class="section"><h2>${extras ? '比賽事件' : '進球時間軸'}</h2>
        <span class="hint">英超官方比賽事件${extras ? '・進球、牌、換人與半場' : ''}${
          live ? `・官方比賽鐘 ${C.esc(rec?.clock ?? '進行中')}` : ''}</span></div>
      <div class="card">${C.goalTimeline(goals, { home: f.home, away: f.away, timeline })}
        ${live ? `<div class="note" style="margin-top:10px">這一場的賽果還沒進本站的賽程資料
          (上游 openfootball 比官方慢),所以上面的分頁還停在賽前。
          事件本身是官方的,兩分鐘更新一次。</div>` : ''}</div>`;
  }

  /* 沒有賽後報告、但有另一個來源的進球者(目前只有德甲的 OpenLigaDB)。一定要講它是社群填的、核對過什麼 */
  function backupGoalsCard(f) {
    const g = pack['match-goals'];
    if (!g?.goals?.length) return '';
    const c = g.check ?? {};
    return `<div class="section"><h2>進球時間軸</h2><span class="hint">${C.esc(g.source)}・進球者與時間</span></div>
      <div class="card">${C.goalTimeline(g.goals, { home: f.home, away: f.away,
        note: `資料來自 <a href="${C.esc(g.sourceUrl)}" target="_blank" rel="noopener">${C.esc(g.source)}</a>(社群填寫,ODbL),比分已對過本站賽果。${
          c.named ? `本季有兩個來源的 ${c.matches} 場裡,進球者 ${c.sameScorer}/${c.named} 相同。` : ''}上半場補時的進球照原始分鐘印(46 分可能是 45+1)。` })}</div>`;
  }

  function articleCard(art, fallbackTitle, phase = 'pre') {
    if (!art) return '';
    const llm = art.source === 'llm';
    const label = llm ? '本站 AI 分析' : '本站統計模板';
    return `<div class="section"><h2>${phase === 'post' ? '本站 AI／模型分析' : C.esc(art.title || fallbackTitle)}</h2>
      <span class="hint">${phase === 'post' ? '與真人專家觀點分開呈現' : (llm ? 'AI 撰寫,數字經過驗證' : '由統計結果自動生成')}</span></div>
      <div class="card article-card site-analysis-card">
        ${phase === 'post' ? `<div class="spread article-source-head"><h3>${C.esc(art.title || fallbackTitle)}</h3>
          <span class="pill ${llm ? 'info' : ''}">${label}・非真人觀點</span></div>` : ''}
        <div style="display:grid;gap:12px;line-height:1.85">
          ${(art.paragraphs ?? []).map(t => `<p style="margin:0">${C.esc(t)}</p>`).join('')}
        </div>
        ${art.caveat ? `<div class="note" style="margin-top:14px">${C.esc(art.caveat)}</div>` : ''}
        ${art.note ? `<div class="tiny dim" style="margin-top:8px">${C.esc(art.note)}</div>` : ''}
      </div>`;
  }

  /* 觀點區塊。原本有「新聞 / 名宿 / 專家」三顆分類鈕,但每場總共才約 3 筆 ——
     一顆鈕後面常常只有一筆,分類切換的成本比它省下的翻閱多。改成合成一串直接翻,
     順序是新聞 → 名宿 → 專家,所以打開就是新聞。分類本身沒有消失,
     它在每張卡右上角的標籤上 —— 那是標示,不是篩選器。 */
  /* 相關外電。**跟上面那一區分開** —— 那一區是人工核對過的具名專家觀點,
     它的價值就在嚴格;把機器比對出來的外電混進去會把那條線弄糊。

     這裡的每一則是**依球隊名比對**出來的,不保證在講這一場:轉會、傷停、
     教練里程碑的報導也會提到同樣的球隊。所以標題就寫「提到這兩隊的外電」,
     不寫「本場新聞」,並且只把「兩隊都提到 + 日期貼近開球」排前面 ——
     那是事實(兩隊都提到),不是推論(所以是本場報導)。 */
  function relatedNewsRows(f) {
    const all = Array.isArray(data.news) ? data.news : [];
    const teamsOf = n => (n.teams?.length ? n.teams : (n.team ? [n.team] : []));
    const ko = f.kickoff ? Date.parse(f.kickoff) : NaN;
    const near = n => {
      const d = Date.parse(`${n.date}T12:00:00Z`);
      return Number.isFinite(ko) && Number.isFinite(d) ? Math.abs(d - ko) <= 2 * 864e5 : false;
    };
    const rows = all
      .map(n => ({ n, t: teamsOf(n) }))
      .filter(x => x.t.includes(f.home) || x.t.includes(f.away))
      .map(x => ({ ...x, both: x.t.includes(f.home) && x.t.includes(f.away), close: near(x.n) }))
      .sort((a, b) => (b.both && b.close) - (a.both && a.close) || b.both - a.both
        || String(b.n.date).localeCompare(String(a.n.date)))
      .slice(0, 6);
    return rows;
  }

  function relatedNewsSection(f, rows, expertCount) {
    if (!rows.length) return '';
    const line = ({ n, both, close }) => {
      const url = C.safeUrl(n.link);
      const title = n.titleZh ?? n.title;
      return `<div class="stat-line" style="align-items:flex-start">
        <span class="small" style="flex:1">
          ${both && close ? '<span class="pill tiny warn">兩隊都提到</span> ' : ''}
          ${url ? `<a href="${C.esc(url)}" target="_blank" rel="noopener">${C.esc(title)}</a>` : C.esc(title)}
          ${n.titleZh ? `<span class="pill tiny">${n.translatedByHuman ? '人工翻譯' : '機器翻譯'}</span>` : ''}
          <span class="dim tiny">${C.esc(n.source ?? '本站整理')}・${C.esc(n.date ?? '')}</span>
        </span></div>`;
    };
    return `<div class="section" style="margin-top:20px"><h2>提到這兩隊的外電</h2>
        <span class="hint">依球隊名比對・不保證在講這一場</span></div>
      <div class="card">
        ${expertCount ? '' : `<div class="tiny dim"
          style="margin-bottom:8px;padding-bottom:8px;border-bottom:1px solid var(--line-soft)">
          <span class="pill tiny">0 筆已核對</span> 本場沒有經人工核對的具名觀點 ——
          那一區需要具名專家、媒體、發布時間與原始連結。下面這些是<b>機器依球隊名比對</b>的外電,
          不是專家發言,本站也不會拿它冒充。</div>`}
        <div style="display:grid;gap:6px">${rows.map(line).join('')}</div>
        <div class="tiny dim" style="margin-top:10px">這些是<b>依球隊名自動比對</b>出來的外電 ——
          轉會、傷停、教練里程碑的報導也會提到同樣的球隊,所以<b>不保證是在講這一場</b>。
          標「兩隊都提到」的是兩隊名字都出現、而且日期在開球前後兩天內,最可能與本場有關。
          完整清單見<a href="${C.anchorLink('index', 'news')}">比賽頁的動態</a>(可依球隊篩選)。</div>
      </div>`;
  }

  /* 兩區一起決定怎麼排:專家觀點是人工核對的(嚴格、稀有),外電是機器比對的
     (涵蓋廣、不保證在講這一場)。**專家那區空掉時不要留一張大空卡** ——
     它是人工整理的,不會自己長:2026-09-01 實測全季只有第 1 輪那 10 場有人整理過,
     其餘每一場讀者第一眼看到的都是那張空卡,而它正好壓在真的有內容的外電上面。
     (「整季 N 場」這種字串不要寫進程式 —— 有一條測試在守,連註解都會命中。)
     空的時候把那句承諾折成
     外電卡的第一行:區別還在(而且就在讀者眼睛所在的位置),版面不再說謊。
     兩區都空才留原本那張卡 —— 否則讀者不會知道有「人工核對觀點」這回事。 */
  function opinionSections(f, expertRows) {
    const news = relatedNewsRows(f);
    return expertOpinionSection(f, expertRows, news.length > 0)
      + relatedNewsSection(f, news, expertRows.length);
  }

  function expertOpinionSection(f, rows, hasNews) {
    const typeZh = {
      article: '文章', broadcast: '轉播', video: '影片', podcast: 'Podcast', 'press-conference': '記者會',
    };
    const categoryZh = { news: '新聞', legend: '名宿', expert: '專家' };
    const ORDER = { news: 0, legend: 1, expert: 2 };
    const list = [...rows].sort((a, b) => (ORDER[a.category] ?? 9) - (ORDER[b.category] ?? 9));
    /* 沒有觀點、但下面有外電 —— 整區(連標題)都不畫,那句承諾由外電卡的第一行接手。
       只 return 空的內容會留下一個沒有東西的區塊標題,比空卡更難看。 */
    if (!list.length && hasNews) return '';
    const counts = ['news', 'legend', 'expert']
      .map(key => [categoryZh[key], list.filter(x => x.category === key).length])
      .filter(([, n]) => n > 0).map(([zh, n]) => `${zh} ${n}`).join('・');
    const cards = list.map((item, index) => `<article class="card expert-card" data-expert-card data-category="${C.esc(item.category)}" ${index ? 'hidden' : ''}>
      <div class="expert-head">
        <span class="expert-avatar" aria-hidden="true">${C.esc(item.expert.trim().slice(0, 1).toUpperCase())}</span>
        <div><h3>${C.esc(item.expert)}</h3><div class="small dim">${C.esc(item.role)}</div></div>
        <span class="pill expert-kind ${C.esc(item.category)} tiny">${categoryZh[item.category] ?? '觀點'}</span>
      </div>
      <p class="expert-summary">${C.esc(item.summary)}</p>
      ${item.topics?.length ? `<div class="tags">${item.topics.map(t => `<span class="pill tiny">${C.esc(t)}</span>`).join('')}</div>` : ''}
      ${item.evidence?.length ? `<div class="expert-evidence"><b>與本站數據對照</b>
        ${item.evidence.map(x => `<span>${C.esc(x)}</span>`).join('')}</div>` : ''}
      <div class="expert-source">
        <span><b>${C.esc(item.publisher)}</b>・${typeZh[item.sourceType] ?? C.esc(item.sourceType)}・${C.dateFull(item.publishedAt)}</span>
        <a href="${C.esc(item.url)}" target="_blank" rel="noopener noreferrer">查看原始來源 ↗</a>
      </div>
    </article>`).join('');

    return `<div class="section"><h2>新聞／名宿／專家觀點</h2>
      <span class="hint">${list.length ? `共 ${list.length} 則・${counts}・一則一則翻` : '需具名來源與原始連結'}</span></div>
      ${list.length ? `<div class="expert-shell" data-expert-pager>
        <div class="expert-viewport" aria-live="polite">${cards}</div>
        <div class="expert-pager-controls">
          <button class="btn" type="button" data-expert-prev aria-label="上一則觀點">← 上一則</button>
          <div><b data-expert-position>1 / ${list.length}</b><span class="tiny dim" data-expert-label>觀點</span></div>
          <button class="btn" type="button" data-expert-next aria-label="下一則觀點">下一則 →</button>
        </div>
      </div>
        <div class="tiny dim" style="margin-top:8px">只摘要原始來源可證實的觀點,不代表本站立場。每張卡都可回到原文或原始節目。</div>`
        : `<div class="card expert-empty">
          <div><span class="pill">0 筆已核對</span><h3>本場尚無可驗證的名宿／專家觀點</h3>
            <p class="small dim">需要具名專家、媒體、發布時間與原始連結,人工核對後才會顯示。本站不會為了填滿版面,把下方自動分析冒充成真人發言。</p></div>
          <span class="expert-empty-mark" aria-hidden="true">來源<br>待核</span>
        </div>`}`;
  }

  function setupExpertPagers() {
    const labels = { news: '新聞觀點', legend: '名宿觀點', expert: '專家觀點' };
    document.querySelectorAll('[data-expert-pager]').forEach(root => {
      const cards = [...root.querySelectorAll('[data-expert-card]')];
      if (!cards.length) return;
      const prev = root.querySelector('[data-expert-prev]');
      const next = root.querySelector('[data-expert-next]');
      const position = root.querySelector('[data-expert-position]');
      const label = root.querySelector('[data-expert-label]');
      let current = 0;

      const render = () => {
        cards.forEach((card, i) => {
          card.hidden = i !== current;
          card.classList.toggle('active', i === current);
        });
        position.textContent = `${current + 1} / ${cards.length}`;
        // 標籤跟著目前這一則走 —— 分類鈕拿掉之後,這裡是讀者知道「現在在看哪一類」的地方
        label.textContent = labels[cards[current].dataset.category] ?? '觀點';
        prev.disabled = cards.length < 2;
        next.disabled = cards.length < 2;
      };
      prev.onclick = () => { current = (current - 1 + cards.length) % cards.length; render(); };
      next.onclick = () => { current = (current + 1) % cards.length; render(); };
      render();
    });
  }

  function setupAnalysisTabs(initial) {
    const tabs = [...document.querySelectorAll('.analysis-tab')];
    const panels = [...document.querySelectorAll('.analysis-panel')];
    const show = view => {
      tabs.forEach(tab => {
        const on = tab.dataset.view === view;
        tab.classList.toggle('on', on);
        tab.setAttribute('aria-selected', String(on));
        tab.tabIndex = on ? 0 : -1;
      });
      panels.forEach(panel => { panel.hidden = panel.id !== `panel-${view}`; });
    };
    tabs.forEach(tab => { tab.onclick = () => show(tab.dataset.view); });
    document.querySelectorAll('[data-view][href^="#panel-"]').forEach(link => {
      link.onclick = event => {
        event.preventDefault();
        show(link.dataset.view);
        document.getElementById(`panel-${link.dataset.view}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      };
    });
    show(initial);
  }

  function professionalMarketCard(f, p) {
    if (!f.market) return `<div class="card market-card market-empty">
      <div class="spread"><h3>市場盤口尚未發布</h3><span class="pill tiny">等待資料</span></div>
      <p class="small dim" style="margin:8px 0 0">目前只有本站模型機率。取得可驗證的三向盤口後，才會計算去水機率與模型差距，不會用猜測值補空白。</p>
    </div>`;

    const market = f.market;
    const rows = [
      ['home', `${C.name(f.home)}勝`],
      ['draw', '和局'],
      ['away', `${C.name(f.away)}勝`],
    ].map(([key, label]) => {
      const gap = (p[key] - market.probs[key]) * 100;
      const gapText = `${gap > 0 ? '+' : ''}${gap.toFixed(1)}pp`;
      return `<div class="market-row">
        <b class="market-outcome">${C.esc(label)}</b>
        <div class="market-bars" aria-label="本站 ${C.pct(p[key], 1)}，市場 ${C.pct(market.probs[key], 1)}">
          <div class="market-track"><i class="model" style="width:${(p[key] * 100).toFixed(2)}%"></i></div>
          <div class="market-track"><i class="market" style="width:${(market.probs[key] * 100).toFixed(2)}%"></i></div>
        </div>
        <span class="mono market-prob"><b>${C.pct(p[key], 1)}</b><small>本站</small></span>
        <span class="mono market-prob market-value"><b>${C.pct(market.probs[key], 1)}</b><small>市場</small></span>
        <span class="mono market-odds"><b>${C.fx(market.decimals?.[key], 2)}</b><small>十進位</small></span>
        <span class="pill tiny ${Math.abs(gap) >= 5 ? 'warn' : ''}" title="本站減市場">${gapText}</span>
      </div>`;
    }).join('');

    return `<div class="card market-card">
      <div class="market-head">
        <div><h3>模型 vs 市場共識</h3>
          <div class="small dim">${C.esc(market.source)}・盤口日期 ${C.dateFull(market.date)}</div></div>
        <div class="right"><span class="pill warn">莊家水錢 ${(market.overround * 100).toFixed(1)}%</span>
          <div class="tiny dim" style="margin-top:5px">下列市場機率已去水，合計 100%</div></div>
      </div>
      <div class="market-legend tiny dim"><span><i class="model"></i>本站模型</span><span><i class="market"></i>市場去水機率</span><span>差距 = 本站 − 市場</span></div>
      <div class="market-rows">${rows}</div>
      <div class="note info" style="margin-top:12px"><b>這是市場定價共識，不是資金流向。</b>
        它由十進位賠率取倒數、再按比例去除莊家水錢得出；不能據此判斷大戶或專業玩家實際押了多少資金。</div>
    </div>`;
  }

  /* 「賽前 → 市場 → 賽後」的三節點時間線。英超與西甲**共用同一份** ——
     複製一份過去的話,改了一邊另一邊會悄悄過期(CLAUDE.md 已經記過這個坑)。
     西甲已完賽場次沒有保存賽前機率快照(實測 30/30 場都沒有),所以第一個節點
     要容忍 prediction 不存在:照實寫「無快照」,不拿賽後數字回填一個看起來
     像預測的值。 */
  function phaseFlow(f, report, p) {
    const market = f.market?.probs ?? null;
    const real = f.fh > f.fa ? 'home' : f.fh === f.fa ? 'draw' : 'away';
    const outcome = { home: `${C.name(f.home)}勝`, draw: '和局', away: `${C.name(f.away)}勝` }[real];
    const fmt = value => (value == null ? '—' : C.fx(value, 2));
    const hx = report?.sides?.[f.home]?.xG ?? null;
    const ax = report?.sides?.[f.away]?.xG ?? null;
    return `<div class="section"><h2>賽前 → 市場 → 賽後</h2>
      <span class="hint">把當時的判斷與實際內容放在同一條時間線</span></div>
    <div class="phase-flow">
      <div class="phase-node pre">
        <span class="phase-kicker">01・賽前模型</span>
        <strong>${p ? `${C.pct(p.home, 0)} / ${C.pct(p.draw, 0)} / ${C.pct(p.away, 0)}` : '無快照'}</strong>
        ${/* 快照原本只有 1X2(即時機率曲線的第 0 分點);2026-09-03 起錨點連賽前 xG 一起凍結,
             之前的場次沒有 —— 印 `預期進球 undefined : undefined` 比不印糟得多,所以分開講 */''}
        <small>${p
          ? (p.snapshot
            ? (p.xgHome != null ? `開賽前凍結的快照・預期進球 ${p.xgHome} : ${p.xgAway}` : '開賽前凍結的機率快照(那時還沒存 xG)')
            : `預期進球 ${p.xgHome} : ${p.xgAway}`)
          : '開賽前沒有抓到樣本,這個數字不存在'}</small>
      </div>
      <span class="phase-arrow" aria-hidden="true">→</span>
      <div class="phase-node market">
        <span class="phase-kicker">02・市場共識</span>
        <strong>${market ? `${C.pct(market.home, 0)} / ${C.pct(market.draw, 0)} / ${C.pct(market.away, 0)}` : '尚無盤口'}</strong>
        <small>${f.market ? `${C.esc(f.market.source)}・已去水` : '等待可驗證資料'}</small>
      </div>
      <span class="phase-arrow" aria-hidden="true">→</span>
      <div class="phase-node post">
        <span class="phase-kicker">03・賽後結果</span>
        <strong>${f.fh} : ${f.fa}</strong>
        <small>${outcome}${report ? `・實際 xG ${fmt(hx)} : ${fmt(ax)}` : ''}</small>
      </div>
    </div>`;
  }

  /* 「賽前 → 市場 → 賽後」。**`p` 只接受真正的賽前機率**(未賽時的模型輸出,
     或已賽場次開賽前凍結的快照);拿不到就是 null,整節照實說「無快照」。

     以前這裡吃 `f.prediction`,而 build 把「擬合資料含本場結果」的模型輸出
     也放進那個欄位 —— 於是這一頁用看過結果的模型算出「模型賽前最看好的就是
     這個結果」、還拿它跟市場比誰準。那不是編數字,是把數字標錯,而結論是
     從錯的標籤長出來的。2026-09-01 拆成 prediction / postFit 兩個欄位。 */
  function phaseComparison(f, report, p) {
    const real = f.fh > f.fa ? 'home' : f.fh === f.fa ? 'draw' : 'away';
    const outcome = { home: `${C.name(f.home)}勝`, draw: '和局', away: `${C.name(f.away)}勝` }[real];
    const pick = p ? [['home', p.home], ['draw', p.draw], ['away', p.away]].sort((a, b) => b[1] - a[1])[0] : null;
    const market = f.market?.probs ?? null;
    const actualHomeXg = report?.sides?.[f.home]?.xG ?? null;
    const actualAwayXg = report?.sides?.[f.away]?.xG ?? null;
    const marketVerdict = market && p
      ? (market[real] > p[real] ? '市場' : market[real] < p[real] ? '本站模型' : '兩邊相同')
      : null;
    const fmt = value => value == null ? '—' : C.fx(value, 2);

    /* 沒有賽前機率就**不要有這兩張卡** —— 它們整張都是拿賽前機率做的推論
       (「模型賽前最看好的就是這個結果」、「誰給實際結果的機率較高」)。
       用事後擬合的數字去回答那兩個問題,答案一定偏向已經發生的結果。 */
    if (!p) return `${phaseFlow(f, report, p)}
      <div class="note" style="margin-top:12px">這一場<b>沒有賽前機率快照</b>,
        所以不做「模型賽前有多看好這個結果」與「模型 vs 市場誰比較準」的比較 ——
        那兩個問題都要有當時的數字才答得了。快照從開賽前的即時樣本來,
        本站是這一季才開始存的,之前的場次補不回來。</div>`;

    return `${phaseFlow(f, report, p)}

    <div class="grid g2 phase-summary">
      <div class="card">
        <h3>實際結果的賽前信心</h3>
        <div class="result-confidence">
          <div><span class="tiny dim">本站模型</span><b class="mono">${C.pct(p[real], 1)}</b></div>
          <div><span class="tiny dim">市場共識</span><b class="mono">${market ? C.pct(market[real], 1) : '—'}</b></div>
        </div>
        <div class="small muted">實際發生<b>${outcome}</b>。模型賽前最看好${pick[0] === real ? '的就是這個結果' : '的不是這個結果'}；
          ${marketVerdict ? `${marketVerdict}給實際結果的機率較高。` : '這場沒有市場盤口可比較。'}</div>
        <div class="tiny dim" style="margin-top:8px">單場只能對答案,判不了模型好壞 —— 看<a href="${C.link('model')}">回測</a>。</div>
      </div>
      ${/* 四個 xG 全是空的時候整張卡不畫 —— 只剩兩個進球數的話,
             標題講的三件事有兩件沒有內容(西甲快照沒有賽前 xG,
             賽後報告也可能沒有實際 xG)。 */''}
      ${p.xgHome == null && p.xgAway == null && actualHomeXg == null && actualAwayXg == null ? '' : `
      <div class="card">
        <h3>預期、場面與比分</h3>
        <div class="pre-post-row"><span>${C.name(f.home)}</span><b class="mono">${fmt(p.xgHome)}</b><i>賽前 xG</i><b class="mono">${fmt(actualHomeXg)}</b><i>實際 xG</i><b class="mono accent-text">${f.fh}</b><i>進球</i></div>
        <div class="pre-post-row"><span>${C.name(f.away)}</span><b class="mono">${fmt(p.xgAway)}</b><i>賽前 xG</i><b class="mono">${fmt(actualAwayXg)}</b><i>實際 xG</i><b class="mono accent-text">${f.fa}</b><i>進球</i></div>
        <div class="tiny dim" style="margin-top:10px">賽前 xG 是預估的進球量,實際 xG 是射門品質的累積 —— 概念不同,同向與否可以互相檢查。</div>
      </div>`}
    </div>

    <div class="section"><h2>三向機率並排</h2><span class="hint">同一尺度比較本站與市場</span></div>
    ${professionalMarketCard(f, p)}`;
  }

  // 升班馬沒有上季英超資料,頁面上多處要據實說明,不能只留空白
  function promoted(f) {
    return [f.home, f.away].filter(c => !tacBy.has(c)).map(c => C.name(c));
  }

  // 開賽後 FPL 才會給真實名單。賽前只能推測 —— 這兩件事必須讓讀者一眼分得出來,
  // 所以標題、標籤、說明三處都要改,不能只換資料悄悄蒙混過去。
  function actualXI(f) {
    const m = (live?.matches ?? []).find(x => x.home === f.home && x.away === f.away && x.started);
    if (!m) return null;
    const side = code => (m.sides?.[code]?.xi ?? []).map(x => ({ ...x, photo: photoOf(x.code) }));
    const home = side(f.home), away = side(f.away);
    return home.length && away.length ? { m, home, away } : null;
  }

  // 英超官方在開賽前約一小時就公布正式名單,比 FPL(開賽後才給)早得多。
  // 所以賽前優先用官方的;開賽後改用 live,因為那裡才有進球、換人、紅牌等場中狀態。
  function officialXI(f) {
    const m = officialRec;
    if (!m?.home?.xi?.length || !m?.away?.xi?.length) return null;
    const pic = x => ({ ...x, photo: x.code ? photoOf(x.code) : null });
    const side = s => m[s].xi.map(pic);
    // 官方排位:每一排實際有誰。有這個才畫得出真正的 4-1-4-1(而不是 FPL 粗類的 4-4-2)
    const rowsOf = s => (m[s].rows ? m[s].rows.map(r => r.map(pic)) : null);
    return { m, home: side('home'), away: side('away'),
      formation: { home: m.home.formation, away: m.away.formation },
      rows: { home: rowsOf('home'), away: rowsOf('away') } };
  }


  function lineupSection(f) {
    const live_ = actualXI(f);
    const off = officialXI(f);
    const real = live_ ?? off;                 // 有其一就是「實際」名單,不是推測
    const proj = { home: lineups[f.home], away: lineups[f.away] };
    if (!real && !proj.home && !proj.away) return '';

    const board = (code, list, shape, thisFormation, officialRows, reverseRows = false) => {
      const sh = shapes[code];
      const std = sh?.official
        ? `<b class="mono">${sh.official.formation}</b><span class="pill accent tiny">官方</span>`
        : (sh && !sh.insufficient ? `<b class="mono">${sh.base.label}</b><span class="pill tiny">推導</span>` : null);
      return `
      <div class="card">
        <div class="spread" style="margin-bottom:4px">
          <span class="row" style="gap:8px">${C.badge(code)}<b>${C.name(code)}</b></span>
          ${thisFormation
            ? `<span class="pill ${off || sh?.official ? 'accent' : ''} tiny" title="${off
                ? '英超官方公布的這場陣型'
                : sh?.official
                  ? `依該隊官方陣型(${sh.official.games} 場)排出的預估陣容`
                  : '官方尚無資料,由球員角色推導'}">${thisFormation}</span>`
            : `<span class="pill tiny" title="這場名單的四類人數(FPL 分類)">${shape}</span>`}
        </div>
        ${std ? `<div class="tiny dim" style="margin-bottom:8px">
          常態 ${std}${sh && !sh.insufficient ? `・
          進攻 <span class="mono" style="color:var(--accent)">${sh.attacking.label}</span>・
          防守 <span class="mono" style="color:var(--accent-3)">${sh.defending.label}</span>` : ''}
          </div>` : '<div class="tiny dim" style="margin-bottom:8px">升班馬,英超樣本不足以推導標準陣型</div>'}
        ${/* playerLinks:名字變成按鈕,點了開球員資料 —— 賽後那張球場圖本來就有,賽前這張漏了(使用者 2026-09-03 反映) */''}
        ${C.pitch(list, { photos: true, color: C.team(code).colors?.[0] ?? '#00ff85', officialRows, reverseRows, playerLinks: true })}
      </div>`;
    };

    const xi = real ? real : { home: proj.home?.xi ?? [], away: proj.away?.xi ?? [] };
    const withPhoto = list => list.map(x => ({ ...x, photo: x.photo ?? photoOf(x.code) }));
    const shapeOf = (code, side) => (live_
      ? (live_.m.sides?.[code]?.shape?.label ?? '—')
      : (proj[side]?.shape ?? '—'));
    // 這場的官方陣型與排位:即使名單走 live,陣型與站位仍以官方公布的為準。
    const fmOf = side => off?.formation?.[side] ?? (real ? null : proj[side]?.shape ?? null);
    // live 名單帶著進球、紅牌等場中狀態,官方排位只有站位 —— 用 code 把兩邊接起來,
    // 兩樣都留住:官方的站位 + live 的場中標記。接不齊就回 null,退回 FPL 粗類分排。
    const rowsOf = (side, list) => {
      // 沒有官方名單時,預估名單自己也帶排位(依官方陣型 + 角色分類排的)
      const raw = off?.rows?.[side] ?? (real ? null : proj[side]?.rows ?? null);
      if (!raw) return null;
      // 排位是另一條路徑,頭貼要自己補 —— 少了這行球場圖會整片沒有照片
      const r = raw.map(row => row.map(x => ({ ...x, photo: x.photo ?? photoOf(x.code) })));
      if (!live_ || !off?.rows?.[side]) return r;
      const byCode = new Map(list.filter(p => p.code != null).map(p => [String(p.code), p]));
      const mapped = r.map(row => row.map(p => (p.code != null ? byCode.get(String(p.code)) ?? p : p)));
      return mapped.reduce((a, x) => a + x.length, 0) === list.length ? mapped : null;
    };

    return `
    <div class="section"><h2>${real ? '實際先發陣容' : '預估先發陣容'}</h2>
      <span class="hint">${live_
        ? `官方名單・第 ${live_.m.minute} 分鐘`
        : off
          ? `英超官方公布的正式名單${off.m.kickoff ? `・${C.ageText ? C.ageText(off.m.kickoff) : ''}` : ''}`
          : `推測值,不是官方名單 —— 依球員近期先發紀錄推算`}</span></div>
    <div class="grid g2">
      ${board(f.home, withPhoto(xi.home), shapeOf(f.home, 'home'), fmOf('home'), rowsOf('home', withPhoto(xi.home)), !!off?.rows?.home)}
      ${board(f.away, withPhoto(xi.away), shapeOf(f.away, 'away'), fmOf('away'), rowsOf('away', withPhoto(xi.away)), !!off?.rows?.away)}
    </div>
    ${real ? '' : `<div class="note" style="margin-top:10px">
      <b>這是推測,不是官方公布的名單。</b>
      官方要到開賽前約一小時才公布 —— 在那之前只能從「誰最近一直在先發」反推。
      <div style="margin-top:6px"><b>陣型不是猜的。</b>
        ${[f.home, f.away].every(c => shapes[c]?.official)
          ? `兩隊都用<b>官方公布的陣型</b>把人排進各條線
             (${C.name(f.home)} ${shapes[f.home].official.formation}、${C.name(f.away)} ${shapes[f.away].official.formation}),
             再由球員的角色(中衛/邊後衛/防中/中場/前腰/邊鋒/中鋒)決定誰站哪一格。`
          : `有官方陣型的隊伍就照官方排,沒有的(本季還沒開踢)才由球員角色推導。`}
        ${/* 原本還有一句「先前這裡是用 FPL 的四個粗類分線…20 隊裡有 13 隊顯示成 4-5-1」——
             那是改版紀錄不是給讀者的資訊,2026-09-24 全站掃描時拿掉 */''}
      </div>
      ${proj.home?.basis === 'last' || proj.away?.basis === 'last'
        ? '本季才剛開打,目前主要依據<b>上季</b>的先發紀錄,準度會比賽季中段低不少。'
        : proj.home?.basis === 'mixed'
          ? `本季只進行了 ${proj.home?.rounds ?? 0} 輪,推測同時參考本季與上季,本季佔比會隨輪次增加。`
          : '已累積足夠的本季樣本,推測主要依據本季先發紀錄。'}
      <b>官方名單一公布(約開賽前一小時),這一區就會自動換成正式名單。</b>
    </div>`}
    ${real ? '' : injuryNote(f, proj)}
`;
  }

  function injuryNote(f, proj) {
    const rows = [['home', f.home], ['away', f.away]]
      .map(([k, code]) => {
        const out = proj[k]?.unavailable ?? [];
        const doubt = (proj[k]?.xi ?? []).filter(x => x.doubt);
        if (!out.length && !doubt.length) return '';
        return `<div class="stat-line"><span class="small">${C.teamCell(code, { link: false })}</span>
          <span class="small right">
            ${out.length ? `<span style="color:var(--loss)">缺陣 ${out.map(u => C.esc(u.name)).join('、')}</span>` : ''}
            ${out.length && doubt.length ? '　' : ''}
            ${doubt.length ? `<span style="color:var(--draw)">有疑慮 ${doubt.map(u => C.esc(u.name)).join('、')}</span>` : ''}
          </span></div>`;
      }).filter(Boolean).join('');
    return rows ? `<div class="card" style="margin-top:12px"><h3>傷停與疑慮</h3>${rows}
      <div class="tiny dim" style="margin-top:8px">傷停與禁賽的球員已從上面的預估陣容剔除;
        「有疑慮」的仍列入 —— 那種狀態的球員實際上經常還是先發。</div></div>` : '';
  }

  /* 這一場的模型 vs 市場。重點不是「誰對」——賽前沒人知道 ——
     而是「差多少、差在哪一邊」,以及讀者該用什麼態度看這個差距。 */
  function marketNote(f, p) {
    const m = f.market.probs;
    const gaps = [
      ['home', C.name(f.home) + '勝', p.home - m.home],
      ['draw', '和局', p.draw - m.draw],
      ['away', C.name(f.away) + '勝', p.away - m.away],
    ];
    const biggest = [...gaps].sort((a, b) => Math.abs(b[2]) - Math.abs(a[2]))[0];
    // 已完賽的話就直接對答案:誰給實際結果的機率高,誰這場比較準。
    // 一場定不了輸贏,所以順帶把整季的數字擺出來 —— 免得讀者拿單場當結論。
    const settled = f.played && f.fh != null ? (() => {
      const real = f.fh > f.fa ? 'home' : f.fh === f.fa ? 'draw' : 'away';
      const zh = { home: `${C.name(f.home)}勝`, draw: '和局', away: `${C.name(f.away)}勝` }[real];
      const dm = p[real], dk = m[real];
      return { real, zh, model: dm, market: dk, winner: dm > dk ? '模型' : dm < dk ? '市場' : null };
    })() : null;
    const maxGap = Math.abs(biggest[2]);
    // 三個結果的總偏差,拿來判斷「基本一致」還是「明顯分歧」
    const total = gaps.reduce((a, g) => a + Math.abs(g[2]), 0) / 2;
    const level = total < 0.05 ? 'agree' : total < 0.12 ? 'mild' : 'strong';
    const backtest = meta.model.backtest;
    const mk = backtest.market;
    return `<div class="note ${level === 'strong' ? 'warn' : ''}" style="margin-top:10px">
      ${settled ? `<div style="margin-bottom:8px;padding-bottom:8px;border-bottom:1px solid var(--line)">
        <b>結果是${settled.zh}。</b>賽前本站給 ${C.pct(settled.model, 0)}、市場給 ${C.pct(settled.market, 0)} ——
        ${settled.winner
          ? `<b style="color:${settled.winner === '模型' ? 'var(--accent)' : 'var(--draw)'}">這場${settled.winner}比較準</b>。`
          : '兩邊一樣。'}
        <span class="tiny dim">單場說明不了什麼 —— 機率模型本來就會有低機率事件發生,
        要看的是整季的平均。${mk?.available ? `整季 ${mk.games} 場:本站 RPS ${mk.model.rps}、市場 ${mk.market.rps}。` : ''}</span>
      </div>` : ''}
      <b>${level === 'agree'
        ? '模型和市場看法一致。'
        : level === 'mild'
          ? '模型和市場略有分歧。'
          : '模型和市場明顯分歧 —— 這種時候通常是市場對。'}</b>
      最大的差距在<b>${biggest[1]}</b>:本站 ${C.pct(p[biggest[0]], 0)}、市場 ${C.pct(m[biggest[0]], 0)}
      (相差 ${(maxGap * 100).toFixed(1)} 個百分點)。
      ${/* 2026-09-03 精簡:留下「不要預設是市場錯了」這個判讀提醒(那是界線),
           去水錢的算法與模型看不到什麼搬去模型頁。 */''}
      <div class="tiny dim" style="margin-top:6px">
        兩邊不同時<b>不要預設是市場錯了</b> —— 盤口看得到傷停與輪換,本站模型看不到。${mk?.available
          ? `整季回測:本站 RPS ${mk.model.rps}、市場 ${mk.market.rps}。` : ''}
      </div>
    </div>`;
  }

  // 客隊實際用的顏色跟它自己的主色差多少 —— 差很多就是被換過(兩隊撞色)
  function sameHue(f) {
    const own = C.team(f.away)?.colors?.[0];
    if (!own || !f.colors?.away) return true;
    const hx = s => s.replace('#', '').match(/../g).map(v => parseInt(v, 16));
    const [r1, g1, b1] = hx(own), [r2, g2, b2] = hx(f.colors.away);
    return Math.hypot(r1 - r2, g1 - g2, b1 - b2) < 90;
  }

  /* ── 近況、傷停與拿牌 ──────────────────────────
     這一段刻意跟上面的勝率分開放,而且標題就寫明「沒有進模型」——
     近五戰跟交手紀錄都跑過完整的走查回測(npm run tune:form),
     在沒參與挑係數的賽季上改善不到一個標準誤,所以係數留 0。
     資訊照給,但不能讓讀者以為勝率裡面已經算進去了。 */
  function formSection(f) {
    const H = form?.teams?.[f.home], A = form?.teams?.[f.away];
    if (!H || !A) return '';
    const sh = H.summary, sa = A.summary;
    const av = c => form.teams[c].availability;
    const pct = v => (v == null ? null : v * 100);

    return `
    <div class="section" style="margin-top:18px"><h2>近況、傷停與拿牌</h2>
      <span class="hint">這一段不影響上面的勝率</span></div>
    <div class="card">
      ${C.versus([
        { label: '近五戰場均勝點', h: sh.ppg, a: sa.ppg },
        { label: '近五戰進球', h: sh.gf, a: sa.gf, digits: 0 },
        { label: '近五戰失球', h: sh.ga, a: sa.ga, digits: 0, better: 'low' },
        { label: '傷停佔上場時間', h: pct(av(f.home).missing.minutes), a: pct(av(f.away).missing.minutes),
          digits: 1, unit: '%', better: 'low' },
        { label: '傷停佔進攻產出', h: pct(av(f.home).missing.threat), a: pct(av(f.away).missing.threat),
          digits: 1, unit: '%', better: 'low', hint: 'xGI' },
        { label: '夏天換血幅度', h: pct(av(f.home).departed.minutes), a: pct(av(f.away).departed.minutes),
          digits: 1, unit: '%', better: 'low', hint: '離隊者上季佔比' },
      ], {
        home: f.home, away: f.away, colors: f.colors,
        /* 2026-09-03 精簡:界線(沒進模型、會低估)留著,回測數字與「為什麼用
           上場時間當權重」搬去模型頁 —— 那是方法論,不是讀這一場需要的資訊。 */
        note: `<b>這五列沒有進預測模型</b>,只是賽前參考(<a href="${C.link('model')}">為什麼</a>)。
          傷停兩列算的是<b>確定不能上場</b>的球員佔球隊${av(f.home).baseline === 'current' ? '本季' : '上季'}上場時間與進攻產出的比例;
          「夏天換血幅度」是已轉隊或外借的人。
          ${av(f.home).noBaseline + av(f.away).noBaseline > 0
            ? `<br><b>會低估:</b>兩隊合計 ${av(f.home).noBaseline + av(f.away).noBaseline}
               名球員沒有參考賽季數據(多半是新援),缺陣算不進上面的比例。` : ''}`,
      })}
    </div>

    <div class="grid g2" style="margin-top:16px">
      ${sideCard(f.home, f.colors?.home)}
      ${sideCard(f.away, f.colors?.away)}
    </div>`;
  }

  function sideCard(code, colour) {
    const t = form.teams[code], a = t.availability;
    const dot = `<span style="display:inline-block;width:10px;height:10px;border-radius:2px;
      background:${colour ?? 'var(--accent)'};vertical-align:-1px"></span>`;
    // 勝負用固定的狀態色(綠/黃/紅),不用隊色 —— 隊色是識別,狀態色是結果,
    // 兩者混用的話「紅色」到底代表輸球還是代表某一隊就說不清了。
    const runs = t.recent.map(r => `<i class="frm ${r.res}"
      title="${C.esc(`${r.date}・${r.venue === 'H' ? '主' : '客'}場對 ${C.name(r.opp)}・${r.gf}-${r.ga}`)}">${r.res}</i>`).join('');

    const person = (o, extra = '') => `<div class="stat-line">
      <span class="small">${C.esc(o.name)} <span class="dim tiny">${o.pos}</span></span>
      <span class="tiny dim">${extra}</span></div>`;

    return `<div class="card">
      <h3>${dot} ${C.esc(C.name(code))} 近況</h3>
      <div class="row" style="gap:8px;align-items:center;margin-bottom:8px">
        <span class="form-run">${runs}</span>
        <span class="small dim">${t.summary.w}勝 ${t.summary.d}和 ${t.summary.l}負・
          進 ${t.summary.gf} 失 ${t.summary.ga}</span>
      </div>
      ${t.recent.map(r => `<div class="stat-line">
        <span class="small dim mono">${C.dateFull(r.date)}</span>
        <span class="small">${r.venue === 'H' ? '主' : '客'} vs ${C.teamLink(r.opp)}
          <b class="mono">${r.gf}-${r.ga}</b></span></div>`).join('')}

      <div class="small muted" style="margin:12px 0 4px">確定缺陣${a.outCount > a.out.length ? `(共 ${a.outCount} 人,列出影響最大的 ${a.out.length} 位)` : ''}</div>
      ${a.out.length
        ? a.out.map(o => person(o, `${(o.minutesShare * 100).toFixed(1)}% 上場時間・${C.esc(o.statusZh)}`)).join('')
        : '<div class="dim small">沒有確定缺陣的球員</div>'}

      ${a.departed.count ? `<div class="small muted" style="margin:10px 0 4px">夏天離隊
        <span class="dim tiny">(不算這場的傷兵)</span></div>
        <div class="stat-line"><span class="small">${a.departed.names.map(C.esc).join('、')}${a.departed.count > a.departed.names.length ? ` 等 ${a.departed.count} 人` : ''}</span>
          <span class="tiny dim">上季佔 ${(a.departed.minutes * 100).toFixed(1)}% 上場時間</span></div>` : ''}

      ${a.doubt.length ? `<div class="small muted" style="margin:10px 0 4px">有疑慮(可能趕不上)</div>
        ${a.doubt.map(o => person(o, `${(o.minutesShare * 100).toFixed(1)}% 上場時間${o.chanceNext != null ? `・${o.chanceNext}% 機會出賽` : ''}`)).join('')}` : ''}

      <div class="small muted" style="margin:12px 0 4px">本季拿牌</div>
      ${a.cards.length
        ? a.cards.map(c => `<div class="stat-line">
            <span class="small">${C.esc(c.name)} <span class="dim tiny">${c.pos}</span></span>
            <span class="tiny">
              ${c.yellow ? `<span class="pill tiny" style="border-color:#ffb02055;color:var(--draw)">黃 ${c.yellow}</span>` : ''}
              ${c.red ? `<span class="pill bad tiny">紅 ${c.red}</span>` : ''}
              ${c.watch && c.watch.away === 1 ? `<span class="pill bad tiny">再一張停 ${c.watch.ban} 場</span>` : ''}
            </span></div>`).join('')
        : '<div class="dim small">本季還沒有人拿牌</div>'}
      <div class="tiny dim" style="margin-top:6px">英超規則:球隊第 19 場之前累積 5 張黃牌停 1 場,
        第 32 場之前 10 張停 2 場。目前踢了 ${a.teamMatches} 場。</div>
    </div>`;
  }

  function h2hHtml(f, rec) {
    if (!rec) return `<div class="dim small">${meta.h2hSeasons?.[0] ?? ''} 以來沒有在${C.LEAGUES[C.league()]?.zh ?? '本聯賽'}交手過(多半是剛升上來或剛降下來的球隊)。</div>`;
    const homeIsA = [f.home, f.away].sort()[0] === f.home;
    return `<div class="row small" style="justify-content:space-between">
        <span>${C.teamLink(f.home)} <b>${homeIsA ? rec.aWin : rec.bWin}</b> 勝</span>
        <span class="dim">和 ${rec.draw}</span>
        <span><b>${homeIsA ? rec.bWin : rec.aWin}</b> 勝 ${C.teamLink(f.away)}</span>
      </div>
      <div style="margin-top:8px">${rec.list.slice(0, 6).map(m => `
        <div class="stat-line"><span class="small dim mono">${C.dateFull(m.date)}</span>
          <span class="small">${C.teamLink(m.home)} <b class="mono">${m.fh}-${m.fa}</b> ${C.teamLink(m.away)}</span></div>`).join('')}</div>`;
  }

  function squadHtml(code) {
    const key = players.filter(p => p.team === code && p.last && p.last.minutes >= 450)
      .sort((a, b) => b.last.xgi90 - a.last.xgi90).slice(0, 4);
    const out = players.filter(p => p.team === code && p.news && p.status !== 'a' && !/joined|loan|left/i.test(p.news));
    return `<div><div class="small muted" style="margin-bottom:4px">${C.teamCell(code, { link: false })}</div>
      ${key.map(pl => `<div class="stat-line"><span class="small">${C.esc(pl.name)} <span class="dim tiny">${pl.posZh}</span></span>
        <b class="mono small">${pl.last.xgi90}</b></div>`).join('') || '<div class="dim small">上季無足夠出場資料</div>'}
      ${out.length ? `<div class="tiny" style="margin-top:6px;color:var(--loss)">
        傷停:${out.slice(0, 5).map(x => C.esc(x.name)).join('、')}</div>` : ''}</div>`;
  }

} catch (err) { C.fail(err); }
