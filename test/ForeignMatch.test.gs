function runForeignMatchTests() {
  reportTestSuite_("ForeignMatch");
}

function foreignMatchTests_({ EST, eq, t, withStubs }) {
  // resolveForeignMatches_ tests. listSessionsOnDate is stubbed per-test so
  // we control the foreign candidate list without hitting the API.
  const withStubbedList = (stub, fn) =>
    withStubs({ listSessionsOnDate: stub }, fn);

  // 2026-01-15 12:00 UTC = 2026-01-15 07:00 EST, civil date 2026-01-15.
  const FOREIGN_DATE = new Date(Date.UTC(2026, 0, 15, 12, 0, 0));
  const fRow_ = (overrides) =>
    Object.assign(
      {
        date: FOREIGN_DATE,
        exerciseFirstEditedAt: null,
        exercises: [
          {
            entries: [{ assisted: false, reps: 5, sets: 3, weight: 135 }],
            name: "Bench",
          },
        ],
        exercisesLastEditedAt: null,
        healthIds: [],
        matchedHealthSessions: [],
        rowNum: 10,
      },
      overrides,
    );
  const fCand_ = (name, startUtcMs, endUtcMs) => ({
    endUtcMs,
    endUtcOffsetSeconds: EST,
    exerciseType: "STRENGTH_TRAINING",
    name,
    startUtcMs,
    startUtcOffsetSeconds: EST,
  });

  const MIN = 60 * 1000;
  // [workout end, other activities, entry], in minutes.
  [
    [60, [], [60, 70], "nothing follows"],
    [60, [[65, 90]], [60, 65], "the next activity cuts the entry short"],
    [60, [[63, 90]], [60, 63], "a 3 minute gap is enough"],
    [60, [[62, 90]], [90, 100], "a shorter gap is skipped"],
    [
      60,
      [
        [50, 75],
        [76, 80],
      ],
      [80, 90],
      "every activity is avoided",
    ],
    [60, [[20, 40]], [60, 70], "an earlier activity is ignored"],
  ].forEach(([end, others, entry, why]) => {
    t(`placeWorkoutEntries_: ${why}`, () => {
      const workout = fCand_("foreign/W", 0, end * MIN);
      const activities = [workout].concat(
        others.map(([from, to], i) =>
          fCand_(`foreign/${i}`, from * MIN, to * MIN),
        ),
      );
      const [placed] = placeWorkoutEntries_(activities, [workout]);
      eq(
        [placed.entryStartUtcMs / MIN, placed.entryEndUtcMs / MIN],
        entry,
        why,
      );
    });
  });

  t("placeWorkoutEntries_ keeps the entries of one row apart", () => {
    const a = fCand_("foreign/a", 0, 60 * MIN);
    const b = fCand_("foreign/b", 61 * MIN, 90 * MIN);
    eq(
      placeWorkoutEntries_([a, b], [a, b]).map((s) => [
        s.entryStartUtcMs / MIN,
        s.entryEndUtcMs / MIN,
      ]),
      [
        [90, 100],
        [100, 110],
      ],
    );
  });

  t("resolveForeignMatches_ places the entry clear of other activities", () => {
    const start = Date.UTC(2026, 0, 15, 15, 0, 0);
    const row = fRow_({
      exerciseFirstEditedAt: new Date(start + 5 * MIN),
      exercisesLastEditedAt: new Date(start + 58 * MIN),
      rowNum: 10,
    });
    const workout = fCand_("foreign/W", start, start + 60 * MIN);
    const walk = Object.assign(
      fCand_("foreign/walk", start + 61 * MIN, start + 80 * MIN),
      { exerciseType: "WALKING" },
    );
    const other = fCand_("foreign/X", start + 81 * MIN, start + 85 * MIN);
    withStubbedList(
      () => [workout, walk, other],
      () => {
        const { sessionsByRow } = resolveForeignMatches_(
          [],
          [{ name: other.name, rowNum: 11 }],
          [row],
        );
        eq(
          sessionsByRow[10].map((s) => s.name),
          [workout.name],
          "only the strength session is matched",
        );
        eq(
          sessionsByRow[10][0].entryStartUtcMs,
          other.endUtcMs,
          "clear of the walk and of a session another row matched",
        );
      },
    );
  });

  t(
    "resolveForeignMatches_ matches across a civil-date boundary (midnight-crossing workout)",
    () => {
      // Edits 11:45pm EST Jan 15 -> 12:15am EST Jan 16 (exerciseFirstEditedAt is
      // still on row.date Jan 15). The window straddles midnight, so candidates
      // are probed for both Jan 15 and Jan 16. The foreign session was logged
      // just after midnight (12:00-12:30am EST Jan 16), a different civil date
      // than the row, and must still match on absolute-UTC overlap.
      const row = fRow_({
        exerciseFirstEditedAt: new Date(Date.UTC(2026, 0, 16, 4, 45, 0)),
        exercisesLastEditedAt: new Date(Date.UTC(2026, 0, 16, 5, 15, 0)),
        rowNum: 10,
      });
      const cand = fCand_(
        "foreign/after-midnight",
        Date.UTC(2026, 0, 16, 5, 0, 0),
        Date.UTC(2026, 0, 16, 5, 30, 0),
      );
      // Answer by civil date: a stub that returns the session for any date
      // would match even if only the window's start date were probed.
      withStubbedList(
        (date) => (ymd(date) === "2026-01-16" ? [cand] : []),
        () => {
          const { sessionsByRow: plan } = resolveForeignMatches_([], [], [row]);
          eq(plan[10] && plan[10].map((c) => c.name), [
            "foreign/after-midnight",
          ]);
        },
      );
    },
  );

  t(
    "resolveForeignMatches_ off-date row gets no match (no ordinal fallback)",
    () => {
      // Row dated Jan 15 but edited Jan 20: off-date timestamps anchor no
      // trustworthy window, so the row gets no alignment and falls through to
      // its own synthetic/prior timing.
      const row = fRow_({
        exerciseFirstEditedAt: new Date(Date.UTC(2026, 0, 20, 22, 0, 0)),
        exercisesLastEditedAt: new Date(Date.UTC(2026, 0, 20, 23, 0, 0)),
      });
      const cand = fCand_(
        "foreign/A",
        Date.UTC(2026, 0, 20, 22, 0, 0),
        Date.UTC(2026, 0, 20, 23, 0, 0),
      );
      withStubbedList(
        () => [cand],
        () => {
          const { sessionsByRow: plan } = resolveForeignMatches_([], [], [row]);
          eq(plan[10], undefined);
        },
      );
    },
  );

  t(
    "resolveForeignMatches_ no-timestamp row gets no match (no ordinal fallback)",
    () => {
      const row = fRow_({ rowNum: 10 });
      const cand = fCand_(
        "foreign/A",
        Date.UTC(2026, 0, 15, 22, 0, 0),
        Date.UTC(2026, 0, 15, 23, 0, 0),
      );
      withStubbedList(
        () => [cand],
        () => {
          const { sessionsByRow: plan } = resolveForeignMatches_([], [], [row]);
          eq(plan[10], undefined);
        },
      );
    },
  );

  t(
    "resolveForeignMatches_ excludes sync-created candidates (own datapoint not realigned)",
    () => {
      // On-date row whose window overlaps the candidate, but the candidate IS
      // the row's own prior datapoint, so it must be excluded rather than
      // aligned to itself on re-sync.
      const ownName = "users/me/dataTypes/exercise/dataPoints/123";
      const row = fRow_({
        exerciseFirstEditedAt: new Date(Date.UTC(2026, 0, 15, 22, 0, 0)),
        exercisesLastEditedAt: new Date(Date.UTC(2026, 0, 15, 23, 0, 0)),
        healthIds: [ownName],
        rowNum: 10,
      });
      const cand = fCand_(
        ownName,
        Date.UTC(2026, 0, 15, 22, 0, 0),
        Date.UTC(2026, 0, 15, 23, 0, 0),
      );
      withStubbedList(
        () => [cand],
        () => {
          const { sessionsByRow: plan } = resolveForeignMatches_(
            [ownName],
            [],
            [row],
          );
          eq(plan[10], undefined);
        },
      );
    },
  );

  t(
    "resolveForeignMatches_ excludes candidates already aligned-elsewhere by a non-ready row",
    () => {
      // The ready row's window overlaps the candidate (so it would align absent
      // the exclusion), but row 5 already aligned to it. The exclusion is keyed
      // off the full-sheet allMatchedSessions list, so it holds whether row 5 is
      // merely not-ready this pass or was dropped by readRows for a blank Date.
      const readyRow = fRow_({
        exerciseFirstEditedAt: new Date(Date.UTC(2026, 0, 15, 22, 0, 0)),
        exercisesLastEditedAt: new Date(Date.UTC(2026, 0, 15, 23, 0, 0)),
        rowNum: 10,
      });
      const cand = fCand_(
        "foreign/A",
        Date.UTC(2026, 0, 15, 22, 0, 0),
        Date.UTC(2026, 0, 15, 23, 0, 0),
      );
      withStubbedList(
        () => [cand],
        () => {
          const { sessionsByRow: plan } = resolveForeignMatches_(
            [],
            [{ name: "foreign/A", rowNum: 5 }],
            [readyRow],
          );
          eq(plan[10], undefined);
        },
      );
    },
  );

  // The aligned-elsewhere exclusion covers only rows that are NOT ready. A
  // ready row re-syncing (the backstop's matched-row re-review) must be able to
  // borrow the session recorded against it again; excluding it would clear the
  // match and rebuild the datapoint on edit timing every cycle.
  t(
    "resolveForeignMatches_ lets a ready row re-borrow the session recorded against it",
    () => {
      const row = fRow_({
        exerciseFirstEditedAt: new Date(Date.UTC(2026, 0, 15, 22, 0, 0)),
        exercisesLastEditedAt: new Date(Date.UTC(2026, 0, 15, 23, 0, 0)),
        matchedHealthSessions: ["foreign/A"],
        rowNum: 10,
      });
      const cand = fCand_(
        "foreign/A",
        Date.UTC(2026, 0, 15, 22, 0, 0),
        Date.UTC(2026, 0, 15, 23, 0, 0),
      );
      withStubbedList(
        () => [cand],
        () => {
          const { sessionsByRow: plan } = resolveForeignMatches_(
            [],
            [{ name: "foreign/A", rowNum: 10 }],
            [row],
          );
          eq(plan[10] && plan[10].map((c) => c.name), ["foreign/A"]);
        },
      );
    },
  );

  t(
    "resolveForeignMatches_ time-range window is clamped to MAX_EXERCISE_DURATION_MS",
    () => {
      // First edit 9am on row.date, last edit drifted 5 days forward. Unclamped
      // the window would span 5 days and catch the 5pm candidate; clamped it
      // ends at 9am + 2h + the 10min buffer, well before it.
      const row = fRow_({
        exerciseFirstEditedAt: new Date(Date.UTC(2026, 0, 15, 14, 0, 0)),
        exercisesLastEditedAt: new Date(Date.UTC(2026, 0, 20, 14, 0, 0)),
        rowNum: 10,
      });
      // Candidate at 5pm-6pm EST Jan 15, outside the clamped window but
      // inside the unclamped one.
      const cand = fCand_(
        "foreign/late",
        Date.UTC(2026, 0, 15, 22, 0, 0),
        Date.UTC(2026, 0, 15, 23, 0, 0),
      );
      withStubbedList(
        () => [cand],
        () => {
          const { sessionsByRow: plan } = resolveForeignMatches_([], [], [row]);
          eq(plan[10], undefined);
        },
      );
    },
  );

  t(
    "resolveForeignMatches_ claims only the candidates its window overlaps",
    () => {
      // Row window 4:50pm-6:10pm EST (5pm-6pm edit + the 10min buffer each
      // side). candA: 7am-8am EST, no overlap, so it is left in the pool.
      // candB: 5pm-6pm EST, full overlap.
      const row = fRow_({
        exerciseFirstEditedAt: new Date(Date.UTC(2026, 0, 15, 22, 0, 0)),
        exercisesLastEditedAt: new Date(Date.UTC(2026, 0, 15, 23, 0, 0)),
      });
      const candA = fCand_(
        "foreign/early",
        Date.UTC(2026, 0, 15, 12, 0, 0),
        Date.UTC(2026, 0, 15, 13, 0, 0),
      );
      const candB = fCand_(
        "foreign/match",
        Date.UTC(2026, 0, 15, 22, 0, 0),
        Date.UTC(2026, 0, 15, 23, 0, 0),
      );
      withStubbedList(
        () => [candA, candB],
        () => {
          const { sessionsByRow: plan } = resolveForeignMatches_([], [], [row]);
          eq(plan[10] && plan[10].map((c) => c.name), ["foreign/match"]);
        },
      );
    },
  );

  // Two rows must never borrow the same foreign session: the claimed candidate
  // is spliced out of the pool, so the second row falls through to its own
  // timing rather than being aligned to a workout another row already owns.
  t(
    "resolveForeignMatches_ gives one candidate to a single row, not to both",
    () => {
      const rowA = fRow_({
        // 5:00pm EST
        exerciseFirstEditedAt: new Date(Date.UTC(2026, 0, 15, 22, 0, 0)),
        exercisesLastEditedAt: new Date(Date.UTC(2026, 0, 15, 22, 30, 0)),
        rowNum: 10,
      });
      const rowB = fRow_({
        // 5:15pm EST
        exerciseFirstEditedAt: new Date(Date.UTC(2026, 0, 15, 22, 15, 0)),
        exercisesLastEditedAt: new Date(Date.UTC(2026, 0, 15, 22, 45, 0)),
        rowNum: 11,
      });
      const cand = fCand_(
        "foreign/only",
        Date.UTC(2026, 0, 15, 22, 0, 0),
        Date.UTC(2026, 0, 15, 23, 0, 0),
      );
      withStubbedList(
        () => [cand],
        () => {
          const { sessionsByRow: plan } = resolveForeignMatches_(
            [],
            [],
            [rowA, rowB],
          );
          eq(
            plan[10] && plan[10].map((c) => c.name),
            ["foreign/only"],
            "assignment runs in rowNum order",
          );
          eq(
            plan[11],
            undefined,
            "the second row gets nothing rather than the same session",
          );
        },
      );
    },
  );

  t(
    "resolveForeignMatches_ assigns each of two rows its own overlapping candidate",
    () => {
      const morningRow = fRow_({
        // 9:00am EST
        exerciseFirstEditedAt: new Date(Date.UTC(2026, 0, 15, 14, 0, 0)),
        exercisesLastEditedAt: new Date(Date.UTC(2026, 0, 15, 14, 30, 0)),
        rowNum: 10,
      });
      const eveningRow = fRow_({
        // 5:00pm EST
        exerciseFirstEditedAt: new Date(Date.UTC(2026, 0, 15, 22, 0, 0)),
        exercisesLastEditedAt: new Date(Date.UTC(2026, 0, 15, 22, 30, 0)),
        rowNum: 11,
      });
      const morningCand = fCand_(
        "foreign/morning",
        Date.UTC(2026, 0, 15, 14, 0, 0),
        Date.UTC(2026, 0, 15, 15, 0, 0),
      );
      const eveningCand = fCand_(
        "foreign/evening",
        Date.UTC(2026, 0, 15, 22, 0, 0),
        Date.UTC(2026, 0, 15, 23, 0, 0),
      );
      withStubbedList(
        () => [morningCand, eveningCand],
        () => {
          const { sessionsByRow: plan } = resolveForeignMatches_(
            [],
            [],
            [morningRow, eveningRow],
          );
          eq(plan[10] && plan[10].map((c) => c.name), ["foreign/morning"]);
          eq(plan[11] && plan[11].map((c) => c.name), ["foreign/evening"]);
        },
      );
    },
  );

  // ---- partitionExercisesBySession_ ---------------------------------------
  //
  // The split that puts each exercise on the workout it was actually logged
  // during. W1 12:02-12:54, W2 12:58-13:23 (UTC here; the helper is pure and
  // compares absolute ms, so no time zone is involved).
  const W1 = fCand_(
    "foreign/W1",
    Date.UTC(2026, 0, 15, 12, 2, 0),
    Date.UTC(2026, 0, 15, 12, 54, 0),
  );
  const W2 = fCand_(
    "foreign/W2",
    Date.UTC(2026, 0, 15, 12, 58, 0),
    Date.UTC(2026, 0, 15, 13, 23, 0),
  );
  const pEx_ = (name) => ({
    entries: [{ assisted: false, reps: 5, sets: 3, weight: 135 }],
    name,
  });
  const BENCH = pEx_("Bench");
  const PRESS = pEx_("Press");
  const pShape_ = (groups) =>
    groups.map((g) => [
      g.session ? g.session.name : null,
      g.exercises.map((e) => e.name),
    ]);

  t(
    "partitionExercisesBySession_ splits two exercises across two sessions",
    () =>
      eq(
        pShape_(
          partitionExercisesBySession_(
            [W1, W2],
            {
              Bench: { first: new Date(Date.UTC(2026, 0, 15, 12, 9, 0)) },
              Press: { first: new Date(Date.UTC(2026, 0, 15, 13, 9, 0)) },
            },
            null,
            [BENCH, PRESS],
          ),
        ),
        [
          ["foreign/W1", ["Bench"]],
          ["foreign/W2", ["Press"]],
        ],
      ),
  );

  // `first`, not `last`: a typo fixed during the next workout must not drag the
  // exercise into it. Bench is first edited inside W1 and last edited inside W2.
  t("partitionExercisesBySession_ attributes by first edit, not last", () =>
    eq(
      pShape_(
        partitionExercisesBySession_(
          [W1, W2],
          {
            Bench: {
              first: new Date(Date.UTC(2026, 0, 15, 12, 9, 0)),
              last: new Date(Date.UTC(2026, 0, 15, 13, 10, 0)),
            },
          },
          null,
          [BENCH],
        ),
      ),
      [["foreign/W1", ["Bench"]]],
    ),
  );

  // Rows synced before Exercise Edit Times existed have no per-exercise time:
  // the row-level first edit decides, so one session over the row's window
  // still catches everything and its interval is still borrowed.
  t("partitionExercisesBySession_ falls back to the row-level first edit", () =>
    eq(
      pShape_(
        partitionExercisesBySession_(
          [W1],
          {},
          new Date(Date.UTC(2026, 0, 15, 12, 9, 0)),
          [BENCH, PRESS],
        ),
      ),
      [["foreign/W1", ["Bench", "Press"]]],
    ),
  );

  // Slack matches the window's own: the first set of a workout is often typed
  // a moment before the session is started in the app.
  t(
    "partitionExercisesBySession_ attributes within the buffer, not beyond",
    () => {
      const justInside = new Date(
        Date.UTC(2026, 0, 15, 12, 2, 0) - FOREIGN_MATCH_BUFFER_MS + 1000,
      );
      const wellOutside = new Date(Date.UTC(2026, 0, 15, 9, 0, 0));
      eq(
        pShape_(
          partitionExercisesBySession_(
            [W1],
            { Bench: { first: justInside } },
            null,
            [BENCH],
          ),
        ),
        [["foreign/W1", ["Bench"]]],
        "just inside the buffer",
      );
      eq(
        pShape_(
          partitionExercisesBySession_(
            [W1],
            { Bench: { first: wellOutside } },
            null,
            [BENCH],
          ),
        ),
        [[null, ["Bench"]]],
        "well outside falls through unattributed",
      );
    },
  );

  // An app session that overlapped the row's window but caught no exercises
  // must not produce an empty datapoint.
  t("partitionExercisesBySession_ drops a session that caught nothing", () =>
    eq(
      pShape_(
        partitionExercisesBySession_(
          [W1, W2],
          { Bench: { first: new Date(Date.UTC(2026, 0, 15, 12, 9, 0)) } },
          null,
          [BENCH],
        ),
      ),
      [["foreign/W1", ["Bench"]]],
    ),
  );

  // Zero-set entries produce no notes, so a group holding only those is not a
  // datapoint. Same rule hasSendableExercises_ applies to a whole row.
  t("partitionExercisesBySession_ drops a group with nothing sendable", () => {
    const zeroSet = {
      entries: [{ assisted: false, reps: 5, sets: 0, weight: 200 }],
      name: "Squat",
    };
    eq(
      pShape_(
        partitionExercisesBySession_(
          [W1, W2],
          {
            Bench: { first: new Date(Date.UTC(2026, 0, 15, 12, 9, 0)) },
            Squat: { first: new Date(Date.UTC(2026, 0, 15, 13, 9, 0)) },
          },
          null,
          [BENCH, zeroSet],
        ),
      ),
      [["foreign/W1", ["Bench"]]],
    );
  });

  // An orphan leaked by the accepted create windows is untracked (so the id
  // exclusion misses it) and was created FROM the row's edit window, so it
  // overlaps that window at least as well as the real device session. Without
  // the client-id exclusion the row borrows its own leak's interval and the
  // genuine foreign session goes unclaimed.
  t(
    "resolveForeignMatches_ never claims an untracked datapoint from our own client",
    () => {
      const row = fRow_({
        exerciseFirstEditedAt: new Date(Date.UTC(2026, 0, 15, 22, 0, 0)),
        exercisesLastEditedAt: new Date(Date.UTC(2026, 0, 15, 23, 0, 0)),
        healthIds: ["users/me/dataTypes/exercise/dataPoints/MINE"],
      });
      // The tracked datapoint, listed back with our client id.
      const trackedCand = Object.assign(
        fCand_(
          "users/me/dataTypes/exercise/dataPoints/MINE",
          Date.UTC(2026, 0, 15, 22, 0, 0),
          Date.UTC(2026, 0, 15, 23, 0, 0),
        ),
        { googleWebClientId: "web-client-1" },
      );
      // The leak: same client, untracked, overlapping the window perfectly.
      const orphanCand = Object.assign(
        fCand_(
          "users/me/dataTypes/exercise/dataPoints/LEAK",
          Date.UTC(2026, 0, 15, 22, 0, 0),
          Date.UTC(2026, 0, 15, 23, 0, 0),
        ),
        { googleWebClientId: "web-client-1" },
      );
      // The genuine device session, smaller overlap.
      const foreignCand = fCand_(
        "foreign/device",
        Date.UTC(2026, 0, 15, 22, 20, 0),
        Date.UTC(2026, 0, 15, 22, 50, 0),
      );
      withStubbedList(
        () => [trackedCand, orphanCand, foreignCand],
        () => {
          const { sessionsByRow: plan } = resolveForeignMatches_(
            ["users/me/dataTypes/exercise/dataPoints/MINE"],
            [],
            [row],
          );
          eq(plan[10] && plan[10].map((c) => c.name), ["foreign/device"]);
        },
      );
    },
  );

  // Two workouts on one day are one sheet row (findRowDateViolation_ forbids
  // two rows sharing a date), so the row must claim BOTH sessions and split its
  // exercises across them. An unclaimed session would get no notes.
  t(
    "resolveForeignMatches_ claims every session its window overlaps, in start order",
    () => {
      // Window 12:59-14:20 EST covers both workouts.
      const row = fRow_({
        exerciseFirstEditedAt: new Date(Date.UTC(2026, 0, 15, 18, 9, 0)),
        exercisesLastEditedAt: new Date(Date.UTC(2026, 0, 15, 19, 9, 0)),
      });
      const second = fCand_(
        "foreign/W2",
        Date.UTC(2026, 0, 15, 18, 58, 0),
        Date.UTC(2026, 0, 15, 19, 23, 0),
      );
      const first = fCand_(
        "foreign/W1",
        Date.UTC(2026, 0, 15, 18, 2, 0),
        Date.UTC(2026, 0, 15, 18, 54, 0),
      );
      withStubbedList(
        // Listed out of order to pin the sort.
        () => [second, first],
        () => {
          const { sessionsByRow: plan } = resolveForeignMatches_([], [], [row]);
          eq(plan[10] && plan[10].map((c) => c.name), [
            "foreign/W1",
            "foreign/W2",
          ]);
        },
      );
    },
  );

  // A zero-set-only row records timing but produces no datapoint, so it must
  // not anchor a window and claim a candidate a real row could have used.
  t("resolveForeignMatches_ zero-set-only row anchors no window", () => {
    const row = fRow_({
      exerciseFirstEditedAt: new Date(Date.UTC(2026, 0, 15, 22, 0, 0)),
      exercises: [
        {
          entries: [{ assisted: false, reps: 5, sets: 0, weight: 200 }],
          name: "Bench",
        },
      ],
      exercisesLastEditedAt: new Date(Date.UTC(2026, 0, 15, 23, 0, 0)),
      rowNum: 10,
    });
    const cand = fCand_(
      "foreign/A",
      Date.UTC(2026, 0, 15, 22, 0, 0),
      Date.UTC(2026, 0, 15, 23, 0, 0),
    );
    withStubbedList(
      () => [cand],
      () => {
        eq(resolveForeignMatches_([], [], [row]).sessionsByRow[10], undefined);
      },
    );
  });
}
