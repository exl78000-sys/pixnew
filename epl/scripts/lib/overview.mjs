/* 總覽頁的摘要產物 overview.json(2026-09-26,A4)。

   為什麼:總覽要畫六個聯賽的卡片與「即將到來」那張表,以前每個聯賽各載 teams + fixtures + news + live
   四份完整產物 —— 正式站量到解壓後 5.4 MB、6 秒還是一行「載入資料中…」,而這一頁用到的欄位不到 5%:
   賽程只要 id / 輪次 / 日期 / 開球 / 主客 / 已賽 / 比分(預測、盤口、隊色、難度全用不到),名冊只要隊碼 / 隊名 / 隊徽,
   動態只要前 4 則,即時快照只要比分與分鐘(advanced / sides 每場 64 KB 一個都不要)。
   build 在寫完那幾份之後,從**寫出去的那一份**(不是別的變數)抽這一份,所以跟各自的產物永遠一致。

   欄位清單就是 page-overview.js 讀的那些;要在總覽多畫一個欄位,先來這裡加,不要回頭去載整份。 */

const slimLive = live => (live ? {
  available: !!live.available, demo: !!live.demo, fetchedAt: live.fetchedAt ?? null,
  /* 分鐘的推算(core.js 的 liveMinute)吃 period / clock / minute / kickoff;比分吃 hs / as;
     started / finished 決定畫倒數還是比分。 */
  matches: (live.matches ?? []).map(m => ({
    home: m.home, away: m.away, started: !!m.started, finished: !!m.finished,
    hs: m.hs ?? null, as: m.as ?? null, minute: m.minute ?? null, clock: m.clock ?? null,
    period: m.period ?? null, kickoff: m.kickoff ?? null,
  })),
} : null);

const round3 = x => Math.round(Number(x) * 1000) / 1000;

export function overviewFrom({ meta, teams, fixtures, news, live, table = null }) {
  if (!meta || !Array.isArray(teams) || !Array.isArray(fixtures)) {
    throw new Error('overviewFrom:meta / teams / fixtures 要先寫出去才抽得出總覽摘要');
  }
  return {
    meta,
    /* colors 與 elo 是單場頁(2026-09-27 起也讀這一份當名冊)要的:隊色給徽章與雷達、Elo 給賽前對比。都很小。 */
    teams: teams.map(t => ({ code: t.code, en: t.en, zh: t.zh ?? null, of: t.of ?? null, crest: t.crest ?? null,
      colors: t.colors ?? null, elo: t.elo ?? null,
      /* 單場頁的「上季名次 / 場均勝點」。2026-09-27 名冊從 teams.json 換成這一份時漏了它,那兩列從那天起兩隊都印「—」。 */
      lastSeason: t.lastSeason ? { pos: t.lastSeason.pos, ppg: t.lastSeason.ppg } : null })),
    /* 已完賽的比分(2026-11-07,使用者:「即將到來比賽分左右邊 右邊顯示已完賽比分」)。
       只在有值時寫,沒踢的場次一個鍵都不多;暫定比分(FotMob 補的、社群賽果檔還沒到)要帶旗標,
       右邊那一欄才講得出「暫定」—— 不帶的話它看起來跟核對過的比分一模一樣。
       西甲的 `provisional` 是**還沒進積分榜**的終場比分(未賽列上掛著),一樣帶過來。 */
    fixtures: fixtures.map(f => ({
      id: f.id, round: f.round, date: f.date, kickoff: f.kickoff ?? null,
      home: f.home, away: f.away, played: !!f.played,
      ...(f.played && f.fh != null && f.fa != null ? { fh: f.fh, fa: f.fa } : {}),
      ...(f.played && f.scoreProvisional ? { scoreProvisional: true, ...(f.scoreSource ? { scoreSource: f.scoreSource } : {}) } : {}),
      ...(!f.played && f.provisional?.fh != null && f.provisional?.fa != null
        ? { provisional: { fh: f.provisional.fh, fa: f.provisional.fa, source: f.provisional.source ?? null } } : {}),
      /* 未賽的賽前勝率(2026-11-28,N2「今天看什麼」):首屏卡片的勝率條與「冷門機會」標籤用。
         只給未賽、只給三個數字,四捨五入到千分位 —— 畫面印的是整數百分比,多給位數只是多下載。 */
      ...(!f.played && f.prediction?.home != null
        ? { prob: { h: round3(f.prediction.home), d: round3(f.prediction.draw), a: round3(f.prediction.away) } } : {}),
    })),
    /* 積分榜的名次與積分(N2):站上積分榜就是 table.json 的 current,**陣列順序就是名次**(各聯賽自己的同分規則,
       英冠的扣分說明在 meta.tableCaveat)。不在這裡自己排一次 —— 排兩次,兩個地方的「第四名」就可能不是同一隊。 */
    standings: Array.isArray(table?.current)
      ? table.current.map((r, i) => ({ code: r.code, pos: i + 1, pts: r.pts, p: r.p })) : null,
    // 總覽每個聯賽只列前 4 則(page-overview 的 slice(0, 4)),多給只是多下載
    news: (Array.isArray(news) ? news : []).slice(0, 4).map(n => ({
      title: n.title, date: n.date ?? null, link: n.link ?? null, cat: n.cat ?? null,
    })),
    live: slimLive(live),
  };
}
