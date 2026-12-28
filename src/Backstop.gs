// Select recent exercise rows to re-review, split by foreign-match state:
//   - wantMatched=false: rows not aligned to a foreign session (empty Matched
//     Health Session). Re-dirtying them lets a session that synced late align
//     the row on the next pass.
//   - wantMatched=true: rows already aligned. Re-dirtying them borrows the
//     foreign session's CURRENT interval, which catches a session whose end was
//     extended after the row's last sync.
//
// A row qualifies only when its Date falls within the last `lookbackDays` civil
// days and it has sendable exercise content. Re-dirtying is cheap because the
// exercise re-sync is idempotent: an unchanged row costs only reads. Pure.
function selectBackstopRows_(rows, nowMs, lookbackDays, wantMatched) {
  const recentKeys = new Set();
  recentCivilDates_(nowMs, lookbackDays).forEach((d) => {
    recentKeys.add(ymd(d));
  });
  // Cheapest test first: ymd is a time zone conversion, and
  // hasSendableExercises_ a nested loop.
  return rows.filter(
    (r) =>
      (wantMatched
        ? r.matchedHealthSessions.length > 0
        : r.matchedHealthSessions.length === 0) &&
      recentKeys.has(ymd(r.date)) &&
      hasSendableExercises_(r.exercises),
  );
}

// Rows whose recorded Health datapoints contradict their cells: an exercise
// datapoint tracked for a row whose exercise cells are empty, or a weight
// datapoint tracked for a row whose Weight is empty. Returns { exerciseRowNums,
// weightRowNums }.
//
// This reconciles CLEARED content, from state rather than from events.
// onEditMarkDirty cannot tell whether a multi-cell edit cleared something,
// because Apps Script supplies `oldValue` for single cells only. Comparing the
// cells with Created Health IDs catches a clear however it was made: single
// cell, multi-cell, paste, or a mixed range that blanks one cell while writing
// another.
//
// Only rows stamped synced are returned: the next pass picks up a dirty row
// regardless. Once the sync drops the id, the row stops matching.
//
// This DELETES data, so emptiness is read from the raw cells (hasExerciseText /
// hasWeightText) and not from the parse result. An unparseable cell parses to
// nothing while still holding the user's data, so treating "the parser produced
// nothing" as "the user cleared it" would turn a parser or schema change into a
// mass deletion across all history. The caller also limits the count, via
// STALE_RECONCILE_MAX_ROWS.
//
// Not covered: a row whose Date is blank, which readRows drops. It keeps its
// datapoints by design. Pure.
function selectStaleDataPointRows_(rows) {
  const exerciseRowNums = [];
  const weightRowNums = [];
  rows.forEach((r) => {
    const split = splitHealthIdsByType_(r.healthIds);
    if (
      r.exerciseSyncedAt &&
      split.exercise.length > 0 &&
      !hasSendableExercises_(r.exercises) &&
      !r.hasExerciseText
    ) {
      exerciseRowNums.push(r.rowNum);
    }
    if (
      r.weightSyncedAt &&
      split.weight.length > 0 &&
      r.bodyweight === null &&
      !r.hasWeightText
    ) {
      weightRowNums.push(r.rowNum);
    }
  });
  return { exerciseRowNums, weightRowNums };
}

// The rows whose recorded datapoints contradict their content, i.e. the user
// cleared cells, as { error, exerciseRowNums, weightRowNums }. Deliberately NOT
// bounded by BACKSTOP_LOOKBACK_DAYS: the scan is pure sheet state with no API
// calls, a clear on an old row is exactly the case nothing else recovers, and
// the set is normally empty.
//
// The destructive branch is bounded by count instead. Clearing cells is
// human-scale; a stale set past STALE_RECONCILE_MAX_ROWS is evidence of a
// systemic change (a column deleted, a bulk reformat) where reconciling would
// destroy history rather than repair it. No rows are returned then, rather than
// part of them, so the sheet is left exactly as found, and `error` is set for
// the caller to throw once the foreign re-review is done, so that Apps Script
// emails the owner. Pure.
function clearedRowsToReconcile_(rows) {
  const { exerciseRowNums, weightRowNums } = selectStaleDataPointRows_(rows);
  // A row cleared in both phases is one row.
  const staleCount = new Set(exerciseRowNums.concat(weightRowNums)).size;
  if (staleCount > STALE_RECONCILE_MAX_ROWS) {
    return {
      error: new Error(
        `backstop: ${staleCount} rows look cleared (limit ${
          STALE_RECONCILE_MAX_ROWS
        }). That is more than a person clears by hand, so this is` +
          ` probably a column or format change rather than a clear. Reconciling nothing;` +
          ` use Sync ▸ Resync selected rows if the change really was intended.`,
      ),
      exerciseRowNums: [],
      weightRowNums: [],
    };
  }
  return { error: null, exerciseRowNums, weightRowNums };
}

// Reconcile the orphans of both data types. Each is independent: a failure is
// logged and does not stop the other or the rest of the backstop. Takes the
// full-sheet id list, which includes rows readRows drops for a
// blank/unparseable Date.
function reconcileOrphans_(allHealthIds, nowMs) {
  [
    ["exercise", reconcileExerciseOrphans_],
    ["weight", reconcileWeightOrphans_],
  ].forEach(([label, reconcile]) => {
    try {
      reconcile(allHealthIds, nowMs, ORPHAN_RECONCILE_LOOKBACK_DAYS);
    } catch (err) {
      console.warn(
        `backstop: ${label} orphan reconciliation failed (continuing): ${err}`,
      );
    }
  });
}

// Backstop trigger (every BACKSTOP_INTERVAL_HOURS). Reconciles orphaned
// datapoints, then re-dirties the rows that the next flushPending should sync
// again:
//   - recent unmatched exercise rows, to align a foreign session that synced
//     after the row was pushed, with no further edit to fire onEdit;
//   - recent matched exercise rows, to borrow a foreign interval that changed
//     after the row's last sync;
//   - rows whose cells were cleared (clearedRowsToReconcile_).
//
// Separate from the POLL_INTERVAL_MIN poll so that the foreign re-review does
// not query the Health API on every poll. The cost is that a late foreign
// session aligns within hours rather than minutes. No arguments, so it can be
// run from the editor.
function backstop() {
  if (dateValidationBlocksTrigger_("backstop")) {
    return;
  }
  // Hold the script lock for the whole run. Orphan reconciliation deletes
  // datapoints no row references; without the lock it could delete one that an
  // in-flight syncOneRow_ has POSTed but not yet recorded. The lock also
  // guarantees that the readRows snapshot holds every persisted ID. If a sync
  // holds the lock, skip: the next backstop run retries.
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS)) {
    console.warn("backstop: another run holds the lock; skipping this run.");
    return;
  }
  try {
    const now = Date.now();
    const { allHealthIds, cols, rows } = readRows();

    reconcileOrphans_(allHealthIds, now);

    if (!cols.exerciseSyncedAtCol) {
      console.warn(`backstop: ${MISSING_COLUMNS_MESSAGE}`);
      return;
    }
    // A row is either matched or unmatched, so the union needs no dedup.
    const unmatched = selectBackstopRows_(
      rows,
      now,
      BACKSTOP_LOOKBACK_DAYS,
      false,
    );
    const matched = selectBackstopRows_(
      rows,
      now,
      BACKSTOP_LOOKBACK_DAYS,
      true,
    );
    // Plus the rows whose cells were cleared. Disjoint from the foreign-match
    // selections above by construction (those require sendable exercise content,
    // the stale exercise set requires none), so the concat needs no dedup.
    const stale = clearedRowsToReconcile_(rows);
    const exerciseTargets = unmatched
      .concat(matched)
      .map((r) => r.rowNum)
      .concat(stale.exerciseRowNums);
    const weightTargets = stale.weightRowNums;
    if (exerciseTargets.length > 0) {
      reDirtyRows_(exerciseTargets, { exerciseCol: cols.exerciseSyncedAtCol });
    }
    if (weightTargets.length > 0) {
      reDirtyRows_(weightTargets, { weightCol: cols.weightSyncedAtCol });
    }
    console.info(
      `backstop: re-dirtied ${exerciseTargets.length} exercise row(s) (${
        unmatched.length
      } unmatched, ${matched.length} matched for foreign re-review, ${
        stale.exerciseRowNums.length
      } stale) and ${weightTargets.length} stale weight row(s).`,
    );
    if (stale.error) {
      throw stale.error;
    }
  } finally {
    lock.releaseLock();
  }
}

// Given datapoint candidates listed across the reconciliation window (each an
// object carrying at least `name` and `googleWebClientId`) and the set of
// datapoint names already tracked in some row's Created Health IDs (an object
// used as a name -> true set), return the candidate names safe to delete as
// orphans: created by the SAME web client that owns our tracked datapoints, but
// referenced by no row.
//
// "Our client" is derived from the candidates themselves (the
// googleWebClientId of any candidate that IS tracked) rather than from a
// configured value, so we only ever delete datapoints from the exact client
// that created the ones we still track. Foreign device / first-party / in-app-
// assistant sessions (null googleWebClientId) and any other web app are never
// selected. If no tracked candidate is present we can't attribute ownership,
// so nothing is returned. Type-agnostic and pure (no API/sheet access): used
// for both exercise and weight reconciliation.
function selectOrphanDataPointNames_(candidates, knownNames) {
  const ourClientIds = ownWebClientIds_(knownNames, candidates);
  const orphans = [];
  candidates.forEach((c) => {
    if (knownNames[c.name]) {
      return;
    }
    if (ourClientIds.has(c.googleWebClientId)) {
      orphans.push(c.name);
    }
  });
  return orphans;
}

// Delete sync-created datapoints of one data type that no row's Created Health
// IDs references: orphans leaked by the two accepted create windows (a create
// POST that succeeded server-side but timed out client-side and was retried; a
// 6-minute hard kill after the POST returned but before the ID was persisted).
// `typeKey` selects the splitHealthIdsByType_ bucket ('exercise' or 'weight')
// and `listOnDate(date)` lists same-type candidates for a civil date (each with
// `name` + `googleWebClientId`). Scans the last `lookbackDays` civil days,
// derives ownership from the listed datapoints (see selectOrphanDataPointNames_),
// and deletes the orphans. Each delete is independent: a failure (including a
// 403 if a name turns out to be foreign) is logged and skipped, never aborting
// the rest. Must run under the script lock (see backstop) so an in-flight
// sync's not-yet-persisted create can't be mistaken for an orphan.
//
// `allHealthIds` must be readRows' full-sheet id list, NOT the ids reachable
// from its `rows`: a row whose Date is blank or unparseable is absent from
// `rows` while its datapoints are still live, and reconciling against the
// narrower set would delete them.
function reconcileDataPointOrphans_(
  allHealthIds,
  nowMs,
  lookbackDays,
  typeKey,
  listOnDate,
) {
  const tag = `reconcileDataPointOrphans_(${typeKey})`;
  const known = {};
  splitHealthIdsByType_(allHealthIds)[typeKey].forEach((n) => {
    known[n] = true;
  });

  const candidates = [];
  recentCivilDates_(nowMs, lookbackDays).forEach((date) => {
    try {
      listOnDate(date).forEach((c) => candidates.push(c));
    } catch (err) {
      console.warn(`${tag}: list failed for ${ymd(date)}: ${err}`);
    }
  });

  const orphans = selectOrphanDataPointNames_(candidates, known);
  if (orphans.length === 0) {
    console.info(
      `${tag}: no orphans found (${candidates.length} datapoint(s) scanned).`,
    );
    return;
  }
  let deleted = 0;
  orphans.forEach((name) => {
    try {
      deleteDataPointsByName([name]);
      deleted++;
      console.info(`${tag}: deleted orphan ${name}`);
    } catch (err) {
      console.warn(`${tag}: delete failed for ${name}: ${err}`);
    }
  });
  console.info(
    `${tag}: removed ${deleted} of ${orphans.length} orphan datapoint(s).`,
  );
}

function reconcileExerciseOrphans_(allHealthIds, nowMs, lookbackDays) {
  reconcileDataPointOrphans_(
    allHealthIds,
    nowMs,
    lookbackDays,
    "exercise",
    listStrengthOnDate,
  );
}

function reconcileWeightOrphans_(allHealthIds, nowMs, lookbackDays) {
  reconcileDataPointOrphans_(
    allHealthIds,
    nowMs,
    lookbackDays,
    "weight",
    listWeightOnDate,
  );
}
