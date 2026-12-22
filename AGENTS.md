# AGENTS.md — PitchIQ (`football_video_analyser`)

Local web application for reviewing FC Clubs football gameplay from YouTube URLs or uploaded video files. Combines event tagging, local OpenCV event detection, optional Gemini video analysis, YOLO + homography player/pitch calibration, player heatmaps, and calibrated pass refinement.

---

## Tech Stack & Environments

- **Node.js (ESM, `"type": "module"`)**: Express 5 server (`server.mjs`), Vite 8 dev/build, React 19, `lucide-react`, plain CSS (`client/style.css`), Vitest + Testing Library (`jsdom`).
- **Two separate Python virtual environments** (do not mix their dependencies):
  1. **`.venv/bin/python`** (`requirements.txt`): `opencv-python-headless`, `numpy`, `yt-dlp`. Used by `server.mjs` for YouTube downloads and `detect.py`.
  2. **`.vision/bin/python`** (`requirements-vision.txt`): `torch`, `torchvision`, `ultralytics`, `opencv-python`, `scipy`, `numpy`, `gdown`. Used by `preview.mjs` (`vision.py`) and `server.mjs` (`passes.py`). Automatically selects Apple `mps` → `cuda` → `cpu`.
- **External binaries on `PATH`**: `ffmpeg` (with `libx264`), `ffprobe`, and optional `tesseract` (for top-right HUD player name OCR in `markers.py`).
- **Pretrained weights** (excluded from git): `models/player.pt`, `models/pitch.pt`, `models/ball.pt` (Roboflow Sports soccer YOLO checkpoints).

---

## Common Commands

```sh
# Development server (Express + Vite middleware on http://127.0.0.1:5173)
npm run dev

# Build production frontend to dist/
npm run build

# Production server (serves dist/ on http://127.0.0.1:5173)
npm start

# Run React/shared unit tests (Vitest) + Python scoreboard/window tests (detect.py)
npm test

# Run Python vision, calibration, tracker, marker, and player stats unit tests
.vision/bin/python -m unittest test_vision test_stats
```

**Environment variables**:
- `PORT` — server port (default `5173`; always bound to `127.0.0.1`)
- `MATCH_DIR` — storage directory for matches and cached previews (default `private/matches`)
- `GEMINI_MODEL` — Gemini model for optional cloud video analysis (default `gemini-helium`)

---

## Repository Structure

### Backend (Node ESM)
- `server.mjs` — Express app, loopback + origin check, match CRUD, single-job analysis queue (`jobs` Map), YouTube (`yt-dlp`) / upload ingestion, local OpenCV analysis (`detect.py`), optional Gemini Interactions API analysis, and pass scan orchestration (`passes.py`).
- `upload.mjs` — Streaming binary uploads (`POST /api/uploads`, `application/octet-stream` + `x-video-name`, 10-minute token TTL) and `ffprobe`/`ffmpeg` normalization (`prepareVideo`: copies H.264 `yuv420p` when unclipped, otherwise transcodes to ≤1080p H.264/AAC with `+faststart`).
- `preview.mjs` — Minute-window vision preview endpoints (`/api/preview/:id/:start`), single-worker concurrency lock, `.vision-v2-<start>` JSON caching, and `prepareTracking` used by pass refinement.

### Computer Vision & Analysis (Python)
- `detect.py` — 8 fps OpenCV heuristic detector (bright ball candidate tracking + light/dark kit proximity) running in 60 s windows with 5 s overlap. Proposes `Dribble`, `Pass`, `Tackle`, `Interception`, plus `Goal` / `Assist` from stable top-left scoreboard digit changes (`score_glyphs`, `goals`). Prints NDJSON progress and final `{events, frames}`.
- `vision.py` — 5 fps YOLO inference (`models/{player,pitch,ball}.pt`) over 1280×720 decoded frames, shirt classifier (`light`, `dark`, `gk`, `ref` dropped), Hungarian pitch-space `Tracker` (`scipy.optimize.linear_sum_assignment`), homography calibration, and Clubs overlay reading. Streams compact JSONL frames (`lines` included on frame 0).
- `calibration.py` — Defines the normalized `105 × 68` m pitch markings (`LINES`, 32-point `KEYS`). Validates YOLO keypoint RANSAC homography against a painted-line distance transform (`evidence`) and refines a 6-parameter wide-camera geometric model (`matrix`, `least_squares` with `soft_l1`). Returns `(H, method, score)` or `None` if score `< 4.4`.
- `markers.py` — 720p FC Clubs overlay parser: overhead coloured triangle matching (`PALETTE`, 10 non-white colours), keeper jersey colour (`cyan`/`violet`), gold star HUD-player badge detection, controller-icon overhead nameplate JPEG crop (`base64`), and optional Tesseract HUD OCR every 3 s.
- `passes.py` — Calibrated pass finder (`POST /api/matches/:id/passes`). Combines cached `.vision-v2-<minute>` tracking with 15 fps (`STRIDE = 3`) ball tracking (`detect.frame_data(..., ball_only=True)` + `detect.track`), projects ball pixels through interpolated `H` matrices, groups touches into possessions, checks straight-line flight (`4.5` m min, `8.5–40` m/s), and emits completed `Pass` events.
- `stats.py` — FC Clubs post-match player performance & rating engine (`POST /api/matches/:id/stats` and `mode: "performance"` import). Reuses `.vision-v2-<minute>` tracking + 15 fps ball tracking + confirmed `Goal`/`Assist` events to compute per-player 3.0–10.0 match ratings (with breakdown & MOTM), auto-inferred `keeperTeams`/attacking direction/positions, passing, dribbling, defending, shots, distance, top speed, sprints, pass maps, heatmaps, and team comparisons.
- `test_detect.py` / `test_vision.py` / `test_stats.py` — `unittest` suites for `detect.py` (run via `npm test`) and `calibration.py`/`vision.py`/`markers.py`/`stats.py` (run via `.vision/bin/python`).

### Frontend (`client/`, Vite root = `client`, build output = `dist/`)
- `client/shared.mjs` — **Shared by both `server.mjs` and client components** (must stay free of DOM and Node-only imports). Exports `types`, `videoId`, `format`, `parseTime`, `validateEvents`.
- `client/app.jsx` — Root `App`, library view, `Review` workspace (video player, keyboard shortcuts `Space`/`ArrowLeft`/`ArrowRight`, event timeline/feed, `Editor` modal, CSV/JSON export, original vs. current vs. refined passes switcher). Supports deep links: `?preview=<id>`, `?preview=<id>&view=performance`, `?preview=<id>&view=heatmaps`, `?preview=<id>&view=passes`.
- `client/Performance.jsx` & `client/statsUtils.mjs` — EA FC Clubs-style post-match Performance & Ratings view: All players vs. single-team (`Black team` / `White team`) scope switcher, team match comparison bar, MOTM spotlight, sortable multi-category squad table (`Summary`, `Passing`, `Dribbling`, `Defending`, `Physical`), player detail inspector (rating breakdown, heatmap/pass map toggle, inline rename, pass connections, clickable video moments), and CSV/JSON stats export.
- `client/Import.jsx` — YouTube link / drag-and-drop file upload importer, XHR upload progress, and `localStorage.pending` active-job restoration.
- `client/Calibration.jsx` — `useCalibration` hook (`requestAnimationFrame` playback sync + `interpolate` between 5 fps samples), 1280×720 SVG `Overlay`, `TacticalMap` (105×68 m pitch + 6 s selected-player trail), `CalibrationPanel`, and tracking JSON export.
- `client/Heatmaps.jsx` & `client/heat.mjs` — Marker-voted player aggregation (`windowPlayers`, `combineWindows`) for single minutes or full-video sequential scans, 2.5 m Gaussian density grid (`315 × 204`), Canvas rendering (`drawPitch`), single-card & 12-player PNG `teamSheet` export, and inline player renaming.
- `client/style.css` — Hand-written dark-theme CSS using custom properties (`--lime`, `--bg`, `--card`, `--line`, `--muted`).
- `client/app.test.jsx` — Vitest + Testing Library integration/unit tests (jsdom).

---

## HTTP API & Local Storage

### Endpoints (`server.mjs`, `upload.mjs`, `preview.mjs`)
- `GET /api/matches` — List saved matches sorted newest-first.
- `PUT /api/matches/:id` — Replace `m.events` (validated via `validateEvents`).
- `PUT /api/matches/:id/player` — Save or clear a display name in `m.playerNames[key]`.
- `POST /api/matches/:id/stats` — Start a background player performance & rating job (builds missing `.vision-v2-*` segments first, then runs `stats.py`; supports `{ force: true }` to recalculate).
- `POST /api/matches/:id/passes` — Start a background pass-refinement job (builds missing `.vision-v2-*` segments first, then runs `passes.py`).
- `PUT /api/matches/:id/passes` — Replace `m.passScan.events` (must all be `type: "Pass"`).
- `DELETE /api/matches/:id` — Abort active jobs/previews and delete JSON, MP4, and `.vision-*` files.
- `GET /api/media/:id` — Stream `<id>.mp4`.
- `POST /api/uploads` — Stream raw video file (`application/octet-stream`, `x-video-name` header) → `{ token }`.
- `POST /api/jobs` / `GET /api/jobs/:id` / `DELETE /api/jobs/:id` — Start, poll, or cancel an import/analysis job.
- `POST /api/preview/:id/:start` / `GET /api/preview/:id/:start?offset=N` / `DELETE /api/preview/:id/:start` — Start, stream/poll, or cancel a 60 s vision preview (`start` must be a multiple of `60`).

### Storage Layout (`private/matches/`)
- `<id>.json` — Match metadata & events (written atomically via `.tmp` + `rename`):
  - Core fields: `id`, `source` (YouTube ID or `null`), `title`, optional `name`, `created`, `start` (clip offset in source video, seconds), `duration`, `full`, `frames`, `mode` (`"local" | "performance" | "gemini" | "manual" | "reviewed"`), `events`, `original`.
  - Optional enrichment fields: `playerNames` (`{ [key]: name }`), `keeperTeams` (`{ cyan|violet: "dark"|"light" }`), `passScan` (`{ events, mapped }`), `playerStats` (`{ version, mapped, markedTeams, keeperTeams, attackDir, motmKey, lines, teams, players }`).
- `<id>.mp4` — Local H.264/AAC match video.
- `<id>.vision-v2-<start>` — Cached 60 s vision preview JSON (`{ start, fps: 5, lines, frames, done: true }`).

---

## Key Invariants & Conventions

- **Timestamps**: Stored `event.time` is always **clip-relative** (`0 <= time < m.duration`). Displayed/exported timestamps add `m.start`.
- **Event categories**: Fixed list in `client/shared.mjs`: `["Dribble", "Pass", "Tackle", "Interception", "Goal", "Assist"]`. Player ≤ 70 chars, note ≤ 300 chars.
- **Coordinate systems**:
  - Video viewport: `1280 × 720` pixels; player box is `[left, top, width, height]`; foot anchor is bottom-centre `(x + w/2, y + h)`.
  - Pitch map: `105 × 68` m from top-left.
  - Homography `H`: 9-element row-major matrix mapping **pitch metres → video pixels** (invert `H` to map pixels → pitch).
- **ID & key validation**:
  - Match ID: `/^[a-z0-9-]{1,50}$/`
  - Player key: `/^(dark|light|gk)-([a-z]{1,16}|[0-9]{1,8}-[0-9]{1,6})$/` (e.g. `dark-yellow`, `gk-cyan`, `light-0-14`).
- **Security boundaries**:
  - `server.mjs` listens only on `127.0.0.1`, blocks non-loopback `req.hostname`, and enforces same-origin `Origin` on non-GET requests.
  - `vite.config.js` denies direct serving of `.env`, `private/`, `.venv/`, `.git/`. Preserve these guards.
  - CSV export in `client/app.jsx` escapes leading formula characters (`= + @ - \t \r`).
- **Concurrency limits**: Keep at most one active analysis/pass job (`jobs`) and one active `vision.py` worker (`preview.mjs`) to avoid exhausting CPU/GPU memory. Always propagate `AbortController.signal` to spawned subprocesses (killed via process group `-child.pid`).
- **Styling & UI**: Follow the existing compact vanilla CSS in `client/style.css` and `lucide-react` icons; do not add new CSS frameworks unless requested.
- **Verification before wrapping up**:
  - Run `npm test` after any JS/React/shared/`detect.py` edits.
  - Run `.vision/bin/python -m unittest test_vision` after any `vision.py`/`calibration.py`/`markers.py` edits.
  - Run `npm run build` if frontend files changed and `dist/` needs to stay up to date for `npm start`.
