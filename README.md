# Google Health Sheet Sync

[![Test](https://github.com/andornaut/google-health-sheet-sync/actions/workflows/test.yml/badge.svg)](https://github.com/andornaut/google-health-sheet-sync/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/license/MIT)

Google Apps Script that syncs strength-training and bodyweight data from Google Sheets to the **Google Health app** via the **Google Health API v4**.

## Features

- **Strength exercises**: parses lifts such as `135x5x3` and logs them as `STRENGTH_TRAINING` sessions.
- **Bodyweight**: logs weight datapoints.
- **Sync on edit**: editing a row syncs it immediately. A poll every 5 minutes retries whatever did not sync.
- **Independent phases**: weight and exercise sync separately, each with its own `Synced At` stamp. Editing `Weight` re-sends only the weight, and editing an exercise re-sends only the exercises.
- **No needless writes**: an exercise datapoint is replaced only when its interval or notes changed. Re-syncing an unchanged row only reads from the API.
- **Session times**: right after an overlapping workout recorded by a watch or another app, or from when you edited the row. See [Session times](#session-times).
- **Several workouts on one day**: each recorded workout gets its own datapoint with the exercises logged during it. See [Multiple workouts on one day](#multiple-workouts-on-one-day).

> [!NOTE]
> The Health API enforces strict ownership. Datapoints this script logs live side-by-side with sessions from your watch (e.g. Pixel Watch, Fitbit).

---

## Spreadsheet Layout

The script always operates on the **first (leftmost) tab**: selected by position, so keep your data tab leftmost. Columns are detected by their header in row 1; any header that isn't `Date`, `Weight`, or a managed column is treated as an exercise.

- **`Date`**: one row per date, in increasing order down the sheet, with years from 2025 to 2049 (`MIN_ROW_DATE_YEAR` / `MAX_ROW_DATE_YEAR`). While any date breaks these rules, nothing syncs. Edits are still recorded and sync within 5 minutes of the fix. A row without a readable date is not synced.
- **Exercise columns** (headers are exercise names)
- **`Weight`** (bodyweight in lb)

Column order does not matter. **Sync ▸ Run setup** appends the managed columns after the last existing column and hides them.

### Grammar for Exercise Cells

One entry per line (newline, comma, or semicolon separated):

| Cell               | Meaning                                                           |
| ------------------ | ----------------------------------------------------------------- |
| `135`              | 135 lb (reps and sets unspecified)                                |
| `135x5`            | 5 reps at 135 lb                                                  |
| `135x5x3`          | 5 reps × 3 sets at 135 lb                                         |
| `135x5x0`          | Start marker: 0 sets done; anchors start time, not shown in notes |
| `*135x5x3`         | Assisted reps; `135x5x3*` means the same                          |
| `135x5x3, 145x3x2` | Multiple entries in one cell                                      |

Unspecified fields are omitted from the notes. A `Bench press` cell with `135` renders as `Bench press, 135 lbs`; `135x5` as `Bench press, 135 lbs, 5 reps`; `135x5x3` as `Bench press, 135 lbs, 3 sets of 5`.

A **zero-set** entry (`135x5x0`) is retained but suppressed from notes: it anchors the start time and can match a foreign session, but writes no datapoint until you log a real set. A **zero-rep** entry (`135x0`) is dropped entirely as "not performed": a row left with nothing else to send loses its datapoint.

An entry that does not match the grammar (`135x5x`), or a `Weight` outside 50 to 499 lb, is not synced, and a message in the sheet names the column and the entry. The row's other entries still sync. If a row has nothing else to send, its existing datapoint stays until you correct or clear the cell.

### Example

Trimmed to a few columns; Health resource names abbreviated. `Exercise Synced At` / `Weight Synced At` are stamped independently, also when the row has no value for that phase.

| Date         | Bench press | Deadlift | Weight | Exercise Synced At   | Weight Synced At     | Created Health IDs | Matched Health Session |
| ------------ | ----------- | -------- | ------ | -------------------- | -------------------- | ------------------ | ---------------------- |
| Jan 2, 2026  | 210         |          | 190.0  | 2026-01-02T18:30:00Z | 2026-01-02T17:45:00Z | [ex/001, wt/002]   |                        |
| Jan 15, 2026 | 215x4       |          |        | 2026-01-15T20:00:00Z | 2026-01-15T20:00:00Z | [ex/004]           |                        |
| Jan 18, 2026 |             | 295x4x6  | 187.5  | 2026-01-18T17:45:00Z | 2026-01-18T17:00:00Z | [ex/005, wt/006]   |                        |
| May 24, 2026 |             | 335x5x5  | 182.4  | 2026-05-24T18:00:00Z | 2026-05-24T17:15:00Z | [ex/010, wt/009]   | [ex/777]               |
| Jun 3, 2026  | 175x6x6     | 295x5x5  |        | 2026-06-03T19:00:00Z | 2026-06-03T19:00:00Z | [ex/011, ex/012]   | [ex/778, ex/779]       |

The May 24 row was also logged on a watch: the script still wrote its own datapoint (`ex/010`) but placed it right after the watch session and recorded the watch session (`ex/777`) in `Matched Health Session`. The watch datapoint is untouched.

Jun 3 held two separate workouts in the app. Bench press was typed during the first and Deadlift during the second, so the row carries two datapoints (`ex/011`, `ex/012`), each aligned to its own workout (`ex/778`, `ex/779`) and carrying only that workout's exercise.

---

## Sync behavior

### Triggers

| Trigger        | Runs          | Does                                                                                                                                                                         |
| -------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `syncOnEdit`   | On every edit | Marks the edited rows and syncs them, unless another sync holds the script lock. A new `Date` marks only what the row has already sent.                                      |
| `flushPending` | Every 5 min   | Syncs rows left by lock contention, transient failures or the row cap. Calls the Health API only when work is pending.                                                       |
| `backstop`     | Every 4 hours | Marks exercise rows from the last 2 days for a new comparison with recorded workouts, marks cleared rows, and deletes datapoints this script created that no row references. |

A pass handles up to 100 rows, newest first, to stay under Apps Script's 6-minute limit. The next poll continues with the rest.

### Session times

The first source that applies sets a session's start and end:

| Source              | Applies when                                                                                                                                             | Start and end                                                                                       |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Recorded workout    | A Strength Training session from a watch or another app overlaps the row's edits, within 10 minutes, and the first exercise edit was on the row's `Date` | The 10 minutes after the recorded session                                                           |
| Your edits          | The first exercise edit was on the row's `Date`, and the last was within 2 hours of it or the row has no datapoint for its `Date` yet                    | First edit to last edit, at least 10 minutes and at most 2 hours. A single edit records 10 minutes. |
| Existing datapoint  | The row already has one, recorded for its current `Date`                                                                                                 | Unchanged, so correcting an old row's exercises does not move its session                           |
| Synthetic noon slot | Otherwise, such as for backfilled rows                                                                                                                   | 12:00 to 13:00 on the row's `Date`                                                                  |

Within 2 hours of the first edit, a correction cannot be told apart from logging another set, so it also extends the end time.

The script always writes its own datapoint, which carries the sets and reps, and leaves the recorded session untouched. It lists the sessions it matched in `Matched Health Session`. A session that reaches Health after your last edit, or is extended later, is applied at the first poll after the next `backstop` run, for rows from the last 2 days.

Google Health drops a datapoint that overlaps a recorded workout by a minute or more, and its sets and reps with it. The datapoint therefore gets its own card after the workout's, and the app counts it as another session. Its last line gives the length of the recorded workout. If another activity follows, the datapoint is shortened to fit, or moved to the next gap of at least 3 minutes.

### Correcting a date

Changing the `Date` of a row that has already synced moves its data to the new day, immediately or, if the change breaks the date rules, within 5 minutes of the fix. The datapoints keep their ids. Exercises first typed on the new day, and a `Weight` last edited on it, get their times from those edits as usual. Anything else is recorded at noon.

Clearing `Date` leaves the row's datapoints where they are. They move once you type a new one.

### Multiple workouts on one day

A day is one row. If you record two workouts in the Google Health app and log exercises in the sheet during each, the script writes one datapoint per workout, after that workout and with its exercises.

- An exercise belongs to the workout during which you **first** typed it, within 10 minutes, so correcting a typo during the next workout does not move it. `Exercise Edit Times` holds these timestamps.
- An exercise without its own timestamp uses the row's first and last exercise edits.
- Exercises outside every workout share one extra datapoint, timed from their own edits by the rules above. If that would overlap a recorded workout or its datapoint, they are added to that datapoint instead, because the API can discard a create that overlaps an existing datapoint.
- Workouts with the same interval share one datapoint, for the same reason.
- A workout appears in Health only once you stop it, so the last workout of the day is split off after the next `backstop` run.

### Clearing cells

Clearing a cell counts as an edit: the datapoint is rewritten or deleted to match. How soon depends on what you clear:

| Clear                                                                                | Synced                                                                              |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| A single cell                                                                        | Immediately                                                                         |
| Several cells at once, leaving a row with no exercises or no `Weight`                | At the first poll after the next `backstop` run                                     |
| Several cells at once, leaving other exercises in the row, `Date` in the last 2 days | At the first poll after the next `backstop` run                                     |
| Several cells at once, leaving other exercises in the row, `Date` older than that    | Not until you edit an exercise in the row or choose **Sync ▸ Resync selected rows** |

**Sync ▸ Resync selected rows** applies any clear immediately. If more than 10 rows look cleared at once, the `backstop` leaves them alone and fails, so Apps Script emails you: that many suggests a column or format change.

---

## Setup

### Prerequisites

- A Google account signed into the Google Health app (with workout history).
- Edit access to the spreadsheet and a GCP project.
- The Node.js version in [.nvmrc](.nvmrc).

### 1. Google Cloud Project

1. Create a project at [GCP Console](https://console.cloud.google.com).
2. Enable the **Google Health API**.
3. Configure the **OAuth Consent Screen**. Choose one:
   - **External, In production** (recommended): set **Branding** home/privacy/terms URLs to a domain you've verified in Search Console, then publish. It needs no Google verification for a single user, and authorization does not expire weekly. Ignore the "verification required" banner.
   - **External, Testing**: needs no domain. Leave the status on _Testing_ and add your email under **Test Users**. Authorization expires after 7 days, so re-run **Sync ▸ Authorize Health API** about weekly.
   - **Personal**: needs no domain or verification, and authorization does not expire weekly. Only the Google Account that created the project can authorize it. It is available only for a new project, created on the [Personal mode onboarding page](https://console.cloud.google.com/auth/overview/personal), and the user type cannot be changed later. That page also creates the OAuth client of step 3, so copy the Script ID (step 2) first, and enable the Google Health API in the new project.
4. Note your **Project Number** from IAM & Admin Settings.

### 2. Link Apps Script

1. In your Sheet, open **Extensions ▸ Apps Script**.
2. **Project Settings (⚙) ▸ GCP Project ▸ Change project** ▸ paste your **Project Number**.
3. Copy the **Script ID** (under Project Settings).

### 3. Configure OAuth Client

1. GCP Console ▸ **APIs & Services ▸ Credentials ▸ Create Credentials ▸ OAuth client ID** (Web application).
2. Add the **Authorized redirect URI**: `https://script.google.com/macros/d/{SCRIPT_ID}/usercallback`.
3. Copy the **Client ID** and **Client Secret**.
4. In Apps Script **Project Settings (⚙) ▸ Script Properties**, add `HEALTH_OAUTH_CLIENT_ID` and `HEALTH_OAUTH_CLIENT_SECRET`.

### 4. Deploy Code

1. Enable the Apps Script API at [Script Settings](https://script.google.com/home/usersettings).
2. Set `timeZone` in [appsscript.json](appsscript.json) to your local zone, the same one the spreadsheet uses under **File ▸ Settings**. Each deploy overwrites the time zone shown in Apps Script's Project Settings.
3. Run:

   ```bash
   npm install
   npm run login
   cp .clasp.json.example .clasp.json # Paste your Script ID under "scriptId"
   npm run deploy
   ```

### 5. Initialize & Authorize

1. Check that row 1 of the first tab has `Date` and `Weight` headers, which setup requires. Refresh the spreadsheet, then choose **Sync ▸ Run setup** and approve the sheet-access prompt. If no "Setup complete" message appears after you approve, choose **Run setup** again. It installs triggers (`syncOnEdit`, `flushPending`, `backstop`) and appends the managed columns to the first tab.
2. Choose **Sync ▸ Authorize Health API** and complete the OAuth flow.

The **Sync** menu also exposes:

- **Sync now**: sync all dirty rows immediately, waiting for the lock.
- **Resync selected rows**: clears both `Synced At` columns on selected rows and resyncs (unchanged datapoints keep their resource name). Select the rows on the synced tab (the first one); a selection on any other tab is refused.
- **Resync all rows**: clears both `Synced At` columns for every row and reconciles everything. Runs immediately; only changed datapoints are written.
- **Run setup**: append missing managed columns and rebuild triggers.
- **Run tests**: run every test suite inside Apps Script. The suites run against in-memory fakes swapped in for `SpreadsheetApp`, `PropertiesService`, `LockService`, `ScriptApp` and `UrlFetchApp`, so they never touch the live spreadsheet, the script properties, or your Health data.

To revoke access, remove the app from your Google Account's [third-party connections](https://myaccount.google.com/connections).

---

## Google Cloud caveats

### OAuth

The Google Health API uses **restricted** OAuth scopes.

- **Testing**: refresh tokens expire 7 days after consent, whether or not they are used.
- **In production**: an unverified app is limited to 100 users over the lifetime of the project. More users require Google's verification for restricted scopes. A misconfigured consent screen makes the sign-in page return `Error 500`: check **Branding** and **Authorized Domains** first.
- **Internal**: has neither the 7-day expiry nor the user cap, but needs a Google Cloud organization, through Google Workspace or [Cloud Identity Free](https://workspace.google.com/business/signup) with a custom domain. Google does not always offer the free signup.
- **Scopes**: use only the `.readonly` and `.writeonly` variants. They [replaced](https://developers.google.com/health/release-notes) the unsuffixed `googlehealth.*` scopes, for which the API returns `ACCESS_TOKEN_SCOPE_INSUFFICIENT`.

### Health API

- **`exercise` PATCH applies `interval` and `notes`**, so the script edits its datapoints in place. Until December 2026 it left `notes` unchanged although the call succeeded. The script therefore reads each edit back, and deletes and recreates the datapoint if the edit was not applied.
- **A PATCH without `dataSource.recordingMethod` resets it to `UNKNOWN`**, so the script always sends it.
- **`exercise.displayName` is set by the server**, from `exerciseType`, for every type except `OTHER`. The script sends none, and its sessions are titled "Strength training".
- **`exercise.activeDuration` is computed from the interval**, on create and on PATCH. A value from the client is ignored, so the script sends none.
- **Foreign datapoints cannot be modified.** DELETE returns `403 DATA_POINT_NOT_OWNED_BY_CLIENT` and PATCH returns `400`. Notes for a workout your watch recorded can only go on the script's own datapoint.

---

## Configuration & Tuning

Edit [Config.gs](src/Config.gs) to customize:

| Constant                                                | Default      | Effect                                                                                                                                              |
| ------------------------------------------------------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SYNTHETIC_START_HOUR` / `SYNTHETIC_DURATION_HOURS`     | 12 / 1       | Start hour and length of the synthetic exercise session                                                                                             |
| `MIN_EXERCISE_DURATION_MS` / `MAX_EXERCISE_DURATION_MS` | 10 min / 2 h | Bounds of a session timed from your edits. The minimum is also the length for a single edit. An edit later than the maximum counts as a correction. |
| `FOREIGN_MATCH_BUFFER_MS`                               | 10 min       | Slack when matching a row, or one exercise, to a recorded workout                                                                                   |
| `WORKOUT_ENTRY_MS`                                      | 10 min       | Length of the datapoint placed after a recorded workout                                                                                             |
| `WORKOUT_ENTRY_MIN_MS`                                  | 3 min        | Shortest gap between activities that it may be cut down to                                                                                          |
| `POLL_INTERVAL_MIN`                                     | 5            | Minutes between `flushPending` runs. Apps Script accepts 1, 5, 10, 15 or 30.                                                                        |
| `BACKSTOP_INTERVAL_HOURS`                               | 4            | Hours between `backstop` runs                                                                                                                       |
| `BACKSTOP_LOOKBACK_DAYS`                                | 2            | Days, counting today, whose exercise rows the `backstop` compares with recorded workouts again                                                      |
| `ORPHAN_RECONCILE_LOOKBACK_DAYS`                        | 7            | Days, counting today, that the `backstop` searches for the script's own datapoints that no row references. It never deletes foreign sessions.       |
| `STALE_RECONCILE_MAX_ROWS`                              | 10           | Most rows that may look cleared before the `backstop` leaves them all alone and fails                                                               |
| `MAX_ROWS_PER_SYNC`                                     | 100          | Most rows per pass. A higher value risks Apps Script's 6-minute limit.                                                                              |
| `MIN_BODYWEIGHT_LB` / `MAX_BODYWEIGHT_LB`               | 50 / 499     | Range outside which a `Weight` counts as unreadable                                                                                                 |
| `MIN_ROW_DATE_YEAR` / `MAX_ROW_DATE_YEAR`               | 2025 / 2049  | Years allowed in `Date`                                                                                                                             |

Run `npm run deploy` after editing. Changes to `POLL_INTERVAL_MIN` or `BACKSTOP_INTERVAL_HOURS` also need **Sync ▸ Run setup**, which rebuilds the triggers.

---

## Developing

- **Run tests locally**: `npm test` (every suite in Node.js, simulating Apps Script globals). To add a suite, create `test/<Name>.test.gs` with a `run<Name>Tests` entry point and list it in `testSuites_` in `test/Harness.gs`.
- **Run tests in Apps Script**: **Sync ▸ Run tests**, which runs every suite and reports one summary. Run a suite on its own from the editor (such as `runParserTests`) for its full PASS list.
- **Lint**: `npm run lint` (Prettier, ESLint, and the TypeScript check). `npm run format` applies the Prettier and ESLint fixes.
- **Lint markdown style**: `npm run lint:markdown` (also included in `make check`), using `.markdownlint-cli2.yaml`.
- **Mutation-check the suite**: `npm run mutate` (each catalogued mutation must make `npm test` fail).
- **Deploy**: `npm run deploy` (clasp push).

### Container checks

These targets need Docker and Make, and run in isolated containers:

| Command                          | Runs                                                           |
| -------------------------------- | -------------------------------------------------------------- |
| `make check`                     | Lint, unit tests and mutation checks                           |
| `make lint`                      | Prettier, ESLint, TypeScript, Markdown and shell script checks |
| `make test`                      | Unit tests and mutation checks                                 |
| `make test TEST_ARGS=--unit`     | Unit tests only                                                |
| `make test TEST_ARGS=--mutation` | Mutation checks only                                           |

The `npm` commands above run on the host, with the project's Node.js version and installed dependencies. The pre-commit hook formats and fixes the staged files with Prettier and ESLint.

### Dependency overrides

WORKAROUND: the `overrides` in [package.json](package.json) replace vulnerable transitive dependencies. Remove each one when its condition is met:

| Override       | Fixes                                                                                   | Remove when                                                           |
| -------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `markdownlint` | [GHSA-gg6h-894w-4m9c](https://github.com/advisories/GHSA-gg6h-894w-4m9c) in `re2js`     | `markdownlint-cli2` pulls in `re2js` 2.8.7 or later without it        |
| `katex`        | [GHSA-238p-pmpm-9mq7](https://github.com/advisories/GHSA-238p-pmpm-9mq7)                | `micromark-extension-math` accepts `katex` 0.18.2 or later            |
| `glob`         | [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) in `minimatch` | No dependency requires `glob` 10, which uses a vulnerable `minimatch` |

---

## Troubleshooting

- **403: access_denied / unverified app**: In _Testing_ mode, your email is missing from the consent screen's **Test Users** list.
- **`client_user_mismatch`**: In _Personal_ mode, sign in with the Google Account that created the project.
- **403: Could not mint UberMint from GaiaMint**: Mixed scopes in the token. Re-run **Sync ▸ Authorize Health API**.
- **`Health OAuth not configured`**: Set `HEALTH_OAUTH_CLIENT_ID` and `HEALTH_OAUTH_CLIENT_SECRET` in Script Properties.
- **Redirect URI Mismatch**: Verify the redirect URL in GCP credentials matches your Script ID.
- **A corrected value on an old row lost its original time**: Type over the cell instead of clearing it first. Clearing `Weight`, or a row's only exercise, deletes the datapoint, and its recorded time with it. Retyping the value then creates a new one, at noon on the row's `Date` unless your edits set its time.

### Failure emails

Apps Script emails you when a trigger fails:

| Cause                                                                                  | What happens                                                                                                      |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Missing columns, duplicate column headers, or expired or missing authorization         | Nothing syncs. Pending rows sync at the first poll after you fix it.                                              |
| Dates out of order, repeated or outside the allowed years                              | Nothing syncs. Each edit sends a failure until the dates are fixed; the timed triggers only log it.               |
| A Sheets service error, or a permanent API error (`400`, `401` or `403`), on some rows | The other rows still sync. The message gives the counts and names up to five failed rows, which the poll retries. |
| More than 10 rows look cleared                                                         | The `backstop` leaves them alone. See [Clearing cells](#clearing-cells).                                          |

Transient API errors do not send email. They retry automatically and appear in the **Executions** log. To limit repeat emails, change the notification setting under **Apps Script ▸ Triggers**.
