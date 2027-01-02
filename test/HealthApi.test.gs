function runHealthApiTests() {
  reportTestSuite_("HealthApi");
}

function healthApiTests_({ EST, eq, t, thrownBy, throws, withStubs }) {
  t("extractDataPointName_ null/undefined -> null", () => {
    eq(extractDataPointName_(null), null);
    eq(extractDataPointName_(undefined), null);
    eq(extractDataPointName_({}), null);
  });
  t("extractDataPointName_ LRO response shape", () =>
    eq(
      extractDataPointName_({
        done: true,
        response: { name: "users/me/dataTypes/exercise/dataPoints/xyz" },
      }),
      "users/me/dataTypes/exercise/dataPoints/xyz",
    ),
  );
  t("extractDataPointName_ direct name with dataPoints segment", () =>
    eq(
      extractDataPointName_({
        name: "users/me/dataTypes/weight/dataPoints/abc",
      }),
      "users/me/dataTypes/weight/dataPoints/abc",
    ),
  );
  t("extractDataPointName_ ignores non-datapoint name", () =>
    eq(extractDataPointName_({ name: "operations/123" }), null),
  );

  t("parseOffsetSeconds_ empty -> 0", () => {
    eq(parseOffsetSeconds_(""), 0);
    eq(parseOffsetSeconds_(null), 0);
    eq(parseOffsetSeconds_(undefined), 0);
  });
  t('parseOffsetSeconds_ "3600s" -> 3600', () =>
    eq(parseOffsetSeconds_("3600s"), 3600),
  );
  t('parseOffsetSeconds_ "-18000s" -> -18000', () =>
    eq(parseOffsetSeconds_("-18000s"), -18000),
  );
  t("parseOffsetSeconds_ bare number string", () =>
    eq(parseOffsetSeconds_("7200"), 7200),
  );
  t("parseOffsetSeconds_ garbage -> 0", () =>
    eq(parseOffsetSeconds_("abc"), 0),
  );

  t("splitHealthIdsByType_ empty/null", () => {
    eq(splitHealthIdsByType_(null), { exercise: [], other: [], weight: [] });
    eq(splitHealthIdsByType_([]), { exercise: [], other: [], weight: [] });
  });
  t("splitHealthIdsByType_ buckets weight vs exercise", () =>
    eq(
      splitHealthIdsByType_([
        "users/me/dataTypes/weight/dataPoints/w1",
        "users/me/dataTypes/exercise/dataPoints/e1",
        "users/me/dataTypes/weight/dataPoints/w2",
      ]),
      {
        exercise: ["users/me/dataTypes/exercise/dataPoints/e1"],
        other: [],
        weight: [
          "users/me/dataTypes/weight/dataPoints/w1",
          "users/me/dataTypes/weight/dataPoints/w2",
        ],
      },
    ),
  );
  t("splitHealthIdsByType_ unknown type -> other", () =>
    eq(splitHealthIdsByType_(["users/me/dataTypes/sleep/dataPoints/s1"]), {
      exercise: [],
      other: ["users/me/dataTypes/sleep/dataPoints/s1"],
      weight: [],
    }),
  );
  t("splitHealthIdsByType_ malformed name -> other", () =>
    eq(
      splitHealthIdsByType_([
        "not-a-resource-name",
        "users/me/dataTypes/weight/dataPoints/ok",
      ]),
      {
        exercise: [],
        other: ["not-a-resource-name"],
        weight: ["users/me/dataTypes/weight/dataPoints/ok"],
      },
    ),
  );

  t("isNotFoundError_ true for 404", () =>
    eq(isNotFoundError_({ statusCode: 404 }), true),
  );
  t("isNotFoundError_ false for 500", () =>
    eq(isNotFoundError_({ statusCode: 500 }), false),
  );
  t("isNotFoundError_ false for null", () => eq(isNotFoundError_(null), false));

  t("buildSampleTimeFromUtc_ formats physical + civil time", () =>
    eq(buildSampleTimeFromUtc_(Date.UTC(2026, 0, 15, 17, 0, 0), -18000), {
      civilTime: {
        date: { day: 15, month: 1, year: 2026 },
        time: { hours: 12, minutes: 0, seconds: 0 },
      },
      physicalTime: "2026-01-15T17:00:00Z",
      utcOffset: "-18000s",
    }),
  );

  t("buildIntervalFromUtc_ formats interval", () =>
    eq(
      buildIntervalFromUtc_(
        Date.UTC(2026, 0, 15, 17, 0, 0),
        EST,
        Date.UTC(2026, 0, 15, 18, 0, 0),
        EST,
      ),
      {
        endTime: "2026-01-15T18:00:00Z",
        endUtcOffset: "-18000s",
        startTime: "2026-01-15T17:00:00Z",
        startUtcOffset: "-18000s",
      },
    ),
  );

  // ---- Health API request/response shaping --------------------------------
  // httpJson_ is stubbed so these stay unit tests: no UrlFetchApp fake, just
  // the payload we build and the response we parse.

  t(
    "createExerciseAt sends a STRENGTH_TRAINING payload and returns the new name",
    () => {
      let sent = null;
      const created = withStubs(
        {
          httpJson_: (method, url, payload) => {
            sent = { method, payload };
            return {
              done: true,
              response: { name: "users/1/dataTypes/exercise/dataPoints/E1" },
            };
          },
        },
        () =>
          createExerciseAt(
            Date.UTC(2026, 0, 15, 17, 0, 0),
            EST,
            Date.UTC(2026, 0, 15, 17, 30, 0),
            EST,
            "Bench press, 135 lbs, 3 sets of 5",
          ),
      );
      eq(created, "users/1/dataTypes/exercise/dataPoints/E1");
      eq(sent.method, "POST");
      eq(sent.payload.exercise.exerciseType, "STRENGTH_TRAINING");
      eq(
        Object.prototype.hasOwnProperty.call(
          sent.payload.exercise,
          "displayName",
        ),
        false,
        "displayName must not be sent",
      );
      eq(sent.payload.exercise.notes, "Bench press, 135 lbs, 3 sets of 5");
      // Neither activeDuration nor displayName is sent: the server computes
      // one from the interval and derives the other from exerciseType, so a
      // client copy of either can only drift from what Health actually stores.
      eq(
        Object.keys(sent.payload.exercise).sort(),
        ["exerciseType", "interval", "notes"],
        "only the fields the server does not write for itself",
      );
      eq(sent.payload.exercise.interval, {
        endTime: "2026-01-15T17:30:00Z",
        endUtcOffset: "-18000s",
        startTime: "2026-01-15T17:00:00Z",
        startUtcOffset: "-18000s",
      });
    },
  );

  // A create we can't track is treated as a FAILED create: throwing keeps the
  // row dirty so it retries, rather than stamping it synced and orphaning
  // whatever the server may have made.
  t("createExerciseAt throws when the create returns no resource name", () =>
    throws(
      () =>
        withStubs({ httpJson_: () => ({ done: true }) }, () =>
          createExerciseAt(0, 0, 1000, 0, "notes"),
        ),
      /no datapoint name/,
      "a nameless create must throw",
    ),
  );

  t("createWeightAt converts pounds to grams and returns the new name", () => {
    let sent = null;
    const created = withStubs(
      {
        httpJson_: (method, url, payload) => {
          sent = payload;
          return {
            done: true,
            response: { name: "users/1/dataTypes/weight/dataPoints/W1" },
          };
        },
      },
      () => createWeightAt(Date.UTC(2026, 0, 15, 17, 0, 0), EST, 185),
    );
    eq(created, "users/1/dataTypes/weight/dataPoints/W1");
    // Literal grams, not Math.round(185 * GRAMS_PER_LB): recomputing the
    // expected value with the constant under test asserts only that the
    // constant equals itself, so a wrong conversion factor would pass.
    eq(sent.weight.weightGrams, 83915);
    eq(sent.weight.sampleTime.physicalTime, "2026-01-15T17:00:00Z");
    eq(sent.weight.sampleTime.utcOffset, "-18000s");
  });

  t("createWeightAt throws when the create returns no resource name", () =>
    throws(
      () =>
        withStubs({ httpJson_: () => ({ done: true }) }, () =>
          createWeightAt(0, 0, 185),
        ),
      /no datapoint name/,
      "a nameless create must throw",
    ),
  );

  // sampleTime is mandatory in the PATCH body (the server 500s without it) and
  // the resource is identified by the URL, which must use the literal `me`.
  t("patchWeight PATCHes the me-form URL and echoes sampleTime back", () => {
    const sampleTime = {
      physicalTime: "2026-01-15T17:00:00Z",
      utcOffset: "-18000s",
    };
    let sent = null;
    withStubs(
      {
        httpJson_: (method, url, payload) => {
          sent = { method, payload, url };
          return {};
        },
      },
      () =>
        patchWeight(
          "users/123/dataTypes/weight/dataPoints/W1",
          sampleTime,
          // 187 lb converts to 84821.77 g, where rounding and truncation
          // differ.
          187,
        ),
    );
    eq(sent.method, "PATCH");
    // The whole URL, as a literal: a tail-anchored regex leaves HEALTH_API_BASE
    // unasserted, and interpolating the constant here would only assert that it
    // equals itself. This is the one place the base URL is pinned.
    eq(
      sent.url,
      "https://health.googleapis.com/v4/users/me/dataTypes/weight/dataPoints/W1",
      "the me-form resource URL under the configured API base",
    );
    eq(sent.payload, {
      dataSource: { recordingMethod: "MANUAL" },
      weight: { sampleTime, weightGrams: 84822 },
    });
  });

  // [what a read returns after the edit, whether it counts as applied]
  [
    ["New.", true],
    ["Old.", false],
  ].forEach(([notes, applied]) => {
    t(
      `updateExerciseAt returns ${applied} when a read shows "${notes}"`,
      () => {
        const start = Date.UTC(2026, 0, 15, 17, 0, 0);
        const sent = [];
        const interval = {
          endTime: "2026-01-15T17:10:00Z",
          endUtcOffset: "-18000s",
          startTime: "2026-01-15T17:00:00Z",
          startUtcOffset: "-18000s",
        };
        const result = withStubs(
          {
            httpJson_: (method, url, payload) => {
              sent.push({ method, payload, url });
              return method === "GET" ? { exercise: { interval, notes } } : {};
            },
          },
          () =>
            updateExerciseAt(
              "users/123/dataTypes/exercise/dataPoints/E1",
              {
                endOffsetSeconds: EST,
                endUtcMs: start + 10 * 60 * 1000,
                startOffsetSeconds: EST,
                startUtcMs: start,
              },
              "New.",
            ),
        );
        eq(result, applied);
        eq(sent[0], {
          method: "PATCH",
          payload: {
            dataSource: { recordingMethod: "MANUAL" },
            exercise: {
              exerciseType: "STRENGTH_TRAINING",
              interval,
              notes: "New.",
            },
          },
          url: "https://health.googleapis.com/v4/users/me/dataTypes/exercise/dataPoints/E1",
        });
      },
    );
  });

  // The projection foreign matching and orphan attribution both consume: only
  // STRENGTH_TRAINING sessions with a usable interval, sorted by start, with a
  // null googleWebClientId for device / first-party sources.
  t(
    "listStrengthOnDate keeps usable STRENGTH_TRAINING only and maps the client id",
    () => {
      const point = (name, type, startTime, endTime, app) => ({
        dataSource: { application: app },
        exercise:
          startTime === null
            ? { exerciseType: type }
            : {
                exerciseType: type,
                interval: {
                  endTime,
                  endUtcOffset: "-18000s",
                  startTime,
                  startUtcOffset: "-18000s",
                },
              },
        name,
      });
      const out = withStubs(
        {
          httpJson_: () => ({
            dataPoints: [
              point(
                "ex/late",
                "STRENGTH_TRAINING",
                "2026-01-15T22:00:00Z",
                "2026-01-15T23:00:00Z",
                { googleWebClientId: "ours" },
              ),
              point(
                "ex/early",
                "STRENGTH_TRAINING",
                "2026-01-15T14:00:00Z",
                "2026-01-15T15:00:00Z",
                null,
              ),
              point(
                "ex/running",
                "RUNNING",
                "2026-01-15T15:00:00Z",
                "2026-01-15T16:00:00Z",
                { googleWebClientId: "ours" },
              ),
              point("ex/no-interval", "STRENGTH_TRAINING", null, null, {
                googleWebClientId: "ours",
              }),
            ],
          }),
        },
        () => {
          const date = new Date(Date.UTC(2026, 0, 15, 17, 0, 0));
          eq(
            listSessionsOnDate(date).map((c) => c.name),
            ["ex/early", "ex/running", "ex/late"],
            "listSessionsOnDate keeps every type",
          );
          return listStrengthOnDate(date);
        },
      );
      eq(
        out.map((c) => c.name),
        ["ex/early", "ex/late"],
        "other exercise types and interval-less points dropped, sorted by start",
      );
      eq(
        out.map((c) => c.googleWebClientId),
        [null, "ours"],
        "a device session carries a null client id and is never treated as ours",
      );
      eq(out[1].startUtcMs, Date.UTC(2026, 0, 15, 22, 0, 0));
      eq(out[1].startUtcOffsetSeconds, EST);
    },
  );

  // This feeds weight orphan attribution, which spares a candidate unless its
  // googleWebClientId is ours. Reporting our client id for a foreign datapoint
  // (a scale, the Health app, an assistant entry) makes the backstop delete
  // data we do not own.
  t("listWeightOnDate maps the client id and spares foreign datapoints", () => {
    let sentUrl = null;
    const out = withStubs(
      {
        httpJson_: (method, url) => {
          sentUrl = url;
          return {
            dataPoints: [
              {
                dataSource: { application: { googleWebClientId: "ours" } },
                name: "users/1/dataTypes/weight/dataPoints/W1",
              },
              // Device / first-party: application is null.
              {
                dataSource: { application: null },
                name: "users/1/dataTypes/weight/dataPoints/W2",
              },
              { name: "users/1/dataTypes/weight/dataPoints/W3" }, // no dataSource at all
              { dataSource: { application: null } }, // no name: dropped
            ],
          };
        },
      },
      () => listWeightOnDate(new Date(Date.UTC(2026, 0, 15, 17, 0, 0))),
    );
    eq(out, [
      {
        googleWebClientId: "ours",
        name: "users/1/dataTypes/weight/dataPoints/W1",
      },
      {
        googleWebClientId: null,
        name: "users/1/dataTypes/weight/dataPoints/W2",
      },
      {
        googleWebClientId: null,
        name: "users/1/dataTypes/weight/dataPoints/W3",
      },
    ]);
    // The filter member is verified against the live API; a wrong one returns
    // 400 INVALID_DATA_POINT_FILTER rather than an empty list.
    eq(
      sentUrl.indexOf(encodeURIComponent("weight.sample_time.civil_time")) !==
        -1,
      true,
      sentUrl,
    );
  });

  // Paging: a day with more datapoints than one page must not silently truncate.
  // Under-listing makes orphan reconciliation miss datapoints and foreign
  // matching miss sessions, with no error either way.
  t("listWeightOnDate follows nextPageToken to the end", () => {
    const urls = [];
    const out = withStubs(
      {
        httpJson_: (method, url) => {
          urls.push(url);
          return urls.length === 1
            ? {
                dataPoints: [
                  { name: "users/1/dataTypes/weight/dataPoints/W1" },
                ],
                nextPageToken: "PAGE2",
              }
            : {
                dataPoints: [
                  { name: "users/1/dataTypes/weight/dataPoints/W2" },
                ],
              };
        },
      },
      () => listWeightOnDate(new Date(Date.UTC(2026, 0, 15, 17, 0, 0))),
    );
    eq(urls.length, 2, "the second page was requested");
    eq(
      urls[1].indexOf("pageToken=PAGE2") !== -1,
      true,
      `the token is passed back: ${urls[1]}`,
    );
    eq(
      out.map((p) => p.name),
      [
        "users/1/dataTypes/weight/dataPoints/W1",
        "users/1/dataTypes/weight/dataPoints/W2",
      ],
      "both pages are returned",
    );
  });

  // Every delete path goes through this. Names are grouped by the data type
  // parsed out of the resource name, because batchDelete lives under a
  // per-type collection URL; a wrong type means the delete silently targets the
  // wrong collection.
  t("deleteDataPointsByName batches per data type and skips junk names", () => {
    const calls = [];
    withStubs(
      {
        httpJson_: (method, url, payload) => {
          calls.push({ method, payload, url });
          return {};
        },
      },
      () =>
        eq(
          thrownBy(() =>
            deleteDataPointsByName([
              "users/1/dataTypes/exercise/dataPoints/E1",
              "users/1/dataTypes/weight/dataPoints/W1",
              "users/1/dataTypes/exercise/dataPoints/E2",
              "not-a-resource-name",
            ]),
          ),
          null,
          "a junk name does not stop the delete",
        ),
    );
    eq(calls.length, 2, "one batch per data type, junk dropped");
    eq(
      calls[0].url,
      "https://health.googleapis.com/v4/users/me/dataTypes/exercise/dataPoints:batchDelete",
    );
    eq(calls[0].payload, {
      names: [
        "users/1/dataTypes/exercise/dataPoints/E1",
        "users/1/dataTypes/exercise/dataPoints/E2",
      ],
    });
    eq(
      calls[1].url,
      "https://health.googleapis.com/v4/users/me/dataTypes/weight/dataPoints:batchDelete",
    );
    eq(calls[1].payload, {
      names: ["users/1/dataTypes/weight/dataPoints/W1"],
    });
  });

  t("deleteDataPointsByName makes no request for an empty list", () => {
    let called = 0;
    withStubs(
      {
        httpJson_: () => {
          called++;
          return {};
        },
      },
      () => {
        eq(
          thrownBy(() => deleteDataPointsByName([])),
          null,
          "empty list",
        );
        eq(
          thrownBy(() => deleteDataPointsByName(null)),
          null,
          "no list",
        );
      },
    );
    eq(called, 0, "nothing to delete means no API call");
  });

  // ---- httpJson_ transport -----------------------------------------------
  // Every other Health API test stubs httpJson_ itself, so only these exercise
  // the retry policy, the 2xx/transient classification and the statusCode
  // field. isNotFoundError_ reads that field, and the sync's 404-recovery paths
  // (weight GET, weight DELETE, exercise DELETE) all depend on it.
  const fakeFetch = (replies) => {
    const calls = [];
    const fetch = (url, options) => {
      calls.push({ options, url });
      const r = replies[Math.min(calls.length - 1, replies.length - 1)];
      if (r.throw) {
        throw new Error(r.throw);
      }
      return {
        getContentText: () => r.body,
        getResponseCode: () => r.code,
      };
    };
    return { calls, fetch };
  };
  // Runs fn with UrlFetchApp, the OAuth token and Utilities.sleep stubbed;
  // returns { result, err, calls, sleeps }. authHeaders_ caches its result in a
  // module-level binding no test can reach, so the first httpJson_ test in the
  // run is the only one that observes the token: a new test asserting a
  // different token has to be the first one, not merely added here.
  const withHttp = (replies, fn) => {
    const f = fakeFetch(replies);
    const sleeps = [];
    const out = withStubs(
      {
        UrlFetchApp: { fetch: f.fetch },
        Utilities: Object.assign({}, Utilities, {
          sleep: (ms) => sleeps.push(ms),
        }),
        getHealthAccessToken_: () => "test-token",
      },
      () => {
        try {
          return { result: fn() };
        } catch (err) {
          return { err };
        }
      },
    );
    return Object.assign(out, { calls: f.calls, sleeps });
  };

  t("httpJson_ parses a 2xx body and sends the auth header", () => {
    const r = withHttp([{ body: '{"ok":1}', code: 200 }], () =>
      httpJson_("GET", "https://example/x"),
    );
    eq(r.result, { ok: 1 });
    eq(r.calls.length, 1, "no retry on success");
    eq(r.calls[0].options.method, "GET");
    eq(r.calls[0].options.headers.Authorization, "Bearer test-token");
    eq(r.calls[0].options.headers.Accept, "application/json");
    eq(r.calls[0].options.contentType, "application/json");
    eq(
      r.calls[0].options.muteHttpExceptions,
      true,
      "codes are read, not thrown",
    );
  });

  // authHeaders_ returns from its cache on every call after the first, which is
  // a separate return path from the one that builds the headers. Asserting the
  // header on a single call leaves that path free to come back empty, which in
  // production means every request but the first goes out unauthenticated.
  // Whether the token is re-fetched cannot be asserted here: the cache lives in
  // a module-level binding no test can reset, so it is already warm by now.
  t("httpJson_ authenticates the calls that come from the header cache", () => {
    const f = fakeFetch([{ body: "{}", code: 200 }]);
    withStubs(
      {
        UrlFetchApp: { fetch: f.fetch },
        getHealthAccessToken_: () => "test-token",
      },
      () => {
        httpJson_("GET", "https://example/a");
        httpJson_("GET", "https://example/b");
      },
    );
    const headers = {
      Accept: "application/json",
      Authorization: "Bearer test-token",
    };
    eq(
      f.calls.map((c) => c.options.headers),
      [headers, headers],
      "the second call is authenticated too",
    );
  });

  // An empty 2xx body is a success, not a parse error: batchDelete answers 200
  // with no content.
  t("httpJson_ maps an empty 2xx body to {}", () => {
    const r = withHttp([{ body: "", code: 200 }], () =>
      httpJson_("POST", "https://example/x:batchDelete", { names: ["a"] }),
    );
    eq(r.result, {});
    eq(r.calls[0].options.payload, '{"names":["a"]}');
  });

  t("httpJson_ omits the payload when none is given", () => {
    const r = withHttp([{ body: "{}", code: 200 }], () =>
      httpJson_("GET", "https://example/x"),
    );
    eq("payload" in r.calls[0].options, false, "no body on a GET");
  });

  // The 2xx boundary: 299 succeeds, 300 does not. The 300 body is valid JSON on
  // purpose: with unparseable content a misclassified 300 would throw in
  // JSON.parse and the assertion would pass for the wrong reason.
  t("httpJson_ treats 299 as success and 300 as an error", () => {
    eq(
      withHttp([{ body: "{}", code: 299 }], () => httpJson_("GET", "u")).result,
      {},
    );
    const r = withHttp([{ body: '{"ok":1}', code: 300 }], () =>
      httpJson_("GET", "u"),
    );
    eq(r.result, undefined, "300 must not be read as success");
    eq(r.err && r.err.statusCode, 300);
  });

  // isNotFoundError_ reads statusCode off the thrown error. Producing it here is
  // what makes every 404-recovery path in the sync reachable.
  t("httpJson_ throws a 404 carrying statusCode, without retrying", () => {
    const r = withHttp([{ body: "gone", code: 404 }], () =>
      httpJson_("GET", "https://example/x"),
    );
    eq(r.err.statusCode, 404);
    eq(isNotFoundError_(r.err), true, "the 404-recovery paths key off this");
    eq(r.calls.length, 1, "a 404 is permanent, so it must not be retried");
    eq(r.sleeps, [], "no backoff on a permanent failure");
  });

  t("httpJson_ does not retry other 4xx errors", () => {
    const r = withHttp([{ body: "denied", code: 403 }], () =>
      httpJson_("GET", "https://example/x"),
    );
    eq(r.err.statusCode, 403);
    eq(r.calls.length, 1);
  });

  t("httpJson_ retries a 429 and returns the eventual success", () => {
    const r = withHttp(
      [
        { body: "slow down", code: 429 },
        { body: '{"ok":2}', code: 200 },
      ],
      () => httpJson_("GET", "https://example/x"),
    );
    eq(r.result, { ok: 2 });
    eq(r.calls.length, 2);
    eq(r.sleeps, [500], "one backoff before the retry");
  });

  t("httpJson_ retries a 500 and gives up after 4 attempts", () => {
    const r = withHttp([{ body: "boom", code: 500 }], () =>
      httpJson_("GET", "https://example/x"),
    );
    eq(r.calls.length, 4, "maxAttempts");
    eq(r.err.statusCode, 500);
    eq(r.sleeps, [500, 1000, 2000], "exponential backoff between attempts");
  });

  // The 5xx boundary: 599 is transient, 600 is not a server code.
  t("httpJson_ retries 599 but not 600", () => {
    eq(
      withHttp([{ body: "x", code: 599 }], () => httpJson_("GET", "u")).calls
        .length,
      4,
    );
    eq(
      withHttp([{ body: "x", code: 600 }], () => httpJson_("GET", "u")).calls
        .length,
      1,
    );
  });

  // A fetch that throws is a network fault: transient, so it retries.
  t("httpJson_ retries a thrown fetch and rethrows the last error", () => {
    const r = withHttp([{ throw: "socket closed" }], () =>
      httpJson_("GET", "https://example/x"),
    );
    eq(r.calls.length, 4);
    eq(/socket closed/.test(String(r.err)), true, String(r.err));
  });
}
