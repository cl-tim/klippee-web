def manifest_path(config: Config) -> Path:
    return config.config_dir / ".klippee" / "last-sync-files"


def sync_metadata_path(config: Config) -> Path:
    return config.config_dir / ".klippee" / "last-sync"


def read_sync_metadata(config: Config) -> dict[str, str]:
    target = sync_metadata_path(config)
    if not target.is_file():
        return {}
    values: dict[str, str] = {}
    for line in target.read_text(encoding="utf-8", errors="replace").splitlines():
        name, separator, value = line.partition("=")
        if separator and name.strip():
            values[name.strip()] = value.strip()
    return values


def write_sync_metadata(config: Config, values: dict[str, Any]) -> None:
    normalized = {
        "schema": "1",
        "repository_id": config.repository_id,
        **{
            name: str(value).replace("\r", " ").replace("\n", " ")
            for name, value in values.items()
            if value is not None
        },
    }
    write_atomic_text(
        sync_metadata_path(config),
        "".join(f"{name}={value}\n" for name, value in normalized.items()),
    )


def write_sync_baseline(config: Config, relative_paths: Iterable[str] | None = None) -> None:
    candidates = config_files(config.config_dir) if relative_paths is None else sorted(set(relative_paths))
    lines = [
        f"{file_checksum(config.config_dir / relative)}|{relative}"
        for relative in candidates
        if safe_config_path(relative) and (config.config_dir / relative).is_file()
    ]
    write_atomic_text(manifest_path(config), "".join(f"{line}\n" for line in lines))


def read_manifest(config: Config) -> dict[str, str]:
    target = manifest_path(config)
    if not target.is_file():
        return {}
    values: dict[str, str] = {}
    for line in target.read_text(encoding="utf-8", errors="replace").splitlines():
        checksum, separator, relative = line.partition("|")
        if separator and valid_relative_path(relative):
            values[relative] = checksum
    return values


def local_changed_files(config: Config) -> list[str]:
    manifest = read_manifest(config)
    if manifest:
        current_files = set(config_files(config.config_dir))
        changed = [
            relative
            for relative, checksum in manifest.items()
            if not (config.config_dir / relative).is_file()
            or checksum != file_checksum(config.config_dir / relative)
        ]
        changed.extend(relative for relative in current_files if relative not in manifest)
        return sorted(set(changed))
    marker = sync_metadata_path(config)
    if not marker.is_file():
        return []
    marker_time = marker.stat().st_mtime
    return [
        relative
        for relative in all_config_files(config.config_dir)
        if (config.config_dir / relative).stat().st_mtime > marker_time
    ]


def has_valid_sync_baseline(config: Config) -> bool:
    metadata_target = sync_metadata_path(config)
    manifest_target = manifest_path(config)
    if (
        not metadata_target.is_file()
        or path_is_link(metadata_target)
        or not manifest_target.is_file()
        or path_is_link(manifest_target)
    ):
        return False
    try:
        metadata = read_sync_metadata(config)
        manifest_lines = [
            line
            for line in manifest_target.read_text(encoding="utf-8", errors="replace").splitlines()
            if line.strip()
        ]
    except OSError:
        return False
    if (
        metadata.get("schema") != "1"
        or metadata.get("repository_id") != config.repository_id
        or not metadata.get("revision")
        or not manifest_lines
    ):
        return False
    seen: set[str] = set()
    for line in manifest_lines:
        checksum, separator, relative = line.partition("|")
        if (
            not checksum
            or not separator
            or not valid_relative_path(relative)
            or not safe_config_path(relative)
            or relative in seen
        ):
            return False
        seen.add(relative)
    return True


def require_clean_sync_baseline(config: Config) -> None:
    if not has_valid_sync_baseline(config):
        raise CliError(
            "apply --if-clean requires an existing valid sync baseline; "
            "run a reviewed 'klippee apply' or 'klippee capture' first"
        )
    changed = local_changed_files(config)
    if changed:
        detail = "\n".join(f"  - {relative}" for relative in changed)
        raise CliError(
            "apply --if-clean refused because local configuration changed since the last sync:\n"
            f"{detail}\n"
            "review with 'klippee check --diff', then choose apply or capture explicitly"
        )


def unique_backup_dir(config: Config) -> Path:
    stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    base = config.config_dir / ".klippee" / "backups" / f"manual-{stamp}"
    candidate = base
    suffix = 2
    while candidate.exists():
        candidate = base.with_name(f"{base.name}-{suffix}")
        suffix += 1
    candidate.mkdir(parents=True, exist_ok=False)
    return candidate


def backup_config_dir(config: Config) -> Path:
    backup = unique_backup_dir(config)
    tracked = set(read_manifest(config))
    tracked.update(config_files(config.config_dir))
    for relative in sorted(tracked):
        source = config.config_dir / relative
        if not source.is_file() or not safe_config_path(relative):
            continue
        destination = backup / relative
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, destination)
    return backup


def cfg_files_under(root: Path) -> list[str]:
    return all_config_files(root)


def local_recovery_files(root: Path) -> list[str]:
    paths: list[str] = []
    for current_name, directory_names, file_names in os.walk(str(root), followlinks=False):
        current = Path(current_name)
        for directory_name in list(directory_names):
            directory = current / directory_name
            if path_is_link(directory):
                relative = directory.relative_to(root).as_posix()
                raise CliError(f"refusing to restore linked recovery file: {relative}")
        for file_name in file_names:
            candidate = current / file_name
            if not file_name.lower().endswith(".cfg") or file_name.lower() == LOCAL_VARIABLES_NAME:
                continue
            relative = candidate.relative_to(root).as_posix()
            if path_is_link(candidate):
                raise CliError(f"refusing to restore linked recovery file: {relative}")
            if ".klippee" not in PurePosixPath(relative).parts:
                paths.append(relative)
    return sorted(set(paths))


def restore_changes(
    config: Config,
    source_files: list[tuple[str, Path, Path]],
) -> tuple[list[str], set[str]]:
    changes: list[str] = []
    changed_names: set[str] = set()
    source_names = {relative for relative, _source, _destination in source_files}
    for relative, source_file, destination in source_files:
        if not destination.is_file():
            changes.append(f"  add {relative}")
            changed_names.add(relative)
        elif source_file.read_bytes() != destination.read_bytes():
            changes.append(f"  update {relative}")
            changed_names.add(relative)
    for relative in config_files(config.config_dir):
        if relative not in source_names:
            changes.append(f"  keep local-only {relative}")
    return changes, changed_names


def desired_configuration_path(config: Config) -> str:
    return f"/api/sync/repos/{config.repository_id}/pull"


def variable_value(value: Any) -> str | None:
    if isinstance(value, str):
        return value
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return str(value)
    return None


def parse_variable_entry(raw_line: str) -> tuple[str, str] | None:
    line = raw_line.strip()
    if line.startswith(VARIABLE_ENTRY_PREFIX):
        line = line[len(VARIABLE_ENTRY_PREFIX):].strip()
    elif not line or line.startswith("#"):
        return None
    name, separator, value = line.partition("=")
    if not separator or VARIABLE_NAME.fullmatch(name) is None:
        return None
    return name, value


def local_variable_values(config: Config) -> dict[str, str]:
    values: dict[str, str] = {}
    for raw_line in read_variables(variables_path(config)):
        entry = parse_variable_entry(raw_line)
        if entry is not None:
            name, value = entry
            values[name] = value
    return values


def render_snapshot_variables(
    files: list[dict[str, Any]],
    values: dict[str, str],
) -> tuple[list[dict[str, Any]], set[str]]:
    rendered_names: set[str] = set()
    unresolved_names: set[str] = set()
    rendered_files: list[dict[str, Any]] = []

    for file in files:
        content = str(file["content"])

        def replace(match: re.Match[str]) -> str:
            name = match.group(1)
            value = values.get(name)
            if value is None or value == "":
                unresolved_names.add(name)
                return match.group(0)
            rendered_names.add(name)
            return value

        rendered_files.append({**file, "content": VARIABLE_PLACEHOLDER.sub(replace, content)})

    if unresolved_names:
        names = ", ".join(sorted(unresolved_names))
        raise CliError(
            f"cannot render config; missing printer values for: {names}\n"
            "set each missing value with 'klippee variables set <name> <value>' and retry"
        )
    return rendered_files, rendered_names


def variable_templates_path(config: Config) -> Path:
    return config.config_dir / ".klippee" / "variable-templates.json"


def write_variable_templates(
    config: Config,
    template_files: list[dict[str, Any]],
    rendered_files: list[dict[str, Any]],
) -> None:
    rendered_by_path = {str(file["path"]): str(file["content"]) for file in rendered_files}
    templates = {}
    for file in template_files:
        relative = str(file["path"])
        template = str(file["content"])
        rendered = rendered_by_path.get(relative)
        if rendered is not None and VARIABLE_PLACEHOLDER.search(template):
            templates[relative] = {"rendered": rendered, "template": template}
    target = variable_templates_path(config)
    if not templates:
        unlink_if_exists(target)
        return
    write_atomic_text(
        target,
        json.dumps({"files": templates}, separators=(",", ":")) + "\n",
        mode=0o600,
    )


def read_variable_templates(config: Config) -> dict[str, tuple[str, str]]:
    target = variable_templates_path(config)
    if not target.is_file():
        return {}
    maximum_size = (MAX_FILES * MAX_FILE_BYTES * 2) + 1_000_000
    if target.stat().st_size > maximum_size:
        return {}
    try:
        payload = json.loads(target.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    files = payload.get("files") if isinstance(payload, dict) else None
    if not isinstance(files, dict):
        return {}
    templates: dict[str, tuple[str, str]] = {}
    for relative, entry in files.items():
        if not isinstance(relative, str) or not safe_config_path(relative) or not isinstance(entry, dict):
            continue
        template = entry.get("template")
        rendered = entry.get("rendered")
        if isinstance(template, str) and isinstance(rendered, str):
            templates[relative] = (template, rendered)
    return templates


def restore_variable_placeholders(
    relative: str,
    current: str,
    templates: dict[str, tuple[str, str]],
) -> str:
    state = templates.get(relative)
    if state is None:
        return current
    template, rendered = state
    template_lines = template.splitlines(keepends=True)
    rendered_lines = rendered.splitlines(keepends=True)
    current_lines = current.splitlines(keepends=True)
    if len(template_lines) != len(rendered_lines):
        return current
    output: list[str] = []
    matcher = difflib.SequenceMatcher(None, rendered_lines, current_lines, autojunk=False)
    for operation, rendered_start, rendered_end, current_start, current_end in matcher.get_opcodes():
        if operation != "equal":
            output.extend(current_lines[current_start:current_end])
            continue
        for offset, current_line in enumerate(current_lines[current_start:current_end]):
            template_line = template_lines[rendered_start + offset]
            output.append(template_line if VARIABLE_PLACEHOLDER.search(template_line) else current_line)
    return "".join(output)


def remote_snapshot(
    config: Config,
) -> RemoteSnapshot:
    payload = api_call(config, desired_configuration_path(config), parse_json=True)
    version_payload = payload.get("version") if isinstance(payload, dict) else None
    if not isinstance(version_payload, dict):
        raise CliError("no desired configuration found")
    version_number = version_payload.get("version_number")
    files = version_payload.get("files")
    if not isinstance(version_number, int) or not isinstance(files, list):
        raise CliError("server returned an invalid repository version")
    validated: list[dict[str, Any]] = []
    validated_paths: dict[str, str] = {}
    for file in files:
        if not isinstance(file, dict):
            raise CliError("server returned an invalid config file")
        relative = file.get("path")
        content = file.get("content")
        if not isinstance(relative, str) or not isinstance(content, str) or not safe_config_path(relative):
            raise CliError("server returned an unsafe config path")
        collision_key = config_path_collision_key(relative)
        colliding_path = validated_paths.get(collision_key)
        if colliding_path is not None:
            raise CliError(
                f"server returned colliding config paths: {colliding_path} and {relative}"
            )
        validated_paths[collision_key] = relative
        validated.append(file)
    printer_payload = payload.get("printer") if isinstance(payload, dict) else None
    profile_values = printer_payload.get("variableValues") if isinstance(printer_payload, dict) else None
    values = {}
    if isinstance(profile_values, dict):
        for name, value in profile_values.items():
            if not VARIABLE_NAME.fullmatch(name):
                continue
            normalized = variable_value(value)
            if normalized is not None:
                values[name] = normalized
    # Host-local values take precedence so secrets never need to leave the printer.
    values.update(local_variable_values(config))
    rendered_files, rendered_names = render_snapshot_variables(validated, values)
    revision = version_payload.get("revision")
    if not isinstance(revision, str):
        revision = ""
    version_id = version_payload.get("id")
    applied_version_number = (
        printer_payload.get("appliedVersionId")
        if isinstance(printer_payload, dict) and isinstance(printer_payload.get("appliedVersionId"), int)
        else None
    )
    return RemoteSnapshot(
        applied_version_number=applied_version_number,
        created_at=str(version_payload.get("created_at") or ""),
        files=rendered_files,
        pending=version_payload.get("source") == "pending",
        rendered_names=rendered_names,
        revision=revision,
        source=str(version_payload.get("source") or ""),
        template_files=validated,
        version_id=version_id if isinstance(version_id, str) else "",
        version_number=version_number,
    )


def managed_config_path(config: Config, relative: str) -> Path:
    """Return a writable config path without following an out-of-tree link."""
    if not safe_config_path(relative):
        raise CliError(f"refusing to manage unsafe config path: {relative}")
    root = config.config_dir.resolve()
    path = config.config_dir.joinpath(*PurePosixPath(relative.replace("\\", "/")).parts)
    try:
        path.parent.resolve().relative_to(root)
    except (OSError, ValueError) as error:
        raise CliError(
            f"refusing to modify linked config outside {config.config_dir}: {relative}"
        ) from error
    if path.is_symlink():
        raise CliError(f"refusing to replace linked config file: {relative}")
    return path


def validate_managed_changes(config: Config, changes: Iterable[tuple[str, str]]) -> None:
    """Validate the complete mutation set before backups or partial writes."""
    for action, relative in changes:
        if action in {"add", "update", "remove"}:
            managed_config_path(config, relative)


def apply_snapshot(
    config: Config,
    snapshot: RemoteSnapshot,
    changes: Iterable[tuple[str, str]],
) -> None:
    config.config_dir.mkdir(parents=True, exist_ok=True)
    actions = {relative: action for action, relative in changes}
    for relative, action in actions.items():
        if action != "remove":
            continue
        stale = managed_config_path(config, relative)
        if stale.is_file():
            stale.unlink()
    for file in snapshot.files:
        relative = str(file["path"])
        if actions.get(relative) not in {"add", "update"}:
            continue
        destination = managed_config_path(config, relative)
        write_atomic_text(destination, str(file["content"]))
    write_sync_metadata(config, {
        "version": snapshot.version_number,
        "version_id": snapshot.version_id,
        "revision": snapshot.revision,
        "source": snapshot.source,
        "created_at": snapshot.created_at,
        "synced_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    })


def nested_string(payload: Any, name: str) -> str:
    if isinstance(payload, dict):
        value = payload.get(name)
        if isinstance(value, str):
            return value
        for nested in payload.values():
            result = nested_string(nested, name)
            if result:
                return result
    elif isinstance(payload, list):
        for nested in payload:
            result = nested_string(nested, name)
            if result:
                return result
    return ""


def moonraker_json(path: str) -> Any:
    base = os.environ.get("KLIPPEE_MOONRAKER_URL", "http://127.0.0.1:7125").rstrip("/")
    try:
        with urllib.request.urlopen(f"{base}{path}", timeout=2) as response:
            raw = response.read(MAX_DIAGNOSTIC_SNAPSHOT_BYTES + 1)
            if len(raw) > MAX_DIAGNOSTIC_SNAPSHOT_BYTES:
                return {}
            return json.loads(raw.decode("utf-8"))
    except Exception:
        return {}
