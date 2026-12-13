def moonraker_socket_path(config: Config) -> Path:
    configured = os.environ.get("KLIPPEE_MOONRAKER_SOCKET")
    if configured:
        return Path(configured).expanduser()
    return config.config_dir.parent / "comms" / "moonraker.sock"


def systemd_quote(value: str | Path) -> str:
    escaped = str(value).replace("%", "%%").replace("\\", "\\\\").replace('"', '\\"')
    return f'"{escaped}"'


def systemctl_command() -> list[str]:
    override = os.environ.get("KLIPPEE_SYSTEMCTL_COMMAND")
    if override:
        try:
            command = json.loads(override)
        except json.JSONDecodeError as error:
            raise CliError("KLIPPEE_SYSTEMCTL_COMMAND must be a JSON array") from error
        if not isinstance(command, list) or not command or not all(isinstance(part, str) and part for part in command):
            raise CliError("KLIPPEE_SYSTEMCTL_COMMAND must be a non-empty JSON string array")
        resolved = resolve_program(command[0]) if Path(command[0]).name == command[0] else command[0]
        if not resolved or not Path(resolved).is_absolute():
            raise CliError("KLIPPEE_SYSTEMCTL_COMMAND must start with an absolute or trusted PATH executable")
        return [resolved, *command[1:]]
    return [require_program("systemctl")]


def moonraker_agent_unit_path() -> Path:
    return home_dir() / ".config" / "systemd" / "user" / MOONRAKER_AGENT_UNIT_NAME


def config_has_section(config: Config, section: str, excluded_paths: set[str] | None = None) -> bool:
    section_pattern = re.compile(rf"^\s*\[{re.escape(section)}\]\s*(?:#.*)?$", re.IGNORECASE | re.MULTILINE)
    for relative in config_files(config.config_dir):
        if excluded_paths and relative in excluded_paths:
            continue
        try:
            if section_pattern.search((config.config_dir / relative).read_text(encoding="utf-8", errors="replace")):
                return True
        except OSError:
            continue
    return False


def moonraker_macros(include_respond: bool) -> str:
    respond_section = "[respond]\n\n" if include_respond else ""
    return (
        f"{MOONRAKER_MACRO_MARKER}\n"
        "# These macros appear automatically in Mainsail and Fluidd.\n\n"
        f"{respond_section}"
        "[gcode_macro KLIPPEE_CHECK]\n"
        "description: Check this printer against its desired configuration\n"
        "gcode:\n"
        "  {action_respond_info(\"Klippee configuration check requested\")}\n"
        "  {action_call_remote_method(\"klippee_check\")}\n\n"
        "[gcode_macro KLIPPEE_CAPTURE]\n"
        "description: Keep this printer's current configuration\n"
        "gcode:\n"
        "  {action_respond_info(\"Klippee capture requested\")}\n"
        "  {action_call_remote_method(\"klippee_capture\")}\n\n"
        "[gcode_macro KLIPPEE_APPLY]\n"
        "description: Apply the desired configuration to this printer\n"
        "gcode:\n"
        "  {action_respond_info(\"Klippee apply requested; Klipper will not restart automatically\")}\n"
        "  {action_call_remote_method(\"klippee_apply\")}\n\n"
        "[gcode_macro KLIPPEE_UPLOAD_DIAGNOSTICS]\n"
        "description: Upload a private diagnostic bundle to Klippee\n"
        "gcode:\n"
        "  {action_respond_info(\"Klippee diagnostic upload requested\")}\n"
        "  {action_call_remote_method(\"klippee_upload_diagnostics\")}\n"
    )


class MoonrakerAgent:
    def __init__(self, config: Config, socket_path: Path, executable: Path):
        self.config = config
        self.socket_path = socket_path
        self.executable = executable
        self.connection: socket.socket | None = None
        self.send_lock = threading.Lock()
        self.command_lock = threading.Lock()
        self.operation_lock = threading.Lock()
        self.request_id_lock = threading.Lock()
        self.print_state = "unknown"
        self.next_request_id = 0
        self.setup_request_ids: set[int] = set()
        self.current_operation: dict[str, Any] | None = None
        self.last_operation: dict[str, Any] | None = None

    def allocate_request_id(self) -> int:
        with self.request_id_lock:
            self.next_request_id += 1
            return self.next_request_id

    def operation_timestamp(self) -> str:
        return dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")

    def begin_operation(self, method: str) -> dict[str, Any]:
        operation = {
            "id": uuid.uuid4().hex,
            "method": method,
            "command": MOONRAKER_AGENT_METHODS[method][0],
            "status": "running",
            "started_at": self.operation_timestamp(),
        }
        with self.operation_lock:
            self.current_operation = operation
        return dict(operation)

    def complete_operation(
        self,
        operation_id: str,
        status: str,
        summary: str,
        return_code: int | None = None,
        result: dict[str, Any] | None = None,
    ) -> None:
        with self.operation_lock:
            current = self.current_operation
            if current is None or current.get("id") != operation_id:
                return
            completed = dict(current)
            completed.update(
                {
                    "status": status,
                    "completed_at": self.operation_timestamp(),
                    "return_code": return_code,
                    "summary": summary[:2000],
                }
            )
            if result is not None:
                completed["result"] = result
            self.current_operation = None
            self.last_operation = completed

    def operation_status(self, operation_id: str | None = None) -> dict[str, Any]:
        with self.operation_lock:
            current = dict(self.current_operation) if self.current_operation is not None else None
            last = dict(self.last_operation) if self.last_operation is not None else None
        if operation_id is not None:
            current = current if current is not None and current.get("id") == operation_id else None
            last = last if last is not None and last.get("id") == operation_id else None
        operation = current or last
        return {
            "running": current is not None,
            "found": operation is not None,
            "operation_id": operation_id or (operation.get("id") if operation is not None else None),
            "current": current,
            "last_result": last,
        }

    def send(self, method: str, params: dict[str, Any] | None = None, request_id: int | None = None) -> None:
        payload: dict[str, Any] = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            payload["params"] = params
        if request_id is not None:
            payload["id"] = request_id
        encoded = json.dumps(payload, separators=(",", ":")).encode("utf-8") + ETX
        with self.send_lock:
            if self.connection is None:
                raise OSError("Moonraker is not connected")
            self.connection.sendall(encoded)

    def respond(self, request_id: Any, result: Any = None, error: str | None = None) -> None:
        if request_id is None:
            return
        payload: dict[str, Any] = {"jsonrpc": "2.0", "id": request_id}
        if error is None:
            payload["result"] = result
        else:
            payload["error"] = {"code": -32000, "message": error}
        encoded = json.dumps(payload, separators=(",", ":")).encode("utf-8") + ETX
        with self.send_lock:
            if self.connection is not None:
                self.connection.sendall(encoded)

    def update_print_state(self, payload: Any) -> None:
        if not isinstance(payload, dict):
            return
        status = payload.get("status", payload)
        print_stats = status.get("print_stats") if isinstance(status, dict) else None
        state = print_stats.get("state") if isinstance(print_stats, dict) else None
        if isinstance(state, str):
            self.print_state = state.lower()

    def report(self, message: str) -> None:
        cleaned = " ".join(message.replace('"', "'").split())[:500]
        print(f"klippee-agent: {cleaned}", flush=True)
        try:
            self.send(
                "printer.gcode.script",
                {"script": f'RESPOND TYPE=echo MSG="Klippee: {cleaned}"'},
                self.allocate_request_id(),
            )
        except OSError:
            pass

    def run_cli(self, method: str, operation_id: str) -> None:
        command = MOONRAKER_AGENT_METHODS[method]
        status = "failed"
        return_code: int | None = None
        summary = f"{command[0]} failed"
        structured_result: dict[str, Any] | None = None

        def report_operation(message: str) -> None:
            if command[0] == "query-box-reset-reason":
                # Klippy is required to be shutdown for this operation. Keep
                # the agent transport entirely in Moonraker and do not attempt
                # a G-code response on the unavailable Klippy connection.
                print(f"klippee-agent: {' '.join(message.split())[:500]}", flush=True)
            else:
                self.report(message)

        try:
            report_operation(f"{command[0]} started")
            result = subprocess.run(
                [sys.executable, str(self.executable), *command],
                text=True,
                capture_output=True,
                check=False,
                timeout=180,
            )
            return_code = result.returncode
            output_lines = [line.strip() for line in f"{result.stdout}\n{result.stderr}".splitlines() if line.strip()]
            summary = " | ".join(output_lines[-4:]) or f"{command[0]} finished"
            if result.returncode == 0:
                if command[0] == "query-box-reset-reason":
                    if result.stderr.strip() or len(result.stdout.encode("utf-8")) > 16_384:
                        raise CliError("query-box-reset-reason returned an invalid result envelope")
                    json_lines = [line for line in result.stdout.splitlines() if line.strip()]
                    if len(json_lines) != 1:
                        raise CliError("query-box-reset-reason did not return exactly one JSON result")
                    try:
                        parsed_result = json.loads(json_lines[0])
                    except json.JSONDecodeError as error:
                        raise CliError("query-box-reset-reason returned invalid JSON") from error
                    structured_result = validate_qidi_box_public_result(parsed_result)
                    asserted = structured_result["reset_flags"]["asserted"]
                    asserted_text = ", ".join(asserted) if asserted else "none"
                    summary = (
                        f"QIDI Box reset reason: {structured_result['reason']}; "
                        f"RCC_CSR {structured_result['reset_flags']['raw_hex']} "
                        f"({asserted_text}); "
                        "flags were not cleared and the result may be stale"
                    )
                status = "succeeded"
                report_operation(summary)
            else:
                report_operation(f"{command[0]} failed: {summary}")
        except subprocess.TimeoutExpired:
            status = "timed_out"
            summary = "command timed out"
            report_operation(f"{command[0]} failed: {summary}")
        except CliError as error:
            status = "failed"
            summary = str(error)
            if return_code == 0:
                return_code = 1
            report_operation(f"{command[0]} failed: {summary}")
        except OSError as error:
            summary = str(error)
            report_operation(f"{command[0]} failed: {summary}")
        except Exception as error:
            summary = f"unexpected error: {error}"
            report_operation(f"{command[0]} failed: {summary}")
        finally:
            self.complete_operation(operation_id, status, summary, return_code, structured_result)
            self.command_lock.release()

    def handle_message(self, message: Any) -> None:
        if not isinstance(message, dict):
            return
        request_id = message.get("id")
        if request_id in self.setup_request_ids and "error" in message:
            error = message.get("error")
            detail = error.get("message") if isinstance(error, dict) else str(error)
            raise OSError(f"Moonraker rejected agent setup: {detail}")
        method = message.get("method")
        if method == "notify_status_update":
            params = message.get("params")
            if isinstance(params, list) and params:
                self.update_print_state(params[0])
            return
        if method == MOONRAKER_OPERATION_STATUS_METHOD:
            params = message.get("params")
            operation_id = None
            if isinstance(params, dict) and "operation_id" in params:
                candidate = params.get("operation_id")
                if not isinstance(candidate, str) or not candidate.strip() or len(candidate) > 128:
                    self.respond(request_id, error="operation_id must be a non-empty string of at most 128 characters")
                    return
                operation_id = candidate
            self.respond(request_id, self.operation_status(operation_id))
            return
        if method not in MOONRAKER_AGENT_METHODS:
            return
        command_name = MOONRAKER_AGENT_METHODS[method][0]
        if command_name in {"apply", "capture"}:
            print_state = fresh_moonraker_print_state(self.config)
            if print_state not in MOONRAKER_CONFIG_MUTATION_STATES:
                detail = f"{command_name} blocked while fresh printer state is {print_state}"
                self.respond(request_id, error=detail)
                self.report(detail)
                return
        if not self.command_lock.acquire(blocking=False):
            detail = "another Klippee command is already running"
            self.respond(request_id, error=detail)
            self.report(detail)
            return
        operation = self.begin_operation(method)
        try:
            worker = threading.Thread(target=self.run_cli, args=(method, operation["id"]), daemon=True)
            worker.start()
        except Exception as error:
            detail = f"could not start {command_name}: {error}"
            self.complete_operation(operation["id"], "failed", detail)
            self.command_lock.release()
            self.respond(request_id, error=detail)
            self.report(detail)
            return
        self.respond(
            request_id,
            {"accepted": True, "command": command_name, "operation_id": operation["id"]},
        )

    def receive_message(self, connection: socket.socket, pending: bytes) -> tuple[dict[str, Any], bytes]:
        while True:
            # The bounded buffer raises OSError on an unterminated stream so
            # run_forever's reconnect loop replaces the connection.
            raw, pending = read_etx_frame(connection.recv, pending, MAX_DIAGNOSTIC_SNAPSHOT_BYTES)
            try:
                message = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError) as error:
                print(f"klippee-agent: ignored invalid Moonraker message: {error}", flush=True)
                continue
            if isinstance(message, dict):
                return message, pending

    def wait_for_response(
        self,
        connection: socket.socket,
        request_id: int,
        pending: bytes,
        update_print_state: bool = False,
    ) -> bytes:
        while True:
            message, pending = self.receive_message(connection, pending)
            if message.get("id") != request_id:
                self.handle_message(message)
                continue
            if "error" in message:
                error = message.get("error")
                detail = error.get("message") if isinstance(error, dict) else str(error)
                raise OSError(f"Moonraker rejected agent setup: {detail}")
            if update_print_state:
                self.update_print_state(message.get("result"))
            return pending

    def setup_request(
        self,
        connection: socket.socket,
        pending: bytes,
        method: str,
        params: dict[str, Any],
        update_print_state: bool = False,
    ) -> bytes:
        request_id = self.allocate_request_id()
        self.setup_request_ids.add(request_id)
        self.send(method, params, request_id)
        return self.wait_for_response(connection, request_id, pending, update_print_state)

    def initialize_connection(self, connection: socket.socket) -> bytes:
        pending = b""
        self.setup_request_ids.clear()
        pending = self.setup_request(
            connection,
            pending,
            "server.connection.identify",
            {
                "client_name": "klippee",
                "version": CLI_VERSION,
                "type": "agent",
                "url": "https://klippee.xyz",
            },
        )
        for method in MOONRAKER_KLIPPER_REMOTE_METHODS:
            pending = self.setup_request(
                connection,
                pending,
                "connection.register_remote_method",
                {"method_name": method},
            )
        pending = self.setup_request(
            connection,
            pending,
            "printer.objects.subscribe",
            {"objects": {"print_stats": ["state"]}},
            update_print_state=True,
        )
        return pending

    def connected_loop(self) -> None:
        connection = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        connection.connect(str(self.socket_path))
        self.connection = connection
        try:
            pending = self.initialize_connection(connection)
            self.report("Moonraker agent connected")
            while True:
                message, pending = self.receive_message(connection, pending)
                self.handle_message(message)
        finally:
            self.connection = None
            connection.close()

    def run_forever(self) -> None:
        while True:
            try:
                self.connected_loop()
            except OSError as error:
                print(f"klippee-agent: Moonraker unavailable at {self.socket_path}: {error}; retrying", flush=True)
                time.sleep(5)


def cmd_moonraker_agent(args: list[str]) -> int:
    if args:
        raise CliError("moonraker-agent does not accept arguments")
    config = load_config()
    if config.client_mode != "printer":
        raise CliError("moonraker-agent is only available in printer mode")
    MoonrakerAgent(config, moonraker_socket_path(config), Path(sys.argv[0]).resolve()).run_forever()
    return 0


def cmd_install_moonraker(args: list[str]) -> int:
    if args:
        raise CliError("install-moonraker does not accept arguments")
    config = load_config()
    if config.client_mode != "printer":
        raise CliError("install-moonraker is only available in printer mode")
    systemctl = systemctl_command()
    socket_path = moonraker_socket_path(config)
    if not socket_path.exists():
        raise CliError(
            f"Moonraker socket not found: {socket_path}\n"
            "set KLIPPEE_MOONRAKER_SOCKET to the correct moonraker.sock path and retry"
        )
    printer_config = config.config_dir / "printer.cfg"
    if not printer_config.is_file():
        raise CliError(f"printer.cfg not found in {config.config_dir}")

    macros_path = config.config_dir / "klippee-macros.cfg"
    if macros_path.exists() and MOONRAKER_MACRO_MARKER not in macros_path.read_text(encoding="utf-8", errors="replace"):
        raise CliError(f"refusing to overwrite unmanaged macro file: {macros_path}")
    write_atomic_text(
        macros_path,
        moonraker_macros(not config_has_section(config, "respond", {"klippee-macros.cfg"})),
    )

    printer_text = printer_config.read_text(encoding="utf-8")
    include_pattern = re.compile(r"^\s*\[include\s+klippee-macros\.cfg\]\s*(?:#.*)?$", re.IGNORECASE | re.MULTILINE)
    backup: Path | None = None
    if include_pattern.search(printer_text) is None:
        backup = backup_config_dir(config)
        separator = "" if not printer_text or printer_text.endswith("\n") else "\n"
        write_atomic_text(printer_config, f"{printer_text}{separator}\n[include klippee-macros.cfg]\n")

    executable = Path(sys.argv[0]).resolve()
    unit = moonraker_agent_unit_path()
    unit_content = (
        "[Unit]\n"
        f"{MOONRAKER_AGENT_UNIT_MARKER}\n"
        "After=network-online.target\n\n"
        "[Service]\n"
        "Type=simple\n"
        f"ExecStart={systemd_quote(sys.executable)} {systemd_quote(executable)} moonraker-agent\n"
        f"Environment={systemd_quote(f'KLIPPEE_MOONRAKER_SOCKET={socket_path}')}\n"
        f"Environment={systemd_quote(f'KLIPPEE_STATE_DIR={state_dir()}')}\n"
        "Restart=on-failure\n"
        "RestartSec=5\n\n"
        "[Install]\n"
        "WantedBy=default.target\n"
    )
    write_atomic_text(unit, unit_content)
    try:
        subprocess.run([*systemctl, "--user", "daemon-reload"], check=True)
        subprocess.run([*systemctl, "--user", "enable", unit.name], check=True)
        subprocess.run([*systemctl, "--user", "restart", unit.name], check=True)
    except subprocess.CalledProcessError as error:
        raise CliError(f"could not enable {unit.name} with systemd") from error

    print(f"klippee: installed Moonraker agent service at {unit}")
    print(f"klippee: installed Mainsail/Fluidd macros at {macros_path}")
    if backup is not None:
        print(f"klippee: previous printer config backed up to {backup}")
    print("klippee: restart Klipper once to load KLIPPEE_CHECK, KLIPPEE_CAPTURE, and KLIPPEE_APPLY")
    print("klippee: the integration will never restart Klipper automatically")
    return 0


def cmd_install_timer(_args: list[str]) -> int:
    config = load_config()
    if config.client_mode == "desktop":
        raise CliError("install-timer is only available in printer mode")
    systemctl = systemctl_command()
    executable = Path(sys.argv[0]).resolve()
    unit_dir = home_dir() / ".config" / "systemd" / "user"
    write_atomic_text(
        unit_dir / "klippee-sync.service",
        "[Unit]\nDescription=Klippee printer config sync\n\n"
        "[Service]\nType=oneshot\n"
        f"ExecStart={systemd_quote(executable)} check\n",
    )
    write_atomic_text(
        unit_dir / "klippee-sync.timer",
        "[Unit]\nDescription=Run Klippee printer config sync\n\n"
        "[Timer]\nOnBootSec=2min\nOnUnitActiveSec=10min\nPersistent=true\n\n"
        "[Install]\nWantedBy=timers.target\n",
    )
    try:
        subprocess.run([*systemctl, "--user", "daemon-reload"], check=True)
        subprocess.run([*systemctl, "--user", "enable", "--now", "klippee-sync.timer"], check=True)
    except subprocess.CalledProcessError as error:
        raise CliError("could not enable klippee-sync.timer with systemd") from error
    print("klippee: read-only status timer installed")
    return 0


def trusted_artifact_base_url(environment_name: str, insecure_flag: str, purpose: str) -> str:
    """Return an explicitly trusted artifact origin, never workspace state."""
    base_url = os.environ.get(environment_name, OFFICIAL_UPGRADE_BASE_URL).rstrip("/")
    parsed = urllib.parse.urlparse(base_url)
    insecure_loopback = (
        parsed.scheme == "http"
        and parsed.hostname in {"127.0.0.1", "::1", "localhost"}
        and os.environ.get(insecure_flag) == "1"
    )
    if (
        (parsed.scheme != "https" and not insecure_loopback)
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.query
        or parsed.fragment
    ):
        raise CliError(
            f"{purpose} source must be a trusted HTTPS origin; "
            f"use {environment_name} only for an explicitly trusted mirror"
        )
    return base_url
