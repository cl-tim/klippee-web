"""CAD operations used by the browser's Python worker."""

import json
import re
from pathlib import Path
from tempfile import TemporaryDirectory


def execute(request):
    payload = json.loads(request)
    kind = payload["kind"]
    if kind == "flattened":
        from server.scad_to_build123d import convert_csg

        result = convert_csg(payload["csg"])
        stem = re.sub(r"[^A-Za-z0-9_]+", "_", Path(payload["mainFile"]).stem).strip("_")
        return json.dumps({
            "coverage": round(result.coverage, 4),
            "convertedNodes": result.converted_nodes,
            "filename": f"{stem or 'model'}.py",
            "nodeCount": result.node_count,
            "source": result.source,
            "unsupported": sorted(set(result.unsupported)),
        })

    with TemporaryDirectory() as temporary:
        workspace = Path(temporary)
        if kind == "convert":
            from server.cad_geometry import convert_cad_file

            source = workspace / f"input.{payload['format']}"
            Path("/klippee-cad-input").rename(source)
            result = convert_cad_file(source, payload["format"], Path(payload["filename"]).name, payload["target"])
            return json.dumps(result)

        output = workspace / "output.stl"
        if kind == "build123d":
            from server.build123d_runner import render_build123d_payload

            render_build123d_payload(payload, output, payload["mode"])
        elif kind == "gridfinity":
            from server.gridfinity_layout import parse_bin
            from server.gridfinity_runner import render

            if payload["mode"] == "inlay":
                output = workspace / "output.zip"
            render(parse_bin(payload["design"]), payload["mode"], output, "/klippee/LiberationSans-Bold.ttf")
        else:
            raise ValueError("Unsupported browser CAD operation.")
        return output.read_bytes()
