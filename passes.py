"""Find probable completed passes from calibrated player and ball tracks."""

import itertools
import json
import sys
from collections import Counter, defaultdict
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from detect import frame_data, track
from vision import decode

FPS = 15
STRIDE = 3  # three ball observations per player detection
OVERLAP = 4


@dataclass
class Touch:
    frame: int
    xy: np.ndarray
    distance: float
    player: dict
    marker: str | None
    team: str
    key: tuple


def marker_for(player, nearby):
    if player["kit"] == "gk":
        return player.get("keeper")
    votes = Counter(
        p["marker"]
        for f in nearby
        for p in f["people"]
        if p["id"] == player["id"]
        and p.get("minute") == player.get("minute")
        and p.get("marker")
    )
    if votes:
        marker, count = votes.most_common(1)[0]
        if count >= 2 and count > sum(votes.values()) * 0.6:
            return marker


def observations(frames, path, keeper_teams):
    positions = {}
    contacts = defaultdict(list)
    for i, pixel in sorted(path.items()):
        # FFmpeg's samples at 5 fps are centred between 15 fps samples.
        a = max(0, (i - 1) // STRIDE)
        b = min(a + 1, len(frames) - 1)
        f = i // STRIDE
        if f >= len(frames) or not frames[a].get("H") or not frames[b].get("H"):
            continue
        t = max(0, (i - 1) / STRIDE - a)
        left, right = np.array(frames[a]["H"]), np.array(frames[b]["H"])
        if np.linalg.norm((left - right)[[2, 5]]) > 245:
            continue
        try:
            point = np.linalg.solve(
                ((1 - t) * left + t * right).reshape(3, 3), [*pixel, 1]
            )
        except np.linalg.LinAlgError:
            continue
        if abs(point[2]) < 1e-6:
            continue
        xy = point[:2] / point[2]
        if not (-1 <= xy[0] <= 106 and -1 <= xy[1] <= 69):
            continue
        positions[i] = xy
        candidates = [
            (float(np.linalg.norm(xy - p["xy"])), p)
            for p in frames[f]["people"]
            if p.get("xy")
        ]
        if not candidates:
            continue
        distance, player = min(candidates, key=lambda pair: pair[0])
        if distance > 2.75:
            continue
        nearby = frames[max(0, f - 4) : f + 5]
        marker = marker_for(player, nearby)
        team = player["kit"]
        if team == "gk":
            if 25 < xy[0] < 80:
                continue
            team = keeper_teams.get(marker, "gk")
        key = (player["kit"], player["id"], player.get("minute"))
        contacts[key].append(Touch(i, xy, distance, player, marker, team, key))
    return positions, contacts


def possessions(contacts):
    groups = []
    for track_points in contacts.values():
        group = []
        for hit in track_points:
            if group and hit.frame - group[-1].frame > 5:
                groups.append(group)
                group = []
            group.append(hit)
        if group:
            groups.append(group)
    result = []
    for g in sorted(groups, key=lambda g: g[0].frame):
        if len(g) < 2 or min(p.distance for p in g) >= 2.2:
            continue
        if result:
            last = result[-1]
            if last[-1].frame >= g[-1].frame:
                continue
            # A player may appear to change shirt shade for one frame.
            if (
                g[0].frame - last[-1].frame <= 2
                and len(last) <= 2
                and np.linalg.norm(last[-1].xy - g[0].xy) < 2.5
                and g[0].marker
                and not last[-1].marker
            ):
                result.pop()
        result.append(g)
    return result


def _interp_H(frames, ball_frame):
    a = max(0, (ball_frame - 1) // STRIDE)
    b = min(a + 1, len(frames) - 1)
    if a >= len(frames) or not frames[a].get("H") or not frames[b].get("H"):
        return None
    left, right = np.array(frames[a]["H"]), np.array(frames[b]["H"])
    if np.linalg.norm((left - right)[[2, 5]]) > 245:
        return None
    t = max(0, (ball_frame - 1) / STRIDE - a)
    return ((1 - t) * left + t * right).reshape(3, 3)


def pass_style(a, b, positions, frames=None, path=None):
    """Validate ball flight between touches and classify as 'ground' or 'lob'.

    A ground pass stays on the planar pitch line (z = 0). A lobbed/aerial pass
    rises above the ground line in image pixels with a parabolic arc peaking
    near mid-flight, which shifts its planar pitch projection upward (smaller y).
    """
    gap = b.frame - a.frame
    if not 4 <= gap <= int(FPS * 3.5):
        return None
    delta = b.xy - a.xy
    length = float(np.linalg.norm(delta))
    speed = length * FPS / gap
    if length < 4.5 or not 6.5 <= speed <= 42.0:
        return None

    # 1. Pixel-space parabolic lift analysis when frames & ball pixel path are available.
    if frames is not None and path is not None:
        arches = []
        lifts = []
        dx_errs = []
        for f in range(a.frame + 1, b.frame):
            if f not in path:
                continue
            H = _interp_H(frames, f)
            if H is None:
                continue
            u = (f - a.frame) / gap
            gnd = a.xy + delta * u
            proj = H @ np.array([gnd[0], gnd[1], 1.0])
            if abs(proj[2]) < 1e-6:
                continue
            u_gnd, v_gnd = proj[0] / proj[2], proj[1] / proj[2]
            obs_u, obs_v = path[f]
            arches.append(4.0 * u * (1.0 - u))
            lifts.append(float(v_gnd - obs_v))
            dx_errs.append(abs(float(obs_u - u_gnd)))

        if len(arches) >= max(2, int((gap - 1) * 0.35)):
            arch_arr = np.array(arches)
            lift_arr = np.array(lifts)
            dx_arr = np.array(dx_errs)
            denom = float(np.dot(arch_arr, arch_arr))
            if denom > 1e-4:
                h_px = max(0.0, float(np.dot(lift_arr, arch_arr) / denom))
                lob_tol = max(12.0, 0.36 * h_px)
                dx_tol = max(28.0, length * 1.4)
                lob_hits = int(
                    np.sum(
                        (np.abs(lift_arr - h_px * arch_arr) < lob_tol)
                        & (dx_arr < dx_tol)
                    )
                )
                if (
                    length >= 7.5
                    and h_px >= 16.0
                    and speed <= 36.0
                    and lob_hits >= max(2, int((gap - 1) * 0.35))
                ):
                    return "lob"

    # 2. Ground-plane straight-line flight check (original calibrated test).
    if gap <= FPS * 3 and 8.5 <= speed <= 40.0:
        hits = 0
        mid_lifts_m = []
        for f in range(a.frame + 1, b.frame):
            if f not in positions:
                continue
            u = (f - a.frame) / gap
            predicted = a.xy + delta * u
            if np.linalg.norm(positions[f] - predicted) < 2.1 + length * 0.12:
                hits += 1
            if 0.25 <= u <= 0.75:
                mid_lifts_m.append(float(predicted[1] - positions[f][1]))
        if hits >= max(2, (gap - 1) * 0.4):
            # Fallback lob signal when only pitch-space positions are provided:
            # noticeable upward pitch-y arch during mid-flight on a longer pass.
            if (
                frames is None
                and length >= 12.0
                and mid_lifts_m
                and float(np.median(mid_lifts_m)) >= 2.2
            ):
                return "lob"
            return "ground"
    return None


def flight(a, b, positions, frames=None, path=None):
    return pass_style(a, b, positions, frames=frames, path=path) is not None


def find_passes(frames, path, keeper_teams):
    positions, contacts = observations(frames, path, keeper_teams)
    groups = possessions(contacts)
    for left, right in itertools.pairwise(groups):
        a, b = left[-1], right[0]
        if a.key == b.key or (a.team != b.team and "gk" not in (a.team, b.team)):
            continue
        if a.marker and a.marker == b.marker and a.player["kit"] == b.player["kit"]:
            continue
        style = pass_style(a, b, positions, frames=frames, path=path)
        if style:
            yield a, b, style


def ball_path(samples, frames):
    filtered = []
    for i, (candidates, _) in enumerate(samples[: len(frames) * STRIDE]):
        frame = frames[i // STRIDE]
        boxes = [p["box"] for p in frame["people"]]
        valid = []
        for x, y, score in candidates:
            # Discard static triangles, numbers, shirts and socks above the feet.
            if any(
                u - 7 < x < u + w + 7 and v - 27 < y < v + 0.65 * h
                for u, v, w, h in boxes
            ):
                continue
            if (
                frame.get("ball")
                and abs(x - frame["ball"]["pixel"][0]) < 16
                and abs(y - frame["ball"]["pixel"][1]) < 16
            ):
                score += 0.65
            valid.append((x, y, score))
        filtered.append((valid, []))
    path = track(filtered)
    # Recover occluded feet when an unmasked track continues from an
    # independently supported ball point. Never bridge a distant camera cut.
    raw = track(samples)
    anchors = set(path)
    for direction in [1, -1]:
        for i in sorted(raw, reverse=direction < 0):
            if i in path:
                continue
            prev = next(
                (i - j * direction for j in range(1, 5) if i - j * direction in path),
                None,
            )
            if (
                prev is not None
                and np.linalg.norm(np.subtract(raw[i], path[prev]))
                < 35 + 13 * abs(i - prev)
                and any(i - j * direction in anchors for j in range(1, 11))
            ):
                path[i] = raw[i]
    return path


def describe(touch, match):
    kit = touch.player["kit"]
    key = kit + "-" + str(touch.marker)
    name = match.get("playerNames", {}).get(key)
    if name:
        return name
    if kit == "gk":
        return "Goalkeeper"
    side = "Black" if kit == "dark" else "White"
    if touch.marker and kit == "dark":
        return side + " · " + touch.marker + " marker"
    return side + " · track " + str(touch.player["id"])


def scan(base):
    match = json.loads(base.with_suffix(".json").read_text())
    duration = match["duration"]
    events = []
    coverage = 0
    for start in range(0, int(np.ceil(duration)), 60):
        end = min(duration, start + 60)
        lo = max(0, start - OVERLAP)
        hi = min(duration, end + OVERLAP)
        frames = []
        for minute in range(lo // 60 * 60, int(np.ceil(hi)), 60):
            seg = Path(f"{base}.vision-v3-{minute}")
            if not seg.exists():
                seg = Path(f"{base}.vision-v2-{minute}")
            data = json.loads(seg.read_text())
            part = data["frames"][
                max(0, lo - minute) * 5 : int(np.ceil((hi - minute) * 5))
            ]
            for f in part:
                for p in f["people"]:
                    p["minute"] = minute
            frames.extend(part)
        coverage += sum(
            bool(f.get("H")) for f in frames[(start - lo) * 5 : (start - lo + 60) * 5]
        )
        samples = []
        for i, f in enumerate(decode(str(base) + ".mp4", lo, hi - lo, fps=FPS)):
            if i % FPS == 0:
                print(json.dumps({"progress": min(duration, lo + i / FPS)}), flush=True)
            samples.append(frame_data(f, ball_only=True))
        path = ball_path(samples, frames)
        for a, b, style in find_passes(frames, path, match.get("keeperTeams", {})):
            when = lo + a.frame / FPS
            if start <= when < end:
                kind = "Lob pass" if style == "lob" else "Ground pass"
                note = f"{kind} to {describe(b, match)} · {np.linalg.norm(b.xy - a.xy):.0f} m"
                if "gk" in (a.team, b.team):
                    note += " · Check keeper team"
                events.append(
                    {
                        "time": round(when, 3),
                        "type": "Pass",
                        "player": describe(a, match),
                        "note": note,
                    }
                )
    return {"events": events, "mapped": coverage}


if __name__ == "__main__":
    print(json.dumps(scan(Path(sys.argv[1]))))
