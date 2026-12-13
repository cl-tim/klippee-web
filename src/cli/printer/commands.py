def parse_init_args(args: list[str]) -> tuple[str, list[str]]:
    mode = normalize_client_mode(os.environ.get("KLIPPEE_CLIENT_MODE", "printer"))
    values: list[str] = []
    parse_options = True
    for argument in args:
        if parse_options and argument == "--":
            parse_options = False
        elif parse_options and argument == "--desktop":
            mode = "desktop"
        elif parse_options and argument == "--printer":
            mode = "printer"
        elif parse_options and argument.startswith("-"):
            raise CliError(f"unknown init option: {argument}")
        else:
            values.append(argument)
    if len(values) > 4:
        raise CliError("init accepts base URL, repository ID, token, and config directory")
    return mode, values


def cmd_init(args: list[str]) -> int:
    client_mode, values = parse_init_args(args)
    default_config_dir = Path.cwd() if client_mode == "desktop" else home_dir() / "printer_data" / "config"
    defaults = [
        os.environ.get("KLIPPEE_BASE_URL", "https://klippee.xyz"),
        os.environ.get("KLIPPEE_REPOSITORY_ID", ""),
        os.environ.get("KLIPPEE_TOKEN", ""),
        os.environ.get("KLIPPEE_CONFIG_DIR", str(default_config_dir)),
    ]
    for index, value in enumerate(values):
        defaults[index] = value
    config = write_config(*defaults, client_mode=client_mode)
    print(f"klippee: configured {config.client_mode} workspace at {config.config_dir}")
    return 0


def parse_status_text(raw: str) -> dict[str, str]:
    values: dict[str, str] = {}
    for line in raw.splitlines():
        name, separator, value = line.partition("=")
        if separator:
            values[name.strip()] = value.strip()
    return values


def sync_status(config: Config, required: bool = True) -> dict[str, str]:
    try:
        raw = api_call(config, f"/api/sync/repos/{config.repository_id}/status.txt")
    except CliError:
        if required:
            raise
        return {}
    values = parse_status_text(raw)
    if required and not values:
        raise CliError("server returned invalid target information")
    return values


def service_environment(base_url: str) -> str:
    hostname = (urllib.parse.urlparse(base_url).hostname or "").lower()
    if hostname in {"127.0.0.1", "localhost"} or hostname.endswith(".local"):
        return "local"
    if any(label in hostname for label in ("dev", "preview", "staging")):
        return "staging"
    return "production"


def target_label(config: Config, status: dict[str, str]) -> str:
    name = status.get("printer_name") or "Unidentified printer"
    identifier = status.get("printer_id") or config.repository_id
    return f"{name} ({identifier})"


def print_target_summary(config: Config, status: dict[str, str]) -> None:
    print(f"Target:  {target_label(config, status)}")
    print(f"Service: {service_environment(config.base_url)} — {config.base_url}")
    print(f"Role:    {'physical printer' if config.client_mode == 'printer' else 'desktop workspace'}")
    print(f"Folder:  {config.config_dir}")


def status_version_summary(status: dict[str, str], prefix: str) -> str:
    version = status.get(f"{prefix}_version")
    if not version:
        return "none recorded"
    summary = f"version {version}"
    if prefix == "target" and status.get("target_pending", "").lower() in {"1", "true", "yes"}:
        summary += " (pending)"
    timestamp_name = "applied_at" if prefix == "applied" else "target_created_at"
    if status.get(timestamp_name):
        summary += f" at {status[timestamp_name]}"
    return summary


def target_sync_state(status: dict[str, str]) -> str:
    applied = status.get("applied_version")
    target = status.get("target_version")
    if status.get("target_pending", "").lower() in {"1", "true", "yes"}:
        return "pending configuration"
    if applied and target and applied == target:
        return "up to date"
    if applied and target:
        return "update available"
    if target:
        return "not yet applied"
    if applied:
        return "desired configuration unavailable"
    return "no version information"


def cmd_target(args: list[str]) -> int:
    if args:
        raise CliError("target does not accept arguments")
    config = load_config()
    status = sync_status(config)
    print_target_summary(config, status)
    print(f"Applied: {status_version_summary(status, 'applied')}")
    print(f"Desired: {status_version_summary(status, 'target')}")
    print(f"State:   {target_sync_state(status)}")
    return 0


def relevant_local_paths(config: Config) -> list[str]:
    paths = set(config_files(config.config_dir))
    paths.update(
        relative
        for relative in read_manifest(config)
        if safe_config_path(relative) and (config.config_dir / relative).is_file()
    )
    return sorted(paths)


def configuration_changes(config: Config, files: list[dict[str, Any]]) -> list[tuple[str, str]]:
    remote_by_path = {str(file["path"]): str(file["content"]) for file in files}
    local_paths = set(relevant_local_paths(config))
    changes: list[tuple[str, str]] = []
    for relative, content in sorted(remote_by_path.items()):
        local_file = config.config_dir / relative
        if not local_file.is_file():
            changes.append(("add", relative))
            continue
        local_content = local_file.read_text(encoding="utf-8", errors="replace")
        if diff_content_lines(content) != diff_content_lines(local_content):
            changes.append(("update", relative))
    for relative in sorted(local_paths - set(remote_by_path)):
        changes.append(("remove", relative))
    return changes


def print_configuration_diff(config: Config, files: list[dict[str, Any]]) -> None:
    remote_paths: set[str] = set()
    wrote_output = False
    for file in sorted(files, key=lambda candidate: str(candidate["path"])):
        relative = str(file["path"])
        remote_paths.add(relative)
        local_file = config.config_dir / relative
        if not local_file.is_file():
            print(f"Only in desired configuration: {relative}")
            wrote_output = True
            continue
        remote_lines = diff_content_lines(str(file["content"]))
        local_lines = diff_content_lines(local_file.read_text(encoding="utf-8", errors="replace"))
        diff = list(
            difflib.unified_diff(
                remote_lines,
                local_lines,
                fromfile=f"desired/{relative}",
                tofile=f"local/{relative}",
            )
        )
        if diff:
            sys.stdout.writelines(diff)
            wrote_output = True
    for relative in relevant_local_paths(config):
        if relative not in remote_paths:
            print(f"Only local: {relative}")
            wrote_output = True
    if not wrote_output:
        print("No file differences.")


def cmd_check(args: list[str]) -> int:
    show_diff = False
    for argument in args:
        if argument == "--diff":
            show_diff = True
        else:
            raise CliError(f"unknown check option: {argument}")
    config = load_config()
    status = sync_status(config)
    snapshot = remote_snapshot(config)
    changes = configuration_changes(config, snapshot.files)
    baseline = read_sync_metadata(config)
    baseline_revision = baseline.get("revision", "")
    remote_changed = bool(baseline_revision and snapshot.revision and baseline_revision != snapshot.revision)
    local_changed = bool(local_changed_files(config))
    print_target_summary(config, status)
    if changes:
        if remote_changed and local_changed:
            print("State:   diverged — both this workspace and the printer target changed")
        elif local_changed:
            print("State:   local edits")
        elif remote_changed:
            print("State:   printer target changed")
        else:
            print("State:   differences found (workspace baseline unverified)")
        print(f"Drift:   {len(changes)} configuration path{'s' if len(changes) != 1 else ''} differ from desired")
        print("Changes:")
        for action, relative in changes:
            print(f"  {action} {relative}")
        print("\nChoose 'klippee apply' to use the desired configuration or 'klippee capture' to keep local files.")
    else:
        print("State:   current")
    if snapshot.rendered_names:
        print(f"Values:  rendered {', '.join(sorted(snapshot.rendered_names))}")
    if show_diff:
        print("\nConfiguration diff:")
        print_configuration_diff(config, snapshot.files)
    return 0


def parse_apply_args(args: list[str]) -> str:
    mode = "prompt"
    for argument in args:
        if argument not in {"--yes", "--if-clean"}:
            raise CliError(f"unknown apply option: {argument}")
        selected = "yes" if argument == "--yes" else "if-clean"
        if mode != "prompt" and mode != selected:
            raise CliError("apply accepts only one of --yes or --if-clean")
        mode = selected
    return mode


def confirm_apply(changes: list[tuple[str, str]], assume_yes: bool) -> None:
    if not changes or assume_yes:
        return
    if not sys.stdin.isatty():
        raise CliError("apply requires confirmation when local files differ; rerun with 'klippee apply --yes'")
    answer = input("Replace these local files with the desired configuration? [y/N] ").strip().lower()
    if answer not in {"y", "yes"}:
        raise CliError("apply cancelled without changing files")


def report_applied(config: Config, snapshot: RemoteSnapshot) -> dict[str, Any]:
    if config.client_mode != "printer":
        return {}
    response = api_call(
        config,
        f"/api/sync/repos/{config.repository_id}/applied",
        method="POST",
        payload={
            "protocolVersion": 2,
            "versionNumber": snapshot.version_number,
            "desiredRevision": snapshot.revision,
            "files": snapshot.template_files,
        },
        parse_json=True,
    )
    if not isinstance(response, dict):
        raise CliError("server returned an invalid applied-state response")
    return response


def cmd_apply(args: list[str], expected_revision: str = "") -> int:
    apply_mode = parse_apply_args(args)
    config = load_config()
    config.config_dir.mkdir(parents=True, exist_ok=True)
    if apply_mode == "if-clean":
        require_clean_sync_baseline(config)
    status = sync_status(config)
    snapshot = remote_snapshot(config)
    if expected_revision and snapshot.revision != expected_revision:
        raise CliError("desired configuration changed after recovery; the selected recovery point was not applied")
    changes = configuration_changes(config, snapshot.files)
    print("Applying desired configuration to:")
    print_target_summary(config, status)
    if changes:
        print("Changes:")
        for action, relative in changes:
            print(f"  {action} {relative}")
    validate_managed_changes(config, changes)
    confirm_apply(changes, apply_mode != "prompt")
    confirmed_snapshot = remote_snapshot(config)
    if (
        snapshot.revision
        and confirmed_snapshot.revision
        and snapshot.revision != confirmed_snapshot.revision
    ) or snapshot.template_files != confirmed_snapshot.template_files or snapshot.files != confirmed_snapshot.files:
        raise CliError("desired configuration changed during review; no local files were changed, run klippee check again")
    snapshot = confirmed_snapshot
    current_backup = backup_config_dir(config) if changes else None
    if apply_mode == "if-clean":
        # Recheck after the potentially slow backup so edits made during target
        # review or backup creation are still refused before any managed file is
        # replaced or removed.
        require_clean_sync_baseline(config)
    if changes:
        apply_snapshot(config, snapshot, changes)
    else:
        write_sync_metadata(config, {
            "version": snapshot.version_number,
            "version_id": snapshot.version_id,
            "revision": snapshot.revision,
            "source": snapshot.source,
            "created_at": snapshot.created_at,
            "synced_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        })
    write_sync_baseline(config, (str(file["path"]) for file in snapshot.files))
    write_variable_templates(config, snapshot.template_files, snapshot.files)
    try:
        applied_response = report_applied(config, snapshot)
    except CliError:
        eprint("klippee: files were installed locally, but cloud confirmation failed; the server did not advance applied state")
        raise
    if snapshot.rendered_names:
        print(f"Rendered printer values: {', '.join(sorted(snapshot.rendered_names))}")
    if current_backup is not None:
        print(f"Backup:  {current_backup}")
        print(f"Updated: {len(changes)} configuration path{'s' if len(changes) != 1 else ''}")
    else:
        print("Updated: no file changes required")
    if applied_response.get("desiredChanged") is True:
        print(f"Result:  {target_label(config, status)} installed this snapshot; a newer draft is available")
    else:
        print(f"Result:  {target_label(config, status)} is current")
    if config.client_mode == "printer" and changes:
        print("Restart Klipper when ready.")
    report_host_info(config)
    return 0


def diff_content_lines(content: str) -> list[str]:
    """Hide volatile printer calibration profiles from human-readable diffs."""
    lines = content.splitlines(keepends=True)
    marker_index = next(
        (
            index
            for index, line in enumerate(lines)
            if SAVE_CONFIG_MARKER.match(line.rstrip("\r\n"))
        ),
        None,
    )
    if marker_index is None:
        return lines

    preamble: list[str] = []
    sections: list[tuple[str, list[str]]] = []
    current_name = ""
    current_lines: list[str] = []
    for line in lines[marker_index:]:
        section_match = SAVE_CONFIG_SECTION.match(line.rstrip("\r\n"))
        if section_match:
            if current_lines:
                sections.append((current_name, current_lines))
            current_name = section_match.group(1).strip()
            current_lines = [line]
        elif current_lines:
            current_lines.append(line)
        else:
            preamble.append(line)
    if current_lines:
        sections.append((current_name, current_lines))
    if not sections:
        return lines

    kept_sections = [
        section
        for section in sections
        if not VOLATILE_SAVE_CONFIG_SECTION.match(section[0])
    ]
    if not kept_sections:
        return lines[:marker_index]

    newline = "\r\n" if any(line.endswith("\r\n") for line in lines) else "\n"

    def trim_separators(section_lines: list[str]) -> list[str]:
        trimmed = list(section_lines)
        while trimmed and SAVE_CONFIG_SEPARATOR.match(trimmed[-1].rstrip("\r\n")):
            trimmed.pop()
        return trimmed

    normalized = trim_separators(preamble)
    for _name, section_lines in kept_sections:
        normalized.append(f"#*#{newline}")
        normalized.extend(trim_separators(section_lines))
    return [*lines[:marker_index], *normalized]


def remote_versions(config: Config) -> list[dict[str, Any]]:
    payload = api_call(
        config,
        f"/api/sync/repos/{config.repository_id}/versions",
        parse_json=True,
    )
    versions = payload.get("versions") if isinstance(payload, dict) else None
    if not isinstance(versions, list):
        raise CliError("server returned an invalid version history")
    validated: list[dict[str, Any]] = []
    for version in versions:
        if not isinstance(version, dict) or not isinstance(version.get("version_number"), int):
            raise CliError("server returned an invalid version history")
        validated.append(version)
    return sorted(validated, key=lambda version: int(version["version_number"]), reverse=True)


def local_recovery_points(config: Config) -> list[Path]:
    root = config.config_dir / ".klippee" / "backups"
    if not root.is_dir():
        return []
    return sorted((path for path in root.iterdir() if path.is_dir() and not path_is_link(path)), reverse=True)


def print_recovery_points(
    config: Config,
    versions: list[dict[str, Any]],
    desired: RemoteSnapshot | None,
) -> None:
    print("Cloud recovery points:")
    if not versions:
        print("  none")
    else:
        latest_number = versions[0]["version_number"]
        if desired and desired.pending:
            print("  pending draft (desired; choose a cloud recovery point to replace it)")
        for version in versions:
            number = version["version_number"]
            labels: list[str] = []
            if desired and number == desired.applied_version_number:
                labels.append("applied")
            if desired and not desired.pending and number == desired.version_number:
                labels.append("desired")
            elif desired and desired.pending and number == latest_number:
                labels.append("latest saved; selecting cancels draft")
            label = f" ({', '.join(labels)})" if labels else ""
            created = str(version.get("created_at") or "").replace("T", " ")[:19]
            message = str(version.get("message") or "Saved configuration")
            print(f"  cloud:{number}{label}  {created}  {message}")
    print("Local recovery points:")
    local = local_recovery_points(config)
    if not local:
        print("  none")
    for path in local:
        print(f"  local:{path.name}")


def restore_local_recovery_point(config: Config, name: str) -> int:
    if not name or Path(name).name != name:
        raise CliError("invalid local recovery point")
    local_state = config.config_dir / ".klippee"
    backups_root = local_state / "backups"
    source = backups_root / name
    if path_is_link(local_state) or path_is_link(backups_root) or path_is_link(source):
        raise CliError(f"refusing to restore linked recovery point: local:{name}")
    if not source.is_dir():
        raise CliError(f"local recovery point not found: local:{name}")
    try:
        local_state.resolve().relative_to(config.config_dir.resolve())
        backups_root.resolve().relative_to(local_state.resolve())
        source.resolve().relative_to(backups_root.resolve())
    except (OSError, ValueError) as error:
        raise CliError(f"refusing to restore linked recovery point: local:{name}") from error
    source_root = source.resolve()
    restore_files: list[tuple[str, Path, Path]] = []
    for relative in local_recovery_files(source):
        source_file = source / relative
        try:
            source_file.resolve(strict=True).relative_to(source_root)
        except (OSError, ValueError) as error:
            raise CliError(f"refusing to restore linked recovery file: {relative}") from error
        if path_is_link(source_file):
            raise CliError(f"refusing to restore linked recovery file: {relative}")
        parent = source
        for part in PurePosixPath(relative).parts[:-1]:
            parent = parent / part
            if path_is_link(parent):
                raise CliError(f"refusing to restore linked recovery file: {relative}")
        restore_files.append((relative, source_file, managed_config_path(config, relative)))
    changes, changed_names = restore_changes(config, restore_files)
    current_backup = backup_config_dir(config)
    for relative, source_file, destination in restore_files:
        if relative not in changed_names:
            continue
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source_file, destination)
    print(f"Recovered local files from local:{name}")
    print(f"Backup: {current_backup}")
    print("Changes:")
    print("\n".join(changes) if changes else "  none")
    print("Run 'klippee check' to compare the recovered files with the desired configuration.")
    return 0


def cmd_recover(args: list[str]) -> int:
    if len(args) > 1:
        raise CliError("recover accepts at most one recovery point")
    config = load_config()
    selection = args[0] if args else ""
    if selection.startswith("local:"):
        return restore_local_recovery_point(config, selection[len("local:"):])
    if selection and not selection.startswith("cloud:"):
        raise CliError("recovery points use 'cloud:<id>' or 'local:<name>'; run 'klippee recover' to list them")
    versions = remote_versions(config)
    desired = remote_snapshot(config) if versions else None
    if not selection:
        print_recovery_points(config, versions, desired)
        return 0
    if config.client_mode != "printer":
        raise CliError("cloud recovery can only be applied by the physical printer")
    selected = selection[len("cloud:"):]
    candidates = {int(version["version_number"]) for version in versions}
    if desired and not desired.pending:
        candidates.discard(desired.version_number)
    if not selected.isdigit() or int(selected) not in candidates:
        raise CliError(f"cloud recovery point not found or already desired: {selection}")
    response = api_call(
        config,
        f"/api/sync/repos/{config.repository_id}/rollback",
        method="POST",
        payload={"versionNumber": int(selected)},
        parse_json=True,
    )
    version = response.get("version") if isinstance(response, dict) else None
    if not isinstance(version, dict) or not isinstance(version.get("version_number"), int):
        raise CliError("server returned an invalid recovered configuration")
    print(f"Recovered {selection} as the desired configuration.")
    recovered_revision = version.get("revision") if isinstance(version.get("revision"), str) else ""
    return cmd_apply(["--yes"], expected_revision=recovered_revision)


def variables_path(config: Config) -> Path:
    target = config.config_dir / LOCAL_VARIABLES_NAME
    legacy = config.config_dir / ".klippee" / "variables.env"
    if not target.is_file() and legacy.is_file():
        target.parent.mkdir(parents=True, exist_ok=True)
        entries = []
        for line in read_variables(legacy):
            entry = parse_variable_entry(line)
            if entry is not None:
                entries.append(f"{VARIABLE_ENTRY_PREFIX}{entry[0]}={entry[1]}")
        write_atomic_text(
            target,
            VARIABLES_FILE_HEADER + "".join(f"{line}\n" for line in entries),
            mode=0o600,
        )
        unlink_if_exists(legacy)
    return target


def read_variables(path: Path) -> list[str]:
    return path.read_text(encoding="utf-8", errors="replace").splitlines() if path.is_file() else []


def cmd_variables(args: list[str]) -> int:
    config = load_config()
    target = variables_path(config)
    target.parent.mkdir(parents=True, exist_ok=True)
    action = args[0] if args else "list"
    if action == "list":
        if target.is_file():
            print(target.read_text(encoding="utf-8"), end="")
        return 0
    if action in {"set", "unset"}:
        if len(args) < 2:
            raise CliError("variable name is required")
        name = args[1]
        if VARIABLE_NAME.fullmatch(name) is None:
            raise CliError("variable names must match [a-z][a-z0-9_]*")
        lines = read_variables(target)
        if not lines:
            lines = VARIABLES_FILE_HEADER.rstrip("\n").splitlines()
        lines = [
            line
            for line in lines
            if (parse_variable_entry(line) or (None, None))[0] != name
        ]
        if action == "set":
            value = args[2] if len(args) > 2 else ""
            if "\n" in value or "\r" in value:
                raise CliError("variable values must fit on one line")
            lines.append(f"{VARIABLE_ENTRY_PREFIX}{name}={value}")
        write_atomic_text(target, "".join(f"{line}\n" for line in lines), mode=0o600)
        print(f"klippee: {'set' if action == 'set' else 'unset'} {name}")
        return 0
    if action == "doctor":
        raw_lines = read_variables(target)
        entries = [parse_variable_entry(line) for line in raw_lines]
        entries = [entry for entry in entries if entry is not None]
        invalid = [
            line
            for line in raw_lines
            if line.strip()
            and (
                line.strip().startswith(VARIABLE_ENTRY_PREFIX)
                or not line.lstrip().startswith("#")
            )
            and parse_variable_entry(line) is None
        ]
        if invalid:
            for line in invalid:
                print(f"invalid: {line}")
            raise CliError("variables are invalid")
        if not entries:
            # An empty variables file is an informational state, not a failure.
            print("klippee: no variables set")
            return 0
        print("klippee: variables look valid")
        return 0
    raise CliError(f"unknown variables command: {action}")


def parse_capture_args(args: list[str]) -> str:
    note = ""
    index = 0
    while index < len(args):
        argument = args[index]
        if argument == "--note":
            index += 1
            if index >= len(args) or not args[index].strip():
                raise CliError("capture --note requires text")
            note = args[index].strip()
        else:
            raise CliError(f"unknown capture option: {argument}")
        index += 1
    return note


def cmd_capture(args: list[str]) -> int:
    note = parse_capture_args(args)
    config = load_config()
    if not config.config_dir.is_dir():
        raise CliError(f"config directory not found: {config.config_dir}")
    status = sync_status(config, required=False)
    print("Capturing configuration from:")
    print_target_summary(config, status)
    selected = config_files(config.config_dir)
    if not selected:
        raise CliError(f"no safe Klipper .cfg files found in {config.config_dir}")
    rejected = rejected_config_files(config.config_dir)
    if rejected:
        eprint("klippee: skipped unreferenced, backup, or sensitive files:")
        for relative in rejected:
            eprint(f"  - {relative}")
    if len(selected) > MAX_FILES:
        raise CliError(
            f"cannot capture {len(selected)} config files; the server accepts at most {MAX_FILES} per capture\n"
            f"move old backups or unused .cfg files out of {config.config_dir} and retry"
        )
    variable_templates = read_variable_templates(config)
    files: list[dict[str, Any]] = []
    rendered_files: list[dict[str, Any]] = []
    for relative in selected:
        path = config.config_dir / relative
        size = path.stat().st_size
        if size > MAX_FILE_BYTES:
            raise CliError(
                f"cannot capture {relative} ({size} bytes); the server accepts files up to {MAX_FILE_BYTES} bytes"
            )
        try:
            content = path.read_text(encoding="utf-8")
        except UnicodeDecodeError as error:
            raise CliError(f"cannot capture non-UTF-8 config file: {relative}") from error
        file = {"path": relative, "role": file_role(relative), "public": False, "content": content}
        rendered_files.append(file)
        files.append({
            **file,
            "content": restore_variable_placeholders(relative, content, variable_templates),
        })
    baseline = read_sync_metadata(config)
    payload: dict[str, Any] = {
        "protocolVersion": 2,
        "clientMode": config.client_mode,
        "message": note or ("Captured from printer" if config.client_mode == "printer" else "Captured from desktop"),
        "files": files,
    }
    if baseline.get("revision"):
        payload["baseRevision"] = baseline["revision"]
    if baseline.get("version", "").isdigit():
        payload["baseVersionNumber"] = int(baseline["version"])
    try:
        response = api_call(
            config,
            f"/api/sync/repos/{config.repository_id}/push",
            method="POST",
            payload=payload,
            parse_json=True,
        )
    except ApiError as error:
        code = error.payload.get("code") if isinstance(error.payload, dict) else ""
        if error.status == 409 and code in {"desired_configuration_conflict", "workspace_baseline_required"}:
            eprint("klippee: capture stopped; no cloud state or workspace baseline was changed")
            eprint("klippee: run 'klippee check --diff', then apply the printer target or retry after synchronizing")
        raise
    if not isinstance(response, dict):
        raise CliError("server returned an invalid capture response")
    write_variable_templates(config, files, rendered_files)
    version = response.get("version")
    desired = response.get("desired")
    version_payload = version if isinstance(version, dict) else {}
    desired_payload = desired if isinstance(desired, dict) else {}
    write_sync_metadata(config, {
        "version": version_payload.get("version_number", desired_payload.get("versionNumber", "")),
        "version_id": version_payload.get("id", desired_payload.get("versionId", "")),
        "revision": version_payload.get("revision", desired_payload.get("revision", "")),
        "source": version_payload.get("source", "capture"),
        "created_at": version_payload.get("created_at", desired_payload.get("createdAt", "")),
        "note": note,
        "captured_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    })
    write_sync_baseline(config)
    report_host_info(config)
    pending_draft = config.client_mode == "printer" and desired_payload.get("pending") is True
    if response.get("unchanged") is True:
        if pending_draft:
            print("Result: printer configuration was already recorded")
        else:
            print("Result: desired configuration was already identical")
    else:
        file_label = "file" if len(files) == 1 else "files"
        print(f"Captured: {len(files)} configuration {file_label}")
        if config.client_mode == "printer":
            print(f"Result:   {target_label(config, status)} is now the last confirmed printer configuration")
        else:
            print("Result:   draft updated; the physical printer has not applied it")
    if pending_draft:
        print("A cloud draft is still pending. Run 'klippee check --diff' to review it.")
    return 0
