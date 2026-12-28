// Format an edited range using column header names: `Header[row]` for one
// cell, `H1,H2[row]` for multi-column, `Header[r1-r2]` for multi-row. Falls
// back to the range's bounding box when no cells had content (all-empty
// edits like clearing already-blank cells).
function describeEditRange_(
  headers,
  touched,
  firstRow,
  lastRow,
  firstCol,
  lastCol,
) {
  let cells = touched;
  if (cells.length === 0) {
    cells = [];
    for (let r = firstRow; r <= lastRow; r++) {
      for (let c = firstCol; c <= lastCol; c++) {
        cells.push({ col: c, row: r });
      }
    }
  }
  const seen = {};
  const headerList = [];
  let minRow = Infinity,
    maxRow = -Infinity;
  for (let i = 0; i < cells.length; i++) {
    const { col, row } = cells[i];
    const name = String(headers[col - 1] || "").trim() || `col${col}`;
    if (!seen[name]) {
      seen[name] = true;
      headerList.push(name);
    }
    if (row < minRow) {
      minRow = row;
    }
    if (row > maxRow) {
      maxRow = row;
    }
  }
  const rowDesc = minRow === maxRow ? String(minRow) : `${minRow}-${maxRow}`;
  return `${headerList.join(",")}[${rowDesc}]`;
}

function isBlankCell_(value) {
  return value === "" || value === null || value === undefined;
}

// Classify an edited range per phase by walking its cell values (not just its
// column indices). A range that spans empty cells (e.g. pasting only Date +
// Weight on a new row leaves the exercise columns in between empty) must not be
// treated as an exercise edit, so only cells with content count, unless
// `clearedContent` says the range is one cell that was just emptied.
//
// Weight-column edits affect only the weight datapoint and must NOT advance the
// row's exercise timestamps. Exercise columns (any non-managed column that isn't
// Date or Weight) advance Exercises Last Edited At. A Date edit is returned on
// its own: it advances no timestamp and marks only phases that already have a
// datapoint (rowsWithDataPoints_). Clearing a Date is not one, since readRows
// drops a row without a Date and the row keeps its datapoints.
//
// Relevance is tracked PER ROW, not per range. A multi-row edit is not uniform:
// pasting a block whose content sits in its first row leaves the rest of the
// range empty, and stamping those rows would clear their Synced At and overwrite
// their Exercises Last Edited At with now, inflating the recorded endTime of a
// row the user never touched and forcing a needless re-sync.
//
// Returns the rows to mark per phase, the exercise column headers each row's
// edit touched (keyed by trimmed header text, as readRows keys exercises), the
// cells that counted, and a description of each entry the parsers reject. Pure.
function classifyEdit_(
  cols,
  headers,
  managedCols,
  { clearedContent, firstCol, firstRow, values },
) {
  const exerciseRows = new Set();
  const weightRows = new Set();
  const dateRows = new Set();
  const exerciseNamesByRow = new Map();
  const touched = [];
  const unreadable = [];
  const numRows = values.length;
  for (let i = 0; i < numRows; i++) {
    for (let j = 0; j < values[i].length; j++) {
      const v = values[i][j];
      if (isBlankCell_(v) && !clearedContent) {
        continue;
      }
      const c = firstCol + j;
      const rowNum = firstRow + i;
      touched.push({ col: c, row: rowNum });
      if (managedCols.indexOf(c) !== -1) {
        continue;
      }
      if (c === cols.dateCol) {
        if (!isBlankCell_(v)) {
          dateRows.add(rowNum);
        }
        continue;
      }
      if (c === cols.weightCol) {
        weightRows.add(rowNum);
        if (hasText_(v) && parseBodyweight(v) === null) {
          unreadable.push(
            `${WEIGHT_COLUMN_HEADER} "${v}" in row ${rowNum} (expected ${
              MIN_BODYWEIGHT_LB
            }-${MAX_BODYWEIGHT_LB} lb)`,
          );
        }
        continue;
      }
      // Exercise-relevant only if this is a real exercise column. readRows
      // skips blank-header columns, so a scratch column parked to the right of
      // Weight contributes no content, and marking the row dirty for it would
      // advance Exercises Last Edited At, stretch the 'edit' interval's endTime,
      // and churn the datapoint for an edit that changes nothing the sync reads.
      // Blankness is decided exactly as readRows decides it
      // (`String(h).trim()`), so the two can't disagree on a header cell holding
      // a falsy-but-real value like 0; a column past the header row's width has
      // no header at all and counts as blank.
      const headerName =
        c - 1 < headers.length ? String(headers[c - 1]).trim() : "";
      if (headerName) {
        exerciseRows.add(rowNum);
        const names = exerciseNamesByRow.get(rowNum) || new Set();
        names.add(headerName);
        exerciseNamesByRow.set(rowNum, names);
        unreadableEntries_(v).forEach((entry) => {
          unreadable.push(`${headerName} "${entry}" in row ${rowNum}`);
        });
      }
    }
  }
  return {
    dateRows,
    exerciseNamesByRow,
    exerciseRows,
    touched,
    unreadable,
    weightRows,
  };
}

// Of the rows whose Date was edited, those with a recorded datapoint, per
// phase. Their data may have to move to the new day. A row with nothing
// recorded has nothing to move.
function rowsWithDataPoints_(sheet, healthIdsCol, rows) {
  const exercise = new Set();
  const weight = new Set();
  if (healthIdsCol && rows.size > 0) {
    const first = Math.min(...rows);
    const numRows = Math.max(...rows) - first + 1;
    const cells = sheet.getRange(first, healthIdsCol, numRows, 1).getValues();
    rows.forEach((r) => {
      const ids = splitHealthIdsByType_(parseHealthIds_(cells[r - first][0]));
      if (ids.exercise.length > 0) {
        exercise.add(r);
      }
      if (ids.weight.length > 0) {
        weight.add(r);
      }
    });
  }
  return { exercise, weight };
}

// The cells one edit covers, clamped to the data range, or null when none of
// them can be synced content (another tab, the header row, below the data).
function readEdit_(e) {
  const sheet = e.range.getSheet();
  if (sheet.getSheetId() !== getSheet_().getSheetId()) {
    return null;
  }

  const firstRow = e.range.getRow();
  if (firstRow < 2) {
    return null;
  }
  const rangeLastRow = e.range.getLastRow();
  const firstCol = e.range.getColumn();
  const lastCol = e.range.getLastColumn();
  // Bound the read to the data range. A selection can reach far past the data
  // (Ctrl+Shift+Down from row 2), and reading tens of thousands of cells inside
  // an onEdit trigger is the cost this avoids. It is NOT what keeps blank rows
  // from being stamped: only rows that held content are marked.
  const lastRow = Math.min(rangeLastRow, sheet.getLastRow());
  if (lastRow < firstRow) {
    return null;
  }
  const numRows = lastRow - firstRow + 1;
  const values = sheet
    .getRange(firstRow, firstCol, numRows, lastCol - firstCol + 1)
    .getValues();
  // A SINGLE-CELL clear of real content, detected via e.oldValue (Apps Script
  // supplies it for single-cell edits only), counts as an edit. That is a
  // latency optimization, not the correctness path: it reaches the delete paths
  // in syncOneRow_ within seconds. Correctness for every other shape of clear
  // (multi-cell, paste, a mixed range that blanks one cell while writing
  // another) belongs to selectStaleDataPointRows_ in the backstop, which
  // compares recorded datapoints against current content instead of trying to
  // infer intent from an event that does not carry the old values.
  const singleCell = firstRow === rangeLastRow && firstCol === lastCol;
  const clearedContent =
    singleCell &&
    isBlankCell_(values[0] && values[0][0]) &&
    !isBlankCell_(e.oldValue);
  return { clearedContent, firstCol, firstRow, lastCol, lastRow, values };
}

// Classify the edited range and apply phase-isolated dirty marking (clear the
// relevant Synced At stamp(s), advance edit timestamps, bump PENDING_DIRTY_KEY).
// Returns true when the row was marked dirty (so syncOnEdit knows to run an
// immediate sync), false on every no-op/early-return path.
function onEditMarkDirty(e) {
  if (!e || !e.range) {
    return false;
  }
  const edit = readEdit_(e);
  if (!edit) {
    return false;
  }
  const sheet = getSheet_();
  const { headers, map } = getHeaderMap_(sheet);
  const cols = columnNumbers_(map);
  if (!cols.exerciseSyncedAtCol) {
    return false;
  }

  const {
    dateRows,
    exerciseNamesByRow,
    exerciseRows,
    touched,
    unreadable,
    weightRows,
  } = classifyEdit_(cols, headers, managedColumnNumbers_(map), edit);
  const redated = rowsWithDataPoints_(sheet, cols.healthIdsCol, dateRows);
  const desc = describeEditRange_(
    headers,
    touched,
    edit.firstRow,
    edit.lastRow,
    edit.firstCol,
    edit.lastCol,
  );
  const phases = [];
  if (exerciseRows.size > 0 || redated.exercise.size > 0) {
    phases.push("exercise");
  }
  if (weightRows.size > 0 || redated.weight.size > 0) {
    phases.push("weight");
  }
  if (phases.length === 0) {
    console.info(`syncOnEdit: ${desc} no-op (nothing to sync)`);
    return false;
  }
  console.info(
    `syncOnEdit: ${desc}${
      edit.clearedContent ? " cleared" : ""
    } dirty=[${phases.join(",")}]`,
  );

  // Advanced BEFORE the marker writes so a throw mid-write still leaves the
  // flag set (the stamps already cleared by then make the row dirty, and the
  // next poll picks it up), and again AFTER them (below) so a sync pass that
  // read its start-of-pass generation before this edit but snapshotted the
  // sheet before these markers landed still sees a generation change and
  // keeps the flag, instead of draining and deleting it with this edit unseen.
  markPendingDirty_();
  // No lock: syncOneRow_'s Date and per-phase concurrent-edit guards re-check
  // at stamp time and defer the stamp if this update landed during an in-flight
  // sync.
  writeEditMarkers_(sheet, cols, {
    exerciseNamesByRow,
    exerciseRows,
    redated,
    weightRows,
  });
  markPendingDirty_();
  toastUnreadable_(unreadable);
  return true;
}

// Name the entries an edit left unreadable, which the sync cannot send. Only
// the first few: a toast truncates, and a bulk paste can hold many.
function toastUnreadable_(unreadable) {
  if (unreadable.length === 0) {
    return;
  }
  const MAX_NAMED = 3;
  const more = unreadable.length - MAX_NAMED;
  toast_(
    `Could not read, so not synced: ${unreadable
      .slice(0, MAX_NAMED)
      .join("; ")}${more > 0 ? `; +${more} more` : ""}.`,
    30,
  );
}

// Rewrite `col` for the row numbers in `rows` with next(current, rowNum),
// leaving every other row exactly as it was. Does nothing when the sheet lacks
// the column. Reads and writes the spanned block rather than each row, which is
// one read per column for the contiguous ranges edits almost always are, and
// skips the write when nothing would change.
function updateRows_(sheet, col, rows, next) {
  if (!col) {
    return;
  }
  let first = Infinity;
  let last = -Infinity;
  rows.forEach((r) => {
    first = Math.min(first, r);
    last = Math.max(last, r);
  });
  const range = sheet.getRange(first, col, last - first + 1, 1);
  const values = range.getValues();
  let changed = false;
  rows.forEach((r) => {
    const cells = values[r - first];
    const updated = next(cells[0], r);
    if (updated !== cells[0]) {
      cells[0] = updated;
      changed = true;
    }
  });
  if (changed) {
    range.setValues(values);
  }
}

// Apply the dirty markers for one edit. `marks.exerciseRows` / `marks.weightRows`
// are the row numbers that actually had content in the relevant columns, so each
// phase touches only its own rows and only its own columns:
//   - a weight edit must not advance the exercise timestamps, or a bodyweight
//     change would drag the exercise interval's endTime forward;
//   - a row inside the edited range that had no content in a phase's columns
//     must not be marked for that phase at all.
//
// `marks.redated` holds the rows whose Date was edited, per phase that has a
// datapoint. They only lose their stamp: the edit times still say when the
// content was typed.
function writeEditMarkers_(sheet, cols, marks) {
  const nowIso = new Date().toISOString();
  const clear = () => "";
  const setNow = () => nowIso;

  if (marks.redated.exercise.size > 0) {
    updateRows_(sheet, cols.exerciseSyncedAtCol, marks.redated.exercise, clear);
  }
  if (marks.redated.weight.size > 0) {
    updateRows_(sheet, cols.weightSyncedAtCol, marks.redated.weight, clear);
  }
  if (marks.exerciseRows.size > 0) {
    updateRows_(sheet, cols.exerciseSyncedAtCol, marks.exerciseRows, clear);
    // Sticky: the first exercise edit anchors the interval's startTime, which
    // must not drift forward as more sets are typed in.
    updateRows_(
      sheet,
      cols.exerciseFirstEditedAtCol,
      marks.exerciseRows,
      (current) => (isBlankCell_(current) ? nowIso : current),
    );
    // Advances every time: drives the interval's endTime and the exercise
    // phase's concurrent-edit guard.
    updateRows_(
      sheet,
      cols.exercisesLastEditedAtCol,
      marks.exerciseRows,
      setNow,
    );
    // Per-exercise timestamps: the same instant, recorded against each column
    // the edit actually touched.
    updateRows_(
      sheet,
      cols.exerciseEditTimesCol,
      Array.from(marks.exerciseNamesByRow.keys()),
      (current, rowNum) =>
        JSON.stringify(
          mergeExerciseEditTimes_(
            parseExerciseEditTimes_(current),
            Array.from(marks.exerciseNamesByRow.get(rowNum)),
            nowIso,
          ),
        ),
    );
  }

  if (marks.weightRows.size > 0) {
    updateRows_(sheet, cols.weightSyncedAtCol, marks.weightRows, clear);
    // Advances every time: drives the weight sample time and the weight phase's
    // concurrent-edit guard, so it must reflect the latest weight cell change.
    updateRows_(sheet, cols.weightEditedAtCol, marks.weightRows, setNow);
  }
}

// Write a fresh generation marker into PENDING_DIRTY_KEY. The value matters
// (syncDirtyRows compares start vs end to detect concurrent edits), so always
// advance it: never just re-write the same string.
function markPendingDirty_() {
  PropertiesService.getScriptProperties().setProperty(
    PENDING_DIRTY_KEY,
    String(Date.now()),
  );
}

// Re-dirty a set of rows: clear the requested synced stamp(s), persist the
// writes, and advance the dirty generation so the next sync pass re-processes
// them. Shared by the manual selective resync and the backstop; pass
// cols.exerciseCol and/or cols.weightCol for the phase(s) to re-dirty. (The
// "resync all rows" path clears its columns in a single batched setValues
// instead, so it doesn't route through here.)
function reDirtyRows_(rowNums, cols) {
  rowNums.forEach((rowNum) => {
    if (cols.exerciseCol) {
      writeSyncedAt_(rowNum, cols.exerciseCol, "");
    }
    if (cols.weightCol) {
      writeSyncedAt_(rowNum, cols.weightCol, "");
    }
  });
  SpreadsheetApp.flush();
  markPendingDirty_();
}
