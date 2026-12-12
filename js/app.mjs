import {
  createSingleTask,
  ensureTaskAtEnd,
  formatJapaneseDate,
  getTomorrowDateString,
  normalizeDay,
  prepareTaskForTomorrow,
  removeTask,
  setTaskDone,
  renameTask,
  taskRevision,
  visibleDays,
  toLocalDateString,
} from "./core.mjs";
import {
  GithubApi,
  GithubAuthError,
} from "./github-api.mjs";
import {
  fetchDay as readDay, ensureTodayGenerated as generateDay, mutateDay, moveTask,
} from "./day-store.mjs";

export const OWNER = "nekoame-k";
export const DATA_REPO = "kyoukoso-data";
export const TOKEN_STORAGE_KEY = "kyoukoso_github_token";

const AUTH_EXPIRED_MESSAGE = "合鍵のきげんが切れたみたい。あたらしい合鍵をつくってね";
const LOAD_ERROR_MESSAGE = "つながらなかったよ。電波をたしかめて、もういちどひらいてね";
const SAVE_ERROR_MESSAGE = "保存できなかったよ。電波をたしかめてね";

const elements = {
  setupView: document.querySelector("#setup-view"),
  setupForm: document.querySelector("#setup-form"),
  tokenInput: document.querySelector("#token-input"),
  tokenSubmit: document.querySelector("#token-submit"),
  setupError: document.querySelector("#setup-error"),
  forgetToken: document.querySelector("#forget-token"),
  loadingView: document.querySelector("#loading-view"),
  loadErrorView: document.querySelector("#load-error-view"),
  loadErrorMessage: document.querySelector("#load-error-message"),
  reloadButton: document.querySelector("#reload-button"),
  appView: document.querySelector("#app-view"),
  todayDate: document.querySelector("#today-date"),
  tomorrowDate: document.querySelector("#tomorrow-date"),
  todayPraise: document.querySelector("#today-praise"),
  todayTasks: document.querySelector("#today-tasks"),
  tomorrowTasks: document.querySelector("#tomorrow-tasks"),
  candyList: document.querySelector("#candy-list"),
  todayForm: document.querySelector("#today-add-form"),
  tomorrowForm: document.querySelector("#tomorrow-add-form"),
  todayInput: document.querySelector("#today-input"),
  tomorrowInput: document.querySelector("#tomorrow-input"),
  todayInputError: document.querySelector("#today-input-error"),
  tomorrowInputError: document.querySelector("#tomorrow-input-error"),
  todayTab: document.querySelector("#today-tab"),
  tomorrowTab: document.querySelector("#tomorrow-tab"),
  book: document.querySelector("#book"),
  saveStatus: document.querySelector("#save-status"),
  saveError: document.querySelector("#save-error"),
  saveErrorMessage: document.querySelector("#save-error-message"),
  retrySave: document.querySelector("#retry-save"),
  refreshDay: document.querySelector("#refresh-day"),
  editDialog: document.querySelector("#edit-dialog"),
  editForm: document.querySelector("#edit-form"),
  editInput: document.querySelector("#edit-input"),
  editError: document.querySelector("#edit-error"),
  editNote: document.querySelector("#edit-note"),
  editCancel: document.querySelector("#edit-cancel"),
};

const state = {
  api: null,
  dates: { today: "", tomorrow: "" },
  records: {
    today: null,
    tomorrow: null,
  },
  isSaving: false,
  pendingRetry: null,
  mobilePage: "today",
  isLoading: false,
  saveState: "saved",
  refreshRequested: false,
  refreshError: false,
  editing: null,
};

function showOnly(view) {
  for (const candidate of [
    elements.setupView,
    elements.loadingView,
    elements.loadErrorView,
    elements.appView,
  ]) {
    candidate.hidden = candidate !== view;
  }
}

function showSetup(message = "") {
  showOnly(elements.setupView);
  elements.setupError.textContent = message;
  elements.tokenInput.value = "";
  elements.tokenSubmit.disabled = false;
  elements.forgetToken.hidden = !localStorage.getItem(TOKEN_STORAGE_KEY);
  elements.tokenInput.focus();
}

function showLoading() {
  showOnly(elements.loadingView);
}

function showLoadError() {
  showOnly(elements.loadErrorView);
  elements.loadErrorMessage.textContent = LOAD_ERROR_MESSAGE;
}

function showApp() {
  showOnly(elements.appView);
  render();
}

async function loadApp({ background = false } = {}) {
  if (state.isLoading || state.isSaving || state.pendingRetry || state.editing) {
    state.refreshRequested = true;
    return;
  }
  const token = localStorage.getItem(TOKEN_STORAGE_KEY);
  if (!token) {
    showSetup();
    return;
  }

  state.isLoading = true;
  state.refreshRequested = false;
  state.refreshError = false;
  state.api = new GithubApi({ owner: OWNER, repo: DATA_REPO, token });
  const now = new Date();
  const dates = { today: toLocalDateString(now), tomorrow: getTomorrowDateString(now) };
  if (!background) showLoading();
  else render();

  try {
    const [todayRecord, tomorrowRecord] = await Promise.all([
      readDay(state.api, dates.today), readDay(state.api, dates.tomorrow),
    ]);
    const generated = await generateDay(state.api, dates.today, todayRecord);
    const [todayData, tomorrowData] = visibleDays([generated.data, tomorrowRecord.data]);
    state.dates = dates;
    state.records.today = { ...generated, data: todayData };
    state.records.tomorrow = { ...tomorrowRecord, data: tomorrowData };
    state.saveState = "saved";
    showApp();
  } catch (error) {
    if (error instanceof GithubAuthError) showSetup(AUTH_EXPIRED_MESSAGE);
    else if (background && state.records.today) state.refreshError = true;
    else showLoadError();
  } finally {
    state.isLoading = false;
    if (!elements.appView.hidden) render();
  }
}

function canStartAction() {
  if (state.isLoading || state.isSaving || state.pendingRetry) return false;
  if (state.dates.today !== toLocalDateString()) {
    loadApp({ background: true });
    return false;
  }
  return true;
}

async function persistDayMutation({ date, mutate, message }) {
  const saved = await mutateDay(state.api, date, mutate, message);
  const key = date === state.dates.today ? "today" : "tomorrow";
  state.records[key] = saved;
}

function makeDayDescriptor({ key, date = state.dates[key], mutate, message }) {
  return {
    optimistic() {
      state.records[key] = {
        ...state.records[key],
        data: normalizeDay(mutate(state.records[key].data), date, state.records[key].data.generated),
      };
    },
    async persist() {
      await persistDayMutation({ date, mutate, message });
    },
  };
}

function makeMoveDescriptor(key, task) {
  const otherKey = key === "today" ? "tomorrow" : "today";
  const from = state.dates[key];
  const to = state.dates[otherKey];
  const movedTask = {
    ...prepareTaskForTomorrow(task, from),
    revision: taskRevision(task) + 1,
  };
  return {
    optimistic() {
      state.records[otherKey] = {
        ...state.records[otherKey],
        data: ensureTaskAtEnd(state.records[otherKey].data, movedTask),
      };
      state.records[key] = {
        ...state.records[key],
        data: removeTask(state.records[key].data, task.id),
      };
    },
    async persist() {
      const result = await moveTask(state.api, { from, to, taskId: task.id });
      state.records[key] = result.source;
      state.records[otherKey] = result.destination;
    },
  };
}

async function runDescriptor(descriptor, { optimistic = true } = {}) {
  state.isSaving = true;
  state.saveState = "saving";
  state.pendingRetry = null;
  if (optimistic) descriptor.optimistic();
  render();

  try {
    await descriptor.persist();
    state.pendingRetry = null;
    state.saveState = "saved";
  } catch (error) {
    state.pendingRetry = descriptor;
    state.saveState = "unsaved";
    if (error instanceof GithubAuthError) showSetup(AUTH_EXPIRED_MESSAGE);
  } finally {
    state.isSaving = false;
    if (!elements.appView.hidden) render();
  }
  if (!state.pendingRetry && (state.refreshRequested || state.dates.today !== toLocalDateString())) {
    await loadApp({ background: true });
  }
}

function handleToggle(key, task) {
  if (!canStartAction()) return;
  const targetDone = !task.done;
  const descriptor = makeDayDescriptor({
    key,
    mutate: (day) => setTaskDone(day, task.id, targetDone),
    message: `チェック: ${task.name}`,
  });
  runDescriptor(descriptor);
}

function handleMove(key, task) {
  if (!canStartAction()) return;
  runDescriptor(makeMoveDescriptor(key, task));
}

function handleAdd(key, input, errorElement) {
  if (!canStartAction()) return;
  const name = input.value.trim();
  if (!name) {
    errorElement.textContent = "やることをかいてね";
    input.focus();
    return;
  }

  errorElement.textContent = "";
  const task = createSingleTask(name);
  input.value = "";
  const descriptor = makeDayDescriptor({
    key,
    mutate: (day) => ensureTaskAtEnd(day, task),
    message: `追加: ${name}`,
  });
  runDescriptor(descriptor);
}

function createTaskCard(key, task) {
  const card = document.createElement("article");
  card.className = `task-card${task.done ? " is-done" : ""}`;
  card.dataset.taskId = task.id;

  const check = document.createElement("button");
  check.type = "button";
  check.className = "check-button";
  check.textContent = task.done ? "✓" : "";
  check.setAttribute("aria-pressed", String(Boolean(task.done)));
  check.setAttribute("aria-label", `${task.name}を${task.done ? "未完了に戻す" : "できたにする"}`);
  check.disabled = state.isLoading || state.isSaving || Boolean(state.pendingRetry);
  check.addEventListener("click", () => handleToggle(key, task));

  const typeIcon = document.createElement("span");
  typeIcon.className = task.type === "routine" ? "task-type routine-icon" : "task-type single-icon";
  typeIcon.textContent = task.type === "routine" ? "↻" : "★";
  typeIcon.setAttribute("aria-hidden", "true");

  const name = document.createElement("button");
  name.type = "button";
  name.className = "task-name task-name-button";
  name.textContent = task.name;
  name.setAttribute("aria-label", `名前を変更: ${task.name}`);
  name.title = "押して名前を変更";
  name.disabled = state.isLoading || state.isSaving || Boolean(state.pendingRetry);
  name.addEventListener("click", () => {
    if (!canStartAction()) return;
    state.editing = { key, task, date: state.dates[key] };
    elements.editInput.value = task.name;
    elements.editError.textContent = "";
    elements.editNote.textContent = task.type === "routine" ? "この日の名前だけ変わるよ" : "";
    elements.editDialog.showModal();
    elements.editInput.focus();
    elements.editInput.select();
      resumeEdit();
  });

  card.append(check, typeIcon, name);

  {
    const send = document.createElement("button");
    send.type = "button";
    send.className = "send-button";
    send.textContent = key === "today" ? "→" : "←";
    send.setAttribute("aria-label", key === "today" ? "あしたへおくる" : "きょうへもどす");
    send.disabled = state.isLoading || state.isSaving || Boolean(state.pendingRetry);
    send.addEventListener("click", () => handleMove(key, task));
    card.append(send);
  }

  return card;
}

function renderTasks(key, container) {
  const fragment = document.createDocumentFragment();
  for (const task of state.records[key].data.tasks) {
    fragment.append(createTaskCard(key, task));
  }
  container.replaceChildren(fragment);
}

function renderCandies() {
  const tasks = state.records.today.data.tasks;
  const doneCount = tasks.filter((task) => task.done).length;
  const fragment = document.createDocumentFragment();

  tasks.forEach((task, index) => {
    const candy = document.createElement("img");
    candy.src = "./assets/candy.svg";
    candy.alt = "";
    candy.className = `candy${index < doneCount ? " is-filled" : ""}`;
    candy.width = 18;
    candy.height = 14;
    candy.dataset.taskId = task.id;
    fragment.append(candy);
  });

  elements.candyList.replaceChildren(fragment);
  elements.todayPraise.hidden = !(tasks.length > 0 && doneCount === tasks.length);
}

function renderMobilePage() {
  elements.book.dataset.mobilePage = state.mobilePage;
  const todaySelected = state.mobilePage === "today";
  elements.todayTab.setAttribute("aria-selected", String(todaySelected));
  elements.tomorrowTab.setAttribute("aria-selected", String(!todaySelected));
  elements.todayTab.classList.toggle("is-active", todaySelected);
  elements.tomorrowTab.classList.toggle("is-active", !todaySelected);
}

function render() {
  if (!state.records.today || !state.records.tomorrow) {
    return;
  }

  elements.todayDate.textContent = formatJapaneseDate(state.dates.today);
  elements.tomorrowDate.textContent = formatJapaneseDate(state.dates.tomorrow);
  renderTasks("today", elements.todayTasks);
  renderTasks("tomorrow", elements.tomorrowTasks);
  renderCandies();
  renderMobilePage();

  const mutationsDisabled = state.isLoading || state.isSaving || Boolean(state.pendingRetry);
  for (const control of [
    elements.todayInput,
    elements.tomorrowInput,
    elements.todayForm.querySelector("button"),
    elements.tomorrowForm.querySelector("button"),
  ]) {
    control.disabled = mutationsDisabled;
  }

  elements.saveStatus.textContent = state.isLoading ? "更新中…" : state.refreshError
    ? "更新できなかったよ" : { saving: "保存中…", saved: "保存済み", unsaved: "未保存" }[state.saveState];
  elements.saveStatus.dataset.state = state.saveState;
  elements.refreshDay.disabled = mutationsDisabled;
  elements.saveError.hidden = !state.pendingRetry;
  elements.saveErrorMessage.textContent = state.pendingRetry ? SAVE_ERROR_MESSAGE : "";
  elements.retrySave.disabled = state.isSaving;
}

elements.setupForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const token = elements.tokenInput.value.trim();
  if (!token) {
    elements.setupError.textContent = "この合鍵ではひらけなかったよ。もういちどたしかめてね";
    return;
  }

  elements.tokenSubmit.disabled = true;
  elements.setupError.textContent = "";
  const candidate = new GithubApi({ owner: OWNER, repo: DATA_REPO, token });

  try {
    await candidate.verifyRepository();
    localStorage.setItem(TOKEN_STORAGE_KEY, token);
    elements.tokenInput.value = "";
    if (state.pendingRetry) {
      state.api = candidate;
      showApp();
      await runDescriptor(state.pendingRetry, { optimistic: false });
    } else await loadApp();
  } catch {
    elements.setupError.textContent = "この合鍵ではひらけなかったよ。もういちどたしかめてね";
    elements.tokenSubmit.disabled = false;
  }
});

elements.forgetToken.addEventListener("click", () => {
  localStorage.removeItem(TOKEN_STORAGE_KEY);
  elements.setupError.textContent = "";
  elements.forgetToken.hidden = true;
  elements.tokenInput.value = "";
  elements.tokenInput.focus();
});

elements.reloadButton.addEventListener("click", loadApp);
elements.retrySave.addEventListener("click", () => {
  if (state.pendingRetry && !state.isSaving) {
    runDescriptor(state.pendingRetry, { optimistic: false });
  }
});

elements.todayForm.addEventListener("submit", (event) => {
  event.preventDefault();
  handleAdd("today", elements.todayInput, elements.todayInputError);
});

elements.tomorrowForm.addEventListener("submit", (event) => {
  event.preventDefault();
  handleAdd("tomorrow", elements.tomorrowInput, elements.tomorrowInputError);
});

elements.todayInput.addEventListener("input", () => {
  elements.todayInputError.textContent = "";
});

elements.tomorrowInput.addEventListener("input", () => {
  elements.tomorrowInputError.textContent = "";
});

elements.todayTab.addEventListener("click", () => {
  state.mobilePage = "today";
  renderMobilePage();
});

elements.tomorrowTab.addEventListener("click", () => {
  state.mobilePage = "tomorrow";
  renderMobilePage();
});

// Only a short press entirely outside the visible panel dismisses one layer.
function onPaperEdge(panel, back = () => panel.close(), surface = panel, visible = () => true) {
  let start;
  function outside(e) {
    const b = panel.getBoundingClientRect();
    return e.clientX < b.left || e.clientX >= b.right || e.clientY < b.top || e.clientY >= b.bottom;
  }
  surface.addEventListener('pointerdown', e => {
    start = undefined;
    if (visible() && e.button === 0 && e.isPrimary && outside(e)) {
      start = {id:e.pointerId, x:e.clientX, y:e.clientY, released:false};
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);
  surface.addEventListener('pointerup', e => {
    if (!start || start.id !== e.pointerId) return;
    start.released = outside(e) && Math.hypot(e.clientX-start.x,e.clientY-start.y)<10;
    e.stopPropagation();
  }, true);
  function reset(){ start = undefined; }
  surface.addEventListener('pointercancel',reset,true);
  surface.addEventListener('close',reset);
  surface.addEventListener('click', e => {
    const press = start;
    reset();
    if (!press || !e.detail) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (press.released && visible()) back();
  },true);
}
// An outside press parks unfinished edits in this tab only. Explicit cancel/save still discard.
function pendingFields(dialog, getKey, afterRestore = () => {}) {
  const drafts = new Map();
  const fields = () => Array.from(dialog.querySelectorAll('input:not([type=file]):not([type=password]),select,textarea'));
  onPaperEdge(dialog, () => {
    const all = fields();
    if (all.length) drafts.set(getKey(), {
      values: all.map(e=>[e.value,e.checked,e.selectionStart,e.selectionEnd,e.scrollTop]),
      active: all.indexOf(document.activeElement), top: dialog.scrollTop
    });
    dialog.close();
  });
  return () => {
    const k = getKey(), draft = drafts.get(k);
    if (!draft) return;
    drafts.delete(k);
    const all = fields();
    all.forEach((e,i)=>{
      const saved=draft.values[i];
      if (!saved) return;
      const [value,checked,start,end,top]=saved;
      if (e.type==='radio'||e.type==='checkbox') e.checked=checked;
      else e.value=value;
      if (start!=null) e.setSelectionRange(start,end);
      e.scrollTop=top;
    });
    afterRestore();
    all[draft.active]?.focus({preventScroll:true});
    dialog.scrollTop=draft.top;
  };
}
const resumeEdit=pendingFields(elements.editDialog,()=>[state.editing.date,state.editing.task.id].join('/'));
elements.editCancel.addEventListener("click", () => elements.editDialog.close());
elements.editDialog.addEventListener("close", () => {
  state.editing = null;
  if (state.refreshRequested && !state.isSaving) loadApp({ background: true });
});
elements.editForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const editing = state.editing;
  if (!editing) return;
  const name = elements.editInput.value.trim();
  if (!name || name.length > 120) {
    elements.editError.textContent = "名前は1〜120文字でかいてね";
    return;
  }
  if (name === editing.task.name) {
    elements.editDialog.close();
    return;
  }
  const descriptor = makeDayDescriptor({
    key: editing.key,
    date: editing.date,
    mutate: (day) => renameTask(day, editing.task.id, name),
    message: `名前を変更: ${name}`,
  });
  // Finish the edit against the day where it began, then perform a queued rollover.
  state.editing = null;
  runDescriptor(descriptor);
  elements.editDialog.close();
});

function requestRefresh() {
  if (document.visibilityState === "hidden") return;
  loadApp({ background: Boolean(state.records.today) });
}
elements.refreshDay.addEventListener("click", requestRefresh);
document.addEventListener("visibilitychange", requestRefresh);
window.addEventListener("focus", requestRefresh);
window.addEventListener("online", requestRefresh);
window.addEventListener("beforeunload", (event) => {
  if (state.isSaving || state.pendingRetry) {
    event.preventDefault();
    event.returnValue = "";
  }
});

function scheduleMidnight() {
  const now = new Date();
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  window.setTimeout(() => {
    requestRefresh();
    scheduleMidnight();
  }, midnight.getTime() - now.getTime() + 50);
}
scheduleMidnight();

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  });
}

loadApp();
