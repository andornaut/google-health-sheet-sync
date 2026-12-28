const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.resolve(__dirname, "..");
// Read from the directory so a new source file cannot be left out. Apps Script
// guarantees no load order, so none may be needed here either.
const srcFiles = fs
  .readdirSync(path.join(root, "src"))
  .filter((f) => f.endsWith(".gs"))
  .sort();
// Harness.gs, TestKit.gs and the suites, which `Sync ▸ Run tests` also runs.
const testFiles = fs
  .readdirSync(path.join(root, "test"))
  .filter((f) => f.endsWith(".gs"))
  .sort();

// Silence warn/info so the output is only the PASS/FAIL lines printed below.
const quietConsole = Object.assign({}, console, {
  warn: () => {},
  info: () => {},
});

// Minimal Utilities.formatDate stub backed by Node's Intl. Covers the format
// strings used in src/*.gs; throws on anything else so a new usage shows up
// loudly instead of silently returning wrong data.
function formatDateStub(date, tz, format) {
  const zone = tz === "GMT" || tz === "UTC" ? "UTC" : tz;
  if (format === "Z") {
    if (zone === "UTC") {
      return "+0000";
    }
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      timeZoneName: "longOffset",
      year: "numeric",
    }).formatToParts(date);
    const tzn = parts.find((p) => p.type === "timeZoneName").value;
    if (tzn === "GMT" || tzn === "UTC") {
      return "+0000";
    }
    const m = tzn.match(/GMT([+-])(\d{2}):(\d{2})/);
    if (!m) {
      throw new Error(`formatDateStub: unparseable offset "${tzn}"`);
    }
    return m[1] + m[2] + m[3];
  }
  if (format === "yyyy MM dd HH mm ss" || format === "yyyy-MM-dd HH:mm:ss") {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).formatToParts(date);
    const get = (t) => parts.find((p) => p.type === t).value;
    let h = get("hour");
    if (h === "24") {
      h = "00";
    }
    const ymdParts = [get("year"), get("month"), get("day")];
    const hmsParts = [h, get("minute"), get("second")];
    return format === "yyyy MM dd HH mm ss"
      ? ymdParts.concat(hmsParts).join(" ")
      : `${ymdParts.join("-")} ${hmsParts.join(":")}`;
  }
  if (format === "yyyy-MM-dd'T'HH:mm:ss'Z'") {
    if (zone !== "UTC") {
      throw new Error("formatDateStub: ISO Z format only stubbed for GMT/UTC");
    }
    return `${date.toISOString().slice(0, 19)}Z`;
  }
  if (format === "yyyy-MM-dd") {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(date);
    const get = (t) => parts.find((p) => p.type === t).value;
    return `${get("year")}-${get("month")}-${get("day")}`;
  }
  throw new Error(`formatDateStub: unmocked format "${format}"`);
}

// Matches appsscript.json, so a Date cell's civil date resolves the same way
// locally and in Apps Script. The suites assert on that resolution, so the two
// have to agree.
const scriptTimeZone = "America/Toronto";
const Utilities = {
  formatDate: formatDateStub,
  sleep: () => {},
};
const Session = {
  getScriptTimeZone: () => scriptTimeZone,
};

// The Apps Script services a test run does not fake. SpreadsheetApp,
// PropertiesService, LockService, ScriptApp and UrlFetchApp are absent:
// withSyncTestHarness_ in Harness.gs installs their fakes while the suites run,
// so a source file reaching for one at load time fails loudly.
const sandbox = {
  console: quietConsole,
  Utilities,
  Session,
};
vm.createContext(sandbox);

for (const f of srcFiles) {
  const code = fs.readFileSync(path.join(root, "src", f), "utf8");
  vm.runInContext(code, sandbox, { filename: `src/${f}` });
}
for (const f of testFiles) {
  const code = fs.readFileSync(path.join(root, "test", f), "utf8");
  vm.runInContext(code, sandbox, { filename: `test/${f}` });
}

const suites = vm.runInContext("runTestSuites_(testSuites_())", sandbox);
const results = suites.flatMap((suite) => suite.results);
console.log(results.join("\n"));

// A suite that runs zero tests must fail the run, or a suite that Harness.gs
// does not list, or that lost its results, stays off while CI is green.
const problems = suites
  .filter((suite) => suite.results.length === 0)
  .map((suite) => `${suite.name} ran no tests`);
testFiles
  .filter((f) => f.endsWith(".test.gs"))
  .map((f) => f.replace(".test.gs", ""))
  .forEach((name) => {
    if (!suites.some((suite) => suite.name === name)) {
      problems.push(`testSuites_ in Harness.gs does not list ${name}`);
    }
    if (vm.runInContext(`typeof run${name}Tests`, sandbox) !== "function") {
      problems.push(`${name}.test.gs has no run${name}Tests entry point`);
    }
  });
problems.forEach((problem) => console.error(problem));

const failed = results.filter((r) => r.startsWith("FAIL ")).length;
console.log(
  `\n${results.length} tests: ${results.length - failed} passed, ${failed} failed`,
);
if (failed > 0 || problems.length > 0) {
  process.exit(1);
}
