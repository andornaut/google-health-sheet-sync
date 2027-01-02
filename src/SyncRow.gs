// True when an existing exercise datapoint (the GET response) already carries
// the target interval and notes, so a re-sync can skip the edit. Compares
// interval start/end in absolute ms (the offsets are derived from the same
// instants, so ms equality suffices) and the notes string exactly. A missing interval/endpoint counts as changed so
// the row edits it. Pure (no API/sheet access).
function exerciseUnchanged_(
  prior,
  targetStartUtcMs,
  targetEndUtcMs,
  targetNotes,
) {
  const ex = prior && prior.exercise;
  const i = ex && ex.interval;
  if (!i || !i.startTime || !i.endTime) {
    return false;
  }
  if (new Date(i.startTime).getTime() !== targetStartUtcMs) {
    return false;
  }
  if (new Date(i.endTime).getTime() !== targetEndUtcMs) {
    return false;
  }
  return (ex.notes || "") === (targetNotes || "");
}

// Delete a row's prior datapoints of one type, ONE NAME PER CALL. Returns the
// names that must stay in Created Health IDs (their delete genuinely failed, so
// the next sync retries them) and the errors. A 404 counts as already deleted
// (the datapoint was removed in the Health app) and its name is dropped;
// retrying a delete that can never succeed would hold the row dirty and
// re-issue the same call every poll.
//
// Per-name rather than one batched deleteDataPointsByName call because
// :batchDelete fails as a unit: one missing name would 404 the whole batch, and
// treating that as "all deleted" would drop still-live siblings from the sheet,
// leaving them untracked and reclaimable only by orphan reconciliation (never,
// for a row older than ORPHAN_RECONCILE_LOOKBACK_DAYS). Rows normally carry a
// single id per type, so this is the same one call in the common case.
function deletePriorDataPoints_(tag, label, names) {
  const errors = [];
  const remaining = [];
  console.info(
    `${tag}: deleting ${names.length} previous ${label} datapoint(s)`,
  );
  names.forEach((name) => {
    try {
      deleteDataPointsByName([name]);
    } catch (err) {
      if (isNotFoundError_(err)) {
        console.warn(
          `${tag}: previous ${label} datapoint not found (404); treating as deleted: ${name}`,
        );
        return;
      }
      console.error(
        `${tag}: delete previous ${label} datapoint failed (${name}): ${err}`,
      );
      errors.push(err);
      remaining.push(name);
    }
  });
  return { errors, remaining };
}

// Read every prior exercise datapoint of a row, for the 'prior' timing source
// and the idempotency check. Every prior, not just the first: a row can hold
// one datapoint per app-recorded workout. A 404 means the datapoint is gone, so
// it is left out and recreated. Any other failure is returned as an error and
// fails the phase: treating an unread prior as absent would lose its recorded
// times.
function readPriorExercises_(tag, names) {
  const errors = [];
  const priors = [];
  names.forEach((name) => {
    try {
      priors.push({ dp: getDataPoint(name), name });
    } catch (err) {
      if (isNotFoundError_(err)) {
        console.warn(
          `${tag}: prior exercise ${name} not found (404); will recreate.`,
        );
        return;
      }
      console.error(
        `${tag}: GET prior exercise ${name} failed; will retry next sync: ${err}`,
      );
      errors.push(err);
    }
  });
  return { errors, priors };
}

// Read the sampleTime of the row's weight datapoint: the PATCH body has to echo
// it back, and its day shows whether the row's Date was corrected since. A 404
// drops the stale names, so the row POSTs a fresh datapoint instead of
// requesting a name that 404s forever.
function readPriorWeight_(tag, names) {
  try {
    const dp = getDataPoint(names[0]);
    return {
      errors: [],
      names,
      sampleTime: (dp && dp.weight && dp.weight.sampleTime) || null,
    };
  } catch (err) {
    if (isNotFoundError_(err)) {
      console.warn(
        `${tag}: prior weight datapoint not found (404); dropping stale ID and recreating.`,
      );
      return { errors: [], names: [], sampleTime: null };
    }
    console.warn(
      `${tag}: GET prior weight failed; PATCH will fail and the row will retry: ${err}`,
    );
    return { errors: [err], names, sampleTime: null };
  }
}

// PATCH the row's weight datapoint in place, at `sampleTime`, so Created Health
// IDs doesn't churn. Returns the errors.
function patchPriorWeight_(tag, prior, sampleTime, bodyweight) {
  if (!sampleTime) {
    const reason =
      prior.errors.length > 0
        ? "prior weight GET failed"
        : "prior datapoint missing sampleTime";
    const message = `${tag}: patchWeight skipped (${reason}); will retry next sync.`;
    console.error(message);
    return [new Error(message)];
  }
  try {
    patchWeight(prior.names[0], sampleTime, bodyweight);
    console.info(`${tag}: patchWeight(${bodyweight} lb) -> ${prior.names[0]}`);
    return [];
  } catch (err) {
    console.error(`${tag}: patchWeight failed: ${err}`);
    return [err];
  }
}

// POST the row's first weight datapoint. Returns { errors, ids }.
//
// Persists the id immediately so a 6-minute kill before the end-of-row write
// can't orphan a freshly-created datapoint we no longer have a sheet reference
// for. An id whose persist failed is still returned, for that later write.
function createRowWeight_(tag, persistIds, timing, bodyweight) {
  console.info(`${tag}: timing weight=${timing.weightSource}`);
  const sample = timing.weight;
  const ids = [];
  try {
    // createWeightAt throws if the create returns no resource name, so a
    // returned name is always usable here.
    const name = createWeightAt(sample.utcMs, sample.offsetSeconds, bodyweight);
    ids.push(name);
    persistIds(ids);
    console.info(`${tag}: createWeightAt(${bodyweight} lb) -> ${name}`);
    return { errors: [], ids };
  } catch (err) {
    console.error(`${tag}: createWeightAt failed: ${err}`);
    return { errors: [err], ids };
  }
}

// Weight phase: reconcile the row's weight datapoint with its bodyweight.
// Returns { errors, ids }, where `ids` are the weight names the row now tracks.
function syncWeight_(tag, persistIds, timing, prior, row) {
  const hasBodyweight = row.bodyweight !== null;
  if (prior.names.length === 0) {
    return hasBodyweight
      ? createRowWeight_(tag, persistIds, timing, row.bodyweight)
      : { errors: [], ids: [] };
  }
  if (hasBodyweight) {
    // Every weight is sampled on its row's Date, so another day means that the
    // Date was corrected. An unread sampleTime has no day and is not moved.
    const { physicalTime, utcOffset } = prior.sampleTime || {};
    const day = recordedDay_(physicalTime, utcOffset);
    const isOnOtherDay = day !== null && day !== ymd(row.date);
    const sampleTime = isOnOtherDay
      ? buildSampleTimeFromUtc_(
          timing.weight.utcMs,
          timing.weight.offsetSeconds,
        )
      : prior.sampleTime;
    return {
      errors: patchPriorWeight_(tag, prior, sampleTime, row.bodyweight),
      ids: prior.names,
    };
  }
  if (row.hasWeightText) {
    // Unreadable is not cleared: keep the datapoint until it is corrected.
    console.warn(`${tag}: Weight is unreadable; keeping its datapoint.`);
    return { errors: [], ids: prior.names };
  }
  const { errors, remaining } = deletePriorDataPoints_(
    tag,
    "weight",
    prior.names,
  );
  return { errors, ids: remaining };
}

// The prior datapoint whose interval the null-session group may reuse: one that
// is not a session's own, so the group does not take a session's interval over
// its own. Falls back to the first prior. Null when none was recorded for the
// row's current Date, so a row whose Date was corrected is timed anew. Pure.
function unattributedPrior_(sessions, row, priors) {
  const onRowDate = priors.filter((p) => priorIsOnRowDate_(row, p.dp));
  const outsideSessions = onRowDate.find((p) => {
    const i = p.dp.exercise && p.dp.exercise.interval;
    const startMs = i ? new Date(i.startTime).getTime() : NaN;
    return !sessions.some(
      (s) =>
        startMs === s.entryStartUtcMs ||
        (startMs >= Math.floor(s.startUtcMs / 1000) * 1000 &&
          startMs <= s.endUtcMs),
    );
  });
  const prior = outsideSessions || onRowDate[0];
  return prior ? prior.dp : null;
}

// Resolve one group's timing. A session group gets its session's interval, which
// exerciseTargets_ replaces with that of the session's entry.
// The null-session group is timed from ITS OWN exercises' edit window
// (groupEditWindow_): after the attributed exercises are split away, the
// row-level first..last span covers the app workouts too, and would stretch
// this group's datapoint across them. The same resolver rules (on-date gate,
// span-vs-MAX, prior fallback, clamps) apply to the narrowed window.
function groupTiming_(unattributedPrior, row, group) {
  if (group.session) {
    return resolveRowTiming_(row, null, group.session);
  }
  const w = groupEditWindow_(row, row.exerciseEditTimes, group.exercises);
  return resolveRowTiming_(
    Object.assign({}, row, {
      exerciseFirstEditedAt: w.first,
      exercisesLastEditedAt: w.last,
    }),
    unattributedPrior,
    null,
  );
}

// Milliseconds that two intervals share; 0 or less when they do not overlap.
function overlapMs_(a, b) {
  return (
    Math.min(a.endUtcMs, b.endUtcMs) - Math.max(a.startUtcMs, b.startUtcMs)
  );
}

// The target that a group timed at `interval` has to join, or null when it gets
// its own datapoint. A group outside every session joins the target whose
// workout or entry it overlaps most; a session group joins only one with the
// same workout interval, since each workout keeps its own entry. Pure.
function targetToJoin_(targets, interval, isSessionGroup) {
  let best = null;
  let bestOverlapMs = 0;
  targets.forEach((t) => {
    const sharedMs = Math.max(
      overlapMs_(t.workout, interval),
      isSessionGroup ? 0 : overlapMs_(t.interval, interval),
    );
    const isSameInterval =
      t.workout.startUtcMs === interval.startUtcMs &&
      t.workout.endUtcMs === interval.endUtcMs;
    if (sharedMs > bestOverlapMs && (isSameInterval || !isSessionGroup)) {
      best = t;
      bestOverlapMs = sharedMs;
    }
  });
  return best;
}

// The interval of the datapoint that carries a session's exercises. Pure.
function entryInterval_(session) {
  return {
    endOffsetSeconds: session.endUtcOffsetSeconds,
    endUtcMs: session.entryEndUtcMs,
    startOffsetSeconds: session.endUtcOffsetSeconds,
    startUtcMs: session.entryStartUtcMs,
  };
}

// The datapoints the row's exercise groups should produce, each with its
// interval and notes. The notes give the workout's length, not the entry's. A
// create that overlaps one of our datapoints can return the existing one and
// silently discard the new body, notes included, so a group that would overlap
// another is merged into it (see targetToJoin_). Relies on
// partitionExercisesBySession_ putting the null-session group last.
function exerciseTargets_(sessions, priors, row, groups) {
  const unattributedPrior = unattributedPrior_(sessions, row, priors);
  const targets = [];
  groups.forEach((g) => {
    const { exercise, exerciseSource } = groupTiming_(
      unattributedPrior,
      row,
      g,
    );
    const isSessionGroup = Boolean(g.session);
    const joined = targetToJoin_(targets, exercise, isSessionGroup);
    if (joined) {
      joined.exercises = joined.exercises.concat(g.exercises);
      return;
    }
    targets.push({
      exercises: g.exercises,
      interval: isSessionGroup ? entryInterval_(g.session) : exercise,
      isForeignAligned: isSessionGroup,
      source: exerciseSource,
      workout: exercise,
    });
  });
  return targets.map((t) => ({
    interval: t.interval,
    isForeignAligned: t.isForeignAligned,
    notes: buildNotes(t.workout.endUtcMs - t.workout.startUtcMs, t.exercises),
    source: t.source,
  }));
}

// Split targets into those an existing datapoint already satisfies (returned as
// the kept names) and those still to write. Priors are matched by CONTENT, not
// by position: a row can hold several, in no stable order. Each prior is claimed
// at most once. Pure.
function matchTargetsToPriors_(priors, targets) {
  const claimed = new Set();
  const unmatched = [];
  targets.forEach((t) => {
    const match = priors.find(
      (p) =>
        !claimed.has(p.name) &&
        exerciseUnchanged_(
          p.dp,
          t.interval.startUtcMs,
          t.interval.endUtcMs,
          t.notes,
        ),
    );
    if (match) {
      claimed.add(match.name);
    } else {
      unmatched.push(t);
    }
  });
  return { keptNames: Array.from(claimed), unmatched };
}

// Assign each target a spare prior datapoint to edit into it: one with the same
// start if there is one, so that an entry whose notes changed stays where it is,
// else any. Returns { edits, toCreate }, with `toCreate` the targets left over.
// Pure.
function assignEdits_(spares, targets) {
  const spareByName = new Map(spares.map((p) => [p.name, p.dp]));
  const edits = new Map();
  const assign = (target, name) => {
    if (name) {
      spareByName.delete(name);
      edits.set(target, name);
    }
  };
  targets.forEach((t) => {
    const sameStart = Array.from(spareByName).find(([, dp]) => {
      const i = dp && dp.exercise && dp.exercise.interval;
      return i && new Date(i.startTime).getTime() === t.interval.startUtcMs;
    });
    assign(t, sameStart && sameStart[0]);
  });
  targets
    .filter((t) => !edits.has(t))
    .forEach((t) => assign(t, spareByName.keys().next().value));
  return {
    edits: targets
      .filter((t) => edits.has(t))
      .map((target) => ({ name: edits.get(target), target })),
    toCreate: targets.filter((t) => !edits.has(t)),
  };
}

// Edit prior datapoints into their targets, stopping at the first failure.
// Returns { editedNames, errors, unapplied }, with `unapplied` the targets whose
// edit the API accepted without applying it.
function editExercises_(tag, edits) {
  const editedNames = [];
  const unapplied = [];
  for (const { name, target } of edits) {
    try {
      if (updateExerciseAt(name, target.interval, target.notes)) {
        editedNames.push(name);
        console.info(`${tag}: updateExerciseAt -> ${name}`);
      } else {
        unapplied.push(target);
        console.warn(`${tag}: edit not applied; will recreate ${name}`);
      }
    } catch (err) {
      console.error(`${tag}: updateExerciseAt failed (${name}): ${err}`);
      return { editedNames, errors: [err], unapplied };
    }
  }
  return { editedNames, errors: [], unapplied };
}

// The error for a create that returned a datapoint the row already tracks: the
// API kept that one and discarded the new exercises.
function discardedCreateError_(name) {
  const err = new Error(
    `Health returned the existing datapoint ${name} and discarded the new exercises`,
  );
  err.isPermanent = true;
  return err;
}

// POST the targets in order, stopping at the first failure. `trackedIds` are the
// exercise names the row keeps; returns { errors, ids } with the created names
// appended. Persists after each create, for the reason createRowWeight_ gives.
function createExercises_(tag, persistIds, trackedIds, targets) {
  const ids = trackedIds.slice();
  for (const t of targets) {
    try {
      // createExerciseAt throws if the create returns no resource name, so a
      // returned name is always usable here.
      const name = createExerciseAt(
        t.interval.startUtcMs,
        t.interval.startOffsetSeconds,
        t.interval.endUtcMs,
        t.interval.endOffsetSeconds,
        t.notes,
      );
      if (ids.indexOf(name) !== -1) {
        throw discardedCreateError_(name);
      }
      ids.push(name);
      persistIds(ids);
      console.info(
        `${tag}: createExerciseAt${
          t.isForeignAligned ? " (foreign-aligned)" : ""
        } -> ${name}`,
      );
    } catch (err) {
      console.error(`${tag}: createExerciseAt failed: ${err}`);
      return { errors: [err], ids };
    }
  }
  return { errors: [], ids };
}

// Reconcile the row's exercise datapoints with its exercises: one datapoint per
// app-recorded workout they were logged during, plus one for those that match
// none. Returns { errors, ids, sessionNames }: the exercise names the row now
// tracks and the foreign sessions it borrowed.
//
// A target that an existing datapoint already matches keeps it, so an unchanged
// re-sync costs only the prior GETs. The others edit the datapoints left over,
// and only then are surplus ones deleted and missing ones created.
function reconcileExercises_(
  tag,
  persistIds,
  sessions,
  priors,
  priorNames,
  row,
) {
  const groups = partitionExercisesBySession_(
    sessions,
    row.exerciseEditTimes,
    row.exerciseFirstEditedAt,
    row.exercises,
  );
  const sessionNames = groups
    .filter((g) => g.session)
    .map((g) => g.session.name);
  const targets = exerciseTargets_(sessions, priors, row, groups);
  if (targets.length > 0) {
    console.info(
      `${tag}: timing exercise=[${targets.map((t) => t.source).join(",")}]`,
    );
  }

  const { keptNames, unmatched } = matchTargetsToPriors_(priors, targets);
  if (keptNames.length > 0) {
    console.info(
      `${tag}: ${keptNames.length} exercise datapoint(s) unchanged; skip edit`,
    );
  }
  const { edits, toCreate } = assignEdits_(
    priors.filter((p) => keptNames.indexOf(p.name) === -1),
    unmatched,
  );
  const edited = editExercises_(tag, edits);
  if (edited.errors.length > 0) {
    return { errors: edited.errors, ids: priorNames, sessionNames };
  }
  const trackedNames = keptNames.concat(edited.editedNames);
  const staleNames = priorNames.filter((n) => trackedNames.indexOf(n) === -1);
  if (staleNames.length > 0) {
    const { errors, remaining } = deletePriorDataPoints_(
      tag,
      "exercise",
      staleNames,
    );
    // A surviving stale datapoint blocks the creates, so the row does not end up
    // holding both it and its replacement.
    if (remaining.length > 0) {
      return { errors, ids: trackedNames.concat(remaining), sessionNames };
    }
  }
  const { errors, ids } = createExercises_(
    tag,
    persistIds,
    trackedNames,
    edited.unapplied.concat(toCreate),
  );
  return { errors, ids, sessionNames };
}

// Exercise phase. Returns reconcileExercises_'s result, or leaves the row's
// datapoints as they are and returns null `sessionNames` when they must be kept:
//   - an entry the grammar rejects is not a cleared one, so a row with nothing
//     else to send keeps its datapoints until the entry is corrected. A zero-rep
//     or zero-set entry is readable, so it still deletes.
//   - a prior datapoint could not be read (see readPriorExercises_).
function syncExercises_(tag, persistIds, sessions, prior, priorNames, row) {
  const held =
    !hasSendableExercises_(row.exercises) && row.hasUnreadableExercise;
  if (held) {
    console.warn(`${tag}: exercises are unreadable; keeping their datapoints.`);
  }
  if (held || prior.errors.length > 0) {
    return { errors: [], ids: priorNames, sessionNames: null };
  }
  return reconcileExercises_(
    tag,
    persistIds,
    sessions,
    prior.priors,
    priorNames,
    row,
  );
}

// Concurrent-edit guard for one phase: true when the phase's edit-time cell no
// longer holds the value captured at the start of the pass. onEditMarkDirty
// advances it only on the matching column class, so this catches edits to the
// right phase regardless of whether the cell's value actually changed (covers
// the "edit value, edit back" case that a value-comparison guard would miss).
// The phases are independent: a concurrent weight edit doesn't defer the
// exercise stamp and vice versa.
function editedSinceSnapshot_(tag, phase, rowNum, snapshot) {
  if (!phase.editedAtCol) {
    return false;
  }
  const current = toDate_(
    getSheet_().getRange(rowNum, phase.editedAtCol).getValue(),
  );
  const snapshotMs = snapshot ? snapshot.getTime() : null;
  const currentMs = current ? current.getTime() : null;
  if (currentMs === snapshotMs) {
    return false;
  }
  console.info(
    `${tag}: concurrent ${phase.label} edit detected (${
      phase.editedAtHeader
    } ${humanizeDate_(snapshot)} -> ${
      current ? humanizeDate_(current) : "<cleared>"
    }); deferring ${phase.syncedAtHeader} stamp.`,
  );
  return true;
}

// True when the row at `rowNum` no longer shows the snapshot's date. Row numbers
// are positional: a row inserted or deleted above this one after the pass's
// snapshot shifts every row below it, and a write to the captured rowNum would
// land on a neighbor, recording this row's datapoint ids and stamps against
// another row's content. Structural changes fire onChange, not onEdit, so
// neither the generation marker nor the phase guards can see them; re-reading
// the Date cell catches the shift instead (dates are strictly increasing, so a
// shifted row never shows the snapshot's date).
//
// Checked again before the stamps, where it also catches a Date correction made
// while the row was syncing: a Date edit advances no edit-time column, so
// editedSinceSnapshot_ cannot see it, and a stamp would leave the data on the
// old day. A shift between the two checks can still misplace the ids, the same
// best-effort window the stamp-time edit guards accept.
function rowHasMoved_(tag, dateCol, row) {
  const liveDate = toDate_(
    getSheet_().getRange(row.rowNum, dateCol).getValue(),
  );
  if (!liveDate || liveDate.getTime() !== row.date.getTime()) {
    console.warn(
      `${tag}: Date cell changed since the snapshot (edited, or a row was ` +
        `inserted or deleted above); deferring this row to the next pass.`,
    );
    return true;
  }
  return false;
}

function logRowStart_(tag, foreignMatches, weightReady, exerciseReady, row) {
  const phases = [];
  if (weightReady) {
    phases.push("weight");
  }
  if (exerciseReady) {
    phases.push("exercise");
  }
  console.info(
    `${tag}: starting phases=[${phases.join(",")}] (exercises=${
      row.exercises.length
    }, bodyweight=${
      row.bodyweight === null ? "none" : row.bodyweight
    }, oldIds=${row.healthIds.length}${
      foreignMatches.length > 0 ? `, align=${foreignMatches.length}` : ""
    })`,
  );
}

// Stamp each phase that ran without errors and saw no concurrent edit. Returns
// which phases were stamped.
function stampPhases_(tag, cols, row, weightPhase, exercisePhase) {
  // Every guard is read before either stamp is written.
  if (rowHasMoved_(tag, cols.dateCol, row)) {
    return { exerciseStamped: false, weightStamped: false };
  }
  const exerciseStamped =
    exercisePhase.ready &&
    !editedSinceSnapshot_(
      tag,
      {
        editedAtCol: cols.exercisesLastEditedAtCol,
        editedAtHeader: EXERCISES_LAST_EDITED_AT_COLUMN_HEADER,
        label: "exercise",
        syncedAtHeader: EXERCISE_SYNCED_AT_COLUMN_HEADER,
      },
      row.rowNum,
      row.exercisesLastEditedAt,
    ) &&
    exercisePhase.errors.length === 0;
  const weightStamped =
    weightPhase.ready &&
    !editedSinceSnapshot_(
      tag,
      {
        editedAtCol: cols.weightEditedAtCol,
        editedAtHeader: WEIGHT_EDITED_AT_COLUMN_HEADER,
        label: "weight",
        syncedAtHeader: WEIGHT_SYNCED_AT_COLUMN_HEADER,
      },
      row.rowNum,
      row.weightEditedAt,
    ) &&
    weightPhase.errors.length === 0;
  const stampIso = new Date().toISOString();
  if (weightStamped) {
    writeSyncedAt_(row.rowNum, cols.weightSyncedAtCol, stampIso);
  }
  if (exerciseStamped) {
    writeSyncedAt_(row.rowNum, cols.exerciseSyncedAtCol, stampIso);
  }
  return { exerciseStamped, weightStamped };
}

// Read the prior datapoints each phase needs, before either phase writes. A
// phase that will not use its prior (delete-only, first sync, not ready) skips
// the read.
function readPriors_(tag, weightReady, exerciseReady, tracked, row) {
  const exerciseWillCreate =
    exerciseReady && hasSendableExercises_(row.exercises);
  const weightWillPatch =
    weightReady && row.bodyweight !== null && tracked.weight.length > 0;
  const exercise = exerciseWillCreate
    ? readPriorExercises_(tag, tracked.exercise)
    : { errors: [], priors: [] };
  const weight = weightWillPatch
    ? readPriorWeight_(tag, tracked.weight)
    : { errors: [], names: tracked.weight, sampleTime: null };
  return { exercise, weight };
}

// End a row whose phases had no errors. If it still has an unstamped phase
// (either because this pass skipped the phase or a concurrent edit blocked the
// stamp), advance the dirty generation so finishPass_ leaves the flag set and a
// future poll picks the row up.
function finishRow_(tag, weightStamped, exerciseStamped) {
  if (!weightStamped || !exerciseStamped) {
    markPendingDirty_();
    console.info(
      `${tag}: partial progress; row stays dirty ` +
        `(weightStamped=${weightStamped}, exerciseStamped=${exerciseStamped})`,
    );
  } else {
    console.info(`${tag}: done`);
  }
}

// Sync a single row in two independent phases (weight, exercise). Either or
// both phases may run on a given pass:
//   - Weight phase runs whenever the row's Weight Synced At is cleared. It
//     reconciles weight IDs with the sheet's bodyweight (write/delete) and
//     stamps Weight Synced At on success.
//   - Exercise phase runs whenever the caller passed exerciseReady=true (the
//     row's Exercise Synced At is cleared). It reconciles exercise IDs with the
//     sheet's exercises (see reconcileExercises_) and stamps Exercise Synced At
//     on success. Nothing is written when the existing datapoint already matches the
//     freshly-computed interval + notes (see exerciseUnchanged_), so a re-sync
//     of an unchanged row keeps its resource name and costs only a GET.
// Returns true if the pass made forward progress on the row without errors
// (including the case where the row stays dirty because the other phase is
// still pending). Returns false if any attempted phase failed, or throws the
// error once both phases have run when it is one that retrying cannot fix.
function syncOneRow_(
  row,
  foreignMatches,
  weightReady,
  exerciseReady,
  cols,
  doneIdx,
  total,
) {
  const tag = `[${doneIdx}/${total}] ${ymd(row.date)} row ${row.rowNum}`;
  logRowStart_(tag, foreignMatches, weightReady, exerciseReady, row);

  // Before any API call or write; the row stays dirty and the next pass
  // snapshots fresh row numbers.
  if (rowHasMoved_(tag, cols.dateCol, row)) {
    return false;
  }

  const tracked = splitHealthIdsByType_(row.healthIds);
  const persistIds = (weightIds, exerciseIds) =>
    writeHealthIds(
      row.rowNum,
      cols.healthIdsCol,
      weightIds.concat(exerciseIds).concat(tracked.other),
    );

  const prior = readPriors_(tag, weightReady, exerciseReady, tracked, row);

  let timing;
  try {
    timing = resolveRowTiming_(row, null, null);
  } catch (err) {
    console.error(`${tag}: resolveRowTiming_ failed: ${err}`);
    return false;
  }
  const weight = weightReady
    ? syncWeight_(
        tag,
        (ids) => persistIds(ids, tracked.exercise),
        timing,
        prior.weight,
        row,
      )
    : { errors: [], ids: prior.weight.names };

  const exercise = exerciseReady
    ? syncExercises_(
        tag,
        (ids) => persistIds(weight.ids, ids),
        foreignMatches,
        prior.exercise,
        tracked.exercise,
        row,
      )
    : { errors: [], ids: tracked.exercise, sessionNames: null };

  persistIds(weight.ids, exercise.ids);
  if (exercise.sessionNames) {
    writeMatchedHealthSessions(
      row.rowNum,
      cols.matchedHealthSessionCol,
      exercise.sessionNames,
    );
  }

  const weightErrors = prior.weight.errors.concat(weight.errors);
  const exerciseErrors = prior.exercise.errors.concat(exercise.errors);
  const { exerciseStamped, weightStamped } = stampPhases_(
    tag,
    cols,
    row,
    { errors: weightErrors, ready: weightReady },
    { errors: exerciseErrors, ready: exerciseReady },
  );

  if (weightErrors.length > 0 || exerciseErrors.length > 0) {
    console.warn(`${tag}: FAILED (partial); will retry on next sync.`);
    // In the order the calls were made; the latest is the one reported.
    const permanentError = prior.exercise.errors
      .concat(weightErrors, exercise.errors)
      .filter(isPermanentError_)
      .pop();
    if (permanentError) {
      throw permanentError;
    }
    return false;
  }

  finishRow_(
    tag,
    Boolean(row.weightSyncedAt) || weightStamped,
    Boolean(row.exerciseSyncedAt) || exerciseStamped,
  );
  return true;
}
