import test from "node:test";
import assert from "node:assert/strict";

import {
  addDays,
  buildMonthGrid,
  computeStats,
  createDefaultState,
  deleteCycle,
  diffDays,
  endPeriod,
  getCycleStatus,
  startPeriod,
  updateCycle
} from "../js/cycle.js";
import {
  buildBackupData,
  createStorageAdapter,
  parseBackupData
} from "../js/storage.js";
import {
  buildDailyPillICS,
  buildNextPeriodICS,
  evaluatePendingNotification
} from "../js/reminders.js";

function createMemoryStore() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k)
  };
}

test("date helpers handle month/year boundaries cleanly", () => {
  assert.equal(addDays("2026-02-27", 2), "2026-03-01");
  assert.equal(diffDays("2026-01-30", "2026-02-02"), 3);
});

test("cycle recording, averaging, and status predictions", () => {
  let state = createDefaultState();
  state = startPeriod(state, "2026-10-01", "2026-10-05");
  state = startPeriod(state, "2026-10-30", "2026-11-03"); // 29-day cycle
  state = startPeriod(state, "2026-11-28"); // 29-day cycle, open
  state = endPeriod(state, "2026-12-02"); // 5 days

  const stats = computeStats(state);
  assert.equal(stats.avgCycleLength, 29);
  assert.equal(stats.avgPeriodLength, 5);
  assert.equal(stats.regularity, "Regular");

  const statusActive = getCycleStatus(state, "2026-11-30");
  assert.equal(statusActive.isOnPeriod, true);
  assert.equal(statusActive.dayOfPeriod, 3);

  const statusUpcoming = getCycleStatus(state, "2026-12-25");
  assert.equal(statusUpcoming.isOnPeriod, false);
  assert.equal(statusUpcoming.nextPeriodStart, "2026-12-27");
  assert.equal(statusUpcoming.daysUntilNext, 2);
  assert.equal(statusUpcoming.phase, "pms");

  const statusLate = getCycleStatus(state, "2026-12-29");
  assert.equal(statusLate.phase, "late");
  assert.equal(statusLate.daysLate, 2);
});

test("auto-closes forgotten open period when new cycle starts later", () => {
  let state = createDefaultState();
  state = startPeriod(state, "2026-10-01");
  state = startPeriod(state, "2026-10-30");
  assert.equal(state.cycles[0].endDate, "2026-10-05");
  assert.equal(state.cycles[1].endDate, null);

  state = updateCycle(state, state.cycles[1].id, "2026-10-30", "2026-11-02");
  assert.equal(state.cycles[1].endDate, "2026-11-02");

  state = deleteCycle(state, state.cycles[0].id);
  assert.equal(state.cycles.length, 1);
});

test("calendar grid marks confirmed, predicted, fertile, and logged days", () => {
  let state = createDefaultState();
  state = startPeriod(state, "2026-12-01", "2026-12-05");
  state.logs["2026-12-02"] = { flow: "medium", symptoms: ["Cólica"], mood: null, note: "", pillTaken: false };

  const grid = buildMonthGrid(state, 2026, 12, "2026-12-10");
  const cells = grid.filter(Boolean);
  assert.equal(cells.length, 31);

  const day2 = cells.find((c) => c.iso === "2026-12-02");
  assert.equal(day2.isPeriod, true);
  assert.equal(day2.hasLog, true);

  // Next predicted start is Dec 29 (Dec 1 + 28)
  const day29 = cells.find((c) => c.iso === "2026-12-29");
  assert.equal(day29.isPredicted, true);

  // Ovulation estimated Dec 15 (Dec 29 - 14)
  const day15 = cells.find((c) => c.iso === "2026-12-15");
  assert.equal(day15.isOvulation, true);
});

test("PIN encryption and backup export/restore work securely", async () => {
  const mem = createMemoryStore();
  const adapter = createStorageAdapter(mem);

  let state = createDefaultState();
  state = startPeriod(state, "2026-12-10", "2026-12-14");

  await adapter.save(state, "4829");
  assert.equal(adapter.hasPinLock(), true);

  await assert.rejects(() => adapter.load("0000"), /PIN incorreto/);
  const unlocked = await adapter.load("4829");
  assert.equal(unlocked.cycles.length, 1);
  assert.equal(unlocked.cycles[0].startDate, "2026-12-10");

  // Encrypted backup
  const encryptedBackup = await buildBackupData(unlocked, "minha-senha");
  await assert.rejects(() => parseBackupData(encryptedBackup), /protegido por senha/);
  await assert.rejects(() => parseBackupData(encryptedBackup, "errada"), /PIN incorreto/);
  const restored = await parseBackupData(encryptedBackup, "minha-senha");
  assert.equal(restored.cycles[0].startDate, "2026-12-10");

  // Plain backup
  const plainBackup = await buildBackupData(unlocked);
  const restoredPlain = await parseBackupData(plainBackup);
  assert.equal(restoredPlain.cycles[0].endDate, "2026-12-14");
});

test("reminders generate discreet ICS and evaluate notifications", () => {
  let state = createDefaultState();
  state = startPeriod(state, "2026-12-01", "2026-12-05");
  state.settings.notificationsEnabled = true;
  state.settings.notifyDaysBefore = 2;
  state.settings.discreetMode = true;
  state.settings.discreetTitle = "Conferir agenda pessoal";

  const ics = buildNextPeriodICS(state, "2026-12-20");
  assert.match(ics, /BEGIN:VCALENDAR/);
  assert.match(ics, /DTSTART:20261227T090000/); // Dec 29 - 2 days
  assert.match(ics, /SUMMARY:Conferir agenda pessoal/);
  assert.doesNotMatch(ics, /menstruação/i);

  const pillIcs = buildDailyPillICS(state, "2026-12-20");
  assert.match(pillIcs, /RRULE:FREQ=DAILY/);

  const notif = evaluatePendingNotification(state, "2026-12-27", new Date("2026-12-27T10:00:00"));
  assert.ok(notif);
  assert.equal(notif.body, "Conferir agenda pessoal");

  // Deduplication once marked notified
  state.settings.lastNotifiedKey = notif.key;
  const dup = evaluatePendingNotification(state, "2026-12-27", new Date("2026-12-27T12:00:00"));
  assert.equal(dup, null);
});
