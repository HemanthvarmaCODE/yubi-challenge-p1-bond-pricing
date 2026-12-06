/**
 * Deterministic Fixed-Point Exact Decimal Arithmetic (18 decimal places, 24-digit internal guard).
 * Eliminates IEEE-754 binary floating-point representation drift in C6 Exact Mode and C9 Verification.
 */

export const SCALE_DECIMALS = 18;
export const SCALE = 10n ** 18n;
const GUARD_EXP = 6n;
const GUARD_MULT = 10n ** GUARD_EXP; // 10^6 -> internal scale 10^24
const GUARD_SCALE = SCALE * GUARD_MULT;

// High-precision constants at 10^24 scale:
// ln(2) = 0.693147180559945309417232121458
const LN2_GUARD = 693147180559945309417232n;

function absBig(x) {
  return x < 0n ? -x : x;
}

/**
 * Divide numerator by denominator with IEEE-style round-half-to-even (Banker's rounding).
 */
export function divRoundHalfEven(num, den) {
  if (den === 0n) {
    throw new RangeError('Division by zero in exact decimal arithmetic');
  }
  const sign = (num < 0n) !== (den < 0n) ? -1n : 1n;
  const a = absBig(num);
  const b = absBig(den);
  const q = a / b;
  const r = a % b;
  const twiceR = r * 2n;
  let rounded = q;
  if (twiceR > b) {
    rounded = q + 1n;
  } else if (twiceR === b && (q & 1n) === 1n) {
    rounded = q + 1n;
  }
  return sign * rounded;
}

export function fromString(str) {
  if (typeof str === 'number') return fromNumber(str);
  if (typeof str === 'bigint') return str * SCALE;
  const s = String(str).trim();
  if (!s) throw new Error(`Invalid decimal string: "${str}"`);
  // Support scientific notation like 1e-8 or 2.5E+3
  const sciMatch = s.match(/^([+-]?)(\d+)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/);
  if (!sciMatch) {
    const leadDotMatch = s.match(/^([+-]?)\.(\d+)(?:[eE]([+-]?\d+))?$/);
    if (!leadDotMatch) throw new Error(`Invalid decimal string: "${str}"`);
    return fromString(`${leadDotMatch[1]}0.${leadDotMatch[2]}${leadDotMatch[3] ? 'e' + leadDotMatch[3] : ''}`);
  }
  const sign = sciMatch[1] === '-' ? -1n : 1n;
  const intPart = sciMatch[2] || '0';
  const fracPart = sciMatch[3] || '';
  const exp = sciMatch[4] ? parseInt(sciMatch[4], 10) : 0;

  const digits = BigInt(intPart + fracPart);
  const totalShift = SCALE_DECIMALS - fracPart.length + exp;
  if (totalShift >= 0) {
    return sign * digits * (10n ** BigInt(totalShift));
  }
  const divisor = 10n ** BigInt(-totalShift);
  return sign * divRoundHalfEven(digits, divisor);
}

export function fromNumber(n) {
  if (!Number.isFinite(n)) {
    throw new RangeError(`Non-finite number cannot be converted to ExactDecimal: ${n}`);
  }
  if (n === 0) return 0n;
  // Use fixed precision string to avoid binary float tail noise beyond 15 significant digits
  const s = Math.abs(n) < 1e-6 || Math.abs(n) >= 1e15 ? n.toPrecision(15) : n.toString();
  return fromString(s);
}

export function fromRational(numBigInt, denBigInt) {
  return divRoundHalfEven(numBigInt * SCALE, denBigInt);
}

export function toNumber(x) {
  return Number(x) / 1e18;
}

export function toFixed(x, decimals = 8) {
  const factor = 10n ** BigInt(SCALE_DECIMALS - decimals);
  const scaled = decimals <= SCALE_DECIMALS ? divRoundHalfEven(x, factor) : x * (10n ** BigInt(decimals - SCALE_DECIMALS));
  const sign = scaled < 0n ? '-' : '';
  const absVal = absBig(scaled);
  const base = 10n ** BigInt(decimals);
  const whole = absVal / base;
  const frac = (absVal % base).toString().padStart(decimals, '0');
  return decimals === 0 ? `${sign}${whole}` : `${sign}${whole}.${frac}`;
}

export const ZERO = 0n;
export const ONE = SCALE;

export function add(a, b) {
  return a + b;
}

export function sub(a, b) {
  return a - b;
}

export function mul(a, b) {
  return divRoundHalfEven(a * b, SCALE);
}

export function div(a, b) {
  return divRoundHalfEven(a * SCALE, b);
}

export function abs(a) {
  return absBig(a);
}

function mulGuard(a, b) {
  return divRoundHalfEven(a * b, GUARD_SCALE);
}

function divGuard(a, b) {
  return divRoundHalfEven(a * GUARD_SCALE, b);
}

/**
 * Exact e^x at 10^18 scale using argument reduction x = k * ln(2) + r, |r| <= ln(2)/2
 * and 34-term Taylor series in 10^24 guard precision.
 */
export function exp(x) {
  if (x === 0n) return ONE;
  const xg = x * GUARD_MULT;
  if (xg < -45n * GUARD_SCALE) return 0n;
  if (xg > 45n * GUARD_SCALE) {
    throw new RangeError(`exp overflow for x=${toNumber(x)}`);
  }

  const kBig = divRoundHalfEven(xg, LN2_GUARD);
  const r = xg - kBig * LN2_GUARD;

  let sum = GUARD_SCALE;
  let term = GUARD_SCALE;
  for (let n = 1n; n <= 36n; n++) {
    term = divRoundHalfEven(term * r, n * GUARD_SCALE);
    if (term === 0n) break;
    sum += term;
  }

  const k = Number(kBig);
  let resGuard = sum;
  if (k > 0) {
    resGuard = resGuard << BigInt(k);
  } else if (k < 0) {
    resGuard = divRoundHalfEven(resGuard, 1n << BigInt(-k));
  }
  return divRoundHalfEven(resGuard, GUARD_MULT);
}

/**
 * Exact ln(x) at 10^18 scale for x > 0 using binary normalization x = m * 2^k, m in [0.75, 1.5]
 * and atanh series ln(m) = 2 * sum_{n=0..} (1/(2n+1)) * ((m-1)/(m+1))^(2n+1).
 */
export function ln(x) {
  if (x <= 0n) {
    throw new RangeError(`ln domain error for x=${toNumber(x)}`);
  }
  if (x === ONE) return 0n;

  let m = x * GUARD_MULT;
  let k = 0;
  const lower = (3n * GUARD_SCALE) / 4n; // 0.75
  const upper = (3n * GUARD_SCALE) / 2n; // 1.5

  while (m > upper) {
    m = divRoundHalfEven(m, 2n);
    k++;
  }
  while (m < lower) {
    m = m * 2n;
    k--;
  }

  const u = divGuard(m - GUARD_SCALE, m + GUARD_SCALE);
  const u2 = mulGuard(u, u);
  let term = u;
  let sum = u;

  for (let n = 1n; n <= 32n; n++) {
    term = mulGuard(term, u2);
    const contrib = divRoundHalfEven(term, 2n * n + 1n);
    if (contrib === 0n) break;
    sum += contrib;
  }

  const lnM = 2n * sum;
  const totalGuard = lnM + BigInt(k) * LN2_GUARD;
  return divRoundHalfEven(totalGuard, GUARD_MULT);
}

/**
 * Exact base^exponent for positive base at 10^18 scale.
 * Uses integer exponentiation by squaring when exponent is an exact integer.
 */
export function pow(base, exponent) {
  if (exponent === 0n) return ONE;
  if (base === ONE) return ONE;
  if (base <= 0n) {
    if (base === 0n && exponent > 0n) return 0n;
    throw new RangeError(`pow domain error: base=${toNumber(base)}`);
  }
  if (exponent % SCALE === 0n) {
    let n = exponent / SCALE;
    const neg = n < 0n;
    if (neg) n = -n;
    let res = GUARD_SCALE;
    let b = base * GUARD_MULT;
    while (n > 0n) {
      if ((n & 1n) === 1n) res = mulGuard(res, b);
      n >>= 1n;
      if (n > 0n) b = mulGuard(b, b);
    }
    const out = neg ? divGuard(GUARD_SCALE, res) : res;
    return divRoundHalfEven(out, GUARD_MULT);
  }
  return exp(mul(exponent, ln(base)));
}
