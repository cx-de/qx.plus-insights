import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { storage } from '#imports';
import { apiBaseUrl } from '@/utils/helper';
import { isMarketHoliday, loadMarketHolidays, refreshMarketHolidays } from '@/utils/market-holidays-utils';

// Thursday 24.12.2026 10:00 Berlin (CET).
const NOW = new Date('2026-12-24T09:00:00Z');
const HOLIDAYS_URL = new URL('../extension/market-holidays', apiBaseUrl).toString();

const answer = (dates: string[]) => new Response(JSON.stringify({
  success: true,
  data: { holidays: dates.map((date) => ({ date, name: null })) },
}));

beforeEach(async () => {
  fakeBrowser.reset();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await loadMarketHolidays();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('refreshMarketHolidays', () => {
  it('fetches the list keyless and at most every 6 hours', async () => {
    const backend = vi.fn(async () => answer(['2026-12-24', '2026-12-25']));
    vi.stubGlobal('fetch', backend);

    await refreshMarketHolidays(NOW);
    await refreshMarketHolidays(new Date('2026-12-24T14:59:00Z'));

    expect(backend).toHaveBeenCalledTimes(1);
    const [url, init] = (backend as any).mock.calls[0];
    expect(url).toBe(HOLIDAYS_URL);
    expect(init.headers['X-Api-Key']).toBeUndefined();
    expect(isMarketHoliday('2026-12-24')).toBe(true);
    expect(isMarketHoliday('2026-12-28')).toBe(false);
    expect(await storage.getItem('local:MARKET_HOLIDAYS')).toEqual({ dates: ['2026-12-24', '2026-12-25'], checked_at: NOW.getTime() });

    // 6 hours later it asks again
    await refreshMarketHolidays(new Date('2026-12-24T15:00:00Z'));
    expect(backend).toHaveBeenCalledTimes(2);

    // Checked at 22:00 UTC, then 23:30 UTC is already the 25th in Berlin: a new day asks again
    await refreshMarketHolidays(new Date('2026-12-24T22:00:00Z'));
    expect(backend).toHaveBeenCalledTimes(3);
    await refreshMarketHolidays(new Date('2026-12-24T23:30:00Z'));
    expect(backend).toHaveBeenCalledTimes(4);
  });

  it('shares one request between concurrent passes', async () => {
    const backend = vi.fn(async () => answer(['2026-12-24']));
    vi.stubGlobal('fetch', backend);

    await Promise.all([refreshMarketHolidays(NOW), refreshMarketHolidays(NOW)]);
    expect(backend).toHaveBeenCalledTimes(1);
  });

  it('keeps the last list when the server fails, and backs off', async () => {
    await storage.setItem('local:MARKET_HOLIDAYS', { dates: ['2026-12-24'], checked_at: Date.parse('2026-12-23T09:00:00Z') });
    const backend = vi.fn(async () => new Response('Server error', { status: 500 }));
    vi.stubGlobal('fetch', backend);

    await refreshMarketHolidays(NOW);
    expect(isMarketHoliday('2026-12-24')).toBe(true);
    expect(backend).toHaveBeenCalledTimes(1);

    // Within 15 minutes nothing is asked again
    await refreshMarketHolidays(new Date(NOW.getTime() + 10 * 60_000));
    expect(backend).toHaveBeenCalledTimes(1);

    await refreshMarketHolidays(new Date(NOW.getTime() + 16 * 60_000));
    expect(backend).toHaveBeenCalledTimes(2);
  });

  it('ignores malformed dates', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      success: true,
      data: { holidays: [{ date: '24.12.2026' }, { date: '2026-12-25' }, null] },
    }))));

    await refreshMarketHolidays(NOW);
    expect(isMarketHoliday('2026-12-25')).toBe(true);
    expect(await storage.getItem('local:MARKET_HOLIDAYS')).toEqual({ dates: ['2026-12-25'], checked_at: NOW.getTime() });
  });
});
