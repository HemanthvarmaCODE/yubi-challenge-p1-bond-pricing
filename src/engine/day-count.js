/**
 * Calendar, Business-Day Rules, and Exact Day-Count Fraction Engine.
 * All date operations use pure UTC calendar arithmetic (no local timezone or DST drift).
 */

const MS_PER_DAY = 86400000;

export const DAY_COUNTS = new Set([
  'ACT/360',
  'ACT/365F',
  'ACT/ACT_ICMA',
  'ACT/ACT_ISDA',
  '30/360_US',
  '30E/360',
  '30E/360_ISDA'
]);

export const ROLL_CONVENTIONS = new Set([
  'UNADJUSTED',
  'FOLLOWING',
  'MODIFIED_FOLLOWING',
  'PRECEDING',
  'MODIFIED_PRECEDING'
]);

// Minimal deterministic statutory holiday rules for standard markets (extendable via termSheet.holidays)
const FIXED_HOLIDAYS = {
  NONE: [],
  WEEKEND_ONLY: [],
  TARGET: [
    [1, 1],   // New Year's Day
    [5, 1],   // Labour Day
    [12, 25], // Christmas Day
    [12, 26]  // St. Stephen's Day
  ],
  US_NYSE: [
    [1, 1],   // New Year's Day
    [6, 19],  // Juneteenth
    [7, 4],   // Independence Day
    [12, 25]  // Christmas Day
  ],
  IN_MUMBAI: [
    [1, 26],  // Republic Day
    [5, 1],   // Maharashtra Day
    [8, 15],  // Independence Day
    [10, 2],  // Gandhi Jayanti
    [12, 25]  // Christmas
  ]
};

/**
 * Parse YYYY-MM-DD strictly to UTC Date components { year, month, day, epochDays }.
 */
export function parseISODate(input) {
  if (typeof input === 'object' && input !== null && Number.isInteger(input.epochDays)) {
    return input;
  }
  if (typeof input !== 'string') {
    throw new Error(`Invalid date value: ${input}`);
  }
  const m = input.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) {
    throw new Error(`Date must be YYYY-MM-DD, received: "${input}"`);
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const utcMs = Date.UTC(year, month - 1, day);
  const check = new Date(utcMs);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    throw new Error(`Invalid calendar date: "${input}"`);
  }
  return {
    year,
    month,
    day,
    epochDays: Math.floor(utcMs / MS_PER_DAY),
    iso: `${m[1]}-${m[2]}-${m[3]}`
  };
}

export function fromEpochDays(epochDays) {
  const d = new Date(epochDays * MS_PER_DAY);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return { year, month, day, epochDays, iso };
}

export function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year, month) {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

export function isEndOfMonth(dateObj) {
  return dateObj.day === daysInMonth(dateObj.year, dateObj.month);
}

export function makeDate(year, month, day) {
  const maxDay = daysInMonth(year, month);
  const clampedDay = Math.min(day, maxDay);
  const utcMs = Date.UTC(year, month - 1, clampedDay);
  return {
    year,
    month,
    day: clampedDay,
    epochDays: Math.floor(utcMs / MS_PER_DAY),
    iso: `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`
  };
}

export function addMonths(dateObj, monthsDelta, eomRule = false) {
  const totalMonths = dateObj.year * 12 + (dateObj.month - 1) + monthsDelta;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = (totalMonths % 12) + 1;
  const maxDay = daysInMonth(targetYear, targetMonth);
  const targetDay = eomRule && isEndOfMonth(dateObj) ? maxDay : Math.min(dateObj.day, maxDay);
  return makeDate(targetYear, targetMonth, targetDay);
}

export function addDays(dateObj, deltaDays) {
  return fromEpochDays(dateObj.epochDays + deltaDays);
}

export function dayOfWeek(dateObj) {
  // 1970-01-01 was Thursday (4). Returns 0=Sun..6=Sat.
  return (((dateObj.epochDays + 4) % 7) + 7) % 7;
}

export function isBusinessDay(dateObj, calendar = 'WEEKEND_ONLY', customHolidaySet = null) {
  if (calendar === 'NONE') return true;
  const dow = dayOfWeek(dateObj);
  if (dow === 0 || dow === 6) return false;
  if (customHolidaySet && customHolidaySet.has(dateObj.iso)) return false;
  const fixed = FIXED_HOLIDAYS[calendar];
  if (fixed) {
    for (const [m, d] of fixed) {
      if (dateObj.month === m && dateObj.day === d) return false;
    }
  }
  return true;
}

export function adjustBusinessDay(dateObj, rollConvention = 'FOLLOWING', calendar = 'WEEKEND_ONLY', customHolidaySet = null) {
  if (rollConvention === 'UNADJUSTED' || calendar === 'NONE') return dateObj;
  if (isBusinessDay(dateObj, calendar, customHolidaySet)) return dateObj;

  if (rollConvention === 'FOLLOWING' || rollConvention === 'MODIFIED_FOLLOWING') {
    let cur = dateObj;
    while (!isBusinessDay(cur, calendar, customHolidaySet)) {
      cur = addDays(cur, 1);
    }
    if (rollConvention === 'MODIFIED_FOLLOWING' && cur.month !== dateObj.month) {
      cur = dateObj;
      while (!isBusinessDay(cur, calendar, customHolidaySet)) {
        cur = addDays(cur, -1);
      }
    }
    return cur;
  }

  if (rollConvention === 'PRECEDING' || rollConvention === 'MODIFIED_PRECEDING') {
    let cur = dateObj;
    while (!isBusinessDay(cur, calendar, customHolidaySet)) {
      cur = addDays(cur, -1);
    }
    if (rollConvention === 'MODIFIED_PRECEDING' && cur.month !== dateObj.month) {
      cur = dateObj;
      while (!isBusinessDay(cur, calendar, customHolidaySet)) {
        cur = addDays(cur, 1);
      }
    }
    return cur;
  }

  throw new Error(`Unsupported roll convention: ${rollConvention}`);
}

export function actualDaysBetween(start, end) {
  return end.epochDays - start.epochDays;
}

/**
 * Compute Day-Count Fraction between start and end dates.
 * Returns { num: BigInt, den: BigInt, value: number } for exact rational and fast float paths.
 */
export function dayCountFraction(startInput, endInput, convention, options = {}) {
  const start = parseISODate(startInput);
  const end = parseISODate(endInput);

  if (end.epochDays <= start.epochDays) {
    return { num: 0n, den: 1n, value: 0 };
  }

  const frequency = options.frequency || 2;
  const refStart = options.refStart ? parseISODate(options.refStart) : start;
  const refEnd = options.refEnd ? parseISODate(options.refEnd) : end;

  switch (convention) {
    case 'ACT/360': {
      const num = BigInt(actualDaysBetween(start, end));
      const den = 360n;
      return { num, den, value: Number(num) / 360 };
    }

    case 'ACT/365F': {
      const num = BigInt(actualDaysBetween(start, end));
      const den = 365n;
      return { num, den, value: Number(num) / 365 };
    }

    case 'ACT/ACT_ICMA': {
      const periodDays = actualDaysBetween(refStart, refEnd);
      const actDays = actualDaysBetween(start, end);
      if (periodDays <= 0) {
        const den = 365n;
        const num = BigInt(actDays);
        return { num, den, value: actDays / 365 };
      }
      const num = BigInt(actDays);
      const den = BigInt(frequency) * BigInt(periodDays);
      return { num, den, value: actDays / (frequency * periodDays) };
    }

    case 'ACT/ACT_ISDA': {
      if (start.year === end.year) {
        const num = BigInt(actualDaysBetween(start, end));
        const den = BigInt(isLeapYear(start.year) ? 366 : 365);
        return { num, den, value: Number(num) / Number(den) };
      }
      // Split across year boundaries
      const startYearEnd = makeDate(start.year + 1, 1, 1);
      const endYearStart = makeDate(end.year, 1, 1);
      const firstDays = BigInt(actualDaysBetween(start, startYearEnd));
      const firstDen = BigInt(isLeapYear(start.year) ? 366 : 365);
      const lastDays = BigInt(actualDaysBetween(endYearStart, end));
      const lastDen = BigInt(isLeapYear(end.year) ? 366 : 365);
      const fullYears = BigInt(Math.max(0, end.year - start.year - 1));

      // Exact rational sum: firstDays/firstDen + fullYears + lastDays/lastDen
      const den = firstDen * lastDen;
      const num = firstDays * lastDen + fullYears * den + lastDays * firstDen;
      return { num, den, value: Number(num) / Number(den) };
    }

    case '30/360_US': {
      let d1 = start.day;
      let d2 = end.day;
      const m1 = start.month;
      const m2 = end.month;
      const y1 = start.year;
      const y2 = end.year;

      const startFebEom = m1 === 2 && isEndOfMonth(start);
      const endFebEom = m2 === 2 && isEndOfMonth(end);
      if (startFebEom && endFebEom) {
        d2 = 30;
      }
      if (startFebEom || d1 === 31) {
        d1 = 30;
      }
      if (d2 === 31 && (d1 === 30 || d1 === 31)) {
        d2 = 30;
      }
      const num = BigInt(360 * (y2 - y1) + 30 * (m2 - m1) + (d2 - d1));
      const den = 360n;
      return { num, den, value: Number(num) / 360 };
    }

    case '30E/360': {
      let d1 = start.day === 31 ? 30 : start.day;
      let d2 = end.day === 31 ? 30 : end.day;
      const num = BigInt(360 * (end.year - start.year) + 30 * (end.month - start.month) + (d2 - d1));
      const den = 360n;
      return { num, den, value: Number(num) / 360 };
    }

    case '30E/360_ISDA': {
      let d1 = start.day === 31 || (start.month === 2 && isEndOfMonth(start)) ? 30 : start.day;
      const isMat = Boolean(options.isTerminationDate);
      let d2 = end.day === 31 || (!isMat && end.month === 2 && isEndOfMonth(end)) ? 30 : end.day;
      const num = BigInt(360 * (end.year - start.year) + 30 * (end.month - start.month) + (d2 - d1));
      const den = 360n;
      return { num, den, value: Number(num) / 360 };
    }

    default:
      throw new Error(`Unsupported day-count convention: ${convention}`);
  }
}
