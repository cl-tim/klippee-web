from __future__ import annotations

from pathlib import Path
from tempfile import TemporaryDirectory
import copy
import math
import unittest

from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut
from OCP.BRepBuilderAPI import BRepBuilderAPI_Transform
from OCP.BRepGProp import BRepGProp
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder, BRepPrimAPI_MakeSphere
from OCP.GProp import GProp_GProps
from OCP.gp import gp_Ax1, gp_Dir, gp_Pnt, gp_Trsf
from OCP.IFSelect import IFSelect_RetDone
from OCP.STEPControl import STEPControl_AsIs, STEPControl_Writer

from server.build123d_runner import build_build123d_model, render_build123d_payload
from server.cad_geometry import (
    CadConversionError,
    apply_reconstruction_parameters,
    convert_cad_file,
    validate_reconstruction_plan,
)


class CadConversionTests(unittest.TestCase):
    def write_step(self, path: Path, shape) -> None:
        writer = STEPControl_Writer()
        writer.Transfer(shape, STEPControl_AsIs)
        self.assertEqual(writer.Write(str(path)), IFSelect_RetDone)

    def test_reconstructs_box_as_editable_scad(self) -> None:
        with TemporaryDirectory() as temporary:
            path = Path(temporary) / "box.step"
            self.write_step(path, BRepPrimAPI_MakeBox(10, 20, 30).Shape())

            result = convert_cad_file(path, "step", "box.step")

        self.assertEqual(result["bodyCount"], 1)
        self.assertEqual(result["recognizedBodyCount"], 1)
        self.assertEqual(result["referenceBodyCount"], 0)
        self.assertIn("module body_01()", result["source"])
        self.assertIn("cube([body_01_width, body_01_depth, body_01_height])", result["source"])
        self.assertNotIn("reference_mesh_01", result["source"])

    def test_reconstructs_cylinder_and_tube_as_native_scad(self) -> None:
        with TemporaryDirectory() as temporary:
            cylinder_path = Path(temporary) / "cylinder.step"
            tube_path = Path(temporary) / "tube.step"
            self.write_step(cylinder_path, BRepPrimAPI_MakeCylinder(4, 20).Shape())
            tube = BRepAlgoAPI_Cut(
                BRepPrimAPI_MakeCylinder(6, 20).Shape(),
                BRepPrimAPI_MakeCylinder(3, 20).Shape(),
            ).Shape()
            self.write_step(tube_path, tube)

            cylinder_result = convert_cad_file(cylinder_path, "step", "cylinder.step")
            tube_result = convert_cad_file(tube_path, "step", "tube.step")

        self.assertEqual(cylinder_result["features"][0]["type"], "cylinder")
        self.assertIn("r=body_01_radius", cylinder_result["source"])
        self.assertEqual(tube_result["features"][0]["type"], "tube")
        self.assertIn("body_01_bore_radius", tube_result["source"])

    def test_reconstructs_oriented_prism_as_linear_extrusion(self) -> None:
        with TemporaryDirectory() as temporary:
            path = Path(temporary) / "oriented.step"
            transform = gp_Trsf()
            transform.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), math.radians(17))
            shape = BRepBuilderAPI_Transform(BRepPrimAPI_MakeBox(10, 20, 3).Shape(), transform, True).Shape()
            self.write_step(path, shape)

            result = convert_cad_file(path, "step", "oriented.step")

        self.assertEqual(result["recognizedBodyCount"], 1)
        self.assertEqual(result["features"][0]["type"], "linear_extrusion")
        self.assertIn("linear_extrude(height=body_01_height)", result["source"])
        self.assertIn("module body_01_profile()", result["source"])

    def test_marks_unrecognized_geometry_as_adjustable_reference(self) -> None:
        with TemporaryDirectory() as temporary:
            path = Path(temporary) / "sphere.step"
            self.write_step(path, BRepPrimAPI_MakeSphere(5).Shape())

            result = convert_cad_file(path, "step", "sphere.step")

        self.assertEqual(result["recognizedBodyCount"], 0)
        self.assertEqual(result["referenceBodyCount"], 1)
        self.assertEqual(result["features"][0]["confidence"], "reference")
        self.assertIn("module reference_mesh_01()", result["source"])

    def test_reconstructs_box_as_parameterized_build123d(self) -> None:
        with TemporaryDirectory() as temporary:
            path = Path(temporary) / "box.step"
            self.write_step(path, BRepPrimAPI_MakeBox(10, 20, 30).Shape())

            result = convert_cad_file(path, "step", "box.step", "build123d")

        self.assertEqual(result["engine"], "build123d")
        self.assertEqual(result["plan"]["bodies"][0]["kind"], "box")
        self.assertIn("import build123d as b3d", result["source"])
        self.assertIn("b3d.Solid.make_box", result["source"])
        self.assertIn("body_01_width", {parameter["key"] for parameter in result["parameters"]})

    def test_preserves_unrecognized_body_as_build123d_brep_reference(self) -> None:
        with TemporaryDirectory() as temporary:
            path = Path(temporary) / "sphere.step"
            self.write_step(path, BRepPrimAPI_MakeSphere(5).Shape())

            result = convert_cad_file(path, "step", "sphere.step", "build123d")
            model = build_build123d_model(result["plan"], Path(temporary))
            # Affine reference transforms produce splines; integrate adaptively
            # rather than using the kernel's coarse default volume estimate.
            properties = GProp_GProps()
            BRepGProp.VolumeProperties_s(model.wrapped, properties, 1e-8)
            self.assertAlmostEqual(properties.Mass(), 4 * math.pi * 5 ** 3 / 3, places=3)

        body = result["plan"]["bodies"][0]
        self.assertEqual(body["kind"], "reference")
        self.assertGreater(len(body["brep"]), 100)
        self.assertIn("import_brep_data", result["source"])

    def test_build123d_reconstructs_cylinders_tubes_and_oriented_profiles(self) -> None:
        transform = gp_Trsf()
        transform.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), math.radians(17))
        cases = (
            ("cylinder", BRepPrimAPI_MakeCylinder(4, 20).Shape(), math.pi * 4 ** 2 * 20),
            ("tube", BRepAlgoAPI_Cut(
                BRepPrimAPI_MakeCylinder(6, 20).Shape(),
                BRepPrimAPI_MakeCylinder(3, 20).Shape(),
            ).Shape(), math.pi * (6 ** 2 - 3 ** 2) * 20),
            ("linear_extrusion", BRepBuilderAPI_Transform(
                BRepPrimAPI_MakeBox(10, 20, 3).Shape(), transform, True,
            ).Shape(), 600),
        )
        with TemporaryDirectory() as temporary:
            root = Path(temporary)
            for kind, shape, volume in cases:
                with self.subTest(kind=kind):
                    path = root / f"{kind}.step"
                    self.write_step(path, shape)
                    result = convert_cad_file(path, "step", path.name, "build123d")
                    self.assertEqual(result["plan"]["bodies"][0]["kind"], kind)
                    model = build_build123d_model(result["plan"], root)
                    self.assertAlmostEqual(model.volume, volume, places=3)

    def test_validates_and_applies_only_known_reconstruction_parameters(self) -> None:
        with TemporaryDirectory() as temporary:
            path = Path(temporary) / "box.step"
            self.write_step(path, BRepPrimAPI_MakeBox(10, 20, 30).Shape())
            plan = convert_cad_file(path, "step", "box.step", "build123d")["plan"]

        self.assertIs(validate_reconstruction_plan(plan), plan)
        updated = apply_reconstruction_parameters(plan, {"body_01_width": 42, "show_reference_parts": False})
        self.assertEqual(updated["bodies"][0]["parameters"]["width"], 42)
        self.assertFalse(updated["showReferenceParts"])
        self.assertAlmostEqual(plan["bodies"][0]["parameters"]["width"], 10, places=4)
        with self.assertRaisesRegex(CadConversionError, "Unknown CAD parameter"):
            apply_reconstruction_parameters(plan, {"__import__": "os"})
        with self.assertRaisesRegex(CadConversionError, "must be positive"):
            apply_reconstruction_parameters(plan, {"body_01_width": -1})
        injected = copy.deepcopy(plan)
        injected["sourceName"] = "model\n__import__('os').system('whoami')"
        with self.assertRaisesRegex(CadConversionError, "Invalid CAD source name"):
            validate_reconstruction_plan(injected)

    def test_rejects_unknown_reconstruction_target_before_parsing(self) -> None:
        with TemporaryDirectory() as temporary:
            path = Path(temporary) / "box.step"
            path.write_bytes(b"not cad")
            for target in ("python", "cadquery"):
                with self.subTest(target=target), self.assertRaisesRegex(CadConversionError, "Unsupported reconstruction target"):
                    convert_cad_file(path, "step", "box.step", target)

    def test_renders_build123d_plan_without_executing_submitted_source(self) -> None:
        with TemporaryDirectory() as temporary:
            root = Path(temporary)
            path = root / "box.step"
            output = root / "box.stl"
            self.write_step(path, BRepPrimAPI_MakeBox(10, 20, 30).Shape())
            result = convert_cad_file(path, "step", "box.step", "build123d")

            render_build123d_payload(
                {
                    "parameters": {"body_01_width": 42},
                    "plan": result["plan"],
                    "source": "raise RuntimeError('must never execute')",
                },
                output,
                "preview",
            )

            self.assertGreater(output.stat().st_size, 84)

    def test_rejects_unknown_format(self) -> None:
        with TemporaryDirectory() as temporary:
            path = Path(temporary) / "box.unknown"
            path.write_bytes(b"not cad")
            with self.assertRaisesRegex(ValueError, "Unsupported CAD format"):
                convert_cad_file(path, "unknown", "box.unknown")
