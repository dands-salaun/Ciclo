import { addDays, formatDateBR, getCycleStatus, todayLocalISO } from "./cycle.js";

function escapeICS(text) {
  return String(text || "")
    .replace(/\\/g, "\\\\")
    .replace(/\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
}

function toICSDateTime(isoDate, hhmm = "09:00") {
  const [y, m, d] = isoDate.split("-");
  const [hh, mm] = hhmm.split(":");
  return `${y}${m}${d}T${hh}${mm}00`;
}

function toICSStamp(date = new Date()) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const mm = String(date.getUTCMinutes()).padStart(2, "0");
  const ss = String(date.getUTCSeconds()).padStart(2, "0");
  return `${y}${m}${d}T${hh}${mm}${ss}Z`;
}

/**
 * Generates an .ics calendar file for the next predicted period reminder.
 */
export function buildNextPeriodICS(state, todayIso = todayLocalISO()) {
  const status = getCycleStatus(state, todayIso);
  if (!status.nextPeriodStart) {
    throw new Error("Registre pelo menos um ciclo antes de gerar o lembrete.");
  }

  const daysBefore = state.settings.notifyDaysBefore;
  let reminderDate = addDays(status.nextPeriodStart, -daysBefore);
  if (reminderDate < todayIso) {
    reminderDate = todayIso;
  }

  const summary = state.settings.discreetMode
    ? state.settings.discreetTitle
    : `Ciclo previsto para ${formatDateBR(status.nextPeriodStart)}`;

  const description = state.settings.discreetMode
    ? "Lembrete agendado pelo seu diário pessoal (modo discreto)."
    : `Sua próxima menstruação está prevista para ${formatDateBR(status.nextPeriodStart, true)}.`;

  const dtStart = toICSDateTime(reminderDate, "09:00");
  const dtEnd = toICSDateTime(reminderDate, "09:15");
  const uid = `ciclo-${status.nextPeriodStart}@local.app`;

  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Meu Ciclo//Local PWA//PT-BR",
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${toICSStamp()}`,
    `DTSTART:${dtStart}`,
    `DTEND:${dtEnd}`,
    `SUMMARY:${escapeICS(summary)}`,
    `DESCRIPTION:${escapeICS(description)}`,
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    `DESCRIPTION:${escapeICS(summary)}`,
    "TRIGGER:PT0M",
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
    ""
  ].join("\r\n");
}

/**
 * Generates a daily recurring .ics reminder for pill/medication/vitamin.
 */
export function buildDailyPillICS(state, todayIso = todayLocalISO()) {
  const time = state.settings.pillReminderTime || "09:00";
  const summary = state.settings.discreetMode
    ? "Lembrete diário pessoal"
    : "Lembrete diário: tomar medicação/anticoncepcional";

  const dtStart = toICSDateTime(todayIso, time);
  const [hh, mm] = time.split(":").map(Number);
  const endMinutes = hh * 60 + mm + 5;
  const endHH = String(Math.floor(endMinutes / 60) % 24).padStart(2, "0");
  const endMM = String(endMinutes % 60).padStart(2, "0");
  const dtEnd = toICSDateTime(todayIso, `${endHH}:${endMM}`);

  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Meu Ciclo//Local PWA//PT-BR",
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:ciclo-diario-${time.replace(":", "")}@local.app`,
    `DTSTAMP:${toICSStamp()}`,
    `DTSTART:${dtStart}`,
    `DTEND:${dtEnd}`,
    "RRULE:FREQ=DAILY",
    `SUMMARY:${escapeICS(summary)}`,
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    `DESCRIPTION:${escapeICS(summary)}`,
    "TRIGGER:PT0M",
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
    ""
  ].join("\r\n");
}

/**
 * Evaluates whether any browser notification should fire right now.
 */
export function evaluatePendingNotification(state, todayIso = todayLocalISO(), now = new Date()) {
  if (!state.settings.notificationsEnabled) return null;

  const status = getCycleStatus(state, todayIso);
  const discreet = state.settings.discreetMode;
  const lastKey = state.settings.lastNotifiedKey || "";

  // 1. Forgot to mark end
  if (status.possiblyForgotEnd) {
    const key = `forgot-end:${todayIso}`;
    if (lastKey !== key) {
      return {
        key,
        title: discreet ? "Lembrete" : "Confirmar fim do ciclo",
        body: discreet
          ? state.settings.discreetTitle
          : `Já se passaram ${status.dayOfPeriod} dias desde o início. A menstruação já terminou?`,
        detail: `Já se passaram ${status.dayOfPeriod} dias desde o início. A menstruação já terminou?`
      };
    }
  }

  // 2. Upcoming or due today
  if (
    status.daysUntilNext !== null &&
    status.daysUntilNext >= 0 &&
    status.daysUntilNext <= state.settings.notifyDaysBefore &&
    !status.isOnPeriod
  ) {
    const key = `upcoming:${todayIso}`;
    if (lastKey !== key) {
      const bodyExplicit =
        status.daysUntilNext === 0
          ? "Sua menstruação está prevista para começar hoje."
          : `Faltam cerca de ${status.daysUntilNext} ${status.daysUntilNext === 1 ? "dia" : "dias"} para a próxima menstruação.`;
      return {
        key,
        title: discreet ? "Lembrete" : "Previsão do ciclo",
        body: discreet ? state.settings.discreetTitle : bodyExplicit,
        detail: bodyExplicit
      };
    }
  }

  // 3. Daily pill reminder
  if (state.settings.pillReminderEnabled) {
    const todayLog = state.logs[todayIso];
    if (!todayLog || !todayLog.pillTaken) {
      const nowHHMM = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
      if (nowHHMM >= state.settings.pillReminderTime) {
        const key = `pill:${todayIso}`;
        if (lastKey !== key) {
          return {
            key,
            title: discreet ? "Lembrete" : "Lembrete de medicação",
            body: discreet ? state.settings.discreetTitle : "Hora do seu cuidado diário programado.",
            detail: "Hora do seu cuidado diário programado."
          };
        }
      }
    }
  }

  return null;
}

export async function dispatchBrowserNotification(title, body, detail = "") {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") {
    return false;
  }

  const options = {
    body,
    badge: "./icons/badge-96.png",
    tag: "meu-ciclo-lembrete",
    renotify: true,
    data: { detail: detail || body }
  };

  try {
    if ("serviceWorker" in navigator) {
      const reg = await navigator.serviceWorker.ready;
      if (reg && typeof reg.showNotification === "function") {
        await reg.showNotification(title, options);
        return true;
      }
    }
    new Notification(title, options);
    return true;
  } catch {
    return false;
  }
}

export function downloadTextFile(filename, content, mimeType = "text/plain;charset=utf-8") {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
