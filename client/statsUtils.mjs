import { format } from "./shared.mjs";

export function ratingTier(rating) {
  if (rating >= 8.5) return { cls: "elite", label: "Match winner" };
  if (rating >= 7.5) return { cls: "great", label: "Standout" };
  if (rating >= 6.5) return { cls: "good", label: "Solid" };
  if (rating >= 5.5) return { cls: "average", label: "Average" };
  return { cls: "low", label: "Tough shift" };
}

export function teamLabel(team, stats) {
  if (stats?.teams?.[team]?.label) return stats.teams[team].label;
  if (team === "dark") return "Black team";
  if (team === "light") return "White team";
  return "Keepers";
}

export function teamHex(team, stats) {
  if (stats?.teams?.[team]?.hex) return stats.teams[team].hex;
  if (team === "dark") return "#65beff";
  if (team === "light") return "#f4f6f9";
  return "#ffab52";
}

export function playerName(p, m) {
  const label = p.marker
    ? p.marker[0].toUpperCase() +
      p.marker.slice(1) +
      (p.keeper ? " keeper" : " marker")
    : p.hud
      ? "HUD ball-carrier"
      : "Track " +
        p.sampleId +
        " · " +
        format((m.start || 0) + Math.floor((p.sampleTime || 0) / 60) * 60);
  const saved = m.playerNames?.[p.key];
  return {
    label,
    saved,
    name: saved || p.hud || label,
  };
}

export function filterPlayers(stats, scope, showUnconfirmed) {
  const players = stats?.players || [];
  const markedTeams = new Set(stats?.markedTeams || []);
  return players.filter((p) => {
    if (scope !== "all" && p.team !== scope) return false;
    if (p.marker || p.hud) return true;
    if (showUnconfirmed) return true;
    // For teams with confirmed markers or HUD-named players, hide unnamed fragment tracks by default.
    if (markedTeams.has(p.team)) return false;
    return true;
  });
}

export function sortPlayers(rows, key, dir, m) {
  const mult = dir === "asc" ? 1 : -1;
  return rows.slice().sort((a, b) => {
    if (key === "name") {
      return (
        mult * playerName(a, m).name.localeCompare(playerName(b, m).name)
      );
    }
    if (key === "position") {
      return mult * (a.position || "").localeCompare(b.position || "");
    }
    const av = a[key] ?? -1;
    const bv = b[key] ?? -1;
    if (av !== bv) return mult * (av - bv);
    return b.rating - a.rating || b.seconds - a.seconds;
  });
}

export function formatMomentNote(moment, byKey, m) {
  if (moment.type === "Pass" && moment.toKey && byKey.has(moment.toKey)) {
    const to = playerName(byKey.get(moment.toKey), m).name;
    const prefix =
      moment.style === "lob"
        ? "Lob pass"
        : moment.style === "ground"
          ? "Ground pass"
          : "Completed pass";
    return `${prefix} to ${to}${moment.distance ? ` (${moment.distance} m)` : ""}`;
  }
  return moment.note || moment.type;
}

export function exportPerformanceData(m, rows, scope, kind) {
  const csv = kind === "csv";
  const escape = (v) =>
    '"' +
    String(v ?? "")
      .replace(/^[=+@\-\t\r]/, "'$&")
      .replaceAll('"', '""') +
    '"';
  const records = rows.map((p) => ({
    player: playerName(p, m).name,
    team: teamLabel(p.team, m.playerStats),
    position: p.position,
    rating: p.rating.toFixed(1),
    goals: p.goals,
    assists: p.assists,
    shots: p.shots,
    shotsOnTarget: p.shotsOnTarget,
    passesCompleted: p.passesCompleted,
    passesAttempted: p.passesAttempted,
    groundPasses: p.groundPasses ?? 0,
    groundPassesAttempted: p.groundPassesAttempted ?? 0,
    lobPasses: p.lobPasses ?? 0,
    lobPassesAttempted: p.lobPassesAttempted ?? 0,
    passAccuracy: p.passAccuracy === null ? "" : p.passAccuracy + "%",
    passesReceived: p.passesReceived,
    progressivePasses: p.progressivePasses,
    keyPasses: p.keyPasses,
    longPasses: p.longPasses,
    avgPassLengthM: p.avgPassLength,
    passDistanceM: p.passDistance,
    dribbles: p.dribbles,
    dribblesUnderPressure: p.dribblesUnderPressure,
    carryDistanceM: p.carryDistance,
    progressiveCarries: p.progressiveCarries,
    tackles: p.tackles,
    interceptions: p.interceptions,
    possessionsWon: p.possessionsWon,
    touches: p.touches,
    possessionSeconds: p.possessionSeconds,
    turnovers: p.turnovers,
    distanceM: p.distance,
    topSpeedKmh: p.topSpeed,
    sprints: p.sprints,
    activeSeconds: p.seconds,
  }));
  const content = csv
    ? [
        [
          "Player",
          "Team",
          "Position",
          "Rating",
          "Goals",
          "Assists",
          "Shots",
          "Shots On Target",
          "Passes Completed",
          "Passes Attempted",
          "Ground Passes",
          "Ground Attempted",
          "Lob Passes",
          "Lob Attempted",
          "Pass Accuracy",
          "Passes Received",
          "Progressive Passes",
          "Key Passes",
          "Long Passes",
          "Avg Pass (m)",
          "Pass Distance (m)",
          "Dribbles",
          "Under Pressure",
          "Carry Distance (m)",
          "Progressive Carries",
          "Tackles",
          "Interceptions",
          "Possessions Won",
          "Touches",
          "Possession (s)",
          "Turnovers",
          "Distance (m)",
          "Top Speed (km/h)",
          "Sprints",
          "Active (s)",
        ].join(","),
        ...records.map((r) => Object.values(r).map(escape).join(",")),
      ].join("\r\n")
    : JSON.stringify(
        {
          match: m.name || m.title,
          scope,
          start: m.start,
          duration: m.duration,
          teams: m.playerStats?.teams,
          players: records,
        },
        null,
        2,
      );
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([content], { type: csv ? "text/csv" : "application/json" }),
  );
  a.download = (m.source || m.id) + "-" + scope + "-performance." + kind;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
