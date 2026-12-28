# Privacy

QX+ Insights keeps your portfolio data in your browser's extension storage. It has no analytics and no tracking. This page lists every place data goes when it leaves your device.

## Data stored on your device

- Positions, cash balances and account labels that the extension reads from the broker pages you open (flatex, Smartbroker+, Consorsbank, wikifolio, justTRADE, Scalable Capital).
- Your settings, alerts, groups, notes, targets, forecast scenarios and daily portfolio totals.
- Your QX+ API key and, if you set them up, your Telegram bot token and channel id.

Backups you export contain your portfolio data and settings. They never contain your API key, Telegram credentials or broker session data.

## Data sent to QX+ (api.qx.plus)

| Purpose | What is sent | When |
|---|---|---|
| Prices and product data | WKN/ISIN/currency codes of your holdings, for cryptocurrencies the symbol (such as BTC), your API key and the extension version (in request headers, not in the URL) | On page open and on the refresh interval you set; while you have alerts that have not triggered yet, also in the background on that interval when the dashboard is closed and the browser is running |
| Price history for the portfolio chart | The WKN or ISIN of a holding and a date range, your API key and the extension version (in request headers, not in the URL). The range always starts on January 1 and ends on the last weekday before today. Its year can be the year you bought the position, but the purchase date itself is never sent; days that are not needed are discarded on your device. Not sent for cryptocurrencies. | After you open the dashboard, only for days without a saved daily total, going back about 5 years at most |
| Usage and key check | Your API key and the extension version | When you open the dashboard or save the key |
| Update check | The extension version and browser type | Periodically, without your API key |
| Support form | Your message, the dashboard page, extension version and language; your API key if you saved one, even if QX+ rejected it; your name and email if you have no key or QX+ does not know it; a short status of your key (whether it works, the last error code and date QX+ returned for it, and the status and address path, without query, of the last failed price request), which never includes the key itself, holdings or amounts; a screenshot of the dashboard only if you tick the option, which can show your positions and values. The option is not preselected, and no screenshot is taken until you tick it. Numbers are masked by default; you can turn masking off before sending. | Only when you submit the form |

Apart from a support screenshot you choose to attach, no position sizes, balances or account numbers are sent to QX+.

## System notifications

If you allow notifications when you save an alert, a triggered alert also shows a notification from your browser with the alert name, product name, condition and value. It stays on your device, but your operating system may show it on the lock screen or in its notification history.

## Data sent to Telegram (api.telegram.org)

Only if you enable Telegram alerts: the alert text (product name, alert name, condition and value) goes to the bot and channel you configured, using your bot token. The browser asks for permission to contact Telegram when you turn this on.

## Browser add-on store

When the update check reports a new version, the extension asks your browser to check its add-on store (Chrome Web Store, Microsoft Edge Add-ons or Firefox Add-ons) at most once an hour. The update is shown only after the store confirms that it has the new version. The browser sends this request itself, in the same way as its own automatic updates. The extension adds no data to the request. Updates are installed only from the store, never from another source.

## Broker websites

The extension reads the broker pages you already have open. On flatex and wikifolio it also loads pages from the same broker site, using your existing login, to fill in purchase dates and WKNs. On Scalable Capital, pressing Sync QX+ opens your position pages in the same tab to read buy-in prices. Nothing from these pages is sent anywhere except as listed above.

## Contact

Use the support form in the extension, or see [SECURITY.md](SECURITY.md) for reporting security issues.
