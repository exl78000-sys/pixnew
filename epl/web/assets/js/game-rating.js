/* 模擬遊玩的球員評分(2026-12-05;使用者:「依照接近 FM27 為目標」)。一行 import 都沒有:npm test 在 Node 裡驗。

   **這是遊戲規則,不是本站的球員評分**(鐵則四:畫面講明)。真實那一面的評分是 FotMob 的,跟這裡無關、不互相引用。
   輸入只有這一場**已經演過**的東西:事件流 + 引擎的逐人計數(game-sim 的 pstats,純計數)+ 角色。

   規則:從 W.base 開始,每個動作加減一點(權重見 W),依角色有幾項不同(門將看撲救與失球、後衛看失球與零封),
   **量的那幾項跟同位置比**(傳球、搶斷、攔截、過人、解圍、關鍵傳球:比同位置每 90 分鐘的平均多幾次才加分)——
   這個引擎的分工跟真實不同(前鋒一場傳 123 腳、後衛只傳 22 腳,球住得太前面那條已知偏差),
   射門也是(前鋒一場射 5.9 腳、射正 2.2,真實大約一半)。照絕對量給分的話前鋒平白多 1 分以上、後衛少半分(40 場量過:8.14 對 6.45)。同位置的基準(NORM)也是這 40 場量的,
   引擎行為改了要重量(`npm run game:ratings` 印各位置平均與差距;只印不擋,這些數字會漂)。
   全隊贏 / 輸各一點點,夾在 3.0~10.0。上場不到 MIN_MINUTES 分鐘不給分(動作太少,給了就是雜訊)。

   權重是**校準出來的遊戲參數**(2026-12-05,網格搜尋;側寫是正式站那一份):目標是全體平均 6.6~7.0、各位置平均差距不超過 0.4、
   進球者高於全隊平均、全場最佳 8 分上下。調的那 40 場(種子 100 起)與驗收的 40 場(500 起)是**不同的種子**;
   驗收照跑 `npm run game:ratings`;紀錄在變更紀錄 2026-12-05。test-game 守的是不會漂的規則(加減分的方向、分鐘、門將、全場最佳)。 */

export const MIN_MINUTES = 10;
/* 同位置每 90 分鐘的平均(2026-12-05,8 組配對 40 場、種子 100 起、踢滿 60 分以上的人;側寫是正式站那一份):量的項目跟它比。
   射正(onT)不含進球 —— 進球另外算。 */
export const NORM = {
  GK: { passOk: 25.79, passFail: 0.24, tkl: 0, won: 0.27, drb: 0.17, clr: 0, kp: 0.11, onT: 0, offT: 0.02 },
  DEF: { passOk: 20.4, passFail: 0.92, tkl: 0.32, won: 1.96, drb: 0.12, clr: 3.35, kp: 0.11, onT: 0.01, offT: 0.02 },
  MID: { passOk: 73.07, passFail: 14.8, tkl: 2.37, won: 6.47, drb: 1.19, clr: 1.99, kp: 1.47, onT: 0.31, offT: 0.93 },
  FWD: { passOk: 104.77, passFail: 16.71, tkl: 2.15, won: 8.5, drb: 1.31, clr: 0.31, kp: 1.78, onT: 1.46, offT: 3.62 },
};
export const W = {
  base: 6.74,
  goal: 0.5, penGoal: 0.3, assist: 0.6,
  onTarget: 0.1, offTarget: -0.03, keyPass: 0.12,
  passOk: 0.008, passFail: -0.02,
  tackle: 0.12, won: 0.06, dribble: 0.08, clear: 0.04, block: 0.15,
  save: 0.1,
  conceded: { GK: -0.2, DEF: -0.05, MID: 0, FWD: 0 },
  cleanSheet: { GK: 0.5, DEF: 0.3, MID: 0, FWD: 0 }, cleanSheetMin: 60,
  win: 0.2, loss: -0.2,
  foul: -0.02, yellow: -0.4, red: -1.2,
};

const grR1 = x => Math.round(x * 10) / 10;

/* events:這一場演過的事件(照時間);pstats:{ '主客|碼': { pass, passOk, tkl, won, drb, kp, clr, dist } };
   roles:{ '主客|碼': 'GK' | 'DEF' | 'MID' | 'FWD' };w:權重(預設 W,校準時換)。
   回傳 { players: { 鍵: { side, code, role, mins, rating(或 null), 各項 } }, motm: 鍵或 null }。 */
export function matchRatings({ events, pstats = {}, roles = {}, w = W }) {
  const end = events.find(e => e.type === 'full');
  const nowMin = end ? end.min + (end.extra ?? 0) : Math.max(0, ...events.map(e => (e.min ?? 0) + (e.extra ?? 0)));
  const P = {};
  const get = (side, code) => (P[`${side}|${code}`] ??= { side, code, from: null, to: null, goals: 0, pens: 0, assists: 0,
    shots: 0, onT: 0, saves: 0, blocks: 0, conceded: 0, fouls: 0, yellow: 0, red: 0 });
  const subbedOn = new Set(events.filter(e => e.type === 'sub').map(e => `${e.side}|${e.on}`));
  for (const k of Object.keys({ ...pstats, ...roles })) {
    const [side, code] = k.split('|');
    const p = get(side, code);
    if (!subbedOn.has(k)) p.from = 0;
  }
  const minOf = e => (e.min ?? 0) + (e.extra ?? 0);
  const onPitch = (side, m) => Object.values(P).filter(p => p.side === side && p.from != null && p.from <= m && (p.to == null || p.to > m));
  const opp = sd => (sd === 'home' ? 'away' : 'home');
  const score = { home: 0, away: 0 };
  for (const e of events) {
    const m = minOf(e);
    if (e.type === 'sub') { get(e.side, e.off).to = m; get(e.side, e.on).from = m; }
    else if (e.type === 'card') { const p = get(e.side, e.player); if (e.card === 'yellow') p.yellow++; else { p.red++; p.to = m; } }
    else if (e.type === 'foul') get(e.side, e.player).fouls++;
    else if (e.type === 'shot') get(e.side, e.player).shots++;
    else if (e.type === 'save') {
      if (e.by) get(e.side, e.by).onT++;
      // 撲救記給那一刻在場上、角色是門將的人(代守門也算 —— 角色表記的是他最後的角色)
      const gk = onPitch(opp(e.side), m).find(p => roles[`${p.side}|${p.code}`] === 'GK');
      if (gk) gk.saves++;
    } else if (e.type === 'block' && !e.gk && e.by) get(opp(e.side), e.by).blocks++;
    else if (e.type === 'goal') {
      score[e.side]++;
      if (e.by) { const p = get(e.side, e.by); p.goals++; p.onT++; if (e.sit === 'Penalty') p.pens++; }
      if (e.assist) get(e.side, e.assist).assists++;
      for (const p of onPitch(opp(e.side), m)) p.conceded++;
    }
  }
  const out = {};
  for (const [k, p] of Object.entries(P)) {
    if (p.from == null) continue;   // 替補席上沒上場的
    const role = roles[k] ?? 'MID';
    const s = pstats[k] ?? {};
    const mins = Math.max(0, (p.to ?? nowMin) - p.from);
    const res = score[p.side] > score[opp(p.side)] ? w.win : score[p.side] < score[opp(p.side)] ? w.loss : 0;
    const norm = (w.norm ?? NORM)[role] ?? NORM.MID;
    const rel = (k, v) => (v ?? 0) - (norm[k] ?? 0) * mins / 90;   // 比同位置的平均多幾次(按上場時間折算)
    const csOk = p.conceded === 0 && mins >= w.cleanSheetMin && end;   // 零封要踢完、而且踢夠久才算
    let r = w.base
      + (p.goals - p.pens) * w.goal + p.pens * w.penGoal + p.assists * w.assist
      + rel('onT', p.onT - p.goals) * w.onTarget + rel('offT', p.shots - p.onT) * w.offTarget
      + rel('kp', s.kp) * w.keyPass + rel('passOk', s.passOk) * w.passOk + rel('passFail', Math.max(0, (s.pass ?? 0) - (s.passOk ?? 0))) * w.passFail
      + rel('tkl', s.tkl) * w.tackle + rel('won', s.won) * w.won + rel('drb', s.drb) * w.dribble + rel('clr', s.clr) * w.clear + p.blocks * w.block
      + p.saves * (role === 'GK' ? w.save : 0)
      + p.conceded * (w.conceded[role] ?? 0) + (csOk ? (w.cleanSheet[role] ?? 0) : 0)
      + res + p.fouls * w.foul + p.yellow * w.yellow + p.red * w.red;
    r = Math.min(10, Math.max(3, r));
    out[k] = { side: p.side, code: p.code, role, mins, rating: mins >= MIN_MINUTES ? grR1(r) : null,
      goals: p.goals, assists: p.assists, shots: p.shots, onT: p.onT, saves: p.saves, blocks: p.blocks, conceded: p.conceded,
      fouls: p.fouls, yellow: p.yellow, red: p.red,
      pass: s.pass ?? 0, passOk: s.passOk ?? 0, tkl: s.tkl ?? 0, won: s.won ?? 0, drb: s.drb ?? 0, kp: s.kp ?? 0, clr: s.clr ?? 0,
      dist: s.dist ?? 0 };
  }
  /* 全場最佳:評分最高;同分的話進球多、再來跑得多的那一位 —— 規則寫死,不靠物件順序 */
  const rated = Object.entries(out).filter(([, v]) => v.rating != null);
  rated.sort(([, a], [, b]) => b.rating - a.rating || b.goals - a.goals || b.dist - a.dist);
  return { players: out, motm: end && rated.length ? rated[0][0] : null };
}
