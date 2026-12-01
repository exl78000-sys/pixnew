/* 全站搜尋的面板(2026-12-01,N3)。頂列的放大鏡或 `/` 鍵打開,點到才載(core.js 用 import() 叫它)。

   **這支不 import core.js**:core 要 import 它(動態),它再 import core 的話,兩邊的版本戳互相依賴 ——
   一邊的內容雜湊含另一邊的戳,算不出來。所以 core 把要用的幾支(esc、link、loadFrom、compBadge、LEAGUES、
   這一版有沒有那個聯賽)當參數交進來。

   比對規則全在 search-core.js(npm test 驗那一支);這裡只管畫、鍵盤與載索引。
   鍵盤:上下選、Enter 進去、Esc 關;滑鼠點外面也關。關掉之後焦點回到打開它的那一顆按鈕。 */
import { search, hydrateIndex } from './search-core.js?v=4a5bae5a';

let indexP = null;          // 這一頁載過就不再載(一次 90 KB gzip)
let open = null;

export function openSearch(H) {
  if (open) { open.input.focus(); return; }
  const back = document.activeElement;
  const ov = document.createElement('div');
  ov.className = 'sx-overlay';
  ov.innerHTML = `<div class="sx-panel" role="dialog" aria-modal="true" aria-label="搜尋">
    <div class="sx-bar"><input class="sx-input" type="search" placeholder="隊名、球員,或兩個隊名找比賽" aria-label="搜尋隊名、球員或比賽"
      autocomplete="off" spellcheck="false" role="combobox" aria-expanded="true" aria-controls="sxList">
      <button class="pill" type="button" data-sx-close>關閉</button></div>
    <div class="sx-list" id="sxList" role="listbox"><div class="sx-hint small dim">載入索引中…</div></div></div>`;
  document.body.appendChild(ov);
  const input = ov.querySelector('.sx-input'), list = ov.querySelector('.sx-list');
  open = { input };
  document.documentElement.classList.add('sx-open');
  input.focus();

  let index = null, items = [], sel = -1;
  const close = () => {
    ov.remove(); open = null; document.documentElement.classList.remove('sx-open');
    document.removeEventListener('keydown', onKey, true);
    back?.focus?.();
  };
  const lgName = lg => H.esc(H.LEAGUES[lg]?.zh ?? lg);
  const img = c => (c ? `<img class="crest" src="${H.esc(c)}" alt="" width="22" height="22" loading="lazy">` : '<span class="sx-nocrest"></span>');
  const tName = (lg, code) => index.tBy.get(`${lg}|${code}`)?.en ?? code;

  const hint = `<div class="sx-hint small dim">可以打:隊名(Arsenal、兵工廠)、球員(Saka、部分字也行)、
    或兩個隊名找這一季兩隊的比賽(Arsenal Liverpool)。六個聯賽一起找,同一個隊碼在兩個聯賽都有的會各列一筆。</div>`;
  const draw = () => {
    const q = input.value;
    if (!index) return;
    if (!q.trim()) { list.innerHTML = hint; items = []; sel = -1; return; }
    const r = search(index, q);
    const ok = e => H.allowLeague(e.lg);
    const teams = r.teams.filter(ok), players = r.players.filter(ok), matches = r.matches.filter(ok);
    items = [
      ...teams.map(t => ({ href: H.link('teams', { code: t.code, league: t.lg }),
        html: `${img(t.crest)}<span class="sx-main">${H.esc(t.en)}${t.zh ? ` <span class="dim">${H.esc(t.zh)}</span>` : ''}</span><span class="sx-meta tiny dim">${lgName(t.lg)}・球隊</span>` })),
      ...players.map(p => ({ href: H.link('players', { code: p.code, league: p.lg }),
        html: `${img(index.tBy.get(`${p.lg}|${p.team}`)?.crest)}<span class="sx-main">${H.esc(p.name)}</span><span class="sx-meta tiny dim">${H.esc(p.teamEn ?? '')}${p.posZh && !/未標/.test(p.posZh) ? `・${H.esc(p.posZh)}` : ''}・${lgName(p.lg)}</span>` })),
      ...matches.map(m => ({ href: H.link('analysis', { id: m.id, league: m.lg }),
        html: `<span class="sx-main">${H.esc(tName(m.lg, m.home))} <b class="mono">${m.fh != null ? `${m.fh} : ${m.fa}` : 'vs'}</b> ${H.esc(tName(m.lg, m.away))}</span><span class="sx-meta tiny dim">${H.esc(m.date ?? '日期未定')}・${lgName(m.lg)}・${m.fh != null ? '已賽' : '未賽'}</span>` })),
    ];
    const group = (label, from, n) => (n ? `<div class="sx-group tiny dim">${label}</div>${items.slice(from, from + n)
      .map((it, i) => `<a class="sx-item" role="option" id="sx-${from + i}" href="${it.href}">${it.html}</a>`).join('')}` : '');
    list.innerHTML = items.length
      ? group('球隊', 0, teams.length) + group('球員', teams.length, players.length) + group('比賽(本季)', teams.length + players.length, matches.length)
      : `<div class="sx-hint small">找不到「${H.esc(q.trim())}」。${q.trim().split(/\s+/).length >= 2
        ? '兩個隊名找比賽時,兩隊要在同一個聯賽、而且這一季有交手。' : '隊名、球員名都可以只打開頭幾個字。'}</div>`;
    sel = items.length ? 0 : -1;
    mark();
  };
  const mark = () => {
    list.querySelectorAll('.sx-item').forEach((a, i) => a.classList.toggle('on', i === sel));
    input.setAttribute('aria-activedescendant', sel >= 0 ? `sx-${sel}` : '');
    list.querySelector('.sx-item.on')?.scrollIntoView({ block: 'nearest' });
  };
  const onKey = e => {
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    if (!items.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = (sel + 1) % items.length; mark(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = (sel - 1 + items.length) % items.length; mark(); }
    else if (e.key === 'Enter' && sel >= 0 && document.activeElement === input) { e.preventDefault(); location.href = items[sel].href; close(); }
  };
  document.addEventListener('keydown', onKey, true);
  input.addEventListener('input', draw);
  ov.addEventListener('click', e => { if (e.target === ov || e.target.closest('[data-sx-close]')) close(); });
  ov.addEventListener('click', e => { if (e.target.closest('.sx-item')) close(); });   // 單檔版的 hash 換頁不會卸掉這一層

  indexP ??= H.loadFrom('pl', ['search-index']).then(({ data }) => {
    if (!data['search-index']) throw new Error('沒有搜尋索引');
    return hydrateIndex(data['search-index']);
  });
  indexP.then(ix => { index = ix; draw(); })
    .catch(() => { indexP = null; list.innerHTML = '<div class="sx-hint small">搜尋索引載不到(網路或這一版還沒建置),關掉再開一次試試。</div>'; });
}
