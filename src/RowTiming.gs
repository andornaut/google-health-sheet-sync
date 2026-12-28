// The synthetic interval of a row: the noon slot on its date, for a row with
// neither usable edit timestamps nor a prior datapoint. Date validation
// guarantees one row per date, so two rows never share the slot.
function syntheticExerciseInterval_(date) {
  const startHour = SYNTHETIC_START_HOUR;
  const endHour = startHour + SYNTHETIC_DURATION_HOURS;
  const tz = getTz_();
  const p = civilDateParts_(tz, date);
  const start = localCivilToUtcMs_(tz, p.year, p.month, p.day, startHour, 0);
  const end = localCivilToUtcMs_(tz, p.year, p.month, p.day, endHour, 0);
  return {
    endOffsetSeconds: end.offsetSeconds,
    endUtcMs: end.utcMs,
    startOffsetSeconds: start.offsetSeconds,
    startUtcMs: start.utcMs,
  };
}

function syntheticWeightSample_(date) {
  const tz = getTz_();
  const p = civilDateParts_(tz, date);
  const sample = localCivilToUtcMs_(tz, p.year, p.month, p.day, 12, 0);
  return { offsetSeconds: sample.offsetSeconds, utcMs: sample.utcMs };
}

// The edit window that describes ONE group of exercises rather than the whole
// row: the min first-edit / max last-edit of the group's own entries in
// Exercise Edit Times, with the row-level timestamps as the fallback for any
// exercise that has no entry (rows written before the column existed). Because
// the row-level first edit is never later than any per-exercise first (it was
// seeded by the earliest exercise edit), a group containing one legacy
// exercise degrades to the row-level window rather than inventing a narrower
// one. Used to time the null-session group after the attributed exercises are
// split away, so an exercise typed between two workouts is recorded at the
// time it was typed, not across both. Pure.
function groupEditWindow_(row, exerciseEditTimes, exercises) {
  let first = null;
  let last = null;
  const consider = (candidate, current, pick) => {
    if (!candidate) {
      return current;
    }
    if (!current) {
      return candidate;
    }
    return pick(candidate.getTime(), current.getTime()) ? candidate : current;
  };
  exercises.forEach((ex) => {
    const times = exerciseEditTimes && exerciseEditTimes[ex.name];
    const exFirst = (times && times.first) || row.exerciseFirstEditedAt;
    const exLast = (times && times.last) || row.exercisesLastEditedAt;
    first = consider(exFirst, first, (a, b) => a < b);
    last = consider(exLast, last, (a, b) => a > b);
  });
  return { first, last };
}

// Cap an edit-derived duration at MAX_EXERCISE_DURATION_MS, without the MIN
// floor that editDerivedDurationMs_ also applies. editMatchWindow_ uses it
// so that its window has the same upper bound as the recorded 'edit' interval.
function capExerciseDurationToMax_(rawDurationMs) {
  return Math.min(rawDurationMs, MAX_EXERCISE_DURATION_MS);
}

// True when the row's exercise edit timestamps form a trustworthy same-day
// window: both are set AND the first edit's civil date matches the row's Date.
// An off-date edit (correcting an old row today) must not anchor timing to
// today. The date of the last edit is not checked, since a workout can cross
// midnight and the callers bound the span themselves.
function exerciseEditIsOnRowDate_(row) {
  return Boolean(
    row.exerciseFirstEditedAt &&
    row.exercisesLastEditedAt &&
    ymd(row.exerciseFirstEditedAt) === ymd(row.date),
  );
}

// True when a prior exercise datapoint was recorded for the row's current Date.
// After the Date is corrected it was not, and reusing its interval would leave
// the workout on the old day.
//
// A borrowed session can start just across midnight from the row's Date, so a
// datapoint inside the row's match window also belongs, provided the first edit
// is on the row's Date. That edit is read in the script time zone and at the
// datapoint's own offset, since either can be the one it was typed in. A
// datapoint whose time cannot be read counts as belonging. Pure.
function priorIsOnRowDate_(row, priorExercise) {
  const i = priorExercise.exercise && priorExercise.exercise.interval;
  const rowDay = ymd(row.date);
  const day = i ? recordedDay_(i.startTime, i.startUtcOffset) : null;
  if (day === null || day === rowDay) {
    return true;
  }
  const first = row.exerciseFirstEditedAt;
  if (!first || !row.exercisesLastEditedAt) {
    return false;
  }
  if (
    ymd(first) !== rowDay &&
    recordedDay_(first, i.startUtcOffset) !== rowDay
  ) {
    return false;
  }
  const { windowEnd, windowStart } = editMatchWindow_(row);
  return (
    new Date(i.startTime).getTime() < windowEnd &&
    new Date(i.endTime).getTime() > windowStart
  );
}

// True when the row's edit timestamps describe the workout itself rather than a later
// correction: the last edit is evidence of when the session ended only if it is
// within MAX_EXERCISE_DURATION_MS of the first.
//
// Without this test, any later edit would rebuild the interval as firstEdit ..
// firstEdit + MAX_EXERCISE_DURATION_MS, because editDerivedDurationMs_ clamps
// the raw span. Fixing a typo at 7pm on the workout's own day would turn a
// recorded 30 minute session into a 2 hour one. Past the cap, resolveRowTiming_
// reuses the recorded interval instead; exerciseEditIsUsable_ covers a row that
// has none.
//
// Accepted consequence: a sparsely logged workout (first set typed at 9:00, the
// rest at 11:30) keeps what the 9:00 sync recorded, the 10 minute start-only
// default. Timestamps cannot distinguish "still logging this workout" from
// "correcting it later".
function exerciseEditSpansWorkout_(row) {
  if (!exerciseEditIsOnRowDate_(row)) {
    return false;
  }
  const spanMs =
    row.exercisesLastEditedAt.getTime() - row.exerciseFirstEditedAt.getTime();
  return spanMs <= MAX_EXERCISE_DURATION_MS;
}

// Whether resolveRowTiming_ should build the interval from the edit timestamps.
// The span test guards an interval we already recorded, so it only applies when
// there is one: with no prior datapoint there is nothing to protect, and the
// row's observed on-date start is far better evidence than synthetic noon. In
// that case the timestamps are used with editDerivedDurationMs_'s clamp, which
// is the only path where its MAX cap still does work.
function exerciseEditIsUsable_(row, priorExercise) {
  if (!exerciseEditIsOnRowDate_(row)) {
    return false;
  }
  return exerciseEditSpansWorkout_(row) || !priorExercise;
}

// Map a raw edit-derived duration (last edit - first edit) to the recorded
// exercise duration by clamping to [MIN_EXERCISE_DURATION_MS,
// MAX_EXERCISE_DURATION_MS]. A single-edit row has raw <= 0 (start == last
// edit, no observed end), which the MIN floor turns into the start-only
// default, so the start-only case needs no special handling.
//
// The MAX cap binds only on the no-prior path: exerciseEditIsUsable_ otherwise
// refuses the 'edit' path once the raw span passes the cap, so a row with a
// recorded interval keeps it instead of being stretched to the cap.
function editDerivedDurationMs_(rawDurationMs) {
  return Math.min(
    Math.max(rawDurationMs, MIN_EXERCISE_DURATION_MS),
    MAX_EXERCISE_DURATION_MS,
  );
}

// Resolve the exercise interval and weight sample time independently, per
// phase, with these rules:
//
//   Exercise (first matching rule wins):
//     - 'foreign'   if a foreignInterval is provided (an overlapping foreign
//                   session whose manual start/stop is more accurate than our
//                   edit-derived window). Its interval is used verbatim.
//     - 'edit'      if exerciseEditIsUsable_(row, priorExercise): the first
//                   edit is on row.date, and either the last edit is within
//                   MAX_EXERCISE_DURATION_MS of it or there is no prior
//                   datapoint to protect. This lets endTime advance during a
//                   live workout as more sets are typed in, without letting a
//                   later correction rewrite an interval already recorded.
//     - 'prior'     if a previous datapoint is provided. Its interval is
//                   reused verbatim, so neither an off-date edit (correcting
//                   an old row today) nor a late same-day one (fixing a typo
//                   in the evening) shifts the recorded times. The caller
//                   passes only a datapoint that priorIsOnRowDate_ accepts.
//     - 'synthetic' otherwise: noon on row.date.
//
//   Weight (only consumed on the POST path; PATCH preserves sampleTime
//   server-side by echoing back the prior GET, so the weight resolver
//   isn't called with a prior):
//     - 'edit'      if weightEditedAt's civil date == row.date.
//     - 'synthetic' otherwise: noon on row.date.
//
// priorExercise is the GET response for the row's existing exercise
// datapoint, or null when there is none.
// foreignInterval is an overlapping foreign session (from
// resolveForeignMatches_) whose start/end should be borrowed, or null.
function resolveRowTiming_(row, priorExercise, foreignInterval) {
  const tz = getTz_();
  const rowDateKey = ymd(row.date);

  let exercise = null;
  let exerciseSource = null;
  const exerciseEditIsUsable = exerciseEditIsUsable_(row, priorExercise);
  if (foreignInterval) {
    exercise = {
      endOffsetSeconds: foreignInterval.endUtcOffsetSeconds,
      endUtcMs: foreignInterval.endUtcMs,
      startOffsetSeconds: foreignInterval.startUtcOffsetSeconds,
      startUtcMs: foreignInterval.startUtcMs,
    };
    exerciseSource = "foreign";
  } else if (exerciseEditIsUsable) {
    const startMs = row.exerciseFirstEditedAt.getTime();
    const rawDuration = row.exercisesLastEditedAt.getTime() - startMs;
    const endMs = startMs + editDerivedDurationMs_(rawDuration);
    exercise = {
      endOffsetSeconds: getTzOffsetSeconds_(tz, new Date(endMs)),
      endUtcMs: endMs,
      startOffsetSeconds: getTzOffsetSeconds_(tz, row.exerciseFirstEditedAt),
      startUtcMs: startMs,
    };
    exerciseSource = "edit";
  } else if (priorExercise) {
    const i = priorExercise.exercise && priorExercise.exercise.interval;
    if (i && i.startTime && i.endTime) {
      exercise = {
        endOffsetSeconds: parseOffsetSeconds_(i.endUtcOffset),
        endUtcMs: new Date(i.endTime).getTime(),
        startOffsetSeconds: parseOffsetSeconds_(i.startUtcOffset),
        startUtcMs: new Date(i.startTime).getTime(),
      };
      exerciseSource = "prior";
    }
  }
  if (!exercise) {
    exercise = syntheticExerciseInterval_(row.date);
    exerciseSource = "synthetic";
  }
  // Whole seconds, which is what createExerciseAt serializes. Edit timestamps
  // and foreign intervals can carry milliseconds, so without the floor a target
  // never equals the GET-back of the datapoint created from the same inputs,
  // and every backstop re-review would delete and recreate an identical
  // datapoint. Rapid recreates on one interval can also leave the session
  // without a card in the Health app.
  exercise.startUtcMs = Math.floor(exercise.startUtcMs / 1000) * 1000;
  exercise.endUtcMs = Math.floor(exercise.endUtcMs / 1000) * 1000;

  let weight;
  let weightSource;
  if (row.weightEditedAt && ymd(row.weightEditedAt) === rowDateKey) {
    weight = {
      offsetSeconds: getTzOffsetSeconds_(tz, row.weightEditedAt),
      utcMs: row.weightEditedAt.getTime(),
    };
    weightSource = "edit";
  } else {
    weight = syntheticWeightSample_(row.date);
    weightSource = "synthetic";
  }
  return {
    exercise,
    exerciseSource,
    weight,
    weightSource,
  };
}
