// What the test suites share: assertions, a stub helper, and the sheet and
// Health API fixtures. Handed to each suite as an argument rather than declared
// at the top level, because Apps Script loads every file into one global scope.

// JSON.stringify serializes NaN and Infinity as null, so a plain stringify
// comparison cannot tell an expected null from a leaked NaN. The replacer tags
// non-finite numbers, so a "-> null" assertion pins the guard that produces the
// null.
function showTestValue_(v) {
  return JSON.stringify(v, (_k, val) =>
    typeof val === "number" && !Number.isFinite(val) ? `#${val}` : val,
  );
}

function buildAssertions_() {
  const eq = (a, b, msg) => {
    const sa = showTestValue_(a),
      sb = showTestValue_(b);
    if (sa !== sb) {
      throw new Error(`${msg || "mismatch"} expected ${sb} got ${sa}`);
    }
  };
  const ok = (cond, msg) => {
    if (!cond) {
      throw new Error(msg || "expected truthy");
    }
  };
  // The message of what fn throws, or null when it returns.
  const thrownBy = (fn) => {
    try {
      fn();
      return null;
    } catch (err) {
      return String(err);
    }
  };
  const throws = (fn, re, msg) => {
    const thrown = thrownBy(fn);
    if (thrown === null) {
      throw new Error(`${msg || "expected a throw"}, but none was thrown`);
    }
    if (re && !re.test(thrown)) {
      throw new Error(`${msg || "wrong error"}: ${thrown}`);
    }
  };
  return { eq, ok, thrownBy, throws };
}

// Swap globals (Health API functions, services) for the duration of fn, then
// restore; returns fn's value. Goes through globalThis because assigning to a
// top-level function by its bare name throws in the local VM sandbox.
function withTestStubs_(stubs, fn) {
  const saved = {};
  Object.keys(stubs).forEach((k) => {
    saved[k] = globalThis[k];
    globalThis[k] = stubs[k];
  });
  try {
    return fn();
  } finally {
    Object.keys(saved).forEach((k) => {
      globalThis[k] = saved[k];
    });
  }
}

function buildSheetFixtures_(H) {
  const SHEET = H.sheet;
  const PROPS = H.scriptProps;
  const LOCK = H.lockState;
  const ACTIVE = H.activeSheetRef;
  const TOASTS = H.toasts;

  // Shared column layout for the fake sheet. 1-based column numbers in COL so
  // they can be passed straight to getRange.
  const HEADERS = [
    "Date",
    "Weight",
    "Bench",
    "Exercise Synced At",
    "Weight Synced At",
    "Created Health IDs",
    "Exercise First Edited At",
    "Exercises Last Edited At",
    "Weight Edited At",
    "Matched Health Session",
    "Exercise Edit Times",
  ];
  const COL = {};
  HEADERS.forEach((h, i) => {
    COL[h] = i + 1;
  });

  // A test needing a non-standard header row calls resetGrid directly; every
  // other one goes through reset. Both must clear the same harness state, so
  // there is one body and reset only supplies the grid.
  const resetGrid = (grid) => {
    SHEET._setGrid(grid);
    SHEET._setSelection(null);
    ACTIVE.sheet = SHEET;
    PROPS._clear();
    TOASTS.length = 0;
    LOCK.held = false;
  };
  const reset = (dataRows) =>
    resetGrid([HEADERS.slice()].concat(dataRows || []));
  const cell = (header) => SHEET.getRange(2, COL[header]).getValue();

  return {
    ACTIVE,
    COL,
    HEADERS,
    LOCK,
    PROPS,
    SHEET,
    TOASTS,
    cell,
    reset,
    resetGrid,
  };
}

function buildHealthFixtures_() {
  const httpError = (statusCode) => {
    const err = new Error(`Health API GET x -> ${statusCode}: simulated`);
    err.statusCode = statusCode;
    return err;
  };
  const priorDp = (startUtcMs, endUtcMs, notes) => ({
    exercise: {
      interval: {
        endTime: new Date(endUtcMs).toISOString(),
        startTime: new Date(startUtcMs).toISOString(),
      },
      notes,
    },
  });
  // Runs `fn` with every Health API write recorded, and returns the calls plus
  // whatever `fn` returned or threw.
  const record = (stubs, fn) => {
    const calls = [];
    const out = { calls, result: null, thrown: null };
    withTestStubs_(
      Object.assign(
        {
          createExerciseAt: (start, _so, end, _eo, notes) => {
            calls.push({ create: notes, end, start });
            return "users/me/dataTypes/exercise/dataPoints/NEW";
          },
          createWeightAt: () => {
            calls.push("createWeight");
            return "users/me/dataTypes/weight/dataPoints/NEW";
          },
          deleteDataPointsByName: (names) => {
            calls.push(`delete:${names.join(",")}`);
          },
          listSessionsOnDate: () => [],
          listWeightOnDate: () => [],
          patchWeight: () => {
            calls.push("patchWeight");
          },
          updateExerciseAt: (name, { endUtcMs, startUtcMs }, notes) => {
            calls.push({
              edit: name,
              end: endUtcMs,
              notes,
              start: startUtcMs,
            });
            return true;
          },
        },
        stubs,
      ),
      () => {
        try {
          out.result = fn();
        } catch (err) {
          out.thrown = String(err);
        }
      },
    );
    return out;
  };
  return {
    EX_A: "users/me/dataTypes/exercise/dataPoints/A",
    EX_B: "users/me/dataTypes/exercise/dataPoints/B",
    NO_FOREIGN: { listSessionsOnDate: () => [] },
    WT_A: "users/me/dataTypes/weight/dataPoints/W",
    httpError,
    priorDp,
    record,
  };
}

// The argument every suite destructures. `t(name, fn)` runs one test and adds
// its PASS or FAIL line to `results`.
function buildTestKit_(H, results) {
  const t = (name, fn) => {
    try {
      fn();
      results.push(`PASS ${name}`);
    } catch (err) {
      results.push(`FAIL ${name}: ${(err && err.stack) || err}`);
    }
  };
  return Object.assign(
    // Toronto's winter offset, in seconds.
    { EST: -5 * 3600, H, t, withStubs: withTestStubs_ },
    buildAssertions_(),
    buildSheetFixtures_(H),
    buildHealthFixtures_(),
  );
}
