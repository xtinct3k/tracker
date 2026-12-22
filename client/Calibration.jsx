import React, { useEffect, useState } from "react";
import {
  ScanLine,
  Crosshair,
  ChevronLeft,
  ChevronRight,
  LoaderCircle,
  X,
  Download,
} from "lucide-react";
import { format } from "./shared.mjs";

function kitColors(kits) {
  return {
    light: kits?.light?.hex || "#fff",
    dark: kits?.dark?.hex || "#65beff",
    gk: "#ffab52",
    ball: "#ffeb41",
  };
}
export function project(H, [x, y]) {
  const z = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / z, (H[3] * x + H[4] * y + H[5]) / z];
}
const mix = (a, b, k) => (!a || !b ? a : a.map((x, i) => x + (b[i] - x) * k));
export function interpolate(data, now) {
  const index = Math.max(0, (now - data.start) * data.fps),
    i = Math.floor(index),
    k = index - i;
  const f = data.frames[i],
    n = data.frames[i + 1];
  if (!f || !n || !k) return f;
  // Interpolate only when both samples have the same track. Never borrow
  // positions from a different player or a distant camera angle.
  if (f.H && n.H && Math.hypot(f.H[2] - n.H[2], f.H[5] - n.H[5]) > 245)
    return f;
  const ids = new Map(n.people.map((p) => [p.id, p]));
  const people = f.people.map((p) => {
    const q = ids.get(p.id);
    return q ? { ...p, box: mix(p.box, q.box, k), xy: mix(p.xy, q.xy, k) } : p;
  });
  const ball =
    f.ball &&
    n.ball &&
    Math.hypot(
      f.ball.pixel[0] - n.ball.pixel[0],
      f.ball.pixel[1] - n.ball.pixel[1],
    ) < 170
      ? {
          ...f.ball,
          xy: mix(f.ball.xy, n.ball.xy, k),
          pixel: mix(f.ball.pixel, n.ball.pixel, k),
        }
      : f.ball;
  return { ...f, people, ball, H: mix(f.H, n.H, k) };
}

export function useCalibration({ api, m, now, v, playing, seek }) {
  const [start, setStart] = useState(() => {
      const params = new URLSearchParams(window.location.search);
      return params.get("preview") === m.id &&
        !["passes", "performance"].includes(params.get("view"))
        ? 0
        : null;
    }),
    [request, retry] = useState(0),
    [result, setResult] = useState(null),
    [clock, tick] = useState(null);
  const [options, set] = useState({
    boxes: true,
    ids: true,
    lines: true,
    ball: true,
  });
  const [focus, select] = useState(null);
  const end = start === null ? 0 : Math.min(m.duration, start + 60);
  const enabled = start !== null;
  const path = "preview/" + m.id + "/" + start;
  const data = result?.path === path ? result : null;
  const time = playing && clock !== null ? clock : now;
  const inside = time >= start && time < end;
  function open(at = now) {
    const next =
      Math.floor(Math.max(0, Math.min(m.duration - 0.01, at)) / 60) * 60;
    v.current.pause();
    if (at !== now || at >= m.duration) seek(next);
    select(null);
    tick(null);
    setStart(next);
    if (next === start) {
      setResult(null);
      retry((n) => n + 1);
    }
  }
  useEffect(() => {
    if (!enabled || !playing) {
      tick(null);
      return;
    }
    let handle,
      last = -1;
    function sync() {
      if (!v.current) return;
      const time = v.current.currentTime;
      if (Math.abs(time - last) > 0.032) {
        tick(time);
        last = time;
      }
      handle = requestAnimationFrame(sync);
    }
    sync();
    return () => cancelAnimationFrame(handle);
  }, [enabled, playing, v]);
  useEffect(() => {
    if (!enabled) return;
    let alive = true,
      timer,
      frames = [],
      lines,
      kits;
    async function poll(first) {
      try {
        if (first) await api(path, "POST", {});
        if (!alive) return;
        const j = await api(path + "?offset=" + frames.length);
        if (!alive) return;
        if (j.idle) {
          setResult({ path, idle: true });
          return;
        }
        lines = j.lines || lines;
        kits = j.kits || kits;
        frames = frames.concat(j.frames);
        setResult({ ...j, path, frames, lines, kits });
        if (!j.done) timer = setTimeout(() => poll(false), 950);
      } catch (e) {
        if (alive) setResult({ path, error: e.message });
      }
    }
    poll(true);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [enabled, path, request, api]);
  const frame = inside && data?.frames ? interpolate(data, time) : null;
  const selected = frame?.people.find((p) => p.id === focus);
  const working = enabled && !data?.done && !data?.error && !data?.idle;
  return {
    enabled,
    start,
    end,
    frame,
    time,
    inside,
    data,
    focus,
    options,
    selected,
    working,
    open,
    close: () => {
      setStart(null);
      setResult(null);
    },
    highlight: select,
    pick: (id) => select(id === focus ? null : id),
    toggle: (key) => set((o) => ({ ...o, [key]: !o[key] })),
    cancel: async () => {
      try {
        await api(path, "DELETE");
      } catch (e) {
        setResult({ path, error: e.message });
      }
    },
  };
}

export function Overlay({ state: s }) {
  const { frame: f, data, focus, options: o } = s;
  const colors = kitColors(data?.kits);
  if (!f) return null;
  return (
    <svg
      className="detection"
      viewBox="0 0 1280 720"
      aria-label="Player detection overlay"
    >
      {o.lines &&
        f.H &&
        data.lines?.map((line, i) => (
          <polyline
            key={i}
            points={line.map((pt) => project(f.H, pt).join(",")).join(" ")}
            stroke="#70ffe7"
            strokeWidth="2.6"
            fill="none"
            opacity=".88"
            strokeDasharray="10 4"
          />
        ))}
      {f.people.map((p) => {
        const [x, y, w, h] = p.box;
        const active = focus === p.id;
        const c = active ? "#beff51" : colors[p.kit];
        return (
          <g
            key={p.id}
            transform={"translate(" + x + " " + y + ")"}
            opacity={focus && !active ? 0.56 : 1}
            onClick={() => s.pick(p.id)}
            style={{
              pointerEvents: o.ids || o.boxes ? "all" : "none",
              cursor: "pointer",
            }}
          >
            <title>
              Track {p.id} · {Math.round(p.score * 100)}%
            </title>
            {o.boxes && (
              <rect
                width={w}
                height={h}
                stroke={c}
                strokeWidth={active ? 4 : 2}
                rx={3}
                fill={active ? "#beff5130" : "transparent"}
              />
            )}
            {o.ids && (
              <g transform={"translate(" + w / 2 + " -13)"}>
                <rect x={-19} y={-11} rx="5" width="38" height="22" fill={c} />
                <text
                  textAnchor="middle"
                  y={6}
                  fontSize={17}
                  fontWeight="750"
                  fill="#0b1016"
                >
                  {p.id}
                </text>
              </g>
            )}
          </g>
        );
      })}
      {o.ball && f.ball && (
        <circle
          cx={f.ball.pixel[0]}
          cy={f.ball.pixel[1]}
          r="12"
          fill="none"
          stroke={colors.ball}
          strokeWidth="3"
        />
      )}
    </svg>
  );
}

function TacticalMap({ state: s }) {
  const { frame: f, data, focus } = s;
  const colors = kitColors(data?.kits);
  const visible = f?.people.filter((p) => p.xy) || [];
  const index = Math.floor((s.time - s.start) * (data?.fps || 5));
  const trail = [];
  if (s.selected?.xy) {
    for (let i = index; i >= Math.max(0, index - 30); i--) {
      const pt = data.frames[i]?.people.find((p) => p.id === focus)?.xy;
      if (!pt) break;
      trail.push(pt);
    }
  }
  return (
    <div className="board">
      <svg viewBox="-4 -4 113 76" aria-label="Tactical pitch map">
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
        {data?.lines?.map((p, i) => (
          <polyline
            key={i}
            points={p.map((a) => a.join(",")).join(" ")}
            fill="none"
            stroke="#8db8a4"
            strokeWidth=".38"
          />
        ))}
        {[11, 52.5, 94].map((x) => (
          <circle key={x} cx={x} cy={34} r={0.55} fill="#8db8a4" />
        ))}
        {trail.length > 1 && (
          <polyline
            points={trail.map((pt) => pt.join(",")).join(" ")}
            stroke="#b9f654"
            strokeWidth=".8"
            fill="none"
          />
        )}
        {visible.map((p) => (
          <g
            key={p.id}
            transform={"translate(" + p.xy.join(" ") + ")"}
            opacity={focus && p.id !== focus ? 0.5 : 1}
            style={{ cursor: "pointer" }}
            onClick={() => s.pick(p.id)}
          >
            <title>Track {p.id}</title>
            <circle
              r={p.id === focus ? 2.8 : 2.15}
              fill={p.id === focus ? "#b9f654" : colors[p.kit]}
              stroke="#0b1a13"
              strokeWidth=".38"
            />
            {s.options.ids && (
              <text
                textAnchor="middle"
                y=".78"
                fill="#10201a"
                fontSize={p.id > 99 ? 1.92 : 2.25}
                fontWeight="800"
              >
                {p.id}
              </text>
            )}
          </g>
        ))}
        {f?.ball?.xy && s.options.ball && (
          <circle
            cx={f.ball.xy[0]}
            cy={f.ball.xy[1]}
            r="1.3"
            stroke="#17261b"
            strokeWidth=".4"
            fill={colors.ball}
          />
        )}
      </svg>
      {!f?.H && (
        <div className="noMap">
          {!s.inside
            ? "Outside preview range"
            : f
              ? "Pitch alignment unavailable"
              : s.working
                ? "Preparing this frame…"
                : "No frame available"}
        </div>
      )}
    </div>
  );
}

function download(s, m) {
  const a = document.createElement("a");
  a.download = "tracks-" + m.id + "-" + s.start + ".json";
  a.href = URL.createObjectURL(
    new Blob(
      [
        JSON.stringify({
          title: m.title,
          videoStart: m.start + s.start,
          videoEnd: m.start + s.end,
          viewport: [1280, 720],
          pitch: [105, 68],
          fps: s.data.fps,
          frames: s.data.frames,
        }),
      ],
      { type: "application/json" },
    ),
  );
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
}

export function CalibrationPanel({ state: s, m, seek }) {
  const { data, frame, selected } = s;
  const colors = kitColors(data?.kits);
  const labels = {
    light: data?.kits?.light?.name || "light",
    dark: data?.kits?.dark?.name || "dark",
    gk: "Keeper",
    ball: "ball",
  };
  const available = data?.frames?.length || 0;
  return (
    <aside className="panel calibration">
      <div className="between">
        <h2>
          <Crosshair />
          Tactical map
        </h2>
        <small>{frame?.H ? frame.method : "No alignment"}</small>
      </div>
      <TacticalMap state={s} />
      <div className="legend">
        {Object.entries(colors).map(([k, c]) => (
          <span key={k}>
            <i style={{ background: c }} />
            {labels[k]}
          </span>
        ))}
      </div>
      <div className="between window">
        <button
          disabled={!s.start || s.working}
          title="Previous minute"
          onClick={() => s.open(s.start - 60)}
        >
          <ChevronLeft />
        </button>
        <button onClick={() => seek(s.start)} title="Seek to preview start">
          {format(m.start + s.start)} – {format(m.start + s.end)}
        </button>
        <button
          disabled={s.end >= m.duration || s.working}
          title="Next minute"
          onClick={() => s.open(s.end)}
        >
          <ChevronRight />
        </button>
      </div>
      {s.working && (
        <div className="scanStatus">
          <div className="between">
            <LoaderCircle className="spin" />
            {available
              ? "Scanned " + format(available / 5)
              : "Loading local models…"}
            <button className="muted" onClick={s.cancel}>
              Cancel
            </button>
          </div>
          <progress value={available} max={data?.total || 300} />
        </div>
      )}
      {data?.error && <p role="alert">{data.error}</p>}
      {!s.working && (data?.error || data?.idle || !s.inside) && (
        <button className="btn" onClick={() => s.open()}>
          <ScanLine />
          Scan current minute
        </button>
      )}
      <div className="layerGrid">
        {Object.entries({
          boxes: "Player boxes",
          ids: "Track IDs",
          lines: "Pitch lines",
          ball: "Ball",
        }).map(([key, label]) => (
          <label key={key}>
            <input
              type="checkbox"
              checked={s.options[key]}
              onChange={() => s.toggle(key)}
            />
            {label}
          </label>
        ))}
      </div>
      <div className="readout">
        <div className="between">
          <strong>
            {frame ? frame.people.length + " players" : "Players —"}
          </strong>
          <span>{frame?.ball ? "Ball detected" : "Ball unseen"}</span>
        </div>
        {s.focus ? (
          <div className="between">
            <span>
              Track {s.focus} ·{" "}
              {selected?.xy
                ? selected.xy.map((n) => n.toFixed(1)).join(", ") + " m"
                : selected
                  ? "Unmapped"
                  : "Out of view"}
            </span>
            <button title="Clear selection" onClick={() => s.pick(null)}>
              <X />
            </button>
          </div>
        ) : (
          <p>Select a player to trace their last six seconds.</p>
        )}
      </div>
      <p>
        Estimated positions on a 105 × 68 m pitch. IDs can change after
        overlaps, camera cuts and minute boundaries.
      </p>
      {data?.done && (
        <button className="btn" onClick={() => download(s, m)}>
          <Download />
          Export tracking data
        </button>
      )}
    </aside>
  );
}
