"""Dimensions and validation for the labelled Gridfinity bin generator."""

from dataclasses import dataclass
import math
import unicodedata


PITCH = 42.0
HEIGHT_UNIT = 7.0
CLEARANCE = 0.25
LEGACY_WALL = 1.2
LEGACY_FRONT_WALL = 1.9
BASE_HEIGHT = 5.0
FLOOR_HEIGHT = 1.0
LIP_HEIGHT = 3.8
MIN_STORAGE_DEPTH = 8.0
MAX_COMPARTMENTS = 32
MAX_LABEL_LENGTH = 80
DIMENSION_EPSILON = 1e-8


class GridfinityDesignError(ValueError):
    pass


@dataclass(frozen=True)
class Compartment:
    x: float
    y: float
    width: float
    depth: float
    storage_depth: float
    label: str


@dataclass(frozen=True)
class BinGeometry:
    tab_width: float = 13.0
    scoop_radius: float = 15.0
    label_height: float = 5.0
    wall_thickness: float | None = None

    @property
    def wall(self) -> float:
        return LEGACY_WALL if self.wall_thickness is None else self.wall_thickness

    @property
    def front_wall(self) -> float:
        return LEGACY_FRONT_WALL if self.wall_thickness is None else self.wall_thickness


@dataclass(frozen=True)
class BinLayout:
    x_units: int
    y_units: int
    top: float
    compartments: tuple[Compartment, ...]
    geometry: BinGeometry = BinGeometry()
    lip_style: str = "Full"
    scoop_position: str = "Front"

    @property
    def width(self) -> float:
        return self.x_units * PITCH - 2 * CLEARANCE

    @property
    def depth(self) -> float:
        return self.y_units * PITCH - 2 * CLEARANCE

    @property
    def height(self) -> float:
        return self.top + (0 if self.lip_style == "None" else LIP_HEIGHT)


def number(value: object, minimum: float, maximum: float, name: str) -> float:
    if type(value) not in (int, float) or not minimum - DIMENSION_EPSILON <= value <= maximum + DIMENSION_EPSILON:
        raise GridfinityDesignError(f"{name} must be between {minimum:g} and {maximum:g}.")
    return min(maximum, max(minimum, float(value)))


def dimensions(items: list[dict], key: str, span: float, minimum: float, name: str) -> list[float]:
    """Share the remaining clear span equally among dimensions set to Auto."""
    specified = [None if item.get(key) is None else number(item[key], minimum, span, name) for item in items]
    remaining = span - math.fsum(value for value in specified if value is not None)
    automatic = specified.count(None)
    if automatic:
        share = remaining / automatic
        if share < minimum - DIMENSION_EPSILON:
            raise GridfinityDesignError(f"{name} leave less than {minimum:g} mm for an automatic dimension.")
        return [share if value is None else value for value in specified]
    if abs(remaining) > 0.001:
        raise GridfinityDesignError(f"{name} must total {span:.3f} mm or leave a field on Auto.")
    result = [value for value in specified if value is not None]
    result[-1] += remaining
    return result


def entries(value: object, maximum: int, name: str) -> list[dict]:
    if not isinstance(value, list) or not 1 <= len(value) <= maximum or not all(isinstance(item, dict) for item in value):
        raise GridfinityDesignError(f"Provide between 1 and {maximum} {name}.")
    return value


def parse_geometry(value: object) -> BinGeometry:
    defaults = BinGeometry()
    if value is None:
        return defaults
    if not isinstance(value, dict):
        raise GridfinityDesignError("Provide valid wall, scoop, and label tab dimensions.")
    return BinGeometry(
        tab_width=number(value.get("tabWidth", defaults.tab_width), 5, defaults.tab_width, "Label tab width"),
        scoop_radius=number(value.get("scoopRadius", defaults.scoop_radius), 3, defaults.scoop_radius, "Scoop radius"),
        label_height=number(value.get("labelHeight", defaults.label_height), 1.5, defaults.label_height, "Label height"),
        wall_thickness=number(value["wallThickness"], 0.4, 3.0, "Wall thickness") if "wallThickness" in value else None,
    )


def parse_bin(payload: object) -> BinLayout:
    if not isinstance(payload, dict):
        raise GridfinityDesignError("Provide a Gridfinity bin design.")
    x = number(payload.get("x"), 1, 8, "X width")
    y = number(payload.get("y"), 1, 8, "Y depth")
    if not x.is_integer() or not y.is_integer():
        raise GridfinityDesignError("X width and Y depth must use whole Gridfinity units.")
    top = number(payload.get("z"), 2, 20, "Z height") * HEIGHT_UNIT
    scoop_position = payload.get("scoopPosition", "Front")
    if scoop_position not in ("Front", "Both ends"):
        raise GridfinityDesignError("Scooped floor must be Front or Both ends.")
    lip_style = payload.get("lipStyle", "Full")
    if lip_style not in ("Full", "Lite", "None"):
        raise GridfinityDesignError("Stacking lip must be Full, Lite, or None.")
    available_depth = top - BASE_HEIGHT - FLOOR_HEIGHT
    rows = entries(payload.get("rows"), 16, "rows")
    width = x * PITCH - 2 * CLEARANCE
    depth = y * PITCH - 2 * CLEARANCE
    geometry = parse_geometry(payload.get("geometry"))
    wall = geometry.wall
    usable_depth = depth - geometry.front_wall - len(rows) * wall
    row_depths = dimensions(rows, "depth", usable_depth, 18, "Row depths")
    compartments = []
    row_y = geometry.front_wall
    for index, (row, row_depth) in enumerate(zip(rows, row_depths, strict=True), 1):
        cells = entries(row.get("compartments"), 16, f"compartments in row {index}")
        if len(compartments) + len(cells) > MAX_COMPARTMENTS:
            raise GridfinityDesignError(f"A tray can have up to {MAX_COMPARTMENTS} compartments.")
        usable_width = width - (len(cells) + 1) * wall
        row_widths = dimensions(cells, "width", usable_width, 12, f"Widths in row {index}")
        cell_x = wall
        for column, (cell, cell_width) in enumerate(zip(cells, row_widths, strict=True), 1):
            name = f"Row {index}, compartment {column}"
            label = cell.get("label", "")
            if not isinstance(label, str) or len(label) > MAX_LABEL_LENGTH or any(
                unicodedata.category(char) in {"Cc", "Cs", "Zl", "Zp"} for char in label
            ):
                raise GridfinityDesignError(f"{name} needs a single-line label of up to {MAX_LABEL_LENGTH} characters.")
            requested_depth = cell.get("storageDepth")
            storage_depth = available_depth if requested_depth is None else number(
                requested_depth, MIN_STORAGE_DEPTH, available_depth, f"{name} storage depth"
            )
            requested_length = cell.get("depth")
            cell_depth = row_depth if requested_length is None else number(
                requested_length, 18, row_depth, f"{name} front-to-back depth"
            )
            compartments.append(Compartment(
                cell_x, row_y, cell_width, cell_depth, storage_depth, unicodedata.normalize("NFC", label.strip())
            ))
            cell_x += cell_width + wall
        row_y += row_depth + wall
    return BinLayout(int(x), int(y), top, tuple(compartments), geometry, lip_style, scoop_position)
