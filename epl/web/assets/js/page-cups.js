import * as C from './core.js?v=f4350209';
import { followedAnywhere } from './follow.js?v=02130043';
import { renderUclView } from './ucl-view.js?v=82d20ab3';
import { renderIntlView } from './intl-view.js?v=3af87264';

const app = document.getElementById('app');

/* 盃賽的球隊身分(隊徽與隊名)。載入資料後填入,查法一律走 core.js 的 cupCrest / cupName。
   **不要改回 C.badge(t.code) / C.name(t.code)** —— 那兩個查的是「目前聯賽」的名冊,
   站在西甲時 27 支英格蘭球隊一支都查不到,整張表變成灰色三字母代碼(實測 74 個)。 */
let CUP_IDENT = { clubs: new Map(), crests: {} };

/* 換分頁時把 ?cup= 寫進網址(重新整理停在同一個分頁),順手拿掉 ?team=(國家隊的球隊頁只屬於國家隊分頁)。
   replaceState:上一頁回到上一個**頁面**,不是在分頁之間倒退。單檔版的網址本身是路由(#cups?…),照它的寫法改。 */
function writeComp(key) {
  try {
    if (C.BUNDLE) {
      const [pg, q] = (location.hash.slice(1) || 'cups').split('?');
      const params = new URLSearchParams(q ?? '');
      params.set('cup', key); params.delete('team');
      history.replaceState(null, '', `#${pg}?${params}`);
    } else {
      const u = new URL(location.href);
      u.searchParams.set('cup', key); u.searchParams.delete('team');
      history.replaceState(null, '', u);
    }
  } catch { /* 網址寫不進去不影響內容 */ }
}

/* 盃賽頁。三件事跟聯賽頁不一樣,而且都會影響怎麼寫:

   1. **一百多支球隊,本站只認得英超那 20 支。** 認不得的只給名字,
      不掛隊徽也不給連結 —— 不編一個假的身分(鐵則三)。涵蓋率直接標在畫面上。
   2. **沒有預測。** 盃賽要另一套模型(延長、PK、實力差距極大的對戰),
      現有的 Dixon-Coles 沒有在盃賽上驗收過。沒有回測證據就不上(鐵則二),
      所以這一頁**沒有預測**,而且要講清楚為什麼 —— 但 2026-09-13 起**有賽後報告**了
      (FotMob 逐場詳情,單場頁 `cup-match.html`),所以不要再寫「這一頁只有賽果」。
   3. **比分有三層**:90 分鐘、延長後、PK。只顯示最終比分會把
      「1-1 PK 5-4」講成「1-1」—— 那不是少一個欄位,是把冠軍講錯。 */

const KO = m => (m.kickoff ? C.kickoffLocal(m.kickoff) : '待定');

// 認得的球隊給隊徽與連結,認不得的只給名字。這個分岔是整頁最常出現的東西
/* 哪幾場有賽後報告(cup-details.json 的索引)。按鈕的條件是「**有東西可看**」——
   不是「已完賽」:已完賽但還沒抓到詳情的場次給按鈕,點進去是一句「沒有報告」,
   那就是「按鈕在但點了沒東西」(歐冠那條坑的反面)。 */
let CUP_REPORTS = {};

/* 球員榜(cup-details.json 的 players 區塊,2026-09-15)。**宣告在模組層最上面** ——
   下面的 cupLeaderBoards 是在頂層流程裡被呼叫的,const 不像函式宣告會提升,
   放在檔尾就是暫時死區(球員頁那一輪剛踩過:整區不見、只有 console 一行 ReferenceError)。 */
let CUP_PLAYERS = {};

/* 關注的球隊(不分聯賽 —— 盃賽裡的 BUR 就是 Burnley,他今年在哪一級無關)。
   在模組層取一次:一輪一百多場、每場兩隊,每一格都讀 localStorage 太浪費。
   這裡的 ★ 是**純標記不是按鈕** —— 這一格點下去是進球隊頁,再塞一個切換會誤觸。 */
let CUP_FOLLOWED = new Set();

function teamCell(t, { align = 'left' } = {}) {
  if (!t) return '<span class="dim small">待定</span>';
  /* 勝者未定(2026-09-17):下一輪抽籤先公布、上一輪還沒踢完時,上游給的參與者
     **不是一支球隊** —— 名字是兩隊用斜線串起來(`Manchester City/Norwich City`),
     還帶一個自己的 id。照球隊畫的話,讀者會以為那是一支叫這個名字的球會。
     本站不編身分(鐵則三),所以直接講出它是什麼:那一場的勝者。
     旗標由抓取器寫進產物(`tbd`);正則只是**給這個旗標出現之前建的產物**的退路。 */
  if (t.tbd ?? /\//.test(t.name ?? '')) {
    const parts = String(t.name ?? '').split('/');
    return `<span class="dim small" title="上一輪還沒踢完,這一格的參與者還沒決定" style="text-align:${align}">${
      parts.map(x => C.esc(x.trim())).join(' / ')} 的勝者</span>`;
  }
  const name = C.esc(C.cupName(t, CUP_IDENT));
  const star = t.code && CUP_FOLLOWED.has(t.code)
    ? '<span class="followstar on" title="你關注的球隊" aria-label="你關注的球隊">★</span>' : '';
  /* 本站認不得的球隊:**有隊徽就畫隊徽,但仍然沒有連結**。
     隊徽是那支球隊真實的徽章(上游給的),畫出來不是編身分;
     但本站沒有它的資料,所以點不進去 —— 這兩件事要分開,
     不能因為有圖就假裝我們有這一隊(鐵則三)。 */
  if (!t.code) {
    /* 層級標籤。**退回別季的一定要標出賽季** —— 球隊每年升降級,
       上游本季只發布到英冠,英甲英乙只有上一季的名單。
       不標的話就是拿去年的事實講今年。 */
    const tier = t.tier
      ? `<span class="pill tiny${t.tierNo >= 3 ? ' warn' : ''}" style="white-space:nowrap;flex:none" title="${
          t.tierSeason ? `${t.tierSeason} 賽季的層級(上游還沒有本季的英甲/英乙名單)` : '當季層級'}"
          >${t.tier}${t.tierSeason ? `·${t.tierSeason.slice(2)}` : ''}</span>`
      : '';
    // 隊徽在 cups.json 的查表裡(一支球隊一份),不是掛在每一個球隊格上
    const crest = C.cupCrest(t, CUP_IDENT);
    const img = crest
      ? `<img class="crest" src="${crest}" alt="${name}" title="${name}" loading="lazy" width="26" height="26">`
      : '';
    if (!img && !tier) return `<span class="small" style="text-align:${align}">${name}</span>`;
    return `<span class="small" style="display:inline-flex;align-items:center;gap:5px;text-align:${align};flex-direction:${
      align === 'right' ? 'row-reverse' : 'row'}">${img}${tier
      /* 層級標籤疊在隊名下面(2026-11-17):並排的話手機寬度隊名只剩「B…」,
         標籤自己還被擠成兩行的橢圓 */
      ? `<span style="display:flex;flex-direction:column;gap:2px;min-width:0;align-items:${
          align === 'right' ? 'flex-end' : 'flex-start'}"><span>${name}</span>${tier}</span>`
      : `<span>${name}</span>`}${star}</span>`;
  }
  /* 本站認得的球隊:隊徽也走同一條查法。**這裡以前寫 C.badge(t.code)**,
     而 badge 查的是目前聯賽的名冊 —— 站在西甲時整排變成灰色代碼方塊,
     旁邊第九級的球隊反而有真隊徽。查不到才退回 badge(它自己會退到配色方塊)。 */
  const crest = C.cupCrest(t, CUP_IDENT);
  const mark = crest
    ? `<img class="crest" src="${crest}" alt="${name}" title="${name}" loading="lazy" width="26" height="26">`
    : C.badge(t.code);
  return `<a class="small" href="${C.link('teams', { code: t.code })}"
    style="display:inline-flex;align-items:center;gap:6px;text-decoration:none;flex-direction:${align === 'right' ? 'row-reverse' : 'row'}"
    >${mark}<span>${name}</span>${star}</a>`;
}

/* 比分。規則:
   未賽 → 開球時間;已賽 → 最終比分,再視情況補「延長」與「PK」。
   90 分鐘比分只有在打過延長時才另外顯示 —— 沒打延長時它跟最終比分一樣,
   印兩次只是噪音。 */
function scoreCell(m) {
  /* 進行中(2026-09-08):比賽日迴圈每 3 分鐘更新一次 cups.json,比分在場次的 liveScore 上。
     上游沒給分鐘數,所以只標「進行中」—— 不從開球時間推一個分鐘冒充上游資料。 */
  if (!m.played && m.state === 'LIVE' && Array.isArray(m.liveScore)) {
    return `<span style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap">
      <span class="pill bad tiny"><span class="livedot"></span>進行中</span>
      <b class="mono" style="font-size:14px">${m.liveScore[0]} - ${m.liveScore[1]}</b></span>`;
  }
  if (!m.played) return `<span class="dim small mono">${KO(m)}</span>`;
  const f = m.final ?? [null, null];
  const bits = [`<b class="mono" style="font-size:14px">${f[0]} - ${f[1]}</b>`];
  if (m.aet === true) {
    // 90 分鐘比分只有舊來源(SportMonks)才有;沒有就只標「延長」,不編一個
    bits.push(`<span class="pill tiny" title="${m.ft90 ? `90 分鐘結束時 ${m.ft90[0]}-${m.ft90[1]},` : ''}延長賽後 ${f[0]}-${f[1]}">延長</span>`);
  }
  if (m.pens) {
    bits.push(`<span class="pill accent tiny" title="PK 大戰">PK ${m.pens[0]}-${m.pens[1]}</span>`);
  } else if (m.state === 'FT_PEN') {
    /* FotMob 的賽程端點只說「PK 後結束」,比數與勝方另從單場詳情補。
       補到勝方就標出來;沒補到就寫「勝方待查」—— 不拿平手比分猜(鐵則四)。 */
    const w = m.pensWinner === 'home' ? m.home : m.pensWinner === 'away' ? m.away : null;
    const wName = w ? (w.shortName ?? C.cupName(w, CUP_IDENT)) : '';
    bits.push(w
      ? `<span class="pill accent tiny" title="PK 大戰,${C.esc(w.name ?? '')} 勝出(比數上游沒給)">PK・${C.esc(wName)} 勝</span>`
      : '<span class="pill tiny warn" title="上游只說 PK 後結束,比數與勝方還沒補到">PK 勝方待查</span>');
  }
  return `<span style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap">${bits.join('')}</span>`;
}

const winner = m => {
  if (!m.played) return null;
  if (m.pens) return m.pens[0] === m.pens[1] ? null : (m.pens[0] > m.pens[1] ? 'home' : 'away');
  // FotMob 的賽程端點沒有 PK 比數,勝方另從單場詳情補;補不到就是不知道,不拿平手比分猜
  if (m.pensWinner === 'home' || m.pensWinner === 'away') return m.pensWinner;
  if (m.state === 'FT_PEN') return null;
  if (!m.final || m.final[0] === m.final[1]) return null;
  return m.final[0] > m.final[1] ? 'home' : 'away';
};

/* open:這一輪預設展不展開(2026-11-12)。逐輪賽果原本每一輪都攤開 —— 聯賽盃手機 14,594px、整頁 85 顆按鈕,
   要看的多半是最新那一輪。現在最新一輪展開,其餘只留標題那一行(輪次名、幾場、延長與 PK),點了才展開;
   用原生的 details,不重畫、鍵盤也能開。資料一場都沒少。 */
/* 讀者自己開 / 關過的輪次記在這次瀏覽裡:比賽夜這一頁拿到新比分會重畫,不記的話剛展開的那一輪會自己闔上 */
const ROUND_OPEN = new Map();
if (typeof document !== 'undefined' && !globalThis.__roundFold) {
  globalThis.__roundFold = true;
  document.addEventListener('toggle', e => { const d = e.target; if (d.classList?.contains('round-fold')) ROUND_OPEN.set(d.dataset.round, d.open); }, true);
}
function roundCard(round, i = 0) {
  const roundKey = `${C.qs('cup') ?? ''}|${C.qs('season') ?? ''}|${round.stage}`;
  const openByDefault = ROUND_OPEN.get(roundKey) ?? i === 0;
  const rows = round.matches.map(m => {
    const w = winner(m);
    const strong = side => (w === side ? 'font-weight:700' : w ? 'opacity:.62' : '');
    /* 欄寬走 .tie-leg 那組 CSS(跟歐冠對戰列同一份),不寫 inline style ——
       inline 的 min-width 在手機上覆寫不了,而隊名格沒有縮小規則就照自己的寬度撐出去:
       實測 2026-09-11 足總盃 400px 視窗 108 列溢出、聯賽盃 74 列。 */
    /* 有報告就給單場頁的入口。2026-09-13 之前盃賽一場都沒有詳情,所以清單裡沒有任何入口;
       現在有了就要有按鈕 —— 「東西在但沒有按鈕」本站已經踩過三次。 */
    const open = CUP_REPORTS[String(m.id)]
      ? `<a class="btn tiny" href="${C.link('cup-match', { id: m.id })}" title="賽後報告:球隊統計、事件、名單、逐人評分與射門圖">賽後 →</a>`
      : '';
    return `<div class="stat-line tie-leg">
      <span class="leg-home" style="${strong('home')}">${teamCell(m.home, { align: 'right' })}</span>
      <span class="leg-score">${scoreCell(m)}</span>
      <span class="leg-away" style="${strong('away')}">${teamCell(m.away)}</span>
      ${open ? `<span class="tiny dim leg-ko">${open}</span>` : ''}
    </div>`;
  }).join('');
  const marks = [
    round.played < round.total ? `${round.played}/${round.total} 場已賽` : `${round.total} 場`,
    round.aet ? `延長 ${round.aet}` : '',
    round.shootouts ? `PK ${round.shootouts}` : '',
  ].filter(Boolean).join('・');
  return `<details class="card round-fold" data-round="${C.esc(roundKey)}" style="margin-top:12px"${openByDefault ? ' open' : ''}>
    <summary class="spread"><h3 style="margin:0">${C.esc(C.cupStageZh(round.stage))}</h3>
      <span class="dim tiny">${marks}</span></summary>
    <div style="display:grid;gap:2px;margin-top:10px">${rows}</div>
  </details>`;
}

/* 資格賽的開關。足總盃從第九級打起 —— 2025-26 整季 871 場、745 支球隊,
   英超球隊要到第三輪才進場。預設從「第一個有本站球隊的輪次」開始,
   但**資格賽不刪掉**:那是真實發生過的比賽,只是收起來。
   收起來這件事本身要講出來,不然讀者會以為本站只有半個賽事。 */
/* 預設要顯示哪幾輪。三種情況:
     展開資格賽        → 全部
     本站球隊還沒進場  → **只留最新一輪**(整季都是資格賽,全攤開是 533 場)
     一般              → 從第一個有本站球隊的輪次開始 */
/* 球員榜(2026-09-15):逐場詳情裡的逐人統計累加而來(`lib/season-players.mjs`,歐冠與英冠共用)。
   **說明要把三件事講掉**,不然讀者會把它當成完整的賽事統計:
     1. 涵蓋率 —— 供應商對低分級的場次常常沒有逐人統計(足總盃 117 場裡只有 81 場有)
     2. 核對是同一家供應商的一致性檢查,不是獨立來源(盃賽的賽果本身就是 FotMob)
     3. 評分榜的門檻(淘汰制底下八成的人只踢一場) */
function cupLeaderBoards(pl, cupZh, seasonLabel) {
  if (!pl?.boards?.length) return '';
  const fmt = (v, dp) => (dp ? Number(v).toFixed(dp) : v);
  const cover = pl.withPlayers === pl.matches
    ? `${pl.matches} 場全部有逐人統計`
    : `${pl.matches} 場裡 <b>${pl.withPlayers} 場</b>有逐人統計(缺的 ${pl.noPlayerData} 場是供應商沒給,多半是低分級球隊互打)`;
  return `
    <div class="section"><h2>${C.esc(seasonLabel)} ${C.esc(cupZh)}球員榜</h2>
      <span class="hint">由逐場詳情的逐人統計累加・${pl.pool} 人</span></div>
    <div class="note" style="margin-bottom:10px">
      <b>這幾張榜涵蓋哪些比賽。</b>${cover};其中 <b>${pl.reconciled} 場</b>的球員進球對得回比分才計入${
        pl.mismatched.length ? `,${pl.mismatched.length} 場對不上整場不計` : ''}。
      xG 只加射門圖完整的 ${pl.xgComplete} 場。
      <div class="tiny dim" style="margin-top:6px">
        比分核對用的是<b>同一家供應商</b>(盃賽的賽果本身就是 FotMob)—— 它擋得住抓錯場次,擋不住供應商自己記錯,
        跟聯賽那種兩個獨立來源的核對不是同一回事。互射十二碼不算進球(40 場踢到 PK 的比賽逐場驗過)。
        評分榜要出賽 ≥ ${pl.ratingMin} 場才列:淘汰制底下大部分人只踢一兩場,門檻低會讓踢兩場的人排在整個賽事第一。${
          pl.cardsUnmatched ? ` 另有 ${pl.cardsUnmatched} 筆牌事件接不到球員 —— 那是總教練吃牌。` : ''}
      </div>
    </div>
    <div class="grid g3">
      ${pl.boards.map(b => `<div class="card">
        <div class="spread"><h3 style="margin:0;font-size:15px">${C.esc(b.zh)}</h3>
          <span class="dim tiny">母體 ${b.pool} 人</span></div>
        ${/* 一列四格直接攤進同一個 grid(不包 div)—— 欄寬才會由整張榜的資料決定,
             隊徽與數值各自對成一直線。包成一列一個 flex 的話每一列各自算寬度,
             隊徽的 x 就會跟著隊名長短跳(見 app.css 的 .lead-board)。 */''}
        <div class="lead-board">
          ${b.rows.map((r, i) => `<span class="tiny dim mono">${i + 1}</span>
            <span class="small lead-name">${C.esc(r.name)}</span>
            <span class="tiny dim lead-team">${teamCell(pl.teams?.[r.teamId] ?? { name: r.team })}</span>
            <span class="small lead-val">${fmt(r.value, b.dp)}${C.esc(b.unit)}</span>`).join('')}
        </div>
      </div>`).join('')}
    </div>`;
}

function visibleRounds(season, showQual) {
  if (showQual) return season.rounds;
  if (season.noKnownYet) return season.rounds.slice(-1);
  return season.rounds.slice(season.firstKnownRound > 0 ? season.firstKnownRound : 0);
}

function qualifyingToggle(season) {
  if (!season.qualifyingRounds) return '';
  if (season.noKnownYet) {
    return `<div class="note" style="margin-top:12px">
      <b>這一季本站的球隊還沒進場。</b>英超球隊要到後面的輪次才加入(足總盃是<b>第三輪</b>);
      目前有的 ${season.qualifyingRounds} 輪(共 ${season.qualifyingMatches} 場)都是聯賽級別較低的球隊在踢。
      這些場次<b>有抓到、也沒有刪掉</b>,只是預設只顯示最新一輪。
      <button class="btn tiny" id="toggleQual" style="margin-left:8px">${
        season.__showQual ? '只看最新一輪' : `展開全部 ${season.qualifyingRounds} 輪`}</button>
    </div>`;
  }
  return `<div class="note" style="margin-top:12px">
    <b>前 ${season.qualifyingRounds} 輪還沒有英超球隊</b>(共 ${season.qualifyingMatches} 場)——
    英超球隊要到後面的輪次才進場。這些場次<b>有抓到、也沒有刪掉</b>,只是預設收起來。
    <button class="btn tiny" id="toggleQual" style="margin-left:8px">${
      season.__showQual ? '收起前面的輪次' : '展開前面的輪次'}</button>
  </div>`;
}

function championCard(champ, cupName, seasonLabel) {
  if (!champ) return '';
  const m = champ.match;
  /* 比分要從**冠軍的角度**寫。第一版直接印 final[0]-final[1],
     決賽是「Chelsea 0-1 Manchester City」時就變成
     「Manchester City 擊敗 Chelsea 0-1」—— 讀起來像曼城輸了。
     所以下面把勝方的進球放前面,另外把主客場照實寫出來。 */
  const w = winner(m);
  const score = m.final ? (w === 'away' ? `${m.final[1]}-${m.final[0]}` : `${m.final[0]}-${m.final[1]}`) : '';
  const pens = m.pens ? (w === 'away' ? `${m.pens[1]}-${m.pens[0]}` : `${m.pens[0]}-${m.pens[1]}`)
    : (m.state === 'FT_PEN' ? '大戰勝出(比數上游沒給)' : null);
  return `<div class="note ok" style="margin-top:12px">
    <b>${seasonLabel} ${cupName}冠軍:${C.esc(C.cupName(champ.team, CUP_IDENT))}</b>
    ${(() => { const c = C.cupCrest(champ.team, CUP_IDENT);
      return c ? `<img class="crest" src="${c}" alt="" loading="lazy" width="26" height="26">` : ''; })()}
    <div class="small" style="margin-top:4px">${C.esc(C.cupStageZh(champ.stage))}・
      ${score} 擊敗 ${C.esc(champ.runnerUp?.name ?? '')}${
        m.aet === true ? '(延長賽)' : ''}${pens ? `,PK ${pens}` : ''}
      <span class="dim tiny">(該場 ${C.esc(m.home?.name ?? '')} ${m.final ? m.final.join('-') : ''} ${C.esc(m.away?.name ?? '')})</span></div>
  </div>`;
}

/* 本站認得的球隊走到哪一輪。認不得的球隊不進這張表 —— 它們沒有本站身分,列了也點不進去。
   **標題以前寫「英超球隊」,那是假的**:這張表收的是「有本站隊碼」的球隊,
   而本站認得三個聯賽 —— 實際列出來的 27 支裡有 Hull City、Leeds、Coventry、
   Sheffield United 這些英冠球隊,旁邊還寫著「共 27 支」(英超只有 20 支)。
   跟「前端把聯賽的事實寫死」同一類:寫死的不是數字,是「這些是英超球隊」這種宣稱。
   「場次」只算**已完賽**的。第一版把已排定但還沒踢的也算進去,
   於是利物浦一場還沒開打的第三輪比賽被顯示成「1 場 0 勝」——
   讀者會以為他們踢過而且沒贏。未賽不是 0 勝,是還沒發生。 */
function runsTable(runs) {
  if (!runs.length) return '';
  const status = r => {
    if (r.out) return `<span class="pill tiny" style="color:var(--loss)">${C.esc(C.cupStageZh(r.out))}出局</span>
      <span class="tiny dim">輸給 ${C.esc(r.outTo ?? '')}</span>`;
    if (r.nextStage) return `<span class="pill accent tiny">晉級 ${C.esc(C.cupStageZh(r.nextStage))}</span>
      <span class="tiny dim">${r.nextKickoff ? C.kickoffLocal(r.nextKickoff) : '時間待定'}
      ${r.nextOpp ? `・對 ${C.esc(r.nextOpp)}` : ''}</span>`;
    return '<span class="dim small">—</span>';
  };
  return C.table(runs, [
    /* 隊名與隊徽走盃賽那條查法,**不是 C.teamCell / C.name** —— 那兩個查目前聯賽的名冊,
       站在西甲時這張表整排是灰色三字母代碼,而旁邊的狀態欄印著對手的全名。 */
    { key: 'team', label: '球隊', value: r => C.cupName(r, CUP_IDENT),
      render: r => teamCell({ code: r.code, name: r.name, sourceId: r.sourceId }) },
    { key: 'stage', label: '打到哪一輪', value: r => r.lastPlayedOrder, num: true,
      title: '最後一場已完賽比賽所在的輪次',
      render: r => `<span class="small nowrap">${C.esc(C.cupStageZh(r.lastPlayedStage) ?? '尚未出賽')}</span>` },
    /* 狀態排在場次前面:手機放不下整列,讀者要的是「還在不在」,不是勝場數 */
    { key: 'status', label: '目前狀態', value: r => (r.out ? 0 : r.nextStage ? 2 : 1), sortable: false, left: true,
      render: status },
    { key: 'played', label: '已賽', value: r => r.played, num: true },
    { key: 'wins', label: '勝場', value: r => r.wins, num: true,
      title: 'PK 大戰勝出也算勝場 —— 盃賽的晉級就是這樣算的' },
  ], { sortKey: 'stage', desc: true, onRow: r => C.go('teams', { code: r.code }) });
}

try {
  /* 盃賽是**跨聯賽**的一頁(2026-08-29 起含歐冠):資料一律取英超目錄那一份
     (歐冠在各聯賽目錄是逐位元組相同的複本,英格蘭盃賽只有英超目錄有)。
     meta/clubs/teams 仍取目前聯賽 —— nav 與頁尾要跟著使用者所在的聯賽。 */
  const { meta, clubs, teams } = await C.load('meta', 'clubs', 'teams');
  /* ucl-details 是賽後報告的**索引**(幾 KB);逐場報告點開才載(ucl-view 的 renderPostMatch)。 */
  const { data: shared } = await C.loadFrom('pl', ['cups', 'cup-details', 'ucl', 'ucl-teams', 'ucl-standings', 'ucl-elo', 'ucl-details', 'ucl-photos', 'competitions']);
  C.registerCompetitions(shared.competitions);   // 分頁按鈕的賽事圖像:有真圖就用真圖
  const cups = shared.cups;
  /* 球隊身分:英超目錄的 clubs.json(本站的英格蘭球會名冊)+ 盃賽 crests 查表。
     **clubs 一定要從 pl 載,不是目前聯賽** —— 盃賽是跨聯賽的一頁,
     用目前聯賽的名冊等於「站在哪裡決定我認得誰」(core.js 的 cupClubs 有完整說明)。 */
  CUP_IDENT = { clubs: await C.cupClubs(), crests: cups?.crests ?? {} };
  CUP_FOLLOWED = followedAnywhere();
  /* 盃賽賽後報告的**索引**(幾 KB):只用來決定「這一場有沒有報告可看」。
     逐場報告在單場頁點開才載 —— 報告一份約 60 KB,清單裡展開就是歐冠那條坑
     (一份報告比整份清單還長)。 */
  CUP_REPORTS = shared['cup-details']?.reports ?? {};
  CUP_PLAYERS = shared['cup-details']?.players ?? {};
  const cupReportCount = shared['cup-details']?.count ?? 0;
  /* 比賽中的比分不在 cups.json 裡(它要等下一次部署),在 cups-live.json 那份小檔。

     **不要 await 在這裡。** 第一版寫成 `applyCupsLive(cups, await fetchCupsLive(cups))`,
     於是整頁的第一次繪製要等那個跨網域請求 —— 實測連不通時花 12.9 秒才 fallback,
     這 13 秒畫面上只有「載入資料中…」,而且**不會報錯**,看起來就像頁面壞了。
     改成:先畫,拿到再覆蓋(跟下面那個 60 秒輪詢走同一條路)。 */
  // 即時比分只改盃賽的場次;站在國家隊分頁時不重畫(重畫會把國家隊的展開狀態收回去)
  const overlayLive = async () => {
    const fresh = await C.fetchCupsLive(cups);
    if (C.applyCupsLive(cups, fresh) > 0 && comp !== 'intl') renderComp();
  };
  C.registerTeams(clubs); C.registerTeams(teams);
  C.nav();

  /* 三個盃賽收成同一頁的頁內分頁。網址帶 ?cup=ucl|facup|eflcup 可以直達。
     **分頁順序**照使用者指定的:歐冠、足總盃、聯賽盃。
     **預設停在哪一個**則看資料:離現在最近的一場比賽屬於哪個賽事(C.defaultCup 有完整說明)——
     寫死歐冠的話,聯賽盃之夜的隔天早上打開這一頁會看到歐冠的「等待資料」,
     而昨晚的五個終場比分在第二個分頁後面,讀者會以為站上沒有盃賽賽果。 */
  /* 德義法(LEAGUES[lg].cupsOnly === 'ucl'):只列歐冠 —— 英格蘭的足總盃與聯賽盃跟那些聯賽無關。
     list 清空之後,分頁、預設分頁、頁首、時效標籤、來源全部跟著它走,不另外各判一次。 */
  const uclOnly = C.LEAGUES[C.league()]?.cupsOnly === 'ucl';
  const list = uclOnly ? [] : (cups?.cups ?? []);
  /* 國家隊排最後(2026-11-07 併進來,使用者:「國家隊 整合進杯賽」)。它不是盃賽,但跟歐冠、足總盃一樣是
     「聯賽以外的比賽」;每個聯賽都有這一格(國家隊跟聯賽無關),所以德義法這一頁也不再只有歐冠 —— 頁首與導覽一律叫「盃賽」。
     **預設分頁不考慮它**(C.defaultCup 只看盃賽):要看國家隊是讀者的選擇,總覽與舊的 intl.html 連結都帶 ?cup=intl。 */
  const COMPS = [
    { key: 'ucl', zh: '歐冠' },
    ...list.map(c => ({ key: c.key, zh: c.zh })),
    { key: 'intl', zh: '國家隊' },
  ];
  let comp = COMPS.some(c => c.key === C.qs('cup')) ? C.qs('cup')
    : C.defaultCup(Date.now(), [
      { key: 'ucl', node: (shared.ucl?.seasons ?? []).find(s => s.current) },
      ...list.map(c => ({ key: c.key, node: (c.seasons ?? []).find(s => s.current) })),
    ]) ?? 'ucl';

  /* 頁首那句「有沒有勝率預測」從 ucl-elo 的場數來 —— 第一版寫死「三個賽事都沒有」,
     階段 C 之後歐冠分頁下面就掛著上百場勝率,而頁首還在否認(「只有一個」那句寫死在畫面上,第三次)。
     回測沒通過時 fixtures 是空的,那句否定才會印,而那時它是真的。 */
  const uclPred = (shared['ucl-elo']?.fixtures ?? []).length;
  /* 頁尾的來源要講**這一頁**的資料是誰給的:歐冠(football-data.org + FotMob)、英格蘭盃賽(FotMob + 舊快取)、
     跨聯賽評分與各聯賽積分榜(openfootball + …)。沿用目前聯賽的 meta.sources 會印出 FPL、pulselive 那些英超的來源,
     而這一頁一個英超數字都沒有 —— 讀者查不到 FotMob 是從哪裡來的。清單從各產物的 sources 讀,同名的併成一筆。 */
  const cupSources = (() => {
    const seen = new Map();
    for (const s of [...(shared.ucl?.sources ?? []), ...(uclOnly ? [] : (cups?.sources ?? [])),
      ...(shared['ucl-elo']?.sources ?? []), ...(shared['ucl-standings']?.sources ?? [])]) {
      if (!s?.name) continue;
      const hit = seen.get(s.name);
      if (!hit) seen.set(s.name, { ...s });
      else if (s.use && !hit.use.includes(s.use)) hit.use += `;${s.use}`;
    }
    return [...seen.values()];
  })();

  /* 頁首的說明、時效與頁尾來源講的是盃賽;國家隊分頁有自己的一套(intl-view 畫在分頁裡),
     所以這兩塊放在 #compIntro / #compFoot,切到國家隊就收起來 —— 不然讀者在國家隊底下讀到的是歐冠的資料時效。 */
  const cupIntro = `
    <p>${uclOnly
      ? `${C.esc(C.LEAGUES[C.league()].zh)}球隊參加的盃賽這裡只列歐冠(英格蘭的足總盃與聯賽盃跟${C.esc(C.LEAGUES[C.league()].zh)}無關,不列)。跟聯賽不一樣的地方都照實顯示:`
      : '歐冠、足總盃與聯賽盃收在同一頁。跟聯賽不一樣的地方都照實顯示:'}
       <b>兩回合總比分</b>、<b>延長賽</b>、<b>PK 大戰</b>,以及各隊走到了哪一輪。
       ${uclPred
         ? `歐冠兩隊都有跨聯賽評分的場次有<b>賽前勝率</b>(本季 ${uclPred} 場,回測與界線在模型驗證頁)${uclOnly ? '。' : ';足總盃與聯賽盃<b>沒有勝率預測</b> —— 模型是用聯賽調的,沒在國內盃賽上驗收過,套上去就是編數字。'}`
         : `${uclOnly ? '歐冠' : '三個賽事都'}<b>沒有勝率預測</b> —— 模型是用聯賽調的,沒在盃賽上驗收過,套上去就是編數字。`}
       ${cupReportCount && !uclOnly ? `英格蘭盃賽現在有 <b>${cupReportCount} 場賽後報告</b>(球隊統計、事件、正式名單、逐人評分與逐射門 xG),
         在清單裡按「賽後 →」打開;還沒抓到詳情的場次沒有按鈕。` : ''}</p>
    ${C.stampRow([
      shared.ucl ? C.stamp('歐冠賽果', { iso: shared.ucl.retrievedAt, kind: 'daily', note: 'football-data.org + FotMob' }) : null,
      cups && !uclOnly ? C.stamp('英格蘭盃賽', { iso: cups.retrievedAt, kind: 'daily', note: `${cups.source ?? 'FotMob'}・${list.map(c => c.zh).join('與')}` }) : null,
    ])}`;
  app.innerHTML = `
  <div class="page-head">
    <h1>盃賽</h1>
    <div id="compIntro"></div>
  </div>
  ${/* 資料來源停了(2026-12-05,FotMob 401):歐冠分頁不受影響(football-data.org),所以只在英格蘭盃賽與國家隊分頁畫 */''}
  <div id="srcAlert"></div>
  ${C.tabs(COMPS.map(c => ({ key: c.key, html: `${C.compBadge(c.key)}${C.esc(c.zh)}` })), comp, { attr: 'data-comp', label: '盃賽', cls: 'seg-one' })}
  <div id="compBody"></div>
  <div id="compFoot"></div>`;

  const compBody = document.getElementById('compBody');
  const compIntro = document.getElementById('compIntro');
  const compFoot = document.getElementById('compFoot');
  const renderComp = () => {
    const isIntl = comp === 'intl';
    /* 英格蘭盃賽畫 cups.json 的警示、歐冠畫 ucl.json 的(賽果走 football-data.org 不受影響,單場詳情與球員榜是 FotMob 的),
       國家隊由 intl-view 自己畫 */
    const alerts = comp === 'ucl' ? shared.ucl?.sourceAlerts : list.some(c => c.key === comp) ? cups?.sourceAlerts : null;
    document.getElementById('srcAlert').innerHTML = (alerts ?? []).map(x => `<div class="note warn" style="margin-top:10px">${C.esc(x)}</div>`).join('');
    compIntro.innerHTML = isIntl ? '' : cupIntro;
    compFoot.innerHTML = isIntl ? '' : C.foot(meta, { sources: cupSources });
    if (isIntl) {
      compBody.innerHTML = '<div class="loading">載入國家隊資料中…</div>';
      renderIntlView(compBody, { team: C.qs('team'), alive: () => comp === 'intl' }).catch(err => {
        compBody.innerHTML = `<div class="note">國家隊資料載入失敗:${C.esc(err?.message ?? String(err))}</div>`;
      });
      return;
    }
    if (comp === 'ucl') {
      renderUclView(compBody, { meta, clubs, teams, ucl: shared.ucl, uclTeams: shared['ucl-teams'],
        uclPhotos: shared['ucl-photos']?.photos ?? null,
        uclStandings: shared['ucl-standings'], uclElo: shared['ucl-elo'], uclDetails: shared['ucl-details'] });
      return;
    }
    renderEnglandCup(comp);
  };
  document.querySelectorAll('[data-comp]').forEach(b => {
    b.onclick = () => {
      comp = b.dataset.comp;
      document.querySelectorAll('[data-comp]').forEach(x => x.classList.toggle('on', x === b));
      writeComp(comp);
      renderComp();
    };
  });

  function renderEnglandCup(cupKey0) {
  if (!list.length) {
    compBody.innerHTML = '<div class="note">目前沒有英格蘭盃賽資料。</div>';
  } else {
    let cupKey = cupKey0;
    /* 預設停在**本季**(使用者要求;歐冠那一頁同一條規則)。
       以前是「第一個有踢過比賽的賽季」—— 本季還沒開打就會跳到上一季,像是資料沒更新。 */
    const seasonsOf = key => (list.find(c => c.key === key)?.seasons ?? []);
    const defaultSeason = key => {
      const ss = seasonsOf(key);
      return (ss.find(s => s.current) ?? ss[0])?.label ?? null;
    };
    let seasonLabel = defaultSeason(cupKey);
    let showQualifying = false;   // 資格賽預設收起來,但可以打開

    compBody.innerHTML = `
    <div class="filters" style="align-items:end">
      <label class="small" style="display:grid;gap:5px;min-width:150px">
        <span class="muted">賽季</span><select id="season"></select></label>
      <span class="dim small" id="count"></span>
    </div>
    <div id="body"></div>
    <div class="note" style="margin-top:10px" id="coverage"></div>`;

    const render = () => {
      const cup = list.find(c => c.key === cupKey);
      const seasons = cup.seasons ?? [];
      const sel = document.getElementById('season');
      sel.innerHTML = seasons.map(s => `<option value="${s.label}"${s.label === seasonLabel ? ' selected' : ''}
        >${s.label}${s.current ? '(本季)' : ''}</option>`).join('');
      const season = seasons.find(s => s.label === seasonLabel) ?? seasons[0];
      if (!season) {
        const miss = (cup.missingSeasons ?? []).map(x => `${C.esc(x?.label ?? x)}:${C.esc(x?.reason ?? '上游還沒發布')}`);
        document.getElementById('body').innerHTML = `<div class="note">這個盃賽目前沒有可顯示的賽季。${
          miss.length ? `<div class="small" style="margin-top:6px">${miss.join(';')}</div>` : ''}</div>`;
        document.getElementById('count').textContent = '';
        document.getElementById('coverage').innerHTML = '';
        return;
      }
      document.getElementById('count').textContent =
        `${season.total} 場・已完賽 ${season.played}・延長 ${season.aet}・PK ${season.shootouts}`;
      /* 本季上游還沒發布(足總盃正賽 11 月才開打,FotMob 到那時才有 2026-27):要講,不然讀者以為沒更新 */
      const missing = (cup.missingSeasons ?? []).find(x => (x?.label ?? x) === meta.currentSeason);
      const missingNote = missing && !seasons.some(s => s.label === meta.currentSeason)
        ? `<div class="note" style="margin-top:10px"><b>${C.esc(meta.currentSeason)} 本季還沒有資料:</b>${C.esc(missing.reason ?? '上游還沒發布')}。${
            cup.key === 'facup' ? '足總盃第一輪(正賽)在 11 月,英超球隊第三輪(1 月)才進場;之前的資格賽不在來源裡。' : ''
          }下面顯示的是最近有資料的一季。</div>`
        : '';
      document.getElementById('body').innerHTML = `
        ${missingNote}
        ${championCard(season.champion, cup.zh, season.label)}
        ${season.runs.length ? `<div class="section"><h2>本站認得的球隊走到哪一輪</h2>
          <span class="hint">有本站球隊頁的才列・共 ${season.runs.length} 支・其餘球隊本站沒有資料,點不進去</span></div>
          <div id="runs"></div>` : ''}
        ${qualifyingToggle({ ...season, __showQual: showQualifying })}
        ${cupLeaderBoards(CUP_PLAYERS?.[cup.key]?.[season.label], cup.zh, season.label)}
        <div class="section"><h2>逐輪賽果</h2>
          <span class="hint">最新的排在最上面(決賽 → 第一輪)・最新一輪展開,其餘點標題展開・輪次順序依開球時間,不是照上游的輪次編號</span></div>
        ${/* **先切再倒。** 資格賽是用「從第幾輪開始」這個索引切掉的;
              先倒過來的話那個索引指的就變成另一頭,會把決賽那幾輪切掉。 */''}
        ${visibleRounds(season, showQualifying).slice().reverse().map(roundCard).join('')}`;
      const runsEl = document.getElementById('runs');
      if (runsEl) runsEl.innerHTML = runsTable(season.runs);
      const qualBtn = document.getElementById('toggleQual');
      if (qualBtn) qualBtn.onclick = () => { showQualifying = !showQualifying; render(); };

      const unknownTeams = season.teamsTotal - season.teamsKnown;
      /* 鐵則五寫在畫面上:哪些場次有第二個來源核對過、哪些只有一份。
         SportMonks 快取停在 2026-09-02(退訂),所以之後的場次只有 FotMob。 */
      const cc = season.crossCheck;
      const ccText = cc
        ? (cc.matched
          ? `跟 SportMonks 的舊快取(停在 2026-09-02)逐場核對:對得上 ${cc.matched} 場,其中已完賽的 ${cc.agree} 場比分全部一致${
              cc.unverified ? `;${cc.unverified} 場隊名寫法對不上、無法核對` : ''}${
              cc.pensMismatch?.length ? `;${cc.pensMismatch.length} 場「有沒有踢 PK」兩邊講法不同(舊快取的 PK 列會缺,以 FotMob 單場詳情為準)` : ''}。之後的場次<b>只有 FotMob 一個來源</b>。`
          : '這一季沒有第二個來源可以核對(SportMonks 的舊快取沒有這一季),只有 FotMob 一份。')
        : '';
      document.getElementById('coverage').innerHTML = `
        <b>球隊涵蓋率:${season.teamsKnown} / ${season.teamsTotal} 支有本站資料。</b>
        這一季有 ${unknownTeams} 支球隊本站沒有 —— 它們照樣出現在賽程裡,但<b>只有名字或隊徽,點不進去</b>。
        不替它們編一個隊碼或找一張像的隊徽,那會讓讀者以為本站有它們的資料。
        <div class="small" style="margin-top:6px"><b>來源與涵蓋:</b>FotMob 的盃賽端點,<b>只有正賽</b>
          (足總盃從第一輪起;第九級打起的資格賽不在來源裡,不是還沒抓)。${ccText}</div>
        ${season.pensPending
          ? `<div class="small" style="margin-top:6px">⚠ ${season.pensPending} 場 PK 大戰的比數與勝方還沒補到(要另抓單場詳情),先標「勝方待查」。</div>`
          : ''}
        ${season.unknownReasons?.length
          ? `<div style="margin-top:6px;color:var(--loss)">⚠ 上游出現沒見過的完賽狀態:
             ${season.unknownReasons.map(C.esc).join('、')} —— 這些場次沒有延長/PK 的判定,已記錄待核對。</div>`
          : ''}`;
    };

    document.getElementById('season').onchange = e => { seasonLabel = e.target.value; render(); };
    render();
  }
  }

  renderComp();
  // 畫完才去拿即時比分:拿到而且有變才重畫(見上面 overlayLive 的說明)
  overlayLive();

  /* 有場次在踢就繼續拿(每 60 秒;聯賽比分那邊是 20 秒,盃賽的上游本來就只有 3 分鐘的節奏,
     拿太密只是白費請求)。比分沒變就不重畫 —— 重畫會把讀者展開的輪次收回去。
     用 C.pageInterval,換頁時會自己清掉(裸 setInterval 會讓舊頁面 60 秒後覆蓋 #app)。 */
  if (C.cupsHaveLive(cups)) {
    C.pageInterval(async () => {
      const fresh = await C.fetchCupsLive(cups);
      if (!fresh) return;
      if (C.applyCupsLive(cups, fresh) > 0 && comp !== 'intl') renderComp();
    }, 60000);
  }
} catch (err) { C.fail(err); }
