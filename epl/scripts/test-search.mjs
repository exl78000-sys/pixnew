/* 全站搜尋(2026-12-01,N3)的守門。 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { normSearch, search, hydrateIndex, entryKey, queryTerms } from '../web/assets/js/search-core.js';
import { normName } from './lib/names.mjs';

let fail = 0;
const check = (c, label, detail = '') => { console.log(`  ${c ? '✓' : '✗'} ${label}${detail ? ` —— ${detail}` : ''}`); if (!c) fail++; };
console.log('\n▶ 全站搜尋');

/* 一、正規化跟全站配對姓名那一份一模一樣(兩份複本,改了一邊另一邊不能悄悄過期) */
const samples = ['Đorđe Petrović', 'Martin Ødegaard', 'Łukasz Fabiański', 'Müller', 'Hakan Çalhanoğlu', 'Ç ß Æ œ Þ ı İ', 'Nott\'m Forest', 'São Paulo'];
const ROOT = new URL('../web/data/', import.meta.url).pathname;
const raw = existsSync(join(ROOT, 'search-index.json')) ? JSON.parse(readFileSync(join(ROOT, 'search-index.json'), 'utf8')) : null;
const names = [...samples, ...(raw ? [...raw.players.flatMap(p => [p[2], p[3]]), ...raw.teams.flatMap(t => [t[2], t[5]])].filter(Boolean) : [])];
const diff = names.filter(n => normSearch(n) !== normName(n));
check(!diff.length, '搜尋的正規化 = names.mjs 的 normName(全站每個球員與球隊名逐一比)', diff.slice(0, 3).join('、') || `${names.length} 個名字`);

/* 二、比對規則(捏的索引) */
const ix = hydrateIndex({
  teams: [['pl', 'ARS', 'Arsenal', '兵工廠', null, 'Arsenal FC'], ['pl', 'LIV', 'Liverpool', '利物浦', null, null],
    ['pl', 'MCI', 'Man City', '曼城', null, 'Manchester City'], ['pl', 'MUN', 'Man Utd', '曼聯', null, 'Manchester United'],
    ['pl', 'BUR', 'Burnley', '伯恩利', null, null], ['en2', 'BUR', 'Burnley', '伯恩利', null, null]],
  players: [['pl', '1', 'Saka', 'Bukayo Saka', 'ARS', '中場'], ['de1', '2', 'Đorđe Petrović', null, 'X', null], ['de1', '3', 'Thomas Müller', null, 'X', null]],
  matches: [['pl', 'm1', 'ARS', 'LIV', '2026-11-01', 1, 0], ['pl', 'm2', 'LIV', 'ARS', '2027-02-06'], ['pl', 'm3', 'MCI', 'MUN', '2026-12-01'], ['pl', 'm4', 'MCI', 'LIV', '2026-10-01']],
});
const S = q => search(ix, q);
check(S('arsen').teams[0]?.code === 'ARS' && S('ARSENAL').teams.length === 1, '部分字、不分大小寫');
check(S('兵工').teams[0]?.code === 'ARS' && S('利物浦').teams[0]?.code === 'LIV', '中文名用「包含」比(中文沒有空格)');
check(S('muller').players[0]?.code === '3' && S('Müller').players[0]?.code === '3', '重音符號不影響(Müller = muller)');
check(S('djordje').players[0]?.code === '2' && S('petrovic').players[0]?.code === '2', 'Đ 這種分解不掉的字母照 names.mjs 換字(Đorđe → djordje),不會整個被刪掉');
check(S('bukayo').players[0]?.code === '1', '全名也找得到(Saka 的全名 Bukayo Saka)');
const bur = S('burnley').teams;
check(bur.length === 2 && new Set(bur.map(t => t.lg)).size === 2, '同一個隊碼在兩個聯賽都有的,各列一筆(不合併,連結各自帶聯賽)', bur.map(t => t.lg).join(','));
check(S('Arsenal Liverpool').matches.map(m => m.id).join() === 'm1,m2' && S('利物浦 兵工廠').matches.length === 2, '兩個隊名 → 兩隊之間本季的比賽(主客都算、照日期排;中文也行)');
check(S('man utd').teams[0]?.code === 'MUN' && S('man utd').matches.length === 0, '「man utd」是一支隊,不會被拆成 Man City 對 Man Utd');
check(S('man city liverpool').matches.map(m => m.id).join() === 'm4', '多字的隊名也能找比賽(切成前後兩段各自認隊)');
check(S('arsenal').matches.length === 0, '一個隊名不列比賽(那是球隊頁的事)');
check(S('   ').teams.length === 0 && S('zzzz').players.length === 0, '空白與找不到都回空的');
check(queryTerms('兵工廠 saka').length === 2 && entryKey(['Arsenal FC'], ['兵工廠']).words.includes('fc'), '查詢拆詞與條目的字');

/* 三、產物:索引涵蓋每個聯賽的每一隊與本季每一場 */
if (!raw) console.log('  · 還沒有 web/data/search-index.json(沒跑 npm run build),略過產物那一段');
else {
  const dirs = [['pl', ROOT], ...readdirSync(join(ROOT, 'leagues')).sort().map(k => [k, join(ROOT, 'leagues', k)])].filter(([, d]) => existsSync(join(d, 'teams.json')));
  for (const [lg, d] of dirs) {
    const teams = JSON.parse(readFileSync(join(d, 'teams.json'), 'utf8'));
    const meta = JSON.parse(readFileSync(join(d, 'meta.json'), 'utf8'));
    const fx = JSON.parse(readFileSync(join(d, 'fixtures.json'), 'utf8')).filter(f => f.season === meta.currentSeason);
    const it = raw.teams.filter(t => t[0] === lg), im = raw.matches.filter(m => m[0] === lg), ip = raw.players.filter(p => p[0] === lg);
    check(it.length === teams.length && im.length === fx.length && ip.length > 0, `${lg}:索引有每一隊、本季每一場、有球員`, `${it.length} 隊・${im.length} 場・${ip.length} 人`);
  }
}

/* 四、接線 */
const strip = f => readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const view = strip('../web/assets/js/search-view.js');
check(!/from '\.\/core\.js/.test(view), '面板不 import core.js(core 動態 import 它,互相 import 的話版本戳算不出來)');
check(/from '\.\/search-core\.js(\?v=[0-9a-f]{8})?'/.test(view) && /\bsearch\(index, q\)/.test(view), '面板走 search-core 的規則(測試驗的就是那一支)');
check(/H\.allowLeague\(e\.lg\)/.test(view), '單檔版只列打包了的聯賽(不連到不存在的頁)');
const core = strip('../web/assets/js/core.js');
check(/import\('\.\/search-view\.js(\?v=[0-9a-f]{8})?'\)/.test(core) && /data-open-search/.test(core) && /e\.key !== '\/'/.test(core), '頂列有放大鏡、`/` 打開、面板點到才載');
check(/INPUT\|TEXTAREA\|SELECT/.test(core), '在輸入框裡按 / 就是打 /,不搶走');

/* stamp-assets 的順序(2026-12-01 改成拓撲排序):照「自己 import 幾個」排的那一版,core.js 定版時 search-view 還沒戳,
   core 裡的動態 import 永遠不帶戳。守性質:建置之後,前端每一個相對 import(靜態與動態)都帶戳。 */
const JS = new URL('../web/assets/js/', import.meta.url).pathname;
const bare = readdirSync(JS).filter(f => f.endsWith('.js')).flatMap(f => {
  const src = readFileSync(join(JS, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  return [...src.matchAll(/(?:from |import\()'\.\/([\w-]+\.js)'/g)].map(m => `${f} → ${m[1]}`);
});
check(!bare.length, '前端每一個相對 import(含動態 import)都帶版本戳(stamp-assets 照相依順序定版)', bare.slice(0, 3).join('、') || '0 個沒帶');

console.log(fail ? `\n✗ 全站搜尋:${fail} 條沒過` : '\n✓ 全站搜尋:全部通過');
process.exit(fail ? 1 : 0);
