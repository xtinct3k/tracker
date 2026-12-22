import React, { useState, useMemo, useRef, useEffect } from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  LoaderCircle,
  Pencil,
  ScanLine,
  Video,
  X,
} from "lucide-react";
import { format } from "./shared.mjs";
import {
  playerLabel,
  teamSheet,
  drawPitch,
  swatches,
  combineWindows,
  windowPlayers,
} from "./heat.mjs";

function HeatCard({ row, lines, m, rename, inspect, range }) {
  const ref = useRef();
  const [editing, edit] = useState(false),
    [busy, setBusy] = useState(false),
    [error, fail] = useState("");
  const { marker, key } = row;
  const { label, saved, name } = playerLabel(row, m);
  useEffect(() => {
    if (window.CanvasRenderingContext2D && lines)
      drawPitch(ref.current, row.points, lines);
  }, [lines, row.points]);
  function download() {
    const output = document.createElement("canvas");
    output.width = 888;
    output.height = 710;
    const ctx = output.getContext("2d");
    ctx.fillStyle = "#15181d";
    ctx.fillRect(0, 0, 888, 710);
    ctx.drawImage(ref.current, 0, 74);
    ctx.fillStyle = "#f3f9f4";
    ctx.font = "bold 30px sans-serif";
    ctx.fillText(name, 24, 48, 590);
    ctx.font = "22px sans-serif";
    ctx.textAlign = "right";
    ctx.fillText(range, 864, 47);
    ctx.textAlign = "left";
    ctx.fillText(
      row.seconds.toFixed(1) + " s mapped  ·  Red shows the most time spent",
      24,
      700,
    );
    const a = document.createElement("a");
    a.download = name.replace(/[^\w-]/g, "_") + "-heatmap.png";
    a.href = output.toDataURL();
    a.click();
  }
  async function submit(e) {
    e.preventDefault();
    const name = new FormData(e.currentTarget).get("name");
    setBusy(true);
    fail("");
    try {
      await rename(key, name);
      edit(false);
    } catch (e) {
      fail(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <article className="panel heatCard">
      {editing ? (
        <form onSubmit={submit}>
          <div className="row">
            <input
              name="name"
              maxLength={40}
              autoFocus
              aria-label="Player name"
              placeholder={label}
              defaultValue={saved || row.hud || ""}
            />
            <button disabled={busy} aria-label="Save player name">
              <Check />
            </button>
            <button
              type="button"
              onClick={() => edit(false)}
              aria-label="Cancel rename"
            >
              <X />
            </button>
          </div>
          {error && <p role="alert">{error}</p>}
        </form>
      ) : (
        <div className="between">
          <div className="row heatName">
            <i style={{ background: swatches[marker] || "#c4cad0" }} />
            <div>
              <strong>{name}</strong>
              <small>
                {name === label ? "Name unconfirmed" : label}
                {row.hud && !saved ? " · HUD" : ""}
              </small>
            </div>
          </div>
          <button title={"Edit name for " + name} onClick={() => edit(true)}>
            <Pencil />
          </button>
        </div>
      )}
      {row.tag && (editing || !saved) && (
        <img
          alt="Overhead name in the video"
          src={"data:image/jpeg;base64," + row.tag}
        />
      )}
      <canvas
        width={888}
        height={592}
        ref={ref}
        role="img"
        aria-label={"Pitch heatmap for " + name}
      />
      <div className="between heatFoot">
        <span>{row.seconds.toFixed(1)} s mapped</span>
        <div className="row">
          <button
            title={"Show " + name + " in video"}
            onClick={() => inspect(row)}
          >
            <Video />
            {format(m.start + row.time)}
          </button>
          <button title={"Download heatmap for " + name} onClick={download}>
            <Download />
          </button>
        </div>
      </div>
    </article>
  );
}

export function Heatmaps({ state: s, m, rename, inspect }) {
  const [team, setTeam] = useState("dark"),
    [all, setAll] = useState(false),
    [extra, more] = useState(false),
    [limit, show] = useState(12);
  const [windows, save] = useState([]);
  const { data, start, end, working } = s;
  const rows = useMemo(
    () => windowPlayers(data, m.keeperTeams),
    [data, m.keeperTeams],
  );
  // Only retain compact pitch samples for completed minutes. The preview
  // hook discards the boxes and camera matrices as the scan advances.
  useEffect(() => {
    if (!all || !data?.done || start !== windows.length * 60) return;
    save([...windows, rows]);
    if (end < m.duration) s.open(end);
  }, [all, data, start, windows, end, m.duration, rows, s]);
  const players = useMemo(
    () => (all ? combineWindows(windows) : rows),
    [all, windows, rows],
  );
  const members = players.filter((p) => p.team === team);
  const hasMarkers = members.some((p) => p.marker && !p.keeper);
  const visible = members
    .filter((p) => p.marker || !hasMarkers || extra)
    .sort(
      (a, b) =>
        Number(!!b.marker) - Number(!!a.marker) ||
        Number(b.keeper) - Number(a.keeper) ||
        b.seconds - a.seconds,
    );
  const range =
    format(m.start + (all ? 0 : start)) +
    " – " +
    format(m.start + (all ? Math.min(m.duration, windows.length * 60) : end));
  const count = data?.frames?.length || 0;
  const progress = Math.min(m.duration, start + count / 5);
  const darkLabel =
    (data?.kits?.dark?.name || m.playerStats?.teams?.dark?.colorName || "Black") +
    " team";
  const lightLabel =
    (data?.kits?.light?.name || m.playerStats?.teams?.light?.colorName || "White") +
    " team";
  function exportTeam() {
    const title =
      team === "dark" ? darkLabel : team === "light" ? lightLabel : "Keepers";
    const canvas = teamSheet(visible.slice(0, 12), data.lines, m, title, range);
    const link = document.createElement("a");
    link.download = m.id + "-" + team + "-heatmaps.png";
    link.href = canvas.toDataURL();
    link.click();
  }
  function scan() {
    save([]);
    setAll(true);
    s.open(0);
  }
  function single(t) {
    setAll(false);
    save([]);
    show(12);
    s.open(t);
  }
  return (
    <section className="heat">
      <div className="between heatTop">
        <div className="seg">
          {Object.entries({
            dark: darkLabel,
            light: lightLabel,
            gk: "Keepers",
          }).map(
            ([key, label]) =>
              (key !== "gk" || players.some((p) => p.team === "gk")) && (
                <button
                  key={key}
                  aria-pressed={team === key}
                  className={team === key ? "on" : ""}
                  onClick={() => {
                    setTeam(key);
                    more(false);
                    show(12);
                  }}
                >
                  {label}
                </button>
              ),
          )}
        </div>
        <div className="row heatRange">
          {visible.length > 0 && visible.length <= 12 && (
            <button className="btn" disabled={!data?.done} onClick={exportTeam}>
              <Download />
              Save maps
            </button>
          )}
          {m.duration > 60 && (
            <button
              className="btn"
              disabled={working}
              onClick={() => (all ? single(start) : scan())}
            >
              <ScanLine />
              {all ? "Single minute" : "Scan full video"}
            </button>
          )}
          <div className="row window">
            {!all && m.duration > 60 && (
              <button
                disabled={working || !start}
                title="Previous minute"
                onClick={() => single(start - 60)}
              >
                <ChevronLeft />
              </button>
            )}
            <strong>{range}</strong>
            {!all && m.duration > 60 && (
              <button
                disabled={working || end >= m.duration}
                title="Next minute"
                onClick={() => single(end)}
              >
                <ChevronRight />
              </button>
            )}
          </div>
        </div>
      </div>
      {working && (
        <div className="panel scanStatus">
          <div className="between">
            <div className="row">
              <LoaderCircle className="spin" />
              {count || all
                ? "Scanned " +
                  format(all ? progress : count / 5) +
                  " of " +
                  format(all ? m.duration : end - start)
                : "Loading local models…"}
            </div>
            <button onClick={s.cancel}>Cancel</button>
          </div>
          <progress
            value={all ? progress : count}
            max={all ? m.duration : (end - start) * 5}
          />
        </div>
      )}
      {(data?.error || data?.idle) && (
        <div className="between">
          <p role="alert">{data.error || "Scan stopped."}</p>
          <button className="btn" onClick={() => s.open(start)}>
            Retry minute
          </button>
        </div>
      )}
      <div className="between heatSummary">
        <h2>
          {hasMarkers && !extra ? "Player heatmaps" : "Track heatmaps"}{" "}
          <small>{visible.length}</small>
        </h2>
        <div className="row">
          Less time
          <i />
          More time
        </div>
      </div>
      <p>
        Each map shows where one {hasMarkers ? "player" : "track"} spent the
        most time while visible. Colours scale separately for each map.{" "}
        {hasMarkers
          ? "Check estimated names against the footage. Use the pencil to correct a name."
          : "Without distinct markers, a player may have several separate tracks."}
      </p>
      {hasMarkers && members.some((p) => !p.marker) && (
        <button className="extraTracks" onClick={() => more(!extra)}>
          {extra ? "Hide" : "Show"} unconfirmed tracks (
          {members.filter((p) => !p.marker).length})
        </button>
      )}
      {data?.done && !visible.length && (
        <p className="panel empty">
          No mapped positions for this team in the selected range.
        </p>
      )}
      <div className="heatGrid">
        {visible.slice(0, limit).map((r) => (
          <HeatCard
            key={r.key}
            row={r}
            lines={data?.lines}
            m={m}
            inspect={inspect}
            rename={rename}
            range={range}
          />
        ))}
      </div>
      {visible.length > limit && (
        <button className="btn" onClick={() => show(limit + 12)}>
          Show more tracks
        </button>
      )}
    </section>
  );
}
