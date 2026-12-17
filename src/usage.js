// Token usage summary for the dashboard, from the task archive's per-model counts.
const DAY = 24 * 60 * 60 * 1000;
export const DAYS = 14;
const dayKey = (time) => { const date = new Date(time); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`; };
export const compact = (value) => (value >= 1e6 ? `${(value / 1e6).toFixed(1)}M` : value >= 1e3 ? `${Math.round(value / 1e3)}k` : String(value));

// Sums the per-model token counts of the task archive (provider-reported usage only).
export function summarizeUsage(tasks, now = Date.now()) {
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const days = Array.from({ length: DAYS }, (_, index) => {
    const time = start.getTime() - (DAYS - 1 - index) * DAY;
    return { key: dayKey(time), label: new Date(time).toLocaleDateString([], { weekday: 'short', day: 'numeric' }), input: 0, output: 0, tasks: 0 };
  });
  const byDay = new Map(days.map((day) => [day.key, day]));
  const cabins = new Map();
  const models = new Map();
  const totals = { today: 0, week: 0, month: 0, tasks: 0 };
  for (const task of tasks) {
    const created = Date.parse(task.createdAt);
    if (!Number.isFinite(created) || !task.usage) continue;
    let input = 0; let output = 0;
    for (const [model, usage] of Object.entries(task.usage)) {
      const entry = models.get(model) || { model, input: 0, output: 0 };
      entry.input += usage.input || 0; entry.output += usage.output || 0;
      models.set(model, entry);
      input += usage.input || 0; output += usage.output || 0;
    }
    const total = input + output;
    if (!total) continue;
    totals.tasks += 1;
    const age = now - created;
    if (created >= start.getTime()) totals.today += total;
    if (age < 7 * DAY) totals.week += total;
    if (age < 30 * DAY) totals.month += total;
    const day = byDay.get(dayKey(created));
    if (day) { day.input += input; day.output += output; day.tasks += 1; }
    const name = task.cabinName || task.cabinId;
    const cabin = cabins.get(name) || { name, total: 0, tasks: 0 };
    cabin.total += total; cabin.tasks += 1;
    cabins.set(name, cabin);
  }
  return {
    totals, days,
    cabins: [...cabins.values()].sort((a, b) => b.total - a.total),
    models: [...models.values()].map((entry) => ({ ...entry, total: entry.input + entry.output })).filter((entry) => entry.total).sort((a, b) => b.total - a.total),
  };
}

