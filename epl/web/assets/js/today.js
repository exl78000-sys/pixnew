/* 總覽首屏「今天看什麼」(2026-11-28,N2;使用者選的)。一行 import 都沒有,npm test 在 Node 裡驗。

   兩件事:
   1. **哪幾場算「今天」**:讀者瀏覽器所在時區的今天開球的,加上正在踢的(跨午夜的那場也算)。
      今天一場都沒有,就換成**下一個有比賽的日子**,標題講清楚是哪一天 —— 首屏空著比沒有首屏更糟。
   2. **每場最多一個標籤,每個標籤都是一條寫死的規則**(鐵則一:不貼「本週焦點」這種沒有規則的字)。
      規則的白話說明跟著標籤一起輸出,畫面照印。名次與積分是站上積分榜那一份(overview.json 的 standings),
      勝率是站上的賽前勝率。

   早季的名次是雜訊:第 2 輪的「前四」什麼都不代表。所以用到名次的兩條都要**兩隊都踢滿 MIN_PLAYED 場**。 */

export const MIN_PLAYED = 5;
export const UPSET_GAP = 8;        // 名次差幾名以上才算「強弱懸殊」
export const UPSET_PROB = 0.30;    // 弱的那一邊,模型給的勝率至少這麼多才算「冷門機會」
export const CLOSE_POS = 2, CLOSE_PTS = 3;

export const TAG_RULES = {
  top: { label: '強強對話', rule: `兩隊都在積分榜前四(兩隊都至少踢了 ${MIN_PLAYED} 場)` },
  close: { label: '排名直接對話', rule: `兩隊名次差 ${CLOSE_POS} 名以內、積分差 ${CLOSE_PTS} 分以內(兩隊都至少踢了 ${MIN_PLAYED} 場)` },
  upset: { label: '冷門機會', rule: `名次低 ${UPSET_GAP} 名以上的那一隊,模型仍給它 ${Math.round(UPSET_PROB * 100)}% 以上的勝率` },
};

/* home / away:隊碼;prob:{ h, d, a }(可以沒有);standings:Map 隊碼 → { pos, pts, p }(可以沒有)。
   回傳 'top' | 'close' | 'upset' | null。順序就是優先序:強強對話 > 排名直接對話 > 冷門機會。 */
export function matchTag({ home, away, prob = null, standings = null }) {
  const H = standings?.get(home), A = standings?.get(away);
  if (H && A) {
    const settled = H.p >= MIN_PLAYED && A.p >= MIN_PLAYED;
    if (settled && H.pos <= 4 && A.pos <= 4) return 'top';
    if (settled && Math.abs(H.pos - A.pos) <= CLOSE_POS && Math.abs(H.pts - A.pts) <= CLOSE_PTS) return 'close';
    if (prob && Math.abs(H.pos - A.pos) >= UPSET_GAP) {
      const weakWin = H.pos > A.pos ? prob.h : prob.a;
      if (weakWin >= UPSET_PROB) return 'upset';
    }
  }
  return null;
}

/* 讀者時區的日期鍵(YYYY-MM-DD)。測試用 TZ 環境變數換時區驗。 */
export function dayKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/* rows:每一筆至少有 kick(ISO)、live(null 或 { finished });pending 的(只有日期、沒有時間)不算 ——
   不知道幾點,就不知道是讀者的哪一天。回傳 { day, isToday, rows }。 */
export function pickToday(rows, now = Date.now()) {
  const today = dayKey(now);
  const timed = rows.filter(r => !r.pending && Number.isFinite(Date.parse(r.kick)));
  const playing = r => r.live && !r.live.finished;
  const todays = timed.filter(r => dayKey(Date.parse(r.kick)) === today || playing(r));
  if (todays.length) return { day: today, isToday: true, rows: sortRows(todays) };
  const next = timed.filter(r => Date.parse(r.kick) > now).sort((a, b) => Date.parse(a.kick) - Date.parse(b.kick))[0];
  if (!next) return { day: null, isToday: false, rows: [] };
  const day = dayKey(Date.parse(next.kick));
  return { day, isToday: false, rows: sortRows(timed.filter(r => dayKey(Date.parse(r.kick)) === day)) };
}

/* 正在踢的排最前面,其餘照開球時間 */
const sortRows = rows => [...rows].sort((a, b) =>
  (b.live && !b.live.finished ? 1 : 0) - (a.live && !a.live.finished ? 1 : 0) || Date.parse(a.kick) - Date.parse(b.kick));
