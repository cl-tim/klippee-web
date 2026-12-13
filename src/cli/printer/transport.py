def curl_authorization_config(token: str) -> str:
    """Pass the bearer token through curl's stdin config, not the process list."""
    if "\r" in token or "\n" in token:
        raise CliError("sync token contains an invalid line break")
    escaped = token.replace("\\", "\\\\").replace('"', '\\"')
    return f'header = "Authorization: Bearer {escaped}"\n'


def run_curl(
    url: str,
    *,
    method: str = "GET",
    headers: Iterable[str] = (),
    data_path: Path | None = None,
    token: str | None = None,
    max_bytes: int | None = None,
    failure_message: str | None = None,
) -> tuple[int, bytes]:
    """Run curl with the shared transport-hardening flags and return (status, body).

    ``--disable`` always comes first so user curl configuration files are
    ignored; the bearer token still travels over the explicit ``--config -``
    stdin channel, which curl reads after ``--disable``, keeping it off the
    process list.
    """
    curl = require_program("curl")
    request_protocol = f"={urllib.parse.urlparse(url).scheme}"
    response_handle = tempfile.NamedTemporaryFile(prefix="klippee-response-", delete=False)
    response_path = Path(response_handle.name)
    response_handle.close()
    command = [curl, "--disable"]
    stdin_config = ""
    if token is not None:
        command.extend(["--config", "-"])
        stdin_config = curl_authorization_config(token)
    command.extend([
        "--silent",
        "--show-error",
        "--proto",
        request_protocol,
        "--proto-redir",
        request_protocol,
        "--max-redirs",
        "0",
        "-o",
        str(response_path),
        "-w",
        "%{http_code}",
    ])
    if max_bytes is not None:
        command.extend(["--max-filesize", str(max_bytes)])
    if method != "GET":
        command.extend(["-X", method])
    for header in headers:
        command.extend(["-H", header])
    if data_path is not None:
        command.extend(["--data-binary", f"@{data_path}"])
    command.append(url)
    try:
        result = subprocess.run(
            command,
            input=stdin_config,
            text=True,
            capture_output=True,
            check=False,
        )
        if result.returncode != 0:
            prefix = failure_message or f"could not reach {url}"
            detail = result.stderr.strip()
            raise CliError(f"{prefix}{f': {detail}' if detail else ''}")
        try:
            status = int(result.stdout.strip()[-3:])
        except ValueError as error:
            raise CliError(f"invalid HTTP status returned for {url}") from error
        return status, response_path.read_bytes()
    finally:
        unlink_if_exists(response_path)


def api_call(
    config: Config,
    path: str,
    *,
    method: str = "GET",
    payload: Any | None = None,
    parse_json: bool = False,
) -> Any:
    url = f"{config.base_url}{path}"
    payload_path: Path | None = None
    try:
        headers: list[str] = []
        if payload is not None:
            payload_handle = tempfile.NamedTemporaryFile(
                mode="w",
                prefix="klippee-payload-",
                suffix=".json",
                encoding="utf-8",
                delete=False,
            )
            payload_path = Path(payload_handle.name)
            with payload_handle:
                json.dump(payload, payload_handle, separators=(",", ":"))
            headers.append("Content-Type: application/json")
        status, body = run_curl(
            url,
            method=method,
            headers=headers,
            data_path=payload_path,
            token=config.token,
        )
        raw = body.decode("utf-8", errors="replace")
        if not 200 <= status < 300:
            error_payload: Any = None
            try:
                error_payload = json.loads(raw)
            except json.JSONDecodeError:
                pass
            detail_lines = raw.splitlines()
            if isinstance(error_payload, dict) and isinstance(error_payload.get("error"), str):
                detail_lines = [str(error_payload["error"])]
            details = "\n".join(f"  {line}" for line in detail_lines)
            suffix = f"\n{details}" if details else ""
            raise ApiError(status, error_payload, f"server returned HTTP {status} for {url}{suffix}")
        if parse_json:
            try:
                return json.loads(raw)
            except json.JSONDecodeError as error:
                raise CliError(f"server returned invalid JSON for {url}") from error
        return raw
    finally:
        if payload_path is not None:
            unlink_if_exists(payload_path)
