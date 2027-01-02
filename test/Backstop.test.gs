function runBackstopTests() {
  reportTestSuite_("Backstop");
}

function backstopTests_({
  COL,
  HEADERS,
  LOCK,
  NO_FOREIGN,
  PROPS,
  SHEET,
  cell,
  eq,
  ok,
  reset,
  resetGrid,
  t,
  withStubs,
}) {
  // selectBackstopRows_: recent rows with sendable content, split by matched
  // state. bsNow and every bsDate are noon EST.
  const bsNow = Date.UTC(2026, 0, 15, 17, 0, 0);
  const bsDate = (ymd) => new Date(Date.UTC(2026, 0, ymd, 17, 0, 0));
  const sendable = [
    {
      entries: [{ assisted: false, reps: 5, sets: 2, weight: 200 }],
      name: "Bench",
    },
  ];
  const zeroOnly = [
    {
      entries: [{ assisted: false, reps: 5, sets: 0, weight: 200 }],
      name: "Bench",
    },
  ];
  t(
    "selectBackstopRows_ picks recent unmatched sendable rows, drops matched/old/empty",
    () => {
      const rows = [
        {
          date: bsDate(15),
          exercises: sendable,
          matchedHealthSessions: [],
          rowNum: 2,
        }, // today, unmatched -> pick
        // yesterday, unmatched -> pick
        {
          date: bsDate(14),
          exercises: sendable,
          matchedHealthSessions: [],
          rowNum: 3,
        },
        {
          date: bsDate(15),
          exercises: sendable,
          matchedHealthSessions: ["foreign/x"],
          rowNum: 4,
        }, // matched -> skip
        // 2 days back (outside lookback=2) -> skip
        {
          date: bsDate(13),
          exercises: sendable,
          matchedHealthSessions: [],
          rowNum: 5,
        },
        // no sendable content -> skip
        {
          date: bsDate(15),
          exercises: zeroOnly,
          matchedHealthSessions: [],
          rowNum: 6,
        },
      ];
      eq(
        selectBackstopRows_(rows, bsNow, 2).map((r) => r.rowNum),
        [2, 3],
      );
    },
  );

  t(
    "selectBackstopRows_ wantMatched=true picks recent matched sendable rows, drops unmatched/old/empty",
    () => {
      const rows = [
        // today, matched -> pick
        {
          date: bsDate(15),
          exercises: sendable,
          matchedHealthSessions: ["foreign/a"],
          rowNum: 2,
        },
        // yesterday, matched -> pick
        {
          date: bsDate(14),
          exercises: sendable,
          matchedHealthSessions: ["foreign/b"],
          rowNum: 3,
        },
        {
          date: bsDate(15),
          exercises: sendable,
          matchedHealthSessions: [],
          rowNum: 4,
        }, // unmatched -> skip
        // outside lookback -> skip
        {
          date: bsDate(13),
          exercises: sendable,
          matchedHealthSessions: ["foreign/c"],
          rowNum: 5,
        },
        // no sendable content -> skip
        {
          date: bsDate(15),
          exercises: zeroOnly,
          matchedHealthSessions: ["foreign/d"],
          rowNum: 6,
        },
      ];
      eq(
        selectBackstopRows_(rows, bsNow, 2, true).map((r) => r.rowNum),
        [2, 3],
      );
    },
  );

  // selectStaleDataPointRows_: the state-based reconciliation path for cleared
  // content. A recorded datapoint that contradicts the row's cells is the one
  // unambiguous signal available, so this is what makes a clear recoverable no
  // matter how the user made it (onEditMarkDirty only sees single-cell clears).
  // Fixtures mirror what readRows produces, INCLUDING hasExerciseText /
  // hasWeightText. Those two are raw-cell facts, so a fixture that omits them
  // makes the guard vacuously true and the test pass for the wrong reason.
  const sRow = (o) =>
    Object.assign(
      {
        bodyweight: 185,
        exerciseSyncedAt: "SYNC",
        exercises: sendable,
        hasExerciseText: true,
        hasWeightText: true,
        healthIds: [],
        rowNum: 2,
        weightSyncedAt: "SYNC",
      },
      o,
    );
  // A row the user actually emptied: nothing parsed AND nothing in the cells.
  const cleared = (o) =>
    sRow(
      Object.assign(
        {
          bodyweight: null,
          exercises: [],
          hasExerciseText: false,
          hasWeightText: false,
        },
        o,
      ),
    );
  const EX_ID = "users/me/dataTypes/exercise/dataPoints/E1";
  const WT_ID = "users/me/dataTypes/weight/dataPoints/W1";

  t(
    "selectStaleDataPointRows_ nothing stale when content matches the tracked ids",
    () =>
      eq(selectStaleDataPointRows_([sRow({ healthIds: [EX_ID, WT_ID] })]), {
        exerciseRowNums: [],
        weightRowNums: [],
      }),
  );
  t(
    "selectStaleDataPointRows_ flags an exercise datapoint on an emptied row",
    () =>
      eq(selectStaleDataPointRows_([cleared({ healthIds: [EX_ID] })]), {
        exerciseRowNums: [2],
        weightRowNums: [],
      }),
  );
  t(
    "selectStaleDataPointRows_ flags a weight datapoint on an emptied row",
    () =>
      eq(selectStaleDataPointRows_([cleared({ healthIds: [WT_ID] })]), {
        exerciseRowNums: [],
        weightRowNums: [2],
      }),
  );
  // Nothing recorded means nothing to reconcile: a blank row is not stale.
  t("selectStaleDataPointRows_ ignores a row with no tracked ids", () =>
    eq(selectStaleDataPointRows_([cleared({ healthIds: [] })]), {
      exerciseRowNums: [],
      weightRowNums: [],
    }),
  );
  // An already-dirty row is picked up by the next pass regardless, so
  // re-dirtying it would only cost an extra write.
  t("selectStaleDataPointRows_ skips rows that are already dirty", () =>
    eq(
      selectStaleDataPointRows_([
        cleared({
          exerciseSyncedAt: "",
          healthIds: [EX_ID, WT_ID],
          weightSyncedAt: "",
        }),
      ]),
      { exerciseRowNums: [], weightRowNums: [] },
    ),
  );

  // The rule that keeps this from destroying history. "The parser produced
  // nothing" is not "the user cleared it": a cell holding text the parser
  // rejects still holds the user's data, so it must never be deleted. Blanking
  // an exercise column's HEADER makes readRows stop building `exercises` for
  // every historical row at once; a bulk reformat or a bounds change does the
  // same to `bodyweight`. Both leave the raw text in place, which is what these
  // two guard on.
  t(
    "selectStaleDataPointRows_ spares a row whose exercise cells still hold text",
    () =>
      eq(
        selectStaleDataPointRows_([
          cleared({ hasExerciseText: true, healthIds: [EX_ID] }),
        ]),
        { exerciseRowNums: [], weightRowNums: [] },
      ),
  );
  t(
    "selectStaleDataPointRows_ spares a row whose Weight cell still holds text",
    () =>
      eq(
        selectStaleDataPointRows_([
          cleared({ hasWeightText: true, healthIds: [WT_ID] }),
        ]),
        { exerciseRowNums: [], weightRowNums: [] },
      ),
  );
  // A zero-set-only row parses to no sendable content but its cell is not
  // empty, so the backstop leaves it alone. The edit that wrote the entry
  // already marked the row dirty, and that sync deletes the datapoint.
  t("selectStaleDataPointRows_ spares a zero-set-only row (text present)", () =>
    eq(
      selectStaleDataPointRows_([
        sRow({ exercises: zeroOnly, healthIds: [EX_ID] }),
      ]),
      { exerciseRowNums: [], weightRowNums: [] },
    ),
  );

  // Disjoint from selectBackstopRows_ by construction: that requires sendable
  // content, this requires none, so the backstop can concat without dedup.
  t(
    "selectStaleDataPointRows_ and selectBackstopRows_ never select the same exercise row",
    () => {
      const rows = [
        Object.assign(sRow({ healthIds: [EX_ID], rowNum: 2 }), {
          date: bsDate(15),
          matchedHealthSessions: [],
        }),
        Object.assign(cleared({ healthIds: [EX_ID], rowNum: 3 }), {
          date: bsDate(15),
          matchedHealthSessions: [],
        }),
      ];
      eq(
        selectBackstopRows_(rows, bsNow, 2).map((r) => r.rowNum),
        [2],
        "foreign re-review takes the row with content",
      );
      eq(
        selectStaleDataPointRows_(rows).exerciseRowNums,
        [3],
        "stale takes the emptied row",
      );
    },
  );

  // selectOrphanDataPointNames_: delete untracked datapoints from our own web
  // client, leave tracked / foreign / other-client / unattributable ones alone.
  const oCand = (name, clientId) => ({
    googleWebClientId: clientId || null,
    name,
  });
  t(
    "selectOrphanDataPointNames_ deletes our untracked datapoint (client derived from a tracked one)",
    () => {
      const candidates = [
        oCand("ex/tracked", "ours"), // tracked -> establishes "ours"
        oCand("ex/orphan", "ours"), // untracked, same client -> orphan
      ];
      eq(selectOrphanDataPointNames_(candidates, { "ex/tracked": true }), [
        "ex/orphan",
      ]);
    },
  );
  t("selectOrphanDataPointNames_ keeps tracked datapoints", () => {
    const candidates = [oCand("ex/tracked", "ours")];
    eq(selectOrphanDataPointNames_(candidates, { "ex/tracked": true }), []);
  });
  t(
    "selectOrphanDataPointNames_ keeps foreign datapoints (null client id)",
    () => {
      const candidates = [
        oCand("ex/tracked", "ours"),
        oCand("foreign/device", null), // device/first-party -> never an orphan
      ];
      eq(selectOrphanDataPointNames_(candidates, { "ex/tracked": true }), []);
    },
  );
  t(
    "selectOrphanDataPointNames_ keeps untracked datapoints from a different web client",
    () => {
      const candidates = [
        oCand("ex/tracked", "ours"),
        oCand("other/app", "theirs"), // another web app, not ours -> keep
      ];
      eq(selectOrphanDataPointNames_(candidates, { "ex/tracked": true }), []);
    },
  );
  t(
    "selectOrphanDataPointNames_ deletes nothing when ownership cannot be attributed",
    () => {
      const candidates = [oCand("ex/orphan", "ours")]; // no tracked candidate to derive "ours"
      eq(selectOrphanDataPointNames_(candidates, {}), []);
    },
  );

  // The accepted tradeoff of running every pass to completion. A row whose id
  // write fails has already created its datapoint, so the id is lost and the
  // NEXT pass creates another: a leak no failure threshold can bound (stopping
  // early only trades it for stranding the rows behind it). Orphan
  // reconciliation closes the loop, but only within
  // ORPHAN_RECONCILE_LOOKBACK_DAYS, which is what this covers (the rows are
  // dated today/yesterday). Candidates are listed by the datapoint's own civil
  // date, i.e. the row's Date, so a leak on an older row is never reclaimed;
  // that residual is documented, not tested, since no code path closes it.
  t(
    "an untracked create is re-made next pass and later reclaimed by reconciliation",
    () => {
      const tracked = "users/me/dataTypes/weight/dataPoints/W-tracked";
      reset([
        [
          new Date(Date.now() - 24 * 60 * 60 * 1000),
          "185",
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
          new Date(),
          "",
          "",
          "SYNC",
          "SYNC",
          JSON.stringify([tracked]),
          "",
          "",
          "",
          "",
        ],
      ]);
      const created = [];
      const brokenWrite = Object.assign({}, NO_FOREIGN, {
        createWeightAt: () => {
          const name = `users/me/dataTypes/weight/dataPoints/W-leaked${created.length + 1}`;
          created.push(name);
          return name;
        },
        writeHealthIds: () => {
          throw new Error("simulated Spreadsheets service failure");
        },
      });
      withStubs(brokenWrite, () => {
        try {
          syncDirtyRows(0);
        } catch {
          /* reported */
        }
      });
      withStubs(brokenWrite, () => {
        try {
          syncDirtyRows(0);
        } catch {
          /* reported */
        }
      });
      eq(
        created.length,
        2,
        "each pass created a datapoint it could not record",
      );
      eq(cell("Created Health IDs"), "", "neither id reached the sheet");

      // The backstop reclaims both: they carry our client id and no row
      // references them. The tracked datapoint on the other row establishes
      // ownership and must survive.
      const deleted = [];
      let listed = false;
      withStubs(
        {
          deleteDataPointsByName: (names) => {
            deleted.push(...names);
          },
          listSessionsOnDate: () => [],
          listWeightOnDate: () => {
            if (listed) {
              return [];
            } // one civil day's worth, not once per lookback day
            listed = true;
            return [tracked, created[0], created[1]].map((name) => ({
              googleWebClientId: "ours",
              name,
            }));
          },
        },
        () => backstop(),
      );
      eq(
        deleted,
        created,
        "both leaked datapoints reclaimed, tracked one spared",
      );
    },
  );

  // ---- weight orphan reconciliation --------------------------------------

  t(
    "reconcileWeightOrphans_ deletes our untracked weight datapoint, spares tracked/foreign",
    () => {
      const tracked = "users/me/dataTypes/weight/dataPoints/W-tracked";
      const orphan = "users/me/dataTypes/weight/dataPoints/W-orphan";
      const device = "users/me/dataTypes/weight/dataPoints/W-device";
      const deleted = [];
      withStubs(
        {
          deleteDataPointsByName: (names) => {
            deleted.push(...names);
          },
          listWeightOnDate: () => [
            { googleWebClientId: "ours", name: tracked },
            { googleWebClientId: "ours", name: orphan },
            { googleWebClientId: null, name: device },
          ],
        },
        () => {
          reconcileWeightOrphans_(
            [tracked],
            Date.UTC(2026, 0, 15, 12, 0, 0),
            1,
          );
        },
      );
      eq(deleted, [orphan], "only our untracked weight datapoint is deleted");
    },
  );

  // A row whose Date cell is blank is dropped by readRows, but its datapoints
  // are still live and still referenced by the sheet. Reconciling against the
  // full-sheet id list (readRows' allHealthIds) rather than the surviving rows
  // is what keeps the backstop from deleting them.
  t("backstop spares datapoints of a row whose Date is blank", () => {
    const liveEx = "users/me/dataTypes/exercise/dataPoints/E-undated";
    const liveWt = "users/me/dataTypes/weight/dataPoints/W-undated";
    const trackedEx = "users/me/dataTypes/exercise/dataPoints/E-tracked";
    const trackedWt = "users/me/dataTypes/weight/dataPoints/W-tracked";
    reset([
      [
        "",
        "185",
        "135x5x3",
        "SYNC",
        "SYNC",
        JSON.stringify([liveEx, liveWt]),
        "",
        "",
        "",
        "",
      ],
      [
        new Date(),
        "",
        "225x5x3",
        "SYNC",
        "SYNC",
        JSON.stringify([trackedEx, trackedWt]),
        "",
        "",
        "",
        "",
      ],
    ]);
    const deleted = [];
    withStubs(
      {
        deleteDataPointsByName: (names) => {
          deleted.push(...names);
        },
        listSessionsOnDate: () => [
          {
            exerciseType: "STRENGTH_TRAINING",
            googleWebClientId: "ours",
            name: liveEx,
          },
          {
            exerciseType: "STRENGTH_TRAINING",
            googleWebClientId: "ours",
            name: trackedEx,
          },
        ],
        listWeightOnDate: () => [
          { googleWebClientId: "ours", name: liveWt },
          { googleWebClientId: "ours", name: trackedWt },
        ],
      },
      () => backstop(),
    );
    eq(
      deleted,
      [],
      "nothing deleted: the undated row still owns both datapoints",
    );
  });

  // ---- backstop: re-dirties BOTH matched and unmatched recent rows --------

  // backstop() uses the real Date.now() (not injectable) for its lookback
  // window, so rows must be dated "now". A Date object in the Date cell is read
  // back verbatim by toDate_, sidestepping the UTC-midnight civil-date boundary
  // that a 'yyyy-MM-dd' string would hit in a non-UTC script time zone.
  t(
    "backstop re-dirties BOTH matched and unmatched recent rows and sets the pending flag",
    () => {
      // Distinct ascending dates (yesterday, today) so the date validation pass
      // doesn't reject the sheet; both fall inside BACKSTOP_LOOKBACK_DAYS = 2.
      const today = new Date();
      const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000);
      reset([
        [yesterday, "", "135x5x3", "SYNC", "", "", "", "", "", ""], // row 2: unmatched
        [today, "", "225x5x3", "SYNC", "", "", "", "", "", "foreign/F1"], // row 3: matched
      ]);
      withStubs(
        { listSessionsOnDate: () => [], listWeightOnDate: () => [] },
        () => backstop(),
      );
      eq(
        SHEET.getRange(2, COL["Exercise Synced At"]).getValue(),
        "",
        "unmatched row re-dirtied",
      );
      eq(
        SHEET.getRange(3, COL["Exercise Synced At"]).getValue(),
        "",
        "matched row re-dirtied",
      );
      ok(
        PROPS.getProperty("pendingDirty") !== null,
        "pending flag set for the next poll",
      );
    },
  );

  // ---- backstop: reconciling cleared content ------------------------------

  // The end-to-end claim: a multi-cell clear that onEditMarkDirty deliberately
  // ignores is still reconciled, because the backstop compares tracked ids
  // against content. Two passes, exactly as it runs in production: the backstop
  // re-dirties, the following poll deletes.
  t(
    "a multi-cell clear that onEdit ignores is reconciled by the backstop",
    () => {
      const exName = "users/me/dataTypes/exercise/dataPoints/E1";
      const wtName = "users/me/dataTypes/weight/dataPoints/W1";
      reset([
        [
          new Date(),
          "185",
          "135x5x3",
          "SYNC",
          "SYNC",
          JSON.stringify([exName, wtName]),
          "",
          "",
          "",
          "",
        ],
      ]);
      // The user selects Weight..Bench and hits Delete. onEdit does not mark it.
      SHEET.getRange(2, COL.Weight).setValue("");
      SHEET.getRange(2, COL.Bench).setValue("");
      ok(
        onEditMarkDirty({ range: SHEET.getRange(2, COL.Weight, 1, 2) }) ===
          false,
        "onEdit ignores the multi-cell clear",
      );
      eq(cell("Exercise Synced At"), "SYNC", "still stamped after the edit");

      withStubs(
        { listSessionsOnDate: () => [], listWeightOnDate: () => [] },
        () => backstop(),
      );
      eq(
        cell("Exercise Synced At"),
        "",
        "backstop re-dirtied the exercise phase",
      );
      eq(cell("Weight Synced At"), "", "backstop re-dirtied the weight phase");
      ok(
        PROPS.getProperty("pendingDirty") !== null,
        "pending flag set for the poll",
      );

      const deleted = [];
      const r = withStubs(
        Object.assign({}, NO_FOREIGN, {
          createExerciseAt: () => {
            throw new Error("must not recreate a cleared row");
          },
          createWeightAt: () => {
            throw new Error("must not recreate a cleared bodyweight");
          },
          deleteDataPointsByName: (names) => {
            deleted.push(...names);
          },
        }),
        () => syncDirtyRows(0),
      );
      eq(r.ok, 1, "row synced");
      eq(
        deleted.sort(),
        [exName, wtName].sort(),
        "both stale datapoints deleted",
      );
      eq(cell("Created Health IDs"), JSON.stringify([]), "ids dropped");
    },
  );

  // A paste that blanks the bodyweight while WRITING another cell. onEdit
  // classifies by the cells that have content, so the weight phase is not
  // marked and its stamp survives. The backstop reconciles it: a tracked weight
  // id beside an empty Weight cell says the datapoint should not exist.
  t(
    "a paste that blanks the bodyweight while writing another cell is reconciled",
    () => {
      const wtName = "users/me/dataTypes/weight/dataPoints/W1";
      reset([
        [
          new Date(),
          "185",
          "",
          "SYNC",
          "SYNC",
          JSON.stringify([wtName]),
          "",
          "",
          "",
          "",
        ],
      ]);
      SHEET.getRange(2, COL.Weight).setValue(""); // blanked by the paste
      SHEET.getRange(2, COL.Bench).setValue("135x5x3"); // written by the paste
      onEditMarkDirty({ range: SHEET.getRange(2, COL.Weight, 1, 2) });
      eq(
        cell("Weight Synced At"),
        "SYNC",
        "onEdit leaves the weight phase stamped",
      );

      withStubs(
        { listSessionsOnDate: () => [], listWeightOnDate: () => [] },
        () => backstop(),
      );
      eq(
        cell("Weight Synced At"),
        "",
        "backstop caught the blanked bodyweight",
      );
      const deleted = [];
      withStubs(
        Object.assign({}, NO_FOREIGN, {
          createExerciseAt: () => "users/me/dataTypes/exercise/dataPoints/E1",
          createWeightAt: () => {
            throw new Error("must not recreate a blanked bodyweight");
          },
          deleteDataPointsByName: (names) => {
            deleted.push(...names);
          },
        }),
        () => syncDirtyRows(0),
      );
      eq(deleted, [wtName], "the weight datapoint was deleted");
    },
  );

  // Accepted boundary: clearing a row INCLUDING its Date parks it (readRows
  // drops the row), so its content is not authoritative and it is never
  // reconciled as cleared. Recovery is orphan reconciliation, within its
  // lookback.
  // The managed columns keep the stamps and the tracked id, which is what makes
  // the assertion falsifiable: were the row still read, it would look emptied
  // (id tracked, no exercise text) and be re-dirtied for deletion.
  t("a row cleared including its Date is never reconciled as cleared", () => {
    const exName = "users/me/dataTypes/exercise/dataPoints/E1";
    reset([
      [
        new Date(),
        "185",
        "135x5x3",
        "SYNC",
        "SYNC",
        JSON.stringify([exName]),
        "",
        "",
        "",
        "",
      ],
    ]);
    for (const header of ["Date", "Weight", "Bench"]) {
      SHEET.getRange(2, COL[header]).setValue("");
    }
    withStubs(
      { listSessionsOnDate: () => [], listWeightOnDate: () => [] },
      () => backstop(),
    );
    eq(cell("Exercise Synced At"), "SYNC", "parked row not re-dirtied");
    eq(cell("Weight Synced At"), "SYNC", "neither phase re-dirtied");
    eq(
      cell("Created Health IDs"),
      JSON.stringify([exName]),
      "its datapoint is still tracked",
    );
    ok(PROPS.getProperty("pendingDirty") === null, "nothing queued to delete");
  });

  // Blanking ONE exercise column header stops readRows building `exercises` for
  // EVERY historical row, and onEditMarkDirty ignores row-1 edits. Without the
  // raw-text guard the next backstop would re-dirty those rows and the
  // following poll would delete their datapoints.
  t(
    "blanking an exercise column header does not make every row look cleared",
    () => {
      const grid = [];
      for (let i = 5; i >= 1; i--) {
        grid.push([
          new Date(Date.now() - i * 24 * 60 * 60 * 1000),
          "185",
          "135x5x3",
          "SYNC",
          "SYNC",
          JSON.stringify([`users/me/dataTypes/exercise/dataPoints/E${i}`]),
          "",
          "",
          "",
          "",
        ]);
      }
      reset(grid);
      SHEET.getRange(1, COL.Bench).setValue(""); // header blanked
      withStubs(
        { listSessionsOnDate: () => [], listWeightOnDate: () => [] },
        () => backstop(),
      );
      for (let r = 2; r <= 6; r++) {
        eq(
          SHEET.getRange(r, COL["Exercise Synced At"]).getValue(),
          "SYNC",
          `row ${r} still stamped; its cells still hold text`,
        );
      }
      ok(
        PROPS.getProperty("pendingDirty") === null,
        "nothing queued for deletion",
      );
    },
  );

  // Same shape via the weight parser: a reformat it rejects returns null, which
  // is not the same claim as an empty cell.
  t(
    "a bodyweight the parser rejects does not look like a cleared bodyweight",
    () => {
      reset([
        [
          new Date(),
          "185 lb",
          "",
          "SYNC",
          "SYNC",
          JSON.stringify(["users/me/dataTypes/weight/dataPoints/W1"]),
          "",
          "",
          "",
          "",
        ],
      ]);
      eq(
        parseBodyweight("185 lb"),
        null,
        "precondition: the parser rejects it",
      );
      withStubs(
        { listSessionsOnDate: () => [], listWeightOnDate: () => [] },
        () => backstop(),
      );
      eq(
        cell("Weight Synced At"),
        "SYNC",
        "datapoint left alone; the cell still holds text",
      );
    },
  );

  // The bound on the destructive branch: past it, reconcile NOTHING rather than
  // part of it, so the sheet is left exactly as found.
  t(
    "backstop reconciles nothing when more rows look cleared than a person would clear",
    () => {
      const grid = [];
      for (let i = STALE_RECONCILE_MAX_ROWS + 1; i >= 1; i--) {
        grid.push([
          new Date(Date.now() - i * 24 * 60 * 60 * 1000),
          "",
          "",
          "SYNC",
          "SYNC",
          JSON.stringify([`users/me/dataTypes/exercise/dataPoints/E${i}`]),
          "",
          "",
          "",
          "",
        ]);
      }
      reset(grid);
      let thrown = null;
      withStubs(
        { listSessionsOnDate: () => [], listWeightOnDate: () => [] },
        () => {
          try {
            backstop();
          } catch (err) {
            thrown = String(err);
          }
        },
      );
      ok(
        thrown && thrown.indexOf("rows look cleared") !== -1,
        `throws, so the owner is emailed: ${thrown}`,
      );
      for (let r = 2; r <= grid.length + 1; r++) {
        eq(
          SHEET.getRange(r, COL["Exercise Synced At"]).getValue(),
          "SYNC",
          `row ${r} untouched`,
        );
      }
      ok(PROPS.getProperty("pendingDirty") === null, "nothing queued");
    },
  );

  // The limit is in rows, so a row cleared in both phases counts once.
  t("backstop still reconciles a stale set at the limit", () => {
    const grid = [];
    for (let i = STALE_RECONCILE_MAX_ROWS; i >= 1; i--) {
      grid.push([
        new Date(Date.now() - i * 24 * 60 * 60 * 1000),
        "",
        "",
        "SYNC",
        "SYNC",
        JSON.stringify([
          `users/me/dataTypes/exercise/dataPoints/E${i}`,
          `users/me/dataTypes/weight/dataPoints/W${i}`,
        ]),
        "",
        "",
        "",
        "",
      ]);
    }
    reset(grid);
    withStubs(
      { listSessionsOnDate: () => [], listWeightOnDate: () => [] },
      () => backstop(),
    );
    eq(
      SHEET.getRange(2, COL["Exercise Synced At"]).getValue(),
      "",
      "reconciled at the limit",
    );
    eq(
      SHEET.getRange(2, COL["Weight Synced At"]).getValue(),
      "",
      "in both phases",
    );
  });

  // Deliberately unbounded by BACKSTOP_LOOKBACK_DAYS: a clear on an old row is
  // exactly the case nothing else recovers, and the scan makes no API calls.
  t(
    "backstop reconciles a cleared row older than the foreign-match lookback",
    () => {
      const exName = "users/me/dataTypes/exercise/dataPoints/E-old";
      const old = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
      reset([
        [old, "", "", "SYNC", "SYNC", JSON.stringify([exName]), "", "", "", ""],
      ]);
      withStubs(
        { listSessionsOnDate: () => [], listWeightOnDate: () => [] },
        () => backstop(),
      );
      eq(
        cell("Exercise Synced At"),
        "",
        "stale row re-dirtied regardless of age",
      );
    },
  );

  // Self-limiting: once the sync drops the id the row stops matching, so a
  // steady-state sheet must not be re-dirtied on every backstop run.
  t("backstop leaves a consistent row alone", () => {
    const exName = "users/me/dataTypes/exercise/dataPoints/E1";
    const old = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    reset([
      [
        old,
        "185",
        "135x5x3",
        "SYNC",
        "SYNC",
        JSON.stringify([exName]),
        "",
        "",
        "",
        "",
      ],
    ]);
    withStubs(
      { listSessionsOnDate: () => [], listWeightOnDate: () => [] },
      () => backstop(),
    );
    eq(cell("Exercise Synced At"), "SYNC", "untouched");
    ok(PROPS.getProperty("pendingDirty") === null, "no pending flag");
  });

  // hasExerciseText is an OR across the exercise columns: one column still
  // holding text means the row was not emptied. Telling "some" from "every"
  // takes two exercise columns, and text the parser rejects, since the raw-text
  // check only decides when nothing parsed is sendable.
  t(
    "unparseable text in one of two exercise columns is not a cleared row",
    () => {
      const eName = "users/me/dataTypes/exercise/dataPoints/E1";
      resetGrid([
        [
          "Date",
          "Weight",
          "Bench",
          "Squat",
          "Exercise Synced At",
          "Weight Synced At",
          "Created Health IDs",
          "Exercise First Edited At",
          "Exercises Last Edited At",
          "Weight Edited At",
          "Matched Health Session",
        ],
        [
          // Outside BACKSTOP_LOOKBACK_DAYS, so the foreign re-review leaves the
          // row alone and only the cleared-content reconciliation can act on it.
          new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
          "",
          "bench press day", // holds text, parses to nothing sendable
          "", // Squat never filled in
          "SYNC",
          "SYNC",
          JSON.stringify([eName]),
          "",
          "",
          "",
          "",
        ],
      ]);
      const deleted = [];
      withStubs(
        {
          deleteDataPointsByName: (names) => deleted.push(names.slice()),
          listSessionsOnDate: () => [],
          listWeightOnDate: () => [],
        },
        () => backstop(),
      );
      eq(
        deleted,
        [],
        "the backstop only re-dirties; it never deletes directly",
      );
      eq(
        SHEET.getRange(2, 5).getValue(),
        "SYNC",
        "not re-dirtied: the Bench cell still holds text, so nothing was cleared",
      );
    },
  );

  // An exercise column added after setup sits to the right of the managed
  // columns, so it is the last column of the sheet. The raw-text scan has to
  // reach it, or a row whose only text is there reads as emptied.
  t(
    "text in an exercise column right of the managed columns is not a cleared row",
    () => {
      const eName = "users/me/dataTypes/exercise/dataPoints/E1";
      resetGrid([
        HEADERS.concat(["Squat"]),
        [
          new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
          "",
          "",
          "SYNC",
          "SYNC",
          JSON.stringify([eName]),
          "",
          "",
          "",
          "",
          "",
          "squat day", // holds text, parses to nothing sendable
        ],
      ]);
      withStubs(
        { listSessionsOnDate: () => [], listWeightOnDate: () => [] },
        () => backstop(),
      );
      eq(cell("Exercise Synced At"), "SYNC", "not re-dirtied");
    },
  );

  // Typing a space is another way to clear a cell. Without the trim in hasText_
  // the row would keep a datapoint for a workout the cell no longer describes.
  t("a cell holding only whitespace counts as cleared", () => {
    const eName = "users/me/dataTypes/exercise/dataPoints/E1";
    reset([
      [
        new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
        "",
        " ", // "cleared" by typing a space
        "SYNC",
        "SYNC",
        JSON.stringify([eName]),
        "",
        "",
        "",
        "",
      ],
    ]);
    withStubs(
      { listSessionsOnDate: () => [], listWeightOnDate: () => [] },
      () => backstop(),
    );
    eq(
      cell("Exercise Synced At"),
      "",
      "re-dirtied, so the next sync deletes the datapoint",
    );
  });

  t("backstop skips entirely when the lock is held", () => {
    reset([[new Date(), "", "135x5x3", "SYNC", "", "", "", "", "", ""]]);
    LOCK.held = true;
    withStubs(
      { listSessionsOnDate: () => [], listWeightOnDate: () => [] },
      () => backstop(),
    );
    eq(
      SHEET.getRange(2, COL["Exercise Synced At"]).getValue(),
      "SYNC",
      "row untouched when lock held",
    );
    ok(
      PROPS.getProperty("pendingDirty") === null,
      "no pending flag when skipped",
    );
  });
}
