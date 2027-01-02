function runParserTests() {
  reportTestSuite_("Parser");
}

function parserTests_({ eq, t }) {
  t("empty cell -> []", () => eq(parseExerciseCell(""), []));
  t("null cell -> []", () => eq(parseExerciseCell(null), []));
  t('single weight "135" (reps/sets unknown)', () =>
    eq(parseExerciseCell("135"), [
      { assisted: false, reps: null, sets: null, weight: 135 },
    ]),
  );
  t('weight x reps "135x5" (sets unknown)', () =>
    eq(parseExerciseCell("135x5"), [
      { assisted: false, reps: 5, sets: null, weight: 135 },
    ]),
  );
  t('weight x reps x sets "135x5x3"', () =>
    eq(parseExerciseCell("135x5x3"), [
      { assisted: false, reps: 5, sets: 3, weight: 135 },
    ]),
  );
  t("assisted suffix, on every entry of a cell", () =>
    eq(parseExerciseCell("125x10x2*, 175x8 *"), [
      { assisted: true, reps: 10, sets: 2, weight: 125 },
      { assisted: true, reps: 8, sets: null, weight: 175 },
    ]),
  );
  t("an assisted suffix does not complete an unfinished entry", () =>
    eq(unreadableEntries_("135x5x*, *, 135*5"), ["135x5x*", "*", "135*5"]),
  );
  t('assisted prefix "*135x5x3"', () =>
    eq(parseExerciseCell("*135x5x3"), [
      { assisted: true, reps: 5, sets: 3, weight: 135 },
    ]),
  );
  t("mixed comma + newline", () =>
    eq(parseExerciseCell("135x5x3, 145x3x2\n*155x1"), [
      { assisted: false, reps: 5, sets: 3, weight: 135 },
      { assisted: false, reps: 3, sets: 2, weight: 145 },
      { assisted: true, reps: 1, sets: null, weight: 155 },
    ]),
  );
  t('whitespace tolerance "  135 x 5 x 3  "', () =>
    eq(parseExerciseCell("  135 x 5 x 3  "), [
      { assisted: false, reps: 5, sets: 3, weight: 135 },
    ]),
  );
  t('uppercase X "135X5X3"', () =>
    eq(parseExerciseCell("135X5X3"), [
      { assisted: false, reps: 5, sets: 3, weight: 135 },
    ]),
  );
  t("junk line skipped", () =>
    eq(parseExerciseCell("garbage\n135x5"), [
      { assisted: false, reps: 5, sets: null, weight: 135 },
    ]),
  );
  // Zero reps means not performed and is dropped; zero sets is a start-only
  // marker and is retained (the notes layer suppresses it).
  t("zero-reps dropped, zero-sets retained, valid kept", () =>
    eq(parseExerciseCell("135x5x3, 90x6x0, 95x0"), [
      { assisted: false, reps: 5, sets: 3, weight: 135 },
      { assisted: false, reps: 6, sets: 0, weight: 90 },
    ]),
  );
  // A multi-segment entry is what separates "any value is invalid" from "every
  // value is invalid": with a single number the two agree, so these are the only
  // cases that pin the rejection to ANY negative rather than all of them.
  t('negative weight rejected in a multi-segment entry "-135x5"', () =>
    eq(parseExerciseCell("-135x5"), []),
  );
  t('negative reps rejected "135x-2"', () =>
    eq(parseExerciseCell("135x-2"), []),
  );
  t('negative sets rejected "135x5x-3"', () =>
    eq(parseExerciseCell("135x5x-3"), []),
  );
  // The integer rule is deliberately asymmetric: reps and sets are counts,
  // weight is a measurement, and 2.5 lb plate/dumbbell increments are real.
  t('decimal weight accepted "137.5x5"', () =>
    eq(parseExerciseCell("137.5x5"), [
      { assisted: false, reps: 5, sets: null, weight: 137.5 },
    ]),
  );
  t('decimal reps rejected "135x5.5"', () =>
    eq(parseExerciseCell("135x5.5"), []),
  );
  t('decimal sets rejected "135x5x2.5"', () =>
    eq(parseExerciseCell("135x5x2.5"), []),
  );
  t('too many x segments rejected "135x5x3x2"', () =>
    eq(parseExerciseCell("135x5x3x2"), []),
  );
  // The empty part a trailing separator leaves behind must be skipped: parsed,
  // it is Number("") = 0, a zero-weight entry that reaches the notes.
  t('trailing separator "135x5x3," yields no zero-weight entry', () =>
    eq(parseExerciseCell("135x5x3,"), [
      { assisted: false, reps: 5, sets: 3, weight: 135 },
    ]),
  );
  // An empty x-segment is a typo, not grammar: Number("") is 0, which would
  // silently turn "135x" into the explicit not-performed form ("135x0") and
  // "135x5x" into the zero-set start marker ("135x5x0"). Both must be rejected
  // as unparseable instead of reinterpreted.
  t('empty x-segments rejected: "135x", "x5", "135x5x"', () => {
    eq(parseExerciseCell("135x"), []);
    eq(parseExerciseCell("x5"), []);
    eq(parseExerciseCell("135x5x"), []);
  });
  t('semicolon-separated cell "95x5x2;85x5x5"', () =>
    eq(parseExerciseCell("95x5x2;85x5x5"), [
      { assisted: false, reps: 5, sets: 2, weight: 95 },
      { assisted: false, reps: 5, sets: 5, weight: 85 },
    ]),
  );

  t('bodyweight parse "185.4"', () => eq(parseBodyweight("185.4"), 185.4));
  t("bodyweight empty -> null", () => eq(parseBodyweight(""), null));
  t("bodyweight junk -> null", () => eq(parseBodyweight("heavy"), null));
  t('bodyweight at cap "499" -> 499', () => eq(parseBodyweight("499"), 499));
  t('bodyweight above cap "500" -> null', () =>
    eq(parseBodyweight("500"), null),
  );
  t('bodyweight at floor "50" -> 50', () => eq(parseBodyweight("50"), 50));
  t('bodyweight below floor "49" -> null', () =>
    eq(parseBodyweight("49"), null),
  );
}
