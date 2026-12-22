import unittest
import cv2 as cv
import numpy as np
from calibration import LINES, fit, matrix, project
from vision import Tracker


class PreviewChecks(unittest.TestCase):
    def test_alignment(self):
        camera = matrix(52.5, [585, 27.4, -42, 10.65, 0, 0.0009])
        frame = np.full((720, 1280, 3), (50, 130, 55), np.uint8)
        self.assertIsNone(fit(frame, []))
        for line in LINES:
            cv.polylines(
                frame, [project(camera, line).astype("i")], False, (220, 220, 220), 2
            )
        recovered, method, score = fit(frame, [])
        pts = [[50, 32], [56, 35], [48, 49]]
        restored = project(np.linalg.inv(recovered), project(camera, pts))
        np.testing.assert_allclose(restored, pts, atol=1)

    def test_short_occlusion(self):
        tracker = Tracker()

        def person(x, kit="light"):
            return dict(kit=kit, xy=[x, 35], box=[500, 300, 18, 43])

        a = tracker.update(0, [person(25), person(24, "dark")])
        tracker.update(1, [])
        b = tracker.update(2, [person(25, "dark"), person(26)])
        self.assertEqual(a[0]["id"], b[1]["id"])
        self.assertEqual(a[1]["id"], b[0]["id"])
        self.assertNotEqual(a[0]["id"], tracker.update(10, [person(26)])[0]["id"])


class MarkerChecks(unittest.TestCase):
    def test_marker_kit_and_empty_grass(self):
        from markers import TEMPLATE, read_marker

        image = np.full((720, 1280, 3), (76, 145, 92), np.uint8)
        person = dict(box=[100, 100, 18, 40], kit="dark")
        read_marker(image, person)
        self.assertNotIn("marker", person)
        patch = cv.cvtColor(TEMPLATE, cv.COLOR_GRAY2BGR)
        patch[2:5, 4:6] = (109, 232, 215)
        image[86:95, 104:114] = patch
        read_marker(image, person)
        self.assertEqual(person["marker"], "yellow")
        self.assertNotIn("badge", person)
        person = dict(box=[100, 100, 18, 40], kit="gk")
        image[100:140, 100:118] = (235, 200, 32)
        read_marker(image, person)
        self.assertEqual(person["keeper"], "cyan")

    def test_adaptive_red_vs_blue_kit_clustering(self):
        from vision import cluster_kits, kit

        # Red (BGR ~ [60, 100, 215]) vs Sky Blue (BGR ~ [210, 140, 75])
        samples = [[60, 100, 215]] * 12 + [[210, 140, 75]] * 12
        kits = cluster_kits(samples)
        self.assertIsNotNone(kits)
        self.assertEqual(kits["dark"]["name"], "Red")
        self.assertEqual(kits["light"]["name"], "Blue")

        frame = np.full((720, 1280, 3), (76, 145, 92), np.uint8)
        # Red player box should NOT be dropped as 'ref'!
        frame[100:150, 100:124] = (60, 100, 215)
        self.assertEqual(kit(frame, [100, 100, 24, 50], kits=kits, xy=[50, 34]), "dark")
        # Sky-blue player box in midfield should NOT be misclassified as 'gk'!
        frame[100:150, 200:224] = (210, 140, 75)
        self.assertEqual(kit(frame, [200, 100, 24, 50], kits=kits, xy=[50, 34]), "light")
        # Beige referee in midfield IS dropped as 'ref'
        frame[100:150, 300:324] = (145, 208, 232)
        self.assertEqual(kit(frame, [300, 100, 24, 50], kits=kits, xy=[50, 34]), "ref")
        # Distinct keeper inside the goal box IS classified as 'gk'
        frame[100:150, 400:424] = (174, 54, 23)
        self.assertEqual(kit(frame, [400, 100, 24, 50], kits=kits, xy=[98, 34]), "gk")
