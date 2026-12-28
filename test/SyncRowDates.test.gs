// Rows whose Date changes after they synced, and rows whose datapoint only looks
// as if it were on another day, driven through syncOnEdit and syncDirtyRows.
function runSyncRowDatesTests() {
  reportTestSuite_("SyncRowDates");
}

function syncRowDatesTests_({
  COL,
  EST,
  EX_A,
  PROPS,
  SHEET,
  WT_A,
  cell,
  eq,
  httpError,
  ok,
  record,
  reset,
  t,
}) {
  const NEW_EX = "users/me/dataTypes/exercise/dataPoints/NEW";
  const NEW_WT = "users/me/dataTypes/weight/dataPoints/NEW";
  const JST = 9 * 3600;
  const HST = -10 * 3600;
  const MIN_MS = 60 * 1000;

  // The instant of a civil time in January 2026 at a UTC offset.
  const jan = (day, hour, minute, offsetSeconds) =>
    Date.UTC(2026, 0, day, hour, minute, 0) - offsetSeconds * 1000;
  const noon = (day) => jan(day, 12, 0, EST);

  const BENCH = [
    {
      entries: [{ assisted: false, reps: 5, sets: 3, weight: 135 }],
      name: "Bench",
    },
  ];
  const exerciseDp = (startMs, endMs, offsetSeconds) => ({
    exercise: {
      interval: {
        endTime: new Date(endMs).toISOString(),
        endUtcOffset: `${offsetSeconds}s`,
        startTime: new Date(startMs).toISOString(),
        startUtcOffset: `${offsetSeconds}s`,
      },
      notes: buildNotes(endMs - startMs, BENCH),
    },
  });
  const weightDp = (ms, offsetSeconds) => ({
    weight: {
      sampleTime: {
        physicalTime: new Date(ms).toISOString(),
        utcOffset: `${offsetSeconds}s`,
      },
    },
  });
  // A row dated `day` holding one datapoint per phase.
  const row = (day, { exerciseStamp, first, last, weightStamp }) => [
    new Date(noon(day)),
    "185",
    "135x5x3",
    exerciseStamp,
    weightStamp,
    JSON.stringify([WT_A, EX_A]),
    first ? new Date(first) : "",
    last ? new Date(last) : "",
    "",
    "",
    "",
  ];
  const synced = { exerciseStamp: "SYNC", weightStamp: "SYNC" };
  const exerciseDirty = { exerciseStamp: "", weightStamp: "SYNC" };
  const weightDirty = { exerciseStamp: "SYNC", weightStamp: "" };
  const reads = (byName) => ({
    getDataPoint: (name) => {
      if (!byName[name]) {
        throw new Error(`unexpected read of ${name}`);
      }
      return byName[name];
    },
  });
  const onJan15 = {
    [EX_A]: exerciseDp(jan(15, 9, 0, EST), jan(15, 9, 40, EST), EST),
    [WT_A]: weightDp(jan(15, 8, 0, EST), EST),
  };
  const editDate = (day) => {
    SHEET.getRange(2, COL.Date).setValue(new Date(noon(day)));
    syncOnEdit({ range: SHEET.getRange(2, COL.Date) });
  };
  const sampleRecorder = (samples) => ({
    createWeightAt: (utcMs, offsetSeconds, lbs) => {
      samples.push([utcMs, offsetSeconds, lbs]);
      return NEW_WT;
    },
  });

  t("correcting the Date of a synced row moves its data to that day", () => {
    const edits = { first: jan(15, 9, 0, EST), last: jan(15, 9, 40, EST) };
    reset([row(15, Object.assign({}, synced, edits))]);
    const samples = [];
    const out = record(
      Object.assign(reads(onJan15), sampleRecorder(samples)),
      () => editDate(14),
    );
    const end = noon(14) + 60 * MIN_MS;
    eq(out.calls, [
      `delete:${WT_A}`,
      `delete:${EX_A}`,
      { create: buildNotes(60 * MIN_MS, BENCH), end, start: noon(14) },
    ]);
    eq(samples, [[noon(14), EST, 185]], "weight sampled at noon");
    eq(cell("Created Health IDs"), JSON.stringify([NEW_WT, NEW_EX]));
    ok(cell("Exercise Synced At") !== "", "exercise stamped");
    ok(cell("Weight Synced At") !== "", "weight stamped");
    eq(cell("Weight Edited At"), "", "weight edit time unchanged");
    eq(
      new Date(cell("Exercises Last Edited At")).getTime(),
      edits.last,
      "exercise edit time unchanged",
    );
  });

  // The last edit is hours after the first, a span that a datapoint of the
  // row's own day would be protected from.
  t("a workout logged on the corrected day takes its edit times", () => {
    const first = jan(15, 9, 0, EST);
    const last = jan(15, 20, 0, EST);
    reset([row(14, Object.assign({ first, last }, synced))]);
    const out = record(
      reads({
        [EX_A]: exerciseDp(noon(14), noon(14) + 60 * MIN_MS, EST),
        [WT_A]: weightDp(noon(14), EST),
      }),
      () => editDate(15),
    );
    eq(out.calls[out.calls.length - 1], {
      create: buildNotes(MAX_EXERCISE_DURATION_MS, BENCH),
      end: first + MAX_EXERCISE_DURATION_MS,
      start: first,
    });
  });

  t("a moved row is left alone by the next sync", () => {
    reset([row(14, { exerciseStamp: "", weightStamp: "SYNC" })]);
    const out = record(
      reads({ [EX_A]: exerciseDp(noon(14), noon(14) + 60 * MIN_MS, EST) }),
      () => syncDirtyRows(0),
    );
    eq(out.calls, []);
    eq(out.result.ok, 1);
  });

  // ---- failures ------------------------------------------------------------

  t("a failed delete keeps the ids and leaves the moved row dirty", () => {
    reset([row(15, synced)]);
    const out = record(
      Object.assign(reads(onJan15), {
        deleteDataPointsByName: () => {
          throw httpError(503);
        },
      }),
      () => editDate(14),
    );
    eq(out.calls, [], "nothing created beside the old datapoints");
    eq(cell("Created Health IDs"), JSON.stringify([WT_A, EX_A]));
    eq(cell("Exercise Synced At"), "");
    eq(cell("Weight Synced At"), "");
    ok(PROPS.getProperty("pendingDirty") !== null, "retried by the next poll");
  });

  t("a failed create leaves the moved row dirty without the old ids", () => {
    reset([row(15, synced)]);
    const fail = () => {
      throw httpError(503);
    };
    record(
      Object.assign(reads(onJan15), {
        createExerciseAt: fail,
        createWeightAt: fail,
      }),
      () => editDate(14),
    );
    eq(cell("Created Health IDs"), "[]");
    eq(cell("Exercise Synced At"), "");
    eq(cell("Weight Synced At"), "");
    ok(PROPS.getProperty("pendingDirty") !== null, "retried by the next poll");
  });

  // ---- when the move happens -----------------------------------------------

  t("a correction that breaks the date rules moves once they hold", () => {
    const other = row(16, synced);
    other[COL["Created Health IDs"] - 1] = "";
    reset([row(15, synced), other]);
    const broken = record(reads(onJan15), () => editDate(17));
    ok(broken.thrown !== null, "alarms");
    eq(broken.calls, [], "nothing sent while the dates are invalid");
    SHEET.getRange(3, COL.Date).setValue(new Date(noon(18)));
    const fixed = record(reads(onJan15), () => flushPending());
    eq(
      fixed.calls.map((c) => c.start || c),
      [`delete:${WT_A}`, "createWeight", `delete:${EX_A}`, noon(17)],
    );
  });

  t("a cleared Date moves the data only once a new one is typed", () => {
    reset([row(15, synced)]);
    SHEET.getRange(2, COL.Date).setValue("");
    const cleared = record({}, () =>
      syncOnEdit({
        oldValue: "46037",
        range: SHEET.getRange(2, COL.Date),
      }),
    );
    eq(cleared.calls, []);
    eq(cleared.thrown, null);
    eq(cell("Exercise Synced At"), "SYNC", "not marked");
    eq(cell("Created Health IDs"), JSON.stringify([WT_A, EX_A]));
    const retyped = record(reads(onJan15), () => editDate(14));
    eq(retyped.calls.length, 4, "both datapoints replaced");
  });

  t("a Date corrected while the row is syncing leaves it dirty", () => {
    const start = row(15, exerciseDirty);
    start[COL["Created Health IDs"] - 1] = "";
    reset([start]);
    record(
      {
        createExerciseAt: () => {
          // Nothing is recorded yet, so this edit marks nothing.
          SHEET.getRange(2, COL.Date).setValue(new Date(noon(14)));
          onEditMarkDirty({ range: SHEET.getRange(2, COL.Date) });
          return NEW_EX;
        },
      },
      () => syncDirtyRows(0),
    );
    eq(cell("Created Health IDs"), JSON.stringify([NEW_EX]), "id recorded");
    eq(cell("Exercise Synced At"), "", "not stamped");
    ok(PROPS.getProperty("pendingDirty") !== null, "picked up by the poll");
  });

  // ---- datapoints that must not move ---------------------------------------

  // The session started at 00:02 on the 16th; the row is dated the 15th, when
  // its first set was typed. The last edit is a later correction, so the edit
  // times cannot rebuild the interval.
  //
  // [label, offset the set was typed at, offset the session was recorded at]
  [
    ["in the script's time zone", EST, EST],
    ["typed and recorded in another time zone", HST, HST],
    ["recorded at another offset than it was typed at", EST, 0],
  ].forEach(([label, typedOffset, offset]) => {
    t(`a borrowed session just after midnight stays, ${label}`, () => {
      const first = jan(15, 23, 55, typedOffset);
      const last = first + 20 * 60 * MIN_MS;
      reset([row(15, Object.assign({ first, last }, exerciseDirty))]);
      const out = record(
        reads({
          [EX_A]: exerciseDp(
            jan(16, 0, 2, typedOffset),
            jan(16, 0, 50, typedOffset),
            offset,
          ),
        }),
        () => syncDirtyRows(0),
      );
      eq(out.calls, []);
      eq(out.result.ok, 1);
    });
  });

  // 08:00 on the 15th in Tokyo is the 14th in the script's time zone.
  t("an exercise recorded in another time zone does not move", () => {
    reset([row(15, exerciseDirty)]);
    const out = record(
      reads({
        [EX_A]: exerciseDp(jan(15, 8, 0, JST), jan(15, 9, 0, JST), JST),
      }),
      () => syncDirtyRows(0),
    );
    eq(out.calls, []);
    eq(out.result.ok, 1);
  });

  t("a weight recorded in another time zone is patched, not moved", () => {
    reset([row(15, weightDirty)]);
    const out = record(
      reads({ [WT_A]: weightDp(jan(15, 8, 0, JST), JST) }),
      () => syncDirtyRows(0),
    );
    eq(out.calls, ["patchWeight"]);
  });
}
