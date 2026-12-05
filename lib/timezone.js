/* GeoMirror — timezone & Date formatting helpers.
 *
 * Shared by the MAIN-world injector and the Node test harness.
 * Computes DST-aware Date#getTimezoneOffset, wall-clock components, reverse
 * wall-clock -> UTC conversion, and V8-compatible Date#toString / toDateString
 * / toTimeString output for any IANA timezone.
 */
(function () {
  'use strict';
  const root = (typeof self !== 'undefined') ? self
             : (typeof globalThis !== 'undefined') ? globalThis
             : (typeof global !== 'undefined') ? global : this;

  const RealDate = Date;
  const RealDateTimeFormat = Intl.DateTimeFormat;
  const realGetTime = RealDate.prototype.getTime;
  const realGetUTCFullYear = RealDate.prototype.getUTCFullYear;
  const realGetUTCMonth = RealDate.prototype.getUTCMonth;
  const realGetUTCDate = RealDate.prototype.getUTCDate;
  const realGetUTCDay = RealDate.prototype.getUTCDay;
  const realGetUTCHours = RealDate.prototype.getUTCHours;
  const realGetUTCMinutes = RealDate.prototype.getUTCMinutes;
  const realGetUTCSeconds = RealDate.prototype.getUTCSeconds;
  const realGetUTCMilliseconds = RealDate.prototype.getUTCMilliseconds;

  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  const partsFmtCache = new Map();
  const longNameFmtCache = new Map();

  function getPartsFormatter(timeZone) {
    let dtf = partsFmtCache.get(timeZone);
    if (!dtf) {
      dtf = new RealDateTimeFormat('en-US', {
        timeZone,
        hour12: false,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
      partsFmtCache.set(timeZone, dtf);
    }
    return dtf;
  }

  function getLongNameFormatter(timeZone) {
    let dtf = longNameFmtCache.get(timeZone);
    if (!dtf) {
      dtf = new RealDateTimeFormat('en-US', {
        timeZone,
        timeZoneName: 'long',
      });
      longNameFmtCache.set(timeZone, dtf);
    }
    return dtf;
  }

  function validDateOrNow(date) {
    if (date instanceof RealDate) {
      const t = realGetTime.call(date);
      return Number.isFinite(t) ? date : null;
    }
    return new RealDate();
  }

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function formatYear(y) {
    if (y >= 0 && y <= 9999) return String(y).padStart(4, '0');
    const sign = y < 0 ? '-' : '+';
    return sign + String(Math.abs(y)).padStart(6, '0');
  }

  // JavaScript sign convention: Date#getTimezoneOffset returns UTC - local in
  // minutes. UTC+9 => -540. UTC-7 => +420.
  function tzOffsetMinutes(timeZone, date) {
    try {
      const instant = validDateOrNow(date);
      if (!instant) return NaN;
      const dtf = getPartsFormatter(timeZone);
      const parts = dtf.formatToParts(instant).reduce((acc, part) => {
        acc[part.type] = part.value;
        return acc;
      }, {});
      let hour = parts.hour;
      if (hour === '24') hour = '00';
      const wallAsUtc = RealDate.UTC(
        Number(parts.year),
        Number(parts.month) - 1,
        Number(parts.day),
        Number(hour),
        Number(parts.minute),
        Number(parts.second)
      );
      const wholeSecMs = Math.floor(realGetTime.call(instant) / 1000) * 1000;
      const offset = -Math.round((wallAsUtc - wholeSecMs) / 60000);
      return Object.is(offset, -0) ? 0 : offset;
    } catch (_) {
      return null;
    }
  }

  function getWallParts(timeZone, date) {
    const instant = validDateOrNow(date);
    if (!instant) return null;
    const offset = tzOffsetMinutes(timeZone, instant);
    if (offset == null || Number.isNaN(offset)) return null;
    const shifted = new RealDate(realGetTime.call(instant) - offset * 60000);
    return {
      year: realGetUTCFullYear.call(shifted),
      month: realGetUTCMonth.call(shifted),
      day: realGetUTCDate.call(shifted),
      weekday: realGetUTCDay.call(shifted),
      hours: realGetUTCHours.call(shifted),
      minutes: realGetUTCMinutes.call(shifted),
      seconds: realGetUTCSeconds.call(shifted),
      ms: realGetUTCMilliseconds.call(shifted),
      offset,
    };
  }

  function timeZoneLongName(timeZone, date) {
    try {
      const instant = validDateOrNow(date);
      if (!instant) return '';
      const dtf = getLongNameFormatter(timeZone);
      const part = dtf.formatToParts(instant).find((p) => p.type === 'timeZoneName');
      return part ? part.value : timeZone;
    } catch (_) {
      return timeZone || '';
    }
  }

  function formatGmtOffset(offsetMinutes) {
    const total = -offsetMinutes;
    const sign = total >= 0 ? '+' : '-';
    const abs = Math.abs(total);
    return `GMT${sign}${pad2(Math.floor(abs / 60))}${pad2(abs % 60)}`;
  }

  function formatDateString(timeZone, date) {
    const p = getWallParts(timeZone, date);
    if (!p) return 'Invalid Date';
    return `${DAYS[p.weekday]} ${MONTHS[p.month]} ${pad2(p.day)} ${formatYear(p.year)}`;
  }

  function formatTimeString(timeZone, date) {
    const p = getWallParts(timeZone, date);
    if (!p) return 'Invalid Date';
    const tzName = timeZoneLongName(timeZone, date);
    const gmt = formatGmtOffset(p.offset);
    return `${pad2(p.hours)}:${pad2(p.minutes)}:${pad2(p.seconds)} ${gmt}${tzName ? ` (${tzName})` : ''}`;
  }

  function formatDateToString(timeZone, date) {
    const p = getWallParts(timeZone, date);
    if (!p) return 'Invalid Date';
    const tzName = timeZoneLongName(timeZone, date);
    const gmt = formatGmtOffset(p.offset);
    return `${DAYS[p.weekday]} ${MONTHS[p.month]} ${pad2(p.day)} ${formatYear(p.year)} ${pad2(p.hours)}:${pad2(p.minutes)}:${pad2(p.seconds)} ${gmt}${tzName ? ` (${tzName})` : ''}`;
  }

  /**
   * Convert a local wall-clock tuple in `timeZone` to UTC epoch milliseconds,
   * performing a two-pass DST adjustment so dates around transitions resolve
   * to the right instant.
   */
  function wallTimeToUtcMs(timeZone, year, month, day, hours, minutes, seconds, ms, twoDigit1900) {
    const y = Number(year);
    const m = Number(month);
    const d = day === undefined ? 1 : Number(day);
    const H = hours === undefined ? 0 : Number(hours);
    const M = minutes === undefined ? 0 : Number(minutes);
    const S = seconds === undefined ? 0 : Number(seconds);
    const MS = ms === undefined ? 0 : Number(ms);
    if (![y, m, d, H, M, S, MS].every(Number.isFinite)) return NaN;

    const fullYear = (twoDigit1900 && y >= 0 && y <= 99) ? (1900 + Math.trunc(y)) : Math.trunc(y);
    const tmp = new RealDate(0);
    tmp.setUTCFullYear(fullYear, m, d);
    tmp.setUTCHours(H, M, S, MS);
    const guessUtc = realGetTime.call(tmp);
    if (!Number.isFinite(guessUtc)) return NaN;

    const off1 = tzOffsetMinutes(timeZone, new RealDate(guessUtc));
    if (off1 == null || Number.isNaN(off1)) return NaN;
    let utc = guessUtc + off1 * 60000;
    const off2 = tzOffsetMinutes(timeZone, new RealDate(utc));
    if (off2 != null && !Number.isNaN(off2) && off2 !== off1) {
      utc = guessUtc + off2 * 60000;
    }
    return utc;
  }

  const TZ = {
    tzOffsetMinutes,
    getWallParts,
    timeZoneLongName,
    formatDateString,
    formatTimeString,
    formatDateToString,
    wallTimeToUtcMs,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = TZ;
  } else {
    // Ephemeral non-enumerable handoff to content-inject.js (deleted immediately
    // on startup before any page script executes).
    try {
      Object.defineProperty(root, '__tz_handoff_v1__', {
        value: TZ,
        configurable: true,
        enumerable: false,
        writable: true,
      });
    } catch (_) {}
  }
})();
