function runCivilTimeTests() {
  reportTestSuite_("CivilTime");
}

function civilTimeTests_({ EST, eq, t }) {
  // DST behavior for America/Toronto in 2026:
  //   Spring forward: Mar 8, 02:00 EST -> 03:00 EDT  (clocks jump forward)
  //   Fall back:      Nov 1, 02:00 EDT -> 01:00 EST  (clocks jump back)
  const TORONTO = "America/Toronto";
  const EDT = -4 * 3600;

  // [time, recorded offset, day]. 02:00Z on the 15th is the 14th in Toronto.
  [
    ["2026-01-15T02:00:00Z", "-18000s", "2026-01-14"],
    ["2026-01-15T02:00:00Z", "0s", "2026-01-15"],
    ["2026-01-14T23:00:00Z", "32400s", "2026-01-15"],
    ["2026-01-15T02:00:00Z", undefined, "2026-01-14"],
    ["not a time", "0s", null],
    [undefined, "0s", null],
  ].forEach(([time, offset, day]) => {
    t(`recordedDay_ ${time} at ${offset} -> ${day}`, () =>
      eq(recordedDay_(time, offset), day),
    );
  });

  t("localCivilToUtcMs_ winter EST (Jan)", () => {
    const r = localCivilToUtcMs_(TORONTO, 2026, 1, 15, 12, 0);
    eq(r.offsetSeconds, EST);
    eq(r.utcMs, Date.UTC(2026, 0, 15, 17, 0, 0));
  });
  t("localCivilToUtcMs_ summer EDT (Jul)", () => {
    const r = localCivilToUtcMs_(TORONTO, 2026, 7, 15, 12, 0);
    eq(r.offsetSeconds, EDT);
    eq(r.utcMs, Date.UTC(2026, 6, 15, 16, 0, 0));
  });
  // Only a civil time whose first-pass offset differs from the offset at the
  // resolved instant takes the correction path, so the two post-cutover cases
  // are the DST coverage; a pre-cutover or next-day time resolves exactly like
  // any other winter or summer time.
  t(
    "localCivilToUtcMs_ spring-forward day post-cutover (Mar 8 03:00 = EDT)",
    () => {
      const r = localCivilToUtcMs_(TORONTO, 2026, 3, 8, 3, 0);
      eq(r.offsetSeconds, EDT);
      eq(r.utcMs, Date.UTC(2026, 2, 8, 7, 0, 0));
    },
  );
  t("localCivilToUtcMs_ fall-back day post-cutover (Nov 1 03:00 = EST)", () => {
    const r = localCivilToUtcMs_(TORONTO, 2026, 11, 1, 3, 0);
    eq(r.offsetSeconds, EST);
    eq(r.utcMs, Date.UTC(2026, 10, 1, 8, 0, 0));
  });

  // A half-hour zone is the only thing that exercises the minutes term; EST,
  // EDT and GMT are all whole hours, so the mins arithmetic could be dropped
  // entirely and every other offset test would still pass.
  t("getTzOffsetSeconds_ half-hour zone keeps the minutes", () =>
    eq(
      getTzOffsetSeconds_("Asia/Kolkata", new Date(Date.UTC(2026, 0, 15))),
      5 * 3600 + 30 * 60,
    ),
  );
  t("getTzOffsetSeconds_ negative half-hour zone", () =>
    eq(
      getTzOffsetSeconds_("America/St_Johns", new Date(Date.UTC(2026, 0, 15))),
      -(3 * 3600 + 30 * 60),
    ),
  );

  // DST fall-back gives Toronto a 25-hour day (2026-11-01): stepping raw 24h
  // intervals back from that evening lands two steps on the same civil date
  // and silently drops the oldest day from a lookback. Noon-anchoring is what
  // keeps the sequence one-per-day.
  t("recentCivilDates_ spans a DST fall-back without repeating a day", () => {
    // 2026-11-01 23:30 EST (the fall-back day itself, after the transition).
    const nowMs = Date.UTC(2026, 10, 2, 4, 30, 0);
    eq(
      recentCivilDates_(nowMs, 2).map((d) => ymd(d)),
      ["2026-11-01", "2026-10-31"],
    );
  });
  t("recentCivilDates_ ordinary days, newest first", () =>
    eq(
      recentCivilDates_(Date.UTC(2026, 0, 15, 17, 0, 0), 3).map((d) => ymd(d)),
      ["2026-01-15", "2026-01-14", "2026-01-13"],
    ),
  );
}
