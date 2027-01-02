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
