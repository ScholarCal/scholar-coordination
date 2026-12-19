import json
import sys
import unittest
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parents[1] / "skills/scholar-coordination/scripts"
sys.path.insert(0, str(SCRIPTS))
from common import route_ticket, TIERS


class Routing(unittest.TestCase):
    def setUp(self):
        self.routing = json.loads((SCRIPTS.parent / "templates/routing.json").read_text())

    def test_kind_and_floor(self):
        for kind in ("research", "docs", "test", "spike", "review-first-pass"):
            self.assertEqual(route_ticket(self.routing, f"S:{kind}:api")["provider"], "gemini")
        for stack in ("sec", "db", "money"):
            key = f"M:test:{stack}"
            self.routing["overrides"][key] = "gemini-a"
            result = route_ticket(self.routing, key, True)
            self.assertEqual((result["provider"], result["review"]), ("codex", "claude"))

    def test_ladder(self):
        for key, expected in [("S:docs:ui", ["gemini-a", "codex-1", "codex-2", "claude"]),
                              ("S:docs:sec", ["codex-1", "codex-2", "claude"])]:
            for count, lane in enumerate(expected):
                self.assertEqual(route_ticket(self.routing, key, attempt=count)["lane"], lane)
        from work_queue import route_node
        issue = {"labels": ["kind:docs", "attempt:2", "failed-lane:codex-2"]}
        self.assertEqual(route_node({"size": "S"}, issue, self.routing)["lane"], "codex-1")

    def test_sprint_counts_attempts(self):
        import tempfile
        import runpy
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as sd, patch("common.state_dir", return_value=sd):
            root = Path(sd)
            path = root / "routing.json"
            path.write_text(json.dumps(self.routing))
            rows = [dict(kind="ticket", date="2026-12-18", type="M:docs:ui", lane="gemini-a",
                         first_pass=True, attempt=int(i > 2)) for i in range(5)]
            (root / "ledger.jsonl").write_text("".join(json.dumps(r) + "\n" for r in rows))
            with patch.object(sys, "argv", ["sprint", "--today", "2026-12-18", "--apply"]), patch("builtins.print"):
                runpy.run_path(str(SCRIPTS / "sprint.py"))
            self.assertEqual(json.loads(path.read_text())["overrides"]["M:docs:ui"], "codex-1")

    def test_legacy(self):
        routing = {"size_default": {"S": TIERS[1]}}
        self.assertEqual(route_ticket(routing, "S:test:ui", True)["model"], TIERS[0])


class Usage(unittest.TestCase):
    def test_windows(self):
        from usage import parse_usage, sample
        text = '{"primary":{"usedPercent":27},"secondary":{"usedPercent":61}}'
        config = {"usage_commands": {"codex-2": [sys.executable, "-c", f"print({text!r})"]}}
        self.assertEqual(sample(config, "codex-2", "codex"), 61)
        self.assertEqual(sample(config, "codex-1", "codex"), 100)
        line = "Gemini Models\tWeekly Limit Remaining\t63%\t2026-12-24T17:32:06Z"
        self.assertEqual(parse_usage("gemini", line), 37)
        for bad in ("", "{}", "[]", text.replace("27", "-1"), line.replace("63", "101")):
            for provider in ("codex", "gemini"):
                self.assertEqual(parse_usage(provider, bad), 100)

    def test_record(self):
        import tempfile
        from unittest.mock import patch
        import usage
        with tempfile.TemporaryDirectory() as sd, patch.object(usage, "state_dir", return_value=sd):
            root = Path(sd)
            (root / "routing.json").write_bytes((SCRIPTS.parent / "templates/routing.json").read_bytes())
            path = root / "log"
            path.write_text(json.dumps(dict(type="assistant", message=dict(id="1", model=TIERS[1],
                                                                           usage=dict(input_tokens=1000)))))
            for lane in ("claude", "gemini-a"):
                with patch.object(sys, "argv", ["usage", str(path), "--lane", lane, "--record",
                                                '{"cost_usd":9}', "--quota-before", "10"]), patch("builtins.print"):
                    usage.main()
            a, b = map(json.loads, (root / "ledger.jsonl").read_text().splitlines())
            self.assertEqual(a["cost_usd"], 0.002)
            self.assertNotIn("cost_usd", b)
            self.assertEqual((b["provider"], b["quota_before"], b["quota_after"]), ("gemini", 10, 100))
