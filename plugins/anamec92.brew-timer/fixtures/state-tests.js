// Node 状态测试：在插件目录运行 node fixtures/state-tests.js
// 覆盖新装默认今天、原位升级跨日保留、显式开关和开始/下一泡/结束/重置。

var fs = require("fs");
var path = require("path");
var vm = require("vm");

var root = path.join(__dirname, "..");
var code = fs.readFileSync(path.join(root, "main.js"), "utf8");
var sandbox = { console: console, Date: Date, Math: Math, Array: Array, String: String, isFinite: isFinite };
vm.createContext(sandbox);
vm.runInContext(code, sandbox);

var failed = 0;
var passed = 0;

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

function loadFixture(name) {
    return JSON.parse(fs.readFileSync(path.join(__dirname, name), "utf8"));
}

function refresh(input) {
    return sandbox.refresh(clone(input));
}

function action(input, id) {
    var next = clone(input);
    next.action = { id: id };
    return sandbox.action(next);
}

function assertEqual(actual, expected, message) {
    var left = JSON.stringify(actual);
    var right = JSON.stringify(expected);
    if (left !== right) {
        failed += 1;
        console.error("FAIL " + message + "\n  expected " + right + "\n  actual   " + left);
        return;
    }
    passed += 1;
}

function assert(condition, message) {
    if (!condition) {
        failed += 1;
        console.error("FAIL " + message);
        return;
    }
    passed += 1;
}

function canvasDate(result) {
    var nodes = result.canvas && result.canvas.nodes ? result.canvas.nodes : [];
    for (var i = 0; i < nodes.length; i++) {
        if (typeof nodes[i].text === "string" && /^\d{4}-\d{2}-\d{2}$/.test(nodes[i].text)) {
            return nodes[i].text;
        }
    }
    return null;
}

function canvasHint(result) {
    var nodes = result.canvas && result.canvas.nodes ? result.canvas.nodes : [];
    for (var i = 0; i < nodes.length; i++) {
        var text = nodes[i].text;
        if (typeof text === "string" && (text.indexOf("自动用今天") === 0 || text.indexOf("今天 ") === 0)) {
            return text;
        }
    }
    return null;
}

// ---- 原位升级：维护者复现场景 ----
var upgrade = loadFixture("upgrade-cross-day.json");
var first = refresh(upgrade);
console.log("upgrade-cross-day first refresh storage: " + JSON.stringify(first.storage));
assertEqual(first.storage.date, "2026-12-03", "upgrade keeps legacy date");
assertEqual(first.storage.count, 2, "upgrade keeps count");
assertEqual(first.storage.steeps, [38, 51], "upgrade keeps steeps");
assertEqual(first.storage.start, 1796367000, "upgrade keeps running start");
assertEqual(first.storage.legacy, true, "upgrade stamps legacy restore");
assertEqual(canvasDate(first), "2026-12-03", "upgrade canvas shows old date");
assertEqual(canvasHint(first), "今天 12-04", "upgrade canvas hints today without switching");
assertEqual(first.status.state, "running", "upgrade stays running");
assert(first.status.label.indexOf("第3泡 计时中") >= 0, "upgrade still timing the third steep");

var secondInput = clone(upgrade);
secondInput.storage = first.storage;
secondInput.now = upgrade.now + 60000;
var second = refresh(secondInput);
console.log("upgrade-cross-day second refresh storage: " + JSON.stringify(second.storage));
assertEqual(second.storage.date, "2026-12-03", "second refresh still keeps legacy date");
assertEqual(second.storage.count, 2, "second refresh keeps count");
assertEqual(second.storage.steeps, [38, 51], "second refresh keeps steeps");
assertEqual(second.storage.start, 1796367000, "second refresh keeps running start");

var midnightInput = clone(upgrade);
midnightInput.storage = first.storage;
midnightInput.now = upgrade.now + 3600000;
midnightInput.today = "2026-12-05";
var midnight = refresh(midnightInput);
assertEqual(midnight.storage.date, "2026-12-03", "later midnight refresh keeps legacy date");
assertEqual(midnight.storage.count, 2, "later midnight refresh keeps count");
assertEqual(midnight.storage.steeps, [38, 51], "later midnight refresh keeps steeps");
assertEqual(midnight.storage.start, 1796367000, "later midnight refresh keeps running start");

var switched = clone(secondInput);
switched.settings = { drink: "龙井", date: "2026-12-03", use_today: "true" };
var afterSwitch = refresh(switched);
assertEqual(afterSwitch.storage.date, "2026-12-04", "explicit use_today switches to today");
assertEqual(afterSwitch.storage.count, 0, "switching to today starts a new round");
assertEqual(afterSwitch.storage.steeps, [], "switching to today clears old steeps");
assertEqual(afterSwitch.storage.start, null, "switching to today clears running start");
assertEqual(afterSwitch.storage.legacy, false, "explicit switch leaves legacy restore");

var manual = clone(secondInput);
manual.settings = { drink: "龙井", date: "2026-12-03", use_today: "false" };
var afterManual = refresh(manual);
assertEqual(afterManual.storage.date, "2026-12-03", "explicit manual date stays on specified day");
assertEqual(afterManual.storage.count, 2, "explicit manual date keeps count");
assertEqual(afterManual.storage.start, 1796367000, "explicit manual date keeps start");

// ---- 新装默认今天 ----
var fresh = refresh({
    settings: { drink: "龙井", date: "2026-11-30" },
    storage: null,
    now: 1796281200000,
    today: "2026-12-03"
});
assertEqual(fresh.storage.date, "2026-12-03", "fresh install uses today");
assertEqual(fresh.storage.legacy, false, "fresh install is not legacy");
assertEqual(canvasHint(fresh), "自动用今天", "fresh install shows auto today");
assertEqual(fresh.storage.count, 0, "fresh install starts empty");

var autoToday = refresh(loadFixture("auto-today.json"));
assertEqual(autoToday.storage.date, "2026-12-03", "auto-today fixture uses today");
assertEqual(canvasHint(autoToday), "自动用今天", "auto-today fixture hint");

var nextDayFresh = refresh({
    settings: { drink: "龙井", date: "2026-12-03" },
    storage: {
        v: 1,
        date: "2026-12-03",
        start: 1796281105,
        count: 2,
        steeps: [38, 51],
        legacy: false
    },
    now: 1796367600000,
    today: "2026-12-04"
});
assertEqual(nextDayFresh.storage.date, "2026-12-04", "fresh 1.1.0 storage auto-advances next day");
assertEqual(nextDayFresh.storage.count, 0, "fresh 1.1.0 next day starts a new round");
assertEqual(nextDayFresh.storage.start, null, "fresh 1.1.0 next day does not carry yesterday timer");

// ---- 显式开关 ----
var explicitAuto = refresh({
    settings: { drink: "龙井", date: "2026-12-03", use_today: "true" },
    storage: { v: 1, date: "2026-12-03", start: 1796367000, count: 2, steeps: [38, 51] },
    now: 1796367600000,
    today: "2026-12-04"
});
assertEqual(explicitAuto.storage.date, "2026-12-04", "explicit true uses today even with old storage");
assertEqual(explicitAuto.storage.count, 0, "explicit true starts a new round on the next day");

var explicitManual = refresh(loadFixture("manual-date.json"));
assertEqual(explicitManual.storage.date, "2026-11-30", "manual-date fixture keeps specified date");
assertEqual(explicitManual.storage.count, 2, "manual-date fixture keeps records");
assertEqual(canvasHint(explicitManual), "今天 12-03", "manual-date fixture hints today");

var idleHistory = refresh(loadFixture("idle-history.json"));
assertEqual(idleHistory.storage.count, 3, "idle-history keeps count");
assertEqual(idleHistory.status.label, "龙井 · 上一泡 第3泡", "idle-history last steep label");

var running = refresh(loadFixture("running.json"));
assertEqual(running.storage.start, 1796281105, "running fixture keeps start");
assertEqual(running.status.state, "running", "running fixture stays running");

var changedDate = refresh(loadFixture("new-date.json"));
assertEqual(changedDate.storage.date, "2026-12-03", "changed specified date starts the new date");
assertEqual(changedDate.storage.count, 0, "changed specified date does not keep old records");

// ---- 动作流转 ----
var session = {
    settings: { drink: "茶", use_today: "true" },
    storage: null,
    now: 1796281200000,
    today: "2026-12-03"
};
var started = action(session, "next");
assertEqual(started.storage.start, 1796281200, "start records current unix seconds");
assertEqual(started.storage.count, 0, "start does not increment count yet");
assertEqual(started.status.state, "running", "start enters running");

var afterSteep = clone(session);
afterSteep.storage = started.storage;
afterSteep.now = 1796281238000;
var nextSteep = action(afterSteep, "next");
assertEqual(nextSteep.storage.count, 1, "next records the first steep");
assertEqual(nextSteep.storage.steeps, [38], "next stores 38 seconds");
assertEqual(nextSteep.storage.start, 1796281238, "next starts the following steep");

var ending = clone(afterSteep);
ending.storage = nextSteep.storage;
ending.now = 1796281289000;
var ended = action(ending, "end");
assertEqual(ended.storage.count, 2, "end records the second steep");
assertEqual(ended.storage.steeps, [38, 51], "end stores 51 seconds");
assertEqual(ended.storage.start, null, "end stops the timer");
assertEqual(ended.status.label, "茶 · 上一泡 第2泡", "idle display shows last steep");

var resetInput = clone(ending);
resetInput.storage = ended.storage;
var reset = action(resetInput, "reset");
assertEqual(reset.storage.count, 0, "reset clears count");
assertEqual(reset.storage.steeps, [], "reset clears steeps");
assertEqual(reset.storage.start, null, "reset clears start");

if (failed) {
    console.error(failed + " failed, " + passed + " passed");
    process.exit(1);
}
console.log(passed + " passed");
