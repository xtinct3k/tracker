"""Local event proposals for a wide FC broadcast with contrasting kits."""

import json
import math
import subprocess
import sys

import cv2 as cv
import numpy as np

FPS = 8
cv.setNumThreads(2)


def frame_data(f, ball_only=False):
    gray = cv.cvtColor(f, cv.COLOR_BGR2GRAY)
    # Exclude HUD, stands and non-gameplay shots
    grass = cv.inRange(f, (0, 65, 5), (136, 220, 205))
    if cv.countNonZero(grass) < 500000:
        return [], []
    white = cv.inRange(f, (125, 135, 130), (255, 255, 255))
    white[:65] = 0
    white[:95, :205] = 0
    white[:100, 930:] = 0
    white[628:] = 0
    _, _, stats, _ = cv.connectedComponentsWithStats(white)
    balls = []
    for x, y, w, h, s in stats[
        (stats[:, 4] >= 10)
        & (stats[:, 4] <= 62)
        & (stats[:, 2] <= 10)
        & (stats[:, 3] <= 10)
    ].tolist():
        if not (70 < x < 1210 and 0.71 < w / h < 1.61 and s >= 0.55 * w * h and w >= 4):
            continue
        cy, cx = y + h // 2, x + w // 2
        around = gray[cy - 8 : cy + 9, cx - 8 : cx + 9]
        shade = around[10:14, 5:11]
        # The ball has a bright top, a shaded underside and open grass around it.
        contrast = around[5:9, 6:11].mean() - shade.mean()
        if contrast < 25:
            continue
        quality = (
            min(contrast / 95, 1.3) + s / (w * h) - abs(w - 5.8) / 6 - abs(h - 5.6) / 7
        )
        quality -= min((np.sum(around > 161) - s) / 50, 0.9)
        quality += (
            0.36
            - 0.48 * (around[6:10, 5:12].max() > 235)
            - 0.75 * (np.sum(around[5:9, 4:13] < 82) > 3)
            + 0.32 * (shade.min() < 80)
            - 0.38 * (cy < 145)
        )
        if np.sum(white[cy + 12 : cy + 36, cx - 10 : cx + 10]) > 14000:
            quality -= 1.05
        if np.sum(white[cy - 30 : cy - 8, cx - 8 : cx + 8]) > 10000:
            quality -= 0.42
        if quality > 0.7:
            balls.append((cx, cy, round(float(quality), 3)))
    if ball_only:
        return balls, []
    players = []
    dark = cv.inRange(f, (16, 5, 0), (175, 96, 95))
    for team, mask in enumerate([white, dark]):
        body = cv.morphologyEx(mask, cv.MORPH_OPEN, np.ones((3, 3), np.uint8))
        body = cv.dilate(body, np.ones((7, 5), np.uint8))
        stats = cv.connectedComponentsWithStats(body)[2]
        for x, y, w, h, s in stats[
            (stats[:, 4] > 125)
            & (stats[:, 3] > 16)
            & (stats[:, 3] < 64)
            & (stats[:, 2] < 48)
        ].tolist():
            if 50 < y < 622 and w >= 9 and w < 1.6 * h:
                players.append((x + w // 2, y + round(29 + y * 0.014), team))
    return balls, players


def track(samples):
    # Link ball candidates over brief occlusions. Reward plausible speed and
    # smoothness, suppress persistent UI elements and stationary markings.
    nodes = []
    for i, (balls, _) in enumerate(samples):
        frame = []
        for x, y, q in balls:
            score = q - 1.35
            back = None
            for j in range(max(0, i - 5), i):
                dt = i - j
                for n in nodes[j]:
                    dx, dy = (x - n[0]) / dt, (y - n[1]) / dt
                    speed = math.hypot(dx, dy)
                    if speed > 106:
                        continue
                    penalty = (0.45 if speed < 1 else 0) + speed * 0.006
                    if n[4]:
                        prev = n[4]
                        penalty += min(
                            0.85,
                            0.017
                            * math.hypot(
                                dx - (n[0] - prev[0]) / (j - prev[2]),
                                dy - (n[1] - prev[1]) / (j - prev[2]),
                            ),
                        )
                    total = n[3] + q - 0.94 - penalty - 0.32 * (dt - 1)
                    if total > score:
                        score, back = total, n
            frame.append((x, y, i, score, back))
        nodes.append(frame)
    path = {}
    for frame in reversed(nodes):
        if not frame:
            continue
        n = max(frame, key=lambda b: b[3])
        if n[3] < 1.65 or any(k in path for k in range(n[2] - 2, n[2] + 3)):
            continue
        while n and n[2] not in path:
            path[n[2]] = n[:2]
            n = n[4]
    return path


def owners(samples, path):
    for i, (x, y) in sorted(path.items()):
        near = sorted(
            (math.hypot(px - x, 1.45 * (py - y)), team, px, py)
            for px, py, team in samples[i][1]
        )
        if near and near[0][0] < 38:
            _d, team, _px, _py = near[0]
            yield (i, x, y, team, any(t != team and d < 52 for d, t, *_ in near))


def frames(file):
    proc = subprocess.Popen(
        [
            "ffmpeg",
            "-loglevel",
            "error",
            "-i",
            file,
            "-an",
            "-vf",
            f"fps={FPS},scale=1280:720",
            "-pix_fmt",
            "bgr24",
            "-f",
            "rawvideo",
            "-",
        ],
        stdout=subprocess.PIPE,
    )
    while True:
        data = proc.stdout.read(1280 * 720 * 3)
        if not data:
            break
        yield np.frombuffer(data, dtype=np.uint8).reshape(720, 1280, 3)
    if proc.wait():
        raise RuntimeError("Could not decode video")


def classify(samples):
    path = track(samples)
    contacts = []
    for i, x, y, t, pressure in owners(samples, path):
        if not (160 < x < 1120):
            continue
        if contacts:
            prev = contacts[-1]
            gap = i - prev["last"]
            dist = math.hypot(x - prev["x"], y - prev["y"])
            if t == prev["team"] and gap <= 7 and dist < max(60, 17 * gap):
                prev.update(
                    x=x,
                    y=y,
                    last=i,
                    count=prev["count"] + 1,
                    pressure=pressure or prev["pressure"],
                )
                continue
        contacts.append(
            {
                "start": i,
                "last": i,
                "x": x,
                "y": y,
                "x0": x,
                "y0": y,
                "count": 1,
                "team": t,
                "pressure": pressure,
            }
        )
    groups = [c for c in contacts if c["count"] >= 2]
    events = []

    def emit(i, k, t, n):
        events.append(
            {
                "time": i / FPS,
                "type": k,
                "player": ["Light kit", "Dark kit"][t],
                "note": n,
            }
        )

    for j, b in enumerate(groups):
        if (
            b["last"] - b["start"] >= 7
            and math.hypot(b["x"] - b["x0"], b["y"] - b["y0"]) > 30
        ):
            emit(
                b["start"],
                "Dribble",
                b["team"],
                "Sustained ball control under pressure"
                if b["pressure"]
                else "Ball carried forward",
            )
        if not j:
            continue
        a = groups[j - 1]
        gap = b["start"] - a["last"]
        distance = math.hypot(b["x0"] - a["x"], b["y0"] - a["y"])
        if gap > 21 or distance > gap * 85 + 40:
            continue
        if a["team"] != b["team"]:
            if distance < 85 and (b["pressure"] or a["pressure"]) and gap <= 7:
                emit(
                    b["start"],
                    "Tackle",
                    b["team"],
                    "Possession changed in a close challenge",
                )
            else:
                emit(
                    b["start"], "Interception", b["team"], "Opponent recovered the ball"
                )
        elif distance > 72 and gap >= 3:
            emit(a["last"], "Pass", a["team"], "Ball moved between teammates")
    return events


def score_glyphs(frame):
    # Fixed top-left two-row scoreboard in the FC Clubs broadcast layout.
    a = cv.cvtColor(frame[39:73, 170:194], cv.COLOR_BGR2GRAY)
    glyphs = []
    for cell in (a[:17], a[17:]):
        mask = (cell < 100).astype(np.uint8)
        if not (17 < mask.sum() < 145 and (cell > 210).mean() > 0.53):
            return None
        glyphs.append(mask)
    return glyphs


def goals(observations, events):
    base = candidate = None
    last_seen = 0
    for time, pair in observations:
        if pair is None:
            candidate = None
            continue
        if candidate is None or any(
            cv.norm(x, y, cv.NORM_L1) > 15 for x, y in zip(pair, candidate)
        ):
            candidate = pair
            since = time
            continue
        if time - since < 2:
            continue
        if base is not None and time - last_seen < 35:
            changes = [cv.norm(x, y, cv.NORM_L1) for x, y in zip(pair, base)]
            if max(changes) > 24 and min(changes) < 14:
                team = "Home" if changes[0] > changes[1] else "Away"
                when = max(last_seen, since - 2)
                events.append(
                    {
                        "time": when,
                        "type": "Goal",
                        "player": team,
                        "note": "Scoreboard digit changed. Check the finish.",
                    }
                )
                lead = [
                    e
                    for e in events
                    if when - 7 <= e["time"] < when
                    and e["type"] in ("Pass", "Tackle", "Interception")
                ]
                if lead and lead[-1]["type"] == "Pass":
                    events.append(
                        dict(
                            **{
                                **lead[-1],
                                "type": "Assist",
                                "note": "Possible final pass before the score change",
                            }
                        )
                    )
        base = pair
        last_seen = time


def analyse(file, duration):
    # Keep a few seconds on both sides of each window for passes crossing
    # a boundary. Only the middle window owns its events.
    window, overlap = 60 * FPS, 5 * FPS
    origin = cursor = count = 0
    samples = []
    observations = []
    events = []

    def collect(stop):
        for event in classify(samples):
            timestamp = event["time"] + origin / FPS
            if cursor / FPS <= timestamp < min(stop / FPS, duration):
                events.append({**event, "time": timestamp})

    for i, frame in enumerate(frames(file)):
        count = i + 1
        if i % FPS == 0:
            observations.append((i // FPS, score_glyphs(frame)))
            print(
                json.dumps(
                    {"progress": min(0.99, i / FPS / duration), "elapsed": i / FPS}
                ),
                flush=True,
            )
        samples.append(frame_data(frame))
        if count >= cursor + window + overlap:
            collect(cursor + window)
            cursor += window
            keep = cursor - overlap
            samples = samples[keep - origin :]
            origin = keep
    if not count:
        raise ValueError("Empty clip")
    collect(count)
    goals(observations, events)
    return {"events": sorted(events, key=lambda e: e["time"]), "frames": count}


if __name__ == "__main__":
    print(json.dumps(analyse(sys.argv[1], float(sys.argv[2]))))
