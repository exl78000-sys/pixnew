import * as C from './core.js?v=e16c2d1a';
import { blendPair, inPlaySim, seededRng } from './predict-core.js?v=4403ca81';
import { mountPitch } from './game-pitch.js?v=cea8f765';
import { createLiveMatch, defaultSetup, LIVE_SPEEDS, engineTacticLevels, MENT_STEP, INJURY_SLOW } from './game-live.js?v=661ea70f';
import { tally, diagnose, recap, chainBrief } from './game-diag.js?v=6e21cde7';
import { matchRatings, MIN_MINUTES } from './game-rating.js?v=7055bb02';
import { xgTimelineSvg, shotMapSvg, shapeSvg, createShapeAcc, visibleColor } from './game-analysis.js?v=82d4c719';

/* 模擬遊玩(2026-09-03,取代對戰模擬)。FM24 2D classic 的配置:記分板、球場、右側四個分頁
   (比賽統計 / 事件流 / 陣容與換人 / 戰術)、下方勝率條 + 動能條 + 文字播報。
 *
 * **這是遊戲,不是本站的預測。** 跟真實管線的關係只有一條:沒有任何改動時,兩隊的預期進球 = 站上的 λ
 * (連續引擎的射門率與 xG 水準是對著它校準的,`npm run game:sim` 每次都印那一行)。
 * 使用者換人、改先發、下戰術指令之後就會偏離 —— 引擎不會把進球期望調回來。
 * 所有操作只存在這一頁的記憶體裡,不進資料、不進 vault。
 * 只開英超 —— 明確清單 GAME_LEAGUES,不用「不是某聯賽就開」的二元式(league() 那條坑)。
 *
 * ── 2026-09-16 換成連續時間引擎(階段 3)──
 * 舊的做法是「引擎產一個回合 → 動畫照劇本演」,而演出為了壓時間會剪接(把人放到該在的地方、
 * 一格跳到終點、射手瞬移到射門點)。使用者的原話是「瞬間換位、莫名掉球、無故進球,根本沒有在踢球」。
 * 現在**沒有劇本也沒有剪接**:`game-sim.js` 用 1/60 秒的固定時步算球與二十二個人,
 * 這一頁每一格把「真實時間 × 倍率」推進給它(`live.advance`),再把那一刻畫出來(`game-pitch.js`)。
 * 播放速度四檔的差別只有倍率,**沒有任何一格被跳過**。
 *
 * 兩份狀態的問題也一起沒了:引擎不再算到未來,`advance()` 回傳的就是「這一格剛發生的事」,
 * 所以 `disp` 與引擎永遠同步(舊版要靠動畫回報才敢寫進比分)。
 * 轉接層在 `game-live.js` —— 頁面不直接碰 `game-sim.js`,翻譯只有一份。 */
export const GAME_LEAGUES = ['pl'];

/* 速度只是**時間倍率**(定義在 game-live.js)。以前這裡要講「哪幾段會被跳過」,現在不必 ——
   一格都不跳。倍率越高,同樣一秒真實時間裡引擎多走幾秒,人的動作就越快,但**每一步都還在**。 */
const SIT_ZH = { RegularPlay: '運動戰', FromCorner: '角球', FastBreak: '快攻', FreeKick: '任意球', SetPiece: '定位球', ThrowInSetPiece: '界外球', IndividualPlay: '個人突破', Penalty: '十二碼', OwnGoal: '烏龍球' };
const OUT_ZH = { saved: '被撲出', blocked: '被封阻', off: '射偏', post: '中柱' };
const POS_ZH = { GK: '門將', DEF: '後衛', MID: '中場', FWD: '前鋒' };
const START_ZH = { kickoff: '開球', goalkick: '球門球', throwin: '界外球', freekick: '任意球', corner: '角球', penalty: '十二碼', keeper: '門將發球', loose: '二點球', turnover: '斷球反擊' };
const TACTIC_ZH = { mentality: '心態', pressing: '壓迫', line: '防線高度', width: '場地寬度', tempo: '節奏', directness: '直接度' };


export async function renderGame(app) {
  try {
    const lg = C.league();
    if (!GAME_LEAGUES.includes(lg)) {
      /* 缺的東西要講**這個聯賽真正缺的那幾樣**。英冠 2026-09-15 起有球員層了(逐場累加),
         所以「英冠沒有球員資料」已經是假話 —— 它缺的是遊戲要的那幾樣:推估先發、主罰順位、逐人能力係數。 */
      /* **不要在這裡列聯賽名。** 原本寫「西甲與英冠有球員資料,但沒有這三樣:西甲缺…,
         英冠的…」—— 加德甲義甲法甲之後,站在那三個聯賽的讀者看到的是一句
         **沒有提到自己**的說明(「這一批是誰」那條坑的第 N 次)。
         理由對每個非英超聯賽都一樣,所以用目前聯賽的名字講,名字從註冊表讀。 */
      const zh = C.LEAGUES[C.league()]?.zh ?? '這個聯賽';
      app.innerHTML = `<h1>模擬遊玩</h1><div class="note">模擬遊玩目前只有英超:它要<b>推估先發、主罰順位與逐人能力係數</b>,
        這三樣只有英超靠 FPL 拿得到,${C.esc(zh)}在本站接得到的來源裡沒有(不是還沒接)。
        <a href="${C.link('explore', { view: 'duel', league: 'pl' })}">切到英超玩</a></div>`;
      return;
    }
    const { data, absent } = await C.loadFrom('pl', ['meta', 'teams', 'game/pl']);
    const profile = data['game/pl'];
    if (!profile || absent.includes('game/pl')) throw new Error('沒有模擬遊玩的側寫(先跑 npm run game:build)');
    const sim = data.meta?.model?.sim;
    const teams = data.teams.filter(t => sim?.teams?.[t.code] && profile.teams[t.code]).sort((a, b) => a.en.localeCompare(b.en));
    const teamBy = new Map(teams.map(t => [t.code, t]));
    const eloBy = new Map(teams.map(t => [t.code, t.elo]));
    const crest = code => (teamBy.get(code)?.crest ? `<img class="crest" src="${teamBy.get(code).crest}" alt="" width="26" height="26">` : '');
    const nameOf = code => teamBy.get(code)?.zh ?? teamBy.get(code)?.en ?? code;
    const HIDE = `onerror="this.style.display='none'"`;
    /* 受傷的說明(2026-11-19):頻率是真實資料、受傷之後的影響是遊戲變數,兩件事分開講,數字一律從側寫讀。
       樣本很小(收集從 2026-11-07 才開始),場數照實印 —— 不印場數的話「每隊每場 0.19 次」看起來像一個穩的數字。 */
    const injuryNote = () => {
      const P = profile.league_?.injuryPool;
      if (!P?.matches) return '側寫裡還沒有任何一場記過「因傷換人」,所以這一場不會有人受傷。';
      const se = Math.sqrt(P.injured) / (2 * P.matches);
      return `多常發生是真實資料:本站 FotMob 逐場資料裡有記「因傷換人」的 ${P.matches} 場(各聯賽與盃賽合起來),`
        + `共 ${P.injured} 次,每隊每場 ${P.perTeamGame.toFixed(2)} 次(±${se.toFixed(2)},2026-11-07 才開始收,樣本很小),在正規時間裡均勻發生。`
        + `受傷之後怎樣是遊戲規則:他的最高速只剩 ${Math.round(INJURY_SLOW * 100)}%,不會自動換下 —— 換不換是你決定,名額用完他就帶傷踢完。`;
    };

    const state = { home: teams[0]?.code, away: teams[1]?.code, neutral: false, injuries: true, seed: Math.floor(Math.random() * 1e9),
      setup: { home: null, away: null }, speed: 'normal' };
    /* `tactics` 只放**使用者真的改過的那幾軸** —— 預設是空的,開賽時送進引擎的也就是空的。 */
    const setupOf = side => (state.setup[side] ??= { ...defaultSetup(profile, state[side]), tactics: {} });
    /* **只列連續引擎真的接得到、而且量過方向對的那幾軸**(心態、壓迫、防線高度、寬度、直接度;直接度 2026-09-20、心態 11-07、寬度 11-19 掛上來)。
       剩下的節奏留著就是拉了會改強弱的按鈕,那比沒有更糟(鐵則三的同一個道理)。
       缺的那一個在畫面上列出來說「還沒掛上來」,不要讓讀者自己去猜。 */
    /* 寬度 2026-11-19 掛上(5t 之後重量:只在有球時張開、邊線扣分帶跟著縮;ARS 主場對 LIV 60 場 / 格,
       淨勝球對基準 +0.2 / −0.9 SE、傳中 寬 − 窄 +6.1 ± 2.3 —— 改踢法不改強弱,數字在引擎 WIDE_STEP 的註解)。 */
    const LIVE_TACTICS = ['mentality', 'pressing', 'line', 'width', 'directness'];
    const TACTIC_TODO = ['tempo'];
    /* 兩種「預設」要分開(2026-09-25):**引擎沒收到指令時實際在踢的那一級**(亮起來的就是它,語意由引擎給)
       與**這一隊本季真實所在的那一級**(標「・本季」)。壓迫與直接度(5v 起)兩者相同;防線引擎沒有逐隊的基準,
       引擎的預設是中間那一級。第一版把側寫的級同時當成兩者,而且**建立設定時就塞進 tactics、開賽就送進引擎** ——
       每一場(使用者什麼都沒碰)都在跑一組沒校準過的偏移(ARS 的防線被壓到最深一級),
       而動任何一顆按鈕,另外兩軸也會跟著被送出去。 */
    const engineTactics = code => engineTacticLevels(profile, code);
    const seasonTactics = code => Object.fromEntries(LIVE_TACTICS.map(k => [k, profile.teams[code]?.style?.[k]?.level ?? null]));
    const squadOf = side => new Map(profile.teams[state[side]].squad.map(p => [p.code, p]));

    let match = null, pitch = null, paused = false, tab = 'stats';
    /* 評分要知道每個人的角色、分析圖要每個人的平均站位:都在畫面推進引擎的同一個地方取樣(見 sampleNow) */
    let roles = {}, shape = createShapeAcc();
    let running = false, raf = 0, lastTs = 0;
    /* 顯示狀態:引擎推進出來的事件照順序套進這裡(見檔頭) */
    let disp = null;

    const predOf = () => blendPair(sim, state.home, state.away, eloBy.get(state.home), eloBy.get(state.away), { neutral: state.neutral });

    /* ── 賽前:選隊、預覽 ─────────────────────────── */
    function renderControls() {
      const host = document.getElementById('gameBody');
      const sel = (id, cur) => `<select id="${id}">${teams.map(t => `<option value="${t.code}"${t.code === cur ? ' selected' : ''}>${C.esc(t.zh ?? t.en)}</option>`).join('')}</select>`;
      /* 開賽後收起來(2026-11-12):選隊、勝率條與兩行說明原本整場都留在球場上面,
         球場在桌機要捲到 564px、手機 742px 才出現。收成 gSum 那一行,按「重新設定」再打開。 */
      host.innerHTML = `
        <div id="gPre">
        <div class="row" style="gap:10px;flex-wrap:wrap;align-items:center">
          <span class="small">主隊 ${sel('gHome', state.home)}</span>
          <button class="btn" id="gSwap" title="交換主客">⇄</button>
          <span class="small">客隊 ${sel('gAway', state.away)}</span>
          <label class="small" style="margin-left:8px"><input type="checkbox" id="gNeutral"${state.neutral ? ' checked' : ''}> 中立場</label>
          <label class="small" title="${C.esc(injuryNote())}"><input type="checkbox" id="gInjury"${state.injuries ? ' checked' : ''}> 會有人受傷</label>
        </div>
        <div id="gPred" style="margin-top:12px"></div>
        <div class="row" style="gap:8px;margin-top:12px;flex-wrap:wrap">
          <button class="btn primary" id="gRun">開賽</button>
          <button class="btn" id="gReplay">重播同一場</button>
          <button class="btn tiny" id="gLineup">賽前調整先發與陣型</button>
        </div>
        <div id="gSetup"></div>
        </div>
        <div id="gSum" class="game-sum" hidden></div>
        <div id="gStage"></div>`;
      document.getElementById('gPred').innerHTML = predHtml();
      const bind = (id, ev, fn) => { const n = document.getElementById(id); if (n) n[ev] = fn; };
      const reset = () => { state.setup = { home: null, away: null }; document.getElementById('gPred').innerHTML = predHtml(); document.getElementById('gSetup').innerHTML = ''; };
      bind('gHome', 'onchange', e => { state.home = e.target.value; reset(); });
      bind('gAway', 'onchange', e => { state.away = e.target.value; reset(); });
      bind('gNeutral', 'onchange', e => { state.neutral = e.target.checked; document.getElementById('gPred').innerHTML = predHtml(); });
      bind('gInjury', 'onchange', e => { state.injuries = e.target.checked; });
      bind('gSwap', 'onclick', () => { [state.home, state.away] = [state.away, state.home]; state.setup = { home: null, away: null }; renderControls(); });
      bind('gRun', 'onclick', () => { state.seed = Math.floor(Math.random() * 1e9); start(); });
      bind('gReplay', 'onclick', () => start());
      bind('gLineup', 'onclick', () => renderSetup());
    }
    function predHtml() {
      if (state.home === state.away) return '<div class="note">兩邊選了同一隊 —— 換一隊再算。</div>';
      const p = predOf();
      if (!p) return '<div class="note">這組隊伍算不出來(缺模型參數)。</div>';
      /* 連續引擎裡 **λ 是錨,整場不變**:換先發、換人、紅牌的影響是從場上長出來的
         (少一個人就是真的少一個人),不透過改 λ 去模擬。舊版會依球員能力重算 λ 並在這裡
         印「先發已改」,那句話在這個引擎裡不成立,所以拿掉 —— 留著就是畫面在說謊。 */
      return `
        <div class="scoreline" style="margin:10px 0">
          <div class="side">${crest(state.home)}<b>${C.esc(nameOf(state.home))}</b></div>
          <div class="sc dim" style="font-size:15px">${state.neutral ? '中立場' : 'vs'}</div>
          <div class="side away">${crest(state.away)}<b>${C.esc(nameOf(state.away))}</b></div>
        </div>
        ${C.probBar(p)}
        <div class="tiny dim center" style="margin-top:6px">站上預測:預期進球 ${p.xgHome} : ${p.xgAway}・大 2.5 球 ${C.pct(p.over25, 0)}・雙方進球 ${C.pct(p.btts, 0)}
          <br>遊戲的 λ <b>就是這兩個數</b>,而且整場不變 —— 換人與紅牌在這個引擎裡是場上真的少一個人 / 換一個人,不靠改 λ 模擬。</div>`;
    }

    /* ── 賽前調整:先發 / 替補互換、陣型 ───────────────── */
    function renderSetup() {
      const host = document.getElementById('gSetup');
      const side = s => {
        const su = setupOf(s), sq = squadOf(s), t = profile.teams[state[s]];
        const row = (c, where) => { const p = sq.get(c); return `<button class="btn tiny${where === 'xi' ? ' on' : ''}" data-side="${s}" data-code="${c}" data-where="${where}" title="${C.esc(p.statusZh ?? '')}${p.news ? ':' + C.esc(p.news) : ''}">${p.shirt ?? '–'} ${C.esc(p.name)} <span class="dim">${p.role ?? p.pos}${p.status !== 'a' ? ' ⚠' : ''}</span></button>`; };
        return `<div class="card" style="flex:1;min-width:260px">
          <h3>${crest(state[s])} ${C.esc(nameOf(state[s]))} <span class="dim tiny">陣型 <select data-form="${s}">${t.formation.options.map(f => `<option${f === su.formation ? ' selected' : ''}>${f}</option>`).join('')}</select></span></h3>
          <div class="tiny dim">先發(點一個先發、再點一個替補就互換)</div>
          <div class="row" style="gap:4px;flex-wrap:wrap;margin:6px 0">${su.xi.map(c => row(c, 'xi')).join('')}</div>
          <div class="tiny dim">替補席</div>
          <div class="row" style="gap:4px;flex-wrap:wrap;margin:6px 0">${su.bench.map(c => row(c, 'bench')).join('')}</div>
          <div class="tiny dim">預設先發 = 實時頁的推估先發;陣型只能從本季用過的挑(${t.formation.used.map(u => `${u.formation}×${u.games}`).join('、') || '官方最近一場'})。⚠ = 傷停狀態不是「可出賽」,遊戲不禁止。</div>
        </div>`;
      };
      host.innerHTML = `<div class="row" style="gap:12px;align-items:flex-start;margin-top:12px;flex-wrap:wrap">${side('home')}${side('away')}</div>
        <div style="margin-top:12px">${tacticsPanelHtml('home')}${tacticsPanelHtml('away')}<div class="tiny dim">沒下指令時,壓迫照這一隊本季的真實值,防線與直接度是中間那一級(引擎沒有逐隊的基準);「・本季」標的是這一隊真實所在的那一級。這時兩隊的預期進球等於站上的 λ —— 下了指令、換了人,引擎不會把它調回來。開賽後在「戰術」分頁隨時可改。</div></div>`;
      bindTactics();
      let pick = null;
      host.querySelectorAll('[data-code]').forEach(b => {
        b.onclick = () => {
          const { side: s, code, where } = b.dataset;
          if (!pick || pick.side !== s) { pick = { side: s, code, where }; b.classList.add('primary'); return; }
          if (pick.code === code) { pick = null; renderSetup(); return; }
          const su = setupOf(s);
          if (pick.where !== where) {
            const xiCode = where === 'xi' ? code : pick.code, benchCode = where === 'xi' ? pick.code : code;
            su.xi = su.xi.map(c => (c === xiCode ? benchCode : c));
            su.bench = su.bench.map(c => (c === benchCode ? xiCode : c));
          }
          pick = null; renderSetup(); document.getElementById('gPred').innerHTML = predHtml();
        };
      });
      host.querySelectorAll('[data-form]').forEach(sel => { sel.onchange = () => { setupOf(sel.dataset.form).formation = sel.value; }; });
    }

    /* ── 顯示狀態 ─────────────────────────────────── */
    function freshDisp() {
      const side = sd => ({ on: [...setupOf(sd).xi], bench: [...setupOf(sd).bench], off: [], subs: 0, yellows: new Map(), injured: new Set() });
      return { events: [], notes: [], chains: [], score: [0, 0], poss: { home: 0, away: 0 }, seqs: 0, lineup: { home: side('home'), away: side('away') }, lastGoalAt: null, finished: false, half: 1, clock: 0 };
    }
    /* 把一筆事件套進顯示狀態(不畫)。跳到結果時整串事件都走這裡,所以它跟逐筆回報用同一條路。 */
    function applyEvent(e) {
      disp.events.push(e);
      /* 球場上的事件提示(2026-10-23):在事件發生的位置畫一下。只在正常播放時給 ——
         「跳到結果」一口氣套幾百個事件,畫出來也沒有人看得到。 */
      if (running && pitch && match) pitch.cue(e, match.pitch());
      if (running) toast(e);
      if (e.type === 'goal') { disp.score = [...e.score]; disp.lastGoalAt = performance.now(); }
      if (e.type === 'half') disp.half = 2;
      if (e.type === 'sub' && /^下一次死球/.test(subMsg[e.side] ?? '')) subMsg[e.side] = '';
      if (e.type === 'subVoid') subMsg[e.side] = '排隊的換人沒換成:那個人已經不在場上,或名額用完了';
      if (e.type === 'full') disp.finished = true;
      const L = disp.lineup[e.side];
      if (!L) return;
      if (e.type === 'keeperSwap') L.gk = e.player;
      if (e.type === 'injury') {
        L.injured.add(e.player);
        subMsg[e.side] = `${playerName(e.side, e.player)} 受傷了(跑不快):點他、再點一位替補就換下來;名額用完的話他就帶傷踢完`;
      }
      if (e.type === 'sub' && L.gk === e.off) L.gk = null;   // 代守門的人被換下:換上來的人接手他的角色(GK)
      if (e.type === 'sub') { L.on = L.on.map(c => (c === e.off ? e.on : c)); L.bench = L.bench.filter(c => c !== e.on); L.off.push(e.off); L.subs++; }
      if (e.type === 'card') {
        if (e.card === 'yellow') L.yellows.set(e.player, (L.yellows.get(e.player) ?? 0) + 1);
        else { L.on = L.on.filter(c => c !== e.player); L.off.push(e.player); }
      }
    }
    /* 球場上緣的提示條(2026-11-12):進球、紅牌、十二碼、換人。普通射門只進事件流 ——
       每一腳都彈的話,真正重要的那幾件反而看不出來。只講引擎吐出來的事件,不加任何推論。 */
    let toastTimer = 0;
    function toast(e) {
      const t = e.team ? nameOf(e.team) : '';
      const m = `${e.min}${e.extra ? `+${e.extra}` : ''}'`;
      const who = e.name ?? (e.player ? playerName(e.side, e.player) : '');
      const text = e.type === 'goal' ? `⚽ ${m} ${t} 進球 ${who ? `・${who}` : ''}・${e.score[0]}:${e.score[1]}`
        : e.type === 'card' && e.card === 'red' ? `🟥 ${m} ${t} ${who} ${e.direct ? '直接紅牌' : '兩黃罰下'}`
        : e.type === 'penalty' ? `${m} ${t} 獲得十二碼`
        : e.type === 'sub' ? `🔁 ${m} ${t} ${who} 換 ${e.offName ?? ''}`
        : e.type === 'injury' ? `🩹 ${m} ${t} ${who} 受傷`
        : null;
      const el = document.getElementById('gToast');
      if (!text || !el) return;
      el.textContent = text;
      el.className = `game-toast on${e.type === 'goal' ? ' goal' : e.type === 'card' || e.type === 'injury' ? ' red' : ''}`;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => { el.className = 'game-toast'; }, 3200);
    }
    function statsOf(side) {
      const ev = disp.events.filter(e => e.side === side);
      const n = t => ev.filter(e => e.type === t).length;
      /* **進球不另外算一次射門**:連續引擎每一腳射門都先發一筆 `shot`,進了才再發 `goal`。
         舊版是「shot 或 goal」二選一,照抄過來就會把每個進球算成兩次射門。 */
      return {
        shots: n('shot'),
        on: n('goal') + n('save'),
        /* **門將碰到的不算封阻**(2026-09-19,階段 5a):折射的迴圈連門將都跑,
           而上游的「封阻」是場上球員擋掉的射門。引擎已經在事件上標了 `gk`。 */
        blocked: ev.filter(e => e.type === 'block' && !e.gk).length,
        xg: ev.filter(e => e.type === 'shot').reduce((a, e) => a + (e.xg ?? 0), 0),
        corners: n('corner'), fouls: n('foul'), offsides: n('offside'),
        yellow: ev.filter(e => e.type === 'card' && e.card === 'yellow').length,
        red: ev.filter(e => e.type === 'card' && e.card === 'red').length,
        /* 階段 4b。全部從**已經演過的事件**算,跟這一支其他數字同一個來源 ——
           讀引擎的計數器會提前洩露還沒演到的十二碼。 */
        pens: n('penalty'),
        assists: ev.filter(e => e.type === 'goal' && e.assist).length,
      };
    }

    /* ── 比賽 ─────────────────────────────────────── */
    function start() {
      const p = predOf();
      const box = document.getElementById('gStage');
      if (!box || !p || state.home === state.away) return;
      stop();
      match = createLiveMatch({ profile, home: state.home, away: state.away, pred: p, seed: state.seed, neutral: state.neutral, injuries: state.injuries,
        setup: { home: { ...setupOf('home') }, away: { ...setupOf('away') } } });
      disp = freshDisp();
      roles = {}; shape = createShapeAcc();
      subPick = { home: null, away: null }; subMsg = { home: '', away: '' };
      if (tab === 'recap') tab = 'stats';
      paused = false; running = true;
      const pre = document.getElementById('gPre'), sum = document.getElementById('gSum');
      if (pre) pre.hidden = true;
      if (sum) {
        sum.hidden = false;
        sum.innerHTML = `<span class="row" style="gap:6px;align-items:center;min-width:0">${crest(state.home)}<b>${C.esc(nameOf(state.home))}</b>
          <span class="dim">${state.neutral ? '中立場' : 'vs'}</span><b>${C.esc(nameOf(state.away))}</b>${crest(state.away)}</span>
          <button class="btn tiny" id="gReset">重新設定</button>`;
        document.getElementById('gReset').onclick = () => {
          stop(); match = null; disp = null; box.innerHTML = '';
          if (pre) pre.hidden = false; sum.hidden = true;
        };
      }
      /* 控制列合一,放在球場正下方(手機上跟球場一起吸在頂端,換人時兩樣都看得到) */
      box.innerHTML = `<div class="duel-stage">
        <div class="scoreline game-score">
          <div class="side">${crest(state.home)}<b>${C.esc(nameOf(state.home))}</b></div>
          <div class="center"><div class="sc" id="gScore">0 : 0</div><span class="pill bad" id="gMin"></span></div>
          <div class="side away">${crest(state.away)}<b>${C.esc(nameOf(state.away))}</b></div>
        </div>
        <div class="game-main">
          <div class="game-pitch">
            <div class="game-sticky">
              <div class="game-pitchbox"><canvas id="gCanvas" width="920" height="596" style="width:100%;height:auto;display:block;border-radius:10px"></canvas>
                <div id="gToast" class="game-toast" aria-live="polite"></div>
                <div id="gFlash" class="game-flash"></div>
              </div>
              <div class="game-ctrl">
                <button class="btn tiny" id="gPause">暫停</button>
                <select id="gSpeed" aria-label="播放速度">${Object.entries(LIVE_SPEEDS).map(([k, v]) => `<option value="${k}"${k === state.speed ? ' selected' : ''}>${v.zh}</option>`).join('')}</select>
                <button class="btn tiny" id="gSkip">跳到結果</button>
                <button class="btn tiny" id="gReplay2" title="用同一顆種子重踢這一場">重播</button>
              </div>
            </div>
            <div class="tiny dim" id="gSeq" style="margin-top:4px;min-height:1.2em"></div>
            <div id="gProb" style="margin-top:8px"></div>
            <div class="tiny dim center" id="gNext" style="margin-top:4px"></div>
            <div id="gMomentum" style="margin-top:8px"></div>
          </div>
          <div class="game-panel">
            <div class="filters" id="gTabs"></div>
            <div id="gPanel"></div>
          </div>
        </div>
        <div id="gComm" class="game-comm"></div>
        <div class="tiny dim" id="gFoot" style="margin-top:8px"></div>
      </div>`;
      /* 背號給球場用:圓點上要印背號,不然二十二個點分不出誰是誰 */
      const shirts = {};
      for (const sd of ['home', 'away']) for (const [c, q] of squadOf(sd)) if (q.shirt != null) shirts[c] = q.shirt;
      const canvas = document.getElementById('gCanvas');
      pitch = mountPitch(canvas, {
        home: teamBy.get(state.home)?.colors ?? ['#00ff85', '#ffffff'],
        away: teamBy.get(state.away)?.colors ?? ['#04f5ff', '#0b2b28'],
        shirts,
      });
      for (const sd of ['home', 'away']) match.setTactics(sd, setupOf(sd).tactics ?? {});
      renderTabs();
      document.getElementById('gSpeed').onchange = e => { state.speed = e.target.value; };
      document.getElementById('gPause').onclick = () => {
        paused = !paused;
        document.getElementById('gPause').textContent = paused ? '繼續' : '暫停';
        lastTs = 0;                       // 暫停期間過的真實時間不算進比賽
        if (paused) { tab = 'lineup'; renderTabs(); renderPanel(); }
        uiTick();
      };
      document.getElementById('gSkip').onclick = skipToEnd;
      document.getElementById('gReplay2').onclick = () => start();
      /* 開賽後把球場捲進第一屏(上面的設定已經收起來了) */
      box.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      frame();
      loop();
      /* 面板與播報不必每一格重畫(一秒六十次會讓瀏覽器忙著排版)。
         球場自己在 rAF 裡畫,這裡只管文字那一半。切到別的分頁時 pageInterval 會被收掉,
         但 rAF 不會 —— 所以這裡同時看著畫布還在不在頁面上。 */
      C.pageInterval(() => {
        if (pitch && !document.body.contains(canvas)) { stop(); return; }
        frame();
      }, 250);
    }
    /* 主迴圈:真實時間 × 倍率 = 要推進的比賽秒數。**這裡沒有任何跳過** ——
       倍率高的時候人動得快,但每一格都算、每一格都畫。
       一格最多推進 0.5 秒比賽時間:分頁切回來時 `dt` 會是好幾秒,照實推進的話
       引擎要一次算幾百步,畫面會卡住一下(而且那幾秒的比賽沒有人看到)。 */
    function loop() {
      raf = requestAnimationFrame(loop);
      if (!match || !pitch || !running) return;
      const now = performance.now();
      const real = lastTs ? Math.min(0.5, (now - lastTs) / 1000) : 0;
      lastTs = now;
      if (!paused && !disp.finished) {
        const dtSim = real * (LIVE_SPEEDS[state.speed]?.mult ?? 8);
        const evs = match.advance(dtSim, { stopAtBreak: true });
        sampleNow(dtSim);
        for (const e of evs) applyEvent(e);
        /* 中場休息自動暫停,打開陣容分頁:這時換的人不佔比賽中的三次換人機會(規則見 game-sim 的 MAX_SUB_WINDOWS)。
           引擎在上半場結束那一格就停(stopAtBreak),所以停下來的那一刻真的還在中場。 */
        if (evs.some(e => e.type === 'half') && !disp.finished) {
          paused = true; lastTs = 0;
          document.getElementById('gPause').textContent = '開始下半場';
          tab = 'lineup'; renderTabs(); renderPanel();
        }
        /* 有人受傷也自動暫停、打開陣容分頁(2026-11-19):換不換是你的決定(引擎不會替你換),
           而比賽在跑的時候你不一定看得到那一行提示。「跳到結果」不停 —— 那時候沒有人在看。 */
        else if (evs.some(e => e.type === 'injury') && !disp.finished) {
          paused = true; lastTs = 0;
          document.getElementById('gPause').textContent = '繼續';
          tab = 'lineup'; renderTabs(); renderPanel();
        }
        if (evs.length) { frame(); if (disp.finished) finish(); }
      }
      pitch.draw(match.pitch());
    }
    /* 推完一段就取樣一次:角色(評分用)與站位(平均站位圖用,權重 = 這一段推了幾秒)。
       正常播放與「跳到結果」走同一支,兩條路算出來的平均站位才是同一個東西。 */
    function sampleNow(sec) {
      const ps = match?.pitch();
      if (!ps) return;
      for (const p of ps.players) roles[`${p.side}|${p.code}`] = p.role;
      shape.sample(ps, sec);
    }
    function ratingsNow() {
      if (!match || !disp) return { players: {}, motm: null };
      return matchRatings({ events: disp.events, pstats: match.pitch().pstats ?? {}, roles });
    }
    function finish() {
      running = false;
      if (disp) { disp.finished = true; tab = 'recap'; renderTabs(); }
      frame();
    }
    /* 跳到結果:把剩下的比賽用大步長推完(不畫),事件照樣逐筆套進顯示狀態 ——
       跟正常播放走的是**同一條路**,所以統計與事件流不會有第二套算法。 */
    function skipToEnd() {
      if (!match) return;
      let guard = 0;
      running = false;                     // 先關:這段是同步的,而 applyEvent 看它決定要不要畫事件提示
      while (!match.state().finished && guard++ < 20000) {
        for (const e of match.advance(0.5)) applyEvent(e);
        sampleNow(0.5);
      }
      paused = false;
      disp.finished = true;
      tab = 'recap'; renderTabs();
      pitch?.draw(match.pitch());
      frame();
    }
    function stop() {
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      running = false; lastTs = 0; pitch = null;
    }

    /* 顯示的分鐘:**引擎自己算好的那一份**(`game-sim.js` 的 clockOf)。
       前端不要再算一次 —— 兩份在補時那幾分鐘一定會對不起來,而事件流印的是引擎那一份。 */
    function shownMinute() {
      if (!match || !disp) return { min: 0, extra: 0 };
      return match.state().clock;
    }
    function uiTick() {
      if (!disp) return;
      const $ = id => document.getElementById(id);
      const m = shownMinute();
      const label = `${m.min}${m.extra ? `+${m.extra}` : ''}`;
      const minEl = $('gMin');
      if (minEl) {
        minEl.innerHTML = disp.finished ? '完場'
          : paused && match?.subStatus('home').atBreak ? '中場休息'
          : `<span class="livedot"></span>第 ${label} 分鐘${paused ? '(暫停)' : ''}`;
        minEl.className = `pill ${disp.finished ? '' : 'bad'}`;
      }
      /* 勝率條走站上的即時模型(`predict-core.js`),吃的是 λ 的錨與現在的比分 / 紅牌。
         λ 整場不變是刻意的 —— 見 predHtml 那一段。 */
      const l = match.lambdas();
      const ip = inPlaySim({ lambdaHome: l.home, lambdaAway: l.away, hs: disp.score[0], as: disp.score[1], minute: Math.min(90, m.min), finished: disp.finished, redHome: l.redHome, redAway: l.redAway, curve: profile.inplayCurve ?? null });
      const prob = $('gProb'); if (prob) prob.innerHTML = C.probBar(ip);
      const nx = $('gNext');
      if (nx) nx.innerHTML = disp.finished ? '' : `剩餘期望進球 ${ip.xgRestHome} : ${ip.xgRestAway}・下一球 ${C.esc(nameOf(state.home))} ${C.pct(ip.nextGoal.home, 0)} / ${C.esc(nameOf(state.away))} ${C.pct(ip.nextGoal.away, 0)}${l.redHome || l.redAway ? `・紅牌 ${l.redHome}:${l.redAway}` : ''}`;
      const fl = $('gFlash');
      if (fl) fl.innerHTML = disp.finished ? `<img class="duel-flash" src="assets/img/duel-fulltime.webp" width="96" alt="" ${HIDE}>`
        : (disp.lastGoalAt != null && performance.now() - disp.lastGoalAt < 3000) ? `<img class="duel-flash" src="assets/img/duel-goal.webp" width="80" alt="" ${HIDE}>` : '';
    }
    function frame() {
      if (!disp) return;
      const $ = id => document.getElementById(id);
      uiTick();
      const sc = $('gScore'); if (sc) sc.textContent = `${disp.score[0]} : ${disp.score[1]}`;
      const mo = $('gMomentum'); if (mo) mo.innerHTML = momentumHtml();
      renderPanel();
      renderComm();
      const foot = $('gFoot');
      if (foot) {
        const cal = match.calibration();
        foot.innerHTML = disp.finished ? `<img src="assets/img/duel-dice.webp" width="20" style="vertical-align:middle" ${HIDE}> 種子 ${state.seed} —— 「重播」用同一顆種子重現同一場。
        <b>這是遊戲模型,不是本站預測</b>:球與二十二個人用 1/60 秒的固定時步算,射門、角球、犯規、越位都是從場上長出來的,沒有劇本。
        進球沒有 Dixon-Coles 修正 —— 錨是 k = λ ÷ 期望射門 ÷ 每球 xG(主 ${cal.home?.k ?? '—'}、客 ${cal.away?.k ?? '—'};每球平均 xG ${cal.xgPerShotReal},來源 ${C.esc(cal.xgPerShotFrom)})——
        所以「沒有改動時 N 場的平均進球回得到站上的 λ」是統計上的等式,不是逐場相等。
        ${venueNote(cal.venue)}` : '';
      }
    }
    /* 主場那一份是**遊戲變數**(鐵則四:要在畫面上講明)。數字從引擎讀,不在這裡另寫一份 ——
       引擎改了幅度,這一句要自己跟上。 */
    function venueNote(v) {
      if (!v) return '';
      return v.neutral
        ? '<br>中立場:兩隊都用主客場平均的真實比率,陣型也沒有主場的位移。'
        : `<br>主場優勢:主隊整塊陣型往前 ${v.homePush} 公尺、客隊往後同樣多 —— 這是遊戲變數,幅度照真實英超主客場的差(射門、禁區觸球)校準;扣扳機只帶這一隊自己比聯盟典型多或少的那一份。`;
    }
    function renderComm() {
      const comm = document.getElementById('gComm');
      if (!comm || !disp) return;
      /* 播報:事件與回合備註(界外球、斷球…)混排,照發生順序;只留最近 14 行 */
      /* 連續引擎沒有「回合備註」那一層 —— 界外球 / 斷球在畫面上看得到,寫成一行文字只是噪音。
         留下來的是真正的事件。 */
      const items = disp.events.map((e, i) => ({ k: i, t: commentary(e) }));
      const lines = items.filter(x => x.t).sort((a, b) => a.k - b.k).slice(-14).reverse();
      comm.innerHTML = lines.map(x => `<div class="tiny">${x.t}</div>`).join('');
    }

    function playerName(side, code) { return match?.playerOf(side, code)?.name ?? code; }
    /* 播報。**只講引擎真的算出來的東西** —— 舊版印「運動戰 / 角球 / 快攻」那種情境分類與助攻,
       而連續引擎裡沒有那兩樣(進球是誰踢的有,球是怎麼來的沒有)。印一個猜的情境就是編數字。 */
    function commentary(e) {
      const t = e.team ? C.esc(nameOf(e.team)) : '';
      const m = `<span class="mono dim">${e.min}${e.extra ? `+${e.extra}` : ''}'</span>`;
      const who = e.name ? C.esc(e.name) : (e.player ? C.esc(playerName(e.side, e.player)) : '');
      switch (e.type) {
        case 'half': return `${m} 中場 ${e.score ? `${e.score[0]}:${e.score[1]}` : `${disp.score[0]}:${disp.score[1]}`}`;
        case 'full': return `${m} 完場 ${e.score[0]}:${e.score[1]}`;
        case 'goal': return `${m} ⚽ <b>${t} 進球!</b> ${who}(xG ${e.xg != null ? e.xg.toFixed(2) : '—'}) ${e.score[0]}:${e.score[1]}`;
        case 'shot': return `${m} ${t} ${who} 射門(${e.dist} 公尺,xG ${e.xg != null ? e.xg.toFixed(2) : '—'})`;
        case 'save': return `${m} <span class="dim">${t} ${who} 的射門被撲出</span>`;
        case 'block': return `${m} <span class="dim">${who}${e.gk ? '(門將)擋出' : ' 封阻'}</span>`;
        case 'corner': return `${m} ${t} 角球`;
        case 'card': return `${m} ${e.card === 'red' ? '🟥' : '🟨'} ${t} ${who}${e.card === 'red' ? (e.direct ? ' 直接紅牌' : ' 兩黃罰下') : ' 黃牌'}`;
        case 'keeperSwap': return `${m} 🧤 ${t} 門將被罰下,${who} 去守門(要換替補門將上來,照一般換人)`;
        case 'sub': return `${m} 🔁 ${t} ${who} 換 ${C.esc(e.offName ?? '')}`;
        /* 排隊的換人到了死球卻換不了(那個人在等的時候被罰下了)—— 不講的話你按過的換人就靜靜消失 */
        case 'injury': return `${m} 🩹 <b>${t} ${who}${e.gk ? '(門將)' : ''} 受傷</b> <span class="dim">跑不快了,要不要換他下來由你決定</span>`;
        case 'subVoid': return `${m} <span class="dim">${t} 排隊的換人取消了(${C.esc(playerName(e.side, e.off))} 已經不在場上)</span>`;
        case 'formation': return `${m} 🧩 ${t} 改踢 <b>${C.esc(e.spec)}</b>`;
        case 'offside': return `${m} <span class="dim">${t} ${who} 越位</span>`;
        case 'foul': return null;            // 犯規太多,只進統計不進播報(一場二十次,印出來會把進球洗掉)
        default: return null;
      }
    }
    function momentumHtml() {
      /* 每 5 分鐘一格:主隊的射門×2 + 角球 + 進球×3 減客隊的。**由畫面上演過的事件算**,不是引擎的。 */
      const cur = shownMinute().min;
      const buckets = [];
      for (let b = 0; b < 90; b += 5) {
        let v = 0;
        for (const e of disp.events) {
          if (e.min < b || e.min >= b + 5 || !e.side) continue;
          const w = e.type === 'goal' ? 3 : e.type === 'shot' ? 2 : e.type === 'corner' ? 1 : 0;
          v += e.side === 'home' ? w : -w;
        }
        buckets.push(v);
      }
      const mx = Math.max(4, ...buckets.map(Math.abs));
      return `<div class="game-momentum" title="動能:每 5 分鐘由演過的事件算(射門×2、角球×1、進球×3),上=主隊">${buckets.map((v, i) => {
        const h = Math.round((Math.abs(v) / mx) * 22);
        const future = i * 5 >= cur && !disp.finished;
        return `<span class="${v >= 0 ? 'h' : 'a'}${future ? ' future' : ''}" style="height:${h}px"></span>`;
      }).join('')}</div>`;
    }

    /* ── 右側分頁 ───────────────────────────────── */
    /* 賽後解讀只在完場後掛出來 —— 比賽中它一個字都寫不出來(判讀要的是整場的分母),
       掛一個點了沒東西的按鈕比不掛更糟。反過來,完場時 finish() / skipToEnd() 會自己切過去,
       不靠讀者去找(「東西在但沒有按鈕」那條坑的反面)。 */
    function panelTabs() {
      const base = [['stats', '比賽統計'], ['players', '球員'], ['analysis', '分析'], ['events', '事件流'], ['lineup', '陣容與換人'], ['tactics', '戰術']];
      return disp?.finished ? [...base, ['recap', '賽後解讀']] : base;
    }
    /* 分頁列要**重畫**,不能只在開賽時寫一次 —— 完場才長出來的那一頁不重畫就沒有按鈕。
       實測:內容切過去了、分頁列還是四個,讀者看不出自己在哪一頁,也回不去。 */
    function renderTabs() {
      const host = document.getElementById('gTabs');
      if (!host) return;
      host.innerHTML = panelTabs().map(([k, z]) => `<button class="btn tiny${k === tab ? ' on' : ''}" data-tab="${k}">${z}</button>`).join('');
      host.querySelectorAll('[data-tab]').forEach(b => { b.onclick = () => { tab = b.dataset.tab; renderTabs(); renderPanel(); }; });
    }
    function renderPanel() {
      const host = document.getElementById('gPanel');
      if (!host || !match || !disp) return;
      const html = tab === 'stats' ? statsHtml() : tab === 'players' ? playersHtml() : tab === 'analysis' ? analysisHtml() : tab === 'events' ? eventsHtml() : tab === 'lineup' ? lineupHtml()
        : tab === 'recap' ? recapHtml() : tacticsHtml();
      /* frame() 每 250 毫秒叫一次這裡。內容沒變就**不重寫** —— 重寫的話按鈕每 250 毫秒換一顆新的,
         滑鼠按下與放開落在不同的兩顆上就不算一次點擊(2026-11-07 換人那一輪在中場暫停時實際點不到)。 */
      if (host.dataset.tab === tab && host.__html === html) return;
      host.innerHTML = html; host.__html = html; host.dataset.tab = tab;
      if (tab === 'lineup') bindSubs();
      if (tab === 'tactics') bindTactics();
    }
    /* 球員分頁(2026-12-05):每個人的評分與數據。評分是**遊戲規則**(game-rating.js),不是本站的真實球員評分。 */
    const ROLE_ORDER = { GK: 0, DEF: 1, MID: 2, FWD: 3 };
    const ROLE_ZH = { GK: '門將', DEF: '後衛', MID: '中場', FWD: '前鋒' };
    const ratingCls = r => (r == null ? 'dim' : r >= 8 ? 'rt-top' : r >= 7 ? 'rt-good' : r < 6 ? 'rt-bad' : '');
    const km = m => (m ? (m / 1000).toFixed(1) : '0.0');
    const rt = r => (r == null ? '—' : r.toFixed(1));   // 7 要印成 7.0,一欄才對得齊
    function playersHtml() {
      const R = ratingsNow();
      const side = sd => {
        const sq = squadOf(sd);
        const rows = Object.entries(R.players).filter(([, p]) => p.side === sd)
          .sort(([, a], [, b]) => (ROLE_ORDER[a.role] ?? 9) - (ROLE_ORDER[b.role] ?? 9) || b.mins - a.mins);
        const rated = rows.map(([, p]) => p.rating).filter(r => r != null);
        const avg = rated.length ? (rated.reduce((t, r) => t + r, 0) / rated.length).toFixed(1) : '—';
        const pct = (a, b) => (b ? `${a}/${b}` : '0');
        return `<div class="card" style="margin-bottom:8px"><div class="spread"><h3 style="margin:0">${C.esc(nameOf(state[sd]))}</h3><span class="tiny dim">全隊平均評分 <b>${avg}</b></span></div>
          <div class="gp-wrap"><table class="gp-table"><thead><tr><th>#</th><th class="l">球員</th><th>位置</th><th>分鐘</th><th>評分</th><th>進球</th><th>助攻</th><th>射門(正)</th><th>傳球(成功/踢出)</th><th>關鍵傳球</th><th>搶斷</th><th>攔截</th><th>過人</th><th>撲救</th><th>跑動 km</th></tr></thead><tbody>
          ${rows.map(([k, p]) => { const q = sq.get(p.code); const star = disp.finished && R.motm === k;
            return `<tr${star ? ' class="gp-motm"' : ''}><td class="dim">${q?.shirt ?? '–'}</td><td class="l">${C.esc(q?.name ?? p.code)}${star ? ' <span class="pill accent tiny">全場最佳</span>' : ''}</td>
              <td class="dim">${ROLE_ZH[p.role] ?? p.role}</td><td>${Math.round(p.mins)}</td><td><b class="${ratingCls(p.rating)}">${rt(p.rating)}</b></td>
              <td>${p.goals || ''}</td><td>${p.assists || ''}</td><td>${p.shots ? `${p.shots}(${p.onT})` : ''}</td><td>${pct(p.passOk, p.pass)}</td><td>${p.kp || ''}</td>
              <td>${p.tkl || ''}</td><td>${p.won || ''}</td><td>${p.drb || ''}</td><td>${p.saves || ''}</td><td>${km(p.dist)}</td></tr>`; }).join('')}
          </tbody></table></div></div>`;
      };
      const m = R.motm && disp.finished ? R.players[R.motm] : null;
      return `${m ? `<div class="note" data-no-tidy><b>全場最佳</b>:${C.esc(playerName(m.side, m.code))}(${C.esc(nameOf(state[m.side]))})・評分 <b>${rt(m.rating)}</b></div>` : ''}${side('home')}${side('away')}
        <details class="game-help"><summary>評分怎麼算</summary><div class="tiny dim" style="margin-top:6px"><b>這是遊戲的評分規則,不是本站的真實球員評分。</b>
          從 6.8 起算:進球、助攻、射正、關鍵傳球、搶斷、攔截、過人、解圍、封阻加分,傳球失誤、射偏、犯規、黃紅牌扣分;
          門將看撲救、失球與零封,後衛看失球與零封;贏球全隊加一點、輸球扣一點。
          傳球、搶斷、攔截、過人、解圍、關鍵傳球與射門<b>跟同位置比</b>(比同位置每 90 分鐘的平均多幾次才加分)——
          這個引擎的分工跟真實不同(前鋒傳得比後衛多很多),照絕對次數給分的話前鋒會平白高一截。
          上場不到 ${MIN_MINUTES} 分鐘不給分。權重在 40 場模擬上調、另外 120 場驗收:全體平均約 6.8、各位置平均差距在 0.4 以內、全場最佳約 8 分。
          數字全部是<b>已經演過的</b>:引擎跟畫面同步推進,不會提前算到未來。「攔截」是球從對方腳下出來而他控到;「跑動」是引擎算的距離。</div></details>`;
    }
    /* 分析分頁(2026-12-05):xG 走勢、射門圖、平均站位。圖由 game-analysis.js 畫(純函式,測得到)。 */
    function analysisHtml() {
      const kit = pitch?.colors?.() ?? {};
      const colors = { home: visibleColor(kit.home, '#00ff85'), away: visibleColor(kit.away, '#04f5ff') };
      const names = { home: nameOf(state.home), away: nameOf(state.away) };
      const xg = sd => statsOf(sd).xg.toFixed(2);
      const legend = sd => `<span class="ga-key"><i style="background:${colors[sd]}"></i>${C.esc(names[sd])} <b>${xg(sd)}</b></span>`;
      const shots = sd => shotMapSvg(disp.events, sd, { color: colors[sd], name: names[sd] });
      const H = shots('home'), A = shots('away');
      const pos = shape.positions();
      const shapeOf = sd => shapeSvg(pos, sd, { color: colors[sd], shirtOf: c => squadOf(sd).get(c)?.shirt ?? String(playerName(sd, c) ?? '').slice(0, 1), nameOf: c => playerName(sd, c) });
      return `<div class="card" style="margin-bottom:8px"><div class="spread"><h3 style="margin:0">xG 走勢</h3><span class="tiny">${legend('home')} ${legend('away')}</span></div>
          ${xgTimelineSvg(disp.events, { colors, names })}<div class="tiny dim">累計 xG,圓點是進球。</div></div>
        <div class="card" style="margin-bottom:8px"><h3 style="margin:0 0 6px">射門圖</h3><div class="ga-two">
          <div><div class="tiny">${C.esc(names.home)}・${H.n} 腳・進 ${H.goals}・xG ${H.xg.toFixed(2)}</div>${H.svg}</div>
          <div><div class="tiny">${C.esc(names.away)}・${A.n} 腳・進 ${A.goals}・xG ${A.xg.toFixed(2)}</div>${A.svg}</div></div>
          <div class="tiny dim">球門在上;圓越大 xG 越高,實心是進球。離門 40 公尺以外的貼在下緣。</div></div>
        <div class="card" style="margin-bottom:8px"><h3 style="margin:0 0 6px">平均站位</h3><div class="ga-two">
          <div><div class="tiny">${C.esc(names.home)}(往右進攻)</div>${shapeOf('home')}</div>
          <div><div class="tiny">${C.esc(names.away)}(往右進攻)</div>${shapeOf('away')}</div></div>
          <div class="tiny dim">這一場到目前為止每個人的平均位置(有球、沒球都算),上場不到 10 分鐘的不畫;兩隊都畫成往右進攻,下半場換邊已經翻過來。</div></div>`;
    }
    function statsHtml() {
      const H = statsOf('home'), A = statsOf('away');
      const s = match.state();
      /* 控球的「目標」是從**兩隊真實的主客控球率**推的,式子在引擎裡(`possTarget`)——
         這裡不自己算一份:抄過來的話,改了引擎那邊的推法,這一頁會悄悄過期。
         模擬跑出來的是它自己踢出來的結果,兩個並排,讀者看得出這一場偏了多少。
         引擎不會把控球硬設成目標值:目標只是對照,不是模擬的輸入。 */
      const pTarget = match.possTarget();
      const tot = s.possSec.home + s.possSec.away;
      const ph = tot > 0 ? Math.round(100 * s.possSec.home / tot) : null;
      const row = (label, a, b, note = '') => `<div class="game-stat"><span>${a}</span><span class="dim tiny">${label}${note ? `<span class="dim"> ${note}</span>` : ''}</span><span>${b}</span></div>`;
      const l = match.lambdas();
      return `${row('控球 %', ph ?? '—', ph != null ? 100 - ph : '—', `持球秒數・目標 ${pTarget != null ? `${Math.round(pTarget)}:${100 - Math.round(pTarget)}` : '—'}`)}${row('射門', H.shots, A.shots)}${row('射正', H.on, A.on)}${row('被封阻', H.blocked, A.blocked)}
        ${row('xG', H.xg.toFixed(2), A.xg.toFixed(2), '逐射門')}${row('角球', H.corners, A.corners)}${row('犯規', H.fouls, A.fouls)}${row('越位', H.offsides, A.offsides)}${row('黃牌', H.yellow, A.yellow)}${row('紅牌', H.red, A.red)}
        ${H.pens + A.pens ? row('十二碼', H.pens, A.pens, 'xG 0.79・本站量到的') : ''}
        ${row('助攻', H.assists, A.assists, '進球前一腳')}
        ${row('λ(遊戲的錨)', l.home.toFixed(2), l.away.toFixed(2), '整場不變')}
        <details class="game-help"><summary>這些數字怎麼算</summary><div class="tiny dim" style="margin-top:6px">全部由<b>畫面上已經發生的事件</b>累計 —— 這個引擎不會算到未來,所以不會提前洩露還沒演的射門。
          控球 = 兩隊各持球多久(秒);目標那一欄是從兩隊<b>真實的主客控球率</b>推的,
          引擎只是把每一隊的護球能力接上去,實際踢出來多少是它自己的結果(所以會偏)。
          xG 是每一腳射門當下由距離與張角算的,水準校準到聯盟每球平均。
          十二碼的 xG 用本站量到的 0.79(側寫 100 次十二碼),跟運動戰射門走<b>同一條</b>校準,
          不是外掛一個額外的進球來源;助攻算的是<b>進球前一腳傳到射手腳下的球</b>。
          <b>被封阻的射門仍然比真實少</b>(真實約三成,這裡不到一成)。
          兩件事是<b>遊戲變數</b>(不是從資料算出來的):逼搶的人<b>站在持球者與自家球門之間、跟著他退</b>
          (退的速度上限是「跑」,帶得快的人甩得掉他),以及球在飛的時候,離飛行線三公尺內的人會<b>撲上去擋</b>。
          拿來對的是射門那一瞬間的站位(StatsBomb 開放資料):最近的防守者站在射手與球門之間的,
          真實約五成、這裡約四分之一;球的路上有人,真實約五成、這裡一成多。
          剩下的差距還沒有拆清楚。射門的方式:在對方禁區裡接到隊友的傳球,會有一部分直接第一時間出腳(真實約四成多,這裡照那個比例校準;機率是遊戲規則)。
          紅牌含<b>直接紅牌</b>(每次犯規照聯盟真實比率抽${profile.league_?.reds?.direct ? `,英超約每 ${Math.round(1 / (profile.league_.reds.direct * 2))} 場一張` : ''})與兩黃罰下;門將被罰下的話由場上離球門最近的人代守門,要換替補門將照一般換人。</div></details>`;
    }
    /* 賽後解讀。判讀與敘述都在 game-diag.js(純函式,測得到);這裡只負責畫。
       讀的是 disp,不是 match.state() —— 完場之後兩者相同,但規矩只有一條才不會有人抄錯。 */
    function recapHtml() {
      const st = match.state();
      const t = tally({ events: disp.events, chains: match.chains(), poss: st.possSec });
      const diag = diagnose(t);
      const hn = nameOf(state.home), an = nameOf(state.away);
      const paras = recap(t, { homeName: hn, awayName: an, score: disp.score, diag });

      const byName = side => (side === 'home' ? hn : an);
      const ev = e => Object.entries(e).map(([k, v]) => `${k} ${v}`).join('、');
      /* 判讀不要用 .stat-line:它是 space-between 而且**不換行**,三個子元素會互相擠 ——
         實測 1280px 下隊名被壓成直排的「兵 / 工 / 廠」。這裡要的是一段話加一行依據,所以用普通區塊。 */
      const item = inner => `<div style="padding:6px 0;border-bottom:1px dashed var(--line-soft)">${inner}</div>`;
      const list = diag.length
        ? `<div style="margin-top:8px">${diag.map(d => item(`<b>${C.esc(byName(d.side))}</b>・${C.esc(d.text)}<div class="tiny dim" style="margin-top:2px">依據:${C.esc(ev(d.evidence))}</div>`)).join('')}</div>`
        : '';
      /* 「你調過的指令」那一區在連續引擎裡還沒有對應的紀錄(setTactics 不留歷史),
         所以先不畫 —— 畫一個永遠空的區塊比不畫更糟。 */
      const tac = '';
      const R = ratingsNow(), mo = R.motm ? R.players[R.motm] : null;
      const motm = mo ? `<div class="note" data-no-tidy style="margin-bottom:8px"><b>全場最佳</b>:${C.esc(playerName(mo.side, mo.code))}(${C.esc(byName(mo.side))})・評分 ${rt(mo.rating)}${
        mo.goals ? `・進 ${mo.goals} 球` : ''}${mo.assists ? `・助攻 ${mo.assists}` : ''}${mo.saves ? `・撲救 ${mo.saves}` : ''}<span class="tiny dim">(遊戲評分,完整表在「球員」分頁)</span></div>` : '';
      return `${motm}<div style="display:grid;gap:8px">${paras.map(x => `<div>${C.esc(x.text)}</div>`).join('')}</div>${list}${tac}
        <div class="tiny dim" style="margin-top:8px">這是<b>這一場模擬</b>的讀法,不是本站對真實比賽的賽後報告 ——
        數字全部來自這一場演過的 ${match.chains().length} 次進攻,判讀的門檻是兩隊互比或這一場的絕對次數,沒有拿聯賽平均當尺。
        單場的樣本很小:同一組先發換一個亂數種子,結論可能就不一樣。</div>`;
    }
    function eventsHtml() {
      const evs = disp.events.filter(e => e.type !== 'foul' && e.type !== 'kickoff');
      if (!evs.length) return '<div class="tiny dim">還沒有事件。</div>';
      return `<div style="display:grid;gap:2px">${evs.slice().reverse().map(e => `<div class="stat-line">${commentary(e) ?? ''}</div>`).join('')}</div>`;
    }
    let subPick = { home: null, away: null };
    /* 換人按鈕回的那一句(引擎的 reason)。存在狀態裡、畫進 html —— 直接寫進 DOM 的話,下一次內容一變就被洗掉 */
    let subMsg = { home: '', away: '' };
    /* 場上的人帶評分與跑動(2026-12-05):換人時一眼看出誰踢得差、誰跑最多 —— 引擎的體能只差幾個百分點,
       印成「體能 %」永遠停在九十幾,沒有資訊;跑動距離是引擎真的算的那一個數字。 */
    const lineupBadge = (r, ps) => ` <span class="lu-meta"><b class="${ratingCls(r?.rating)}">${rt(r?.rating)}</b> ${km(ps?.dist)}km</span>`;
    function lineupHtml() {
      const R = ratingsNow(), PS = match?.pitch()?.pstats ?? {};
      const side = sd => {
        const L = disp.lineup[sd], sq = squadOf(sd);
        /* 換人規則的現況由引擎給(subStatus),畫面不自己數 —— 自己數的話排隊中的那幾個就對不上 */
        const S = match?.subStatus?.(sd) ?? null;
        const pend = S?.pending ?? [];
        const full = S && (S.used + pend.length >= S.max);
        /* 換人兩步(2026-11-12):先點場上要換下的人(球場上也圈出來),替補席就亮起來,再點一位替補就送出。
           原本是「點一個場上、點一個替補、再按換人」三下,而且中間沒有任何提示該點哪裡。 */
        const pk = subPick[sd] ?? {};
        const btn = (c, where) => {
          const p = sq.get(c); const y = L.yellows.get(c);
          const picked = pk[where] === c;
          const cand = where === 'bench' && pk.on && !full;
          return `<button class="btn tiny${where === 'on' ? ' on' : ''}${picked ? ' primary' : ''}${cand ? ' sub-cand' : ''}" data-sub-side="${sd}" data-sub-code="${c}" data-sub-where="${where}"${full ? ' disabled' : ''}>${p?.shirt ?? '–'} ${C.esc(p?.name ?? c)} <span class="dim">${L.gk === c ? '代守門' : (p?.role ?? p?.pos ?? '')}</span>${y ? ' 🟨' : ''}${L.injured.has(c) ? ' 🩹' : ''}${where === 'on' ? lineupBadge(R.players[`${sd}|${c}`], PS[`${sd}|${c}`]) : ''}</button>`;
        };
        /* 名額與機會用圓點講(實心 = 用掉、半實心 = 排隊中);數字照樣寫在旁邊,不靠顏色 */
        const dots = (used, queued, max) => Array.from({ length: max }, (_, i) =>
          `<span class="sub-dot${i < used ? ' used' : i < used + queued ? ' queued' : ''}"></span>`).join('');
        const reds = L.off.length - L.subs;
        return `<div class="card" style="margin-bottom:8px">
          <h3>${C.esc(nameOf(state[sd]))} <span class="dim tiny">${match?.formationOf?.(sd) ?? setupOf(sd).formation}${reds > 0 ? `・紅牌 ${reds}` : ''}</span></h3>
          ${S ? `<div class="tiny sub-quota"><span>換人 ${dots(S.used, pend.length, S.max)} ${S.used} / ${S.max}</span>
            <span>機會 ${dots(S.windows, 0, S.maxWindows)} ${S.windows} / ${S.maxWindows}</span></div>` : `<div class="tiny dim">換人 ${L.subs} 次</div>`}
          ${pend.length ? `<div class="tiny" style="margin:4px 0">等下一次死球:${pend.map(x => `${C.esc(playerName(sd, x.on))} 換 ${C.esc(playerName(sd, x.off))}
            <button class="btn tiny" data-cancel-sub="${sd}" data-cancel-off="${C.esc(x.off)}">取消</button>`).join('、')}</div>` : ''}
          <div class="tiny dim">場上</div><div class="row" style="gap:4px;flex-wrap:wrap;margin:4px 0">${L.on.map(c => btn(c, 'on')).join('')}</div>
          <div class="tiny dim">替補席</div><div class="row" style="gap:4px;flex-wrap:wrap;margin:4px 0">${L.bench.map(c => btn(c, 'bench')).join('')}</div>
          ${L.off.length ? `<div class="tiny dim">已下場:${L.off.map(c => C.esc(sq.get(c)?.name ?? c)).join('、')}</div>` : ''}
          <div class="tiny sub-hint" id="gSubMsg-${sd}">${full ? `換人名額用完了(每隊最多 ${S.max} 人)`
            : C.esc(subMsg[sd] || (pk.on ? `換下 ${playerName(sd, pk.on)}:點一位替補` : '點場上要換下的人,再點一位替補'))}</div>
        </div>`;
      };
      return side('home') + side('away')
        + `<details class="game-help"><summary>換人怎麼運作</summary><div class="tiny dim">換上來的人接手原本那個位置,換好的那一格就在場上。
          這個引擎裡換人不改 λ —— 影響是從場上長出來的:他的最高速度、他站的位置,
          以及他的<b>體能是滿的</b>(場上的人跑得越多、跑得出來的速度越低,換上來的人從零開始算)。
          <b>刻意不做</b>:自動換人 —— 換誰、什麼時候換是你的決定,引擎不會替你換。
          <b>換人規則</b>(2026-11-07 起照正式規則):每隊最多換 5 人、比賽中最多 3 次換人機會,中場休息時換的不佔機會;
          比賽進行中按下的換人會<b>等到下一次死球</b>才換(界外球、球門球、自由球、開球;角球與十二碼不換),
          同一次死球換的幾個人算同一次機會。上半場結束時比賽<b>自動暫停在中場休息</b>,換好再按「開始下半場」。
          <b>受傷</b>(🩹):${C.esc(injuryNote())} 有人受傷時比賽也會自動暫停在這一頁。</div></details>`;
    }
    function bindSubs() {
      const markOnPitch = code => { if (pitch && match) { pitch.mark(code); pitch.draw(match.pitch()); } };
      document.querySelectorAll('[data-sub-code]').forEach(b => {
        b.onclick = () => {
          const { subSide: sd, subCode: c, subWhere: w } = b.dataset;
          subPick[sd] ??= {}; subPick[sd][w] = subPick[sd][w] === c ? null : c;
          subMsg[sd] = '';
          if (w === 'on') markOnPitch(subPick[sd].on);
          const pk = subPick[sd];
          if (pk.on && pk.bench) {
            /* 合法性檢查在引擎裡(下場的人要在場上、上場的人要在板凳而且沒被用過)——
               畫面只負責把結果講出來,不要自己再寫一份規則。 */
            const r = match.sub(sd, pk.on, pk.bench);
            if (r.ok) { subPick[sd] = null; markOnPitch(null); } else pk.bench = null;
            /* 立刻換的那一筆(死球或中場暫停時)事件已經在引擎裡了,但畫面只在推進時收事件 ——
               暫停中不收的話,引擎說換了、陣容面板還是舊名單。推 0 秒只收事件,比賽一格都不動。 */
            if (r.ok && !r.queued) for (const e of match.advance(0)) applyEvent(e);
            subMsg[sd] = r.reason;
          } else if (pk.bench && !pk.on) subMsg[sd] = `換上 ${playerName(sd, pk.bench)}:再點場上要換下的人`;
          renderPanel();
        };
      });
      document.querySelectorAll('[data-cancel-sub]').forEach(b => {
        b.onclick = () => { if (match.cancelSub(b.dataset.cancelSub, b.dataset.cancelOff)) renderPanel(); };
      });
    }
    /* 戰術指令。**只列連續引擎真的接得到、而且量過方向對的軸** ——
       留著拉了不會有反應、或者拉了會讓球隊踢得很爛的按鈕,比沒有這些按鈕更糟。
       壓迫的五級是聯盟五分位的真實中位數(引擎的 `pressLevels`,2026-09-25 起);防線 ±12.5%/級、
       直接度 ±0.06/級是遊戲規則,刻意做小:大到會讓 λ 的錨失效的話,這一頁就在編數字了。
       **直接度 2026-09-20 掛上來**:階段 4a 量過它是四軸裡唯一乾淨的一個
       (傳球 15.9→25.2 公尺、射門 17.7→17.2 幾乎不動 = 改踢法不改強弱),
       而它在那之後一直留在「還沒接」那一行 —— 那是「東西在但沒有按鈕」。
       **軸的數量不要寫死**:這一段講的話從 LIVE_TACTICS / TACTIC_TODO 算出來。 */
    /* 比賽中換陣型的選項(2026-10-17,5p 的 6c):本季用過的 + 這幾個常見的。**常見的那幾個是遊戲變數** ——
       20 隊裡 16 隊本季只用過一種陣型,只給「用過的」等於沒有這個按鈕。畫面上標「本季」的才是真實用過的。 */
    const FORMATION_COMMON = ['4-2-3-1', '4-3-3', '4-4-2', '4-1-4-1', '3-4-2-1', '3-5-2', '5-3-2', '5-4-1'];
    function formationRowHtml(sd) {
      if (!match) return '';
      const t = profile.teams[state[sd]], used = new Set(t.formation.options);
      const cur = match.formationOf(sd);
      const list = [...t.formation.options, ...FORMATION_COMMON.filter(f => !used.has(f))];
      /* 2026-11-12:每軸一行,說明移到提示(title)與面板頂端的「指令怎麼運作」裡;選項太多就橫向滑,不折成好幾行 */
      return `<div class="tac-row" title="立刻生效:每個人換到新陣型裡離自己最近的那一格,跑過去(不瞬移)。標「本季」的是真實用過的;其餘是遊戲加的選項。">
        <span class="small"><b>陣型</b></span>
        <span class="tac-opts">${list.map(f => `<button class="btn tiny${f === cur ? ' on' : ''}" data-form-side="${sd}" data-form-spec="${f}">${f}${used.has(f) ? '<span class="dim">・本季</span>' : ''}</button>`).join('')}</span>
      </div>`;
    }
    function tacticsPanelHtml(sd) {
      const t = profile.teams[state[sd]], axes = profile.styleAxes ?? {};
      const cur = { ...engineTactics(state[sd]), ...(setupOf(sd).tactics ?? {}) };
      const def = seasonTactics(state[sd]);
      const todo = TACTIC_TODO.map(k => axes[k]?.zh ?? k).join('、');
      return `<div class="card" style="margin-bottom:8px"><h3>${C.esc(nameOf(state[sd]))} <span class="dim tiny">戰術指令</span></h3>
        ${formationRowHtml(sd)}
        ${LIVE_TACTICS.map(k => { const a = axes[k] ?? { zh: k, levels: ['1', '2', '3', '4', '5'] }; const st = t.style?.[k];
          const real = `本季實際:${st?.value != null ? `${st.value}${st.unit ?? ''}(${st.basis},${st.n} 場${st.proxy ? ',代理指標' : ''})` : '沒有資料,預設中'}${k === 'mentality' ? ' —— 這一隊本季的進攻傾向已經在它的射門資料裡,「平衡」就是照本季踢,其他級是在那之上多壓或少壓(所以不標「本季」)' : ''}`;
          return `
          <div class="tac-row" title="${C.esc(real)}">
            <span class="small"><b>${C.esc(a.zh)}</b></span>
            <span class="tac-opts">${a.levels.map((z, i) => `<button class="btn tiny${cur[k] === i + 1 ? ' on' : ''}" data-tac-side="${sd}" data-tac-key="${k}" data-tac-level="${i + 1}">${C.esc(z)}${def[k] === i + 1 && k !== 'mentality' ? '<span class="dim">・本季</span>' : ''}</button>`).join('')}</span>
          </div>`; }).join('')}
        <details class="game-help"><summary>本季實際數字</summary><div class="tiny dim">${LIVE_TACTICS.map(k => { const st = t.style?.[k];
          return `<div><b>${C.esc(axes[k]?.zh ?? k)}</b>:${st?.value != null ? `${C.esc(String(st.value))}${C.esc(st.unit ?? '')}(${C.esc(st.basis)},${st.n} 場${st.proxy ? ',代理指標' : ''})` : '沒有資料,預設中'}</div>`; }).join('')}</div></details>
        <div class="tiny dim" style="margin-top:6px">還沒掛上來的指令:${C.esc(todo)} —— 引擎裡的旋鈕接了,但量下去它改的是<b>強弱而不只是踢法</b>(快節奏讓自己少射兩腳、淨勝球少 0.7 球),所以不放按鈕。</div>
      </div>`;
    }
    function bindTactics() {
      document.querySelectorAll('[data-form-spec]').forEach(b => {
        b.onclick = () => {
          const { formSide: sd, formSpec: f } = b.dataset;
          /* 不寫回 setupOf:賽前的下拉只列本季用過的,寫一個不在清單裡的值會讓下拉顯示的跟實際踢的不一樣 */
          if (match && match.setFormation(sd, f)) renderPanel();
        };
      });
      document.querySelectorAll('[data-tac-key]').forEach(b => {
        b.onclick = () => {
          const { tacSide: sd, tacKey: k, tacLevel: lv } = b.dataset;
          /* 只送這一軸:其餘的維持使用者上一次設的(或引擎的預設)—— 第一版把整組側寫級一起送出去 */
          const su = setupOf(sd); su.tactics = { ...(su.tactics ?? {}), [k]: Number(lv) };
          if (match) match.setTactics(sd, su.tactics);
          if (tab === 'tactics' && match) renderPanel(); else renderSetup();
        };
      });
    }
    function tacticsHtml() {
      const side = sd => {
        const t = profile.teams[state[sd]], sit = t.shotSituations ?? {};
        const top = Object.entries(sit).sort((a, b) => b[1].shots - a[1].shots).slice(0, 4).map(([k, v]) => `${SIT_ZH[k] ?? k} ${C.pct(v.share, 0)}(xG/射門 ${v.xgPerShot})`).join('、');
        const tk = t.takers ? ['pen', 'fk', 'corner'].map(k => `${{ pen: '十二碼', fk: '任意球', corner: '角球' }[k]}:${(t.takers[k] ?? []).map(x => x.name).join('/') || '—'}`).join('・') : '—';
        const r = t.rates.home, ra = t.rates.away;
        const pl = t.play?.[sd === 'home' ? 'home' : 'away'];
        return `<div class="card" style="margin-bottom:8px"><h3>${C.esc(nameOf(state[sd]))}</h3>
          <div class="tiny">陣型:最近一場 ${t.formation.latest ?? '—'}・本季用過 ${t.formation.used.map(u => `${u.formation}×${u.games}`).join('、') || '—'}</div>
          <div class="tiny">主場 射門 ${r?.sf ?? '—'}/場・被射門 ${r?.sa ?? '—'}・角球 ${r?.cf ?? '—'}・犯規 ${r?.fouls ?? '—'}・黃牌 ${r?.yellow ?? '—'}(${r?.games ?? 0} 場);客場 射門 ${ra?.sf ?? '—'}・被射門 ${ra?.sa ?? '—'}(${ra?.games ?? 0} 場)</div>
          <div class="tiny">控球:主場 ${t.possession.home.mean ?? '—'}%±${t.possession.home.sd ?? '—'}・客場 ${t.possession.away.mean ?? '—'}%±${t.possession.away.sd ?? '—'}${pl ? `・傳球 ${pl.passes ?? '—'}/場・越位 ${pl.offsides ?? '—'}/場(${pl.games} 場)` : ''}</div>
          <div class="tiny">射門情境(${t.shotSample} 次):${top || '—'}</div>
          <div class="tiny">主罰:${tk}</div>
          ${t.resilience ? `<div class="tiny">韌性:領先守住 ${t.resilience.leadHoldPct}%・落後追回 ${t.resilience.trailRescuePct}%(資訊,不進遊戲)</div>` : ''}
        </div>`;
      };
      return tacticsPanelHtml('home') + tacticsPanelHtml('away')
        + `<details class="game-help"><summary>指令怎麼運作(哪些是遊戲規則)</summary><div class="tiny dim" style="margin-bottom:8px"><b>指令改的是踢法,結果會跟著變。</b>壓迫與直接度的五級是聯盟真實的五分位:選哪一級,就照那一組球隊的中位數逼搶 / 出長傳,選自己那一級等於沒下指令。防線、寬度與心態引擎沒有逐隊的基準,預設是中間那一級,每一級改多少是遊戲規則(沒有資料能校準,刻意做小)。<b>寬度只改有球時拉多開</b>(邊路球員站得更靠邊、傳球也比較肯往邊線給;沒球時站位不動):量過,拉寬的一隊傳中變多、強弱不變。<b>心態只改有球時整隊壓得多前</b>(每級 ${MENT_STEP} 公尺,遊戲規則;沒球時站位不動):壓得越前,自己的機會多一點,丟球時身後的空間也大一點 —— 量過,進攻的心態讓兩隊都多進一點、淨勝球不變,保守則是自己少進、失球沒有跟著少(這個引擎的防守還不會因為人多在後面而擋下更多球)。引擎不會把進球期望調回來 —— 沒下指令時兩隊的預期進球等於站上的 λ,下了就會偏離。標「代理指標」的軸用的是替代量(例如防線用對手越位數)。改了立刻生效。每一軸「本季實際」的數字,把滑鼠停在那一行上就看得到。</div></details>`
        + side('home') + side('away') + `<div class="tiny dim">下面這些是真資料(逐場 CSV、FotMob、Understat、FPL),唯讀。</div>`;
    }

    /* 底下「這張圖哪些是真的」原本是一整段近千字的牆,還夾著 npm 指令;
       2026-09-24 全站掃描時拆成清單,內容一項不少(測試釘著的那幾句原字保留)。 */
    app.innerHTML = `
      <div class="page-head"><h1>模擬遊玩 <span class="dim">英超</span></h1>
      <p class="lede">選兩隊、調先發與陣型、開賽後隨時換人。球與二十二個人是<b>連續時間模擬</b>出來的 ——
        沒有劇本、沒有剪接,播放速度只是時間倍率。</p></div>
      <div class="card game-card"><div id="gameBody"></div></div>
      <div class="note" style="margin-top:12px"><b>這張圖哪些是真的。</b>
        <ul style="margin:6px 0 0;padding-left:18px;display:grid;gap:4px">
          <li><b>真資料</b>:名單、背號、角色、陣型選項、<b>逐人最高速度</b>(FotMob,當成跑速上限)、
            兩隊的跑動節奏、事件率(射門 / 角球 / 犯規 / 黃牌 / 越位;直接紅牌照聯盟真實比率,每次犯規抽一次)、控球分布、壓迫強度
            (每 100 次對手傳球的抄截 + 攔截),以及進球的錨 λ(站上對這一場的預測)。</li>
          <li><b>從模擬長出來的</b>:每一腳傳球、射門、角球、界外球、越位、犯規與牌 ——
            不是抽出來的,是球跟人在場上互動的結果。射門的離門距離與禁區內比例,
            對著本站倉庫裡的 FotMob 逐場射門座標校準過(差距會隨版本變,這一頁不抄數字)。</li>
          <li><b>遊戲規則</b>(沒有資料可以校準):加速度與煞車上限、控球半徑、逼搶距離、
            逼搶的人站在持球者與球門之間以及他退得多快(上限是「跑」)、
            折射的機率與角度、接球者的優勢、扣扳機的機率形狀、戰術指令每一級改多少。
            站位本身沒有追蹤資料可以校準,拿來對的是射門那一瞬間的站位(StatsBomb 開放資料)。</li>
          <li><b>體能</b>:跑過的路越多、跑得出來的速度越低(換上場的人從零算)。
            <b>衰退的幅度沒有真值可以校準</b>(逐場體能資料只有全場總計),常數取「不把其他對得上的數字弄歪」的最大值。
            它也<b>不產生真實世界的後段進球潮</b>(真實下半場進球多兩成,本站持平)——
            那是落後方壓上、生力軍與終場補時的事,不是體力。</li>
          <li><b>補時比真實的短</b>,不是 bug:這裡死球只等一兩秒,補時照這一半實際死掉的時間補回去。</li>
          <li><b>進球情境</b>只分運動戰 / 角球 / 快攻 / 界外球 / 定位球 / 十二碼;
            直接罰球射門與個人突破沒有可靠判準,不假裝分得出來。</li>
          <li><b>受傷</b>:${C.esc(injuryNote())}</li>
          <li><b>還沒做的</b>:戰術的節奏(引擎接得動,但量下去改的是強弱而不只是踢法,所以還沒掛上來)。
            <b>刻意不做</b>:自動換人(換人是玩家的決定)。沒做的一律不放欄位。</li>
          <li><b>跟真實管線只有一條關係</b>:沒有任何改動時,N 場的平均進球回得到站上的 λ
            (統計上相等,不是逐場相等);任何操作都不寫回資料,也不影響站上任何一頁。</li>
        </ul></div>
      ${C.foot(data.meta)}`;
    renderControls();
  } catch (e) {
    app.innerHTML = `<div class="note bad">載入失敗:${C.esc(e.message)}</div>`;
    throw e;
  }
}
