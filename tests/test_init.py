"""Tests for init.sh scaffolding and --lane worker contract copy. Run: python3 -I -m unittest discover -s tests"""
import os
import subprocess
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SKILL = os.path.abspath(os.path.join(HERE, "..", "skills", "scholar-coordination"))
INIT = os.path.join(SKILL, "scripts", "init.sh")
TEMPLATES = os.path.join(SKILL, "templates")


class InitScript(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.env = {**os.environ, "HOME": self.tmp.name}

    def tearDown(self):
        self.tmp.cleanup()

    def run_init(self, *args, check=True):
        return subprocess.run(
            ["bash", INIT, *args],
            check=check,
            env=self.env,
            capture_output=True,
            text=True,
        )

    def test_templates_differ_only_in_title_line(self):
        with open(os.path.join(TEMPLATES, "AGENTS.md")) as fh:
            agents = fh.readlines()
        with open(os.path.join(TEMPLATES, "GEMINI.md")) as fh:
            gemini = fh.readlines()
        self.assertNotEqual(agents[0], gemini[0])
        self.assertEqual(agents[1:], gemini[1:])
        self.assertLessEqual(len(agents), 80)

    def test_lane_copies_contracts_and_never_overwrites(self):
        wt = os.path.join(self.tmp.name, "acme-01")
        os.makedirs(wt)
        res = self.run_init("--lane", wt)
        self.assertIn("created", res.stdout)
        for name in ("AGENTS.md", "GEMINI.md"):
            with open(os.path.join(TEMPLATES, name)) as src, open(os.path.join(wt, name)) as dst:
                self.assertEqual(dst.read(), src.read())

        with open(os.path.join(wt, "AGENTS.md"), "w") as fh:
            fh.write("custom agents\n")
        with open(os.path.join(wt, "GEMINI.md"), "w") as fh:
            fh.write("custom gemini\n")

        res2 = self.run_init(f"--lane={wt}")
        self.assertIn("kept", res2.stdout)
        with open(os.path.join(wt, "AGENTS.md")) as fh:
            self.assertEqual(fh.read(), "custom agents\n")
        with open(os.path.join(wt, "GEMINI.md")) as fh:
            self.assertEqual(fh.read(), "custom gemini\n")

    def test_lane_alone_does_not_create_state_dir(self):
        wt = os.path.join(self.tmp.name, "acme-02")
        self.run_init("--lane", wt)
        self.assertFalse(os.path.exists(os.path.join(self.tmp.name, ".claude")))

    def test_lane_missing_arg_fails(self):
        res = self.run_init("--lane", check=False)
        self.assertNotEqual(res.returncode, 0)

    def test_existing_repo_init_unchanged_and_combines_with_lane(self):
        repo = os.path.join(self.tmp.name, "acme")
        wt = os.path.join(self.tmp.name, "acme-03")
        subprocess.run(["git", "init", "-q", repo], check=True)
        self.run_init(repo)
        self.assertFalse(os.path.exists(os.path.join(repo, "AGENTS.md")))
        self.assertFalse(os.path.exists(os.path.join(repo, "GEMINI.md")))
        self.assertTrue(os.path.exists(os.path.join(self.tmp.name, ".claude")))

        self.run_init("--lane", wt, repo)
        self.assertTrue(os.path.exists(os.path.join(wt, "AGENTS.md")))
        self.assertTrue(os.path.exists(os.path.join(wt, "GEMINI.md")))
