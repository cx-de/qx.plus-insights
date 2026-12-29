import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { storage } from '#imports';
import { mergeBackfill, backfillAfterPrices, backfillDailyTotals } from '@/utils/history-backfill-utils';
import { apiKey, apiAuthFailed, apiRateLimit } from '@/utils/helper';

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
  // Unmetered budget check before the paid calls; the mocks below count the paid ones only.
  let usage: any;
  const stubFeed = (feed: any) => vi.stubGlobal('fetch', async (url: any, init: any) => (String(url).endsWith('/usage')
    ? new Response(JSON.stringify({ success: true, data: usage })) : feed(url, init)));
  const closesOf = (...rows: any[]) => new Response(JSON.stringify({ status: 1, data: rows.map(([date, close]) => ({ date, close })) }));
  const idOf = (url: any) => new URL(String(url)).searchParams.get('isin') || new URL(String(url)).searchParams.get('wkn');
  const rangeOf = (url: any) => ['mintime', 'maxtime'].map((bound) => new Date(Number(new URL(String(url)).searchParams.get(bound)) * 1000).toISOString().slice(0, 10));
  const daily = async () => await storage.getItem('local:DAILY_TOTAL') as any[];

  beforeEach(() => {
    fakeBrowser.reset();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(`${TODAY}T10:00:00Z`));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    apiKey.value = 'qxp_test';
    apiAuthFailed.value = false;
    apiRateLimit.value = null;
    usage = { window: { used: 0, limit: 200 }, today: { used: 0, limit: 33600 } };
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
    stubFeed(fetchMock);

    await backfillDailyTotals();
    await backfillDailyTotals();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = new URL(String((fetchMock.mock.calls[0] as any)[0]));
    expect(url.pathname.endsWith('/historic')).toBe(true);
    expect(url.searchParams.get('isin')).toBe('DE0000000001');
    expect(rangeOf(url)).toEqual(['2026-01-01', '2026-11-27']);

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
    stubFeed(fetchMock);

    await backfillDailyTotals();
    vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
    await backfillDailyTotals();

    // Only the 30th is new; a third run the same day has nothing left to ask for.
    await storage.removeItem('local:HISTORY_BACKFILL_AT');
    await backfillDailyTotals();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(rangeOf((fetchMock.mock.calls[1] as any)[0])).toEqual(['2026-01-01', '2026-11-30']);
    expect(await storage.getItem('local:HISTORY_BACKFILL_COVERED')).toEqual({ 'isin:DE0000000001': { from: '2026-11-20', to: '2026-11-30' } });
  });

  it('treats a not_found reply as an answered span with no trading days', async () => {
    await storage.setItem('local:MAIN_LIST', [share]);
    // Only the 24th is missing, and the feed has no prices for it.
    await storage.setItem('local:DAILY_TOTAL', ['2026-11-20', '2026-11-23', '2026-11-25', '2026-11-26', '2026-11-27'].map((date) => ({ date, total: 1, accounts: {} })));
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ success: false, error: 'not_found', message: 'No price history for this instrument in that range.' }), { status: 404 }));
    stubFeed(fetchMock);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});

    await backfillDailyTotals();
    await backfillDailyTotals();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(rangeOf((fetchMock.mock.calls[0] as any)[0])).toEqual(['2026-01-01', '2026-11-27']);
    expect(await storage.getItem('local:HISTORY_BACKFILL_AT')).toBe(TODAY);
    expect(await storage.getItem('local:HISTORY_BACKFILL_COVERED')).toEqual({ 'isin:DE0000000001': { from: '2026-11-24', to: '2026-11-27' } });
    expect(errors).not.toHaveBeenCalled();

    // The next day only the 30th is still open.
    vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
    await backfillDailyTotals();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(await storage.getItem('local:HISTORY_BACKFILL_COVERED')).toEqual({ 'isin:DE0000000001': { from: '2026-11-24', to: '2026-11-30' } });
  });

  it('retries on the next open when every request failed', async () => {
    await storage.setItem('local:MAIN_LIST', [share]);
    await storage.setItem('local:DAILY_TOTAL', [{ date: '2026-11-27', total: 1, accounts: {} }]);
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ success: false, error: 'upstream_error' }), { status: 502 }));
    stubFeed(fetchMock);
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await backfillDailyTotals();
    await backfillDailyTotals();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(await storage.getItem('local:HISTORY_BACKFILL_AT')).toBeNull();
    expect(await storage.getItem('local:HISTORY_BACKFILL_COVERED')).toBeNull();
  });

  describe('with two products', () => {
    const other = { ...share, isin: 'DE0000000002', wkn: 'CCCCCC', stocks_owned: 1, total_value: 500 };
    beforeEach(async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      await storage.setItem('local:MAIN_LIST', [share, other]);
      await storage.setItem('local:DAILY_TOTAL', [{ date: '2026-11-27', total: 1, accounts: {} }]);
    });

    it('stores no day until every product held then has its history, and pays for each once', async () => {
      let down = true;
      const feed = vi.fn(async (url: any) => (idOf(url) === 'DE0000000001' ? closesOf(['2026-11-23', 11])
        : down ? new Response('{}', { status: 502 }) : closesOf(['2026-11-23', 100])));
      stubFeed(feed);
      await backfillDailyTotals();
      // Today's 500 must not stand in for the product whose history failed.
      expect((await daily()).map(d => d.date)).toEqual(['2026-11-27']);

      down = false;
      vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
      await backfillDailyTotals();
      expect((await daily())[0]).toMatchObject({ date: '2026-11-23', total: 210 });
      // The first product is asked once more, for the new day.
      const again = feed.mock.calls.filter(([url]) => idOf(url) === 'DE0000000001').map(([url]) => rangeOf(url));
      expect(again).toEqual([['2026-01-01', '2026-11-27'], ['2026-01-01', '2026-11-30']]);
      expect(await storage.getItem('local:HISTORY_BACKFILL_PENDING')).toBeNull();
    });

    it('never pays again for an answered product while another one keeps failing', async () => {
      const feed = vi.fn(async (url: any) => (idOf(url) === 'DE0000000001' ? closesOf(['2026-11-23', 11]) : new Response('{}', { status: 502 })));
      stubFeed(feed);
      for (const day of ['2026-11-30', '2026-12-01', '2026-12-02']) {
        vi.setSystemTime(new Date(`${day}T10:00:00Z`));
        // The dashboard saves a snapshot on every day it is opened.
        await storage.setItem('local:DAILY_TOTAL', [...await daily(), { date: day, total: 1, accounts: {} }]);
        await backfillDailyTotals();
      }
      expect(feed.mock.calls.filter(([url]) => idOf(url) === 'DE0000000001')).toHaveLength(1);
      expect((await daily())[0]).toMatchObject({ date: '2026-11-23', total: 610 });
    });

    it('still fills days on which the failed product was not held yet', async () => {
      await storage.setItem('local:MAIN_LIST', [share, { ...other, purchase_dates: ['2026-11-25'] }]);
      stubFeed(vi.fn(async (url: any) => (idOf(url) === 'DE0000000001' ? closesOf(['2026-11-23', 11], ['2026-11-26', 12]) : new Response('{}', { status: 502 }))));
      await backfillDailyTotals();
      expect((await daily()).map(d => d.date)).toEqual(['2026-11-23', '2026-11-27']);
    });

    it('gives up on a product after three failed days, so it cannot block the history forever', async () => {
      const feed = vi.fn(async (url: any) => (idOf(url) === 'DE0000000001' ? closesOf(['2026-11-23', 11]) : new Response('{}', { status: 502 })));
      stubFeed(feed);
      for (const day of ['2026-11-30', '2026-12-01', '2026-12-02']) {
        vi.setSystemTime(new Date(`${day}T10:00:00Z`));
        await backfillDailyTotals();
      }
      expect((await daily()).find(d => d.date === '2026-11-23')?.total).toBe(610);
    });

    it('leaves half of the API window to live prices and continues later', async () => {
      const feed = vi.fn(async () => {
        usage.window.used++;
        return closesOf(['2026-11-23', 11]);
      });
      stubFeed(feed);
      usage.window = { used: 99, limit: 200 };
      expect(await backfillDailyTotals()).toBe('more');
      expect(feed).toHaveBeenCalledTimes(1);
      expect((await daily()).map(d => d.date)).toEqual(['2026-11-27']);

      usage.window = { used: 0, limit: 200 };
      expect(await backfillDailyTotals()).toBe('done');
      expect(feed).toHaveBeenCalledTimes(2);
      expect((await daily())[0]).toMatchObject({ date: '2026-11-23', total: 121 });
    });

    it('asks for nothing when the usage is unknown', async () => {
      const feed = vi.fn();
      stubFeed(feed);
      usage = null;
      await backfillDailyTotals();
      expect(feed).not.toHaveBeenCalled();
      expect(await storage.getItem('local:HISTORY_BACKFILL_AT')).toBeNull();
    });
  });

  describe('purchase date privacy', () => {
    const inMarch = { ...share, purchase_dates: ['2026-03-02'], purchase_date: '2026-03-02' };
    const other = { ...share, isin: 'DE0000000002', wkn: 'CCCCCC', purchase_dates: ['2026-01-14'], purchase_date: '2026-01-14' };
    // Answers every weekday of the asked range, like the real feed.
    const fullFeed = () => vi.fn(async (url: any) => {
      const [from, to] = rangeOf(url);
      const rows: any[] = [];
      for (let ms = Date.parse(`${from}T12:00:00Z`); ms <= Date.parse(`${to}T12:00:00Z`); ms += 86_400_000) {
        if (![0, 6].includes(new Date(ms).getUTCDay())) rows.push([new Date(ms).toISOString().slice(0, 10), 10]);
      }
      return closesOf(...rows);
    });
    const nextDay = () => vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));

    it('hides the buy date on a fresh install and drops the days before it', async () => {
      const feed = fullFeed();
      stubFeed(feed);
      const saved = vi.spyOn(storage, 'setItem');
      await storage.setItem('local:MAIN_LIST', [inMarch]);
      await backfillDailyTotals();

      expect(feed.mock.calls.map(([url]) => rangeOf(url))).toEqual([['2026-01-01', '2026-11-27']]);
      expect((await daily())[0]).toMatchObject({ date: '2026-03-02', total: 100 });
      const pending: any = saved.mock.calls.find(([key]) => key === 'local:HISTORY_BACKFILL_PENDING')?.[1];
      expect(pending.closes['isin:DE0000000001'].rows[0].date).toBe('2026-03-02');
    });

    it('sends only the year for a purchase in an earlier year', async () => {
      const feed = fullFeed();
      stubFeed(feed);
      await storage.setItem('local:MAIN_LIST', [{ ...share, purchase_dates: ['2024-06-12'], purchase_date: '2024-06-12' }]);
      await backfillDailyTotals();
      expect(feed.mock.calls.map(([url]) => rangeOf(url))).toEqual([['2024-01-01', '2026-11-27']]);
    });

    it('does not reveal the buy date of A when an older B is added', async () => {
      const feed = fullFeed();
      stubFeed(feed);
      await storage.setItem('local:MAIN_LIST', [inMarch]);
      await backfillDailyTotals();
      nextDay();
      await storage.setItem('local:MAIN_LIST', [inMarch, other]);
      await backfillDailyTotals();

      const asked = feed.mock.calls.filter(([url]) => idOf(url) === 'DE0000000002').map(([url]) => rangeOf(url));
      expect(asked).toEqual([['2026-01-01', '2026-11-30']]);
      expect((await daily())[0].date).toBe('2026-01-14');
    });

    it('hides the new buy date of a product sold and bought again', async () => {
      const feed = fullFeed();
      stubFeed(feed);
      await storage.setItem('local:MAIN_LIST', [{ ...share, purchase_dates: ['2026-11-18'], purchase_date: '2026-11-18' }]);
      await storage.setItem('local:DAILY_TOTAL', [{ date: '2026-10-30', total: 1, accounts: {} }]);
      await storage.setItem('local:HISTORY_BACKFILL_COVERED', { 'isin:DE0000000001': { from: '2026-03-02', to: '2026-10-30' } });
      await backfillDailyTotals();

      expect(feed.mock.calls.map(([url]) => rangeOf(url))).toEqual([['2026-01-01', '2026-11-27']]);
      expect((await daily()).slice(0, 2).map(d => d.date)).toEqual(['2026-10-30', '2026-11-18']);
    });

    it('fills the days before a rebuy when an earlier buy of the new holding is found later', async () => {
      const feed = fullFeed();
      stubFeed(feed);
      const rebought = { ...share, purchase_dates: ['2026-11-18'], purchase_date: '2026-11-18' };
      await storage.setItem('local:MAIN_LIST', [rebought]);
      await storage.setItem('local:DAILY_TOTAL', [{ date: '2026-10-30', total: 1, accounts: {} }]);
      await storage.setItem('local:HISTORY_BACKFILL_COVERED', { 'isin:DE0000000001': { from: '2026-03-02', to: '2026-10-30' } });
      await backfillDailyTotals();
      nextDay();
      await storage.setItem('local:MAIN_LIST', [{ ...rebought, purchase_dates: ['2026-11-18', '2026-11-05'] }]);
      await backfillDailyTotals();

      expect((await daily()).slice(0, 3).map(d => d.date)).toEqual(['2026-10-30', '2026-11-05', '2026-11-06']);
      expect(feed.mock.calls.map(([url]) => rangeOf(url))).toEqual([['2026-01-01', '2026-11-27'], ['2026-01-01', '2026-11-30']]);
    });

    it('keeps the old span when only saved snapshots lie between', async () => {
      stubFeed(fullFeed());
      await storage.setItem('local:MAIN_LIST', [inMarch]);
      // The 25th and 26th have snapshots, so only the 27th is asked for.
      await storage.setItem('local:DAILY_TOTAL', ['2026-11-25', '2026-11-26'].map((date) => ({ date, total: 1, accounts: {} })));
      await storage.setItem('local:HISTORY_BACKFILL_COVERED', { 'isin:DE0000000001': { from: '2026-03-02', to: '2026-11-24' } });
      await backfillDailyTotals();
      expect(await storage.getItem('local:HISTORY_BACKFILL_COVERED')).toEqual({ 'isin:DE0000000001': { from: '2026-03-02', to: '2026-11-27' } });
    });

    it('still fills the days of an older purchase in the same year found later', async () => {
      const feed = fullFeed();
      stubFeed(feed);
      await storage.setItem('local:MAIN_LIST', [inMarch]);
      await backfillDailyTotals();
      nextDay();
      await storage.setItem('local:MAIN_LIST', [{ ...inMarch, purchase_dates: ['2026-03-02', '2026-02-03'] }]);
      await backfillDailyTotals();

      expect(feed.mock.calls.map(([url]) => rangeOf(url))).toEqual([['2026-01-01', '2026-11-27'], ['2026-01-01', '2026-11-30']]);
      expect((await daily())[0].date).toBe('2026-02-03');
    });
  });

  it('does nothing without an API key', async () => {
    apiKey.value = '';
    const fetchMock = vi.fn();
    stubFeed(fetchMock);
    await storage.setItem('local:MAIN_LIST', [share]);

    await backfillDailyTotals();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(await storage.getItem('local:HISTORY_BACKFILL_AT')).toBeNull();
  });

  it('waits for live prices and the API limit, and stops with the page', async () => {
    vi.useRealTimers();
    vi.useFakeTimers();
    vi.setSystemTime(new Date(`${TODAY}T10:00:00Z`));
    const feed = vi.fn(async () => closesOf(['2026-11-23', 11]));
    stubFeed(feed);
    await storage.setItem('local:MAIN_LIST', [share]);
    await storage.setItem('local:DAILY_TOTAL', [{ date: '2026-11-27', total: 1, accounts: {} }]);

    const stop = backfillAfterPrices();
    await vi.advanceTimersByTimeAsync(25_000);
    expect(feed).not.toHaveBeenCalled();

    const priced = { ...share, priceUpdatedAt: new Date().toISOString() };
    await storage.setItem('local:MAIN_LIST', [priced]);
    apiRateLimit.value = { until: Date.now() + 15_000 };
    await vi.advanceTimersByTimeAsync(10_000);
    expect(feed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(feed).toHaveBeenCalledTimes(1);
    stop();

    await storage.removeItem('local:HISTORY_BACKFILL_AT');
    await storage.removeItem('local:HISTORY_BACKFILL_COVERED');
    await storage.setItem('local:DAILY_TOTAL', [{ date: '2026-11-27', total: 1, accounts: {} }]);
    await storage.setItem('local:MAIN_LIST', [share]);
    const stopEarly = backfillAfterPrices();
    await vi.advanceTimersByTimeAsync(5_000);
    stopEarly();
    await storage.setItem('local:MAIN_LIST', [priced]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(feed).toHaveBeenCalledTimes(1);
  });
});
