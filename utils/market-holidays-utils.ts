import { storage } from '#imports';
// Not from helper.ts: helper reads the holiday set and would import itself back.
import { API_BASE_URL } from './constants';

const HOLIDAYS_KEY = 'local:MARKET_HOLIDAYS';
const FAIL_BACKOFF_MS = 15 * 60 * 1000;
// Holidays are planned months ahead; a few checks a day still catch an unplanned closure the same day.
const RECHECK_MS = 6 * 60 * 60 * 1000;
// Longer than any closure, so a holiday inside the current one is never forgotten.
const KEEP_PAST_MS = 14 * 24 * 60 * 60 * 1000;
const berlinDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' });

let holidays = new Set<string>();
let watching = false;
let refreshing: Promise<void> | null = null;

const applyHolidays = (stored:any) => {
  holidays = new Set(Array.isArray(stored?.dates) ? stored.dates : []);
};

// Takes a Berlin YYYY-MM-DD day, or a Date that is read as Berlin time.
export function isMarketHoliday(day:string|Date) {
  return holidays.has(typeof day === 'string' ? day : berlinDay.format(day));
}

// Sync reads need the set in memory; the watch picks up a list another context refreshed.
export async function loadMarketHolidays() {
  applyHolidays(await storage.getItem(HOLIDAYS_KEY));
  if (watching) return;
  watching = true;
  storage.watch(HOLIDAYS_KEY, applyHolidays);
}

// Keyless like the update check: a holiday must stop polling even while the key is rejected.
async function fetchMarketHolidays() {
  if (globalThis.navigator?.onLine === false) return null;
  try {
    const response = await fetch(new URL('../extension/market-holidays', API_BASE_URL).toString(), {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });
    const result:any = await response.json().catch(() => /* non-JSON error page, treated as no answer */ null);
    if (!response.ok || result?.success !== true || !Array.isArray(result.data?.holidays)) return null;
    return result.data.holidays.map((row:any) => row?.date).filter((date:any) => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date));
  } catch {
    /* offline or timed out: the cached list stands in */
    return null;
  }
}

async function refreshOnce(now:Date) {
  const stored:any = await storage.getItem(HOLIDAYS_KEY);
  // A new Berlin day always asks, so a list fetched at 23:00 is not trusted through the next day.
  const checkedAt = Number(stored?.checked_at) || 0;
  const fresh = berlinDay.format(new Date(checkedAt)) === berlinDay.format(now) && now.getTime() - checkedAt < RECHECK_MS;
  if (fresh) return applyHolidays(stored);
  // Every price pass asks; without a backoff a down server is hit each interval.
  if (stored?.failed_at && now.getTime() - stored.failed_at < FAIL_BACKOFF_MS) return applyHolidays(stored);

  const dates = await fetchMarketHolidays();
  if (dates) {
    // The server lists today and later only; without yesterday's holiday one closure looked like two and was fetched again.
    const today = berlinDay.format(now);
    const keepFrom = berlinDay.format(new Date(now.getTime() - KEEP_PAST_MS));
    const past = (Array.isArray(stored?.dates) ? stored.dates : []).filter((date:any) => date < today && date >= keepFrom);
    const list = { dates: [...new Set([...past, ...dates])], checked_at: now.getTime() };
    await storage.setItem(HOLIDAYS_KEY, list);
    return applyHolidays(list);
  }
  // The last list stays in force; only the retry time is recorded.
  if (globalThis.navigator?.onLine !== false) await storage.setItem(HOLIDAYS_KEY, { ...stored, failed_at: now.getTime() });
  applyHolidays(stored);
}

// At most every 6 hours; getPriceData awaits it, so every price pass knows today's holiday before it skips rows.
export function refreshMarketHolidays(now = new Date()) {
  refreshing ??= refreshOnce(now)
    .catch((err) => { /* the price pass must still run; the last list stays in memory */ console.error('refreshMarketHolidays error:', err); })
    .finally(() => { refreshing = null; });
  return refreshing;
}
