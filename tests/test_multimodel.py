import json
import sys
import unittest
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parents[1] / "skills/lane-coordinator/scripts"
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

    def test_legacy(self):
        routing = {"size_default": {"S": TIERS[1]}}
        self.assertEqual(route_ticket(routing, "S:test:ui", True)["model"], TIERS[0])
