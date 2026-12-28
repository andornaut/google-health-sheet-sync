// Natural-language phrasing in the style of Fitbit's own Strength Training
// notes ("Bench press, 190 lbs, 5 sets of 5"), which the Google Health app
// summarizes into the session's card. The API has no structured slot for
// per-set strength data (Exercise.exerciseMetadata only carries hasGps /
// poolLengthMillimeters), so `notes` is the only channel.
//
// Each entry ends with a period, and the duration is its own sentence on its
// own line. Commas separate the fields WITHIN an entry, so if newlines alone
// separated the entries, anything that collapses whitespace would make entry
// and field boundaries indistinguishable. A trailing ", 30 minute session"
// would likewise read as a fourth attribute of the last exercise.
function buildNotes(durationMs, parsedExercises) {
  const lines = [];
  for (const ex of parsedExercises) {
    for (const entry of ex.entries) {
      // Non-sendable (zero-set "not yet performed") entries produce no note.
      if (!exerciseEntryIsSendable_(entry)) {
        continue;
      }
      lines.push(`${formatEntryNote_(ex.name, entry)}.`);
    }
  }
  const minutes = Math.round(durationMs / 60000);
  if (minutes > 0) {
    lines.push(`${minutes} minute session.`);
  }
  return lines.join("\n");
}

// A parsed entry is "sendable" when it represents a performed set rather than a
// zero-set "not yet performed" start marker (e.g. "200x5x0"). This is the one
// place the zero-set rule is defined; buildNotes and hasSendableExercises_ both
// consult it.
function exerciseEntryIsSendable_(entry) {
  return entry.sets !== 0;
}

// True when the parsed exercises contain at least one sendable entry. A row
// whose only entries are zero-set has timing but nothing to send to Health, so
// callers gate datapoint creation and foreign-match windows on this rather than
// on a bare entry count.
function hasSendableExercises_(parsedExercises) {
  for (const ex of parsedExercises) {
    for (const entry of ex.entries) {
      if (exerciseEntryIsSendable_(entry)) {
        return true;
      }
    }
  }
  return false;
}

function formatEntryNote_(exerciseName, entry) {
  let line = `${exerciseName}, ${entry.weight} lbs`;
  if (entry.sets !== null && entry.reps !== null) {
    const setLabel = entry.sets === 1 ? "1 set" : `${entry.sets} sets`;
    line += `, ${setLabel} of ${entry.reps}`;
  } else if (entry.reps !== null) {
    line += `, ${entry.reps}${entry.reps === 1 ? " rep" : " reps"}`;
  }
  return entry.assisted ? `${line} (assisted)` : line;
}
