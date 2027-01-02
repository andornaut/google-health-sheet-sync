// Rows aligned to workout sessions recorded in the Health app, driven through
// syncDirtyRows.
function runSyncRowSessionsTests() {
  reportTestSuite_("SyncRowSessions");
}

function syncRowSessionsTests_({
  COL,
  EX_A,
  EX_B,
  NO_FOREIGN,
  PROPS,
  SHEET,
  cell,
  eq,
  httpError,
  ok,
  priorDp,
  record,
  reset,
  resetGrid,
  t,
  withStubs,
}) {
  // ---- foreign-match alignment, end to end --------------------------------

  // What the pure resolveForeignMatches_ / resolveRowTiming_ tests can't show:
  // the plan reaching createExerciseAt as the borrowed interval, and the
  // aligned session's name being recorded for the next pass's exclusion
  // bookkeeping. Date and timestamp cells hold Date objects so toDate_ reads
  // them verbatim. A 'yyyy-MM-dd' string is UTC midnight, i.e. the PREVIOUS
  // civil day in the harness time zone, which would fail the on-row-date test.
  const JAN15_NOON_EST = new Date(Date.UTC(2026, 0, 15, 17, 0, 0));
  const JAN15_5PM_EST = new Date(Date.UTC(2026, 0, 15, 22, 0, 0));
  const JAN15_530PM_EST = new Date(Date.UTC(2026, 0, 15, 22, 30, 0));

  t(
    "syncDirtyRows places the entry after a matched workout and records the session",
    () => {
      reset([
        [
          JAN15_NOON_EST,
          "",
          "135x5x3",
          "",
          "SYNC",
          "",
          JAN15_5PM_EST,
          JAN15_530PM_EST,
          "",
          "",
        ],
      ]);
      const cand = {
        endUtcMs: Date.UTC(2026, 0, 15, 23, 20, 0),
        endUtcOffsetSeconds: -5 * 3600,
        exerciseType: "STRENGTH_TRAINING",
        name: "foreign/A",
        startUtcMs: Date.UTC(2026, 0, 15, 22, 5, 0),
        startUtcOffsetSeconds: -5 * 3600,
      };
      let created = null;
      const r = withStubs(
        {
          createExerciseAt: (startUtcMs, startOff, endUtcMs, endOff, notes) => {
            created = { endOff, endUtcMs, notes, startOff, startUtcMs };
            return "users/me/dataTypes/exercise/dataPoints/E1";
          },
          listSessionsOnDate: () => [cand],
        },
        () => syncDirtyRows(0),
      );
      eq(r.ok, 1, "row synced");
      eq(
        created.startUtcMs,
        cand.endUtcMs,
        "starts when the workout ends, so that Health does not drop it",
      );
      eq(created.endUtcMs, cand.endUtcMs + 10 * 60 * 1000, "10 minutes long");
      eq(created.startOff, cand.endUtcOffsetSeconds);
      eq(created.endOff, cand.endUtcOffsetSeconds);
      eq(
        created.notes,
        buildNotes(cand.endUtcMs - cand.startUtcMs, [
          {
            entries: [{ assisted: false, reps: 5, sets: 3, weight: 135 }],
            name: "Bench",
          },
        ]),
        "the notes give the workout's length, not the entry's",
      );
      eq(
        cell("Matched Health Session"),
        JSON.stringify(["foreign/A"]),
        "match recorded for the next pass",
      );
    },
  );

  // Two workouts started and stopped in the Google Health app on one day, each
  // with its own exercise typed into the sheet during it. Both are ONE sheet
  // row (findRowDateViolation_ forbids two rows sharing a date), which has to
  // produce one datapoint per workout.
  const TWO_WORKOUT_HEADERS = [
    "Date",
    "Weight",
    "Bench",
    "Press",
    "Exercise Synced At",
    "Weight Synced At",
    "Created Health IDs",
    "Exercise First Edited At",
    "Exercises Last Edited At",
    "Weight Edited At",
    "Matched Health Session",
    "Exercise Edit Times",
  ];
  const TWO_COL = {};
  TWO_WORKOUT_HEADERS.forEach((h, i) => {
    TWO_COL[h] = i + 1;
  });
  // 13:02-13:54 and 13:58-14:23 EST.
  const W1 = {
    endUtcMs: Date.UTC(2026, 0, 15, 18, 54, 0),
    endUtcOffsetSeconds: -5 * 3600,
    exerciseType: "STRENGTH_TRAINING",
    name: "foreign/W1",
    startUtcMs: Date.UTC(2026, 0, 15, 18, 2, 0),
    startUtcOffsetSeconds: -5 * 3600,
  };
  const W2 = {
    endUtcMs: Date.UTC(2026, 0, 15, 19, 23, 0),
    endUtcOffsetSeconds: -5 * 3600,
    exerciseType: "STRENGTH_TRAINING",
    name: "foreign/W2",
    startUtcMs: Date.UTC(2026, 0, 15, 18, 58, 0),
    startUtcOffsetSeconds: -5 * 3600,
  };
  // Where the entry of each goes when both are listed: W1's ends where W2
  // starts.
  const W1_ENTRY = { endUtcMs: W2.startUtcMs, startUtcMs: W1.endUtcMs };
  const W2_ENTRY = {
    endUtcMs: Date.UTC(2026, 0, 15, 19, 33, 0),
    startUtcMs: W2.endUtcMs,
  };
  // W1's entry when W2 is not listed.
  const W1_LONE_ENTRY = {
    endUtcMs: Date.UTC(2026, 0, 15, 19, 4, 0),
    startUtcMs: W1.endUtcMs,
  };
  const BENCH_PARSED = [
    {
      entries: [{ assisted: false, reps: 6, sets: 6, weight: 175 }],
      name: "Bench",
    },
  ];
  const PRESS_PARSED = [
    {
      entries: [{ assisted: false, reps: 6, sets: 5, weight: 35 }],
      name: "Press",
    },
  ];
  // Bench first typed at 13:09 (inside W1), Press at 14:00 (inside W2).
  const twoWorkoutRow = (healthIds, matched) => [
    JAN15_NOON_EST,
    "",
    "175x6x6",
    "35x6x5",
    "",
    "SYNC",
    healthIds,
    new Date(Date.UTC(2026, 0, 15, 18, 9, 0)),
    new Date(Date.UTC(2026, 0, 15, 19, 9, 0)),
    "",
    matched,
    JSON.stringify({
      Bench: { first: "2026-01-15T18:09:00.000Z" },
      Press: { first: "2026-01-15T19:00:00.000Z" },
    }),
  ];

  t(
    "syncDirtyRows writes one datapoint per app workout with only that workout's exercises",
    () => {
      resetGrid([TWO_WORKOUT_HEADERS, twoWorkoutRow("", "")]);
      const created = [];
      const r = withStubs(
        {
          createExerciseAt: (startUtcMs, startOff, endUtcMs, endOff, notes) => {
            created.push({ endUtcMs, notes, startUtcMs });
            return `users/me/dataTypes/exercise/dataPoints/E${created.length}`;
          },
          listSessionsOnDate: () => [W2, W1],
        },
        () => syncDirtyRows(0),
      );
      eq(r.ok, 1, "row synced");
      eq(created.length, 2, "one datapoint per workout, not one for the row");
      eq(
        created[0],
        {
          endUtcMs: W1_ENTRY.endUtcMs,
          notes: buildNotes(W1.endUtcMs - W1.startUtcMs, BENCH_PARSED),
          startUtcMs: W1_ENTRY.startUtcMs,
        },
        "workout 1 gets its own entry and only the exercise logged during it",
      );
      eq(
        created[1],
        {
          endUtcMs: W2_ENTRY.endUtcMs,
          notes: buildNotes(W2.endUtcMs - W2.startUtcMs, PRESS_PARSED),
          startUtcMs: W2_ENTRY.startUtcMs,
        },
        "workout 2 gets its own entry and its own exercise",
      );
      eq(
        SHEET.getRange(2, TWO_COL["Matched Health Session"]).getValue(),
        JSON.stringify(["foreign/W1", "foreign/W2"]),
        "both sessions recorded so neither is offered to another row",
      );
      eq(
        SHEET.getRange(2, TWO_COL["Created Health IDs"]).getValue(),
        JSON.stringify([
          "users/me/dataTypes/exercise/dataPoints/E1",
          "users/me/dataTypes/exercise/dataPoints/E2",
        ]),
        "both datapoints tracked, so neither is reclaimed as an orphan",
      );
    },
  );

  // Idempotency has to survive the split, or the backstop's re-dirty would
  // delete and recreate both workouts every cycle.
  t("syncDirtyRows re-syncs a two-workout row without touching Health", () => {
    const e1 = "users/me/dataTypes/exercise/dataPoints/E1";
    const e2 = "users/me/dataTypes/exercise/dataPoints/E2";
    const priorFor = (session, entry, parsed) =>
      priorDp(
        entry.startUtcMs,
        entry.endUtcMs,
        buildNotes(session.endUtcMs - session.startUtcMs, parsed),
      );
    resetGrid([
      TWO_WORKOUT_HEADERS,
      twoWorkoutRow(
        JSON.stringify([e1, e2]),
        JSON.stringify(["foreign/W1", "foreign/W2"]),
      ),
    ]);
    const calls = [];
    const r = withStubs(
      {
        createExerciseAt: () => {
          calls.push("create");
          return "users/me/dataTypes/exercise/dataPoints/E9";
        },
        deleteDataPointsByName: (names) => {
          calls.push(`delete:${names.join(",")}`);
        },
        getDataPoint: (name) =>
          name === e1
            ? priorFor(W1, W1_ENTRY, BENCH_PARSED)
            : priorFor(W2, W2_ENTRY, PRESS_PARSED),
        listSessionsOnDate: () => [W1, W2],
      },
      () => syncDirtyRows(0),
    );
    eq(r.ok, 1, "row synced");
    eq(calls, [], "no delete and no create when both workouts are unchanged");
    eq(
      SHEET.getRange(2, TWO_COL["Created Health IDs"]).getValue(),
      JSON.stringify([e1, e2]),
      "both resource names preserved",
    );
  });

  // POSTing a second exercise datapoint with the same (client, recordingMethod,
  // exerciseType, interval) as one that exists returns the EXISTING datapoint
  // and silently discards the request body, so a second group on an interval
  // already taken would lose its notes. It is merged into the first instead.
  // The null-session group is timed from its own exercises' window, so the
  // reachable collision is the 'prior' route: an off-date exercise falls back
  // to the prior datapoint's interval, which the prior sync had aligned to the
  // session that the session group is borrowing now.
  t(
    "syncDirtyRows merges a second exercise group that duplicates an interval",
    () => {
      const dup = {
        endUtcMs: Date.UTC(2026, 0, 15, 18, 30, 0),
        endUtcOffsetSeconds: -5 * 3600,
        exerciseType: "STRENGTH_TRAINING",
        name: "foreign/DUP",
        startUtcMs: Date.UTC(2026, 0, 15, 18, 0, 0),
        startUtcOffsetSeconds: -5 * 3600,
      };
      const e1 = "users/me/dataTypes/exercise/dataPoints/E1";
      resetGrid([
        TWO_WORKOUT_HEADERS,
        [
          JAN15_NOON_EST,
          "",
          "175x6x6",
          "35x6x5",
          "",
          "SYNC",
          JSON.stringify([e1]),
          new Date(dup.startUtcMs + 5 * 60 * 1000),
          new Date(dup.startUtcMs + 20 * 60 * 1000),
          "",
          "",
          JSON.stringify({
            // Bench sits inside the session; Press was typed the NEXT day, so it
            // is unattributable AND its group's window is off-date, which sends
            // it to 'prior' timing: the prior interval below, i.e. the same
            // interval the session group is borrowing.
            Bench: { first: "2026-01-15T18:05:00.000Z" },
            Press: {
              first: "2026-01-16T14:00:00.000Z",
              last: "2026-01-16T14:00:00.000Z",
            },
          }),
        ],
      ]);
      const created = [];
      const r = withStubs(
        {
          createExerciseAt: (startUtcMs, startOff, endUtcMs, endOff, notes) => {
            created.push({ endUtcMs, notes, startUtcMs });
            return "users/me/dataTypes/exercise/dataPoints/E9";
          },
          deleteDataPointsByName: () => {},
          getDataPoint: () => ({
            exercise: {
              interval: {
                endTime: new Date(dup.endUtcMs).toISOString(),
                startTime: new Date(dup.startUtcMs).toISOString(),
              },
              notes: "stale notes from the pre-split sync",
            },
          }),
          listSessionsOnDate: () => [dup],
        },
        () => syncDirtyRows(0),
      );
      eq(r.ok, 1, "row synced");
      eq(created.length, 1, "the colliding second group is not POSTed");
      eq(
        created[0].notes,
        buildNotes(
          dup.endUtcMs - dup.startUtcMs,
          BENCH_PARSED.concat(PRESS_PARSED),
        ),
        "one datapoint carries both groups",
      );
    },
  );

  // After the attributed exercises are split away, the row-level first..last
  // window spans the app workouts too; the null-session group must be timed
  // from ITS OWN exercises' edit window instead, so an exercise typed between
  // two workouts is recorded when it was typed, not across both.
  t("syncDirtyRows times the unattributed group from its own exercises", () => {
    const headers = TWO_WORKOUT_HEADERS.slice();
    headers.splice(4, 0, "Curls");
    // Curls typed once at 15:30 EST (20:30Z), well past both sessions and
    // their 10-min slack, so it lands in the null-session group.
    resetGrid([
      headers,
      [
        JAN15_NOON_EST,
        "",
        "175x6x6",
        "35x6x5",
        "95x8x3",
        "",
        "SYNC",
        "",
        new Date(Date.UTC(2026, 0, 15, 18, 9, 0)),
        new Date(Date.UTC(2026, 0, 15, 20, 30, 0)),
        "",
        "",
        JSON.stringify({
          Bench: { first: "2026-01-15T18:09:00.000Z" },
          Curls: {
            first: "2026-01-15T20:30:00.000Z",
            last: "2026-01-15T20:30:00.000Z",
          },
          Press: { first: "2026-01-15T19:00:00.000Z" },
        }),
      ],
    ]);
    const created = [];
    const r = withStubs(
      {
        createExerciseAt: (startUtcMs, startOff, endUtcMs, endOff, notes) => {
          created.push({ endUtcMs, notes, startUtcMs });
          return `users/me/dataTypes/exercise/dataPoints/E${created.length}`;
        },
        listSessionsOnDate: () => [W2, W1],
      },
      () => syncDirtyRows(0),
    );
    eq(r.ok, 1, "row synced");
    eq(created.length, 3, "two session datapoints plus the unattributed one");
    eq(
      created[2].startUtcMs,
      Date.UTC(2026, 0, 15, 20, 30, 0),
      "unattributed group starts at its own first edit, not the row's",
    );
    eq(
      created[2].endUtcMs - created[2].startUtcMs,
      10 * 60 * 1000,
      "single edit takes the start-only MIN default",
    );
  });

  // A two-workout day as it unfolds in time, against a stateful fake server:
  // (A) first exercise typed mid-workout-1 before any app session exists, (B)
  // workout 1's session appears and the backstop re-reviews, (C) the second
  // exercise is typed while workout 2 is still running, (D) workout 2's
  // session appears, (E) a further re-review. Asserts each pass's outcome and
  // create/delete counts, the end-state server and Created Health IDs
  // contents, and that pass E is a zero-write no-op: the churn bound the
  // idempotency machinery exists to guarantee.
  t("syncDirtyRows converges over the passes of a two-workout day", () => {
    // W1/W2 with sub-second fractions added: the fractions are the only
    // intended difference, probing that entries are on whole seconds and start
    // after the fraction, so that they do not overlap the workout.
    const LW1 = Object.assign({}, W1, {
      endUtcMs: W1.endUtcMs + 250,
      name: "foreign/LW1",
      startUtcMs: W1.startUtcMs + 500,
    });
    const LW2 = Object.assign({}, W2, {
      endUtcMs: W2.endUtcMs + 600,
      name: "foreign/LW2",
      startUtcMs: W2.startUtcMs + 300,
    });
    const benchFirst = new Date(Date.UTC(2026, 0, 15, 18, 9, 18, 500));
    const pressFirst = new Date(Date.UTC(2026, 0, 15, 19, 0, 10, 900));
    const pressLast = new Date(Date.UTC(2026, 0, 15, 19, 9, 38, 200));

    // Stateful fake server: creates are stored so later passes' prior GETs
    // and the idempotency check see what earlier passes wrote.
    const server = {};
    let seq = 0;
    let deletes = 0;
    const sessions = [];
    const stubs = {
      createExerciseAt: (startUtcMs, so, endUtcMs, eo, notes) => {
        const name = `users/me/dataTypes/exercise/dataPoints/L${++seq}`;
        server[name] = { endUtcMs, notes, startUtcMs };
        return name;
      },
      deleteDataPointsByName: (names) => {
        names.forEach((n) => {
          delete server[n];
          deletes++;
        });
      },
      getDataPoint: (name) => {
        const d = server[name];
        if (!d) {
          const err = new Error("404");
          err.statusCode = 404;
          throw err;
        }
        return {
          exercise: {
            interval: {
              endTime: new Date(d.endUtcMs).toISOString(),
              startTime: new Date(d.startUtcMs).toISOString(),
            },
            notes: d.notes,
          },
        };
      },
      listSessionsOnDate: () => sessions.slice(),
    };
    const pass = (label, expectCreates, expectDeletes) => {
      const c0 = seq;
      const d0 = deletes;
      const r = withStubs(stubs, () => syncDirtyRows(0));
      eq(r.ok, 1, `${label}: row ok`);
      eq(r.errors, 0, `${label}: no errors`);
      eq(seq - c0, expectCreates, `${label}: creates`);
      eq(deletes - d0, expectDeletes, `${label}: deletes`);
    };
    const set = (col, v) => SHEET.getRange(2, col).setValue(v);
    const reDirty = () => set(TWO_COL["Exercise Synced At"], "");

    // The standard two-workout fixture row, with Press not yet typed and the
    // edit state as of the first Bench edit. Mutated by column name so a new
    // column in TWO_WORKOUT_HEADERS cannot silently misalign it.
    const row = twoWorkoutRow("", "");
    row[TWO_COL.Press - 1] = "";
    row[TWO_COL["Exercise First Edited At"] - 1] = benchFirst;
    row[TWO_COL["Exercises Last Edited At"] - 1] = benchFirst;
    row[TWO_COL["Exercise Edit Times"] - 1] = JSON.stringify({
      Bench: { first: benchFirst.toISOString() },
    });
    resetGrid([TWO_WORKOUT_HEADERS, row]);

    // A: mid-workout-1, no app session yet: one edit-timed datapoint.
    pass("A first edit, no session", 1, 0);

    // B: workout 1's session lands; backstop re-review aligns to it.
    sessions.push(LW1);
    reDirty();
    pass("B align to workout 1", 1, 1);

    // C: second exercise typed while workout 2 runs, its session not yet in
    // Health. The typing moment sits within FOREIGN_MATCH_BUFFER_MS of
    // workout 1's end, so with no better candidate visible the exercise is
    // TRANSIENTLY attributed to workout 1's tail and that datapoint is
    // rewritten to carry both exercises. Pass D corrects it: inside-the-
    // session beats within-slack once workout 2's session exists.
    set(TWO_COL.Press, "35x6x5");
    set(TWO_COL["Exercises Last Edited At"], pressLast);
    set(
      TWO_COL["Exercise Edit Times"],
      JSON.stringify({
        Bench: { first: benchFirst.toISOString() },
        Press: {
          first: pressFirst.toISOString(),
          last: pressLast.toISOString(),
        },
      }),
    );
    reDirty();
    pass("C second exercise, session pending", 1, 1);

    // D: workout 2's session lands: the combined interim datapoint is
    // replaced by the final pair, one per workout.
    sessions.push(LW2);
    reDirty();
    pass("D split across both workouts", 2, 1);

    // E: steady state: a further re-review writes nothing.
    reDirty();
    pass("E steady state", 0, 0);
    ok(
      SHEET.getRange(2, TWO_COL["Exercise Synced At"]).getValue() !== "",
      "row stamped synced after the steady-state pass",
    );

    const finalNames = Object.keys(server).sort(
      (a, b) => server[a].startUtcMs - server[b].startUtcMs,
    );
    eq(finalNames.length, 2, "exactly one datapoint per workout survives");
    const byStart = finalNames.map((n) => server[n]);
    eq(byStart[0].startUtcMs, W1.endUtcMs + 1000, "workout 1 entry start");
    eq(byStart[0].endUtcMs, W2.startUtcMs, "workout 1 entry end (floored)");
    eq(byStart[1].startUtcMs, W2.endUtcMs + 1000, "workout 2 entry start");
    eq(byStart[1].endUtcMs, W2.endUtcMs + 601000, "workout 2 entry end");
    ok(
      byStart[0].notes.indexOf("Bench") === 0 &&
        byStart[0].notes.indexOf("Press") === -1,
      "workout 1 carries only Bench",
    );
    ok(
      byStart[1].notes.indexOf("Press") === 0 &&
        byStart[1].notes.indexOf("Bench") === -1,
      "workout 2 carries only Press",
    );
    eq(
      SHEET.getRange(2, TWO_COL["Created Health IDs"]).getValue(),
      JSON.stringify(finalNames),
      "exactly the surviving names tracked, in workout order",
    );
    eq(
      SHEET.getRange(2, TWO_COL["Matched Health Session"]).getValue(),
      JSON.stringify(["foreign/LW1", "foreign/LW2"]),
      "both sessions recorded",
    );
  });

  // The clear is what stops a stale name from shielding a session forever: the
  // aligned-elsewhere exclusion list is built from this column.
  t(
    "syncDirtyRows clears the recorded foreign session when a row no longer matches",
    () => {
      reset([
        [
          JAN15_NOON_EST,
          "",
          "135x5x3",
          "",
          "SYNC",
          "",
          JAN15_5PM_EST,
          JAN15_530PM_EST,
          "",
          "foreign/OLD",
        ],
      ]);
      withStubs(
        Object.assign({}, NO_FOREIGN, {
          createExerciseAt: () => "users/me/dataTypes/exercise/dataPoints/E1",
        }),
        () => syncDirtyRows(0),
      );
      eq(cell("Matched Health Session"), "", "stale match cleared");
    },
  );

  // Press belongs to no session and has its own datapoint (B). Correcting it
  // hours later sends its group to 'prior' timing, where taking the session's
  // datapoint (A) would drop B's exercise from Health.
  const lateCorrection = (workoutDatapoint, activities) => {
    const bStart = Date.UTC(2026, 0, 15, 20, 30, 0);
    const bEnd = Date.UTC(2026, 0, 15, 20, 40, 0);
    const row = twoWorkoutRow(
      JSON.stringify([EX_A, EX_B]),
      JSON.stringify([W1.name]),
    );
    row[TWO_COL["Exercises Last Edited At"] - 1] = new Date(
      Date.UTC(2026, 0, 16, 1, 0, 0),
    );
    row[TWO_COL["Exercise Edit Times"] - 1] = JSON.stringify({
      Bench: { first: "2026-01-15T18:09:00.000Z" },
      Press: {
        first: "2026-01-15T20:30:00.000Z",
        last: "2026-01-16T01:00:00.000Z",
      },
    });
    resetGrid([TWO_WORKOUT_HEADERS, row]);
    return record(
      {
        getDataPoint: (name) =>
          name === EX_A
            ? priorDp(
                workoutDatapoint.startUtcMs,
                workoutDatapoint.endUtcMs,
                buildNotes(W1.endUtcMs - W1.startUtcMs, BENCH_PARSED),
              )
            : priorDp(bStart, bEnd, "before the correction"),
        listSessionsOnDate: () => [W1].concat(activities),
      },
      () => syncDirtyRows(0),
    );
  };
  const pressCreate = {
    create: buildNotes(10 * 60 * 1000, PRESS_PARSED),
    end: Date.UTC(2026, 0, 15, 20, 40, 0),
    start: Date.UTC(2026, 0, 15, 20, 30, 0),
  };

  t("a late correction keeps the unattributed exercise's own interval", () => {
    eq(lateCorrection(W1_LONE_ENTRY, []).calls, [
      `delete:${EX_B}`,
      pressCreate,
    ]);
  });

  t("a late correction leaves an entry that an activity pushed back", () => {
    const walk = {
      endUtcMs: W1.endUtcMs + 20 * 60 * 1000,
      endUtcOffsetSeconds: -5 * 3600,
      exerciseType: "WALKING",
      name: "foreign/walk",
      startUtcMs: W1.endUtcMs + 60 * 1000,
      startUtcOffsetSeconds: -5 * 3600,
    };
    const entry = {
      endUtcMs: walk.endUtcMs + 10 * 60 * 1000,
      startUtcMs: walk.endUtcMs,
    };
    eq(lateCorrection(entry, [walk]).calls, [`delete:${EX_B}`, pressCreate]);
  });

  t("a datapoint on the workout's own times moves to after it", () => {
    eq(lateCorrection(W1, []).calls, [
      `delete:${EX_A}`,
      `delete:${EX_B}`,
      {
        create: buildNotes(W1.endUtcMs - W1.startUtcMs, BENCH_PARSED),
        end: W1_LONE_ENTRY.endUtcMs,
        start: W1_LONE_ENTRY.startUtcMs,
      },
      pressCreate,
    ]);
  });

  // Press was started more than FOREIGN_MATCH_BUFFER_MS before W1 and finished
  // during it, so it belongs to no session but its own window overlaps W1's.
  // `pressLast` before W1 gives it a window of its own instead.
  const earlyPressRow = (healthIds, pressLast) => {
    const row = twoWorkoutRow(healthIds, "");
    row[TWO_COL["Exercise First Edited At"] - 1] = new Date(
      Date.UTC(2026, 0, 15, 17, 45, 0),
    );
    row[TWO_COL["Exercise Edit Times"] - 1] = JSON.stringify({
      Bench: { first: "2026-01-15T18:30:00.000Z" },
      Press: { first: "2026-01-15T17:45:00.000Z", last: pressLast },
    });
    return row;
  };
  const w1Notes = (parsed) => buildNotes(W1.endUtcMs - W1.startUtcMs, parsed);

  t("an exercise that overlaps a workout joins its datapoint", () => {
    // The row holds the same id twice, as a discarded create left it.
    resetGrid([
      TWO_WORKOUT_HEADERS,
      earlyPressRow(JSON.stringify([EX_A, EX_A]), "2026-01-15T18:20:00.000Z"),
    ]);
    const out = record(
      {
        getDataPoint: () =>
          priorDp(W1.startUtcMs, W1.endUtcMs, w1Notes(BENCH_PARSED)),
        listSessionsOnDate: () => [W1],
      },
      () => syncDirtyRows(0),
    );
    eq(out.result.ok, 1);
    eq(
      out.calls.filter((c) => c.create),
      [
        {
          create: w1Notes(BENCH_PARSED.concat(PRESS_PARSED)),
          end: W1_LONE_ENTRY.endUtcMs,
          start: W1_LONE_ENTRY.startUtcMs,
        },
      ],
      "one datapoint, after the workout, with both exercises",
    );
    eq(
      JSON.parse(SHEET.getRange(2, TWO_COL["Created Health IDs"]).getValue())
        .length,
      1,
      "the repeated id is gone",
    );
  });

  t("an exercise finished before a workout keeps its own datapoint", () => {
    resetGrid([
      TWO_WORKOUT_HEADERS,
      earlyPressRow("", "2026-01-15T17:58:00.000Z"),
    ]);
    const created = [];
    withStubs(
      {
        createExerciseAt: (startUtcMs, so, endUtcMs, eo, notes) => {
          created.push(notes);
          return `users/me/dataTypes/exercise/dataPoints/E${created.length}`;
        },
        listSessionsOnDate: () => [W1],
      },
      () => syncDirtyRows(0),
    );
    eq(created, [
      w1Notes(BENCH_PARSED),
      buildNotes(13 * 60 * 1000, PRESS_PARSED),
    ]);
  });

  t("targetToJoin_ picks the largest overlap for an unattributed group", () => {
    const target = (startUtcMs, endUtcMs, entryStartUtcMs, entryEndUtcMs) => ({
      interval: { endUtcMs: entryEndUtcMs, startUtcMs: entryStartUtcMs },
      workout: { endUtcMs, startUtcMs },
    });
    const targets = [target(0, 100, 300, 310), target(110, 200, 310, 320)];
    const join = (startUtcMs, endUtcMs, isSessionGroup) =>
      targets.indexOf(
        targetToJoin_(targets, { endUtcMs, startUtcMs }, isSessionGroup),
      );
    eq(join(90, 150, false), 1, "most overlapped");
    eq(join(50, 120, false), 0, "most overlapped");
    eq(join(100, 110, false), -1, "touching is not overlapping");
    eq(join(90, 150, true), -1, "overlapping workouts stay separate");
    eq(join(110, 200, true), 1, "the same interval cannot hold two");
    eq(join(305, 308, false), 0, "overlapping an entry would discard one");
    eq(join(305, 308, true), -1, "a workout during an entry stays separate");
  });

  t("a create that returns a tracked datapoint fails the row", () => {
    resetGrid([TWO_WORKOUT_HEADERS, twoWorkoutRow("", "")]);
    const out = record(
      {
        createExerciseAt: () => EX_A,
        listSessionsOnDate: () => [W1, W2],
      },
      () => syncDirtyRows(0),
    );
    ok(
      out.thrown && out.thrown.indexOf("discarded") !== -1,
      `threw: ${out.thrown}`,
    );
    eq(
      SHEET.getRange(2, TWO_COL["Exercise Synced At"]).getValue(),
      "",
      "stays dirty",
    );
    eq(
      SHEET.getRange(2, TWO_COL["Created Health IDs"]).getValue(),
      JSON.stringify([EX_A]),
      "the id is recorded once",
    );
  });

  const alignedRow = () => [
    JAN15_NOON_EST,
    "",
    "135x5x3",
    "",
    "SYNC",
    JSON.stringify([EX_A]),
    new Date(W1.startUtcMs + 5 * 60 * 1000),
    new Date(W1.startUtcMs + 30 * 60 * 1000),
    "",
    JSON.stringify([W1.name]),
    "",
  ];

  t("a failed session list leaves an aligned row as it was", () => {
    reset([alignedRow()]);
    const out = record(
      {
        getDataPoint: () => priorDp(W1.startUtcMs, W1.endUtcMs, "old"),
        listSessionsOnDate: () => {
          throw httpError(503);
        },
      },
      () => syncDirtyRows(0),
    );
    eq(out.calls, [], "nothing deleted or recreated");
    eq(out.result.errors, 1);
    eq(cell("Exercise Synced At"), "", "stays dirty");
    eq(cell("Matched Health Session"), JSON.stringify([W1.name]));
    ok(PROPS.getProperty("pendingDirty") !== null, "the poll retries");
  });

  t("a failed session list does not hold a row that borrowed nothing", () => {
    const row = alignedRow();
    row[COL["Matched Health Session"] - 1] = "";
    row[COL["Created Health IDs"] - 1] = "";
    reset([row]);
    const out = record(
      {
        listSessionsOnDate: () => {
          throw httpError(503);
        },
      },
      () => syncDirtyRows(0),
    );
    eq(out.calls.length, 1, "created");
    eq(out.result.ok, 1);
  });

  t("a permanent session list failure is reported for an aligned row", () => {
    reset([alignedRow()]);
    const out = record(
      {
        listSessionsOnDate: () => {
          throw httpError(403);
        },
      },
      () => syncDirtyRows(0),
    );
    ok(out.thrown && out.thrown.indexOf("403") !== -1, `threw: ${out.thrown}`);
  });

  t("a failed read of the prior exercise leaves the row as it was", () => {
    reset([alignedRow()]);
    const out = record(
      {
        getDataPoint: () => {
          throw httpError(503);
        },
        listSessionsOnDate: () => [W1],
      },
      () => syncDirtyRows(0),
    );
    eq(out.calls, [], "nothing deleted or recreated");
    eq(out.result.errors, 1);
    eq(cell("Exercise Synced At"), "", "stays dirty");
    eq(cell("Created Health IDs"), JSON.stringify([EX_A]));
    eq(cell("Matched Health Session"), JSON.stringify([W1.name]));
  });

  t("a prior exercise deleted in Health is recreated", () => {
    reset([alignedRow()]);
    const out = record(
      {
        getDataPoint: () => {
          throw httpError(404);
        },
        listSessionsOnDate: () => [W1],
      },
      () => syncDirtyRows(0),
    );
    eq(out.result.ok, 1);
    eq(out.calls.length, 2, "stale id deleted, replacement created");
  });

  // [cell text, whether the datapoint is deleted]
  [
    ["135x5x", false],
    ["135x0, 145x", false],
    ["135x0", true],
    ["135x5x0", true],
    ["", true],
  ].forEach(([text, deletes]) => {
    t(`"${text}" ${deletes ? "deletes" : "keeps"} the row's datapoint`, () => {
      const row = alignedRow();
      row[COL.Bench - 1] = text;
      reset([row]);
      const out = record({}, () => syncDirtyRows(0));
      eq(out.calls, deletes ? [`delete:${EX_A}`] : []);
      eq(
        cell("Created Health IDs"),
        JSON.stringify(deletes ? [] : [EX_A]),
        "tracked ids",
      );
      eq(
        cell("Matched Health Session"),
        deletes ? "" : JSON.stringify([W1.name]),
      );
      ok(cell("Exercise Synced At") !== "", "nothing left to retry");
    });
  });
}
