#!/usr/bin/env python3
"""Klippee's dependency-light config sync client.

The client runs on printer hosts and desktop computers using only Python's
standard library plus curl. Keeping the sync and safety logic here avoids
generating and executing shell programs at runtime.
"""

from __future__ import annotations

import contextlib
import datetime as dt
import difflib
import glob
import hashlib
import json
import os
import platform
import re
import shlex
import shutil
import stat
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unicodedata
import urllib.parse
import urllib.request
import uuid
import zipfile
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Any, Iterable


CLI_VERSION = "2026.11.23"
MAX_CLI_BYTES = 2_000_000
OFFICIAL_UPGRADE_BASE_URL = "https://klippee.xyz"
WORKSPACE_IGNORE_CONTENT = "# Klippee local state contains sync credentials.\n*\n"
MAX_FILES = 64
MAX_FILE_BYTES = 256_000
MAX_DIAGNOSTIC_SOURCE_BYTES = 64 * 1024 * 1024
MAX_DIAGNOSTIC_SUPPORT_LOG_BYTES = 8 * 1024 * 1024
MAX_DIAGNOSTIC_COMMAND_BYTES = 2 * 1024 * 1024
MAX_DIAGNOSTIC_SNAPSHOT_BYTES = 8 * 1024 * 1024
MAX_DIAGNOSTIC_UPLOAD_BYTES = 16 * 1024 * 1024
DIAGNOSTIC_BUNDLE_VERSION = 2
LOCAL_VARIABLES_NAME = "klippee_variables.cfg"
VARIABLE_ENTRY_PREFIX = "# KLIPPEE_VARIABLE "
VARIABLES_FILE_HEADER = (
    "# Klippee local variable values. Edit the entries below.\n"
    "# Format: # KLIPPEE_VARIABLE name=value\n"
    "# This file stays on this computer and is never included by klippee capture.\n"
    "# Every entry is a comment so broad Klipper include patterns remain safe.\n"
)
SENSITIVE_NAMES = {
    "auth.cfg",
    "authorization.cfg",
    "credentials.cfg",
    "credential.cfg",
    LOCAL_VARIABLES_NAME,
    "mooncord.cfg",
    "moonraker.cfg",
    "mobileraker.cfg",
    "password.cfg",
    "passwords.cfg",
    "saved_variables.cfg",
    "secret.cfg",
    "secrets.cfg",
    "telegram.cfg",
    "token.cfg",
    "tokens.cfg",
}
SENSITIVE_STEM = re.compile(
    r"(?:^|[-_])(auth|credentials?|passwords?|secrets?|tokens?)(?:[-_.]|$)"
)
SAVE_CONFIG_SNAPSHOT = re.compile(r"^printer-[0-9]+_[0-9]+\.cfg$")
SAVE_CONFIG_MARKER = re.compile(r"^#\*#.*\bSAVE_CONFIG\b", re.IGNORECASE)
SAVE_CONFIG_SECTION = re.compile(r"^#\*#\s*\[([^\]\r\n]+)\]\s*$")
SAVE_CONFIG_SEPARATOR = re.compile(r"^#\*#\s*$")
VOLATILE_SAVE_CONFIG_SECTION = re.compile(r"^(?:beacon model|bed_mesh)\s+\S", re.IGNORECASE)
INCLUDE_LINE = re.compile(r"^\s*\[include\s+(.+?)\]\s*(?:#.*)?$", re.IGNORECASE)
VARIABLE_NAME = re.compile(r"^[a-z][a-z0-9_]*$")
VARIABLE_PLACEHOLDER = re.compile(r"\$\{KLIPPEE:([a-z][a-z0-9_]*)\}")
CLI_VERSION_ASSIGNMENT = re.compile(r'^CLI_VERSION\s*=\s*["\']([^"\']+)["\']\s*$', re.MULTILINE)
CLI_SOURCE_MARKER = "Klippee's dependency-light config sync client."
MOONRAKER_AGENT_METHODS = {
    "klippee_apply": ("apply", "--yes"),
    "klippee_capture": ("capture", "--note", "Captured from Mainsail/Fluidd"),
    "klippee_check": ("check",),
    "klippee_query_box_reset_reason": ("query-box-reset-reason",),
    "klippee_upload_diagnostics": ("upload-diagnostics",),
    # Compatibility for agents installed before the apply/capture/check rename.
    # Keep these at the RPC boundary only; generated macros use the current names.
    "klippee_pull": ("apply", "--if-clean"),
    "klippee_push": ("capture", "--note", "Captured from Mainsail/Fluidd"),
    "klippee_status": ("check",),
}
MOONRAKER_OPERATION_STATUS_METHOD = "klippee_operation_status"
MOONRAKER_KLIPPER_REMOTE_METHODS = tuple(MOONRAKER_AGENT_METHODS)
MOONRAKER_MACRO_MARKER = "# Managed by klippee install-moonraker."
MOONRAKER_AGENT_UNIT_NAME = "klippee-moonraker.service"
MOONRAKER_AGENT_UNIT_MARKER = "Description=Klippee Moonraker integration agent"
MOONRAKER_CONFIG_MUTATION_STATES = frozenset({"standby", "complete", "error", "cancelled"})
ETX = b"\x03"
USB_SERIAL_TTY = re.compile(r"^tty(?:ACM|USB)[0-9]{1,4}$")
USB_TOPOLOGY_PATH = re.compile(r"^[0-9]+-[0-9]+(?:\.[0-9]+)*$")
QIDI_BOX_BY_ID = re.compile(
    r"^usb-Klipper_QIDI_BOX_V1_1\.1\.1_([0-9A-F]{24})(?:-if00)?$"
)
QIDI_BOX_RESET_REASONS = frozenset({
    "PowerOn",
    "Unknown",
    "LowPower",
    "WindowWatchdog",
    "Software",
    "IndependentWatchdog",
    "NRST_Pin",
})
QIDI_BOX_FIRMWARE_VERSION = "KLP_MCU_MKS_V1_1.1.1"
QIDI_BOX_FIRMWARE_MCU = "stm32f401xc"
QIDI_BOX_DICTIONARY_SHA256 = "8ae1cedaf7648c75e300ea926de603acf8f48be4b37146b4e677eec7ced62841"
QIDI_BOX_QUERY_COMMAND = "reset_reason_get oid=%c"
QIDI_BOX_QUERY_RESPONSE = "reset_reason_return oid=%c reason=%s"
QIDI_BOX_QUERY_OID = 0xA5
QIDI_BOX_DEBUG_READ_COMMAND = "debug_read order=%c addr=%u"
QIDI_BOX_DEBUG_RESULT_RESPONSE = "debug_result val=%u"
QIDI_BOX_RCC_CSR_ADDRESS = 0x40023874
QIDI_BOX_RCC_CSR_ORDER = 2
QIDI_BOX_RESET_FLAG_MASKS = (
    ("LowPower", 0x80000000),
    ("WindowWatchdog", 0x40000000),
    ("IndependentWatchdog", 0x20000000),
    ("Software", 0x10000000),
    ("PowerOn", 0x08000000),
    ("NRST_Pin", 0x04000000),
    ("Brownout", 0x02000000),
)
QIDI_BOX_QUERY_SCHEMA = "klippee-box-reset-reason/v2"
QIDI_BOX_QUERY_CAVEAT = (
    "RCC_CSR reset flags are sticky until RMVF is cleared; this read-only query "
    "does not clear them and they may predate the incident."
)
QIDI_BOX_BOOLEAN_DIAGNOSTIC_VARIABLES = frozenset({
    "auto_init_detect",
    "auto_read_rfid",
    "auto_reload_detect",
    "enable_box",
    "is_tool_change",
    "qidi_box_auto_insert",
})
QIDI_BOX_INTEGER_DIAGNOSTIC_VARIABLES = frozenset({
    "box_count",
    "extrude_state",
    "load_retry_num",
})
QIDI_BOX_SLOT_DIAGNOSTIC_VARIABLE = re.compile(r"^slot(?:1[0-5]|[0-9])$")
QIDI_BOX_SLOT_NAME = re.compile(r"^slot(?:-1|1[0-5]|[0-9])$")
QIDI_BOX_RETRY_STEP = re.compile(r"^QDE_[0-9]{3}_[0-9]{3}_[0-9]{2}$")
# The result builder and the public-result validator must agree on these
# contract, safety, and precondition claims; a one-sided edit would make every
# query fail closed. Keep them defined exactly once.
QIDI_BOX_QUERY_CONTRACT = {
    "rcc_csr": {
        "command": QIDI_BOX_DEBUG_READ_COMMAND,
        "response": QIDI_BOX_DEBUG_RESULT_RESPONSE,
        "address": f"0x{QIDI_BOX_RCC_CSR_ADDRESS:08X}",
        "order": QIDI_BOX_RCC_CSR_ORDER,
    },
    "reset_reason": {
        "command": QIDI_BOX_QUERY_COMMAND,
        "response": QIDI_BOX_QUERY_RESPONSE,
        "oid": QIDI_BOX_QUERY_OID,
    },
}
QIDI_BOX_TRANSPORT_PRECONDITIONS = {
    "endpoint_unowned": True,
    "exclusive_open": True,
}
QIDI_BOX_PRECONDITIONS = {
    "fresh_klippy_state": "shutdown",
    "endpoint_unowned": True,
    "exclusive_open": True,
}
QIDI_BOX_SAFETY_CLAIMS = {
    "read_only": True,
    "reset_requested": False,
    "flags_cleared": False,
    "config_changed": False,
    "klipper_action": "none",
    "may_be_stale": True,
}
QIDI_BOX_FIRMWARE_IDENTITY = {
    "version": QIDI_BOX_FIRMWARE_VERSION,
    "mcu": QIDI_BOX_FIRMWARE_MCU,
}
QIDI_BOX_TRANSPORT_BOOTSTRAP = (
    "import json,runpy,sys;"
    "namespace=runpy.run_path(sys.argv[1],run_name='klippee_box_query');"
    "result=namespace['_query_qidi_box_reset_reason_transport'](sys.argv[2],sys.argv[3]);"
    "print(json.dumps(result,separators=(',',':'),sort_keys=True))"
)


class CliError(Exception):
    """An expected user-facing CLI error."""


class ApiError(CliError):
    """A structured non-success response from the Klippee API."""

    def __init__(self, status: int, payload: Any, message: str):
        super().__init__(message)
        self.status = status
        self.payload = payload


def unlink_if_exists(path: Path) -> None:
    """Remove a temporary file without requiring pathlib's Python 3.8 API."""
    try:
        path.unlink()
    except FileNotFoundError:
        pass


def path_is_link(path: Path) -> bool:
    is_junction = getattr(path, "is_junction", None)
    return path.is_symlink() or bool(is_junction and is_junction())


def write_atomic_bytes(target: Path, content: bytes, mode: int | None = None) -> None:
    """Replace ``target`` atomically via a same-directory temporary file."""
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_name(f"{target.name}.klippee-{os.getpid()}")
    try:
        temporary.write_bytes(content)
        if mode is not None:
            os.chmod(temporary, mode)
        os.replace(temporary, target)
    finally:
        unlink_if_exists(temporary)


def write_atomic_text(target: Path, content: str, mode: int | None = None) -> None:
    write_atomic_bytes(target, content.encode("utf-8"), mode)


@dataclass(frozen=True)
class Config:
    base_url: str
    repository_id: str
    token: str
    config_dir: Path
    client_mode: str = "printer"


@dataclass(frozen=True)
class RemoteSnapshot:
    applied_version_number: int | None
    created_at: str
    files: list[dict[str, Any]]
    pending: bool
    rendered_names: set[str]
    revision: str
    source: str
    template_files: list[dict[str, Any]]
    version_id: str
    version_number: int


def home_dir() -> Path:
    return Path(os.environ.get("HOME") or Path.home()).expanduser()


def state_dir() -> Path:
    return Path(os.environ.get("KLIPPEE_STATE_DIR") or home_dir() / ".klippee").expanduser()


def config_json_path() -> Path:
    return state_dir() / "config.json"


def workspace_config_json_path(config_dir: Path) -> Path:
    return config_dir / ".klippee" / "config.json"


def active_config_json_path() -> Path:
    """Prefer the desktop workspace containing the current directory."""
    if os.environ.get("KLIPPEE_STATE_DIR"):
        return config_json_path()
    current = Path.cwd().resolve()
    for directory in (current,) + tuple(current.parents):
        candidate = workspace_config_json_path(directory)
        if candidate.is_file():
            return candidate
    return config_json_path()


def workspace_root_for_config(path: Path) -> Path | None:
    if os.environ.get("KLIPPEE_STATE_DIR"):
        return None
    current = Path.cwd().resolve()
    for directory in (current,) + tuple(current.parents):
        if workspace_config_json_path(directory) == path:
            return directory
    return None


def legacy_config_path() -> Path:
    return state_dir() / "config"


def normalize_client_mode(value: Any) -> str:
    mode = str(value or "printer").strip().lower()
    if mode not in {"desktop", "printer"}:
        raise CliError("client mode must be 'desktop' or 'printer'")
    return mode


def eprint(message: str) -> None:
    print(message, file=sys.stderr)


def eprint_cli_error(error: object) -> None:
    """Print an error to stderr with a ``klippee: `` prefix on every line."""
    for line in str(error).splitlines() or [""]:
        eprint(f"klippee: {line}")


def path_within(path: Path, root: Path) -> bool:
    try:
        path.relative_to(root)
        return True
    except ValueError:
        return False


def resolve_program(name: str) -> str | None:
    """Resolve a system tool without Windows' implicit current-directory search."""
    if Path(name).name != name:
        return None
    current = Path.cwd().resolve()
    path_entries = os.environ.get("PATH", "").split(os.pathsep)
    if os.name == "nt" and not Path(name).suffix:
        extensions = [
            extension
            for extension in os.environ.get("PATHEXT", ".COM;.EXE;.BAT;.CMD").split(";")
            if extension
        ]
    else:
        extensions = [""]
    for raw_entry in path_entries:
        expanded = os.path.expandvars(os.path.expanduser(raw_entry.strip().strip('"')))
        if not expanded:
            continue
        entry = Path(expanded)
        if not entry.is_absolute():
            continue
        lexical_entry = Path(os.path.abspath(str(entry)))
        try:
            resolved_entry = entry.resolve()
        except OSError:
            continue
        if len(current.parts) > 1 and (
            path_within(lexical_entry, current) or path_within(resolved_entry, current)
        ):
            continue
        for extension in extensions:
            candidate = resolved_entry / f"{name}{extension}"
            if candidate.is_file() and (os.name == "nt" or os.access(candidate, os.X_OK)):
                return str(candidate.resolve())
    return None


def require_program(name: str) -> str:
    executable = resolve_program(name)
    if executable is None:
        raise CliError(f"{name} is required")
    return executable


def normalize_api_base_url(value: str) -> str:
    base_url = value.rstrip("/")
    parsed = urllib.parse.urlparse(base_url)
    if (
        parsed.scheme not in {"http", "https"}
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.query
        or parsed.fragment
    ):
        raise CliError("Klippee API URL must be an HTTP(S) origin without credentials, a query, or a fragment")
    return base_url


def validate_private_config_path(path: Path, workspace: Path | None = None) -> None:
    if path_is_link(path) or path_is_link(path.parent):
        raise CliError(f"refusing to load sync credentials from a linked path: {path}")
    nested_git = path.parent / ".git"
    if workspace is not None and (nested_git.exists() or path_is_link(nested_git)):
        raise CliError("refusing to load sync credentials from a nested .klippee Git repository")
    try:
        metadata = path.stat()
    except OSError as error:
        raise CliError(f"could not inspect sync credentials at {path}") from error
    if os.name != "nt":
        if hasattr(os, "geteuid") and metadata.st_uid != os.geteuid():
            raise CliError(f"sync credentials must be owned by the current user: {path}")
        if metadata.st_mode & 0o077:
            raise CliError(f"sync credentials are not private; run chmod 600 {path}")


def parse_legacy_config(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        name, raw_value = line.split("=", 1)
        if name not in {
            "KLIPPEE_BASE_URL",
            "KLIPPEE_REPOSITORY_ID",
            "KLIPPEE_TOKEN",
            "KLIPPEE_CONFIG_DIR",
        }:
            continue
        try:
            parsed = shlex.split(raw_value, posix=True)
        except ValueError as error:
            raise CliError(f"invalid legacy config value for {name}: {error}") from error
        if len(parsed) != 1:
            raise CliError(f"invalid legacy config value for {name}")
        values[name] = parsed[0]
    return values


def load_config() -> Config:
    path = active_config_json_path()
    workspace = workspace_root_for_config(path)
    if path.is_file():
        validate_private_config_path(path, workspace)
        if workspace is not None:
            if git_tracks_workspace_config(workspace, path):
                raise CliError(
                    "refusing to load a sync token from a Git-tracked .klippee/config.json; "
                    "remove it from the index and rotate any token that was already committed"
                )
            if not git_ignores_workspace_config(workspace, path):
                raise CliError(
                    "refusing to load .klippee/config.json until Git ignores it; rerun klippee init --desktop"
                )
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as error:
            raise CliError(f"could not read {path}: {error}") from error
        values = {
            "KLIPPEE_BASE_URL": payload.get("base_url"),
            "KLIPPEE_REPOSITORY_ID": payload.get("repository_id"),
            "KLIPPEE_TOKEN": payload.get("token"),
            "KLIPPEE_CONFIG_DIR": payload.get("config_dir"),
        }
        client_mode = normalize_client_mode(payload.get("client_mode", "printer"))
    elif legacy_config_path().is_file():
        legacy_path = legacy_config_path()
        validate_private_config_path(legacy_path)
        values = parse_legacy_config(legacy_path)
        client_mode = "printer"
    else:
        raise CliError("not configured; run klippee init")

    missing = [name for name, value in values.items() if not isinstance(value, str) or not value]
    if missing:
        raise CliError(f"missing {', '.join(missing)}")
    configured_dir = Path(str(values["KLIPPEE_CONFIG_DIR"])).expanduser()
    if client_mode == "desktop":
        configured_dir = configured_dir.resolve()
    if workspace is not None:
        if client_mode != "desktop" or configured_dir != workspace.resolve():
            raise CliError("workspace .klippee/config.json must use desktop mode and point to that workspace")
    return Config(
        base_url=normalize_api_base_url(str(values["KLIPPEE_BASE_URL"])),
        repository_id=str(values["KLIPPEE_REPOSITORY_ID"]),
        token=str(values["KLIPPEE_TOKEN"]),
        config_dir=configured_dir,
        client_mode=client_mode,
    )


def write_config(
    base_url: str,
    repository_id: str,
    token: str,
    config_dir: str,
    client_mode: str = "printer",
) -> Config:
    if not repository_id:
        raise CliError("repository id is required")
    if not token:
        raise CliError("sync token is required")
    mode = normalize_client_mode(client_mode)
    target_dir = Path(config_dir).expanduser()
    if mode == "desktop":
        target_dir = target_dir.resolve()
    payload = {
        "base_url": normalize_api_base_url(base_url),
        "repository_id": repository_id,
        "token": token,
        "config_dir": str(target_dir),
        "client_mode": mode,
    }
    target = (
        workspace_config_json_path(target_dir)
        if mode == "desktop" and not os.environ.get("KLIPPEE_STATE_DIR")
        else config_json_path()
    )
    if mode == "desktop" and target == workspace_config_json_path(target_dir):
        if git_tracks_workspace_config(target_dir, target):
            raise CliError(
                "refusing to store a sync token in a Git-tracked .klippee/config.json; "
                "remove it from the index and rotate any token that was already committed"
            )
        ensure_workspace_state_ignored(target_dir, target.parent)
        if not git_ignores_workspace_config(target_dir, target):
            raise CliError("refusing to store .klippee/config.json because Git ignore status could not be verified")
    else:
        target.parent.mkdir(parents=True, exist_ok=True)
    write_atomic_text(target, json.dumps(payload, indent=2) + "\n", mode=0o600)
    return Config(payload["base_url"], repository_id, token, target_dir, mode)


def git_tracks_workspace_config(workspace: Path, target: Path) -> bool:
    """Return whether Git already tracks the workspace credential file."""
    git = resolve_program("git")
    if git is None or not workspace.is_dir():
        return False
    try:
        repository = subprocess.run(
            [git, "-C", str(workspace), "rev-parse", "--show-toplevel"],
            text=True,
            capture_output=True,
            check=False,
        )
        if repository.returncode != 0 or not repository.stdout.strip():
            return False
        root = Path(repository.stdout.strip()).resolve()
        nested_repository = subprocess.run(
            [git, "-C", str(target.parent), "rev-parse", "--show-toplevel"],
            text=True,
            capture_output=True,
            check=False,
        )
        if (
            nested_repository.returncode == 0
            and nested_repository.stdout.strip()
            and Path(nested_repository.stdout.strip()).resolve() != root
        ):
            return True
        try:
            relative = target.resolve().relative_to(root).as_posix()
        except ValueError:
            return False
        tracked = subprocess.run(
            [git, "-C", str(root), "ls-files", "--error-unmatch", "--", relative],
            text=True,
            capture_output=True,
            check=False,
        )
        return tracked.returncode == 0
    except OSError:
        return False


def workspace_has_git_metadata(workspace: Path) -> bool:
    for parent in (workspace,) + tuple(workspace.parents):
        try:
            (parent / ".git").lstat()
            return True
        except FileNotFoundError:
            continue
        except OSError:
            return True
    return False


def git_ignores_workspace_config(workspace: Path, target: Path) -> bool:
    git = resolve_program("git")
    if git is None:
        return not workspace_has_git_metadata(workspace)
    try:
        repository = subprocess.run(
            [git, "-C", str(workspace), "rev-parse", "--show-toplevel"],
            text=True,
            capture_output=True,
            check=False,
        )
        if repository.returncode != 0 or not repository.stdout.strip():
            return not workspace_has_git_metadata(workspace)
        root = Path(repository.stdout.strip()).resolve()
        relative = target.resolve().relative_to(root).as_posix()
        ignored = subprocess.run(
            [git, "-C", str(root), "check-ignore", "--quiet", "--no-index", "--", relative],
            capture_output=True,
            check=False,
        )
        return ignored.returncode == 0
    except (OSError, ValueError):
        return False


def ensure_workspace_state_ignored(workspace: Path, state_dir: Path) -> None:
    """Keep all workspace-local state ignored, including with an existing file."""
    if path_is_link(state_dir):
        raise CliError("refusing to store workspace credentials in a linked .klippee directory")
    nested_git = state_dir / ".git"
    if nested_git.exists() or path_is_link(nested_git):
        raise CliError("refusing to store workspace credentials in a nested .klippee Git repository")
    try:
        state_dir.mkdir(parents=True, exist_ok=True)
        state_dir.resolve().relative_to(workspace.resolve())
    except (OSError, ValueError) as error:
        raise CliError("could not create a private .klippee workspace directory") from error

    ignore = state_dir / ".gitignore"
    if ignore.is_symlink():
        raise CliError("refusing to update a linked .klippee/.gitignore file")
    try:
        existing = ignore.read_bytes() if ignore.exists() else b""
    except OSError as error:
        raise CliError("could not inspect .klippee/.gitignore") from error
    marker = WORKSPACE_IGNORE_CONTENT.encode("utf-8")
    if existing.replace(b"\r\n", b"\n").rstrip(b"\n").endswith(marker.rstrip(b"\n")):
        return
    updated = existing
    if updated and not updated.endswith((b"\n", b"\r")):
        updated += b"\n"
    updated += marker
    try:
        write_atomic_bytes(ignore, updated)
    except OSError as error:
        raise CliError("could not protect workspace credentials with .klippee/.gitignore") from error
