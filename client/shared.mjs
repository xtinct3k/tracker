export const types = [
  "Dribble",
  "Pass",
  "Tackle",
  "Interception",
  "Goal",
  "Assist",
];
export function videoId(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^(www\.|m\.|music\.)/, "");
    const id =
      host === "youtu.be"
        ? u.pathname.slice(1)
        : host === "youtube.com"
          ? u.pathname === "/watch"
            ? u.searchParams.get("v")
            : u.pathname.match(/^\/(?:live|shorts|embed)\/([^/]+)/)?.[1]
          : null;
    if (/^https?:$/.test(u.protocol) && /^[a-zA-Z0-9_-]{11}$/.test(id))
      return id;
  } catch {}
  throw new Error("Enter a YouTube video link.");
}
export function format(s) {
  const n = Math.floor(Math.max(0, s));
  return [Math.floor(n / 3600) || null, Math.floor(n / 60) % 60, n % 60]
    .filter((x) => x !== null)
    .map((x) => String(x).padStart(2, "0"))
    .join(":");
}
export function parseTime(str) {
  if (!/^(?:\d+:[0-5]\d|\d{1,3}):[0-5]\d(?:\.\d+)?$/.test(str)) return NaN;
  return str.split(":").reduce((n, s) => n * 60 + Number(s), 0);
}
export function validateEvents(events, duration) {
  if (
    !Array.isArray(events) ||
    events.some(
      (e) =>
        !types.includes(e.type) ||
        !Number.isFinite(e.time) ||
        e.time < 0 ||
        e.time >= duration ||
        typeof e.player !== "string" ||
        typeof e.note !== "string",
    )
  )
    throw new Error("Check event details and timestamps.");
  return events
    .map(({ time, type, player, note }) => ({
      time,
      type,
      player: player.slice(0, 70),
      note: note.slice(0, 300),
    }))
    .sort((a, b) => a.time - b.time);
}
