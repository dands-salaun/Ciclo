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
let currentTab = "calendar";
let calYear;
let calMonth;
let selectedCalIso = todayLocalISO();
let deferredInstallPrompt = null;
let hiddenSince = null;
let pendingReminderDetail = null;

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
  if (pendingReminderDetail !== null) {
    const detail = pendingReminderDetail;
    pendingReminderDetail = null;
    openReminderSummaryModal(detail);
  } else {
    checkAndNotify();
  }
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

/* ---------------- STATUS STRIP & DAY LOGS ---------------- */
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

function renderStatusStrip() {
  const todayIso = todayLocalISO();
  const status = getCycleStatus(appState, todayIso);
  const strip = document.getElementById("calendar-status-strip");

  let badgeText = "Seu ciclo";
  let badgeClass = "";
  let titleText = "";
  let subtitleText = "";
  let quickBtnHtml = "";

  if (status.phase === "empty") {
    badgeText = "Primeiro passo";
    titleText = "Bem-vinda ao seu diário";
    subtitleText = "Registre seu último ciclo para começar suas previsões.";
    quickBtnHtml = `<button id="btn-strip-start-today" class="btn btn-primary btn-sm" type="button">Começou hoje</button>`;
  } else if (status.isOnPeriod) {
    badgeText = "Menstruação ativa";
    titleText = `${status.dayOfPeriod}º dia de menstruação`;
    const predEnd = addDays(status.activeCycle.startDate, status.stats.avgPeriodLength - 1);
    subtitleText =
      predEnd >= todayIso
        ? `Término previsto por volta de ${formatDateBR(predEnd)}.`
        : "Quando terminar, toque ao lado ou no último dia no calendário.";
    quickBtnHtml = `<button id="btn-strip-end-today" class="btn btn-primary btn-sm" type="button">Terminou hoje</button>`;
  } else {
    if (status.phase === "late") {
      badgeText = "Atenção suave";
      badgeClass = "amber";
      titleText = `${status.daysLate} ${status.daysLate === 1 ? "dia" : "dias"} após a previsão`;
      subtitleText = `Previsão era ${formatDateBR(status.nextPeriodStart)}.`;
    } else if (status.phase === "due_today") {
      badgeText = "Previsão para hoje";
      titleText = "Ciclo previsto para hoje";
      subtitleText = `${status.cycleDay}º dia do ciclo atual.`;
    } else if (status.phase === "fertile") {
      badgeText = "Janela fértil";
      badgeClass = "sage";
      titleText = `Faltam cerca de ${status.daysUntilNext} dias`;
      subtitleText = `Próxima prevista em ${formatDateBR(status.nextPeriodStart)}.`;
    } else {
      badgeText = `${status.cycleDay}º dia do ciclo`;
      titleText = `Faltam cerca de ${status.daysUntilNext} ${status.daysUntilNext === 1 ? "dia" : "dias"}`;
      subtitleText = `Próxima prevista em ${formatDateBR(status.nextPeriodStart)}.`;
    }
    quickBtnHtml = `<button id="btn-strip-start-today" class="btn btn-secondary btn-sm" type="button">Começou hoje</button>`;
  }

  strip.innerHTML = `
    <div class="status-strip-main">
      <span class="hero-badge ${badgeClass}" style="align-self:flex-start; margin-bottom:2px;">${badgeText}</span>
      <p class="status-strip-title">${titleText}</p>
      <p class="muted-sm">${subtitleText}</p>
    </div>
    ${quickBtnHtml}
  `;

  const btnStart = strip.querySelector("#btn-strip-start-today");
  if (btnStart) {
    btnStart.addEventListener("click", async () => {
      selectedCalIso = todayIso;
      await persistState(startPeriod(appState, todayIso));
      showToast("Início marcado para hoje.");
    });
  }

  const btnEnd = strip.querySelector("#btn-strip-end-today");
  if (btnEnd) {
    btnEnd.addEventListener("click", async () => {
      try {
        selectedCalIso = todayIso;
        await persistState(endPeriod(appState, todayIso));
        showToast("Término marcado para hoje!");
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  document.getElementById("forgot-end-banner").classList.toggle("hidden", !status.possiblyForgotEnd);

  const pillCard = document.getElementById("pill-card");
  pillCard.classList.toggle("hidden", !appState.settings.pillReminderEnabled);
  if (appState.settings.pillReminderEnabled) {
    const taken = Boolean(appState.logs[todayIso]?.pillTaken);
    document.getElementById("pill-status-text").textContent = taken
      ? "Marcado como tomado hoje ✓"
      : `Horário programado: ${appState.settings.pillReminderTime}`;
    document.getElementById("btn-toggle-pill-today").textContent = taken ? "Desmarcar" : "Marcar hoje";
  }
}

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

function openDayActionMenu(cell) {
  const iso = cell.iso;
  const log = appState.logs[iso];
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

  const hasNotes = details.length > 0;
  const useSageHighlight = hasNotes || cell.isOvulation || cell.isFertile;
  const noteBtnLabel = hasNotes ? "📝 Editar anotação do dia" : "📝 Anotar fluxo, sintomas ou nota";

  openModal(formatDateBR(iso, true), (container) => {
    container.innerHTML = `
      <div class="day-sheet-meta${useSageHighlight ? " has-sage" : ""}">
        <p class="muted-sm">${tags.length ? tags.join(" • ") : "Sem eventos do ciclo marcados neste dia."}</p>
        ${hasNotes ? `<strong style="font-size:0.86rem; margin-top:2px;">📝 Anotações do dia</strong><p class="muted-sm">${details.join(" • ")}</p>` : ""}
      </div>
      <div class="quick-action-list">
        <button id="qa-start" type="button" class="btn btn-secondary quick-action-btn">🩸 Marcar início da menstruação</button>
        <button id="qa-end" type="button" class="btn btn-secondary quick-action-btn">✓ Marcar término da menstruação</button>
        <button id="qa-note" type="button" class="btn btn-primary quick-action-btn">${noteBtnLabel}</button>
      </div>
    `;

    container.querySelector("#qa-start").addEventListener("click", async () => {
      await persistState(startPeriod(appState, iso));
      closeModal();
      showToast(`Início marcado em ${formatDateBR(iso)}.`);
    });

    container.querySelector("#qa-end").addEventListener("click", async () => {
      try {
        await persistState(endPeriod(appState, iso));
        closeModal();
        showToast(`Término marcado em ${formatDateBR(iso)}.`);
      } catch (err) {
        showToast(err.message);
      }
    });

    container.querySelector("#qa-note").addEventListener("click", () => {
      closeModal();
      openDayLogModal(iso);
    });
  });
}

function openDayLogModal(iso) {
  const draft = getOrCreateLog(iso);
  const flowOptions = [
    { value: "light", label: "Leve" },
    { value: "medium", label: "Médio" },
    { value: "heavy", label: "Intenso" }
  ];
  const symptomOptions = ["Cólica", "Dor de cabeça", "Inchaço", "Cansaço", "Sensibilidade", "Acne"];
  const moodOptions = ["Calma", "Disposta", "Sensível", "Irritada", "Triste"];

  openModal(`Anotar dia • ${formatDateBR(iso)}`, (container) => {
    container.innerHTML = `
      <div class="field-group" style="margin-top:0;">
        <span class="field-label">Intensidade do fluxo</span>
        <div class="chip-row" id="modal-flow-chips"></div>
      </div>
      <div class="field-group">
        <span class="field-label">Sintomas</span>
        <div class="chip-row" id="modal-symptom-chips"></div>
      </div>
      <div class="field-group">
        <span class="field-label">Humor</span>
        <div class="chip-row" id="modal-mood-chips"></div>
      </div>
      <label class="stack-field">
        <span>Anotação rápida</span>
        <input id="modal-day-note" type="text" maxlength="300" placeholder="Ex: tomei chá, dormi mal..." />
      </label>
      <div class="modal-actions">
        <button id="modal-day-clear" type="button" class="btn btn-ghost btn-sm">Limpar dia</button>
        <button id="modal-day-save" type="button" class="btn btn-primary btn-sm">Salvar</button>
      </div>
    `;

    const flowHost = container.querySelector("#modal-flow-chips");
    const symHost = container.querySelector("#modal-symptom-chips");
    const moodHost = container.querySelector("#modal-mood-chips");
    const noteInput = container.querySelector("#modal-day-note");
    noteInput.value = draft.note || "";

    function renderChips() {
      flowHost.innerHTML = "";
      for (const opt of flowOptions) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = `select-chip${draft.flow === opt.value ? " active" : ""}`;
        b.textContent = opt.label;
        b.addEventListener("click", () => {
          draft.flow = draft.flow === opt.value ? null : opt.value;
          renderChips();
        });
        flowHost.appendChild(b);
      }

      symHost.innerHTML = "";
      for (const sym of symptomOptions) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = `select-chip${draft.symptoms.includes(sym) ? " active" : ""}`;
        b.textContent = sym;
        b.addEventListener("click", () => {
          if (draft.symptoms.includes(sym)) {
            draft.symptoms = draft.symptoms.filter((s) => s !== sym);
          } else {
            draft.symptoms.push(sym);
          }
          renderChips();
        });
        symHost.appendChild(b);
      }

      moodHost.innerHTML = "";
      for (const mood of moodOptions) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = `select-chip${draft.mood === mood ? " active" : ""}`;
        b.textContent = mood;
        b.addEventListener("click", () => {
          draft.mood = draft.mood === mood ? null : mood;
          renderChips();
        });
        moodHost.appendChild(b);
      }
    }

    renderChips();

    container.querySelector("#modal-day-clear").addEventListener("click", async () => {
      const nextLogs = { ...appState.logs };
      delete nextLogs[iso];
      await persistState({ ...appState, logs: nextLogs });
      closeModal();
      showToast("Anotações do dia removidas.");
    });

    container.querySelector("#modal-day-save").addEventListener("click", async () => {
      draft.note = noteInput.value.trim();
      await persistState({ ...appState, logs: { ...appState.logs, [iso]: draft } });
      closeModal();
      showToast("Registro salvo!");
    });
  });
}

function mountCycleRangePicker(container, { initialStart, initialEnd = null, maxDate = todayLocalISO() }) {
  let startDate = initialStart || null;
  let endDate = initialEnd || null;

  const anchor = startDate || todayLocalISO();
  let viewYear = Number(anchor.slice(0, 4));
  let viewMonth = Number(anchor.slice(5, 7));

  container.innerHTML = `
    <div class="picker-summary">
      <div>
        <strong id="picker-summary-text"></strong>
        <p class="muted-sm">Toque no dia de início e, se já terminou, toque também no último dia.</p>
      </div>
      <button id="picker-clear-end" type="button" class="btn btn-ghost btn-sm hidden">Limpar fim</button>
    </div>
    <div class="picker-cal">
      <div class="cal-header">
        <button id="picker-prev" class="icon-btn" type="button" aria-label="Mês anterior">‹</button>
        <h3 id="picker-month-label"></h3>
        <button id="picker-next" class="icon-btn" type="button" aria-label="Próximo mês">›</button>
      </div>
      <div class="cal-weekdays" aria-hidden="true">
        <span>D</span><span>S</span><span>T</span><span>Q</span><span>Q</span><span>S</span><span>S</span>
      </div>
      <div id="picker-grid" class="cal-grid"></div>
    </div>
  `;

  const summaryEl = container.querySelector("#picker-summary-text");
  const clearEndBtn = container.querySelector("#picker-clear-end");
  const monthLabelEl = container.querySelector("#picker-month-label");
  const gridEl = container.querySelector("#picker-grid");

  function render() {
    if (!startDate) {
      summaryEl.textContent = "Escolha o dia de início no calendário";
    } else if (endDate) {
      const days = diffDays(startDate, endDate) + 1;
      summaryEl.textContent = `Início: ${formatDateBR(startDate)} • Fim: ${formatDateBR(endDate)} (${days} dias)`;
    } else {
      summaryEl.textContent = `Início: ${formatDateBR(startDate)} • Fim: em aberto`;
    }
    clearEndBtn.classList.toggle("hidden", !endDate);

    const monthDate = new Date(Date.UTC(viewYear, viewMonth - 1, 1));
    monthLabelEl.textContent = monthDate.toLocaleDateString("pt-BR", {
      month: "long",
      year: "numeric",
      timeZone: "UTC"
    });

    const firstOfMonth = `${viewYear}-${String(viewMonth).padStart(2, "0")}-01`;
    const firstWeekday = new Date(Date.parse(`${firstOfMonth}T00:00:00Z`)).getUTCDay();
    const daysInMonth = new Date(Date.UTC(viewYear, viewMonth, 0)).getUTCDate();
    const todayIso = todayLocalISO();

    gridEl.innerHTML = "";
    for (let i = 0; i < firstWeekday; i++) {
      const empty = document.createElement("div");
      empty.className = "cal-cell empty";
      gridEl.appendChild(empty);
    }

    for (let d = 1; d <= daysInMonth; d++) {
      const iso = `${viewYear}-${String(viewMonth).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cal-cell";
      btn.textContent = String(d);

      if (maxDate && iso > maxDate) {
        btn.disabled = true;
      }
      if (iso === todayIso) {
        btn.classList.add("today");
      }
      if (startDate && iso === startDate) {
        btn.classList.add("range-edge");
      } else if (endDate && iso === endDate) {
        btn.classList.add("range-edge");
      } else if (startDate && endDate && iso > startDate && iso < endDate) {
        btn.classList.add("in-range");
      }

      btn.addEventListener("click", () => {
        if (!startDate || endDate || iso <= startDate) {
          startDate = iso;
          endDate = null;
        } else if (diffDays(startDate, iso) > 20) {
          startDate = iso;
          endDate = null;
          showToast("Intervalo muito longo — definido como novo início.");
        } else {
          endDate = iso;
        }
        render();
      });

      gridEl.appendChild(btn);
    }
  }

  clearEndBtn.addEventListener("click", () => {
    endDate = null;
    render();
  });

  container.querySelector("#picker-prev").addEventListener("click", () => {
    viewMonth--;
    if (viewMonth < 1) {
      viewMonth = 12;
      viewYear--;
    }
    render();
  });

  container.querySelector("#picker-next").addEventListener("click", () => {
    viewMonth++;
    if (viewMonth > 12) {
      viewMonth = 1;
      viewYear++;
    }
    render();
  });

  render();

  return {
    getRange: () => ({ startDate, endDate }),
    setStart: (iso) => {
      startDate = iso;
      endDate = null;
      viewYear = Number(iso.slice(0, 4));
      viewMonth = Number(iso.slice(5, 7));
      render();
    }
  };
}

function openStartDateModal(defaultDate) {
  openModal("Registrar início da menstruação", (container) => {
    const pickerHost = document.createElement("div");
    pickerHost.style.display = "flex";
    pickerHost.style.flexDirection = "column";
    pickerHost.style.gap = "10px";

    const actions = document.createElement("div");
    actions.className = "modal-actions";
    actions.innerHTML = `
      <button id="modal-yesterday" type="button" class="btn btn-secondary btn-sm">Foi ontem</button>
      <button id="modal-save-start" type="button" class="btn btn-primary btn-sm">Salvar</button>
    `;

    container.appendChild(pickerHost);
    container.appendChild(actions);

    const picker = mountCycleRangePicker(pickerHost, {
      initialStart: defaultDate,
      initialEnd: null,
      maxDate: todayLocalISO()
    });

    actions.querySelector("#modal-yesterday").addEventListener("click", () => {
      picker.setStart(addDays(todayLocalISO(), -1));
    });

    actions.querySelector("#modal-save-start").addEventListener("click", async () => {
      const { startDate, endDate } = picker.getRange();
      if (!startDate) return showToast("Escolha uma data de início.");
      try {
        await persistState(startPeriod(appState, startDate, endDate));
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
    const pickerHost = document.createElement("div");
    pickerHost.style.display = "flex";
    pickerHost.style.flexDirection = "column";
    pickerHost.style.gap = "10px";

    const actions = document.createElement("div");
    actions.className = "modal-actions";
    actions.innerHTML = `
      <button id="edit-cycle-delete" type="button" class="btn btn-danger-ghost btn-sm">Excluir</button>
      <button id="edit-cycle-save" type="button" class="btn btn-primary btn-sm">Salvar</button>
    `;

    container.appendChild(pickerHost);
    container.appendChild(actions);

    const picker = mountCycleRangePicker(pickerHost, {
      initialStart: cycle.startDate,
      initialEnd: cycle.endDate || null,
      maxDate: null
    });

    actions.querySelector("#edit-cycle-save").addEventListener("click", async () => {
      const { startDate, endDate } = picker.getRange();
      if (!startDate) return showToast("Escolha uma data de início.");
      try {
        await persistState(updateCycle(appState, cycle.id, startDate, endDate));
        closeModal();
        showToast("Ciclo atualizado.");
      } catch (err) {
        showToast(err.message);
      }
    });

    actions.querySelector("#edit-cycle-delete").addEventListener("click", async () => {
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

  const now = new Date();
  const isCurrentMonth = calYear === now.getFullYear() && calMonth === now.getMonth() + 1;
  document.getElementById("btn-cal-today").classList.toggle("hidden", isCurrentMonth && selectedCalIso === todayLocalISO());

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
    if (cell.hasLog || cell.isOvulation) {
      const dot = document.createElement("span");
      dot.className = cell.hasLog ? "cal-log-dot" : "cal-ovulation-dot";
      btn.appendChild(dot);
    }

    let pressTimer = null;
    let longPressed = false;
    let startX = 0;
    let startY = 0;

    const cancelPress = () => {
      if (pressTimer) {
        clearTimeout(pressTimer);
        pressTimer = null;
      }
    };

    btn.addEventListener("pointerdown", (e) => {
      if (e.button && e.button !== 0) return;
      longPressed = false;
      startX = e.clientX;
      startY = e.clientY;
      cancelPress();
      pressTimer = setTimeout(() => {
        longPressed = true;
        pressTimer = null;
        selectedCalIso = cell.iso;
        renderCalendar();
        openDayActionMenu(cell);
      }, 450);
    });

    btn.addEventListener("pointermove", (e) => {
      if (pressTimer && (Math.abs(e.clientX - startX) > 8 || Math.abs(e.clientY - startY) > 8)) {
        cancelPress();
      }
    });

    btn.addEventListener("pointerup", cancelPress);
    btn.addEventListener("pointercancel", cancelPress);
    btn.addEventListener("contextmenu", (e) => e.preventDefault());

    btn.addEventListener("click", () => {
      if (longPressed) {
        longPressed = false;
        return;
      }
      selectedCalIso = cell.iso;
      renderCalendar();
      openDayActionMenu(cell);
    });
    grid.appendChild(btn);
  }
}

document.getElementById("btn-cal-today").addEventListener("click", () => {
  initCalendarCursor();
  selectedCalIso = todayLocalISO();
  renderCalendar();
});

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

  renderInstallSection();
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
  const title = appState.settings.discreetMode ? "Lembrete" : "Teste de Lembrete";
  const body = appState.settings.discreetMode
    ? appState.settings.discreetTitle
    : "As notificações do aplicativo estão funcionando!";
  const detail = "As notificações estão funcionando! Ao tocar no aviso, você vê os detalhes do ciclo aqui dentro.";
  const ok = await dispatchBrowserNotification(title, body, detail);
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
function isStandaloneMode() {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    navigator.standalone === true
  );
}

async function promptOrShowInstallGuide() {
  if (deferredInstallPrompt) {
    deferredInstallPrompt.prompt();
    const { outcome } = await deferredInstallPrompt.userChoice;
    if (outcome === "accepted") {
      deferredInstallPrompt = null;
      renderInstallSection();
    }
    return;
  }
  // Switch to Ajustes and scroll to the install card for manual browser steps
  const settingsNav = document.querySelector('.nav-item[data-tab="settings"]');
  if (settingsNav) settingsNav.click();
  const card = document.getElementById("settings-install-card");
  if (card) card.scrollIntoView({ behavior: "smooth", block: "center" });
}

function renderInstallSection() {
  const statusEl = document.getElementById("install-status-text");
  const installBtn = document.getElementById("btn-install-app");
  const guideEl = document.getElementById("install-manual-guide");
  const topInstallBtn = document.getElementById("btn-install-top");
  if (!statusEl || !installBtn || !guideEl) return;

  if (isStandaloneMode()) {
    statusEl.textContent = "✓ Aplicativo já instalado neste aparelho.";
    statusEl.style.color = "var(--sage)";
    installBtn.classList.add("hidden");
    guideEl.classList.add("hidden");
    if (topInstallBtn) topInstallBtn.classList.add("hidden");
  } else if (deferredInstallPrompt) {
    statusEl.textContent = "Ainda não instalado. Toque abaixo para adicionar na tela inicial e usar sem internet.";
    statusEl.style.color = "";
    installBtn.classList.remove("hidden");
    guideEl.classList.remove("hidden");
    if (topInstallBtn) topInstallBtn.classList.remove("hidden");
  } else {
    statusEl.textContent = "Aberto pelo navegador (ainda não instalado). Siga os passos abaixo:";
    statusEl.style.color = "";
    installBtn.classList.add("hidden");
    guideEl.classList.remove("hidden");
    if (topInstallBtn) topInstallBtn.classList.remove("hidden");
  }
}

window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  renderInstallSection();
});

window.addEventListener("appinstalled", () => {
  deferredInstallPrompt = null;
  renderInstallSection();
  showToast("Aplicativo instalado!");
});

document.getElementById("btn-install-top").addEventListener("click", promptOrShowInstallGuide);
document.getElementById("btn-install-app").addEventListener("click", promptOrShowInstallGuide);

function openReminderSummaryModal(detail = "") {
  const status = getCycleStatus(appState, todayLocalISO());
  let summary = "";
  if (status.phase === "empty") {
    summary = "Nenhum ciclo registrado ainda.";
  } else if (status.isOnPeriod) {
    summary = `Menstruação ativa • ${status.dayOfPeriod}º dia.`;
  } else {
    summary = `${status.cycleDay}º dia do ciclo • Próxima prevista em ${formatDateBR(status.nextPeriodStart)}.`;
  }

  openModal("Lembrete do ciclo", (container) => {
    container.innerHTML = `
      <div class="day-sheet-meta has-sage">
        <strong style="font-size:0.9rem;">${escapeHtml(detail && detail !== "1" ? detail : summary)}</strong>
        ${detail && detail !== "1" ? `<p class="muted-sm">${escapeHtml(summary)}</p>` : ""}
      </div>
      <div class="modal-actions">
        <button id="reminder-ok" type="button" class="btn btn-primary btn-sm">Entendi</button>
      </div>
    `;
    container.querySelector("#reminder-ok").addEventListener("click", closeModal);
  });
}

async function checkAndNotify() {
  const pending = evaluatePendingNotification(appState, todayLocalISO(), new Date());
  if (!pending) return;
  const sent = await dispatchBrowserNotification(pending.title, pending.body, pending.detail);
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
  renderStatusStrip();
  renderCalendar();
  renderHistory();
  renderSettings();
}

async function consumePendingReminderFromCache() {
  if (typeof caches === "undefined") return null;
  try {
    const cache = await caches.open("meu-ciclo-pending");
    const match = await cache.match("./__pending_reminder__");
    if (!match) return null;
    await cache.delete("./__pending_reminder__");
    const payload = await match.json();
    if (payload && Date.now() - payload.ts < 300_000) {
      return payload.detail || "1";
    }
  } catch {
    return null;
  }
  return null;
}

async function init() {
  initCalendarCursor();

  const params = new URLSearchParams(window.location.search);
  const lembreteParam = params.get("lembrete");
  if (lembreteParam) {
    pendingReminderDetail = lembreteParam;
    window.history.replaceState({}, "", window.location.pathname);
  } else {
    const cachedReminder = await consumePendingReminderFromCache();
    if (cachedReminder) {
      pendingReminderDetail = cachedReminder;
    }
  }

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" }).catch(() => {});
    navigator.serviceWorker.addEventListener("message", async (event) => {
      if (event.data?.type === "SHOW_REMINDER_DETAIL") {
        await consumePendingReminderFromCache();
        if (!pinScreen.classList.contains("hidden")) {
          pendingReminderDetail = event.data.detail || "1";
        } else {
          openReminderSummaryModal(event.data.detail || "");
        }
      }
    });
  }

  if (storage.hasPinLock()) {
    showPinLock();
  } else {
    appState = await storage.load();
    unlockSuccess();
  }
}

init();
