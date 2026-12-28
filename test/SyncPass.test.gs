function runSyncPassTests() {
  reportTestSuite_("SyncPass");
}

function syncPassTests_({
  COL,
  EX_A,
  LOCK,
  NO_FOREIGN,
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
  withStubs,
}) {
  // A missing managed column is an unrecoverable misconfiguration: the pass
  // cannot stamp or track anything, so it throws for the owner email and keeps
  // the dirty flag so the backlog syncs once setup has run.
  t(
    "syncDirtyRows throws and keeps the flag when a managed column is missing",
    () => {
      reset([["2026-01-15", "185", "135x5", "", "", "", "", "", "", ""]]);
      SHEET.getRange(1, COL["Created Health IDs"]).setValue("");
      PROPS.setProperty("pendingDirty", "GEN1");
      let thrown = null;
      let created = 0;
      try {
        withStubs(
          Object.assign({}, NO_FOREIGN, {
            createExerciseAt: () => {
              created++;
              return "users/me/dataTypes/exercise/dataPoints/E1";
            },
            createWeightAt: () => {
              created++;
              return "users/me/dataTypes/weight/dataPoints/W1";
            },
          }),
          () => syncDirtyRows(0),
        );
      } catch (err) {
        thrown = err;
      }
      ok(thrown !== null, "throws");
      ok(
        String(thrown).indexOf("Managed columns missing") !== -1,
        `names the misconfiguration: ${thrown}`,
      );
      eq(created, 0, "no datapoint created that could not be tracked");
      eq(PROPS.getProperty("pendingDirty"), "GEN1", "dirty flag kept");
    },
  );

  // ---- syncDirtyRows: lifecycle ------------------------------------------

  t("syncDirtyRows returns null when the lock is held", () => {
    reset([["2026-01-15", "185", "", "SYNC", "", "", "", "", "", ""]]);
    LOCK.held = true;
    const r = withStubs(NO_FOREIGN, () => syncDirtyRows(0));
    eq(r, null, "skips when lock held");
  });

  t("syncDirtyRows with no dirty rows returns zero counts", () => {
    reset([["2026-01-15", "185", "", "SYNC", "SYNC", "[]", "", "", "", ""]]);
    const r = withStubs(NO_FOREIGN, () => syncDirtyRows(0));
    eq(r, { errors: 0, ok: 0 }, "nothing to do");
  });

  t(
    "syncDirtyRows weight first-sync POSTs, stamps, persists ID, drains the flag",
    () => {
      reset([["2026-01-15", "185", "", "SYNC", "", "", "", "", "", ""]]);
      PROPS.setProperty("pendingDirty", "GEN1");
      const calls = [];
      const r = withStubs(
        Object.assign({}, NO_FOREIGN, {
          createWeightAt: (utc, off, lbs) => {
            calls.push(["createWeightAt", lbs]);
            return "users/me/dataTypes/weight/dataPoints/W1";
          },
        }),
        () => syncDirtyRows(0),
      );
      eq(r.ok, 1, "one row synced");
      eq(calls, [["createWeightAt", 185]], "POSTed bodyweight 185");
      eq(
        cell("Created Health IDs"),
        JSON.stringify(["users/me/dataTypes/weight/dataPoints/W1"]),
        "ID persisted",
      );
      ok(cell("Weight Synced At") !== "", "weight synced stamped");
      ok(
        PROPS.getProperty("pendingDirty") === null,
        "flag cleared after a clean drain",
      );
    },
  );

  t("syncDirtyRows keeps the dirty flag set when a row errors", () => {
    reset([["2026-01-15", "185", "", "SYNC", "", "", "", "", "", ""]]);
    const r = withStubs(
      Object.assign({}, NO_FOREIGN, {
        createWeightAt: () => {
          throw new Error("boom");
        },
      }),
      () => syncDirtyRows(0),
    );
    eq(r.ok, 0, "no rows synced");
    eq(r.errors, 1, "one error");
    ok(
      PROPS.getProperty("pendingDirty") !== null,
      "flag retained so the next poll retries",
    );
    eq(cell("Weight Synced At"), "", "weight stamp not written on failure");
  });

  t(
    "syncDirtyRows preserves a concurrent-edit generation rather than clearing it",
    () => {
      reset([["2026-01-15", "185", "", "SYNC", "", "", "", "", "", ""]]);
      PROPS.setProperty("pendingDirty", "GEN1");
      // A stub that advances the generation mid-pass simulates an edit landing
      // after readRows snapshotted. End-of-pass must NOT clear the flag.
      const r = withStubs(
        Object.assign({}, NO_FOREIGN, {
          createWeightAt: () => {
            PROPS.setProperty("pendingDirty", "GEN2");
            return "users/me/dataTypes/weight/dataPoints/W1";
          },
        }),
        () => syncDirtyRows(0),
      );
      eq(r.ok, 1, "row synced");
      eq(
        PROPS.getProperty("pendingDirty"),
        "GEN2",
        "concurrent-edit generation kept",
      );
    },
  );

  // An unexpected throw out of syncOneRow_ (sheet I/O, not a Health API call)
  // must not abort the pass: rows are processed newest-first, so aborting would
  // strand every older row behind the failure on every subsequent pass. The row
  // is isolated, the rest of the pass completes, and a summary throw still
  // routes the failure through the unrecoverable path (owner email, flag kept).
  t(
    "syncDirtyRows isolates an unexpected per-row failure and still reports it",
    () => {
      const older = new Date(Date.now() - 24 * 60 * 60 * 1000);
      reset([
        [older, "185", "", "SYNC", "", "", "", "", "", ""], // row 2, older
        [new Date(), "186", "", "SYNC", "", "", "", "", "", ""], // row 3, newest -> processed first
      ]);
      PROPS.setProperty("pendingDirty", "GEN1");
      const synced = [];
      let thrown = null;
      withStubs(
        Object.assign({}, NO_FOREIGN, {
          createWeightAt: (utc, off, lbs) =>
            `users/me/dataTypes/weight/dataPoints/W-${lbs}`,
          writeHealthIds: (rowNum, _col, _names) => {
            if (rowNum === 3) {
              throw new Error("simulated Spreadsheets service failure");
            }
            if (synced.indexOf(rowNum) === -1) {
              synced.push(rowNum);
            } // called twice per row
          },
        }),
        () => {
          try {
            syncDirtyRows(0);
          } catch (err) {
            thrown = err;
          }
        },
      );
      ok(thrown !== null, "throws so Apps Script emails the owner");
      ok(
        String(thrown).indexOf("row 3") !== -1,
        `message names the failing row: ${thrown}`,
      );
      eq(synced, [2], "the older row still synced instead of being stranded");
      ok(
        SHEET.getRange(2, COL["Weight Synced At"]).getValue() !== "",
        "older row stamped",
      );
      eq(
        SHEET.getRange(3, COL["Weight Synced At"]).getValue(),
        "",
        "failing row left dirty",
      );
      ok(
        PROPS.getProperty("pendingDirty") !== null,
        "dirty flag kept so the next poll retries",
      );
    },
  );

  // The unrecoverable path skips end-of-pass flag resolution, so it only
  // preserves a flag that is already there. runSyncNow is the one entry point
  // that can start a pass with no flag set; without an explicit
  // markPendingDirty_() before the summary throw, the failed row is left dirty
  // with nothing scheduled to retry it.
  t(
    "syncDirtyRows SETS the dirty flag when an unexpected failure hits a pass that had none",
    () => {
      reset([["2026-01-15", "185", "", "SYNC", "", "", "", "", "", ""]]);
      ok(
        PROPS.getProperty("pendingDirty") === null,
        "precondition: no flag at pass start",
      );
      let thrown = null;
      withStubs(
        Object.assign({}, NO_FOREIGN, {
          createWeightAt: () => "users/me/dataTypes/weight/dataPoints/W1",
          writeHealthIds: () => {
            throw new Error("simulated Spreadsheets service failure");
          },
        }),
        () => {
          try {
            syncDirtyRows(0);
          } catch (err) {
            thrown = err;
          }
        },
      );
      ok(thrown !== null, "failure reported");
      ok(
        PROPS.getProperty("pendingDirty") !== null,
        "flag created, so a later poll retries the row",
      );
    },
  );

  // No failure count stops the pass. A row that throws deterministically would
  // do so on every pass, so any early stop strands the rows behind it. Rows
  // are processed newest-first, and the same rows lead every time. Orphan
  // reconciliation, not a stopping rule, is what handles the datapoints created
  // by rows whose id write failed.
  const outageGrid = (count) => {
    const day = 24 * 60 * 60 * 1000;
    const now = Date.now();
    const grid = [];
    for (let i = count; i >= 1; i--) {
      // ascending dates down the sheet
      grid.push([
        new Date(now - i * day),
        `1${80 + i}`,
        "",
        "SYNC",
        "",
        "",
        "",
        "",
        "",
        "",
      ]);
    }
    return grid;
  };

  // Every ready row is attempted even when all of them fail, and the toast
  // truncates, so a broad failure must lead with the counts rather than a wall
  // of row errors that pushes the summary off the end.
  t(
    "syncDirtyRows attempts every ready row and leads the summary with the counts",
    () => {
      reset(outageGrid(8));
      let created = 0;
      let thrown = null;
      withStubs(
        Object.assign({}, NO_FOREIGN, {
          createWeightAt: () => {
            created++;
            return `users/me/dataTypes/weight/dataPoints/W${created}`;
          },
          writeHealthIds: () => {
            throw new Error("simulated Spreadsheets outage");
          },
        }),
        () => {
          try {
            syncDirtyRows(0);
          } catch (err) {
            thrown = err;
          }
        },
      );
      eq(created, 8, "no row was skipped because earlier ones failed");
      const msg = String(thrown.message);
      ok(
        msg.indexOf("0 synced, 8 error(s)") === 0,
        `counts come first: ${msg}`,
      );
      ok(
        msg.indexOf("+3 more (see Executions)") !== -1,
        `row list trimmed with the remainder named: ${msg}`,
      );
      ok(
        PROPS.getProperty("pendingDirty") !== null,
        "flag kept so the next pass retries",
      );
    },
  );

  // The summary throw replaces the normal return, so anything not interpolated
  // into its message is lost. deferredCount is the easiest to forget: it only
  // appears when the row cap and an unexpected failure coincide.
  t(
    "syncDirtyRows summary reports the deferred backlog alongside the failure",
    () => {
      const day = 24 * 60 * 60 * 1000;
      const now = Date.now();
      const grid = [];
      for (let i = MAX_ROWS_PER_SYNC + 1; i >= 1; i--) {
        grid.push([
          new Date(now - i * day),
          "185",
          "",
          "SYNC",
          "",
          "",
          "",
          "",
          "",
          "",
        ]);
      }
      reset(grid);
      const newestRow = grid.length + 1; // ascending dates, so the last row is newest
      let thrown = null;
      withStubs(
        Object.assign({}, NO_FOREIGN, {
          createWeightAt: () => "users/me/dataTypes/weight/dataPoints/W",
          writeHealthIds: (rowNum) => {
            if (rowNum === newestRow) {
              throw new Error("simulated Spreadsheets service failure");
            }
          },
        }),
        () => {
          try {
            syncDirtyRows(0);
          } catch (err) {
            thrown = err;
          }
        },
      );
      ok(
        String(thrown).indexOf("1 deferred by the row cap") !== -1,
        `deferred backlog surfaced, not swallowed by the throw: ${thrown}`,
      );
    },
  );

  // The cap is what keeps a pass inside Apps Script's 6-minute execution limit.
  // A reported deferred count doesn't prove it was applied (deferredCount is
  // computed before the truncation), so assert the work actually stopped.
  t(
    "syncDirtyRows processes at most MAX_ROWS_PER_SYNC rows and defers the rest",
    () => {
      const extra = 2;
      const day = 24 * 60 * 60 * 1000;
      const now = Date.now();
      const grid = [];
      for (let i = MAX_ROWS_PER_SYNC + extra; i >= 1; i--) {
        grid.push([
          new Date(now - i * day),
          "185",
          "",
          "SYNC",
          "",
          "",
          "",
          "",
          "",
          "",
        ]);
      }
      reset(grid);
      let created = 0;
      const r = withStubs(
        Object.assign({}, NO_FOREIGN, {
          createWeightAt: () => {
            created++;
            return `users/me/dataTypes/weight/dataPoints/W${created}`;
          },
        }),
        () => syncDirtyRows(0),
      );
      eq(created, MAX_ROWS_PER_SYNC, "the cap bounded the pass");
      eq(r.ok, MAX_ROWS_PER_SYNC, "every processed row synced");
      eq(r.deferred, extra, "the rest deferred to the next pass");
      ok(
        PROPS.getProperty("pendingDirty") !== null,
        "flag kept for the deferred backlog",
      );
    },
  );

  t("an expired authorization fails the pass and keeps it pending", () => {
    reset([["2026-01-15", "185", "", "SYNC", "", "", "", "", "", "", ""]]);
    PROPS.setProperty("pendingDirty", "GEN1");
    const out = record(
      {
        getHealthAccessToken_: () => {
          throw new Error("Health API not authorized.");
        },
      },
      () => flushPending(),
    );
    ok(
      out.thrown && out.thrown.indexOf("not authorized") !== -1,
      `flushPending throws, so the owner is emailed: ${out.thrown}`,
    );
    eq(out.calls, []);
    eq(PROPS.getProperty("pendingDirty"), "GEN1");
  });

  [400, 401, 403].forEach((code) => {
    t(`a ${code} is reported after every other row has synced`, () => {
      reset([
        ["2026-01-14", "184", "", "SYNC", "", "", "", "", "", "", ""],
        [
          "2026-01-15",
          "185",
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
      const out = record(
        {
          getDataPoint: () => ({ weight: { sampleTime: { utcOffset: "0s" } } }),
          patchWeight: () => {
            throw httpError(code);
          },
        },
        () => syncDirtyRows(0),
      );
      ok(
        out.thrown &&
          out.thrown.indexOf("1 synced, 1 error(s)") !== -1 &&
          out.thrown.indexOf(`row 3: Error: Health API GET x -> ${code}`) !==
            -1,
        `summary names the row: ${out.thrown}`,
      );
      ok(cell("Weight Synced At") !== "", "the older row still synced");
      eq(
        SHEET.getRange(3, COL["Weight Synced At"]).getValue(),
        "",
        "the failed row stays dirty",
      );
      ok(PROPS.getProperty("pendingDirty") !== null, "work stays pending");
    });
  });

  t("a permanent weight error does not stop the row's exercise phase", () => {
    reset([["2026-01-15", "185", "135x5", "", "", "", "", "", "", "", ""]]);
    const out = record(
      {
        createWeightAt: () => {
          throw httpError(403);
        },
      },
      () => syncDirtyRows(0),
    );
    ok(out.thrown !== null, "reported");
    eq(out.calls.length, 1, "exercise created");
    ok(cell("Exercise Synced At") !== "", "exercise stamped");
    eq(cell("Weight Synced At"), "");
  });

  // Every remaining call that can fail permanently reports it.
  [
    ["exercise create", "", "135x5", "", "createExerciseAt"],
    ["exercise delete", "", "", EX_A, "deleteDataPointsByName"],
    ["weight delete", "", "", WT_A, "deleteDataPointsByName"],
    ["exercise read", "", "135x5", EX_A, "getDataPoint"],
    ["weight read", "185", "", WT_A, "getDataPoint"],
  ].forEach(([label, weight, bench, id, fnName]) => {
    t(`a permanent failure of the ${label} is reported`, () => {
      reset([
        [
          "2026-01-15",
          weight,
          bench,
          "",
          "",
          JSON.stringify(id ? [id] : []),
          "",
          "",
          "",
          "",
          "",
        ],
      ]);
      const out = record(
        {
          [fnName]: () => {
            throw httpError(403);
          },
        },
        () => syncDirtyRows(0),
      );
      ok(
        out.thrown && out.thrown.indexOf("403") !== -1,
        `threw: ${out.thrown}`,
      );
    });
  });
}
