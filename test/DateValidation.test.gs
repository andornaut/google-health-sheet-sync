function runDateValidationTests() {
  reportTestSuite_("DateValidation");
}

function dateValidationTests_({
  COL,
  NO_FOREIGN,
  PROPS,
  SHEET,
  TOASTS,
  cell,
  eq,
  ok,
  reset,
  t,
  withStubs,
}) {
  // findRowDateViolation_: trigger-entry date validation (increasing order,
  // no duplicate dates, year within [MIN_ROW_DATE_YEAR, MAX_ROW_DATE_YEAR]).
  // UTC noon keeps the civil date stable in the test time zone.
  const vDate = (y, m, d) => new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  const vRow = (rowNum, date) => ({ date, rowNum });

  t("findRowDateViolation_ empty rows -> null", () =>
    eq(findRowDateViolation_([]), null),
  );
  t("findRowDateViolation_ increasing in-range dates -> null", () =>
    eq(
      findRowDateViolation_([
        vRow(2, vDate(2025, 1, 1)),
        vRow(3, vDate(2026, 6, 1)),
        vRow(4, vDate(2049, 12, 31)),
      ]),
      null,
    ),
  );
  t("findRowDateViolation_ duplicate date flagged", () => {
    const v = findRowDateViolation_([
      vRow(2, vDate(2026, 1, 15)),
      vRow(3, vDate(2026, 1, 15)),
    ]);
    eq(/rows 2 and 3 share the date 2026-01-15/.test(v), true, v);
  });
  t(
    "findRowDateViolation_ same civil day, different times is a duplicate",
    () => {
      const v = findRowDateViolation_([
        vRow(2, new Date(Date.UTC(2026, 0, 15, 13, 0, 0))),
        vRow(3, new Date(Date.UTC(2026, 0, 15, 20, 0, 0))),
      ]);
      eq(/share the date 2026-01-15/.test(v), true, v);
    },
  );
  t("findRowDateViolation_ decreasing date flagged", () => {
    const v = findRowDateViolation_([
      vRow(2, vDate(2026, 1, 16)),
      vRow(3, vDate(2026, 1, 15)),
    ]);
    eq(
      /row 3 \(2026-01-15\) is dated before row 2 \(2026-01-16\)/.test(v),
      true,
      v,
    );
  });
  t("findRowDateViolation_ year below MIN flagged", () => {
    const v = findRowDateViolation_([vRow(2, vDate(2024, 12, 31))]);
    eq(
      /row 2: date 2024-12-31 is outside the allowed years 2025-2049/.test(v),
      true,
      v,
    );
  });
  t("findRowDateViolation_ year above MAX flagged", () => {
    const v = findRowDateViolation_([vRow(2, vDate(2050, 1, 1))]);
    eq(/outside the allowed years/.test(v), true, v);
  });

  // ---- trigger-entry date validation --------------------------------------

  t(
    "syncOnEdit throws on a date validation violation (uncaught -> owner email)",
    () => {
      reset([
        ["2026-01-15", "", "135x5", "", "", "", "", "", "", ""],
        ["2026-01-15", "", "225x5", "", "", "", "", "", "", ""], // duplicate date
      ]);
      let thrown = null;
      try {
        syncOnEdit({ range: SHEET.getRange(2, COL.Bench) });
      } catch (err) {
        thrown = err;
      }
      ok(thrown !== null, "throws out of syncOnEdit");
      ok(
        TOASTS.length === 1 && TOASTS[0].indexOf("share the date") !== -1,
        `toast names the violation: ${TOASTS}`,
      );
      ok(
        String(thrown).indexOf("date validation failed") !== -1,
        `message names the validation: ${thrown}`,
      );
    },
  );

  t(
    "an edit made while the dates are invalid syncs once they are fixed",
    () => {
      const wName = "users/me/dataTypes/weight/dataPoints/W1";
      reset([
        ["2026-01-15", "185", "", "SYNC", "SYNC", "", "", "", "", ""],
        ["2026-01-15", "186", "", "SYNC", "SYNC", "", "", "", "", ""], // duplicate date
      ]);
      const created = [];
      withStubs(
        Object.assign({}, NO_FOREIGN, {
          createWeightAt: () => {
            created.push(1);
            return wName;
          },
        }),
        () => {
          try {
            syncOnEdit({ range: SHEET.getRange(2, COL.Weight) });
          } catch {
            /* the violation alarm, asserted above */
          }
          eq(created.length, 0, "nothing sent while the dates are invalid");
          ok(cell("Weight Edited At") !== "", "edit time recorded");
          SHEET.getRange(2, COL.Date).setValue("2026-01-14");
          flushPending();
        },
      );
      eq(created.length, 1, "the poll sent the edit after the fix");
      eq(cell("Created Health IDs"), JSON.stringify([wName]));
    },
  );

  t(
    "flushPending logs and skips (no throw) on a date validation violation",
    () => {
      reset([
        ["2026-01-16", "185", "", "SYNC", "", "", "", "", "", ""],
        ["2026-01-15", "186", "", "SYNC", "", "", "", "", "", ""], // out of order
      ]);
      PROPS.setProperty("pendingDirty", "GEN1");
      const calls = [];
      withStubs(
        Object.assign({}, NO_FOREIGN, {
          createWeightAt: () => {
            calls.push("create");
            return "users/me/dataTypes/weight/dataPoints/W1";
          },
        }),
        () => flushPending(),
      );
      eq(calls, [], "no sync work attempted");
      eq(
        PROPS.getProperty("pendingDirty"),
        "GEN1",
        "dirty flag left so the backlog syncs after the fix",
      );
    },
  );

  t("backstop skips on a date validation violation", () => {
    reset([["2024-06-01", "", "135x5x3", "SYNC", "", "", "", "", "", ""]]); // year below MIN
    withStubs(
      { listSessionsOnDate: () => [], listWeightOnDate: () => [] },
      () => backstop(),
    );
    eq(cell("Exercise Synced At"), "SYNC", "row not re-dirtied");
    ok(PROPS.getProperty("pendingDirty") === null, "no pending flag");
  });

  t(
    "manual resyncAllRows toasts and aborts on a date validation violation",
    () => {
      reset([
        ["2026-01-15", "", "135x5", "SYNC", "SYNC", "", "", "", "", ""],
        ["2026-01-15", "", "225x5", "SYNC", "SYNC", "", "", "", "", ""], // duplicate date
      ]);
      withStubs(NO_FOREIGN, () => resyncAllRows());
      eq(cell("Exercise Synced At"), "SYNC", "stamps not cleared");
      eq(cell("Weight Synced At"), "SYNC", "weight stamps not cleared");
      ok(PROPS.getProperty("pendingDirty") === null, "no pending flag");
      ok(
        TOASTS.length === 1 &&
          TOASTS[0].indexOf("Date validation failed") !== -1,
        `surfaced the violation to the user: ${JSON.stringify(TOASTS)}`,
      );
    },
  );
}
