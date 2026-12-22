import unittest

import numpy as np

from stats import (
    analyse_match_stats,
    compute_physical_metrics,
    compute_rating,
    infer_position,
)


def make_player_dict(**overrides):
    base = {
        "key": "dark-yellow",
        "team": "dark",
        "marker": "yellow",
        "keeper": False,
        "position": "CM",
        "seconds": 60.0,
        "distance": 120.0,
        "touches": 4,
        "passesCompleted": 0,
        "passesAttempted": 0,
        "progressivePasses": 0,
        "longPasses": 0,
        "keyPasses": 0,
        "dribbles": 0,
        "dribblesUnderPressure": 0,
        "progressiveCarries": 0,
        "tackles": 0,
        "interceptions": 0,
        "dispossessed": 0,
        "turnovers": 0,
        "shots": 0,
        "shotsOnTarget": 0,
        "goals": 0,
        "assists": 0,
    }
    base.update(overrides)
    return base


class StatsEngineTests(unittest.TestCase):
    def test_position_inference(self):
        self.assertEqual(infer_position(5.0, 34.0, True), "GK")
        self.assertEqual(infer_position(22.0, 34.0, False), "CB")
        self.assertEqual(infer_position(25.0, 10.0, False), "LB")
        self.assertEqual(infer_position(25.0, 58.0, False), "RB")
        self.assertEqual(infer_position(45.0, 34.0, False), "CDM")
        self.assertEqual(infer_position(64.0, 34.0, False), "CAM")
        self.assertEqual(infer_position(80.0, 34.0, False), "ST")
        self.assertEqual(infer_position(80.0, 12.0, False), "LW")
        self.assertEqual(infer_position(80.0, 56.0, False), "RW")

    def test_physical_metrics_rejects_glitches_and_counts_sprints(self):
        # Smooth sprint at 7.5 m/s (27 km/h) for 2 seconds (10 frames at 5 fps),
        # with one single-frame teleport glitch injected in the middle.
        samples = []
        for i in range(12):
            if i == 5:
                samples.append((i, [99.0, 60.0]))  # glitch teleport
            else:
                samples.append((i, [20.0 + i * 1.5, 34.0]))
        dist, top_speed, sprints = compute_physical_metrics(samples)
        self.assertGreater(dist, 12.0)
        self.assertLess(dist, 22.0)
        self.assertGreater(top_speed, 22.0)
        self.assertLessEqual(top_speed, 35.5)
        self.assertEqual(sprints, 1)

    def test_rating_bounds_and_differentiation(self):
        quiet = make_player_dict()
        star = make_player_dict(
            goals=2,
            assists=1,
            shots=3,
            shotsOnTarget=2,
            passesCompleted=8,
            passesAttempted=9,
            progressivePasses=3,
            keyPasses=2,
            dribbles=3,
            tackles=1,
        )
        poor = make_player_dict(
            passesCompleted=0,
            passesAttempted=5,
            dispossessed=4,
            turnovers=6,
        )
        r_quiet, bd_quiet = compute_rating(quiet, 60)
        r_star, bd_star = compute_rating(star, 60)
        r_poor, _ = compute_rating(poor, 60)

        self.assertGreater(r_star, r_quiet)
        self.assertGreater(r_quiet, r_poor)
        self.assertGreaterEqual(r_poor, 3.0)
        self.assertLessEqual(r_star, 10.0)
        self.assertEqual(bd_quiet["base"], 6.0)
        self.assertGreater(bd_star["attacking"], 2.0)

    def test_end_to_end_synthetic_match_stats(self):
        # 10-second synthetic clip:
        # Identity homography: 1 m = 10 px, offset (100, 20)
        H = [10, 0, 100, 0, 10, 20, 0, 0, 1]
        vision_frames = []
        for i in range(50):  # 10 s at 5 fps
            t = i / 5.0
            # dark-yellow carries from x=30..36 then passes to dark-blue at x=52
            yx = 30.0 + min(6.0, t * 3.0)
            people = [
                {
                    "id": 1,
                    "kit": "dark",
                    "marker": "yellow",
                    "badge": True,
                    "xy": [yx, 34.0],
                    "box": [int(yx * 10 + 90), 320, 20, 40],
                    "score": 0.92,
                },
                {
                    "id": 2,
                    "kit": "dark",
                    "marker": "blue",
                    "xy": [52.0, 34.0],
                    "box": [610, 320, 20, 40],
                    "score": 0.91,
                },
                {
                    "id": 3,
                    "kit": "gk",
                    "keeper": "cyan",
                    "xy": [6.0, 34.0],
                    "box": [150, 320, 20, 40],
                    "score": 0.90,
                },
                {
                    "id": 4,
                    "kit": "gk",
                    "keeper": "violet",
                    "xy": [99.0, 34.0],
                    "box": [1080, 320, 20, 40],
                    "score": 0.90,
                },
                {
                    "id": 5,
                    "kit": "light",
                    "xy": [72.0, 34.0],
                    "box": [810, 320, 20, 40],
                    "score": 0.89,
                },
            ]
            frame = {"H": H, "people": people, "ball": None}
            if i % 15 == 0:
                frame["hud"] = "SINGH #10"
            vision_frames.append(frame)

        # Synthetic 15 fps ball trajectory:
        # 0.0-2.0s: at dark-yellow (x=30..36, y=34)
        # 2.0-3.0s: straight flight from x=36 to x=52 (16 m/s)
        # 3.0-4.2s: at dark-blue (x=52, y=34)
        # 4.2-5.4s: intercepted pass flight from dark-blue (52) to light (72)
        # 5.4-6.4s: held by light at x=72
        def fake_ball_samples(lo, length, cb):
            n = int(round(length * 15))
            out = []
            for f in range(n):
                t = lo + f / 15.0
                if t <= 2.0:
                    bx = 30.0 + t * 3.0
                elif t <= 3.0:
                    bx = 36.0 + (t - 2.0) * 16.0
                elif t <= 4.2:
                    bx = 52.0
                elif t <= 5.4:
                    bx = 52.0 + ((t - 4.2) / 1.2) * 20.0
                elif t <= 6.4:
                    bx = 72.0
                else:
                    out.append(([], []))
                    continue
                px = int(round(bx * 10 + 100))
                py = int(round(34.0 * 10 + 20))
                # Quality score high enough for detect.track
                out.append(([(px, py, 2.2)], []))
            return out

        match = {
            "id": "synth",
            "duration": 10.0,
            "events": [
                {
                    "time": 4.0,
                    "type": "Goal",
                    "player": "Dark",
                    "note": "Test goal",
                }
            ],
            "playerNames": {"dark-blue": "Blazer"},
        }
        res = analyse_match_stats(
            match,
            {0: {"start": 0, "fps": 5, "frames": vision_frames}},
            fake_ball_samples,
        )

        self.assertEqual(res["mapped"], 50)
        self.assertEqual(res["markedTeams"], ["dark"])
        # Keeper teams auto-inferred from defensive lines: cyan -> dark (left), violet -> light (right)
        self.assertEqual(res["keeperTeams"].get("cyan"), "dark")
        self.assertEqual(res["keeperTeams"].get("violet"), "light")
        self.assertEqual(res["attackDir"]["dark"], 1)

        by_key = {p["key"]: p for p in res["players"]}
        yellow = by_key["dark-yellow"]
        blue = by_key["dark-blue"]
        light = by_key["light-0-5"]

        self.assertEqual(yellow["hud"], "SINGH #10")
        self.assertEqual(yellow["dribbles"], 1)
        self.assertEqual(yellow["passesCompleted"], 1)
        self.assertEqual(yellow["progressivePasses"], 1)
        self.assertEqual(blue["passesReceived"], 1)
        # Goal at t=4.0s attributed to dark-blue, assist to dark-yellow!
        self.assertEqual(blue["goals"], 1)
        self.assertEqual(yellow["assists"], 1)
        # Intercepted pass from blue -> light
        self.assertEqual(light["interceptions"], 1)
        self.assertGreaterEqual(blue["passesAttempted"], 1)
        self.assertEqual(blue["turnovers"], 1)
        self.assertEqual(res["teams"]["dark"]["goals"], 1)
        self.assertIn(res["motmKey"], ("dark-yellow", "dark-blue"))

    def test_bottom_hud_ball_holder_merges_and_names_players(self):
        H = [10, 0, 100, 0, 10, 20, 0, 0, 1]
        # 10 s clip with Red (dark) attacking right (+1, hudL locked to SAM #13)
        # and Blue (light) attacking left (-1, hudR rotating between PALOMA #24 and DIABLO #17).
        frames = []
        for i in range(50):
            t = i / 5.0
            f = {
                "H": H,
                "hudL": "SAM #13",
                "hudR": "PALOMA #24" if t < 4.5 else "DIABLO #17",
                "teams": ["APX", "EFC"],
                "people": [
                    {
                        "id": 1,
                        "kit": "dark",
                        "marker": "orange",
                        "badge": True,
                        "xy": [35.0, 34.0],
                        "box": [440, 320, 20, 40],
                        "score": 0.9,
                    },
                    {
                        "id": 10 if t < 4.5 else 11,
                        "kit": "light",
                        "xy": [60.0, 34.0] if t < 4.5 else [78.0, 34.0],
                        "box": [690, 320, 20, 40],
                        "score": 0.9,
                    },
                    {
                        "id": 99,
                        "kit": "gk",
                        "keeper": "navy",
                        "xy": [98.0, 34.0],
                        "box": [1070, 320, 20, 40],
                        "score": 0.9,
                    },
                ],
            }
            frames.append(f)

        # Ball held by light id=10 (0.5..2.5s -> PALOMA #24), then flies to light id=11 (5.0..7.0s -> DIABLO #17)
        def fake_ball(lo, length, cb):
            out = []
            for k in range(int(round(length * 15))):
                t = lo + k / 15.0
                if 0.5 <= t <= 2.5:
                    bx = 60.0
                elif 5.0 <= t <= 7.0:
                    bx = 78.0
                else:
                    out.append(([], []))
                    continue
                out.append(([(int(bx * 10 + 100), 360, 2.2)], []))
            return out

        kits = {
            "dark": {"name": "Red", "hex": "#d46642", "rgb": [212, 102, 66]},
            "light": {"name": "Blue", "hex": "#5087d8", "rgb": [80, 135, 216]},
        }
        res = analyse_match_stats(
            {"id": "rb", "duration": 10.0, "events": []},
            {0: {"start": 0, "fps": 5, "kits": kits, "frames": frames}},
            fake_ball,
        )
        by_key = {p["key"]: p for p in res["players"]}
        self.assertEqual(by_key["dark-orange"]["hud"], "SAM #13")
        self.assertIn("light-p24", by_key)
        self.assertEqual(by_key["light-p24"]["hud"], "PALOMA #24")
        self.assertIn("light-p17", by_key)
        self.assertEqual(by_key["light-p17"]["hud"], "DIABLO #17")
        self.assertEqual(res["teams"]["dark"]["label"], "APX (Red)")
        self.assertEqual(res["teams"]["light"]["label"], "EFC (Blue)")

    def test_ground_vs_lob_pass_classification(self):
        from passes import Touch, pass_style

        # Identity-like homography: 1 m = 10 px, offset (100, 20)
        H = [10, 0, 100, 0, 10, 20, 0, 0, 1]
        frames = [{"H": H, "people": []} for _ in range(30)]
        a = Touch(0, np.array([20.0, 40.0]), 0.5, {"kit": "dark", "id": 1}, "yellow", "dark", ("dark", 1, 0))
        b = Touch(20, np.array([50.0, 40.0]), 0.5, {"kit": "dark", "id": 2}, "blue", "dark", ("dark", 2, 0))

        # Ground pass: ball pixels stay flat on v_gnd = 40*10 + 20 = 420
        gnd_path = {}
        gnd_pos = {}
        for f in range(0, 21):
            u = f / 20.0
            x_m = 20.0 + 30.0 * u
            gnd_path[f] = (int(round(x_m * 10 + 100)), 420)
            gnd_pos[f] = np.array([x_m, 40.0])
        self.assertEqual(pass_style(a, b, gnd_pos, frames=frames, path=gnd_path), "ground")

        # Lob pass: ball pixels rise parabolically by 42 px at mid-flight (v_obs < v_gnd)
        lob_path = {}
        lob_pos = {}
        for f in range(0, 21):
            u = f / 20.0
            x_m = 20.0 + 30.0 * u
            lift = 42.0 * 4.0 * u * (1.0 - u)
            lob_path[f] = (int(round(x_m * 10 + 100)), int(round(420 - lift)))
            lob_pos[f] = np.array([x_m, 40.0 - lift / 10.0])
        self.assertEqual(pass_style(a, b, lob_pos, frames=frames, path=lob_path), "lob")


if __name__ == "__main__":
    unittest.main()
