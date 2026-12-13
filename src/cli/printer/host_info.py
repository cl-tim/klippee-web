def os_name() -> str:
    release = Path("/etc/os-release")
    if not release.is_file():
        return platform.platform()
    for line in release.read_text(encoding="utf-8", errors="replace").splitlines():
        if line.startswith("PRETTY_NAME="):
            raw = line.partition("=")[2]
            try:
                parsed = shlex.split(raw, posix=True)
            except ValueError:
                return raw.strip("\"'")
            return parsed[0] if parsed else ""
    return platform.platform()


def collect_host_info(config: Config | None = None) -> dict[str, str]:
    if config is None:
        printer = moonraker_json("/printer/info")
        server = moonraker_json("/server/info")
    else:
        printer = diagnostic_moonraker_request(config, "/printer/info", "printer.info")
        server = diagnostic_moonraker_request(config, "/server/info", "server.info")
    return {
        "os": os_name(),
        "kernel": platform.release(),
        "arch": platform.machine(),
        "hostname": socket.gethostname(),
        "cliVersion": CLI_VERSION,
        "klipperVersion": nested_string(printer, "software_version"),
        "klippyState": nested_string(printer, "state"),
        "moonrakerVersion": nested_string(server, "moonraker_version"),
    }


def diagnostic_system_text(path: Path, maximum: int = 4096) -> str:
    try:
        return path.read_text(encoding="utf-8", errors="replace").strip()[:maximum]
    except OSError:
        return ""


def diagnostic_service_scheduling(name: str) -> dict[str, str]:
    result = {
        "name": name,
        "activeState": "",
        "cpuAffinity": "",
        "cpuAllowedList": "",
    }
    systemctl = resolve_program("systemctl")
    if systemctl is None:
        return result
    try:
        query = subprocess.run(
            [
                systemctl,
                "show",
                name,
                "--property=ActiveState",
                "--property=MainPID",
                "--property=CPUAffinity",
            ],
            capture_output=True,
            check=False,
            text=True,
            timeout=3,
        )
    except (OSError, subprocess.SubprocessError):
        return result
    values = {}
    for line in query.stdout.splitlines():
        key, separator, value = line.partition("=")
        if separator:
            values[key] = value.strip()
    result["activeState"] = values.get("ActiveState", "")
    result["cpuAffinity"] = values.get("CPUAffinity", "")
    main_pid = values.get("MainPID", "")
    if main_pid.isdigit() and main_pid != "0":
        status = diagnostic_system_text(Path("/proc") / main_pid / "status", 128 * 1024)
        for line in status.splitlines():
            if line.startswith("Cpus_allowed_list:"):
                result["cpuAllowedList"] = line.partition(":")[2].strip()
                break
    return result


def diagnostic_service_state(name: str) -> str:
    systemctl = resolve_program("systemctl")
    if systemctl is None:
        return ""
    try:
        result = subprocess.run(
            [systemctl, "is-active", name],
            capture_output=True,
            check=False,
            text=True,
            timeout=3,
        )
    except (OSError, subprocess.SubprocessError):
        return ""
    return result.stdout.strip()[:80]


def collect_host_scheduling_info() -> dict[str, Any]:
    governors = {}
    cpufreq = Path("/sys/devices/system/cpu/cpufreq")
    if cpufreq.is_dir():
        for policy in sorted(cpufreq.glob("policy*"))[:64]:
            governor = diagnostic_system_text(policy / "scaling_governor", 80)
            if governor:
                governors[policy.name] = governor

    serial_irqs = []
    tty_root = Path("/sys/class/tty")
    if tty_root.is_dir():
        for tty in sorted(tty_root.iterdir(), key=lambda path: path.name)[:256]:
            raw_irq = diagnostic_system_text(tty / "device" / "irq", 32)
            if not raw_irq.isdigit():
                continue
            irq = int(raw_irq)
            if irq < 0:
                continue
            serial_irqs.append({
                "device": tty.name,
                "irq": irq,
                "requestedCpuList": diagnostic_system_text(
                    Path("/proc/irq") / str(irq) / "smp_affinity_list",
                    256,
                ),
                "effectiveCpuList": diagnostic_system_text(
                    Path("/proc/irq") / str(irq) / "effective_affinity_list",
                    256,
                ),
            })
            if len(serial_irqs) >= 64:
                break

    return {
        "onlineCpus": diagnostic_system_text(Path("/sys/devices/system/cpu/online"), 256),
        "governors": governors,
        "serialIrqs": serial_irqs,
        "services": [
            diagnostic_service_scheduling(name)
            for name in ("klipper", "moonraker", "nginx", "crowsnest")
        ],
        "irqbalanceState": diagnostic_service_state("irqbalance.service"),
        "ondemandState": diagnostic_service_state("ondemand.service"),
    }


def collect_usb_serial_topology(
    by_id_root: Path = Path("/dev/serial/by-id"),
    tty_root: Path = Path("/sys/class/tty"),
) -> dict[str, Any]:
    """Capture a bounded map from stable serial names to kernel USB paths.

    Klipper records configured ``/dev/serial/by-id`` names while the kernel
    reports disconnects as topology paths such as ``2-1.2.1.2``. Keeping both
    in a private diagnostic bundle lets the analyzer correlate those records
    without a later SSH session. Only USB serial symlinks and small, fixed
    sysfs identity attributes are read.
    """
    devices = []
    if not by_id_root.is_dir() or not tty_root.is_dir():
        return {"devices": devices}
    try:
        entries = sorted(by_id_root.iterdir(), key=lambda path: path.name)[:64]
    except OSError:
        return {"devices": devices}
    for entry in entries:
        if not entry.is_symlink() or len(entry.name) > 240:
            continue
        try:
            tty_name = entry.resolve(strict=True).name
        except OSError:
            continue
        if not USB_SERIAL_TTY.fullmatch(tty_name):
            continue
        try:
            tty_device = (tty_root / tty_name / "device").resolve(strict=True)
        except OSError:
            continue
        usb_device = None
        for candidate in (tty_device,) + tuple(tty_device.parents):
            if USB_TOPOLOGY_PATH.fullmatch(candidate.name):
                usb_device = candidate
                break
        if usb_device is None:
            continue
        devices.append({
            "byId": f"/dev/serial/by-id/{entry.name}",
            "manufacturer": diagnostic_system_text(usb_device / "manufacturer", 256),
            "product": diagnostic_system_text(usb_device / "product", 256),
            "productId": diagnostic_system_text(usb_device / "idProduct", 16),
            "serial": diagnostic_system_text(usb_device / "serial", 256),
            "tty": f"/dev/{tty_name}",
            "usbPath": usb_device.name,
            "vendorId": diagnostic_system_text(usb_device / "idVendor", 16),
        })
    return {"devices": devices}


def report_host_info(config: Config) -> None:
    if config.client_mode == "desktop":
        return
    try:
        api_call(
            config,
            f"/api/sync/repos/{config.repository_id}/host-info",
            method="POST",
            payload={"hostInfo": collect_host_info(config)},
            parse_json=True,
        )
    except CliError as error:
        eprint("klippee: warning: could not report host info")
        for line in str(error).splitlines():
            eprint(f"klippee:   {line}")
    except Exception as error:
        eprint(f"klippee: warning: could not report host info: {error}")
