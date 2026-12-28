import { storage } from '#imports';
import { BlackScholes } from '@uqee/black-scholes';

import {
  apiBaseUrl,
  apiKey,
  apiAuthFailed,
  isApiRateLimited,
  chunkArray,
  fetchFeed,
  isFeedBlocked,
  daysUntilMarketOpen,
  fetchedThisClosedPeriod,
  saveDailyTotal,
  getComparableUnderlyingPrice,
  fetchApiUsage,
  apiRateLimit,
  apiRateLimitSecondsLeft,
  apiRateLimitResumeTime
} from './helper';
import { refreshMarketHolidays } from './market-holidays-utils';

// Global state for price data management
export const globalPriceState = {
  chunkSize: 20,
  controllers: [] as AbortController[],
};

// Bumped on page leave so an orphaned pass stops between stages instead of spending quota and writing MAIN_LIST.
let priceRunId = 0;

export const abortPriceRequests = () => {
  priceRunId++;
  globalPriceState.controllers.forEach(c => c.abort());
  globalPriceState.controllers.length = 0;
};

// Positions are charged even if the answer is dropped, so an abort keeps the chunks already fetched.
const ABORTED = Symbol('aborted');
// Offline or hung: one 30 s wait is enough, so the rest of the pass is skipped. Each getPriceData starts afresh.
const UNREACHABLE = Symbol('unreachable');
let feedUnreachable = false;
// Above the server's own 20 s ceiling: a hung request would block every later refresh of the page.
const FEED_TIMEOUT_MS = 30_000;
const fetchChunk = async (url:string, signal:AbortSignal) => {
  if (signal.aborted) return ABORTED;
  if (feedUnreachable) return UNREACHABLE;
  // Older browsers lack AbortSignal.any and go without the timeout.
  const limited = AbortSignal.any ? AbortSignal.any([signal, AbortSignal.timeout(FEED_TIMEOUT_MS)]) : signal;
  return fetchFeed(url, limited).catch((err:any) => {
    if (signal.aborted || err?.name === 'AbortError') return ABORTED;
    // Not rethrown: that dropped the chunks already fetched and charged in the same pass.
    console.error('fetchChunk error:', err);
    feedUnreachable = true;
    return UNREACHABLE;
  });
};

// Applies only the fields a pass changed onto a fresh read, so a note or target saved during the network wait survives.
export const mainListMergeChanges = (before:any[], after:any[], fresh:any[]) => {
  const beforeByKey = new Map(before.map(item => [accountPositionKey(item), item]));
  const afterByKey = new Map(after.map(item => [accountPositionKey(item), item]));
  return fresh.map(item => {
    const key = accountPositionKey(item);
    const old = beforeByKey.get(key);
    const updated = afterByKey.get(key);
    if (!old || !updated) return item;
    const changes = Object.fromEntries(Object.keys(updated).filter(field => updated[field] !== old[field]).map(field => [field, updated[field]]));
    return Object.keys(changes).length ? { ...item, ...changes } : item;
  });
};

export const mainListWriteChanges = async (before:any[], after:any[]) => {
  const fresh:any = await storage.getItem('local:MAIN_LIST') || [];
  await storage.setItem('local:MAIN_LIST', deepCloneReactiveData(mainListMergeChanges(before, after, fresh)));
};

// One field on a fresh read: writing the page's copy of the whole list dropped prices a pass had just stored.
export const mainListSetField = async (key:string, field:string, value:any) => {
  const fresh:any = await storage.getItem('local:MAIN_LIST') || [];
  const index = fresh.findIndex((item:any) => accountPositionKey(item) === key);
  if (index === -1) return;
  fresh[index] = { ...fresh[index], [field]: value };
  await storage.setItem('local:MAIN_LIST', deepCloneReactiveData(fresh));
};

export const PAYOUT_LAG_DAYS = 7;
const UNDERLYING_PAYOUT_TYPES = ['put', 'call', 'discountPut', 'discountCall'];

// Read each call: a cached copy kept a changed interval out until the dashboard was reopened.
const getPriceUpdateDuration = async () => {
  let priceUpdateDuration = 30;
  try {
    const settings:any = await storage.getItem('local:settings');
    if (settings && Number(settings.price_duration) > 0) {
      priceUpdateDuration = Number(settings.price_duration);
    }
  } catch (e) {
    console.error("Error fetching settings:", e);
  }
  return priceUpdateDuration;
};

// Shared by every peers cell for one interval: each hover was a fresh metered /price bundle.
const peerPriceCache = new Map<string, { at: number, data: any[] }>();

// Peers that are list rows already have a price: used when the feed answer misses them or never came.
const withListPrices = async (peerMembers: string[], data: any[]) => {
  const priced = new Set(data.filter((p:any) => parseFloat(p?.ask) > 0 || parseFloat(p?.bid) > 0).map((p:any) => p.wkn));
  const missing = peerMembers.filter(wkn => !priced.has(wkn));
  if (!missing.length) return data;
  const mainListData:any[] = await storage.getItem('local:MAIN_LIST') || [];
  const fromList = missing.map(wkn => mainListData.find(item => item.wkn === wkn && (Number(item.ask) > 0 || Number(item.bid) > 0)))
    .filter(Boolean)
    .map((item:any) => ({ wkn: item.wkn, bid: item.bid, ask: item.ask, ratio: item.ratio, currency: item.currency, timestamp: item.timestamp }));
  const listed = new Set(fromList.map((p:any) => p.wkn));
  return [...data.filter((p:any) => !listed.has(p.wkn)), ...fromList];
};

export const getPeerPrices = async (peerMembers: string[]) => {
  const wkns = peerMembers.join(',');
  const cached = peerPriceCache.get(wkns);
  if (cached && (fetchedThisClosedPeriod(cached.at) || Date.now() - cached.at < await getPriceUpdateDuration() * 60_000)) return withListPrices(peerMembers, cached.data);
  // src=peer keeps peer lookups out of the held-instrument stats; it is not forwarded upstream.
  const url = `${apiBaseUrl}price?wkn=${encodeURIComponent(wkns)}&src=peer`;
  const apiData = await fetchFeed(url);
  const data = apiData?.status == 1 ? (apiData.data || []) : [];
  // An empty answer is not cached: off-hours the cache lasts until the next open.
  if (data.length) peerPriceCache.set(wkns, { at: Date.now(), data });
  const merged = await withListPrices(peerMembers, data);
  return merged.length ? merged : null;
};

// 10% slack: a timer tick lands seconds before the stamp expires, which would double the real interval.
// force (Reload) skips the interval, never the once-per-closed-period rule.
// roundTheClock: crypto trades on weekends, so the closed-period rule would freeze its price until Monday.
// misses: a feed hiccup can leave a product out of a good reply; a few retries, then it counts as unknown and costs nothing.
const MAX_MISSES = 3;
const isStale = (stampedAt:any, updateMinutes:number, now:number, force = false, { roundTheClock = false, misses = 0 } = {}) =>
  (roundTheClock || (misses > 0 && misses < MAX_MISSES) || !fetchedThisClosedPeriod(stampedAt, new Date(now))) && (force || !stampedAt || now >= new Date(stampedAt).getTime() + updateMinutes * 60_000 * 0.9);

const isPriceStale = (item:any, updateMinutes:number, now:number, force = false) =>
  isStale(item.priceUpdatedAt, updateMinutes, now, force, { roundTheClock: item.type === 'crypto', misses: item.priceMisses });
const isUnderlyingStale = (item:any, updateMinutes:number, now:number, force = false) =>
  isStale(item.underlyingPriceUpdatedAt, updateMinutes, now, force, { misses: item.underlyingPriceMisses });
const isRateStale = (item:any, updateMinutes:number, now:number, force = false) =>
  isStale(item.currencyRateUpdatedAt, updateMinutes, now, force, { misses: item.currencyRateMisses });

// True when a refresh would request at least one price or currency rate now.
export const pricesDue = async (force = false) => {
  if (isFeedBlocked() || isApiRateLimited()) return false;
  const rows:any[] = await storage.getItem('local:MAIN_LIST') || [];
  const updateMinutes = await getPriceUpdateDuration();
  const now = Date.now();
  return rows.some(item => ((item.type === 'stock' ? item.isin : item.wkn) && isPriceStale(item, updateMinutes, now, force))
    || (item.underlying_isin && isUnderlyingStale(item, updateMinutes, now, force))
    || (item.currency && isRateStale(item, updateMinutes, now, force)));
};

// Toast for a Reload click that cannot fetch anything, or null when it can.
export const reloadBlockedNotice = async (t:any, locale:string):Promise<any> => {
  if (isApiRateLimited()) {
    return { title: apiRateLimit.value?.daily
      ? t('api_daily_limit_reached_short', { time: apiRateLimitResumeTime(locale) })
      : t('api_rate_limited_short', { seconds: apiRateLimitSecondsLeft() }), variant: 'destructive' };
  }
  if (isFeedBlocked()) {
    return { title: t(apiAuthFailed.value ? 'settings_page.usage_invalid_key_title' : 'no_key_live_prices_need_subscription'), variant: 'destructive' };
  }
  // Asks the passes' own rule: crypto still trades and a missed product is still due while the market is closed.
  if (daysUntilMarketOpen() >= 0 && !await pricesDue(true)) return { title: t('market_closed_prices_current') };
  return null;
};

// Held rows only: a switch needs units to sell. Each unique peer is one metered position per interval.
export const getPeerSwitchData = async (forceUpdate = false) => {
  // isFeedBlocked also covers a missing or rejected key.
  if (isFeedBlocked() || isApiRateLimited()) return;
  // Off-hours the feed serves the last prices: fetched once per closed period for the hover card, no switch on untradeable quotes.
  const marketClosed = daysUntilMarketOpen() >= 0;

  const mainListData:any[] = await storage.getItem('local:MAIN_LIST') || [];
  const updateMinutes = await getPriceUpdateDuration();
  const now = Date.now();
  const currentDatetime = new Date().toISOString();

  const isHeldWithPeers = (item:any) => !!Number(item.stocks_owned) && Array.isArray(item.peer_members) && item.peer_members.length > 1;
  const dueRows = mainListData.filter(item => isHeldWithPeers(item) && (forceUpdate || isStale(item.peerSwitchUpdatedAt, updateMinutes, now)));
  // A sold position keeps no stale suggestion.
  const clearRows = mainListData.filter(item => item.peer_switch && !isHeldWithPeers(item));
  if (!dueRows.length && !clearRows.length) return;

  // A peer that is itself in the list was just priced by getPriceData: reuse it, don't pay twice.
  const listPrices = new Map<string, any>();
  mainListData.forEach(item => {
    if (item.wkn && Number(item.ask) > 0) listPrices.set(item.wkn, { wkn: item.wkn, bid: item.bid, ask: item.ask, ratio: item.ratio, currency: item.currency, timestamp: item.timestamp });
  });
  // /price may carry no ratio or currency; product details saved from the hover card fill them in.
  const peerProducts:any[] = await storage.getItem('local:PEER_PRODUCTS') || [];
  const details = new Map<string, any>((Array.isArray(peerProducts) ? peerProducts : []).map(p => [p.wkn, p]));
  const toFetch = [...new Set(dueRows.flatMap(item => item.peer_members as string[]))].filter(wkn => wkn && !listPrices.has(wkn));

  // Runs after the daily products/peers pass, which can nearly fill the feed window: a 429 here
  // would latch and stop every price refresh. /usage is never metered; no answer means no budget.
  if (toFetch.length) {
    const feedWindow:any = (await fetchApiUsage(apiKey.value) as any)?.window;
    const left = Number(feedWindow?.limit) > 0 ? feedWindow.limit - (Number(feedWindow.used) || 0) : (feedWindow ? Infinity : 0);
    if (left < toFetch.length) return;
  }

  const controller = new AbortController();
  globalPriceState.controllers.push(controller);
  const fetched = new Map<string, any>();
  let failed = false;
  try {
    for (const chunk of chunkArray(toFetch, globalPriceState.chunkSize)) {
      if (apiAuthFailed.value || isApiRateLimited()) { failed = true; break; }
      const url = `${apiBaseUrl}price?wkn=${encodeURIComponent(chunk.join(','))}&src=peer`;
      const apiData = await fetchChunk(url, controller.signal);
      if (apiData === ABORTED || apiData === UNREACHABLE) { failed = true; break; }
      if (!apiData) { failed = true; continue; }
      if (apiData.status === 1) (apiData.data || []).forEach((p:any) => fetched.set(p.wkn, p));
    }
  } catch (err) {
    if ((err as any)?.name !== 'AbortError') console.error('getPeerSwitchData failed to fetch peer prices:', err);
    failed = true;
  } finally {
    const idx = globalPriceState.controllers.indexOf(controller);
    if (idx !== -1) globalPriceState.controllers.splice(idx, 1);
  }

  const priceOf = (wkn:string) => {
    const price = fetched.get(wkn) ?? listPrices.get(wkn);
    if (!price) return undefined;
    const detail = details.get(wkn);
    return { ...price, ratio: price.ratio ?? detail?.ratio, currency: price.currency ?? detail?.currency };
  };
  const dueKeys = new Set(dueRows.map(item => accountPositionKey(item)));
  const after = mainListData.map(item => {
    if (clearRows.includes(item)) return { ...item, peer_switch: null };
    if (!dueKeys.has(accountPositionKey(item))) return item;
    const peerPrices = (item.peer_members as string[]).map(priceOf).filter(Boolean);
    // A partial answer could hide the best peer; keep the last suggestion and retry next tick.
    if (failed && peerPrices.length < item.peer_members.length) return item;
    // The hover card reads the same bundle, so opening it this interval costs nothing.
    peerPriceCache.set(item.peer_members.join(','), { at: now, data: peerPrices });
    if (marketClosed) return { ...item, peerSwitchUpdatedAt: currentDatetime };
    const best = peerSwitchBest(item, peerPrices);
    return { ...item, peer_switch: best ? { ...best, at: currentDatetime } : null, peerSwitchUpdatedAt: currentDatetime };
  });
  await mainListWriteChanges(mainListData, after);
};


// No DOM here: the background worker runs this too. Returns false when a page leave cut it short or no price arrived.
export const refreshPricesHeadless = async ({ peers = true, force = false } = {}) => {
  if (isFeedBlocked()) return false;
  const run = priceRunId;
  const pricesOk = await getPriceData(force);
  if (run !== priceRunId) return false;
  const underlyingsArrived = await getUnderlyingPriceData(force);
  if (run !== priceRunId) return false;
  await getCurrencyRate(force);
  if (run !== priceRunId) return false;
  // Either kind of new quote can meet an alert.
  await calculateLatestMainListData(pricesOk || underlyingsArrived);
  if (run !== priceRunId) return false;
  // After the recalculation: it needs the fresh own bid. Alerts never read it, so the worker skips the metered calls.
  if (peers) await getPeerSwitchData();
  saveDailyTotal();
  return pricesOk;
};

export const reloadPriceData = async (force = false) => {
  if (isFeedBlocked()) return false;
  const currentData:any = await storage.getItem('local:MAIN_LIST') || [];
  try {
    if (!await refreshPricesHeadless({ force })) return false;
    // Re-read after the passes: comparing the pre-fetch array with itself never flashed anything.
    const mainListData:any = await storage.getItem('local:MAIN_LIST') || [];

    const priceFields = [
      'bid', 'ask',
      'sideways_return_pa',
      'yield_pa_since_purchase',
      'profit_loss_price', 'profit_loss_percentage',
      'profit_loss_target_per_day', 
      'total_value', 'future_total_value',
      'profit_loss_target', 'profit_loss_target_pa',
      'underlying_price',
    ];
    
    // Per position, not per wkn: one wkn in two accounts flashed only the first row.
    const oldByPosition = new Map<string, any>((currentData as any[]).map(i => [accountPositionKey(i), i]));
    (mainListData as any[]).forEach(item => {
      const oldItem = oldByPosition.get(accountPositionKey(item));
      if (!oldItem) return;
      priceFields.forEach(key => {
        const oldValue = oldItem[key] ?? 0;
        const newValue = item[key] ?? oldValue;
        if (newValue !== oldValue) {
          // Second key is the combined row's: price is per product, so a child's move is its move.
          const combinedKey = accountPositionKey({ ...item, account_id: '', deposite_number: '' });
          document.querySelectorAll<HTMLElement>(`[data-position="${accountPositionKey(item)}"][data-field="${key}"], [data-position="${combinedKey}"][data-field="${key}"]`)
            .forEach((rowEl) => {
              rowEl.classList.remove('up', 'down');
              void rowEl.offsetWidth; // Force reflow to restart animation
              rowEl.classList.add(newValue > oldValue ? 'up' : 'down');
              setTimeout(() => rowEl.classList.remove('up', 'down'), 2000);
            });
        }
      });
    });
    return true;
  } catch (e) {
    console.error('reloadPriceData failed:', e);
    return false;
  }
};

const missesAdd = (item:any, field:string) => ({ [field]: (item[field] || 0) + 1 });
const missesReset = (item:any, field:string) => (item[field] ? { [field]: 0 } : {});

const quoteCurrencyOf = (product:any) => String(product?.currency || 'EUR').trim().toUpperCase();

// `{USD: 1.08}` = foreign units per EUR (helper.ts getComparableUnderlyingPrice); null when the feed gave no answer.
const feedFxRates = async (currencies:string[], signal:AbortSignal) => {
  if (!currencies.length) return {};
  const apiData = await fetchChunk(`${apiBaseUrl}price?currencies=${encodeURIComponent(currencies.join(','))}`, signal);
  if (!apiData || apiData === ABORTED || apiData === UNREACHABLE || apiData.status !== 1 || !Array.isArray(apiData.data)) return null;
  return Object.fromEntries(apiData.data
    .map((c:any) => [c.currencyID, parseFloat(c.bid)])
    .filter(([, rate]:any) => rate > 0));
};

// False only when prices were due and none arrived.
export const getPriceData = async (forceUpdate = false) => {
  if (isFeedBlocked()) return false;
  const run = priceRunId;
  // The one choke point: every flow fetches prices first, and isStale below needs today's holiday.
  await refreshMarketHolidays();
  // No controller exists during that wait, so a page left then would still fetch and pay twice.
  if (run !== priceRunId) return false;
  // Nothing can be asked now; going on would stamp the rows as fresh and put the older broker price in.
  if (isApiRateLimited()) return false;
  feedUnreachable = false;
  
  const controller = new AbortController();
  globalPriceState.controllers.push(controller);

  let mainListData:any = await storage.getItem('local:MAIN_LIST') || [];
  const before = mainListData;

  let priceUpdateDuration = await getPriceUpdateDuration();
  const currentDatetime = new Date().toISOString();
  const updateMinutes = priceUpdateDuration;
  const now = Date.now();
  
  const needsUpdate = (item: any) => isPriceStale(item, updateMinutes, now, forceUpdate);

  let allApiData: any[] = [];
  let failed = false;
  const stockItems = mainListData.filter((item:any) => item.type === 'stock' && item.isin && needsUpdate(item));
  // Crypto rows go by symbol (wkn=BTC); the backend maps each coin to its feed instrument.
  const otherItems = mainListData.filter((item:any) => item.type !== 'stock' && item.wkn && needsUpdate(item));

  // Deduped: the same holding in two accounts is two rows but one product to price.
  const isinChunks = chunkArray([...new Set(stockItems.map((item:any) => item.isin))], globalPriceState.chunkSize);
  const wknChunks = chunkArray([...new Set(otherItems.map((item:any) => item.wkn))], globalPriceState.chunkSize);

  try {
    for (const chunk of isinChunks) {
      const isinParam = chunk.join(',');
      const url = `${apiBaseUrl}price?uisin=${encodeURIComponent(isinParam)}`;
      const apiData = await fetchChunk(url, controller.signal);
      if (apiData === ABORTED || apiData === UNREACHABLE) { failed = true; break; }
      // A dead key kills every remaining chunk, so stop rather than firing the whole queue.
      if (!apiData) { failed = true; if (apiAuthFailed.value || isApiRateLimited()) break; continue; }

      if (apiData.status === 1 && apiData?.data?.length > 0) {
        allApiData = allApiData.concat(apiData.data);
      }
    }
    
    let stockApiMap = Object.fromEntries(allApiData.map(product => [product.isin, product]));
    for (const chunk of wknChunks) {
      // The isin loop may have latched the key as dead — don't restart the storm here.
      if (apiAuthFailed.value || isApiRateLimited()) { failed = true; break; }
      const wknParam = chunk.join(',');
      const url = `${apiBaseUrl}price?wkn=${encodeURIComponent(wknParam)}`;
      const apiData = await fetchChunk(url, controller.signal);
      if (apiData === ABORTED || apiData === UNREACHABLE) { failed = true; break; }
      if (!apiData) { failed = true; if (apiAuthFailed.value || isApiRateLimited()) break; continue; }
      
      if (apiData.status === 1 && apiData?.data?.length > 0) {
        allApiData = allApiData.concat(apiData.data);
      }
    }

    let wknApiMap = Object.fromEntries(allApiData.map(product => [product.wkn, product]));
    // Wikifolio certificates store their ISIN as wkn, but the feed answers with the real WKN.
    const derivativeIsinMap = Object.fromEntries(allApiData.filter(product => product.isin).map(product => [product.isin, product]));

    // Coins are quoted as USD pairs, but justTRADE and every total here are EUR.
    const coinCurrencies = [...new Set(otherItems
      .filter((item:any) => item.type === 'crypto' && wknApiMap[item.wkn])
      .map((item:any) => quoteCurrencyOf(wknApiMap[item.wkn]))
      .filter((cur:string) => cur !== 'EUR'))] as string[];
    const fxRates = await feedFxRates(coinCurrencies, controller.signal);
    // No rate means no conversion: keep the old price and retry next tick instead of storing USD as EUR.
    if (!fxRates) failed = true;

    // A failed fetch must never persist as a fresh timestamp, or needsUpdate() later skips a real refresh.
    const freshStamp = failed ? {} : { priceUpdatedAt: currentDatetime };

    // Merge price data into main list
    mainListData = mainListData.map((item:any) => {
      let extraData = item.type === 'stock' ? stockApiMap[item.isin] : wknApiMap[item.wkn];
      // Keep the stored wkn: it is part of the position key, and the next scrape writes the ISIN back anyway.
      if (!extraData && item.type !== 'stock' && item.type !== 'crypto' && item.isin && derivativeIsinMap[item.isin]) {
        extraData = { ...derivativeIsinMap[item.isin], wkn: item.wkn };
      }
      // A coin answered without a usable bid is no price: marking it 'feed' would lock out the broker price for good.
      if (item.type === 'crypto' && !Number.isFinite(parseFloat(extraData?.bid))) extraData = undefined;

      if (item.type === 'crypto' && extraData && typeof extraData === "object") {
        const cur = quoteCurrencyOf(extraData);
        const fx = cur === 'EUR' ? 1 : fxRates?.[cur];
        if (fx) {
          // Price only: the feed's isin is its instrument code, not something justTRADE knows the coin by.
          const toEur = (v:any) => (v != null && Number.isFinite(parseFloat(v)) ? parseFloat(v) / fx : null);
          return {
            ...item,
            currency: 'EUR',
            bid: toEur(extraData.bid),
            ask: toEur(extraData.ask) ?? 0,
            timestamp: extraData.timestamp ?? item.timestamp ?? Date.now(),
            price_source: 'feed',
            priceUpdatedAt: currentDatetime,
            ...missesReset(item, 'priceMisses'),
          };
        }
        return item;
      }

      if (extraData && typeof extraData === "object") {
        const { currency, bid, ask, timestamp, ...restExtraData } = extraData;
        return {
          ...item,
          ...restExtraData,
          // Fallback only: the /products currency must win, but stocks/ETFs have no product entry
          currency: item.currency || currency,
          bid: bid != null ? parseFloat(bid) : (item.bid != null ? item.bid : 0),
          ask: ask != null ? parseFloat(ask) : 0,
          timestamp: timestamp ?? item.timestamp ?? Date.now(),
          priceUpdatedAt: currentDatetime,
          ...missesReset(item, 'priceMisses'),
        };
      }else if(!needsUpdate(item)){
        // Skipped as still fresh: stamping it now would push its next refresh a whole interval out.
        return item;
      }else{
        // Only when the feed answered without this product: a 403/429 must keep the last feed price, not the old broker one.
        // A coin the feed dropped follows the broker price again on the next sync.
        const releaseToBroker = item.type === 'crypto' && !failed ? { price_source: 'broker' } : {};
        const missed = failed ? {} : missesAdd(item, 'priceMisses');
        if(item.page_bid && !failed){
          return { ...item,
            bid: parseFloat(item.page_bid),
            ...releaseToBroker,
            ...freshStamp,
            ...missed
          };
        }else{
          return { ...item, ...releaseToBroker, ...freshStamp, ...missed };
        }
      }
    });


    await mainListWriteChanges(before, mainListData);
    // For every product type: set in the stock loop only, a portfolio of certificates never showed an update time.
    if (allApiData.length) await storage.setItem('local:list_updated_at', new Date().toISOString());
    return allApiData.length > 0 || !failed;

  } catch (err) {
    // An abort on page leave is expected, not a failure.
    if ((err as any)?.name !== 'AbortError') console.error('getPriceData Failed to fetch price data:', err);
    return false;
  } finally {
    const idx = globalPriceState.controllers.indexOf(controller);
    if (idx !== -1) globalPriceState.controllers.splice(idx, 1);
  }
};

// True when new quotes arrived.
export const getUnderlyingPriceData = async (forceUpdate = false) => {
  if (isFeedBlocked()) return false;
  
  const controller = new AbortController();
  globalPriceState.controllers.push(controller);
  let mainListData:any = await storage.getItem('local:MAIN_LIST') || [];
  const before = mainListData;

  let priceUpdateDuration = await getPriceUpdateDuration();
  const currentDatetime = new Date().toISOString();
  const updateMinutes = priceUpdateDuration;
  const now = Date.now();
  const needsUpdate = (item: any) => isUnderlyingStale(item, updateMinutes, now, forceUpdate);

  const uisinList = [...new Set(mainListData.filter((item:any) => item.underlying_isin && needsUpdate(item))
    .map((item:any) => item.underlying_isin)
    .filter(Boolean))];
  
  const uisinChunks = chunkArray(uisinList, globalPriceState.chunkSize);
  let allApiData: any[] = [];
  let failed = false;

  try {
    for (const chunk of uisinChunks) {
      const uisinParam = chunk.join(',');
      const url = `${apiBaseUrl}price?uisin=${encodeURIComponent(uisinParam)}`;
      const apiData = await fetchChunk(url, controller.signal);
      if (apiData === ABORTED || apiData === UNREACHABLE) { failed = true; break; }
      if (!apiData) { failed = true; if (apiAuthFailed.value || isApiRateLimited()) break; continue; }
      
      if (apiData.status === 1 && apiData?.data?.length > 0) {
        allApiData = allApiData.concat(apiData.data);
      }
    }
    
    const apiMap = Object.fromEntries(allApiData.map(product => [product.isin, product]));
    const freshStamp = failed ? {} : { underlyingPriceUpdatedAt: currentDatetime };

    mainListData = mainListData.map((item:any) => {
      const extraData = apiMap[item.underlying_isin];
      if (extraData && Object.keys(extraData).length > 0) {
        let { bid, ask, timestamp, currency } = extraData;

        if (bid && ask) {
          bid = parseFloat(bid);
          ask = parseFloat(ask);
          return {
            ...item,
            underlying_price: (bid + ask) / 2,
            underlying_currency: currency || item.underlying_currency || '',
            underlyingPriceUpdatedAt: currentDatetime,
            ...missesReset(item, 'underlyingPriceMisses'),
            underlying_timestamp: timestamp
          };
        }else{
           return { ...item, ...freshStamp, ...(failed ? {} : missesAdd(item, 'underlyingPriceMisses')) };
        }
      }
      // Asked but unknown to the feed: stamp and count it, or it costs a lookup on every tick (all weekend when closed).
      if (item.underlying_isin && needsUpdate(item)) return { ...item, ...freshStamp, ...(failed ? {} : missesAdd(item, 'underlyingPriceMisses')) };
      return item;
    });
    await mainListWriteChanges(before, mainListData);
    return allApiData.length > 0;
  } catch (err) {
    if ((err as any)?.name !== 'AbortError') console.error('getUnderlyingPriceData Failed to fetch underlying price data:', err);
    return false;
  } finally {
    const idx = globalPriceState.controllers.indexOf(controller);
    if (idx !== -1) globalPriceState.controllers.splice(idx, 1);
  }
};

export const getCurrencyRate = async (forceUpdate = false) => {
  if (isFeedBlocked()) return;
  
  const controller = new AbortController();
  globalPriceState.controllers.push(controller);
  let mainListData:any = await storage.getItem('local:MAIN_LIST') || [];
  const before = mainListData;

  let priceUpdateDuration = await getPriceUpdateDuration();
  const currentDatetime = new Date().toISOString();
  const updateMinutes = priceUpdateDuration;
  const now = Date.now();
  const needsUpdate = (item: any) => isRateStale(item, updateMinutes, now, forceUpdate);

  const currencyList = [...new Set(mainListData
    .filter((item:any) => item.currency && needsUpdate(item))
    .map((item:any) => item.currency)
    .filter(Boolean))];

  const currencyChunks = chunkArray(currencyList, globalPriceState.chunkSize);
  let allApiData: any[] = [];
  let failed = false;

  try {
    for (const chunk of currencyChunks) {
      const currencyParam = chunk.join(',');
      const url = `${apiBaseUrl}price?currencies=${encodeURIComponent(currencyParam)}`;
      const apiData = await fetchChunk(url, controller.signal);
      if (apiData === ABORTED || apiData === UNREACHABLE) { failed = true; break; }
      if (!apiData) { failed = true; if (apiAuthFailed.value || isApiRateLimited()) break; continue; }

      if (apiData.status === 1 && apiData?.data?.length > 0) {
        allApiData = allApiData.concat(apiData.data);
      }
    }
    
    const currencyMap = Object.fromEntries(allApiData.map(currency => [currency.currencyID, currency]));
    const freshStamp = failed ? {} : { currencyRateUpdatedAt: currentDatetime };
    mainListData = mainListData.map((item:any) => {
      const currencyData = currencyMap[item.currency];
      
      if (currencyData && Object.keys(currencyData).length > 0) {
        let bid = parseFloat(currencyData.bid);
        if (isNaN(bid)) bid = 1;
        return {
          ...item,
          currency_rate: bid,
          currencyRateUpdatedAt: currentDatetime,
          ...missesReset(item, 'currencyRateMisses')
        };
      }else if(!needsUpdate(item)){
        return item;
      }else {
        let currencyRate = item.currency_rate || 1;
        return {
          ...item,
          currency_rate: currencyRate,
          ...freshStamp,
          ...(failed || !item.currency ? {} : missesAdd(item, 'currencyRateMisses'))
        };
      }
    });

    await mainListWriteChanges(before, mainListData);
  } catch (err) {
    if ((err as any)?.name !== 'AbortError') console.error('getCurrencyRate Failed to fetch currency rates:', err);
  } finally {
    const idx = globalPriceState.controllers.indexOf(controller);
    if (idx !== -1) globalPriceState.controllers.splice(idx, 1);
  }
};


function getQuantoLabel(currency:any, quanto:any) {
  if (currency === 'EUR') {
    return 'yes';
  } else if (currency !== 'EUR' && quanto === true) {
    return 'yes';
  } else {
    return 'no';
  }
}

export const calculateLatestMainListData = async (isPriceReload = false) => {
  const currentData = (await storage.getItem('local:MAIN_LIST') as any[]) || [];
  
  const flatexData = (await storage.getItem('local:KONTO_FLATEX') as any[]) || [];
  const consorsBank = (await storage.getItem('local:consorsBank') as any[]) || [];
  const smartBrokerData = (await storage.getItem('local:SMART_BROKER_PLUS') as any[]) || [];
  const wikifolioData = (await storage.getItem('local:WIKIFOLIO') as any[]) || [];
  const justtradeData = (await storage.getItem('local:JUSTTRADE') as any[]) || [];
  const scalableData = (await storage.getItem('local:SCALABLE') as any[]) || [];
  const newStockData = [...flatexData, ...consorsBank, ...smartBrokerData, ...wikifolioData, ...justtradeData, ...scalableData];
  if (!newStockData || newStockData.length === 0) {
    return false;
  }
  
  let mergedData: any[] = [];
  if (currentData.length === 0) {
    mergedData.push(...newStockData);
  } else {
    mergedData = [];
    // Derived, not hardcoded: a hand-kept broker list drifted from the payload names and dropped Cash rows.
    const cashAccounts = new Set(
      [...currentData, ...newStockData]
        .filter((item: any) => item.stock_name === "Cash")
        .map((item: any) => accountKeyOf(item))
    );

    cashAccounts.forEach(accountKey => {
      const newCash = newStockData.find(item => item.stock_name === "Cash" 
        && accountKeyOf(item) === accountKey);

      if (newCash) {
        mergedData.push(newCash);
      } else {
        const oldCash = currentData.find(
          item => item.stock_name === "Cash" && accountKeyOf(item) === accountKey
        );
        if (oldCash) mergedData.push(oldCash);
      }
    });

    newStockData.forEach(newItem => {
     

      if (newItem.stock_name !== "Cash") {
        //wkn for all and isin for wikifolio
        const existingItem = currentData.find(
          item => item.broker === newItem.broker
          && item.account_id === newItem.account_id
          && accountSameDepot(item, newItem)
          && (item.wkn === newItem.wkn || item.isin === newItem.wkn)
        );
        
        if (existingItem) {
          const allowedFields = [
            'stocks_owned', 'total_entry_value',
            'profit_loss_price','profit_loss_percentage',
            'page_timestamp',
            'currency_rate',
            'purchase_date', 'purchase_dates'
          ];
          
          // Crypto keeps the broker bid only until the feed prices the coin; page_bid stays the fallback.
          const brokerPricedCrypto = newItem.type === 'crypto' && existingItem.price_source !== 'feed';
          const filteredNewItem = Object.fromEntries(
            Object.entries(newItem).filter(([key]) => allowedFields.includes(key)
              || (newItem.type === 'crypto' && (key === 'type' || key === 'page_bid'))
              || (brokerPricedCrypto && key === 'bid'))
          );
          // Once the feed delivered a rate, the broker's scraped one is older.
          if (existingItem.currencyRateUpdatedAt) delete filteredNewItem.currency_rate;

          const merged = {...existingItem, ...filteredNewItem};
          mergedData.push(merged);
        } else {
          mergedData.push(newItem);
        }
      }
    });

  }


  let mainListData = mergedData;
  //add calculation to direct fields
   mainListData = mainListData.map(item => {
    let strike = parseFloat(item.strike) || 0;
    let itemCap = parseFloat(item.cap) || 0;
    
    
    let bid = parseFloat(item.bid) || 0;
    let stocks_owned = item.stocks_owned;
    // underlying quote converted to the product currency, comparable with cap/strike
    let comparableUnderlying = getComparableUnderlyingPrice(item);
    let ratio = parseFloat(item.ratio) || 1;
    let barrier_knockout = parseFloat(item.knockout) || 0;

    let bonusLevel = 0;
    let cap_strike = parseFloat(item.strike ? item.strike : item.cap) || 0;
    // Cap/Strike shows the strike; only the yield uses the capped payout (cap - strike showed as a 500 "strike").
    let payout = cap_strike;
    switch (item.type) {
      // Warrants pay intrinsic value, same as calculateFutureTotalValue; the strike itself gave a 1900% "return".
      case 'put':
        payout = Math.max(strike - comparableUnderlying, 0);
        break;
      case 'call':
        payout = Math.max(comparableUnderlying - strike, 0);
        break;
      case 'discountPut':
        // Put pays out below strike; sharing the call branch gave cap - strike, a negative payout.
        if (comparableUnderlying <= itemCap) {
          payout = strike - itemCap;
        } else if (comparableUnderlying < strike) {
          payout = strike - comparableUnderlying;
        } else {
          payout = 0;
        }
        cap_strike = strike;
        break;
      case 'discountCall':
        if (comparableUnderlying > itemCap) {
          payout = itemCap - strike;
        } else if (comparableUnderlying >= strike) {
          payout = comparableUnderlying - strike;
        } else {
          payout = 0;
        }
        cap_strike = strike;
        break;
      case 'cappedBonusCertificate':
        barrier_knockout = strike;
        cap_strike = itemCap;
        payout = itemCap;
        bonusLevel = itemCap;
        break;
    }


    //calculation
    let total_value = item.stock_name === 'Cash' ? item.total_entry_value: (bid * stocks_owned) || 0;
    
    //Future total value
    
    let FX_rate = item.currency_rate || 1;
    let future_total_value = calculateFutureTotalValue(item);
    
    
    let profit_loss_price = total_value - item.total_entry_value;
    // Zero entry or value (bid not loaded, free position) gave Infinity, rendered as 'Infinity,undefined'.
    let profit_loss_percentage = item.total_entry_value ? ((total_value / item.total_entry_value) - 1) * 100 : 0;

    let profit_loss_target = future_total_value - total_value;
    let profit_loss_target_pa = total_value ? (profit_loss_target / total_value) * 100 : 0;


    switch (item.type) {
      case 'indexcertificate':
        profit_loss_target = 0;
        profit_loss_target = 0;
        break;
    }


    // cap/strike is in the product currency; convert it to EUR unless the product
    // is EUR or quanto (quanto pays the cap amount 1:1 in EUR)
    let capInPortfolioCurrency = (item.currency && item.currency !== 'EUR' && !item.quanto) ? payout / FX_rate : payout;
    // Only underlying-driven payouts may be 0 (worthless = -100%); elsewhere 0 means no cap/strike, not a loss.
    const payoutKnown = payout > 0 || (UNDERLYING_PAYOUT_TYPES.includes(item.type) && comparableUnderlying > 0);
    let sideways_return = payoutKnown && bid && ratio ? ((capInPortfolioCurrency / bid * ratio) - 1) * 100 : 0;
    switch (item.type) {
      case 'openEndTurboShort':
      case 'openEndTurboLong':
        sideways_return = 0;
        break;
    }
    
    // undefined, not 0, when there is no level: 0 is a real value (underlying exactly on the cap) and must show as 0,00.
    let distance_to_the_cap: any = cap_strike && comparableUnderlying > 0 ? ((cap_strike - comparableUnderlying) / comparableUnderlying) * 100 : undefined;
    // Same guard as above: before the underlying quote arrives these divided by zero.
    if (comparableUnderlying > 0) {
      switch (item.type) {
        case 'cappedBonusCertificate':
          distance_to_the_cap = strike ? ((strike - comparableUnderlying) / comparableUnderlying) * 100 : undefined;
          break;
        case 'reverseCappedBonusCertificate':
          distance_to_the_cap = barrier_knockout ? ((barrier_knockout - comparableUnderlying) / comparableUnderlying) * 100 : undefined;
          break;
      }
    }

    // Kept apart from distance_to_the_cap (merges cap and barrier into one column) so alarms skip products without the level.
    let dc_dist_cap: any = undefined;
    let dc_dist_barrier: any = undefined;
    if (comparableUnderlying > 0) {
      switch (item.type) {
        case 'discountCertificate':
          if (itemCap) dc_dist_cap = (itemCap / comparableUnderlying - 1) * 100;
          break;
        case 'cappedBonusCertificate':
          if (itemCap) dc_dist_cap = (itemCap / comparableUnderlying - 1) * 100;
          if (strike) dc_dist_barrier = (strike / comparableUnderlying - 1) * 100;
          break;
        case 'reverseCappedBonusCertificate':
          if (itemCap) dc_dist_cap = (itemCap / comparableUnderlying - 1) * 100;
          if (barrier_knockout) dc_dist_barrier = (barrier_knockout / comparableUnderlying - 1) * 100;
          break;
      }
    }

    let  daysUntilValuation = 0;
    let daysUntilPayout = 0;
    if (item.valuation_date) {
      const msInOneDay = 86_400_000;
      // round, not floor: across a DST switch local midnights are 23 or 25 h apart
      daysUntilValuation = Math.round(
        (new Date(item.valuation_date).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / msInOneDay
      );
      // The customer is paid out 7 days after Bewertungstag, so yields run to payout; Black-Scholes keeps the real expiry.
      daysUntilPayout = daysUntilValuation + PAYOUT_LAG_DAYS;
    }

    //sideways Return PA
    let sideways_return_pa = 0;
    // A 0 future value counts only once the underlying quote is in, else every load flashes -100%.
    if(item.valuation_date && (future_total_value > 0 || (future_total_value === 0 && comparableUnderlying > 0))){
      let startAmount = total_value;
      let endAmount = future_total_value;
      if (startAmount <= 0 || daysUntilPayout <= 0) {
        sideways_return_pa = 0
      }else{
        let annualizedReturn = Math.pow(endAmount / startAmount, 365 / daysUntilPayout) - 1;
        sideways_return_pa = (annualizedReturn * 100);
      }
      
    }

    
    let profit_loss_target_per_day = 0;
    //profit_loss_target_per_day
    if(profit_loss_target && daysUntilPayout>0){
      profit_loss_target_per_day = profit_loss_target / daysUntilPayout;
    }

    //Holding time and yield p.a. since purchase
    let days_since_purchase:any = undefined;
    let yield_pa_since_purchase:any = undefined;
    if (item.purchase_date && item.stock_name !== 'Cash') {
      days_since_purchase = Math.floor(
        (new Date().setHours(0, 0, 0, 0) - new Date(item.purchase_date).setHours(0, 0, 0, 0)) / 86_400_000
      );
      // Day 0 would divide by zero, so a same-day buy has no p.a. yield yet.
      if (days_since_purchase > 0 && item.total_entry_value > 0 && total_value > 0) {
        yield_pa_since_purchase = (Math.pow(total_value / item.total_entry_value, 365 / days_since_purchase) - 1) * 100;
      }
    }
    
    
    let capDisco = 0;
    switch (item.type) {
      case 'discountPut':
      case 'discountCall':
      case 'reverseCappedBonusCertificate':
        capDisco = itemCap;
        break;
      default:
        capDisco = 0;
    }

    //Implied Volatility
    const bs = new BlackScholes();
    let impliedVolatility = 0;

    switch (item.type) {
      case 'call':
      case 'put':
        const bsPrice = bid/ratio;
        const bsRate = 0.03;
        const bsStrike = strike;
        const bsTime = daysUntilValuation / 365;
        const bsUnderlying = item.underlying_price;

        const sigma = bs.sigma({
          price: bsPrice,
          rate: bsRate,
          strike: bsStrike,
          time: bsTime,
          type: item.type,
          underlying: bsUnderlying,
        });
        impliedVolatility = sigma ? sigma * 100 : 0;
        break;
      default:
        impliedVolatility = 0;
    }


    const newFields = {
      total_value: total_value,
      profit_loss_price: profit_loss_price,
      profit_loss_percentage: profit_loss_percentage,
      future_total_value: future_total_value,
      distance_to_the_cap: distance_to_the_cap,
      sideways_return: sideways_return,
      sideways_return_pa: sideways_return_pa,
      cap_strike: cap_strike,
      cap_disco_os: capDisco,
      quanto2: getQuantoLabel(item.currency,item.quanto),
      profit_loss_target: profit_loss_target,
      profit_loss_target_pa: profit_loss_target_pa,
      barrier_knockout: barrier_knockout,
      profit_loss_target_per_day: profit_loss_target_per_day,
      implied_volatility: impliedVolatility ? impliedVolatility : item.implied_volatility,
      bonus_level: bonusLevel,
      // Set even when undefined so a stale value never survives the spread; undefined also sorts last like purchase_date.
      days_since_purchase: days_since_purchase,
      yield_pa_since_purchase: yield_pa_since_purchase,
      dc_dist_cap: dc_dist_cap,
      dc_dist_barrier: dc_dist_barrier,
    };
    return newFields ? { ...item, ...newFields } : item;
  });

  //new field based on total
  // Summed once, not per row; a zero total stored the string 'NaN'.
  const total = mainListData.reduce((acc, val) => acc + Number(val.total_value), 0);
  mainListData = mainListData.map(item => {
    let position_percentage = total ? ((item.total_value / total) * 100).toFixed(2) : '0.00';
    const newFields = {
      position_percentage: position_percentage,
    };
    return newFields ? { ...item, ...newFields } : item;
  });

  const clonedData = deepCloneReactiveData(mainListData);
  await storage.setItem('local:MAIN_LIST',clonedData);
  // Only network passes stamp: the background checks alerts on this, never on a cached-price paint.
  if (isPriceReload) await storage.setItem('local:PRICES_UPDATED_AT', Date.now());
  return true;
};

