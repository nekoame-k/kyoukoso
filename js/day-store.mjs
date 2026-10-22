import {
  createEmptyDay, normalizeDay, generateTodayData, isSameDayData,
  ensureTaskAtEnd, removeTask, taskRevision,
} from "./core.mjs";
import { GithubApiError, isConflictError } from "./github-api.mjs";

export async function fetchDay(api, date) {
  const file = await api.getJsonFile(`days/${date}.json`);
  return file
    ? { exists: true, sha: file.sha, data: normalizeDay(file.data, date) }
    : { exists: false, sha: null, data: createEmptyDay(date) };
}

export async function mutateDay(api, date, mutate, message) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const base = await fetchDay(api, date);
    const data = normalizeDay(mutate(base.data), date);
    if (base.exists && isSameDayData(base.data, data)) return base;
    try {
      const saved = await api.putJsonFile(`days/${date}.json`, data, { sha: base.sha, message });
      return { exists: true, sha: saved.sha, data };
    } catch (error) {
      if (!isConflictError(error) || attempt === 1) throw error;
    }
  }
}

export async function loadCarryHistory(api, today) {
  const entries = await api.listDirectory("days");
  const dates = [...new Set(entries
    .filter((entry) => entry?.type === "file" && /^\d{4}-\d{2}-\d{2}\.json$/.test(entry.name))
    .map((entry) => entry.name.slice(0, 10)).filter((date) => date !== today))];
  const history = [];
  // Future reservations must be considered, but must never become today's tasks.
  for (const date of dates.filter((date) => date > today).sort()) {
    history.push((await fetchDay(api, date)).data);
  }
  // First use reconciles legacy history. Later days stop at the latest complete
  // v2 snapshot, so opening the app does not grow slower with its entire history.
  for (const date of dates.filter((date) => date < today).sort().reverse()) {
    const day = (await fetchDay(api, date)).data;
    history.push(day);
    if (day.generated && day.carryVersion === 2) break;
  }
  return history;
}

export async function ensureTodayGenerated(api, today, record) {
  if (record.data.generated) return record;
  const [routinesFile, historyDays] = await Promise.all([
    api.getJsonFile("routines.json"), loadCarryHistory(api, today),
  ]);
  if (!Array.isArray(routinesFile?.data?.routines)) {
    throw new GithubApiError("routines.json is missing or invalid");
  }
  return mutateDay(api, today, (day) => day.generated ? day : generateTodayData({
    existingDay: day, routines: routinesFile.data.routines, historyDays, today,
  }), `今日をつくる: ${today}`);
}

export async function moveTask(api, { from, to, taskId }) {
  const message = `${from < to ? "あしたへ" : "きょうへ戻す"}: ${taskId}`;
  const source = await fetchDay(api, from);
  const task = source.data.tasks.find((item) => item.id === taskId);
  const destination = await mutateDay(api, to, (day) => {
    const alreadyMoved = day.tasks.find((item) => item.id === taskId);
    // Keep edits/completion made at the destination after a partial save.
    if (alreadyMoved && (!task || taskRevision(alreadyMoved) > taskRevision(task))) return day;
    if (!task) {
      if (alreadyMoved) return day;
      throw new Error("この用事は別の端末で移動したみたい。画面を開き直してね");
    }
    return ensureTaskAtEnd(day, {
      ...task,
      carriedFrom: task.carriedFrom || from,
      revision: Math.max(taskRevision(task), taskRevision(alreadyMoved)) + 1,
    });
  }, message);
  const savedTask = destination.data.tasks.find((item) => item.id === taskId);
  const afterSource = await mutateDay(api, from, (day) => {
    const current = day.tasks.find((item) => item.id === taskId);
    if (current && taskRevision(current) >= taskRevision(savedTask)) {
      throw new Error("別の端末で用事が変わったよ。もういちど保存してね");
    }
    return removeTask(day, taskId);
  }, message);
  return { source: afterSource, destination };
}
