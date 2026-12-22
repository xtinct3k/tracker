"""Local FC preview. All image coordinates refer to a 1280 x 720 viewport."""

import json
import os
import subprocess
import sys
from pathlib import Path

import cv2 as cv
import numpy as np
from scipy.optimize import linear_sum_assignment

from calibration import LINES, fit, project
from markers import HudReader, read_marker, scoreboard_teams

os.environ.setdefault("YOLO_AUTOINSTALL", "false")
os.environ.setdefault("YOLO_CONFIG_DIR", str(Path("private/vision").resolve()))
FPS = 5
cv.setNumThreads(2)


def describe_kit(rgb):
    """Map an RGB triplet to a readable FC kit color label and hex swatch."""
    r, g, b = [int(np.clip(round(v), 0, 255)) for v in rgb]
    hsv = cv.cvtColor(np.uint8([[[b, g, r]]]), cv.COLOR_BGR2HSV)[0, 0]
    h, s, v = int(hsv[0]), int(hsv[1]), int(hsv[2])
    hex_code = f"#{r:02x}{g:02x}{b:02x}"
    if s < 42:
        name = "White" if v > 160 else "Grey" if v > 105 else "Black"
    elif h < 12 or h >= 165:
        name = "Red"
    elif h < 23:
        name = "Orange"
    elif h < 38:
        name = "Yellow"
    elif h < 82:
        name = "Green"
    elif h < 102:
        name = "Cyan"
    elif h < 132:
        name = "Blue"
    elif h < 155:
        name = "Purple"
    else:
        name = "Pink"
    return {"rgb": [r, g, b], "hex": hex_code, "name": name}


def shirt_bgr(frame, box):
    """Median BGR of the torso excluding green pitch pixels."""
    x, y, w, h = box
    shirt = frame[y + h // 5 : y + 3 * h // 5, x + w // 5 : x + 4 * w // 5]
    if shirt.size < 9:
        return None
    hsv = cv.cvtColor(shirt, cv.COLOR_BGR2HSV)
    nongrass = ~(
        (hsv[:, :, 0] >= 28)
        & (hsv[:, :, 0] <= 78)
        & (hsv[:, :, 1] > 45)
        & (hsv[:, :, 2] > 40)
    )
    pix = shirt[nongrass] if nongrass.sum() >= 6 else shirt.reshape(-1, 3)
    return np.median(pix, axis=0).astype(np.uint8)


def bgr_to_lab(bgr):
    arr = np.uint8([[bgr]])
    return cv.cvtColor(arr, cv.COLOR_BGR2LAB)[0, 0].astype(np.float32)


def cluster_kits(bgr_samples):
    """Cluster sampled outfield torso BGRs into two deterministic team kits."""
    if len(bgr_samples) < 8:
        return None
    samples = np.asarray(bgr_samples, dtype=np.uint8)
    lab = (
        cv.cvtColor(samples.reshape(-1, 1, 3), cv.COLOR_BGR2LAB)
        .reshape(-1, 3)
        .astype(np.float32)
    )
    criteria = (cv.TERM_CRITERIA_EPS + cv.TERM_CRITERIA_MAX_ITER, 30, 0.2)
    _, labels, centers = cv.kmeans(lab, 2, None, criteria, 10, cv.KMEANS_PP_CENTERS)
    labels = labels.ravel()
    clean_bgr = []
    clean_lab = []
    for c in (0, 1):
        pts = lab[labels == c]
        bpts = samples[labels == c]
        if len(pts) < 3:
            return None
        dists = np.linalg.norm(pts - centers[c], axis=1)
        keep = dists <= np.percentile(dists, 82)
        clean_lab.append(pts[keep].mean(axis=0))
        clean_bgr.append(np.median(bpts[keep], axis=0))

    # Deterministic ordering across all video minutes:
    # darker luminance first ("dark" slot), or redder/warmer first if similar L.
    if abs(float(clean_lab[0][0]) - float(clean_lab[1][0])) >= 12.0:
        order = sorted((0, 1), key=lambda i: float(clean_lab[i][0]))
    else:
        order = sorted(
            (0, 1), key=lambda i: -(float(clean_bgr[i][2]) - float(clean_bgr[i][0]))
        )
    dark_bgr = clean_bgr[order[0]]
    light_bgr = clean_bgr[order[1]]
    dark_info = describe_kit(dark_bgr[::-1])
    light_info = describe_kit(light_bgr[::-1])
    if dark_info["name"] == light_info["name"]:
        dark_info["name"] = "Dark " + dark_info["name"]
        light_info["name"] = "Light " + light_info["name"]
    return {
        "dark": {**dark_info, "lab": [round(float(x), 2) for x in clean_lab[order[0]]]},
        "light": {
            **light_info,
            "lab": [round(float(x), 2) for x in clean_lab[order[1]]],
        },
    }


def sample_video_kits(file, player_model, device):
    """Sample frames across the whole video to fit consistent team kit colors."""
    cap = cv.VideoCapture(file)
    if not cap.isOpened():
        return None
    fps = cap.get(cv.CAP_PROP_FPS) or 30.0
    total = cap.get(cv.CAP_PROP_FRAME_COUNT) or 0
    duration = total / fps if total > 0 else 60.0
    frames = []
    for frac in np.linspace(0.06, 0.94, 14):
        cap.set(cv.CAP_PROP_POS_MSEC, duration * frac * 1000.0)
        ok, frame = cap.read()
        if not ok:
            continue
        frame = cv.resize(frame, (1280, 720))
        grass = cv.inRange(frame, (0, 65, 5), (136, 220, 205))
        if cv.countNonZero(grass) >= 420000:
            frames.append(frame)
    cap.release()
    if not frames:
        return None
    preds = player_model.predict(
        frames, imgsz=640, verbose=False, conf=0.42, device=device
    )
    samples = []
    for frame, pred in zip(frames, preds):
        for x, y, X, Y, _conf, cls in pred.cpu().boxes.data.numpy():
            if int(cls) != 2 or not 18 < Y - y < 105 or X - x < 8:
                continue
            if Y < 60 or (Y < 100 and (x < 200 or X > 930)) or y > 620:
                continue
            bgr = shirt_bgr(frame, list(map(round, [x, y, X - x, Y - y])))
            if bgr is not None:
                samples.append(bgr)
    return cluster_kits(samples)


def infer(file, start, length, kit_cache_path=None):
    import torch
    from ultralytics import YOLO

    torch.set_num_threads(4)
    device = (
        "mps"
        if torch.backends.mps.is_available()
        else "cuda"
        if torch.cuda.is_available()
        else "cpu"
    )
    models = [
        YOLO("models/" + name + ".pt", verbose=False)
        for name in ("player", "pitch", "ball")
    ]

    kits = None
    cache = Path(kit_cache_path) if kit_cache_path else None
    if cache and cache.exists():
        try:
            kits = json.loads(cache.read_text())
        except Exception:
            kits = None
    if kits is None:
        kits = sample_video_kits(file, models[0], device)
        if kits and cache:
            try:
                tmp = cache.with_suffix(".tmp")
                tmp.write_text(json.dumps(kits))
                tmp.replace(cache)
            except OSError:
                pass

    batch_size = 16 if device == "cuda" else 4
    batch = []

    def run_batch(buf):
        people_res, pitch_res, ball_res = [
            m.predict(buf, imgsz=640, verbose=False, conf=0.16, device=device)
            for m in models
        ]
        for frame, people, pitch, ball in zip(buf, people_res, pitch_res, ball_res):
            people, pitch, ball = people.cpu(), pitch.cpu(), ball.cpu()
            points = (
                pitch.keypoints.data[0].numpy().round(3).tolist()
                if len(pitch.boxes)
                else []
            )
            yield (
                frame,
                [
                    people.boxes.data.numpy().round(3).tolist(),
                    points,
                    ball.boxes.data.numpy().round(3).tolist(),
                ],
                kits,
            )

    for frame in decode(file, start, length):
        batch.append(frame)
        if len(batch) >= batch_size:
            yield from run_batch(batch)
            batch = []
    if batch:
        yield from run_batch(batch)


def decode(file, start, length, fps=FPS):
    # FFmpeg samples by presentation timestamp, including variable-rate footage.
    args = [
        "ffmpeg",
        "-v",
        "error",
        "-nostdin",
        "-ss",
        str(start),
        "-i",
        file,
        "-t",
        str(length),
        "-an",
        "-vf",
        f"fps={fps}:round=up,scale=1280:720",
        "-pix_fmt",
        "bgr24",
        "-f",
        "rawvideo",
        "-",
    ]
    with subprocess.Popen(args, stdout=subprocess.PIPE) as proc:
        while data := proc.stdout.read(1280 * 720 * 3):
            yield np.frombuffer(data, np.uint8).reshape(720, 1280, 3)
        if proc.wait():
            raise ValueError("Cannot decode video")


def kit(frame, box, kits=None, xy=None):
    """Classify a detected player's kit using adaptive video centroids or fallback."""
    if kits and "dark" in kits and "light" in kits:
        bgr = shirt_bgr(frame, box)
        if bgr is not None:
            lab = bgr_to_lab(bgr)
            c0 = np.array(kits["dark"]["lab"], dtype=np.float32)
            c1 = np.array(kits["light"]["lab"], dtype=np.float32)
            d0 = float(np.linalg.norm(lab - c0))
            d1 = float(np.linalg.norm(lab - c1))
            sep = float(np.linalg.norm(c0 - c1))
            near_goal = bool(xy and (xy[0] < 20 or xy[0] > 85) and 14 < xy[1] < 54)
            outlier = min(d0, d1) > max(40.0, 0.56 * sep)
            if outlier:
                return "gk" if near_goal else "ref"
            return "dark" if d0 <= d1 else "light"

    # Legacy fallback when no adaptive kit model is provided.
    x, y, w, h = box
    shirt = frame[y + h // 5 : y + 3 * h // 5, x + w // 5 : x + 4 * w // 5]
    pixels = shirt.astype(float).reshape(-1, 3)
    b, g, r = pixels.T
    if np.mean((r > 135) & (r > 1.6 * g) & (r > 1.6 * b)) > 0.12:
        return "ref"
    if (
        np.mean(
            ((b > 100) & (g > 115) & (r < 0.66 * g))
            | ((b > 85) & (b > 1.45 * g) & (r > g))
        )
        > 0.16
    ):
        return "gk"
    return "light" if np.mean((b > 140) & (g > 150) & (r > 150)) > 0.12 else "dark"


def position(inv, x, y):
    if inv is None:
        return None
    u, v = project(inv, [[x, y]])[0]
    if -1.5 <= u <= 106.5 and -1.5 <= v <= 69.5:
        return [round(float(np.clip(u, 0, 105)), 2), round(float(np.clip(v, 0, 68)), 2)]
    return None


class Tracker:
    """Match short tracks in pitch space, compensating for camera panning."""

    def __init__(self):
        self.tracks = {}
        self.last = 0

    def update(self, t, people):
        active = [(key, val) for key, val in self.tracks.items() if t - val[0] <= 4]
        costs = np.full((len(people), len(active)), 1000.0)
        for row, person in enumerate(people):
            for col, (_, (last, prev, speed)) in enumerate(active):
                dt = t - last
                if person["kit"] != prev["kit"]:
                    continue
                if person["xy"] and prev["xy"]:
                    diff = np.subtract(person["xy"], prev["xy"]) - speed * dt
                    d = np.linalg.norm(diff)
                    if d < 2.7 + dt * 1.65:
                        costs[row, col] = d + 0.4 * dt
                else:
                    d = np.linalg.norm(np.subtract(person["box"][:2], prev["box"][:2]))
                    if d < 70 and dt == 1:
                        costs[row, col] = d / 18 + 1
        mapping = {
            i: active[j]
            for i, j in zip(*linear_sum_assignment(costs))
            if costs[i, j] < 100
        }
        self.tracks = dict(active)
        for row, p in enumerate(people):
            speed = np.zeros(2)
            if row in mapping:
                key, (last, prev, velocity) = mapping[row]
                if prev["xy"] and p["xy"]:
                    speed = velocity * 0.4 + 0.6 * np.subtract(p["xy"], prev["xy"]) / (
                        t - last
                    )
                    speed = np.clip(speed, -1.9, 1.9)
            else:
                self.last += 1
                key = self.last
            p["id"] = key
            self.tracks[key] = (t, p, speed)
        return people


def _is_overhead_badge_box(box, all_boxes):
    """Filter tiny YOLO false positives on overhead star+triangle HUD icons."""
    x, y, w, h = box
    if h >= 34 or w >= 22:
        return False
    cx, bottom = x + w / 2, y + h
    for ox, oy, ow, oh in all_boxes:
        if (ox, oy, ow, oh) == box or oh <= h:
            continue
        if abs(cx - (ox + ow / 2)) < 22 and -4 <= (oy - bottom) <= 30:
            return True
    return False


def analyse_frame(frame, raw, tracker, index, kits=None):
    detections, keys, balls = raw
    mapping = fit(frame, keys)
    inv = np.linalg.inv(mapping[0]) if mapping else None

    raw_boxes = []
    for x, y, X, Y, score, cls in detections:
        if score < 0.37 or cls == 0 or not 16 < Y - y < 110 or X - x < 6:
            continue
        if Y < 55 or (Y < 100 and (x < 196 or X > 933)):
            continue
        if y > 623 and (X < 323 or x > 959):
            continue
        raw_boxes.append((tuple(map(round, [x, y, X - x, Y - y])), score, int(cls)))

    box_list = [b for b, _, _ in raw_boxes]
    people = []
    for box, score, cls in raw_boxes:
        if cls == 3 or _is_overhead_badge_box(box, box_list):
            continue
        x, y, w, h = box
        xy = position(inv, x + w / 2, y + h)
        if mapping and not xy:
            continue
        role = "gk" if cls == 1 else kit(frame, list(box), kits=kits, xy=xy)
        if role == "ref":
            continue
        people.append({"box": list(box), "xy": xy, "kit": role, "score": round(score, 2)})

    tracker.update(index, people)
    for person in people:
        read_marker(frame, person)
    ball = None
    for x, y, X, Y, score, _ in sorted(balls, key=lambda b: -b[4]):
        u, v = round((x + X) / 2), round((y + Y) / 2)
        if score < 0.37 or not (60 < u < 1220 and 70 < v < 630):
            continue
        if any(
            a - 3 <= u <= a + w + 3 and b - 24 <= v <= b + h * 0.75
            for a, b, w, h in (p["box"] for p in people)
        ):
            continue
        xy = position(inv, u, v)
        if mapping and not xy:
            continue
        ball = {"pixel": [u, v], "xy": xy, "score": round(score, 2)}
        break
    result = {"people": people, "ball": ball}
    if mapping:
        H, method, _q = mapping
        result.update(method=method, H=(H / H[2, 2]).round(8).flatten().tolist())
    return result


def preview(source):
    tracker = Tracker()
    reader = HudReader()
    for i, item in enumerate(source):
        if len(item) == 3:
            f, raw, kits = item
        else:
            f, raw, kits = item[0], item[1], None
        result = analyse_frame(f, raw, tracker, i, kits=kits)
        if i % (FPS * 3) == 0 and (name := reader.hud(f)):
            result["hud"] = name
        if i % 3 == 0:
            bl, br = reader.bottom(f)
            if bl:
                result["hudL"] = bl
            if br:
                result["hudR"] = br
        if i % (FPS * 10) == 0 and (teams := scoreboard_teams(f)):
            result["teams"] = teams
        if i == 0:
            result["lines"] = [p.round(3).tolist() for p in LINES]
            if kits:
                result["kits"] = {
                    k: {"name": v["name"], "hex": v["hex"], "rgb": v["rgb"]}
                    for k, v in kits.items()
                }
        yield result


if __name__ == "__main__":
    kit_cache = sys.argv[4] if len(sys.argv) > 4 else None
    for data in preview(
        infer(sys.argv[1], float(sys.argv[2]), float(sys.argv[3]), kit_cache)
    ):
        print(json.dumps(data, separators=(",", ":")), flush=True)
