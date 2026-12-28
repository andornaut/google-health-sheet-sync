function runDirtyRowsTests() {
  reportTestSuite_("DirtyRows");
}

function dirtyRowsTests_({
  COL,
  EX_A,
  H,
  HEADERS,
  PROPS,
  SHEET,
  TOASTS,
  WT_A,
  cell,
  eq,
  ok,
  reset,
  resetGrid,
  t,
  withStubs,
}) {
  // ---- onEditMarkDirty: column-aware dirty marking -----------------------

  t(
    "onEditMarkDirty exercise edit clears exercise stamp, seeds edit timestamps, leaves weight alone",
    () => {
      reset([
        ["2026-01-15", "", "135x5", "PREV-EX", "PREV-WT", "", "", "", "", ""],
      ]);
      const marked = onEditMarkDirty({ range: SHEET.getRange(2, COL.Bench) });
      ok(marked === true, "returns true");
      eq(cell("Exercise Synced At"), "", "exercise synced cleared");
      eq(cell("Weight Synced At"), "PREV-WT", "weight synced untouched");
      ok(cell("Exercise First Edited At") !== "", "first edited seeded");
      ok(cell("Exercises Last Edited At") !== "", "last edited seeded");
      eq(cell("Weight Edited At"), "", "weight edited untouched");
      ok(PROPS.getProperty("pendingDirty") !== null, "pending flag set");
    },
  );

  t(
    "onEditMarkDirty weight edit clears weight stamp, sets weight edited, leaves exercise timestamps alone",
    () => {
      reset([
        ["2026-01-15", "185", "", "PREV-EX", "PREV-WT", "", "", "", "", ""],
      ]);
      const marked = onEditMarkDirty({ range: SHEET.getRange(2, COL.Weight) });
      ok(marked === true, "returns true");
      eq(cell("Weight Synced At"), "", "weight synced cleared");
      eq(cell("Exercise Synced At"), "PREV-EX", "exercise synced untouched");
      ok(cell("Weight Edited At") !== "", "weight edited set");
      eq(
        cell("Exercise First Edited At"),
        "",
        "exercise first edited NOT seeded by weight edit",
      );
      eq(
        cell("Exercises Last Edited At"),
        "",
        "exercise last edited NOT advanced by weight edit",
      );
    },
  );

  // The generation must advance on BOTH sides of the marker writes: the
  // leading advance covers a throw mid-write (flag already set), the trailing
  // one covers a sync pass that read its start-of-pass generation before this
  // edit but snapshotted the sheet before the markers landed; without it that
  // pass sees neither signal, drains, and deletes the flag with the edit
  // unseen. Ordering is pinned by stubbing the two calls and recording the
  // sequence (the stubs skip the real writes, which this test does not need).
  t(
    "onEditMarkDirty advances the generation before AND after the markers",
    () => {
      reset([["2026-01-15", "", "135x5", "", "", "", "", "", "", "", ""]]);
      const seq = [];
      const marked = withStubs(
        {
          markPendingDirty_: () => seq.push("gen"),
          writeEditMarkers_: () => seq.push("markers"),
        },
        () => onEditMarkDirty({ range: SHEET.getRange(2, COL.Bench) }),
      );
      ok(marked === true, "returns true");
      eq(seq, ["gen", "markers", "gen"]);
    },
  );

  // Exercise Edit Times records WHICH exercise was typed and when, which the
  // row-level Exercise First/Last Edited At columns cannot say. It is what lets
  // a row's exercises be attributed to the separate app-recorded workout
  // sessions they were logged during, rather than all landing on one.
  t("onEditMarkDirty records a per-exercise edit timestamp", () => {
    reset([
      ["2026-01-15", "", "135x5", "PREV-EX", "PREV-WT", "", "", "", "", "", ""],
    ]);
    onEditMarkDirty({ range: SHEET.getRange(2, COL.Bench) });
    const times = parseExerciseEditTimes_(cell("Exercise Edit Times"));
    eq(Object.keys(times), ["Bench"], "keyed by exercise column header");
    eq(
      times.Bench.first,
      cell("Exercise First Edited At"),
      "first matches the row-level first edit",
    );
    eq(times.Bench.last, times.Bench.first, "single edit: first == last");
  });

  // `first` is sticky: an exercise corrected during a later workout must stay
  // attributed to the one it was originally logged in.
  t("onEditMarkDirty keeps a per-exercise first across a second edit", () => {
    reset([
      [
        "2026-01-15",
        "",
        "135x5",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        '{"Bench":{"first":"2026-01-15T10:00:00.000Z","last":"2026-01-15T10:00:00.000Z"}}',
      ],
    ]);
    onEditMarkDirty({ range: SHEET.getRange(2, COL.Bench) });
    const times = parseExerciseEditTimes_(cell("Exercise Edit Times"));
    eq(times.Bench.first, "2026-01-15T10:00:00.000Z", "first is sticky");
    ok(times.Bench.last !== times.Bench.first, "last advanced");
  });

  // A weight edit must not appear in the per-exercise map, for the same reason
  // it must not advance Exercises Last Edited At.
  t("onEditMarkDirty weight edit writes no per-exercise edit time", () => {
    reset([["2026-01-15", "185", "", "", "", "", "", "", "", "", ""]]);
    onEditMarkDirty({ range: SHEET.getRange(2, COL.Weight) });
    eq(cell("Exercise Edit Times"), "", "left blank by a weight-only edit");
  });

  // Clearing real content is an edit: it must reach the delete paths in
  // syncOneRow_ (bodyweight cleared -> DELETE, exercises cleared ->
  // delete-only). oldValue is supplied for single-cell edits only, which is
  // what lets a real clear be told apart from clearing an already-blank cell.
  t(
    "onEditMarkDirty single-cell clear of an exercise value marks the row dirty",
    () => {
      reset([["2026-01-15", "", "", "PREV-EX", "PREV-WT", "", "", "", "", ""]]);
      const marked = onEditMarkDirty({
        oldValue: "135x5x3",
        range: SHEET.getRange(2, COL.Bench),
      });
      ok(marked === true, "returns true");
      eq(cell("Exercise Synced At"), "", "exercise synced cleared");
      eq(cell("Weight Synced At"), "PREV-WT", "weight synced untouched");
      ok(cell("Exercises Last Edited At") !== "", "last edited advanced");
    },
  );

  t(
    "onEditMarkDirty single-cell clear of the bodyweight marks the row dirty",
    () => {
      reset([["2026-01-15", "", "", "PREV-EX", "PREV-WT", "", "", "", "", ""]]);
      const marked = onEditMarkDirty({
        oldValue: "185",
        range: SHEET.getRange(2, COL.Weight),
      });
      ok(marked === true, "returns true");
      eq(cell("Weight Synced At"), "", "weight synced cleared");
      eq(cell("Exercise Synced At"), "PREV-EX", "exercise synced untouched");
      ok(cell("Weight Edited At") !== "", "weight edited set");
    },
  );

  t("onEditMarkDirty clearing an already-blank cell stays a no-op", () => {
    reset([["2026-01-15", "", "", "PREV-EX", "PREV-WT", "", "", "", "", ""]]);
    ok(
      onEditMarkDirty({ oldValue: "", range: SHEET.getRange(2, COL.Bench) }) ===
        false,
      "no oldValue content",
    );
    ok(
      onEditMarkDirty({ range: SHEET.getRange(2, COL.Bench) }) === false,
      "no oldValue at all",
    );
    eq(cell("Exercise Synced At"), "PREV-EX", "stamp untouched");
  });

  // A multi-cell edit carries no oldValue, so onEditMarkDirty cannot tell a
  // clear from a range that was already blank and deliberately does not guess.
  // Reconciling a cleared row is selectStaleDataPointRows_'s job in the
  // backstop, which reads state instead of inferring intent; see its tests.
  // Clearing a whole row also leaves it empty: writing markers back into it
  // would keep it counting toward getLastRow().
  t(
    "onEditMarkDirty multi-cell clear is a no-op that writes nothing back",
    () => {
      reset([
        [
          "2026-01-15",
          "185",
          "135x5",
          "PREV-EX",
          "PREV-WT",
          '["ex/E1"]',
          "",
          "",
          "",
          "",
        ],
        [
          "2026-01-16",
          "186",
          "225x5",
          "PREV-EX",
          "PREV-WT",
          "[]",
          "",
          "",
          "",
          "",
        ],
      ]);
      for (let c = 1; c <= HEADERS.length; c++) {
        SHEET.getRange(2, c).setValue("");
      }
      ok(
        onEditMarkDirty({ range: SHEET.getRange(2, 1, 1, HEADERS.length) }) ===
          false,
        "no-op",
      );
      ok(PROPS.getProperty("pendingDirty") === null, "no pending flag");
      eq(
        SHEET.getRange(2, 1, 1, HEADERS.length).getValues()[0].join("|"),
        new Array(HEADERS.length).fill("").join("|"),
        "the cleared row stayed empty",
      );
      eq(
        SHEET.getLastRow(),
        3,
        "still one trailing data row, no phantom row 2",
      );
    },
  );

  // The rule that makes the clear handling safe: a range carrying ANY content
  // is classified by the cells that have content, so pasting Date + Weight
  // across the exercise columns between them is a weight edit only.
  t(
    "onEditMarkDirty a paste spanning blank exercise columns is not an exercise edit",
    () => {
      reset([["", "", "", "PREV-EX", "PREV-WT", "", "", "", "", ""]]);
      SHEET.getRange(2, COL.Date).setValue("2026-01-15");
      SHEET.getRange(2, COL.Weight).setValue("185");
      ok(
        onEditMarkDirty({ range: SHEET.getRange(2, COL.Date, 1, 3) }) === true,
        "Date..Bench pasted",
      );
      eq(cell("Weight Synced At"), "", "weight synced cleared");
      eq(cell("Exercise Synced At"), "PREV-EX", "exercise synced untouched");
      eq(
        cell("Exercises Last Edited At"),
        "",
        "blank exercise cell did not advance the edit timestamp",
      );
    },
  );

  // A selection can reach far past the data (Ctrl+Shift+Down from the first
  // data row). Only rows that held content may be marked, and the data range
  // must not grow. Asserted as an end property: per-row marking is what
  // guarantees it, and onEditMarkDirty's read-size clamp is unobservable here.
  t(
    "onEditMarkDirty clamps a range reaching past the data and skips one entirely below it",
    () => {
      reset([
        ["2026-01-15", "", "135x5", "PREV-EX", "PREV-WT", "", "", "", "", ""],
      ]);
      ok(
        onEditMarkDirty({ range: SHEET.getRange(2, COL.Bench, 999, 1) }) ===
          true,
        "data row still marked",
      );
      eq(cell("Exercise Synced At"), "", "the one data row was cleared");
      eq(
        SHEET.getRange(3, COL["Exercises Last Edited At"]).getValue(),
        "",
        "no marker written into the blank row below the data",
      );
      ok(
        onEditMarkDirty({ range: SHEET.getRange(50, COL.Bench, 10, 1) }) ===
          false,
        "a multi-row range entirely below the data is a no-op",
      );
      eq(SHEET.getLastRow(), 2, "the data range did not grow");
    },
  );

  // readRows ignores blank-header columns, so a scratch column parked to the
  // right of Weight has no exercise content to sync. Marking the row dirty for
  // it would stretch the 'edit' interval and recreate the datapoint for nothing.
  t("onEditMarkDirty ignores a blank-header scratch column", () => {
    const scratchCol = HEADERS.length + 1;
    resetGrid([
      HEADERS.concat([""]),
      [
        "2026-01-15",
        "",
        "135x5",
        "PREV-EX",
        "PREV-WT",
        "",
        "",
        "",
        "",
        "",
        "note to self",
      ],
    ]);
    ok(
      onEditMarkDirty({ range: SHEET.getRange(2, scratchCol) }) === false,
      "typing there is a no-op",
    );
    ok(
      onEditMarkDirty({
        oldValue: "note to self",
        range: SHEET.getRange(2, scratchCol),
      }) === false,
      "clearing it is a no-op too",
    );
    eq(cell("Exercise Synced At"), "PREV-EX", "exercise stamp untouched");
    eq(cell("Exercises Last Edited At"), "", "edit timestamp not advanced");
  });

  // Blankness must be decided the same way readRows decides it, or a header
  // cell holding a falsy-but-real value becomes a column whose content is read
  // by readRows while its edits never mark the row dirty.
  t(
    "onEditMarkDirty treats a numeric-zero header as a real exercise column",
    () => {
      const headers = HEADERS.slice();
      headers[2] = 0; // the exercise column's header is the number 0
      resetGrid([
        headers,
        ["2026-01-15", "", "135x5", "PREV-EX", "PREV-WT", "", "", "", "", ""],
      ]);
      ok(
        onEditMarkDirty({ range: SHEET.getRange(2, 3) }) === true,
        "marks the row dirty",
      );
      eq(
        SHEET.getRange(2, COL["Exercise Synced At"]).getValue(),
        "",
        "exercise stamp cleared",
      );
    },
  );

  // The sync writes the managed columns itself and a header edit changes no
  // row's content. Marking either would clear a stamp and advance Exercises
  // Last Edited At, stretching the recorded interval for an edit that changed
  // nothing the sync sends.
  t("onEditMarkDirty header-row edit is a no-op", () => {
    reset([
      ["2026-01-15", "", "135x5", "PREV-EX", "PREV-WT", "", "", "", "", ""],
    ]);
    ok(onEditMarkDirty({ range: SHEET.getRange(1, COL.Bench) }) === false);
    eq(cell("Exercise Synced At"), "PREV-EX", "stamp untouched");
    ok(PROPS.getProperty("pendingDirty") === null, "no pending flag");
  });

  t("onEditMarkDirty managed-column edit is a no-op", () => {
    reset([
      ["2026-01-15", "", "135x5", "PREV-EX", "PREV-WT", "", "", "LAST", "", ""],
    ]);
    const range = SHEET.getRange(2, COL["Created Health IDs"]);
    range.setValue("[]");
    ok(onEditMarkDirty({ range }) === false);
    eq(cell("Exercise Synced At"), "PREV-EX", "stamp untouched");
    eq(cell("Exercises Last Edited At"), "LAST", "edit timestamp not advanced");
    ok(PROPS.getProperty("pendingDirty") === null, "no pending flag");
  });

  t("a Date typed on a row with nothing recorded marks nothing", () => {
    reset([["2026-01-15", "185", "135x5", "EX", "WT", "", "", "", "", ""]]);
    const marked = onEditMarkDirty({ range: SHEET.getRange(2, COL.Date) });
    ok(marked === false, "returns false");
    eq(cell("Exercise Synced At"), "EX");
    eq(cell("Weight Synced At"), "WT");
    ok(PROPS.getProperty("pendingDirty") === null, "no pending flag");
  });

  // [recorded ids, exercise stamp and weight stamp afterwards]
  [
    [[EX_A], "", "WT"],
    [[WT_A], "EX", ""],
    [[EX_A, WT_A], "", ""],
  ].forEach(([ids, exerciseStamp, weightStamp]) => {
    t(
      `a Date edit marks the phases recorded in ${ids.length} id(s): ${ids}`,
      () => {
        const json = JSON.stringify(ids);
        reset([
          [
            "2026-01-15",
            "185",
            "135x5",
            "EX",
            "WT",
            json,
            "F",
            "L",
            "W",
            "",
            "T",
          ],
        ]);
        const marked = onEditMarkDirty({ range: SHEET.getRange(2, COL.Date) });
        ok(marked === true, "returns true");
        eq(cell("Exercise Synced At"), exerciseStamp);
        eq(cell("Weight Synced At"), weightStamp);
        eq(cell("Exercise First Edited At"), "F");
        eq(cell("Exercises Last Edited At"), "L");
        eq(cell("Weight Edited At"), "W");
        eq(cell("Exercise Edit Times"), "T");
        ok(PROPS.getProperty("pendingDirty") !== null, "pending flag set");
      },
    );
  });

  t("a Date paste marks each row that has a datapoint", () => {
    const stamps = (id) => [
      "2026-01-15",
      "",
      "",
      "EX",
      "WT",
      id,
      "",
      "",
      "",
      "",
    ];
    reset([
      stamps(JSON.stringify([EX_A])),
      stamps(""),
      stamps(JSON.stringify([WT_A])),
      stamps(JSON.stringify([EX_A])),
    ]);
    SHEET.getRange(5, COL.Date).setValue("");
    onEditMarkDirty({ range: SHEET.getRange(2, COL.Date, 4, 1) });
    eq(
      SHEET.getRange(2, COL["Exercise Synced At"], 4, 2).getValues(),
      [
        ["", "WT"],
        ["EX", "WT"],
        ["EX", ""],
        ["EX", "WT"],
      ],
      "the row whose Date is blank is not marked",
    );
  });

  t("onEditMarkDirty ignores edits on a different sheet", () => {
    reset([["2026-01-15", "185", "", "", "PREV-WT", "", "", "", "", ""]]);
    // The same cell on another tab, holding content that would mark row 2.
    H.otherSheet._setGrid([
      HEADERS.slice(),
      ["2026-01-15", "186", "", "", "", "", "", "", "", "", ""],
    ]);
    const range = H.otherSheet.getRange(2, COL.Weight);
    ok(onEditMarkDirty({ range }) === false, "returns false for another tab");
    eq(cell("Weight Synced At"), "PREV-WT", "stamp untouched");
    ok(PROPS.getProperty("pendingDirty") === null, "no pending flag");
  });

  // A multi-row edit is not uniform. Pasting a block whose content sits in its
  // first row leaves the rest of the range empty, and those rows must be left
  // alone: clearing their Synced At forces a needless re-sync, and overwriting
  // their Exercises Last Edited At inflates the recorded endTime of a row the
  // user never touched (up to the 2h cap, for a row still on its own date).
  t(
    "onEditMarkDirty marks only the rows that had content, not the whole range",
    () => {
      reset([
        [
          "2026-01-15",
          "",
          "",
          "PREV-EX",
          "PREV-WT",
          "",
          "FIRST-2",
          "LAST-2",
          "",
          "",
        ],
        [
          "2026-01-16",
          "",
          "",
          "PREV-EX",
          "PREV-WT",
          "",
          "FIRST-3",
          "LAST-3",
          "",
          "",
        ],
        [
          "2026-01-17",
          "",
          "",
          "PREV-EX",
          "PREV-WT",
          "",
          "FIRST-4",
          "LAST-4",
          "",
          "",
        ],
      ]);
      SHEET.getRange(2, COL.Bench).setValue("135x5"); // only row 2 gets content
      ok(
        onEditMarkDirty({ range: SHEET.getRange(2, COL.Bench, 3, 1) }) === true,
        "marked",
      );
      eq(
        SHEET.getRange(2, COL["Exercise Synced At"]).getValue(),
        "",
        "row 2 dirtied",
      );
      ok(
        SHEET.getRange(2, COL["Exercises Last Edited At"]).getValue() !==
          "LAST-2",
        "row 2 advanced",
      );
      for (const r of [3, 4]) {
        eq(
          SHEET.getRange(r, COL["Exercise Synced At"]).getValue(),
          "PREV-EX",
          `row ${r} stayed synced`,
        );
        eq(
          SHEET.getRange(r, COL["Exercises Last Edited At"]).getValue(),
          `LAST-${r}`,
          `row ${r} kept its real last-edit time`,
        );
        eq(
          SHEET.getRange(r, COL["Exercise First Edited At"]).getValue(),
          `FIRST-${r}`,
          `row ${r} kept its interval anchor`,
        );
      }
    },
  );

  // The marked rows need not be contiguous: pasting a block with a blank middle
  // row leaves a gap. The marker write reads the spanned block in one call, so
  // the rows inside the span that are NOT marked have to be written back
  // unchanged rather than swept up with their neighbours.
  t(
    "onEditMarkDirty leaves an unmarked row sitting between two marked ones alone",
    () => {
      reset([
        [
          "2026-01-15",
          "",
          "",
          "PREV-EX",
          "PREV-WT",
          "",
          "FIRST-2",
          "LAST-2",
          "",
          "",
        ],
        [
          "2026-01-16",
          "",
          "",
          "PREV-EX",
          "PREV-WT",
          "",
          "FIRST-3",
          "LAST-3",
          "",
          "",
        ],
        [
          "2026-01-17",
          "",
          "",
          "PREV-EX",
          "PREV-WT",
          "",
          "FIRST-4",
          "LAST-4",
          "",
          "",
        ],
      ]);
      SHEET.getRange(2, COL.Bench).setValue("135x5"); // row 3 deliberately left blank
      SHEET.getRange(4, COL.Bench).setValue("225x5");
      ok(
        onEditMarkDirty({ range: SHEET.getRange(2, COL.Bench, 3, 1) }) === true,
        "marked",
      );
      eq(
        SHEET.getRange(2, COL["Exercise Synced At"]).getValue(),
        "",
        "row 2 dirtied",
      );
      eq(
        SHEET.getRange(4, COL["Exercise Synced At"]).getValue(),
        "",
        "row 4 dirtied",
      );
      eq(
        SHEET.getRange(3, COL["Exercise Synced At"]).getValue(),
        "PREV-EX",
        "the gap row stayed synced",
      );
      eq(
        SHEET.getRange(3, COL["Exercises Last Edited At"]).getValue(),
        "LAST-3",
        "gap row kept its last-edit time",
      );
      eq(
        SHEET.getRange(3, COL["Exercise First Edited At"]).getValue(),
        "FIRST-3",
        "gap row kept its anchor",
      );
    },
  );

  t("onEditMarkDirty marks only the rows whose bodyweight changed", () => {
    reset([
      ["2026-01-15", "", "", "PREV-EX", "PREV-WT", "", "", "", "WEDIT-2", ""],
      ["2026-01-16", "", "", "PREV-EX", "PREV-WT", "", "", "", "WEDIT-3", ""],
    ]);
    SHEET.getRange(3, COL.Weight).setValue("186"); // only row 3 gets content
    ok(
      onEditMarkDirty({ range: SHEET.getRange(2, COL.Weight, 2, 1) }) === true,
      "marked",
    );
    eq(
      SHEET.getRange(3, COL["Weight Synced At"]).getValue(),
      "",
      "row 3 dirtied",
    );
    ok(
      SHEET.getRange(3, COL["Weight Edited At"]).getValue() !== "WEDIT-3",
      "row 3 advanced",
    );
    eq(
      SHEET.getRange(2, COL["Weight Synced At"]).getValue(),
      "PREV-WT",
      "row 2 stayed synced",
    );
    eq(
      SHEET.getRange(2, COL["Weight Edited At"]).getValue(),
      "WEDIT-2",
      "row 2 kept its edit time",
    );
  });

  // The two phases are marked independently within one range: a row that only
  // had a bodyweight change must not get exercise markers, and vice versa.
  t(
    "onEditMarkDirty keeps the two phases on their own rows within one range",
    () => {
      reset([
        [
          "2026-01-15",
          "",
          "",
          "PREV-EX",
          "PREV-WT",
          "",
          "",
          "LAST-2",
          "WEDIT-2",
          "",
        ],
        [
          "2026-01-16",
          "",
          "",
          "PREV-EX",
          "PREV-WT",
          "",
          "",
          "LAST-3",
          "WEDIT-3",
          "",
        ],
      ]);
      SHEET.getRange(2, COL.Weight).setValue("186"); // row 2: weight only
      SHEET.getRange(3, COL.Bench).setValue("135x5"); // row 3: exercise only
      ok(
        onEditMarkDirty({ range: SHEET.getRange(2, COL.Weight, 2, 2) }) ===
          true,
        "marked",
      );
      eq(
        SHEET.getRange(2, COL["Weight Synced At"]).getValue(),
        "",
        "row 2 weight dirtied",
      );
      eq(
        SHEET.getRange(2, COL["Exercise Synced At"]).getValue(),
        "PREV-EX",
        "row 2 exercise untouched",
      );
      eq(
        SHEET.getRange(2, COL["Exercises Last Edited At"]).getValue(),
        "LAST-2",
        "row 2 exercise time kept",
      );
      eq(
        SHEET.getRange(3, COL["Exercise Synced At"]).getValue(),
        "",
        "row 3 exercise dirtied",
      );
      eq(
        SHEET.getRange(3, COL["Weight Synced At"]).getValue(),
        "PREV-WT",
        "row 3 weight untouched",
      );
      eq(
        SHEET.getRange(3, COL["Weight Edited At"]).getValue(),
        "WEDIT-3",
        "row 3 weight time kept",
      );
    },
  );

  t(
    "onEditMarkDirty keeps Exercise First Edited At sticky but advances Exercises Last Edited At",
    () => {
      reset([
        [
          "2026-01-15",
          "",
          "135x5",
          "",
          "",
          "",
          "STICKY-FIRST",
          "OLD-LAST",
          "",
          "",
        ],
      ]);
      onEditMarkDirty({ range: SHEET.getRange(2, COL.Bench) });
      eq(
        cell("Exercise First Edited At"),
        "STICKY-FIRST",
        "first edited stays sticky",
      );
      ok(
        cell("Exercises Last Edited At") !== "OLD-LAST",
        "last edited advanced",
      );
    },
  );

  // A multi-cell range must never take the single-cell clear path. Apps Script
  // only supplies e.oldValue for single-cell edits, so the oldValue test alone
  // happens to be enough today; the singleCell conjunction is what keeps that
  // true if the platform ever starts reporting an oldValue for a range. The
  // consequence of losing it is a paste being read as a clear, which deletes
  // datapoints.
  t(
    "a multi-cell range carrying an oldValue is not read as a cleared cell",
    () => {
      // Weight and Bench both blank, as they would be right after a two-cell
      // clear, with an oldValue the platform does not actually supply for a range.
      reset([["2026-01-15", "", "", "SYNC", "SYNC", "[]", "", "", "", ""]]);
      const marked = onEditMarkDirty({
        oldValue: "135x5",
        range: SHEET.getRange(2, COL.Weight, 1, 2),
      });
      ok(marked === false, "a blank multi-cell range marks nothing");
      eq(cell("Exercise Synced At"), "SYNC", "exercise stamp untouched");
      eq(cell("Weight Synced At"), "SYNC", "weight stamp untouched");
    },
  );

  t("an edit toasts the column and entry it could not read", () => {
    reset([
      ["2026-01-15", "1850", "135x5x3, 145x3x", "", "", "", "", "", "", "", ""],
    ]);
    onEditMarkDirty({ range: SHEET.getRange(2, COL.Bench) });
    onEditMarkDirty({ range: SHEET.getRange(2, COL.Weight) });
    eq(TOASTS, [
      'Could not read, so not synced: Bench "145x3x" in row 2.',
      'Could not read, so not synced: Weight "1850" in row 2 (expected 50-499 lb).',
    ]);
  });

  t("an edit with readable entries shows no toast", () => {
    reset([
      ["2026-01-15", "185", "135x0, 135x5x0", "", "", "", "", "", "", "", ""],
    ]);
    onEditMarkDirty({ range: SHEET.getRange(2, COL.Weight, 1, 2) });
    eq(TOASTS, []);
  });
}
