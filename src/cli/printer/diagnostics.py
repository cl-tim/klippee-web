def default_diagnostic_log(config: Config) -> Path:
    configured = os.environ.get("KLIPPEE_LOG_PATH")
    candidates = [
        Path(configured).expanduser() if configured else None,
        config.config_dir.parent / "logs" / "klippy.log",
        home_dir() / "printer_data" / "logs" / "klippy.log",
        home_dir() / "klipper_logs" / "klippy.log",
        Path("/tmp/klippy.log"),
    ]
    for candidate in candidates:
        if candidate is not None and candidate.is_file():
            return candidate
    searched = ", ".join(str(candidate) for candidate in candidates if candidate is not None)
    raise CliError(
        "could not find klippy.log; pass its path to 'klippee upload-diagnostics' "
        f"or set KLIPPEE_LOG_PATH (searched: {searched})"
    )


def diagnostic_json(payload: Any) -> bytes:
    return (json.dumps(payload, indent=2, sort_keys=True) + "\n").encode("utf-8")


def moonraker_result(payload: Any) -> Any:
    if isinstance(payload, dict) and "result" in payload:
        return payload["result"]
    return payload


def diagnostic_object_query(objects: list[str]) -> str:
    return "/printer/objects/query?" + "&".join(urllib.parse.quote(name, safe="") for name in objects)


def read_etx_frame(receive_chunk: Any, pending: bytes, max_buffer: int) -> tuple[bytes, bytes]:
    """Read one non-empty ETX-delimited frame, returning (frame, remainder).

    Raises OSError when the peer closes the connection or streams more than
    ``max_buffer`` bytes without a frame terminator, so long-lived callers can
    treat both as a connection failure and reconnect.
    """
    while True:
        while ETX not in pending:
            chunk = receive_chunk(65536)
            if not chunk:
                raise OSError("Moonraker closed the connection")
            pending += chunk
            if len(pending) > max_buffer:
                raise OSError("Moonraker sent an unterminated frame beyond the buffer limit")
        frame, pending = pending.split(ETX, 1)
        if frame:
            return frame, pending


def moonraker_rpc(config: Config, method: str, params: dict[str, Any] | None = None) -> Any:
    path = moonraker_socket_path(config)
    if not hasattr(socket, "AF_UNIX") or not path.is_socket():
        return {}
    connection = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    request_id = 1
    deadline = time.monotonic() + 2.0

    def receive_chunk(size: int) -> bytes:
        remaining = deadline - time.monotonic()
        if remaining <= 0.0:
            raise OSError("Moonraker response deadline exceeded")
        connection.settimeout(remaining)
        return connection.recv(size)

    try:
        connection.settimeout(max(0.001, deadline - time.monotonic()))
        connection.connect(str(path))
        request = {
            "jsonrpc": "2.0",
            "method": method,
            "id": request_id,
        }
        if params:
            request["params"] = params
        connection.sendall(json.dumps(request, separators=(",", ":")).encode("utf-8") + ETX)
        pending = b""
        while True:
            raw, pending = read_etx_frame(receive_chunk, pending, MAX_DIAGNOSTIC_SNAPSHOT_BYTES)
            payload = json.loads(raw.decode("utf-8"))
            if not isinstance(payload, dict) or payload.get("id") != request_id:
                # Moonraker UDS connections may interleave notifications and
                # unrelated responses. Only the response to this exact query
                # may authorize a configuration mutation.
                continue
            if "error" in payload or "result" not in payload:
                return {}
            return {"result": payload["result"]}
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return {}
    finally:
        connection.close()


def fresh_moonraker_print_state(config: Config) -> str:
    """Return a freshly queried, recognized inactive state or ``unknown``.

    The Moonraker agent's long-lived connection carries subscriptions and may
    already have unread frames buffered by its event loop. Use a separate,
    bounded Unix-socket request here so a safety decision never consumes those
    frames or relies on the observational subscription cache.
    """
    payload = moonraker_rpc(
        config,
        "printer.objects.query",
        {"objects": {"print_stats": ["state"]}},
    )
    result = moonraker_result(payload)
    status = result.get("status") if isinstance(result, dict) else None
    print_stats = status.get("print_stats") if isinstance(status, dict) else None
    state = print_stats.get("state") if isinstance(print_stats, dict) else None
    normalized = state.strip().lower() if isinstance(state, str) else ""
    if normalized in MOONRAKER_CONFIG_MUTATION_STATES or normalized in {"printing", "paused"}:
        return normalized
    return "unknown"


def fresh_qidi_box_query_config(config: Config) -> str:
    """Return mcu_box1's configured serial path after a fresh shutdown check."""
    payload = moonraker_rpc(
        config,
        "printer.objects.query",
        {
            "objects": {
                "webhooks": ["state", "state_message"],
                "configfile": ["settings"],
            }
        },
    )
    result = moonraker_result(payload)
    status = result.get("status") if isinstance(result, dict) else None
    webhooks = status.get("webhooks") if isinstance(status, dict) else None
    state = webhooks.get("state") if isinstance(webhooks, dict) else None
    normalized_state = state.strip().lower() if isinstance(state, str) else "unknown"
    if normalized_state != "shutdown":
        raise CliError(
            "Box reset-reason query requires a fresh Moonraker Klipper state of shutdown "
            f"(got {normalized_state or 'unknown'})"
        )
    configfile = status.get("configfile") if isinstance(status, dict) else None
    settings = configfile.get("settings") if isinstance(configfile, dict) else None
    box_mcu = settings.get("mcu mcu_box1") if isinstance(settings, dict) else None
    if not isinstance(box_mcu, dict):
        raise CliError("Moonraker did not return structured settings for [mcu mcu_box1]")
    serial_path = box_mcu.get("serial")
    if not isinstance(serial_path, str) or not serial_path.strip():
        raise CliError("Moonraker did not return mcu_box1's configured serial path")
    if box_mcu.get("restart_method") != "command":
        raise CliError("mcu_box1 does not use the expected command restart method")
    return serial_path.strip()


def validate_qidi_box_usb_identity(by_id_name: str, identity: dict[str, str]) -> str:
    match = QIDI_BOX_BY_ID.fullmatch(by_id_name)
    if match is None:
        raise CliError("mcu_box1 is not configured with the supported QIDI Box 1.1.1 USB by-id endpoint")
    expected_serial = match.group(1)
    expected = {
        "vendor_id": "1d50",
        "product_id": "614e",
        "manufacturer": "Klipper",
        "product": "QIDI_BOX_V1_1.1.1",
        "serial": expected_serial,
    }
    for key, expected_value in expected.items():
        actual = identity.get(key, "")
        if actual != expected_value:
            raise CliError(
                f"mcu_box1 USB identity mismatch for {key}: expected {expected_value!r}, got {actual!r}"
            )
    return expected_serial


def resolve_qidi_box_endpoint(
    configured_serial: str,
    by_id_root: Path = Path("/dev/serial/by-id"),
    tty_root: Path = Path("/sys/class/tty"),
) -> dict[str, str]:
    configured = Path(configured_serial)
    if configured.parent != by_id_root or configured.name != configured_serial.rsplit("/", 1)[-1]:
        raise CliError("mcu_box1 serial must be a direct /dev/serial/by-id endpoint")
    if not configured.is_symlink():
        raise CliError(f"mcu_box1 configured serial is not a USB by-id symlink: {configured}")
    try:
        resolved = configured.resolve(strict=True)
        endpoint_stat = resolved.stat()
    except OSError as error:
        raise CliError(f"mcu_box1 USB endpoint is unavailable: {configured}") from error
    if resolved.parent != Path("/dev") or re.fullmatch(r"ttyACM[0-9]{1,4}", resolved.name) is None:
        raise CliError(f"mcu_box1 USB by-id path resolved to an unexpected endpoint: {resolved}")
    if not stat.S_ISCHR(endpoint_stat.st_mode):
        raise CliError(f"mcu_box1 USB endpoint is not a character device: {resolved}")
    try:
        tty_device = (tty_root / resolved.name / "device").resolve(strict=True)
    except OSError as error:
        raise CliError(f"could not resolve sysfs identity for {resolved}") from error
    usb_device = None
    for candidate in (tty_device,) + tuple(tty_device.parents):
        if USB_TOPOLOGY_PATH.fullmatch(candidate.name):
            usb_device = candidate
            break
    if usb_device is None:
        raise CliError(f"could not locate the USB device backing {resolved}")
    identity = {
        "vendor_id": diagnostic_system_text(usb_device / "idVendor", 16),
        "product_id": diagnostic_system_text(usb_device / "idProduct", 16),
        "manufacturer": diagnostic_system_text(usb_device / "manufacturer", 256),
        "product": diagnostic_system_text(usb_device / "product", 256),
        "serial": diagnostic_system_text(usb_device / "serial", 256),
    }
    validate_qidi_box_usb_identity(configured.name, identity)
    try:
        stable_resolution = configured.resolve(strict=True)
    except OSError as error:
        raise CliError("mcu_box1 USB endpoint disappeared during identity validation") from error
    if stable_resolution != resolved:
        raise CliError("mcu_box1 USB endpoint changed during identity validation")
    return {
        "configured": configured.as_posix(),
        "resolved": resolved.as_posix(),
        "vendor_id": identity["vendor_id"],
        "product_id": identity["product_id"],
        "manufacturer": identity["manufacturer"],
        "product": identity["product"],
        "serial": identity["serial"],
    }


def tty_live_process_owners(
    resolved_endpoint: Path,
    excluded_pids: set[int] | None = None,
    proc_root: Path = Path("/proc"),
) -> list[dict[str, Any]]:
    """Find live, non-deleted file descriptors for the current tty device."""
    excluded = excluded_pids or set()
    try:
        target_stat = resolved_endpoint.stat()
    except OSError as error:
        raise CliError(f"could not inspect mcu_box1 USB endpoint: {resolved_endpoint}") from error
    if not stat.S_ISCHR(target_stat.st_mode):
        raise CliError(f"mcu_box1 USB endpoint is not a character device: {resolved_endpoint}")
    if not proc_root.is_dir():
        raise CliError("/proc is required to verify exclusive access to the QIDI Box tty")
    owners = []
    try:
        processes = list(proc_root.iterdir())
    except OSError as error:
        raise CliError("could not inspect /proc for QIDI Box tty owners") from error
    for process in processes:
        if not process.name.isdigit():
            continue
        pid = int(process.name)
        if pid in excluded:
            continue
        try:
            descriptors = list((process / "fd").iterdir())
        except (FileNotFoundError, PermissionError, ProcessLookupError):
            continue
        except OSError:
            continue
        for descriptor in descriptors:
            try:
                link_target = os.readlink(str(descriptor))
                descriptor_stat = descriptor.stat()
            except (FileNotFoundError, PermissionError, ProcessLookupError, OSError):
                continue
            if link_target.endswith(" (deleted)"):
                # A Klippy process may retain the dead tty from the disconnect;
                # it cannot exchange bytes with the newly enumerated tty.
                continue
            if not stat.S_ISCHR(descriptor_stat.st_mode) or descriptor_stat.st_rdev != target_stat.st_rdev:
                continue
            command = diagnostic_system_text(process / "comm", 128) or "unknown"
            owners.append({"pid": pid, "command": command})
            break
    return sorted(owners, key=lambda owner: owner["pid"])


def require_unowned_qidi_box_tty(endpoint: dict[str, str], excluded_pids: set[int] | None = None) -> None:
    owners = tty_live_process_owners(Path(endpoint["resolved"]), excluded_pids)
    if owners:
        details = ", ".join(f"{owner['pid']} ({owner['command']})" for owner in owners)
        raise CliError(f"refusing to share the QIDI Box tty with live process(es): {details}")


@contextlib.contextmanager
def qidi_box_query_lock() -> Iterable[None]:
    if os.name != "posix":
        raise CliError("Box reset-reason query requires a Linux printer host")
    import fcntl

    directory = state_dir()
    directory.mkdir(parents=True, exist_ok=True)
    lock_path = directory / "query-box-reset-reason.lock"
    flags = os.O_CREAT | os.O_RDWR | getattr(os, "O_CLOEXEC", 0) | getattr(os, "O_NOFOLLOW", 0)
    try:
        descriptor = os.open(str(lock_path), flags, 0o600)
    except OSError as error:
        raise CliError("could not open the Box reset-reason query lock") from error
    try:
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            raise CliError("another Box reset-reason query is already running") from error
        yield
    finally:
        os.close(descriptor)


def validate_qidi_box_runtime_dictionary(message_parser: Any, expected_hash: str = QIDI_BOX_DICTIONARY_SHA256) -> dict[str, str]:
    version, _build_versions = message_parser.get_version_info()
    constants = message_parser.get_constants()
    mcu = constants.get("MCU") if isinstance(constants, dict) else None
    raw_dictionary = message_parser.get_raw_data_dictionary()
    if isinstance(raw_dictionary, str):
        raw_dictionary = raw_dictionary.encode("utf-8")
    if not isinstance(raw_dictionary, (bytes, bytearray)):
        raise CliError("QIDI Box returned an invalid runtime command dictionary")
    try:
        dictionary_payload = json.loads(bytes(raw_dictionary).decode("utf-8"))
        canonical_dictionary = json.dumps(
            dictionary_payload,
            separators=(",", ":"),
            sort_keys=True,
        ).encode("utf-8")
    except (UnicodeDecodeError, json.JSONDecodeError, TypeError) as error:
        raise CliError("QIDI Box returned an invalid runtime command dictionary") from error
    dictionary_hash = hashlib.sha256(canonical_dictionary).hexdigest()
    if version != QIDI_BOX_FIRMWARE_VERSION or mcu != QIDI_BOX_FIRMWARE_MCU:
        raise CliError(f"unsupported QIDI Box firmware identity: version={version!r}, mcu={mcu!r}")
    if dictionary_hash != expected_hash:
        raise CliError(
            "QIDI Box reports firmware 1.1.1, but its canonical runtime command contract "
            "does not match the analyzed 1.1.1 firmware"
        )
    messages = set(message_parser.get_messages())
    if (89, "command", QIDI_BOX_QUERY_COMMAND) not in messages:
        raise CliError("QIDI Box runtime dictionary has an unexpected reset-reason command")
    if (-2, "response", QIDI_BOX_QUERY_RESPONSE) not in messages:
        raise CliError("QIDI Box runtime dictionary has an unexpected reset-reason response")
    if (12, "command", QIDI_BOX_DEBUG_READ_COMMAND) not in messages:
        raise CliError("QIDI Box runtime dictionary has an unexpected debug-read command")
    if (-30, "response", QIDI_BOX_DEBUG_RESULT_RESPONSE) not in messages:
        raise CliError("QIDI Box runtime dictionary has an unexpected debug-read response")
    return {
        "version": version,
        "mcu": mcu,
        "dictionary_sha256": dictionary_hash,
    }


def decode_qidi_box_rcc_csr(raw_value: Any) -> dict[str, Any]:
    if isinstance(raw_value, bool) or not isinstance(raw_value, int) or not 0 <= raw_value <= 0xFFFFFFFF:
        raise CliError("QIDI Box returned an invalid RCC_CSR value")
    return {
        "register": "RCC_CSR",
        "address": f"0x{QIDI_BOX_RCC_CSR_ADDRESS:08X}",
        "raw": raw_value,
        "raw_hex": f"0x{raw_value:08X}",
        "asserted": [name for name, mask in QIDI_BOX_RESET_FLAG_MASKS if raw_value & mask],
    }


def query_qidi_box_reset_reason_session(
    serial_reader: Any,
    klipper_reactor: Any,
    expected_dictionary_hash: str = QIDI_BOX_DICTIONARY_SHA256,
) -> dict[str, Any]:
    message_parser = serial_reader.get_msgparser()
    firmware = validate_qidi_box_runtime_dictionary(message_parser, expected_dictionary_hash)
    command_queue = serial_reader.get_default_command_queue()

    # Read the sticky reset flags before reset_reason_get. This address and
    # width are fixed and firmware-gated; callers cannot use this path as an
    # arbitrary MCU memory reader. Reading RCC_CSR has no read-to-clear side
    # effect, and this session never writes RMVF.
    csr_command = message_parser.create_command(
        f"debug_read order={QIDI_BOX_RCC_CSR_ORDER} addr=0x{QIDI_BOX_RCC_CSR_ADDRESS:08X}"
    )
    csr_completion = klipper_reactor.completion()
    def complete_csr(response: dict[str, Any]) -> None:
        klipper_reactor.async_complete(csr_completion, response)

    serial_reader.register_response(complete_csr, "debug_result")
    try:
        serial_reader.raw_send_wait_ack(csr_command, 0, 0, command_queue)
        csr_response = csr_completion.wait(klipper_reactor.monotonic() + 1.0)
    finally:
        serial_reader.register_response(None, "debug_result")
    if not isinstance(csr_response, dict):
        raise CliError("QIDI Box returned no RCC_CSR debug-read response")
    rcc_csr = csr_response.get("val")
    decode_qidi_box_rcc_csr(rcc_csr)

    command = message_parser.create_command(
        f"reset_reason_get oid={QIDI_BOX_QUERY_OID}"
    )
    completion = klipper_reactor.completion()
    def complete_reason(response: dict[str, Any]) -> None:
        klipper_reactor.async_complete(completion, response)

    serial_reader.register_response(complete_reason, "reset_reason_return", QIDI_BOX_QUERY_OID)
    try:
        serial_reader.raw_send_wait_ack(
            command,
            0,
            0,
            command_queue,
        )
        response = completion.wait(klipper_reactor.monotonic() + 1.0)
    finally:
        serial_reader.register_response(None, "reset_reason_return", QIDI_BOX_QUERY_OID)
    if not isinstance(response, dict) or response.get("oid") != QIDI_BOX_QUERY_OID:
        raise CliError("QIDI Box returned no matching reset-reason response")
    raw_reason = response.get("reason")
    if isinstance(raw_reason, bytes):
        try:
            reason = raw_reason.decode("ascii", errors="strict")
        except UnicodeDecodeError as error:
            raise CliError("QIDI Box returned a non-ASCII reset reason") from error
    elif isinstance(raw_reason, str):
        reason = raw_reason
    else:
        raise CliError("QIDI Box returned an invalid reset reason")
    if reason not in QIDI_BOX_RESET_REASONS:
        raise CliError(f"QIDI Box returned an unknown reset reason: {reason!r}")
    return {**firmware, "reason": reason, "rcc_csr": rcc_csr}


def _query_qidi_box_reset_reason_transport(configured_serial: str, klippy_dir_text: str) -> dict[str, Any]:
    """Run one exclusive identify/query session; never issue reset or clocksync."""
    endpoint = resolve_qidi_box_endpoint(configured_serial)
    require_unowned_qidi_box_tty(endpoint)
    klippy_dir = Path(klippy_dir_text).resolve()
    expected_klippy_dir = (home_dir() / "klipper" / "klippy").resolve()
    if klippy_dir != expected_klippy_dir or not (klippy_dir / "serialhdl.py").is_file():
        raise CliError("refusing to load Klipper transport code from an unexpected path")
    sys.path.insert(0, str(klippy_dir))
    try:
        import reactor as klipper_reactor_module
        import serial as pyserial
        import serialhdl
    finally:
        try:
            sys.path.remove(str(klippy_dir))
        except ValueError:
            pass

    reactor_instance = klipper_reactor_module.Reactor()
    serial_reader = serialhdl.SerialReader(reactor_instance, warn_prefix="mcu_box1: ")
    outcome: dict[str, Any] = {}
    failures: list[Exception] = []

    def perform_query(_eventtime: float) -> float:
        serial_port = None
        try:
            require_unowned_qidi_box_tty(endpoint)
            serial_port = pyserial.Serial(
                baudrate=250000,
                timeout=0,
                write_timeout=1,
                exclusive=True,
                rtscts=False,
                dsrdtr=False,
            )
            serial_port.port = endpoint["resolved"]
            # Set stable asserted states before open. They are not toggled after
            # open, and the baud remains 250000 (never the 1200-baud boot hook).
            serial_port.rts = True
            serial_port.dtr = True
            serial_port.open()
            import fcntl as tty_fcntl
            import termios

            tty_fcntl.ioctl(serial_port.fileno(), termios.TIOCEXCL)
            if getattr(serial_port, "exclusive", None) is not True:
                raise CliError("QIDI Box tty did not retain exclusive-open mode")
            opened_stat = os.fstat(serial_port.fileno())
            current_stat = Path(endpoint["resolved"]).stat()
            if opened_stat.st_rdev != current_stat.st_rdev:
                raise CliError("QIDI Box tty changed while it was being opened")
            current_endpoint = resolve_qidi_box_endpoint(configured_serial)
            if current_endpoint != endpoint:
                raise CliError("QIDI Box USB identity changed while it was being opened")
            require_unowned_qidi_box_tty(endpoint, {os.getpid()})
            outcome["preconditions"] = dict(QIDI_BOX_TRANSPORT_PRECONDITIONS)
            # _start_session performs only the protocol identify exchange. It
            # deliberately bypasses connect_uart(), its bootloader probe, and
            # console.py's clocksync traffic.
            session_started = serial_reader._start_session(serial_port)
            if session_started is False:
                raise CliError("QIDI Box did not return a runtime command dictionary")
            serial_port = None  # SerialReader now owns and closes the handle.
            outcome.update(query_qidi_box_reset_reason_session(serial_reader, reactor_instance))
            outcome["endpoint"] = endpoint
        except Exception as error:
            failures.append(error)
        finally:
            try:
                serial_reader.disconnect()
            except Exception as error:
                if not failures:
                    failures.append(error)
            if serial_port is not None:
                try:
                    serial_port.close()
                except Exception:
                    pass
            reactor_instance.end()
        return reactor_instance.NEVER

    reactor_instance.register_callback(perform_query)
    try:
        reactor_instance.run()
    finally:
        reactor_instance.finalize()
    if failures:
        error = failures[0]
        if isinstance(error, CliError):
            raise error
        raise CliError(f"QIDI Box transport query failed: {error}") from error
    return outcome


def qidi_box_klipper_runtime() -> tuple[Path, Path]:
    interpreter = (home_dir() / "klippy-env" / "bin" / "python").resolve()
    klippy_dir = (home_dir() / "klipper" / "klippy").resolve()
    if not interpreter.is_file() or not os.access(str(interpreter), os.X_OK):
        raise CliError(f"Klipper Python interpreter not found: {interpreter}")
    if not (klippy_dir / "serialhdl.py").is_file() or not (klippy_dir / "reactor.py").is_file():
        raise CliError(f"Klipper Python transport modules not found: {klippy_dir}")
    return interpreter, klippy_dir


def run_qidi_box_reset_reason_transport(configured_serial: str) -> dict[str, Any]:
    interpreter, klippy_dir = qidi_box_klipper_runtime()
    module_path = Path(__file__).resolve()
    child_environment = {
        "HOME": str(home_dir()),
        "PATH": "/usr/bin:/bin",
        "PYTHONNOUSERSITE": "1",
    }
    try:
        process = subprocess.run(
            [
                str(interpreter),
                "-I",
                "-c",
                QIDI_BOX_TRANSPORT_BOOTSTRAP,
                str(module_path),
                configured_serial,
                str(klippy_dir),
            ],
            capture_output=True,
            check=False,
            text=True,
            timeout=8,
            env=child_environment,
        )
    except subprocess.TimeoutExpired as error:
        raise CliError("QIDI Box reset-reason transport query timed out without resetting the MCU") from error
    except OSError as error:
        raise CliError(f"could not start the bounded QIDI Box transport query: {error}") from error
    stdout = process.stdout.strip()
    if process.returncode != 0:
        detail_lines = [line.strip() for line in process.stderr.splitlines() if line.strip()]
        detail = detail_lines[-1][:500] if detail_lines else f"exit status {process.returncode}"
        raise CliError(f"QIDI Box reset-reason transport query failed: {detail}")
    if len(stdout.encode("utf-8")) > 16_384 or len(stdout.splitlines()) != 1:
        raise CliError("QIDI Box transport returned an invalid result envelope")
    try:
        result = json.loads(stdout)
    except json.JSONDecodeError as error:
        raise CliError("QIDI Box transport returned invalid JSON") from error
    if not isinstance(result, dict):
        raise CliError("QIDI Box transport returned an invalid result")
    return result


def build_qidi_box_reset_reason_result(
    transport: dict[str, Any],
    endpoint: dict[str, str],
) -> dict[str, Any]:
    reason = transport.get("reason")
    if reason not in QIDI_BOX_RESET_REASONS:
        raise CliError("QIDI Box transport result did not contain an allowlisted reset reason")
    reset_flags = decode_qidi_box_rcc_csr(transport.get("rcc_csr"))
    validated_firmware = {
        "version": transport.get("version"),
        "mcu": transport.get("mcu"),
        "dictionary_sha256": transport.get("dictionary_sha256"),
    }
    if validated_firmware != {
        **QIDI_BOX_FIRMWARE_IDENTITY,
        "dictionary_sha256": QIDI_BOX_DICTIONARY_SHA256,
    }:
        raise CliError("QIDI Box transport result did not preserve the validated firmware identity")
    if transport.get("endpoint") != endpoint:
        raise CliError("QIDI Box endpoint identity changed during the transport query")
    if transport.get("preconditions") != QIDI_BOX_TRANSPORT_PRECONDITIONS:
        raise CliError("QIDI Box transport did not preserve its exclusive-access proofs")
    return {
        "schema": QIDI_BOX_QUERY_SCHEMA,
        "target_mcu": "mcu_box1",
        "reason": reason,
        "reset_flags": reset_flags,
        "queried_at": dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "firmware": dict(QIDI_BOX_FIRMWARE_IDENTITY),
        "endpoint": endpoint,
        "query": {name: dict(contract) for name, contract in QIDI_BOX_QUERY_CONTRACT.items()},
        "preconditions": dict(QIDI_BOX_PRECONDITIONS),
        "safety": dict(QIDI_BOX_SAFETY_CLAIMS),
        "caveat": QIDI_BOX_QUERY_CAVEAT,
    }


def validate_qidi_box_public_result(result: Any) -> dict[str, Any]:
    if not isinstance(result, dict) or set(result) != {
        "schema",
        "target_mcu",
        "reason",
        "reset_flags",
        "queried_at",
        "firmware",
        "endpoint",
        "query",
        "preconditions",
        "safety",
        "caveat",
    }:
        raise CliError("query-box-reset-reason returned an invalid result schema")
    if result.get("schema") != QIDI_BOX_QUERY_SCHEMA or result.get("target_mcu") != "mcu_box1":
        raise CliError("query-box-reset-reason returned an unexpected schema or MCU")
    if result.get("reason") not in QIDI_BOX_RESET_REASONS:
        raise CliError("query-box-reset-reason returned an unknown reset reason")
    reset_flags = result.get("reset_flags")
    if not isinstance(reset_flags, dict) or set(reset_flags) != {
        "register",
        "address",
        "raw",
        "raw_hex",
        "asserted",
    }:
        raise CliError("query-box-reset-reason returned invalid raw reset flags")
    if reset_flags != decode_qidi_box_rcc_csr(reset_flags.get("raw")):
        raise CliError("query-box-reset-reason returned inconsistent raw reset flags")
    queried_at = result.get("queried_at")
    if not isinstance(queried_at, str) or re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z", queried_at) is None:
        raise CliError("query-box-reset-reason returned an invalid timestamp")
    if result.get("firmware") != QIDI_BOX_FIRMWARE_IDENTITY:
        raise CliError("query-box-reset-reason returned an unexpected firmware identity")
    endpoint = result.get("endpoint")
    if not isinstance(endpoint, dict) or set(endpoint) != {
        "configured",
        "resolved",
        "vendor_id",
        "product_id",
        "manufacturer",
        "product",
        "serial",
    }:
        raise CliError("query-box-reset-reason returned an invalid endpoint identity")
    configured = endpoint.get("configured")
    if (
        not isinstance(configured, str)
        or Path(configured).parent != Path("/dev/serial/by-id")
        or Path(configured).as_posix() != configured
    ):
        raise CliError("query-box-reset-reason returned an invalid configured endpoint")
    validate_qidi_box_usb_identity(Path(configured).name, {
        key: value if isinstance(value, str) else ""
        for key, value in endpoint.items()
        if key in {"vendor_id", "product_id", "manufacturer", "product", "serial"}
    })
    resolved = endpoint.get("resolved")
    if not isinstance(resolved, str) or re.fullmatch(r"/dev/ttyACM[0-9]{1,4}", resolved) is None:
        raise CliError("query-box-reset-reason returned an invalid resolved endpoint")
    if result.get("query") != QIDI_BOX_QUERY_CONTRACT:
        raise CliError("query-box-reset-reason returned an unexpected query contract")
    if result.get("preconditions") != QIDI_BOX_PRECONDITIONS:
        raise CliError("query-box-reset-reason returned incomplete safety preconditions")
    if result.get("safety") != QIDI_BOX_SAFETY_CLAIMS:
        raise CliError("query-box-reset-reason returned unsafe or incomplete safety claims")
    if result.get("caveat") != QIDI_BOX_QUERY_CAVEAT:
        raise CliError("query-box-reset-reason returned an unexpected evidence caveat")
    return result


def cmd_query_box_reset_reason(args: list[str]) -> int:
    if args:
        raise CliError("query-box-reset-reason does not accept arguments")
    config = load_config()
    if config.client_mode != "printer":
        raise CliError("query-box-reset-reason is only available in printer mode")
    with qidi_box_query_lock():
        configured_serial = fresh_qidi_box_query_config(config)
        endpoint = resolve_qidi_box_endpoint(configured_serial)
        require_unowned_qidi_box_tty(endpoint)
        transport = run_qidi_box_reset_reason_transport(configured_serial)
        # Re-query Moonraker and the by-id mapping after the transport. A state
        # change or re-enumeration makes the evidence ambiguous, so fail closed.
        if fresh_qidi_box_query_config(config) != configured_serial:
            raise CliError("mcu_box1 configuration changed during the reset-reason query")
        if resolve_qidi_box_endpoint(configured_serial) != endpoint:
            raise CliError("mcu_box1 USB endpoint changed during the reset-reason query")
        result = validate_qidi_box_public_result(build_qidi_box_reset_reason_result(transport, endpoint))
    print(json.dumps(result, separators=(",", ":"), sort_keys=True))
    return 0


def diagnostic_moonraker_request(
    config: Config,
    http_path: str,
    rpc_method: str,
    rpc_params: dict[str, Any] | None = None,
) -> Any:
    return moonraker_json(http_path) or moonraker_rpc(config, rpc_method, rpc_params)


def select_diagnostic_object_names(object_names: Any) -> list[str]:
    if not isinstance(object_names, list):
        return []
    base_objects = {
        "configfile",
        "display_status",
        "heaters",
        "print_stats",
        "system_stats",
        "toolhead",
        "virtual_sdcard",
        "webhooks",
    }
    prefixes = (
        "bed_mesh",
        "fan",
        "filament_",
        "heater",
        "mcu",
        "probe",
        "temperature_",
        "tmc",
    )
    return sorted({
        name
        for name in object_names
        if isinstance(name, str) and (name in base_objects or name.startswith(prefixes))
    })


def build_safe_save_variables_diagnostic(payload: Any) -> dict[str, Any]:
    result = moonraker_result(payload)
    status = result.get("status") if isinstance(result, dict) else None
    save_variables = status.get("save_variables") if isinstance(status, dict) else None
    variables = save_variables.get("variables") if isinstance(save_variables, dict) else None
    if not isinstance(variables, dict):
        raise CliError("Moonraker returned an invalid save_variables diagnostic snapshot")

    selected: dict[str, Any] = {}
    for name, value in variables.items():
        if not isinstance(name, str):
            continue
        if name in QIDI_BOX_BOOLEAN_DIAGNOSTIC_VARIABLES:
            if isinstance(value, bool) or (isinstance(value, int) and not isinstance(value, bool) and value in {0, 1}):
                selected[name] = value
        elif name in QIDI_BOX_INTEGER_DIAGNOSTIC_VARIABLES:
            if isinstance(value, int) and not isinstance(value, bool) and -128 <= value <= 128:
                selected[name] = value
        elif QIDI_BOX_SLOT_DIAGNOSTIC_VARIABLE.fullmatch(name):
            if isinstance(value, int) and not isinstance(value, bool) and -128 <= value <= 128:
                selected[name] = value
        elif name in {"last_load_slot", "slot_sync"}:
            if isinstance(value, str) and QIDI_BOX_SLOT_NAME.fullmatch(value):
                selected[name] = value
        elif name == "retry_step":
            if value is None or (isinstance(value, str) and QIDI_BOX_RETRY_STEP.fullmatch(value)):
                selected[name] = value
    return {
        "schema": "klippee-safe-save-variables/v1",
        "variables": dict(sorted(selected.items())),
        "omitted_variable_count": max(0, len(variables) - len(selected)),
    }


def collect_moonraker_diagnostics(config: Config) -> tuple[list[tuple[str, bytes, str]], list[str]]:
    artifacts: list[tuple[str, bytes, str]] = []
    warnings: list[str] = []
    server = diagnostic_moonraker_request(config, "/server/info", "server.info")
    if not server:
        return artifacts, ["Moonraker API was unavailable; runtime snapshots were not collected."]

    endpoints = [
        ("snapshots/server-info.json", server, "moonraker-snapshot"),
        (
            "snapshots/printer-info.json",
            diagnostic_moonraker_request(config, "/printer/info", "printer.info"),
            "moonraker-snapshot",
        ),
        (
            "snapshots/temperature-store.json",
            diagnostic_moonraker_request(config, "/server/temperature_store", "server.temperature_store"),
            "moonraker-snapshot",
        ),
        (
            "snapshots/gcode-store.json",
            diagnostic_moonraker_request(
                config,
                "/server/gcode_store?count=1000",
                "server.gcode_store",
                {"count": 1000},
            ),
            "moonraker-snapshot",
        ),
        (
            "snapshots/job-history.json",
            diagnostic_moonraker_request(
                config,
                "/server/history/list?limit=20&order=desc",
                "server.history.list",
                {"limit": 20, "order": "desc"},
            ),
            "moonraker-snapshot",
        ),
        (
            "snapshots/system-info.json",
            diagnostic_moonraker_request(config, "/machine/system_info", "machine.system_info"),
            "system-snapshot",
        ),
        (
            "snapshots/process-stats.json",
            diagnostic_moonraker_request(config, "/machine/proc_stats", "machine.proc_stats"),
            "system-snapshot",
        ),
    ]
    objects_payload = diagnostic_moonraker_request(
        config,
        "/printer/objects/list",
        "printer.objects.list",
    )
    endpoints.append(("snapshots/printer-objects-list.json", objects_payload, "moonraker-snapshot"))
    available = moonraker_result(objects_payload)
    object_names = available.get("objects") if isinstance(available, dict) else None
    selected = select_diagnostic_object_names(object_names)
    if selected:
        endpoints.append((
            "snapshots/printer-objects.json",
            diagnostic_moonraker_request(
                config,
                diagnostic_object_query(selected),
                "printer.objects.query",
                {"objects": {name: None for name in selected}},
            ),
            "moonraker-snapshot",
        ))
    if isinstance(object_names, list) and "save_variables" in object_names:
        save_variables_payload = diagnostic_moonraker_request(
            config,
            diagnostic_object_query(["save_variables"]),
            "printer.objects.query",
            {"objects": {"save_variables": None}},
        )
        if save_variables_payload:
            try:
                safe_save_variables = build_safe_save_variables_diagnostic(save_variables_payload)
            except CliError as error:
                warnings.append(f"snapshots/save-variables.json was unavailable: {error}")
            else:
                endpoints.append((
                    "snapshots/save-variables.json",
                    safe_save_variables,
                    "moonraker-snapshot",
                ))

    for name, payload, kind in endpoints:
        if not payload:
            warnings.append(f"{name} was unavailable.")
            continue
        artifacts.append((name, diagnostic_json(payload), kind))
    return artifacts, warnings


def collect_command_diagnostic(command: list[str]) -> tuple[bytes | None, bool]:
    with tempfile.TemporaryFile() as output:
        try:
            result = subprocess.run(
                command,
                stdout=output,
                stderr=subprocess.DEVNULL,
                check=False,
                timeout=8,
            )
        except (OSError, subprocess.SubprocessError):
            return None, False
        size = output.tell()
        if result.returncode != 0 or size <= 0:
            return None, False
        truncated = size > MAX_DIAGNOSTIC_COMMAND_BYTES
        output.seek(max(0, size - MAX_DIAGNOSTIC_COMMAND_BYTES))
        content = output.read()
        if truncated:
            first_line = content.find(b"\n")
            if first_line >= 0:
                content = content[first_line + 1:]
        return content if content.strip() else None, truncated


def collect_persistent_usb_diagnostics(
    directory: Path = Path("/var/lib/hlab-usb-events"),
) -> tuple[list[tuple[str, bytes, str, bool]], list[str]]:
    """Read only the two bounded hlab USB logs; no credentials or serial IDs."""
    artifacts: list[tuple[str, bytes, str, bool]] = []
    warnings: list[str] = []
    if not directory.exists():
        return artifacts, warnings
    if any(path.is_symlink() for path in [directory, *directory.parents]):
        return [], ["Persistent USB evidence directory is symlinked; collection skipped."]
    for filename, archive_name in (
        ("events.jsonl.1", "logs/usb-events.previous.log"),
        ("events.jsonl", "logs/usb-events.log"),
    ):
        source = directory / filename
        try:
            if not source.exists():
                continue
            if source.is_symlink() or not source.is_file():
                warnings.append("Persistent USB evidence is not a regular file; collection skipped.")
                continue
            with source.open("rb") as stream:
                size = os.fstat(stream.fileno()).st_size
                limit = 256 * 1024
                truncated = size > limit
                stream.seek(max(0, size - limit))
                if truncated:
                    stream.readline(limit)
                content = stream.read(limit)
            if content.strip():
                artifacts.append((archive_name, content, "usb-events", truncated))
        except OSError:
            warnings.append("Persistent USB evidence was unreadable; collection skipped.")
    return artifacts, warnings


def collect_journal_diagnostics() -> tuple[list[tuple[str, bytes, str, bool]], list[str]]:
    journalctl = resolve_program("journalctl")
    if journalctl is None:
        return [], ["journalctl was unavailable; service and kernel excerpts were not collected."]
    commands = [
        (
            "logs/services-journal.log",
            [journalctl, "--no-pager", "--output=short-iso", "--lines=2000", "-u", "klipper", "-u", "moonraker"],
        ),
        (
            "logs/user-services-journal.log",
            [journalctl, "--user", "--no-pager", "--output=short-iso", "--lines=2000", "-u", "klipper", "-u", "moonraker"],
        ),
        (
            "logs/kernel-journal.log",
            [journalctl, "--dmesg", "--no-pager", "--output=short-iso", "--lines=1500"],
        ),
    ]
    artifacts: list[tuple[str, bytes, str, bool]] = []
    for name, command in commands:
        content, truncated = collect_command_diagnostic(command)
        if content:
            artifacts.append((name, content, "journal", truncated))
    if not artifacts:
        return [], ["No readable Klipper, Moonraker, or kernel journal excerpts were found."]
    return artifacts, []


def diagnostic_log_entry(
    source: Path,
    archive_name: str,
    maximum_bytes: int,
) -> tuple[dict[str, Any], int, int]:
    try:
        source_size = source.stat().st_size
    except OSError as error:
        raise CliError(f"could not read diagnostic log {source}: {error}") from error
    if source_size <= 0:
        raise CliError(f"diagnostic log is empty: {source}")
    truncated = source_size > maximum_bytes and source.suffix.lower() != ".gz"
    stored_size = min(source_size, maximum_bytes) if truncated else source_size
    return {
        "archiveName": archive_name,
        "kind": "klippy-log" if "klippy" in source.name.lower() else "moonraker-log",
        "originalSizeBytes": source_size,
        "source": source,
        "storedSizeBytes": stored_size,
        "truncated": truncated,
    }, source_size, stored_size


def write_log_to_bundle(archive: zipfile.ZipFile, artifact: dict[str, Any]) -> None:
    source = artifact["source"]
    archive_name = artifact["archiveName"]
    with archive.open(archive_name, "w") as output_file:
        with source.open("rb") as input_file:
            if artifact["truncated"]:
                input_file.seek(artifact["originalSizeBytes"] - artifact["storedSizeBytes"])
                input_file.readline()
            shutil.copyfileobj(input_file, output_file, length=1024 * 1024)


def prepare_diagnostic_bundle(
    config: Config,
    source: Path,
) -> tuple[Path, str, int, bool, int, list[str]]:
    handle = tempfile.NamedTemporaryFile(prefix="klippee-diagnostic-", suffix=".zip", delete=False)
    bundle = Path(handle.name)
    handle.close()
    artifacts: list[dict[str, Any]] = []
    warnings: list[str] = []
    original_size = 0
    any_truncated = False

    primary_name = "logs/klippy.log.gz" if source.suffix.lower() == ".gz" else "logs/klippy.log"
    primary, source_size, _ = diagnostic_log_entry(source, primary_name, MAX_DIAGNOSTIC_SOURCE_BYTES)
    artifacts.append(primary)
    original_size += source_size
    any_truncated = primary["truncated"]

    moonraker_log = source.parent / "moonraker.log"
    if moonraker_log.is_file() and moonraker_log.resolve() != source.resolve():
        supporting, support_size, _ = diagnostic_log_entry(
            moonraker_log,
            "logs/moonraker.log",
            MAX_DIAGNOSTIC_SUPPORT_LOG_BYTES,
        )
        artifacts.append(supporting)
        original_size += support_size
        any_truncated = any_truncated or supporting["truncated"]
    else:
        warnings.append("moonraker.log was not found beside the Klippy log.")

    moonraker_artifacts, moonraker_warnings = collect_moonraker_diagnostics(config)
    warnings.extend(moonraker_warnings)
    journal_artifacts, journal_warnings = collect_journal_diagnostics()
    warnings.extend(journal_warnings)
    usb_artifacts, usb_warnings = collect_persistent_usb_diagnostics()
    warnings.extend(usb_warnings)
    host_info = diagnostic_json({
        **collect_host_info(config),
        "generatedAt": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "pythonVersion": platform.python_version(),
    })
    host_scheduling = diagnostic_json(collect_host_scheduling_info())
    usb_serial_topology = diagnostic_json(collect_usb_serial_topology())
    memory_artifacts = [
        ("snapshots/host-info.json", host_info, "system-snapshot", False),
        ("snapshots/host-scheduling.json", host_scheduling, "system-snapshot", False),
        ("snapshots/usb-serial-topology.json", usb_serial_topology, "system-snapshot", False),
        *[(name, content, kind, False) for name, content, kind in moonraker_artifacts],
        *journal_artifacts,
        *usb_artifacts,
    ]
    for _, content, _, truncated in memory_artifacts:
        original_size += len(content)
        any_truncated = any_truncated or truncated

    generated_at = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    file_name = f"klippee-diagnostics-{generated_at.replace(':', '').replace('-', '')}.zip"
    try:
        with zipfile.ZipFile(
            str(bundle),
            mode="w",
            compression=zipfile.ZIP_DEFLATED,
            compresslevel=6,
            allowZip64=False,
        ) as archive:
            manifest_artifacts: list[dict[str, Any]] = []
            for artifact in artifacts:
                write_log_to_bundle(archive, artifact)
                manifest_artifacts.append({
                    key: artifact[key]
                    for key in ("archiveName", "kind", "originalSizeBytes", "storedSizeBytes", "truncated")
                })
            for name, content, kind, truncated in memory_artifacts:
                archive.writestr(name, content)
                manifest_artifacts.append({
                    "archiveName": name,
                    "kind": kind,
                    "originalSizeBytes": len(content),
                    "storedSizeBytes": len(content),
                    "truncated": truncated,
                })
            archive.writestr("manifest.json", diagnostic_json({
                "artifacts": manifest_artifacts,
                "client": {
                    "mode": config.client_mode,
                    "repositoryId": config.repository_id,
                    "version": CLI_VERSION,
                },
                "collectionWarnings": warnings,
                "generatedAt": generated_at,
                "schema": "https://klippee.xyz/schemas/diagnostic-bundle-v2.json",
                "schemaVersion": DIAGNOSTIC_BUNDLE_VERSION,
            }))
        if bundle.stat().st_size > MAX_DIAGNOSTIC_UPLOAD_BYTES:
            raise CliError("compressed diagnostic bundle exceeds the 16 MiB upload limit")
        return bundle, file_name, original_size, any_truncated, len(artifacts) + len(memory_artifacts), warnings
    except Exception:
        unlink_if_exists(bundle)
        raise


def cmd_upload_diagnostics(args: list[str]) -> int:
    if len(args) > 1:
        raise CliError("upload-diagnostics accepts at most one log path")
    config = load_config()
    if config.client_mode != "printer":
        raise CliError("upload-diagnostics is only available in printer mode")
    source = Path(args[0]).expanduser() if args else default_diagnostic_log(config)
    if not source.is_file():
        raise CliError(f"diagnostic log not found: {source}")

    upload, file_name, original_size, truncated, artifact_count, warnings = prepare_diagnostic_bundle(config, source)
    url = f"{config.base_url}/api/sync/repos/{config.repository_id}/diagnostics"
    print(f"klippee: preparing {source}")
    if truncated:
        print("klippee: one or more diagnostic sources were truncated to their newest useful data")
    print(f"klippee: collected {artifact_count} diagnostic artifacts")
    for warning in warnings:
        print(f"klippee: warning: {warning}")
    try:
        status, body = run_curl(
            url,
            method="POST",
            headers=[
                "Content-Type: application/zip",
                f"X-Klippee-Log-Name: {file_name}",
                f"X-Klippee-Original-Size: {original_size}",
                f"X-Klippee-Truncated: {1 if truncated else 0}",
            ],
            data_path=upload,
            token=config.token,
            failure_message=f"could not upload diagnostics to {url}",
        )
        raw = body.decode("utf-8", errors="replace")
        if not 200 <= status < 300:
            detail = raw.strip()
            raise CliError(f"diagnostic upload failed with HTTP {status}{f': {detail}' if detail else ''}")
        try:
            payload = json.loads(raw)
        except json.JSONDecodeError as error:
            raise CliError("diagnostic upload returned invalid JSON") from error
        diagnostics_url = payload.get("url") if isinstance(payload, dict) else None
        if not isinstance(diagnostics_url, str) or not diagnostics_url:
            raise CliError("diagnostic upload response did not include its private URL")
        print("klippee: diagnostic bundle uploaded privately for 48 hours")
        print(f"klippee: open {diagnostics_url}")
        print("klippee: DIAGNOSTIC UPLOAD SUCCESSFUL")
        return 0
    finally:
        unlink_if_exists(upload)
