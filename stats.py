"""Compute FC Clubs-style per-player match statistics and ratings."""

import itertools
import json
import math
import re
import sys
from collections import Counter, defaultdict
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from calibration import LINES
from detect import frame_data
from passes import FPS, OVERLAP, STRIDE, ball_path, flight, pass_style
from vision import decode

VISION_FPS = 5
PITCH_W = 105.0
PITCH_H = 68.0


@dataclass
class PlayerTouch:
    frame: int
    xy: np.ndarray
    distance: float
    player: dict
    marker: str | None
    team: str
    key: str
    raw_kit: str


def winner(votes: Counter, minimum: int):
    if not votes:
        return None
    top = votes.most_common(2)
    best_key, best_count = top[0]
    second_count = top[1][1] if len(top) > 1 else 0
    if best_count >= minimum and best_count >= 2 * second_count:
        return best_key, best_count
    return None


def parse_hud_tag(text: str):
    """Parse 'NAME #NUM' into (clean_name, num_int) or None."""
    if not text:
        return None
    m = re.fullmatch(r"(.+?)\s+#(\d{1,2})", text.strip())
    if not m:
        return None
    name = m[1].strip()
    num = int(m[2])
    if not name or not (1 <= num <= 99):
        return None
    return name, num


def resolve_minute_identities(frames: list[dict], minute: int):
    """Apply the same marker-voting rules as client/heat.mjs for one 60 s window."""
    tracks = defaultdict(list)
    hud_votes = Counter()
    for i, f in enumerate(frames):
        if f.get("hud"):
            hud_votes[f["hud"]] += 1
        for p in f.get("people", []):
            mark = p.get("keeper") if p["kit"] == "gk" else p.get("marker")
            tracks[p["id"]].append({"i": i, "p": p, "mark": mark})

    marked_kits = set()
    for kit in ("light", "dark"):
        same_kit = [
            item
            for t in tracks.values()
            if t[0]["p"]["kit"] == kit
            for item in t
        ]
        if not same_kit:
            continue
        ratio = sum(1 for item in same_kit if item["mark"]) / len(same_kit)
        if ratio < 0.12:
            for item in same_kit:
                item["mark"] = None
        else:
            marked_kits.add(kit)

    selected_frames = [{} for _ in frames]
    track_lookup = {}
    badge_votes = Counter()

    for track in tracks.values():
        seen = Counter(item["mark"] for item in track if item["mark"])
        marked = any(n >= 3 for n in seen.values())
        for j, item in enumerate(track):
            i, p, mark = item["i"], item["p"], item["mark"]
            xy = p.get("xy")
            if not xy or not frames[i].get("H"):
                continue
            if p["kit"] == "gk" and 25 < xy[0] < 80:
                continue
            votes = Counter()
            lo = max(0, j - VISION_FPS)
            hi = min(len(track) - 1, j + VISION_FPS)
            for k in range(lo, hi + 1):
                if abs(track[k]["i"] - i) <= VISION_FPS and track[k]["mark"]:
                    votes[track[k]["mark"]] += 1
            match = winner(votes, 3)
            if marked and not match:
                continue
            marker = match[0] if match else None
            key = f"{p['kit']}-{marker}" if marker else f"{p['kit']}-{minute}-{p['id']}"
            rank = (
                (match[1] if match else 0)
                + (4 if marker and marker == mark else 0)
                + float(p.get("score", 0))
            )
            confirmed = bool(marker and marker == mark)
            prev = selected_frames[i].get(key)
            if prev is None or rank > prev["rank"]:
                selected_frames[i][key] = {
                    "rank": rank,
                    "marker": marker,
                    "p": p,
                    "confirmed": confirmed,
                }
            track_lookup[(i, p["id"])] = (key, marker, p["kit"])

    for group in selected_frames:
        for key, entry in group.items():
            if entry["confirmed"] and entry["p"].get("badge"):
                badge_votes[key] += 1

    hud_win = winner(hud_votes, 2)
    return selected_frames, track_lookup, (hud_win[0] if hud_win else None), badge_votes, marked_kits


def infer_keeper_teams_and_directions(
    all_selected_by_minute: dict[int, list[dict]],
    preset_keeper_teams: dict[str, str],
    gk_pass_votes: dict[str, Counter],
):
    """Infer keeper-to-team mapping and per-minute attacking direction (+1 right, -1 left)."""
    keeper_teams = dict(preset_keeper_teams or {})
    keeper_xs = defaultdict(list)
    kit_xs = defaultdict(list)
    minute_keeper_xs = defaultdict(lambda: defaultdict(list))
    minute_kit_xs = defaultdict(lambda: defaultdict(list))

    for minute, sel_frames in all_selected_by_minute.items():
        for group in sel_frames:
            for _key, entry in group.items():
                p = entry["p"]
                x = p["xy"][0]
                if p["kit"] == "gk" and entry["marker"]:
                    keeper_xs[entry["marker"]].append(x)
                    minute_keeper_xs[minute][entry["marker"]].append(x)
                elif p["kit"] in ("dark", "light"):
                    kit_xs[p["kit"]].append(x)
                    minute_kit_xs[minute][p["kit"]].append(x)

    # 1. Assign keepers from pass links first.
    for gk_color, votes in gk_pass_votes.items():
        if gk_color not in keeper_teams and votes:
            top = votes.most_common(2)
            if top[0][1] >= 1 and (len(top) == 1 or top[0][1] > top[1][1]):
                keeper_teams[gk_color] = top[0][0]

    # 2. Check keeper goal ends (per-minute aware if match spans half-time).
    first_min = min(all_selected_by_minute) if all_selected_by_minute else 0
    known_ends = {}
    for gk_color, xs in keeper_xs.items():
        # Prefer first-half samples so half-time side switch doesn't average to 52.5!
        early = [
            x
            for m in sorted(minute_keeper_xs)
            if m < first_min + 420
            for x in minute_keeper_xs[m].get(gk_color, [])
        ]
        use = early if len(early) >= 5 else xs
        if use:
            med = float(np.median(use))
            if med < 32:
                known_ends[gk_color] = "left"
            elif med > 73:
                known_ends[gk_color] = "right"

    if len(known_ends) == 2:
        colors = list(known_ends)
        if known_ends[colors[0]] != known_ends[colors[1]]:
            for a, b in ((colors[0], colors[1]), (colors[1], colors[0])):
                if a in keeper_teams and b not in keeper_teams:
                    keeper_teams[b] = "light" if keeper_teams[a] == "dark" else "dark"

    # 3. Fallback: compare defensive 15th/85th percentile of early dark vs light.
    early_dark = [
        x
        for m in sorted(minute_kit_xs)
        if m < first_min + 420
        for x in minute_kit_xs[m].get("dark", [])
    ] or kit_xs["dark"]
    early_light = [
        x
        for m in sorted(minute_kit_xs)
        if m < first_min + 420
        for x in minute_kit_xs[m].get("light", [])
    ] or kit_xs["light"]

    if early_dark and early_light:
        dark_low = float(np.percentile(early_dark, 15))
        dark_high = float(np.percentile(early_dark, 85))
        light_low = float(np.percentile(early_light, 15))
        light_high = float(np.percentile(early_light, 85))
        for gk_color, end in known_ends.items():
            if gk_color in keeper_teams:
                continue
            if end == "left":
                keeper_teams[gk_color] = "dark" if dark_low < light_low else "light"
            else:
                keeper_teams[gk_color] = "dark" if dark_high > light_high else "light"

    global_dir = {}
    for gk_color, team in keeper_teams.items():
        if team in ("dark", "light") and gk_color in known_ends:
            global_dir[team] = 1 if known_ends[gk_color] == "left" else -1
            other = "light" if team == "dark" else "dark"
            global_dir.setdefault(other, -global_dir[team])

    if not global_dir and early_dark and early_light:
        if np.mean(early_dark) < np.mean(early_light):
            global_dir = {"dark": 1, "light": -1}
        else:
            global_dir = {"dark": -1, "light": 1}
    global_dir.setdefault("dark", 1)
    global_dir.setdefault("light", -1)

    minute_dirs = {}
    for minute in sorted(all_selected_by_minute):
        mdir = dict(global_dir)
        inferred_min = False
        for gk_color, xs in minute_keeper_xs[minute].items():
            team = keeper_teams.get(gk_color)
            if team in ("dark", "light") and len(xs) >= 3:
                med = float(np.median(xs))
                if med < 32:
                    mdir[team] = 1
                    mdir["light" if team == "dark" else "dark"] = -1
                    inferred_min = True
                elif med > 73:
                    mdir[team] = -1
                    mdir["light" if team == "dark" else "dark"] = 1
                    inferred_min = True
        if not inferred_min:
            # Check team mean x in this minute if both teams visible (detects halftime flip)
            dxs = minute_kit_xs[minute].get("dark", [])
            lxs = minute_kit_xs[minute].get("light", [])
            if len(dxs) >= 20 and len(lxs) >= 20 and abs(np.mean(dxs) - np.mean(lxs)) > 10:
                if np.mean(dxs) < np.mean(lxs):
                    mdir = {"dark": 1, "light": -1}
                else:
                    mdir = {"dark": -1, "light": 1}
        minute_dirs[minute] = mdir

    return keeper_teams, global_dir, minute_dirs


def infer_position(norm_x: float, norm_y: float, is_keeper: bool) -> str:
    """Infer an EA FC Clubs position label from attack-normalized pitch coords."""
    if is_keeper:
        return "GK"
    if norm_x < 39.0:
        if norm_y < 21.0:
            return "LB"
        if norm_y > 47.0:
            return "RB"
        return "CB"
    if norm_x < 52.0:
        if norm_y < 16.5:
            return "LM"
        if norm_y > 51.5:
            return "RM"
        return "CDM"
    if norm_x < 68.5:
        if norm_y < 16.5:
            return "LM"
        if norm_y > 51.5:
            return "RM"
        if norm_x >= 61.0 and 21.0 <= norm_y <= 47.0:
            return "CAM"
        return "CM"
    if norm_y < 21.5:
        return "LW"
    if norm_y > 46.5:
        return "RW"
    return "ST"


def compute_physical_metrics(samples: list[tuple[int, list[float]]]):
    """Compute distance (m), top speed (km/h), and sprint count from 5 fps pitch samples."""
    if len(samples) < 2:
        return 0.0, 0.0, 0
    samples = sorted(samples, key=lambda item: item[0])
    total_dist = 0.0
    clean = [samples[0]]

    for f1, p1 in samples[1:]:
        f0, p0 = clean[-1]
        df = f1 - f0
        if df <= 0:
            continue
        if df > 3:
            clean.append((f1, p1))
            continue
        dt = df / VISION_FPS
        step = float(np.linalg.norm([p1[0] - p0[0], p1[1] - p0[1]]))
        speed = step / dt
        if speed > 10.5:
            continue
        if step >= 0.16 * df:
            total_dist += step
        clean.append((f1, p1))

    rolling = []
    for idx in range(len(clean) - 4):
        f_a, p_a = clean[idx]
        f_b, p_b = clean[idx + 4]
        df = f_b - f_a
        if not (4 <= df <= 6):
            continue
        ok = True
        for k in range(idx, idx + 4):
            d_k = clean[k + 1][0] - clean[k][0]
            if d_k <= 0 or d_k > 2:
                ok = False
                break
        if not ok:
            continue
        dt = df / VISION_FPS
        net = float(np.linalg.norm([p_b[0] - p_a[0], p_b[1] - p_a[1]]))
        kmh = (net / dt) * 3.6
        if kmh <= 35.5:
            rolling.append((f_a + df // 2, kmh))

    top_speed = max((v for _, v in rolling), default=0.0)
    if top_speed == 0.0 and len(clean) >= 2:
        short = []
        for (f0, p0), (f1, p1) in itertools.pairwise(clean):
            df = f1 - f0
            if 1 <= df <= 2:
                s = (
                    float(np.linalg.norm([p1[0] - p0[0], p1[1] - p0[1]]))
                    / (df / VISION_FPS)
                ) * 3.6
                if s <= 32.0:
                    short.append(s)
        if short:
            top_speed = float(np.median(short))

    sprints = 0
    in_sprint = False
    last_sprint_frame = -100
    for f_idx, kmh in rolling:
        if kmh >= 22.0:
            if not in_sprint and f_idx - last_sprint_frame >= VISION_FPS * 2:
                sprints += 1
                in_sprint = True
            last_sprint_frame = f_idx
        elif kmh < 17.5:
            in_sprint = False

    return round(total_dist, 1), round(top_speed, 1), sprints


def compute_rating(p: dict, duration: float):
    """Compute EA FC Clubs-style 3.0–10.0 match rating and transparent breakdown."""
    minutes = max(1.0, duration / 60.0)
    scale = max(1.0, minutes ** 0.55)

    base = 6.0
    goals = p["goals"]
    assists = p["assists"]
    shots = p["shots"]
    sot = p["shotsOnTarget"]
    key_passes = p["keyPasses"]
    passes_comp = p["passesCompleted"]
    passes_att = p["passesAttempted"]
    prog_passes = p["progressivePasses"]
    long_passes = p["longPasses"]
    dribbles = p["dribbles"]
    dribbles_press = p["dribblesUnderPressure"]
    prog_carries = p["progressiveCarries"]
    tackles = p["tackles"]
    interceptions = p["interceptions"]
    dispossessed = p["dispossessed"]
    turnovers = p["turnovers"]
    distance = p["distance"]
    touches = p["touches"]

    attacking = min(
        3.2,
        1.35 * goals
        + 0.85 * assists
        + 0.30 * key_passes
        + 0.22 * sot
        + 0.08 * max(0, shots - sot),
    )

    failed_passes = max(0, passes_att - passes_comp)
    pass_vol = min(
        1.55,
        (0.18 * passes_comp + 0.09 * prog_passes + 0.06 * long_passes) / scale,
    )
    acc_bonus = 0.0
    if passes_att >= 2:
        acc = passes_comp / passes_att
        if acc >= 0.85:
            acc_bonus = 0.25
        elif acc >= 0.75:
            acc_bonus = 0.10
        elif acc < 0.55:
            acc_bonus = -0.25
    passing = pass_vol + acc_bonus - min(0.9, (0.16 * failed_passes) / scale)

    dribbling = min(
        1.1,
        (0.24 * dribbles + 0.14 * dribbles_press + 0.10 * prog_carries) / scale,
    )

    def_mult = 1.25 if p["position"] in ("GK", "CB", "LB", "RB", "CDM") else 1.0
    defending = min(
        1.65,
        def_mult * (0.42 * tackles + 0.34 * interceptions) / scale,
    )

    discipline = -min(
        1.4,
        (0.24 * dispossessed + 0.10 * max(0, turnovers - dispossessed)) / scale,
    )

    if p["keeper"]:
        activity = min(0.35, 0.05 * passes_comp + 0.008 * min(p["seconds"], 30))
    else:
        dist_per_min = (
            distance / max(1.0, p["seconds"] / 60.0) if p["seconds"] >= 6 else 0.0
        )
        activity = min(
            0.35,
            0.0018 * min(dist_per_min, 160.0) + 0.018 * min(touches, 12),
        )

    raw = base + attacking + passing + dribbling + defending + discipline + activity
    rating = round(max(3.0, min(10.0, raw)), 1)
    breakdown = {
        "base": base,
        "attacking": round(attacking, 2),
        "passing": round(passing, 2),
        "dribbling": round(dribbling, 2),
        "defending": round(defending, 2),
        "activity": round(activity, 2),
        "discipline": round(discipline, 2),
    }
    return rating, breakdown


def extract_window_touches(
    frames: list[dict],
    path: dict,
    track_lookup: dict,
    keeper_teams: dict[str, str],
):
    """Project 15 fps ball positions and map touches to canonical player keys."""
    positions = {}
    contacts = defaultdict(list)

    for i, pixel in sorted(path.items()):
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

        minute = player.get("minute", 0)
        local_f = player.get("local_frame", f)
        resolved = track_lookup.get((minute, local_f, player["id"]))
        if resolved:
            key, marker, raw_kit = resolved
        else:
            raw_kit = player["kit"]
            marker = player.get("keeper") if raw_kit == "gk" else player.get("marker")
            key = f"{raw_kit}-{marker}" if marker else f"{raw_kit}-{minute}-{player['id']}"

        team = raw_kit
        if raw_kit == "gk":
            if 25 < xy[0] < 80:
                continue
            team = keeper_teams.get(marker, "gk")

        contacts[key].append(
            PlayerTouch(i, xy, distance, player, marker, team, key, raw_kit)
        )

    return positions, contacts


def group_possessions(contacts: dict[str, list[PlayerTouch]]):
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


def opponent_nearby(frames: list[dict], ball_frame: int, xy: np.ndarray, team: str, radius: float):
    f_idx = min(len(frames) - 1, max(0, ball_frame // STRIDE))
    for p in frames[f_idx].get("people", []):
        if not p.get("xy"):
            continue
        p_kit = p["kit"]
        if p_kit in ("dark", "light") and team in ("dark", "light") and p_kit != team:
            if float(np.linalg.norm(xy - np.array(p["xy"]))) <= radius:
                return True
    return False


def detect_shot(touch: PlayerTouch, positions: dict, attack_dir: int):
    """Detect if the ball leaves `touch` rapidly toward the opponent goal."""
    goal_x = PITCH_W if attack_dir > 0 else 0.0
    dist_to_goal = abs(goal_x - touch.xy[0])
    if dist_to_goal > 36.0:
        return None

    future = [
        (f, positions[f])
        for f in range(touch.frame + 2, touch.frame + int(FPS * 1.4))
        if f in positions
    ]
    if len(future) < 3:
        return None
    end_f, end_xy = future[-1]
    dt = (end_f - touch.frame) / FPS
    delta = end_xy - touch.xy
    dx = delta[0] * attack_dir
    dist = float(np.linalg.norm(delta))
    speed = dist / max(dt, 1 / FPS)
    if dx < 6.5 or speed < 13.0 or abs(delta[0]) < 1e-3:
        return None

    t_goal = (goal_x - touch.xy[0]) / delta[0]
    if t_goal <= 0 or t_goal > 3.2:
        return None
    y_at_goal = touch.xy[1] + delta[1] * t_goal
    if not (24.0 <= y_at_goal <= 44.0):
        return None
    on_target = 29.5 <= y_at_goal <= 38.5
    return {"on_target": on_target, "distance": round(dist_to_goal, 1)}


def resolve_display_name(player: dict, match: dict) -> str:
    saved = (match.get("playerNames") or {}).get(player["key"])
    if saved:
        return saved
    if player.get("hud"):
        return player["hud"]
    if player.get("marker"):
        label = player["marker"].capitalize()
        return f"{label} keeper" if player["keeper"] else f"{label} marker"
    return f"Track {player['sampleId']}"


def build_bottom_hud_timeline(minute_data: dict[int, dict], minute_dirs: dict[int, dict], global_dir: dict):
    """Build per-team ball-holder HUD name timeline from bottom-left / bottom-right bars.

    Returns:
      team_bar_frames: dict[team, dict[global_vision_frame, (num, raw_name)]]
      canonical_names: dict[(team, num), str]  (e.g. ('light', 24) -> 'PALOMA #24')
      locked_hud: dict[team, str | None]       (if a team's bar is locked to one user)
      rotating_teams: set[str]                 (teams whose bottom bar rotates by ball holder)
    """
    team_num_names = defaultdict(lambda: defaultdict(Counter))
    minute_team_nums = defaultdict(lambda: defaultdict(Counter))
    raw_timeline = defaultdict(dict)  # team -> global_vision_frame -> (num, name)

    for minute in sorted(minute_data):
        frames = minute_data[minute].get("frames") or []
        mdir = minute_dirs.get(minute, global_dir)
        # Left goal team (attack_dir == +1) uses hudL; right goal team (-1) uses hudR.
        left_team = "dark" if mdir.get("dark", 1) > 0 else "light"
        right_team = "light" if left_team == "dark" else "dark"
        for local_i, f in enumerate(frames):
            g_i = minute * VISION_FPS + local_i
            for bar_key, team in (("hudL", left_team), ("hudR", right_team)):
                parsed = parse_hud_tag(f.get(bar_key))
                if parsed:
                    name, num = parsed
                    team_num_names[team][num][name] += 1
                    minute_team_nums[minute][team][num] += 1
                    raw_timeline[team][g_i] = (num, name)

    canonical_names = {}
    for team, nums in team_num_names.items():
        for num, name_counts in nums.items():
            best = name_counts.most_common(1)[0][0]
            canonical_names[(team, num)] = f"{best} #{num}"

    # Determine whether each team's bottom bar is locked (one user) or rotating (ball carrier).
    locked_hud = {}
    rotating_teams = set()
    for team in ("dark", "light"):
        all_nums = Counter()
        for m_counts in minute_team_nums.values():
            all_nums.update(m_counts.get(team, {}))
        total = sum(all_nums.values())
        if total == 0:
            continue
        top_num, top_cnt = all_nums.most_common(1)[0]
        if total >= 5 and top_cnt / total >= 0.85:
            locked_hud[team] = canonical_names[(team, top_num)]
        elif len(all_nums) >= 2:
            rotating_teams.add(team)

    return raw_timeline, canonical_names, locked_hud, rotating_teams


def attribute_match_goals(players: dict, match: dict, possession_log: list[dict]):
    """Integrate confirmed Goal & Assist events from match['events'] into player stats."""
    events = match.get("events") or []
    name_to_key = {}
    for key, p in players.items():
        for candidate in (
            (match.get("playerNames") or {}).get(key),
            p.get("hud"),
            resolve_display_name(p, match),
        ):
            if candidate:
                name_to_key[candidate.strip().lower()] = key

    def match_by_name(name: str):
        if not name:
            return None
        low = name.strip().lower()
        if low in name_to_key:
            return name_to_key[low]
        for known, key in name_to_key.items():
            if len(low) >= 3 and (low in known or known in low):
                return key
        return None

    for ev in events:
        if ev.get("type") != "Goal":
            continue
        t = float(ev["time"])
        scorer_key = match_by_name(ev.get("player", ""))
        if not scorer_key:
            recent = [
                rec
                for rec in possession_log
                if t - 8.0 <= rec["time"] <= t + 1.0
            ]
            shots = [r for r in recent if r.get("shot")]
            chosen = shots[-1] if shots else (recent[-1] if recent else None)
            if chosen:
                scorer_key = chosen["key"]
        if scorer_key and scorer_key in players:
            sp = players[scorer_key]
            sp["goals"] += 1
            sp["shots"] = max(sp["shots"], sp["goals"])
            sp["shotsOnTarget"] = max(sp["shotsOnTarget"], sp["goals"])
            sp["moments"].append(
                {
                    "time": round(t, 2),
                    "type": "Goal",
                    "note": ev.get("note") or "Goal scored",
                }
            )
            assist_ev = next(
                (
                    a
                    for a in events
                    if a.get("type") == "Assist" and abs(float(a["time"]) - t) <= 8.0
                ),
                None,
            )
            assister_key = (
                match_by_name(assist_ev.get("player", "")) if assist_ev else None
            )
            if not assister_key or assister_key == scorer_key:
                for key, cand in players.items():
                    if key == scorer_key or cand["team"] != sp["team"]:
                        continue
                    for m in reversed(cand["moments"]):
                        if (
                            m["type"] == "Pass"
                            and m.get("toKey") == scorer_key
                            and t - 7.5 <= m["time"] <= t
                        ):
                            assister_key = key
                            break
                    if assister_key:
                        break
            if assister_key and assister_key in players and assister_key != scorer_key:
                ap = players[assister_key]
                ap["assists"] += 1
                ap["keyPasses"] = max(ap["keyPasses"], ap["assists"])
                ap["moments"].append(
                    {
                        "time": round(t, 2),
                        "type": "Assist",
                        "note": f"Assisted {resolve_display_name(sp, match)}",
                    }
                )


def analyse_match_stats(
    match: dict,
    minute_data: dict[int, dict],
    ball_samples_fn,
    progress_cb=None,
):
    """Core testable pipeline computing per-player and team FC Clubs stats."""
    duration = float(match["duration"])
    lines = None
    kits_meta = None
    scoreboard_votes = Counter()
    all_selected = {}
    global_track_lookup = {}
    hud_by_minute = {}
    badge_by_minute = {}
    marked_kits = set()

    for minute in sorted(minute_data):
        data = minute_data[minute]
        if lines is None and data.get("lines"):
            lines = data["lines"]
        if kits_meta is None and data.get("kits"):
            kits_meta = data["kits"]
        frames = data.get("frames") or []
        for f in frames:
            if f.get("teams") and len(f["teams"]) == 2:
                scoreboard_votes[tuple(f["teams"])] += 1
        sel, lookup, hud, badges, mk = resolve_minute_identities(frames, minute)
        all_selected[minute] = sel
        hud_by_minute[minute] = hud
        badge_by_minute[minute] = badges
        marked_kits.update(mk)
        for (local_f, tid), val in lookup.items():
            global_track_lookup[(minute, local_f, tid)] = val

    if lines is None:
        lines = [p.round(3).tolist() for p in LINES]
    scoreboard_pair = (
        list(scoreboard_votes.most_common(1)[0][0]) if scoreboard_votes else None
    )

    # Collect raw per-player tracking samples across all minutes.
    player_samples = defaultdict(list)
    player_meta = {}
    player_tags = defaultdict(list)
    hud_votes_per_player = defaultdict(Counter)
    badge_totals = Counter()
    mapped_frames = 0

    for minute in sorted(all_selected):
        sel_frames = all_selected[minute]
        min_frames = minute_data[minute].get("frames") or []
        mapped_frames += sum(1 for f in min_frames if f.get("H"))
        hud_win = hud_by_minute[minute]
        badge_totals.update(badge_by_minute[minute])
        badge_win = winner(badge_by_minute[minute], 3)
        if badge_win and hud_win:
            hud_votes_per_player[badge_win[0]][hud_win] += 1

        for local_i, group in enumerate(sel_frames):
            global_i = minute * VISION_FPS + local_i
            time_s = minute + local_i / VISION_FPS
            for key, entry in group.items():
                p = entry["p"]
                player_samples[key].append((global_i, p["xy"]))
                if key not in player_meta:
                    player_meta[key] = {
                        "key": key,
                        "rawKit": p["kit"],
                        "marker": entry["marker"],
                        "keeper": p["kit"] == "gk",
                        "sampleTime": round(time_s, 2),
                        "sampleId": p["id"],
                    }
                if entry["confirmed"] and p.get("tag"):
                    player_tags[key].append((p["tag"], round(time_s, 2), p["id"]))

    # Pre-run ball tracking per minute window to capture possessions and keeper pass votes.
    window_ball_results = []
    gk_pass_votes = defaultdict(Counter)
    preset_gk = match.get("keeperTeams") or {}

    for start in range(0, int(math.ceil(duration)), 60):
        end = min(duration, start + 60)
        lo = max(0, start - OVERLAP)
        hi = min(duration, end + OVERLAP)
        frames = []
        for minute in range(lo // 60 * 60, int(math.ceil(hi)), 60):
            if minute not in minute_data:
                continue
            raw_frames = minute_data[minute].get("frames") or []
            s_idx = max(0, (lo - minute) * VISION_FPS)
            e_idx = int(math.ceil((hi - minute) * VISION_FPS))
            for local_i in range(s_idx, min(len(raw_frames), e_idx)):
                src = raw_frames[local_i]
                cloned_people = [
                    {**p, "minute": minute, "local_frame": local_i}
                    for p in src.get("people", [])
                ]
                frames.append(
                    {
                        "H": src.get("H"),
                        "ball": src.get("ball"),
                        "people": cloned_people,
                    }
                )
        samples = ball_samples_fn(lo, hi - lo, progress_cb)
        path = ball_path(samples, frames) if frames and samples else {}
        positions, contacts = extract_window_touches(
            frames, path, global_track_lookup, preset_gk
        )
        groups = group_possessions(contacts)
        for left, right in itertools.pairwise(groups):
            a, b = left[-1], right[0]
            if flight(a, b, positions, frames=frames, path=path):
                if a.raw_kit == "gk" and a.marker and b.raw_kit in ("dark", "light"):
                    gk_pass_votes[a.marker][b.raw_kit] += 1
                elif b.raw_kit == "gk" and b.marker and a.raw_kit in ("dark", "light"):
                    gk_pass_votes[b.marker][a.raw_kit] += 1
        window_ball_results.append((start, end, lo, frames, path, positions, groups))

    keeper_teams, global_dir, minute_dirs = infer_keeper_teams_and_directions(
        all_selected, preset_gk, gk_pass_votes
    )

    # Refresh touch teams now that keeper_teams is inferred.
    for _start, _end, _lo, _frames, _path, _positions, groups in window_ball_results:
        for g in groups:
            for touch in g:
                if touch.raw_kit == "gk":
                    touch.team = keeper_teams.get(touch.marker, "gk")

    # Link bottom-left / bottom-right HUD ball-holder names to tracks & markers!
    raw_timeline, canonical_names, locked_hud, rotating_teams = build_bottom_hud_timeline(
        minute_data, minute_dirs, global_dir
    )

    # If a team has a locked HUD bar (e.g. 'SAM #13') and a gold-star-badged marker,
    # ensure that marker receives the clean locked HUD name!
    global_badge_win = winner(badge_totals, 3)
    if global_badge_win:
        bkey = global_badge_win[0]
        bteam = player_meta.get(bkey, {}).get("rawKit")
        if bteam in locked_hud and locked_hud[bteam]:
            hud_votes_per_player[bkey][locked_hud[bteam]] += 10

    # Match rotating bottom-bar names to ball-holding players at possession time.
    track_to_hud_votes = defaultdict(Counter)
    for start, end, lo, _frames, _path, _positions, groups in window_ball_results:
        for g in groups:
            a, b = g[0], g[-1]
            t_mid = lo + ((a.frame + b.frame) / 2.0) / FPS
            if not (start <= t_mid < end):
                continue
            if a.team not in rotating_teams:
                continue
            tline = raw_timeline.get(a.team)
            if not tline:
                continue
            center_vf = int(round(t_mid * VISION_FPS))
            local_nums = Counter()
            for vf in range(center_vf - 5, center_vf + 7):
                if vf in tline:
                    local_nums[tline[vf][0]] += 1
            if local_nums:
                best_num = local_nums.most_common(1)[0][0]
                track_to_hud_votes[a.key][best_num] += 1

    # Remap unmarked tracks with matched HUD ball-holder names into unified player keys
    # (e.g. light-0-44 + light-60-12 -> light-p24 'PALOMA #24'), and attach names to markers.
    key_remap = {}
    hud_player_names = {}
    for old_key, num_votes in track_to_hud_votes.items():
        meta = player_meta.get(old_key)
        if not meta:
            continue
        team = (
            keeper_teams.get(meta["marker"], "gk")
            if meta["keeper"]
            else meta["rawKit"]
        )
        if team not in ("dark", "light"):
            continue
        best_num, cnt = num_votes.most_common(1)[0]
        cname = canonical_names.get((team, best_num))
        if not cname:
            continue
        if meta["marker"]:
            # Marked player: attach HUD name directly without changing marker key.
            hud_votes_per_player[old_key][cname] += cnt
        else:
            # Unmarked track: merge all tracks of this ball-holder under '{team}-p{num}'.
            new_key = f"{team}-p{best_num}"
            key_remap[old_key] = new_key
            hud_player_names[new_key] = cname

    if key_remap:
        merged_samples = defaultdict(list)
        merged_meta = {}
        merged_tags = defaultdict(list)
        for old_key, samples in player_samples.items():
            nk = key_remap.get(old_key, old_key)
            merged_samples[nk].extend(samples)
            if nk not in merged_meta:
                base_meta = dict(player_meta[old_key])
                base_meta["key"] = nk
                merged_meta[nk] = base_meta
            merged_tags[nk].extend(player_tags.get(old_key, []))
        # Deduplicate samples per global frame index for merged tracks.
        for nk, s_list in merged_samples.items():
            by_f = {}
            for gf, xy in s_list:
                by_f[gf] = xy
            merged_samples[nk] = sorted(by_f.items())
        player_samples = merged_samples
        player_meta = merged_meta
        player_tags = merged_tags

        for _start, _end, _lo, _frames, _path, _positions, groups in window_ball_results:
            for g in groups:
                for touch in g:
                    if touch.key in key_remap:
                        touch.key = key_remap[touch.key]

    # Initialize full player stat records.
    players = {}
    for key, samples in player_samples.items():
        meta = player_meta[key]
        min_needed = 2 if (meta["marker"] or key in hud_player_names) else 3
        if len(samples) < min_needed:
            continue
        team = (
            keeper_teams.get(meta["marker"], "gk")
            if meta["keeper"]
            else meta["rawKit"]
        )
        xs = [xy[0] for _, xy in samples]
        ys = [xy[1] for _, xy in samples]
        norm_xs = []
        norm_ys = []
        for g_idx, (x, y) in samples:
            m_key = (g_idx // (60 * VISION_FPS)) * 60
            adir = minute_dirs.get(m_key, global_dir).get(team, 1)
            norm_xs.append(x if adir > 0 else PITCH_W - x)
            norm_ys.append(y if adir > 0 else PITCH_H - y)
        avg_x, avg_y = float(np.mean(xs)), float(np.mean(ys))
        n_avg_x, n_avg_y = float(np.mean(norm_xs)), float(np.mean(norm_ys))
        pos = infer_position(n_avg_x, n_avg_y, meta["keeper"])
        dist_m, top_kmh, sprints = compute_physical_metrics(samples)

        max_pts = 320 if (meta["marker"] or key in hud_player_names) else 120
        step = max(1, len(samples) // max_pts)
        compact_pts = [
            [round(xy[0], 1), round(xy[1], 1)] for _, xy in samples[::step]
        ]

        hud_name = hud_player_names.get(key)
        if not hud_name and hud_votes_per_player[key]:
            top_h = hud_votes_per_player[key].most_common(1)[0]
            if len(hud_votes_per_player[key]) == 1 or top_h[1] >= 2:
                hud_name = top_h[0]

        tag_b64 = None
        sample_time = meta["sampleTime"]
        sample_id = meta["sampleId"]
        if player_tags[key]:
            mid = player_tags[key][len(player_tags[key]) // 2]
            tag_b64, sample_time, sample_id = mid

        players[key] = {
            "key": key,
            "team": team,
            "rawKit": meta["rawKit"],
            "marker": meta["marker"],
            "keeper": meta["keeper"],
            "hud": hud_name,
            "tag": tag_b64,
            "sampleTime": sample_time,
            "sampleId": sample_id,
            "position": pos,
            "seconds": round(len(samples) / VISION_FPS, 1),
            "distance": dist_m,
            "topSpeed": top_kmh,
            "sprints": sprints,
            "avgPos": [round(avg_x, 1), round(avg_y, 1)],
            "normPos": [round(n_avg_x, 1), round(n_avg_y, 1)],
            "points": compact_pts,
            "touches": 0,
            "possessionSeconds": 0.0,
            "passesCompleted": 0,
            "passesAttempted": 0,
            "groundPasses": 0,
            "groundPassesAttempted": 0,
            "lobPasses": 0,
            "lobPassesAttempted": 0,
            "passesReceived": 0,
            "passDistance": 0.0,
            "longPasses": 0,
            "progressivePasses": 0,
            "keyPasses": 0,
            "dribbles": 0,
            "dribblesUnderPressure": 0,
            "carryDistance": 0.0,
            "progressiveCarries": 0,
            "tackles": 0,
            "interceptions": 0,
            "possessionsWon": 0,
            "turnovers": 0,
            "dispossessed": 0,
            "shots": 0,
            "shotsOnTarget": 0,
            "goals": 0,
            "assists": 0,
            "passMap": [],
            "passTargets": Counter(),
            "moments": [],
        }

    # Process on-ball events from all windows using finalized keys & directions.
    possession_log = []
    team_possession_s = Counter()

    for start, end, lo, frames, path, positions, groups in window_ball_results:
        dispossessed_groups = set()
        pass_from_group = {}

        for idx, (left, right) in enumerate(itertools.pairwise(groups)):
            a, b = left[-1], right[0]
            when = lo + a.frame / FPS
            when_b = lo + b.frame / FPS
            in_win_a = start <= when < end
            in_win_b = start <= when_b < end
            gap = b.frame - a.frame
            gap_s = gap / FPS
            dist = float(np.linalg.norm(b.xy - a.xy))

            same_team = (
                a.team == b.team and a.team in ("dark", "light")
            ) or ("gk" in (a.team, b.team) and a.raw_kit != b.raw_kit)

            if same_team:
                style = (
                    pass_style(a, b, positions, frames=frames, path=path)
                    if a.key != b.key
                    else None
                )
                if style:
                    pass_from_group[idx + 1] = (a.key, when)
                    if in_win_a and a.key in players:
                        pa = players[a.key]
                        adir = minute_dirs.get(start, global_dir).get(pa["team"], 1)
                        prog = (b.xy[0] - a.xy[0]) * adir
                        into_box = (
                            (adir > 0 and b.xy[0] >= 88.5 and a.xy[0] < 88.5)
                            or (adir < 0 and b.xy[0] <= 16.5 and a.xy[0] > 16.5)
                        ) and (13.8 <= b.xy[1] <= 54.2)

                        pa["passesCompleted"] += 1
                        pa["passesAttempted"] += 1
                        if style == "lob":
                            pa["lobPasses"] += 1
                            pa["lobPassesAttempted"] += 1
                        else:
                            pa["groundPasses"] += 1
                            pa["groundPassesAttempted"] += 1
                        pa["passDistance"] += dist
                        if dist >= 22.0:
                            pa["longPasses"] += 1
                        if prog >= 10.0 or into_box:
                            pa["progressivePasses"] += 1
                        if into_box:
                            pa["keyPasses"] += 1
                        pa["passMap"].append(
                            [
                                round(float(a.xy[0]), 1),
                                round(float(a.xy[1]), 1),
                                round(float(b.xy[0]), 1),
                                round(float(b.xy[1]), 1),
                                1,
                                round(when, 2),
                                style,
                            ]
                        )
                        if b.key in players:
                            pa["passTargets"][b.key] += 1
                            players[b.key]["passesReceived"] += 1
                        to_label = (
                            resolve_display_name(players[b.key], match)
                            if b.key in players
                            else b.key
                        )
                        kind = "Lob pass" if style == "lob" else "Ground pass"
                        pa["moments"].append(
                            {
                                "time": round(when, 2),
                                "type": "Pass",
                                "style": style,
                                "toKey": b.key,
                                "distance": round(dist),
                                "note": f"{kind} to {to_label} ({dist:.0f} m)",
                            }
                        )
            elif gap_s <= 3.0 and dist <= gap_s * 38.0 + 4.5:
                is_tackle = dist < 5.5 and (
                    gap_s <= 0.65
                    or opponent_nearby(frames, a.frame, a.xy, a.team, 4.0)
                )
                if is_tackle:
                    dispossessed_groups.add(idx)
                    if in_win_b and b.key in players:
                        pb = players[b.key]
                        pb["tackles"] += 1
                        pb["possessionsWon"] += 1
                        pb["moments"].append(
                            {
                                "time": round(when_b, 2),
                                "type": "Tackle",
                                "note": "Won possession in a challenge",
                            }
                        )
                    if in_win_a and a.key in players:
                        pa = players[a.key]
                        pa["turnovers"] += 1
                        pa["dispossessed"] += 1
                else:
                    if in_win_b and b.key in players:
                        pb = players[b.key]
                        pb["interceptions"] += 1
                        pb["possessionsWon"] += 1
                        pb["moments"].append(
                            {
                                "time": round(when_b, 2),
                                "type": "Interception",
                                "note": "Recovered opponent ball",
                            }
                        )
                    inc_style = pass_style(a, b, positions, frames=frames, path=path)
                    if inc_style:
                        if in_win_a and a.key in players:
                            pa = players[a.key]
                            pa["passesAttempted"] += 1
                            if inc_style == "lob":
                                pa["lobPassesAttempted"] += 1
                            else:
                                pa["groundPassesAttempted"] += 1
                            pa["turnovers"] += 1
                            pa["passMap"].append(
                                [
                                    round(float(a.xy[0]), 1),
                                    round(float(a.xy[1]), 1),
                                    round(float(b.xy[0]), 1),
                                    round(float(b.xy[1]), 1),
                                    0,
                                    round(when, 2),
                                    inc_style,
                                ]
                            )
                    elif (
                        gap_s <= 1.8
                        and dist < 14.0
                        and in_win_a
                        and a.key in players
                    ):
                        players[a.key]["turnovers"] += 1

        for idx, g in enumerate(groups):
            a, b = g[0], g[-1]
            when_start = lo + a.frame / FPS
            when_end = lo + b.frame / FPS
            if not (start <= when_start < end):
                continue
            dur = min(6.0, max(1.0 / FPS, (b.frame - a.frame) / FPS))
            if a.team in ("dark", "light"):
                team_possession_s[a.team] += dur

            if a.key not in players:
                continue
            p = players[a.key]
            p["touches"] += 1
            p["possessionSeconds"] += dur

            carry_dist = float(np.linalg.norm(b.xy - a.xy))
            adir = minute_dirs.get(start, global_dir).get(p["team"], 1)
            prog = (b.xy[0] - a.xy[0]) * adir

            if dur >= 0.45 and carry_dist >= 3.0:
                p["dribbles"] += 1
                p["carryDistance"] += carry_dist
                if prog >= 5.0:
                    p["progressiveCarries"] += 1
                under_press = any(
                    opponent_nearby(frames, hit.frame, hit.xy, a.team, 4.2)
                    for hit in g[::2]
                )
                if under_press and idx not in dispossessed_groups:
                    p["dribblesUnderPressure"] += 1
                p["moments"].append(
                    {
                        "time": round(when_start, 2),
                        "type": "Dribble",
                        "note": (
                            f"Carried {carry_dist:.0f} m under pressure"
                            if under_press
                            else f"Carried ball {carry_dist:.0f} m"
                        ),
                    }
                )

            next_is_pass = (
                (idx + 1) in pass_from_group
                and pass_from_group[idx + 1][0] == a.key
            )
            shot = None
            if not next_is_pass and p["team"] in ("dark", "light"):
                shot = detect_shot(b, positions, adir)
                if shot:
                    p["shots"] += 1
                    if shot["on_target"]:
                        p["shotsOnTarget"] += 1
                    p["moments"].append(
                        {
                            "time": round(when_end, 2),
                            "type": "Shot",
                            "note": (
                                f"Shot on target ({shot['distance']:.0f} m)"
                                if shot["on_target"]
                                else f"Shot attempt ({shot['distance']:.0f} m)"
                            ),
                        }
                    )
                    if idx in pass_from_group:
                        passer_key, pass_t = pass_from_group[idx]
                        if (
                            passer_key in players
                            and passer_key != a.key
                            and when_end - pass_t <= 6.0
                        ):
                            players[passer_key]["keyPasses"] += 1

            possession_log.append(
                {
                    "time": when_end,
                    "key": a.key,
                    "team": p["team"],
                    "shot": bool(shot),
                }
            )

    attribute_match_goals(players, match, possession_log)

    final_players = []
    for _key, p in players.items():
        p["possessionSeconds"] = round(p["possessionSeconds"], 1)
        p["passDistance"] = round(p["passDistance"], 1)
        p["carryDistance"] = round(p["carryDistance"], 1)
        p["passAccuracy"] = (
            round(100.0 * p["passesCompleted"] / p["passesAttempted"])
            if p["passesAttempted"] > 0
            else None
        )
        p["avgPassLength"] = (
            round(p["passDistance"] / p["passesCompleted"], 1)
            if p["passesCompleted"] > 0
            else 0.0
        )
        p["rating"], p["ratingBreakdown"] = compute_rating(p, duration)
        p["passTargets"] = [
            {"key": tk, "count": cnt}
            for tk, cnt in p["passTargets"].most_common(5)
        ]
        p["moments"] = sorted(p["moments"], key=lambda m: m["time"])[:40]
        final_players.append(p)

    final_players.sort(
        key=lambda r: (
            r["rating"],
            r["goals"] + r["assists"],
            r["passesCompleted"],
            r["seconds"],
        ),
        reverse=True,
    )

    confirmed_pool = [p for p in final_players if p["marker"] or p.get("hud")]
    motm_pool = confirmed_pool if confirmed_pool else final_players
    motm_key = motm_pool[0]["key"] if motm_pool else None

    # Map scoreboard codes to teams when available (top row = home/left start team).
    team_clubs = {}
    if scoreboard_pair:
        home_team = "dark" if global_dir.get("dark", 1) > 0 else "light"
        away_team = "light" if home_team == "dark" else "dark"
        team_clubs[home_team] = scoreboard_pair[0]
        team_clubs[away_team] = scoreboard_pair[1]

    default_meta = {
        "dark": {"name": "Black", "hex": "#65beff"},
        "light": {"name": "White", "hex": "#f4f6f9"},
    }

    total_poss = sum(team_possession_s.values())
    teams = {}
    named_teams = set(marked_kits)
    for team_id in ("dark", "light"):
        members = [p for p in final_players if p["team"] == team_id]
        has_marked = any(p["marker"] and not p["keeper"] for p in members)
        has_hud_named = any(p.get("hud") for p in members)
        has_identities = has_marked or has_hud_named
        if has_identities:
            named_teams.add(team_id)
        rated_members = (
            [p for p in members if p["marker"] or p.get("hud")]
            if has_identities
            else members
        )
        p_comp = sum(p["passesCompleted"] for p in members)
        p_att = sum(p["passesAttempted"] for p in members)
        kinfo = (kits_meta or {}).get(team_id) or default_meta[team_id]
        color_name = kinfo["name"]
        club = team_clubs.get(team_id)
        label = f"{club} ({color_name})" if club else f"{color_name} team"
        teams[team_id] = {
            "label": label,
            "colorName": color_name,
            "hex": kinfo["hex"],
            "club": club,
            "possessionPct": (
                round(100.0 * team_possession_s[team_id] / total_poss)
                if total_poss > 0
                else 50
            ),
            "goals": sum(p["goals"] for p in members),
            "assists": sum(p["assists"] for p in members),
            "shots": sum(p["shots"] for p in members),
            "shotsOnTarget": sum(p["shotsOnTarget"] for p in members),
            "passesCompleted": p_comp,
            "passesAttempted": p_att,
            "groundPasses": sum(p["groundPasses"] for p in members),
            "lobPasses": sum(p["lobPasses"] for p in members),
            "passAccuracy": round(100.0 * p_comp / p_att) if p_att > 0 else None,
            "dribbles": sum(p["dribbles"] for p in members),
            "tackles": sum(p["tackles"] for p in members),
            "interceptions": sum(p["interceptions"] for p in members),
            "distance": round(sum(p["distance"] for p in members), 1),
            "avgRating": (
                round(float(np.mean([p["rating"] for p in rated_members])), 1)
                if rated_members
                else 0.0
            ),
            "playerCount": len(rated_members),
            "totalTracks": len(members),
            "hasMarkers": has_identities,
            "motmKey": rated_members[0]["key"] if rated_members else None,
        }

    kept_players = []
    unmarked_by_team = Counter()
    for p in final_players:
        if p["marker"] or p.get("hud"):
            kept_players.append(p)
        elif (
            p["touches"] > 0
            or p["goals"] > 0
            or p["assists"] > 0
            or p["possessionsWon"] > 0
        ):
            kept_players.append(p)
        elif p["seconds"] >= 3.0 and unmarked_by_team[p["team"]] < 36:
            unmarked_by_team[p["team"]] += 1
            kept_players.append(p)

    return {
        "version": 2,
        "mapped": mapped_frames,
        "duration": duration,
        "markedTeams": sorted(named_teams),
        "keeperTeams": keeper_teams,
        "attackDir": global_dir,
        "kits": kits_meta,
        "motmKey": motm_key,
        "lines": lines,
        "teams": teams,
        "players": kept_players,
    }


def scan(base: Path):
    match = json.loads(base.with_suffix(".json").read_text())
    duration = float(match["duration"])
    minute_data = {}
    for minute in range(0, int(math.ceil(duration)), 60):
        seg = Path(f"{base}.vision-v3-{minute}")
        if not seg.exists():
            seg = Path(f"{base}.vision-v2-{minute}")
        if seg.exists():
            minute_data[minute] = json.loads(seg.read_text())

    def read_ball_samples(lo: float, length: float, progress_cb):
        samples = []
        for i, f in enumerate(decode(str(base) + ".mp4", lo, length, fps=FPS)):
            if i % FPS == 0 and progress_cb:
                progress_cb(min(duration, lo + i / FPS))
            samples.append(frame_data(f, ball_only=True))
        return samples

    def report(sec: float):
        print(json.dumps({"progress": sec}), flush=True)

    return analyse_match_stats(match, minute_data, read_ball_samples, report)


if __name__ == "__main__":
    print(json.dumps({"stats": scan(Path(sys.argv[1]))}, separators=(",", ":")))
