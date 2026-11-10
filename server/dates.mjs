export function nowStamp() {
  return new Date().toISOString().slice(0, 19).replace("T", " ");
}

// Shared UTC date helpers: dates are plain YYYY-MM-DD strings so plain
// lexicographic comparison is also chronological comparison.
export function utcToday() {
  return new Date().toISOString().slice(0, 10);
}

export function addDays(date, n) {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + n);
  return day.toISOString().slice(0, 10);
}

// Calendar week is Monday-Sunday. getUTCDay is 0 for Sunday, so shift it to
// a Monday-based offset before stepping back to the week's first day.
export function startOfWeek(date) {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
}

export function lastDayOfMonth(month) {
  const year = Number(month.slice(0, 4));
  const monthNumber = Number(month.slice(5, 7));
  return new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10);
}

export function datesBetween(start, end) {
  const dates = [];
  for (let day = start; day <= end; day = addDays(day, 1)) {
    dates.push(day);
  }
  return dates;
}

// Month is 1-based and overflow rolls into following years (13 -> Jan next
// year). The day clamps to that month's last day (Jan 31 -> Feb 28/29).
export function clampedDate(year, month, day) {
  const index = month - 1;
  const y = year + Math.floor(index / 12);
  const m = ((index % 12) + 12) % 12;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(day, last))).toISOString().slice(0, 10);
}

// This month's clamped due day when it is on/after `from`, else next month's.
export function nextDateForDay(dueDay, from = utcToday()) {
  const year = Number(from.slice(0, 4));
  const month = Number(from.slice(5, 7));
  const thisMonth = clampedDate(year, month, dueDay);
  return thisMonth >= from ? thisMonth : clampedDate(year, month + 1, dueDay);
}

export function addFrequency(date, frequency) {
  if (frequency === "weekly") return addDays(date, 7);
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  return clampedDate(year, month + 1, day);
}

export function isValidDateString(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const day = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === value;
}
