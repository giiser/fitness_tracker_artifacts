const $ = (id) => document.getElementById(id);
let currentTemplate = null;
let templateData = null;
let activeDraftKey = null;
let templatesCache = [];
let editingSessionId = null;

function applyTheme(theme, persist = true) {
  const selected = theme === "dark" ? "dark" : "light";
  document.documentElement.dataset.theme = selected;
  const toggle = $("themeToggle");
  if (toggle) toggle.checked = selected === "dark";
  const meta = $("themeColorMeta");
  if (meta) meta.setAttribute("content", selected === "dark" ? "#0b1220" : "#111827");
  if (persist) {
    try { localStorage.setItem("fitness-theme", selected); } catch (_) {}
  }
}

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
};
const uuid = () => crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
const show = (id) => $(id).classList.remove("hidden");
const hide = (id) => $(id).classList.add("hidden");
const toast = (message) => {
  $("toast").textContent = message; show("toast");
  setTimeout(() => hide("toast"), 2300);
};
const api = async (url, options={}) => {
  const response = await fetch(url, {
    credentials:"same-origin",
    headers:{"Content-Type":"application/json", ...(options.headers||{})},
    ...options
  });
  const data = await response.json().catch(()=>({}));
  if (response.status === 401) { showLogin(); throw new Error(data.error || "Потрібен вхід."); }
  if (!response.ok) throw new Error(data.error || "Сталася помилка.");
  return data;
};

function showLogin() {
  ["homeView","workoutView","successView","historyView","settingsView"].forEach(hide);
  show("loginView"); hide("bottomNav");
}
function showHome() {
  ["loginView","workoutView","successView","historyView","settingsView"].forEach(hide);
  show("homeView"); updateBottomNav("templates");
}
function updateBottomNav(active) {
  document.querySelectorAll(".bottom-nav button").forEach(b=>b.classList.toggle("active",b.dataset.tab===active));
  show("bottomNav");
}
function updateNetwork() {
  const online = navigator.onLine;
  $("network").textContent = online ? "● Online" : "● Offline";
  $("network").style.color = online ? "#a7f3d0" : "#fbbf24";
}
window.addEventListener("online", () => { updateNetwork(); syncPending(); });
window.addEventListener("offline", updateNetwork);

async function boot() {
  applyTheme(document.documentElement.dataset.theme || "light", false);
  updateNetwork();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(()=>{});
  try {
    const me = await api("/api/me");
    if (me.authenticated) { await loadHome(); await syncPending(); } else showLogin();
  } catch { showLogin(); }
}
async function loadHome() {
  try {
    templatesCache = await api("/api/templates");
    $("templateList").innerHTML = "";
    templatesCache.forEach(t => {
      const button = document.createElement("button");
      button.className = "template-card";
      button.innerHTML = `<div><strong>${escapeHtml(t.name)}</strong><span>${t.workout_type === "endurance" ? "Кардіо / витривалість" : `${t.planned_duration_min || "—"}–${t.planned_duration_max || "—"} хв · Силове тренування`}</span></div><div class="arrow">›</div>`;
      button.addEventListener("click", () => openWorkout(t.code));
      $("templateList").appendChild(button);
    });
    showHome();
  } catch (e) { toast(e.message); showLogin(); }
}
function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}
function draftKey(code) { return `fitness-draft-${code}`; }

async function openWorkout(code, sessionToEdit = null) {
  try {
    templateData = await api(`/api/templates/${encodeURIComponent(code)}`);
    currentTemplate = templateData.template;
    activeDraftKey = draftKey(code);
    editingSessionId = sessionToEdit?.id || null;
    $("workoutTitle").textContent = currentTemplate.name;
    $("workoutFocus").textContent = currentTemplate.workout_type === "endurance" ? "ENDURANCE" : "STRENGTH SESSION";
    $("workoutPlan").textContent = currentTemplate.focus || "";
    $("workoutDate").value = today();
    $("duration").value = "";
    $("sleep").value = "";
    $("energy").value = "";
    $("bodyWeight").value = "";
    $("generalNotes").value = "";
    const restoreExistingDraft = sessionToEdit ? false : await shouldRestoreDraftOnOpen();
    renderWorkout();
    if (sessionToEdit) populateSessionForEdit(sessionToEdit);
    else if (restoreExistingDraft) restoreDraft();
    $("finishBtn").textContent = editingSessionId ? "Зберегти зміни" : "Завершити тренування";
    $("workoutTitle").textContent = editingSessionId ? `${currentTemplate.name} · редагування` : currentTemplate.name;
    ["homeView","loginView","successView","historyView"].forEach(hide);
    show("workoutView"); hide("bottomNav");
  } catch (e) { toast(e.message); }
}

function renderWorkout() {
  const list = $("exerciseList");
  list.innerHTML = "";
  const mainExercises = templateData.exercises || [];
  mainExercises.forEach((ex, index) => {
    const card = document.createElement("article");
    card.className = "exercise-card";
    card.dataset.exerciseCode = ex.exercise_code;
    const target = ex.duration_min_sec != null
      ? `${ex.planned_sets} × ${ex.duration_min_sec}–${ex.duration_max_sec} сек`
      : `${ex.planned_sets} × ${ex.rep_min}–${ex.rep_max}`;
    const rir = ex.target_rir_min != null ? ` · RIR ${ex.target_rir_min}${ex.target_rir_max !== ex.target_rir_min ? "–"+ex.target_rir_max : ""}` : "";
    const group = ex.superset_group ? `<span class="group-pill">Суперсет ${escapeHtml(ex.superset_group)}</span>` : "";
    const alternatives = (ex.alternatives || []).length
      ? `<label class="alternative">Заміна (за потреби)<select class="alt-select"><option value="">Основна вправа</option>${ex.alternatives.map(a=>`<option value="${escapeHtml(a.code)}">${escapeHtml(a.name)}</option>`).join("")}</select></label>` : "";
    card.innerHTML = `
      <div class="exercise-top"><div><h2>${index+1}. ${escapeHtml(ex.exercise_name)}</h2><div class="prescription">Ціль: ${escapeHtml(target)}${rir}</div></div>${group}</div>
      <div class="focus">${escapeHtml(ex.equipment || "")}${ex.prescription_notes ? " · "+escapeHtml(ex.prescription_notes) : ""}</div>
      ${alternatives}
      <label class="bodyweight-toggle"><input class="bodyweight-check" type="checkbox"> Виконую з власною вагою</label>
      <div class="set-head">${setHeaderMarkup(ex)}</div>
      <div class="sets"></div>
      <div class="set-actions"><button class="add-set" type="button">＋ Додати підхід</button><span class="rest-note">${ex.rest_seconds ? `Відпочинок ${Math.round(ex.rest_seconds/60*10)/10} хв` : ""}</span></div>`;
    card.querySelector(".bodyweight-toggle").hidden = ex.measurement_type === "duration";
    const sets = card.querySelector(".sets");
    const count = ex.planned_sets || 1;
    for (let n=1;n<=count;n++) sets.appendChild(makeSetRow(n, ex));
    card.querySelector(".add-set").addEventListener("click", () => {
      const n = sets.children.length + 1;
      sets.appendChild(makeSetRow(n, getSelectedExercise(card, ex)));
      saveDraft();
    });
    card.querySelector(".alt-select")?.addEventListener("change", () => {
      const previous = [...card.querySelectorAll(".set-row")].map(readSetRowValues);
      const selected = getSelectedExercise(card, ex);
      card.querySelector(".set-head").innerHTML = setHeaderMarkup(selected);
      card.querySelector(".bodyweight-toggle").hidden = selected.measurement_type === "duration";
      card.querySelectorAll(".set-row").forEach((row, i) => {
        const old = previous[i] || {};
        const unilateral = selected.laterality === "unilateral";
        const mapped = unilateral
          ? (old.both ? {left:old.both,right:old.both} : old)
          : (old.both ? old : {both:old.left || old.right || {}});
        row.innerHTML = `<span class="set-num">${i+1}</span><div class="side-entries">${sideMarkup(unilateral, selected.measurement_type === "duration")}</div>`;
        applySetRowValues(row, mapped);
      });
      saveDraft();
    });
    card.addEventListener("input", saveDraft);
    card.addEventListener("change", saveDraft);
    list.appendChild(card);
  });
  if (currentTemplate.workout_type === "endurance") {
    renderCardio();
    show("cardioForm");
  } else {
    hide("cardioForm");
    $("cardioForm").innerHTML = "";
  }
}
function setHeaderMarkup(exercise) {
  const timed = exercise.measurement_type === "duration";
  return `<span>№</span><div class="set-columns${timed ? " timed-columns" : ""}">${timed ? "<span>Тривалість, сек</span>" : "<span>Вага, кг</span><span>Повтори</span><span>RIR</span>"}</div>`;
}
function sideMarkup(unilateral, timed) {
  const sides = unilateral ? [{key:"left",label:"Ліва"},{key:"right",label:"Права"}] : [{key:"both",label:""}];
  return sides.map(side=>`<div class="side-entry${timed ? " timed-entry" : ""}" data-side="${side.key}">${side.label ? `<span class="side-label">${side.label}</span>` : ""}<input class="load" type="number" min="0" step="${timed ? "1" : "0.5"}" inputmode="numeric" placeholder="${timed ? "сек" : "кг"}">${timed ? "" : `<input class="reps" type="number" min="0" step="1" inputmode="numeric" placeholder="повт."><select class="rir" aria-label="RIR"><option value="">—</option>${[0,1,2,3,4,5].map(x=>`<option value="${x}">${x}</option>`).join("")}</select>`}</div>`).join("");
}
function makeSetRow(number, exercise) {
  const row = document.createElement("div"); row.className = "set-row";
  const timed = exercise.measurement_type === "duration";
  row.classList.toggle("timed-row", timed);
  row.innerHTML = `<span class="set-num">${number}</span><div class="side-entries">${sideMarkup(exercise.laterality === "unilateral", timed)}</div>`;
  return row;
}
function getSelectedExercise(card, original) {
  const code = card.querySelector(".alt-select")?.value;
  return code ? (original.alternatives || []).find(a=>a.code===code) || original : original;
}
function readSetRowValues(row) {
  const values = {};
  row.querySelectorAll(".side-entry").forEach(entry=>{
    values[entry.dataset.side] = {
      load:entry.querySelector(".load")?.value ?? "",
      reps:entry.querySelector(".reps")?.value ?? "",
      rir:entry.querySelector(".rir")?.value ?? ""
    };
  });
  return values;
}
function applySetRowValues(row, values) {
  Object.entries(values || {}).forEach(([side,v])=>{
    const entry=row.querySelector(`.side-entry[data-side="${side}"]`); if(!entry) return;
    const load=entry.querySelector(".load"), reps=entry.querySelector(".reps"), rir=entry.querySelector(".rir");
    if(load) load.value=v.load ?? "";
    if(reps) reps.value=v.reps ?? "";
    if(rir) rir.value=v.rir ?? "";
  });
}
function normalizeDateForInput(value) {
  if (!value) return today();
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return String(value);
  const parsed = new Date(value);
  if (!Number.isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 10);
  return today();
}

function populateSessionForEdit(session) {
  $("workoutDate").value = normalizeDateForInput(session.workout_date);
  $("duration").value = session.duration_minutes ?? "";
  $("sleep").value = session.sleep_hours ?? "";
  $("energy").value = session.energy_level ?? "";
  $("bodyWeight").value = session.body_weight_kg ?? "";
  $("generalNotes").value = session.general_notes || "";

  const cards = [...$("exerciseList").querySelectorAll(".exercise-card")];
  (session.exercises || []).forEach(item => {
    // History sequence numbers include warm-up prescriptions, while the editor
    // renders only main exercises. Resolve the card by its original exercise code.
    const originalCode = item.substitution_for_code || item.exercise_code;
    let index = templateData.exercises.findIndex(ex =>
      ex.exercise_code === originalCode ||
      (ex.alternatives || []).some(alt => alt.code === originalCode)
    );
    if (index < 0) {
      // Compatibility fallback for older history payloads.
      index = templateData.exercises.findIndex(ex =>
        Number(ex.sequence) === Number(item.sequence)
      );
    }
    const card = cards[index];
    const original = templateData.exercises[index];
    if (!card || !original) return;

    const alternative = (original.alternatives || []).find(alt => alt.code === item.exercise_code);
    if (alternative && card.querySelector(".alt-select")) {
      card.querySelector(".alt-select").value = alternative.code;
      card.querySelector(".alt-select").dispatchEvent(new Event("change", { bubbles: true }));
    }

    card.querySelector(".bodyweight-check").checked =
      (item.sets || []).some(set => set.is_bodyweight) || false;

    (item.sets || []).forEach(set => {
      const rowIndex = Math.max(0, Number(set.set_number ?? set.number ?? 1) - 1);
      let row = card.querySelectorAll(".set-row")[rowIndex];
      while (!row) {
        card.querySelector(".add-set").click();
        row = card.querySelectorAll(".set-row")[rowIndex];
      }

      const side = set.side || "both";
      let entry = row.querySelector(`.side-entry[data-side="${side}"]`);
      if (!entry && side === "both") entry = row.querySelector(".side-entry");
      if (!entry) return;

      const timed = set.duration_seconds != null;
      entry.querySelector(".load").value = timed
        ? (set.duration_seconds ?? "")
        : (set.assistance_kg ?? set.weight_kg ?? "");
      const repsInput = entry.querySelector(".reps");
      const rirInput = entry.querySelector(".rir");
      if (repsInput) repsInput.value = timed ? "" : (set.reps ?? "");
      if (rirInput) {
        const rir = set.rir;
        rirInput.value = timed || rir === null || rir === undefined || rir === ""
          ? ""
          : String(Number(rir));
      }
    });
  });

  if (session.cardio?.length && currentTemplate.workout_type === "endurance") {
    const c = session.cardio[0];
    $("activityType").value = c.activity_type || "swimming";
    $("cardioDuration").value = c.duration_seconds ? c.duration_seconds / 60 : "";
    $("cardioDistance").value = c.distance_m ?? "";
    $("avgHr").value = c.avg_heart_rate ?? "";
    $("maxHr").value = c.max_heart_rate ?? "";
    $("effort").value = c.perceived_effort ?? "";
    $("zone").value = c.intensity_zone ?? "";
  }
}
function renderCardio() {
  const rotations = templateData.cardio_prescriptions || [];
  $("cardioForm").innerHTML = `<h2>Кардіо</h2>
    <p class="muted">Обери тиждень ротації та внеси фактичні показники.</p>
    <div class="cardio-grid">
      <label>Тиждень ротації<select id="rotationWeek">${rotations.map(x=>`<option value="${x.rotation_week}">Тиждень ${x.rotation_week} — ${x.activity_type}</option>`).join("")}</select></label>
      <label>Тип активності<select id="activityType"><option value="swimming">Swimming</option><option value="cycling">Cycling</option><option value="running">Running</option></select></label>
      <label>Тривалість, хв<input id="cardioDuration" type="number" min="0" inputmode="numeric"></label>
      <label>Дистанція, м<input id="cardioDistance" type="number" min="0" step="1" inputmode="numeric"></label>
      <label>Середній пульс<input id="avgHr" type="number" min="1" max="250" inputmode="numeric"></label>
      <label>Максимальний пульс<input id="maxHr" type="number" min="1" max="250" inputmode="numeric"></label>
      <label>Суб'єктивна інтенсивність, 1–10<select id="effort"><option value="">—</option>${Array.from({length:10},(_,i)=>`<option>${i+1}</option>`).join("")}</select></label>
      <label>Зона<select id="zone"><option value="">—</option><option value="zone_2">Zone 2</option><option value="easy">Easy</option><option value="interval">Intervals</option></select></label>
    </div>`;
  const rotation = $("rotationWeek");
  const syncActivity = (persist = true) => {
    const selected = rotations.find(x=>String(x.rotation_week)===rotation.value);
    if (selected) $("activityType").value = selected.activity_type;
    if (persist) saveDraft();
  };
  rotation.addEventListener("change", () => syncActivity());
  $("cardioForm").addEventListener("input", saveDraft);
  syncActivity(false);
}

function collectPayload() {
  const exercises = [];
  [...$("exerciseList").querySelectorAll(".exercise-card")].forEach((card, index) => {
    const original = templateData.exercises[index];
    const replacement = card.querySelector(".alt-select")?.value || "";
    const exerciseCode = replacement || original.exercise_code;
    const selectedExercise = getSelectedExercise(card, original);
    const bodyweight = card.querySelector(".bodyweight-check")?.checked || false;
    const sets = [];
    [...card.querySelectorAll(".set-row")].forEach((row, i) => {
      [...row.querySelectorAll(".side-entry")].forEach(entry => {
        const load = entry.querySelector(".load").value;
        const timed = selectedExercise.measurement_type === "duration";
        const second = entry.querySelector(".reps")?.value ?? "";
        const rir = entry.querySelector(".rir")?.value ?? "";
        if (load === "" && (timed || (second === "" && rir === ""))) return;
        const set = {number:i+1, type:timed ? "timed" : "working", side:entry.dataset.side || "both", is_bodyweight:bodyweight};
        if (timed) {
          if (load !== "") set.duration_seconds = Number(load);
        } else {
          if (load !== "") {
            if (original.exercise_code === "ASSISTED_PULL_UPS" && !replacement) set.assistance_kg = Number(load);
            else set.weight_kg = Number(load);
          }
          if (second !== "") set.reps = Number(second);
        }
        if (rir !== "") set.rir = Number(rir);
        sets.push(set);
      });
    });
    if (sets.length) {
      exercises.push({
        sequence: original.sequence,
        exercise_code: exerciseCode,
        prescription_code: replacement ? null : original.prescription_code,
        substitution_for_code: replacement ? original.exercise_code : null,
        superset_group: original.superset_group,
        sets
      });
    }
  });

  let cardio = [];
  if (currentTemplate.workout_type === "endurance") {
    const duration = $("cardioDuration").value;
    const distance = $("cardioDistance").value;
    const entry = {activity_type:$("activityType").value,intensity_zone:$("zone").value || null,notes:`Rotation week ${$("rotationWeek").value}`};
    if (duration !== "") entry.duration_seconds = Number(duration)*60;
    if (distance !== "") entry.distance_m = Number(distance);
    if ($("avgHr").value !== "") entry.avg_heart_rate = Number($("avgHr").value);
    if ($("maxHr").value !== "") entry.max_heart_rate = Number($("maxHr").value);
    if ($("effort").value !== "") entry.perceived_effort = Number($("effort").value);
    cardio = [entry];
  }
  return {
    client_session_id: window.currentClientSessionId || (window.currentClientSessionId=uuid()),
    template_code:currentTemplate.code,date:$("workoutDate").value || today(),
    duration_minutes:$("duration").value || null,sleep_hours:$("sleep").value || null,
    energy_level:$("energy").value || null,body_weight_kg:$("bodyWeight").value || null,
    general_notes:$("generalNotes").value || null,status:"completed",exercises,cardio
  };
}
function saveDraft() {
  if (!activeDraftKey || !currentTemplate) return;
  const payload = collectPayload();
  const meta = {
    payload,
    alternatives:[...$("exerciseList").querySelectorAll(".alt-select")].map(x=>x.value),
    bodyweight:[...$("exerciseList").querySelectorAll(".bodyweight-check")].map(x=>x.checked)
  };
  localStorage.setItem(activeDraftKey, JSON.stringify(meta));
  $("saveStatus").textContent = `Чернетку збережено · ${new Date().toLocaleTimeString("uk-UA",{hour:"2-digit",minute:"2-digit"})}`;
}
function draftHasUserInput(draft) {
  const payload = draft?.payload || {};
  const hasExerciseData = (payload.exercises || []).some(item => (item.sets || []).length > 0);
  const hasBodyweightOrAlternative =
    (draft?.bodyweight || []).some(Boolean) ||
    (draft?.alternatives || []).some(Boolean);
  const hasSessionData = [
    payload.duration_minutes, payload.sleep_hours, payload.energy_level, payload.body_weight_kg
  ].some(value => value !== null && value !== undefined && value !== "");
  const hasNotes = Boolean(String(payload.general_notes || "").trim());
  const cardioFields = ["duration_seconds", "distance_m", "avg_heart_rate", "max_heart_rate", "perceived_effort"];
  const hasCardioData = (payload.cardio || []).some(item =>
    cardioFields.some(field => item[field] !== null && item[field] !== undefined && item[field] !== "")
      || Boolean(item.intensity_zone)
  );
  return hasExerciseData || hasBodyweightOrAlternative || hasSessionData || hasNotes || hasCardioData;
}

function showDraftRecoveryDialog(templateName, savedDate) {
  return new Promise(resolve => {
    const dialog = $("draftRecoveryDialog");
    const message = $("draftRecoveryMessage");
    const restoreButton = $("restoreDraftBtn");
    const discardButton = $("discardDraftBtn");
    const previousFocus = document.activeElement;
    const dateLabel = savedDate ? ` (${savedDate})` : "";

    message.textContent = `Знайдено незавершену чернетку "${templateName}"${dateLabel}. Відновити збережені дані або почати нове тренування?`;
    dialog.setAttribute("aria-hidden", "false");
    show("draftRecoveryDialog");

    let resolved = false;
    const finish = shouldRestore => {
      if (resolved) return;
      resolved = true;
      hide("draftRecoveryDialog");
      dialog.setAttribute("aria-hidden", "true");
      restoreButton.removeEventListener("click", onRestore);
      discardButton.removeEventListener("click", onDiscard);
      dialog.removeEventListener("click", onBackdropClick);
      document.removeEventListener("keydown", onKeyDown);
      if (previousFocus && typeof previousFocus.focus === "function") previousFocus.focus();
      resolve(shouldRestore);
    };

    const onRestore = () => finish(true);
    const onDiscard = () => finish(false);
    const onBackdropClick = event => {
      if (event.target === dialog) finish(true);
    };
    const onKeyDown = event => {
      if (event.key === "Escape") {
        event.preventDefault();
        finish(true);
      } else if (event.key === "Tab") {
        const first = restoreButton;
        const last = discardButton;
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    restoreButton.addEventListener("click", onRestore);
    discardButton.addEventListener("click", onDiscard);
    dialog.addEventListener("click", onBackdropClick);
    document.addEventListener("keydown", onKeyDown);
    restoreButton.focus();
  });
}

async function shouldRestoreDraftOnOpen() {
  const raw = localStorage.getItem(activeDraftKey);
  if (!raw) {
    window.currentClientSessionId = uuid();
    return false;
  }

  let draft;
  try {
    draft = JSON.parse(raw);
  } catch {
    localStorage.removeItem(activeDraftKey);
    window.currentClientSessionId = uuid();
    return false;
  }

  if (!draftHasUserInput(draft)) {
    localStorage.removeItem(activeDraftKey);
    window.currentClientSessionId = uuid();
    return false;
  }

  const shouldRestore = await showDraftRecoveryDialog(currentTemplate.name, draft.payload?.date);
  if (!shouldRestore) {
    localStorage.removeItem(activeDraftKey);
    window.currentClientSessionId = uuid();
    return false;
  }
  return true;
}
function restoreDraft() {
  const raw = localStorage.getItem(activeDraftKey);
  if (!raw) { window.currentClientSessionId = uuid(); return; }
  try {
    const draft = JSON.parse(raw), p = draft.payload || {};
    window.currentClientSessionId = p.client_session_id || uuid();
    $("workoutDate").value = p.date || today(); $("duration").value = p.duration_minutes ?? "";
    $("sleep").value = p.sleep_hours ?? ""; $("energy").value = p.energy_level ?? "";
    $("bodyWeight").value = p.body_weight_kg ?? ""; $("generalNotes").value = p.general_notes || "";
    (p.exercises || []).forEach(item => {
      const idx = templateData.exercises.findIndex(e=>e.prescription_code===item.prescription_code || e.exercise_code===item.substitution_for_code || e.exercise_code===item.exercise_code);
      const card = [...$("exerciseList").querySelectorAll(".exercise-card")][idx];
      if (!card) return;
      if (item.substitution_for_code && card.querySelector(".alt-select")) { card.querySelector(".alt-select").value = item.exercise_code; card.querySelector(".alt-select").dispatchEvent(new Event("change")); }
      card.querySelector(".bodyweight-check").checked = item.sets?.some(x=>x.is_bodyweight) || draft.bodyweight?.[idx] || false;
      item.sets.forEach(set=>{
        const rowIndex = Math.max(0, Number(set.number || 1)-1);
        let row = card.querySelectorAll(".set-row")[rowIndex];
        while (!row) { card.querySelector(".add-set").click(); row = card.querySelectorAll(".set-row")[rowIndex]; }
        const entries = set.side === "both" && row.querySelectorAll(".side-entry").length === 2
          ? [...row.querySelectorAll(".side-entry")]
          : [row.querySelector(`.side-entry[data-side="${set.side || "both"}"]`) || row.querySelector(".side-entry")];
        const timed = set.duration_seconds != null;
        entries.filter(Boolean).forEach(entry=>{
          entry.querySelector(".load").value = timed ? (set.duration_seconds ?? "") : (set.assistance_kg ?? set.weight_kg ?? "");
          const repsInput = entry.querySelector(".reps");
          const rirInput = entry.querySelector(".rir");
          if (repsInput) repsInput.value = timed ? "" : (set.reps ?? "");
          if (rirInput) rirInput.value = timed ? "" : (set.rir ?? "");
        });
      });
    });
    if (p.cardio?.length && currentTemplate.workout_type === "endurance") {
      const c=p.cardio[0]; $("activityType").value=c.activity_type||"swimming";
      $("cardioDuration").value=c.duration_seconds?c.duration_seconds/60:""; $("cardioDistance").value=c.distance_m??"";
      $("avgHr").value=c.avg_heart_rate??""; $("maxHr").value=c.max_heart_rate??"";
      $("effort").value=c.perceived_effort??""; $("zone").value=c.intensity_zone??"";
    }
    saveDraft();
  } catch { localStorage.removeItem(activeDraftKey); }
}

async function submitWorkout() {
  const payload = collectPayload();
  if (currentTemplate.workout_type === "strength" && payload.exercises.length === 0) {
    toast("Запиши хоча б один робочий підхід."); return;
  }
  if (currentTemplate.workout_type === "endurance" && payload.cardio.length === 0) {
    toast("Заповни дані кардіо."); return;
  }
  $("finishBtn").disabled = true;
  $("finishBtn").textContent = "Збереження…";
  try {
    if (!navigator.onLine) {
      enqueue(payload);
      showPendingSuccess();
      return;
    }
    const result = editingSessionId
      ? await api(`/api/sessions/${editingSessionId}`, {method:"PUT", body:JSON.stringify(payload)})
      : await api("/api/sessions", {method:"POST", body:JSON.stringify(payload)});
    localStorage.removeItem(activeDraftKey); editingSessionId = null;
    $("successText").textContent = result.duplicate ? "Це тренування вже було збережене." : (result.session_id ? `ID запису: ${result.session_id}` : "Зміни збережено.");
    ["homeView","workoutView","loginView"].forEach(hide); show("successView"); hide("bottomNav");
  } catch (e) {
    if (!navigator.onLine) {
      enqueue(payload); showPendingSuccess();
    } else toast(e.message);
  } finally {
    $("finishBtn").disabled = false;
    $("finishBtn").textContent = "Завершити тренування";
  }
}
function enqueue(payload) {
  const queue = JSON.parse(localStorage.getItem("fitness-pending") || "[]");
  if (!queue.some(x=>x.client_session_id===payload.client_session_id)) queue.push(payload);
  localStorage.setItem("fitness-pending", JSON.stringify(queue));
  localStorage.removeItem(activeDraftKey);
}
function showPendingSuccess() {
  $("successText").textContent = "Немає інтернету. Тренування збережене на iPhone та синхронізується після відновлення зв’язку.";
  ["homeView","workoutView","loginView"].forEach(hide); show("successView"); hide("bottomNav");
}
async function syncPending() {
  if (!navigator.onLine || !localStorage.getItem("fitness-pending")) return;
  let queue = JSON.parse(localStorage.getItem("fitness-pending") || "[]");
  if (!queue.length) return;
  const remaining = [];
  for (const payload of queue) {
    try { await api("/api/sessions", {method:"POST", body:JSON.stringify(payload)}); }
    catch { remaining.push(payload); }
  }
  localStorage.setItem("fitness-pending", JSON.stringify(remaining));
  if (queue.length && !remaining.length) toast("Офлайн-тренування синхронізовано.");
}
async function openHistory() {
  try {
    const sessions = await api("/api/sessions");
    const list = $("historyList"); list.innerHTML = "";
    if (!sessions.length) list.innerHTML = '<div class="panel muted">Збережених тренувань поки немає.</div>';
    sessions.forEach(s => {
      const card = document.createElement("article"); card.className = "history-card";
      const dateLabel = new Date(`${normalizeDateForInput(s.workout_date)}T12:00:00`).toLocaleDateString("uk-UA",{day:"2-digit",month:"long",year:"numeric"});
      const groups = {};
      (s.exercises||[]).forEach(e=>{ groups[e.sequence]={name:e.exercise_name,sets:e.sets||[]}; });
      const details = Object.values(groups).map(e=>`<div class="history-exercise"><strong>${escapeHtml(e.name)}</strong><div>${e.sets.map(x=>`${x.side==='left'?'ліва':x.side==='right'?'права':'підхід'}: ${x.is_bodyweight?'власна вага':(x.weight_kg!=null?`${x.weight_kg} кг`:x.assistance_kg!=null?`допомога ${x.assistance_kg} кг`:"—")} × ${x.reps??(x.duration_seconds!=null?`${x.duration_seconds} с`:"—")} · RIR ${x.rir??"—"}`).join("<br>")}</div></div>`).join("");
      const cardio=(s.cardio||[]).map(c=>`<div class="history-exercise"><strong>${escapeHtml(c.activity_type)}</strong>${c.duration_seconds?` · ${Math.round(c.duration_seconds/60)} хв`:""}${c.distance_m?` · ${c.distance_m} м`:""}${c.avg_heart_rate?` · пульс ${c.avg_heart_rate}`:""}</div>`).join("");
      card.innerHTML = `<div class="history-head"><div><strong>${escapeHtml(s.template_name)}</strong><div class="muted">${dateLabel} · ${s.duration_minutes??"—"} хв</div></div><span class="history-status">${s.status==='partial'?'Часткове':'Завершено'}</span></div><details><summary>Переглянути результати</summary>${details||'<p class="muted">Дані вправ відсутні.</p>'}${cardio}${s.general_notes?`<p class="muted">${escapeHtml(s.general_notes)}</p>`:""}</details><div class="history-actions"><button class="secondary edit-session" type="button">Редагувати</button><button class="danger delete-session" type="button">Видалити</button></div>`;
      card.querySelector(".edit-session").addEventListener("click",()=>openWorkout(s.template_code,s));
      card.querySelector(".delete-session").addEventListener("click",async()=>{
        if(!confirm(`Видалити тренування «${s.template_name}» від ${dateLabel}? Цю дію не можна скасувати.`)) return;
        try { await api(`/api/sessions/${s.id}`,{method:"DELETE",body:"{}"}); toast("Тренування видалено."); await openHistory(); } catch(e){toast(e.message);}
      });
      list.appendChild(card);
    });
    ["homeView","workoutView","loginView","successView","settingsView"].forEach(hide); show("historyView"); updateBottomNav("history");
  } catch(e) { toast(e.message); }
}

$("loginForm").addEventListener("submit", async e=>{
  e.preventDefault(); $("loginError").textContent="";
  try { await api("/api/login",{method:"POST",body:JSON.stringify({password:$("password").value})}); $("password").value=""; await loadHome(); }
  catch(err){$("loginError").textContent=err.message;}
});
$("logoutBtn").addEventListener("click", async()=>{await api("/api/logout",{method:"POST",body:"{}"});showLogin();});
$("themeToggle").addEventListener("change", e=>applyTheme(e.target.checked ? "dark" : "light"));
$("navTemplates").addEventListener("click",loadHome);
$("navHistory").addEventListener("click",openHistory);
$("navSettings").addEventListener("click",()=>{["homeView","workoutView","historyView","successView","loginView"].forEach(hide);show("settingsView");updateBottomNav("settings");});
$("backBtn").addEventListener("click",()=>{saveDraft();loadHome();});
$("saveDraftBtn").addEventListener("click",()=>{saveDraft();toast("Чернетку збережено.");});
$("finishBtn").addEventListener("click",submitWorkout);
$("newWorkoutBtn").addEventListener("click",loadHome);
$("historyBtn")?.addEventListener("click",openHistory);
$("historyBackBtn").addEventListener("click",loadHome);
$("workoutView").addEventListener("input",e=>{if(e.target.closest(".session-meta")||e.target.id==="generalNotes")saveDraft();});
$("workoutView").addEventListener("change",e=>{if(e.target.closest(".session-meta")||e.target.closest(".exercise-card")||e.target.id==="generalNotes")saveDraft();});
boot();
