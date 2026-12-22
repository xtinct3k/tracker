import React, { useRef, useState, useEffect } from "react";
import {
  Upload,
  Link2,
  Film,
  LoaderCircle,
  ScanLine,
  Play,
  ChevronRight,
} from "lucide-react";
import { format, parseTime, videoId } from "./shared.mjs";

function upload(file, handle, report) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    handle.current = xhr;
    xhr.open("POST", "/api/uploads");
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.setRequestHeader("x-video-name", encodeURIComponent(file.name));
    xhr.responseType = "json";
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) report(e.loaded / e.total);
    };
    xhr.onload = () =>
      xhr.response?.token
        ? resolve(xhr.response.token)
        : reject(Error(xhr.response?.error || "Upload failed."));
    xhr.onerror = () => reject(Error("Upload interrupted. Please try again."));
    xhr.onabort = () => reject(Error("Upload cancelled."));
    xhr.onloadend = () => {
      handle.current = null;
    };
    xhr.send(file);
  });
}

export function Import({ api, done, latest, choose, busy }) {
  const [range, setRange] = useState(false),
    [from, setFrom] = useState(""),
    [to, setTo] = useState(""),
    [mode, setMode] = useState("local"),
    [source, changeSource] = useState("youtube"),
    [file, setFile] = useState(null),
    [url, setUrl] = useState(""),
    [error, err] = useState(""),
    [job, setJob] = useState(() =>
      localStorage.pending ? { id: localStorage.pending } : null,
    );
  const transfer = useRef(null);
  useEffect(() => {
    if (!job?.id) return;
    let alive = true,
      timer;
    async function poll() {
      try {
        const j = await api("jobs/" + job.id);
        if (!alive) return;
        if (j.error) throw Error(j.error);
        if (j.done) {
          localStorage.removeItem("pending");
          busy(false);
          return done(j.id, j.mode || mode);
        }
        setJob(j);
        timer = setTimeout(poll, 900);
      } catch (e) {
        localStorage.removeItem("pending");
        setJob(null);
        busy(false);
        err(e.message);
      }
    }
    poll();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [job?.id]);
  const startAt = from.trim() ? parseTime(from.trim()) : 0;
  const endAt = parseTime(to.trim());
  const validTimes =
    Number.isSafeInteger(startAt) && Number.isSafeInteger(endAt);
  const rangeError = !range
    ? ""
    : !to.trim()
      ? "Enter an end time or select Full video."
      : !validTimes
        ? "Use MM:SS or HH:MM:SS for each time."
        : endAt <= startAt
          ? "End time must be later than start time."
          : "";

  function changeRange(enabled) {
    setRange(enabled);
    err("");
    if (!enabled) {
      setFrom("");
      setTo("");
    }
  }

  async function start(e) {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.currentTarget));
    try {
      if (source === "youtube") videoId(url);
      else if (!file?.size) throw Error("Choose a video file first.");
      if (rangeError) throw Error(rangeError);
      const start = range ? startAt : 0,
        end = range ? endAt : null;
      err("");
      busy(true);
      setJob({
        stage:
          source === "youtube" ? "Loading YouTube video" : "Importing file",
      });
      const input =
        source === "youtube"
          ? { url }
          : {
              token: await upload(file, transfer, (progress) =>
                setJob({ stage: "Importing file", progress, uploading: true }),
              ),
            };
      const j = await api("jobs", "POST", {
        ...input,
        start,
        end,
        mode,
        key: data.key,
      });
      localStorage.pending = j.id;
      setJob(j);
    } catch (e) {
      err(e.message);
      setJob(null);
      busy(false);
    }
  }
  return (
    <section className="importPage">
      <div className="importHeading">
        <h1>{job ? "Match analysis" : "Analyse a match"}</h1>
        <p>
          {job
            ? "Keep the local server running until your review is saved."
            : "Find dribbles, passes, tackles, interceptions, goals and assists in your football video."}
        </p>
      </div>
      <div className="importGrid">
        <section className="panel importer">
          {job ? (
            <div className="job">
              <LoaderCircle className="spin" />
              <h2>{job.stage || "Starting analysis"}</h2>
              <progress max="1" value={job.progress || undefined} />
              {job.progress > 0 ? (
                <p>
                  {Math.floor(job.progress * 100)}% complete{" "}
                  {job.elapsed > 0 && (
                    <>
                      {" "}
                      · {format(job.elapsed)} of {format(job.duration)}
                    </>
                  )}
                </p>
              ) : (
                <p>Long videos may take several minutes.</p>
              )}
              <button
                disabled={!job.id && !job.uploading}
                className="btn"
                onClick={() =>
                  job.id
                    ? api("jobs/" + job.id, "DELETE")
                    : transfer.current?.abort()
                }
              >
                Cancel analysis
              </button>
            </div>
          ) : (
            <form onSubmit={start}>
              <div className="seg sources">
                <button
                  aria-pressed={source === "youtube"}
                  type="button"
                  className={source === "youtube" ? "on" : ""}
                  onClick={() => {
                    changeSource("youtube");
                    err("");
                  }}
                >
                  <Link2 />
                  YouTube link
                </button>
                <button
                  aria-pressed={source === "file"}
                  type="button"
                  className={source === "file" ? "on" : ""}
                  onClick={() => {
                    changeSource("file");
                    err("");
                  }}
                >
                  <Upload />
                  Upload video
                </button>
              </div>
              {source === "youtube" ? (
                <label>
                  Video URL
                  <input
                    type="url"
                    name="url"
                    required
                    placeholder="https://www.youtube.com/watch?v=…"
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                  />
                </label>
              ) : (
                <label
                  className="drop"
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    setFile(e.dataTransfer.files[0]);
                  }}
                >
                  <input
                    type="file"
                    accept="video/*,.mkv,.avi,.mov,.m4v,.webm,.ts,.flv"
                    aria-label="Choose video file"
                    onChange={(e) => setFile(e.target.files[0])}
                  />
                  {file ? <Film /> : <Upload />}
                  <strong>
                    {file ? file.name : "Drop a video here or choose a file"}
                  </strong>
                  <span>
                    {file
                      ? (file.size / 1048576).toFixed(1) +
                        " MB · Choose another file"
                      : "MP4, MOV, MKV, WebM or AVI"}
                  </span>
                </label>
              )}
              <div className="field">
                Analysis range
                <div className="seg">
                  {["Full video", "Time range"].map((s, i) => (
                    <button
                      key={s}
                      type="button"
                      aria-pressed={Boolean(i) === range}
                      className={Boolean(i) === range ? "on" : ""}
                      onClick={() => changeRange(!!i)}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>
              <div className="timeFields">
                <div className="pair">
                  <label>
                    Start time
                    <input
                      name="from"
                      placeholder="00:00"
                      value={from}
                      aria-describedby="timeHint"
                      onChange={(e) => {
                        setFrom(e.target.value);
                        changeRange(!!(e.target.value.trim() || to.trim()));
                      }}
                    />
                  </label>
                  <label>
                    End time
                    <input
                      name="to"
                      placeholder="MM:SS"
                      value={to}
                      aria-describedby="timeHint"
                      onChange={(e) => {
                        setTo(e.target.value);
                        changeRange(!!(from.trim() || e.target.value.trim()));
                      }}
                    />
                  </label>
                </div>
                <p id="timeHint" aria-live="polite">
                  {range && !rangeError ? (
                    <strong>Clip duration · {format(endAt - startAt)}</strong>
                  ) : range ? (
                    "Use MM:SS or HH:MM:SS. Start time defaults to 00:00."
                  ) : (
                    "Leave both blank for the full video, or enter times in MM:SS or HH:MM:SS."
                  )}
                </p>
              </div>
              <label>
                Analysis method
                <select value={mode} onChange={(e) => setMode(e.target.value)}>
                  <option value="local">Local detection</option>
                  <option value="performance">
                    Full player stats &amp; ratings (FC Clubs)
                  </option>
                  <option value="gemini">Gemini video analysis</option>
                  <option value="manual">Manual tagging</option>
                </select>
              </label>
              {mode === "gemini" && (
                <label>
                  Gemini API key
                  <input
                    type="password"
                    required
                    name="key"
                    autoComplete="off"
                  />
                </label>
              )}
              <p>
                {mode === "gemini"
                  ? "Sends silent clips to Google Gemini. API charges may apply. Your key is used for this run only."
                  : mode === "performance"
                    ? "Runs locally with YOLO player tracking, pitch calibration, and ball tracking to produce FC Clubs-style player stats, ratings, MOTM, pass maps, and heatmaps for all players or a single team."
                    : mode === "local"
                      ? "Runs on this computer. Works best with wide FC Clubs gameplay, contrasting kits and a top-left scoreboard. Check the suggested events after analysis."
                      : "Import the recording and tag events while watching."}
              </p>
              {error && <p role="alert">{error}</p>}
              <button type="submit" className="btn primary">
                <ScanLine />
                {mode === "manual"
                  ? "Open video"
                  : "Analyse " + (range ? "time range" : "full video")}
              </button>
            </form>
          )}
        </section>
        {latest && (
          <section className="panel recent">
            <h2>Latest review</h2>
            <button
              className="preview"
              disabled={!!job}
              onClick={() => choose(latest.id)}
              aria-label="Open latest review"
            >
              <video
                preload="metadata"
                src={"/api/media/" + latest.id + "#t=0.3"}
                muted
                playsInline
              />
              <span>
                <Play fill="currentColor" />
              </span>
            </button>
            <div className="between">
              <div>
                <h2>{latest.name || latest.title}</h2>
                <p>
                  {format(latest.start)} –{" "}
                  {format(latest.start + latest.duration)} ·{" "}
                  {latest.events.length} events
                </p>
              </div>
              <button
                disabled={!!job}
                className="btn"
                onClick={() => choose(latest.id)}
              >
                Review <ChevronRight />
              </button>
            </div>
          </section>
        )}
      </div>
    </section>
  );
}
