import { Overlay, CalibrationPanel, useCalibration } from "./Calibration";
import { Heatmaps } from "./Heatmaps";
import { Performance } from "./Performance";
import { Import } from "./Import";
import React, { useState, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter";
import "@fontsource-variable/space-grotesk";
import {
  Activity,
  Flame,
  Library,
  Plus,
  Download,
  Clock3,
  ChevronDown,
  ChevronRight,
  ArrowUpRight,
  Play,
  Pause,
  Maximize,
  Minimize,
  Volume2,
  VolumeX,
  RotateCcw,
  RotateCw,
  ShieldCheck,
  Handshake,
  Shuffle,
  Route,
  Filter,
  Trash2,
  X,
  Check,
  LoaderCircle,
  Film,
  ListVideo,
  Pencil,
  ScanLine,
  FileSpreadsheet,
  FileJson,
  ArrowLeftRight,
  Trophy,
} from "lucide-react";
import { format, parseTime, types } from "./shared.mjs";
import "./style.css";

const palette = [
  "#c1f75d",
  "#67afff",
  "#ffa659",
  "#c495ff",
  "#fc738e",
  "#51e2ce",
];
function Ball() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="round"
    >
      <circle cx="12" cy="12" r="9.7" />
      <path d="M12 7.3 16.6 10.6 14.8 16H9.2L7.4 10.6ZM12 7.3V4L9 2.9M12 4l3-1.1M7.4 10.6l-3.2-1L3.8 7M4.2 9.6l-2 2.7M9.2 16l-2.1 2.7-2.8-.6M7.1 18.7l1.6 2.6M14.8 16l2.1 2.7 2.8-.6M16.9 18.7l-1.6 2.6M16.6 10.6l3.2-1 .4-2.6M19.8 9.6l2 2.7" />
    </svg>
  );
}
function Pass() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="5" cy="18.5" r="2.5" />
      <path d="m9 15 11-11m-8 0h8v8" />
    </svg>
  );
}
const icons = [Route, Pass, ShieldCheck, Shuffle, Ball, Handshake];
function Symbol({ type }) {
  let i = types.indexOf(type),
    Icon = icons[i];
  return (
    <span className="symbol" style={{ "--c": palette[i] }}>
      <Icon />
    </span>
  );
}
const sourceName = {
  local: "Local estimates",
  performance: "Full player stats",
  reviewed: "Reviewed",
  gemini: "Gemini estimates",
  manual: "Manual review",
};
const yt = (id) => "https://www.youtube.com/watch?v=" + id;
const url = (m) => "/api/media/" + m.id;
async function api(path, method = "GET", body) {
  const r = await fetch("/api/" + path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await r.json();
  if (!r.ok) throw Error(data.error || "Unable to complete request.");
  return data;
}
function Modal({ title, close, children }) {
  const el = useRef();
  useEffect(() => {
    el.current.showModal();
    return () => el.current?.close();
  }, []);
  return (
    <dialog
      ref={el}
      onCancel={(e) => {
        e.preventDefault();
        close?.();
      }}
      onClick={(e) => {
        if (e.target === el.current) close?.();
      }}
    >
      <div className="dialog">
        <div className="between">
          <h2>{title}</h2>
          {close && (
            <button aria-label="Close" onClick={close}>
              <X />
            </button>
          )}
        </div>
        {children}
      </div>
    </dialog>
  );
}
function Editor({ match: m, item, time, close, save, passesOnly }) {
  const [error, err] = useState(""),
    [busy, setBusy] = useState(false);
  async function submit(e, remove = false) {
    e.preventDefault();
    let events = m.events.filter((ev) => ev !== item);
    if (!remove) {
      const { timestamp, ...data } = Object.fromEntries(new FormData(e.target));
      const t =
        item && format(m.start + item.time) === timestamp
          ? item.time
          : parseTime(timestamp) - m.start;
      if (!Number.isFinite(t) || t < 0 || t >= m.duration)
        return err("Choose a timestamp inside the video range.");
      events.push({ ...data, time: t });
    }
    setBusy(true);
    try {
      await save(events);
      close();
    } catch (e) {
      err(e.message);
      setBusy(false);
    }
  }
  return (
    <Modal title={item ? "Edit event" : "Add event"} close={close}>
      <form onSubmit={submit}>
        <div className="pair">
          <label>
            Event
            <select name="type" defaultValue={item?.type || "Pass"}>
              {(passesOnly ? ["Pass"] : types).map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
          <label>
            Video time
            <input
              name="timestamp"
              required
              defaultValue={format(
                m.start + (item?.time ?? Math.min(time, m.duration - 0.01)),
              )}
            />
          </label>
        </div>
        <label>
          Player or team
          <input
            name="player"
            placeholder="Name or kit colour"
            maxLength="70"
            defaultValue={item?.player}
          />
        </label>
        <label>
          Notes
          <textarea
            name="note"
            maxLength="300"
            defaultValue={item?.note}
            placeholder="Describe the play"
          />
        </label>
        {error && <p role="alert">{error}</p>}
        <div className="between">
          {item ? (
            <button
              disabled={busy}
              className="danger"
              type="button"
              onClick={(e) => submit(e, true)}
            >
              <Trash2 /> Delete event
            </button>
          ) : (
            <span />
          )}
          <button disabled={busy} className="btn primary">
            <Check />
            Save event
          </button>
        </div>
      </form>
    </Modal>
  );
}
function exportData(m, events, kind) {
  const csv = kind === "csv";
  const escape = (v) =>
    '"' +
    String(v)
      .replace(/^[=+@\-\t\r]/, "'$&")
      .replaceAll('"', '""') +
    '"';
  const rows = events.map((e) => ({
    timestamp: format(m.start + e.time),
    seconds: +(m.start + e.time).toFixed(3),
    event: e.type,
    player: e.player,
    notes: e.note,
    url: m.source
      ? yt(m.source) + "&t=" + Math.floor(m.start + e.time)
      : m.title,
  }));
  const content = csv
    ? [
        "Timestamp,Seconds,Event,Player,Notes,Source",
        ...rows.map((row) => Object.values(row).map(escape).join(",")),
      ].join("\r\n")
    : JSON.stringify(
        {
          match: m.title,
          start: m.start,
          duration: m.duration,
          fullVideo: !!m.full,
          sampledFrames: m.frames,
          events: rows,
        },
        null,
        2,
      );
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([content], { type: csv ? "text/csv" : "application/json" }),
  );
  a.download = (m.source || m.title) + "-" + m.start + "." + kind;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function Review({ m, update, rename, reload, initialView }) {
  const [perf, setPerf] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    return (
      initialView === "performance" ||
      (params.get("preview") === m.id && params.get("view") === "performance")
    );
  });
  const [refined, setRefined] = useState(
    () =>
      !!m.passScan &&
      new URLSearchParams(window.location.search).get("view") === "passes",
  );
  const [scan, setScan] = useState(null),
    [scanError, failScan] = useState("");
  const showPasses = () => {
    setRefined(true);
    setRaw(false);
    select("Pass");
    setMenu("");
  };
  const runPassScan = async () => {
    if (m.passScan) return showPasses();
    setScan({ stage: "Preparing local models" });
    failScan("");
    try {
      const job = await api("matches/" + m.id + "/passes", "POST", {});
      setScan(job);
    } catch (e) {
      setScan(null);
      failScan(e.message);
    }
  };
  useEffect(() => {
    if (!scan?.id) return;
    let stopped = false,
      timer;
    async function poll() {
      try {
        const data = await api("jobs/" + scan.id);
        if (stopped) return;
        if (data.error) throw Error(data.error);
        if (data.done) {
          await reload();
          if (!stopped) {
            setScan(null);
            showPasses();
          }
          return;
        }
        setScan(data);
        timer = setTimeout(poll, 1200);
      } catch (e) {
        if (!stopped) {
          setScan(null);
          failScan(e.message);
        }
      }
    }
    poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [scan?.id]);
  const [heat, setHeat] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get("preview") === m.id && params.get("view") === "heatmaps";
  });
  const v = useRef(),
    wrap = useRef(),
    list = useRef();
  const [now, setTime] = useState(0),
    [playing, play] = useState(false),
    [muted, mute] = useState(false),
    [speed, rate] = useState(1),
    [filter, select] = useState(""),
    [edit, editor] = useState(null),
    [menu, setMenu] = useState(""),
    [raw, setRaw] = useState(false),
    [full, fullscreen] = useState(false),
    [bad, fail] = useState(false);
  const calibration = useCalibration({ api, m, now, v, playing, seek });
  const events = raw
      ? m.original
      : refined && m.passScan
        ? [
            ...m.events.filter((e) => e.type !== "Pass"),
            ...m.passScan.events,
          ].sort((a, b) => a.time - b.time)
        : m.events,
    visible = events.filter((e) => !filter || e.type === filter);
  const selected = visible.findLast((e) => e.time <= now + 0.04);
  const toggle = () =>
    v.current.paused ? v.current.play().catch(() => {}) : v.current.pause();
  function seek(t) {
    v.current.currentTime = Math.min(Math.max(t, 0), m.duration);
    setTime(v.current.currentTime);
  }
  function jump(t) {
    seek(refined ? Math.max(0, t - 1) : t);
    v.current.play().catch(() => {});
  }
  function open(item) {
    v.current.pause();
    editor({ item });
  }
  useEffect(() => {
    const key = (e) => {
      if (
        heat ||
        perf ||
        edit ||
        document.querySelector("dialog") ||
        ["BUTTON", "INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName)
      )
        return;
      if (e.code === "Space") {
        e.preventDefault();
        toggle();
      }
      if (e.key === "ArrowRight") seek(v.current.currentTime + 5);
      if (e.key === "ArrowLeft") seek(v.current.currentTime - 5);
    };
    const fs = () => fullscreen(!!document.fullscreenElement);
    document.addEventListener("keydown", key);
    document.addEventListener("fullscreenchange", fs);
    return () => {
      document.removeEventListener("keydown", key);
      document.removeEventListener("fullscreenchange", fs);
    };
  }, [edit, heat, perf]);
  useEffect(() => {
    if (!list.current) return;
    const parent = list.current,
      el = parent.querySelector(".selected");
    if (!el) {
      parent.scrollTop = 0;
      return;
    }
    if (
      el.offsetTop < parent.scrollTop ||
      el.offsetTop + el.offsetHeight > parent.scrollTop + parent.clientHeight
    )
      parent.scrollTop = el.offsetTop - 5;
  }, [selected, calibration.enabled]);
  useEffect(() => {
    const close = () => setMenu("");
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, []);
  const dropdown = (name) => (e) => {
    e.stopPropagation();
    setMenu(menu === name ? "" : name);
  };
  const stamp = (t) => format(m.start + t);
  const pct = (t) => (100 * t) / m.duration + "%";
  return (
    <>
      <section className="intro between">
        <div>
          <div className="row">
            <h1>{m.name || m.title}</h1>
            <button className="status" onClick={dropdown("mode")}>
              <i />
              {raw
                ? "Original tags"
                : refined
                  ? "Refined passes"
                  : sourceName[m.mode]}
              <ChevronDown />
            </button>
            {menu === "mode" && (
              <div className="popup mode">
                <button
                  onClick={() => {
                    setRaw(false);
                    setRefined(false);
                  }}
                >
                  {m.mode === "reviewed" ? "Reviewed events" : "Current events"}
                  {!raw && !refined && <Check />}
                </button>
                {m.passScan && (
                  <button onClick={showPasses}>
                    Refined passes {refined && <Check />}
                  </button>
                )}
                <button
                  onClick={() => {
                    setRaw(true);
                    setRefined(false);
                  }}
                >
                  Original tags {raw && <Check />}
                </button>
                <p>
                  Automatic tags can miss quick touches and confuse challenges.
                  Check the footage before using the totals.{" "}
                  {m.frames && (
                    <span>
                      Local scan covered {m.frames.toLocaleString()} frames at 8
                      fps.
                    </span>
                  )}
                </p>
              </div>
            )}
          </div>
          <div className="meta">
            {m.source ? (
              <a
                href={yt(m.source) + "&t=" + m.start}
                target="_blank"
                rel="noreferrer"
              >
                <svg viewBox="0 0 24 18" width="18" height="14">
                  <rect width="24" height="17" y=".5" rx="5" fill="#ff4044" />
                  <path d="M10 5v8l7-4z" fill="white" />
                </svg>
                {m.name ? m.title : "YouTube"} <ArrowUpRight />
              </a>
            ) : (
              <span>
                <Film />
                Uploaded video
              </span>
            )}
            <b />
            <span>
              <Clock3 />
              {m.full ? "Full video · " : ""}
              {stamp(0)} – {stamp(m.duration)}
            </span>
          </div>
        </div>
        <div className="anchor">
          <button
            className="btn"
            aria-label="Export"
            onClick={dropdown("export")}
          >
            <Download />
            Export <ChevronDown size={14} />
          </button>
          {menu === "export" && (
            <div className="popup">
              <button onClick={() => exportData(m, events, "csv")}>
                <FileSpreadsheet />
                All events · CSV
              </button>
              <button onClick={() => exportData(m, events, "json")}>
                <FileJson />
                All events · JSON
              </button>
            </div>
          )}
        </div>
      </section>
      <div className="reviewTabs">
        <button
          aria-pressed={!calibration.enabled && !perf}
          onClick={() => {
            setPerf(false);
            setHeat(false);
            calibration.close();
          }}
        >
          <ListVideo />
          Match events
        </button>
        <button
          aria-pressed={perf}
          onClick={() => {
            v.current.pause();
            setHeat(false);
            calibration.close();
            setPerf(true);
          }}
        >
          <Trophy />
          Performance &amp; ratings
        </button>
        <button
          aria-pressed={calibration.enabled && !heat && !perf}
          onClick={() => {
            setPerf(false);
            setHeat(false);
            if (!calibration.enabled) calibration.open();
          }}
        >
          <Activity />
          Detection &amp; calibration
        </button>
        <button
          aria-pressed={heat}
          onClick={() => {
            v.current.pause();
            setPerf(false);
            if (!calibration.enabled) calibration.open();
            setHeat(true);
          }}
        >
          <Flame />
          Player heatmaps
        </button>
      </div>
      {!calibration.enabled && !perf && (
        <section className="panel passTools between">
          <div>
            <strong>
              {scan?.stage || (refined ? "Refined passes" : "Pass detection")}
            </strong>
            {scan ? (
              <progress
                aria-label="Pass scan progress"
                value={scan.progress || 0}
                max="1"
              />
            ) : (
              <p>
                {refined
                  ? "Likely completions only. Review the receiver and estimated distance. Playback starts one second early. Edits to passes stay in this view."
                  : m.passScan
                    ? "Compare the saved tags with a scan of player contacts and ball movement."
                    : "Check player contacts and ball movement across this recording. The local scan can take several minutes and keeps your current tags."}
              </p>
            )}
            {scanError && <p role="alert">{scanError}</p>}
          </div>
          {scan ? (
            <button
              className="btn"
              disabled={!scan.id}
              onClick={() =>
                api("jobs/" + scan.id, "DELETE").catch((e) =>
                  failScan(e.message),
                )
              }
            >
              Cancel
            </button>
          ) : refined ? (
            <button
              className="btn"
              onClick={() => {
                setRefined(false);
                select("");
              }}
            >
              Back to saved tags
            </button>
          ) : (
            <button className="btn" onClick={runPassScan}>
              <ScanLine />
              {m.passScan ? "Show refined passes" : "Refine passes"}
            </button>
          )}
        </section>
      )}
      {perf && (
        <Performance
          m={m}
          api={api}
          reload={reload}
          rename={rename}
          onJumpVideo={(time) => {
            setPerf(false);
            setHeat(false);
            calibration.close();
            seek(Math.max(0, time - 1));
            v.current?.play().catch(() => {});
            requestAnimationFrame(() =>
              wrap.current?.scrollIntoView?.({ block: "nearest" }),
            );
          }}
          onInspectTrack={({ id, time }) => {
            setPerf(false);
            setHeat(false);
            if (
              !calibration.enabled ||
              time < calibration.start ||
              time >= calibration.end
            )
              calibration.open(time);
            seek(time);
            calibration.highlight(id);
            requestAnimationFrame(() =>
              wrap.current?.scrollIntoView?.({ block: "nearest" }),
            );
          }}
        />
      )}
      {heat && (
        <Heatmaps
          state={calibration}
          m={m}
          rename={rename}
          inspect={({ id, time }) => {
            setHeat(false);
            if (time < calibration.start || time >= calibration.end)
              calibration.open(time);
            seek(time);
            calibration.highlight(id);
            requestAnimationFrame(() =>
              wrap.current?.scrollIntoView?.({ block: "nearest" }),
            );
          }}
        />
      )}
      <div
        className="layout"
        style={heat || perf ? { display: "none" } : undefined}
      >
        <div className="left">
          <section className="player" ref={wrap}>
            <video
              src={url(m)}
              playsInline
              ref={v}
              muted={muted}
              onError={() => fail(true)}
              onClick={toggle}
              onPlay={() => play(true)}
              onPause={() => play(false)}
              onTimeUpdate={(e) => setTime(e.target.currentTime)}
              onLoadedMetadata={() => seek(0)}
            />
            {calibration.enabled && <Overlay state={calibration} />}
            {bad && (
              <p className="mediaError">Could not play the saved video.</p>
            )}
            <div className="controls">
              <input
                aria-label="Seek video"
                type="range"
                min="0"
                max={m.duration}
                value={now}
                step=".01"
                onChange={(e) => seek(+e.target.value)}
                style={{ "--value": pct(now) }}
              />
              <div className="between">
                <div className="row">
                  <button onClick={toggle} title={playing ? "Pause" : "Play"}>
                    {playing ? (
                      <Pause fill="currentColor" />
                    ) : (
                      <Play fill="currentColor" />
                    )}
                  </button>
                  {[-5, 5].map((d, i) => (
                    <button
                      key={d}
                      className="skip"
                      title={(i ? "Forward" : "Back") + " 5 seconds"}
                      onClick={() => seek(now + d)}
                    >
                      {i ? <RotateCw /> : <RotateCcw />}
                      <small>5</small>
                    </button>
                  ))}
                  <button
                    title={muted ? "Unmute" : "Mute"}
                    onClick={() => mute(!muted)}
                  >
                    {muted ? <VolumeX /> : <Volume2 />}
                  </button>
                  <span className="time">
                    {stamp(now)} <em>/</em> {stamp(m.duration)}
                  </span>
                </div>
                <div className="row">
                  <div className="anchor">
                    <button
                      className="speed"
                      onClick={dropdown("speed")}
                      title="Playback speed"
                    >
                      {speed}×
                    </button>
                    {menu === "speed" && (
                      <div className="popup rates">
                        {[0.25, 0.5, 0.75, 1, 1.25, 1.5, 2].map((s) => (
                          <button
                            key={s}
                            onClick={() => {
                              v.current.playbackRate = s;
                              rate(s);
                            }}
                          >
                            {s}× {speed === s && <Check />}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <button
                    title="Fullscreen"
                    onClick={() =>
                      full
                        ? document.exitFullscreen()
                        : wrap.current.requestFullscreen()
                    }
                  >
                    {full ? <Minimize /> : <Maximize />}
                  </button>
                </div>
              </div>
            </div>
          </section>
          <section className="panel overview">
            <div className="between">
              <h2>Event breakdown</h2>
              {filter ? (
                <button className="muted" onClick={() => select("")}>
                  Clear filter
                </button>
              ) : (
                <span className="muted">{events.length} events</span>
              )}
            </div>
            <div className="stats">
              {types.map((t, i) => (
                <button
                  key={t}
                  style={{ "--c": palette[i] }}
                  className={filter === t ? "active" : ""}
                  onClick={() => select(filter === t ? "" : t)}
                  title={"Filter by " + t.toLowerCase()}
                >
                  <span>
                    <Symbol type={t} />
                    <strong>{events.filter((e) => e.type === t).length}</strong>
                  </span>
                  {t + (t === "Pass" ? "es" : "s")}
                </button>
              ))}
            </div>
            <div
              className="ruler"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                seek((m.duration * (e.clientX - r.left)) / r.width);
              }}
            >
              {visible.map((e, i) => (
                <button
                  style={{
                    left: pct(e.time),
                    background: palette[types.indexOf(e.type)],
                  }}
                  title={stamp(e.time) + " " + e.type}
                  key={i}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    jump(e.time);
                  }}
                />
              ))}
              <div style={{ left: pct(now) }} />
            </div>
            <div className="between ticks">
              {Array.from({ length: 7 }, (_, i) => (
                <span key={i}>{stamp((m.duration * i) / 6)}</span>
              ))}
            </div>
          </section>
        </div>
        {calibration.enabled ? (
          <CalibrationPanel state={calibration} m={m} seek={seek} />
        ) : (
          <aside className="panel">
            <div className="between feedHeader">
              <h2>
                Event feed <small>{visible.length}</small>
              </h2>
              <div className="anchor">
                <button className="filter" onClick={dropdown("filter")}>
                  <Filter />
                  {filter || "All events"}
                  <ChevronDown />
                </button>
                {menu === "filter" && (
                  <div className="popup">
                    {["", ...types].map((t) => (
                      <button key={t} onClick={() => select(t)}>
                        {t || "All events"}
                        {t === filter && <Check />}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
            <div className="scroll">
              <div className="feed" ref={list}>
                {visible.map((e, i) => (
                  <div
                    key={i}
                    className={"entry " + (e === selected ? "selected" : "")}
                  >
                    <button
                      className="event"
                      title={[e.player, e.note].filter(Boolean).join(" · ")}
                      onClick={() => jump(e.time)}
                    >
                      <Symbol type={e.type} />
                      <span className="desc">
                        <strong>{e.type}</strong>
                        {e.player && <small>{e.player}</small>}
                        <span>{e.note || e.player || "Manual tag"}</span>
                      </span>
                      <time>{stamp(e.time)}</time>
                    </button>
                    {!raw && (
                      <button
                        className="edit"
                        title="Edit event"
                        onClick={() => open(e)}
                      >
                        <Pencil />
                      </button>
                    )}
                  </div>
                ))}
                {!visible.length && (
                  <div className="empty">
                    <ListVideo />
                    <h3>
                      No{" "}
                      {filter
                        ? filter.toLowerCase() +
                          (filter === "Pass" ? "es" : "s")
                        : "events"}{" "}
                      here
                    </h3>
                    <p>
                      {filter
                        ? "Try another filter or add a tag."
                        : "Add an event at the current video time."}
                    </p>
                    {filter && (
                      <button onClick={() => select("")}>
                        Show all events
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
            <div className="add">
              <button
                className="btn"
                onClick={() => (raw ? setRaw(false) : open(null))}
              >
                {raw ? (
                  <>
                    <ArrowLeftRight />
                    Back to review
                  </>
                ) : (
                  <>
                    <Plus />
                    Add event
                  </>
                )}
              </button>
            </div>
          </aside>
        )}
      </div>
      {edit && (
        <Editor
          item={edit.item}
          time={now}
          passesOnly={refined && (!edit.item || edit.item.type === "Pass")}
          match={
            refined && (!edit.item || edit.item.type === "Pass")
              ? { ...m, events: m.passScan.events }
              : m
          }
          save={async (events) => {
            const passEdit =
              refined && (!edit.item || edit.item.type === "Pass");
            await update(events, passEdit);
            select(passEdit ? "Pass" : "");
          }}
          close={() => editor(null)}
        />
      )}
    </>
  );
}
export function App() {
  const initialPreview = new URLSearchParams(window.location.search).get(
    "preview",
  );
  const [matches, set] = useState([]),
    [id, pick] = useState(initialPreview),
    [openView, setOpenView] = useState(null),
    [library, show] = useState(false),
    [add, setAdd] = useState(!initialPreview || !!localStorage.pending),
    [busy, setBusy] = useState(!!localStorage.pending),
    [error, err] = useState(""),
    [remove, ask] = useState(null);
  const current = matches.find((m) => m.id === id) || (!id && matches[0]);
  const load = () =>
    api("matches")
      .then(set)
      .catch((e) => err(e.message));
  useEffect(() => {
    load();
  }, []);
  const choose = (id, view = null) => {
    if (initialPreview)
      window.history.replaceState(null, "", window.location.pathname);
    setOpenView(view);
    pick(id);
    show(false);
    setAdd(false);
  };
  const newMatch = () => {
    if (initialPreview)
      window.history.replaceState(null, "", window.location.pathname);
    setOpenView(null);
    show(false);
    setAdd(true);
  };
  return (
    <>
      <header>
        <div className="shell between">
          <div className="row">
            <button className="logo" disabled={busy} onClick={newMatch}>
              <img src="/mark.svg" />
              PitchIQ
            </button>
            <nav>
              <button
                className={library ? "" : "on"}
                disabled={busy}
                onClick={() => {
                  show(false);
                  if (!current) setAdd(true);
                }}
              >
                <Activity />
                Analysis
              </button>
              <button
                className={library ? "on" : ""}
                disabled={busy}
                onClick={() => show(true)}
              >
                <Library />
                Library
              </button>
            </nav>
          </div>
          {add && !library ? (
            <span className="localLabel">Local workspace</span>
          ) : (
            <button className="btn primary" onClick={newMatch}>
              <Plus />
              New analysis
            </button>
          )}
        </div>
      </header>
      <main className="shell">
        {error && <p role="alert">{error}</p>}
        {!library && (add || !current) ? (
          <Import
            api={api}
            latest={matches[0]}
            choose={choose}
            busy={setBusy}
            done={async (id, mode) => {
              await load();
              choose(id, mode === "performance" ? "performance" : null);
            }}
          />
        ) : library ? (
          <section className="library">
            <h1>Match library</h1>
            {!matches.length ? (
              <div className="panel empty">
                <Film />
                <h2>Analyse a Clubs match</h2>
                <p>Paste a YouTube link or upload a recording.</p>
                <button className="btn primary" onClick={newMatch}>
                  <Plus />
                  New analysis
                </button>
              </div>
            ) : (
              matches.map((m) => (
                <div key={m.id} className="panel saved">
                  <button onClick={() => choose(m.id)}>
                    <Film />
                    <span>
                      <strong>{m.name || m.title}</strong>
                      <p>
                        {sourceName[m.mode]} · {format(m.start)} –{" "}
                        {format(m.start + m.duration)} · {m.events.length}{" "}
                        events
                      </p>
                    </span>
                    <ChevronRight />
                  </button>
                  <button title="Delete match" onClick={() => ask(m)}>
                    <Trash2 />
                  </button>
                </div>
              ))
            )}
          </section>
        ) : (
          <Review
            key={current.id}
            m={current}
            initialView={openView}
            rename={async (key, name) => {
              const result = await api(
                "matches/" + current.id + "/player",
                "PUT",
                { key, name },
              );
              set((list) =>
                list.map((m) => (m.id === current.id ? result : m)),
              );
            }}
            reload={load}
            update={async (events, passEdit) => {
              const result = await api(
                "matches/" + current.id + (passEdit ? "/passes" : ""),
                "PUT",
                {
                  events,
                },
              );
              set(matches.map((m) => (m === current ? result : m)));
            }}
          />
        )}
      </main>
      {remove && (
        <Modal title="Delete match?" close={() => ask(null)}>
          <p>
            This removes the saved video and events for {remove.title} from this
            computer.
          </p>
          <div className="between">
            <button className="btn" onClick={() => ask(null)}>
              Cancel
            </button>
            <button
              className="btn danger"
              onClick={async () => {
                await api("matches/" + remove.id, "DELETE");
                ask(null);
                load();
              }}
            >
              Delete match
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
if (document.getElementById("root"))
  createRoot(document.getElementById("root")).render(<App />);
