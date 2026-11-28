"""Exercise the production Pages messages and verify loaded files after restart."""

class NativeRestoreProbe(orca.script.ScriptPluginCapabilityBase):
    ran = False

    def get_name(self):
        return "Klippee disposable recovery verification"

    def on_lifecycle_event(self, event, context):
        if self.ran or event not in (orca.LifecycleEvent.ProjectOpened, orca.LifecycleEvent.ObjectAdded):
            return
        self.ran = True
        storage = Path(orca.host.plugin.storage())
        fixture = storage / "recovery-fixture.json"
        if not fixture.is_file():
            return
        result = {"passed": False}
        try:
            import time

            class Probe(KlippeeCapture):
                def post_message(self, message):
                    self.message = message

            options = json.loads(fixture.read_text(encoding="utf-8"))
            mode = options["mode"]
            page = Probe()
            backup = storage / "fixture-backup.json"
            if mode == "capture":
                library, _ = sanitize_capture(capture(orca.host.preset_bundle(), library=True))
                backup.write_text(json.dumps(library), encoding="utf-8")
            elif mode == "restore":
                receipts = []
                for document in json.loads(backup.read_text(encoding="utf-8"))["documents"]:
                    page.on_message({"command": "review_restore", "text": json.dumps(document)})
                    deadline = time.monotonic() + 10
                    while page.busy and time.monotonic() < deadline:
                        page.on_message({"command": "poll"})
                        time.sleep(0.001)
                    assert not page.busy and page.message["command"] == "restore_review", page.message
                    review = page.message
                    page.on_message({"command": "restore"})
                    assert page.message["command"] == "restored", page.message
                    receipts.append(json.loads((storage / "local-restore.json").read_text(encoding="utf-8")))
                    result.update(replacements=sum(item["replace"] for item in review["targets"]),
                                  creations=sum(not item["replace"] for item in review["targets"]))
                (storage / "fixture-receipts.json").write_text(json.dumps(receipts), encoding="utf-8")
            else:
                verified = 0
                receipt = storage / "local-restore.json"
                for item in json.loads((storage / "fixture-receipts.json").read_text(encoding="utf-8")):
                    receipt.write_text(json.dumps(item), encoding="utf-8")
                    page.on_message({"command": "check_restore"})
                    assert page.message["command"] == "restore_verified", page.message
                    verified += page.message["count"]
                result["verified"] = verified
            result.update(passed=True, host=orca.host.app_info()["version"])
        except Exception as error:
            result["error"] = str(error)
        (storage / "restore-probe-result.json").write_text(json.dumps(result), encoding="utf-8")
