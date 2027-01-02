/* FotMob 的閘門(2026-12-05)。
 *
 * 為什麼:FotMob 從 2026-12-02 起每個 API 端點都回 HTTP 401(要授權)。那不是暫時性的錯,
 * 是對方決定要授權才能用 —— 本站**不偽裝成瀏覽器、不偽造簽名去繞過它**(那是繞過存取控制,
 * 也違反「不要大量爬網站」)。原本每次部署照樣打 38~60 個請求、每一個都 401,
 * 抓取器照設計保留上一份,畫面照常 —— 讀者看不出資料停了,而我們一直在敲一扇關著的門。
 *
 * 做法:所有打 FotMob API 的抓取器改走 `fotmobFetch`。
 * - 每一次 API 回應的狀態記進 `data/raw/status-fotmob.json`(部署會回寫):成功記 lastOkAt,
 *   401 / 403 記 blocked 與 firstBlockedAt(連續被拒的第一次,成功一次就清掉)。
 * - 被拒之後 **BLOCK_TTL 內**(同一次部署的後續步驟、比賽日迴圈的下幾輪)不再發請求,
 *   直接回一個 401 的 Response —— 抓取器既有的「HTTP 失敗 → 保留上一份」那條路照走,不用各自改。
 *   過了 TTL 再試一次:對方恢復的那一刻,第一個請求成功就整個打開。
 * - 只有 401 / 403 算「被拒」;逾時、5xx 是暫時性的,不關門(關了會把一次網路抖動放大成一小時沒資料)。
 * - 圖片(images.fotmob.com 的隊徽、頭貼)不走這裡:那是靜態檔,沒有被拒。
 *
 * 畫面上講這件事的那一段(各聯賽 build 的資料界線)讀的是 `fotmobOutage()` 與 `fotmobOutageLine()`。 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
/* 檔名**不能**以 fotmob- 開頭:模擬遊玩的側寫與 check-sim 掃 data/raw 底下 `fotmob-*` 當成逐場快取的目錄(第一版叫 fotmob-status.json,build 炸在 scandir) */
export const FOTMOB_STATUS_FILE = join(ROOT, 'data', 'raw', 'status-fotmob.json');
export const BLOCK_TTL_MS = 60 * 60 * 1000;
const isApi = url => /^https:\/\/(www\.)?fotmob\.com\/api\//.test(String(url));
const DENIED = new Set([401, 403]);

/* 總開關(2027-01-02;使用者:「停掉 FotMob 自動重試」)。有值 = 所有自動流程對 FotMob 的 API **一個請求都不發**,連過了 TTL 的那一次也不試。
   為什麼:再問一次的答案是 403 `TURNSTILE_SILENT`(Cloudflare 真人驗證),robots.txt 對程式寫 `Disallow: /api/*` —— 對方明確不開放,重試沒有意義。
   要恢復:把這一行改成 null(閘門就回到「被拒一小時後再試一次」);只想手動問一次:`FOTMOB_RETRY=1 npm run probe:openligadb`。 */
export const FOTMOB_PAUSED = { since: '2027-01-02' };

export function readFotmobStatus(file = FOTMOB_STATUS_FILE) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

/* 純函式:這一次的回應狀態 → 新的狀態檔內容。測試直接驗這一支。 */
export function nextFotmobStatus(prev, httpStatus, nowIso) {
  const s = { ...(prev ?? {}) };
  s.checkedAt = nowIso;
  s.lastStatus = httpStatus;
  if (httpStatus >= 200 && httpStatus < 300) {
    s.lastOkAt = nowIso; s.blocked = false; s.firstBlockedAt = null;
  } else if (DENIED.has(httpStatus)) {
    s.blocked = true; s.firstBlockedAt ??= nowIso; s.lastBlockedAt = nowIso;
  }
  return s;
}

/* 現在要不要直接跳過:被拒過、而且離上一次被拒不到 TTL */
export function gateClosed(status, nowMs = Date.now(), ttl = BLOCK_TTL_MS) {
  return !!(status?.blocked && Number.isFinite(Date.parse(status.lastBlockedAt)) && nowMs - Date.parse(status.lastBlockedAt) < ttl);
}

/* 測試會把 globalThis.fetch 換成假的(test.mjs 拿假回應驗國家隊、球隊頁抓取器)。那種時候閘門**完全不介入**:
   不讀狀態檔(runner 上真的狀態是「被拒中」,閘門一關,假回應根本輪不到,測試就紅、部署被擋),
   也不寫(假的 200 會蓋掉真的狀態,而部署會把它回寫進倉庫)。第一版沒有這一條,本機跑完 npm test 就多了一份「200 成功」的狀態檔。 */
const NATIVE_FETCH = globalThis.fetch;
let announced = false;
export async function fotmobFetch(url, init = {}, { file = FOTMOB_STATUS_FILE, log = console.log, force = false, paused = FOTMOB_PAUSED } = {}) {
  if (!isApi(url) || (globalThis.fetch !== NATIVE_FETCH && !force)) return fetch(url, init);
  const prev = readFotmobStatus(file);
  if (paused) {
    if (!announced) { announced = true; log(`  ⏸ FotMob 已停止自動請求(${paused.since} 起,對方不開放程式讀取);保留上一份快取`); }
    return new Response('', { status: prev?.lastStatus ?? 403, statusText: 'fotmob paused' });
  }
  if (gateClosed(prev)) {
    if (!announced) {
      announced = true;
      log(`  ⏸ FotMob 自 ${String(prev.firstBlockedAt ?? prev.lastBlockedAt).slice(0, 16)}Z 起拒絕請求(HTTP ${prev.lastStatus},要授權);`
        + `本次不再發請求,保留上一份快取(${Math.round(BLOCK_TTL_MS / 60000)} 分鐘後再試一次)`);
    }
    return new Response('', { status: prev.lastStatus ?? 401, statusText: 'fotmob gate closed' });
  }
  const res = await fetch(url, init);
  if (res.status !== 429 && res.status < 500) {
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `${JSON.stringify(nextFotmobStatus(prev, res.status, new Date().toISOString()), null, 1)}\n`);
    } catch { /* 寫不進去不影響這一次的請求 */ }
  }
  return res;
}

/* 給 build 用:FotMob 現在是不是「被拒中」,以及資料停在哪一天。
   沒有狀態檔、或最後一次是成功的 → null(不在畫面上講任何事)。 */
export function fotmobOutage(file = FOTMOB_STATUS_FILE) {
  const s = readFotmobStatus(file);
  if (!s?.blocked) return null;
  return { since: s.firstBlockedAt ?? s.lastBlockedAt, lastOkAt: s.lastOkAt ?? null, status: s.lastStatus ?? 401, checkedAt: s.checkedAt };
}

/* 畫面用的一句話(純文字;meta 的契約是純文字,兩個渲染路徑都 esc)。
   what:這個聯賽受影響的是哪些東西;dataAt:這個聯賽的 FotMob 快取最後一次成功是什麼時候(呼叫端從快取的 fetchedAt 算,
   不從狀態檔推 —— 狀態檔是閘門上線那天才開始記的,它的 firstBlockedAt 不是 FotMob 開始拒絕的那一天)。 */
export const NO_SUBSTITUTE = '這一區沒有合法免費的替代來源,暫停更新。';
export function fotmobOutageLine(o, what, dataAt = null, remedy = '賽果與開球時間改由 openfootball、football-data.co.uk 與 football-data.org 補。', paused = FOTMOB_PAUSED) {
  if (!o) return null;
  const d = iso => String(iso ?? '').slice(0, 10);
  const at = dataAt ?? o.lastOkAt;
  return `FotMob 拒絕本站的請求(HTTP ${o.status}:對方改成要授權才能用,本站不繞過;最後確認 ${d(o.checkedAt)}${paused ? ',之後不再自動重試' : ''})。`
    + `${what}停在${at ? ` ${d(at)}` : '最後一次成功抓取'},不是還沒更新,是來源停了。`
    + remedy;
}

/* 這個聯賽的 FotMob 快取最後一次成功是什麼時候:scores.json 的 fetchedAt(每次部署都抓的那一份)。 */
export function fotmobDataAt(dir, root = ROOT) {
  try { return JSON.parse(readFileSync(join(root, 'data', 'raw', dir, 'scores.json'), 'utf8')).fetchedAt ?? null; } catch { return null; }
}
/* 一個聯賽 meta.sourceAlerts 要放的東西:FotMob 被拒中才有一句,否則空陣列(前端整塊不畫) */
export function fotmobAlerts(dir, what, dataAt = dir ? fotmobDataAt(dir) : null, remedy = undefined) {
  const line = fotmobOutageLine(fotmobOutage(), what, dataAt, remedy);
  return line ? [line] : [];
}
