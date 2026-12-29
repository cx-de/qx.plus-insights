import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { storage } from '#imports';
import { getApiKey, setApiAuthFailed, fetchFeed, fetchApiUsage, sendTestApi, buildSupportForm, apiKey, apiAuthFailed, apiAuthReason,
  apiRateLimit, isApiRateLimited, apiRateLimitResumeTime, apiAuthReasonText, apiAuthReasonNeedsBilling } from '@/utils/helper';

const NOW = new Date('2026-09-24T10:00:00Z').getTime();
const FEED_URL = 'https://api.qx.plus/v1/feed/price?wkn=X';

// Routes feed and /validate calls separately so each test can script the probe verdict.
const stubFetch = (feedStatus: number, validate: () => Promise<Response>) => {
  const probe = vi.fn(validate);
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (String(url).endsWith('/validate')) return probe();
    return new Response(JSON.stringify({ ok: true }), { status: feedStatus });
  }));
  return probe;
};

const status = (code: number) => async () => new Response('', { status: code });

beforeEach(() => {
  fakeBrowser.reset();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  apiKey.value = 'secret';
  apiAuthFailed.value = false;
  apiAuthReason.value = null;
  apiRateLimit.value = null;
  vi.spyOn(browser.runtime, 'getManifest').mockReturnValue({ version: '2.12.9' } as any);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('setApiAuthFailed', () => {
  it('counts each rejection and stamps its time', async () => {
    await setApiAuthFailed(true);
    await setApiAuthFailed(true);
    expect(await storage.getItem('local:api_auth_failed')).toBe(true);
    expect(await storage.getItem('local:api_auth_fail_count')).toBe(2);
    expect(await storage.getItem('local:api_auth_failed_at')).toBe(NOW);
  });

  it('resets the count once the key is accepted again', async () => {
    await setApiAuthFailed(true);
    await setApiAuthFailed(false);
    expect(await storage.getItem('local:api_auth_failed')).toBe(false);
    expect(await storage.getItem('local:api_auth_fail_count')).toBe(0);
  });
});

describe('fetchFeed', () => {
  it('returns parsed JSON on success without probing', async () => {
    const probe = stubFetch(200, status(200));
    expect(await fetchFeed(FEED_URL)).toEqual({ ok: true });
    expect(probe).not.toHaveBeenCalled();
  });

  it('sends the key in the X-Api-Key header, never in the URL', async () => {
    stubFetch(200, status(200));
    await fetchFeed(FEED_URL);
    const [url, init] = (fetch as any).mock.calls[0];
    expect(init.headers['X-Api-Key']).toBe('secret');
    expect(String(url)).not.toContain('apikey');
    expect(String(url)).not.toContain('secret');
  });

  it('returns null on a non-auth error without probing', async () => {
    const probe = stubFetch(500, status(200));
    expect(await fetchFeed(FEED_URL)).toBeNull();
    expect(probe).not.toHaveBeenCalled();
  });

  it('shares one probe across concurrent 401s and latches a rejected key', async () => {
    const probe = stubFetch(401, status(401));
    const results = await Promise.all([fetchFeed(FEED_URL), fetchFeed(FEED_URL), fetchFeed(FEED_URL)]);
    expect(results).toEqual([null, null, null]);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(apiAuthFailed.value).toBe(true);
    expect(await storage.getItem('local:api_auth_failed')).toBe(true);
  });

  it('does not latch when the probe accepts the key', async () => {
    stubFetch(403, status(200));
    expect(await fetchFeed(FEED_URL)).toBeNull();
    expect(apiAuthFailed.value).toBe(false);
  });

  it('keeps the current state when the probe cannot reach the server', async () => {
    // Offline must not latch a good key dead, as the overnight /price 403s once did.
    stubFetch(401, async () => { throw new TypeError('network down'); });
    expect(await fetchFeed(FEED_URL)).toBeNull();
    expect(apiAuthFailed.value).toBe(false);
    expect(await storage.getItem('local:api_auth_failed')).toBeNull();
  });

  it('never logs the API key', async () => {
    stubFetch(401, status(401));
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await fetchFeed(FEED_URL);
    expect(JSON.stringify(errors.mock.calls)).not.toContain('secret');
  });
});

describe('fetchFeed rate limit', () => {
  const LIMIT_BODY = { success: false, error: 'rate_limited', limit: 200, used: 193, window_seconds: 60, retry_after: 41 };

  const stubBody = (httpStatus: number, body: any) => {
    const feed = vi.fn(async () => new Response(JSON.stringify(body), { status: httpStatus }));
    vi.stubGlobal('fetch', feed);
    return feed;
  };

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('latches on a 429 and persists the retry time', async () => {
    stubBody(429, LIMIT_BODY);
    expect(await fetchFeed(FEED_URL)).toBeNull();
    expect(isApiRateLimited()).toBe(true);
    expect(apiRateLimit.value.until).toBe(NOW + 41_000);
    expect(apiRateLimit.value.used).toBe(193);
    expect((await storage.getItem('local:api_rate_limit') as any).until).toBe(NOW + 41_000);
  });

  it('marks a daily-limit reply as daily and pauses until the reset time', async () => {
    const DAILY_BODY = { success: false, error: 'daily_limit_reached', daily_limit: 33600, daily_used: 33600,
      requested: 20, available_at: '2026-09-25T00:00:00+02:00', retry_after: 36000 };
    const feed = stubBody(429, DAILY_BODY);
    expect(await fetchFeed(FEED_URL)).toBeNull();
    expect(apiRateLimit.value.daily).toBe(true);
    expect(apiRateLimit.value.used).toBe(33600);
    expect(apiRateLimit.value.limit).toBe(33600);
    expect(apiRateLimit.value.until).toBe(NOW + 36_000_000);
    expect(apiRateLimitResumeTime('de-DE')).toBe(new Date(NOW + 36_000_000).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }));

    await fetchFeed(FEED_URL);
    expect(feed).toHaveBeenCalledTimes(1);
  });

  it('keeps the window wording for a window-limit reply', async () => {
    stubBody(429, LIMIT_BODY);
    await fetchFeed(FEED_URL);
    expect(apiRateLimit.value.daily).toBe(false);
    expect(apiRateLimit.value.window).toBe(60);
  });

  it('latches on a 200 whose body says rate_limited', async () => {
    stubBody(200, LIMIT_BODY);
    expect(await fetchFeed(FEED_URL)).toBeNull();
    expect(isApiRateLimited()).toBe(true);
  });

  it('sends no request while latched, and resumes once retry_after passes', async () => {
    const feed = stubBody(429, LIMIT_BODY);
    await fetchFeed(FEED_URL);
    await fetchFeed(FEED_URL);
    expect(feed).toHaveBeenCalledTimes(1);

    vi.setSystemTime(NOW + 41_000);
    const ok = stubBody(200, { ok: true });
    expect(await fetchFeed(FEED_URL)).toEqual({ ok: true });
    expect(ok).toHaveBeenCalledTimes(1);
  });

  it('getApiKey restores an unexpired limit and drops an expired one', async () => {
    stubFetch(200, status(200));
    await storage.setItem('local:api_rate_limit', { until: NOW + 30_000 });
    await getApiKey();
    expect(isApiRateLimited()).toBe(true);

    await storage.setItem('local:api_rate_limit', { until: NOW - 1 });
    await getApiKey();
    expect(apiRateLimit.value).toBeNull();
  });
});

describe('getApiKey cooldown', () => {
  const latch = async (count: number) => {
    await storage.setItem('local:api_key', 'secret');
    await storage.setItem('local:api_auth_failed', true);
    await storage.setItem('local:api_auth_fail_count', count);
    await storage.setItem('local:api_auth_failed_at', NOW);
  };

  it('loads the key and the latch from storage', async () => {
    apiKey.value = '';
    await storage.setItem('local:api_key', 'stored');
    stubFetch(200, status(200));
    await getApiKey();
    expect(apiKey.value).toBe('stored');
    expect(apiAuthFailed.value).toBe(false);
  });

  it('does not re-probe inside the first 5 minute window', async () => {
    await latch(1);
    const probe = stubFetch(200, status(200));
    vi.setSystemTime(NOW + 4 * 60_000);
    await getApiKey(true);
    expect(probe).not.toHaveBeenCalled();
    expect(apiAuthFailed.value).toBe(true);
  });

  it('re-probes after 5 minutes and unlatches an accepted key', async () => {
    await latch(1);
    const probe = stubFetch(200, status(200));
    vi.setSystemTime(NOW + 5 * 60_000);
    await getApiKey(true);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(apiAuthFailed.value).toBe(false);
  });

  it('stretches the wait to 15 minutes after a second rejection', async () => {
    await latch(2);
    const probe = stubFetch(200, status(200));
    vi.setSystemTime(NOW + 10 * 60_000);
    await getApiKey(true);
    expect(probe).not.toHaveBeenCalled();
    vi.setSystemTime(NOW + 15 * 60_000);
    await getApiKey(true);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('caps the wait at 60 minutes however many rejections', async () => {
    await latch(9);
    const probe = stubFetch(401, status(401));
    vi.setSystemTime(NOW + 60 * 60_000);
    await getApiKey(true);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(apiAuthFailed.value).toBe(true);
  });

  it('restarts the wait when the probe gets no verdict', async () => {
    await latch(1);
    stubFetch(200, async () => { throw new TypeError('network down'); });
    const later = NOW + 6 * 60_000;
    vi.setSystemTime(later);
    await getApiKey(true);
    expect(apiAuthFailed.value).toBe(true);
    expect(await storage.getItem('local:api_auth_failed_at')).toBe(later);
  });
});

describe('rejection reason', () => {
  const EXPIRED = { success: false, error: 'key_expired', expired_at: '2026-09-20T23:59:59+02:00', message: 'This API key has expired.' };
  const reply = (code: number, body: any) => async () => new Response(JSON.stringify(body), { status: code });

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('stores code and expiry when validate answers 403 key_expired', async () => {
    stubFetch(403, reply(403, EXPIRED));
    await fetchFeed(FEED_URL);
    expect(apiAuthFailed.value).toBe(true);
    const stored: any = await storage.getItem('local:api_auth_reason');
    expect(stored).toEqual({ status: 403, code: 'key_expired', expired_at: '2026-09-20T23:59:59+02:00', message: 'This API key has expired.', at: NOW });
    expect(apiAuthReason.value).toEqual(stored);
  });

  it('derives the code when the body has none', async () => {
    stubFetch(401, reply(401, { message: 'Invalid API key.' }));
    await fetchFeed(FEED_URL);
    expect((await storage.getItem('local:api_auth_reason') as any).code).toBe('invalid_key');

    stubFetch(403, reply(403, { success: false, message: 'This account is suspended. Please contact support.' }));
    await setApiAuthFailed(false);
    await fetchFeed(FEED_URL);
    expect((await storage.getItem('local:api_auth_reason') as any).code).toBe('suspended');
  });

  it('records a 402 without latching the key dead', async () => {
    const feed = vi.fn(async () => new Response(JSON.stringify({ success: false, message: 'Your subscription is inactive.' }), { status: 402 }));
    vi.stubGlobal('fetch', feed);
    expect(await fetchFeed(FEED_URL)).toBeNull();
    expect(apiAuthFailed.value).toBe(false);
    // A 402 without a code is a plan that is off, not a payment that failed.
    expect((await storage.getItem('local:api_auth_reason') as any)).toMatchObject({ status: 402, code: 'inactive' });

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: false, error: 'payment_failed', message: 'Payment failed.' }), { status: 402 })));
    await fetchFeed(FEED_URL);
    expect((await storage.getItem('local:api_auth_reason') as any)).toMatchObject({ status: 402, code: 'payment_failed' });
  });

  it('replaces a stale 402 reason when a latched key gets a 403 and the probe has no verdict', async () => {
    apiAuthFailed.value = true;
    await storage.setItem('local:api_auth_failed', true);
    apiAuthReason.value = { status: 402, code: 'payment_failed', expired_at: null, message: '', at: NOW };
    vi.stubGlobal('fetch', vi.fn(async (url: any) => {
      if (String(url).endsWith('/validate')) throw new TypeError('network down');
      return new Response(JSON.stringify({ success: false, error: 'key_revoked', message: 'This API key has been revoked.' }), { status: 403 });
    }));
    await fetchFeed(FEED_URL);
    expect((await storage.getItem('local:api_auth_reason') as any)).toMatchObject({ status: 403, code: 'key_revoked' });
  });

  it('clears the reason once the key validates again', async () => {
    await storage.setItem('local:api_key', 'secret');
    await storage.setItem('local:api_auth_failed', true);
    await storage.setItem('local:api_auth_fail_count', 1);
    await storage.setItem('local:api_auth_failed_at', NOW);
    await storage.setItem('local:api_auth_reason', { status: 403, code: 'key_revoked', expired_at: null, message: '', at: NOW });
    stubFetch(200, status(200));
    vi.setSystemTime(NOW + 5 * 60_000);
    await getApiKey(true);
    expect(apiAuthFailed.value).toBe(false);
    expect(apiAuthReason.value).toBeNull();
    expect(await storage.getItem('local:api_auth_reason')).toBeNull();
  });

  it('clears the reason when a new key is saved', async () => {
    await storage.setItem('local:api_auth_reason', { status: 401, code: 'invalid_key', expired_at: null, message: '', at: NOW });
    apiAuthReason.value = await storage.getItem('local:api_auth_reason');
    await setApiAuthFailed(false);
    expect(apiAuthReason.value).toBeNull();
    expect(await storage.getItem('local:api_auth_reason')).toBeNull();
  });

  it('keeps only the path of a failed feed call for support, never its query', async () => {
    stubFetch(500, status(200));
    await fetchFeed('https://api.qx.plus/v1/feed/price?wkn=SECRETHOLDING');
    const diagnostics = JSON.parse(String(buildSupportForm({ message: 'm', page_url: '#/', client_version: '2.12.9', locale: 'en' }, null).get('diagnostics')));
    expect(diagnostics.last_feed_error).toMatchObject({ status: 500, path: '/v1/feed/price' });
    expect(JSON.stringify(diagnostics)).not.toContain('SECRETHOLDING');
  });
});

describe('apiAuthReasonText', () => {
  const t = (k: string, p?: any) => (p?.date ? `${k} ${p.date}` : k);
  it('shows the expiry as the Berlin day it ended, whatever the user\'s zone', () => {
    // 23:59:59 Berlin on 17 Dec is already 18 Dec in Asia; the key still ended on the 17th.
    const text = apiAuthReasonText({ code: 'key_expired', expired_at: '2026-12-17T22:59:59+00:00' }, t, 'en-GB');
    expect(text).toContain('17 Dec 2026');
    expect(text).toContain('key_reason_expired_hint');
  });
  it('words an inactive plan without claiming a failed payment, and sends it to billing', () => {
    expect(apiAuthReasonText({ code: 'inactive' }, t, 'en-GB')).toBe('key_reason_inactive key_reason_inactive_hint');
    expect(apiAuthReasonNeedsBilling({ code: 'inactive' })).toBe(true);
  });
  it('is empty for an unknown code, so the caller keeps its generic copy', () => {
    expect(apiAuthReasonText({ code: 'something_new' }, t, 'en-GB')).toBe('');
  });
});

describe('X-Client-Version', () => {
  it('goes with feed, validate and usage calls', async () => {
    const spy = vi.fn(async (_url: string, _init: any) => new Response(JSON.stringify({ success: true, data: {} }), { status: 200 }));
    vi.stubGlobal('fetch', spy);
    await fetchFeed(FEED_URL);
    await sendTestApi('secret');
    await fetchApiUsage('secret');
    expect(spy).toHaveBeenCalledTimes(3);
    for (const [, init] of spy.mock.calls) expect(init.headers['X-Client-Version']).toBe('2.12.9');
  });

  it('goes with the probe that confirms a rejection', async () => {
    const probe = stubFetch(401, status(401));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await fetchFeed(FEED_URL);
    expect(probe).toHaveBeenCalledTimes(1);
    const validateCall = (fetch as any).mock.calls.find(([url]: any) => String(url).endsWith('/validate'));
    expect(validateCall[1].headers['X-Client-Version']).toBe('2.12.9');
  });
});
