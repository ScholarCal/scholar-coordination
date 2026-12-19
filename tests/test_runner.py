import json
import os
from pathlib import Path
import shlex
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

SCRIPTS = Path(__file__).resolve().parents[1] / "skills/scholar-coordination/scripts"
sys.path.insert(0, str(SCRIPTS))
import runner


class Queue(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.lane = dict(provider="codex", max_in_flight=1, usage_cap=60, transport="ssh")
        self.lanes = {"a": self.lane}
        self.config = {"runner": {"max_continues": 1}}
        self.loop = runner.Runner(self.root, self.config, self.lanes)
        self.fake = Mock()
        self.fake.send.return_value = ("receipt", "thread")
        self.loop.transports["ssh"] = self.fake
        self.loop.calendar = Mock()
        self.row = dict(key="#1", lane="a", title="issue", repo="project", branch="work/1",
                        provider="codex", prompt="brief")
        self.state = {"jobs": []}
        runner.enqueue(self.state, [self.row], self.lanes)
        self.job = self.state["jobs"][0]
        usage = patch.object(runner, "sample", return_value=10)
        self.usage = usage.start()
        self.addCleanup(usage.stop)

    def answer(self, reply="", status="answered"):
        self.fake.poll.return_value = dict(reply=reply, status=status)
        self.loop.tick(self.state)

    def test_fail_closed_and_max_flight(self):
        runner.enqueue(self.state, [self.row, dict(self.row, key="#2")], self.lanes)
        self.assertEqual(len(self.state["jobs"]), 2)
        self.usage.side_effect = [None, OSError(), 100, 60, 59, 15]
        for _ in range(4):
            self.loop.dispatch(self.state)
            self.fake.send.assert_not_called()
        self.loop.dispatch(self.state)
        self.loop.dispatch(self.state)
        self.assertEqual(self.fake.send.call_count, 1)
        self.lane["max_in_flight"] = 2
        self.loop.dispatch(self.state)
        self.assertEqual(self.fake.send.call_count, 2)
        self.assertEqual(self.usage.call_count, 6)

    def test_continue_first_and_bound(self):
        self.loop.dispatch(self.state)
        self.answer("CONTINUE NEEDED: finish")
        self.usage.return_value = 100
        self.loop.dispatch(self.state)
        self.assertEqual(self.job["status"], "queued_cont")
        self.assertEqual(self.job["conts"], 0)
        self.usage.return_value = 20
        self.loop.dispatch(self.state)
        self.assertEqual(self.job["conts"], 1)
        self.assertEqual(self.loop.calendar.call_count, 2)
        self.assertEqual(self.fake.send.call_args.args[-1], runner.RESUME)
        self.answer("CONTINUE NEEDED")
        self.assertEqual(self.job["status"], "failed")

    def test_limit_takes_priority(self):
        self.loop.dispatch(self.state)
        self.answer("Rate limit CONTINUE NEEDED", "failed")
        self.assertEqual(self.job["status"], "blocked")

    def test_expired_and_hook(self):
        self.lane["post_push"] = ["forward"]
        self.loop.dispatch(self.state)
        self.answer(status="expired")
        self.loop.dispatch(self.state)
        with patch.object(runner.subprocess, "run") as hook:
            self.answer("PUSHED-TO-RELAY")
            self.answer()
            hook.assert_called_once_with(["forward", "project", "work/1"], check=True, timeout=300)
        self.assertEqual(self.job["status"], "done")

    def test_stop_restart_and_exit(self):
        runner.save(self.loop.path, self.state)
        stop = self.root / "STOP"
        stop.touch()
        self.loop.run()
        self.fake.send.assert_not_called()
        stop.unlink()
        self.fake.poll.return_value = {"status": "answered"}
        with patch.object(runner.time, "sleep") as sleep:
            self.loop.run()
            sleep.assert_called_once_with(60)
        self.assertEqual(json.loads(self.loop.path.read_text())["jobs"][0]["status"], "done")

    def test_interrupted_send(self):
        self.job["status"] = "dispatching"
        self.loop.tick(self.state)
        self.assertEqual(self.job["status"], "blocked")

    def test_cli_enqueue(self):
        runner.save(self.root / "routing.json", {"lanes": self.lanes})
        path = self.root / "jobs.json"
        runner.save(path, [dict(self.row, status="running", mid="ignore")])
        with patch.object(runner, "state_dir", return_value=self.root), patch.object(
                sys, "argv", ["runner.py", "enqueue", "--from-jobs", str(path)]):
            runner.main()
        self.assertEqual(json.loads(self.loop.path.read_text()), self.state)

    def test_ssh_quoting_and_durable_reply(self):
        ssh = runner.SSH(self.root)
        prompt = "a 'quoted' $(false)\nsecond line"
        self.job["dispatch_id"] = "attempt"
        with patch.object(runner.subprocess, "Popen") as launch:
            mid, _ = ssh.send(dict(command=["codex", "exec"], host="alias"), self.job, prompt)
            command = launch.call_args.args[0][-1]
            self.assertEqual(shlex.split(command), ["codex", "exec", prompt])
        self.job["mid"] = mid
        self.assertEqual(ssh.poll(self.job)["status"], "running")
        (self.root / "attempt.log").write_text("finished")
        with patch.object(runner.subprocess, "call", return_value=0):
            runner.supervise(self.root, mid, "alias", command)
        self.assertEqual(runner.SSH(self.root).poll(self.job)["reply"], "finished")

    def test_device_session_thread_and_calendar(self):
        cfg = dict(mcp_url="mcp", events_url="events", api_key_env="KEY", timezone="UTC",
                   calendar_id="", minutes=30)
        client = runner.ScholarCal(cfg)
        calls = []

        def post(url, body, key=None, headers=None):
            calls.append((url, body, key, headers))
            if url == "events" or "id" not in body:
                return {}, ""
            result = {}
            if body["method"] == "tools/call":
                if body["params"]["name"] == "send_device_message":
                    result = {"structuredContent": {"message": {"id": "receipt", "thread_id": "thread"}}}
                else:
                    result = {"content": [{"text": '{"status":"answered"}'}]}
            return {"Mcp-Session-Id": "session"}, "data: " + json.dumps(dict(id=body["id"], result=result))

        self.job.update(dispatch_id="attempt", thread="thread")
        with patch.object(runner, "post", post):
            self.job["mid"], _ = client.send(dict(device_id=object(), runtime="codex"), self.job, "resume")
            self.assertEqual(client.poll(self.job)["status"], "answered")
            client.event(self.job)
        self.assertEqual(calls[2][1]["params"]["arguments"]["thread_id"], "thread")
        self.assertEqual(calls[3][3]["Mcp-Session-Id"], "session")
        self.assertEqual(calls[4][1]["idempotency_key"], "attempt")
        self.assertEqual(calls[4][2], "KEY")
