#!/usr/bin/env python3
"""Run jobs exported by work_queue.py. See references/runner.md."""
import argparse
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys
import time
import urllib.request
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import load_json, state_dir
from usage import percent, sample

ACTIVE = ("queued_cont", "queued", "running")
LIMIT = re.compile(r"usage limit|rate[ _-]limit|model_not_found|not supported when using Codex", re.I)
RESUME = ("Continue the same task in the same worktree. Check git status first. "
          "Finish the remaining steps and report results. If interrupted, commit safe "
          "progress and end with CONTINUE NEEDED: <what remains>.")


def save(path, data):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


@contextmanager
def lock(root, name="runner.lock"):
    # Serialize enqueue and each read/modify/write cycle, including network calls.
    with (root / name).open("a+b") as stream:
        stream.seek(0)
        if os.name == "nt":
            import msvcrt
            msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def post(url, body, key_env=None, headers=None):
    headers = {"Content-Type": "application/json", **(headers or {})}
    if key_env:
        headers["Authorization"] = "Bearer " + os.environ[key_env]
    request = urllib.request.Request(url, json.dumps(body).encode(), headers)
    with urllib.request.urlopen(request, timeout=60) as response:
        return response.headers, response.read().decode()


class ScholarCal:
    def __init__(self, config):
        self.cfg = config
        self.sid = None
        self.ready = False

    def rpc(self, method, params=None, notify=False):
        body = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            body["params"] = params
        if not notify:
            body["id"] = str(uuid.uuid4())
        headers = {"Accept": "application/json, text/event-stream"}
        if self.sid:
            headers["Mcp-Session-Id"] = self.sid
        meta, raw = post(self.cfg["mcp_url"], body, self.cfg.get("mcp_key_env"), headers)
        self.sid = meta.get("Mcp-Session-Id", self.sid)
        if notify:
            return
        if raw.lstrip().startswith(("event:", "data:", ":")):
            for line in raw.splitlines():
                if line.startswith("data:") and line[5:].strip():
                    message = json.loads(line[5:])
                    if message.get("id") == body["id"]:
                        return message["result"]
            raise ValueError("missing MCP response")
        return json.loads(raw)["result"]

    def call(self, name, args):
        try:
            if not self.ready:
                self.rpc("initialize", {"protocolVersion": "2025-06-18", "capabilities": {},
                                        "clientInfo": {"name": "scholar-coordination", "version": "1"}})
                self.rpc("notifications/initialized", notify=True)
                self.ready = True
            result = self.rpc("tools/call", {"name": name, "arguments": args})
            if result.get("isError"):
                raise ValueError("device tool error")
            data = result.get("structuredContent")
            if data is None:
                data = json.loads("".join(c.get("text", "") for c in result["content"]))
            return data.get("message", data)
        except Exception:
            self.ready, self.sid = False, None
            raise

    def send(self, lane, job, prompt):
        if not lane["device_id"] or not lane["runtime"]:
            raise ValueError("configure device and runtime")
        if len(prompt) > 8000:
            raise ValueError("device prompt exceeds 8000 characters")
        args = dict(to=lane["device_id"], runtime=lane["runtime"], message=prompt,
                    message_id=job["dispatch_id"])
        if job.get("thread"):
            args["thread_id"] = job["thread"]
        message = self.call("send_device_message", args)
        return message["id"], message["thread_id"]

    def poll(self, job):
        return self.call("get_device_message", {"id": job["mid"]})

    def event(self, job):
        start = datetime.now(timezone.utc).replace(second=0, microsecond=0)
        end = start + timedelta(minutes=self.cfg["minutes"])
        post(self.cfg["events_url"], {
            "title": f"{job['lane']}: {job['title']}"[:120],
            "calendar_id": self.cfg["calendar_id"], "timezone": self.cfg["timezone"],
            "start_time": start.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "end_time": end.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "idempotency_key": job["dispatch_id"]}, self.cfg["api_key_env"])


def argv(value):
    if not isinstance(value, list) or not value or not all(isinstance(a, str) for a in value):
        raise ValueError("expected a command argument list")
    return value


class SSH:
    def __init__(self, root):
        self.root = root
        self.children = {}

    def send(self, lane, job, prompt):
        if job["status"] == "queued_cont":
            prompt += "\nOriginal brief:\n" + job["prompt"] + "\nPrevious result:\n" + job["replies"][-1]["reply"]
        mid = job["dispatch_id"]
        if not lane["host"]:
            raise ValueError("configure SSH host")
        command = shlex.join([*argv(lane["command"]), prompt])
        if lane.get("cwd"):
            command = "cd " + shlex.quote(lane["cwd"]) + " && " + command
        # A separate supervisor writes a durable receipt even if the loop stops.
        with (self.root / (mid + ".log")).open("wb") as log:
            self.children[mid] = subprocess.Popen([sys.executable, "-I", __file__, "_ssh", str(self.root), mid,
                              lane["host"], command], stdin=subprocess.DEVNULL, stdout=log,
                             stderr=subprocess.STDOUT, start_new_session=True)
        return mid, None

    def poll(self, job):
        mid = job["mid"]
        receipt = load_json(self.root / (mid + ".json"))
        if receipt is None:
            return {"status": "running"}
        child = self.children.pop(mid, None)
        if child:
            child.wait()
        receipt["reply"] = (self.root / (mid + ".log")).read_text(encoding="utf-8", errors="replace")
        return receipt


def supervise(root, mid, host, command):
    try:
        with (Path(root) / (mid + ".stderr")).open("wb") as errors:
            code = subprocess.call(["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10",
                                    "--", host, command], stderr=errors)
        if code:
            print((Path(root) / (mid + ".stderr")).read_text(encoding="utf-8", errors="replace"), flush=True)
    except OSError as exc:
        print(exc, flush=True)
        code = 255
    save(Path(root) / (mid + ".json"), {"status": "failed" if code else "answered", "code": code})


def enqueue(state, rows, lanes):
    if not isinstance(rows, list):
        raise ValueError("expected a jobs array")
    seen = {(j["repo"], j["key"]) for j in state["jobs"] if j["status"] in (*ACTIVE, "dispatching")}
    fields = ("key", "repo", "branch", "lane", "title", "prompt")
    for row in rows:
        if not isinstance(row, dict) or not all(isinstance(row.get(k), str) and row[k] for k in fields):
            raise ValueError("invalid job")
        lane = lanes[row["lane"]]
        if row.get("provider", lane["provider"]) != lane["provider"]:
            raise ValueError("job provider differs from lane")
        identity = row["repo"], row["key"]
        if identity not in seen:
            state["jobs"].append(dict({k: row[k] for k in fields}, status="queued", conts=0))
            seen.add(identity)


def log_error(job, action, exc):
    # Exceptions from HTTP or subprocess clients can include private arguments.
    job["error"] = f"{action}: {type(exc).__name__}"
    print(job["key"], job["error"], file=sys.stderr, flush=True)


class Runner:
    def __init__(self, root, config, lanes):
        self.root = root
        self.path = root / "queue_state.json"
        self.config = config
        self.lanes = lanes
        options = config["runner"]
        self.max_continues = options["max_continues"]
        if type(self.max_continues) is not int or self.max_continues < 0:
            raise ValueError("invalid max_continues")
        scholar = ScholarCal(options.get("scholarcal", {}))
        self.transports = {"scholarcal": scholar, "ssh": SSH(root)}
        self.calendar = {None: None, "none": None, "scholarcal": scholar.event}[options.get("calendar")]

    def tick(self, state):
        for job in state["jobs"]:
            if job["status"] == "dispatching":
                # Crash between network send and checkpoint. Never replay blindly.
                job.update(status="blocked", error="verify interrupted dispatch")
            if job["status"] != "running":
                continue
            try:
                msg = self.transports[job["transport"]].poll(job)
                status = msg["status"]
                if status not in ("answered", "expired", "failed"):
                    continue
                reply = msg.get("reply") or ""
                limited = LIMIT.search(reply)
            except Exception as exc:
                log_error(job, "poll", exc)
                continue
            if job.get("error", "").startswith("poll:"):
                job.pop("error")
            job.setdefault("replies", []).append(dict(status=status, reply=reply, at=time.time()))
            if limited:
                job["status"] = "blocked"
            elif "CONTINUE NEEDED" in reply or status != "answered":
                job["status"] = "queued_cont" if job["conts"] < self.max_continues else "failed"
            else:
                job["status"] = "done"
            if job["status"] != "queued_cont":
                job["finished"] = time.time()
            save(self.path, state)
            hook = self.lanes[job["lane"]].get("post_push")
            if hook and job["status"] == "done" and "PUSHED-TO-RELAY" in reply:
                try:
                    subprocess.run([*argv(hook), job["repo"], job["branch"]], check=True, timeout=300)
                    job["relay"] = {"ok": True}
                except Exception as exc:
                    job["relay"] = {"ok": False}
                    log_error(job, "post_push", exc)
                save(self.path, state)

    def dispatch(self, state):
        jobs = state["jobs"]
        for label, lane in self.lanes.items():
            pending = next((j for status in ("queued_cont", "queued") for j in jobs
                            if j["lane"] == label and j["status"] == status), None)
            if pending is None or (self.root / "STOP").exists():
                continue
            flying = sum(j["lane"] == label and j["status"] == "running" for j in jobs)
            maximum = lane["max_in_flight"]
            if type(maximum) is not int or maximum < 1:
                raise ValueError("invalid max_in_flight")
            if flying >= maximum:
                continue
            transport = self.transports[lane["transport"]]
            cap = percent(lane["usage_cap"])
            try:
                used = percent(sample(self.config, label, lane["provider"]))
            except Exception:
                used = 100
            state.setdefault("limits", {})[label] = dict(usedPercent=used, at=time.time())
            if used >= cap or (self.root / "STOP").exists():
                continue
            job = pending
            continuing = job["status"] == "queued_cont"
            prompt = RESUME if continuing else job["prompt"]
            if not continuing or lane["transport"] == "ssh":
                prompt = f"Repository: {job['repo']}\nBranch: {job['branch']}\n{prompt}"
            job.update(dispatch_id=str(uuid.uuid4()), transport=lane["transport"])
            previous = job["status"]
            job["status"] = "dispatching"
            save(self.path, state)
            job["status"] = previous
            try:
                mid, thread = transport.send(lane, job, prompt)
            except Exception as exc:
                job["status"] = "blocked"
                log_error(job, "dispatch", exc)
            else:
                job.update(mid=mid, thread=thread, status="running", started=time.time(),
                           conts=job["conts"] + int(continuing))
                save(self.path, state)
                if self.calendar:
                    try:
                        self.calendar(job)
                    except Exception as exc:
                        log_error(job, "calendar", exc)
            save(self.path, state)

    def run(self):
        with lock(self.root, "loop.lock"):
            self._loop()

    def _loop(self):
        while not (self.root / "STOP").exists():
            with lock(self.root):
                state = load_json(self.path, {"jobs": []})
                for job in state["jobs"]:
                    if job["status"] in ACTIVE and job["lane"] not in self.lanes:
                        raise ValueError("unknown queue lane")
                self.tick(state)
                self.dispatch(state)
                save(self.path, state)
                if not any(j["status"] in ACTIVE for j in state["jobs"]):
                    return
            time.sleep(60)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo")
    commands = parser.add_subparsers(dest="action")
    commands.add_parser("enqueue").add_argument("--from-jobs", type=Path, required=True)
    commands.add_parser("run")
    args = parser.parse_args()
    root = Path(state_dir(args.repo))
    lanes = load_json(root / "routing.json", {})["lanes"]
    if args.action == "enqueue":
        with lock(root):
            path = root / "queue_state.json"
            state = load_json(path, {"jobs": []})
            enqueue(state, json.loads(args.from_jobs.read_text(encoding="utf-8")), lanes)
            save(path, state)
    else:
        Runner(root, load_json(root / "config.json"), lanes).run()


if __name__ == "__main__":
    if sys.argv[1:2] == ["_ssh"]:
        supervise(*sys.argv[2:])
    else:
        main()
