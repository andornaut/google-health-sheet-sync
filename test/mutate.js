// Mutation check for the test suite itself: `npm run mutate`.
//
// Every entry below undoes one decision the code makes on purpose, and the
// suite is expected to FAIL for each. A mutation that survives means no test
// pins that decision, so a later change could undo it against a green suite.
//
// When a review or a bug turns up a decision worth keeping, add the mutation
// that undoes it here, in the same commit as the test that catches it. `name`
// is the decision stated as its undoing.
//
// `find` must match the source EXACTLY and exactly once. A pattern that does
// not is a hard error, not a skip: the code moved, and re-anchoring the entry
// is the moment to check that the decision still holds.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

// Mutates a copy, so an interrupted run cannot leave a mutated source in the
// checkout for `npm run deploy` to push.
const root = fs.mkdtempSync(path.join(os.tmpdir(), "mutate-"));
["src", "test"].forEach((dir) => {
  fs.cpSync(path.join(__dirname, "..", dir), path.join(root, dir), {
    recursive: true,
  });
});
process.on("exit", () => fs.rmSync(root, { force: true, recursive: true }));

const MUTATIONS = [
  // ---- Parser / notes -----------------------------------------------------
  {
    // ANY invalid value rejects the line, not just all of them. A single-number
    // cell cannot tell the two apart, so only a multi-segment entry catches it.
    file: "Parser.gs",
    name: "a line is rejected only when EVERY value is invalid",
    find: "  if (nums.some((n) => !Number.isFinite(n) || n < 0)) {",
    replace: "  if (nums.every((n) => !Number.isFinite(n) || n < 0)) {",
  },
  {
    file: "Parser.gs",
    name: "an assisted mark after the entry makes it unreadable",
    find: '  if (body.endsWith("*")) {',
    replace: "  if (false) {",
  },
  {
    // Without the rejection, "135x5x" parses as the zero-set start marker.
    file: "Parser.gs",
    name: "an empty x-segment is coerced to 0 instead of rejected",
    find: '  if (parts.some((p) => p === "")) {',
    replace: "  if (false) {",
  },
  {
    file: "Format.gs",
    name: "a one-minute session loses its duration line",
    find: "  if (minutes > 0) {",
    replace: "  if (minutes > 1) {",
  },
  {
    file: "Parser.gs",
    name: "zero-rep entries are kept instead of dropped as not-performed",
    find: "    if (entry.reps === 0) {",
    replace: "    if (false) {",
  },
  {
    file: "Parser.gs",
    name: "bodyweight plausibility floor removed",
    find: "  if (n < MIN_BODYWEIGHT_LB) {",
    replace: "  if (false) {",
  },
  {
    file: "Parser.gs",
    name: "bodyweight plausibility cap removed",
    find: "  if (n > MAX_BODYWEIGHT_LB) {",
    replace: "  if (false) {",
  },
  {
    file: "Parser.gs",
    name: "a fractional set count is accepted",
    find: "  if (sets !== null && !Number.isInteger(sets)) {",
    replace: "  if (sets !== null && false) {",
  },
  {
    // The asymmetry is the decision: counts are integers, weight is not.
    file: "Parser.gs",
    name: "a fractional weight is rejected like a fractional count",
    find: "  const weight = nums[0];",
    replace:
      "  const weight = nums[0];\n" +
      "  if (!Number.isInteger(weight)) {\n" +
      "    return null;\n" +
      "  }",
  },
  {
    file: "Parser.gs",
    name: "a fractional rep count is accepted",
    find: "  if (reps !== null && !Number.isInteger(reps)) {",
    replace: "  if (reps !== null && false) {",
  },
  {
    file: "Parser.gs",
    name: "negative numbers are no longer rejected",
    find: "  if (nums.some((n) => !Number.isFinite(n) || n < 0)) {",
    replace: "  if (nums.some((n) => !Number.isFinite(n))) {",
  },
  {
    // Drops NaN, not just non-positive values: Number("heavy") is NaN, and a
    // leaked NaN reaches the API as weightGrams: null.
    file: "Parser.gs",
    name: "an unparseable bodyweight is no longer rejected as non-finite",
    find: "  if (!Number.isFinite(n)) {",
    replace: "  if (false) {",
  },
  {
    file: "Format.gs",
    name: "zero-set entries are no longer suppressed from the notes",
    find: "      if (!exerciseEntryIsSendable_(entry)) {\n        continue;\n      }",
    replace: "      void entry;",
  },
  {
    file: "Format.gs",
    name: "entry lines are no longer period-terminated",
    find: "      lines.push(`${formatEntryNote_(ex.name, entry)}.`);",
    replace: "      lines.push(formatEntryNote_(ex.name, entry));",
  },
  {
    file: "Format.gs",
    name: "the duration is glued onto the last entry line again",
    find: "    lines.push(`${minutes} minute session.`);",
    replace:
      "    if (lines.length) {\n" +
      "      lines[lines.length - 1] += `, ${minutes} minute session`;\n" +
      "    } else {\n" +
      "      lines.push(`${minutes} minute session`);\n" +
      "    }",
  },
  {
    file: "Format.gs",
    name: "the session duration is truncated instead of rounded",
    find: "  const minutes = Math.round(durationMs / 60000);",
    replace: "  const minutes = Math.floor(durationMs / 60000);",
  },

  // ---- HTTP transport (httpJson_) -----------------------------------------
  {
    file: "HealthApi.gs",
    name: "the 2xx success range no longer stops below 300",
    find: "    if (code >= 200 && code < 300) {",
    replace: "    if (code >= 200 && code <= 300) {",
  },
  {
    file: "HealthApi.gs",
    name: "a 429 is treated as permanent instead of retried",
    find: "      transient = code === 429 || (code >= 500 && code < 600);",
    replace: "      transient = code >= 500 && code < 600;",
  },
  {
    file: "HealthApi.gs",
    name: "5xx responses are treated as permanent instead of retried",
    find: "      transient = code === 429 || (code >= 500 && code < 600);",
    replace: "      transient = code === 429;",
  },
  {
    file: "HealthApi.gs",
    name: "a network fault is treated as permanent instead of retried",
    find: "      lastErr = err;\n      transient = true;",
    replace: "      lastErr = err;\n      transient = false;",
  },
  {
    file: "HealthApi.gs",
    name: "the retry budget is cut from 4 attempts",
    find: "  const maxAttempts = 4;",
    replace: "  const maxAttempts = 3;",
  },
  {
    file: "HealthApi.gs",
    name: "retry backoff is no longer exponential",
    find: "    const backoffMs = 500 * Math.pow(2, attempt);",
    replace: "    const backoffMs = 500;",
  },
  {
    // isNotFoundError_ reads this, and every 404-recovery path keys off it.
    file: "HealthApi.gs",
    name: "the HTTP status is no longer attached to the thrown error",
    find: "    lastErr.statusCode = code;",
    replace: "    lastErr.statusCode = null;",
  },
  {
    file: "HealthApi.gs",
    name: "HTTP error codes throw instead of being read from the response",
    find: "    muteHttpExceptions: true,",
    replace: "    muteHttpExceptions: false,",
  },
  {
    file: "HealthApi.gs",
    name: "a request body is sent even when there is no payload",
    find: "  if (payload !== undefined) {",
    replace: "  if (true) {",
  },
  {
    // The cache-hit path: without this, every request after the first in an
    // execution goes out unauthenticated.
    file: "HealthApi.gs",
    name: "the cached auth headers come back empty",
    find: "  if (cachedAuthHeaders_) {\n    return cachedAuthHeaders_;\n  }",
    replace: "  if (cachedAuthHeaders_) {\n    return null;\n  }",
  },
  {
    file: "HealthApi.gs",
    name: "requests no longer ask for a JSON response",
    find: '    Accept: "application/json",',
    replace: '    Accept: "text/plain",',
  },
  {
    file: "HealthApi.gs",
    name: "request bodies are no longer sent as JSON",
    find: '    contentType: "application/json",',
    replace: '    contentType: "text/plain",',
  },
  {
    file: "HealthApi.gs",
    name: "requests go out without the OAuth authorization header",
    find: "    Authorization: `Bearer ${getHealthAccessToken_()}`,",
    replace: '    Authorization: "",',
  },
  // ---- Health API shaping -------------------------------------------------
  {
    // Feeds weight orphan attribution, which spares a candidate unless its
    // googleWebClientId is ours, so claiming ours for a foreign datapoint makes
    // the backstop delete data we do not own.
    file: "HealthApi.gs",
    name: "listWeightOnDate claims our client id for every datapoint",
    find: "    out.push({\n      googleWebClientId: webClientIdOf_(p),\n",
    replace: '    out.push({\n      googleWebClientId: "ours",\n',
  },
  {
    // Verified against the live API; a wrong member is a 400, not an empty list.
    file: "HealthApi.gs",
    name: "the weight list filter member is wrong",
    find: '    "weight.sample_time.civil_time",',
    replace: '    "weight.sample_timeZZ.civil_time",',
  },
  {
    // Under-listing is silent: orphan reconciliation misses datapoints and
    // foreign matching misses sessions, with no error either way.
    file: "HealthApi.gs",
    name: "paging stops after the first page",
    find: "    pageToken = json.nextPageToken || null;",
    replace: "    pageToken = null;",
  },
  {
    file: "HealthApi.gs",
    name: "deletes are grouped by the wrong name segment",
    find: "    const dataType = m[1];",
    replace: "    const dataType = m[2];",
  },
  {
    file: "HealthApi.gs",
    name: "an unparseable datapoint name is no longer skipped on delete",
    find:
      "    if (!m) {\n" +
      "      console.warn(\n" +
      '        `deleteDataPointsByName: unparseable name "${n}"; skipping.`,\n' +
      "      );\n" +
      "      return;\n" +
      "    }",
    replace: "",
  },
  {
    file: "HealthApi.gs",
    name: "an empty delete list still issues a request",
    find: "  if (!names || names.length === 0) {",
    replace: "  if (false) {",
  },
  {
    // Only a zone off the whole hour (India, Newfoundland) exercises this term.
    file: "CivilTime.gs",
    name: "the timezone offset drops its minutes term",
    find: "  return sign * (hours * 3600 + mins * 60);",
    replace: "  return sign * (hours * 3600);",
  },
  {
    file: "HealthApi.gs",
    name: "patchWeight truncates the gram conversion instead of rounding",
    find:
      "  const grams = Math.round(lbs * GRAMS_PER_LB);\n" +
      "  const payload = {\n" +
      '    dataSource: { recordingMethod: "MANUAL" },\n' +
      "    weight: { sampleTime, weightGrams: grams },",
    replace:
      "  const grams = Math.floor(lbs * GRAMS_PER_LB);\n" +
      "  const payload = {\n" +
      '    dataSource: { recordingMethod: "MANUAL" },\n' +
      "    weight: { sampleTime, weightGrams: grams },",
  },
  {
    file: "HealthApi.gs",
    name: "a create returning no resource name no longer throws (exercise)",
    find:
      "  return createdNameOrThrow_(\n" +
      '    "createExerciseAt",\n' +
      '    httpJson_("POST", url, payload),\n' +
      "  );",
    replace: '  return extractDataPointName_(httpJson_("POST", url, payload));',
  },
  {
    file: "HealthApi.gs",
    name: "a create returning no resource name no longer throws (weight)",
    find: '  return createdNameOrThrow_("createWeightAt", httpJson_("POST", url, payload));',
    replace: '  return extractDataPointName_(httpJson_("POST", url, payload));',
  },
  {
    file: "Config.gs",
    name: "requests are addressed to the wrong Health API base",
    find: 'const HEALTH_API_BASE = "https://health.googleapis.com/v4";',
    replace: 'const HEALTH_API_BASE = "https://health.googleapis.com/v3";',
  },
  {
    file: "Config.gs",
    name: "the pound-to-gram conversion factor is wrong",
    find: "const GRAMS_PER_LB = 453.59237;",
    replace: "const GRAMS_PER_LB = 453.6;",
  },
  {
    file: "HealthApi.gs",
    name: "listStrengthOnDate no longer filters to STRENGTH_TRAINING",
    find: "  return listSessionsOnDate(date).filter(isStrengthSession_);",
    replace: "  return listSessionsOnDate(date);",
  },
  {
    file: "HealthApi.gs",
    name: "patchWeight no longer rewrites the user id to the literal me",
    find:
      "  const url = `${HEALTH_API_BASE}/${toMeName_(name)}`;\n" +
      "  const grams = Math.round(lbs * GRAMS_PER_LB);",
    replace:
      "  const url = `${HEALTH_API_BASE}/${name}`;\n" +
      "  const grams = Math.round(lbs * GRAMS_PER_LB);",
  },
  {
    file: "HealthApi.gs",
    name: "createExerciseAt sends its own activeDuration again",
    find: '      exerciseType: "STRENGTH_TRAINING",\n      interval,',
    replace:
      '      activeDuration: "1800s",\n' +
      '      exerciseType: "STRENGTH_TRAINING",\n' +
      "      interval,",
  },
  {
    file: "HealthApi.gs",
    name: "createExerciseAt sends its own displayName again",
    find: '      exerciseType: "STRENGTH_TRAINING",\n      interval,',
    replace:
      '      displayName: "Strength Training",\n' +
      '      exerciseType: "STRENGTH_TRAINING",\n' +
      "      interval,",
  },
  // ---- Timing resolution --------------------------------------------------
  {
    file: "RowTiming.gs",
    name: "an edit span exactly at MAX no longer counts as spanning the workout",
    find: "  return spanMs <= MAX_EXERCISE_DURATION_MS;",
    replace: "  return spanMs < MAX_EXERCISE_DURATION_MS;",
  },
  {
    file: "RowTiming.gs",
    name: "a foreign match no longer wins over edit/prior timing",
    find: "  if (foreignInterval) {",
    replace: "  if (false && foreignInterval) {",
  },
  {
    file: "SyncRow.gs",
    name: "exerciseUnchanged_ stops comparing startTime",
    find: "  if (new Date(i.startTime).getTime() !== targetStartUtcMs) {\n    return false;\n  }\n",
    replace: "",
  },
  {
    file: "SyncRow.gs",
    name: "exerciseUnchanged_ stops comparing notes",
    find: '  return (ex.notes || "") === (targetNotes || "");',
    replace: "  return true;",
  },
  {
    file: "RowTiming.gs",
    name: "the edit-span test no longer protects a recorded interval",
    find: "  return exerciseEditSpansWorkout_(row) || !priorExercise;",
    replace: "  return true;",
  },
  {
    file: "RowTiming.gs",
    name: "edit-derived duration loses its MIN floor / start-only default",
    find:
      "  return Math.min(\n" +
      "    Math.max(rawDurationMs, MIN_EXERCISE_DURATION_MS),\n" +
      "    MAX_EXERCISE_DURATION_MS,\n" +
      "  );",
    replace: "  return Math.min(rawDurationMs, MAX_EXERCISE_DURATION_MS);",
  },

  // ---- Foreign matching ---------------------------------------------------
  {
    file: "ForeignMatch.gs",
    name: "two rows may borrow the same foreign session",
    find: "        candidates.splice(i, 1);",
    replace: "        void i;",
  },
  {
    file: "ForeignMatch.gs",
    name: "sync-created datapoints are no longer excluded as foreign candidates",
    find: "    if (tracked[c.name] || ourClientIds.has(c.googleWebClientId)) {",
    replace: "    if (ourClientIds.has(c.googleWebClientId)) {",
  },
  {
    file: "ForeignMatch.gs",
    name: "a session aligned to a non-ready row is no longer excluded",
    find: "    if (!readyRowNums[m.rowNum]) {\n      excluded[m.name] = true;\n    }",
    replace: "    void m;",
  },
  {
    // The backstop's matched-row re-review depends on a ready row being able
    // to borrow its own recorded session again.
    file: "ForeignMatch.gs",
    name: "a ready row can no longer re-borrow the session recorded against it",
    find: "    readyRowNums[r.rowNum] = true;",
    replace: "    readyRowNums[r.rowNum] = false;",
  },
  {
    // A window straddling midnight has to probe both civil dates.
    file: "ForeignMatch.gs",
    name: "only the window's start date is probed for foreign sessions",
    find: "    probeDates[ymd(start)] = start;\n    probeDates[ymd(end)] = end;",
    replace: "    probeDates[ymd(start)] = start;",
  },
  {
    file: "ForeignMatch.gs",
    name: "a zero-set-only row may anchor a foreign-match window",
    find: "      (r) => hasSendableExercises_(r.exercises) && exerciseEditIsOnRowDate_(r),",
    replace: "      (r) => exerciseEditIsOnRowDate_(r),",
  },
  {
    file: "ForeignMatch.gs",
    name: "the foreign-match window is no longer clamped to MAX_EXERCISE_DURATION_MS",
    find:
      "  const clampedEndMs =\n" +
      "    startMs +\n" +
      "    capExerciseDurationToMax_(row.exercisesLastEditedAt.getTime() - startMs);",
    replace: "  const clampedEndMs = row.exercisesLastEditedAt.getTime();",
  },

  // ---- Sync pass lifecycle ------------------------------------------------
  {
    file: "SyncPass.gs",
    name: "the row cap no longer bounds the pass",
    find: "    ready.length = MAX_ROWS_PER_SYNC;",
    replace: "    void 0;",
  },
  {
    file: "SyncPass.gs",
    name: "rows are no longer processed newest-first",
    find: "      const dateDiff = b.row.date.getTime() - a.row.date.getTime();",
    replace:
      "      const dateDiff = a.row.date.getTime() - b.row.date.getTime();",
  },
  {
    file: "SyncPass.gs",
    name: "a per-row failure aborts the pass instead of being isolated",
    find:
      "    } catch (err) {\n" +
      "      errors++;\n" +
      "      unexpected.push(`row ${row.rowNum}: ${err}`);",
    replace:
      "    } catch (err) {\n" +
      "      throw err;\n" +
      "      // eslint-disable-next-line no-unreachable\n" +
      "      unexpected.push(`row ${row.rowNum}: ${err}`);",
  },
  {
    file: "SyncPass.gs",
    name: "the summary throw no longer sets the dirty flag",
    find: "    markPendingDirty_();\n    throw new Error(passFailureMessage_(",
    replace: "    throw new Error(passFailureMessage_(",
  },
  {
    file: "SyncPass.gs",
    name: "the summary throw drops the deferred count",
    find: '    deferredCount > 0 ? `, ${deferredCount} deferred by the row cap` : ""',
    replace: '    ""',
  },
  {
    file: "SyncPass.gs",
    name: "a concurrent edit during a pass no longer preserves the dirty flag",
    find: "  if (!concurrentEdit) {",
    replace: "  if (true) {",
  },

  // ---- Per-row sync -------------------------------------------------------
  {
    // These four gate both the Synced At stamp and the retry. Not setting one
    // stamps the row synced and reports success, so nothing ever retries while
    // Health is missing the datapoint.
    file: "SyncRow.gs",
    name: "a failed weight PATCH still stamps the phase synced",
    find:
      "    console.error(`${tag}: patchWeight failed: ${err}`);\n" +
      "    return [err];",
    replace:
      "    console.error(`${tag}: patchWeight failed: ${err}`);\n" +
      "    return [];",
  },
  {
    file: "SyncRow.gs",
    name: "a partially-failed weight delete still stamps the phase synced",
    find: "  return { errors, ids: remaining };",
    replace: "  void errors;\n  return { errors: [], ids: remaining };",
  },
  {
    file: "SyncRow.gs",
    name: "a partially-failed exercise delete still stamps the phase synced",
    find: "      return { errors, ids: trackedNames.concat(remaining), sessionNames };",
    replace:
      "      void errors;\n" +
      "      return { errors: [], ids: trackedNames.concat(remaining), sessionNames };",
  },
  {
    file: "SyncRow.gs",
    name: "a failed exercise create still stamps the phase synced",
    find:
      "      console.error(`${tag}: createExerciseAt failed: ${err}`);\n" +
      "      return { errors: [err], ids };",
    replace:
      "      console.error(`${tag}: createExerciseAt failed: ${err}`);\n" +
      "      return { errors: [], ids };",
  },
  {
    file: "SyncRow.gs",
    name: "the exercise concurrent-edit guard is gone",
    find: "        editedAtCol: cols.exercisesLastEditedAtCol,",
    replace: "        editedAtCol: null,",
  },
  {
    file: "SyncRow.gs",
    name: "the weight concurrent-edit guard is gone",
    find: "        editedAtCol: cols.weightEditedAtCol,",
    replace: "        editedAtCol: null,",
  },
  {
    file: "SyncRow.gs",
    name: "a partially-synced row no longer advances the dirty generation",
    find: "    markPendingDirty_();\n    console.info(\n      `${tag}: partial progress",
    replace: "    console.info(\n      `${tag}: partial progress",
  },
  {
    file: "SyncRow.gs",
    name: "a 404 on the prior weight GET no longer drops the stale id",
    find: "      return { errors: [], names: [], sampleTime: null };",
    replace: "      return { errors: [], names, sampleTime: null };",
  },
  {
    file: "SyncRow.gs",
    name: "a weight-only edit GETs the exercise datapoint too",
    find: "    exerciseReady && hasSendableExercises_(row.exercises);",
    replace: "    exerciseReady || hasSendableExercises_(row.exercises);",
  },
  {
    file: "SyncRow.gs",
    name: "two groups resolving to the same interval both POST instead of merging",
    find: "    if (joined) {",
    replace: "    if (false) {",
  },
  {
    file: "SyncRow.gs",
    name: "a 404 on a prior datapoint delete is retried forever instead of dropped",
    find: "      if (isNotFoundError_(err)) {\n        console.warn(\n          `${tag}: previous ${label} datapoint",
    replace:
      "      if (false) {\n        console.warn(\n          `${tag}: previous ${label} datapoint",
  },
  {
    file: "SyncRow.gs",
    name: "prior datapoints are deleted in one batch instead of one name per call",
    find: "      deleteDataPointsByName([name]);",
    replace: "      deleteDataPointsByName(names);",
  },
  {
    file: "SyncRow.gs",
    name: "the matched foreign sessions are no longer recorded on the row",
    find: "  if (exercise.sessionNames) {",
    replace: "  if (false) {",
  },

  // ---- Cleared-content reconciliation (the backstop path) -----------------
  {
    file: "Backstop.gs",
    name: "cleared rows are no longer reconciled at all",
    find: "  const { exerciseRowNums, weightRowNums } = selectStaleDataPointRows_(rows);",
    replace:
      "  void rows;\n" +
      "  const exerciseRowNums = [];\n" +
      "  const weightRowNums = [];",
  },
  {
    file: "Backstop.gs",
    name: "stale weight rows are selected but never re-dirtied",
    find: "      reDirtyRows_(weightTargets, { weightCol: cols.weightSyncedAtCol });",
    replace: "      void weightTargets;",
  },
  {
    file: "Backstop.gs",
    name: "an unparseable exercise cell counts as cleared (mass-delete on a header change)",
    find:
      "      !hasSendableExercises_(r.exercises) &&\n" +
      "      !r.hasExerciseText\n" +
      "    ) {",
    replace: "      !hasSendableExercises_(r.exercises)\n    ) {",
  },
  {
    file: "Backstop.gs",
    name: "an unparseable bodyweight counts as cleared (mass-delete on a reformat)",
    find:
      "      r.bodyweight === null &&\n" +
      "      !r.hasWeightText\n" +
      "    ) {",
    replace: "      r.bodyweight === null\n    ) {",
  },
  {
    file: "Backstop.gs",
    name: "reconciliation no longer requires a tracked datapoint to exist",
    find:
      "      r.exerciseSyncedAt &&\n" +
      "      split.exercise.length > 0 &&\n" +
      "      !hasSendableExercises_(r.exercises) &&",
    replace:
      "      r.exerciseSyncedAt &&\n" +
      "      !hasSendableExercises_(r.exercises) &&",
  },
  {
    file: "Backstop.gs",
    name: "already-dirty rows are re-dirtied again",
    find:
      "      r.exerciseSyncedAt &&\n" +
      "      split.exercise.length > 0 &&\n" +
      "      !hasSendableExercises_(r.exercises) &&",
    replace:
      "      split.exercise.length > 0 &&\n" +
      "      !hasSendableExercises_(r.exercises) &&",
  },
  {
    file: "Backstop.gs",
    name: "the mass-deletion bound is removed",
    find: "  if (staleCount > STALE_RECONCILE_MAX_ROWS) {",
    replace: "  if (false) {",
  },
  {
    file: "Backstop.gs",
    name: "the mass-deletion bound is off by one",
    find: "  if (staleCount > STALE_RECONCILE_MAX_ROWS) {",
    replace: "  if (staleCount >= STALE_RECONCILE_MAX_ROWS) {",
  },
  {
    file: "Sheet.gs",
    name: "hasExerciseText ignores blank-header columns (header change looks like a clear)",
    find: "    if (excluded.indexOf(c) === -1) {",
    replace:
      "    const hasHeader = Object.keys(map).some((h) => h && map[h] === c);\n" +
      "    if (hasHeader && excluded.indexOf(c) === -1) {",
  },
  {
    file: "Sheet.gs",
    name: "hasWeightText always reports empty",
    find: "    hasWeightText: hasText_(at(cols.weightCol)),",
    replace: "    hasWeightText: false,",
  },

  // ---- Backstop selection -------------------------------------------------
  {
    file: "Backstop.gs",
    name: "the backstop re-reviews rows with no sendable content",
    find:
      "      recentKeys.has(ymd(r.date)) &&\n" +
      "      hasSendableExercises_(r.exercises),",
    replace: "      recentKeys.has(ymd(r.date)),",
  },

  // ---- readRows contracts -------------------------------------------------
  {
    // A header typed with a trailing space would stop resolving, and the sync
    // aborts with "column missing" on a sheet that looks correct.
    file: "Sheet.gs",
    name: "header lookup no longer tolerates surrounding whitespace",
    find: "    map[String(h).trim()] = i + 1;",
    replace: "    map[String(h)] = i + 1;",
  },
  {
    // Decides whether the backstop sees a row as emptied. Without the trim a
    // cell cleared by typing a space keeps its datapoint.
    file: "Sheet.gs",
    name: "a whitespace-only cell no longer counts as empty",
    find: 'String(value).trim() !== "";',
    replace: 'String(value) !== "";',
  },
  {
    // An AND across the exercise columns makes a row with one blank column look
    // emptied, and the backstop then deletes its datapoint.
    file: "Sheet.gs",
    name: "hasExerciseText requires EVERY exercise column to hold text",
    find: "textCols.some((c) => hasText_(at(c)))",
    replace: "textCols.every((c) => hasText_(at(c)))",
  },
  {
    file: "Sheet.gs",
    name: "allHealthIds covers only rows with a parseable Date",
    find: "    healthIds.forEach((n) => allHealthIds.push(n));",
    replace: "    void healthIds;",
  },
  {
    file: "Sheet.gs",
    name: "allMatchedSessions covers only rows with a parseable Date",
    find:
      "    matchedHealthSessions.forEach((name) =>\n" +
      "      allMatchedSessions.push({ name, rowNum }),\n" +
      "    );",
    replace: "    void allMatchedSessions;",
  },
  {
    // The single-session format written before the cell became a JSON list.
    file: "Sheet.gs",
    name: "a legacy bare-name Matched Health Session cell no longer parses",
    find: '  if (text.charAt(0) !== "[") {\n    return [text];\n  }',
    replace: "",
  },
  {
    file: "Sheet.gs",
    name: "duplicate column headers are accepted silently",
    find: "  if (duplicateNames.size > 0) {",
    replace: "  if (false) {",
  },
  {
    file: "SyncPass.gs",
    name: "a missing managed column no longer aborts the pass",
    find: "    throw new Error(MISSING_COLUMNS_MESSAGE);",
    replace: "    void 0;",
  },
  {
    // An exercise column added after setup is the last column of the sheet.
    file: "Sheet.gs",
    name: "hasExerciseText skips the last column",
    find: "  for (let c = 1; c <= width; c++) {",
    replace: "  for (let c = 1; c < width; c++) {",
  },
  {
    file: "Sheet.gs",
    name: "an Invalid Date is returned instead of null",
    find: "  return isNaN(d.getTime()) ? null : d;",
    replace: "  return d;",
  },

  // ---- onEdit dirty marking -----------------------------------------------
  {
    // Losing the conjunction lets a single-row range be read as one cell, so a
    // paste that blanks a cell would reach the delete path as a clear.
    file: "DirtyRows.gs",
    name: "a multi-cell range can be read as a single-cell clear",
    find: "  const singleCell = firstRow === rangeLastRow && firstCol === lastCol;",
    replace:
      "  const singleCell = firstRow === rangeLastRow || firstCol === lastCol;",
  },
  {
    file: "DirtyRows.gs",
    name: "a single-cell clear of real content is no longer an edit",
    find:
      "  const clearedContent =\n" +
      "    singleCell &&\n" +
      "    isBlankCell_(values[0] && values[0][0]) &&\n" +
      "    !isBlankCell_(e.oldValue);",
    replace: "  const clearedContent = false;",
  },
  {
    file: "DirtyRows.gs",
    name: "clearing an already-blank cell now counts as an edit",
    find:
      "  const clearedContent =\n" +
      "    singleCell &&\n" +
      "    isBlankCell_(values[0] && values[0][0]) &&\n" +
      "    !isBlankCell_(e.oldValue);",
    replace: "  const clearedContent = singleCell;",
  },
  {
    file: "DirtyRows.gs",
    name: "a weight edit also advances/seeds the exercise timestamps",
    find: "  if (marks.exerciseRows.size > 0) {",
    replace:
      "  marks.weightRows.forEach((r) => marks.exerciseRows.add(r));\n" +
      "  if (marks.exerciseRows.size > 0) {",
  },
  {
    file: "DirtyRows.gs",
    name: "an exercise edit also advances the weight timestamps",
    find: "  if (marks.weightRows.size > 0) {",
    replace:
      "  marks.exerciseRows.forEach((r) => marks.weightRows.add(r));\n" +
      "  if (marks.weightRows.size > 0) {",
  },
  {
    file: "DirtyRows.gs",
    name: "an exercise edit marks every row in the range, not just the ones with content",
    find: "        exerciseRows.add(rowNum);",
    replace:
      "        for (let k = 0; k < numRows; k++) {\n" +
      "          exerciseRows.add(firstRow + k);\n" +
      "        }",
  },
  {
    file: "DirtyRows.gs",
    name: "a weight edit marks every row in the range, not just the ones with content",
    find: "        weightRows.add(rowNum);",
    replace:
      "        for (let k = 0; k < numRows; k++) {\n" +
      "          weightRows.add(firstRow + k);\n" +
      "        }",
  },
  {
    file: "DirtyRows.gs",
    name: "updateRows_ overwrites rows outside the marked set",
    find: "  rows.forEach((r) => {\n    const cells = values[r - first];",
    replace:
      "  values.forEach((cells) => {\n    const r = Array.from(rows)[0];",
  },
  {
    file: "DirtyRows.gs",
    name: "an exercise edit overwrites a non-blank Exercise First Edited At",
    find: "      (current) => (isBlankCell_(current) ? nowIso : current),",
    replace: "      () => nowIso,",
  },
  {
    file: "DirtyRows.gs",
    name: "a blank-header scratch column counts as an exercise column",
    find: "      if (headerName) {\n        exerciseRows.add(rowNum);",
    replace: "      exerciseRows.add(rowNum);\n      if (headerName) {",
  },
  {
    file: "DirtyRows.gs",
    name: "a header-row edit marks the row dirty",
    find: "  if (firstRow < 2) {\n    return null;\n  }",
    replace: "  if (firstRow < 1) {\n    return null;\n  }",
  },
  {
    file: "DirtyRows.gs",
    name: "a managed-column edit counts as an exercise edit",
    find: "      if (managedCols.indexOf(c) !== -1) {\n        continue;\n      }",
    replace: "      void managedCols;",
  },
  {
    file: "DirtyRows.gs",
    name: "edits on another sheet are no longer ignored",
    find:
      "  if (sheet.getSheetId() !== getSheet_().getSheetId()) {\n" +
      "    return null;\n" +
      "  }",
    replace: "",
  },

  // ---- Date validation ----------------------------------------------------
  {
    file: "DateValidation.gs",
    name: "duplicate row dates are accepted",
    find: "      if (key === prev.key) {",
    replace: "      if (false) {",
  },
  {
    file: "DateValidation.gs",
    name: "out-of-order row dates are accepted",
    find: "      if (key < prev.key) {",
    replace: "      if (false) {",
  },
  {
    file: "DateValidation.gs",
    name: "implausible row years are accepted",
    find: "    if (year < MIN_ROW_DATE_YEAR || year > MAX_ROW_DATE_YEAR) {",
    replace: "    if (false) {",
  },
  {
    file: "Main.gs",
    name: "syncOnEdit swallows a date violation instead of alarming",
    find: "    throw new Error(`syncOnEdit: date validation failed: ${violation}`);",
    replace: "    return;",
  },
  {
    file: "Main.gs",
    name: "an edit made while the dates are invalid is not recorded",
    find: "    marked = onEditMarkDirty(e);",
    replace: "    marked = validateRowDates_() ? false : onEditMarkDirty(e);",
  },
  {
    file: "Main.gs",
    name: "a stored token blocks re-authorization",
    find: "  const url = service.getAuthorizationUrl();",
    replace:
      "  if (service.hasAccess()) {\n" +
      "    return;\n" +
      "  }\n" +
      "  const url = service.getAuthorizationUrl();",
  },
  {
    file: "DateValidation.gs",
    name: "a time-based trigger throws on a date violation instead of skipping",
    find:
      "  console.error(\n" +
      "    `${triggerName}: date validation failed; skipping: ${violation}`,\n" +
      "  );\n" +
      "  return true;",
    replace: "  throw new Error(`${triggerName}: ${violation}`);",
  },

  // ---- Orphan reconciliation ----------------------------------------------
  {
    file: "Backstop.gs",
    name: "orphan deletion no longer requires attributable ownership",
    find: "    if (ourClientIds.has(c.googleWebClientId)) {",
    replace: "    if (true) {",
  },
  {
    file: "Backstop.gs",
    name: "orphan reconciliation deletes tracked datapoints too",
    find: "    if (knownNames[c.name]) {\n      return;\n    }\n",
    replace: "",
  },

  // ---- Manual entry points ------------------------------------------------
  {
    file: "Main.gs",
    name: "resyncAllRows no longer clears the exercise stamps",
    find: "  sheet.getRange(2, exerciseCol, dataRowCount, 1).setValues(blanks);",
    replace: "",
  },
  {
    file: "Main.gs",
    name: "resyncAllRows no longer clears the weight stamps",
    find: "  sheet.getRange(2, weightCol, dataRowCount, 1).setValues(blanks);",
    replace: "",
  },
  {
    file: "Main.gs",
    name: "resyncAllRows clears only the first data row",
    find: "  const dataRowCount = lastRow - 1;",
    replace: "  const dataRowCount = 1;",
  },
  {
    // Caught only because the fake setValues checks dimensions; the real
    // service throws on the mismatch.
    file: "Main.gs",
    name: "resyncAllRows writes one blank row more than the range holds",
    find: "  for (let i = 0; i < dataRowCount; i++) {",
    replace: "  for (let i = 0; i <= dataRowCount; i++) {",
  },
  {
    file: "Main.gs",
    name: "a selection on another tab is accepted by resyncSelectedRows",
    find: "  if (activeSheet.getSheetId() !== sheet.getSheetId()) {",
    replace: "  if (false) {",
  },
  {
    file: "Main.gs",
    name: "a whole-column selection is no longer clamped to the data range",
    find: "    const end = Math.min(start + range.getNumRows() - 1, lastDataRow);",
    replace: "    const end = start + range.getNumRows() - 1;",
  },
  {
    file: "Backstop.gs",
    name: "the backstop runs without holding the script lock",
    find:
      "  if (!lock.tryLock(LOCK_WAIT_MS)) {\n" +
      '    console.warn("backstop: another run holds the lock; skipping this run.");\n' +
      "    return;\n" +
      "  }",
    replace: "  lock.tryLock(LOCK_WAIT_MS);",
  },
  {
    file: "SyncRow.gs",
    name: "a row whose Date cell moved since the snapshot is written anyway",
    find: "  if (!liveDate || liveDate.getTime() !== row.date.getTime()) {",
    replace: "  if (false) {",
  },
  {
    file: "DirtyRows.gs",
    name: "the trailing generation advance after the marker writes is dropped",
    find: "    weightRows,\n  });\n  markPendingDirty_();\n",
    replace: "    weightRows,\n  });\n",
  },
  {
    file: "CivilTime.gs",
    name: "lookback dates step raw 24h intervals instead of noon-anchored days",
    find: "  const noonMs = localCivilToUtcMs_(tz, p.year, p.month, p.day, 12, 0).utcMs;",
    replace: "  const noonMs = nowMs;",
  },
  // ---- Per-exercise edit times --------------------------------------------
  {
    file: "Sheet.gs",
    name: "a per-exercise first edit is overwritten instead of sticky",
    find: "    out[name] = { first: entry.first || nowIso, last: nowIso };",
    replace: "    out[name] = { first: nowIso, last: nowIso };",
  },
  {
    file: "Sheet.gs",
    name: "exercises the edit did not touch are dropped from the edit-time map",
    find:
      "  Object.keys(prior || {}).forEach((name) => {\n" +
      "    out[name] = { first: prior[name].first, last: prior[name].last };\n" +
      "  });",
    replace: "",
  },
  {
    file: "Sheet.gs",
    name: "a non-object Exercise Edit Times cell is carried forward instead of dropped",
    find: '  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {',
    replace: "  if (false) {",
  },
  {
    file: "ForeignMatch.gs",
    name: "an untracked datapoint from our own client is claimable as a foreign session",
    find: "    if (tracked[c.name] || ourClientIds.has(c.googleWebClientId)) {",
    replace: "    if (tracked[c.name]) {",
  },
  {
    file: "SyncRow.gs",
    name: "the null-session group is timed from the row-level window instead of its own",
    find:
      "      exerciseFirstEditedAt: w.first,\n" +
      "      exercisesLastEditedAt: w.last,\n",
    replace: "",
  },
  {
    file: "RowTiming.gs",
    name: "resolver intervals keep milliseconds the create serialization drops (idempotency churn)",
    find:
      "  exercise.startUtcMs = Math.floor(exercise.startUtcMs / 1000) * 1000;\n" +
      "  exercise.endUtcMs = Math.floor(exercise.endUtcMs / 1000) * 1000;",
    replace: "",
  },
  // ---- Failed lookups, unreadable cells and permanent errors ---------------
  {
    file: "SyncRow.gs",
    name: "the unattributed group takes a session datapoint's interval",
    find: "  const prior = outsideSessions || onRowDate[0];",
    replace: "  const prior = onRowDate[0];",
  },
  {
    file: "SyncRow.gs",
    name: "a group merged into an interval loses its exercises",
    find: "      joined.exercises = joined.exercises.concat(g.exercises);\n",
    replace: "",
  },
  {
    file: "SyncRow.gs",
    name: "an unattributed group is merged only on an identical interval",
    find: "(isSameInterval || !isSessionGroup)",
    replace: "isSameInterval",
  },
  {
    file: "SyncRow.gs",
    name: "two overlapping workouts are merged",
    find: "(isSameInterval || !isSessionGroup)",
    replace: "true",
  },
  {
    file: "SyncRow.gs",
    name: "an unattributed group joins the last overlapping target",
    find: "      bestOverlapMs = sharedMs;\n",
    replace: "",
  },
  {
    file: "SyncRow.gs",
    name: "the entry of a workout is put on the workout's own times",
    find: "interval: isSessionGroup ? entryInterval_(g.session) : exercise,",
    replace: "interval: exercise,",
  },
  {
    file: "SyncRow.gs",
    name: "the notes give the entry's length instead of the workout's",
    find: "buildNotes(t.workout.endUtcMs - t.workout.startUtcMs, t.exercises)",
    replace:
      "buildNotes(t.interval.endUtcMs - t.interval.startUtcMs, t.exercises)",
  },
  {
    file: "SyncRow.gs",
    name: "an unattributed group that overlaps an entry is created beside it",
    find: "isSessionGroup ? 0 : overlapMs_(t.interval, interval)",
    replace: "0",
  },
  {
    file: "SyncRow.gs",
    name: "the unattributed group takes the interval of a workout's entry",
    find: "        startMs === s.entryStartUtcMs ||\n",
    replace: "",
  },
  {
    file: "ForeignMatch.gs",
    name: "an entry may overlap the activity that follows the workout",
    find: "next ? next.startMs : Infinity",
    replace: "Infinity",
  },
  {
    file: "ForeignMatch.gs",
    name: "an entry is squeezed into any gap",
    find: "b.startMs < startMs + WORKOUT_ENTRY_MIN_MS",
    replace: "b.startMs <= startMs",
  },
  {
    file: "ForeignMatch.gs",
    name: "two workouts of a row get overlapping entries",
    find: "    busy.push({ endMs, startMs });\n",
    replace: "",
  },
  {
    file: "ForeignMatch.gs",
    name: "an entry overlaps a workout's last fraction of a second",
    find: "endMs: Math.ceil(a.endUtcMs / 1000) * 1000,",
    replace: "endMs: Math.floor(a.endUtcMs / 1000) * 1000,",
  },
  {
    file: "ForeignMatch.gs",
    name: "a walk is matched as a workout",
    find: "isStrengthSession_(a) && !excluded[a.name]",
    replace: "!excluded[a.name]",
  },
  {
    file: "SyncRow.gs",
    name: "a create the API discarded counts as synced",
    find: "      if (ids.indexOf(name) !== -1) {",
    replace: "      if (false) {",
  },
  {
    file: "SyncRow.gs",
    name: "a discarded create is retried without failing the pass",
    find: "  err.isPermanent = true;\n",
    replace: "",
  },
  {
    file: "ForeignMatch.gs",
    name: "a failed session list reads as no session for an aligned row",
    find: "    if (w.isAligned && listError) {",
    replace: "    if (false) {",
  },
  {
    file: "ForeignMatch.gs",
    name: "a failed session list holds rows that borrowed nothing",
    find: "    if (w.isAligned && listError) {",
    replace: "    if (listError) {",
  },
  {
    file: "SyncPass.gs",
    name: "a permanent session list failure retries unreported",
    find: "      if (isPermanentError_(listError)) {",
    replace: "      if (false) {",
  },
  {
    file: "SyncPass.gs",
    name: "a row held by a failed session list counts as synced",
    find: "      if (synced && !listError) {",
    replace: "      if (synced) {",
  },
  {
    file: "SyncRow.gs",
    name: "a failed read of the prior exercise recreates it",
    find:
      "        `${tag}: GET prior exercise ${name} failed; will retry next sync: ${err}`,\n" +
      "      );\n" +
      "      errors.push(err);",
    replace:
      "        `${tag}: GET prior exercise ${name} failed; will retry next sync: ${err}`,\n" +
      "      );",
  },
  {
    file: "SyncRow.gs",
    name: "a prior exercise deleted in Health blocks the row",
    find:
      "      if (isNotFoundError_(err)) {\n" +
      "        console.warn(\n" +
      "          `${tag}: prior exercise",
    replace:
      "      if (false) {\n" +
      "        console.warn(\n" +
      "          `${tag}: prior exercise",
  },
  {
    file: "SyncPass.gs",
    name: "authorization is not checked before the pass",
    find: "  getHealthAccessToken_();\n",
    replace: "",
  },
  {
    file: "SyncRow.gs",
    name: "an unreadable weight deletes the datapoint",
    find: "  if (row.hasWeightText) {",
    replace: "  if (false) {",
  },
  {
    file: "SyncRow.gs",
    name: "unreadable exercises delete the datapoint",
    find: "  if (held || prior.errors.length > 0) {",
    replace: "  if (prior.errors.length > 0) {",
  },
  {
    file: "Parser.gs",
    name: "a zero-rep entry counts as unreadable",
    find: "filter((entry) => parseLine_(entry) === null);",
    replace: "filter((entry) => !(parseLine_(entry) || {}).reps);",
  },
  {
    file: "DirtyRows.gs",
    name: "unreadable entries are not reported on edit",
    find: "  toastUnreadable_(unreadable);",
    replace: "  void unreadable;",
  },
  {
    file: "HealthApi.gs",
    name: "a 400 is not permanent",
    find: "[400, 401, 403].indexOf(err.statusCode)",
    replace: "[401, 403].indexOf(err.statusCode)",
  },
  {
    file: "HealthApi.gs",
    name: "a 401 is not permanent",
    find: "[400, 401, 403].indexOf(err.statusCode)",
    replace: "[400, 403].indexOf(err.statusCode)",
  },
  {
    file: "HealthApi.gs",
    name: "a 403 is not permanent",
    find: "[400, 401, 403].indexOf(err.statusCode)",
    replace: "[400, 401].indexOf(err.statusCode)",
  },
  {
    file: "SyncRow.gs",
    name: "a permanent error retries unreported",
    find: "    if (permanentError) {",
    replace: "    if (false) {",
  },
  {
    file: "SyncRow.gs",
    name: "a permanent delete failure retries unreported",
    find: "      errors.push(err);\n      remaining.push(name);",
    replace:
      "      errors.push(new Error(String(err)));\n" +
      "      remaining.push(name);",
  },
  {
    file: "SyncRow.gs",
    name: "a permanent weight read failure retries unreported",
    find: "    return { errors: [err], names, sampleTime: null };",
    replace: "    return { errors: [], names, sampleTime: null };",
  },
  {
    file: "Backstop.gs",
    name: "the cleared-rows stop is not reported",
    find: "    if (stale.error) {",
    replace: "    if (false) {",
  },
  {
    file: "Main.gs",
    name: "a date violation shows no toast on edit",
    find: "    toast_(`Nothing syncs until the dates are fixed: ${violation}`, 30);\n",
    replace: "",
  },
  {
    file: "Sheet.gs",
    name: "setup adds columns to a tab that is not the workout log",
    find: "  if (missing.length > 0) {",
    replace: "  if (false) {",
  },
  {
    file: "Sheet.gs",
    name: "setup does not widen a full tab",
    find: "      if (col > sheet.getMaxColumns()) {",
    replace: "      if (false) {",
  },
  // ---- Splitting a row across the day's app workouts ----------------------
  {
    file: "ForeignMatch.gs",
    name: "an exercise is attributed by its last edit instead of its first",
    find: "    const first = (times && times.first) || fallbackFirstEdit;",
    replace: "    const first = (times && times.last) || fallbackFirstEdit;",
  },
  {
    file: "ForeignMatch.gs",
    name: "the row-level first-edit fallback is dropped (rows without per-exercise times stop aligning)",
    find: "    const first = (times && times.first) || fallbackFirstEdit;",
    replace: "    const first = times && times.first;",
  },
  {
    file: "ForeignMatch.gs",
    name: "a session that caught no sendable exercise still produces a datapoint",
    find: "  return groups.filter((g) => hasSendableExercises_(g.exercises));",
    replace: "  return groups;",
  },
  {
    file: "ForeignMatch.gs",
    name: "a row claims only its best-overlap session instead of every overlapping one",
    find: "      if (overlap > 0) {\n        claimed.push(c);\n        candidates.splice(i, 1);\n      }",
    replace:
      "      if (overlap > 0 && claimed.length === 0) {\n" +
      "        claimed.push(c);\n" +
      "        candidates.splice(i, 1);\n" +
      "      }",
  },
  {
    file: "SyncRow.gs",
    name: "priors are matched to targets positionally instead of by content",
    find:
      "        !claimed.has(p.name) &&\n" +
      "        exerciseUnchanged_(\n" +
      "          p.dp,\n" +
      "          t.interval.startUtcMs,\n" +
      "          t.interval.endUtcMs,\n" +
      "          t.notes,\n" +
      "        ),",
    replace: "        !claimed.has(p.name),",
  },
  {
    file: "SyncRow.gs",
    name: "a datapoint recorded for another day still times the row after its Date is corrected",
    find: "  const onRowDate = priors.filter((p) => priorIsOnRowDate_(row, p.dp));",
    replace: "  const onRowDate = priors;",
  },
  {
    file: "RowTiming.gs",
    name: "a borrowed session that starts just after midnight is moved",
    find: "  if (!first || !row.exercisesLastEditedAt) {\n    return false;",
    replace: "  if (first || !first) {\n    return false;",
  },
  {
    file: "RowTiming.gs",
    name: "a datapoint near the edits belongs even when the first edit is not on the row's Date",
    find: "    ymd(first) !== rowDay &&\n    recordedDay_(first, i.startUtcOffset) !== rowDay",
    replace: "    false",
  },
  {
    file: "RowTiming.gs",
    name: "the first edit's day is read only in the script time zone",
    find: "    ymd(first) !== rowDay &&\n    recordedDay_(first, i.startUtcOffset) !== rowDay",
    replace: "    ymd(first) !== rowDay",
  },
  {
    file: "RowTiming.gs",
    name: "the first edit's day is read only at the datapoint's offset",
    find: "    ymd(first) !== rowDay &&\n    recordedDay_(first, i.startUtcOffset) !== rowDay",
    replace: "    recordedDay_(first, i.startUtcOffset) !== rowDay",
  },
  {
    file: "RowTiming.gs",
    name: "a datapoint outside the row's match window belongs to the row",
    find: "    new Date(i.startTime).getTime() < windowEnd &&\n    new Date(i.endTime).getTime() > windowStart",
    replace: "    windowEnd > windowStart",
  },
  {
    file: "CivilTime.gs",
    name: "a datapoint's day is read in the script time zone instead of at its own offset",
    find: "  return utcOffset\n",
    replace: "  return !utcOffset && utcOffset\n",
  },
  {
    file: "SyncRow.gs",
    name: "a weight keeps its old day after the Date is corrected",
    find: "day !== null && day !== ymd(row.date);",
    replace: "false;",
  },
  {
    file: "SyncRow.gs",
    name: "a weight whose sampleTime could not be read is moved",
    find: "day !== null && day !== ymd(row.date);",
    replace: "day !== ymd(row.date);",
  },
  {
    file: "SyncRow.gs",
    name: "a changed exercise is deleted and recreated instead of edited",
    find: "  const edited = editExercises_(tag, edits);",
    replace:
      "  const edited = { editedNames: [], errors: [], unapplied: edits.map((e) => e.target) };",
  },
  {
    file: "SyncRow.gs",
    name: "an edit the API did not apply counts as synced",
    find: "      if (updateExerciseAt(name, target.interval, target.notes)) {",
    replace:
      "      if (updateExerciseAt(name, target.interval, target.notes) || true) {",
  },
  {
    file: "SyncRow.gs",
    name: "a failed edit still stamps the phase synced",
    find: "      return { editedNames, errors: [err], unapplied };",
    replace: "      return { editedNames, errors: [], unapplied };",
  },
  {
    file: "SyncRow.gs",
    name: "an edit moves another entry although one has the same start",
    find: "    assign(t, sameStart && sameStart[0]);",
    replace: "    void sameStart;",
  },
  {
    file: "HealthApi.gs",
    name: "an edit is not read back",
    find: "    getDataPoint(name),\n    interval.startUtcMs,",
    replace:
      "    { exercise: { interval: { endTime: interval.endUtcMs, startTime: interval.startUtcMs }, notes } },\n    interval.startUtcMs,",
  },
  {
    file: "HealthApi.gs",
    name: "a weight edit resets the recordingMethod",
    find: '    dataSource: { recordingMethod: "MANUAL" },\n    weight: { sampleTime, weightGrams: grams },',
    replace: "    weight: { sampleTime, weightGrams: grams },",
  },
  {
    file: "SyncRow.gs",
    name: "a Date corrected while the row was syncing is stamped synced",
    find: "  if (rowHasMoved_(tag, cols.dateCol, row)) {\n    return { exerciseStamped: false, weightStamped: false };",
    replace:
      "  if (false) {\n    return { exerciseStamped: false, weightStamped: false };",
  },
  {
    file: "DirtyRows.gs",
    name: "clearing a Date marks the row",
    find: "        if (!isBlankCell_(v)) {\n          dateRows.add(rowNum);\n        }",
    replace: "        dateRows.add(rowNum);",
  },
  {
    file: "DirtyRows.gs",
    name: "a Date edit marks an exercise phase with nothing recorded",
    find: "      if (ids.exercise.length > 0) {",
    replace: "      if (ids) {",
  },
  {
    file: "DirtyRows.gs",
    name: "a Date edit marks a weight phase with nothing recorded",
    find: "      if (ids.weight.length > 0) {",
    replace: "      if (ids) {",
  },
  {
    file: "DirtyRows.gs",
    name: "a Date edit leaves the recorded exercise stamped synced",
    find: "    updateRows_(sheet, cols.exerciseSyncedAtCol, marks.redated.exercise, clear);\n",
    replace: "",
  },
  {
    file: "DirtyRows.gs",
    name: "a Date edit leaves the recorded weight stamped synced",
    find: "    updateRows_(sheet, cols.weightSyncedAtCol, marks.redated.weight, clear);\n",
    replace: "",
  },
  {
    file: "Backstop.gs",
    name: "the mass-deletion bound counts a row cleared in both phases twice",
    find: "  const staleCount = new Set(exerciseRowNums.concat(weightRowNums)).size;",
    replace:
      "  const staleCount = exerciseRowNums.length + weightRowNums.length;",
  },
];

// Run the suite once; true when it failed. run.js exits non-zero on any failure.
function suiteFails() {
  try {
    execFileSync("node", [path.join(root, "test", "run.js")], {
      cwd: root,
      stdio: "ignore",
    });
    return false;
  } catch {
    return true;
  }
}

function run() {
  // An already-red suite "catches" every mutation, so the report would show
  // 100% while pinning nothing.
  if (suiteFails()) {
    console.error(
      "Baseline suite is already failing. Fix `npm test` first; until it is green" +
        " every mutation appears caught and this check proves nothing.",
    );
    process.exit(1);
  }

  const originals = {};
  const read = (f) => {
    if (!(f in originals)) {
      originals[f] = fs.readFileSync(path.join(root, "src", f), "utf8");
    }
    return originals[f];
  };
  const write = (f, text) => fs.writeFileSync(path.join(root, "src", f), text);

  // Anchor every pattern BEFORE mutating anything, so a stale catalog reports
  // all of its bad entries at once instead of one per run.
  const unanchored = [];
  MUTATIONS.forEach((m) => {
    const src = read(m.file);
    const count = src.split(m.find).length - 1;
    if (count !== 1) {
      unanchored.push(`${m.file}: ${count} match(es) for "${m.name}"`);
    }
  });
  if (unanchored.length > 0) {
    console.error(
      `Catalog is stale, these patterns no longer anchor to exactly one place:\n  ${unanchored.join(
        "\n  ",
      )}\n\nRe-anchor each entry, and while doing so confirm the decision it pins still holds.`,
    );
    process.exit(1);
  }

  const survivors = [];
  MUTATIONS.forEach((m, i) => {
    write(m.file, read(m.file).replace(m.find, m.replace));
    const caught = suiteFails();
    write(m.file, read(m.file));
    const label = `[${i + 1}/${MUTATIONS.length}] ${m.file}: ${m.name}`;
    console.log(`${caught ? "caught   " : "SURVIVED "} ${label}`);
    if (!caught) {
      survivors.push(label);
    }
  });

  console.log(
    `\n${MUTATIONS.length} mutations: ${MUTATIONS.length - survivors.length} caught, ` +
      `${survivors.length} survived`,
  );
  if (survivors.length > 0) {
    console.error(
      `\nUnpinned decisions (no test fails when they are undone):\n  ${survivors.join("\n  ")}`,
    );
    process.exit(1);
  }
}

run();
