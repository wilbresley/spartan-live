function two(value) {
  return String(value).padStart(2, "0");
}

function localDayKey(date) {
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

export function chatDayKey(createdAt) {
  const date = new Date(Number(createdAt));
  if (!Number.isFinite(date.getTime())) return "";
  return localDayKey(date);
}

export function formatMessageTime(createdAt, now = Date.now()) {
  const date = new Date(Number(createdAt));
  if (!Number.isFinite(date.getTime())) return "";
  const today = new Date(Number(now));
  const clock = `${two(date.getHours())}:${two(date.getMinutes())}`;
  if (localDayKey(date) === localDayKey(today)) return clock;
  return `${two(date.getDate())}/${two(date.getMonth() + 1)}/${date.getFullYear()} - ${clock}`;
}
