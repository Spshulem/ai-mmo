import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).with_name("audit-community-chat.py")
spec = importlib.util.spec_from_file_location("community_audit", SCRIPT)
audit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)
DAY = 20000
NOW = DAY * 86400 + 7200


def message(n, parent=None, **overrides):
    mid = "%08x-0000-0000-0000-000000000000" % n
    row = dict(delivery_id=mid, root_id=mid, parent_id="", actor=n, depth=0,
               scope="0:0:0:1:12", text="synthetic fixture", at=NOW - 100,
               safe=True, offer=False)
    if parent:
        row.update(root_id=parent["root_id"], parent_id=parent["delivery_id"], depth=parent["depth"] + 1)
    row.update(overrides)
    return row


class AuditTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)

    def write(self, rows, day=DAY):
        path = self.directory / ("ai-mmo-community-chat-%d.jsonl" % (day % 7))
        path.write_text("\n".join(json.dumps(r) for r in [{"audit_day": day}] + rows) + "\n")
        path.chmod(0o600)
        return path

    def run_audit(self, **kwargs):
        return audit.audit(self.directory, now=NOW, **kwargs)

    def test_linkage_not_semantic_proof(self):
        root = message(1, offer=True)
        self.write([root, message(2, root), message(3)])
        report, samples = self.run_audit()
        self.assertEqual(report["episodes"], 2)
        self.assertEqual(report["episodes_with_captured_reply"], 1)
        self.assertEqual(report["episodes_without_captured_reply"], 1)
        self.assertEqual(report["distinct_synthetic_actors"], 3)
        self.assertEqual(len(samples), 2)
        self.assertIsNone(report["outcomes"]["auction_sales"])
        self.assertIsNone(report["semantic_review"]["relevance"])
        self.assertNotIn("synthetic fixture", json.dumps(report))

    def test_privacy_and_strict_validation(self):
        self.write([message(1, safe=False), message(2, actor=True), message(3, text="x" * 501),
                    message(4, unknown="human"), message(5, at=NOW + 1), message(6, scope="x")])
        report, samples = self.run_audit()
        self.assertEqual(samples, [])
        self.assertEqual(report["input_diagnostics"]["invalid_records"], 6)

    def test_dedup_orphans_and_scope(self):
        root = message(1)
        self.write([root, root, message(2, message(99)), message(3, root, scope="1:0:0:1:12"),
                    message(4, root, depth=2), message(5, root, at=NOW - 101)])
        report, _ = self.run_audit()
        self.assertEqual(report["delivered_messages"], 1)
        self.assertEqual(report["input_diagnostics"]["unlinked_records"], 4)
        self.assertEqual(report["input_diagnostics"]["duplicate_records"], 1)

    def test_retention_and_mode(self):
        self.write([message(1)], day=DAY - 7)
        report, _ = self.run_audit()
        self.assertEqual(report["episodes"], 0)
        self.write([message(1)]).chmod(0o644)
        report, _ = self.run_audit()
        self.assertEqual(report["input_diagnostics"]["unsafe_slots"], 1)

    def test_symlink_and_partial_write(self):
        path = self.write([message(1)])
        with path.open("ab") as stream:
            stream.write(b'{"unfinished":')
        report, _ = self.run_audit()
        self.assertEqual(report["input_diagnostics"]["partial_lines"], 1)
        self.assertEqual(report["episodes"], 1)
        path.unlink()
        path.symlink_to(self.directory / "nonexistent")
        report, _ = self.run_audit()
        self.assertEqual(report["input_diagnostics"]["unreadable_slots"], 1)

    def test_stratification_and_caps(self):
        self.write([message(i) for i in range(1, 71)] + [message(71, scope="1:0:0:1:12")])
        report, samples = self.run_audit(sample_limit=2)
        self.assertEqual([rows[0]["actor"] for rows in samples], [1, 71])
        self.assertEqual(report["episodes"], 71)
        self.assertEqual(self.run_audit()[0]["selected_episodes"], 50)

    def test_episode_cap(self):
        root = message(1)
        self.write([root] + [message(i, root) for i in range(2, 11)])
        report, _ = self.run_audit()
        self.assertEqual(report["delivered_messages"], 8)
        self.assertEqual(report["input_diagnostics"]["over_cap_records"], 2)

    def test_cli_private_no_overwrite(self):
        output = self.directory / "review.json"
        cmd = [sys.executable, str(SCRIPT), str(self.directory), "--private-review", str(output)]
        result = subprocess.run(cmd, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(os.stat(output).st_mode & 0o777, 0o600)
        original = output.read_bytes()
        self.assertNotEqual(subprocess.run(cmd, capture_output=True).returncode, 0)
        self.assertEqual(output.read_bytes(), original)

    def test_window_boundary_is_not_orphan_claim(self):
        root = message(1, at=NOW - 3601)
        self.write([root, message(2, root, at=NOW - 3599)])
        report, _ = self.run_audit(hours=1)
        self.assertEqual(report["episodes"], 0)
        self.assertEqual(report["input_diagnostics"]["window_boundary_episodes"], 1)

    def test_invalid_bounds(self):
        for values in ({"hours": 0}, {"hours": 169}, {"sample_limit": 51}, {"sample_limit": -1}):
            with self.assertRaises(ValueError):
                self.run_audit(**values)


if __name__ == "__main__":
    unittest.main()
