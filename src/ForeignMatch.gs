// The window in which a session counts as the row's own, from its exercise edit
// timestamps, which must both be set. capExerciseDurationToMax_ caps the window the same way resolveRowTiming_ caps
// the recorded interval, so a row whose exercisesLastEditedAt drifted far past
// exerciseFirstEditedAt (late corrections that keep sticky first-edit + advance
// last-edit) doesn't produce a multi-day window biased toward the longest
// unrelated candidate. Pure.
function editMatchWindow_(row) {
  const startMs = row.exerciseFirstEditedAt.getTime();
  const clampedEndMs =
    startMs +
    capExerciseDurationToMax_(row.exercisesLastEditedAt.getTime() - startMs);
  return {
    windowEnd: clampedEndMs + FOREIGN_MATCH_BUFFER_MS,
    windowStart: startMs - FOREIGN_MATCH_BUFFER_MS,
  };
}

// The edit window of each row that can borrow a session. Only rows with
// on-row-date edit timestamps anchor a trustworthy window. Pure.
function foreignMatchWindows_(readyRows) {
  return readyRows
    .filter(
      (r) => hasSendableExercises_(r.exercises) && exerciseEditIsOnRowDate_(r),
    )
    .map((r) =>
      Object.assign(
        { isAligned: r.matchedHealthSessions.length > 0, rowNum: r.rowNum },
        editMatchWindow_(r),
      ),
    );
}

// List the exercise sessions of every civil date a window touches
// (start and end edges, which are adjacent when a window straddles midnight).
// Returns { listErrorByDate, listed }; a date that could not be listed has its
// error under its ymd key.
function listSessionsForWindows_(windows) {
  const probeDates = {};
  windows.forEach((w) => {
    const start = new Date(w.windowStart);
    const end = new Date(w.windowEnd);
    probeDates[ymd(start)] = start;
    probeDates[ymd(end)] = end;
  });
  const listed = [];
  const listErrorByDate = {};
  Object.keys(probeDates).forEach((key) => {
    try {
      listSessionsOnDate(probeDates[key]).forEach((c) => listed.push(c));
    } catch (err) {
      console.warn(`resolveForeignMatches_: list failed for ${key}: ${err}`);
      listErrorByDate[key] = err;
    }
  });
  return { listErrorByDate, listed };
}

// Assign sessions to windows in rowNum order. A row claims EVERY remaining
// candidate its window overlaps, and claimed candidates are removed so two rows
// can't align to the same foreign session. All of them rather than the best one
// because a single day can hold several app-recorded workouts and the sheet has
// one row per date (findRowDateViolation_ forbids two rows sharing one), so the
// row's exercises are split across the sessions they were logged during rather
// than all landing on whichever overlapped most. Sorted by start time so the
// split and the resulting datapoints run in workout order. Returns
// rowNum -> sessions, without the rows that claimed none.
function claimSessions_(sessions, windows) {
  const candidates = sessions.slice();
  const sessionsByRow = {};
  const inRowOrder = windows.slice().sort((a, b) => a.rowNum - b.rowNum);
  inRowOrder.forEach((w) => {
    const claimed = [];
    for (let i = candidates.length - 1; i >= 0; i--) {
      const c = candidates[i];
      const overlap =
        Math.min(c.endUtcMs, w.windowEnd) -
        Math.max(c.startUtcMs, w.windowStart);
      if (overlap > 0) {
        claimed.push(c);
        candidates.splice(i, 1);
      }
    }
    if (claimed.length > 0) {
      claimed.sort((a, b) => a.startUtcMs - b.startUtcMs);
      sessionsByRow[w.rowNum] = claimed;
      console.info(
        `resolveForeignMatches_: row ${w.rowNum} aligns to ${
          claimed.length
        } session(s): ${claimed.map((c) => c.name).join(", ")}`,
      );
    }
  });
  return sessionsByRow;
}

// Give each of a row's sessions, which are in start order, the interval of the
// entry that carries its exercises, as `entryStartUtcMs` and `entryEndUtcMs`:
// the first gap after the session that no activity occupies, cut to
// WORKOUT_ENTRY_MS. `activities` are the foreign sessions of every type, since
// an overlap with any of them hides the entry. Whole seconds, rounded inwards so
// that an entry never overlaps its neighbours. Pure.
function placeWorkoutEntries_(activities, sessions) {
  const busy = activities.map((a) => ({
    endMs: Math.ceil(a.endUtcMs / 1000) * 1000,
    startMs: Math.floor(a.startUtcMs / 1000) * 1000,
  }));
  return sessions.map((session) => {
    let startMs = session.endUtcMs;
    busy.sort((a, b) => a.startMs - b.startMs);
    busy.forEach((b) => {
      if (b.endMs > startMs && b.startMs < startMs + WORKOUT_ENTRY_MIN_MS) {
        startMs = b.endMs;
      }
    });
    const next = busy.find((b) => b.startMs >= startMs && b.endMs > startMs);
    const endMs = Math.min(
      startMs + WORKOUT_ENTRY_MS,
      next ? next.startMs : Infinity,
    );
    busy.push({ endMs, startMs });
    return Object.assign({}, session, {
      entryEndUtcMs: endMs,
      entryStartUtcMs: startMs,
    });
  });
}

// Returns { listErrorByRow, sessionsByRow }, both keyed by rowNum and holding
// only the rows that have one.
//
// sessionsByRow gives the foreign Strength Training sessions that the row's
// exercises were logged during, each with the interval of the entry to create
// for it (placeWorkoutEntries_). The sync never skips its own create; this only
// places it when a foreign session overlaps the row's edit window. Time-overlap
// only: rows without same-date exercise edit timestamps get no match and fall
// through to synthetic/prior timing (there is no positional fallback).
//
// listErrorByRow holds a row that already borrowed a session when a date its
// window touches could not be listed: a failed lookup is not "no session", and
// re-syncing on it would replace the borrowed times. Such a row claims nothing.
// A row with nothing borrowed proceeds, and the backstop re-reviews it.
//
// Candidate exclusions (global, keyed by resource name: names are globally
// unique, so no date keying is needed, and global keying is what lets a
// neighbor-day candidate be excluded correctly):
//   - sync-created: name appears in `allHealthIds` (our own datapoint, never
//     align to ourselves, including a row's prior datapoint on re-sync). This
//     is readRows' full-sheet id list rather than the ids reachable from the
//     pass's `rows` snapshot, so a row dropped for a blank/unparseable Date
//     still shields its datapoints from being borrowed as "foreign".
//   - aligned-elsewhere: name is a non-ready row's Matched Health Session, so
//     two rows don't borrow the same foreign session's times across runs. Also
//     full-sheet (`allMatchedSessions`) rather than row-derived: a row dropped
//     for a blank Date can never be ready, so the session it borrowed has to
//     stay excluded.
//   - our own client's, tracked or not (ownWebClientIds_). An orphan leaked by
//     the accepted create windows is untracked, was created FROM a row's edit
//     window, and so often overlaps that window better than the real device
//     session: the row would borrow its own leak's interval until orphan
//     reconciliation removes it.
//
// Cross-date: candidates are gathered for every civil date any row's window
// touches (a window near local midnight pulls the neighbor day too), deduped
// by name. Overlap is computed in absolute UTC, so midnight-crossing workouts
// match regardless of which civil date the foreign session was logged under.
//
// Must run before the pass creates anything. Both exclusion lists come from the
// pass's readRows() snapshot, so a datapoint created earlier in the same pass
// would be listed as a candidate without being excluded.
function resolveForeignMatches_(allHealthIds, allMatchedSessions, readyRows) {
  const windows = foreignMatchWindows_(readyRows);
  if (windows.length === 0) {
    return { listErrorByRow: {}, sessionsByRow: {} };
  }

  const readyRowNums = {};
  readyRows.forEach((r) => {
    readyRowNums[r.rowNum] = true;
  });
  const tracked = {};
  splitHealthIdsByType_(allHealthIds).exercise.forEach((name) => {
    tracked[name] = true;
  });
  const excluded = {};
  allMatchedSessions.forEach((m) => {
    if (!readyRowNums[m.rowNum]) {
      excluded[m.name] = true;
    }
  });

  const { listErrorByDate, listed } = listSessionsForWindows_(windows);
  const ourClientIds = ownWebClientIds_(tracked, listed);
  const byName = {};
  listed.forEach((c) => {
    if (tracked[c.name] || ourClientIds.has(c.googleWebClientId)) {
      return;
    }
    byName[c.name] = c;
  });
  const activities = Object.values(byName);

  const listErrorByRow = {};
  windows.forEach((w) => {
    const listError =
      listErrorByDate[ymd(new Date(w.windowStart))] ||
      listErrorByDate[ymd(new Date(w.windowEnd))];
    if (w.isAligned && listError) {
      listErrorByRow[w.rowNum] = listError;
    }
  });
  const sessionsByRow = claimSessions_(
    activities.filter((a) => isStrengthSession_(a) && !excluded[a.name]),
    windows.filter((w) => !listErrorByRow[w.rowNum]),
  );
  Object.keys(sessionsByRow).forEach((rowNum) => {
    sessionsByRow[rowNum] = placeWorkoutEntries_(
      activities,
      sessionsByRow[rowNum],
    );
  });
  return { listErrorByRow, sessionsByRow };
}

// Split a row's exercises across the app-recorded sessions its window claimed,
// by each exercise's OWN first-edit timestamp (Exercise Edit Times), so a day
// holding two workouts writes two datapoints with the right exercises on each.
//
// An exercise is attributed to the session whose interval contains its first
// edit, or else to the nearest session within FOREIGN_MATCH_BUFFER_MS of it:
// the slack the window itself uses, since the first set of a workout is often
// typed just before the session is started in the app. `first` rather than
// `last` because it is sticky: correcting a typo during the next workout must
// not move the exercise into it.
//
// An exercise with no recorded first-edit time (a row older than the Exercise
// Edit Times column) uses `fallbackFirstEdit`, the row-level Exercise First
// Edited At. One session over the row's window then catches every exercise.
// Where the day held two workouts, all of them go to the same session, which is
// the most the row-level timestamp supports.
//
// Exercises that match no session form one trailing group with a null session,
// which the caller times from that group's own edit window (groupEditWindow_).
// Groups with nothing sendable are dropped, so a session that caught no
// exercises produces no datapoint. Pure.
function partitionExercisesBySession_(
  sessions,
  exerciseEditTimes,
  fallbackFirstEdit,
  exercises,
) {
  const bySession = sessions.map((session) => ({ exercises: [], session }));
  const unattributed = [];
  exercises.forEach((ex) => {
    const times = exerciseEditTimes && exerciseEditTimes[ex.name];
    const first = (times && times.first) || fallbackFirstEdit;
    let bestIdx = -1;
    if (first) {
      const ms = first.getTime();
      let bestDistance = Infinity;
      sessions.forEach((sn, i) => {
        let distance = 0;
        if (ms < sn.startUtcMs) {
          distance = sn.startUtcMs - ms;
        } else if (ms > sn.endUtcMs) {
          distance = ms - sn.endUtcMs;
        }
        if (distance <= FOREIGN_MATCH_BUFFER_MS && distance < bestDistance) {
          bestDistance = distance;
          bestIdx = i;
        }
      });
    }
    if (bestIdx >= 0) {
      bySession[bestIdx].exercises.push(ex);
    } else {
      unattributed.push(ex);
    }
  });
  const groups = bySession.concat(
    unattributed.length > 0 ? [{ exercises: unattributed, session: null }] : [],
  );
  return groups.filter((g) => hasSendableExercises_(g.exercises));
}
