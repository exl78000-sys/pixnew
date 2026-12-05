import * as C from './core.js?v=e16c2d1a';
import { followedIn } from './follow.js?v=02130043';

// 有英格蘭盃賽(足總盃/聯賽盃)的聯賽。用集合不用「是不是某一個」的二元式
const ENGLISH_CUPS = new Set(['pl', 'en2']);

/* ── 賽程列表 + 單場速覽抽屜(共用模組) ─────────────────────────
   原本是獨立的 page-fixtures.js。「總覽」與「賽程與預測」合併成一頁之後,
   這段程式被合併頁使用;**抽成模組而不是複製過去** ——
   複製的話同一份列表會有兩個版本,改了一邊另一邊悄悄過期
   (戰術頁的風格卡、賽前分析頁的陣容對照都踩過這個坑)。

   呼叫端負責:載資料、畫篩選器的 HTML、提供掛載點的 id。
   這裡負責:表格、抽屜、深連結 ?id=、倒數計時。 */
export function mountFixtureList({
  meta, teams, fixtures, results, reports, analysis,
  listId = 'fixtureList', countId = 'fxCount',
  selectIds = { season: 'fSeason', round: 'fRound', team: 'fTeam', state: 'fState' },
}) {
  /* 這裡原本有一個 `basic = meta.edition === 'basic'` 旗標,四個地方用它分岔 ——
     而它問的是「是不是西甲」。英冠沒有 edition,於是走了英超那條路:
     難度欄整季 552 列全是「—」(永遠空白的欄位,鐵則三),而市場賠率明明有 81 場卻不顯示。
     現在每一處都問**資料有沒有那個欄位**。 */
  const teamBy = new Map(teams.map(t => [t.code, t]));
  // 難度是 FPL 特有的欄位(英超 380/380、西甲與英冠 0)。沒有就不要立一整欄「—」
  const hasDifficulty = fixtures.some(f => f.difficulty);
  const bySeason = season => season === meta.currentSeason
    ? fixtures
    : results.filter(m => m.season === season).map(m => ({ ...m, kickoff: null }));
  /* 賽後報告只問索引(`reports.index`,「季|主|客」→ 場次 id;2026-09-26 起本季也是逐場檔):
     這張表只需要「有沒有」,本體在讀者點開速覽時才載(openMatch)。
     整份內嵌的時候首頁揹 3.2 MB 只為了這個布林值 —— 而且 live.json 裡還有一份一模一樣的。 */
  const hasReport = f => C.hasMatchReport(reports, f);
  /* 往季的賽後報告不在本季的索引裡,
     它們是 `match-reports/{季}/{id}.json` 逐場檔,`reports.archive.ids` 是索引。
     這一行原本寫死 `f.season === meta.currentSeason` —— 上一季的列因此沒有連結,
     而 2026-09-16 起那些報告是真的存在的(「東西在但沒有按鈕」)。 */
  const archived = new Set(reports.archive?.ids ?? []);
  const hasFullAnalysis = f => (f.season === meta.currentSeason
    ? (f.played
      ? hasReport(f) || !!analysis.post[C.reportKey(f)]
      : !!analysis.pre[C.pairKey(f)])
    : archived.has(f.id));

  /* 已完賽場次的賽前機率:快照優先、沒有才用走查回測(見「模型」欄的說明) */
  const preOf = f => f.prediction ?? f.prematch ?? null;
  const render = () => {
    const season = document.getElementById(selectIds.season).value;
    const isCurrent = season === meta.currentSeason;
    const r = document.getElementById(selectIds.round).value;
    const t = document.getElementById(selectIds.team).value;
    const st = document.getElementById(selectIds.state).value;
    const rows = bySeason(season).filter(f =>
      (!r || f.round === +r) && (!t || f.home === t || f.away === t) &&
      (!st || (st === '已賽' ? f.played : !f.played)));
    const withReport = rows.filter(f => hasReport(f)).length;
    document.getElementById(countId).textContent =
      `共 ${rows.length} 場${withReport ? `・其中 ${withReport} 場有完整賽後分析` : ''}`;
    /* 關注的球隊(這個聯賽的)。**在這裡取一次,不要每一列都讀 localStorage** ——
       一輪 10 場 × 兩隊就是 20 次同步讀取。★ 只在關注的那一隊旁邊出現:
       每一列都掛一顆空星的話,整張表看起來都在閃,而重點標記的意義就是「只有少數」。 */
    /* fold:視窗放不下時收欄的優先序(數字越大越先收;規則在 core.js 的 foldPlan)。
       難度與大 2.5 是附加資訊、模型命中只有已完賽的列才有內容、倒數在開賽時間旁邊 ——
       球隊、比分與機率條永遠不收。1200px 視窗量過:英冠的隊名最長,要收到模型那一欄才塞得下。 */
    const mine = followedIn(C.league());
    const star = code => (mine.has(code) ? '<span class="followstar on" title="你關注的球隊" aria-label="你關注的球隊">★</span>' : '');
    document.getElementById(listId).innerHTML = C.table(rows, [
      { key: 'date', label: isCurrent ? '開賽時間' : '日期', value: f => f.kickoff ?? f.date,
        render: f => `<span class="small">${f.kickoff ? C.kickoffLocal(f.kickoff) : C.dateFull(f.date)}</span>` },
      { key: 'cd', label: isCurrent ? '倒數' : '狀態', value: f => f.kickoff ?? '', sortable: false, fold: 1,
        render: f => (f.played
          ? (hasReport(f) ? '<span class="pill accent tiny">有賽後分析</span>' : '<span class="dim small">完場</span>')
          : (f.kickoff ? `<span class="small">${C.countdown(f.kickoff)}</span>` : '<span class="dim small">時間待定</span>')) },
      { key: 'round', label: '輪', value: f => f.round, num: true },
      { key: 'home', label: '主隊', value: f => C.name(f.home), render: f => `${star(f.home)}${C.teamCell(f.home)}` },
      { key: 'score', label: '比分 / 預期', value: f => (f.played ? f.fh - f.fa : 0), sortable: false,
        render: f => f.played
          ? `<b class="mono" style="font-size:14px">${f.fh} - ${f.fa}</b>${f.scoreProvisional ? ` <span class="pill warn tiny" title="${C.esc(C.provisionalTitle(f))}">暫定</span>` : ''}`
          : `<span class="mono dim">${f.prediction.xgHome} : ${f.prediction.xgAway}</span>` },
      { key: 'away', label: '客隊', value: f => C.name(f.away), render: f => `${star(f.away)}${C.teamCell(f.away)}` },
      { key: 'prob', label: isCurrent ? '主 / 和 / 客' : '賽前機率', value: f => f.prediction?.home ?? 0, sortable: false,
        render: f => (f.prediction ? C.probBar(f.prediction) : '<span class="dim small">—</span>') },
      /* 模型命中只有「已完賽而且留著賽前預測」的列才有內容。英冠德義法的已完賽場次不留預測(西甲只有少數),
         那幾個聯賽這一欄**整欄都是「—」**(2026-10-31 全站掃描量到)—— 這一批列裡一場都沒有就不出欄(鐵則三) */
      /* 已完賽場次的賽前預測有兩種:開賽前凍結的快照(prediction,當時站上真的顯示的那一份)與走查回測
         (prematch,2026-10-31 起:每一批只用更早已踢完的賽果配適,同一套模型,但**不是**當時站上的數字)。
         有快照用快照;回測的那幾場標「回測」,滑上去講清楚 */
      ...(!rows.some(f => f.played && preOf(f)) ? [] : [{ key: 'hit', label: '模型', value: f => hitScore(f), sortable: false, fold: 2, title: '賽前機率最高的結果是否命中',
        render: f => {
          const p = f.played ? preOf(f) : null;
          if (!p) return '—';
          const pick = [['home', p.home], ['draw', p.draw], ['away', p.away]].sort((a, b) => b[1] - a[1])[0][0];
          const real = f.fh > f.fa ? 'home' : f.fh === f.fa ? 'draw' : 'away';
          const wf = !f.prediction && f.prematch;
          const tip = wf ? ' title="走查回測:只用這一場之前已踢完的賽果配適同一套模型(Poisson + Elo 平均)得到的賽前機率 —— 不是當時站上顯示的那一份(本站沒有存)"' : '';
          return pick === real
            ? `<span class="pill accent tiny"${tip}>${wf ? '回測' : ''}命中 ${C.pct(p[real], 0)}</span>`
            : `<span class="pill tiny"${tip}>${wf ? '回測' : ''}失準 ${C.pct(p[real], 0)}</span>`;
        } }]),
      { key: 'over', label: '大 2.5', value: f => f.prediction?.over25 ?? 0, num: true, fold: 3,
        render: f => (f.prediction ? C.pct(f.prediction.over25, 0) : '—') },
      ...(!hasDifficulty ? [] : [{ key: 'diff', label: '難度', value: f => (f.difficulty ? f.difficulty.home + f.difficulty.away : 0), num: true, fold: 4,
        title: 'FPL 官方賽程難度(主/客,1~5)',
        render: f => f.difficulty ? `<span class="small dim">${f.difficulty.home} / ${f.difficulty.away}</span>` : '—' }]),
      { key: 'article', label: '分析', value: () => 0, sortable: false,
        // 直達完整分析,不用先開抽屜再點一次
        render: f => (hasFullAnalysis(f)
          ? `<a class="pill info tiny" href="${C.link('analysis', { id: f.id })}"
               onclick="event.stopPropagation()">${f.played ? '賽前／賽後對比' : '完整賽前分析'} →</a>` : '') },
    /* 點列直接進完整分析,不先開抽屜(使用者回饋:多一跳沒有意義)。
       **已賽的本季場次一律直達** —— 剛完場、報告還沒生成的空窗期,分析頁自己會
       降級成賽前分頁 + 比分,不需要在這裡擋。抽屜只留給往季賽果與
       還沒有賽前分析的未來場次,那裡它就是全部內容。 */
    ], { sortKey: 'date', desc: false,
      /* 手機(≤ 640px)改畫卡片(2026-11-07,使用者:「手機介面優化」):表在 390px 寬只看得到主隊,
         客隊、比分與機率條都在橫捲的另一端。卡片:上面一行時間 + 輪次 / 倒數或狀態,下面「主隊 | 比分或預期 | 客隊」,
         再下面機率條。分析連結不另外放 —— 整張卡片可點,點下去的去處跟表的那一列相同(onRow)。 */
      card: f => {
        const side = (code, home) => `<span class="${home ? 'h' : 'a'}">${home ? `${star(code)}<span class="nm">${C.esc(C.name(code))}</span>${C.badge(code)}`
          : `${C.badge(code)}<span class="nm">${C.esc(C.name(code))}</span>${star(code)}`}</span>`;
        const state = f.played
          ? (hasReport(f) ? '<span class="pill accent tiny">有賽後分析</span>' : '<span class="dim">完場</span>')
          : (f.kickoff ? C.countdown(f.kickoff, { seconds: false }) : '<span class="dim">時間待定</span>');
        const mid = f.played
          ? `<b class="mono">${f.fh} - ${f.fa}</b>${f.scoreProvisional ? `<div><span class="pill warn tiny" title="${C.esc(C.provisionalTitle(f))}">暫定</span></div>` : ''}`
          : (f.prediction ? `<span class="mono dim small" title="預期進球">${f.prediction.xgHome} : ${f.prediction.xgAway}</span>` : '<span class="dim">vs</span>');
        return `<div class="mcard-top"><span class="left">${f.kickoff ? C.kickoffLocal(f.kickoff) : C.dateFull(f.date)}<span>・第 ${f.round} 輪</span></span><span>${state}</span></div>
          <div class="mcard-row">${side(f.home, true)}<span class="mid">${mid}</span>${side(f.away, false)}</div>
          ${f.prediction && !f.played ? `<div class="mcard-sub">${C.probBar(f.prediction)}</div>` : ''}`;
      },
      /* 關注的球隊的場次標一列底色 + 主客隊名旁邊的 ★(2026-09-14)。
         **順序不動** —— 這張表預設照開賽時間排,搬動的話「下一輪什麼時候踢」就看不出來了;
         而且讀者本來就會用上面的球隊篩選器只看一支隊。 */
      rowClass: f => (mine.has(f.home) || mine.has(f.away) ? 'followed' : ''),
      onRow: f => ((f.season === meta.currentSeason && f.played) || hasFullAnalysis(f)
      ? (location.href = C.link('analysis', { id: f.id })) : openMatch(f)) });
    C.startCountdowns();
  };

  const hitScore = f => {
    const p = f.played ? preOf(f) : null;
    if (!p) return -1;
    const real = f.fh > f.fa ? 'home' : f.fh === f.fa ? 'draw' : 'away';
    return p[real];
  };
  ['season', 'round', 'team', 'state'].forEach(k => {
    const el = document.getElementById(selectIds[k]);
    if (el) el.onchange = render;
  });

  /* 深連結:?team=<隊碼> 進來就把球隊篩選預設好,並捲到賽程表。

     這一張表本來就有球隊/賽季/輪次/狀態四個篩選,還有預測、賽果與賽後報告 ——
     球隊頁要「看這支球隊的完整賽程」時,該做的是連進來這裡,
     **不是另外做一個賽程頁**。做第二份的話,改了一邊另一邊會悄悄過期
     (歐冠與足球知識就是為了這條才收在 lib/)。

     隊碼對不上就當沒帶(不要靜靜篩成空的,那看起來像這支球隊沒有比賽)。 */
  {
    const want = C.qs('team');
    const el = want && document.getElementById(selectIds.team);
    if (el && [...el.options].some(o => o.value === want)) {
      el.value = want;
      /* **輪次要一起放開。** 輪次篩選預設是「下一輪」,只設球隊的話
         「看完整賽程」會只剩一場 —— 連結講的是完整賽程,給一場就是說了不算。 */
      const round = document.getElementById(selectIds.round);
      if (round) round.value = '';
      /* 從球隊頁的「看完整賽程」進來的,要的是**未來的比賽** ——
         狀態預設成未賽。已賽的切一下狀態就有,預設塞整季會讓下一場沉在中間。 */
      const st = document.getElementById(selectIds.state);
      if (st) st.value = '未賽';
      requestAnimationFrame(() => el.closest('.filters')?.scrollIntoView({ block: 'start' }));
      appendCupFixtures(want);
    }
  }
  render();

  /* 速覽抽屜。刻意只放「這一場的結果或機率」——
     陣容、戰術對比、交手紀錄、近況傷停全部在賽前分析頁,
     以前這裡各複製了一份,而且是比較差的版本(戰術雷達寫死綠藍兩色、
     數據對比沒有隊色對照條、傷停用字串比對而不是傷停模組)。
     一份資料兩個地方畫,改了一邊另一邊就會悄悄過期 —— 所以只留一份。 */
  /* 抽屜裡的兩隊對比。條件從「是不是西甲」改成**這一場有沒有更完整的地方可看**:
     有賽前 / 賽後分析頁的場次不重複畫(上面已經給了直達連結),沒有的才在抽屜裡給對比。
     三個聯賽都適用 —— 英冠的球隊沒有 tactics(xg: false),兩邊都沒有就什麼都不畫。 */
  function teamComparison(f) {
    if (hasFullAnalysis(f)) return '';
    const h = teamBy.get(f.home), a = teamBy.get(f.away);
    const ht = h?.tactics, at = a?.tactics;
    if (!ht && !at) return '';
    const val = (obj, path) => path.reduce((v, key) => v?.[key], obj) ?? null;
    const rows = [
      { label: 'Elo', h: h?.elo ?? null, a: a?.elo ?? null, digits: 0 },
      { label: '上季名次', h: h?.lastSeason?.pos ?? null, a: a?.lastSeason?.pos ?? null, digits: 0, better: 'low' },
      { label: '場均勝點', h: h?.lastSeason?.ppg ?? null, a: a?.lastSeason?.ppg ?? null },
      { label: '場均進球', h: val(ht, ['attack', 'goals90']), a: val(at, ['attack', 'goals90']) },
      { label: '場均失球', h: val(ht, ['defence', 'conceded90']), a: val(at, ['defence', 'conceded90']), better: 'low' },
      { label: 'xG / 場', h: val(ht, ['attack', 'xG90']), a: val(at, ['attack', 'xG90']) },
      { label: 'xGA / 場', h: val(ht, ['defence', 'xGA90']), a: val(at, ['defence', 'xGA90']), better: 'low' },
      { label: '定位球 xG / 場', h: val(ht, ['setPieces', 'xG90']), a: val(at, ['setPieces', 'xG90']), digits: 3 },
      { label: '快速進攻 xG 佔比', h: val(ht, ['attack', 'fastXGShare']), a: val(at, ['attack', 'fastXGShare']), unit: '%', digits: 1 },
    ];
    const summary = (t, tac) => `<div>
      <div class="row" style="gap:7px">${C.badge(t.code)}<b>${C.esc(t.en)}</b></div>
      <div class="small muted" style="margin-top:5px">主要陣型：<b class="mono">${tac?.formation?.primary ?? '—'}</b></div>
      <div class="tags" style="margin-top:6px">${(tac?.tags ?? []).slice(0, 3).map(x => `<span class="pill tiny">${C.esc(x)}</span>`).join('') || '<span class="tiny dim">上季西甲樣本從缺</span>'}</div>
    </div>`;
    return `<div class="card"><div class="spread"><h3 style="margin:0">兩隊上季攻守與風格對比</h3><span class="pill tiny">${meta.lastSeason}</span></div>
      <div class="grid g2" style="margin:10px 0">${summary(h, ht)}${summary(a, at)}</div>
      ${C.versus(rows, {
        home: f.home, away: f.away, colors: f.colors,
        note: `${meta.lastSeason} 球隊層級真實賽果與 Understat 摘要；升班馬沒有樣本的欄位顯示從缺。這張卡只供對照，不是模型額外加權。`,
      })}
    </div>`;
  }

  async function openMatch(f) {
    const p = f.prediction;
    // 報告本體點開才載(逐場檔);沒有的話下面那句「還沒到齊」照講
    const rep = await C.loadMatchReport(reports, f);
    const full = `<a class="pill accent" href="${C.link('analysis', { id: f.id })}">${f.played ? '完整賽前／賽後對比' : '完整賽前分析'} →</a>`;

    C.drawer(`${C.badge(f.home)} ${C.name(f.home)} <span class="dim">vs</span> ${C.name(f.away)} ${C.badge(f.away)}`, `
      <div class="card">
        <div class="spread"><span class="small dim">${f.kickoff ? C.kickoffLocal(f.kickoff) : C.dateFull(f.date)}・${f.season}・第 ${f.round} 輪
          ${f.kickoff && !f.played ? `・開賽倒數 ${C.countdown(f.kickoff)}` : ''}
          ${f.kickoff && f.date < meta.asOf && !f.played ? '<span class="pill warn tiny">賽果待更新</span>' : ''}</span>
          ${f.scoreProvisional ? `<span class="pill warn tiny" title="${C.esc(C.provisionalTitle(f))}">暫定</span>` : ''}
          <span class="pill ${f.played ? '' : 'info'}">${f.played ? '完場' : '未開賽'}</span></div>
        ${f.played ? `<div class="scoreline" style="margin:14px 0">
            <div class="side">${C.badge(f.home)}<b>${C.name(f.home)}</b></div>
            <div class="sc">${f.fh} : ${f.fa}</div>
            <div class="side away">${C.badge(f.away)}<b>${C.name(f.away)}</b></div>
          </div>` : ''}
        ${p ? `<div style="margin:12px 0">${C.probBar(p)}</div>` : '<div class="dim small">這場沒有留下賽前預測。</div>'}
        ${/* 市場賠率:有就顯示。原本綁在 edition 上,所以英超 40 場、英冠 81 場有資料卻都不印 */''}
        ${f.market ? `<div class="note info" style="margin-top:10px">
          <b>專業市場去水機率</b>：主勝 ${C.pct(f.market.probs.home)}、和局 ${C.pct(f.market.probs.draw)}、客勝 ${C.pct(f.market.probs.away)}；
          十進位賠率 ${f.market.decimals.home} / ${f.market.decimals.draw} / ${f.market.decimals.away}，水錢 ${C.pct(f.market.overround)}。
          <span class="dim">${f.market.source}，這是市場定價共識，不代表實際資金流向。</span>
        </div>` : ''}
        ${f.played && p ? (() => {
          const ZH = { home: '主勝', draw: '和局', away: '客勝' };
          const real = f.fh > f.fa ? 'home' : f.fh === f.fa ? 'draw' : 'away';
          const pick = [['home', p.home], ['draw', p.draw], ['away', p.away]].sort((a, b) => b[1] - a[1])[0];
          const hit = pick[0] === real;
          return `<div class="note ${hit ? 'info' : ''}">賽前模型最看好${ZH[pick[0]]}(${C.pct(pick[1], 0)}),
            實際是<b>${ZH[real]}</b>,模型給這結果 <b>${C.pct(p[real], 0)}</b> —— ${hit ? '判斷正確' : '沒有命中'}。
            預期比分 ${p.xgHome}:${p.xgAway},實際 ${f.fh}:${f.fa}。</div>`;
        })() : ''}
        ${/* g3 的自動欄寬在 680px 的抽屜裡只排得下兩欄,第三項會單獨掉到下一行。
             這三個值都很短,直接指定三等分即可,手機上(抽屜滿版 ~390px)也還有餘裕。 */ ''}
        ${p ? `<div class="grid g3" style="margin-top:10px;grid-template-columns:repeat(3,1fr)">
          <div><div class="tiny dim">${f.played ? '賽前預期進球' : '預期進球'}</div><div class="mono"><b>${p.xgHome}</b> : <b>${p.xgAway}</b></div></div>
          <div><div class="tiny dim">大於 2.5 球</div><div class="mono"><b>${C.pct(p.over25)}</b></div></div>
          <div><div class="tiny dim">雙方進球</div><div class="mono"><b>${C.pct(p.btts ?? 0)}</b></div></div>
        </div>
        <div class="small dim" style="margin-top:10px">
          最可能比分 ${(p.topScores ?? []).map(s => `<span class="pill">${s.s} <span class="dim">·</span> ${C.pct(s.p, 0)}</span>`).join(' ')}
        </div>` : ''}
        ${hasFullAnalysis(f) ? `<div class="spread" style="margin-top:14px;align-items:center">
          <span class="tiny dim">${f.played ? '賽前模型、市場共識、實際 xG、陣容與賽後解讀都能並排查看' : '陣容、戰術對比、歷來交手、近況與傷停都在那一頁'}</span>${full}</div>` : ''}
      </div>

      ${teamComparison(f)}

      ${/* 沒有賽後報告時的那一句。原本兩個版本靠 edition 選,而英超那句
             (「沒有逐球員的出場資料」)是**我們沒有驗證過的原因** —— 拿不到報告可能是
             上游還沒發、也可能是完整性檢查沒過。改成一句三個聯賽都成立的實話。 */''}
      ${rep ? C.matchReportCards(rep) : (f.played
        ? '<div class="note">這場的完整賽後資料還沒到齊 —— 球隊統計、正式陣容、事件與球員評分要全部通過核對才會顯示,不放半成品。上游補上之後會自動出現。</div>'
        : '')}`);
  }

  /* 該球隊的盃賽場次(2026-08-29 加)。聯賽賽程表刻意不混盃賽
     (「本季 380 場」不能突然變 500 場),所以盃賽另起一個區塊掛在表格後面。
     資料一律取英超目錄那一份(cups 只有那裡有;ucl 各聯賽是相同複本)。
     cups.json 有 1.8MB,**只在帶 ?team= 進來時才載**,平常的賽程表不揹這個重量。

     比對用 code 優先、隊名備援 —— cups 的名冊只認英超那 27 支,
     英冠球隊(例如 Millwall)在盃賽資料裡只有名字沒有 code。 */
  async function appendCupFixtures(code) {
    const host = document.getElementById('fixtureList');
    if (!host) return;
    const box = document.createElement('div');
    box.id = 'teamCupFixtures';
    host.after(box);
    try {
      const { data: shared } = await C.loadFrom('pl', ['cups', 'ucl']);
      const team = teams.find(t => t.code === code);
      const names = new Set([team?.en, team?.of, C.name(code)].filter(Boolean).map(x => x.toLowerCase()));
      const isMine = side => side && (side.code === code || names.has(String(side.name ?? '').toLowerCase()));

      const rows = [];
      for (const cup of shared.cups?.cups ?? []) {
        const season = cup.seasons?.find(x => x.current);
        for (const r of season?.rounds ?? []) {
          for (const m of r.matches) {
            if (m.played || (!isMine(m.home) && !isMine(m.away))) continue;
            const home = isMine(m.home);
            const opp = home ? m.away : m.home;
            /* 上游抽籤後常先給「日期 + 00:00Z」的占位 —— 半夜整點 UTC 不會有球賽,
               照印會變成「台北 08:00 開球」這種假時間。日期照給,時間標待定。 */
            const placeholder = typeof m.kickoff === 'string' && m.kickoff.endsWith('T00:00:00Z');
            rows.push({ comp: cup.zh, stage: r.stage,
              kickoff: placeholder ? null : m.kickoff,
              dateOnly: placeholder ? m.kickoff.slice(0, 10) : null,
              home, opp: opp?.name ?? '待定' });
          }
        }
      }
      rows.sort((a, b) => String(a.kickoff ?? a.dateOnly ?? '9') < String(b.kickoff ?? b.dateOnly ?? '9') ? -1 : 1);

      // 歐冠:新賽季只有抽籤時,列出抽到的對手(還沒有時間,不假裝有)
      const drawSeason = (shared.ucl?.seasons ?? []).find(x => x.availability === 'draw-only');
      const drawRow = drawSeason?.draw?.rows?.find(r => r.code === code);

      if (!rows.length && !drawRow) { box.remove(); return; }
      box.innerHTML = `
        <div class="section" style="margin-top:18px"><h2>盃賽場次</h2>
          <span class="hint">聯賽賽程表刻意不混盃賽,所以另列在這裡・<a href="${C.link('cups')}">盃賽頁 →</a></span></div>
        <div class="card">
          ${rows.map(r => `<div class="stat-line">
            <span class="small"><span class="pill tiny">${C.esc(r.comp)}</span>
              ${C.esc(C.cupStageZh(r.stage))}・${r.home ? '主' : '客'} vs ${C.esc(r.opp)}</span>
            <span class="mono small dim">${r.kickoff ? C.kickoffLocal(r.kickoff)
              : r.dateOnly ? `${C.dateFull(r.dateOnly)}・時間待定` : '時間待定'}</span>
          </div>`).join('')}
          ${drawRow ? `<div class="stat-line"><span class="small"><span class="pill tiny">歐冠</span>
              ${C.esc(drawSeason.label)} 聯賽階段・已抽籤</span>
            <span class="tiny dim">對手:${[...(drawRow.home ?? []), ...(drawRow.away ?? [])].map(o => C.esc(o.name)).join('、')}
              ・開球時間上游未公布</span></div>` : ''}
          <div class="tiny dim" style="margin-top:8px">只列<b>已排定或已抽籤</b>的未賽場次。${
            /* **不要寫成 `!== 'es1'`。** 那是「不是西甲就是英超」的二元式(CLAUDE.md 那一整條坑),
               而這句話裡還寫著「英超球隊」—— 站在英冠看一支英冠球隊的頁面,畫面上會告訴他
               這是英超球隊的事。足總盃是英格蘭的盃賽,頂兩級都在第三輪進場,所以用集合判斷、
               句子也不指定某一級。 */
            ENGLISH_CUPS.has(C.league()) ? '足總盃的英超與英冠球隊要到第三輪(一月)才進場,抽籤前這裡不會有足總盃。' : ''}</div>
        </div>`;
    } catch { box.remove(); /* 盃賽資料載不到就不畫,不擋聯賽表 */ }
  }

  const id = C.qs('id');

  // 深連結:?id=<場次> 直接開那一場的速覽
  const deepLink = C.qs('id');
  if (deepLink) { const f = fixtures.find(x => x.id === deepLink); if (f) openMatch(f); }
}
