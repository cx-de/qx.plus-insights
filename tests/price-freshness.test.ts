import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { storage } from '#imports';
import { apiKey, apiAuthFailed, apiRateLimit, fetchedThisClosedPeriod } from '@/utils/helper';
import { getCurrencyRate, getPriceData, getUnderlyingPriceData, pricesDue, refreshPricesHeadless, reloadBlockedNotice } from '@/utils/price-data-utils';
import { isMarketHoliday, loadMarketHolidays, refreshMarketHolidays } from '@/utils/market-holidays-utils';

// Saturday 26.09.2026 12:00 Berlin; made-up products and account.
const SATURDAY = Date.parse('2026-09-26T10:00:00Z');
const HOUR = 3_600_000;

const row = (extra: any = {}) => ({
  broker: 'flatex', account_id: '90000001', deposite_number: '90000001', type: 'certificate',
  isin: 'DE000X', wkn: 'X', stock_name: 'Product X', bid: 5, ...extra,
});
const reply = (data: any[]) => new Response(JSON.stringify({ status: 1, data }));
const rows = async () => await storage.getItem('local:MAIN_LIST') as any[];

beforeEach(async () => {
  fakeBrowser.reset();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(SATURDAY);
  await storage.setItem('local:MARKET_HOLIDAYS', { dates: [], checked_at: SATURDAY });
  await loadMarketHolidays();
  apiKey.value = 'secret';
  apiAuthFailed.value = false;
  apiRateLimit.value = null;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  apiKey.value = '';
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('update time', () => {
  it('is stored for a portfolio without stocks', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply([{ wkn: 'X', bid: '7', ask: '8' }])));
    await storage.setItem('local:MAIN_LIST', [row()]);
    await getPriceData();
    expect(await storage.getItem('local:list_updated_at')).toBe(new Date(SATURDAY).toISOString());
  });
});

describe('product missing from a closed-market reply', () => {
  const passes = async (count: number, pass: () => Promise<any>) => {
    for (let i = 0; i < count; i++) {
      vi.setSystemTime(SATURDAY + i * HOUR);
      await pass();
    }
  };

  it('gets its price on the next pass', async () => {
    const feed = vi.fn().mockResolvedValueOnce(reply([{ wkn: 'X', bid: '7', ask: '8' }]))
      .mockResolvedValue(reply([{ wkn: 'Y', bid: '9', ask: '10' }]));
    vi.stubGlobal('fetch', feed);
    await storage.setItem('local:MAIN_LIST', [row(), row({ wkn: 'Y', isin: 'DE000Y' })]);
    await passes(3, getPriceData);
    expect((await rows()).map(r => r.bid)).toEqual([7, 9]);
    // Only the missing one is asked again, and an answer ends the retries.
    expect(feed).toHaveBeenCalledTimes(2);
    expect(String(feed.mock.calls[1]![0])).toContain('price?wkn=Y');
  });

  it('stops after three tries when the feed does not know it', async () => {
    const feed = vi.fn(async (_url: any) => reply([]));
    vi.stubGlobal('fetch', feed);
    await storage.setItem('local:MAIN_LIST', [row()]);
    await passes(8, getPriceData);
    expect(feed.mock.calls.filter(([url]) => String(url).includes('price?'))).toHaveLength(3);
  });

  it('retries the underlying quote the same way', async () => {
    const feed = vi.fn().mockResolvedValueOnce(reply([])).mockResolvedValue(reply([{ isin: 'DE000U', bid: '10', ask: '12' }]));
    vi.stubGlobal('fetch', feed);
    await storage.setItem('local:MAIN_LIST', [row({ underlying_isin: 'DE000U' })]);
    await passes(3, getUnderlyingPriceData);
    expect((await rows())[0].underlying_price).toBe(11);
    expect(feed).toHaveBeenCalledTimes(2);
  });
});

describe('currency rate missing from a closed-market reply', () => {
  it('is retried instead of keeping rate 1 until the next open', async () => {
    const feed = vi.fn().mockResolvedValueOnce(reply([])).mockResolvedValue(reply([{ currencyID: 'USD', bid: '1.25' }]));
    vi.stubGlobal('fetch', feed);
    await storage.setItem('local:MAIN_LIST', [row({ currency: 'USD' })]);
    await getCurrencyRate();
    vi.setSystemTime(SATURDAY + HOUR);
    await getCurrencyRate();
    expect((await rows())[0].currency_rate).toBe(1.25);
  });
});

describe('Reload', () => {
  const t = (key: string) => key;
  // Priced ten minutes ago, inside this weekend.
  const recent = new Date(SATURDAY - 10 * 60_000).toISOString();

  it('says prices are final only when nothing can be fetched', async () => {
    await storage.setItem('local:MAIN_LIST', [row({ priceUpdatedAt: recent })]);
    expect((await reloadBlockedNotice(t, 'en'))?.title).toBe('market_closed_prices_current');
    // Crypto trades on weekends, and a missed product still has a retry left.
    await storage.setItem('local:MAIN_LIST', [row({ priceUpdatedAt: recent }), row({ type: 'crypto', wkn: 'BTC', isin: '', priceUpdatedAt: recent })]);
    expect(await reloadBlockedNotice(t, 'en')).toBeNull();
    await storage.setItem('local:MAIN_LIST', [row({ priceUpdatedAt: recent, priceMisses: 1 })]);
    expect(await reloadBlockedNotice(t, 'en')).toBeNull();
  });

  it('skips the interval while the market is open', async () => {
    const tuesday = Date.parse('2026-09-29T10:00:00Z');
    vi.setSystemTime(tuesday);
    await storage.setItem('local:MARKET_HOLIDAYS', { dates: [], checked_at: tuesday });
    const feed = vi.fn(async () => reply([{ wkn: 'X', bid: '7', ask: '8' }]));
    vi.stubGlobal('fetch', feed);
    await storage.setItem('local:MAIN_LIST', [row({ priceUpdatedAt: new Date(tuesday - 60_000).toISOString() })]);
    await refreshPricesHeadless();
    expect(feed).not.toHaveBeenCalled();
    expect(await refreshPricesHeadless({ force: true })).toBe(true);
    expect((await rows())[0].bid).toBe(7);
  });
});

describe('pricesDue', () => {
  it('counts a missing currency rate', async () => {
    const at = new Date(SATURDAY - HOUR).toISOString();
    const item = row({ currency: 'USD', priceUpdatedAt: at, currencyRateUpdatedAt: at });
    await storage.setItem('local:MAIN_LIST', [item]);
    expect(await pricesDue(true)).toBe(false);
    await storage.setItem('local:MAIN_LIST', [{ ...item, currencyRateMisses: 1 }]);
    expect(await pricesDue(true)).toBe(true);
  });

  it('is false when fresh, limited or without a key', async () => {
    await storage.setItem('local:MAIN_LIST', [row()]);
    expect(await pricesDue()).toBe(true);
    apiRateLimit.value = { until: SATURDAY + HOUR };
    expect(await pricesDue()).toBe(false);
    apiRateLimit.value = null;
    apiKey.value = '';
    expect(await pricesDue()).toBe(false);
    apiKey.value = 'secret';
    await storage.setItem('local:MAIN_LIST', [row({ priceUpdatedAt: new Date(SATURDAY).toISOString() })]);
    expect(await pricesDue()).toBe(false);
  });
});

describe('fetch right at the close', () => {
  it('is not taken for the closing price', () => {
    // Friday 22:00:30 Berlin: the server may still answer with a quote cached before the close.
    expect(fetchedThisClosedPeriod('2026-09-25T20:00:30Z', new Date(SATURDAY))).toBe(false);
    expect(fetchedThisClosedPeriod('2026-09-25T20:02:30Z', new Date(SATURDAY))).toBe(true);
  });
});

describe('past holidays', () => {
  it('stay known after the server drops them, so a closure is paid for once', async () => {
    await storage.setItem('local:MARKET_HOLIDAYS', { dates: ['2026-12-01', '2026-12-24', '2026-12-25'], checked_at: Date.parse('2026-12-25T10:00:00Z') });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true, data: { holidays: [{ date: '2026-12-31' }] } }))));
    const saturday = new Date('2026-12-26T10:00:00Z');
    await refreshMarketHolidays(saturday);
    expect(isMarketHoliday('2026-12-24')).toBe(true);
    expect(isMarketHoliday('2026-12-31')).toBe(true);
    // Long past dates are dropped, or the list grows forever.
    expect(isMarketHoliday('2026-12-01')).toBe(false);
    expect(fetchedThisClosedPeriod('2026-12-23T21:30:00Z', saturday)).toBe(true);
  });
});

describe('API limit already active', () => {
  it('leaves the rows alone, so they are still due when it ends', async () => {
    const feed = vi.fn();
    vi.stubGlobal('fetch', feed);
    await storage.setItem('local:KONTO_FLATEX', [row()]);
    await storage.setItem('local:MAIN_LIST', [row({ page_bid: '3' })]);
    apiRateLimit.value = { until: SATURDAY + 60_000 };
    expect(await refreshPricesHeadless()).toBe(false);
    expect(feed).not.toHaveBeenCalled();
    expect((await rows())[0]).toMatchObject({ bid: 5 });
    expect((await rows())[0].priceUpdatedAt).toBeUndefined();
    expect(await storage.getItem('local:PRICES_UPDATED_AT')).toBeNull();
    apiRateLimit.value = null;
    expect(await pricesDue()).toBe(true);
  });
});

describe('network failure', () => {
  it('stops after the first unreachable request instead of waiting for every chunk and stage', async () => {
    const feed = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    vi.stubGlobal('fetch', feed);
    const many = Array.from({ length: 45 }, (_, i) => row({ wkn: `W${i}`, isin: `DE${i}`, currency: 'USD', underlying_isin: 'DE000U' }));
    await storage.setItem('local:MAIN_LIST', [row({ type: 'stock' }), ...many]);
    await refreshPricesHeadless({ peers: false });
    expect(feed).toHaveBeenCalledTimes(1);
    // The next pass asks again.
    await refreshPricesHeadless({ peers: false });
    expect(feed).toHaveBeenCalledTimes(2);
  });

  it('still stamps when only the underlying quotes arrived, so their alerts are checked', async () => {
    const item = row({ underlying_isin: 'DE000U' });
    await storage.setItem('local:KONTO_FLATEX', [item]);
    await storage.setItem('local:MAIN_LIST', [item]);
    vi.stubGlobal('fetch', vi.fn(async (url: any) => String(url).includes('uisin=')
      ? reply([{ isin: 'DE000U', bid: '10', ask: '12' }]) : new Response('down', { status: 503 })));
    expect(await refreshPricesHeadless({ peers: false })).toBe(false);
    expect(await storage.getItem('local:PRICES_UPDATED_AT')).toBe(SATURDAY);
  });

  it('keeps the chunks already paid for when a later one fails', async () => {
    const isins = Array.from({ length: 21 }, (_, i) => `DE00090000${String(i).padStart(2, '0')}`);
    await storage.setItem('local:MAIN_LIST', isins.map(isin => row({ type: 'stock', isin, wkn: isin.slice(-6) })));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(reply([{ isin: isins[0], bid: '7', ask: '8' }]))
      .mockRejectedValueOnce(new TypeError('Failed to fetch')));
    await getPriceData();
    expect((await rows())[0].bid).toBe(7);
    expect((await rows())[20].priceUpdatedAt).toBeUndefined();
  });

  it('gives up on a hung request instead of blocking every later refresh', async () => {
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      const timer = new AbortController();
      setTimeout(() => timer.abort(new DOMException('timed out', 'TimeoutError')), 20);
      return timer.signal;
    });
    vi.stubGlobal('fetch', vi.fn((_url: any, init: any) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(init.signal.reason));
    })));
    await storage.setItem('local:MAIN_LIST', [row()]);
    expect(await getPriceData()).toBe(false);
    expect((await rows())[0].priceUpdatedAt).toBeUndefined();
  });

  it('does not stamp a pass that brought no prices, or the alert tick skips its turn', async () => {
    await storage.setItem('local:KONTO_FLATEX', [row()]);
    await storage.setItem('local:MAIN_LIST', [row()]);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })));
    await refreshPricesHeadless();
    expect(await storage.getItem('local:PRICES_UPDATED_AT')).toBeNull();
  });
});
