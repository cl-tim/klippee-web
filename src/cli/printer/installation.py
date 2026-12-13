def upgrade_base_url() -> str:
    return trusted_artifact_base_url(
        "KLIPPEE_UPGRADE_BASE_URL",
        "KLIPPEE_ALLOW_INSECURE_UPGRADE",
        "upgrade",
    )


def install_base_url() -> str:
    return trusted_artifact_base_url(
        "KLIPPEE_INSTALL_BASE_URL",
        "KLIPPEE_ALLOW_INSECURE_INSTALL",
        "install",
    )


def cli_version_key(value: str) -> tuple[int, ...]:
    if re.fullmatch(r"[0-9]{4}\.[0-9]{2}\.[0-9]{2}(?:\.[0-9]+)?", value) is None:
        raise CliError(f"invalid Klippee CLI version: {value}")
    return tuple(int(part) for part in value.split("."))


def validate_cli_source(source: bytes, source_url: str) -> tuple[str, str]:
    if not source or len(source) > MAX_CLI_BYTES:
        raise CliError(f"downloaded CLI from {source_url} has an invalid size")
    try:
        text = source.decode("utf-8")
    except UnicodeDecodeError as error:
        raise CliError(f"downloaded CLI from {source_url} is not UTF-8") from error
    if CLI_SOURCE_MARKER not in text:
        raise CliError(f"downloaded file from {source_url} is not the Klippee CLI")
    version_match = CLI_VERSION_ASSIGNMENT.search(text)
    if version_match is None:
        raise CliError(f"downloaded CLI from {source_url} does not declare a version")
    try:
        compile(text, source_url, "exec")
    except SyntaxError as error:
        raise CliError(f"downloaded CLI from {source_url} is invalid Python: {error.msg}") from error
    return text, version_match.group(1)


def download_cli_source(source_url: str) -> bytes:
    status, body = run_curl(
        source_url,
        max_bytes=MAX_CLI_BYTES,
        failure_message=f"could not download {source_url}",
    )
    if not 200 <= status < 300:
        raise CliError(f"could not download {source_url}: server returned HTTP {status}")
    return body


def refresh_moonraker_agent_after_upgrade() -> None:
    unit = moonraker_agent_unit_path()
    if not unit.is_file():
        print("klippee: Moonraker agent service is not installed; no agent restart needed")
        return
    try:
        unit_content = unit.read_text(encoding="utf-8", errors="replace")
    except OSError as error:
        raise CliError(f"Klippee CLI is installed, but the Moonraker agent unit could not be read: {error}") from error
    if path_is_link(unit) or MOONRAKER_AGENT_UNIT_MARKER not in unit_content:
        print(f"klippee: {unit.name} is not a Klippee-managed unit; it was not restarted")
        return
    try:
        systemctl = systemctl_command()
    except CliError as error:
        raise CliError(
            f"Klippee CLI is installed, but the managed Moonraker agent state could not be checked: {error}"
        ) from error
    try:
        state_result = subprocess.run(
            [*systemctl, "--user", "is-active", unit.name],
            capture_output=True,
            check=False,
            text=True,
            timeout=10,
        )
    except (OSError, subprocess.SubprocessError) as error:
        raise CliError(
            f"Klippee CLI is installed, but the managed Moonraker agent state check failed: {error}"
        ) from error
    state = state_result.stdout.strip().lower()
    if state_result.returncode != 0:
        if state_result.returncode in {3, 4} or state in {
            "activating",
            "deactivating",
            "failed",
            "inactive",
            "unknown",
        }:
            label = state or f"systemctl exit {state_result.returncode}"
            print(f"klippee: managed Moonraker agent is installed but not active ({label}); it was not restarted")
            print(f"klippee: start {unit.name} manually to activate the upgraded agent")
            return
        detail = state_result.stderr.strip() or state or f"systemctl exit {state_result.returncode}"
        raise CliError(
            f"Klippee CLI is installed, but the managed Moonraker agent state could not be determined: {detail}"
        )
    if state != "active":
        raise CliError(
            "Klippee CLI is installed, but systemctl returned an unexpected Moonraker agent state: "
            f"{state or 'empty'}"
        )
    try:
        restart_result = subprocess.run(
            [*systemctl, "--user", "try-restart", unit.name],
            capture_output=True,
            check=False,
            text=True,
            timeout=20,
        )
    except (OSError, subprocess.SubprocessError) as error:
        raise CliError(
            f"Klippee CLI is installed, but the active Moonraker agent could not be restarted: {error}"
        ) from error
    if restart_result.returncode != 0:
        detail = restart_result.stderr.strip() or f"systemctl exit {restart_result.returncode}"
        raise CliError(
            f"Klippee CLI is installed, but the active Moonraker agent could not be restarted: {detail}"
        )
    print(f"klippee: restarted active {unit.name} to load the upgraded agent")


def cmd_upgrade(args: list[str]) -> int:
    if args:
        raise CliError("upgrade does not accept arguments")
    if not sys.argv[0] or sys.argv[0] == "-":
        raise CliError("cannot upgrade a CLI streamed on standard input; install it first")
    destination = Path(sys.argv[0]).expanduser().resolve()
    if not destination.is_file():
        raise CliError(f"installed CLI not found: {destination}")
    source_url = f"{upgrade_base_url()}/install/klippee.py"
    print(f"klippee: checking {source_url}")
    downloaded = download_cli_source(source_url)
    _source_text, downloaded_version = validate_cli_source(downloaded, source_url)
    if downloaded == destination.read_bytes():
        print(f"klippee: already up to date (version {CLI_VERSION})")
        refresh_moonraker_agent_after_upgrade()
        print("klippee: UPGRADE SUCCESSFUL")
        return 0
    if cli_version_key(downloaded_version) <= cli_version_key(CLI_VERSION):
        raise CliError(
            f"refusing CLI downgrade or same-version replacement: {CLI_VERSION} -> {downloaded_version}"
        )

    write_atomic_bytes(destination, downloaded, mode=destination.stat().st_mode & 0o777)
    print(f"klippee: upgraded CLI at {destination}")
    print(f"klippee: version {CLI_VERSION} -> {downloaded_version}")
    refresh_moonraker_agent_after_upgrade()
    print("klippee: UPGRADE SUCCESSFUL")
    return 0


def default_install_prefix() -> Path:
    override = os.environ.get("KLIPPEE_PREFIX")
    if override:
        return Path(override).expanduser()
    if os.name == "nt":
        local_app_data = os.environ.get("LOCALAPPDATA")
        return Path(local_app_data).expanduser() / "Klippee" if local_app_data else home_dir() / "AppData" / "Local" / "Klippee"
    return home_dir() / ".local"


def write_windows_launcher(bindir: Path, script: Path) -> Path:
    launcher = bindir / "klippee.cmd"
    interpreter = str(Path(sys.executable).resolve()).replace("%", "%%")
    launcher.write_text(
        "@echo off\r\n"
        f'"{interpreter}" "%~dp0{script.name}" %*\r\n'
        "exit /b %errorlevel%\r\n",
        encoding="utf-8",
    )
    return launcher


def ensure_windows_user_path(bindir: Path) -> None:
    if os.name != "nt" or os.environ.get("KLIPPEE_PREFIX"):
        return
    try:
        import ctypes
        import winreg

        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, "Environment") as key:
            try:
                current_path, value_type = winreg.QueryValueEx(key, "Path")
            except FileNotFoundError:
                current_path, value_type = "", winreg.REG_EXPAND_SZ
            normalized_target = os.path.normcase(os.path.normpath(str(bindir)))
            entries = [entry.strip().strip('"') for entry in str(current_path).split(";") if entry.strip()]
            if any(os.path.normcase(os.path.normpath(entry)) == normalized_target for entry in entries):
                os.environ["PATH"] = os.pathsep.join([str(bindir), os.environ.get("PATH", "")])
                return
            updated_path = f"{current_path.rstrip(';')};{bindir}" if current_path else str(bindir)
            winreg.SetValueEx(key, "Path", 0, value_type, updated_path)
        os.environ["PATH"] = os.pathsep.join([str(bindir), os.environ.get("PATH", "")])
        try:
            ctypes.windll.user32.SendMessageTimeoutW(0xFFFF, 0x001A, 0, "Environment", 0x0002, 5000, None)
        except (AttributeError, OSError, TypeError):
            pass
        print(f"klippee: added {bindir} to your user PATH; open a new terminal before running klippee")
    except (ImportError, OSError) as error:
        eprint(f"klippee: warning: could not add {bindir} to your user PATH: {error}")


def cmd_install(_args: list[str]) -> int:
    print("klippee: starting installation")
    prefix = default_install_prefix()
    bindir = prefix / "bin"
    bindir.mkdir(parents=True, exist_ok=True)
    destination = bindir / ("klippee.py" if os.name == "nt" else "klippee")
    source_name = str(globals().get("__file__") or "")
    streamed_source = sys.argv[0] == "-" or (source_name.startswith("<") and source_name.endswith(">"))
    source = Path(source_name).resolve() if source_name else Path()
    if not streamed_source and source.is_file():
        source_url = str(source)
        downloaded = source.read_bytes()
    else:
        source_url = f"{install_base_url()}/install/klippee.py"
        downloaded = download_cli_source(source_url)
    validate_cli_source(downloaded, source_url)

    write_atomic_bytes(destination, downloaded, mode=0o700)
    launcher = write_windows_launcher(bindir, destination) if os.name == "nt" else destination
    print(f"klippee: installed CLI at {launcher}")
    ensure_windows_user_path(bindir)

    repository_id = os.environ.get("KLIPPEE_REPOSITORY_ID", "")
    token = os.environ.get("KLIPPEE_TOKEN", "")
    initial_sync_failed = False
    if repository_id and token:
        cmd_init([])
        capture_current = os.environ.get("KLIPPEE_CAPTURE_CURRENT", "0") == "1"
        apply_current = os.environ.get("KLIPPEE_APPLY_CURRENT", "0") == "1"
        if capture_current and apply_current:
            raise CliError("choose either KLIPPEE_CAPTURE_CURRENT or KLIPPEE_APPLY_CURRENT")
        if capture_current:
            print("klippee: capturing the current printer configuration")
            try:
                cmd_capture(["--note", "Initial import from printer"])
            except CliError as error:
                eprint_cli_error(error)
                eprint(
                    "klippee: initial import failed; fix the issue above, "
                    f"then run '{destination} capture' manually"
                )
                initial_sync_failed = True
        elif apply_current:
            print("klippee: applying the desired configuration")
            try:
                cmd_apply(["--yes"])
            except CliError as error:
                eprint_cli_error(error)
                eprint(
                    "klippee: initial apply failed; fix the issue above, "
                    f"then run '{launcher} apply' manually"
                )
                initial_sync_failed = True
    else:
        print("klippee: configuration not provided; CLI installation only")
        print("klippee: run klippee init <base-url> <repo-id> <token> <config-dir>")

    path_entries = os.environ.get("PATH", "").split(os.pathsep)
    if str(bindir) not in path_entries:
        print(f"klippee: note: {bindir} is not on your PATH; use the full path below or add that folder to PATH")
        if os.name != "nt":
            print(f"klippee:   echo 'export PATH=\"{bindir}:$PATH\"' >> ~/.profile")
    print(f"klippee: try '{launcher} target', '{launcher} check', or '{launcher} apply'")
    if initial_sync_failed:
        eprint("klippee: INSTALLATION FAILED")
        eprint("klippee: the CLI was installed, but the initial configuration sync did not complete")
        return 1
    print("klippee: INSTALLATION SUCCESSFUL")
    return 0
