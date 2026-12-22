const MS_PER_DAY = 86_400_000;

/**
 * Creates a fresh default state object.
 */
export function createDefaultState() {
  return {
    version: 1,
    settings: {
      defaultCycleLength: 28,
      defaultPeriodLength: 5,
      showFertileWindow: true,
      notifyDaysBefore: 2,
      notifyForgotEndDays: 8,
      discreetMode: true,
      discreetTitle: "Confira seu app quando puder",
      pillReminderEnabled: false,
      pillReminderTime: "09:00",
      notificationsEnabled: false,
      lastNotifiedKey: ""
    },
    cycles: [],
    logs: {}
  };
}

/**
 * Formats a Date object in local time as YYYY-MM-DD.
 */
export function todayLocalISO(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Validates and parses YYYY-MM-DD to UTC midnight timestamp.
 */
export function parseISODate(iso) {
  if (typeof iso !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    throw new Error(`Data inválida: ${iso}`);
  }
  const [y, m, d] = iso.split("-").map(Number);
  const ts = Date.UTC(y, m - 1, d);
  const check = new Date(ts);
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() !== m - 1 ||
    check.getUTCDate() !== d
  ) {
    throw new Error(`Data inexistente: ${iso}`);
  }
  return ts;
}

export function formatUTCToISO(ts) {
  const d = new Date(ts);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function addDays(iso, days) {
  return formatUTCToISO(parseISODate(iso) + days * MS_PER_DAY);
}

export function diffDays(startIso, endIso) {
  return Math.round((parseISODate(endIso) - parseISODate(startIso)) / MS_PER_DAY);
}

export function formatDateBR(iso, includeYear = false) {
  const [y, m, d] = iso.split("-");
  const months = [
    "jan", "fev", "mar", "abr", "mai", "jun",
    "jul", "ago", "set", "out", "nov", "dez"
  ];
  const label = `${Number(d)} de ${months[Number(m) - 1]}`;
  return includeYear ? `${label} de ${y}` : label;
}

function generateId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `c_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function sortCycles(cycles) {
  return [...cycles].sort((a, b) => a.startDate.localeCompare(b.startDate));
}

/**
 * Ensures any imported or loaded state has valid structure.
 */
export function normalizeState(raw) {
  const base = createDefaultState();
  if (!raw || typeof raw !== "object") return base;

  const settings = { ...base.settings, ...(raw.settings || {}) };
  settings.defaultCycleLength = clampInt(settings.defaultCycleLength, 18, 45, 28);
  settings.defaultPeriodLength = clampInt(settings.defaultPeriodLength, 2, 12, 5);
  settings.notifyDaysBefore = clampInt(settings.notifyDaysBefore, 0, 7, 2);
  settings.notifyForgotEndDays = clampInt(settings.notifyForgotEndDays, 5, 14, 8);
  settings.showFertileWindow = Boolean(settings.showFertileWindow);
  settings.discreetMode = Boolean(settings.discreetMode);
  settings.discreetTitle =
    typeof settings.discreetTitle === "string" && settings.discreetTitle.trim()
      ? settings.discreetTitle.trim().slice(0, 80)
      : base.settings.discreetTitle;
  if (settings.discreetTitle === "Lembrete pessoal — confira seu app") {
    settings.discreetTitle = base.settings.discreetTitle;
  }
  settings.pillReminderEnabled = Boolean(settings.pillReminderEnabled);
  settings.pillReminderTime = /^\d{2}:\d{2}$/.test(settings.pillReminderTime || "")
    ? settings.pillReminderTime
    : "09:00";
  settings.notificationsEnabled = Boolean(settings.notificationsEnabled);
  settings.lastNotifiedKey = typeof settings.lastNotifiedKey === "string" ? settings.lastNotifiedKey : "";

  const cycles = [];
  if (Array.isArray(raw.cycles)) {
    for (const item of raw.cycles) {
      if (!item || typeof item.startDate !== "string") continue;
      try {
        parseISODate(item.startDate);
        let endDate = null;
        if (item.endDate) {
          parseISODate(item.endDate);
          if (item.endDate >= item.startDate) {
            endDate = item.endDate;
          }
        }
        cycles.push({
          id: typeof item.id === "string" && item.id ? item.id : generateId(),
          startDate: item.startDate,
          endDate
        });
      } catch {
        // Skip invalid date entries cleanly
      }
    }
  }

  const logs = {};
  if (raw.logs && typeof raw.logs === "object") {
    for (const [dateKey, entry] of Object.entries(raw.logs)) {
      try {
        parseISODate(dateKey);
        if (entry && typeof entry === "object") {
          logs[dateKey] = {
            flow: ["light", "medium", "heavy"].includes(entry.flow) ? entry.flow : null,
            symptoms: Array.isArray(entry.symptoms) ? entry.symptoms.filter((s) => typeof s === "string") : [],
            mood: typeof entry.mood === "string" ? entry.mood : null,
            note: typeof entry.note === "string" ? entry.note.slice(0, 300) : "",
            pillTaken: Boolean(entry.pillTaken)
          };
        }
      } catch {
        // Skip invalid log date
      }
    }
  }

  return {
    version: 1,
    settings,
    cycles: sortCycles(cycles),
    logs
  };
}

function clampInt(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/**
 * Computes learned cycle statistics from recorded cycles.
 */
export function computeStats(state) {
  const cycles = sortCycles(state.cycles);
  const defaultCycle = state.settings.defaultCycleLength;
  const defaultPeriod = state.settings.defaultPeriodLength;

  const cycleLengths = [];
  for (let i = 0; i < cycles.length - 1; i++) {
    const gap = diffDays(cycles[i].startDate, cycles[i + 1].startDate);
    if (gap >= 15 && gap <= 60) {
      cycleLengths.push(gap);
    }
  }

  const periodLengths = [];
  for (const c of cycles) {
    if (c.endDate) {
      const len = diffDays(c.startDate, c.endDate) + 1;
      if (len >= 1 && len <= 15) {
        periodLengths.push(len);
      }
    }
  }

  const recentCycles = cycleLengths.slice(-6);
  const recentPeriods = periodLengths.slice(-6);

  const avgCycleLength = recentCycles.length
    ? Math.round(recentCycles.reduce((a, b) => a + b, 0) / recentCycles.length)
    : defaultCycle;

  const avgPeriodLength = recentPeriods.length
    ? Math.round(recentPeriods.reduce((a, b) => a + b, 0) / recentPeriods.length)
    : defaultPeriod;

  let regularity = "Sem histórico";
  if (recentCycles.length >= 2) {
    const spread = Math.max(...recentCycles) - Math.min(...recentCycles);
    if (spread <= 4) regularity = "Regular";
    else if (spread <= 8) regularity = "Leve variação";
    else regularity = "Irregular";
  }

  return {
    avgCycleLength,
    avgPeriodLength,
    recordedCyclesCount: cycles.length,
    validIntervalsCount: recentCycles.length,
    regularity,
    cycleLengths: recentCycles,
    periodLengths: recentPeriods
  };
}

/**
 * Records the start of a menstrual period on startDate.
 */
export function startPeriod(state, startDate, endDate = null) {
  parseISODate(startDate);
  if (endDate) {
    parseISODate(endDate);
    if (endDate < startDate) {
      throw new Error("A data de término não pode ser anterior ao início.");
    }
  }

  const cycles = sortCycles(state.cycles).map((c) => ({ ...c }));

  // Check if a cycle already starts very close to this date (within 7 days)
  const nearby = cycles.find((c) => Math.abs(diffDays(c.startDate, startDate)) <= 7);
  if (nearby) {
    nearby.startDate = startDate;
    if (endDate) {
      nearby.endDate = endDate;
    } else if (nearby.endDate && nearby.endDate < startDate) {
      nearby.endDate = null;
    }
    return { ...state, cycles: sortCycles(cycles) };
  }

  // If there's an older open cycle, close it automatically using default period length
  const openOlder = cycles.find((c) => c.endDate === null && c.startDate < startDate);
  if (openOlder) {
    const fallbackEnd = addDays(openOlder.startDate, state.settings.defaultPeriodLength - 1);
    openOlder.endDate = fallbackEnd < startDate ? fallbackEnd : addDays(startDate, -1);
  }

  cycles.push({
    id: generateId(),
    startDate,
    endDate
  });

  return { ...state, cycles: sortCycles(cycles) };
}

/**
 * Marks the end of the currently active (or latest matching) period.
 */
export function endPeriod(state, endDate) {
  parseISODate(endDate);
  const cycles = sortCycles(state.cycles).map((c) => ({ ...c }));
  if (cycles.length === 0) {
    throw new Error("Nenhum ciclo registrado ainda.");
  }

  // Prefer open cycle starting on or before endDate
  let target = [...cycles]
    .reverse()
    .find((c) => c.endDate === null && c.startDate <= endDate);

  if (!target) {
    target = [...cycles].reverse().find((c) => c.startDate <= endDate);
  }

  if (!target) {
    throw new Error("A data de término é anterior ao último início registrado.");
  }

  if (diffDays(target.startDate, endDate) > 20) {
    throw new Error("Intervalo muito longo desde o início. Registre um novo ciclo ou ajuste a data.");
  }

  target.endDate = endDate;
  return { ...state, cycles: sortCycles(cycles) };
}

export function updateCycle(state, id, startDate, endDate) {
  parseISODate(startDate);
  if (endDate) {
    parseISODate(endDate);
    if (endDate < startDate) {
      throw new Error("A data de término não pode ser anterior ao início.");
    }
  }
  const cycles = state.cycles.map((c) =>
    c.id === id ? { ...c, startDate, endDate: endDate || null } : c
  );
  return { ...state, cycles: sortCycles(cycles) };
}

export function deleteCycle(state, id) {
  return {
    ...state,
    cycles: state.cycles.filter((c) => c.id !== id)
  };
}

/**
 * Computes current cycle status and predictions for a given date (usually today).
 */
export function getCycleStatus(state, todayIso = todayLocalISO()) {
  const stats = computeStats(state);
  const cycles = sortCycles(state.cycles);

  if (cycles.length === 0) {
    return {
      phase: "empty",
      stats,
      activeCycle: null,
      lastCycle: null,
      isOnPeriod: false,
      possiblyForgotEnd: false,
      cycleDay: null,
      dayOfPeriod: null,
      nextPeriodStart: null,
      daysUntilNext: null,
      daysLate: 0,
      ovulationDate: null,
      fertileStart: null,
      fertileEnd: null
    };
  }

  // Find latest cycle that starts on or before today (or fallback to latest overall)
  const pastOrCurrent = cycles.filter((c) => c.startDate <= todayIso);
  const lastCycle = pastOrCurrent.length ? pastOrCurrent[pastOrCurrent.length - 1] : cycles[cycles.length - 1];

  const cycleDay = diffDays(lastCycle.startDate, todayIso) + 1;
  const nextPeriodStart = addDays(lastCycle.startDate, stats.avgCycleLength);
  const daysUntilNext = diffDays(todayIso, nextPeriodStart);
  const ovulationDate = addDays(nextPeriodStart, -14);
  const fertileStart = addDays(ovulationDate, -4);
  const fertileEnd = addDays(ovulationDate, 1);

  const isOpenPeriod = lastCycle.endDate === null && todayIso >= lastCycle.startDate;
  const isWithinClosedPeriod =
    lastCycle.endDate !== null && todayIso >= lastCycle.startDate && todayIso <= lastCycle.endDate;

  // Treat open period as active if <= 14 days (or if user hasn't started next cycle yet, flag forgotEnd after threshold)
  const isOnPeriod = isWithinClosedPeriod || (isOpenPeriod && cycleDay <= 14);
  const possiblyForgotEnd =
    isOpenPeriod && cycleDay >= state.settings.notifyForgotEndDays;

  let phase = "follicular";
  let daysLate = 0;

  if (todayIso < lastCycle.startDate) {
    phase = "future";
  } else if (isOnPeriod) {
    phase = "period";
  } else if (daysUntilNext < 0) {
    phase = "late";
    daysLate = -daysUntilNext;
  } else if (daysUntilNext === 0) {
    phase = "due_today";
  } else if (state.settings.showFertileWindow && todayIso >= fertileStart && todayIso <= fertileEnd) {
    phase = "fertile";
  } else if (daysUntilNext <= 4) {
    phase = "pms";
  } else if (todayIso > ovulationDate) {
    phase = "luteal";
  } else {
    phase = "follicular";
  }

  return {
    phase,
    stats,
    activeCycle: isOnPeriod ? lastCycle : null,
    lastCycle,
    isOnPeriod,
    possiblyForgotEnd,
    cycleDay: cycleDay >= 1 ? cycleDay : null,
    dayOfPeriod: isOnPeriod ? cycleDay : null,
    nextPeriodStart,
    daysUntilNext,
    daysLate,
    ovulationDate,
    fertileStart,
    fertileEnd
  };
}

/**
 * Generates calendar metadata for all days in a given year & month (1-12).
 */
export function buildMonthGrid(state, year, month, todayIso = todayLocalISO()) {
  const stats = computeStats(state);
  const cycles = sortCycles(state.cycles);
  const firstOfMonth = `${year}-${String(month).padStart(2, "0")}-01`;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const lastOfMonth = `${year}-${String(month).padStart(2, "0")}-${String(daysInMonth).padStart(2, "0")}`;

  // Weekday (0 = Sunday .. 6 = Saturday)
  const firstWeekday = new Date(parseISODate(firstOfMonth)).getUTCDay();

  // Build confirmed period days set
  const confirmedPeriodDays = new Set();
  const periodStarts = new Set();
  for (const c of cycles) {
    periodStarts.add(c.startDate);
    const end = c.endDate
      ? c.endDate
      : addDays(c.startDate, Math.max(0, stats.avgPeriodLength - 1));
    // For open cycle, only mark up to max(today, predicted end) if it's recent
    const cappedEnd = c.endDate ? end : (todayIso > c.startDate && diffDays(c.startDate, todayIso) < 12 ? (todayIso > end ? todayIso : end) : end);
    const len = Math.min(20, Math.max(0, diffDays(c.startDate, cappedEnd)));
    for (let i = 0; i <= len; i++) {
      const d = addDays(c.startDate, i);
      if (d >= firstOfMonth && d <= lastOfMonth) {
        confirmedPeriodDays.add(d);
      }
    }
  }

  // Build predicted period & fertile days
  const predictedPeriodDays = new Set();
  const fertileDays = new Set();
  const ovulationDays = new Set();

  if (cycles.length > 0) {
    const lastCycle = cycles[cycles.length - 1];
    // Generate up to 12 future cycles from lastCycle
    for (let k = 1; k <= 12; k++) {
      const predStart = addDays(lastCycle.startDate, k * stats.avgCycleLength);
      const predEnd = addDays(predStart, stats.avgPeriodLength - 1);
      const ovul = addDays(predStart, -14);
      const fertStart = addDays(ovul, -4);
      const fertEnd = addDays(ovul, 1);

      if (predStart > addDays(lastOfMonth, 35)) break;

      for (let i = 0; i < stats.avgPeriodLength; i++) {
        const d = addDays(predStart, i);
        if (d >= firstOfMonth && d <= lastOfMonth && !confirmedPeriodDays.has(d)) {
          predictedPeriodDays.add(d);
        }
      }

      if (state.settings.showFertileWindow) {
        for (let i = 0; i <= 5; i++) {
          const d = addDays(fertStart, i);
          if (
            d >= firstOfMonth &&
            d <= lastOfMonth &&
            !confirmedPeriodDays.has(d) &&
            !predictedPeriodDays.has(d)
          ) {
            fertileDays.add(d);
          }
        }
        if (
          ovul >= firstOfMonth &&
          ovul <= lastOfMonth &&
          !confirmedPeriodDays.has(ovul) &&
          !predictedPeriodDays.has(ovul)
        ) {
          ovulationDays.add(ovul);
        }
      }
    }
  }

  const cells = [];
  for (let i = 0; i < firstWeekday; i++) {
    cells.push(null);
  }
  for (let day = 1; day <= daysInMonth; day++) {
    const iso = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    const log = state.logs[iso] || null;
    const hasLog = Boolean(
      log && (log.flow || (log.symptoms && log.symptoms.length > 0) || log.mood || (log.note && log.note.trim()) || log.pillTaken)
    );
    cells.push({
      day,
      iso,
      isToday: iso === todayIso,
      isPeriod: confirmedPeriodDays.has(iso),
      isPeriodStart: periodStarts.has(iso),
      isPredicted: predictedPeriodDays.has(iso),
      isFertile: fertileDays.has(iso),
      isOvulation: ovulationDays.has(iso),
      hasLog
    });
  }

  return cells;
}
