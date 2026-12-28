// In-memory fakes for the Apps Script services the code touches, the wrapper
// that swaps them in for the duration of a test run, the list of suites, and
// the entry points that run and report them.
//
// Pushed to Apps Script, unlike run.js and mutate.js, so `Sync ▸ Run tests`
// runs the same suites against the same fakes as `npm test`.
//
// Syntax is limited to ES2019, which eslint.config.mjs enforces for .gs files.
// Object keys are alphabetical because the same config requires it, not because
// the order means anything.

// A range of `sheet` over the grid that `cells` reads and writes. Both
// coordinates are 1-based.
function makeFakeRange_(sheet, cells, row, col, rows, cols) {
  return {
    getColumn: () => col,
    getLastColumn: () => col + cols - 1,
    getLastRow: () => row + rows - 1,
    getNumRows: () => rows,
    getRow: () => row,
    getSheet: () => sheet,
    getValue: () => cells.getCell(row - 1, col - 1),
    getValues: () => {
      const out = [];
      for (let i = 0; i < rows; i++) {
        const r = [];
        for (let j = 0; j < cols; j++) {
          r.push(cells.getCell(row - 1 + i, col - 1 + j));
        }
        out.push(r);
      }
      return out;
    },
    setValue: (v) => {
      cells.setCell(row - 1, col - 1, v);
    },
    setValues: (vals) => {
      // The real service rejects a mismatch; without this check an
      // off-by-one in a bulk write passes locally and throws in Apps Script.
      if (vals.length !== rows || vals.some((r) => r.length !== cols)) {
        throw new Error(
          `setValues: data is ${vals.length}x${(vals[0] || []).length}, range is ${rows}x${cols}`,
        );
      }
      for (let i = 0; i < rows; i++) {
        for (let j = 0; j < cols; j++) {
          cells.setCell(row - 1 + i, col - 1 + j, vals[i][j]);
        }
      }
    },
  };
}

function makeFakeSheet_(sheetId) {
  let grid = []; // grid[r0][c0], 0-indexed; auto-grows on write
  let maxColumns = 26; // a new tab's width; a range past it throws
  const isEmpty = (v) => v === "" || v === null || v === undefined;
  const ensure = (r0, c0) => {
    while (grid.length <= r0) {
      grid.push([]);
    }
    for (const row of grid) {
      while (row.length <= c0) {
        row.push("");
      }
    }
  };
  const getCell = (r0, c0) =>
    grid[r0] && grid[r0][c0] !== undefined ? grid[r0][c0] : "";
  const setCell = (r0, c0, v) => {
    ensure(r0, c0);
    grid[r0][c0] = v;
  };

  const sheet = {
    _selection: null,
    _setGrid(rows) {
      grid = rows.map((r) => r.slice());
      maxColumns = 26;
    },
    _setMaxColumns(n) {
      maxColumns = n;
    },
    // Selection fake for resyncSelectedRows: _setSelection([[firstRow, numRows], ...]),
    // or null to simulate "nothing selected".
    _setSelection(specs) {
      sheet._selection =
        specs === null
          ? null
          : {
              getRanges: () =>
                specs.map(([row, numRows]) =>
                  sheet.getRange(row, 1, numRows, 1),
                ),
            };
    },
    getActiveRangeList: () => sheet._selection,
    getLastColumn() {
      let last = 0;
      for (let r0 = 0; r0 < grid.length; r0++) {
        for (let c0 = (grid[r0] || []).length - 1; c0 >= 0; c0--) {
          if (!isEmpty(grid[r0][c0])) {
            if (c0 + 1 > last) {
              last = c0 + 1;
            }
            break;
          }
        }
      }
      return last;
    },
    getLastRow() {
      let last = 0;
      for (let r0 = 0; r0 < grid.length; r0++) {
        if (grid[r0].some((v) => !isEmpty(v))) {
          last = r0 + 1;
        }
      }
      return last;
    },
    getMaxColumns: () => maxColumns,
    getName: () => `Sheet${sheetId}`,
    getRange(row, col, numRows, numCols) {
      const rows = numRows || 1;
      const cols = numCols || 1;
      if (col + cols - 1 > maxColumns) {
        throw new Error(
          "The coordinates of the range are outside the dimensions of the sheet.",
        );
      }
      return makeFakeRange_(sheet, { getCell, setCell }, row, col, rows, cols);
    },
    getSheetId: () => sheetId,
    hideColumns: () => {},
    insertColumnAfter: () => {
      maxColumns++;
    },
  };
  return sheet;
}

function makeFakeStore_() {
  let m = {};
  return {
    _clear: () => {
      m = {};
    },
    deleteProperty: (k) => {
      delete m[k];
    },
    getProperty: (k) => (k in m ? m[k] : null),
    setProperty: (k, v) => {
      m[k] = String(v);
    },
  };
}

// A lock over `lockState.held`, which every lock of one harness shares.
function makeFakeLock_(lockState) {
  let owned = false;
  return {
    releaseLock: () => {
      if (owned) {
        lockState.held = false;
        owned = false;
      }
    },
    tryLock: () => {
      if (lockState.held && !owned) {
        return false;
      }
      lockState.held = true;
      owned = true;
      return true;
    },
  };
}

// A fresh set of fakes plus the service objects that front them. Every call is
// independent, so one run never inherits grid or property state from an earlier
// one. `_syncTestFake` is the marker withSyncTestHarness_ verifies.
function buildSyncTestHarness_() {
  const sheet = makeFakeSheet_(1);
  // A second tab the sync never manages, so tests can put the selection on the
  // "wrong" sheet the way a user with multiple tabs would.
  const otherSheet = makeFakeSheet_(2);
  const activeSheetRef = { sheet };
  const toasts = [];
  const scriptProps = makeFakeStore_();
  const lockState = { held: false };

  const spreadsheet = {
    getActiveSheet: () => activeSheetRef.sheet,
    getSheets: () => [sheet, otherSheet],
    getUi: () => {
      throw new Error("no UI");
    },
    toast: (msg) => {
      toasts.push(String(msg));
    },
  };
  const makeLock = () => makeFakeLock_(lockState);

  return {
    handle: {
      activeSheetRef,
      lockState,
      otherSheet,
      scriptProps,
      sheet,
      toasts,
    },
    services: {
      LockService: {
        _syncTestFake: true,
        getScriptLock: makeLock,
        getUserLock: makeLock,
      },
      PropertiesService: {
        _syncTestFake: true,
        getScriptProperties: () => scriptProps,
        getUserProperties: makeFakeStore_,
      },
      // Not used: tests of setup() stub installTriggers(). Faked for the same
      // reason as UrlFetchApp below: in Apps Script the real service is in
      // scope, and a test reaching it would delete and recreate the project's
      // real triggers.
      ScriptApp: {
        _syncTestFake: true,
        getProjectTriggers: () => {
          throw new Error("ScriptApp: the tests must not touch real triggers.");
        },
        newTrigger: () => {
          throw new Error("ScriptApp: the tests must not touch real triggers.");
        },
      },
      SpreadsheetApp: {
        _syncTestFake: true,
        flush: () => {},
        getActiveSpreadsheet: () => spreadsheet,
        getUi: () => {
          throw new Error("no UI");
        },
      },
      // Not used: every test stubs this service or the functions above it. It is
      // faked so that a test which forgets fails here: in Apps Script the real
      // service is in scope and would send the request to the real Health
      // account.
      UrlFetchApp: {
        _syncTestFake: true,
        fetch: () => {
          throw new Error(
            "UrlFetchApp: the tests must stub the Health API; " +
              "an unstubbed call would reach the real account.",
          );
        },
      },
      // syncDirtyRows checks authorization before each pass, through the OAuth2
      // library that the local sandbox does not have.
      getHealthAccessToken_: () => "test-token",
    },
  };
}

// Swaps the fakes in over the real services, calls fn(handle), and restores in
// a finally. Returns fn's value.
//
// The swap is verified before fn runs, and a failure throws rather than
// degrading: in Apps Script the real SpreadsheetApp and PropertiesService reach
// the live spreadsheet and the real script properties, and the tests write
// rows, clear stamps and delete the pending-dirty flag. An assignment that
// silently failed to shadow would run all of that against real data. Refusing
// to start is the only safe failure, so do not soften this into a warning.
function withSyncTestHarness_(fn) {
  const built = buildSyncTestHarness_();
  const names = Object.keys(built.services);
  const saved = {};
  names.forEach((n) => {
    saved[n] = globalThis[n];
    globalThis[n] = built.services[n];
  });
  try {
    // Read through the bare identifiers the source files use, not through
    // globalThis: those are the bindings that have to resolve to the fakes.
    if (
      SpreadsheetApp._syncTestFake !== true ||
      PropertiesService._syncTestFake !== true ||
      LockService._syncTestFake !== true ||
      UrlFetchApp._syncTestFake !== true ||
      ScriptApp._syncTestFake !== true
    ) {
      throw new Error(
        "withSyncTestHarness_: the Apps Script services did not shadow; " +
          "refusing to run the tests against live data.",
      );
    }
    return fn(built.handle);
  } finally {
    names.forEach((n) => {
      globalThis[n] = saved[n];
    });
  }
}

// Every suite: `name` is the base name of its test/<name>.test.gs file, which
// run.js checks. Listed by hand because Apps Script offers no way to find them.
function testSuites_() {
  return [
    { define: parserTests_, name: "Parser" },
    { define: formatTests_, name: "Format" },
    { define: civilTimeTests_, name: "CivilTime" },
    { define: sheetTests_, name: "Sheet" },
    { define: dateValidationTests_, name: "DateValidation" },
    { define: healthApiTests_, name: "HealthApi" },
    { define: rowTimingTests_, name: "RowTiming" },
    { define: foreignMatchTests_, name: "ForeignMatch" },
    { define: dirtyRowsTests_, name: "DirtyRows" },
    { define: syncRowTests_, name: "SyncRow" },
    { define: syncRowSessionsTests_, name: "SyncRowSessions" },
    { define: syncRowDatesTests_, name: "SyncRowDates" },
    { define: syncPassTests_, name: "SyncPass" },
    { define: backstopTests_, name: "Backstop" },
    { define: mainTests_, name: "Main" },
  ];
}

// Runs `suites` and returns each one's PASS/FAIL list as { name, results }.
// All of them share one harness, because getSheet_ caches the first sheet it
// sees for the rest of the execution.
function runTestSuites_(suites) {
  return withSyncTestHarness_((H) =>
    suites.map(({ define, name }) => {
      const results = [];
      define(buildTestKit_(H, results));
      return { name, results };
    }),
  );
}

// One suite's PASS/FAIL list, counted.
function summarizeTestResults_(results) {
  const failures = results.filter((r) => r.startsWith("FAIL "));
  const passed = results.length - failures.length;
  return {
    failures,
    summary: `${results.length} tests: ${passed} passed, ${failures.length} failed`,
  };
}

// alert() blocks until the dialog is dismissed, and getUi() succeeds whenever
// the bound spreadsheet is open, including for a run started from the editor's
// Run button. A second alert would wait behind the first in a tab nobody is
// looking at, which reads as a hung execution. So an entry point shows one.
//
// Call it outside withSyncTestHarness_, whose fake getUi throws.
function logAndAlert_(msg) {
  console.log(msg);
  try {
    SpreadsheetApp.getUi().alert(msg);
  } catch {
    /* no UI: the container is closed, or this is not a bound execution */
  }
}

// The body of each suite's run<name>Tests entry point: its full PASS list.
function reportTestSuite_(name) {
  const [{ results }] = runTestSuites_(
    testSuites_().filter((suite) => suite.name === name),
  );
  logAndAlert_(
    `${name} tests\n\n${results.join("\n")}\n\n${summarizeTestResults_(results).summary}`,
  );
}

// Menu entry point for `Sync ▸ Run tests`. No arguments, because the Apps
// Script editor's Run button supplies none.
//
// Reports one line per suite plus the failures: Apps Script truncates an
// over-long execution log, and the full PASS lists exceed the limit. Run a
// suite on its own for its full list.
function runAllTests() {
  const lines = [];
  const all = [];
  runTestSuites_(testSuites_()).forEach(({ name, results }) => {
    const { failures, summary } = summarizeTestResults_(results);
    lines.push(`${name}: ${summary}`);
    failures.forEach((f) => lines.push(`  ${f}`));
    results.forEach((r) => all.push(r));
  });
  lines.push(`Total: ${summarizeTestResults_(all).summary}`);
  logAndAlert_(lines.join("\n"));
}
