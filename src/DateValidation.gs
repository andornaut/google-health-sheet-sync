// Return the first date violation among `datedRows` ([{ rowNum, date }] in
// sheet order) as a human-readable string, or null when valid. Comparison is
// by civil-date key (ymd, script time zone), so two rows on the same civil
// day count as duplicates even if their Date cells carry different times.
// Rows without a parseable Date are skipped by the caller, matching readRows,
// so they never sync and cannot place a datapoint at a bogus time. Pure.
function findRowDateViolation_(datedRows) {
  let prev = null;
  for (let i = 0; i < datedRows.length; i++) {
    const r = datedRows[i];
    const key = ymd(r.date);
    const year = Number(key.slice(0, 4));
    if (year < MIN_ROW_DATE_YEAR || year > MAX_ROW_DATE_YEAR) {
      return `row ${r.rowNum}: date ${key} is outside the allowed years ${
        MIN_ROW_DATE_YEAR
      }-${MAX_ROW_DATE_YEAR}`;
    }
    if (prev) {
      if (key === prev.key) {
        return `rows ${prev.rowNum} and ${r.rowNum} share the date ${key}`;
      }
      if (key < prev.key) {
        return `row ${r.rowNum} (${key}) is dated before row ${
          prev.rowNum
        } (${prev.key}); rows must be in increasing date order`;
      }
    }
    prev = { key, rowNum: r.rowNum };
  }
  return null;
}

// Read the Date column and return the first row-date violation (a
// human-readable string) or null. Every sync entry point runs this before
// syncing, so it reads only the one column and makes no Health API calls. It
// does NOT go through readRows: a missing Weight column and duplicate headers
// are left for syncDirtyRows to report, as is a missing Date column, which
// returns null here.
function validateRowDates_() {
  const sheet = getSheet_();
  const dateCol = getHeaderMap_(sheet).map[DATE_COLUMN_HEADER];
  if (!dateCol) {
    return null;
  }
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) {
    return null;
  }
  const values = sheet.getRange(2, dateCol, lastRow - 1, 1).getValues();
  const datedRows = [];
  values.forEach((v, idx) => {
    if (!v[0]) {
      return;
    }
    const date = toDate_(v[0]);
    if (date) {
      datedRows.push({ date, rowNum: idx + 2 });
    }
  });
  return findRowDateViolation_(datedRows);
}

// Shared date-validation guard for the time-based triggers (vs. syncOnEdit's
// uncaught throw): they fire on a schedule, so throwing here would email the
// owner every cycle until the sheet is fixed: log-and-skip instead. Returns
// true when the trigger should skip its run. The dirty flag is left
// untouched, so any backlog syncs on the first run after the fix.
function dateValidationBlocksTrigger_(triggerName) {
  const violation = validateRowDates_();
  if (!violation) {
    return false;
  }
  console.error(
    `${triggerName}: date validation failed; skipping: ${violation}`,
  );
  return true;
}

// Date-validation guard for the manual Sync-menu entry points: the user is
// present, so surface the violation as a toast (not an email or a buried
// log) and abort before any stamps are cleared or datapoints written.
// Returns true when the action should abort.
function dateValidationBlocksManual_() {
  const violation = validateRowDates_();
  if (!violation) {
    return false;
  }
  console.error(`date validation failed: ${violation}`);
  toast_(`Date validation failed: ${violation}`, 30);
  return true;
}
