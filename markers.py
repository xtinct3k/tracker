"""Clubs overlays at the preview's 720p reference size."""

import base64
import re
import shutil
import subprocess

import cv2 as cv
import numpy as np

# Approximate RGB of triangle interiors after video chroma subsampling.
PALETTE = {
    "silver": (152, 170, 123),
    "olive": (98, 111, 38),
    "purple": (121, 63, 155),
    "aqua": (147, 200, 151),
    "green": (119, 223, 137),
    "indigo": (96, 108, 115),
    "yellow": (215, 232, 109),
    "blue": (167, 181, 179),
    "pink": (164, 84, 92),
    "orange": (187, 164, 73),
    "white": (227, 239, 200),
}
RGB = np.array(list(PALETTE.values()))
TEMPLATE = np.array(
    [
        [120] * 10,
        [120] + [45] * 8 + [120],
        [120, 68, 70, 130, 132, 132, 130, 70, 68, 120],
        [120, 115, 50, 150, 166, 166, 150, 50, 115, 120],
        [120, 120, 95, 55, 163, 163, 55, 95, 120, 120],
        [120, 120, 120, 54, 137, 137, 54, 120, 120, 120],
        [120, 120, 120, 98, 55, 55, 98, 120, 120, 120],
        [120, 120, 120, 118, 60, 60, 118, 120, 120, 120],
        [120] * 10,
    ],
    np.uint8,
)
DIM = TEMPLATE.copy()
DIM[2:6][DIM[2:6] > 120] = 98
DARK_TRI = TEMPLATE.copy()
DARK_TRI[1, 1:9] = 38
DARK_TRI[2:6][DARK_TRI[2:6] > 120] = 86
TEMPLATES = (TEMPLATE, DIM, DARK_TRI)
TESSERACT = shutil.which("tesseract")


def _ocr_line(crop, dark_bg=False, scale=3):
    if not TESSERACT or crop.size == 0:
        return ""
    gray = cv.cvtColor(crop, cv.COLOR_BGR2GRAY)
    if dark_bg:
        if gray.mean() > 145 or (gray > 160).mean() < 0.012:
            return ""
        proc = cv.threshold(gray, 145, 255, cv.THRESH_BINARY_INV)[1]
    else:
        if (crop > 200).mean() < 0.40:
            return ""
        proc = gray
    big = cv.resize(proc, None, fx=scale, fy=scale, interpolation=cv.INTER_CUBIC)
    big = cv.copyMakeBorder(big, 12, 12, 12, 12, cv.BORDER_CONSTANT, value=255)
    try:
        return (
            subprocess.run(
                [TESSERACT, "stdin", "stdout", "--psm", "7"],
                input=cv.imencode(".png", big)[1].tobytes(),
                capture_output=True,
                timeout=2,
            )
            .stdout.decode(errors="ignore")
            .strip()
        )
    except (OSError, subprocess.TimeoutExpired):
        return ""


def _clean_player_text(name: str, num: str):
    num_i = int(num)
    if not (1 <= num_i <= 99):
        return None
    name = re.sub(r"[^A-Za-z0-9 .'-]", " ", name)
    name = re.sub(r"\s+", " ", name).strip(" .'-")
    letters = re.sub(r"[^A-Za-z]", "", name)
    if len(letters) < 2 or len(name) > 22:
        return None
    return f"{name} #{num_i}"


def hud_name(frame):
    if not TESSERACT:
        return None
    strip = frame[43:60, 988:1150]
    if np.mean(strip > 210) < 0.50:
        return None
    text = _ocr_line(strip, dark_bg=False, scale=4)
    if not text:
        return None
    text = text.replace(",", ".")
    parsed = re.search(r"(\d{1,2})\s*([A-Za-z][A-Za-z0-9 .'-]{1,21})$", text)
    if parsed:
        return _clean_player_text(parsed[2], parsed[1])
    return None


def bottom_bar_left(frame):
    left_txt = _ocr_line(frame[649:670, 65:225], dark_bg=True, scale=3)
    if left_txt:
        m = re.search(r"(?:^|\s)(\d{1,2})\s+([A-Za-z][A-Za-z0-9 .'-]{1,18})$", left_txt)
        if m:
            return _clean_player_text(m[2], m[1])
    return None


def bottom_bar_right(frame):
    right_txt = _ocr_line(frame[649:670, 1055:1215], dark_bg=True, scale=3)
    if right_txt:
        m = re.search(r"^([A-Za-z][A-Za-z0-9 .'-]{1,18})\s+(\d{1,2})(?:\s|$)", right_txt)
        if m:
            return _clean_player_text(m[1], m[2])
    return None


def bottom_bars(frame):
    """Read active player names from bottom-left and bottom-right FC Clubs HUD bars."""
    if not TESSERACT:
        return None, None
    return bottom_bar_left(frame), bottom_bar_right(frame)


class HudReader:
    """Cache-aware HUD OCR: only invokes Tesseract when a HUD bar visibly changes."""

    def __init__(self):
        self._prev = {}
        self._val = {}

    def _read_cached(self, key, crop, fn):
        if not TESSERACT or crop.size == 0:
            return None
        gray = cv.cvtColor(crop, cv.COLOR_BGR2GRAY)
        prev = self._prev.get(key)
        if prev is not None and prev.shape == gray.shape:
            if float(np.mean(np.abs(gray.astype(np.int16) - prev.astype(np.int16)))) < 4.5:
                return self._val.get(key)
        self._prev[key] = gray
        val = fn()
        self._val[key] = val
        return val

    def hud(self, frame):
        return self._read_cached("hud", frame[43:60, 988:1150], lambda: hud_name(frame))

    def bottom(self, frame):
        left = self._read_cached(
            "botL", frame[649:670, 65:225], lambda: bottom_bar_left(frame)
        )
        right = self._read_cached(
            "botR", frame[649:670, 1055:1215], lambda: bottom_bar_right(frame)
        )
        return left, right


def scoreboard_teams(frame):
    """Read top-left FC Clubs scoreboard club abbreviations (e.g. ['APX', 'EFC'])."""
    if not TESSERACT:
        return None
    codes = []
    for y0, y1 in ((39, 56), (56, 73)):
        txt = _ocr_line(frame[y0:y1, 103:152], dark_bg=False, scale=4)
        cleaned = re.sub(r"[^A-Z0-9]", "", txt.upper())
        if 2 <= len(cleaned) <= 4:
            codes.append(cleaned)
        else:
            return None
    return codes if len(codes) == 2 and codes[0] != codes[1] else None


def _keeper_color(shirt):
    if not shirt.size:
        return None
    arr = shirt.astype(float)
    b, g, r = arr.transpose(2, 0, 1)
    if np.mean((b > 100) & (g > 115) & (r < 0.66 * g)) > 0.16:
        return "cyan"
    if np.mean((b > 85) & (b > 1.45 * g) & (r > g)) > 0.16:
        return "violet"
    hsv = cv.cvtColor(shirt, cv.COLOR_BGR2HSV)
    nongrass = ~((hsv[:, :, 0] >= 28) & (hsv[:, :, 0] <= 78) & (hsv[:, :, 1] > 45))
    pix = hsv[nongrass] if nongrass.sum() >= 6 else hsv.reshape(-1, 3)
    h, s, v = np.median(pix, axis=0)
    if s < 42:
        return "white" if v > 155 else "black"
    if h < 12 or h >= 165:
        return "red"
    if h < 23:
        return "orange"
    if h < 38:
        return "yellow"
    if h < 82:
        return "green"
    if h < 102:
        return "cyan"
    if h < 132:
        return "blue"
    return "violet"


def read_marker(frame, person):
    x, y, w, h = person["box"]
    a = x + w // 2
    if person["kit"] == "gk":
        shirt = frame[y + h // 5 : y + 3 * h // 5, x + w // 5 : x + 4 * w // 5]
        if kc := _keeper_color(shirt):
            person["keeper"] = kc
    top = max(0, y - 28)
    left = max(0, a - 24)
    right = min(frame.shape[1], a + 24)
    if y < 14 or right - left < 12 or y + 2 - top < 12:
        return
    q = frame[top : y + 2, left:right]
    g = cv.cvtColor(q, cv.COLOR_BGR2GRAY)
    score, (u, v) = max(
        cv.minMaxLoc(cv.matchTemplate(g, t, cv.TM_CCOEFF_NORMED))[1::2]
        for t in (TEMPLATE, DIM)
    )
    if score < 0.56 or v < 2:
        return
    # Verify actual dark top-bar outline of the FC Clubs triangle to reject grass noise.
    outline = float(g[v + 1, u + 1 : u + 9].mean())
    if outline > 96:
        return
    color = q[v + 2 : v + 5, u + 4 : u + 6].reshape(-1, 3).mean(axis=0)[::-1]
    distances = np.linalg.norm(RGB - color, axis=1)
    i = distances.argmin()
    marker = list(PALETTE)[i]
    # Olive is close to grass shade, so require strong template evidence for it.
    if marker == "olive" and score < 0.62:
        return
    max_dist = 42 if score >= 0.61 else 32
    if marker == "white" or distances[i] > max_dist:
        return
    person["marker"] = marker
    # A gold star disc above the triangle indicates the local HUD player.
    cx, cy = left + u + 5, top + v + 3
    if tag := nameplate(frame, cx, cy):
        person["tag"] = tag
    if cy < 24:
        return
    badge = frame[cy - 19 : cy - 9, cx - 5 : cx + 5]
    if np.mean(cv.inRange(badge, (0, 175, 170), (150, 255, 255))) > 100:
        person["badge"] = True


# The nameplate's monitor + controller icon is much more stable than the
# letters, which can be only four pixels high. Preserve the original crop.
ICON = np.zeros((15, 18), np.uint8)
cv.rectangle(ICON, (0, 0), (17, 10), 200, 1)
cv.rectangle(ICON, (3, 7), (14, 12), 255, -1)
ICON[13:, 2:6] = ICON[13:, 12:16] = 255


def nameplate(frame, cx, cy):
    if cx < 58 or cx + 58 > 1280 or cy < 33:
        return
    patch = frame[cy - 33 : cy, cx - 58 : cx + 58]
    gray = cv.cvtColor(patch[:, :58], cv.COLOR_BGR2GRAY)
    _, score, _, (u, v) = cv.minMaxLoc(
        cv.matchTemplate(gray, ICON, cv.TM_CCOEFF_NORMED)
    )
    if score < 0.59 or not 9 <= u <= 38 or not 7 <= v <= 17:
        return
    strip = patch[max(0, v - 2) : v + 16]
    if strip[:, :, 1].max() < 180:
        return
    return base64.b64encode(
        cv.imencode(".jpg", strip, [cv.IMWRITE_JPEG_QUALITY, 95])[1]
    ).decode()
