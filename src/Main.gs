function setup() {
  ensureManagedColumns();
  installTriggers();
  toast_(
    "Setup complete. If you have not authorized yet, use Sync ▸ Authorize Health API.",
    10,
  );
}

function onOpen() {
  console.info("onOpen: installing Sync menu");
  SpreadsheetApp.getUi()
    .createMenu("Sync")
    .addItem("Sync now", "runSyncNow")
    .addItem("Resync selected rows", "resyncSelectedRows")
    .addItem("Resync all rows", "resyncAllRows")
    .addSeparator()
    .addItem("Run setup", "setup")
    .addItem("Authorize Health API", "authorizeHealthApi")
    .addSeparator()
    // Defined in test/Harness.gs, which is deployed with the sources.
    .addItem("Run tests", "runAllTests")
    .addToUi();
}

function authorizeHealthApi() {
  const ui = SpreadsheetApp.getUi();
  let service;
  try {
    service = getHealthService();
  } catch (err) {
    toast_(`Setup needed: ${String(err.message || err)}`, 30);
    return;
  }
  // Always offer the link, even with a stored token: completing the flow
  // replaces it, which is what a token with the wrong scopes needs.
  const url = service.getAuthorizationUrl();
  const html =
    `<p>Click the link below, sign in with the Google account that owns your Google Health ` +
    `data, and grant the requested scopes.</p>` +
    `<p><a href="${url}" target="_blank" rel="noopener">Authorize Google Health API</a></p>` +
    `<p>After the success page appears, you can close that tab and return here.</p>`;
  ui.showModalDialog(
    HtmlService.createHtmlOutput(html).setWidth(480).setHeight(220),
    "Authorize Google Health",
  );
}

function installTriggers() {
  const handlers = new Set(["syncOnEdit", "flushPending", "backstop"]);
  ScriptApp.getProjectTriggers().forEach((t) => {
    if (handlers.has(t.getHandlerFunction())) {
      ScriptApp.deleteTrigger(t);
    }
  });

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  ScriptApp.newTrigger("syncOnEdit").forSpreadsheet(ss).onEdit().create();
  ScriptApp.newTrigger("flushPending")
    .timeBased()
    .everyMinutes(POLL_INTERVAL_MIN)
    .create();
  ScriptApp.newTrigger("backstop")
    .timeBased()
    .everyHours(BACKSTOP_INTERVAL_HOURS)
    .create();
}

function syncOnEdit(e) {
  // Mark first, validate second. onEditMarkDirty does the fast, lock-free work
  // (clear stamps, advance edit timestamps, bump the dirty generation) and
  // makes no Health API calls, so an edit made while the dates are invalid is
  // recorded with its real edit time and syncs on the first poll after the fix.
  let marked = false;
  try {
    marked = onEditMarkDirty(e);
  } catch (err) {
    console.error(`syncOnEdit error: ${err}`);
  }
  // Thrown uncaught so Apps Script emails the owner about the failed trigger
  // execution: the edit that broke the rule is the moment to alarm. The
  // time-based triggers (flushPending, backstop) log and skip instead, so a
  // standing violation doesn't email every cycle.
  const violation = validateRowDates_();
  if (violation) {
    toast_(`Nothing syncs until the dates are fixed: ${violation}`, 30);
    throw new Error(`syncOnEdit: date validation failed: ${violation}`);
  }
  if (!marked) {
    return;
  }
  // Immediate sync under a non-blocking lock (lockWaitMs=0): if another sync
  // holds the lock, the row stays dirty for the next flushPending poll. An
  // unrecoverable throw is logged here (vs. re-thrown for an owner email as in
  // flushPending) since onEdit fires constantly; the poll handles the email.
  try {
    syncDirtyRows(0);
  } catch (err) {
    console.error(`syncOnEdit error: ${err}`);
  }
}

function flushPending() {
  // No foreign-match re-review here: the backstop re-dirties rows for that, so
  // an idle poll makes no Health API calls.
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty(PENDING_DIRTY_KEY)) {
    console.info("flushPending: no pending edits, skipping");
    return;
  }
  // Validation sits after the fast-path return above so an idle poll stays a
  // single PropertiesService read (no sheet I/O); nothing can sync without
  // pending work, so the late check gates every sync all the same.
  if (dateValidationBlocksTrigger_("flushPending")) {
    return;
  }
  console.info("flushPending: pending edits detected, syncing");
  syncDirtyRows(0);
}

// "Sync now" is an explicit manual action: syncs all dirty rows immediately,
// waiting for the script lock (unlike the automatic triggers, which skip when
// the lock is held). If the user keeps editing afterward, the row goes dirty
// again and the next sync reconciles the Health datapoint(s).
function runSyncNow() {
  if (dateValidationBlocksManual_()) {
    return;
  }
  runSyncAndToast_("Synced");
}

// Manual sync entry points share this wrapper so an unexpected throw from
// syncDirtyRows (e.g. readRows can't find the Date column) surfaces as a
// toast instead of Apps Script's modal error dialog. The error is re-thrown
// so it still lands in Executions for diagnosis.
function runSyncAndToast_(verb) {
  let result;
  try {
    result = syncDirtyRows(LOCK_WAIT_MS);
  } catch (err) {
    toast_(`Sync failed: ${String(err.message || err)}`, 30);
    throw err;
  }
  toastSyncResult_(result, verb);
}

// The Synced At columns, as reDirtyRows_ takes them, or null after telling the
// user that setup has not added them.
function syncedAtColumnsOrToast_(sheet) {
  const { exerciseSyncedAtCol, weightSyncedAtCol } = columnNumbers_(
    getHeaderMap_(sheet).map,
  );
  if (!exerciseSyncedAtCol || !weightSyncedAtCol) {
    toast_(MISSING_COLUMNS_MESSAGE, 30);
    return null;
  }
  return { exerciseCol: exerciseSyncedAtCol, weightCol: weightSyncedAtCol };
}

function resyncSelectedRows() {
  if (dateValidationBlocksManual_()) {
    return;
  }
  const sheet = getSheet_();
  const syncedAtCols = syncedAtColumnsOrToast_(sheet);
  if (!syncedAtCols) {
    return;
  }
  // The selection is spreadsheet-global: it belongs to whichever tab is
  // focused, not necessarily the synced one (always the first tab, per
  // getSheet_). Re-dirtying by row number from another tab's selection would
  // hit unrelated rows here, so require the synced tab to be active.
  const activeSheet = SpreadsheetApp.getActiveSpreadsheet().getActiveSheet();
  if (activeSheet.getSheetId() !== sheet.getSheetId()) {
    toast_(`Select rows on the "${sheet.getName()}" tab first.`, 10);
    return;
  }
  const rows = {};
  // Null when nothing is selected at all.
  const rangeList = sheet.getActiveRangeList();
  if (!rangeList) {
    toast_("No data rows selected.", 10);
    return;
  }
  const ranges = rangeList.getRanges();
  // Clamp to the data range. A whole-column selection (clicking the column
  // header) reports the full sheet height, which would re-dirty every empty row
  // below the data and spend the pass on thousands of stamp writes.
  const lastDataRow = sheet.getLastRow();
  for (const range of ranges) {
    const start = range.getRow();
    const end = Math.min(start + range.getNumRows() - 1, lastDataRow);
    for (let row = start; row <= end; row++) {
      if (row >= 2) {
        rows[row] = true;
      }
    }
  }
  const rowNums = Object.keys(rows);
  if (rowNums.length === 0) {
    toast_("No data rows selected.", 10);
    return;
  }
  reDirtyRows_(rowNums.map(Number), syncedAtCols);
  runSyncAndToast_("Resynced");
}

function resyncAllRows() {
  if (dateValidationBlocksManual_()) {
    return;
  }
  const sheet = getSheet_();
  const syncedAtCols = syncedAtColumnsOrToast_(sheet);
  if (!syncedAtCols) {
    return;
  }
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) {
    toast_("No data rows.", 10);
    return;
  }
  const dataRowCount = lastRow - 1;

  const blanks = [];
  for (let i = 0; i < dataRowCount; i++) {
    blanks.push([""]);
  }
  const { exerciseCol, weightCol } = syncedAtCols;
  sheet.getRange(2, exerciseCol, dataRowCount, 1).setValues(blanks);
  sheet.getRange(2, weightCol, dataRowCount, 1).setValues(blanks);
  SpreadsheetApp.flush();
  markPendingDirty_();

  runSyncAndToast_("Resynced");
}

function formatSyncResult_(result, verb) {
  if (!result) {
    return "Sync skipped (another run holds the lock). Try again shortly.";
  }
  let msg = `${verb} ${result.ok} row(s)`;
  if (result.errors > 0) {
    msg += `, ${result.errors} error(s)`;
  }
  if (result.deferred > 0) {
    msg += `, ${result.deferred} deferred`;
  }
  msg += ".";
  if (result.errors > 0) {
    msg += "\n\nSee Executions for details.";
  }
  return msg;
}

function toastSyncResult_(result, verb) {
  const seconds = result && result.errors > 0 ? 30 : 10;
  toast_(formatSyncResult_(result, verb), seconds);
}
