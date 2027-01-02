function runSyncRowTests() {
  reportTestSuite_("SyncRow");
}

function syncRowTests_({
  COL,
  EX_A,
  EX_B,
  HEADERS,
  NO_FOREIGN,
  PROPS,
  SHEET,
  WT_A,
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
  // exerciseUnchanged_: skip the recreate only when interval + notes all match.
  const priorEx = (startIso, endIso, notes) => ({
    exercise: { interval: { endTime: endIso, startTime: startIso }, notes },
  });
  const JAN15_NOON_EST = new Date(Date.UTC(2026, 0, 15, 17, 0, 0));
  const exStart = Date.UTC(2026, 0, 15, 17, 0, 0);
  const exEnd = Date.UTC(2026, 0, 15, 17, 30, 0);
  t("exerciseUnchanged_ false when startTime differs", () =>
    eq(
      exerciseUnchanged_(
        priorEx(
          "2026-01-15T17:00:00Z",
          "2026-01-15T17:30:00Z",
          "Bench: 200x5x2",
        ),
        exStart - 60000,
        exEnd,
        "Bench: 200x5x2",
      ),
      false,
    ),
  );
  t("exerciseUnchanged_ false when endTime differs", () =>
    eq(
      exerciseUnchanged_(
        priorEx(
          "2026-01-15T17:00:00Z",
          "2026-01-15T17:30:00Z",
          "Bench: 200x5x2",
        ),
        exStart,
        exEnd + 60000,
        "Bench: 200x5x2",
      ),
      false,
    ),
  );
  t("exerciseUnchanged_ false when interval missing", () =>
    eq(
      exerciseUnchanged_({ exercise: { notes: "x" } }, exStart, exEnd, "x"),
      false,
    ),
  );

  // A row inserted or deleted above a not-yet-processed row shifts it to a
  // different rowNum after the pass's snapshot; structural changes fire
  // onChange, not onEdit, so no marker or generation sees them. The Date
  // re-check at each row's turn is what keeps the pass from writing one row's
  // ids and stamps onto its neighbor. Simulated by having the first
  // (newest-first) row's create rewrite the second row's Date cell mid-pass.
  t(
    "syncDirtyRows defers a row whose Date cell moved since the snapshot",
    () => {
      resetGrid([
        HEADERS.slice(),
        [
          new Date(2026, 0, 14),
          "",
          "135x5",
          "",
          "SYNC",
          "",
          "",
          "",
          "",
          "",
          "",
        ],
        [
          new Date(2026, 0, 15),
          "",
          "145x5",
          "",
          "SYNC",
          "",
          "",
          "",
          "",
          "",
          "",
        ],
      ]);
      const created = [];
      const r = withStubs(
        Object.assign({}, NO_FOREIGN, {
          createExerciseAt: () => {
            created.push(1);
            if (created.length === 1) {
              // The shift: while the newer row (3) is being processed, row 2 now
              // shows a different date than the snapshot captured.
              SHEET.getRange(3, COL.Date).setValue(new Date(2026, 0, 16));
              SHEET.getRange(2, COL.Date).setValue(new Date(2026, 0, 13));
            }
            return `users/me/dataTypes/exercise/dataPoints/E${created.length}`;
          },
        }),
        () => syncDirtyRows(0),
      );
      eq(r.ok, 1, "the row processed before the shift synced");
      eq(r.errors, 1, "the shifted row deferred as an error");
      eq(created.length, 1, "no create issued for the shifted row");
      eq(
        SHEET.getRange(2, COL["Exercise Synced At"]).getValue(),
        "",
        "shifted row not stamped",
      );
      ok(
        PROPS.getProperty("pendingDirty") !== null,
        "flag kept so the next pass retries with fresh row numbers",
      );
    },
  );

  // ---- Failure flags gate the Synced At stamp ------------------------------
  // A failed write must leave the phase unstamped and the row dirty. Stamping
  // it anyway is silent data loss: the row stops being dirty, nothing retries,
  // and the sheet claims a datapoint Health does not have.

  t(
    "syncDirtyRows leaves the weight phase unstamped when the PATCH fails",
    () => {
      const wName = "users/me/dataTypes/weight/dataPoints/W1";
      reset([
        [
          JAN15_NOON_EST,
          "186",
          "",
          "SYNC",
          "",
          JSON.stringify([wName]),
          "",
          "",
          "",
          "",
        ],
      ]);
      let patches = 0;
      const r = withStubs(
        Object.assign({}, NO_FOREIGN, {
          getDataPoint: () => ({
            weight: {
              sampleTime: {
                physicalTime: "2026-01-15T17:00:00Z",
                utcOffset: "-18000s",
              },
            },
          }),
          patchWeight: () => {
            patches++;
            throw new Error("simulated PATCH failure");
          },
        }),
        () => syncDirtyRows(0),
      );
      eq(patches, 1, "the PATCH was attempted");
      eq(r.ok, 0, "the row did not sync");
      eq(r.errors, 1, "the failure is counted");
      eq(cell("Weight Synced At"), "", "no stamp on a failed PATCH");
      eq(
        cell("Created Health IDs"),
        JSON.stringify([wName]),
        "the prior id is kept so the next pass retries the same datapoint",
      );
      ok(
        PROPS.getProperty("pendingDirty") !== null,
        "flag retained so the next poll retries",
      );
    },
  );

  t(
    "syncDirtyRows leaves the weight phase unstamped when a prior delete fails",
    () => {
      const wName = "users/me/dataTypes/weight/dataPoints/W1";
      // Bodyweight cleared, so the phase takes the delete branch.
      reset([
        [
          "2026-01-15",
          "",
          "",
          "SYNC",
          "",
          JSON.stringify([wName]),
          "",
          "",
          "",
          "",
        ],
      ]);
      const r = withStubs(
        Object.assign({}, NO_FOREIGN, {
          deleteDataPointsByName: () => {
            throw new Error("simulated delete failure");
          },
        }),
        () => syncDirtyRows(0),
      );
      eq(r.ok, 0, "the row did not sync");
      eq(r.errors, 1, "the failure is counted");
      eq(cell("Weight Synced At"), "", "no stamp on a failed delete");
      eq(
        cell("Created Health IDs"),
        JSON.stringify([wName]),
        "the undeleted id stays tracked so the next pass retries it",
      );
    },
  );

  t(
    "syncDirtyRows leaves the exercise phase unstamped when a prior delete fails",
    () => {
      const eName = "users/me/dataTypes/exercise/dataPoints/E1";
      const surplus = "users/me/dataTypes/exercise/dataPoints/E0";
      reset([
        [
          "2026-01-15",
          "",
          "135x5x3",
          "",
          "SYNC",
          JSON.stringify([eName, surplus]),
          "",
          "",
          "",
          "",
        ],
      ]);
      let created = 0;
      const r = withStubs(
        Object.assign({}, NO_FOREIGN, {
          createExerciseAt: () => {
            created++;
            return "users/me/dataTypes/exercise/dataPoints/E2";
          },
          deleteDataPointsByName: () => {
            throw new Error("simulated delete failure");
          },
          getDataPoint: () => ({}),
          updateExerciseAt: () => true,
        }),
        () => syncDirtyRows(0),
      );
      eq(r.ok, 0, "the row did not sync");
      eq(r.errors, 1, "the failure is counted");
      eq(created, 0, "nothing created");
      eq(cell("Exercise Synced At"), "", "no stamp on a failed delete");
      eq(
        cell("Created Health IDs"),
        JSON.stringify([eName, surplus]),
        "the undeleted id stays tracked so the next pass retries it",
      );
    },
  );

  t(
    "syncDirtyRows leaves the exercise phase unstamped when the create fails",
    () => {
      reset([["2026-01-15", "", "135x5x3", "", "SYNC", "", "", "", "", ""]]);
      const r = withStubs(
        Object.assign({}, NO_FOREIGN, {
          createExerciseAt: () => {
            throw new Error("simulated create failure");
          },
        }),
        () => syncDirtyRows(0),
      );
      eq(r.ok, 0, "the row did not sync");
      eq(r.errors, 1, "the failure is counted");
      eq(cell("Exercise Synced At"), "", "no stamp on a failed create");
      ok(
        PROPS.getProperty("pendingDirty") !== null,
        "flag retained so the next poll retries",
      );
    },
  );

  // ---- syncOneRow_ via syncDirtyRows: exercise idempotency ---------------

  t(
    "syncDirtyRows skips the delete+recreate when the prior exercise datapoint is unchanged",
    () => {
      const startMs = Date.UTC(2026, 0, 15, 17, 0, 0);
      const endMs = Date.UTC(2026, 0, 15, 17, 30, 0);
      const exercises = [
        {
          entries: [{ assisted: false, reps: 5, sets: 3, weight: 135 }],
          name: "Bench",
        },
      ];
      const priorNotes = buildNotes(endMs - startMs, exercises);
      const priorName = "users/me/dataTypes/exercise/dataPoints/E1";
      reset([
        [
          JAN15_NOON_EST,
          "",
          "135x5x3",
          "",
          "SYNC",
          JSON.stringify([priorName]),
          "",
          "",
          "",
          "",
        ],
      ]);
      const calls = [];
      const r = withStubs(
        Object.assign({}, NO_FOREIGN, {
          createExerciseAt: () => {
            calls.push(["create"]);
            return "users/me/dataTypes/exercise/dataPoints/E2";
          },
          deleteDataPointsByName: (names) => {
            calls.push(["delete", names]);
          },
          getDataPoint: () => ({
            exercise: {
              interval: {
                endTime: new Date(endMs).toISOString(),
                startTime: new Date(startMs).toISOString(),
              },
              notes: priorNotes,
            },
          }),
        }),
        () => syncDirtyRows(0),
      );
      eq(r.ok, 1, "row counted ok");
      eq(calls, [], "no delete or create issued for an unchanged exercise");
      eq(
        cell("Created Health IDs"),
        JSON.stringify([priorName]),
        "resource name preserved",
      );
      ok(cell("Exercise Synced At") !== "", "exercise synced stamped");
    },
  );

  const dirtyRow = (ids) => [
    JAN15_NOON_EST,
    "",
    "135x5x3",
    "",
    "SYNC",
    JSON.stringify(ids),
    "",
    "",
    "",
    "",
  ];

  t(
    "syncDirtyRows edits the exercise datapoint in place when notes changed",
    () => {
      const startMs = Date.UTC(2026, 0, 15, 17, 0, 0);
      const endMs = Date.UTC(2026, 0, 15, 17, 30, 0);
      const priorName = "users/me/dataTypes/exercise/dataPoints/E1";
      // Prior notes describe a different set/rep scheme than the current cell.
      reset([
        [
          "2026-01-15",
          "",
          "135x5x3",
          "",
          "SYNC",
          JSON.stringify([priorName]),
          "",
          "",
          "",
          "",
        ],
      ]);
      const calls = [];
      const r = withStubs(
        Object.assign({}, NO_FOREIGN, {
          createExerciseAt: () => {
            calls.push(["create"]);
            return "users/me/dataTypes/exercise/dataPoints/E2";
          },
          deleteDataPointsByName: (names) => {
            calls.push(["delete", names.slice()]);
          },
          getDataPoint: () => ({
            exercise: {
              interval: {
                endTime: new Date(endMs).toISOString(),
                startTime: new Date(startMs).toISOString(),
              },
              notes: "Bench, 999 lbs, 1 set of 1",
            },
          }),
          updateExerciseAt: (name) => {
            calls.push(["edit", name]);
            return true;
          },
        }),
        () => syncDirtyRows(0),
      );
      eq(r.ok, 1, "row counted ok");
      eq(calls, [["edit", priorName]]);
      eq(
        cell("Created Health IDs"),
        JSON.stringify([priorName]),
        "resource name preserved",
      );
    },
  );

  t("an edit that Health did not apply is replaced", () => {
    reset([dirtyRow([EX_A])]);
    const out = record(
      {
        getDataPoint: () => priorDp(0, 1000, "old"),
        updateExerciseAt: () => false,
      },
      () => syncDirtyRows(0),
    );
    eq(
      out.calls.map((c) => (c.create ? "create" : c)),
      [`delete:${EX_A}`, "create"],
    );
    eq(out.result.ok, 1);
  });

  t("a failed edit keeps every id and creates nothing", () => {
    reset([dirtyRow([EX_A, EX_B])]);
    const out = record(
      {
        getDataPoint: () => priorDp(0, 1000, "old"),
        updateExerciseAt: () => {
          throw httpError(503);
        },
      },
      () => syncDirtyRows(0),
    );
    eq(out.calls, [], "nothing deleted or created");
    eq(out.result.errors, 1);
    eq(cell("Exercise Synced At"), "", "stays dirty");
    eq(cell("Created Health IDs"), JSON.stringify([EX_A, EX_B]));
  });

  t("assignEdits_ prefers the datapoint with the same start", () => {
    const spare = (name, startMs) => ({
      dp: priorDp(startMs, startMs + 1000, ""),
      name,
    });
    const target = (startUtcMs) => ({ interval: { startUtcMs } });
    const assigned = (spares, targets) => {
      const { edits, toCreate } = assignEdits_(spares, targets);
      return [
        edits.map((e) => [e.name, e.target.interval.startUtcMs]),
        toCreate.map((c) => c.interval.startUtcMs),
      ];
    };
    eq(
      assigned(
        [spare("a", 1000), spare("b", 2000)],
        [target(3000), target(1000)],
      ),
      [
        [
          ["b", 3000],
          ["a", 1000],
        ],
        [],
      ],
    );
    eq(
      assigned(
        [spare("a", 1000), spare("a", 1000)],
        [target(1000), target(2000)],
      ),
      [[["a", 1000]], [2000]],
      "a name listed twice is edited once",
    );
  });

  // Edit timestamps carry milliseconds (toISOString), but createExerciseAt
  // serializes whole seconds, so the GET-back of the previous pass's create
  // can only match a freshly-computed 'edit' target if the resolver floors its
  // output the same way. Without the floor this row recreates an identical
  // datapoint on every backstop re-review.
  t(
    "syncDirtyRows re-sync is idempotent when edit timestamps carry milliseconds",
    () => {
      // 12:00:00.123 - 12:30:00.987 EST; the floored, second-precision
      // interval is what the prior datapoint (created last pass) carries.
      const firstEdit = new Date(Date.UTC(2026, 0, 15, 17, 0, 0, 123));
      const lastEdit = new Date(Date.UTC(2026, 0, 15, 17, 30, 0, 987));
      const flooredStart = Date.UTC(2026, 0, 15, 17, 0, 0);
      const flooredEnd = Date.UTC(2026, 0, 15, 17, 30, 0);
      const priorNotes = buildNotes(flooredEnd - flooredStart, [
        {
          entries: [{ assisted: false, reps: 5, sets: 3, weight: 135 }],
          name: "Bench",
        },
      ]);
      const priorName = "users/me/dataTypes/exercise/dataPoints/E1";
      reset([
        [
          new Date(Date.UTC(2026, 0, 15, 17, 0, 0)),
          "",
          "135x5x3",
          "",
          "SYNC",
          JSON.stringify([priorName]),
          firstEdit,
          lastEdit,
          "",
          "",
        ],
      ]);
      const calls = [];
      const r = withStubs(
        Object.assign({}, NO_FOREIGN, {
          createExerciseAt: () => {
            calls.push(["create"]);
            return "users/me/dataTypes/exercise/dataPoints/E2";
          },
          deleteDataPointsByName: (names) => {
            calls.push(["delete", names]);
          },
          getDataPoint: () => ({
            exercise: {
              interval: {
                endTime: new Date(flooredEnd).toISOString(),
                startTime: new Date(flooredStart).toISOString(),
              },
              notes: priorNotes,
            },
          }),
        }),
        () => syncDirtyRows(0),
      );
      eq(r.ok, 1, "row counted ok");
      eq(calls, [], "no churn: sub-second edit times still match the prior");
    },
  );

  t(
    "syncDirtyRows keeps one matching prior and deletes the redundant duplicate",
    () => {
      // Priors are matched to targets by CONTENT, so a row carrying a duplicate
      // (both datapoints holding the row's current interval + notes) settles to
      // one datapoint per target: the first prior is claimed and kept, the
      // extra is deleted, and nothing is recreated. Recreating instead would
      // churn the resource name on every pass for no gain.
      const startMs = Date.UTC(2026, 0, 15, 17, 0, 0);
      const endMs = Date.UTC(2026, 0, 15, 17, 30, 0);
      const priorNotes = buildNotes(endMs - startMs, [
        {
          entries: [{ assisted: false, reps: 5, sets: 3, weight: 135 }],
          name: "Bench",
        },
      ]);
      const first = "users/me/dataTypes/exercise/dataPoints/E1";
      const second = "users/me/dataTypes/exercise/dataPoints/E2";
      reset([
        [
          JAN15_NOON_EST,
          "",
          "135x5x3",
          "",
          "SYNC",
          JSON.stringify([first, second]),
          "",
          "",
          "",
          "",
        ],
      ]);
      const calls = [];
      withStubs(
        Object.assign({}, NO_FOREIGN, {
          createExerciseAt: () => {
            calls.push(["create"]);
            return "users/me/dataTypes/exercise/dataPoints/E3";
          },
          deleteDataPointsByName: (names) => {
            calls.push(["delete", names.slice()]);
          },
          getDataPoint: () => ({
            exercise: {
              interval: {
                endTime: new Date(endMs).toISOString(),
                startTime: new Date(startMs).toISOString(),
              },
              notes: priorNotes,
            },
          }),
        }),
        () => syncDirtyRows(0),
      );
      eq(
        calls,
        [["delete", [second]]],
        "the duplicate is deleted, the matching prior kept, nothing created",
      );
      eq(cell("Created Health IDs"), JSON.stringify([first]));
    },
  );

  // Clearing every exercise cell must remove the datapoint. This is the path
  // the single-cell-clear rule in onEditMarkDirty exists to reach: the backstop
  // won't re-dirty a row with no sendable content, and orphan reconciliation
  // won't touch a datapoint the sheet still tracks, so nothing else collects it.
  t(
    "syncDirtyRows deletes without recreating when the exercise content is gone",
    () => {
      const exName = "users/me/dataTypes/exercise/dataPoints/E1";
      reset([
        [
          "2026-01-15",
          "",
          "",
          "",
          "SYNC",
          JSON.stringify([exName]),
          "",
          "",
          "",
          "",
        ],
      ]);
      const calls = [];
      const r = withStubs(
        Object.assign({}, NO_FOREIGN, {
          createExerciseAt: () => {
            calls.push(["create"]);
            return "users/me/dataTypes/exercise/dataPoints/E2";
          },
          deleteDataPointsByName: (names) => {
            calls.push(["delete", names.slice()]);
          },
        }),
        () => syncDirtyRows(0),
      );
      eq(r.ok, 1, "row counted ok");
      eq(calls, [["delete", [exName]]], "deleted, nothing recreated");
      eq(cell("Created Health IDs"), JSON.stringify([]), "id dropped");
      ok(cell("Exercise Synced At") !== "", "exercise stamped");
    },
  );

  // ---- weight phase: the PATCH branch ------------------------------------

  // (prior id, bodyweight set) is the branch that keeps sampleTime, createTime
  // and the resource name stable across re-syncs. The PATCH body is rejected
  // without sampleTime, so it is read from a GET and echoed back verbatim.
  t(
    "syncDirtyRows PATCHes a re-synced bodyweight in place and keeps the resource name",
    () => {
      const wName = "users/me/dataTypes/weight/dataPoints/W1";
      const sampleTime = {
        physicalTime: "2026-01-15T17:00:00Z",
        utcOffset: "-18000s",
      };
      reset([
        [
          JAN15_NOON_EST,
          "186",
          "",
          "SYNC",
          "",
          JSON.stringify([wName]),
          "",
          "",
          "",
          "",
        ],
      ]);
      const calls = [];
      const r = withStubs(
        Object.assign({}, NO_FOREIGN, {
          createWeightAt: () => {
            calls.push(["create"]);
            return "users/me/dataTypes/weight/dataPoints/W2";
          },
          deleteDataPointsByName: (names) => {
            calls.push(["delete", names.slice()]);
          },
          getDataPoint: (name) => {
            calls.push(["get", name]);
            return { weight: { sampleTime } };
          },
          patchWeight: (name, st, lbs) => {
            calls.push(["patch", name, st, lbs]);
          },
        }),
        () => syncDirtyRows(0),
      );
      eq(r.ok, 1, "row synced");
      eq(
        calls,
        [
          ["get", wName],
          ["patch", wName, sampleTime, 186],
        ],
        "PATCH only: no delete, no create",
      );
      eq(
        cell("Created Health IDs"),
        JSON.stringify([wName]),
        "resource name unchanged",
      );
      ok(cell("Weight Synced At") !== "", "weight stamped");
    },
  );

  // Without sampleTime the PATCH body 500s, so a failed GET must leave the row
  // dirty rather than issuing a request that cannot succeed.
  t(
    "syncDirtyRows skips the PATCH and stays dirty when the prior-weight GET fails",
    () => {
      const wName = "users/me/dataTypes/weight/dataPoints/W1";
      reset([
        [
          "2026-01-15",
          "186",
          "",
          "SYNC",
          "",
          JSON.stringify([wName]),
          "",
          "",
          "",
          "",
        ],
      ]);
      const calls = [];
      const r = withStubs(
        Object.assign({}, NO_FOREIGN, {
          getDataPoint: () => {
            throw new Error("simulated 500");
          },
          patchWeight: () => {
            calls.push("patch");
          },
        }),
        () => syncDirtyRows(0),
      );
      eq(r.errors, 1, "row counted as failed");
      eq(calls, [], "no PATCH attempted");
      eq(cell("Weight Synced At"), "", "row left dirty for the next pass");
      ok(
        PROPS.getProperty("pendingDirty") !== null,
        "flag kept so the next poll retries",
      );
    },
  );

  // A 404 means the datapoint was removed in the Health app. PATCHing it would
  // fail on every future pass, so the stale id is dropped and the row POSTs a
  // fresh datapoint instead of wedging.
  t(
    "syncDirtyRows drops a 404 prior weight id and POSTs a fresh datapoint",
    () => {
      const gone = "users/me/dataTypes/weight/dataPoints/W-gone";
      reset([
        [
          "2026-01-15",
          "186",
          "",
          "SYNC",
          "",
          JSON.stringify([gone]),
          "",
          "",
          "",
          "",
        ],
      ]);
      const r = withStubs(
        Object.assign({}, NO_FOREIGN, {
          createWeightAt: () => "users/me/dataTypes/weight/dataPoints/W-new",
          getDataPoint: () => {
            const err = new Error("Health API GET ... -> 404: not found");
            err.statusCode = 404;
            throw err;
          },
          patchWeight: () => {
            throw new Error("must not PATCH a datapoint that is gone");
          },
        }),
        () => syncDirtyRows(0),
      );
      eq(r.ok, 1, "row synced");
      eq(
        cell("Created Health IDs"),
        JSON.stringify(["users/me/dataTypes/weight/dataPoints/W-new"]),
        "stale id replaced",
      );
      ok(cell("Weight Synced At") !== "", "weight stamped");
    },
  );

  // The phases are independent in reads as well as writes: a weight edit on a
  // row that also has a synced exercise must not GET the exercise datapoint,
  // which is a Health API call per poll for nothing.
  t("a weight-only edit does not read or touch the exercise datapoint", () => {
    const eName = "users/me/dataTypes/exercise/dataPoints/E1";
    reset([
      [
        "2026-01-15",
        "185",
        "135x5x3",
        "SYNC",
        "",
        JSON.stringify([eName]),
        "",
        "",
        "",
        "",
      ],
    ]);
    const calls = [];
    const r = withStubs(
      Object.assign({}, NO_FOREIGN, {
        createExerciseAt: () => {
          calls.push("createExercise");
          return "users/me/dataTypes/exercise/dataPoints/E2";
        },
        createWeightAt: () => "users/me/dataTypes/weight/dataPoints/W1",
        deleteDataPointsByName: (names) => calls.push(["delete", names]),
        getDataPoint: (name) => calls.push(["get", name]),
      }),
      () => syncDirtyRows(0),
    );
    eq(r.ok, 1, "row synced");
    eq(calls, [], "no exercise GET, delete or create");
    eq(cell("Exercise Synced At"), "SYNC", "exercise stamp untouched");
  });

  // ---- syncOneRow_: per-phase concurrent-edit guards ----------------------

  // An edit landing while the row is being pushed must not be stamped synced:
  // the datapoint was built from a stale snapshot. The id is still persisted
  // (the datapoint exists and must stay tracked), but the stamp is deferred and
  // the dirty flag survives so a later pass re-pushes the current content.
  t(
    "syncOneRow_ defers the Exercise Synced At stamp when an exercise edit lands mid-pass",
    () => {
      const editedAt = new Date(Date.UTC(2026, 0, 15, 22, 0, 0));
      reset([
        ["2026-01-15", "", "135x5x3", "", "SYNC", "", "", editedAt, "", ""],
      ]);
      const r = withStubs(
        Object.assign({}, NO_FOREIGN, {
          createExerciseAt: () => {
            SHEET.getRange(2, COL["Exercises Last Edited At"]).setValue(
              new Date(editedAt.getTime() + 60 * 1000),
            );
            return "users/me/dataTypes/exercise/dataPoints/E1";
          },
        }),
        () => syncDirtyRows(0),
      );
      eq(r.ok, 1, "the push itself succeeded");
      eq(
        cell("Exercise Synced At"),
        "",
        "stamp deferred, so the row stays dirty",
      );
      eq(
        cell("Created Health IDs"),
        JSON.stringify(["users/me/dataTypes/exercise/dataPoints/E1"]),
        "id still persisted",
      );
      ok(
        PROPS.getProperty("pendingDirty") !== null,
        "flag kept so the next poll re-pushes",
      );
    },
  );

  // The guards are phase-isolated and both read a timestamp column rather than
  // the content cell, which is what catches an "edit the value, edit it back"
  // change that a value comparison would miss.
  t(
    "syncOneRow_ defers the Weight Synced At stamp when a weight edit lands mid-pass",
    () => {
      const editedAt = new Date(Date.UTC(2026, 0, 15, 22, 0, 0));
      reset([["2026-01-15", "185", "", "SYNC", "", "", "", "", editedAt, ""]]);
      const r = withStubs(
        Object.assign({}, NO_FOREIGN, {
          createWeightAt: () => {
            SHEET.getRange(2, COL["Weight Edited At"]).setValue(
              new Date(editedAt.getTime() + 60 * 1000),
            );
            return "users/me/dataTypes/weight/dataPoints/W1";
          },
        }),
        () => syncDirtyRows(0),
      );
      eq(r.ok, 1, "the push itself succeeded");
      eq(
        cell("Weight Synced At"),
        "",
        "stamp deferred, so the row stays dirty",
      );
      eq(
        cell("Created Health IDs"),
        JSON.stringify(["users/me/dataTypes/weight/dataPoints/W1"]),
        "id still persisted",
      );
      ok(
        PROPS.getProperty("pendingDirty") !== null,
        "flag kept so the next poll re-pushes",
      );
    },
  );

  // Clearing a bodyweight whose datapoint was already deleted in the Health app
  // must not wedge the row: retrying a delete that 404s forever would keep the
  // row dirty and the pending flag set, re-issuing the same call every poll.
  t(
    "syncDirtyRows treats a 404 on the weight delete as already deleted",
    () => {
      const priorName = "users/me/dataTypes/weight/dataPoints/W-gone";
      reset([
        [
          "2026-01-15",
          "",
          "",
          "SYNC",
          "",
          JSON.stringify([priorName]),
          "",
          "",
          "",
          "",
        ],
      ]);
      const r = withStubs(
        Object.assign({}, NO_FOREIGN, {
          deleteDataPointsByName: () => {
            const err = new Error("Health API POST ... -> 404: not found");
            err.statusCode = 404;
            throw err;
          },
        }),
        () => syncDirtyRows(0),
      );
      eq(r.ok, 1, "row counted ok");
      eq(
        cell("Created Health IDs"),
        JSON.stringify([]),
        "stale weight id dropped",
      );
      ok(
        cell("Weight Synced At") !== "",
        "weight stamped instead of retrying forever",
      );
      ok(PROPS.getProperty("pendingDirty") === null, "queue drained");
    },
  );

  // Deletes go one name per call so a 404 is attributed to the name that is
  // actually gone. A batched :batchDelete fails as a unit, so treating that
  // failure as "all deleted" would drop still-live siblings from the sheet.
  t(
    "syncDirtyRows keeps a live sibling when only one prior weight id is gone",
    () => {
      const gone = "users/me/dataTypes/weight/dataPoints/W-gone";
      const live = "users/me/dataTypes/weight/dataPoints/W-live";
      reset([
        [
          "2026-01-15",
          "",
          "",
          "SYNC",
          "",
          JSON.stringify([gone, live]),
          "",
          "",
          "",
          "",
        ],
      ]);
      const deleted = [];
      const r = withStubs(
        Object.assign({}, NO_FOREIGN, {
          deleteDataPointsByName: (names) => {
            if (names[0] === gone) {
              const err = new Error("Health API POST ... -> 404: not found");
              err.statusCode = 404;
              throw err;
            }
            deleted.push(names[0]);
          },
        }),
        () => syncDirtyRows(0),
      );
      eq(r.ok, 1, "row counted ok");
      eq(
        deleted,
        [live],
        "the live sibling was actually deleted, not assumed gone",
      );
      eq(cell("Created Health IDs"), JSON.stringify([]), "both ids resolved");
    },
  );

  t("an unreadable weight keeps the datapoint", () => {
    ["1850", "185 lb"].forEach((text) => {
      reset([
        [
          "2026-01-15",
          text,
          "",
          "SYNC",
          "",
          JSON.stringify([WT_A]),
          "",
          "",
          "",
          "",
          "",
        ],
      ]);
      const out = record({}, () => syncDirtyRows(0));
      eq(out.calls, [], `${text}: not deleted`);
      eq(cell("Created Health IDs"), JSON.stringify([WT_A]));
      eq(cell("Weight Synced At") !== "", true, "nothing left to retry");
    });
  });
}
