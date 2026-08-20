import {
  createEmptyDay,
  createSingleTask,
  ensureTaskAtEnd,
  formatJapaneseDate,
  generateTodayData,
  getTomorrowDateString,
  isSameDayData,
  normalizeDay,
  prepareTaskForTomorrow,
  removeTask,
  setTaskDone,
  toLocalDateString,
} from "./core.mjs";
import {
  GithubApi,
  GithubApiError,
  GithubAuthError,
  isConflictError,
} from "./github-api.mjs";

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

async function fetchDay(date) {
  const file = await state.api.getJsonFile(`days/${date}.json`);
  return file
    ? { exists: true, sha: file.sha, data: normalizeDay(file.data, date, false) }
    : { exists: false, sha: null, data: createEmptyDay(date, false) };
}

async function fetchPreviousDay(today) {
  const entries = await state.api.listDirectory("days");
  const latestName = entries
    .filter((entry) => entry?.type === "file" && /^\d{4}-\d{2}-\d{2}\.json$/.test(entry.name))
    .map((entry) => entry.name.slice(0, 10))
    .filter((date) => date < today)
    .sort()
    .at(-1);

  if (!latestName) {
    return createEmptyDay(today, true);
  }

  const previous = await state.api.getJsonFile(`days/${latestName}.json`);
  return previous
    ? normalizeDay(previous.data, latestName, true)
    : createEmptyDay(latestName, true);
}

async function ensureTodayGenerated(record) {
  if (record.data.generated) {
    return record;
  }

  const routinesFile = await state.api.getJsonFile("routines.json");
  if (!routinesFile || !Array.isArray(routinesFile.data?.routines)) {
    throw new GithubApiError("routines.json is missing or invalid");
  }

  const previousDay = await fetchPreviousDay(state.dates.today);
  let current = record;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (current.data.generated) {
      return current;
    }

    const nextData = generateTodayData({
      existingDay: current.data,
      routines: routinesFile.data.routines,
      previousDay,
      today: state.dates.today,
    });

    try {
      const saved = await state.api.putJsonFile(`days/${state.dates.today}.json`, nextData, {
        sha: current.sha,
        message: `今日をつくる: ${state.dates.today}`,
      });
      return { exists: true, sha: saved.sha, data: nextData };
    } catch (error) {
      if (!isConflictError(error) || attempt === 1) {
        throw error;
      }
      current = await fetchDay(state.dates.today);
    }
  }

  return current;
}

async function loadApp() {
  const token = localStorage.getItem(TOKEN_STORAGE_KEY);
  if (!token) {
    showSetup();
    return;
  }

  showLoading();
  state.api = new GithubApi({ owner: OWNER, repo: DATA_REPO, token });
  const now = new Date();
  state.dates.today = toLocalDateString(now);
  state.dates.tomorrow = getTomorrowDateString(now);

  try {
    const todayRecord = await fetchDay(state.dates.today);
    state.records.today = await ensureTodayGenerated(todayRecord);
    state.records.tomorrow = await fetchDay(state.dates.tomorrow);
    state.pendingRetry = null;
    showApp();
  } catch (error) {
    if (error instanceof GithubAuthError) {
      showSetup(AUTH_EXPIRED_MESSAGE);
      return;
    }
    showLoadError();
  }
}

function recordKeyForDate(date) {
  return date === state.dates.today ? "today" : "tomorrow";
}

async function persistDayMutation({ date, mutate, message, refresh = false }) {
  const key = recordKeyForDate(date);
  let base = refresh ? await fetchDay(date) : state.records[key];
  let nextData = normalizeDay(mutate(base.data), date, base.data.generated);

  if (base.exists && isSameDayData(base.data, nextData)) {
    state.records[key] = base;
    return;
  }

  try {
    const saved = await state.api.putJsonFile(`days/${date}.json`, nextData, {
      sha: base.sha,
      message,
    });
    state.records[key] = { exists: true, sha: saved.sha, data: nextData };
  } catch (error) {
    if (!isConflictError(error)) {
      throw error;
    }

    base = await fetchDay(date);
    nextData = normalizeDay(mutate(base.data), date, base.data.generated);
    if (base.exists && isSameDayData(base.data, nextData)) {
      state.records[key] = base;
      return;
    }

    const saved = await state.api.putJsonFile(`days/${date}.json`, nextData, {
      sha: base.sha,
      message,
    });
    state.records[key] = { exists: true, sha: saved.sha, data: nextData };
  }
}

function makeDayDescriptor({ key, mutate, message }) {
  const date = state.dates[key];
  return {
    optimistic() {
      state.records[key] = {
        ...state.records[key],
        data: normalizeDay(mutate(state.records[key].data), date, state.records[key].data.generated),
      };
    },
    async persist(refresh) {
      await persistDayMutation({ date, mutate, message, refresh });
    },
  };
}

function makeMoveDescriptor(task) {
  const movedTask = prepareTaskForTomorrow(task, state.dates.today);
  const message = `あしたへ: ${task.name}`;

  return {
    optimistic() {
      state.records.tomorrow = {
        ...state.records.tomorrow,
        data: ensureTaskAtEnd(state.records.tomorrow.data, movedTask),
      };
      state.records.today = {
        ...state.records.today,
        data: removeTask(state.records.today.data, task.id),
      };
    },
    async persist(refresh) {
      await persistDayMutation({
        date: state.dates.tomorrow,
        mutate: (day) => ensureTaskAtEnd(day, movedTask),
        message,
        refresh,
      });
      await persistDayMutation({
        date: state.dates.today,
        mutate: (day) => removeTask(day, task.id),
        message,
        refresh,
      });
    },
  };
}

async function runDescriptor(descriptor, { optimistic = true } = {}) {
  state.isSaving = true;
  state.pendingRetry = null;
  if (optimistic) {
    descriptor.optimistic();
  }
  render();

  try {
    await descriptor.persist(true);
    state.pendingRetry = null;
  } catch (error) {
    if (error instanceof GithubAuthError) {
      state.isSaving = false;
      showSetup(AUTH_EXPIRED_MESSAGE);
      return;
    }
    state.pendingRetry = descriptor;
  } finally {
    state.isSaving = false;
    if (!elements.appView.hidden) {
      render();
    }
  }
}

function handleToggle(key, task) {
  const targetDone = !task.done;
  const descriptor = makeDayDescriptor({
    key,
    mutate: (day) => setTaskDone(day, task.id, targetDone),
    message: `チェック: ${task.name}`,
  });
  runDescriptor(descriptor);
}

function handleMove(task) {
  runDescriptor(makeMoveDescriptor(task));
}

function handleAdd(key, input, errorElement) {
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
  check.disabled = state.isSaving || Boolean(state.pendingRetry);
  check.addEventListener("click", () => handleToggle(key, task));

  const typeIcon = document.createElement("span");
  typeIcon.className = task.type === "routine" ? "task-type routine-icon" : "task-type single-icon";
  typeIcon.textContent = task.type === "routine" ? "↻" : "★";
  typeIcon.setAttribute("aria-hidden", "true");

  const name = document.createElement("span");
  name.className = "task-name";
  name.textContent = task.name;

  card.append(check, typeIcon, name);

  if (key === "today") {
    const send = document.createElement("button");
    send.type = "button";
    send.className = "send-button";
    send.textContent = "→";
    send.setAttribute("aria-label", "あしたへおくる");
    send.disabled = state.isSaving || Boolean(state.pendingRetry);
    send.addEventListener("click", () => handleMove(task));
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

  const mutationsDisabled = state.isSaving || Boolean(state.pendingRetry);
  for (const control of [
    elements.todayInput,
    elements.tomorrowInput,
    elements.todayForm.querySelector("button"),
    elements.tomorrowForm.querySelector("button"),
  ]) {
    control.disabled = mutationsDisabled;
  }

  elements.saveStatus.textContent = state.isSaving ? "保存中" : "";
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
    await loadApp();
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

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  });
}

loadApp();
