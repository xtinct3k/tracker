import { existsSync } from "node:fs";
import { readFile, readdir, rm, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";

// Keep a single inference worker active to bound CPU/GPU memory. Segments
// are generated only when the user opens the preview for that video minute.
export function previewRoutes(app, dir, get, path, run) {
  const python = ".vision/bin/python";
  let active = null;
  const errors = new Map();
  function segment(value, m) {
    const start = Number(value);
    if (
      !Number.isSafeInteger(start) ||
      start % 60 ||
      start < 0 ||
      start >= m.duration
    )
      throw Error("Select a minute inside the video.");
    const length = Math.min(60, m.duration - start);
    return {
      file: path(m.id, ".vision-v3-" + start),
      legacy: path(m.id, ".vision-v2-" + start),
      kits: path(m.id, ".kits.json"),
      start,
      length,
    };
  }
  async function generate(job, m) {
    const { file, start, length, kits, controller } = job;
    try {
      await run(
        python,
        ["vision.py", path(m.id, ".mp4"), String(start), String(length), kits],
        controller.signal,
        (line) => {
          if (!line.startsWith("{")) return;
          try {
            const { lines, kits: kitMeta, ...frame } = JSON.parse(line);
            if (!Array.isArray(frame.people)) return;
            if (lines) job.lines = lines;
            if (kitMeta) job.kits = kitMeta;
            job.frames.push(frame);
            job.onFrame?.(job.frames.length);
          } catch {
            job.invalid = true;
          }
        },
      );
      controller.signal.throwIfAborted();
      if (
        job.invalid ||
        !job.lines ||
        job.frames.length < Math.floor(length * 5)
      )
        throw Error("Could not decode the complete preview.");
      const data = {
        start,
        fps: 5,
        lines: job.lines,
        ...(job.kits ? { kits: job.kits } : {}),
        frames: job.frames,
        done: true,
      };
      await writeFile(file + ".tmp", JSON.stringify(data));
      controller.signal.throwIfAborted();
      await rename(file + ".tmp", file);
    } catch (e) {
      if (!controller.signal.aborted) {
        console.error("Preview:", e.message);
        errors.set(
          file,
          "Preview failed. Check the local models, Python environment and video file, then retry.",
        );
      }
      await rm(file + ".tmp", { force: true });
    } finally {
      if (active === job) active = null;
    }
  }
  app.post("/api/preview/:id/:start", async (req, res) => {
    const m = await get(req.params.id);
    const config = segment(req.params.start, m);
    if (existsSync(config.file) || active?.file === config.file)
      return res.json({ ok: true });
    if (active)
      throw Error(
        "Another preview is running. Wait for it to finish or cancel it from its review.",
      );
    if (
      ![python, "models/player.pt", "models/ball.pt", "models/pitch.pt"].every(
        (p) => existsSync(p),
      )
    )
      throw Error(
        "Local models are missing. Run the preview setup in README.md.",
      );
    errors.delete(config.file);
    active = { ...config, frames: [], controller: new AbortController() };
    generate(active, m);
    res.json({ ok: true });
  });
  app.get("/api/preview/:id/:start", async (req, res) => {
    const { file, start, length } = segment(
      req.params.start,
      await get(req.params.id),
    );
    const offset = Number(req.query.offset || 0);
    if (!Number.isInteger(offset) || offset < 0 || offset > 300)
      throw Error("Invalid frame offset.");
    if (existsSync(file)) {
      const data = JSON.parse(await readFile(file, "utf8"));
      data.frames = data.frames.slice(offset);
      if (offset) delete data.lines;
      return res.json(data);
    }
    if (errors.has(file)) throw Error(errors.get(file));
    if (active?.file !== file) return res.json({ idle: true });
    res.json({
      start,
      fps: 5,
      done: false,
      lines: offset ? undefined : active.lines,
      kits: offset ? undefined : active.kits,
      frames: active.frames.slice(offset),
      total: Math.ceil(length * 5),
    });
  });
  app.delete("/api/preview/:id/:start", async (req, res) => {
    const { file } = segment(req.params.start, await get(req.params.id));
    if (active?.file === file) active.controller.abort();
    res.json({ ok: true });
  });
  async function prepareTracking(m, job, fromProgress = 0, toProgress = 0.85) {
    const span = toProgress - fromProgress;
    for (let start = 0; start < m.duration; start += 60) {
      job.controller.signal.throwIfAborted();
      const config = segment(start, m);
      if (existsSync(config.file)) continue;
      if (active)
        throw Error(
          "Another scan is running. Wait for it to finish and try again.",
        );
      if (
        ![
          python,
          "models/player.pt",
          "models/ball.pt",
          "models/pitch.pt",
        ].every((p) => existsSync(p))
      )
        throw Error(
          "Install the local preview models using README.md before running player tracking.",
        );
      errors.delete(config.file);
      active = {
        ...config,
        frames: [],
        controller: job.controller,
        onFrame: (n) => {
          job.progress = Math.min(
            toProgress,
            fromProgress + (span * (start + n / 5)) / m.duration,
          );
        },
      };
      await generate(active, m);
      job.controller.signal.throwIfAborted();
      if (errors.has(config.file)) throw Error(errors.get(config.file));
    }
  }
  async function removePreviews(id) {
    const prefix = id + ".vision-";
    if (active?.file.startsWith(join(dir, prefix))) active.controller.abort();
    await rm(path(id, ".kits.json"), { force: true });
    for (const name of await readdir(dir)) {
      if (name.startsWith(prefix)) await rm(join(dir, name), { force: true });
    }
  }
  return { removePreviews, prepareTracking };
}
