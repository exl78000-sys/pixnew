/* 全站搜尋的比對規則(2026-12-01,N3;使用者選的)。一行 import 都沒有:npm test 在 Node 裡驗,
   畫面那一支(search-view.js)與建索引那一支(build-search.mjs)都用它。

   **正規化跟 scripts/lib/names.mjs 的 normName 必須一模一樣** —— 那一支是全站配對姓名用的,
   這裡另寫一份是因為瀏覽器載不到 scripts/。兩份會不會悄悄分岔,由 npm test 拿全站每一個球員與球隊的名字逐一比對守著
   (「修好一份、忘了另一份複本」那條坑)。Đ / Ø / Ł 這種分解不掉的字母要先換掉,不然整個字母被刪掉。

   比對:查詢拆成詞,**每一個詞都要是某個名字裡某個字的開頭**(「arsen」對到 Arsenal、「gab」對到 Gabriel),
   中文名(名冊的 zh)用「包含」比 —— 中文沒有空格,不能用字的開頭。
   比賽:查詢切成前後兩段、各自認得出**一支不同的隊**,才列那兩隊之間的比賽;一個隊名不列比賽(一季幾十場,那是球隊頁的事)。 */

const LETTER = {
  Đ: 'Dj', đ: 'dj', Ð: 'D', ð: 'd', Ø: 'O', ø: 'o', Ł: 'L', ł: 'l',
  Æ: 'AE', æ: 'ae', Œ: 'OE', œ: 'oe', ß: 'ss', ı: 'i', İ: 'I', Þ: 'Th', þ: 'th',
};
export const normSearch = s => String(s ?? '')
  .replace(/[ĐđÐðØøŁłÆæŒœßıİÞþ]/g, ch => LETTER[ch] ?? ch)
  .normalize('NFD')
  .replace(/[̀-ͯ]/g, '')
  .toLowerCase()
  .replace(/[^a-z0-9 ]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

const HAN = /[㐀-鿿]/;

/* 一個條目(球隊或球員)的可比對內容:英文名的每個字 + 中文名 */
export function entryKey(names, zh = []) {
  const words = new Set();
  for (const n of names) for (const w of normSearch(n).split(' ')) if (w) words.add(w);
  return { words: [...words], zh: zh.filter(Boolean).map(z => String(z)) };
}

/* 查詢拆成詞:中文一段一個詞(去掉空白),拉丁字母走正規化 */
export function queryTerms(q) {
  const out = [];
  for (const part of String(q ?? '').trim().split(/\s+/)) {
    if (!part) continue;
    if (HAN.test(part)) out.push({ zh: part });
    else for (const w of normSearch(part).split(' ')) if (w) out.push({ w });
  }
  return out;
}

const termHits = (t, key) => (t.zh ? key.zh.some(z => z.includes(t.zh)) : key.words.some(w => w.startsWith(t.w)));
/* 分數:完整的字比開頭高、名字的第一個字比後面的高 —— 只用來排序,不印出來 */
const termScore = (t, key) => (t.zh ? (key.zh.some(z => z === t.zh) ? 3 : 2)
  : key.words[0]?.startsWith(t.w) ? (key.words[0] === t.w ? 4 : 3) : key.words.some(w => w === t.w) ? 2 : 1);

export function matchEntry(terms, key) {
  if (!terms.length || !terms.every(t => termHits(t, key))) return 0;
  return terms.reduce((s, t) => s + termScore(t, key), 0);
}

/* index:{ teams:[{ lg, code, key, … }], players:[{ key, … }], matches:[{ lg, home, away, … }] }(key 已經算好)
   回傳 { teams, players, matches },各自照分數排好、截到 limit。 */
export function search(index, q, { limit = 8 } = {}) {
  const terms = queryTerms(q);
  if (!terms.length) return { teams: [], players: [], matches: [] };
  const rank = list => list.map(e => [e, matchEntry(terms, e.key)]).filter(([, s]) => s > 0)
    .sort((a, b) => b[1] - a[1]).map(([e]) => e);
  const teams = rank(index.teams);
  const players = rank(index.players);

  /* 比賽:查詢切成前後兩段,**每一段整段**認得出隊(同一聯賽裡),兩段是不同的隊,才列兩隊之間的比賽。
     整段查詢本身就對到某一隊時不找比賽 —— 「man utd」是一支隊,不是 Man City 對 Man Utd(拆成單詞各自認就會變成那樣)。
     切成前後兩段而不是逐詞:「man city liverpool」要切成 [man city] [liverpool]。 */
  let matches = [];
  if (terms.length >= 2 && !teams.length) {
    const teamsOf = ts => new Set(index.teams.filter(e => ts.every(t => termHits(t, e.key))).map(e => `${e.lg}|${e.code}`));
    for (let k = 1; k < terms.length && !matches.length; k++) {
      const A = teamsOf(terms.slice(0, k)), B = teamsOf(terms.slice(k));
      if (!A.size || !B.size) continue;
      matches = index.matches.filter(m => {
        const h = `${m.lg}|${m.home}`, a = `${m.lg}|${m.away}`;
        return h !== a && ((A.has(h) && B.has(a)) || (A.has(a) && B.has(h)));
      });
    }
    matches.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  }
  return { teams: teams.slice(0, limit), players: players.slice(0, limit), matches: matches.slice(0, limit) };
}

/* 索引檔(build-search.mjs 寫的緊湊陣列)→ 帶 key 的條目。畫面載入一次、算一次。 */
export function hydrateIndex(raw) {
  const teams = (raw.teams ?? []).map(([lg, code, en, zh, crest, of]) => ({ lg, code, en, zh, crest, key: entryKey([en, of, code], [zh]) }));
  const tBy = new Map(teams.map(t => [`${t.lg}|${t.code}`, t]));
  const players = (raw.players ?? []).map(([lg, code, name, fullName, team, posZh]) =>
    ({ lg, code, name, team, posZh, teamEn: tBy.get(`${lg}|${team}`)?.en ?? team, key: entryKey([name, fullName]) }));
  const matches = (raw.matches ?? []).map(([lg, id, home, away, date, fh, fa]) => ({ lg, id, home, away, date, fh, fa }));
  return { teams, players, matches, tBy };
}
