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
  historyDays = previousDay ? [previousDay] : [],
  today,
  idFactory = createTaskId,
}) {
  const existing = normalizeDay(existingDay, today, false);
  const latest = latestTaskOccurrences([...historyDays, existing]);
  const existingTasks = [...new Map(existing.tasks
    .filter((task) => latest.get(task.id)?.date <= today)
    .map((task) => [task.id, { ...latest.get(task.id).task }])).values()];
  const consumedExistingIds = new Set();
  const routineTasks = [];

  for (const routine of !existing.generated && Array.isArray(routines) ? routines : []) {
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

  const carriedTasks = [...latest.values()]
    .filter(({ task, date }) => date < today && task.type === "single" && task.done === false && !knownIds.has(task.id))
    .sort((left, right) => left.date.localeCompare(right.date))
    .map(({ task, date }) => ({
      ...task,
      carriedFrom: task.carriedFrom || date,
    }));

  return {
    ...existing,
    version: DAY_FILE_VERSION,
    date: today,
    generated: true,
    carryVersion: 2,
    tasks: [...routineTasks, ...carriedTasks, ...untouchedExisting],
  };
}

export function setTaskDone(day, taskId, done) {
  return updateTask(day, taskId, { done: Boolean(done) });
}

export function taskRevision(task) {
  return Number.isSafeInteger(task?.revision) && task.revision >= 0 ? task.revision : 0;
}

// The revision also identifies the destination of an interrupted two-file move.
// Legacy tasks have revision 0; their most recent dated occurrence wins.
export function latestTaskOccurrences(days) {
  const latest = new Map();
  for (const day of days) {
    if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day.date)) continue;
    for (const task of day.tasks || []) {
      if (!task?.id) continue;
      const previous = latest.get(task.id);
      if (!previous || taskRevision(task) > taskRevision(previous.task) ||
          (taskRevision(task) === taskRevision(previous.task) && day.date >= previous.date)) {
        latest.set(task.id, { task, date: day.date });
      }
    }
  }
  return latest;
}

export function visibleDays(days) {
  const latest = latestTaskOccurrences(days);
  return days.map((day) => ({
    ...day,
    tasks: [...new Map(day.tasks.filter((task) => latest.get(task.id)?.date === day.date)
      .map((task) => [task.id, { ...latest.get(task.id).task }])).values()],
  }));
}

function updateTask(day, taskId, changes) {
  const task = day.tasks.find((item) => item.id === taskId);
  if (!task) throw new Error("この用事は別の端末で移動したみたい。画面を開き直してね");
  if (Object.entries(changes).every(([key, value]) => task[key] === value)) return day;
  return {
    ...day,
    tasks: day.tasks.map((task) =>
      task.id === taskId ? { ...task, ...changes, revision: taskRevision(task) + 1 } : { ...task },
    ),
  };
}

export function renameTask(day, taskId, name) {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 120) throw new Error("名前は1〜120文字でかいてね");
  return updateTask(day, taskId, { name: trimmed });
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
