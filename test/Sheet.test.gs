function runSheetTests() {
  reportTestSuite_("Sheet");
}

function sheetTests_({
  HEADERS,
  NO_FOREIGN,
  PROPS,
  SHEET,
  cell,
  eq,
  ok,
  reset,
  t,
  withStubs,
}) {
  t("parseHealthIds_ empty/null", () => {
    eq(parseHealthIds_(""), []);
    eq(parseHealthIds_(null), []);
    eq(parseHealthIds_(undefined), []);
    eq(parseHealthIds_("   "), []);
  });
  t("parseHealthIds_ valid JSON array of strings", () =>
    eq(
      parseHealthIds_(
        '["users/me/dataTypes/exercise/dataPoints/abc","users/me/dataTypes/weight/dataPoints/def"]',
      ),
      [
        "users/me/dataTypes/exercise/dataPoints/abc",
        "users/me/dataTypes/weight/dataPoints/def",
      ],
    ),
  );
  t("parseHealthIds_ filters non-string elements", () =>
    eq(parseHealthIds_('["a", 1, null, "b", {}]'), ["a", "b"]),
  );
  t("parseHealthIds_ non-array JSON -> []", () =>
    eq(parseHealthIds_('{"x":1}'), []),
  );
  t("parseHealthIds_ malformed JSON -> []", () =>
    eq(parseHealthIds_("not json"), []),
  );

  t("parseExerciseEditTimes_ empty/blank -> {}", () => {
    eq(parseExerciseEditTimes_(""), {});
    eq(parseExerciseEditTimes_(null), {});
    eq(parseExerciseEditTimes_(undefined), {});
    eq(parseExerciseEditTimes_("   "), {});
  });
  t("parseExerciseEditTimes_ valid map round-trips", () =>
    eq(
      parseExerciseEditTimes_(
        '{"Bench press":{"first":"2026-08-30T17:09:18.000Z","last":"2026-08-30T17:20:00.000Z"}}',
      ),
      {
        "Bench press": {
          first: "2026-08-30T17:09:18.000Z",
          last: "2026-08-30T17:20:00.000Z",
        },
      },
    ),
  );
  t("parseExerciseEditTimes_ drops entries with no usable timestamp", () =>
    eq(
      parseExerciseEditTimes_(
        '{"A":{"first":"x"},"B":{},"C":null,"D":5,"E":{"first":1,"last":2}}',
      ),
      { A: { first: "x" } },
    ),
  );
  // A cell holding an array or a scalar is not the shape the merge writes, and
  // treating it as one would let mergeExerciseEditTimes_ carry junk keys
  // forward into every later edit of the row.
  t("parseExerciseEditTimes_ non-object JSON -> {}", () => {
    eq(parseExerciseEditTimes_("[1,2]"), {});
    eq(parseExerciseEditTimes_('"str"'), {});
    eq(parseExerciseEditTimes_("7"), {});
    eq(parseExerciseEditTimes_('[{"first":"T1"}]'), {});
  });
  t("parseExerciseEditTimes_ malformed JSON -> {}", () =>
    eq(parseExerciseEditTimes_("not json"), {}),
  );

  t("mergeExerciseEditTimes_ seeds first and last on a new exercise", () =>
    eq(mergeExerciseEditTimes_({}, ["Bench press"], "T1"), {
      "Bench press": { first: "T1", last: "T1" },
    }),
  );
  // first is sticky: this is what keeps an exercise attributed to the workout
  // it was originally logged in when it is corrected during a later one.
  t("mergeExerciseEditTimes_ keeps first, advances last", () =>
    eq(
      mergeExerciseEditTimes_(
        { "Bench press": { first: "T1", last: "T1" } },
        ["Bench press"],
        "T2",
      ),
      { "Bench press": { first: "T1", last: "T2" } },
    ),
  );
  t("mergeExerciseEditTimes_ leaves untouched exercises alone", () =>
    eq(
      mergeExerciseEditTimes_(
        {
          "Bench press": { first: "T1", last: "T1" },
          Squat: { first: "T1", last: "T1" },
        },
        ["Squat"],
        "T2",
      ),
      {
        "Bench press": { first: "T1", last: "T1" },
        Squat: { first: "T1", last: "T2" },
      },
    ),
  );
  t("mergeExerciseEditTimes_ does not mutate its input", () => {
    const prior = { "Bench press": { first: "T1", last: "T1" } };
    mergeExerciseEditTimes_(prior, ["Bench press", "Squat"], "T2");
    eq(prior, { "Bench press": { first: "T1", last: "T1" } });
  });
  t("mergeExerciseEditTimes_ tolerates a null prior", () =>
    eq(mergeExerciseEditTimes_(null, ["Squat"], "T1"), {
      Squat: { first: "T1", last: "T1" },
    }),
  );

  t("toDate_ passes Date through", () => {
    const d = new Date("2026-01-15T12:00:00Z");
    if (toDate_(d) !== d) {
      throw new Error("expected same Date instance");
    }
  });
  // Strict identity, not eq: JSON.stringify serializes an Invalid Date as
  // null, so eq(toDate_("x"), null) holds whether or not the guard exists.
  t("toDate_ invalid -> null", () => {
    if (toDate_("not a date") !== null || toDate_("") !== null) {
      throw new Error("expected null for unparseable input");
    }
  });

  t("parseMatchedHealthSessions_ blank/JSON/legacy/malformed", () => {
    eq(parseMatchedHealthSessions_(""), []);
    eq(parseMatchedHealthSessions_(null), []);
    eq(parseMatchedHealthSessions_('["a","b"]'), ["a", "b"]);
    // Written before the cell became a list: still shields the session.
    eq(parseMatchedHealthSessions_("foreign/A"), ["foreign/A"]);
    eq(parseMatchedHealthSessions_("[not json"), []);
    eq(parseMatchedHealthSessions_('["a", 1, null, "b"]'), ["a", "b"]);
  });

  // partitionExercisesBySession_ and groupEditWindow_ read these times from the
  // row, so the parse has to survive the round trip through the cell as Date
  // objects.
  t("readRows exposes per-exercise edit times as Dates", () => {
    reset([
      [
        new Date(2026, 0, 15),
        "",
        "135x5",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        '{"Bench":{"first":"2026-01-15T15:00:00.000Z","last":"2026-01-15T15:30:00.000Z"}}',
      ],
    ]);
    const row = readRows().rows[0];
    eq(
      row.exerciseEditTimes.Bench.first.toISOString(),
      "2026-01-15T15:00:00.000Z",
    );
    eq(
      row.exerciseEditTimes.Bench.last.toISOString(),
      "2026-01-15T15:30:00.000Z",
    );
  });

  // ---- readRows: the full-sheet id/session lists -------------------------

  // The contract every ownership decision depends on. A row with no parseable
  // Date is not syncable and is absent from `rows`, but it still OWNS its
  // datapoints and still holds its foreign session, so both must appear in the
  // full-sheet lists. Deriving either from `rows` instead makes orphan
  // reconciliation delete live datapoints and lets foreign matching hand the
  // same session to another row.
  t(
    "readRows reports ids and matched sessions of rows it drops for a blank Date",
    () => {
      const undatedWeight = "users/me/dataTypes/weight/dataPoints/W-undated";
      const datedExercise = "users/me/dataTypes/exercise/dataPoints/E-dated";
      reset([
        [
          "",
          "185",
          "",
          "SYNC",
          "SYNC",
          JSON.stringify([undatedWeight]),
          "",
          "",
          "",
          "foreign/undated",
        ],
        [
          "2026-01-16",
          "",
          "135x5",
          "SYNC",
          "SYNC",
          JSON.stringify([datedExercise]),
          "",
          "",
          "",
          "foreign/dated",
        ],
      ]);
      const r = readRows();
      eq(
        r.rows.map((row) => row.rowNum),
        [3],
        "only the dated row is syncable",
      );
      eq(
        r.allHealthIds,
        [undatedWeight, datedExercise],
        "ids from BOTH rows, dropped one included",
      );
      eq(
        r.allMatchedSessions,
        [
          { name: "foreign/undated", rowNum: 2 },
          { name: "foreign/dated", rowNum: 3 },
        ],
        "matched sessions from BOTH rows",
      );
    },
  );

  // Two columns sharing a header would silently merge two exercises into one
  // (and a duplicated Date/Weight/managed header would misclassify the first
  // occurrence's edits), so readRows refuses. It is unrecoverable: re-thrown
  // for the owner email, with the dirty flag left set so the backlog syncs
  // once the sheet is fixed.
  t("readRows refuses duplicate column headers", () => {
    const headers = HEADERS.slice();
    headers[3] = "Bench"; // was Exercise Synced At; now a duplicate of col 3
    headers[4] = "Exercise Synced At";
    headers[5] = "Weight Synced At";
    reset([["2026-01-15", "185", "135x5", "", "SYNC", "", "", "", "", ""]]);
    SHEET.getRange(1, 1, 1, headers.length).setValues([headers]);
    PROPS.setProperty("pendingDirty", "GEN1");
    let thrown = null;
    try {
      withStubs(NO_FOREIGN, () => syncDirtyRows(0));
    } catch (err) {
      thrown = err;
    }
    ok(thrown !== null, "throws");
    ok(
      String(thrown).indexOf("Bench") !== -1,
      `names the duplicated header: ${thrown}`,
    );
    ok(
      PROPS.getProperty("pendingDirty") !== null,
      "dirty flag kept for after the fix",
    );
  });

  // The map resolves a duplicated name to its LAST column, so a stray second
  // "Weight" header would silently turn the real Weight column into an
  // exercise column. Same refusal as duplicate exercise headers.
  t("readRows refuses a duplicated Weight header", () => {
    reset([["2026-01-15", "185", "135x5", "", "SYNC", "", "", "", "", "", ""]]);
    SHEET.getRange(1, 3).setValue("Weight"); // was Bench; now duplicates col 2
    let thrown = null;
    try {
      withStubs(NO_FOREIGN, () => syncDirtyRows(0));
    } catch (err) {
      thrown = err;
    }
    ok(thrown !== null, "throws");
    ok(
      String(thrown).indexOf("Weight") !== -1,
      `names the duplicated header: ${thrown}`,
    );
  });

  // ---- whitespace tolerance -----------------------------------------------

  // A header typed with a trailing space is a plausible typo. Without the trim
  // in getHeaderMap_ the lookup misses, and the sync aborts with a
  // missing-column error on a sheet that looks correct.
  t("headers with surrounding whitespace are still recognized", () => {
    reset([["2026-01-15", "185", "135x5", "", "", "", "", "", "", ""]]);
    HEADERS.forEach((h, i) => {
      SHEET.getRange(1, i + 1).setValue(` ${h} `);
    });
    const wName = "users/me/dataTypes/weight/dataPoints/W1";
    const eName = "users/me/dataTypes/exercise/dataPoints/E1";
    const r = withStubs(
      Object.assign({}, NO_FOREIGN, {
        createExerciseAt: () => eName,
        createWeightAt: () => wName,
      }),
      () => syncDirtyRows(0),
    );
    eq(r.errors, 0, "no structural error from the padded headers");
    eq(r.ok, 1, "the row synced");
    eq(cell("Created Health IDs"), JSON.stringify([wName, eName]));
  });
}
