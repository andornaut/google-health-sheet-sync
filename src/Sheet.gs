// Reset on every Apps Script execution, because each invocation gets a fresh V8
// context.
let cachedSheet_ = null;

function getSheet_() {
  if (cachedSheet_) {
    return cachedSheet_;
  }
  cachedSheet_ = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
  return cachedSheet_;
}

function getHeaderMap_(sheet) {
  const headers = sheet
    .getRange(1, 1, 1, Math.max(sheet.getLastColumn(), 1))
    .getValues()[0];
  const map = {};
  headers.forEach((h, i) => {
    map[String(h).trim()] = i + 1;
  });
  return { headers, map };
}

function ensureManagedColumns() {
  const sheet = getSheet_();
  const { map } = getHeaderMap_(sheet);
  // Refuse a tab that is not the workout log rather than adding hidden columns
  // to whichever tab happens to be leftmost.
  const missing = [DATE_COLUMN_HEADER, WEIGHT_COLUMN_HEADER].filter(
    (header) => !map[header],
  );
  if (missing.length > 0) {
    throw new Error(
      `The first tab, "${sheet.getName()}", has no ${missing.join(
        " or ",
      )} column. Add the header(s) to row 1, or move your data tab leftmost.`,
    );
  }
  MANAGED_COLUMN_HEADERS.forEach((header) => {
    let col = map[header];
    if (!col) {
      col = sheet.getLastColumn() + 1;
      // A range past the grid's last column throws.
      if (col > sheet.getMaxColumns()) {
        sheet.insertColumnAfter(sheet.getMaxColumns());
      }
      sheet.getRange(1, col).setValue(header);
      map[header] = col;
    }
    sheet.hideColumns(col);
  });
}

// The 1-based column of each header the sync reads or writes, or null when the
// sheet has no such column.
function columnNumbers_(map) {
  const col = (header) => map[header] || null;
  return {
    dateCol: col(DATE_COLUMN_HEADER),
    exerciseEditTimesCol: col(EXERCISE_EDIT_TIMES_COLUMN_HEADER),
    exerciseFirstEditedAtCol: col(EXERCISE_FIRST_EDITED_AT_COLUMN_HEADER),
    exerciseSyncedAtCol: col(EXERCISE_SYNCED_AT_COLUMN_HEADER),
    exercisesLastEditedAtCol: col(EXERCISES_LAST_EDITED_AT_COLUMN_HEADER),
    healthIdsCol: col(HEALTH_IDS_COLUMN_HEADER),
    matchedHealthSessionCol: col(MATCHED_HEALTH_SESSION_COLUMN_HEADER),
    weightCol: col(WEIGHT_COLUMN_HEADER),
    weightEditedAtCol: col(WEIGHT_EDITED_AT_COLUMN_HEADER),
    weightSyncedAtCol: col(WEIGHT_SYNCED_AT_COLUMN_HEADER),
  };
}

// The 1-based columns of the managed headers present on the sheet.
function managedColumnNumbers_(map) {
  return MANAGED_COLUMN_HEADERS.map((h) => map[h]).filter((c) => c);
}

// The exercise columns as [{ col, name }]: every non-blank header that is not
// Date, Weight or managed.
//
// Every non-blank header must be unique, not just exercise headers: two
// exercise columns sharing a name would silently merge two exercises into
// one, and a duplicated Date/Weight/managed header would make getHeaderMap_
// resolve to the LAST occurrence, so edits to the first column would be
// misclassified (a stray second "Weight" column turns the real one into an
// exercise column). Both are sheet misconfigurations to refuse loudly.
function exerciseColumns_(headers) {
  const reserved = [DATE_COLUMN_HEADER, WEIGHT_COLUMN_HEADER].concat(
    MANAGED_COLUMN_HEADERS,
  );
  const exerciseCols = [];
  const seenNames = new Set();
  const duplicateNames = new Set();
  headers.forEach((h, i) => {
    const name = String(h).trim();
    if (!name) {
      return;
    }
    if (seenNames.has(name)) {
      duplicateNames.add(name);
      return;
    }
    seenNames.add(name);
    if (reserved.indexOf(name) === -1) {
      exerciseCols.push({ col: i + 1, name });
    }
  });
  if (duplicateNames.size > 0) {
    throw new Error(
      `Duplicate column header(s): ${Array.from(duplicateNames)
        .sort()
        .join(", ")}. Each column header must be unique.`,
    );
  }
  return exerciseCols;
}

// Every column that is not Date, not Weight, and not managed, whether or not
// it has a header. Deliberately broader than exerciseColumns_ (which requires a
// non-blank header) because this feeds hasExerciseText, whose only job is to
// answer "is there any text here at all". Blanking or deleting an exercise
// column's HEADER would otherwise make every historical row look emptied and
// hand the backstop's reconciliation a whole sheet of datapoints to delete.
// The cost is that a scratch column with notes in it suppresses backstop
// reconciliation for that row; single-cell clears still reconcile via onEdit,
// and "Resync selected rows" still works.
function textColumnNumbers_(map, width) {
  const excluded = managedColumnNumbers_(map).concat([
    map[DATE_COLUMN_HEADER],
    map[WEIGHT_COLUMN_HEADER],
  ]);
  const textCols = [];
  for (let c = 1; c <= width; c++) {
    if (excluded.indexOf(c) === -1) {
      textCols.push(c);
    }
  }
  return textCols;
}

function hasText_(value) {
  return value !== null && value !== undefined && String(value).trim() !== "";
}

// The parsed content of one data row's cells, without the row's identity
// (rowNum, date) or ownership (healthIds, matchedHealthSessions) fields.
function parseRowContent_(cols, exerciseCols, textCols, cells) {
  const at = (col) => (col ? cells[col - 1] : "");
  const exercises = [];
  let hasUnreadableExercise = false;
  exerciseCols.forEach((c) => {
    if (unreadableEntries_(at(c.col)).length > 0) {
      hasUnreadableExercise = true;
    }
    const entries = parseExerciseCell(at(c.col));
    if (entries.length > 0) {
      exercises.push({ entries, name: c.name });
    }
  });
  return {
    bodyweight: parseBodyweight(at(cols.weightCol)),
    exerciseEditTimes: exerciseEditTimesToDates_(
      parseExerciseEditTimes_(at(cols.exerciseEditTimesCol)),
    ),
    exerciseFirstEditedAt: toDate_(at(cols.exerciseFirstEditedAtCol)),
    exerciseSyncedAt: String(at(cols.exerciseSyncedAtCol) || "").trim(),
    exercises,
    exercisesLastEditedAt: toDate_(at(cols.exercisesLastEditedAtCol)),
    // Raw-text presence, NOT parse results. "The parser produced nothing" and
    // "the cell is empty" are different claims, and only the second one means
    // the user cleared something. selectStaleDataPointRows_ deletes on that
    // second claim, so it must not be inferred from the first: an unparseable
    // cell (a reformat to "185 lb", a bodyweight outside the plausible
    // bounds, a typo) parses to nothing while plainly still holding data.
    hasExerciseText: textCols.some((c) => hasText_(at(c))),
    // An entry the grammar rejects. syncOneRow_ keeps the datapoint of a row
    // that has nothing else to send, since the user did not clear it.
    hasUnreadableExercise,
    hasWeightText: hasText_(at(cols.weightCol)),
    weightEditedAt: toDate_(at(cols.weightEditedAtCol)),
    weightSyncedAt: String(at(cols.weightSyncedAtCol) || "").trim(),
  };
}

// Read the data rows. Returns:
//   - cols: columnNumbers_ for the sheet.
//   - rows: the rows with a parseable Date, which are the syncable ones.
//   - allHealthIds: every data row's Created Health IDs, including the rows
//     dropped for a blank/unparseable Date. A dated row losing its Date must not
//     make its datapoints look untracked: orphan reconciliation would delete
//     them and foreign matching would offer them to another row as a "foreign"
//     session. Callers that need ownership (not row content) use this, not
//     `rows`.
//   - allMatchedSessions: `{ name, rowNum }` for every data row carrying a
//     Matched Health Session, including dropped ones. A dropped row can never be
//     ready to sync, so the foreign session it borrowed must stay excluded,
//     otherwise another row claims the same session's interval.
function readRows() {
  const sheet = getSheet_();
  const { headers, map } = getHeaderMap_(sheet);
  const cols = columnNumbers_(map);
  if (!cols.dateCol) {
    throw new Error(`Missing column: ${DATE_COLUMN_HEADER}`);
  }
  if (!cols.weightCol) {
    throw new Error(`Missing column: ${WEIGHT_COLUMN_HEADER}`);
  }
  const exerciseCols = exerciseColumns_(headers);

  const lastRow = sheet.getLastRow();
  const width = sheet.getLastColumn();
  const textCols = textColumnNumbers_(map, width);
  const values =
    lastRow < 2 ? [] : sheet.getRange(2, 1, lastRow - 1, width).getValues();

  const rows = [];
  const allHealthIds = [];
  const allMatchedSessions = [];
  values.forEach((cells, idx) => {
    const rowNum = idx + 2;
    const healthIds = cols.healthIdsCol
      ? parseHealthIds_(cells[cols.healthIdsCol - 1])
      : [];
    const matchedHealthSessions = cols.matchedHealthSessionCol
      ? parseMatchedHealthSessions_(cells[cols.matchedHealthSessionCol - 1])
      : [];
    healthIds.forEach((n) => allHealthIds.push(n));
    matchedHealthSessions.forEach((name) =>
      allMatchedSessions.push({ name, rowNum }),
    );
    const dateVal = cells[cols.dateCol - 1];
    const date = dateVal ? toDate_(dateVal) : null;
    if (!date) {
      return;
    }
    rows.push(
      Object.assign(
        { date, healthIds, matchedHealthSessions, rowNum },
        parseRowContent_(cols, exerciseCols, textCols, cells),
      ),
    );
  });
  return { allHealthIds, allMatchedSessions, cols, rows };
}

// Parse the Matched Health Session cell into a list of foreign session resource
// names. A row can borrow more than one when the day held more than one
// app-recorded workout, so the cell holds a JSON array. A bare resource name
// (the single-session format written before the cell became a list) parses as a
// one-element list, so an existing sheet keeps shielding the session it
// borrowed instead of offering it to another row.
function parseMatchedHealthSessions_(raw) {
  const text = String(raw || "").trim();
  if (!text) {
    return [];
  }
  if (text.charAt(0) !== "[") {
    return [text];
  }
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed)
      ? parsed.filter((n) => typeof n === "string" && n)
      : [];
  } catch (err) {
    console.warn(
      `parseMatchedHealthSessions_: could not parse "${text}": ${err}`,
    );
    return [];
  }
}

function writeMatchedHealthSessions(rowNum, matchedHealthSessionCol, names) {
  if (!matchedHealthSessionCol) {
    return;
  }
  const sheet = getSheet_();
  sheet
    .getRange(rowNum, matchedHealthSessionCol)
    .setValue(names && names.length > 0 ? JSON.stringify(names) : "");
}

function parseHealthIds_(raw) {
  const text = String(raw || "").trim();
  if (!text) {
    return [];
  }
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed)
      ? parsed.filter((s) => typeof s === "string")
      : [];
  } catch (err) {
    console.warn(`parseHealthIds_: could not parse "${text}": ${err}`);
    return [];
  }
}

// Parse the Exercise Edit Times cell into `{ <exercise column header>: { first:
// <ISO string>, last: <ISO string> } }`. Unparseable or wrong-shaped content
// yields {} rather than throwing: a row that loses this column must still sync,
// on the row-level timestamps, not abort the pass.
function parseExerciseEditTimes_(raw) {
  const text = String(raw || "").trim();
  if (!text) {
    return {};
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    console.warn(`parseExerciseEditTimes_: could not parse "${text}": ${err}`);
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {};
  }
  const out = {};
  Object.keys(parsed).forEach((name) => {
    const v = parsed[name];
    if (!v || typeof v !== "object") {
      return;
    }
    const entry = {};
    if (typeof v.first === "string" && v.first) {
      entry.first = v.first;
    }
    if (typeof v.last === "string" && v.last) {
      entry.last = v.last;
    }
    if (entry.first || entry.last) {
      out[name] = entry;
    }
  });
  return out;
}

// Merge one edit into a parsed Exercise Edit Times map: for every exercise
// column header in `names`, `first` is seeded only when absent (sticky, so a
// later correction keeps the exercise attributed to the session it was
// originally logged in) and `last` is overwritten. Entries for columns this
// edit did not touch are carried through untouched. Pure: returns a new map.
function mergeExerciseEditTimes_(prior, names, nowIso) {
  const out = {};
  Object.keys(prior || {}).forEach((name) => {
    out[name] = { first: prior[name].first, last: prior[name].last };
  });
  names.forEach((name) => {
    const entry = out[name] || {};
    out[name] = { first: entry.first || nowIso, last: nowIso };
  });
  return out;
}

// Convert a parsed Exercise Edit Times map to Date objects for consumption,
// dropping entries whose timestamps are unreadable.
function exerciseEditTimesToDates_(parsed) {
  const out = {};
  Object.keys(parsed).forEach((name) => {
    const first = parsed[name].first ? toDate_(parsed[name].first) : null;
    const last = parsed[name].last ? toDate_(parsed[name].last) : null;
    if (first || last) {
      out[name] = { first, last };
    }
  });
  return out;
}

function writeHealthIds(rowNum, healthIdsCol, names) {
  const sheet = getSheet_();
  sheet.getRange(rowNum, healthIdsCol).setValue(JSON.stringify(names));
}

function toDate_(value) {
  if (value instanceof Date) {
    return value;
  }
  const d = new Date(value);
  return isNaN(d.getTime()) ? null : d;
}

// Write a phase's Synced At cell: a timestamp stamps the row synced, "" marks it
// dirty.
function writeSyncedAt_(rowNum, syncedAtCol, value) {
  getSheet_().getRange(rowNum, syncedAtCol).setValue(value);
}

// Non-blocking status notification. ui.alert() is modal, and the time it waits
// counts against the 6-minute execution limit.
function toast_(msg, seconds) {
  SpreadsheetApp.getActiveSpreadsheet().toast(msg, "Sync", seconds);
}
