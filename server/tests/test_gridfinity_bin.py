from collections import Counter
from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory
import struct
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from server.gridfinity_layout import GridfinityDesignError, parse_bin
from server import gridfinity_runner
from server.gridfinity_runner import render


def mesh_bounds(test, data):
    """Verify a closed binary STL and return its axis-aligned bounds."""
    triangles = struct.unpack_from("<I", data, 80)[0]
    test.assertGreater(triangles, 0)
    test.assertEqual(len(data), 84 + 50 * triangles)
    points = set()
    edges = Counter()
    for triangle in struct.iter_unpack("<12fH", data[84:]):
        vertices = [tuple(round(value, 5) for value in triangle[i:i + 3]) for i in (3, 6, 9)]
        points.update(vertices)
        for a, b in zip(vertices, vertices[1:] + vertices[:1], strict=True):
            edges[tuple(sorted((a, b)))] += 1
    test.assertEqual(set(edges.values()), {2})
    return tuple((min(axis), max(axis)) for axis in zip(*points, strict=True))


class GridfinityBinTests(unittest.TestCase):
    def test_label_edit_reuses_the_body_until_the_dimensions_change(self):
        design = {"x": 1, "y": 1, "z": 3, "rows": [{"compartments": [{"label": "A"}]}]}
        layout = parse_bin(design | {"geometry": {"wallThickness": 0.8}})
        renamed = replace(layout, compartments=(replace(layout.compartments[0], label="B"),))
        thicker = parse_bin(design | {"geometry": {"wallThickness": 1.35}})
        gridfinity_runner._cached_unengraved_bin.cache_clear()
        self.addCleanup(gridfinity_runner._cached_unengraved_bin.cache_clear)

        with patch.object(gridfinity_runner, "bin_shell", wraps=gridfinity_runner.bin_shell) as shell:
            _, first_inlay = gridfinity_runner.build_bin(layout, use_body_cache=True)
            _, second_inlay = gridfinity_runner.build_bin(renamed, use_body_cache=True)
            self.assertEqual(shell.call_count, 1)
            self.assertNotAlmostEqual(first_inlay.volume, second_inlay.volume)

            gridfinity_runner.build_bin(thicker, use_body_cache=True)
            self.assertEqual(shell.call_count, 2)
            gridfinity_runner.build_bin(renamed)
            self.assertEqual(shell.call_count, 3)

    def test_auto_layout_preserves_offsets_and_individual_floor_depths(self):
        design = {
            "x": 2, "y": 1, "z": 3.25,
            "rows": [
                {"depth": 18, "compartments": [{"label": "M3 × 8", "width": 29.5, "storageDepth": 8}, {}]},
                {"compartments": [{"label": "Ø5 inserts", "depth": 18.5}]},
            ],
        }
        layout = parse_bin(design)
        first, second, third = layout.compartments
        self.assertAlmostEqual(first.width, 29.5)
        self.assertAlmostEqual(second.x, 31.9)
        self.assertAlmostEqual(second.width, 50.4)
        self.assertAlmostEqual(third.y, 21.1)
        self.assertAlmostEqual(third.depth, 18.5)
        self.assertEqual(first.storage_depth, 8)
        self.assertEqual(second.storage_depth, 16.75)
        design["rows"][0]["compartments"][0]["width"] = 76
        with self.assertRaisesRegex(GridfinityDesignError, "leave less than 12"):
            parse_bin(design)

    def test_export_preserves_reference_footprint_and_flush_label_inlay(self):
        design = {
            "x": 2, "y": 2, "z": 2,
            "geometry": {"wallThickness": 0.8},
            "rows": [{"compartments": [{"label": "M2 × 3", "depth": 35}, {"label": "Ø3.5 inserts"}]}],
        }
        with TemporaryDirectory() as temporary:
            output = Path(temporary) / "tray.zip"
            render(parse_bin(design), "inlay", output)
            with ZipFile(output) as download:
                self.assertEqual(download.namelist(), ["bin.stl", "labels.stl"])
                bin_bounds = mesh_bounds(self, download.read("bin.stl"))
                label_bounds = mesh_bounds(self, download.read("labels.stl"))
        self.assertEqual(bin_bounds, ((0, 83.5), (0, 83.5), (0, 17.8)))
        self.assertEqual(label_bounds[2], (12.9, 13.5))
        self.assertTrue(all(0 < low < high < 83.5 for low, high in label_bounds[:2]))

    def test_thin_labelled_bin_keeps_label_tabs_within_its_footprint(self):
        design = {
            "x": 1, "y": 1, "z": 3,
            "geometry": {"wallThickness": 0.4},
            "rows": [{"compartments": [{"label": "A"}]}],
        }
        with TemporaryDirectory() as temporary:
            output = Path(temporary) / "bin.stl"
            render(parse_bin(design), "preview", output)
            self.assertEqual(mesh_bounds(self, output.read_bytes()), ((0, 41.5), (0, 41.5), (0, 24.8)))

    def test_two_scoops_leave_a_flat_floor_in_each_short_compartment(self):
        design = {"x": 1, "y": 1, "z": 2, "rows": [{"compartments": [{}]}, {"compartments": [{}]}]}
        front = parse_bin(design)
        self.assertEqual(front.scoop_position, "Front")
        both = parse_bin(design | {"scoopPosition": "Both ends"})
        model, _ = gridfinity_runner.build_bin(both)
        for cell in both.compartments:
            x = cell.x + cell.width / 2
            z = both.top - cell.storage_depth + 0.25
            self.assertTrue(model.is_inside((x, cell.y + 2, z)))
            self.assertTrue(model.is_inside((x, cell.y + cell.depth - 2, z)))
            self.assertFalse(model.is_inside((x, cell.y + cell.depth / 2, z)))
        with TemporaryDirectory() as temporary:
            output = Path(temporary) / "bin.stl"
            render(both, "stl", output)
            self.assertEqual(mesh_bounds(self, output.read_bytes()), ((0, 41.5), (0, 41.5), (0, 17.8)))

    def test_invalid_dimensions_are_rejected_before_rendering(self):
        with self.assertRaisesRegex(GridfinityDesignError, "Scooped floor"):
            parse_bin({"x": 1, "y": 1, "z": 2, "scoopPosition": "Sides"})
        with self.assertRaisesRegex(GridfinityDesignError, "X width"):
            parse_bin({"x": 0.5, "y": 2, "z": 2})

    def test_lite_lip_reduces_material_and_none_gives_a_flat_top(self):
        design = {"x": 1, "y": 1, "z": 3, "rows": [{"compartments": [{"label": "A"}]}]}
        models = {}
        for lip_style, height in (("Full", 24.8), ("Lite", 24.8), ("None", 21)):
            with self.subTest(lip_style=lip_style):
                layout = parse_bin(design | {"lipStyle": lip_style})
                model, inlay = gridfinity_runner.build_bin(layout, use_body_cache=True)
                self.assertAlmostEqual(model.bounding_box().size.Z, height, places=4)
                self.assertAlmostEqual(inlay.bounding_box().max.Z, 20.5, places=4)
                models[lip_style] = model
        self.assertGreater(models["Full"].volume, models["Lite"].volume)

    def test_accepts_the_displayed_round_number_at_a_dimension_limit(self):
        layout = parse_bin({
            "x": 2, "y": 2, "z": 2,
            "rows": [{"compartments": [{"depth": 39.6}]}, {"compartments": [{}]}],
        })
        self.assertAlmostEqual(layout.compartments[0].depth, 39.6)
