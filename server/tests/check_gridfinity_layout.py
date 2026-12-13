"""Compare the editor's resolved dimensions with the native CAD layout."""
import json
import math
import sys

from server.gridfinity_layout import parse_bin


def compare(name, expected, actual):
    for left, right in zip(expected, actual, strict=True):
        if not math.isclose(left, right, rel_tol=0, abs_tol=1e-8):
            raise AssertionError(f"{name} differs in the editor ({left}) and CAD ({right})")


def main():
    for case in json.load(sys.stdin):
        layout = parse_bin(case["payload"])
        compare(case["name"], case["dimensions"], (layout.width, layout.depth, layout.height))
        for index, (expected, cell) in enumerate(zip(case["cells"], layout.compartments, strict=True)):
            compare(f"{case['name']} cell {index}", expected, (cell.width, cell.depth, cell.storage_depth))


if __name__ == "__main__":
    main()
