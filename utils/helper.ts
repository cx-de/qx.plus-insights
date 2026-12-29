import { ref } from 'vue';
import { browser, storage } from '#imports';
import {useI18n} from "vue-i18n";
import { API_BASE_URL, PORTAL_URL } from './constants';
import { isMarketHoliday } from './market-holidays-utils';

export const apiBaseUrl = API_BASE_URL;
export const portalUrl = PORTAL_URL;
export const apiKey = ref('');
export const apiAuthFailed = ref(false);
// Why the key was last refused, so the UI and support can say more than "not accepted".
export const apiAuthReason = ref<any>(null);
export const apiKeyLoaded = ref(false);
export const apiRateLimit = ref<any>(null);

export const isApiRateLimited = () => !!apiRateLimit.value && Date.now() < apiRateLimit.value.until;

export const getApiKey = async (force = false) => {
  if (apiKey.value === '' || force) {
    const key = await storage.getItem<string>('local:api_key')
    apiKey.value = key ?? ''
  }
  // Re-read every call: another context may have latched the key dead since we last looked.
  apiAuthFailed.value = (await storage.getItem('local:api_auth_failed')) === true
  apiAuthReason.value = await storage.getItem('local:api_auth_reason') ?? null;
  // A latch that never re-checks turned one night-time 401 into a dead dashboard every morning.
  if (apiAuthFailed.value && apiKey.value && await authCooldownPassed()) await confirmApiAuthFailed();
  // Shared across windows: a limit hit in the popup must also hold back the dashboard.
  const rateLimit:any = await storage.getItem('local:api_rate_limit');
  apiRateLimit.value = rateLimit && Date.now() < rateLimit.until ? rateLimit : null;
  apiKeyLoaded.value = true
}

export const setApiAuthFailed = async (failed:any) => {
  apiAuthFailed.value = failed;
  await storage.setItem('local:api_auth_failed', failed);
  if (failed) {
    // Each confirmed rejection stretches the next re-check, so a truly dead key stops costing requests.
    const count:any = await storage.getItem('local:api_auth_fail_count') || 0;
    await storage.setItem('local:api_auth_fail_count', count + 1);
    await storage.setItem('local:api_auth_failed_at', Date.now());
  } else {
    await storage.setItem('local:api_auth_fail_count', 0);
    // An accepted or replaced key makes the old reason a lie; a 402 is stored again by the caller.
    await setApiAuthReason(null);
  }
}

const setApiAuthReason = async (reason:any) => {
  apiAuthReason.value = reason;
  if (reason) await storage.setItem('local:api_auth_reason', reason);
  else await storage.removeItem('local:api_auth_reason');
}

const parseJson = (text:any) => { try { return JSON.parse(text); } catch { /* WAF/CDN page, not an API reply */ return null; } };

// 401, 402 and a suspended account's 403 come without an error code; a non-JSON 403 is a proxy page and says nothing.
const authReasonFrom = (status:number, body:any) => ({
  status,
  code: typeof body?.error === 'string' && body.error ? body.error.slice(0, 40)
    : status === 401 ? 'invalid_key' : status === 402 ? 'inactive' : body && typeof body === 'object' ? 'suspended' : 'unknown',
  expired_at: typeof body?.expired_at === 'string' ? body.expired_at.slice(0, 40) : null,
  message: typeof body?.message === 'string' ? body.message.slice(0, 300) : '',
  at: Date.now(),
});

// Locale key stem per code; anything unlisted keeps the generic rejected-key copy.
const AUTH_REASON_KINDS:any = {
  invalid_key: 'invalid', unauthorized: 'invalid', key_expired: 'expired', key_revoked: 'revoked', key_converted: 'revoked',
  suspended: 'suspended', payment_failed: 'payment', inactive: 'inactive', plan_not_allowed: 'plan',
};
export const apiAuthReasonKind = (reason:any) => AUTH_REASON_KINDS[reason?.code] || '';

// Sentence plus what to do next, or '' when the reason is unknown and the caller shows its generic copy.
export const apiAuthReasonText = (reason:any, t:any, locale:string) => {
  const kind = apiAuthReasonKind(reason);
  if (!kind) return '';
  const at = reason?.expired_at ? new Date(reason.expired_at) : null;
  // Keys expire at the end of a Berlin day: shown in the user's zone, 23:59 Berlin would read as the next day further east.
  const date = at && !Number.isNaN(at.getTime()) ? at.toLocaleDateString(locale, { dateStyle: 'medium', timeZone: 'Europe/Berlin' }) : '';
  const sentence = kind === 'expired' && !date ? t('key_reason_expired_undated') : t(`key_reason_${kind}`, { date });
  return `${sentence} ${t(`key_reason_${kind}_hint`)}`;
}

// Billing fixes these; the others need a new key or support.
export const apiAuthReasonNeedsBilling = (reason:any) => ['expired', 'payment', 'inactive', 'plan'].includes(apiAuthReasonKind(reason));

// Lets the server log tell an outdated build apart from a dead key.
const clientVersion = () => {
  try { return browser.runtime.getManifest()?.version ?? ''; } catch { /* orphaned after an extension reload; the header is optional */ return ''; }
};
const keyHeaders = (key:any) => ({ 'X-Api-Key': key, 'X-Client-Version': clientVersion() });

// Last non-auth feed failure, in memory only: status and path, never the query, which holds the holdings.
let lastFeedError:any = null;

const AUTH_COOLDOWN_MINUTES = [5, 15, 30, 60];

const authCooldownPassed = async () => {
  // Latches from before the timestamp existed read as 0, so they get re-checked straight away.
  const failedAt:any = await storage.getItem('local:api_auth_failed_at') || 0;
  const count:any = await storage.getItem('local:api_auth_fail_count') || 1;
  const minutes = AUTH_COOLDOWN_MINUTES[Math.min(count, AUTH_COOLDOWN_MINUTES.length) - 1]!;
  return Date.now() - failedAt >= minutes * 60_000;
}

// rejected: true/false, null = no verdict; unlike sendTestApi, offline must not count as either.
const probeKey = async () => {
  try {
    // Page mounts await getApiKey, so a hung probe would freeze the dashboard.
    // /validate is DB-only: /price 403s outside service hours, which latched good keys dead overnight.
    const res = await fetch(`${apiBaseUrl}validate`, { headers: keyHeaders(apiKey.value), signal: AbortSignal.timeout(10_000) });
    const rejected = res.status === 401 || res.status === 403;
    // 402 stays a live key, as before, but its reason is still kept for the banner and support.
    const reason = rejected || res.status === 402 ? authReasonFrom(res.status, parseJson(await res.text().catch(() => /* reason is optional */ ''))) : null;
    return { rejected, reason };
  } catch (err) {
    /* offline or timed out says nothing about the key, so the caller keeps its state */
    console.error('probeKey error:', err);
    return { rejected: null, reason: null };
  }
}

let authProbe:any = null;

// Shared promise: every chunk of one refresh can 401 together, and they need one probe, not twenty.
const confirmApiAuthFailed = async () => {
  if (!authProbe) {
    authProbe = (async () => {
      const { rejected, reason } = await probeKey();
      if (rejected === null) {
        // No verdict: keep the current state, but restart the wait so the next check isn't instant.
        if (apiAuthFailed.value) await storage.setItem('local:api_auth_failed_at', Date.now());
        return apiAuthFailed.value;
      }
      await setApiAuthFailed(rejected);
      if (reason) await setApiAuthReason(reason);
      return rejected;
    })().finally(() => { authProbe = null; });
  }
  return authProbe;
}

// Path only: the query carries the user's holdings.
const feedPath = (url:any) => { try { return new URL(url).pathname; } catch { /* unparsable URL, log nothing of it */ return ''; } };

// Returns null on failure so callers can tell a failed fetch from a genuinely empty one.
export const fetchFeed = async (url:any, signal?:any, opts:any = {}) => {
  // Every later chunk would be refused too, and each refusal still counts against the quota.
  if (isApiRateLimited()) return null;

  // Header, never ?apikey=: a query string lands in server and proxy access logs, and the API rejects it.
  const init:any = { headers: keyHeaders(apiKey.value) };
  if (signal) init.signal = signal;
  const res = await fetch(url, init);

  if (res.status === 429) {
    const body = await res.json().catch(() => /* limit still applies without a readable body */ ({}));
    await setApiRateLimit(body);
    return null;
  }

  if (res.status === 401 || res.status === 403) {
    // The body tells a JSON "invalid key" apart from a WAF/CDN block page.
    const body = await res.text().catch(() => /* body is diagnostics only */ '');
    console.error('fetchFeed auth error:', res.status, feedPath(url), body.slice(0, 200));
    // Outside service hours says nothing about the key; probing it here latched good keys dead overnight.
    if (res.status === 403 && body.includes('"service_window_closed"')) return null;
    // One 401/403 can be a server blip; a second request decides before prices stop.
    const rejected = await confirmApiAuthFailed();
    if (!rejected) console.error('fetchFeed transient auth error:', res.status);
    // A probe without a verdict: this reply beats no reason and a stale 402, which never latches the key itself.
    else if (!apiAuthReason.value || apiAuthReason.value.status !== res.status) await setApiAuthReason(authReasonFrom(res.status, parseJson(body)));
    return null;
  }

  if (!res.ok) {
    const body = await res.json().catch(() => /* non-JSON error page, nothing to inspect */ null);
    if (isLimitReply(body)) {
      await setApiRateLimit(body);
      return null;
    }
    // A range with no trading days (holiday, not yet issued) is an answer; treated as a failure it was asked again daily.
    if (opts.emptyOnNotFound && res.status === 404 && body?.error === 'not_found') {
      return { status: 1, data: [] };
    }
    if (res.status === 402) await setApiAuthReason(authReasonFrom(402, body));
    else lastFeedError = { status: res.status, path: feedPath(url).slice(0, 100), at: Date.now() };
    console.error('fetchFeed non-OK:', res.status, feedPath(url));
    return null;
  }

  // A paid-up subscription serves again, so the payment notice must go.
  if (apiAuthReason.value?.status === 402) await setApiAuthReason(null);
  const data = await res.json();
  // Checked on 200 too: the limit reply's status code is not guaranteed to be 429.
  if (isLimitReply(data)) {
    await setApiRateLimit(data);
    return null;
  }
  return data;
}

const isLimitReply = (body:any) => body?.error === 'rate_limited' || body?.error === 'daily_limit_reached';

const setApiRateLimit = async (body:any) => {
  console.error('fetchFeed rate limited:', body?.message);
  // The daily limit lasts until midnight Berlin time; worded as the window limit it read "per 300s" with hours counted in seconds.
  const daily = body?.error === 'daily_limit_reached';
  apiRateLimit.value = {
    until: Date.now() + (Number(body?.retry_after) > 0 ? Number(body.retry_after) : 60) * 1000,
    daily,
    limit: (daily ? body?.daily_limit : body?.limit) ?? '',
    used: (daily ? body?.daily_used : body?.used) ?? '',
    window: body?.window_seconds ?? 60,
    message: body?.message ?? '',
  };
  await storage.setItem('local:api_rate_limit', apiRateLimit.value);
}

// Local clock time the limit ends, for the daily notice ("Prices resume at 00:00").
export const apiRateLimitResumeTime = (locale?:string) =>
  apiRateLimit.value ? new Date(apiRateLimit.value.until).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }) : '';

// Whole seconds left, for banners and toasts.
export const apiRateLimitSecondsLeft = () =>
  apiRateLimit.value ? Math.max(0, Math.ceil((apiRateLimit.value.until - Date.now()) / 1000)) : 0;

// Scrapers have emitted "Cash", "cash" and "Cash " over time, so a strict === would
// misclassify rows. Takes the row, not the name, to keep call sites honest.
export const isCashRow = (item:any)=> {
  const name = item?.stock_name;
  return typeof name === 'string' && name.trim().toLowerCase() === 'cash';
}

// Anything interpolated into innerHTML/v-html must go through this, or a crafted name becomes markup.
export const escapeHtml = (value:any) => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

// Pause an async function, e.g. to let a broker page finish rendering.
export const sleep = (ms:number) => new Promise((resolve) => setTimeout(resolve, ms));

// UTC date as YYYY-MM-DD, the key format of every daily snapshot in storage.
export const todayIso = () => new Date().toISOString().slice(0, 10);

export type ThemeChoice = 'light' | 'dark' | 'system';

// No stored choice, or an unknown one from an old or edited backup, follows the OS.
export const themeStored = (): ThemeChoice => {
  const stored = localStorage.getItem('theme');
  return stored === 'light' || stored === 'dark' ? stored : 'system';
};

// 'system' resolves at apply time, so an OS switch needs no stored change.
// color-scheme makes scrollbars and native form controls match the page.
export const applyTheme = (themeName: ThemeChoice = themeStored()) => {
  const dark = themeName === 'dark' || (themeName === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
};

export const germanToNumer = (germanAmount:any)=> {
  // Remove the thousands separator (.)
  const cleanedAmount = germanAmount.replace(/\./g, '');
  // Replace the decimal separator (,) with a period (.)
  const floatAmount = cleanedAmount.replace(',', '.');
  // Convert to float
  return parseFloat(floatAmount);
}

// Parses a date-only German string (DD.MM.YYYY or DD.MM.YY) into a local-midnight
// ISO-ish string, e.g. "03.05.2021" -> "2021-05-03T00:00:00".
// Deliberately separate from parseStockTimestamp() in kontoFlatex-utils.ts, which
// handles intraday quote timestamps (HH:MM / "Gestern / HH:MM" / DD.MM.YY / HH:MM).
// Returns null when the input isn't a valid date.
export const parseGermanDateOnly = (input: any): string | null => {
  if (input === null || input === undefined) return null;

  // Webcore table cells routinely contain &nbsp; — normalise before matching.
  const cleaned = String(input).replace(/ /g, ' ').trim();
  if (!cleaned || cleaned === '-') return null;

  const match = cleaned.match(/^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})$/);
  if (!match) {
    return null;
  }

  const day = Number(match[1]);
  const month = Number(match[2]);
  const rawYear = Number(match[3]);
  // Same two-digit-year convention as parseStockTimestamp()
  const year = match[3]!.length === 2 ? (rawYear < 50 ? 2000 + rawYear : 1900 + rawYear) : rawYear;

  const date = new Date(year, month - 1, day);
  // Round-trip check rejects impossible dates like 30.02.2021
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }

  const pad = (n:any) => String(n).padStart(2, '0');
  // No trailing "Z": local midnight, so formatDate() can't shift it to the previous day.
  return `${year}-${pad(month)}-${pad(day)}T00:00:00`;
}

export const numberToGerman = (floatValue:any, isInt = false, decimalPoints?:any) => {
  // isFinite, not isNaN: Infinity rendered as 'Infinity,undefined'.
  if (floatValue === null || floatValue === undefined || !Number.isFinite(Number(floatValue))) {
    return '';
  }

  // Parse the input value to a float
  floatValue = parseFloat(floatValue);

  // Amounts, percentages and totals are 2 decimals; unit prices go through unitPriceToGerman.
  decimalPoints ??= 2;

  const floatString = isInt ? floatValue.toFixed(0) : floatValue.toFixed(decimalPoints);
  
  
  const [integerPart, decimalPart] = floatString.split('.');
  // Format the integer part with periods as thousands separators
  const formattedIntegerPart = integerPart.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return isInt ? formattedIntegerPart : `${formattedIntegerPart},${decimalPart}`;
}

// Crypto trades in fractions down to 1 satoshi (8 decimals); trailing zeros dropped so 0,001 BTC reads as such.
const formatCryptoQuantity = (value:any) => numberToGerman(value, false, 8).replace(/,?0+$/, '');

// Pieces are whole numbers except for crypto.
export const formatQuantity = (value:any, type?:string) =>
  type === 'crypto' ? formatCryptoQuantity(value) : numberToGerman(value, true);

// Stocks, ETFs and funds quote in cents; only derivatives trade in sub-cent steps below 5 €.
const CENT_QUOTED_TYPES = ['stock', 'exchangeTradedFund', 'fund'];
export const unitPriceToGerman = (value:any, type?:string) =>
  numberToGerman(value, false, type && !CENT_QUOTED_TYPES.includes(type) && Math.abs(Number(value)) < 5 ? 4 : 2);

// Ratios like 0,0001 or 1,10463 lost digits at 2 decimals; show every significant one.
export const formatRatio = (value:any) =>
  numberToGerman(value, false, 10).replace(/,?0+$/, '');

// Broker product labels (German/English, singular/plural, any case) to the row types the dashboard knows.
// Without a feed subscription this is the only type a row gets, so ETFs, funds and bonds must not land in 'certificate'.
// Unrecognised labels return `fallback`: some scrapers keep the raw broker label, others use 'certificate'.
// First match wins, so the order matters: "Aktien-ETF" is an ETF, "Aktienfonds" and "Rentenfonds" are funds,
// and "Aktienanleihe" (a reverse convertible) matches nothing and stays a derivative.
const PRODUCT_TYPE_PATTERNS: [RegExp, string][] = [
  [/\b(etf|etc|etn|etp)s?\b|^exchange[- ]traded/i, 'exchangeTradedFund'],
  [/fonds|\bfunds?\b/i, 'fund'],
  [/^(anleihen?|bonds?|renten(papiere?)?|schuldverschreibung(en)?)\b/i, 'bond'],
  [/^(aktien?|stocks?|shares?|equit(y|ies))\b(?![-\w])/i, 'stock'],
  [/^(zertifikate?|certificates?)\b/i, 'certificate'],
];
export const productTypeFromLabel = (label: unknown, fallback = 'certificate'): string => {
  const text = String(label ?? '').trim();
  if (!text) return '';
  return PRODUCT_TYPE_PATTERNS.find(([pattern]) => pattern.test(text))?.[1] ?? fallback;
};

// Peers and other derivative-only feed data exist for everything except these.
// Separate from CENT_QUOTED_TYPES: bonds are not derivatives but quote in percent.
const NON_DERIVATIVE_TYPES = ['stock', 'exchangeTradedFund', 'fund', 'bond', 'crypto'];

// A row without a type is not treated as a derivative.
export const isDerivativeType = (type?:string) => !!type && !NON_DERIVATIVE_TYPES.includes(type);

// No products/peers data for these. Crypto is priced by symbol (price?wkn=BTC, mapped by the backend) and converted from USD.
export const isFeedExcludedType = (type?:string) => type === 'crypto';

// EUR lines carry rate 1; only a rate that differs at 4 decimals is worth a cell.
export const currencyRateText = (rate:any) => numberToGerman(rate, false, 4) === numberToGerman(1, false, 4) ? '' : numberToGerman(rate, false, 4);


export const sendTelegramMessage = async (token:any, channelId:any, message:any) => {
  if(!token || !channelId){
    return false;
  }

  const url = `https://api.telegram.org/bot${token}/sendMessage`;
  const payload = {
    chat_id: channelId,
    text: message,
    parse_mode: 'HTML', // optional: use 'Markdown' or 'HTML' formatting
    disable_web_page_preview: true,
  };

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const result = await response.json();

    if (!result.ok) {
      throw new Error(`Telegram Error: ${result.description}`);
    }
    return result;
  } catch (error) {
    // Description only, never the URL: it carries the bot token.
    console.error('sendTelegramMessage error:', (error as Error)?.message);
    return null;
  }
};

export const sendTestApi = async (token:any) => {
  try {
    // /validate checks the key in the DB only: no quota spent, no service-window 403 at night.
    const response = await fetch(`${apiBaseUrl}validate`, {
      headers: keyHeaders(token),
      signal: AbortSignal.timeout(10_000),
    });

    // A 401 body still parses as JSON — trusting the payload alone reported dead keys as valid.
    if (!response.ok) {
      console.error('sendTestApi rejected:', response.status);
      return false;
    }

    const result = await response.json().catch(() => null);
    return result?.success === true;
  } catch (error) {
    return false;
  }
};

// Not via fetchFeed: a 401 here is shown in Settings, it must not latch apiAuthFailed and stop price polling.
export const fetchApiUsage = async (token:any) => {
  try {
    const response = await fetch(`${apiBaseUrl}usage`, {
      headers: keyHeaders(token),
      signal: AbortSignal.timeout(10_000),
    });
    const result:any = await response.json().catch(() => null);

    if (!response.ok || result?.success !== true) {
      const auth = [401, 402, 403].includes(response.status);
      return { error: response.status, message: result?.message || '', reason: auth ? authReasonFrom(response.status, result) : null };
    }
    return result.data;
  } catch (error) {
    /* offline or timed out: null lets the panel offer a retry instead of blaming the key */
    console.error('fetchApiUsage error:', error);
    return null;
  }
};

// Relative to the feed base so the support endpoint always shares the API origin; the key is optional and only links the account.
// Privacy by default (GDPR Art. 25(2)): the screenshot is opt-in on every open and never remembered.
export const supportFormDefaults = () => ({ includeScreenshot: false, hideNumbers: true });

export const buildSupportForm = (fields:any, screenshot:Blob|null) => {
  const form = new FormData();
  form.append('message', fields.message);
  form.append('page_url', fields.page_url);
  form.append('client_version', fields.client_version);
  form.append('locale', fields.locale);
  if (fields.name !== undefined) form.append('name', fields.name);
  if (fields.email !== undefined) form.append('email', fields.email);
  form.append('diagnostics', supportDiagnostics(fields.client_version));
  if (screenshot) form.append('screenshot', screenshot, 'screenshot.jpg');
  return form;
};

// Key state for the ticket, bounded well under the server's 2000 chars: no key, no message text, no holdings.
const supportDiagnostics = (version:any) => {
  const reason = apiAuthReason.value;
  const iso = (at:any) => (Number.isFinite(at) ? new Date(at).toISOString() : null);
  return JSON.stringify({
    key_state: !apiKey.value ? 'none' : apiAuthFailed.value ? 'rejected' : 'ok',
    last_error: reason ? { status: reason.status, code: reason.code, expired_at: reason.expired_at ?? null, at: iso(reason.at) } : null,
    last_feed_error: lastFeedError ? { status: lastFeedError.status, path: lastFeedError.path, at: iso(lastFeedError.at) } : null,
    client_version: String(version ?? clientVersion()).slice(0, 40),
  });
};

export const sendSupportMessage = async (form:any) => {
  try {
    const headers:any = { Accept: 'application/json' };
    // Sent even when latched dead: the server still links an expired or revoked key's ticket, and support sees which key failed.
    if (apiKey.value) headers['X-Api-Key'] = apiKey.value;
    const response = await fetch(new URL('../support/extension', apiBaseUrl).toString(), {
      method: 'POST',
      headers,
      body: form,
      signal: AbortSignal.timeout(30_000),
    });
    const result:any = await response.json().catch(() => null);

    if (response.ok && result?.status === '1') {
      return { ok: true, reference: result.responseValue?.reference || '', errors: {} };
    }
    return { ok: false, status: response.status, message: result?.message || '', errors: result?.errors || {} };
  } catch (error) {
    /* offline or timed out: the dialog keeps the message so the user can retry */
    console.error('sendSupportMessage error:', error);
    return { ok: false, status: 0, message: '', errors: {} };
  }
};

export const deepCloneReactiveData = (data:any) => {
  return JSON.parse(JSON.stringify(toRaw(data)));
}


export const getLatestData = async () => {
  // Only the prompted broker is held back; the other three must keep merging.
  const frozenBrokers = await accountFrozenBrokers();

  const currentData = (await storage.getItem('local:MAIN_LIST') as any[]) || [];
  
  const flatexData:any = await storage.getItem('local:KONTO_FLATEX') || [];
  const consorsBank:any = await storage.getItem('local:consorsBank') || [];
  const smartBrokerData:any = await storage.getItem('local:SMART_BROKER_PLUS') || [];
  const wikifolioData:any = await storage.getItem('local:WIKIFOLIO') || [];
  const justtradeData:any = await storage.getItem('local:JUSTTRADE') || [];
  const scalableData:any = await storage.getItem('local:SCALABLE') || [];
  
  const newStockData = [...flatexData, ...consorsBank, ...smartBrokerData, ...wikifolioData, ...justtradeData, ...scalableData]
    .filter(item => !frozenBrokers.includes(item.broker));
  if (!newStockData) {
    return false;
  }

  let mergedData:any[] = [];

  // Case 1: First sync or current data empty
  if (currentData.length === 0) {
    mergedData = [...newStockData];
  } else {
    
    const allowedFields = [
      'stocks_owned',
      'buy_price',
      'total_entry_value',
      'profit_loss_price',
      'profit_loss_percentage',
      'page_bid',
      'page_timestamp', 'timestamp',
      'purchase_date', 'purchase_dates'
    ];

    const newDataMap = new Map(
      newStockData.filter(item => item.stock_name !== "Cash")
      .map(item => [accountPositionKey(item), item])
    );

    // An account missing from this scrape tells us nothing about its holdings.
    const scrapedAccounts = new Set(newStockData.map(item => accountKeyOf(item)));

    
    // Derived, not hardcoded: a hand-kept broker list drifted from the payload names and dropped Cash rows.
    const cashAccounts = new Set(
      [...currentData, ...newStockData]
        .filter(item => item.stock_name === "Cash")
        .map(item => accountKeyOf(item))
    );
   
    cashAccounts.forEach(accountKey => {
      const newCash = newStockData.find(
        item => item.stock_name === "Cash" && accountKeyOf(item) === accountKey
      );

      if (newCash) {
        const currentCash = currentData.find(
          item => item.stock_name === "Cash" && accountKeyOf(item) === accountKey
        );

        if (currentCash) {
          const mergedCash = {
            ...currentCash,
            ...Object.fromEntries(
              allowedFields
                .filter(k => k in newCash)
                .map(k => [k, newCash[k]])
            )
          };

          mergedData.push(mergedCash);
        } else {
          mergedData.push(newCash);
        }
      } else {
        // preserve old cash if broker existed previously
        const oldCash = currentData.find(
          item => item.stock_name === "Cash" && accountKeyOf(item) === accountKey
        );
        if (oldCash) mergedData.push(oldCash);
      }
    });

    
    // Handle updated and removed stocks
    for (const currentItem of currentData) {
      if (currentItem.stock_name === "Cash") continue;

      // Not scraped this cycle - a frozen, logged-out or simply absent account.
      // Without this its rows all look sold and the whole account disappears.
      if (!scrapedAccounts.has(accountKeyOf(currentItem))) {
        mergedData.push(currentItem);
        continue;
      }

      const key = accountPositionKey(currentItem);
      const newItem = newDataMap.get(key);
      if (newItem) {
        // Crypto keeps the broker bid only until the feed prices the coin; page_bid stays the fallback.
        const isCrypto = (newItem as any).type === 'crypto';
        const filteredFields = Object.fromEntries(
          Object.entries(newItem).filter(([key]) => allowedFields.includes(key)
            || (isCrypto && (key === 'type' || key === 'page_bid'))
            || (isCrypto && currentItem.price_source !== 'feed' && key === 'bid'))
        );
        // A broker scrape from yesterday must not replace the feed's newer price time.
        if (timeOf(currentItem.timestamp) > timeOf(newItem.timestamp)) delete filteredFields.timestamp;
        mergedData.push({ ...currentItem, ...filteredFields });
        newDataMap.delete(key); // processed
      }
    }

    // Handle newly bought stocks
    for (const [, newItem] of newDataMap) {
      mergedData.push(newItem);
    }

    // Preserve old cash if new cash doesn't exist
  }


  const clonedData = deepCloneReactiveData(mergedData);
  await storage.setItem('local:MAIN_LIST', clonedData);
};


export const formatTimestamp = (timestamp:any) => {
  if (!timestamp) return '';
  
  const { t } = useI18n();
  const date = new Date(timestamp);
  const now = new Date();

  // Strip time for comparison
  const isSameDay = date.toDateString() === now.toDateString();

  const yesterday = new Date();
  yesterday.setDate(now.getDate() - 1);
  const isYesterday = date.toDateString() === yesterday.toDateString();

  if (isSameDay) {
    return date.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } else if (isYesterday) {
    return `${t('yesterday')} ${date.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`;
  } else {
    return date.toLocaleString('de-DE', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
  }
};

export const formatDate = (date: Date | string | number | null | undefined): string => {
  
  if (!date) return '';

  const parsed = new Date(date);
  if (isNaN(parsed.getTime())) return '';

  return parsed.toLocaleDateString('de-DE', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
};

export const formatMonthYear = (date: Date | string | number | null | undefined): string => {
  if (!date) return '';

  const parsed = new Date(date);
  if (isNaN(parsed.getTime())) return '';

  const month = String(parsed.getMonth() + 1).padStart(2, '0');
  const year = parsed.getFullYear();
  return `${month}/${year}`; // e.g. "06/2026"
};

export function formatDateToYMD(date:any){
  if (!date) return '';
  const year = date.year;
  const month = String(date.month).padStart(2, '0');
  const day = String(date.day).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

export const chunkArray = (arr:any, size:any) => {
  return Array.from({ length: Math.ceil(arr.length / size) }, (_, i) =>
      arr.slice(i * size, i * size + size)
  );
};

// Underlying quotes come from the feed in their venue currency (usually EUR),
// while product terms (cap/strike/knockout) are in the product currency.
// Convert the quote so it is directly comparable with cap/strike.
// `price` lets callers pass an already-adjusted price (e.g. scenario-scaled).
export const getComparableUnderlyingPrice = (item: any, price?: number): number => {
  const p = price !== undefined ? price : (parseFloat(item.underlying_price) || 0);
  const fx = parseFloat(item.currency_rate) || 1;
  const quoteCurrency = (item.underlying_currency || "").trim().toUpperCase();
  const productCurrency = (item.currency || "").trim().toUpperCase();
  if (!p || !quoteCurrency || quoteCurrency === productCurrency) return p; // empty = index/points → unchanged
  if (quoteCurrency === "EUR") return p * fx; // FX feed rate is EUR → product currency
  return p;
};

export const calculateFutureTotalValue = (item:any, expectationMultiplier = 0) => {
  let strike = parseFloat(item.strike) || 0;
  let itemCap = parseFloat(item.cap) || 0;
  let bid = parseFloat(item.bid) || 0;
  let stocks_owned = parseFloat(item.stocks_owned) || 0;
  let underlying_price = parseFloat(item.underlying_price) || 0;
  let ratio = parseFloat(item.ratio) || 1;
  let barrier_knockout = parseFloat(item.knockout) || 0;
  let cap_strike = parseFloat(item.strike ? item.strike : item.cap) || 0;
  let FX_rate = parseFloat(item.currency_rate) || 1;


  if (expectationMultiplier != 0) {
    underlying_price *= expectationMultiplier;
  }

  const item_currency = (item.currency || "").trim().toUpperCase();
  const isQuanto = !!item.quanto;
  const isCashPosition = item.stock_name === "Cash";
  const isProductEUR = item_currency === "EUR";


  let comparableUnderlying = getComparableUnderlyingPrice(item, underlying_price);

  if (comparableUnderlying !== underlying_price) {
  } else {
  }
 
  const convertBackToPortfolioCurrency = (value:any) => {
    if (!Number.isFinite(value)) return 0;
    return isProductEUR || isQuanto ? value : value / FX_rate;
  };
 
  const clamp0 = (value:any) => (value > 0 ? value : 0);
 
  let total_value = isCashPosition
    ? parseFloat(item.total_entry_value) || 0
    : (bid * stocks_owned) || 0;
 
  let max_value = (2 * strike - itemCap) * ratio;
  let future_total_value = total_value;
 
  switch (item.type) {
    case "discountPut":
      cap_strike =
        comparableUnderlying <= itemCap
          ? strike - itemCap
          : comparableUnderlying < strike
            ? strike - comparableUnderlying
            : 0;
      break;

    case "discountCall":
      cap_strike =
        comparableUnderlying >= itemCap
          ? itemCap - strike
          : comparableUnderlying > strike
            ? comparableUnderlying - strike
            : 0;
      break;

    case "cappedBonusCertificate":
      barrier_knockout = strike;
      cap_strike = itemCap;
      break;
  }

  if (isCashPosition) {
    return parseFloat(item.total_entry_value) || 0;
  }
 

  switch (item.type) {
    case "discountPut": {
      let payoff =
        comparableUnderlying < strike ? strike - comparableUnderlying : 0;
      let max_payoff = strike - itemCap;
      if (payoff > max_payoff) payoff = max_payoff;
      future_total_value = payoff * ratio * stocks_owned;
      break;
    }

    case "discountCall": {
      let payoff =
        comparableUnderlying > strike ? comparableUnderlying - strike : 0;
      let max_payoff = itemCap - strike;
      if (payoff > max_payoff) payoff = max_payoff;
      future_total_value = payoff * ratio * stocks_owned;
      break;
    }

    case "discountCertificate": {
      let redemption =
        comparableUnderlying > itemCap ? itemCap : comparableUnderlying;
      future_total_value = redemption * ratio * stocks_owned;
      break;
    }

    case "put": {
      let payoff = strike - comparableUnderlying;
      future_total_value = (payoff > 0 ? payoff : 0) * ratio * stocks_owned;
      break;
    }

    case "call": {
      let payoff = comparableUnderlying - strike;
      future_total_value = (payoff > 0 ? payoff : 0) * ratio * stocks_owned;
      break;
    }

    case "openEndTurboShort": {
      let payoff = strike - comparableUnderlying;
      future_total_value = (payoff > 0 ? payoff : 0) * ratio * stocks_owned;
      break;
    }

    case "openEndTurboLong": {
      let payoff = comparableUnderlying - strike;
      future_total_value = (payoff > 0 ? payoff : 0) * ratio * stocks_owned;
      break;
    }

    case "reverseCappedBonusCertificate":
      future_total_value =
        comparableUnderlying < barrier_knockout
          ? max_value * stocks_owned
          : total_value;
      break;

    case "cappedBonusCertificate": {
      // Barrier not hit -> flat bonus level (cap_strike). Barrier hit (or scenario pushes the
      // underlying at/below the barrier) -> min(underlying, bonus level). barrier_knockout = strike.
      const barrierBroken = item.barrier_hit || comparableUnderlying <= barrier_knockout;
      future_total_value =
        (barrierBroken ? Math.min(comparableUnderlying, cap_strike) : cap_strike) *
        ratio *
        stocks_owned;
      break;
    }

    case "indexcertificate":
      future_total_value = comparableUnderlying * ratio * stocks_owned;
      break;

    default:
      future_total_value =
        cap_strike * ratio * stocks_owned || total_value;
      break;
  }

  future_total_value = convertBackToPortfolioCurrency(future_total_value);
  future_total_value = clamp0(future_total_value);


  return Number.isFinite(future_total_value) ? future_total_value : 0;
};

export const clearAllStockData = async () => {
  await storage.setItem('local:MAIN_LIST', []);
  await storage.setItem('local:LIST_DATA', []);
  
  //flatex
  await storage.setItem('local:KONTO_FLATEX', []);
  await storage.removeItem('local:flatexUserSync');
  // Cached identity probe: without this a reset silently re-adopts the old account.
  await storage.removeItem('local:flatexProbedToken');
  await storage.removeItem('local:flatexProbedTokenHash');
  await storage.removeItem('local:flatexProbedAccount');
  await storage.removeItem('local:CUR_FLATEXID');
  await storage.removeItem('local:hasNewAccount');
  await storage.removeItem('local:NEW_FLATEXID');
  await storage.removeItem('local:FLATEX_PURCHASE_DATES');
  await storage.removeItem('local:WIKIFOLIO_PURCHASE_DATES');

  //ConsorsBank
  await storage.setItem('local:consorsBank', []);

  //smart broker
  await storage.setItem('local:SMART_BROKER_PLUS', []);
  
  //wikifolio
  await storage.setItem('local:WIKIFOLIO', []);
  await storage.removeItem('local:CUR_WIKIFOLIO');
  await storage.removeItem('local:NEW_WIKIFOLIO');

  //justTRADE
  await storage.setItem('local:JUSTTRADE', []);
  await storage.removeItem('local:CUR_JUSTTRADEID');
  await storage.removeItem('local:JUSTTRADE_ISINS');

  //Scalable Capital
  await storage.setItem('local:SCALABLE', []);
  await storage.removeItem('local:CUR_SCALABLEID');
  await storage.removeItem('local:SCALABLE_POSITIONS');

  //accounts
  await storage.removeItem('local:ACCOUNTS');
  await storage.removeItem('local:ACCOUNTS_SCHEMA');
  await storage.removeItem('local:NEW_ACCOUNTS');
  await storage.removeItem('local:ACCOUNT_SNOOZE');
  // Consors kept this in the broker page's localStorage, so a reset never reached it.
  await storage.removeItem('local:CUR_CONSORSBANKID');
  // SmartBroker+ had no identity key at all before multi-account.
  await storage.removeItem('local:CUR_SMARTBROKERID');
  // A reset must not reopen the alert dialog for positions that no longer exist.
  await storage.removeItem('local:ALERT_EVENTS');
  
}

// Same parse as formatTimestamp: scrapers store ms numbers, ISO strings and parsed broker times.
const timeOf = (value:any) => new Date(value).getTime() || 0;

// Trading hours are judged in Berlin time, whatever the user's clock zone.
const berlinClock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', weekday: 'short', hour: 'numeric', hourCycle: 'h23' });
const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const MARKET_OPEN_HOUR = 8;
export const MARKET_CLOSE_HOUR = 22;

const berlinDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' });

// Calendar math on the Berlin date string, so a DST switch never slips a day.
const shiftBerlinDay = (isoDay:string, days:number) => {
  const [y, m, d] = isoDay.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};
const isTradingDay = (weekday:number, isoDay:string) => weekday < 5 && !isMarketHoliday(isoDay);

// -1 while trading, else days until the next 08:00 Berlin open (0 = later today); weekends and listed holidays are closed.
export function daysUntilMarketOpen(now = new Date()) {
  const parts = berlinClock.formatToParts(now);
  const day = DAY_NAMES.indexOf(parts.find(p => p.type === 'weekday')?.value || '');
  const hour = Number(parts.find(p => p.type === 'hour')?.value);
  const today = berlinDate.format(now);
  if (isTradingDay(day, today) && hour >= MARKET_OPEN_HOUR && hour < MARKET_CLOSE_HOUR) return -1;
  if (isTradingDay(day, today) && hour < MARKET_OPEN_HOUR) return 0;
  // Bounded so a broken holiday list can never loop forever.
  for (let days = 1; days < 15; days++) {
    if (isTradingDay((day + days) % 7, shiftBerlinDay(today, days))) return days;
  }
  return 1;
}

// Berlin date of the next open, '' while trading; equal values mean the same closed period.
function nextMarketOpenDay(now:Date) {
  const days = daysUntilMarketOpen(now);
  if (days < 0) return '';
  return shiftBerlinDay(berlinDate.format(now), days);
}

// Server caches can answer with a pre-close quote for a minute, so a fetch right at the close is not the closing price.
const CLOSE_SETTLE_MS = 2 * 60_000;

// Off-hours the feed repeats the last close, so a fetch already made in this closed period would only burn quota.
export function fetchedThisClosedPeriod(stampedAt:any, now = new Date()) {
  const at = new Date(stampedAt).getTime();
  if (!at) return false;
  const period = nextMarketOpenDay(now);
  return period !== '' && nextMarketOpenDay(new Date(at - CLOSE_SETTLE_MS)) === period;
}

// "today", "tomorrow" or the weekday of the open; not always Monday, since a holiday can follow the weekend.
export function marketOpenDayName(days:number, locale:string, now = new Date()) {
  if (days < 2) return new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(days, 'day');
  // Noon UTC of the Berlin date names the right weekday in every time zone.
  return new Date(`${shiftBerlinDay(berlinDate.format(now), days)}T12:00:00Z`).toLocaleDateString(locale, { weekday: 'long', timeZone: 'UTC' });
}

// The feed serves prices around the clock, so only a missing or rejected key blocks it.
export function isFeedBlocked() {
  if(!apiKey.value){
    return true;
  }

  // A rejected key would otherwise re-fire every doomed request on each refresh cycle.
  return apiAuthFailed.value;
}


export async function saveDailyTotal() {
  const mainListData:any = await storage.getItem('local:MAIN_LIST') || [];
  // Per-account split so the Forecast history can follow the account filter; total stays for old readers.
  const accounts:any = {};
  let totalValue = mainListData.reduce((sum:any, row:any) => {
    let value = parseFloat(row['total_value']);
    if (isNaN(value)) return sum;
    const key = accountKeyOf(row);
    accounts[key] = (accounts[key] || 0) + value;
    return sum + value;
  }, 0);
  const today = todayIso();
  const dailyTotals:any = await storage.getItem('local:DAILY_TOTAL') || [];
  const index = dailyTotals.findIndex((entry: { date: string }) => entry.date === today);

  if(totalValue>0){
    if (index !== -1) {
      dailyTotals[index].total = totalValue;
      dailyTotals[index].accounts = accounts;
    } else {
      dailyTotals.push({ date: today, total: totalValue, accounts });
    }
    await storage.setItem('local:DAILY_TOTAL', dailyTotals);
  }
}

