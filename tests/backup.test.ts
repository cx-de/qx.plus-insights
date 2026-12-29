import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { storage } from '#imports';
import { exportAll, importAll, storageClearKeepPrivate } from '@/lib/storage-utils';
import { contentSampleGate } from '@/utils/contents-utils';

// Node has no FileReader or DOM; importAll only needs readAsText, exportAll only a link to click.
const backupFile = (data: any) => ({ text: JSON.stringify(data) }) as any;

const exportedBackup = async () => {
  let blob: any;
  // spyOn, not Object.assign: restoreAllMocks puts the real URL statics back for later tests.
  vi.spyOn(URL, 'createObjectURL').mockImplementation((b: any) => { blob = b; return 'blob:x'; });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  vi.stubGlobal('document', { createElement: () => ({ click: () => {} }) });
  await exportAll();
  return JSON.parse(await blob.text());
};

beforeEach(() => {
  fakeBrowser.reset();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(browser.runtime, 'getManifest').mockReturnValue({ version: '1.0.0' } as any);
  vi.stubGlobal('FileReader', class {
    result: any; onload: any; onerror: any;
    readAsText(file: any) { this.result = file.text; this.onload(); }
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('exportAll', () => {
  it('leaves credentials out of the backup file', async () => {
    await storage.setItem('local:MAIN_LIST', [{ wkn: 'X' }]);
    await storage.setItem('local:api_key', 'qxp_secret');
    await storage.setItem('local:flatexProbedTokenHash', 'abc');
    await storage.setItem('local:settings', { price_duration: 1, telegram_bot_token: '1:AA', telegram_channel_id: '-100' });

    const backup = await exportedBackup();
    const keys = backup.extension.map((item: any) => item.key);

    expect(keys).toContain('local:MAIN_LIST');
    expect(keys).not.toContain('local:api_key');
    expect(keys).not.toContain('local:flatexProbedTokenHash');
    expect(backup.extension.find((item: any) => item.key === 'local:settings').value).toEqual({ price_duration: 1 });
  });
});

describe('importAll', () => {
  it('keeps this device credentials and ignores the ones in the file', async () => {
    await storage.setItem('local:api_key', 'mine');
    await storage.setItem('local:settings', { telegram_bot_token: 'my-bot', telegram_channel_id: 'my-chat' });

    await importAll(backupFile({
      extension: [
        { key: 'local:MAIN_LIST', value: [{ wkn: 'X' }] },
        { key: 'local:api_key', value: 'attacker' },
        { key: 'local:VERSION_CHECK', value: { data: { store_url: 'https://evil.example' } } },
        { key: 'local:settings', value: { telegram_bot_token: 'evil-bot', telegram_channel_id: 'evil-chat', price_duration: 2 } },
      ],
    }));

    expect(await storage.getItem('local:api_key')).toBe('mine');
    expect(await storage.getItem('local:VERSION_CHECK')).toBeNull();
    expect(await storage.getItem('local:settings')).toEqual({ telegram_bot_token: 'my-bot', telegram_channel_id: 'my-chat', price_duration: 2 });
    expect(await storage.getItem('local:MAIN_LIST')).toEqual([{ wkn: 'X' }]);
  });

  it('keeps Telegram credentials when the file has no settings', async () => {
    await storage.setItem('local:settings', { telegram_bot_token: 'my-bot', telegram_channel_id: 'my-chat', price_duration: 1 });

    await importAll(backupFile({ extension: [{ key: 'local:MAIN_LIST', value: [] }] }));

    expect(await storage.getItem('local:settings')).toEqual({ telegram_bot_token: 'my-bot', telegram_channel_id: 'my-chat' });
  });

  it('keeps the flatex probe pairing of this device together', async () => {
    await storage.setItem('local:flatexProbedTokenHash', 'mine');
    await storage.setItem('local:flatexProbedAccount', 'A');
    await storage.setItem('local:flatexUserSync', '2026-10-13');

    await importAll(backupFile({
      extension: [
        { key: 'local:MAIN_LIST', value: [] },
        { key: 'local:flatexProbedAccount', value: 'B' },
        { key: 'local:flatexUserSync', value: '2026-10-13' },
      ],
    }));

    expect(await storage.getItem('local:flatexProbedTokenHash')).toBe('mine');
    expect(await storage.getItem('local:flatexProbedAccount')).toBe('A');
  });

  it('rejects a backup whose list keys are not lists', async () => {
    await storage.setItem('local:MAIN_LIST', [{ wkn: 'KEEP' }]);

    await expect(importAll(backupFile({ extension: [{ key: 'local:MAIN_LIST', value: { wkn: 'X' } }] }))).rejects.toBeTruthy();

    expect(await storage.getItem('local:MAIN_LIST')).toEqual([{ wkn: 'KEEP' }]);
  });

  it('puts the old data back when the write fails', async () => {
    await storage.setItem('local:MAIN_LIST', [{ wkn: 'KEEP' }]);
    vi.spyOn(storage, 'setItems').mockRejectedValueOnce(new Error('quota'));

    await expect(importAll(backupFile({ extension: [{ key: 'local:MAIN_LIST', value: [{ wkn: 'NEW' }] }] }))).rejects.toThrow('quota');

    expect(await storage.getItem('local:MAIN_LIST')).toEqual([{ wkn: 'KEEP' }]);
  });

  it('never takes the rate limit from the file', async () => {
    await importAll(backupFile({
      extension: [{ key: 'local:MAIN_LIST', value: [] }, { key: 'local:api_rate_limit', value: { until: 9e15 } }],
    }));

    expect(await storage.getItem('local:api_rate_limit')).toBeNull();
  });

  it('keeps the sample flag and drops the sample account as current', async () => {
    await importAll(backupFile({
      extension: [{ key: 'local:SAMPLE_DATA', value: true }, { key: 'local:MAIN_LIST', value: [] }, { key: 'local:CUR_FLATEXID', value: '90000001' }],
    }));

    expect(await storage.getItem('local:SAMPLE_DATA')).toBe(true);
    expect(await storage.getItem('local:CUR_FLATEXID')).toBeNull();
  });

  it('keeps the user language and theme when the sample is imported', async () => {
    await storage.setItem('local:LANG', 'en');
    localStorage.setItem('theme', 'dark');
    await importAll(backupFile({
      extension: [{ key: 'local:SAMPLE_DATA', value: true }, { key: 'local:MAIN_LIST', value: [] }, { key: 'local:LANG', value: 'de' }],
      local: { lang: 'de', theme: 'light', columnOrder: ['stock_name'] },
    }));

    expect(await storage.getItem('local:LANG')).toBe('en');
    // An old backup's localStorage language must not come back as a second, unread copy.
    expect(localStorage.getItem('lang')).toBeNull();
    expect(localStorage.getItem('theme')).toBe('dark');
    expect(localStorage.getItem('columnOrder')).toBe('["stock_name"]');
  });

  it('leaves an unset theme unset when the sample is imported, so the OS default applies', async () => {
    localStorage.clear();
    await importAll(backupFile({
      extension: [{ key: 'local:SAMPLE_DATA', value: true }, { key: 'local:MAIN_LIST', value: [] }],
      local: { theme: 'light' },
    }));

    expect(localStorage.getItem('theme')).toBeNull();
  });

  it('drops link templates that are not web URLs', async () => {
    await importAll(backupFile({
      extension: [{ key: 'local:settings', value: { isin_link: 'javascript:alert(1)//$ISIN', wkn_link: 'https://ariva.de/$WKN' } }],
    }));

    expect(await storage.getItem('local:settings')).toEqual({ isin_link: '', wkn_link: 'https://ariva.de/$WKN' });
  });
});

describe('storageClearKeepPrivate', () => {
  it('drops portfolio and sample data but keeps credentials', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await storage.setItems([
      { key: 'local:SAMPLE_DATA', value: true },
      { key: 'local:ACCOUNTS', value: [{ broker: 'Flatex', account_id: '90000001' }] },
      { key: 'local:MAIN_LIST', value: [{ wkn: 'X' }] },
      { key: 'local:api_key', value: 'qxp_test' },
      { key: 'local:flatexProbedAccount', value: '123' },
      { key: 'local:settings', value: { price_duration: 1, telegram_bot_token: 'bot', telegram_channel_id: 'chan' } },
    ]);
    await storageClearKeepPrivate();
    expect(await storage.getItem('local:settings')).toEqual({ telegram_bot_token: 'bot', telegram_channel_id: 'chan' });
    expect(await storage.getItem('local:SAMPLE_DATA')).toBeNull();
    expect(await storage.getItem('local:ACCOUNTS')).toBeNull();
    expect(await storage.getItem('local:MAIN_LIST')).toBeNull();
    expect(await storage.getItem('local:api_key')).toBe('qxp_test');
    expect(await storage.getItem('local:flatexProbedAccount')).toBe('123');
  });
});

describe('history backfill markers', () => {
  const markers = [
    { key: 'local:HISTORY_BACKFILL_AT', value: '2026-11-30' },
    { key: 'local:HISTORY_BACKFILL_COVERED', value: { 'isin:DE0000000001': { from: '2026-11-20', to: '2026-11-27' } } },
    { key: 'local:HISTORY_BACKFILL_PENDING', value: { closes: {}, fails: {} } },
  ] as any[];
  const left = async () => (await storage.getItems(markers.map(m => m.key))).filter(m => m.value !== null);

  // They describe the DAILY_TOTAL that was just wiped; kept, its days were never filled again.
  it('go with the history on a reset', async () => {
    await storage.setItems(markers);
    await storageClearKeepPrivate();
    expect(await left()).toEqual([]);
  });

  it('are neither kept nor taken from the file on import, nor exported', async () => {
    await storage.setItems(markers);
    await importAll(backupFile({ extension: [{ key: 'local:MAIN_LIST', value: [{ wkn: 'X' }] }, ...markers] }));
    expect(await left()).toEqual([]);
    await storage.setItems(markers);
    expect((await exportedBackup()).extension.filter((item: any) => item.key.includes('HISTORY_BACKFILL'))).toEqual([]);
  });
});

describe('contentSampleGate', () => {
  const confirm = vi.fn();
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    (globalThis as any).window = { confirm };
    confirm.mockReset();
  });
  afterEach(() => { delete (globalThis as any).window; });

  it('passes without sample data and never asks', async () => {
    expect(await contentSampleGate()).toBe('none');
    expect(confirm).not.toHaveBeenCalled();
  });

  it('keeps the demo when the user declines', async () => {
    await storage.setItem('local:SAMPLE_DATA', true);
    confirm.mockReturnValue(false);
    expect(await contentSampleGate()).toBe('declined');
    expect(await storage.getItem('local:SAMPLE_DATA')).toBe(true);
  });

  it('clears the demo when the user confirms', async () => {
    await storage.setItems([
      { key: 'local:SAMPLE_DATA', value: true },
      { key: 'local:api_key', value: 'qxp_test' },
    ]);
    confirm.mockReturnValue(true);
    expect(await contentSampleGate()).toBe('replaced');
    expect(await storage.getItem('local:SAMPLE_DATA')).toBeNull();
    expect(await storage.getItem('local:api_key')).toBe('qxp_test');
  });
});

describe('column names in backups', () => {
  const labelsOf = () => storage.getItem('local:COLUMN_LABELS');

  it('exports custom column names', async () => {
    await storage.setItem('local:MAIN_LIST', [{ wkn: 'X' }]);
    await storage.setItem('local:COLUMN_LABELS', { profit_loss_price: 'G/V' });
    const backup = await exportedBackup();
    expect(backup.extension.find((item: any) => item.key === 'local:COLUMN_LABELS')?.value).toEqual({ profit_loss_price: 'G/V' });
  });

  it('restores column names from the backup over this device', async () => {
    await storage.setItem('local:COLUMN_LABELS', { bid: 'Geld' });
    await importAll(backupFile({ extension: [
      { key: 'local:MAIN_LIST', value: [{ wkn: 'X' }] },
      { key: 'local:COLUMN_LABELS', value: { profit_loss_price: 'G/V' } },
    ] }));
    expect(await labelsOf()).toEqual({ profit_loss_price: 'G/V' });
  });

  it('cleans a broken value instead of failing the import', async () => {
    await importAll(backupFile({ extension: [
      { key: 'local:MAIN_LIST', value: [{ wkn: 'NEW' }] },
      { key: 'local:COLUMN_LABELS', value: [1, 2] },
    ] }));
    expect(await storage.getItem('local:MAIN_LIST')).toEqual([{ wkn: 'NEW' }]);
    expect(await labelsOf()).toEqual({});

    await importAll(backupFile({ extension: [
      { key: 'local:MAIN_LIST', value: [{ wkn: 'NEW' }] },
      { key: 'local:COLUMN_LABELS', value: { Bad: 'x', a: 5, bid: ' Geld\n' } },
    ] }));
    expect(await labelsOf()).toEqual({ bid: 'Geld' });
  });

  it('keeps this device names when an older backup has none', async () => {
    await storage.setItem('local:COLUMN_LABELS', { profit_loss_price: 'G/V' });
    await importAll(backupFile({ extension: [{ key: 'local:MAIN_LIST', value: [{ wkn: 'X' }] }] }));
    expect(await labelsOf()).toEqual({ profit_loss_price: 'G/V' });
  });

  it('keeps column names when demo data is cleared', async () => {
    await storage.setItems([
      { key: 'local:SAMPLE_DATA', value: true },
      { key: 'local:COLUMN_LABELS', value: { profit_loss_price: 'G/V' } },
    ]);
    await storageClearKeepPrivate();
    expect(await storage.getItem('local:SAMPLE_DATA')).toBeNull();
    expect(await labelsOf()).toEqual({ profit_loss_price: 'G/V' });
  });
});
