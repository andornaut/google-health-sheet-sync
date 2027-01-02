// Cached for the duration of one Apps Script execution. The OAuth2 token is
// valid for ~1 hour and Apps Script caps executions at 6 minutes, so the
// cached header cannot outlive the token. Reset between executions because
// each invocation gets a fresh V8 context.
let cachedAuthHeaders_ = null;

function authHeaders_() {
  if (cachedAuthHeaders_) {
    return cachedAuthHeaders_;
  }
  cachedAuthHeaders_ = {
    Accept: "application/json",
    Authorization: `Bearer ${getHealthAccessToken_()}`,
  };
  return cachedAuthHeaders_;
}

function httpJson_(method, url, payload) {
  const options = {
    contentType: "application/json",
    headers: authHeaders_(),
    method,
    muteHttpExceptions: true,
  };
  if (payload !== undefined) {
    options.payload = JSON.stringify(payload);
  }

  // Retry caveat: a create POST that succeeded server-side but timed out
  // client-side (UrlFetchApp.fetch throws -> transient -> retry) will be
  // re-issued, creating a second datapoint whose name we record while the
  // first is orphaned in Health. GET/batchDelete/PATCH are idempotent so
  // they retry safely. The Health API exposes no idempotency key, so this
  // is an accepted (rare) tradeoff rather than something we can guard.
  const maxAttempts = 4;
  let lastErr;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    let resp = null;
    let transient;
    try {
      resp = UrlFetchApp.fetch(url, options);
    } catch (err) {
      lastErr = err;
      transient = true;
    }
    if (resp) {
      const code = resp.getResponseCode();
      const body = resp.getContentText();
      if (code >= 200 && code < 300) {
        return body ? JSON.parse(body) : {};
      }
      lastErr = new Error(`Health API ${method} ${url} -> ${code}: ${body}`);
      lastErr.statusCode = code;
      transient = code === 429 || (code >= 500 && code < 600);
    }
    const isLastAttempt = attempt === maxAttempts - 1;
    const prefix = `Health API ${method} attempt ${attempt + 1}/${maxAttempts} failed`;
    if (!transient || isLastAttempt) {
      if (transient) {
        console.warn(`${prefix}; giving up. Error: ${lastErr}`);
      }
      throw lastErr;
    }
    const backoffMs = 500 * Math.pow(2, attempt);
    console.warn(
      `${prefix}; retrying in ${humanizeMs_(backoffMs)}. Error: ${lastErr}`,
    );
    Utilities.sleep(backoffMs);
  }
  // Unreachable: the last attempt always returns or throws inside the loop,
  // since isLastAttempt short-circuits the transient check. Kept because
  // eslint's consistent-return requires the function to end in a value or a
  // throw. Do not delete it as dead code without also satisfying that rule.
  throw lastErr;
}

// True when a thrown httpJson_ error carries an HTTP 404 (the datapoint is
// gone server-side: e.g. deleted in the Health app). Callers use this to
// recover (recreate weight, treat an exercise delete as already done) instead
// of retrying a GET/DELETE that will never succeed and wedging the row.
function isNotFoundError_(err) {
  return Boolean(err && err.statusCode === 404);
}

// True when retrying cannot succeed until someone acts: a rejected request, a
// revoked token, a missing scope or a discarded create.
function isPermanentError_(err) {
  return Boolean(
    err && (err.isPermanent || [400, 401, 403].indexOf(err.statusCode) !== -1),
  );
}

// Canonical datapoint resource name, e.g.
//   users/{user}/dataTypes/{type}/dataPoints/{id}
// Capture group 1 is the data type. No /g flag, so .exec is stateless and the
// shared instance is safe to reuse.
const DATAPOINT_NAME_RE_ =
  /^users\/[^/]+\/dataTypes\/([^/]+)\/dataPoints\/[^/]+$/;

// Rewrite a stored resource name's numeric user id to the literal `me` the
// API requires on GET/PATCH/batchDelete URLs.
function toMeName_(name) {
  return String(name).replace(/^users\/[^/]+\//, "users/me/");
}

// POST/create response is a Long-Running Operation wrapper:
//   { done: true, response: { name: "users/.../dataPoints/<id>", ... } }
// Returns the created datapoint's resource name (or null if absent).
function extractDataPointName_(createResponse) {
  if (!createResponse) {
    return null;
  }
  if (createResponse.response && createResponse.response.name) {
    return createResponse.response.name;
  }
  if (createResponse.name && /\/dataPoints\//.test(createResponse.name)) {
    return createResponse.name;
  }
  return null;
}

// Re-syncing a row reads its datapoint first, so that an off-date edit (e.g.
// correcting an old row today) keeps the recorded interval or sample time.
function getDataPoint(name) {
  const url = `${HEALTH_API_BASE}/${toMeName_(name)}`;
  return httpJson_("GET", url);
}

// Lists raw dataPoints of `dataType` whose civil time (per the AIP-160 filter
// leaf `filterMember`) falls on `date` in the script's time zone, walking every
// page. Callers apply their own projection/sort. `filterMember` is snake_case
// (e.g. 'exercise.interval.civil_start_time', 'weight.sample_time.civil_time')
// while `dataType` is the path segment in the URL, which is kebab-case: the
// heart-rate type is `heart-rate` in the path but `heart_rate` in a filter.
// Wrong spelling in the path returns 400 INVALID_PARENT_DATA_TYPE_COLLECTION,
// and wrong spelling in the filter returns 400 INVALID_DATA_POINT_FILTER.
function listDataPointsByCivilDate_(dataType, filterMember, date) {
  const startDay = ymd(date);
  const nextDay = ymd(
    new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1),
  );

  const filter = `${filterMember} >= "${startDay}" AND ${filterMember} < "${nextDay}"`;
  const url =
    `${HEALTH_API_BASE}/users/me/dataTypes/${dataType}/dataPoints` +
    `?filter=${encodeURIComponent(filter)}&pageSize=100`;

  const points = [];
  let pageToken = null;
  do {
    const pagedUrl = pageToken
      ? `${url}&pageToken=${encodeURIComponent(pageToken)}`
      : url;
    const json = httpJson_("GET", pagedUrl);
    const page = json.dataPoints || [];
    for (const p of page) {
      points.push(p);
    }
    pageToken = json.nextPageToken || null;
  } while (pageToken);
  return points;
}

// Lists the exercise datapoints of every type whose civil start time falls on
// `date` in the script's time zone, sorted ascending by start time.
function listExercisesOnDate(date) {
  const sessions = listDataPointsByCivilDate_(
    "exercise",
    "exercise.interval.civil_start_time",
    date,
  );
  sessions.sort((a, b) => {
    const aStart =
      a.exercise && a.exercise.interval && a.exercise.interval.startTime;
    const bStart =
      b.exercise && b.exercise.interval && b.exercise.interval.startTime;
    return new Date(aStart || 0) - new Date(bStart || 0);
  });
  return sessions;
}

// The OAuth web client a listed datapoint is attributed to, or null for device,
// first-party and in-app-assistant sources, whose `application` is null.
function webClientIdOf_(dataPoint) {
  const app = dataPoint.dataSource && dataPoint.dataSource.application;
  return (app && app.googleWebClientId) || null;
}

// The web clients that own the datapoints the sheet tracks, as a Set of ids:
// those carried by any listed candidate named in `trackedNames` (name -> true).
// Ours are recognised this way rather than from a configured id, so only the
// client that created what the sheet tracks counts as ours. Pure.
function ownWebClientIds_(trackedNames, candidates) {
  return new Set(
    candidates
      .filter((c) => c.googleWebClientId && trackedNames[c.name])
      .map((c) => c.googleWebClientId),
  );
}

// Lists the weight datapoints whose civil sample time falls on `date` in the
// script's time zone, as the `{ name, googleWebClientId }` that orphan
// reconciliation needs.
//
// The filter member needs its full leaf: the API rejects the bare
// `weight.sample_time` with 400 INVALID_DATA_POINT_FILTER_DATA_TYPE_MEMBER
// (measured 2026-06-09). Should the server ever reject this spelling too,
// reconcileDataPointOrphans_ catches the throw per date and deletes nothing for
// that day.
function listWeightOnDate(date) {
  const out = [];
  const points = listDataPointsByCivilDate_(
    "weight",
    "weight.sample_time.civil_time",
    date,
  );
  for (const p of points) {
    if (!p || !p.name) {
      continue;
    }
    out.push({
      googleWebClientId: webClientIdOf_(p),
      name: p.name,
    });
  }
  return out;
}

// Whole seconds: the format drops milliseconds.
function rfc3339_(utcMs) {
  return Utilities.formatDate(
    new Date(utcMs),
    "GMT",
    "yyyy-MM-dd'T'HH:mm:ss'Z'",
  );
}

function buildIntervalFromUtc_(
  startUtcMs,
  startOffsetSeconds,
  endUtcMs,
  endOffsetSeconds,
) {
  return {
    endTime: rfc3339_(endUtcMs),
    endUtcOffset: `${endOffsetSeconds}s`,
    startTime: rfc3339_(startUtcMs),
    startUtcOffset: `${startOffsetSeconds}s`,
  };
}

function buildSampleTimeFromUtc_(utcMs, offsetSeconds) {
  const p = civilDateParts_(getTz_(), new Date(utcMs));
  return {
    civilTime: {
      date: { day: p.day, month: p.month, year: p.year },
      time: { hours: p.hours, minutes: p.minutes, seconds: p.seconds },
    },
    physicalTime: rfc3339_(utcMs),
    utcOffset: `${offsetSeconds}s`,
  };
}

// Lists the exercise sessions of every type whose civil start time falls on
// `date`, sorted ascending by startUtcMs. Sync-created sessions are included:
// the callers tell them apart by name and by `googleWebClientId` (see
// webClientIdOf_ and ownWebClientIds_).
function listSessionsOnDate(date) {
  const points = listExercisesOnDate(date);
  const out = [];
  for (const p of points) {
    if (!p || !p.name) {
      continue;
    }
    const interval = p.exercise && p.exercise.interval;
    if (!interval || !interval.startTime || !interval.endTime) {
      continue;
    }
    const pStartMs = new Date(interval.startTime).getTime();
    const pEndMs = new Date(interval.endTime).getTime();
    if (isNaN(pStartMs) || isNaN(pEndMs)) {
      continue;
    }
    out.push({
      endUtcMs: pEndMs,
      endUtcOffsetSeconds: parseOffsetSeconds_(interval.endUtcOffset),
      exerciseType: p.exercise.exerciseType,
      googleWebClientId: webClientIdOf_(p),
      name: p.name,
      startUtcMs: pStartMs,
      startUtcOffsetSeconds: parseOffsetSeconds_(interval.startUtcOffset),
    });
  }
  // Already sorted by startUtcMs because listExercisesOnDate sorts by the
  // same key (interval.startTime).
  return out;
}

function listStrengthOnDate(date) {
  return listSessionsOnDate(date).filter(isStrengthSession_);
}

function isStrengthSession_(session) {
  return session.exerciseType === "STRENGTH_TRAINING";
}

// Sort Health datapoint resource names into per-data-type buckets so the
// weight and exercise sync phases can manage their IDs independently.
// Any name that doesn't match a known type goes into `other` and is left
// untouched by both phases.
function splitHealthIdsByType_(names) {
  const out = { exercise: [], other: [], weight: [] };
  (names || []).forEach((n) => {
    const m = DATAPOINT_NAME_RE_.exec(n);
    if (!m) {
      out.other.push(n);
      return;
    }
    if (m[1] === "weight") {
      out.weight.push(n);
    } else if (m[1] === "exercise") {
      out.exercise.push(n);
    } else {
      out.other.push(n);
    }
  });
  return out;
}

function parseOffsetSeconds_(raw) {
  const m = /^(-?\d+)s$/.exec(String(raw));
  if (m) {
    return Number(m[1]);
  }
  const n = Number(raw);
  return isNaN(n) ? 0 : n;
}

// The resource name in a create response. A 2xx without a parseable one leaves
// a datapoint we can't track (no ID to delete/re-sync later), so it is a failed
// create: throw so the caller retries instead of silently stamping the row
// synced and orphaning whatever may have been created server-side.
function createdNameOrThrow_(caller, createResponse) {
  const name = extractDataPointName_(createResponse);
  if (!name) {
    throw new Error(
      `${caller}: create returned no datapoint name: ${JSON.stringify(createResponse)}`,
    );
  }
  return name;
}

// Returns the created datapoint's resource name. Accepts an explicit interval
// in UTC ms plus the offsets that applied at each endpoint.
function createExerciseAt(
  startUtcMs,
  startOffsetSeconds,
  endUtcMs,
  endOffsetSeconds,
  notes,
) {
  const url = `${HEALTH_API_BASE}/users/me/dataTypes/exercise/dataPoints`;
  const payload = exercisePayload_(
    buildIntervalFromUtc_(
      startUtcMs,
      startOffsetSeconds,
      endUtcMs,
      endOffsetSeconds,
    ),
    notes,
  );
  return createdNameOrThrow_(
    "createExerciseAt",
    httpJson_("POST", url, payload),
  );
}

// The body of an exercise create or PATCH. A PATCH without a recordingMethod
// resets it to UNKNOWN (measured 2027-01-02).
function exercisePayload_(interval, notes) {
  return {
    dataSource: { recordingMethod: "MANUAL" },
    exercise: {
      // No activeDuration: the server computes it from the interval and ignores
      // the client's value (measured 2026-08-19).
      //
      // No displayName: for every exerciseType except OTHER, the server ignores
      // the client's value and derives the card's title from exerciseType
      // (confirmed by the Health API team in 2026-08).
      exerciseType: "STRENGTH_TRAINING",
      interval,
      notes,
    },
  };
}

// Change an exercise datapoint's interval and notes in place, which keeps its
// resource name. Returns whether a read shows the change: until December 2026
// the API answered 200 and left `notes` as they were.
function updateExerciseAt(name, interval, notes) {
  httpJson_(
    "PATCH",
    `${HEALTH_API_BASE}/${toMeName_(name)}`,
    exercisePayload_(
      buildIntervalFromUtc_(
        interval.startUtcMs,
        interval.startOffsetSeconds,
        interval.endUtcMs,
        interval.endOffsetSeconds,
      ),
      notes,
    ),
  );
  return exerciseUnchanged_(
    getDataPoint(name),
    interval.startUtcMs,
    interval.endUtcMs,
    notes,
  );
}

// Returns the created datapoint's resource name.
function createWeightAt(sampleUtcMs, sampleOffsetSeconds, lbs) {
  const grams = Math.round(lbs * GRAMS_PER_LB);
  const url = `${HEALTH_API_BASE}/users/me/dataTypes/weight/dataPoints`;
  const payload = {
    dataSource: { recordingMethod: "MANUAL" },
    weight: {
      sampleTime: buildSampleTimeFromUtc_(sampleUtcMs, sampleOffsetSeconds),
      weightGrams: grams,
    },
  };
  return createdNameOrThrow_("createWeightAt", httpJson_("POST", url, payload));
}

// Update a weight datapoint in place, which keeps its createTime and resource
// name. The body MUST include sampleTime: the API answers any PATCH body without
// it with 500 INTERNAL. It must also include the recordingMethod, which is
// otherwise reset to UNKNOWN (measured 2027-01-02). `name` is omitted because
// the URL identifies the resource (AIP-134).
function patchWeight(name, sampleTime, lbs) {
  const url = `${HEALTH_API_BASE}/${toMeName_(name)}`;
  const grams = Math.round(lbs * GRAMS_PER_LB);
  const payload = {
    dataSource: { recordingMethod: "MANUAL" },
    weight: { sampleTime, weightGrams: grams },
  };
  httpJson_("PATCH", url, payload);
}

// Delete previously-created datapoints. Groups by data type and calls
// batchDelete per type. Throws on API failure so the caller can keep the
// IDs in the sheet and retry next sync (otherwise we orphan datapoints in
// Health that the script no longer tracks).
//
// The Health API is picky about the parent/name combination on batchDelete:
//   - URL parent MUST be `users/me/dataTypes/{type}` (literal "me", not the
//     numeric user id).
//   - body names MUST be the canonical numeric form returned by the API.
// Mixing these yields opaque 400 / 500 errors.
function deleteDataPointsByName(names) {
  if (!names || names.length === 0) {
    return;
  }
  const byType = {};
  names.forEach((n) => {
    const m = DATAPOINT_NAME_RE_.exec(n);
    if (!m) {
      console.warn(
        `deleteDataPointsByName: unparseable name "${n}"; skipping.`,
      );
      return;
    }
    const dataType = m[1];
    (byType[dataType] = byType[dataType] || []).push(n);
  });
  Object.keys(byType).forEach((dataType) => {
    const url = `${HEALTH_API_BASE}/users/me/dataTypes/${dataType}/dataPoints:batchDelete`;
    httpJson_("POST", url, { names: byType[dataType] });
  });
}
