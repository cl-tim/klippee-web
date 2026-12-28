from contextlib import closing
import sqlite3
import tempfile
import unittest
from pathlib import Path

from scripts.self_host_upgrade import compare, digest, previous_release, snapshot, verify_files


class UpgradeChecks(unittest.TestCase):
    def test_previous_uses_publication_order_including_prereleases(self):
        def release(tag, day, draft=False):
            return dict(tag_name=tag, id=day, published_at=f"2026-05-{day:02}T00:00:00Z",
                        draft=draft, prerelease=True)

        candidate = "selfhost-v2.0.0"
        ignored = [release(candidate, 8), release("other-v3.0.0", 7), release("selfhost-v2.1.0", 6, True),
                   release("selfhost-v1.2.3/invalid", 5), {**release("selfhost-v1.4.0", 4), "published_at": None}]
        with self.assertRaises(RuntimeError):
            previous_release(ignored, candidate)
        previous = release("selfhost-v1.1.0-rc.1", 3)
        releases = [release("selfhost-v1.9.0", 1), previous, *ignored, release("selfhost-v1.0.0", 2)]
        self.assertEqual(previous_release(releases, candidate), previous)

    def test_release_files_require_matching_checksums(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            target = root / "compose.yaml"
            target.write_bytes(b"published")
            (root / "SHA256SUMS").write_text(f"{digest(target)}  compose.yaml\n")
            verify_files(root, ["compose.yaml"])
            target.write_bytes(b"modified")
            with self.assertRaises(ValueError):
                verify_files(root, ["compose.yaml"])

    def test_only_additive_changes_preserve_original_rows_and_blobs(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            with closing(sqlite3.connect(root / "db.sqlite")) as db:
                db.executescript("""
                    CREATE TABLE d1_migrations (name TEXT);
                    INSERT INTO d1_migrations VALUES ('0001.sql');
                    CREATE TABLE _cf_METADATA (counter INTEGER);
                    INSERT INTO _cf_METADATA VALUES (1);
                    CREATE TABLE repositories (name TEXT);
                    INSERT INTO repositories VALUES ('bench'), ('bench');
                """)
                blob = root / "blob"
                blob.write_bytes(b"original")
                before = snapshot(root)
                db.executescript("""
                    ALTER TABLE repositories ADD COLUMN enabled INTEGER DEFAULT 1;
                    CREATE TABLE new_table (value TEXT);
                    INSERT INTO d1_migrations VALUES ('0002.sql');
                    UPDATE _cf_METADATA SET counter=2;
                """)
                ledger = ["0001.sql", "0002.sql"]
                compare(before, snapshot(root), ledger)
                with self.assertRaisesRegex(AssertionError, "ledger"):
                    compare(before, snapshot(root), ledger + ["0003.sql"])
                blob.write_bytes(b"changed")
                with self.assertRaisesRegex(AssertionError, "blob:"):
                    compare(before, snapshot(root), ledger)
                blob.write_bytes(b"original")
                db.execute("UPDATE repositories SET name='changed' WHERE rowid=1")
                db.commit()
                with self.assertRaisesRegex(AssertionError, "repositories"):
                    compare(before, snapshot(root), ledger)
                db.execute("DELETE FROM repositories WHERE rowid=1")
                db.commit()
                with self.assertRaisesRegex(AssertionError, "repositories"):
                    compare(before, snapshot(root), ledger)
