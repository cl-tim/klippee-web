"""Native restore planning and verification, shared with the disposable spike."""
from contextlib import contextmanager
from copy import deepcopy
import csv
import hashlib
import json
import re
import os
import uuid
from pathlib import Path
from capture_core import FORMAT, COLLECTIONS, RUNTIME_ONLY, IDENTITY_KEYS, LEGACY_RESTORE_PREFIX, canonical_value, values, capture

if os.name == "nt":
    import msvcrt
else:
    import fcntl

PROFILE_FORMAT = "klippee-orca-profile/v1"
LIBRARY_FORMAT = "klippee-orca-library/v1"
RESTORE_LIMIT = 9_000_000
LOCAL_RESTORE_FORMAT = "klippee-orca-local-restore/v1"

PRIVATE_KEY = re.compile(r"password|passwd|secret|token|api_?key|access_?code|printhost|print_host|host_type|authorization|^(setting_id|base_id|user_id)$", re.I)


def comparison_keys(actual, wanted):
    # Captures deliberately omit connection/account options. Orca reinstates
    # native defaults on load; those absent fields are outside the saved setup.
    return {key for key in (set(actual) | set(wanted)) - IDENTITY_KEYS - RUNTIME_ONLY
            if key in wanted or not PRIVATE_KEY.search(key)}


def validate_restore(document, library_profiles=()):
    """Validate an untrusted exported JSON file before planning any disk writes."""
    if not isinstance(document, dict):
        raise ValueError("Choose an exported Klippee setup JSON file.")
    snapshot = document.get("snapshot")
    if not isinstance(snapshot, dict) or snapshot.get("format") not in (FORMAT, PROFILE_FORMAT):
        raise ValueError("Unsupported Klippee setup file.")
    individual = snapshot["format"] == PROFILE_FORMAT
    nodes = snapshot.get("nodes")
    selections = snapshot.get("selections")
    if not isinstance(nodes, dict) or not 1 <= len(nodes) <= (768 if library_profiles else 128) or not isinstance(selections, list) or not (len(selections) == 1 if individual else 3 <= len(selections) <= 34):
        raise ValueError("Invalid setup size or filament slots.")

    def settings(value):
        return isinstance(value, dict) and len(value) <= 4096 and all(isinstance(k, str) and isinstance(v, str) for k, v in value.items())

    # Validate parent shapes first so ancestry walking never follows an unchecked value.
    for node in nodes.values():
        if not isinstance(node, dict) or "parent" not in node or node["parent"] is not None and not isinstance(node["parent"], str):
            raise ValueError("Invalid preset parent.")
    for identity, node in nodes.items():
        if not isinstance(node, dict) or node.get("kind") not in COLLECTIONS or not isinstance(node.get("name"), str) or not 1 <= len(node["name"]) <= 512 or identity != node["kind"] + ":" + node["name"]:
            raise ValueError("Invalid preset identity.")
        if not settings(node.get("saved")) or not (node.get("source_json") is None or isinstance(node["source_json"], dict)):
            raise ValueError("Invalid preset settings.")
        if "user" in node and type(node["user"]) is not bool:
            raise ValueError("Invalid preset source.")
        parent = node["parent"]
        if parent is not None and (parent not in nodes or not isinstance(nodes[parent], dict) or nodes[parent].get("kind") != node["kind"]):
            raise ValueError("Missing preset parent.")
        if node["saved"].get("inherits", "") != (nodes[parent].get("name") if parent else ""):
            raise ValueError("Preset inheritance does not match its parent.")
        seen = {identity}
        while parent is not None:
            if parent not in nodes or parent in seen or not isinstance(nodes[parent], dict):
                raise ValueError("Missing or cyclic preset ancestry.")
            seen.add(parent)
            parent = nodes[parent].get("parent")
    reachable = set()
    for index, item in enumerate(selections):
        if not isinstance(item, dict) or not isinstance(item.get("node"), str) or item["node"] not in nodes or type(item.get("dirty")) is not bool:
            raise ValueError("Invalid selected preset.")
        node = nodes[item["node"]]
        kind = node["kind"] if individual else "machine" if index == 0 else "process" if index == 1 else "filament"
        slot = None if individual or index < 2 else index - 2
        if node["kind"] != kind or item.get("slot") != slot or isinstance(item.get("slot"), bool):
            raise ValueError("Invalid printer, process or filament order.")
        if not settings(item.get("effective")) or not settings(item.get("changes")) or not set(node["saved"]) <= set(item["effective"]):
            raise ValueError("Invalid captured edits.")
        if item["effective"].get("inherits", "") != node["saved"].get("inherits", ""):
            raise ValueError("Edited inheritance is unsupported.")
        if individual and (item["dirty"] or item["effective"] != node["saved"]):
            raise ValueError("Individual profiles must contain saved settings, without setup edits.")
        # Derive deltas ourselves; never trust file-provided import instructions.
        item["changes"] = {k: v for k, v in item["effective"].items() if k not in RUNTIME_ONLY and node["saved"].get(k) != v}
    for at in [item["node"] for item in selections] + list(library_profiles):
        if at not in nodes:
            raise ValueError("Missing preset from the library backup.")
        while at is not None and at not in reachable:
            reachable.add(at)
            at = nodes[at]["parent"]
    if reachable != set(nodes):
        raise ValueError("Setup contains unrelated presets.")
    return snapshot


def validate_library_backup(document):
    profiles = document.get("profiles")
    if not isinstance(profiles, list) or not 1 <= len(profiles) <= 768:
        raise ValueError("Invalid Orca profile library.")
    kinds = {}
    for profile in profiles:
        if not isinstance(profile, dict) or not isinstance(profile.get("node"), str) or type(profile.get("custom")) is not bool:
            raise ValueError("Invalid library profile.")
        if profile["node"] in kinds:
            raise ValueError("Duplicate library profile.")
        kinds[profile["node"]] = profile["custom"]
    current = validate_restore({"snapshot": document.get("current")})
    if current["format"] != FORMAT:
        raise ValueError("Invalid current setup in the library backup.")
    snapshot = validate_restore({"snapshot": {**current, "nodes": document.get("nodes")}}, kinds)
    if any(node != snapshot["nodes"][identity] for identity, node in current["nodes"].items()):
        raise ValueError("The library backup and its current setup disagree.")
    return {**snapshot, "format": LIBRARY_FORMAT, "profiles": kinds}


def preset_directory(bundle, storage, signed_in):
    root = next((p.parent for p in Path(storage).resolve().parents if p.name == "orca_plugins"), None)
    if root is None:
        raise ValueError("Could not locate Orca's preset directory.")
    users = root / "user"
    users_found = set()
    for kind, attribute in COLLECTIONS.items():
        collection = getattr(bundle, attribute)
        for index in range(collection.size()):
            preset = collection.preset(index)
            if not preset.file:
                continue
            try:
                relative = Path(preset.file).absolute().relative_to(users)
            except ValueError:
                continue
            if len(relative.parts) >= 3 and relative.parts[1] in {kind, "_local", "_subscribed"}:
                users_found.add(relative.parts[0])
    if not users_found:
        if signed_in:
            users_found = {p.name for p in users.iterdir() if p.is_dir() and p.name != "default"}
        else:
            users_found = {"default"}
    if len(users_found) != 1:
        raise ValueError("Could not identify the active Orca preset folder. Select a saved user preset and review again.")
    return checked_restore_path(root, users / users_found.pop())


def checked_restore_path(root, path):
    path = path.absolute()
    if not path.is_relative_to(root) or path.resolve() != path:
        raise ValueError("The Orca preset path points outside its normal location.")
    return path


def preset_filename(name):
    if (name in {".", ".."} or re.search(r"[/\\\x00-\x1f]", name)
            or os.name == "nt" and (re.search(r'[<>:"|?*]', name) or name.endswith((" ", "."))
                                    or re.fullmatch(r"CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]", name.split(".")[0], re.I))):
        raise ValueError("Orca cannot create a local preset named " + name + ".")
    return name + ".json"


def restore_targets(snapshot, loaded):
    """Use saved library settings and apply explicit setup edits to each named preset."""
    nodes = snapshot["nodes"]
    profiles = snapshot.get("profiles")
    selections = snapshot["selections"]
    roots = list(profiles) if profiles is not None else [item["node"] for item in selections]
    targets, ignored = {}, []

    def user_preset(identity):
        node = nodes[identity]
        preset = loaded.get(identity)
        if node["name"].startswith(LEGACY_RESTORE_PREFIX):
            return False
        if preset and (not preset.is_user() or getattr(preset, "is_external", False)):
            return False
        if "user" in node:
            return node["user"]
        if profiles is not None and identity in profiles:
            return profiles[identity]
        source = (node["source_json"] or {}).get("from")
        return preset is not None or isinstance(source, str) and source.lower() == "user"

    edits = {}
    for item in selections if profiles is None else []:
        identity = item["node"]
        if identity in edits and edits[identity] != item["effective"] and user_preset(identity):
            raise ValueError("This setup has conflicting edits to " + nodes[identity]["name"] + ". Restore its saved library profile instead.")
        edits[identity] = item["effective"]
    for identity in dict.fromkeys(roots):
        node = nodes[identity]
        if not user_preset(identity):
            ignored.append({"kind": node["kind"], "name": node["name"]})
            continue
        targets[identity] = edits.get(identity, node["saved"])
        # Recreate missing user parents. Existing parents outside the selected
        # targets keep their current files.
        parent = node["parent"]
        while parent and parent not in loaded and user_preset(parent):
            ancestor = nodes[parent]
            targets.setdefault(parent, ancestor["saved"])
            parent = ancestor["parent"]
    return targets, ignored


def keep_local_fields(document, original):
    for key, value in original.items():
        if PRIVATE_KEY.search(key):
            document[key] = value
        elif isinstance(value, dict):
            target = document.get(key, {})
            if isinstance(target, dict):
                keep_local_fields(target, value)
                if target:
                    document[key] = target


def read_preset_file(path):
    if not path.exists():
        return None
    if not path.is_file() or path.stat().st_size > RESTORE_LIMIT:
        raise ValueError("Could not read local preset " + path.stem + ".")
    return path.read_bytes()


def plan_local_restore(snapshot, bundle, storage, signed_in):
    user = preset_directory(bundle, storage, signed_in)
    loaded = {}
    dirty = set()
    for kind, attribute in COLLECTIONS.items():
        collection = getattr(bundle, attribute)
        for index in range(collection.size()):
            preset = collection.preset(index)
            loaded[kind + ":" + preset.name] = preset
        edited = collection.get_edited_preset()
        if edited.is_dirty:
            dirty.add(kind + ":" + edited.name)
    targets, ignored = restore_targets(snapshot, loaded)
    nodes = snapshot["nodes"]
    paths = {}
    for identity in targets:
        node = nodes[identity]
        filename = preset_filename(node["name"])
        directory = user / node["kind"]
        preset = loaded.get(identity)
        if preset and preset.file:
            path = Path(preset.file).absolute()
            if path.parent not in {directory, directory / "base"} or path.name != filename:
                raise ValueError("Orca's saved path does not match " + node["name"] + ".")
        else:
            # Orca loads custom roots from base/ before the ordinary directory.
            base = directory / "base" / filename
            path = base if base.exists() or not node["parent"] else directory / filename
            if (directory / filename).exists():
                path = directory / filename
        paths[identity] = checked_restore_path(user, path)

    changes = []
    claimed_paths = set()
    for identity, settings in targets.items():
        node, path = nodes[identity], paths[identity]
        path_key = os.path.normcase(str(path))
        if path_key in claimed_paths:
            raise ValueError("Multiple backed-up presets use the same local file.")
        claimed_paths.add(path_key)
        old = read_preset_file(path)
        original = json.loads(old.decode("utf-8").lstrip("\ufeff")) if old is not None else {}
        if not isinstance(original, dict) or original.get("name", node["name"]) != node["name"] or original.get("type", node["kind"]) != node["kind"]:
            raise ValueError("A different local preset already uses the file for " + node["name"] + ".")
        parent = node["parent"]
        parent_name = ""
        if parent:
            native_parent = loaded.get(parent)
            parent_path = paths.get(parent)
            if parent_path is None and native_parent and native_parent.file:
                parent_path = Path(native_parent.file).absolute()
            earlier_base = parent_path and path.parent == user / node["kind"] and parent_path.parent == path.parent / "base"
            built_in = native_parent and (native_parent.is_system or native_parent.is_from_bundle())
            if earlier_base or built_in:
                parent_name = nodes[parent]["name"]
        document = deepcopy(node["source_json"]) or {}
        document.update({key: value for key, value in settings.items() if key not in IDENTITY_KEYS | RUNTIME_ONLY})
        keep_local_fields(document, original)
        document.update(name=node["name"], type=node["kind"], version="2.5.0.0", inherits=parent_name, **{"from": "User"})
        changes.append({"kind": node["kind"], "name": node["name"], "path": path, "old": old, "document": document,
                        "expected": {**settings, "inherits": parent_name}, "flattened": bool(parent and not parent_name)})
    return {"user": user, "changes": changes, "ignored": ignored,
            "dirty": sorted(identity for identity in targets if identity in dirty)}


@contextmanager
def lock_preset_files(path):
    # Orca 2.5.2 uses LockFileEx on Windows and flock on Unix for user.lock.
    if path.resolve() != path:
        raise ValueError("Orca's preset lock points outside its normal location.")
    with path.open("a+b") as file:
        try:
            if os.name == "nt":
                file.seek(0)
                msvcrt.locking(file.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                fcntl.flock(file.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise ValueError("Orca is saving presets. Wait for it to finish and review again.") from None
        yield


def write_preset_file(path, content, create=False):
    temporary = path.with_name(".klippee-" + uuid.uuid4().hex + ".tmp")
    published = False
    try:
        with open(temporary, "xb", opener=lambda name, flags: os.open(name, flags, 0o600)) as file:
            file.write(content)
            file.flush()
            os.fsync(file.fileno())
        if create:
            os.link(temporary, path)
        else:
            temporary.replace(path)
        published = True
    finally:
        try:
            temporary.unlink(missing_ok=True)
        except OSError:
            if not published:
                raise


def apply_local_restore(plan, storage):
    user, changes = plan["user"], plan["changes"]
    if not changes or plan["dirty"]:
        raise ValueError("Review local preset changes and save any affected edits before restoring.")
    storage = Path(storage).resolve()
    receipt = storage / "local-restore.json"
    if receipt.exists() and json.loads(receipt.read_text(encoding="utf-8")).get("pending"):
        raise ValueError("An earlier restore was interrupted. Check its rollback copy before restoring again.")
    with lock_preset_files(user.parent.parent / "user.lock"):
        for change in changes:
            if read_preset_file(checked_restore_path(user, change["path"])) != change["old"]:
                raise ValueError("A local preset changed after review. Review the restore again.")
        rollback = storage / ("restore-rollback-" + uuid.uuid4().hex[:12])
        rollback.mkdir(mode=0o700)
        entries = []
        for index, change in enumerate(changes):
            backup = str(index) + ".json" if change["old"] is not None else None
            if backup:
                write_preset_file(rollback / backup, change["old"], create=True)
            entries.append({"kind": change["kind"], "name": change["name"], "file": str(change["path"].relative_to(user)),
                            "backup": backup, "expected": {k: v for k, v in change["expected"].items() if not PRIVATE_KEY.search(k)}})
        result = {"format": LOCAL_RESTORE_FORMAT, "rollback": str(rollback), "user": str(user), "entries": entries}
        write_preset_file(rollback / "manifest.json", json.dumps(result, ensure_ascii=False, indent=2).encode(), create=True)
        prior_receipt = receipt.read_bytes() if receipt.exists() else None
        write_preset_file(receipt, json.dumps({**result, "pending": True}).encode())
        applied = []
        try:
            for change in changes:
                path = change["path"]
                path.parent.mkdir(parents=True, exist_ok=True)
                content = json.dumps(change["document"], ensure_ascii=False, indent=2).encode("utf-8")
                write_preset_file(path, content, create=change["old"] is None)
                applied.append(change)
            write_preset_file(receipt, json.dumps(result, ensure_ascii=False).encode())
        except Exception as error:
            try:
                for change in reversed(applied):
                    if change["old"] is None:
                        change["path"].unlink()
                    else:
                        write_preset_file(change["path"], change["old"])
                if prior_receipt is None:
                    receipt.unlink()
                else:
                    write_preset_file(receipt, prior_receipt)
            except OSError:
                raise ValueError("Restore was interrupted. Use the rollback files at " + str(rollback) + ".") from error
            raise ValueError("Restore failed. The previous local files were restored.") from error
    return result


def check_local_restore(bundle, storage):
    receipt = Path(storage) / "local-restore.json"
    if not receipt.is_file():
        raise ValueError("Restore presets before checking the last restore.")
    result = json.loads(receipt.read_text(encoding="utf-8"))
    if result.get("format") != LOCAL_RESTORE_FORMAT:
        raise ValueError("Could not read the last restore receipt.")
    if result.get("pending"):
        raise ValueError("An earlier restore was interrupted. Review the rollback files at " + result["rollback"] + ".")
    for entry in result["entries"]:
        collection = getattr(bundle, COLLECTIONS[entry["kind"]])
        preset = next((preset for index in range(collection.size()) if (preset := collection.preset(index)).name == entry["name"]), None)
        if preset and Path(preset.file).resolve() == (Path(result["user"]) / entry["file"]).resolve():
            actual = values(preset)
            if all(canonical_value(key, actual.get(key, "")) == canonical_value(key, value)
                   for key, value in entry["expected"].items() if key not in RUNTIME_ONLY | IDENTITY_KEYS):
                continue
        raise ValueError("Orca has not loaded the restored settings for " + entry["name"] + ". Restart Orca and check again.")
    return len(result["entries"])


def restore_user_directory(bundle, storage):
    root = next((p.parent for p in Path(storage).resolve().parents if p.name == "orca_plugins"), None)
    if root is None:
        raise ValueError("Could not locate Orca's preset directory.")
    users = (root / "user").resolve()
    for kind in ("machine", "process", "filament"):
        preset = getattr(bundle, COLLECTIONS[kind]).get_selected_preset()
        if preset.file:
            try:
                relative = Path(preset.file).resolve().relative_to(users)
            except ValueError:
                continue
            if len(relative.parts) >= 3:
                return users / relative.parts[0]
    raise ValueError("Select a saved user printer or process preset before restoring.")


def prepare_restore(snapshot):
    """Pure planning; safe to run in a worker without live host handles or I/O."""
    bundle_id = "klippee-restore-" + uuid.uuid4().hex[:12]
    stages, expected = plan_import(snapshot, bundle_id, friendly=True)
    graph = import_graph(stages)
    return {"bundle_id": bundle_id, "stages": stages, "expected": expected,
            "ancestors": saved_expectations(snapshot, graph), "graph": graph,
            "names": [identity.split(":", 1)[1] for identity in expected], "nodes": len(graph),
            "profile": snapshot.get("format") == PROFILE_FORMAT,
            "kinds": [identity.split(":", 1)[0] for identity in expected]}


def restore_steps(plan, user, before, get_bundle, reload_local):
    """One audited file/native operation per tick; never retain a live host view."""
    local = user / "_local"
    bundle_id = plan["bundle_id"]
    if not local.resolve().is_relative_to(user.resolve()):
        raise ValueError("Orca's local preset directory points outside the active user folder.")
    local.mkdir(exist_ok=True)
    for stage in plan["stages"]:
        target = local / stage["bundle_id"]
        if target.exists():
            raise ValueError("Restore name already exists. Review and retry.")
        for relative in stage["files"]:
            if not (target / relative).resolve().is_relative_to(target.resolve()):
                raise ValueError("Invalid restore path.")
            yield "Checking restore paths…"
    try:
        for stage in plan["stages"]:
            target = local / stage["bundle_id"]
            target.mkdir()
            yield "Creating separate preset copies…"
            for relative, content in stage["files"].items():
                path = target / relative
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(json.dumps(content, ensure_ascii=False, indent=2), encoding="utf-8")
                yield "Writing preset copies…"
        for stage in plan["stages"]:
            reload_local(stage["bundle_id"])
            yield "Loading restored presets…"
        for expected in (plan["expected"], plan["ancestors"]):
            for identity, settings in expected.items():
                bundle = get_bundle()
                failures = verify(bundle, {identity: settings}) + verify_graph(bundle, {identity: plan["graph"][identity]})
                del bundle
                if failures:
                    raise ValueError("Native settings verification failed.")
                yield "Checking restored settings and inheritance…"
        if capture(get_bundle()) != before:
            raise ValueError("The active setup changed during restore. Review and restore again.")
    except Exception as error:
        raise ValueError("Restore did not finish verification. Copies may remain under " + bundle_id + "; do not use them. Your original presets were not overwritten.") from error
    return {key: value for key, value in plan.items() if key != "stages"}


def restore_setup(snapshot, bundle, storage, reload_local):
    """Synchronous adapter for the disposable spike; the page advances ticks."""
    before = capture(bundle)
    steps = restore_steps(prepare_restore(snapshot), restore_user_directory(bundle, storage), before, lambda: bundle, reload_local)
    while True:
        try:
            next(steps)
        except StopIteration as done:
            return done.value


def remap_compatibility(config, snapshot, graph):
    """Retain original targets and add copied descendants explicitly.

    Orca 2.5 checks only the immediate printer parent, so translating a root
    name alone loses compatibility once capture adds another inheritance level.
    Never broaden an empty list or change a condition expression.
    """
    for key, kind in (("compatible_printers", "machine"), ("compatible_prints", "process")):
        value = config.get(key)
        if not value:
            continue
        targets = list(value) if isinstance(value, list) else next(csv.reader([value], delimiter=";", escapechar="\\"))
        additions = []
        for target in graph:
            if not target.startswith(kind + ":"):
                continue
            basename = target.rsplit("/", 1)[1]
            identity = None
            for original in snapshot["nodes"]:
                digest = hashlib.sha256(original.encode()).hexdigest()[:20]
                if basename.endswith("saved-" + digest):
                    identity = original
                    break
            while identity:
                node = snapshot["nodes"][identity]
                if node["name"] in targets:
                    additions.append(target.split(":", 1)[1])
                    break
                identity = node["parent"]
        additions = [name for name in additions if name not in targets]
        if additions:
            config[key] = targets + additions if isinstance(value, list) else value + ";" + ";".join(additions)
    return config


def plan_import(snapshot, bundle_id, friendly=False):
    """Build a new namespaced bundle, preserving the ancestry graph.

    Each selection gets a separate child of its captured saved preset. This
    retains both the saved state and explicit unsaved overrides, including the
    distinction when the same filament occurs in multiple slots.
    """
    if snapshot.get("format") not in (FORMAT, PROFILE_FORMAT):
        raise ValueError("Unsupported snapshot format")
    if not bundle_id or any(c not in "abcdefghijklmnopqrstuvwxyz0123456789-" for c in bundle_id):
        raise ValueError("Bundle id must contain lowercase letters, digits or hyphens")
    nodes = snapshot["nodes"]
    depths = {}

    def depth(identity, trail=()):
        if identity in trail:
            raise ValueError("Cyclic captured ancestry")
        if identity not in nodes:
            raise ValueError("Missing captured parent: " + identity)
        parent = nodes[identity]["parent"]
        if identity not in depths:
            depths[identity] = depth(parent, trail + (identity,)) + 1 if parent else 0
        return depths[identity]

    for identity in nodes:
        depth(identity)
    final_depth = max(depths.values()) + 1
    prefix = lambda level: "_local/" + bundle_id + "-d" + str(level) + "/"
    names = {identity: "saved-" + hashlib.sha256(identity.encode()).hexdigest()[:20]
             for identity in nodes}
    stages = [{"bundle_id": bundle_id + "-d" + str(level), "files": {}}
              for level in range(final_depth + 1)]
    expected = {}
    for stage in stages:
        stage["files"]["bundle_metadata.json"] = {
            "id": stage["bundle_id"], "name": "Klippee restored setup", "version": "1.1.0",
            "print_presets": [], "filament_presets": [], "printer_presets": []}
    list_keys = {"machine": "printer_presets", "process": "print_presets", "filament": "filament_presets"}

    def add(level, kind, name, document):
        document.update(name=name, type=kind, version="2.5.0.0", **{"from": "User"})
        files = stages[level]["files"]
        files[kind + "/" + name + ".json"] = document
        files["bundle_metadata.json"][list_keys[kind]].append(name)

    for identity, node in nodes.items():
        parent_id = node["parent"]
        if parent_id is not None and parent_id not in nodes:
            raise ValueError("Missing captured parent: " + parent_id)
        parent_config = nodes[parent_id]["saved"] if parent_id else {}
        document = deepcopy(node["source_json"]) if node["source_json"] is not None else {}
        # Project loading can put a filament override into the collection's
        # preset while its file still describes the old saved state. Reconcile
        # using the native effective delta, rather than exporting stale disk
        # values. Keep unknown source fields and retain source_json separately.
        document.update({key: value for key, value in node["saved"].items()
                         if key != "inherits" and key not in RUNTIME_ONLY
                         and parent_config.get(key) != value})
        document["inherits"] = prefix(depths[parent_id]) + names[parent_id] if parent_id else ""
        # Cloud identity is not valid for a newly-created local copy.
        for key in ("setting_id", "base_id", "user_id"):
            document.pop(key, None)
        add(depths[identity], node["kind"], names[identity], document)

    for index, selection in enumerate(snapshot["selections"]):
        identity = selection["node"]
        node = nodes[identity]
        name = "captured-" + str(index) + "-" + names[identity]
        if friendly:
            label = re.sub(r"[^a-zA-Z0-9._-]+", "-", node["name"]).strip(".-")[:70] or node["kind"]
            name = "restored-" + str(index) + "-" + label
        document = {"inherits": prefix(depths[identity]) + names[identity], **selection["changes"]}
        add(final_depth, node["kind"], name, document)
        config = deepcopy(selection["effective"])
        config["inherits"] = document["inherits"]
        expected[node["kind"] + ":" + prefix(final_depth) + name] = config
    graph = import_graph(stages)
    for stage in stages:
        for filename, document in stage["files"].items():
            if filename != "bundle_metadata.json":
                remap_compatibility(document, snapshot, graph)
    for config in expected.values():
        remap_compatibility(config, snapshot, graph)
    return stages, expected


def import_graph(stages):
    return {document["type"] + ":_local/" + stage["bundle_id"] + "/" + document["name"]:
            document["inherits"]
            for stage in stages for filename, document in stage["files"].items()
            if filename != "bundle_metadata.json"}


def verify_graph(bundle, graph):
    failures = []
    for identity, parent in graph.items():
        kind, name = identity.split(":", 1)
        collection = getattr(bundle, COLLECTIONS[kind])
        preset = collection.find_preset(name)
        if preset is None or preset.name != name:
            failures.append({"preset": name, "error": "ancestry node missing"})
        elif preset.config_value("inherits") != parent:
            failures.append({"preset": name, "error": "inheritance edge changed"})
        elif parent:
            ancestor = collection.find_preset(parent)
            if ancestor is None or ancestor.name != parent:
                failures.append({"preset": name, "error": "ancestor missing"})
    return failures


def saved_expectations(snapshot, graph):
    expected = {}
    for identity, node in snapshot["nodes"].items():
        basename = "saved-" + hashlib.sha256(identity.encode()).hexdigest()[:20]
        target = next(key for key in graph if key.startswith(node["kind"] + ":") and key.endswith("/" + basename))
        config = deepcopy(node["saved"])
        config["inherits"] = graph[target]
        expected[target] = remap_compatibility(config, snapshot, graph)
    return expected


def verify(bundle, expected):
    """Compare every exposed effective setting after the NATIVE host reload."""
    failures = []
    for identity, wanted in expected.items():
        kind, name = identity.split(":", 1)
        preset = getattr(bundle, COLLECTIONS[kind]).find_preset(name)
        if preset is None or preset.name != name:
            failures.append({"preset": name, "error": "not loaded"})
            continue
        actual = values(preset)
        # Preset identities are intentionally namespaced; these are not settings.
        for key in sorted(comparison_keys(actual, wanted)):
            if canonical_value(key, actual.get(key)) != canonical_value(key, wanted.get(key)):
                failures.append({"preset": name, "key": key,
                                 "expected": wanted.get(key), "actual": actual.get(key)})
    return failures
