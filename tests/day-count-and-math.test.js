import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as Dec from '../src/engine/exact-decimal.js';
import {
  parseISODate,
  adjustBusinessDay,
  dayCountFraction
} from '../src/engine/day-count.js';

describe('Exact BigInt Decimal Arithmetic', () => {
  it('eliminates IEEE-754 0.1 + 0.2 representation error', () => {
    const a = Dec.fromString('0.1');
    const b = Dec.fromString('0.2');
    const c = Dec.add(a, b);
    assert.equal(Dec.toFixed(c, 18), '0.300000000000000000');
  });

  it('computes exp, ln, and fractional pow to < 1e-15 accuracy', () => {
    const one = Dec.ONE;
    const e1 = Dec.exp(one);
    assert.ok(Math.abs(Dec.toNumber(e1) - Math.E) < 1e-15);

    const lnE = Dec.ln(e1);
    assert.ok(Math.abs(Dec.toNumber(lnE) - 1) < 1e-15);

    // (1.05)^(-3.5)
    const base = Dec.fromString('1.05');
    const exp = Dec.fromString('-3.5');
    const exactPow = Dec.toNumber(Dec.pow(base, exp));
    const refPow = Math.pow(1.05, -3.5);
    assert.ok(Math.abs(exactPow - refPow) < 1e-15);
  });

  it('enforces Banker round-half-to-even', () => {
    assert.equal(Dec.divRoundHalfEven(5n, 2n), 2n); // 2.5 -> 2 (even)
    assert.equal(Dec.divRoundHalfEven(7n, 2n), 4n); // 3.5 -> 4 (even)
    assert.equal(Dec.divRoundHalfEven(-5n, 2n), -2n);
  });
});

describe('Day-Count & Business-Day Conventions', () => {
  it('handles ACT/360 and ACT/365F with exact rational fractions', () => {
    const d360 = dayCountFraction('2026-01-01', '2026-07-01', 'ACT/360');
    assert.equal(d360.num, 181n);
    assert.equal(d360.den, 360n);

    const d365 = dayCountFraction('2026-01-01', '2026-07-01', 'ACT/365F');
    assert.equal(d365.num, 181n);
    assert.equal(d365.den, 365n);
  });

  it('splits leap and non-leap years accurately for ACT/ACT_ISDA', () => {
    // 2024 is a leap year (366 days), 2025 is non-leap (365 days)
    const dcf = dayCountFraction('2024-07-01', '2025-07-01', 'ACT/ACT_ISDA');
    // 2024-07-01 to 2025-01-01 = 184 days / 366; 2025-01-01 to 2025-07-01 = 181 days / 365
    const expected = 184 / 366 + 181 / 365;
    assert.ok(Math.abs(dcf.value - expected) < 1e-15);
  });

  it('handles ACT/ACT_ICMA reference stub period', () => {
    // 3-month short front stub inside a 6-month semi-annual reference period
    const dcf = dayCountFraction('2026-03-01', '2026-06-01', 'ACT/ACT_ICMA', {
      frequency: 2,
      refStart: '2025-12-01',
      refEnd: '2026-06-01'
    });
    assert.equal(dcf.num, 92n);
    assert.equal(dcf.den, 2n * 182n);
  });

  it('handles 30/360_US February EOM rule and 30E/360', () => {
    const usFeb = dayCountFraction('2024-02-29', '2024-03-31', '30/360_US');
    // Both EOM/31 -> d1=30, d2=30 -> 30 days / 360
    assert.equal(usFeb.value, 30 / 360);

    const euro = dayCountFraction('2026-01-31', '2026-03-31', '30E/360');
    assert.equal(euro.value, 60 / 360);
  });

  it('applies MODIFIED_FOLLOWING across month-end and IN_MUMBAI holidays', () => {
    // 2026-05-31 is Sunday; Monday 2026-06-01 crosses month boundary -> rolls back to Friday 2026-05-29
    const rolled = adjustBusinessDay(parseISODate('2026-05-31'), 'MODIFIED_FOLLOWING', 'WEEKEND_ONLY');
    assert.equal(rolled.iso, '2026-05-29');

    // 2026-08-15 is Saturday & Independence Day in IN_MUMBAI -> FOLLOWING goes to Monday 2026-08-17
    const hol = adjustBusinessDay(parseISODate('2026-08-15'), 'FOLLOWING', 'IN_MUMBAI');
    assert.equal(hol.iso, '2026-08-17');
  });
});
