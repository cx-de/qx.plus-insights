import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { storage } from '#imports';
import { mergeBackfill, backfillDailyTotals } from '@/utils/history-backfill-utils';
import { apiKey, apiAuthFailed } from '@/utils/helper';

const TODAY = '2026-11-30';

const share = { broker: 'flatex', account_id: '90000001', type: 'stock', isin: 'DE0000000001', wkn: 'AAAAAA', stocks_owned: 10, total_value: 120, purchase_dates: ['2026-11-25', '2026-11-20'], purchase_date: '2026-11-25' };
const cert = { broker: 'Consorsbank', account_id: '90000002', type: 'certificate', wkn: 'BBBBBB', stocks_owned: 100, total_value: 300 };
const cash = { broker: 'flatex', account_id: '90000001', stock_name: 'Cash', total_value: 50 };

describe('mergeBackfill', () => {
  const closes = {
    'isin:DE0000000001': [
      { date: '2026-11-19', close: 9 },
      { date: '2026-11-20', close: 10 },
      { date: '2026-11-23', close: 11 },
      { date: '2026-11-26', close: 12 },
    ],
    'wkn:BBBBBB': [
      { date: '2026-11-26', close: 2 },
    ],
  };

  it('fills missing trading days from the oldest buy date, never overwriting a snapshot', () => {
    const daily = [{ date: '2026-11-26', total: 999, accounts: { 'flatex::90000001': 999 } }];
    const merged = mergeBackfill(daily, [share, cert, cash], closes, TODAY);

    expect(merged.map((entry:any) => entry.date)).toEqual(['2026-11-20', '2026-11-23', '2026-11-26']);
    // Before the first snapshot only dated positions count; the 19th precedes the buy.
    expect(merged[0]).toEqual({ date: '2026-11-20', total: 100, accounts: { 'flatex::90000001': 100 }, estimated: true });
    expect(merged[1].total).toBe(110);
    expect(merged[2]).toEqual(daily[0]);
  });

  it('carries the last close forward and adds cash and undated rows after the first snapshot', () => {
    const daily = [{ date: '2026-11-24', total: 1, accounts: {} }];
    const merged = mergeBackfill(daily, [share, cert, cash], closes, TODAY);
    const day26 = merged.find((entry:any) => entry.date === '2026-11-26');

    // share 12*10 + cert 2*100 + cash 50.
    expect(day26.accounts).toEqual({ 'flatex::90000001': 170, 'Consorsbank::90000002': 200 });
    expect(day26.total).toBe(370);
  });

  it('values a position without a close yet at its current total', () => {
    const daily = [{ date: '2026-11-20', total: 1, accounts: {} }];
    const merged = mergeBackfill(daily, [share, cert], closes, TODAY);
    const day23 = merged.find((entry:any) => entry.date === '2026-11-23');

    // cert has no close until the 26th, so its current 300 stands in.
    expect(day23.total).toBe(110 + 300);
  });

  it('ignores today and later and leaves the list untouched with nothing to add', () => {
    const daily = [{ date: '2026-11-29', total: 5, accounts: {} }];
    const merged = mergeBackfill(daily, [share], { 'isin:DE0000000001': [{ date: TODAY, close: 50 }] }, TODAY);
    expect(merged).toBe(daily);
  });
});

describe('backfillDailyTotals', () => {
  beforeEach(() => {
    fakeBrowser.reset();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(`${TODAY}T10:00:00Z`));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    apiKey.value = 'qxp_test';
    apiAuthFailed.value = false;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('fetches one history per instrument over the missing span and runs once a day', async () => {
    await storage.setItem('local:MAIN_LIST', [share, { ...share, account_id: '90000003' }]);
    await storage.setItem('local:DAILY_TOTAL', [{ date: '2026-11-27', total: 1, accounts: {} }]);
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ status: 1, data: [{ date: '2026-11-23', close: 11 }] })));
    vi.stubGlobal('fetch', fetchMock);

    await backfillDailyTotals();
    await backfillDailyTotals();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = new URL(String((fetchMock.mock.calls[0] as any)[0]));
    expect(url.pathname.endsWith('/historic')).toBe(true);
    expect(url.searchParams.get('isin')).toBe('DE0000000001');
    expect(Number(url.searchParams.get('mintime'))).toBe(Date.parse('2026-11-20T12:00:00Z') / 1000);
    expect(Number(url.searchParams.get('maxtime'))).toBe(Date.parse('2026-11-26T12:00:00Z') / 1000);

    const daily:any = await storage.getItem('local:DAILY_TOTAL');
    expect(daily.map((entry:any) => entry.date)).toEqual(['2026-11-23', '2026-11-27']);
    expect(daily[0].total).toBe(220);
    expect(await storage.getItem('local:HISTORY_BACKFILL_AT')).toBe(TODAY);
  });

  it('never fetches a holiday gap again once its span was answered', async () => {
    await storage.setItem('local:MAIN_LIST', [share]);
    await storage.setItem('local:DAILY_TOTAL', [{ date: '2026-11-27', total: 1, accounts: {} }]);
    // No close on the 24th (a holiday), so that day stays missing after the run.
    const body = { status: 1, data: ['2026-11-20', '2026-11-23', '2026-11-25', '2026-11-26'].map((date) => ({ date, close: 11 })) };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(body)));
    vi.stubGlobal('fetch', fetchMock);

    await backfillDailyTotals();
    vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
    await backfillDailyTotals();

    // The next day only the 30th is new; the 24th is not asked for again.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const second = new URL(String((fetchMock.mock.calls[1] as any)[0]));
    expect(Number(second.searchParams.get('mintime'))).toBe(Date.parse('2026-11-30T12:00:00Z') / 1000);
    expect(await storage.getItem('local:HISTORY_BACKFILL_COVERED')).toEqual({ 'isin:DE0000000001': { from: '2026-11-20', to: '2026-11-30' } });
  });

  it('treats a not_found reply as an answered span with no trading days', async () => {
    await storage.setItem('local:MAIN_LIST', [share]);
    // Only the 24th is missing, and the feed has no prices for it.
    await storage.setItem('local:DAILY_TOTAL', ['2026-11-20', '2026-11-23', '2026-11-25', '2026-11-26', '2026-11-27'].map((date) => ({ date, total: 1, accounts: {} })));
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ success: false, error: 'not_found', message: 'No price history for this instrument in that range.' }), { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});

    await backfillDailyTotals();
    await backfillDailyTotals();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const first = new URL(String((fetchMock.mock.calls[0] as any)[0]));
    expect(first.searchParams.get('mintime')).toBe(first.searchParams.get('maxtime'));
    expect(await storage.getItem('local:HISTORY_BACKFILL_AT')).toBe(TODAY);
    expect(await storage.getItem('local:HISTORY_BACKFILL_COVERED')).toEqual({ 'isin:DE0000000001': { from: '2026-11-24', to: '2026-11-24' } });
    expect(errors).not.toHaveBeenCalled();

    // The next day only the 30th is asked for; the 24th never again.
    vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
    await backfillDailyTotals();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const second = new URL(String((fetchMock.mock.calls[1] as any)[0]));
    expect(Number(second.searchParams.get('mintime'))).toBe(Date.parse('2026-11-30T12:00:00Z') / 1000);
  });

  it('retries on the next open when every request failed', async () => {
    await storage.setItem('local:MAIN_LIST', [share]);
    await storage.setItem('local:DAILY_TOTAL', [{ date: '2026-11-27', total: 1, accounts: {} }]);
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ success: false, error: 'upstream_error' }), { status: 502 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await backfillDailyTotals();
    await backfillDailyTotals();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(await storage.getItem('local:HISTORY_BACKFILL_AT')).toBeNull();
    expect(await storage.getItem('local:HISTORY_BACKFILL_COVERED')).toBeNull();
  });

  it('does nothing without an API key', async () => {
    apiKey.value = '';
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await storage.setItem('local:MAIN_LIST', [share]);

    await backfillDailyTotals();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(await storage.getItem('local:HISTORY_BACKFILL_AT')).toBeNull();
  });
});
