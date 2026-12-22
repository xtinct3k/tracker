import { createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);
const uploads = new Map();
export function acceptUploads(app, dir) {
  app.post("/api/uploads", async (req, res) => {
    if (!req.is("application/octet-stream") || !req.headers["x-video-name"])
      throw Error("Choose a non-empty video file.");
    const title = decodeURIComponent(req.headers["x-video-name"])
      .split(/[\\/]/)
      .pop()
      .trim()
      .slice(0, 180);
    const token = randomUUID();
    const file = join(dir, token + ".upload");
    try {
      await pipeline(req, createWriteStream(file, { flags: "wx" }));
      const expiry = setTimeout(() => {
        uploads.delete(token);
        rm(file, { force: true }).catch(() => {});
      }, 600000);
      expiry.unref();
      uploads.set(token, { title, file, expiry });
      res.json({ token });
    } catch (e) {
      await rm(file, { force: true });
      if (!req.destroyed || req.complete)
        throw Error(
          e.code === "ENOSPC"
            ? "Free up disk space before importing this file."
            : "Upload interrupted. Try again.",
        );
    }
  });
}

export function takeUpload(token) {
  const item = uploads.get(token);
  if (!item) throw Error("Upload expired. Select the file again.");
  clearTimeout(item.expiry);
  uploads.delete(token);
  return item;
}

export async function prepareVideo(run, job, input, output, start, end) {
  const signal = job.controller.signal;
  const allowed = [
    "-protocol_whitelist",
    "file",
    "-format_whitelist",
    "mov,matroska,webm,avi,asf,mpegts,mpeg,flv,ogg,h264,hevc",
  ];
  const { stdout } = await exec(
    "ffprobe",
    [
      "-v",
      "error",
      ...allowed,
      "-show_entries",
      "format=duration:stream=codec_type,codec_name,pix_fmt",
      "-of",
      "json",
      input,
    ],
    { signal },
  ).catch(() => {
    throw Error(
      "Could not read this file. Choose a playable video such as MP4, MOV, MKV or WebM.",
    );
  });
  const info = JSON.parse(stdout);
  const video = info.streams.find((s) => s.codec_type === "video");
  if (!video) throw Error("This file has no video track.");
  const duration = Number(info.format.duration);
  if (start >= duration)
    throw Error("Start time is beyond the end of the video.");
  const length = Math.min(end || Infinity, duration) - start;
  const copy =
    !end && video.codec_name === "h264" && video.pix_fmt === "yuv420p";
  job.stage = copy ? "Preparing video" : "Converting video for playback";
  await run(
    "ffmpeg",
    [
      "-loglevel",
      "error",
      "-nostdin",
      "-progress",
      "pipe:1",
      ...allowed,
      ...(start ? ["-ss", String(start)] : []),
      "-i",
      input,
      ...(end ? ["-t", String(end - start)] : []),
      "-map",
      "0:V:0",
      "-map",
      "0:a:0?",
      "-map_metadata",
      "-1",
      ...(copy
        ? ["-c:v", "copy"]
        : [
            "-vf",
            "scale=w='min(1920,iw)':h='min(1080,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "19",
          ]),
      "-c:a",
      "aac",
      "-movflags",
      "+faststart",
      output,
    ],
    signal,
    (line) => {
      if (line.startsWith("out_time_us=") && length > 0) {
        const seconds = Number(line.split("=")[1]) / 1e6;
        if (Number.isFinite(seconds))
          job.progress = Math.min(0.99, Math.max(0, seconds / length));
      }
    },
  );
  job.progress = 0;
}
