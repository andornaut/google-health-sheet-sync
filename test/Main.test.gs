function runMainTests() {
  reportTestSuite_("Main");
}

function mainTests_({
  ACTIVE,
  COL,
  H,
  NO_FOREIGN,
  PROPS,
  SHEET,
  TOASTS,
  cell,
  eq,
  ok,
  reset,
  resetGrid,
  t,
  withStubs,
}) {
  t("formatSyncResult_ null -> lock-held message", () =>
    eq(
      formatSyncResult_(null, "Synced"),
      "Sync skipped (another run holds the lock). Try again shortly.",
    ),
  );
  t("formatSyncResult_ ok + deferred", () =>
    eq(
      formatSyncResult_({ deferred: 25, errors: 0, ok: 75 }, "Synced"),
      "Synced 75 row(s), 25 deferred.",
    ),
  );
  t("formatSyncResult_ ok + errors + deferred", () =>
    eq(
      formatSyncResult_({ deferred: 25, errors: 5, ok: 70 }, "Synced"),
      "Synced 70 row(s), 5 error(s), 25 deferred.\n\nSee Executions for details.",
    ),
  );

  // ---- resyncSelectedRows: selection guards --------------------------------

  // The selection is spreadsheet-global, so row numbers from another tab would
  // re-dirty unrelated rows on the synced tab.
  t("resyncSelectedRows refuses a selection on another tab", () => {
    reset([["2026-01-15", "", "135x5", "SYNC", "SYNC", "", "", "", "", ""]]);
    SHEET._setSelection([[2, 1]]);
    ACTIVE.sheet = H.otherSheet;
    try {
      withStubs(NO_FOREIGN, () => resyncSelectedRows());
    } finally {
      ACTIVE.sheet = SHEET;
    }
    eq(cell("Exercise Synced At"), "SYNC", "stamps not cleared");
    ok(PROPS.getProperty("pendingDirty") === null, "no pending flag");
    ok(
      TOASTS.length === 1 && TOASTS[0].indexOf("tab first") !== -1,
      `told the user why nothing happened: ${JSON.stringify(TOASTS)}`,
    );
  });

  // Clicking a column header selects the full sheet height. Without clamping,
  // every empty row below the data would be re-dirtied and stamped.
  // Asserts on which rows were targeted, not on the resulting cell values:
  // clearing a stamp writes '', which is indistinguishable from an untouched
  // empty cell below the data, so a value-based assertion passes either way.
  t(
    "resyncSelectedRows clamps a whole-column selection to the data range",
    () => {
      reset([
        ["2026-01-15", "", "135x5", "SYNC", "SYNC", "[]", "", "", "", ""],
        ["2026-01-16", "", "225x5", "SYNC", "SYNC", "[]", "", "", "", ""],
      ]);
      SHEET._setSelection([[1, 1000]]); // whole column, header row included
      const cleared = [];
      withStubs(
        Object.assign({}, NO_FOREIGN, {
          createExerciseAt: () => "users/me/dataTypes/exercise/dataPoints/E",
          writeSyncedAt_: (rowNum, col) => {
            if (col === COL["Exercise Synced At"]) {
              cleared.push(rowNum);
            }
          },
        }),
        () => resyncSelectedRows(),
      );
      eq(
        cleared,
        [2, 3],
        "only the two data rows were re-dirtied, not the full sheet height",
      );
    },
  );

  t(
    "resyncSelectedRows toasts instead of throwing when nothing is selected",
    () => {
      reset([["2026-01-15", "", "135x5", "SYNC", "SYNC", "", "", "", "", ""]]);
      SHEET._setSelection(null);
      withStubs(NO_FOREIGN, () => resyncSelectedRows());
      eq(cell("Exercise Synced At"), "SYNC", "stamps not cleared");
      ok(
        TOASTS.length === 1 &&
          TOASTS[0].indexOf("No data rows selected") !== -1,
        `told the user why nothing happened: ${JSON.stringify(TOASTS)}`,
      );
    },
  );

  // The re-dirty is followed by an immediate sync, so the observable effect is
  // the recreated datapoint rather than a cleared stamp.
  t(
    "resyncSelectedRows re-dirties and re-pushes the selected rows on the synced tab",
    () => {
      reset([
        ["2026-01-15", "", "135x5", "SYNC", "SYNC", "[]", "", "", "", ""],
      ]);
      SHEET._setSelection([[2, 1]]);
      const newName = "users/me/dataTypes/exercise/dataPoints/E9";
      withStubs(
        Object.assign({}, NO_FOREIGN, {
          createExerciseAt: () => newName,
        }),
        () => resyncSelectedRows(),
      );
      eq(
        cell("Created Health IDs"),
        JSON.stringify([newName]),
        "exercise datapoint recreated",
      );
      ok(cell("Exercise Synced At") !== "SYNC", "exercise stamp refreshed");
    },
  );

  // The documented manual recovery path: clears BOTH stamp columns across EVERY
  // data row, then syncs.
  t("resyncAllRows clears both stamps on every data row and re-syncs", () => {
    reset([
      ["2026-01-15", "", "135x5", "SYNC-E1", "SYNC-W1", "[]", "", "", "", ""],
      ["2026-01-16", "", "145x5", "SYNC-E2", "SYNC-W2", "[]", "", "", "", ""],
      ["2026-01-17", "", "155x5", "SYNC-E3", "SYNC-W3", "[]", "", "", "", ""],
    ]);
    let created = 0;
    withStubs(
      Object.assign({}, NO_FOREIGN, {
        createExerciseAt: () => {
          created++;
          return `users/me/dataTypes/exercise/dataPoints/E${created}`;
        },
      }),
      () => resyncAllRows(),
    );
    eq(created, 3, "every data row was re-pushed, not just the first");
    for (let r = 2; r <= 4; r++) {
      ok(
        String(SHEET.getRange(r, COL["Exercise Synced At"]).getValue()).indexOf(
          "SYNC-E",
        ) === -1,
        `row ${r} exercise stamp was cleared and rewritten`,
      );
      ok(
        String(SHEET.getRange(r, COL["Weight Synced At"]).getValue()).indexOf(
          "SYNC-W",
        ) === -1,
        `row ${r} weight stamp was cleared and rewritten`,
      );
    }
  });

  // ---- setup and authorization entry points --------------------------------

  t("setup refuses a tab without Date and Weight columns", () => {
    resetGrid([["Item", "Date"]]);
    let installed = 0;
    let thrown = null;
    withStubs({ installTriggers: () => installed++ }, () => {
      try {
        setup();
      } catch (err) {
        thrown = String(err);
      }
    });
    ok(
      thrown && thrown.indexOf('"Sheet1", has no Weight column') !== -1,
      `names the tab and the header: ${thrown}`,
    );
    eq(SHEET.getLastColumn(), 2, "no columns added");
    eq(installed, 0, "no triggers installed");
  });

  t("setup widens a tab that has no spare columns", () => {
    resetGrid([["Date", "Weight", "Bench"]]);
    SHEET._setMaxColumns(3);
    withStubs({ installTriggers: () => {} }, () => setup());
    eq(SHEET.getLastColumn(), 3 + MANAGED_COLUMN_HEADERS.length);
  });

  t("setup appends the managed columns and says what to do next", () => {
    resetGrid([["Date", "Weight", "Bench"]]);
    let installed = 0;
    withStubs({ installTriggers: () => installed++ }, () => setup());
    eq(SHEET.getRange(1, 4).getValue(), "Exercise Synced At");
    eq(installed, 1, "triggers installed");
    eq(TOASTS.length, 1);
    ok(
      TOASTS[0].indexOf("Authorize Health API") !== -1,
      `names the next step: ${TOASTS[0]}`,
    );
  });

  // A stored token can be the thing that is wrong (missing scopes), so having
  // one must not block the flow that replaces it.
  t("authorizeHealthApi offers the link when a token is already stored", () => {
    reset([]);
    const dialogs = [];
    withStubs(
      {
        HtmlService: {
          createHtmlOutput: (html) => {
            const output = {
              html,
              setHeight: () => output,
              setWidth: () => output,
            };
            return output;
          },
        },
        SpreadsheetApp: {
          getUi: () => ({
            showModalDialog: (output) => dialogs.push(output.html),
          }),
        },
        getHealthService: () => ({
          getAuthorizationUrl: () => "https://example.com/consent",
          hasAccess: () => true,
        }),
      },
      () => authorizeHealthApi(),
    );
    eq(dialogs.length, 1, "dialog shown");
    ok(
      dialogs[0].indexOf("https://example.com/consent") !== -1,
      "has the link",
    );
  });
}
