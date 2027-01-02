/* OpenLigaDB(api.openligadb.de)—— 德甲的進球者與進球時間(2027-01-02;使用者:「用 OpenLigaDB 補德甲進球者和進球時間」)。

   為什麼:FotMob 2026-12-02 起要授權,之後踢完的德甲場次沒有賽後報告,也就沒有人知道球是誰進的。
   OpenLigaDB 是開放的社群資料庫(ODbL 授權,要標明出處),不用金鑰,整季一個請求。
   **它是人手動填的** —— 所以每一場都要過得了核對才發布(verifyGoals),沒過的照實說沒有,不挑著用。

   這一支都是純函式,抓取在 fetch-openligadb.mjs。 */
import { clubKey } from './names.mjs';

export const OPENLIGADB_URL = (league, season) => `https://api.openligadb.de/getmatchdata/${league}/${season}`;

/* 上游一場 → 本站 raw 的一場:只留用得到的欄位(不留 icon 網址、地點那些),欄位缺就是 null,不補。
   比分取 resultTypeID 2(終場);1 是半場。用 id 認,不用名稱認 —— 名稱是德文而且寫法不只一種。 */
export function slimMatch(m) {
  const res = (m.matchResults ?? []).find(r => r.resultTypeID === 2);
  return {
    id: m.matchID, utc: m.matchDateTimeUTC ?? null, round: m.group?.groupOrderID ?? null,
    home: m.team1?.teamName ?? null, away: m.team2?.teamName ?? null,
    finished: m.matchIsFinished === true,
    score: res ? [res.pointsTeam1, res.pointsTeam2] : null,
    updated: m.lastUpdateDateTime ?? null,
    goals: (m.goals ?? []).map(g => ({
      id: g.goalID, h: g.scoreTeam1, a: g.scoreTeam2, min: g.matchMinute ?? null,
      name: g.goalGetterName?.trim() || null, pen: g.isPenalty === true, og: g.isOwnGoal === true,
      ...(g.comment ? { note: g.comment } : {}),
    })),
  };
}

export function slimSeason(body) {
  if (!Array.isArray(body)) return null;
  return body.map(slimMatch).filter(m => m.home && m.away);
}

/* 隊名 → 本站隊碼。名冊的每一種寫法都比,比不到回 null(不猜)。 */
export function openLigaCodeOf(clubs) {
  const map = new Map(clubs.flatMap(t => [t.en, t.of, t.zh, t.fd, t.understat, ...(t.alias ?? [])]
    .filter(Boolean).map(n => [clubKey(n), t.code])));
  return n => map.get(clubKey(n)) ?? null;
}

const day = s => Date.parse(`${String(s).slice(0, 10)}T12:00:00Z`);

/* 一場的核對。回 null = 通過,否則回一句話(進產物與 log)。三道都要過:
   ① 比賽日對得上(差兩天以內;改期的那幾場兩邊更新不同步);② 終場比分等於本站賽果(openfootball / football-data,跟它獨立);
   ③ 進球逐顆遞增、最後一顆等於終場比分、每一顆都有射手與分鐘。上季有 4 場過不了 ③,所以這道門不是裝飾。 */
export function verifyGoals(m, f) {
  if (!m.finished) return 'OpenLigaDB 還沒標完賽';
  if (!m.utc || Math.abs(day(m.utc) - day(f.date)) > 2 * 864e5) return '日期對不上';
  if (!m.score || m.score[0] !== f.fh || m.score[1] !== f.fa) return `比分對不上(本站 ${f.fh}-${f.fa}、OpenLigaDB ${m.score?.join('-') ?? '無'})`;
  let h = 0, a = 0;
  for (const g of m.goals) {
    if ((g.h - h) + (g.a - a) !== 1 || g.h < h || g.a < a) return '進球的比分沒有逐顆遞增';
    if (g.min == null || !g.name) return '有進球缺射手或分鐘';
    h = g.h; a = g.a;
  }
  return h === f.fh && a === f.fa ? null : `只記了 ${h + a} 球、終場 ${f.fh + f.fa} 球`;
}

/* 上游的分鐘連續數:92 = 90+2。上半場補時是 46、47,跟下半場開頭分不開 —— 照原數字印,畫面講這件事。 */
export const goalLabel = min => (min > 90 ? `90+${min - 90}'` : `${min}'`);

/* 產物的形狀 = 前端 goalTimeline 吃的那一種(team 是得分方、scorerTeam 是踢進去的人那一隊)。
   resolve(隊碼, 上游的名字) → { code, name } | null:上游多半寫「M. Olise」,名冊裡唯一對得上才換成全名,對不上照原樣印。 */
export function toTimelineGoals(m, f, resolve = () => null) {
  let h = 0;
  return m.goals.map(g => {
    const team = g.h > h ? f.home : f.away;
    h = g.h;
    const scorerTeam = g.og ? (team === f.home ? f.away : f.home) : team;
    const p = resolve(scorerTeam, g.name);
    return { min: g.min, label: goalLabel(g.min), team, scorerTeam, scorer: p?.name ?? g.name, scorerCode: p?.code ?? null,
      kind: g.og ? 'own' : g.pen ? 'penalty' : 'goal', hs: g.h, as: g.a };
  });
}

/* 另一個獨立核對:跟 FotMob 已經有的那些場比射手與分鐘。只回報(進產物、畫面講比例),不拿它擋 ——
   兩家對「這球算誰的」本來就會有出入(折射、補射)。烏龍球 FotMob 不給名字,不進射手的分母。 */
const surname = s => norm(s).split(' ').at(-1);
const norm = s => clubKey(s);
export function compareWithFotmob(m, events) {
  const fm = (events ?? []).filter(e => e.type === 'Goal');
  if (fm.length !== m.goals.length) return null;
  const r = { goals: 0, minuteNear: 0, named: 0, sameScorer: 0 };
  m.goals.forEach((g, i) => {
    r.goals++;
    if (Math.abs(g.min - (fm[i].minute + (fm[i].extra ?? 0))) <= 1) r.minuteNear++;
    if (!fm[i].player || g.og) return;
    r.named++;
    const A = new Set(norm(fm[i].player).split(' '));
    if (A.has(surname(g.name)) || norm(g.name).split(' ').includes(surname(fm[i].player))) r.sameScorer++;
  });
  return r;
}

/* 整季:raw + 本站賽程 → 產物。只收**沒有賽後報告**的場次(有報告的那一場,進球在報告裡,同一件事不印兩次)。 */
export function buildMatchGoals({ raw, fixtures, codeOf, hasReport, fotmobEvents = () => null, resolve }) {
  if (!raw?.matches?.length) return null;
  const by = new Map();
  const unknown = new Set();
  for (const m of raw.matches) {
    const h = codeOf(m.home), a = codeOf(m.away);
    if (!h) unknown.add(m.home);
    if (!a) unknown.add(m.away);
    if (h && a) by.set(`${h}|${a}`, m);
  }
  const matches = {}, refused = [];
  const check = { matches: 0, goals: 0, minuteNear: 0, named: 0, sameScorer: 0 };
  for (const f of fixtures) {
    if (!f.played || f.season !== raw.season) continue;
    const m = by.get(`${f.home}|${f.away}`);
    if (!m) continue;
    const why = verifyGoals(m, f);
    if (!why) {
      const c = compareWithFotmob(m, fotmobEvents(f));
      if (c) { check.matches++; for (const k of Object.keys(c)) check[k] += c[k]; }
    }
    if (hasReport(f)) continue;
    if (why) refused.push({ id: f.id, home: f.home, away: f.away, why });
    else matches[f.id] = toTimelineGoals(m, f, resolve);
  }
  return { source: 'OpenLigaDB', sourceUrl: 'https://www.openligadb.de/', license: 'ODbL', season: raw.season, fetchedAt: raw.fetchedAt,
    count: Object.keys(matches).length, check, refused, unknownTeams: [...unknown], matches };
}
