import { storage } from '#imports';
import { apiAuthFailed, apiBaseUrl, apiKey, fetchApiUsage, fetchFeed, isApiRateLimited, isFeedBlocked, parseGermanDateOnly, todayIso } from './helper';
import { accountKeyOf } from './account-utils';
import { pricesDue } from './price-data-utils';

const MAX_YEARS = 5;
const PARALLEL = 4;
// The budget is read again before each batch, since live prices share it.
const BATCH = 20;
const MAX_FAILED_DAYS = 3;
const PENDING_KEY = 'local:HISTORY_BACKFILL_PENDING';
const DAY_MS = 86_400_000;

const isoDay = (value:any) => {
  if (!value) return null;
  const text = String(value);
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : parseGermanDateOnly(text);
};

const addDays = (day:string, days:number) => new Date(Date.parse(`${day}T12:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

// Noon UTC lands on the same calendar day in Berlin, where the backend cuts its days.
const unixNoon = (day:string) => Math.floor(Date.parse(`${day}T12:00:00Z`) / 1000);

const isWeekday = (day:string) => { const dow = new Date(`${day}T12:00:00Z`).getUTCDay(); return dow !== 0 && dow !== 6; };

function lastWeekdayBefore(today:string) {
  let day = addDays(today, -1);
  while (!isWeekday(day)) day = addDays(day, -1);
  return day;
}

function hasMissingWeekday(after:string, before:string, existing:Set<string>) {
  for (let day = addDays(after, 1); day < before; day = addDays(day, 1)) {
    if (isWeekday(day) && !existing.has(day)) return true;
  }
  return false;
}

// Privacy: the exact first day is often the purchase date, so the feed only ever learns its year.
const requestStart = (day:string) => `${day.slice(0, 4)}-01-01`;

// Oldest known buy: purchase_date alone is the newest tranche.
function positionStart(row:any) {
  const dates = [...(row?.purchase_dates || []), row?.purchase_date].map(isoDay).filter(Boolean).sort();
  return dates[0] || null;
}

// Same split as getPriceData: shares by ISIN, everything else by WKN; coins have no exchange history.
function historyId(row:any) {
  if (String(row?.stock_name ?? '').trim().toLowerCase() === 'cash' || row?.type === 'crypto') return null;
  if (row?.type === 'stock') return row?.isin ? { param: 'isin', id: String(row.isin).toUpperCase() } : null;
  const wkn = String(row?.wkn || '').toUpperCase();
  if (wkn.length === 6) return { param: 'wkn', id: wkn };
  // Some brokers store the ISIN in the wkn field.
  return wkn.length === 12 ? { param: 'isin', id: wkn } : null;
}

const closeKey = (ref:any) => `${ref.param}:${ref.id}`;

// Last close on or before day; rows are ascending.
function closeOn(rows:any, day:string) {
  let found = null;
  for (const row of rows || []) {
    if (row.date > day) break;
    found = row.close;
  }
  return found;
}

// Estimated days for every trading day with a close and no snapshot; real snapshots are never touched.
// spans: the days each instrument was answered for; a day another held one still lacks is left out, as stored days are never corrected.
export function mergeBackfill(dailyTotals:any, mainList:any, closesByKey:any, today:string, spans:any = null) {
  const existing = new Set((dailyTotals || []).map((entry:any) => entry.date));
  const firstSnapshot = (dailyTotals || []).map((entry:any) => entry.date).sort()[0] || null;

  const candidates = new Set<string>();
  for (const rows of Object.values(closesByKey || {}) as any[]) {
    for (const row of rows || []) {
      if (row?.date && row.date < today && !existing.has(row.date)) candidates.add(row.date);
    }
  }

  const added:any = [];
  for (const day of [...candidates].sort()) {
    const accounts:any = {};
    let total = 0;
    let incomplete = false;
    for (const row of mainList || []) {
      // Undated rows and cash only fill gaps after the user's first snapshot: before it their holding is unknown.
      const start = positionStart(row) || firstSnapshot;
      if (!start || day < start) continue;

      const ref = historyId(row);
      const span = ref && spans ? spans[closeKey(ref)] : null;
      if (ref && spans && !(span && day >= span.from && day <= span.to)) {
        incomplete = true;
        break;
      }
      const close = ref ? closeOn(closesByKey[closeKey(ref)], day) : null;
      const qty = parseFloat(row.stocks_owned);
      const value = close !== null && !isNaN(qty) ? close * qty : parseFloat(row.total_value);
      if (isNaN(value)) continue;

      const key = accountKeyOf(row);
      accounts[key] = (accounts[key] || 0) + value;
      total += value;
    }
    if (!incomplete && total > 0) added.push({ date: day, total, accounts, estimated: true });
  }

  if (!added.length) return dailyTotals || [];
  return [...(dailyTotals || []), ...added].sort((a:any, b:any) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

// Which instruments to fetch and for which days: only spans with a missing weekday not fetched before.
function backfillRequests(dailyTotals:any, mainList:any, today:string, covered:any = {}) {
  const existing = new Set((dailyTotals || []).map((entry:any) => entry.date));
  const firstSnapshot = (dailyTotals || []).map((entry:any) => entry.date).sort()[0] || null;
  const floor = addDays(today, -366 * MAX_YEARS);
  // Same end for every product: the last missing day would reveal when another position was bought.
  const end = lastWeekdayBefore(today);

  const requests:any = {};
  for (const row of mainList || []) {
    const ref = historyId(row);
    const start = positionStart(row) || firstSnapshot;
    if (!ref || !start) continue;
    const done = covered[closeKey(ref)];

    let first = null;
    let last = null;
    for (let day = start < floor ? floor : start; day <= end; day = addDays(day, 1)) {
      if (!isWeekday(day) || existing.has(day)) continue;
      // A holiday stays missing after a fetch; asking again would charge a position every day.
      if (done && day >= done.from && day <= done.to) continue;
      first = first || day;
      last = day;
    }
    if (!first) continue;

    const key = closeKey(ref);
    const known = requests[key];
    requests[key] = {
      ...ref,
      from: known && known.from < first ? known.from : first,
      // Last day needed: an unfinished run compares with this, or answered products would be charged again every day.
      to: known && known.to > last ? known.to : last,
      end,
    };
  }
  return Object.values(requests);
}

// 'more' when the API budget ran out and the rest should follow later.
export async function backfillDailyTotals():Promise<string> {
  const locks:any = (globalThis as any).navigator?.locks;
  // Two dashboard tabs opening together each fetched every instrument, charging each position twice.
  if (!locks) return backfillRun();
  return locks.request('qx-daily-total-backfill', { ifAvailable: true }, (lock:any) => (lock ? backfillRun() : 'done'));
}

// Requests the backfill may spend now: half of each API window stays free for live prices.
async function historyBudget() {
  const usage:any = await fetchApiUsage(apiKey.value);
  // No answer means no budget, as in the other optional passes.
  if (!usage?.window) return 0;
  const left = (part:any) => (Number(part?.limit) > 0 ? part.limit - (Number(part.used) || 0) : Infinity);
  const reserve = (Number(usage.window.limit) || 0) / 2;
  return Math.max(0, Math.floor(Math.min(left(usage.window), left(usage.today)) - reserve));
}

async function backfillRun() {
  const today = todayIso();
  if (isFeedBlocked()) return 'done';
  if (isApiRateLimited()) return 'more';
  if ((await storage.getItem('local:HISTORY_BACKFILL_AT')) === today) return 'done';

  const mainList:any = await storage.getItem('local:MAIN_LIST') || [];
  const before:any = await storage.getItem('local:DAILY_TOTAL') || [];
  const covered:any = await storage.getItem('local:HISTORY_BACKFILL_COVERED') || {};
  const requests:any = backfillRequests(before, mainList, today, covered);

  // Answers of an unfinished run, already charged: { closes: { key: { from, to, rows } }, fails: { key: { days, last } } }.
  const pending:any = await storage.getItem(PENDING_KEY) || {};
  const closes:any = {};
  const fails:any = {};
  const queue:any = [];
  // Its days fall back to today's value, or one dead product would block the whole history.
  const giveUpIfDead = (key:string, from:string, to:string) => {
    if (!(fails[key]?.days >= MAX_FAILED_DAYS)) return false;
    closes[key] = { from: closes[key]?.from ?? from, to, rows: closes[key]?.rows || [] };
    return true;
  };
  for (const ref of requests) {
    const key = closeKey(ref);
    const had = pending.closes?.[key];
    if (had && had.from <= ref.from) closes[key] = had;
    if (pending.fails?.[key]) fails[key] = pending.fails[key];
    if (closes[key]?.to >= ref.to) continue;
    if (!giveUpIfDead(key, ref.from, ref.to)) queue.push({ ...ref, from: closes[key] ? addDays(closes[key].to, 1) : ref.from });
  }

  let answered = 0;
  let outOfBudget = false;
  const fetchHistory = async (ref:any) => {
    const key = closeKey(ref);
    const url = `${apiBaseUrl}historic?${ref.param}=${encodeURIComponent(ref.id)}&mintime=${unixNoon(requestStart(ref.from))}&maxtime=${unixNoon(ref.end)}`;
    try {
      const res = await fetchFeed(url, undefined, { emptyOnNotFound: true });
      if (res?.status === 1 && Array.isArray(res.data)) {
        const had = closes[key];
        const rows = res.data.filter((row:any) => row?.date >= ref.from).map((row:any) => ({ date: row?.date, close: row?.close }));
        closes[key] = { from: had?.from ?? ref.from, to: ref.end, rows: [...(had?.rows || []), ...rows] };
        delete fails[key];
        answered++;
      } else if (!isApiRateLimited() && !apiAuthFailed.value && fails[key]?.last !== today) {
        fails[key] = { days: (fails[key]?.days || 0) + 1, last: today };
        giveUpIfDead(key, ref.from, ref.to);
      }
    } catch (err) {
      /* one unreachable instrument must not stop the others */
      console.error('backfillDailyTotals error:', err);
    }
  };

  const queued = queue.length;
  while (queue.length && !apiAuthFailed.value) {
    const budget = isApiRateLimited() ? 0 : await historyBudget();
    if (!budget) {
      outOfBudget = true;
      break;
    }
    const batch = queue.splice(0, Math.min(BATCH, budget));
    const worker = async () => {
      while (batch.length && !isApiRateLimited() && !apiAuthFailed.value) await fetchHistory(batch.shift());
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, batch.length) }, worker));
    // Saved per batch: closing the tab must not lose answers already charged.
    await storage.setItem(PENDING_KEY, { closes, fails });
  }
  if (isApiRateLimited()) outOfBudget = true;

  // Re-read: today's snapshot may have been written while the requests ran.
  const latest:any = await storage.getItem('local:DAILY_TOTAL') || [];
  const rowsByKey = Object.fromEntries(Object.entries(closes).map(([key, value]:any) => [key, value.rows]));
  const merged = mergeBackfill(latest, mainList, rowsByKey, today, closes);
  if (merged.length !== latest.length) await storage.setItem('local:DAILY_TOTAL', merged);

  if (requests.every((ref:any) => closes[closeKey(ref)]?.to >= ref.to)) {
    // Only a finished run marks spans as covered: until then their closes are still needed for the days left out.
    const saved = new Set<string>(merged.map((entry:any) => entry.date));
    for (const ref of requests) {
      const key = closeKey(ref);
      // After a sell and rebuy the days between were never fetched; joining both spans would leave them empty for good.
      const done = covered[key] && !hasMissingWeekday(covered[key].to, ref.from, saved) ? covered[key] : null;
      const to = closes[key].to;
      covered[key] = { from: done && done.from < ref.from ? done.from : ref.from, to: done && done.to > to ? done.to : to };
    }
    if (requests.length) await storage.setItem('local:HISTORY_BACKFILL_COVERED', covered);
    await storage.removeItem(PENDING_KEY);
  } else if (Object.keys(closes).length || Object.keys(fails).length) {
    await storage.setItem(PENDING_KEY, { closes, fails });
  }

  if (outOfBudget) return 'more';
  // A dead key or a run where nothing answered: try again on the next open (failed calls are refunded).
  if (!apiAuthFailed.value && (!queued || answered)) await storage.setItem('local:HISTORY_BACKFILL_AT', today);
  return 'done';
}

const PRICES_WAIT_MS = 10_000;
const BUDGET_WAIT_MS = 5 * 60_000;

// Live prices go first: started together, the history calls could use up the limit and stop them. Returns a stop function.
export function backfillAfterPrices() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const run = async () => {
    let wait = 0;
    try {
      if (isApiRateLimited() || await pricesDue()) wait = PRICES_WAIT_MS;
      else if (await backfillDailyTotals() === 'more') wait = BUDGET_WAIT_MS;
    } catch (err) {
      /* the chart keeps its real snapshots */
      console.error('backfillAfterPrices error:', err);
    }
    if (wait && !stopped) timer = setTimeout(run, wait);
  };
  void run();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
