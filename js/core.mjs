export const DAY_FILE_VERSION = 1;

const WEEKDAYS = [
  "にちようび",
  "げつようび",
  "かようび",
  "すいようび",
  "もくようび",
  "きんようび",
  "どようび",
];

export function toLocalDateString(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function getTomorrowDateString(date = new Date()) {
  const tomorrow = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
  return toLocalDateString(tomorrow);
}

export function formatJapaneseDate(dateString) {
  const [year, month, day] = dateString.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  return `${month}/${day} ${WEEKDAYS[date.getDay()]}`;
}

export function createEmptyDay(date, generated = false) {
  return {
    version: DAY_FILE_VERSION,
    date,
    generated,
    tasks: [],
  };
}

export function normalizeDay(data, date, generatedWhenMissing = false) {
  if (!data || typeof data !== "object") {
    return createEmptyDay(date, generatedWhenMissing);
  }

  return {
    ...data,
    version: DAY_FILE_VERSION,
    date,
    generated: Boolean(data.generated),
    tasks: Array.isArray(data.tasks)
      ? data.tasks.filter((task) => task && typeof task === "object")
      : [],
  };
}

export function createTaskId(randomSource = globalThis.crypto) {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  let suffix = "";

  if (randomSource?.getRandomValues) {
    const values = new Uint8Array(6);
    randomSource.getRandomValues(values);
    suffix = [...values].map((value) => alphabet[value % alphabet.length]).join("");
  } else {
    for (let index = 0; index < 6; index += 1) {
      suffix += alphabet[Math.floor(Math.random() * alphabet.length)];
    }
  }

  return `t-${suffix}`;
}

export function createSingleTask(name, id = createTaskId()) {
  return {
    id,
    name,
    type: "single",
    done: false,
  };
}

function routineToTask(routine, idFactory) {
  const task = {
    id: idFactory(),
    name: routine.name,
    type: "routine",
    routineId: routine.id,
    done: false,
  };

  if (typeof routine.category === "string") {
    task.category = routine.category;
  }

  return task;
}

export function generateTodayData({
  existingDay,
  routines,
  previousDay,
  today,
  idFactory = createTaskId,
}) {
  const existing = normalizeDay(existingDay, today, false);
  const existingTasks = existing.tasks;
  const consumedExistingIds = new Set();
  const routineTasks = [];

  for (const routine of Array.isArray(routines) ? routines : []) {
    if (!routine || routine.days !== "daily" || !routine.id || !routine.name) {
      continue;
    }

    const existingRoutine = existingTasks.find(
      (task) => task.routineId === routine.id && !consumedExistingIds.has(task.id),
    );

    if (existingRoutine) {
      routineTasks.push({ ...existingRoutine });
      consumedExistingIds.add(existingRoutine.id);
    } else {
      routineTasks.push(routineToTask(routine, idFactory));
    }
  }

  const untouchedExisting = existingTasks
    .filter((task) => !consumedExistingIds.has(task.id))
    .map((task) => ({ ...task }));
  const knownIds = new Set([...routineTasks, ...untouchedExisting].map((task) => task.id));

  const carriedTasks = normalizeDay(previousDay, previousDay?.date || today, true).tasks
    .filter((task) => task.type === "single" && task.done === false && !knownIds.has(task.id))
    .map((task) => ({
      ...task,
      carriedFrom: task.carriedFrom || previousDay.date,
    }));

  return {
    ...existing,
    version: DAY_FILE_VERSION,
    date: today,
    generated: true,
    tasks: [...routineTasks, ...carriedTasks, ...untouchedExisting],
  };
}

export function setTaskDone(day, taskId, done) {
  return {
    ...day,
    tasks: day.tasks.map((task) =>
      task.id === taskId ? { ...task, done: Boolean(done) } : { ...task },
    ),
  };
}

export function ensureTaskAtEnd(day, task) {
  if (day.tasks.some((current) => current.id === task.id)) {
    return {
      ...day,
      tasks: day.tasks.map((current) =>
        current.id === task.id ? { ...current, ...task } : { ...current },
      ),
    };
  }

  return {
    ...day,
    tasks: [...day.tasks.map((current) => ({ ...current })), { ...task }],
  };
}

export function removeTask(day, taskId) {
  return {
    ...day,
    tasks: day.tasks.filter((task) => task.id !== taskId).map((task) => ({ ...task })),
  };
}

export function prepareTaskForTomorrow(task, today) {
  return {
    ...task,
    carriedFrom: task.carriedFrom || today,
  };
}

export function isSameDayData(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}
