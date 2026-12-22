import { format } from "./shared.mjs";
// Group samples by the observed overhead triangle, scoped to a shirt colour.
// A track number alone is local to one minute, and can switch at a crossing.
export const swatches = {
  yellow: "#f8eb29",
  orange: "#ffa921",
  pink: "#ff5280",
  purple: "#c066f6",
  blue: "#91ccff",
  indigo: "#7586cf",
  green: "#45f579",
  aqua: "#6be5ca",
  silver: "#bdc5c1",
  olive: "#abaf41",
  cyan: "#30d7f6",
  violet: "#b676ff",
};

function winner(votes, min) {
  const sorted = [...votes].sort((a, b) => b[1] - a[1]);
  if (sorted[0]?.[1] >= min && sorted[0][1] >= 2 * (sorted[1]?.[1] || 0))
    return sorted[0];
}
function vote(votes, key) {
  if (key) votes.set(key, (votes.get(key) || 0) + 1);
}
export function windowPlayers(data, keeperTeams = {}) {
  if (!data?.frames) return [];
  const { frames, start, fps } = data,
    tracks = new Map(),
    hud = new Map(),
    badges = new Map();
  frames.forEach((f, i) => {
    vote(hud, f.hud);
    for (const p of f.people) {
      if (!tracks.has(p.id)) tracks.set(p.id, []);
      tracks
        .get(p.id)
        .push({ i, p, mark: p.kit === "gk" ? p.keeper : p.marker });
    }
  });
  // White opponent arrows can briefly overlap coloured teammate arrows.
  // Ignore sparse colour reads for a kit that generally has no markers.
  for (const kit of ["light", "dark"]) {
    const sameKit = [...tracks.values()]
      .filter((t) => t[0].p.kit === kit)
      .flat();
    if (sameKit.filter((t) => t.mark).length < 0.12 * sameKit.length)
      for (const item of sameKit) item.mark = undefined;
  }
  const selected = frames.map(() => new Map());
  for (const track of tracks.values()) {
    const seen = new Map();
    for (const { mark } of track) vote(seen, mark);
    const marked = [...seen.values()].some((n) => n >= 3);
    for (let j = 0; j < track.length; j++) {
      const { i, p, mark } = track[j];
      if (!p.xy || !frames[i].H) continue;
      // Reject midfield kit misclassifications from the keeper colour groups.
      if (p.kit === "gk" && p.xy[0] > 25 && p.xy[0] < 80) continue;
      const votes = new Map();
      for (
        let k = Math.max(0, j - fps);
        k <= Math.min(track.length - 1, j + fps);
        k++
      ) {
        if (Math.abs(track[k].i - i) <= fps) vote(votes, track[k].mark);
      }
      const match = winner(votes, 3);
      if (marked && !match) continue;
      const marker = match?.[0];
      const key = p.kit + "-" + (marker || start + "-" + p.id);
      const rank = (match?.[1] || 0) + (marker === mark ? 4 : 0) + p.score;
      // One player can contribute at most one location per sample.
      if ((selected[i].get(key)?.rank ?? -1) >= rank) continue;
      selected[i].set(key, {
        rank,
        marker,
        p,
        confirmed: marker && marker === mark,
      });
    }
  }
  const rows = new Map();
  selected.forEach((group, i) => {
    for (const [key, { p, marker, confirmed }] of group) {
      const team = p.kit === "gk" ? keeperTeams[marker] || "gk" : p.kit;
      const time = start + i / fps;
      if (!rows.has(key))
        rows.set(key, {
          key,
          team,
          marker,
          keeper: p.kit === "gk",
          points: [],
          time,
          id: p.id,
          seconds: 0,
        });
      const row = rows.get(key);
      row.points.push(p.xy);
      row.seconds += 1 / fps;
      if (confirmed && p.badge) vote(badges, key);
      if (confirmed && p.tag) {
        // Prefer the middle of a nameplate's lifetime over a fading first frame.
        row.tags ??= [];
        row.tags.push({ src: p.tag, time, id: p.id });
      }
    }
  });
  const local = winner(badges, 3)?.[0],
    name = winner(hud, 2)?.[0];
  const players = [];
  for (const row of rows.values()) {
    if (row.key === local && name) row.hud = name;
    if (row.tags?.length >= 2) {
      const tag = row.tags[Math.floor(row.tags.length / 2)];
      row.tag = tag.src;
      row.time = tag.time;
      row.id = tag.id;
    }
    delete row.tags;
    // A colour already requires three observations. A close crossing can
    // leave only two unambiguous locations on each side of the change.
    if (row.points.length >= Math.min(row.marker ? 2 : 3, frames.length))
      players.push(row);
  }
  return players;
}
export function combineWindows(windows) {
  const players = new Map();
  for (const rows of windows)
    for (const r of rows) {
      const old = players.get(r.key);
      if (!old) players.set(r.key, { ...r, points: r.points.slice() });
      else {
        old.points.push(...r.points);
        old.seconds += r.seconds;
        if (!old.tag && r.tag)
          Object.assign(old, { tag: r.tag, time: r.time, id: r.id });
        if (old.hud == null) old.hud = r.hud;
        else if (r.hud && old.hud !== r.hud) old.hud = false;
      }
    }
  return [...players.values()];
}

// Accumulate a 2.5 m Gaussian kernel in field space. No line segments or
// estimated positions are inserted while the player is off camera.
export const width = 315,
  height = 204;
export function density(points) {
  const grid = new Float32Array(width * height);
  let peak = 0;
  const kernel = Array.from({ length: 24 }, (_, i) =>
    Math.exp((-i * i) / (2 * 7.5 ** 2)),
  );
  for (const [x, y] of points) {
    const a = Math.round((x * (width - 1)) / 105),
      b = Math.round((y * (height - 1)) / 68);
    for (let j = Math.max(0, b - 23); j <= Math.min(height - 1, b + 23); j++) {
      for (let i = Math.max(0, a - 23); i <= Math.min(width - 1, a + 23); i++) {
        const value = (grid[j * width + i] +=
          kernel[Math.abs(i - a)] * kernel[Math.abs(j - b)]);
        peak = Math.max(peak, value);
      }
    }
  }
  return grid.map((v) => (peak ? Math.sqrt(v / peak) : 0));
}
const ramp = [
  [20, 92, 240, 0],
  [35, 147, 250, 179],
  [24, 225, 211, 210],
  [103, 236, 91, 227],
  [255, 231, 52, 242],
  [255, 130, 34, 250],
  [250, 49, 44, 255],
];
export function drawPitch(canvas, points, lines) {
  const ctx = canvas.getContext("2d");
  const layer = document.createElement("canvas");
  layer.width = width;
  layer.height = height;
  const painter = layer.getContext("2d"),
    image = painter.createImageData(width, height);
  density(points).forEach((d, i) => {
    const t = d * (ramp.length - 1),
      j = Math.min(Math.floor(t), ramp.length - 2);
    for (let k = 0; k < 4; k++)
      image.data[i * 4 + k] =
        ramp[j][k] + (ramp[j + 1][k] - ramp[j][k]) * (t - j);
  });
  painter.putImageData(image, 0, 0);
  ctx.setTransform(8, 0, 0, 8, 24, 24);
  ctx.fillStyle = "#153d33";
  ctx.fillRect(-3, -3, 111, 74);
  ctx.fillStyle = "#19473a";
  for (let i = 0; i < 12; i += 2) ctx.fillRect((105 * i) / 12, 0, 105 / 12, 68);
  ctx.drawImage(layer, 0, 0, 105, 68);
  ctx.lineWidth = 0.32;
  ctx.strokeStyle = "#ddf9e3ad";
  ctx.beginPath();
  for (const line of lines) {
    line.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  }
  ctx.stroke();
  ctx.fillStyle = "#e1fbea";
  for (const x of [11, 52.5, 94]) {
    ctx.beginPath();
    ctx.arc(x, 34, 0.43, 0, Math.PI * 2);
    ctx.fill();
  }
}

export function playerLabel(row, m) {
  const { marker, key } = row;
  const label = marker
    ? marker[0].toUpperCase() +
      marker.slice(1) +
      (row.keeper ? " keeper" : " marker")
    : "Track " +
      row.id +
      " · " +
      format(m.start + Math.floor(row.time / 60) * 60);
  const saved = m.playerNames?.[key];
  return { label, saved, name: saved || row.hud || label };
}

export function teamSheet(players, lines, m, team, range) {
  const canvas = document.createElement("canvas");
  canvas.width = 2136;
  canvas.height = 230 + Math.ceil(players.length / 3) * 554;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#0c0e11";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#b9f654";
  ctx.font = "bold 27px sans-serif";
  ctx.fillText(
    "PITCHIQ   /   " + team.toUpperCase() + "   /   PLAYER HEATMAPS",
    48,
    66,
  );
  ctx.fillStyle = "white";
  ctx.font = "bold 45px sans-serif";
  ctx.fillText(m.name || m.title, 48, 134, 1450);
  ctx.textAlign = "right";
  ctx.fillText(range, 2088, 134);
  ctx.textAlign = "left";
  ctx.fillStyle = "#bbc4d3";
  ctx.font = "26px sans-serif";
  ctx.fillText(
    "Estimated positions while visible   ·   Blue to red shows increasing time spent, scaled per player",
    48,
    184,
  );
  const pitch = document.createElement("canvas");
  pitch.width = 888;
  pitch.height = 592;
  players.forEach((r, i) => {
    const x = 48 + (i % 3) * 688,
      y = 226 + Math.floor(i / 3) * 554;
    ctx.fillStyle = "#191d22";
    ctx.fillRect(x, y, 664, 530);
    ctx.fillStyle = swatches[r.marker] || "#bdc5c1";
    ctx.beginPath();
    ctx.moveTo(x + 20, y + 27);
    ctx.lineTo(x + 44, y + 27);
    ctx.lineTo(x + 32, y + 49);
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.font = "bold 30px sans-serif";
    ctx.fillText(playerLabel(r, m).name, x + 62, y + 50, 422);
    ctx.font = "22px sans-serif";
    ctx.fillStyle = "#bdc5d1";
    ctx.textAlign = "right";
    ctx.fillText(r.seconds.toFixed(1) + " s mapped", x + 644, y + 49);
    ctx.textAlign = "left";
    drawPitch(pitch, r.points, lines);
    ctx.drawImage(pitch, x + 14, y + 87, 636, 424);
  });
  return canvas;
}
