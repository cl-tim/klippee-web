def valid_relative_path(relative: str) -> bool:
    path = PurePosixPath(relative.replace("\\", "/"))
    return not path.is_absolute() and bool(path.parts) and ".." not in path.parts


def safe_config_path(relative: str) -> bool:
    normalized = relative.replace("\\", "/")
    if not valid_relative_path(normalized) or not normalized.lower().endswith(".cfg"):
        return False
    parts = PurePosixPath(normalized.lower()).parts
    if any(part.startswith(".") for part in parts):
        return False
    basename = parts[-1]
    if basename in SENSITIVE_NAMES or SAVE_CONFIG_SNAPSHOT.fullmatch(basename):
        return False
    return SENSITIVE_STEM.search(basename) is None


def safe_capture_target(root: Path, relative: str) -> bool:
    """Reject sensitive config names anywhere in a captured file's link chain.

    External symlinked directories are supported for Klipper add-ons such as
    KAMP. Inspecting the link targets still lets those ordinary configs pass,
    while preventing a benign in-tree alias from hiding a secret or backup
    filename.
    """
    if not safe_config_path(relative):
        return False

    backup_directory_names = {"backup", "backups", "archive", "archives"}

    def safe_component(name: str) -> bool:
        if name in {"", ".", ".."}:
            return True
        normalized = name.lower()
        if normalized.startswith("."):
            return False
        if normalized in backup_directory_names:
            return False
        if SENSITIVE_STEM.search(normalized) or SAVE_CONFIG_SNAPSHOT.fullmatch(normalized):
            return False
        if normalized.endswith(".cfg") and not safe_config_path(normalized):
            return False
        return True

    pending = list(PurePosixPath(relative.replace("\\", "/")).parts)
    current = root.resolve()
    followed_links = 0
    while pending:
        part = pending.pop(0)
        if part in {"", "."}:
            continue
        if part == "..":
            current = current.parent
            continue
        if not safe_component(part):
            return False
        candidate = current / part
        if not path_is_link(candidate):
            current = candidate
            continue
        followed_links += 1
        if followed_links > 40:
            return False
        try:
            target_text = os.readlink(str(candidate))
        except OSError:
            return False
        target = Path(target_text)
        if any(not safe_component(component) for component in target.parts):
            return False
        if target.is_absolute():
            current = Path(target.anchor)
            pending = list(target.parts[1:]) + pending
        else:
            pending = list(target.parts) + pending
    try:
        resolved = (root / relative).resolve(strict=True)
        return resolved.is_file() and resolved.suffix.lower() == ".cfg" and safe_component(resolved.name)
    except OSError:
        return False


def config_path_collision_key(relative: str) -> str:
    return unicodedata.normalize("NFC", relative.replace("\\", "/")).casefold()


def all_config_files(root: Path) -> list[str]:
    if not root.is_dir():
        return []
    paths: list[str] = []
    for candidate in root.rglob("*.cfg"):
        if not candidate.is_file():
            continue
        if candidate.name.lower() == LOCAL_VARIABLES_NAME:
            continue
        relative = candidate.relative_to(root).as_posix()
        if ".klippee" in PurePosixPath(relative).parts:
            continue
        paths.append(relative)
    return sorted(set(paths))


def include_patterns(path: Path) -> Iterable[str]:
    try:
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return []
    patterns = []
    for line in lines:
        match = INCLUDE_LINE.match(line)
        if match is not None:
            patterns.append(match.group(1).strip())
    return patterns


def referenced_config_files(root: Path) -> list[str] | None:
    root = root.resolve()
    entrypoint = root / "printer.cfg"
    if not entrypoint.is_file():
        return None
    queued = ["printer.cfg"]
    seen: set[str] = set()
    reached: set[str] = set()
    while queued:
        relative = queued.pop(0)
        if relative in seen:
            continue
        seen.add(relative)
        path = root / relative
        if not path.is_file():
            continue
        reached.add(relative)
        for pattern in include_patterns(path):
            search = str(path.parent / pattern)
            for match_name in sorted(glob.glob(search)):
                match_path = Path(match_name)
                if not match_path.is_file():
                    continue
                try:
                    # Keep the path as Klipper sees it inside the config tree.
                    # KAMP is commonly installed as an in-tree symlink to a
                    # checkout elsewhere on disk; resolving that symlink would
                    # incorrectly make a valid include look out-of-tree.
                    match_absolute = Path(os.path.abspath(str(match_path)))
                    found = match_absolute.relative_to(root).as_posix()
                except ValueError:
                    continue
                if valid_relative_path(found) and found not in seen:
                    queued.append(found)
    return sorted(reached)


def config_files(root: Path) -> list[str]:
    referenced = referenced_config_files(root)
    candidates = referenced if referenced is not None else all_config_files(root)
    return [relative for relative in candidates if safe_capture_target(root, relative)]


def rejected_config_files(root: Path) -> list[str]:
    referenced = referenced_config_files(root)
    candidates = referenced if referenced is not None else all_config_files(root)
    rejected_targets = {
        relative for relative in candidates if not safe_capture_target(root, relative)
    }
    return sorted((set(all_config_files(root)) - set(config_files(root))) | rejected_targets)


def file_role(relative: str) -> str:
    lower = relative.lower()
    if lower == "printer.cfg":
        return "main"
    if "macro" in lower:
        return "macro"
    if "moonraker" in lower:
        return "moonraker"
    return "include"


def file_checksum(path: Path) -> str:
    # Always use the stdlib digest: an external `cksum` dependency made the
    # baseline format depend on PATH contents, so a PATH change between runs
    # spuriously reported every file as locally changed.
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    return f"sha256:{digest}:{path.stat().st_size}"
