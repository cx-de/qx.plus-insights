import { onUnmounted, watch } from 'vue';
import { apiRateLimit } from './helper';
import { pricesDue } from './price-data-utils';

const RETURN_THROTTLE_MS = 60_000;

// Page intervals stall while the computer sleeps, the tab is hidden or the API limit runs; this catches up right after.
// Returns a start function: called after the page's own first pass began, so an early focus event cannot run a second one.
export function onPricesDue(refresh:any) {
  let limitTimer: ReturnType<typeof setTimeout> | undefined;
  let stopWatch: (() => void) | undefined;
  let lastRefresh = 0;
  let skippedHidden = false;
  let stopped = false;

  const check = async () => {
    // A hidden dashboard spends no quota here; the next return catches up, even inside the throttle.
    if (document.visibilityState !== 'visible') {
      skippedHidden = true;
      return;
    }
    skippedHidden = false;
    if (!await pricesDue() || stopped) return;
    lastRefresh = Date.now();
    refresh();
  };
  // Throttled: with the feed down, every tab switch would ask it again.
  const onReturn = () => {
    if (document.visibilityState !== 'visible') return;
    if (skippedHidden || Date.now() - lastRefresh >= RETURN_THROTTLE_MS) void check();
  };

  onUnmounted(() => {
    stopped = true;
    stopWatch?.();
    clearTimeout(limitTimer);
    document.removeEventListener('visibilitychange', onReturn);
    window.removeEventListener('focus', onReturn);
    window.removeEventListener('online', check);
  });

  return () => {
    if (stopped || stopWatch) return;
    stopWatch = watch(apiRateLimit, (limit, previous) => {
      clearTimeout(limitTimer);
      if (limit) limitTimer = setTimeout(check, Math.max(0, limit.until - Date.now()) + 1000);
      // getApiKey clears an expired limit, often just before the timer would fire.
      else if (previous) void check();
    }, { immediate: true });
    document.addEventListener('visibilitychange', onReturn);
    // Waking from sleep keeps the tab visible, so only focus or online reports it.
    window.addEventListener('focus', onReturn);
    window.addEventListener('online', check);
  };
}
