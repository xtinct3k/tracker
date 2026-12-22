import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Award,
  Check,
  ChevronDown,
  ChevronUp,
  Download,
  FileJson,
  FileSpreadsheet,
  LoaderCircle,
  Pencil,
  Play,
  RefreshCw,
  ScanLine,
  Trophy,
  Video,
  X,
} from "lucide-react";
import { format } from "./shared.mjs";
import { drawPitch, swatches } from "./heat.mjs";
import {
  exportPerformanceData,
  filterPlayers,
  formatMomentNote,
  playerName,
  ratingTier,
  sortPlayers,
  teamHex,
  teamLabel,
} from "./statsUtils.mjs";

const categories = {
  summary: {
    label: "Summary",
    cols: [
      { key: "rating", label: "RTG" },
      { key: "goals", label: "G" },
      { key: "assists", label: "A" },
      { key: "passesCompleted", label: "PAS" },
      { key: "passAccuracy", label: "PAS%" },
      { key: "dribbles", label: "DRI" },
      { key: "possessionsWon", label: "DEF" },
      { key: "touches", label: "TCH" },
      { key: "distance", label: "DIST" },
    ],
  },
  passing: {
    label: "Passing",
    cols: [
      { key: "rating", label: "RTG" },
      { key: "passesCompleted", label: "CMP" },
      { key: "passesAttempted", label: "ATT" },
      { key: "passAccuracy", label: "ACC%" },
      { key: "groundPasses", label: "GND" },
      { key: "lobPasses", label: "LOB" },
      { key: "passesReceived", label: "RCV" },
      { key: "progressivePasses", label: "PRG" },
      { key: "keyPasses", label: "KEY" },
    ],
  },
  dribbling: {
    label: "Dribbling",
    cols: [
      { key: "rating", label: "RTG" },
      { key: "dribbles", label: "DRI" },
      { key: "dribblesUnderPressure", label: "PRS" },
      { key: "carryDistance", label: "CAR" },
      { key: "progressiveCarries", label: "PRG" },
      { key: "touches", label: "TCH" },
      { key: "possessionSeconds", label: "POS" },
      { key: "turnovers", label: "LST" },
    ],
  },
  defending: {
    label: "Defending",
    cols: [
      { key: "rating", label: "RTG" },
      { key: "tackles", label: "TKL" },
      { key: "interceptions", label: "INT" },
      { key: "possessionsWon", label: "WON" },
      { key: "distance", label: "DIST" },
      { key: "sprints", label: "SPR" },
      { key: "topSpeed", label: "SPD" },
    ],
  },
  physical: {
    label: "Physical",
    cols: [
      { key: "rating", label: "RTG" },
      { key: "seconds", label: "TIME" },
      { key: "distance", label: "DIST" },
      { key: "topSpeed", label: "TOP" },
      { key: "sprints", label: "SPR" },
      { key: "touches", label: "TCH" },
      { key: "possessionSeconds", label: "POS" },
    ],
  },
};

function formatCell(p, key) {
  if (key === "passAccuracy")
    return p.passAccuracy === null ? "—" : p.passAccuracy + "%";
  if (key === "distance" || key === "carryDistance")
    return Math.round(p[key]) + " m";
  if (key === "avgPassLength") return p.avgPassLength ? p.avgPassLength + " m" : "—";
  if (key === "topSpeed") return p.topSpeed ? p.topSpeed.toFixed(1) : "—";
  if (key === "seconds" || key === "possessionSeconds")
    return p[key].toFixed(1) + "s";
  return p[key] ?? 0;
}

function RatingBadge({ rating, large = false }) {
  const tier = ratingTier(rating);
  return (
    <span className={`fcRating ${tier.cls}${large ? " large" : ""}`}>
      {rating.toFixed(1)}
    </span>
  );
}

function PassPitch({ player, lines }) {
  const passes = player.passMap || [];
  return (
    <div className="perfPassPitch">
      <svg viewBox="-4 -4 113 76" aria-label="Player pass and zone map">
        {Array.from({ length: 5 }, (_, i) => (
          <rect
            key={i}
            x={i * 21}
            y={0}
            width={10.5}
            height={68}
            fill="#ffffff06"
          />
        ))}
        {lines?.map((l, i) => (
          <polyline
            key={i}
            points={l.map((pt) => pt.join(",")).join(" ")}
            fill="none"
            stroke="#8db8a4"
            strokeWidth=".4"
          />
        ))}
        {[11, 52.5, 94].map((x) => (
          <circle key={x} cx={x} cy={34} r=".55" fill="#8db8a4" />
        ))}
        {passes.map(([x1, y1, x2, y2, ok, _t, style], idx) => {
          const isLob = style === "lob";
          const stroke = !ok ? "#fc738e" : isLob ? "#67afff" : "#b9f654";
          const mx = (x1 + x2) / 2;
          const my = (y1 + y2) / 2 - Math.min(14, Math.hypot(x2 - x1, y2 - y1) * 0.28);
          return (
            <g key={idx}>
              {isLob ? (
                <path
                  d={`M${x1} ${y1} Q${mx.toFixed(1)} ${my.toFixed(1)} ${x2} ${y2}`}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={ok ? "1.1" : ".95"}
                  strokeDasharray={ok ? undefined : "2.2 1.6"}
                  opacity=".92"
                />
              ) : (
                <line
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  stroke={stroke}
                  strokeWidth={ok ? "1.05" : ".9"}
                  strokeDasharray={ok ? undefined : "2.2 1.6"}
                  opacity=".9"
                />
              )}
              <circle cx={x2} cy={y2} r="1.35" fill={stroke} />
            </g>
          );
        })}
        {player.avgPos && (
          <g transform={`translate(${player.avgPos[0]} ${player.avgPos[1]})`}>
            <circle
              r="3.2"
              fill={swatches[player.marker] || "#67afff"}
              stroke="#0c0e11"
              strokeWidth=".7"
            />
            <text
              textAnchor="middle"
              y="1"
              fontSize="2.2"
              fontWeight="800"
              fill="#0c0e11"
            >
              {player.position}
            </text>
          </g>
        )}
      </svg>
      <div className="perfPitchLegend">
        <span>
          <i style={{ background: "#b9f654" }} />
          Ground ({passes.filter((x) => x[4] && x[6] !== "lob").length})
        </span>
        <span>
          <i style={{ background: "#67afff" }} />
          Lob ({passes.filter((x) => x[4] && x[6] === "lob").length})
        </span>
        <span>
          <i style={{ background: "#fc738e" }} />
          Intercepted ({passes.filter((x) => !x[4]).length})
        </span>
        <span>
          <i style={{ background: swatches[player.marker] || "#67afff" }} />
          Avg zone
        </span>
      </div>
    </div>
  );
}

function PlayerInspector({
  player,
  stats,
  m,
  byKey,
  isMotm,
  rename,
  onSelectKey,
  onJumpVideo,
  onInspectTrack,
}) {
  const [visual, setVisual] = useState("heat");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const canvasRef = useRef();

  const { label, saved, name } = playerName(player, m);
  const tier = ratingTier(player.rating);

  useEffect(() => {
    setEditing(false);
    setError("");
  }, [player.key]);

  useEffect(() => {
    if (
      visual === "heat" &&
      canvasRef.current &&
      window.CanvasRenderingContext2D &&
      stats.lines
    ) {
      drawPitch(canvasRef.current, player.points || [], stats.lines);
    }
  }, [visual, player.key, player.points, stats.lines]);

  async function submitName(e) {
    e.preventDefault();
    const next = new FormData(e.currentTarget).get("name");
    setBusy(true);
    setError("");
    try {
      await rename(player.key, next);
      setEditing(false);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const bd = player.ratingBreakdown || {};
  const breakdownRows = [
    { label: "Match base", val: bd.base ?? 6.0, fixed: true },
    { label: "Attacking", val: bd.attacking ?? 0 },
    { label: "Passing", val: bd.passing ?? 0 },
    { label: "Dribbling", val: bd.dribbling ?? 0 },
    { label: "Defending", val: bd.defending ?? 0 },
    { label: "Work rate", val: bd.activity ?? 0 },
    { label: "Turnovers", val: bd.discipline ?? 0 },
  ];

  return (
    <aside className="panel perfInspector" aria-label="Player performance detail">
      <div className="perfInspectHead">
        <div className="perfInspectIdentity">
          {editing ? (
            <form onSubmit={submitName} className="perfRenameForm">
              <div className="row">
                <input
                  name="name"
                  maxLength={40}
                  autoFocus
                  aria-label="Edit player name"
                  placeholder={label}
                  defaultValue={saved || player.hud || ""}
                />
                <button disabled={busy} aria-label="Save name">
                  <Check />
                </button>
                <button
                  type="button"
                  onClick={() => setEditing(false)}
                  aria-label="Cancel edit"
                >
                  <X />
                </button>
              </div>
              {error && <p role="alert">{error}</p>}
            </form>
          ) : (
            <div className="row">
              <i
                className="markerTri"
                style={{ background: swatches[player.marker] || "#c4cad0" }}
              />
              <div>
                <div className="row">
                  <h2>{name}</h2>
                  <button
                    title={"Rename " + name}
                    onClick={() => setEditing(true)}
                  >
                    <Pencil />
                  </button>
                </div>
                <div className="perfBadges">
                  <span className="posBadge">{player.position}</span>
                  <span className="teamPill">
                    {teamLabel(player.team, stats)}
                  </span>
                  {isMotm && (
                    <span className="motmPill">
                      <Trophy />
                      MOTM
                    </span>
                  )}
                  <small className="muted">
                    {name === label ? "Unconfirmed name" : label}
                  </small>
                </div>
              </div>
            </div>
          )}
        </div>
        <div className="perfRatingBox">
          <RatingBadge rating={player.rating} large />
          <small>{tier.label}</small>
        </div>
      </div>

      {player.tag && (editing || !saved) && (
        <img
          className="perfTagCrop"
          alt="Overhead player tag from match"
          src={"data:image/jpeg;base64," + player.tag}
        />
      )}

      <div className="perfQuickStrip">
        <div>
          <strong>{player.goals}</strong>
          <span>Goals</span>
        </div>
        <div>
          <strong>{player.assists}</strong>
          <span>Assists</span>
        </div>
        <div>
          <strong>
            {player.passAccuracy === null ? "—" : player.passAccuracy + "%"}
          </strong>
          <span>Pass acc</span>
        </div>
        <div>
          <strong>{player.possessionsWon}</strong>
          <span>Poss won</span>
        </div>
        <div>
          <strong>{Math.round(player.distance)} m</strong>
          <span>Distance</span>
        </div>
      </div>

      <div className="perfSection">
        <div className="between">
          <h3>Pitch presence</h3>
          <div className="seg perfMiniSeg">
            <button
              type="button"
              className={visual === "heat" ? "on" : ""}
              onClick={() => setVisual("heat")}
            >
              Heatmap
            </button>
            <button
              type="button"
              className={visual === "passes" ? "on" : ""}
              onClick={() => setVisual("passes")}
            >
              Pass map
            </button>
          </div>
        </div>
        {visual === "heat" ? (
          <canvas
            ref={canvasRef}
            width={888}
            height={592}
            className="perfHeatCanvas"
            role="img"
            aria-label={"Heatmap for " + name}
          />
        ) : (
          <PassPitch player={player} lines={stats.lines} />
        )}
        <div className="between perfVisualFoot">
          <span>
            {player.seconds.toFixed(1)} s mapped · Top {player.topSpeed.toFixed(1)}{" "}
            km/h · {player.sprints} sprints
          </span>
          <button
            className="perfActionLink"
            onClick={() =>
              onInspectTrack({ id: player.sampleId, time: player.sampleTime })
            }
          >
            <Video />
            Locate ({format(m.start + player.sampleTime)})
          </button>
        </div>
      </div>

      <div className="perfSection">
        <h3>Rating breakdown</h3>
        <div className="perfBreakdown">
          {breakdownRows.map((row) => (
            <div key={row.label} className="perfBreakRow">
              <span>{row.label}</span>
              <div className="perfBarTrack">
                <div
                  className={
                    row.fixed
                      ? "base"
                      : row.val < 0
                        ? "neg"
                        : "pos"
                  }
                  style={{
                    width: row.fixed
                      ? "60%"
                      : Math.min(100, Math.abs(row.val) * 45) + "%",
                  }}
                />
              </div>
              <strong className={row.val < 0 ? "neg" : row.val > 0 && !row.fixed ? "pos" : ""}>
                {row.fixed
                  ? row.val.toFixed(1)
                  : (row.val > 0 ? "+" : "") + row.val.toFixed(2)}
              </strong>
            </div>
          ))}
        </div>
      </div>

      <div className="perfSection">
        <h3>Match stats</h3>
        <div className="perfStatGroups">
          <div className="perfStatBox">
            <h4>Passing</h4>
            <dl>
              <div>
                <dt>Completed / Attempted</dt>
                <dd>
                  {player.passesCompleted} / {player.passesAttempted}
                </dd>
              </div>
              <div>
                <dt>Ground passes (comp / att)</dt>
                <dd>
                  {player.groundPasses ?? 0} /{" "}
                  {player.groundPassesAttempted ?? player.groundPasses ?? 0}
                </dd>
              </div>
              <div>
                <dt>Lob passes (comp / att)</dt>
                <dd>
                  {player.lobPasses ?? 0} /{" "}
                  {player.lobPassesAttempted ?? player.lobPasses ?? 0}
                </dd>
              </div>
              <div>
                <dt>Passes received</dt>
                <dd>{player.passesReceived}</dd>
              </div>
              <div>
                <dt>Progressive / Key</dt>
                <dd>
                  {player.progressivePasses} / {player.keyPasses}
                </dd>
              </div>
              <div>
                <dt>Long passes (≥22 m)</dt>
                <dd>{player.longPasses}</dd>
              </div>
              <div>
                <dt>Avg / Total length</dt>
                <dd>
                  {player.avgPassLength} m · {Math.round(player.passDistance)} m
                </dd>
              </div>
            </dl>
          </div>
          <div className="perfStatBox">
            <h4>Dribbling &amp; Attack</h4>
            <dl>
              <div>
                <dt>Dribbles (under pressure)</dt>
                <dd>
                  {player.dribbles} ({player.dribblesUnderPressure})
                </dd>
              </div>
              <div>
                <dt>Carry distance (prog)</dt>
                <dd>
                  {Math.round(player.carryDistance)} m ({player.progressiveCarries})
                </dd>
              </div>
              <div>
                <dt>Shots (on target)</dt>
                <dd>
                  {player.shots} ({player.shotsOnTarget})
                </dd>
              </div>
              <div>
                <dt>Touches / Possession</dt>
                <dd>
                  {player.touches} · {player.possessionSeconds.toFixed(1)} s
                </dd>
              </div>
              <div>
                <dt>Turnovers / Dispossessed</dt>
                <dd>
                  {player.turnovers} / {player.dispossessed}
                </dd>
              </div>
            </dl>
          </div>
          <div className="perfStatBox">
            <h4>Defending &amp; Physical</h4>
            <dl>
              <div>
                <dt>Tackles won</dt>
                <dd>{player.tackles}</dd>
              </div>
              <div>
                <dt>Interceptions</dt>
                <dd>{player.interceptions}</dd>
              </div>
              <div>
                <dt>Distance covered</dt>
                <dd>{Math.round(player.distance)} m</dd>
              </div>
              <div>
                <dt>Top speed / Sprints</dt>
                <dd>
                  {player.topSpeed.toFixed(1)} km/h · {player.sprints}
                </dd>
              </div>
            </dl>
          </div>
        </div>
      </div>

      {player.passTargets?.length > 0 && (
        <div className="perfSection">
          <h3>Top pass connections</h3>
          <div className="perfLinks">
            {player.passTargets.map(({ key, count }) => {
              const target = byKey.get(key);
              const tName = target ? playerName(target, m).name : key;
              return (
                <button
                  key={key}
                  className="perfLinkChip"
                  onClick={() => target && onSelectKey(key)}
                >
                  <i
                    style={{
                      background:
                        (target && swatches[target.marker]) || "#979fab",
                    }}
                  />
                  {tName}
                  <strong>{count}</strong>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {player.moments?.length > 0 && (
        <div className="perfSection">
          <h3>Key moments</h3>
          <div className="perfMoments">
            {player.moments.slice(0, 14).map((ev, idx) => (
              <button
                key={idx}
                className="perfMomentRow"
                onClick={() => onJumpVideo(ev.time)}
              >
                <Play fill="currentColor" />
                <span className="perfMomentType">{ev.type}</span>
                <span className="perfMomentNote">
                  {formatMomentNote(ev, byKey, m)}
                </span>
                <time>{format(m.start + ev.time)}</time>
              </button>
            ))}
          </div>
        </div>
      )}
    </aside>
  );
}

function TeamComparison({ teams, scope, stats }) {
  const dark = teams?.dark;
  const light = teams?.light;
  if (!dark || !light) return null;
  const darkHex = teamHex("dark", stats);
  const lightHex = teamHex("light", stats);
  const rows = [
    {
      label: "Possession",
      left: dark.possessionPct,
      right: light.possessionPct,
      fmt: (v) => v + "%",
    },
    {
      label: "Avg Rating",
      left: dark.avgRating,
      right: light.avgRating,
      fmt: (v) => v.toFixed(1),
    },
    {
      label: "Passes",
      left: dark.passesCompleted,
      right: light.passesCompleted,
      fmt: (v, t) =>
        `${v}/${t.passesAttempted}${t.passAccuracy !== null ? ` (${t.passAccuracy}%)` : ""}`,
    },
    {
      label: "Dribbles",
      left: dark.dribbles,
      right: light.dribbles,
      fmt: (v) => String(v),
    },
    {
      label: "Tackles & Int",
      left: dark.tackles + dark.interceptions,
      right: light.tackles + light.interceptions,
      fmt: (v) => String(v),
    },
    {
      label: "Goals (Shots)",
      left: dark.goals,
      right: light.goals,
      fmt: (v, t) => `${v} (${t.shots})`,
    },
  ];
  return (
    <section className="panel perfCompare" aria-label="Team match summary">
      <div className="perfCompareHead">
        <div className={scope === "dark" ? "activeTeam" : ""}>
          <span className="kitDot" style={{ background: darkHex }} />
          <strong>{teamLabel("dark", stats)}</strong>
          <small>
            {dark.playerCount} {dark.hasMarkers ? "players" : "tracks"} ·{" "}
            {(dark.distance / 1000).toFixed(2)} km
          </small>
        </div>
        <span className="perfScoreline">
          {dark.goals} – {light.goals}
        </span>
        <div className={scope === "light" ? "activeTeam right" : "right"}>
          <small>
            {(light.distance / 1000).toFixed(2)} km · {light.playerCount}{" "}
            {light.hasMarkers ? "players" : "tracks"}
          </small>
          <strong>{teamLabel("light", stats)}</strong>
          <span className="kitDot" style={{ background: lightHex }} />
        </div>
      </div>
      <div className="perfCompareRows">
        {rows.map((r) => {
          const sum = r.left + r.right || 1;
          const lPct = (100 * r.left) / sum;
          return (
            <div key={r.label} className="perfCompItem">
              <div className="between">
                <strong>{r.fmt(r.left, dark)}</strong>
                <span>{r.label}</span>
                <strong>{r.fmt(r.right, light)}</strong>
              </div>
              <div className="perfDualBar">
                <div
                  className="leftBar"
                  style={{ width: lPct + "%", background: darkHex }}
                />
                <div
                  className="rightBar"
                  style={{ width: 100 - lPct + "%", background: lightHex }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function Performance({
  m,
  api,
  reload,
  rename,
  onJumpVideo,
  onInspectTrack,
}) {
  const stats = m.playerStats;
  const [scope, setScope] = useState(() =>
    stats?.markedTeams?.length === 1 ? stats.markedTeams[0] : "all",
  );
  const [category, setCategory] = useState("summary");
  const [sortKey, setSortKey] = useState("rating");
  const [sortDir, setSortDir] = useState("desc");
  const [showExtra, setShowExtra] = useState(false);
  const [selectedKey, setSelectedKey] = useState(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [scan, setScan] = useState(null);
  const [scanError, setScanError] = useState("");

  useEffect(() => {
    const close = () => setExportOpen(false);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, []);

  useEffect(() => {
    if (!scan?.id) return;
    let stopped = false;
    let timer;
    async function poll() {
      try {
        const data = await api("jobs/" + scan.id);
        if (stopped) return;
        if (data.error) throw Error(data.error);
        if (data.done) {
          await reload();
          if (!stopped) setScan(null);
          return;
        }
        setScan(data);
        timer = setTimeout(poll, 1100);
      } catch (err) {
        if (!stopped) {
          setScan(null);
          setScanError(err.message);
        }
      }
    }
    poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [scan?.id]);

  async function startScan(force = false) {
    setScan({ stage: "Preparing player tracking & pitch calibration" });
    setScanError("");
    try {
      const job = await api("matches/" + m.id + "/stats", "POST", { force });
      setScan(job);
    } catch (err) {
      setScan(null);
      setScanError(err.message);
    }
  }

  const byKey = useMemo(() => {
    const map = new Map();
    for (const p of stats?.players || []) map.set(p.key, p);
    return map;
  }, [stats]);

  const filtered = useMemo(
    () => filterPlayers(stats, scope, showExtra),
    [stats, scope, showExtra],
  );

  const sorted = useMemo(
    () => sortPlayers(filtered, sortKey, sortDir, m),
    [filtered, sortKey, sortDir, m],
  );

  const unconfirmedCount = useMemo(() => {
    if (!stats?.players) return 0;
    const markedTeams = new Set(stats.markedTeams || []);
    return stats.players.filter(
      (p) =>
        (scope === "all" || p.team === scope) &&
        !p.marker &&
        !p.hud &&
        markedTeams.has(p.team),
    ).length;
  }, [stats, scope]);

  const scopeMotm = useMemo(() => {
    if (!filtered.length) return null;
    if (scope === "all" && stats?.motmKey && byKey.has(stats.motmKey))
      return byKey.get(stats.motmKey);
    return sortPlayers(filtered, "rating", "desc", m)[0] || null;
  }, [filtered, scope, stats, byKey, m]);

  const activePlayer =
    (selectedKey && filtered.find((p) => p.key === selectedKey)) ||
    sorted[0] ||
    null;

  function toggleSort(col) {
    if (sortKey === col) {
      setSortDir((d) => (d === "desc" ? "asc" : "desc"));
    } else {
      setSortKey(col);
      setSortDir(col === "name" || col === "position" ? "asc" : "desc");
    }
  }

  const hasUnassignedKeepers = (stats?.players || []).some(
    (p) => p.team === "gk",
  );

  if (!stats) {
    return (
      <section className="panel perfEmpty">
        <Trophy className="perfEmptyIcon" />
        <h2>Match Performance &amp; Player Ratings</h2>
        <p>
          Analyse every player on the pitch just like the FC Clubs post-match
          performance screen — complete with 10-point match ratings, Man of the
          Match, passing accuracy, dribbles, tackles, interceptions, distance
          covered, top speed, pass maps, and player heatmaps.
        </p>
        {scan ? (
          <div className="perfScanBox">
            <div className="row">
              <LoaderCircle className="spin" />
              <strong>{scan.stage || "Analysing players…"}</strong>
            </div>
            <progress
              aria-label="Player stats scan progress"
              value={scan.progress || 0}
              max="1"
            />
            <div className="between">
              <small>
                {scan.progress > 0
                  ? Math.floor(scan.progress * 100) + "% complete"
                  : "Tracking players and ball across the video…"}
              </small>
              <button
                className="btn"
                disabled={!scan.id}
                onClick={() =>
                  api("jobs/" + scan.id, "DELETE").catch((e) =>
                    setScanError(e.message),
                  )
                }
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <button className="btn primary" onClick={() => startScan(false)}>
            <ScanLine />
            Generate player stats &amp; ratings
          </button>
        )}
        {scanError && <p role="alert">{scanError}</p>}
      </section>
    );
  }

  const activeCols = categories[category].cols;

  return (
    <section className="perfPage">
      <div className="between perfToolbar">
        <div className="seg perfScopeSeg">
          {[
            ["all", "All players"],
            ["dark", teamLabel("dark", stats)],
            ["light", teamLabel("light", stats)],
            ...(hasUnassignedKeepers ? [["gk", "Keepers"]] : []),
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={scope === key}
              className={scope === key ? "on" : ""}
              onClick={() => {
                setScope(key);
                setShowExtra(false);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="row perfToolActions">
          <button
            className="btn"
            disabled={!!scan}
            onClick={() => startScan(true)}
            title="Recalculate stats using latest match events"
          >
            <RefreshCw className={scan ? "spin" : ""} />
            {scan ? "Updating…" : "Recalculate"}
          </button>
          <div className="anchor">
            <button
              className="btn"
              onClick={(e) => {
                e.stopPropagation();
                setExportOpen((v) => !v);
              }}
            >
              <Download />
              Export stats
              <ChevronDown size={14} />
            </button>
            {exportOpen && (
              <div className="popup">
                <button
                  onClick={() =>
                    exportPerformanceData(m, sorted, scope, "csv")
                  }
                >
                  <FileSpreadsheet />
                  Player stats · CSV
                </button>
                <button
                  onClick={() =>
                    exportPerformanceData(m, sorted, scope, "json")
                  }
                >
                  <FileJson />
                  Player stats · JSON
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {scan && (
        <div className="panel perfScanBanner">
          <div className="between">
            <div className="row">
              <LoaderCircle className="spin" />
              <strong>{scan.stage || "Recalculating player stats…"}</strong>
            </div>
            <button
              className="muted"
              disabled={!scan.id}
              onClick={() =>
                api("jobs/" + scan.id, "DELETE").catch((e) =>
                  setScanError(e.message),
                )
              }
            >
              Cancel
            </button>
          </div>
          <progress value={scan.progress || 0} max="1" />
        </div>
      )}
      {scanError && <p role="alert">{scanError}</p>}

      <div className="perfTopGrid">
        <TeamComparison teams={stats.teams} scope={scope} stats={stats} />
        {scopeMotm && (
          <section
            className="panel perfMotm"
            aria-label="Man of the match"
            onClick={() => setSelectedKey(scopeMotm.key)}
          >
            <div className="between">
              <span className="motmKicker">
                <Award />
                {scope === "all"
                  ? "Man of the match"
                  : teamLabel(scope, stats) + " MVP"}
              </span>
              <RatingBadge rating={scopeMotm.rating} large />
            </div>
            <div className="perfMotmMain">
              <i
                className="markerTri"
                style={{
                  background:
                    swatches[scopeMotm.marker] || teamHex(scopeMotm.team, stats),
                }}
              />
              <div>
                <h2>{playerName(scopeMotm, m).name}</h2>
                <div className="perfBadges">
                  <span className="posBadge">{scopeMotm.position}</span>
                  <span className="teamPill">
                    {teamLabel(scopeMotm.team, stats)}
                  </span>
                  <small className="muted">
                    {scopeMotm.seconds.toFixed(0)} s mapped
                  </small>
                </div>
              </div>
            </div>
            <div className="perfMotmStats">
              <div>
                <strong>
                  {scopeMotm.goals}G · {scopeMotm.assists}A
                </strong>
                <span>Goal contrib</span>
              </div>
              <div>
                <strong>
                  {scopeMotm.passesCompleted}/{scopeMotm.passesAttempted}
                </strong>
                <span>
                  Passes{" "}
                  {scopeMotm.passAccuracy !== null
                    ? `(${scopeMotm.passAccuracy}%)`
                    : ""}
                </span>
              </div>
              <div>
                <strong>{scopeMotm.dribbles}</strong>
                <span>Dribbles</span>
              </div>
              <div>
                <strong>
                  {scopeMotm.tackles + scopeMotm.interceptions}
                </strong>
                <span>Tkl + Int</span>
              </div>
              <div>
                <strong>{Math.round(scopeMotm.distance)} m</strong>
                <span>Distance</span>
              </div>
            </div>
          </section>
        )}
      </div>

      <div className="perfWorkspace">
        <section className="panel perfTablePanel">
          <div className="between perfTableHead">
            <div className="perfCatTabs" role="tablist">
              {Object.entries(categories).map(([key, cfg]) => (
                <button
                  key={key}
                  role="tab"
                  aria-selected={category === key}
                  className={category === key ? "on" : ""}
                  onClick={() => setCategory(key)}
                >
                  {cfg.label}
                </button>
              ))}
            </div>
            {unconfirmedCount > 0 && (
              <button
                className="extraTracks"
                onClick={() => setShowExtra((v) => !v)}
              >
                {showExtra ? "Hide" : "Show"} unconfirmed tracks (
                {unconfirmedCount})
              </button>
            )}
          </div>

          <div className="perfTableScroll">
            <table className="perfTable">
              <thead>
                <tr>
                  <th>
                    <button onClick={() => toggleSort("name")}>
                      Player
                      {sortKey === "name" &&
                        (sortDir === "asc" ? <ChevronUp /> : <ChevronDown />)}
                    </button>
                  </th>
                  <th>
                    <button onClick={() => toggleSort("position")}>
                      POS
                      {sortKey === "position" &&
                        (sortDir === "asc" ? <ChevronUp /> : <ChevronDown />)}
                    </button>
                  </th>
                  {activeCols.map((col) => (
                    <th key={col.key} className="num">
                      <button onClick={() => toggleSort(col.key)}>
                        {col.label}
                        {sortKey === col.key &&
                          (sortDir === "asc" ? (
                            <ChevronUp />
                          ) : (
                            <ChevronDown />
                          ))}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {sorted.map((p) => {
                  const info = playerName(p, m);
                  const active = activePlayer?.key === p.key;
                  const motm = stats.motmKey === p.key;
                  return (
                    <tr
                      key={p.key}
                      className={active ? "selected" : ""}
                      onClick={() => setSelectedKey(p.key)}
                    >
                      <td>
                        <div className="perfPlayerCell">
                          <i
                            className="markerTri"
                            style={{
                              background:
                                swatches[p.marker] || teamHex(p.team, stats),
                            }}
                          />
                          <div>
                            <strong>
                              {info.name}
                              {motm && (
                                <Trophy
                                  className="inlineMotm"
                                  aria-label="Man of the match"
                                />
                              )}
                            </strong>
                            {scope === "all" && (
                              <small>{teamLabel(p.team, stats)}</small>
                            )}
                          </div>
                        </div>
                      </td>
                      <td>
                        <span className="posBadge">{p.position}</span>
                      </td>
                      {activeCols.map((col) => (
                        <td key={col.key} className="num">
                          {col.key === "rating" ? (
                            <RatingBadge rating={p.rating} />
                          ) : (
                            formatCell(p, col.key)
                          )}
                        </td>
                      ))}
                    </tr>
                  );
                })}
                {!sorted.length && (
                  <tr>
                    <td colSpan={activeCols.length + 2} className="perfNoRows">
                      No players recorded for this filter.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <p className="perfFootnote">
            Ratings scale 3.0–10.0 from goals, assists, passes, dribbles,
            tackles, interceptions, work rate and turnovers across{" "}
            {stats.mapped.toLocaleString()} calibrated frames. Teams without
            coloured overhead markers are grouped by track.
          </p>
        </section>

        {activePlayer && (
          <PlayerInspector
            player={activePlayer}
            stats={stats}
            m={m}
            byKey={byKey}
            isMotm={stats.motmKey === activePlayer.key}
            rename={rename}
            onSelectKey={setSelectedKey}
            onJumpVideo={onJumpVideo}
            onInspectTrack={onInspectTrack}
          />
        )}
      </div>
    </section>
  );
}
