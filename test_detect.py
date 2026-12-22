import unittest

import numpy as np

from detect import goals


class DetectorTests(unittest.TestCase):
    def test_score_change(self):
        blank = np.zeros((17, 24), np.uint8)
        changed = blank.copy()
        changed[:5, :8] = 1
        observations = [(i, (blank if i < 12 else changed, blank)) for i in range(16)]
        events = [{"type": "Pass", "time": 7, "player": "Light kit", "note": ""}]
        goals(observations, events)
        self.assertEqual([e["type"] for e in events], ["Pass", "Goal", "Assist"])

    def test_temporary_overlay(self):
        blank = np.zeros((17, 24), np.uint8)
        observations = [(i, (blank if i != 6 else blank + 1, blank)) for i in range(16)]
        events = []
        goals(observations, events)
        self.assertFalse(events)

    def test_window_boundaries_and_last_second(self):
        from unittest.mock import patch
        from detect import analyse, FPS

        # Use frame indices for marker events to isolate the stitching logic.
        marks = [60 * FPS - 1, 60 * FPS, 120 * FPS, 132 * FPS - 1]

        def classify_markers(frames):
            return [
                {"time": i / FPS, "type": "Pass"}
                for i, f in enumerate(frames)
                if f in marks
            ]

        with (
            patch("detect.frames", return_value=range(132 * FPS)),
            patch("detect.frame_data", side_effect=lambda x: x),
            patch("detect.score_glyphs", return_value=None),
            patch("detect.classify", side_effect=classify_markers),
            patch("builtins.print"),
        ):
            result = analyse("test", 132)
        self.assertEqual(result["frames"], 132 * FPS)
        self.assertEqual([event["time"] * FPS for event in result["events"]], marks)
