// The dirty rows with the phases each needs, newest-first so recent edits land
// in Health quickly when the row cap defers some of the backlog. Tie-break by
// rowNum descending for stable ordering within a single date. Pure.
//
// No debounce: onEdit syncs immediately and the poll/backstop retry, so a phase
// is ready as soon as it is dirty. There is no "still typing" wait; a poll
// firing mid-burst just re-pushes current state, and the idempotent exercise
// re-sync (syncOneRow_) skips the recreate when nothing changed.
function selectReadyRows_(rows) {
  return rows
    .map((row) => ({
      exerciseReady: !row.exerciseSyncedAt,
      row,
      weightReady: !row.weightSyncedAt,
    }))
    .filter((r) => r.exerciseReady || r.weightReady)
    .sort((a, b) => {
      const dateDiff = b.row.date.getTime() - a.row.date.getTime();
      return dateDiff !== 0 ? dateDiff : b.row.rowNum - a.row.rowNum;
    });
}

// Sync every ready row. Returns { errors, ok, unexpected }: the row counts, and
// a description of each row whose failure has to be reported to the owner.
//
// syncOneRow_ catches its own Health API failures and rethrows only a permanent
// one (isPermanentError_), after both phases have run. Anything else that
// reaches the catch here is sheet I/O failing on a Spreadsheets service error.
// If the write that failed was the id of a datapoint just created, that
// datapoint is left untracked, an orphan for reconciliation to reclaim.
//
// A failure is isolated to its row, and no failure count stops the pass. Rows
// are processed newest-first, so stopping would leave every older row unsynced,
// and a row that throws on every pass would block them indefinitely. Stopping
// early would not bound the orphans either, since the next pass re-creates what
// this one could not record.
//
// Reconciliation reclaims orphans only within ORPHAN_RECONCILE_LOOKBACK_DAYS,
// and it lists candidates by the DATAPOINT's own civil date, which is the row's
// Date and not its creation time. Orphans leaked for older rows (resyncAllRows
// over history) are never reclaimed. That is an accepted residual.
function syncReadyRows_(cols, foreignMatches, ready) {
  const { listErrorByRow, sessionsByRow } = foreignMatches;
  let ok = 0;
  let errors = 0;
  const unexpected = [];
  ready.forEach(({ exerciseReady, row, weightReady }, i) => {
    const listError = listErrorByRow[row.rowNum] || null;
    try {
      const synced = syncOneRow_(
        row,
        sessionsByRow[row.rowNum] || [],
        weightReady,
        exerciseReady && !listError,
        cols,
        i + 1,
        ready.length,
      );
      if (isPermanentError_(listError)) {
        throw listError;
      }
      if (synced && !listError) {
        ok++;
      } else {
        errors++;
      }
    } catch (err) {
      errors++;
      unexpected.push(`row ${row.rowNum}: ${err}`);
      console.error(
        `syncDirtyRows: error on row ${
          row.rowNum
        }; skipping it and continuing the pass: ${err}`,
      );
    }
  });
  return { errors, ok, unexpected };
}

// The message of the throw that reports a pass's unexpected row failures. The
// throw replaces the normal return, so the message has to carry the counts: on
// the manual entry points it is the text runSyncAndToast_ shows.
//
// Counts go FIRST and only the first few rows are named, because the toast
// truncates. Every failure is also logged individually in Executions. Pure.
function passFailureMessage_(ok, errors, deferredCount, unexpected) {
  const MAX_NAMED_FAILURES = 5;
  const named = unexpected.slice(0, MAX_NAMED_FAILURES);
  const unnamed = unexpected.length - named.length;
  return `${ok} synced, ${errors} error(s)${
    deferredCount > 0 ? `, ${deferredCount} deferred by the row cap` : ""
  }. Failed row(s): ${named.join("; ")}${
    unnamed > 0 ? `; +${unnamed} more (see Executions)` : ""
  }.`;
}

// Sync the dirty rows, up to MAX_ROWS_PER_SYNC. Returns the pass outcome as
// { deferred, errors, ok }, without `deferred` when there was nothing to sync.
// Throws on a misconfiguration retrying can't fix (missing columns, duplicate
// headers, no authorization), and, once every ready row was attempted, when any
// row failed on sheet I/O or a permanent API error. Transient per-row API
// failures only count as errors, since they retry.
function runSyncPass_() {
  const { allHealthIds, allMatchedSessions, cols, rows } = readRows();
  if (
    !cols.exerciseSyncedAtCol ||
    !cols.weightSyncedAtCol ||
    !cols.healthIdsCol
  ) {
    throw new Error(MISSING_COLUMNS_MESSAGE);
  }
  const ready = selectReadyRows_(rows);
  if (ready.length === 0) {
    return { errors: 0, ok: 0 };
  }

  // Checked once up front: without it an expired authorization surfaces only
  // as per-row errors that retry forever without telling the owner.
  getHealthAccessToken_();

  const deferredCount = Math.max(ready.length - MAX_ROWS_PER_SYNC, 0);
  if (deferredCount > 0) {
    console.info(
      `syncDirtyRows: ${ready.length} ready row(s); capping at ${
        MAX_ROWS_PER_SYNC
      }, deferring ${deferredCount} to next pass`,
    );
    ready.length = MAX_ROWS_PER_SYNC;
  } else {
    console.info(`syncDirtyRows: ${ready.length} ready row(s)`);
  }

  // Every exercise-dirty row creates its own datapoint; the matches only supply
  // a foreign session's interval to align timing when one overlaps the row's
  // edit window. See FOREIGN_MATCH_BUFFER_MS in Config.gs.
  const foreignMatches = resolveForeignMatches_(
    allHealthIds,
    allMatchedSessions,
    ready.filter((r) => r.exerciseReady).map((r) => r.row),
  );
  const { errors, ok, unexpected } = syncReadyRows_(
    cols,
    foreignMatches,
    ready,
  );
  if (unexpected.length > 0) {
    // Set the flag before throwing: a pass that throws skips finishPass_, which
    // leaves the flag as it was. A pass entered without one (only runSyncNow
    // does that) would leave these rows dirty with nothing scheduled to retry
    // them: flushPending returns early without the flag, and the backstop does
    // not look for dirty rows.
    markPendingDirty_();
    throw new Error(passFailureMessage_(ok, errors, deferredCount, unexpected));
  }
  return { deferred: deferredCount, errors, ok };
}

// Resolve the dirty flag after a pass that did not throw, and log its outcome:
//   - If a concurrent edit advanced the generation, an edit landed during the
//     pass that this pass didn't see (readRows snapshotted before it), or
//     syncOneRow_ marked a partial-progress row. Leave the new generation in
//     place so the next poll runs.
//   - Otherwise, if work remains (errors, deferred): write a fresh generation so
//     a future poll picks it up.
//   - Otherwise the pass fully drained the queue, safe to clear.
function finishPass_(genAtStart, { deferred, errors, ok }) {
  const props = PropertiesService.getScriptProperties();
  const concurrentEdit = props.getProperty(PENDING_DIRTY_KEY) !== genAtStart;
  const workRemaining = errors > 0 || deferred > 0;
  if (!concurrentEdit) {
    if (workRemaining) {
      markPendingDirty_();
    } else {
      props.deleteProperty(PENDING_DIRTY_KEY);
    }
  }
  // Bookend the pass: outcome counts plus whether the dirty flag survives
  // (so a reader knows if another poll will follow without inspecting it).
  console.info(
    `syncDirtyRows: pass complete, ${ok} synced, ${errors} error(s)${
      deferred ? `, ${deferred} deferred` : ""
    }${concurrentEdit ? ", concurrent edit landed" : ""}${
      workRemaining || concurrentEdit
        ? "; pending flag kept, next poll will retry."
        : "; queue drained."
    }`,
  );
}

function syncDirtyRows(lockWaitMs) {
  const lock = LockService.getScriptLock();
  const waitMs =
    lockWaitMs === undefined || lockWaitMs === null ? LOCK_WAIT_MS : lockWaitMs;
  if (!lock.tryLock(waitMs)) {
    if (waitMs > 0) {
      console.warn("syncDirtyRows: another run holds the lock; skipping.");
    } else {
      console.info(
        "syncDirtyRows: another run holds the lock; skipping this tick.",
      );
    }
    return null;
  }
  // Capture the dirty-marker generation at start. onEditMarkDirty advances it
  // on every edit (Date.now() string), so a concurrent edit during the pass
  // shows up as a mismatch at end-of-pass. The flag is NOT cleared here:
  // a hard kill (6-min Apps Script timeout, uncaught throw) before
  // finishPass_ would otherwise drop the signal and orphan the dirty rows
  // until the next manual sync or new edit.
  const genAtStart =
    PropertiesService.getScriptProperties().getProperty(PENDING_DIRTY_KEY);
  try {
    const result = runSyncPass_();
    finishPass_(genAtStart, result);
    return result;
  } catch (err) {
    // Re-throw so the failure propagates uncaught: Apps Script then emails the
    // script owner about the failed trigger execution (no MailApp needed), and
    // manual entry points still toast and land the error in Executions. The
    // dirty flag stays as it is (finishPass_ did not run) so the next poll
    // retries automatically once the cause is fixed: clearing it would orphan
    // already-dirty rows until some future edit. Repeated failure emails are
    // throttled via the trigger's notification cadence (Apps Script ▸ Triggers ▸
    // notifications), not by suppressing the retry.
    console.error(`syncDirtyRows: unrecoverable error: ${err}`);
    throw err;
  } finally {
    lock.releaseLock();
  }
}
