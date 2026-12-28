function runRowTimingTests() {
  reportTestSuite_("RowTiming");
}

function rowTimingTests_({ EST, eq, t }) {
  // The cap itself is pinned through resolveForeignMatches_ ("window is
  // clamped"); nothing else observes that a sub-max span passes through.
  t("capExerciseDurationToMax_ leaves sub-max durations untouched", () =>
    eq(capExerciseDurationToMax_(30 * 60 * 1000), 30 * 60 * 1000),
  );

  // Synthetic and row-date timing resolve in the script time zone,
  // America/Toronto. Noon UTC falls on the intended calendar day there (EST,
  // UTC-5).
  const JAN_15_NOON_UTC = new Date(Date.UTC(2026, 0, 15, 12, 0, 0));

  t("syntheticExerciseInterval_ -> noon-1pm EST", () => {
    const r = syntheticExerciseInterval_(JAN_15_NOON_UTC);
    eq(r.startUtcMs, Date.UTC(2026, 0, 15, 17, 0, 0));
    eq(r.endUtcMs, Date.UTC(2026, 0, 15, 18, 0, 0));
    eq(r.startOffsetSeconds, EST);
    eq(r.endOffsetSeconds, EST);
  });

  // Fixture times are 9-10am EST, deliberately NOT noon: synthetic timing is
  // noon-1pm, so a fixture there would assert values the synthetic fallback
  // also produces and the interval checks would hold either way.
  t("resolveRowTiming_ edit source preserves interval within bounds", () => {
    const first = new Date(Date.UTC(2026, 0, 15, 14, 0, 0));
    const last = new Date(Date.UTC(2026, 0, 15, 15, 0, 0));
    const r = resolveRowTiming_(
      {
        date: JAN_15_NOON_UTC,
        exerciseFirstEditedAt: first,
        exercisesLastEditedAt: last,
        weightEditedAt: first,
      },
      null,
    );
    eq(r.exerciseSource, "edit");
    eq(r.weightSource, "edit");
    eq(r.exercise.startUtcMs, first.getTime());
    eq(r.exercise.endUtcMs, last.getTime());
    eq(r.exercise.startOffsetSeconds, EST);
    eq(r.exercise.endOffsetSeconds, EST);
    eq(r.weight, { offsetSeconds: EST, utcMs: first.getTime() });
  });
  t(
    "resolveRowTiming_ edit source clamps too-short duration to MIN (10 min)",
    () => {
      const first = new Date(Date.UTC(2026, 0, 15, 17, 0, 0));
      const last = new Date(first.getTime() + 60 * 1000);
      const r = resolveRowTiming_(
        {
          date: JAN_15_NOON_UTC,
          exerciseFirstEditedAt: first,
          exercisesLastEditedAt: last,
        },
        null,
      );
      eq(r.exercise.endUtcMs - r.exercise.startUtcMs, 10 * 60 * 1000);
    },
  );
  // A prior datapoint is required to reach the span test at all: with no prior,
  // exerciseEditIsUsable_ short-circuits on `|| !priorExercise` and 'edit' wins
  // whatever the span, so the MAX boundary would go unexercised.
  t(
    "resolveRowTiming_ edit source accepts a span right at MAX (120 min)",
    () => {
      const first = new Date(Date.UTC(2026, 0, 15, 17, 0, 0));
      const last = new Date(first.getTime() + MAX_EXERCISE_DURATION_MS);
      const prior = {
        exercise: {
          interval: {
            endTime: "2026-01-15T17:30:00Z",
            endUtcOffset: `${EST}s`,
            startTime: "2026-01-15T17:00:00Z",
            startUtcOffset: `${EST}s`,
          },
        },
      };
      const r = resolveRowTiming_(
        {
          date: JAN_15_NOON_UTC,
          exerciseFirstEditedAt: first,
          exercisesLastEditedAt: last,
        },
        prior,
      );
      eq(
        r.exerciseSource,
        "edit",
        "a span exactly at MAX still spans the workout",
      );
      eq(r.exercise.endUtcMs - r.exercise.startUtcMs, 120 * 60 * 1000);
    },
  );
  // Past the cap the last edit is a later correction, not the end of the
  // workout. Using it would rebuild a short recorded session as a fabricated
  // 2 h one, so the row falls through to 'prior' (or 'synthetic' with no prior).
  t(
    "resolveRowTiming_ span past MAX falls through to prior, keeping the recorded interval",
    () => {
      const first = new Date(Date.UTC(2026, 0, 15, 17, 0, 0));
      const last = new Date(first.getTime() + 5 * 60 * 60 * 1000); // corrected hours later
      const prior = {
        exercise: {
          interval: {
            endTime: "2026-01-15T17:30:00Z",
            endUtcOffset: `${EST}s`,
            startTime: "2026-01-15T17:00:00Z",
            startUtcOffset: `${EST}s`,
          },
        },
      };
      const r = resolveRowTiming_(
        {
          date: JAN_15_NOON_UTC,
          exerciseFirstEditedAt: first,
          exercisesLastEditedAt: last,
        },
        prior,
      );
      eq(r.exerciseSource, "prior");
      eq(r.exercise.startUtcMs, Date.UTC(2026, 0, 15, 17, 0, 0));
      eq(
        r.exercise.endUtcMs - r.exercise.startUtcMs,
        30 * 60 * 1000,
        "recorded 30 min kept, not stretched",
      );
    },
  );
  // The span test guards an interval we already recorded, so with no prior it
  // does not apply: the observed on-date start beats synthetic noon, and the
  // MAX clamp bounds the duration. This is the one path where that clamp works.
  // 9am EST, so "kept the observed start" is distinguishable from synthetic noon.
  t(
    "resolveRowTiming_ span past MAX with no prior still uses the observed start",
    () => {
      const first = new Date(Date.UTC(2026, 0, 15, 14, 0, 0));
      const last = new Date(first.getTime() + 5 * 60 * 60 * 1000);
      const r = resolveRowTiming_(
        {
          date: JAN_15_NOON_UTC,
          exerciseFirstEditedAt: first,
          exercisesLastEditedAt: last,
        },
        null,
      );
      eq(r.exerciseSource, "edit");
      eq(
        r.exercise.startUtcMs,
        first.getTime(),
        "keeps the 9am start rather than synthetic noon",
      );
      eq(
        r.exercise.endUtcMs - r.exercise.startUtcMs,
        MAX_EXERCISE_DURATION_MS,
        "clamped to the cap",
      );
    },
  );
  // Known consequence of protecting the recorded interval: timestamps cannot
  // tell "still logging this workout" from "correcting it later", so a sparsely
  // logged session stays at whatever the first sync recorded.
  t(
    "resolveRowTiming_ sparse logging past MAX keeps the start-only default",
    () => {
      const first = new Date(Date.UTC(2026, 0, 15, 17, 0, 0));
      const last = new Date(first.getTime() + 2.5 * 60 * 60 * 1000);
      const startOnly = {
        exercise: {
          interval: {
            endTime: "2026-01-15T17:10:00Z",
            endUtcOffset: `${EST}s`,
            startTime: "2026-01-15T17:00:00Z",
            startUtcOffset: `${EST}s`,
          },
        },
      };
      const r = resolveRowTiming_(
        {
          date: JAN_15_NOON_UTC,
          exerciseFirstEditedAt: first,
          exercisesLastEditedAt: last,
        },
        startOnly,
      );
      eq(r.exerciseSource, "prior");
      eq(r.exercise.endUtcMs - r.exercise.startUtcMs, MIN_EXERCISE_DURATION_MS);
    },
  );
  // A midnight-crossing workout keeps the 'edit' path: the span stays small
  // even though the last edit lands on the following civil date.
  t(
    "resolveRowTiming_ edit source survives a midnight-crossing workout",
    () => {
      const first = new Date(Date.UTC(2026, 0, 16, 4, 45, 0)); // 11:45pm EST Jan 15
      const last = new Date(Date.UTC(2026, 0, 16, 5, 15, 0)); // 12:15am EST Jan 16
      const r = resolveRowTiming_(
        {
          date: JAN_15_NOON_UTC,
          exerciseFirstEditedAt: first,
          exercisesLastEditedAt: last,
        },
        null,
      );
      eq(r.exerciseSource, "edit");
      eq(r.exercise.endUtcMs - r.exercise.startUtcMs, 30 * 60 * 1000);
    },
  );
  t("resolveRowTiming_ synthetic source when no edit timestamps", () => {
    const r = resolveRowTiming_(
      {
        date: JAN_15_NOON_UTC,
        exerciseFirstEditedAt: null,
        exercisesLastEditedAt: null,
      },
      null,
    );
    eq(r.exerciseSource, "synthetic");
    eq(r.weightSource, "synthetic");
    eq(r.exercise.startUtcMs, Date.UTC(2026, 0, 15, 17, 0, 0));
    eq(r.exercise.endUtcMs, Date.UTC(2026, 0, 15, 18, 0, 0));
  });
  t(
    "resolveRowTiming_ weight falls back to synthetic when weightEditedAt is missing",
    () => {
      // Exercise-only row: without weightEditedAt the weight phase falls
      // through to synthetic noon on row.date, whatever the exercise timestamps
      // say.
      const first = new Date(Date.UTC(2026, 0, 15, 20, 0, 0));
      const r = resolveRowTiming_(
        {
          date: JAN_15_NOON_UTC,
          exerciseFirstEditedAt: first,
          exercisesLastEditedAt: null,
          weightEditedAt: null,
        },
        null,
      );
      eq(r.weightSource, "synthetic");
      eq(r.weight.utcMs, Date.UTC(2026, 0, 15, 17, 0, 0));
    },
  );
  t(
    "resolveRowTiming_ weight uses weightEditedAt on weight-only row with no exerciseFirstEditedAt",
    () => {
      const wEdit = new Date(Date.UTC(2026, 0, 15, 22, 0, 0));
      const r = resolveRowTiming_(
        {
          date: JAN_15_NOON_UTC,
          exerciseFirstEditedAt: null,
          exercisesLastEditedAt: null,
          weightEditedAt: wEdit,
        },
        null,
      );
      eq(r.exerciseSource, "synthetic");
      eq(r.weightSource, "edit");
      eq(r.weight, { offsetSeconds: EST, utcMs: wEdit.getTime() });
      eq(r.exercise.startUtcMs, Date.UTC(2026, 0, 15, 17, 0, 0)); // exercise synthetic
    },
  );

  // Off-date edits: row.date is Jan 15 but the edit timestamps are on Jan 20,
  // so edit-derived timing is rejected.
  const JAN_20_3PM_EST = new Date(Date.UTC(2026, 0, 20, 20, 0, 0));
  const JAN_20_4PM_EST = new Date(Date.UTC(2026, 0, 20, 21, 0, 0));

  t("resolveRowTiming_ off-date edit with no prior -> synthetic", () => {
    const r = resolveRowTiming_(
      {
        date: JAN_15_NOON_UTC,
        exerciseFirstEditedAt: JAN_20_3PM_EST,
        exercisesLastEditedAt: JAN_20_4PM_EST,
        weightEditedAt: JAN_20_3PM_EST,
      },
      null,
    );
    eq(r.exerciseSource, "synthetic");
    eq(r.weightSource, "synthetic");
    eq(r.exercise.startUtcMs, Date.UTC(2026, 0, 15, 17, 0, 0)); // noon EST on row.date
    eq(r.weight.utcMs, Date.UTC(2026, 0, 15, 17, 0, 0));
  });

  t(
    "resolveRowTiming_ off-date edit with prior exercise -> reuses prior interval",
    () => {
      const priorStart = Date.UTC(2026, 0, 15, 18, 30, 0);
      const priorEnd = Date.UTC(2026, 0, 15, 19, 15, 0);
      const priorExercise = {
        exercise: {
          interval: {
            endTime: "2026-01-15T19:15:00Z",
            endUtcOffset: "-18000s",
            startTime: "2026-01-15T18:30:00Z",
            startUtcOffset: "-18000s",
          },
        },
      };
      const r = resolveRowTiming_(
        {
          date: JAN_15_NOON_UTC,
          exerciseFirstEditedAt: JAN_20_3PM_EST,
          exercisesLastEditedAt: JAN_20_4PM_EST,
        },
        priorExercise,
      );
      eq(r.exerciseSource, "prior");
      eq(r.exercise.startUtcMs, priorStart);
      eq(r.exercise.endUtcMs, priorEnd);
      eq(r.exercise.startOffsetSeconds, EST);
      eq(r.exercise.endOffsetSeconds, EST);
    },
  );

  t(
    "resolveRowTiming_ same-date edit beats prior exercise (live-workout endTime advance)",
    () => {
      const first = new Date(Date.UTC(2026, 0, 15, 17, 0, 0));
      const last = new Date(Date.UTC(2026, 0, 15, 18, 0, 0));
      const priorExercise = {
        exercise: {
          interval: {
            endTime: "2026-01-15T16:30:00Z",
            endUtcOffset: "-18000s",
            startTime: "2026-01-15T16:00:00Z",
            startUtcOffset: "-18000s",
          },
        },
      };
      const r = resolveRowTiming_(
        {
          date: JAN_15_NOON_UTC,
          exerciseFirstEditedAt: first,
          exercisesLastEditedAt: last,
        },
        priorExercise,
      );
      eq(r.exerciseSource, "edit");
      eq(r.exercise.startUtcMs, first.getTime());
      eq(r.exercise.endUtcMs, last.getTime());
    },
  );

  // 'foreign' is the highest-priority exercise timing source: an overlapping
  // foreign session's manual start/stop is better evidence than our
  // edit-derived window or an interval we recorded earlier, so it must win over
  // BOTH 'edit' and 'prior', and its interval is borrowed verbatim.
  const FOREIGN_INTERVAL = {
    endUtcMs: Date.UTC(2026, 0, 15, 22, 45, 0),
    endUtcOffsetSeconds: EST,
    startUtcMs: Date.UTC(2026, 0, 15, 21, 30, 0),
    startUtcOffsetSeconds: EST,
  };
  t(
    "resolveRowTiming_ foreign match is borrowed verbatim and beats same-date edits",
    () => {
      const first = new Date(Date.UTC(2026, 0, 15, 17, 0, 0));
      const last = new Date(Date.UTC(2026, 0, 15, 18, 0, 0));
      const r = resolveRowTiming_(
        {
          date: JAN_15_NOON_UTC,
          exerciseFirstEditedAt: first,
          exercisesLastEditedAt: last,
        },
        null,
        FOREIGN_INTERVAL,
      );
      eq(r.exerciseSource, "foreign");
      eq(r.exercise.startUtcMs, FOREIGN_INTERVAL.startUtcMs);
      eq(r.exercise.endUtcMs, FOREIGN_INTERVAL.endUtcMs);
      eq(r.exercise.startOffsetSeconds, EST);
      eq(r.exercise.endOffsetSeconds, EST);
    },
  );
  t("resolveRowTiming_ foreign match beats a prior datapoint", () => {
    const prior = {
      exercise: {
        interval: {
          endTime: "2026-01-15T16:30:00Z",
          endUtcOffset: `${EST}s`,
          startTime: "2026-01-15T16:00:00Z",
          startUtcOffset: `${EST}s`,
        },
      },
    };
    const r = resolveRowTiming_(
      {
        date: JAN_15_NOON_UTC,
        exerciseFirstEditedAt: null,
        exercisesLastEditedAt: null,
      },
      prior,
      FOREIGN_INTERVAL,
    );
    eq(r.exerciseSource, "foreign");
    eq(r.exercise.startUtcMs, FOREIGN_INTERVAL.startUtcMs);
    eq(r.exercise.endUtcMs, FOREIGN_INTERVAL.endUtcMs);
  });
  // The two phases are independent: borrowing an exercise interval must not
  // drag the bodyweight sample time with it.
  t(
    "resolveRowTiming_ foreign match leaves the weight sample time alone",
    () => {
      const wEdit = new Date(Date.UTC(2026, 0, 15, 22, 0, 0)); // 5pm EST
      const r = resolveRowTiming_(
        {
          date: JAN_15_NOON_UTC,
          exerciseFirstEditedAt: null,
          exercisesLastEditedAt: null,
          weightEditedAt: wEdit,
        },
        null,
        FOREIGN_INTERVAL,
      );
      eq(r.weightSource, "edit");
      eq(r.weight, { offsetSeconds: EST, utcMs: wEdit.getTime() });
    },
  );

  t(
    "resolveRowTiming_ malformed prior exercise falls through to synthetic",
    () => {
      const r = resolveRowTiming_(
        {
          date: JAN_15_NOON_UTC,
          exerciseFirstEditedAt: JAN_20_3PM_EST,
          exercisesLastEditedAt: JAN_20_4PM_EST,
        },
        { exercise: {} },
      );
      eq(r.exerciseSource, "synthetic");
      eq(r.exercise.startUtcMs, Date.UTC(2026, 0, 15, 17, 0, 0));
    },
  );

  t(
    "resolveRowTiming_ single edit (start-only) -> 10 min default duration",
    () => {
      // Only one exercise edit: first == last, no observed end. The MIN floor
      // (10 min) doubles as the start-only default.
      const first = new Date(Date.UTC(2026, 0, 15, 17, 0, 0));
      const r = resolveRowTiming_(
        {
          date: JAN_15_NOON_UTC,
          exerciseFirstEditedAt: first,
          exercisesLastEditedAt: first,
        },
        null,
      );
      eq(r.exerciseSource, "edit");
      eq(r.exercise.startUtcMs, first.getTime());
      eq(r.exercise.endUtcMs - r.exercise.startUtcMs, 10 * 60 * 1000);
    },
  );
}
