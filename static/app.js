const $ = (id) => document.getElementById(id);
let currentTemplate = null;
let templateData = null;
let activeDraftKey = null;
let templatesCache = [];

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
  ["homeView","workoutView","successView","historyView"].forEach(hide);
  show("loginView");
}
function showHome() {
  ["loginView","workoutView","successView","historyView"].forEach(hide);
  show("homeView");
}
function updateNetwork() {
  const online = navigator.onLine;
  $("network").textContent = online ? "● Online" : "● Offline";
  $("network").style.color = online ? "#a7f3d0" : "#fbbf24";
}
window.addEventListener("online", () => { updateNetwork(); syncPending(); });
window.addEventListener("offline", updateNetwork);

async function boot() {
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

async function openWorkout(code) {
  try {
    templateData = await api(`/api/templates/${encodeURIComponent(code)}`);
    currentTemplate = templateData.template;
    activeDraftKey = draftKey(code);
    $("workoutTitle").textContent = currentTemplate.name;
    $("workoutFocus").textContent = currentTemplate.workout_type === "endurance" ? "ENDURANCE" : "STRENGTH SESSION";
    $("workoutPlan").textContent = currentTemplate.focus || "";
    $("workoutDate").value = today();
    $("duration").value = "";
    $("sleep").value = "";
    $("energy").value = "";
    $("bodyWeight").value = "";
    $("generalNotes").value = "";
    renderWorkout();
    restoreDraft();
    ["homeView","loginView","successView","historyView"].forEach(hide);
    show("workoutView");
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
      <div class="set-head"><span>№</span><div class="set-columns"><span>Вага</span><span>Повтори</span><span>RIR</span></div></div>
      <div class="sets"></div>
      <div class="set-actions"><button class="add-set" type="button">＋ Додати підхід</button><span class="rest-note">${ex.rest_seconds ? `Відпочинок ${Math.round(ex.rest_seconds/60*10)/10} хв` : ""}</span></div>`;
    const sets = card.querySelector(".sets");
    const count = ex.planned_sets || 1;
    for (let n=1;n<=count;n++) sets.appendChild(makeSetRow(n, ex));
    card.querySelector(".add-set").addEventListener("click", () => {
      const n = sets.children.length + 1;
      sets.appendChild(makeSetRow(n, ex));
      saveDraft();
    });
    card.querySelector(".alt-select")?.addEventListener("change", saveDraft);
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
function makeSetRow(number, exercise) {
  const row = document.createElement("div");
  row.className = "set-row";
  const timed = exercise.measurement_type === "duration";
  const unilateral = exercise.laterality === "unilateral";
  const sides = unilateral ? [{key:"left",label:"Ліва"},{key:"right",label:"Права"}] : [{key:"both",label:""}];
  row.innerHTML = `<span class="set-num">${number}</span><div class="side-entries">${sides.map(side=>`
    <div class="side-entry" data-side="${side.key}">
      ${side.label ? `<span class="side-label">${side.label}</span>` : ""}
      <input class="load" type="number" min="0" step="0.5" inputmode="decimal" placeholder="${timed ? "с" : "кг"}">
      <input class="reps" type="number" min="0" step="1" inputmode="numeric" placeholder="${timed ? "кг" : "повт."}">
      <select class="rir" aria-label="RIR"><option value="">—</option>${[0,1,2,3,4,5].map(x=>`<option value="${x}">${x}</option>`).join("")}</select>
    </div>`).join("")}</div>`;
  return row;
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
  const syncActivity = () => {
    const selected = rotations.find(x=>String(x.rotation_week)===rotation.value);
    if (selected) $("activityType").value = selected.activity_type;
    saveDraft();
  };
  rotation.addEventListener("change", syncActivity);
  $("cardioForm").addEventListener("input", saveDraft);
  syncActivity();
}

function collectPayload() {
  const exercises = [];
  [...$("exerciseList").querySelectorAll(".exercise-card")].forEach((card, index) => {
    const original = templateData.exercises[index];
    const replacement = card.querySelector(".alt-select")?.value || "";
    const exerciseCode = replacement || original.exercise_code;
    const bodyweight = card.querySelector(".bodyweight-check")?.checked || false;
    const sets = [];
    [...card.querySelectorAll(".set-row")].forEach((row, i) => {
      [...row.querySelectorAll(".side-entry")].forEach(entry => {
        const load = entry.querySelector(".load").value;
        const second = entry.querySelector(".reps").value;
        const rir = entry.querySelector(".rir").value;
        if (load === "" && second === "" && rir === "") return;
        const timed = original.measurement_type === "duration";
        const set = {number:i+1, type:timed ? "timed" : "working", side:entry.dataset.side || "both", is_bodyweight:bodyweight};
        if (timed) {
          if (load !== "") set.duration_seconds = Number(load);
          if (second !== "") set.weight_kg = Number(second);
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
      if (item.substitution_for_code && card.querySelector(".alt-select")) card.querySelector(".alt-select").value = item.exercise_code;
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
          entry.querySelector(".reps").value = timed ? (set.weight_kg ?? "") : (set.reps ?? "");
          entry.querySelector(".rir").value = set.rir ?? "";
        });
      });
    });
    if (p.cardio?.length && currentTemplate.workout_type === "endurance") {
      const c=p.cardio[0]; $("activityType").value=c.activity_type||"swimming";
      $("cardioDuration").value=c.duration_seconds?c.duration_seconds/60:""; $("cardioDistance").value=c.distance_m??"";
      $("avgHr").value=c.avg_heart_rate??""; $("maxHr").value=c.max_heart_rate??"";
      $("effort").value=c.perceived_effort??""; $("zone").value=c.intensity_zone??"";
    }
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
    const result = await api("/api/sessions", {method:"POST", body:JSON.stringify(payload)});
    localStorage.removeItem(activeDraftKey);
    $("successText").textContent = result.duplicate ? "Це тренування вже було збережене." : `ID запису: ${result.session_id}`;
    ["homeView","workoutView","loginView"].forEach(hide); show("successView");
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
  ["homeView","workoutView","loginView"].forEach(hide); show("successView");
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
      const dateLabel = new Date(`${s.workout_date}T12:00:00`).toLocaleDateString("uk-UA",{day:"2-digit",month:"long",year:"numeric"});
      const groups = {};
      (s.exercises||[]).forEach(e=>{ if(!groups[e.sequence]) groups[e.sequence]={name:e.exercise_name,sets:[]}; if(e.set_number!=null) groups[e.sequence].sets.push(e); });
      const details = Object.values(groups).map(e=>`<div class="history-exercise"><strong>${escapeHtml(e.name)}</strong><div>${e.sets.map(x=>`${x.side==='left'?'ліва':x.side==='right'?'права':'підхід'}: ${x.is_bodyweight?'власна вага':(x.weight_kg!=null?`${x.weight_kg} кг`:x.assistance_kg!=null?`допомога ${x.assistance_kg} кг`:"—")} × ${x.reps??(x.duration_seconds!=null?`${x.duration_seconds} с`:"—")} · RIR ${x.rir??"—"}`).join("<br>")}</div></div>`).join("");
      card.innerHTML = `<div class="history-head"><div><strong>${escapeHtml(s.template_name)}</strong><div class="muted">${dateLabel} · ${s.duration_minutes??"—"} хв</div></div><span class="history-status">${s.status==='partial'?'Часткове':'Завершено'}</span></div><details><summary>Переглянути вправи</summary>${details||'<p class="muted">Дані вправ відсутні.</p>'}${s.general_notes?`<p class="muted">${escapeHtml(s.general_notes)}</p>`:""}</details>`;
      list.appendChild(card);
    });
    ["homeView","workoutView","loginView","successView"].forEach(hide); show("historyView");
  } catch(e) { toast(e.message); }
}

$("loginForm").addEventListener("submit", async e=>{
  e.preventDefault(); $("loginError").textContent="";
  try { await api("/api/login",{method:"POST",body:JSON.stringify({password:$("password").value})}); $("password").value=""; await loadHome(); }
  catch(err){$("loginError").textContent=err.message;}
});
$("logoutBtn").addEventListener("click", async()=>{await api("/api/logout",{method:"POST",body:"{}"});showLogin();});
$("backBtn").addEventListener("click",()=>{saveDraft();loadHome();});
$("saveDraftBtn").addEventListener("click",()=>{saveDraft();toast("Чернетку збережено.");});
$("finishBtn").addEventListener("click",submitWorkout);
$("newWorkoutBtn").addEventListener("click",loadHome);
$("historyBtn").addEventListener("click",openHistory);
$("historyBackBtn").addEventListener("click",loadHome);
$("workoutView").addEventListener("input",e=>{if(e.target.closest(".session-meta")||e.target.id==="generalNotes")saveDraft();});
$("workoutView").addEventListener("change",e=>{if(e.target.closest(".session-meta")||e.target.closest(".exercise-card")||e.target.id==="generalNotes")saveDraft();});
boot();
