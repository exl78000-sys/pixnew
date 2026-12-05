/* 模擬遊玩的比賽分析圖(2026-12-05;使用者:「依照接近 FM27 為目標」):xG 走勢、射門圖、平均站位。
   一行 import 都沒有:吃事件與累加好的站位、吐 SVG 字串,npm test 在 Node 裡驗。

   全部只用**這一場已經演過**的東西(事件流、畫面每一格取樣的站位),不讀引擎還沒演到的。
   座標:射門事件帶 sx(離對方門線幾公尺)與 sy(橫向,0 = 一側邊線);站位已經翻成「往右進攻」。 */

export const GA_PW = 105, GA_PH = 68;

const gaEsc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const gaR1 = x => Math.round(x * 10) / 10;

/* 太暗的隊色在深色底上看不見:亮度太低就換第二色,兩個都暗就用備援色 */
export function visibleColor(kit, fallback) {
  const lum = hex => {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex ?? ''));
    if (!m) return 0;
    const n = parseInt(m[1], 16);
    return (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
  };
  for (const c of kit ?? []) if (lum(c) >= 0.25) return c;
  return fallback;
}

/* 每一腳射門標上「有沒有進」:進球事件緊跟在同一個射手的射門之後(引擎先發 shot,進了才發 goal)。
   用「同一隊、同一個人、goal 之前最近的那一腳」配,不用時間差當門檻 —— 球飛的時間長短不一。 */
export function shotsWithResult(events) {
  const shots = [];
  for (const e of events) {
    if (e.type === 'shot') shots.push({ side: e.side, player: e.player, name: e.name, xg: e.xg ?? 0, sx: e.sx, sy: e.sy,
      sit: e.sit, min: e.min, extra: e.extra ?? 0, t: e.t, goal: false });
    else if (e.type === 'goal' && e.by) {
      for (let i = shots.length - 1; i >= 0; i--) {
        const s = shots[i];
        if (s.side === e.side && s.player === e.by && !s.goal) { s.goal = true; break; }
      }
    }
  }
  return shots;
}

/* xG 走勢:兩隊累計 xG 的階梯線,進球標圓點。 */
export function xgTimelineSvg(events, { colors, names }) {
  const shots = shotsWithResult(events);
  const full = events.find(e => e.type === 'full');
  const last = events.reduce((m, e) => Math.max(m, (e.min ?? 0) + (e.extra ?? 0)), 0);
  const end = Math.max(90, full ? full.min + (full.extra ?? 0) : last);
  const tot = { home: 0, away: 0 };
  const pts = { home: [[0, 0]], away: [[0, 0]] }, goals = [];
  for (const s of shots) {
    const m = s.min + s.extra;
    pts[s.side].push([m, tot[s.side]]);
    tot[s.side] += s.xg;
    pts[s.side].push([m, tot[s.side]]);
    if (s.goal) goals.push({ side: s.side, m, y: tot[s.side], name: s.name });
  }
  for (const sd of ['home', 'away']) pts[sd].push([end, tot[sd]]);
  const top = Math.max(1, Math.ceil(Math.max(tot.home, tot.away) * 2) / 2);
  const W = 320, H = 150, L = 28, B = 18, T = 8, R = 8;
  const X = m => L + (m / end) * (W - L - R), Y = v => T + (1 - v / top) * (H - T - B);
  const path = sd => pts[sd].map(([m, v], i) => `${i ? 'L' : 'M'}${gaR1(X(m))},${gaR1(Y(v))}`).join('');
  const grid = [0, top / 2, top].map(v => `<line x1="${L}" x2="${W - R}" y1="${gaR1(Y(v))}" y2="${gaR1(Y(v))}" class="ga-grid"/><text x="${L - 4}" y="${gaR1(Y(v)) + 3}" class="ga-ax" text-anchor="end">${v}</text>`).join('');
  const ticks = [0, 45, 90].map(m => `<text x="${gaR1(X(m))}" y="${H - 4}" class="ga-ax" text-anchor="middle">${m}'</text>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" class="ga-svg" role="img" aria-label="xG 走勢:${gaEsc(names.home)} ${tot.home.toFixed(2)}、${gaEsc(names.away)} ${tot.away.toFixed(2)}">
    ${grid}${ticks}<line x1="${gaR1(X(45))}" x2="${gaR1(X(45))}" y1="${T}" y2="${H - B}" class="ga-grid"/>
    ${['home', 'away'].map(sd => `<path d="${path(sd)}" fill="none" stroke="${colors[sd]}" stroke-width="2"/>`).join('')}
    ${goals.map(g => `<circle cx="${gaR1(X(g.m))}" cy="${gaR1(Y(g.y))}" r="4.5" fill="${colors[g.side]}" stroke="var(--bg)" stroke-width="2"><title>${gaEsc(g.name ?? '')} ${Math.round(g.m)}' 進球</title></circle>`).join('')}
  </svg>`;
}

/* 射門圖:半個球場,球門在上。圓的大小 = xG,實心 = 進球。 */
export function shotMapSvg(events, side, { color, name }) {
  const shots = shotsWithResult(events).filter(s => s.side === side && s.sx != null && s.sy != null);
  const W = GA_PH, D = 40;                                  // 寬 68、只畫離門線 40 公尺內(更遠的貼在下緣)
  const box = `<rect x="${(W - 40.32) / 2}" y="0" width="40.32" height="16.5" class="ga-line"/><rect x="${(W - 18.32) / 2}" y="0" width="18.32" height="5.5" class="ga-line"/>
    <line x1="${(W - 7.32) / 2}" x2="${(W + 7.32) / 2}" y1="0.3" y2="0.3" class="ga-goal"/><circle cx="${W / 2}" cy="11" r="0.4" class="ga-dot"/>`;
  const dots = shots.map(s => {
    const cy = Math.min(D - 1, s.sx), rad = gaR1(0.9 + 4 * Math.sqrt(s.xg));
    return `<circle cx="${gaR1(s.sy)}" cy="${gaR1(cy)}" r="${rad}" fill="${s.goal ? color : 'none'}" stroke="${color}" stroke-width="0.5" opacity="${s.goal ? 1 : 0.8}"><title>${gaEsc(s.name ?? '')} ${s.min}${s.extra ? `+${s.extra}` : ''}'・xG ${s.xg.toFixed(2)}${s.goal ? '・進球' : ''}</title></circle>`;
  }).join('');
  const goals = shots.filter(s => s.goal).length, xg = shots.reduce((t, s) => t + s.xg, 0);
  return { n: shots.length, goals, xg, svg: `<svg viewBox="-1 -2 ${W + 2} ${D + 3}" class="ga-svg ga-shots" role="img" aria-label="${gaEsc(name)} 射門 ${shots.length} 腳、進 ${goals} 球、xG ${xg.toFixed(2)}">
    <rect x="0" y="0" width="${W}" height="${D}" class="ga-pitch"/>${box}${dots}</svg>` };
}

/* 平均站位的累加器:畫面每推一段就取樣一次(權重 = 這一段的秒數),座標翻成「往右進攻」。
   方向:上半場看門將在哪一邊(開賽那一刻定),下半場換邊。 */
export function createShapeAcc() {
  const acc = {};
  let dir1 = null;    // 上半場主隊往右攻(+1)還是往左(-1)
  return {
    sample(st, w = 1) {
      if (!st?.players?.length || !(w > 0)) return;
      if (dir1 == null) {
        const gk = st.players.find(p => p.side === 'home' && p.role === 'GK');
        if (!gk) return;
        dir1 = gk.x < GA_PW / 2 ? 1 : -1;
      }
      const homeAtt = st.half === 2 ? -dir1 : dir1;
      for (const p of st.players) {
        const att = p.side === 'home' ? homeAtt : -homeAtt;
        const k = `${p.side}|${p.code}`;
        const a = (acc[k] ??= { side: p.side, code: p.code, role: p.role, sx: 0, sy: 0, w: 0 });
        a.sx += (att > 0 ? p.x : GA_PW - p.x) * w;
        a.sy += (att > 0 ? p.y : GA_PH - p.y) * w;
        a.w += w; a.role = p.role;
      }
    },
    positions: () => Object.values(acc).filter(a => a.w > 0).map(a => ({ side: a.side, code: a.code, role: a.role, x: a.sx / a.w, y: a.sy / a.w, sec: a.w })),
  };
}

/* 平均站位圖:一隊一張,往右進攻。上場不到 10 分鐘的不畫(位置是雜訊)。 */
export function shapeSvg(positions, side, { color, shirtOf, nameOf }) {
  const ps = positions.filter(p => p.side === side && p.sec >= 600);
  const marks = `<line x1="${GA_PW / 2}" x2="${GA_PW / 2}" y1="0" y2="${GA_PH}" class="ga-line"/><circle cx="${GA_PW / 2}" cy="${GA_PH / 2}" r="9.15" class="ga-line"/>
    <rect x="0" y="${(GA_PH - 40.32) / 2}" width="16.5" height="40.32" class="ga-line"/><rect x="${GA_PW - 16.5}" y="${(GA_PH - 40.32) / 2}" width="16.5" height="40.32" class="ga-line"/>`;
  const dots = ps.map(p => `<g><circle cx="${gaR1(p.x)}" cy="${gaR1(p.y)}" r="2.6" fill="${color}" stroke="var(--bg)" stroke-width="0.4"/>
    <text x="${gaR1(p.x)}" y="${gaR1(p.y) + 1.1}" class="ga-num" text-anchor="middle">${gaEsc(shirtOf(p.code) ?? '')}</text><title>${gaEsc(nameOf(p.code))}・平均站位</title></g>`).join('');
  return `<svg viewBox="-1 -1 ${GA_PW + 2} ${GA_PH + 2}" class="ga-svg" role="img" aria-label="平均站位,往右進攻">
    <rect x="0" y="0" width="${GA_PW}" height="${GA_PH}" class="ga-pitch"/>${marks}${dots}</svg>`;
}
