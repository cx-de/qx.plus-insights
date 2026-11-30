import { storage } from '#imports';
import { apiAuthFailed, apiBaseUrl, fetchFeed, isApiRateLimited, isFeedBlocked, parseGermanDateOnly, todayIso } from './helper';
import { accountKeyOf } from './account-utils';

const MAX_YEARS = 5;
const PARALLEL = 4;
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
export function mergeBackfill(dailyTotals:any, mainList:any, closesByKey:any, today:string) {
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
    for (const row of mainList || []) {
      // Undated rows and cash only fill gaps after the user's first snapshot: before it their holding is unknown.
      const start = positionStart(row) || firstSnapshot;
      if (!start || day < start) continue;

      const ref = historyId(row);
      const close = ref ? closeOn(closesByKey[closeKey(ref)], day) : null;
      const qty = parseFloat(row.stocks_owned);
      const value = close !== null && !isNaN(qty) ? close * qty : parseFloat(row.total_value);
      if (isNaN(value)) continue;

      const key = accountKeyOf(row);
      accounts[key] = (accounts[key] || 0) + value;
      total += value;
    }
    if (total > 0) added.push({ date: day, total, accounts, estimated: true });
  }

  if (!added.length) return dailyTotals || [];
  return [...(dailyTotals || []), ...added].sort((a:any, b:any) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

// Which instruments to fetch and for which days: only spans with a missing weekday not fetched before.
function backfillRequests(dailyTotals:any, mainList:any, today:string, covered:any = {}) {
  const existing = new Set((dailyTotals || []).map((entry:any) => entry.date));
  const firstSnapshot = (dailyTotals || []).map((entry:any) => entry.date).sort()[0] || null;
  const floor = addDays(today, -366 * MAX_YEARS);
  const yesterday = addDays(today, -1);

  const requests:any = {};
  for (const row of mainList || []) {
    const ref = historyId(row);
    const start = positionStart(row) || firstSnapshot;
    if (!ref || !start) continue;
    const done = covered[closeKey(ref)];

    let first = null;
    let last = null;
    for (let day = start < floor ? floor : start; day <= yesterday; day = addDays(day, 1)) {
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
      to: known && known.to > last ? known.to : last,
    };
  }
  return Object.values(requests);
}

export async function backfillDailyTotals() {
  const locks:any = (globalThis as any).navigator?.locks;
  // Two dashboard tabs opening together each fetched every instrument, charging each position twice.
  if (!locks) return backfillRun();
  return locks.request('qx-daily-total-backfill', { ifAvailable: true }, (lock:any) => (lock ? backfillRun() : undefined));
}

async function backfillRun() {
  const today = todayIso();
  if (isFeedBlocked() || isApiRateLimited()) return;
  if ((await storage.getItem('local:HISTORY_BACKFILL_AT')) === today) return;

  const mainList:any = await storage.getItem('local:MAIN_LIST') || [];
  const before:any = await storage.getItem('local:DAILY_TOTAL') || [];
  const covered:any = await storage.getItem('local:HISTORY_BACKFILL_COVERED') || {};
  const requests:any = backfillRequests(before, mainList, today, covered);
  console.log('backfillDailyTotals', requests.length);

  const closesByKey:any = {};
  let answered = 0;
  const queue = [...requests];
  const worker = async () => {
    while (queue.length && !isApiRateLimited() && !apiAuthFailed.value) {
      const ref = queue.shift();
      const url = `${apiBaseUrl}historic?${ref.param}=${encodeURIComponent(ref.id)}&mintime=${unixNoon(ref.from)}&maxtime=${unixNoon(ref.to)}`;
      try {
        const res = await fetchFeed(url);
        if (res?.status === 1 && Array.isArray(res.data)) {
          const key = closeKey(ref);
          closesByKey[key] = res.data;
          const done = covered[key];
          covered[key] = { from: done && done.from < ref.from ? done.from : ref.from, to: done && done.to > ref.to ? done.to : ref.to };
          answered++;
        }
      } catch (err) {
        /* one unreachable instrument must not stop the others */
        console.error('backfillDailyTotals error:', err);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, requests.length) }, worker));

  // Re-read: today's snapshot may have been written while the requests ran.
  const latest:any = await storage.getItem('local:DAILY_TOTAL') || [];
  const merged = mergeBackfill(latest, mainList, closesByKey, today);
  if (merged.length !== latest.length) await storage.setItem('local:DAILY_TOTAL', merged);
  console.log('backfillDailyTotals added', merged.length - latest.length);

  if (answered) await storage.setItem('local:HISTORY_BACKFILL_COVERED', covered);
  // A limit, a dead key or a run where nothing answered: try again on the next open (failed calls are refunded).
  const failedRun = requests.length > 0 && answered === 0;
  if (!isApiRateLimited() && !apiAuthFailed.value && !failedRun) await storage.setItem('local:HISTORY_BACKFILL_AT', today);
}
