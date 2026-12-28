// Reset on every Apps Script execution, like cachedSheet_ in Sheet.gs.
let cachedTz_ = null;

function getTz_() {
  if (cachedTz_) {
    return cachedTz_;
  }
  cachedTz_ = Session.getScriptTimeZone();
  return cachedTz_;
}

function ymd(date) {
  return Utilities.formatDate(date, getTz_(), "yyyy-MM-dd");
}

// The civil day a Health API time was recorded on, as a ymd key, or null when
// the time cannot be read. Uses the UTC offset recorded with the time, so the
// day stays the same when the script time zone changes; the script time zone
// applies only when there is no offset. Pure.
function recordedDay_(time, utcOffset) {
  const ms = time ? new Date(time).getTime() : NaN;
  if (isNaN(ms)) {
    return null;
  }
  return utcOffset
    ? new Date(ms + parseOffsetSeconds_(utcOffset) * 1000)
        .toISOString()
        .slice(0, 10)
    : ymd(new Date(ms));
}

function getTzOffsetSeconds_(tz, date) {
  const offsetStr = Utilities.formatDate(date, tz, "Z");
  const sign = offsetStr.startsWith("-") ? -1 : 1;
  const hours = Number(offsetStr.slice(1, 3));
  const mins = Number(offsetStr.slice(3, 5));
  return sign * (hours * 3600 + mins * 60);
}

// One formatDate call instead of six. Caller picks the fields it needs.
function civilDateParts_(tz, date) {
  const parts = Utilities.formatDate(date, tz, "yyyy MM dd HH mm ss").split(
    " ",
  );
  return {
    day: Number(parts[2]),
    hours: Number(parts[3]),
    minutes: Number(parts[4]),
    month: Number(parts[1]),
    seconds: Number(parts[5]),
    year: Number(parts[0]),
  };
}

// Resolve a local civil time (in script tz) to UTC ms and the offset that
// actually applies at that instant. The naive "subtract midnight offset"
// approach is wrong on DST-transition days because the offset at, say, noon
// differs from the offset at midnight. One re-evaluation pass is sufficient
// since tz transitions move the offset by at most a couple of hours.
function localCivilToUtcMs_(tz, year, month, day, hour, minute) {
  const baseMs = Date.UTC(year, month - 1, day, hour, minute || 0, 0);
  let offset = getTzOffsetSeconds_(tz, new Date(baseMs));
  let utcMs = baseMs - offset * 1000;
  const offset2 = getTzOffsetSeconds_(tz, new Date(utcMs));
  if (offset2 !== offset) {
    utcMs = baseMs - offset2 * 1000;
    offset = offset2;
  }
  return { offsetSeconds: offset, utcMs };
}

// The last `days` civil dates in the script time zone, newest first, each as
// a Date anchored at civil noon. Stepping raw 24h intervals from `now`
// undercounts across a DST fall-back: the 25-hour day makes two steps land on
// the same civil date, silently shrinking a lookback by one day. Anchoring at
// noon first keeps every 24h step inside its intended day (transitions sit
// around 2am, and no zone shifts noon across midnight).
function recentCivilDates_(nowMs, days) {
  const tz = getTz_();
  const p = civilDateParts_(tz, new Date(nowMs));
  const noonMs = localCivilToUtcMs_(tz, p.year, p.month, p.day, 12, 0).utcMs;
  const out = [];
  for (let i = 0; i < days; i++) {
    out.push(new Date(noonMs - i * 24 * 60 * 60 * 1000));
  }
  return out;
}

function humanizeMs_(ms) {
  const elapsed = ms < 0 ? 0 : ms;
  if (elapsed < 1000) {
    return `${elapsed}ms`;
  }
  const totalSec = Math.round(elapsed / 1000);
  if (totalSec < 60) {
    return `${totalSec}s`;
  }
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return sec === 0 ? `${min}m` : `${min}m ${sec}s`;
}

function humanizeDate_(date) {
  if (!date) {
    return "<none>";
  }
  return Utilities.formatDate(date, getTz_(), "yyyy-MM-dd HH:mm:ss");
}
