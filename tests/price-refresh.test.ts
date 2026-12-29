// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createApp, nextTick } from 'vue';
import { apiRateLimit } from '@/utils/helper';
import { onPricesDue } from '@/utils/price-refresh-utils';

const { pricesDue } = vi.hoisted(() => ({ pricesDue: vi.fn() }));
vi.mock('@/utils/price-data-utils', () => ({ pricesDue }));

const START = Date.parse('2026-09-29T10:00:00Z');
let visibility = 'visible';
let refresh: any;
let start: () => void;
let app: any;

const focus = async () => {
  window.dispatchEvent(new Event('focus'));
  await vi.advanceTimersByTimeAsync(0);
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
  visibility = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility as any);
  pricesDue.mockReset().mockResolvedValue(true);
  apiRateLimit.value = null;
  refresh = vi.fn();
  app = createApp({ setup() { start = onPricesDue(refresh); return () => null; } });
  app.mount(document.createElement('div'));
});

afterEach(() => {
  app.unmount();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('onPricesDue', () => {
  it('stays silent until the page has loaded, and after it is left', async () => {
    await focus();
    expect(refresh).not.toHaveBeenCalled();
    start();
    app.unmount();
    await focus();
    expect(refresh).not.toHaveBeenCalled();
    // A page left while still loading must not start listening afterwards.
    start();
    await focus();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('throttles refreshes, not checks that found nothing due', async () => {
    start();
    pricesDue.mockResolvedValueOnce(false);
    await focus();
    expect(refresh).toHaveBeenCalledTimes(0);
    await focus();
    expect(refresh).toHaveBeenCalledTimes(1);
    await focus();
    expect(refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(61_000);
    await focus();
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('refreshes once the API limit ends', async () => {
    start();
    apiRateLimit.value = { until: START + 20_000 };
    await nextTick();
    await vi.advanceTimersByTimeAsync(19_000);
    expect(refresh).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('refreshes when the limit is cleared just before the timer fires', async () => {
    start();
    apiRateLimit.value = { until: START + 20_000 };
    await nextTick();
    await vi.advanceTimersByTimeAsync(20_500);
    apiRateLimit.value = null;
    await nextTick();
    await vi.advanceTimersByTimeAsync(0);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('catches up on return when the limit ended in a hidden tab', async () => {
    start();
    // This refresh hits the limit, so the return below falls inside the throttle.
    await focus();
    apiRateLimit.value = { until: START + 20_000 };
    await nextTick();
    visibility = 'hidden';
    await vi.advanceTimersByTimeAsync(22_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    visibility = 'visible';
    await focus();
    expect(refresh).toHaveBeenCalledTimes(2);
  });
});
