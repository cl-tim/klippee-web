"""Verify explicit in-place recovery through the downloadable plugin and an Orca restart."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from klippee_plugin import sanitize_capture
from prepare_spike import prepare
from run_real_spike import stop, wait_result, write_json
from run_spike import STL


def seed_presets(root, source):
    config_path = root / "OrcaSlicer.conf"
    config = json.JSONDecoder().raw_decode(config_path.read_text(encoding="utf-8"))[0]
    target = root / "user/default"
    if source is None:
        for kind in ("machine", "process", "filament"):
            directory = target / kind
            for path in directory.glob("*.json"):
                document = json.loads(path.read_text(encoding="utf-8"))
                document["inherits"] = document["inherits"].rsplit("/", 1)[-1]
                write_json(path, document)
            for path in (target / "_local/klippee-fixture-base" / kind).glob("*.json"):
                write_json(directory / "base" / path.name, json.loads(path.read_text(encoding="utf-8")))
        return
    original = json.JSONDecoder().raw_decode((source / "OrcaSlicer.conf").read_text(encoding="utf-8"))[0]
    for key in ("models", "filaments", "presets", "orca_presets"):
        if key in original:
            config[key] = original[key]
    for kind in ("machine", "process", "filament"):
        for path in (target / kind).glob("*.json"):
            path.unlink()
        for path in (source / "user/default" / kind).rglob("*.json"):
            content = json.loads(path.read_text(encoding="utf-8-sig"))
            shell = {"nodes": {"fixture": {"saved": {}, "source_json": content}}, "selections": []}
            clean, _ = sanitize_capture(shell)
            write_json(target / kind / path.relative_to(source / "user/default" / kind), clean["nodes"]["fixture"]["source_json"])
    for path in (source / "system").glob("*.opc"):
        destination = root / "system" / path.name
        destination.parent.mkdir(exist_ok=True)
        destination.write_bytes(path.read_bytes())
    raw = json.dumps(config, indent=2).encode()
    config_path.write_bytes(raw + b"\n# MD5 checksum " + hashlib.md5(raw).hexdigest().upper().encode() + b"\n")


def run(orca, source, exported, report_path, individual=False, fresh=False):
    startup = subprocess.STARTUPINFO() if hasattr(subprocess, "STARTUPINFO") else None
    if startup:
        startup.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    with TemporaryDirectory(prefix="klippee-orca-recovery-") as temporary:
        scratch = Path(temporary)
        root = prepare(scratch / "profile")
        seed_presets(root, source)
        write_json(root / "orca_plugins/klippee_preset_spike/.install_state.json", {"enabled": False})
        plugin = root / "orca_plugins/klippee"
        production = Path("public/install/klippee_orca.py").read_text(encoding="utf-8")
        probe = Path(__file__).with_name("native_restore_probe.py").read_text(encoding="utf-8")
        production = production.replace("            orca.register_capability(KlippeeCapture)",
                                        "            orca.register_capability(KlippeeCapture)\n            orca.register_capability(NativeRestoreProbe)")
        write_json(plugin / ".install_state.json", {"enabled": True, "permissions": {"threading": True}})
        (plugin / "klippee.py").write_text(production + "\n" + probe, encoding="utf-8")
        storage = root / "orca_plugins/plugin_data/klippee"
        trigger = scratch / "fixture.stl"
        trigger.write_text(STL)
        runtime = scratch / "runtime"
        runtime.mkdir()
        environment = {**os.environ, "TEMP": str(runtime), "TMP": str(runtime)}
        result_path = storage / "restore-probe-result.json"

        def phase(mode):
            write_json(storage / "recovery-fixture.json", {"mode": mode})
            result_path.unlink(missing_ok=True)
            process = subprocess.Popen([str(orca), "--datadir", str(root), str(trigger)], startupinfo=startup,
                                       env=environment, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            try:
                result = wait_result(process, storage, result_path.name)
            finally:
                stop(process)
            if not result["passed"]:
                raise RuntimeError(result.get("error", str(result)))
            return result

        backup = storage / "fixture-backup.json"
        user = root / "user/default"
        unrelated = None
        previous = None
        if exported:
            document = json.loads(exported.read_text(encoding="utf-8"))
            documents = document.get("profiles") if individual and document.get("format") is None and "profiles" in document else [document]
        else:
            phase("capture")
            documents = [json.loads(backup.read_text(encoding="utf-8"))]
            if fresh:
                for kind in ("machine", "process", "filament"):
                    for path in (user / kind).rglob("*.json"):
                        path.unlink()
            else:
                changed = user / "process/Klippee Spike Process.json"
                original = json.loads(changed.read_text(encoding="utf-8"))
                write_json(changed, {**original, "layer_height": "0.31"})
                previous = changed.read_bytes()
                (user / "filament/Klippee Spike Second Filament.json").unlink()
                unrelated = user / "process/Klippee unrelated process.json"
                write_json(unrelated, {**original, "name": unrelated.stem})
                unrelated_content = unrelated.read_bytes()
        write_json(backup, {"documents": documents})
        existing_bundles = {file.relative_to(user) for file in (user / "_local").rglob("*.json")}
        restored = phase("restore")
        verified = phase("verify")
        assert {file.relative_to(user) for file in (user / "_local").rglob("*.json")} == existing_bundles
        if unrelated is not None:
            assert restored["replacements"] > 0 and restored["creations"] > 0
            assert unrelated.read_bytes() == unrelated_content
            receipt = json.loads((storage / "local-restore.json").read_text(encoding="utf-8"))
            backup_entry = next(e for e in receipt["entries"] if e["name"] == "Klippee Spike Process")
            assert (Path(receipt["rollback"]) / backup_entry["backup"]).read_bytes() == previous
        if fresh:
            assert restored["replacements"] == 0 and restored["creations"] == verified["verified"] > 0
        report = {"passed": True, "restore": restored, "restart": verified, "synthetic": source is None}
        write_json(report_path, report)
        return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--orca", type=Path, required=True)
    parser.add_argument("--source", type=Path)
    parser.add_argument("--export", dest="exported", type=Path)
    parser.add_argument("--report", type=Path, required=True)
    parser.add_argument("--fresh", action="store_true", help="Remove the disposable user presets before restoring the synthetic backup")
    args = parser.parse_args()
    if bool(args.source) != bool(args.exported):
        parser.error("supply both --source and --export, or omit both for the synthetic fixture")
    if args.fresh and args.source:
        parser.error("--fresh requires the synthetic fixture")
    print(json.dumps(run(args.orca.resolve(), args.source, args.exported, args.report, fresh=args.fresh), indent=2))
