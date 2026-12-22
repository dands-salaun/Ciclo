import {
  addDays,
  buildMonthGrid,
  computeStats,
  createDefaultState,
  deleteCycle,
  diffDays,
  endPeriod,
  formatDateBR,
  getCycleStatus,
  startPeriod,
  todayLocalISO,
  updateCycle
} from "./cycle.js";
import {
  buildBackupData,
  createStorageAdapter,
  parseBackupData
} from "./storage.js";
import {
  buildDailyPillICS,
  buildNextPeriodICS,
  dispatchBrowserNotification,
  downloadTextFile,
  evaluatePendingNotification
} from "./reminders.js";

const storage = createStorageAdapter();

let appState = createDefaultState();
let activePin = null;
let currentTab = "today";
let calYear;
let calMonth;
let selectedCalIso = todayLocalISO();
let deferredInstallPrompt = null;
let hiddenSince = null;

// DOM refs
const pinScreen = document.getElementById("pin-screen");
const pinPromptText = document.getElementById("pin-prompt-text");
const pinDots = document.getElementById("pin-dots");
const pinError = document.getElementById("pin-error");
const pinKeypad = document.getElementById("pin-keypad");
const appShell = document.getElementById("app-shell");
const toastEl = document.getElementById("toast");

const modalBackdrop = document.getElementById("modal-backdrop");
const modalTitle = document.getElementById("modal-title");
const modalBody = document.getElementById("modal-body");
const modalClose = document.getElementById("modal-close");

function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.remove("hidden");
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => toastEl.classList.add("hidden"), 2800);
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function persistState(nextState = appState) {
  appState = await storage.save(nextState, activePin);
  renderAll();
}

/* ---------------- PIN LOCK ---------------- */
let pinBuffer = "";

function updatePinDots() {
  const spans = pinDots.querySelectorAll("span");
  spans.forEach((s, idx) => s.classList.toggle("filled", idx < pinBuffer.length));
}

function showPinLock(message = "Digite seu PIN de 4 números para acessar") {
  pinBuffer = "";
  pinError.textContent = "";
  pinPromptText.textContent = message;
  updatePinDots();
  appShell.classList.add("hidden");
  pinScreen.classList.remove("hidden");
}

function unlockSuccess() {
  pinScreen.classList.add("hidden");
  appShell.classList.remove("hidden");
  renderAll();
  checkAndNotify();
}

pinKeypad.addEventListener("click", async (e) => {
  const btn = e.target.closest("button");
  if (!btn) return;
  const key = btn.dataset.key;
  pinError.textContent = "";

  if (key === "clear") {
    pinBuffer = "";
    updatePinDots();
    return;
  }
  if (key === "back") {
    pinBuffer = pinBuffer.slice(0, -1);
    updatePinDots();
    return;
  }
  if (/^\d$/.test(key) && pinBuffer.length < 4) {
    pinBuffer += key;
    updatePinDots();
    if (pinBuffer.length === 4) {
      try {
        const loaded = await storage.load(pinBuffer);
        activePin = pinBuffer;
        appState = loaded;
        unlockSuccess();
      } catch {
        pinBuffer = "";
        updatePinDots();
        pinError.textContent = "PIN incorreto. Tente novamente.";
      }
    }
  }
});

/* ---------------- MODAL ---------------- */
function openModal(title, renderFn) {
  modalTitle.textContent = title;
  modalBody.innerHTML = "";
  renderFn(modalBody);
  modalBackdrop.classList.remove("hidden");
}

function closeModal() {
  modalBackdrop.classList.add("hidden");
  modalBody.innerHTML = "";
}

modalClose.addEventListener("click", closeModal);
modalBackdrop.addEventListener("click", (e) => {
  if (e.target === modalBackdrop) closeModal();
});

/* ---------------- NAVIGATION ---------------- */
document.querySelectorAll(".nav-item").forEach((btn) => {
  btn.addEventListener("click", () => {
    currentTab = btn.dataset.tab;
    document.querySelectorAll(".nav-item").forEach((n) => n.classList.toggle("active", n === btn));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === `tab-${currentTab}`));
    if (currentTab === "calendar") renderCalendar();
    if (currentTab === "history") renderHistory();
    if (currentTab === "settings") renderSettings();
  });
});

/* ---------------- TODAY TAB ---------------- */
function renderToday() {
  const todayIso = todayLocalISO();
  const status = getCycleStatus(appState, todayIso);
  const hero = document.getElementById("today-hero");

  let badgeText = "Seu ciclo";
  let badgeClass = "";
  let titleText = "";
  let subtitleText = "";
  let primaryBtnHtml = "";
  let secondaryBtnHtml = "";

  if (status.phase === "empty") {
    badgeText = "Primeiro passo";
    titleText = "Bem-vinda ao seu diário";
    subtitleText = "Registre o início da sua última ou atual menstruação para calcular suas previsões.";
    primaryBtnHtml = `<button id="btn-hero-start-today" class="btn btn-primary btn-full" type="button">Menstruação começou hoje</button>`;
    secondaryBtnHtml = `<button id="btn-hero-pick-date" class="btn btn-secondary btn-full" type="button">Informar outra data</button>`;
  } else if (status.isOnPeriod) {
    badgeText = "Menstruação ativa";
    titleText = `${status.dayOfPeriod}º dia de menstruação`;
    const predEnd = addDays(status.activeCycle.startDate, status.stats.avgPeriodLength - 1);
    subtitleText =
      predEnd >= todayIso
        ? `Previsão de término por volta de ${formatDateBR(predEnd)}.`
        : "Quando terminar, toque abaixo para encerrar este ciclo.";
    primaryBtnHtml = `<button id="btn-hero-end-today" class="btn btn-primary btn-full" type="button">Menstruação terminou hoje</button>`;
    secondaryBtnHtml = `<button id="btn-hero-pick-end" class="btn btn-secondary btn-full" type="button">Terminou em outro dia / ajustar início</button>`;
  } else {
    if (status.phase === "late") {
      badgeText = "Atenção suave";
      badgeClass = "amber";
      titleText = `${status.daysLate} ${status.daysLate === 1 ? "dia" : "dias"} após a previsão`;
      subtitleText = `Previsão era ${formatDateBR(status.nextPeriodStart)}. Ciclos variam naturalmente; marque abaixo quando começar.`;
    } else if (status.phase === "due_today") {
      badgeText = "Previsão para hoje";
      titleText = "Ciclo previsto para hoje";
      subtitleText = `${status.cycleDay}º dia do ciclo atual.`;
    } else if (status.phase === "fertile") {
      badgeText = "Janela fértil estimada";
      badgeClass = "sage";
      titleText = `Faltam cerca de ${status.daysUntilNext} dias`;
      subtitleText = `${status.cycleDay}º dia do ciclo • Próxima prevista em ${formatDateBR(status.nextPeriodStart)}.`;
    } else {
      badgeText = `${status.cycleDay}º dia do ciclo`;
      titleText = `Faltam cerca de ${status.daysUntilNext} ${status.daysUntilNext === 1 ? "dia" : "dias"}`;
      subtitleText = `Próxima menstruação prevista para ${formatDateBR(status.nextPeriodStart)}.`;
    }

    primaryBtnHtml = `<button id="btn-hero-start-today" class="btn btn-primary btn-full" type="button">Menstruação começou hoje</button>`;
    secondaryBtnHtml = `<button id="btn-hero-pick-date" class="btn btn-secondary btn-full" type="button">Começou ontem / outro dia</button>`;
  }

  hero.innerHTML = `
    <span class="hero-badge ${badgeClass}">${badgeText}</span>
    <h1 class="hero-title">${titleText}</h1>
    <p class="hero-subtitle">${subtitleText}</p>
    <div class="hero-actions">
      ${primaryBtnHtml}
      ${secondaryBtnHtml}
    </div>
  `;

  // Bind Hero actions
  const btnStartToday = document.getElementById("btn-hero-start-today");
  if (btnStartToday) {
    btnStartToday.addEventListener("click", async () => {
      await persistState(startPeriod(appState, todayIso));
      showToast("Início marcado para hoje.");
    });
  }

  const btnPickDate = document.getElementById("btn-hero-pick-date");
  if (btnPickDate) {
    btnPickDate.addEventListener("click", () => openStartDateModal(todayIso));
  }

  const btnEndToday = document.getElementById("btn-hero-end-today");
  if (btnEndToday) {
    btnEndToday.addEventListener("click", async () => {
      try {
        await persistState(endPeriod(appState, todayIso));
        showToast("Término registrado!");
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  const btnPickEnd = document.getElementById("btn-hero-pick-end");
  if (btnPickEnd) {
    btnPickEnd.addEventListener("click", () => openEditCycleModal(status.activeCycle));
  }

  // Forgot-end banner
  const forgotBanner = document.getElementById("forgot-end-banner");
  forgotBanner.classList.toggle("hidden", !status.possiblyForgotEnd);

  // Daily pill card
  const pillCard = document.getElementById("pill-card");
  pillCard.classList.toggle("hidden", !appState.settings.pillReminderEnabled);
  if (appState.settings.pillReminderEnabled) {
    const taken = Boolean(appState.logs[todayIso]?.pillTaken);
    document.getElementById("pill-status-text").textContent = taken
      ? "Marcado como tomado hoje ✓"
      : `Horário programado: ${appState.settings.pillReminderTime}`;
    const btnPill = document.getElementById("btn-toggle-pill-today");
    btnPill.textContent = taken ? "Desmarcar" : "Marcar hoje";
  }

  // Daily log section
  document.getElementById("today-date-label").textContent = formatDateBR(todayIso);
  const log = appState.logs[todayIso] || { flow: null, symptoms: [], mood: null, note: "" };

  document.querySelectorAll("#today-flow-chips .select-chip").forEach((chip) => {
    chip.classList.toggle("active", log.flow === chip.dataset.flow);
  });
  document.querySelectorAll("#today-symptom-chips .select-chip").forEach((chip) => {
    chip.classList.toggle("active", (log.symptoms || []).includes(chip.dataset.symptom));
  });
  document.querySelectorAll("#today-mood-chips .select-chip").forEach((chip) => {
    chip.classList.toggle("active", log.mood === chip.dataset.mood);
  });
  document.getElementById("today-note").value = log.note || "";
}

function getOrCreateLog(iso) {
  const existing = appState.logs[iso] || { flow: null, symptoms: [], mood: null, note: "", pillTaken: false };
  return {
    flow: existing.flow || null,
    symptoms: [...(existing.symptoms || [])],
    mood: existing.mood || null,
    note: existing.note || "",
    pillTaken: Boolean(existing.pillTaken)
  };
}

document.getElementById("today-flow-chips").addEventListener("click", async (e) => {
  const btn = e.target.closest(".select-chip");
  if (!btn) return;
  const iso = todayLocalISO();
  const log = getOrCreateLog(iso);
  log.flow = log.flow === btn.dataset.flow ? null : btn.dataset.flow;
  await persistState({ ...appState, logs: { ...appState.logs, [iso]: log } });
});

document.getElementById("today-symptom-chips").addEventListener("click", async (e) => {
  const btn = e.target.closest(".select-chip");
  if (!btn) return;
  const iso = todayLocalISO();
  const log = getOrCreateLog(iso);
  const sym = btn.dataset.symptom;
  if (log.symptoms.includes(sym)) {
    log.symptoms = log.symptoms.filter((s) => s !== sym);
  } else {
    log.symptoms.push(sym);
  }
  await persistState({ ...appState, logs: { ...appState.logs, [iso]: log } });
});

document.getElementById("today-mood-chips").addEventListener("click", async (e) => {
  const btn = e.target.closest(".select-chip");
  if (!btn) return;
  const iso = todayLocalISO();
  const log = getOrCreateLog(iso);
  log.mood = log.mood === btn.dataset.mood ? null : btn.dataset.mood;
  await persistState({ ...appState, logs: { ...appState.logs, [iso]: log } });
});

document.getElementById("btn-save-today-note").addEventListener("click", async () => {
  const iso = todayLocalISO();
  const log = getOrCreateLog(iso);
  log.note = document.getElementById("today-note").value.trim();
  await persistState({ ...appState, logs: { ...appState.logs, [iso]: log } });
  showToast("Anotação salva.");
});

document.getElementById("btn-toggle-pill-today").addEventListener("click", async () => {
  const iso = todayLocalISO();
  const log = getOrCreateLog(iso);
  log.pillTaken = !log.pillTaken;
  await persistState({ ...appState, logs: { ...appState.logs, [iso]: log } });
});

document.getElementById("btn-quick-end").addEventListener("click", () => {
  const status = getCycleStatus(appState, todayLocalISO());
  if (status.activeCycle) openEditCycleModal(status.activeCycle);
});

function openStartDateModal(defaultDate) {
  openModal("Registrar início da menstruação", (container) => {
    container.innerHTML = `
      <label class="stack-field">
        <span>Data de início</span>
        <input id="modal-start-date" type="date" value="${defaultDate}" max="${todayLocalISO()}" />
      </label>
      <label class="stack-field">
        <span>Data de término (opcional — deixe em branco se ainda estiver menstruada)</span>
        <input id="modal-end-date" type="date" max="${todayLocalISO()}" />
      </label>
      <div class="modal-actions">
        <button id="modal-yesterday" type="button" class="btn btn-secondary btn-sm">Foi ontem</button>
        <button id="modal-save-start" type="button" class="btn btn-primary btn-sm">Salvar</button>
      </div>
    `;

    container.querySelector("#modal-yesterday").addEventListener("click", () => {
      container.querySelector("#modal-start-date").value = addDays(todayLocalISO(), -1);
    });

    container.querySelector("#modal-save-start").addEventListener("click", async () => {
      const start = container.querySelector("#modal-start-date").value;
      const end = container.querySelector("#modal-end-date").value || null;
      if (!start) return showToast("Escolha uma data de início.");
      try {
        await persistState(startPeriod(appState, start, end));
        closeModal();
        showToast("Ciclo registrado!");
      } catch (err) {
        showToast(err.message);
      }
    });
  });
}

function openEditCycleModal(cycle) {
  openModal("Editar ciclo", (container) => {
    container.innerHTML = `
      <label class="stack-field">
        <span>Início</span>
        <input id="edit-cycle-start" type="date" value="${cycle.startDate}" />
      </label>
      <label class="stack-field">
        <span>Término (opcional)</span>
        <input id="edit-cycle-end" type="date" value="${cycle.endDate || ""}" />
      </label>
      <div class="modal-actions">
        <button id="edit-cycle-delete" type="button" class="btn btn-danger-ghost btn-sm">Excluir</button>
        <button id="edit-cycle-save" type="button" class="btn btn-primary btn-sm">Salvar</button>
      </div>
    `;

    container.querySelector("#edit-cycle-save").addEventListener("click", async () => {
      const s = container.querySelector("#edit-cycle-start").value;
      const e = container.querySelector("#edit-cycle-end").value || null;
      try {
        await persistState(updateCycle(appState, cycle.id, s, e));
        closeModal();
        showToast("Ciclo atualizado.");
      } catch (err) {
        showToast(err.message);
      }
    });

    container.querySelector("#edit-cycle-delete").addEventListener("click", async () => {
      await persistState(deleteCycle(appState, cycle.id));
      closeModal();
      showToast("Registro excluído.");
    });
  });
}

/* ---------------- CALENDAR TAB ---------------- */
function initCalendarCursor() {
  const now = new Date();
  calYear = now.getFullYear();
  calMonth = now.getMonth() + 1;
}

function renderCalendar() {
  const monthDate = new Date(Date.UTC(calYear, calMonth - 1, 1));
  const label = monthDate.toLocaleDateString("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" });
  document.getElementById("cal-month-label").textContent = label;
  document.getElementById("legend-fertile").classList.toggle("hidden", !appState.settings.showFertileWindow);

  const todayIso = todayLocalISO();
  const cells = buildMonthGrid(appState, calYear, calMonth, todayIso);
  const grid = document.getElementById("cal-grid");
  grid.innerHTML = "";

  for (const cell of cells) {
    if (!cell) {
      const emptyEl = document.createElement("div");
      emptyEl.className = "cal-cell empty";
      grid.appendChild(emptyEl);
      continue;
    }

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cal-cell";
    if (cell.isPeriod) btn.classList.add("period");
    else if (cell.isPredicted) btn.classList.add("predicted");
    else if (cell.isOvulation) btn.classList.add("ovulation");
    else if (cell.isFertile) btn.classList.add("fertile");

    if (cell.isToday) btn.classList.add("today");
    if (cell.iso === selectedCalIso) btn.classList.add("selected");

    btn.textContent = String(cell.day);
    if (cell.hasLog) {
      const dot = document.createElement("span");
      dot.className = "cal-log-dot";
      btn.appendChild(dot);
    }

    btn.addEventListener("click", () => {
      selectedCalIso = cell.iso;
      renderCalendar();
      renderCalendarDayDetail(cell);
    });
    grid.appendChild(btn);
  }

  const matched = cells.find((c) => c && c.iso === selectedCalIso);
  if (matched) renderCalendarDayDetail(matched);
}

function renderCalendarDayDetail(cell) {
  const detail = document.getElementById("cal-day-detail");
  const log = appState.logs[cell.iso];
  const tags = [];
  if (cell.isPeriod) tags.push("Menstruação registrada");
  else if (cell.isPredicted) tags.push("Previsão de menstruação");
  else if (cell.isOvulation) tags.push("Dia estimado de ovulação");
  else if (cell.isFertile) tags.push("Janela fértil estimada");

  const flowLabels = { light: "Fluxo leve", medium: "Fluxo médio", heavy: "Fluxo intenso" };
  const details = [];
  if (log?.flow) details.push(flowLabels[log.flow]);
  if (log?.symptoms?.length) details.push(`Sintomas: ${log.symptoms.map(escapeHtml).join(", ")}`);
  if (log?.mood) details.push(`Humor: ${escapeHtml(log.mood)}`);
  if (log?.note) details.push(`Nota: "${escapeHtml(log.note)}"`);

  detail.innerHTML = `
    <div class="section-head">
      <strong>${formatDateBR(cell.iso, true)}</strong>
      <div class="pin-btn-group">
        <button id="cal-act-start" type="button" class="btn btn-secondary btn-sm">Marcar início</button>
        <button id="cal-act-end" type="button" class="btn btn-secondary btn-sm">Marcar fim</button>
      </div>
    </div>
    <p class="muted-sm">${tags.length ? tags.join(" • ") : "Sem eventos do ciclo marcados neste dia."}</p>
    ${details.length ? `<p class="muted-sm" style="margin-top:6px;">${details.join(" • ")}</p>` : ""}
  `;

  detail.querySelector("#cal-act-start").addEventListener("click", async () => {
    await persistState(startPeriod(appState, cell.iso));
    showToast(`Início marcado em ${formatDateBR(cell.iso)}.`);
  });

  detail.querySelector("#cal-act-end").addEventListener("click", async () => {
    try {
      await persistState(endPeriod(appState, cell.iso));
      showToast(`Término marcado em ${formatDateBR(cell.iso)}.`);
    } catch (err) {
      showToast(err.message);
    }
  });
}

document.getElementById("btn-cal-prev").addEventListener("click", () => {
  calMonth--;
  if (calMonth < 1) {
    calMonth = 12;
    calYear--;
  }
  renderCalendar();
});

document.getElementById("btn-cal-next").addEventListener("click", () => {
  calMonth++;
  if (calMonth > 12) {
    calMonth = 1;
    calYear++;
  }
  renderCalendar();
});

/* ---------------- HISTORY TAB ---------------- */
function renderHistory() {
  const stats = computeStats(appState);
  document.getElementById("stat-avg-cycle").textContent = `${stats.avgCycleLength} dias`;
  document.getElementById("stat-avg-period").textContent = `${stats.avgPeriodLength} dias`;
  document.getElementById("stat-regularity").textContent = stats.regularity;
  document.getElementById("stat-count").textContent = String(stats.recordedCyclesCount);

  document.getElementById("input-default-cycle").value = appState.settings.defaultCycleLength;
  document.getElementById("input-default-period").value = appState.settings.defaultPeriodLength;
  document.getElementById("toggle-fertile").checked = appState.settings.showFertileWindow;

  const listEl = document.getElementById("cycles-list");
  listEl.innerHTML = "";

  const sortedDesc = [...appState.cycles].sort((a, b) => b.startDate.localeCompare(a.startDate));
  if (sortedDesc.length === 0) {
    listEl.innerHTML = `<p class="muted-sm">Nenhum ciclo registrado ainda.</p>`;
    return;
  }

  sortedDesc.forEach((cycle, idx) => {
    const prevCycle = sortedDesc[idx + 1];
    const interval = prevCycle ? diffDays(prevCycle.startDate, cycle.startDate) : null;
    const duration = cycle.endDate ? diffDays(cycle.startDate, cycle.endDate) + 1 : null;

    const item = document.createElement("div");
    item.className = "cycle-item";

    const info = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = cycle.endDate
      ? `${formatDateBR(cycle.startDate, true)} → ${formatDateBR(cycle.endDate)}`
      : `${formatDateBR(cycle.startDate, true)} (em andamento)`;

    const meta = document.createElement("div");
    meta.className = "cycle-item-meta";
    const parts = [];
    if (duration) parts.push(`${duration} dias de fluxo`);
    if (interval) parts.push(`intervalo de ${interval} dias`);
    meta.textContent = parts.join(" • ") || "Toque em Editar para informar o término";

    info.appendChild(title);
    info.appendChild(meta);

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "btn btn-secondary btn-sm";
    editBtn.textContent = "Editar";
    editBtn.addEventListener("click", () => openEditCycleModal(cycle));

    item.appendChild(info);
    item.appendChild(editBtn);
    listEl.appendChild(item);
  });
}

document.getElementById("btn-add-past-cycle").addEventListener("click", () => {
  openStartDateModal(todayLocalISO());
});

document.getElementById("input-default-cycle").addEventListener("change", async (e) => {
  await persistState({
    ...appState,
    settings: { ...appState.settings, defaultCycleLength: Number(e.target.value) }
  });
  showToast("Ciclo padrão atualizado.");
});

document.getElementById("input-default-period").addEventListener("change", async (e) => {
  await persistState({
    ...appState,
    settings: { ...appState.settings, defaultPeriodLength: Number(e.target.value) }
  });
  showToast("Duração padrão atualizada.");
});

document.getElementById("toggle-fertile").addEventListener("change", async (e) => {
  await persistState({
    ...appState,
    settings: { ...appState.settings, showFertileWindow: e.target.checked }
  });
});

/* ---------------- SETTINGS TAB ---------------- */
function renderSettings() {
  const s = appState.settings;
  document.getElementById("toggle-notifications").checked = s.notificationsEnabled;
  document.getElementById("select-notify-days").value = String(s.notifyDaysBefore);
  document.getElementById("select-forgot-end").value = String(s.notifyForgotEndDays);

  document.getElementById("toggle-pill-reminder").checked = s.pillReminderEnabled;
  document.getElementById("input-pill-time").value = s.pillReminderTime;
  document.getElementById("pill-config-box").classList.toggle("hidden", !s.pillReminderEnabled);

  document.getElementById("toggle-discreet").checked = s.discreetMode;
  document.getElementById("discreet-title-wrap").classList.toggle("hidden", !s.discreetMode);
  document.getElementById("input-discreet-title").value = s.discreetTitle;

  const hasPin = Boolean(activePin || storage.hasPinLock());
  document.getElementById("pin-status-label").textContent = hasPin
    ? "Ativado — seus dados ficam criptografados neste aparelho."
    : "Desativado — seus dados ficam salvos sem senha.";
  document.getElementById("btn-setup-pin").textContent = hasPin ? "Alterar PIN" : "Definir PIN";
  document.getElementById("btn-remove-pin").classList.toggle("hidden", !hasPin);
  document.getElementById("btn-lock-now").classList.toggle("hidden", !hasPin);
}

document.getElementById("btn-export-ics").addEventListener("click", () => {
  try {
    const ics = buildNextPeriodICS(appState, todayLocalISO());
    downloadTextFile("lembrete-ciclo.ics", ics, "text/calendar;charset=utf-8");
    showToast("Lembrete gerado! Abra o arquivo para adicionar ao calendário.");
  } catch (err) {
    showToast(err.message);
  }
});

document.getElementById("btn-export-pill-ics").addEventListener("click", () => {
  const ics = buildDailyPillICS(appState, todayLocalISO());
  downloadTextFile("lembrete-diario.ics", ics, "text/calendar;charset=utf-8");
  showToast("Alarme diário gerado! Abra o arquivo para salvar na agenda.");
});

document.getElementById("toggle-notifications").addEventListener("change", async (e) => {
  if (e.target.checked) {
    if (typeof Notification === "undefined") {
      e.target.checked = false;
      return showToast("Este navegador não suporta notificações diretas. Use o lembrete do calendário.");
    }
    const perm = await Notification.requestPermission();
    if (perm !== "granted") {
      e.target.checked = false;
      return showToast("Permissão negada. Você pode liberar nas configurações do navegador.");
    }
  }
  await persistState({
    ...appState,
    settings: { ...appState.settings, notificationsEnabled: e.target.checked }
  });
  showToast(e.target.checked ? "Notificações ativadas!" : "Notificações desativadas.");
});

document.getElementById("select-notify-days").addEventListener("change", async (e) => {
  await persistState({
    ...appState,
    settings: { ...appState.settings, notifyDaysBefore: Number(e.target.value) }
  });
});

document.getElementById("select-forgot-end").addEventListener("change", async (e) => {
  await persistState({
    ...appState,
    settings: { ...appState.settings, notifyForgotEndDays: Number(e.target.value) }
  });
});

document.getElementById("btn-test-notif").addEventListener("click", async () => {
  if (typeof Notification === "undefined") {
    return showToast("Navegador sem suporte a notificações. Use o botão de agenda acima.");
  }
  if (Notification.permission !== "granted") {
    const perm = await Notification.requestPermission();
    if (perm !== "granted") {
      return showToast("Permissão necessária para mostrar o teste.");
    }
  }
  const title = appState.settings.discreetMode ? "Meu Ciclo" : "Teste de Lembrete";
  const body = appState.settings.discreetMode
    ? appState.settings.discreetTitle
    : "As notificações do aplicativo estão funcionando!";
  const ok = await dispatchBrowserNotification(title, body);
  showToast(ok ? "Notificação enviada!" : "Não foi possível enviar a notificação agora.");
});

document.getElementById("toggle-pill-reminder").addEventListener("change", async (e) => {
  await persistState({
    ...appState,
    settings: { ...appState.settings, pillReminderEnabled: e.target.checked }
  });
});

document.getElementById("input-pill-time").addEventListener("change", async (e) => {
  await persistState({
    ...appState,
    settings: { ...appState.settings, pillReminderTime: e.target.value || "09:00" }
  });
});

document.getElementById("toggle-discreet").addEventListener("change", async (e) => {
  await persistState({
    ...appState,
    settings: { ...appState.settings, discreetMode: e.target.checked }
  });
});

document.getElementById("input-discreet-title").addEventListener("change", async (e) => {
  await persistState({
    ...appState,
    settings: { ...appState.settings, discreetTitle: e.target.value }
  });
  showToast("Texto discreto salvo.");
});

/* ---------------- PIN SETUP & LOCK ---------------- */
document.getElementById("btn-setup-pin").addEventListener("click", () => {
  openModal("Configurar PIN de 4 números", (container) => {
    container.innerHTML = `
      <p class="muted-sm">Com o PIN ativado, seus dados ficam criptografados e protegidos ao abrir o aplicativo.</p>
      <label class="stack-field">
        <span>Novo PIN (4 dígitos)</span>
        <input id="new-pin-1" type="password" inputmode="numeric" maxlength="4" placeholder="••••" />
      </label>
      <label class="stack-field">
        <span>Confirmar PIN</span>
        <input id="new-pin-2" type="password" inputmode="numeric" maxlength="4" placeholder="••••" />
      </label>
      <div class="modal-actions">
        <button id="save-new-pin" type="button" class="btn btn-primary btn-sm">Ativar PIN</button>
      </div>
    `;
    container.querySelector("#save-new-pin").addEventListener("click", async () => {
      const p1 = container.querySelector("#new-pin-1").value.trim();
      const p2 = container.querySelector("#new-pin-2").value.trim();
      if (!/^\d{4}$/.test(p1)) return showToast("O PIN deve ter exatamente 4 números.");
      if (p1 !== p2) return showToast("Os dois PINs não conferem.");
      activePin = p1;
      await persistState(appState);
      closeModal();
      showToast("PIN ativado e dados criptografados!");
    });
  });
});

document.getElementById("btn-remove-pin").addEventListener("click", async () => {
  activePin = null;
  await persistState(appState);
  showToast("Bloqueio por PIN removido.");
});

document.getElementById("btn-lock-now").addEventListener("click", () => {
  if (activePin) {
    activePin = null;
    showPinLock();
  }
});

/* ---------------- BACKUP & RESTORE ---------------- */
document.getElementById("btn-backup-export").addEventListener("click", () => {
  openModal("Salvar Cópia de Segurança", (container) => {
    container.innerHTML = `
      <p class="muted-sm">Se quiser, defina uma senha para proteger o arquivo de backup antes de guardar no WhatsApp ou e-mail.</p>
      <label class="stack-field">
        <span>Senha do backup (opcional)</span>
        <input id="backup-export-pass" type="password" placeholder="Deixe vazio para backup simples" />
      </label>
      <div class="modal-actions">
        <button id="confirm-backup-export" type="button" class="btn btn-primary btn-sm">Baixar arquivo</button>
      </div>
    `;
    container.querySelector("#confirm-backup-export").addEventListener("click", async () => {
      const pass = container.querySelector("#backup-export-pass").value;
      const content = await buildBackupData(appState, pass);
      const filename = `meu-ciclo-backup-${todayLocalISO()}.${pass.trim() ? "ciclo" : "json"}`;
      downloadTextFile(filename, content, "application/json;charset=utf-8");
      closeModal();
      showToast("Backup salvo!");
    });
  });
});

document.getElementById("btn-backup-import").addEventListener("click", () => {
  document.getElementById("input-backup-file").click();
});

document.getElementById("input-backup-file").addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (!file) return;
  const text = await file.text();

  try {
    const imported = await parseBackupData(text);
    await persistState(imported);
    showToast("Backup restaurado com sucesso!");
  } catch (err) {
    if (err.code === "BACKUP_PASSWORD_REQUIRED") {
      openModal("Senha do Backup", (container) => {
        container.innerHTML = `
          <p class="muted-sm">Este arquivo está protegido. Digite a senha usada quando o backup foi criado.</p>
          <input id="backup-import-pass" type="password" placeholder="Senha do backup" />
          <div class="modal-actions">
            <button id="confirm-backup-import" type="button" class="btn btn-primary btn-sm">Restaurar</button>
          </div>
        `;
        container.querySelector("#confirm-backup-import").addEventListener("click", async () => {
          try {
            const pass = container.querySelector("#backup-import-pass").value;
            const imported = await parseBackupData(text, pass);
            await persistState(imported);
            closeModal();
            showToast("Backup restaurado com sucesso!");
          } catch (innerErr) {
            showToast(innerErr.message);
          }
        });
      });
    } else {
      showToast(err.message);
    }
  }
});

document.getElementById("btn-reset-all").addEventListener("click", () => {
  openModal("Apagar tudo?", (container) => {
    container.innerHTML = `
      <p class="muted-sm">Isso apaga todos os ciclos, anotações e senha PIN salvos neste aparelho. Esta ação não pode ser desfeita.</p>
      <div class="modal-actions">
        <button id="cancel-reset" type="button" class="btn btn-secondary btn-sm">Cancelar</button>
        <button id="confirm-reset" type="button" class="btn btn-primary btn-sm">Apagar tudo</button>
      </div>
    `;
    container.querySelector("#cancel-reset").addEventListener("click", closeModal);
    container.querySelector("#confirm-reset").addEventListener("click", async () => {
      storage.clearAll();
      activePin = null;
      appState = createDefaultState();
      closeModal();
      renderAll();
      showToast("Todos os dados foram apagados.");
    });
  });
});

/* ---------------- PWA INSTALL & NOTIFICATIONS ---------------- */
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  document.getElementById("btn-install-top").classList.remove("hidden");
  if (!localStorage.getItem("meu_ciclo_install_dismissed")) {
    document.getElementById("install-banner").classList.remove("hidden");
  }
});

async function triggerInstall() {
  if (deferredInstallPrompt) {
    deferredInstallPrompt.prompt();
    const { outcome } = await deferredInstallPrompt.userChoice;
    if (outcome === "accepted") {
      document.getElementById("install-banner").classList.add("hidden");
      document.getElementById("btn-install-top").classList.add("hidden");
    }
    deferredInstallPrompt = null;
  }
}

document.getElementById("btn-install-top").addEventListener("click", triggerInstall);
document.getElementById("btn-install-banner").addEventListener("click", triggerInstall);
document.getElementById("btn-dismiss-install").addEventListener("click", () => {
  localStorage.setItem("meu_ciclo_install_dismissed", "1");
  document.getElementById("install-banner").classList.add("hidden");
});

// Show iOS guide banner if on iPhone Safari and not already standalone
function checkIosInstallHint() {
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const isStandalone = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  if (isIos && !isStandalone && !localStorage.getItem("meu_ciclo_install_dismissed")) {
    const banner = document.getElementById("install-banner");
    document.getElementById("install-banner-text").textContent =
      "No iPhone: toque em Compartilhar (quadrado com seta) e depois em 'Adicionar à Tela de Início'.";
    document.getElementById("btn-install-banner").classList.add("hidden");
    banner.classList.remove("hidden");
  }
}

async function checkAndNotify() {
  const pending = evaluatePendingNotification(appState, todayLocalISO(), new Date());
  if (!pending) return;
  const sent = await dispatchBrowserNotification(pending.title, pending.body);
  if (sent) {
    appState = await storage.save(
      { ...appState, settings: { ...appState.settings, lastNotifiedKey: pending.key } },
      activePin
    );
  }
}

// Auto-lock after 2 minutes in background when PIN is active
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    hiddenSince = Date.now();
  } else {
    if (activePin && hiddenSince && Date.now() - hiddenSince > 120_000) {
      activePin = null;
      showPinLock("Sessão bloqueada por segurança");
    } else if (!storage.hasPinLock() || activePin) {
      checkAndNotify();
    }
    hiddenSince = null;
  }
});

function renderAll() {
  renderToday();
  renderCalendar();
  renderHistory();
  renderSettings();
}

async function init() {
  initCalendarCursor();

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }

  if (storage.hasPinLock()) {
    showPinLock();
  } else {
    appState = await storage.load();
    unlockSuccess();
  }

  checkIosInstallHint();
}

init();
