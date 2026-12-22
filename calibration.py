"""Estimate a planar mapping for wide, near-level FC broadcast cameras."""

import itertools

import cv2 as cv
import numpy as np
from scipy.optimize import least_squares


# Normalised 105 x 68 pitch. Line coordinates are in metres.
def markings():
    paths = [[(0, 0), (105, 0), (105, 68), (0, 68), (0, 0)], [(52.5, 0), (52.5, 68)]]
    angle = np.linspace(0, 2 * np.pi, 64)
    paths.append(np.c_[52.5 + 9.15 * np.cos(angle), 34 + 9.15 * np.sin(angle)])
    for goal, sign in [(0, 1), (105, -1)]:
        for depth, width in [(16.5, 20.16), (5.5, 9.16)]:
            x = goal + sign * depth
            paths.append(
                [
                    (goal, 34 - width),
                    (x, 34 - width),
                    (x, 34 + width),
                    (goal, 34 + width),
                ]
            )
        angle = np.linspace(-np.arccos(5.5 / 9.15), np.arccos(5.5 / 9.15), 24)
        paths.append(
            np.c_[goal + sign * (11 + 9.15 * np.cos(angle)), 34 + 9.15 * np.sin(angle)]
        )
    return [np.asarray(p, dtype=np.float64) for p in paths]


LINES = markings()
GROUND = np.vstack(
    [
        np.linspace(a, b, max(2, int(np.linalg.norm(b - a))))
        for p in LINES
        for a, b in itertools.pairwise(p)
    ]
)
# Roboflow 32-point model. Some virtual intersections have no painted corner.
KEYS = np.array(
    [(0, y) for y in [0, 13.84, 24.84, 43.16, 54.16, 68]]
    + [(5.5, 24.84), (5.5, 43.16), (11, 34)]
    + [(16.5, y) for y in [13.84, 24.84, 43.16, 54.16]]
    + [(52.5, y) for y in [0, 24.85, 43.15, 68]]
    + [(88.5, y) for y in [13.84, 24.84, 43.16, 54.16]]
    + [(94, 34), (99.5, 24.84), (99.5, 43.16)]
    + [(105, y) for y in [0, 13.84, 24.84, 43.16, 54.16, 68]]
    + [(43.35, 34), (61.65, 34)]
)


def project(H, points):
    return cv.perspectiveTransform(
        np.ascontiguousarray(points, np.float64).reshape(1, -1, 2), H
    )[0]


# Rectify the convergence of vertical markings about the camera centre.
def rect(y, k=0.0009):
    return (y - 360) / (1 + k * (y - 360))


def matrix(anchor, params):
    x, sx, mid, sy, tilt, k = params
    offset = x - 640 - anchor * sx
    v = mid - 34 * sy
    return np.array(
        [
            [sx, tilt * sy - 640 * k * sy, 640 * (1 - k * v) + offset + tilt * v],
            [0, (1 - 360 * k) * sy, 360 + (1 - 360 * k) * v],
            [0, -k * sy, 1 - k * v],
        ]
    )


def line_mask(f):
    gray = cv.cvtColor(f, cv.COLOR_BGR2GRAY)
    mask = cv.inRange(f, (114, 132, 118), (255, 255, 255))
    mask &= cv.threshold(
        cv.subtract(gray, cv.blur(gray, (15, 15))), 15, 255, cv.THRESH_BINARY
    )[1]
    mask[:32] = 0
    mask[:100, :200] = 0
    mask[:100, 935:] = 0
    mask[630:, :340] = 0
    mask[630:, 930:] = 0
    return mask


def near_lines(dt, xy):
    return cv.remap(
        dt,
        xy.astype("f").reshape(1, -1, 2),
        None,
        cv.INTER_LINEAR,
        borderMode=cv.BORDER_CONSTANT,
        borderValue=40,
    ).ravel()


def proposals(mask):
    segments = cv.HoughLinesP(
        mask, 1, np.pi / 540, 60, minLineLength=135, maxLineGap=24
    )
    if segments is None:
        return
    candidates = []
    for x, y, X, Y in segments.reshape(-1, 4).tolist():
        if abs(Y - y) < 210 or abs(X - x) > 0.66 * abs(Y - y):
            continue
        slope = (X - x) / (Y - y)
        centre = x + slope * (360 - y)
        if abs(slope - 0.0009 * (centre - 640)) < 0.095:
            candidates.append((abs(Y - y), centre, slope, min(y, Y), max(y, Y)))
    seen = []
    for h, x, slope, a, b in sorted(candidates, reverse=True):
        if any(abs(x - p) < 15 for p in seen):
            continue
        seen.append(x)
        if len(seen) > 3:
            break
        tilt = slope - 0.0009 * (x - 640)
        # Full-height halfway line and shorter penalty area edges have
        # different possible endpoints and surrounding markings.
        if h > 425 or a < 103:
            mid = rect(a) + 34 * 10.7
            if b > 660 and b < 716:
                mid = (rect(a) + rect(b)) / 2
            yield 52.5, [x, 27.4, np.clip(mid, -110, 50), 10.7, tilt, 0.0009]
        if h < 535 and (a > 64 or b < 620):
            k = 0.00090
            sy = (rect(b, k) - rect(a, k)) / 40.32
            if not 8.5 < sy < 14:
                sy = 11.2
            mid = rect(a) + 20.16 * sy
            if b < 630 and b > 390:
                mid = rect(b) - 20.16 * sy
            for anchor in [16.5, 88.5]:
                yield anchor, [x, sy * 2.54, mid, sy, tilt, k]


def evidence(H, dt):
    xy = project(H, GROUND)
    visible = (xy[:, 0] > 4) & (xy[:, 0] < 1276) & (xy[:, 1] > 32) & (xy[:, 1] < 716)
    points = xy[visible]
    if len(points) < 48:
        return 0
    d = near_lines(dt, points)
    return float(np.sum(np.maximum(0, 1 - d / 13)) / max(130, len(points)) ** 0.58)


def fit(f, keys):
    mask = line_mask(f)
    dt = cv.distanceTransform(255 - mask, cv.DIST_L2, 3)
    # Score the learned homography on visible markings as a safeguard
    # against confident but incorrect extrapolation on game graphics.
    best = None
    quality = 0
    if len(keys) == 32:
        xy = np.array(keys)
        valid = (
            (xy[:, 2] > 0.68)
            & (xy[:, 0] > 8)
            & (xy[:, 0] < 1272)
            & (xy[:, 1] > 8)
            & (xy[:, 1] < 712)
        )
        if sum(valid) >= 6:
            model, inliers = cv.findHomography(KEYS[valid], xy[valid, :2], cv.RANSAC, 9)
            if (
                model is not None
                and inliers.sum() >= 6
                and abs(np.linalg.det(model)) > 1e-5
            ):
                corners = project(
                    np.linalg.inv(model), [[0, 0], [1280, 0], [1280, 720], [0, 720]]
                )
                if (
                    cv.isContourConvex(corners.astype("f"))
                    and 15 < corners[1, 0] - corners[0, 0] < 105
                    and 20 < corners[3, 1] - corners[0, 1] < 110
                ):
                    quality = evidence(model, dt)
                    best = model
    best_source = "Keypoints"
    ranked = []
    for anchor, params in proposals(mask):
        ranked.append((evidence(matrix(anchor, params), dt), anchor, params))
    for initial, anchor, p in sorted(ranked, reverse=True)[:3]:
        if initial < 0.8:
            continue
        scales = np.array([4, 2.8, 45, 1.55, 0.022, 0.00009])

        def residual(u, anchor=anchor, p=p, scales=scales):
            image = project(matrix(anchor, p + scales * u), GROUND)
            return np.r_[np.minimum(near_lines(dt, image), 35), u * 5]

        # OpenCV remap uses 1/32 pixel increments. Explicit finite differences
        # prevent a zero gradient at the initial pose.
        def jac(u):
            base = residual(u)
            return np.stack(
                [(residual(u + d) - base) / 0.04 for d in np.eye(6) * 0.04], axis=1
            )

        u = least_squares(
            residual,
            np.zeros(6),
            jac=jac,
            max_nfev=14,
            loss="soft_l1",
            f_scale=7,
            bounds=(-2, 2),
            xtol=0.005,
        ).x
        H = matrix(anchor, p + scales * u)
        score = evidence(H, dt)
        if score > quality:
            quality = score
            best = H
            best_source = "Field lines"
    if best is None or quality < 4.4:
        return None
    return best, best_source, round(quality, 2)
