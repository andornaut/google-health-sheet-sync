function runFormatTests() {
  reportTestSuite_("Format");
}

function formatTests_({ eq, t }) {
  t("formatEntryNote_ single set", () =>
    eq(
      formatEntryNote_("Bench press", {
        assisted: false,
        reps: 5,
        sets: 1,
        weight: 135,
      }),
      "Bench press, 135 lbs, 1 set of 5",
    ),
  );
  t("formatEntryNote_ assisted suffix", () =>
    eq(
      formatEntryNote_("Pull up", {
        assisted: true,
        reps: 5,
        sets: 3,
        weight: 25,
      }),
      "Pull up, 25 lbs, 3 sets of 5 (assisted)",
    ),
  );
  t("formatEntryNote_ decimal weight", () =>
    eq(
      formatEntryNote_("Lateral raise", {
        assisted: false,
        reps: 10,
        sets: 3,
        weight: 22.5,
      }),
      "Lateral raise, 22.5 lbs, 3 sets of 10",
    ),
  );
  t("formatEntryNote_ weight + reps (sets unknown)", () =>
    eq(
      formatEntryNote_("Bench press", {
        assisted: false,
        reps: 5,
        sets: null,
        weight: 135,
      }),
      "Bench press, 135 lbs, 5 reps",
    ),
  );
  t("formatEntryNote_ weight + 1 rep (sets unknown)", () =>
    eq(
      formatEntryNote_("Bench press", {
        assisted: false,
        reps: 1,
        sets: null,
        weight: 225,
      }),
      "Bench press, 225 lbs, 1 rep",
    ),
  );
  t("formatEntryNote_ weight only + assisted", () =>
    eq(
      formatEntryNote_("Pull up", {
        assisted: true,
        reps: null,
        sets: null,
        weight: 25,
      }),
      "Pull up, 25 lbs (assisted)",
    ),
  );

  // Commas are the field delimiter WITHIN an entry, so the period that ends
  // each line is what keeps entry boundaries readable, and the duration has to
  // stand on its own line: glued on as ", 45 minute session" it reads as one
  // more attribute of the last exercise.
  t(
    "buildNotes one period-terminated line per entry, duration on its own line",
    () => {
      const notes = buildNotes(45 * 60 * 1000, [
        {
          entries: [
            { assisted: false, reps: 5, sets: 3, weight: 135 },
            { assisted: false, reps: 3, sets: 2, weight: 145 },
          ],
          name: "Bench press",
        },
        {
          entries: [{ assisted: false, reps: 5, sets: 3, weight: 225 }],
          name: "Squat",
        },
      ]);
      eq(
        notes,
        "Bench press, 135 lbs, 3 sets of 5.\n" +
          "Bench press, 145 lbs, 2 sets of 3.\n" +
          "Squat, 225 lbs, 3 sets of 5.\n" +
          "45 minute session.",
      );
    },
  );

  t("buildNotes suppresses zero-set entries (start-only markers)", () => {
    const notes = buildNotes(10 * 60 * 1000, [
      {
        entries: [
          { assisted: false, reps: 5, sets: 0, weight: 200 },
          { assisted: false, reps: 5, sets: 2, weight: 200 },
        ],
        name: "Bench press",
      },
    ]);
    eq(notes, "Bench press, 200 lbs, 2 sets of 5.\n10 minute session.");
  });

  t(
    "buildNotes with only zero-set entries -> just the session sentence",
    () => {
      const notes = buildNotes(10 * 60 * 1000, [
        {
          entries: [{ assisted: false, reps: 5, sets: 0, weight: 200 }],
          name: "Bench press",
        },
      ]);
      eq(notes, "10 minute session.");
    },
  );

  const oneSet = [
    {
      entries: [{ assisted: false, reps: 5, sets: 5, weight: 190 }],
      name: "Bench press",
    },
  ];
  // 90s is 1.5 minutes: rounded it reads "2 minute session", truncated "1".
  t("buildNotes rounds the session duration to the nearest minute", () =>
    eq(
      buildNotes(90 * 1000, oneSet),
      "Bench press, 190 lbs, 5 sets of 5.\n2 minute session.",
    ),
  );
  t("buildNotes keeps the session line at one minute", () =>
    eq(buildNotes(60000, []), "1 minute session."),
  );
  t("buildNotes omits the session line when the duration rounds to zero", () =>
    eq(buildNotes(29 * 1000, oneSet), "Bench press, 190 lbs, 5 sets of 5."),
  );

  t("hasSendableExercises_ true when mixed zero-set and real", () =>
    eq(
      hasSendableExercises_([
        {
          entries: [
            { assisted: false, reps: 5, sets: 0, weight: 200 },
            { assisted: false, reps: 5, sets: 2, weight: 200 },
          ],
          name: "Bench",
        },
      ]),
      true,
    ),
  );
}
