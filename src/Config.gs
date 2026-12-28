const DATE_COLUMN_HEADER = "Date";
const WEIGHT_COLUMN_HEADER = "Weight";
// Each content type has its own synced-at stamp, so a row with both can record
// weight progress while its exercise is still pending. onEditMarkDirty clears
// them independently per phase.
const EXERCISE_SYNCED_AT_COLUMN_HEADER = "Exercise Synced At";
const WEIGHT_SYNCED_AT_COLUMN_HEADER = "Weight Synced At";
const HEALTH_IDS_COLUMN_HEADER = "Created Health IDs";
// First exercise-relevant edit (sticky). Drives the exercise interval's
// startTime. Only set by exercise-column edits: a weight or Date edit must
// not seed it, otherwise the exercise interval would start before any
// exercise content was typed.
const EXERCISE_FIRST_EDITED_AT_COLUMN_HEADER = "Exercise First Edited At";
// Last edit time for exercise-relevant columns. Drives the exercise
// interval's endTime and the exercise phase's concurrent-edit guard.
// Weight-only edits do NOT advance it: otherwise a bodyweight change
// would drag the exercise endTime forward.
const EXERCISES_LAST_EDITED_AT_COLUMN_HEADER = "Exercises Last Edited At";
// Per-exercise-column edit timestamps for the row, as a JSON object keyed by
// exercise column header: {"Bench press":{"first":"<ISO>","last":"<ISO>"}}.
// The row-level Exercise First/Last Edited At columns say when the row was
// touched; this says when each individual exercise was, which is what lets a
// row's exercises be attributed to the separate app-recorded workout sessions
// they were logged during. `first` is sticky per exercise (a later correction
// does not move that exercise to a different session), `last` advances on every
// edit to that column. Keys are column headers, so renaming an exercise column
// strands its entry; the exercise then falls through to the unattributed group
// rather than being misattributed.
const EXERCISE_EDIT_TIMES_COLUMN_HEADER = "Exercise Edit Times";
// Last edit time for the Weight column. Drives the weight sample time and
// the weight phase's concurrent-edit guard. Advances on every weight edit
// so weight re-edits update the sample time accordingly.
const WEIGHT_EDITED_AT_COLUMN_HEADER = "Weight Edited At";
// JSON list of the foreign STRENGTH_TRAINING datapoints whose intervals the row
// borrowed, rewritten whenever the exercise phase reconciles the row.
// resolveForeignMatches_ reads it to exclude a session borrowed by a non-ready
// row, so a later incremental run cannot give that session to a different row.
const MATCHED_HEALTH_SESSION_COLUMN_HEADER = "Matched Health Session";
const MANAGED_COLUMN_HEADERS = [
  EXERCISE_SYNCED_AT_COLUMN_HEADER,
  WEIGHT_SYNCED_AT_COLUMN_HEADER,
  HEALTH_IDS_COLUMN_HEADER,
  EXERCISE_FIRST_EDITED_AT_COLUMN_HEADER,
  EXERCISES_LAST_EDITED_AT_COLUMN_HEADER,
  WEIGHT_EDITED_AT_COLUMN_HEADER,
  MATCHED_HEALTH_SESSION_COLUMN_HEADER,
  EXERCISE_EDIT_TIMES_COLUMN_HEADER,
];
const MISSING_COLUMNS_MESSAGE =
  "Managed columns missing. Use Sync ▸ Run setup.";

// How often the polling trigger (flushPending) fires. onEdit syncs the edited
// row(s) immediately; this poll retries edits that hit lock contention or a
// transient failure, and syncs the rows the backstop re-dirtied. Apps Script
// has no setTimeout, so deferred work needs a periodic trigger.
const POLL_INTERVAL_MIN = 5;

// How long the manual sync entry points and the backstop wait for the script
// lock before giving up. syncOnEdit and flushPending pass 0.
const LOCK_WAIT_MS = 30 * 1000;

// Cap rows processed per sync pass to stay under Apps Script's 6-minute
// execution limit. At ~2.83s/row observed (80-row resyncAllRows in 226s),
// 100 rows (~285s) leaves margin under the 360s kill. Remaining dirty rows
// are deferred to the next pass via PENDING_DIRTY_KEY.
const MAX_ROWS_PER_SYNC = 100;

// Script-properties key. Stores a generation marker (Date.now() string) rather
// than a boolean: every dirty-marking call writes a fresh value, so
// syncDirtyRows can detect concurrent edits during a pass by comparing the
// value at end-of-pass with the value at start-of-pass. The flag is cleared
// only at end-of-pass, when no work remains AND the generation has not
// advanced. A pass that ends before finishPass_ runs, by the 6-minute limit or
// an uncaught throw, therefore leaves the flag set, and the next flushPending
// retries the remaining dirty rows.
const PENDING_DIRTY_KEY = "pendingDirty";

// Synthetic timing: the session's hours on the row's own date, for a row with
// neither usable edit timestamps nor a prior datapoint (e.g. rows imported in
// bulk).
const SYNTHETIC_START_HOUR = 12;
const SYNTHETIC_DURATION_HOURS = 1;

// Bounds for edit-derived exercise interval duration. The MIN floor doubles as
// the start-only default: a single-edit row (start == last edit, no observed
// end) has a zero/negative raw span that floors to MIN. Two near-instant edits,
// which would otherwise produce a span the Health API 500s on, floor to the
// same value.
//
// MAX bounds the duration of a row with no prior datapoint. It is also the
// assumed limit on how long a workout runs: exerciseEditSpansWorkout_ treats an
// edit further than MAX from the first one as a later correction, so a row with
// a recorded interval keeps it. See editDerivedDurationMs_ and
// exerciseEditIsUsable_.
const MIN_EXERCISE_DURATION_MS = 10 * 60 * 1000;
const MAX_EXERCISE_DURATION_MS = 120 * 60 * 1000;

// The backstop re-reviews recent exercise rows, so a foreign session that
// synced AFTER the row was pushed can still align the row's interval. LOOKBACK
// covers today and yesterday, so a late-night workout whose foreign session
// arrives the next morning is caught. INTERVAL_HOURS is the trigger cadence,
// slower than the poll so that the re-review does not query the Health API
// every few minutes.
const BACKSTOP_LOOKBACK_DAYS = 2;
const BACKSTOP_INTERVAL_HOURS = 4;

// How many civil days back the backstop scans for orphans: sync-created
// datapoints that no row's Created Health IDs references, leaked by the
// accepted create windows (see reconcileDataPointOrphans_). Wider than the
// foreign-match lookback, since nothing else removes an orphan. Bounded, since
// each day costs one list call per data type.
const ORPHAN_RECONCILE_LOOKBACK_DAYS = 7;

// Safety bound on the backstop's cleared-content reconciliation
// (selectStaleDataPointRows_), which DELETES Health datapoints. Clearing cells
// is a per-row, human-scale action: a handful of rows at a time. A stale set
// larger than this is evidence of a systemic change instead (an exercise column
// deleted, a bulk reformat), where deleting would destroy history rather than
// reconcile it. Past the bound the backstop throws an error and reconciles
// nothing, leaving the sheet untouched for a human to look at; "Resync selected
// rows" still works if the large set really was intended.
const STALE_RECONCILE_MAX_ROWS = 10;

// Foreign-session timing alignment (resolveForeignMatches_).
//
// The sync NEVER skips creating its own exercise datapoint: every
// exercise-dirty row writes its own session so the sheet's sets/reps notes
// always reach Health. On a cross-source overlap day the Google Health app
// SHADOWS our session in the card UI: the device's card wins and ours (the
// one carrying the reps/sets) is hidden, and the two are NOT content-merged.
// Writing our datapoint is still worthwhile: the in-app AI assistant reads the
// notes of BOTH overlapping sessions and folds our sets/reps into its summary,
// so our data still reaches the user even when our card itself is shadowed.
// We accept the hidden card rather than offsetting our session to sit beside
// the foreign one, which would unshadow the card at the cost of a start time
// that no longer matches the real workout.
//
// When a row's edit window overlaps foreign STRENGTH_TRAINING sessions (e.g.
// ones started and stopped on a watch), the datapoints we create copy their
// start/end times: a manual start/stop is more accurate than the edit-derived
// window. The window is [firstEdit - buffer, lastEdit + buffer], with the edit
// span capped at MAX_EXERCISE_DURATION_MS. The row claims EVERY overlapping
// session, and partitionExercisesBySession_ splits the row's exercises across
// them, allowing the same buffer between a session and an exercise's first
// edit. See resolveForeignMatches_.
//
// Caveat: two overlapping STRENGTH_TRAINING datapoints (ours + the device's)
// may both feed daily aggregates (:dailyRollUp, active minutes) even though
// they display as one card.
const FOREIGN_MATCH_BUFFER_MS = 10 * 60 * 1000;

const HEALTH_OAUTH_CLIENT_ID_KEY = "HEALTH_OAUTH_CLIENT_ID";
const HEALTH_OAUTH_CLIENT_SECRET_KEY = "HEALTH_OAUTH_CLIENT_SECRET";
const HEALTH_SERVICE_NAME = "googlehealth";
const HEALTH_OAUTH_SCOPES = [
  "https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly",
  "https://www.googleapis.com/auth/googlehealth.activity_and_fitness.writeonly",
  "https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly",
  "https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.writeonly",
].join(" ");

const HEALTH_API_BASE = "https://health.googleapis.com/v4";

const GRAMS_PER_LB = 453.59237;

// Bodyweight values above this are treated as typos (e.g. 1850 for 185.0),
// which the Health API would accept.
const MAX_BODYWEIGHT_LB = 499;

// Bodyweight values below this are treated as mis-entries, typically a rep or
// set count typed into the Weight column (e.g. "5").
const MIN_BODYWEIGHT_LB = 50;

// Allowed years for a row's Date (findRowDateViolation_). They catch a mistyped
// date (e.g. 0226-06-12 for 2026-06-12) before a sync writes a datapoint at
// that time.
const MIN_ROW_DATE_YEAR = 2025;
const MAX_ROW_DATE_YEAR = 2049;
