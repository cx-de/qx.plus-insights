import { describe, it, expect } from 'vitest';
import { sidewaysReturnPaTotal, sumTotals } from '@/utils/alert-utils';

const NOW = new Date(2026, 10, 17);

const row = (over:any) => ({
  type: 'discountCertificate', stock_name: 'Demo DC', total_value: 1000, future_total_value: 1100,
  sideways_return_pa: 10, valuation_date: '2027-11-10', ...over,
});

// Made-up list: day counts below include the 7-day payout lag; Mar to Sep 2027 dates cross into CEST.
const LIST = [
  row({ total_value: 10000, future_total_value: 10800, valuation_date: '2027-06-18' }), // 213 + 7
  row({ total_value: 5000, future_total_value: 5150, valuation_date: '2026-12-18' }), // 31 + 7
  row({ type: 'cappedBonusCertificate', total_value: 20000, future_total_value: 22500, valuation_date: '2027-12-17' }), // 395 + 7
  row({ type: 'put', total_value: 1000, future_total_value: 0, sideways_return_pa: -100, valuation_date: '2027-03-19' }), // 122 + 7
  row({ type: 'reverseCappedBonusCertificate', total_value: 3000, future_total_value: 3300, valuation_date: '2027-09-17' }), // 304 + 7
  row({ type: 'stock', stock_name: 'Demo AG', total_value: 50000, future_total_value: 50000, valuation_date: undefined }),
  row({ type: 'cash', stock_name: 'Cash', total_value: 7000, future_total_value: 7000 }),
];

describe('sidewaysReturnPaTotal', () => {
  it('compounds the sums of a mixed list', () => {
    const legs:[number, number, number][] = [[10000, 10800, 220], [5000, 5150, 38], [20000, 22500, 402], [1000, 0, 129], [3000, 3300, 311]];
    const value = legs.reduce((s, [v]) => s + v, 0);
    const future = legs.reduce((s, [, f]) => s + f, 0);
    const years = legs.reduce((s, [v, , d]) => s + v * d / 365, 0) / value;
    const expected = (Math.pow(future / value, 1 / years) - 1) * 100;
    expect(sidewaysReturnPaTotal(LIST, NOW)).toBeCloseTo(expected, 4);
  });

  it('equals the column value for a single position over 365 days', () => {
    expect(sidewaysReturnPaTotal([row({})], NOW)).toBeCloseTo(10, 6);
  });

  it('does not let a short tenor inflate the total', () => {
    const short = row({ total_value: 1000, future_total_value: 1000 * Math.pow(3.52, 28 / 365), valuation_date: '2026-12-08' });
    const long = row({ total_value: 100000, future_total_value: 105000 });
    expect(sidewaysReturnPaTotal([short, long], NOW)).toBeLessThan(10);
  });

  it('counts no stock, cash, undated, expired or unquoted row', () => {
    const rows = [
      row({ type: 'stock', stock_name: 'Demo AG' }),
      row({ type: 'cash', stock_name: 'Cash' }),
      row({ valuation_date: undefined }),
      row({ valuation_date: '2026-11-01' }),
      row({ type: 'put', future_total_value: 0, sideways_return_pa: 0 }),
    ];
    expect(sidewaysReturnPaTotal(rows, NOW)).toBe(0);
  });

  it('counts a worthless hedge with its full loss', () => {
    const put = row({ type: 'put', total_value: 1000, future_total_value: 0, sideways_return_pa: -100 });
    const dc = row({ total_value: 9000, future_total_value: 9900 });
    expect(sidewaysReturnPaTotal([put, dc], NOW)).toBeCloseTo(-1, 6);
  });
});

describe('sumTotals', () => {
  it('fills sideways_return_pa from the compounded total', () => {
    expect(parseFloat(sumTotals(LIST).sideways_return_pa)).toBeGreaterThan(0);
  });
});
