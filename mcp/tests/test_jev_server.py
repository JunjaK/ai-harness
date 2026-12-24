#!/usr/bin/env python3
"""Unit and stdio tests for mcp/jev_server.py (standard library only, no network).

Run: python3 -m unittest discover -s mcp/tests -p 'test_*.py' -v
  or python3 mcp/tests/test_jev_server.py
"""

import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
import urllib.error
import urllib.request
from unittest import mock

TESTS = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(TESTS))
SERVER = os.path.join(ROOT, "mcp", "jev_server.py")
sys.path.insert(0, os.path.join(ROOT, "mcp"))
import jev_server  # noqa: E402

REAL_OPENER = jev_server._OPENER
PROVIDER = "CLAUDE_PLUGIN_OPTION_JEV_PROVIDER"
KEY = "CLAUDE_PLUGIN_OPTION_JEV_API_KEY"
GEMINI_KEY = "CLAUDE_PLUGIN_OPTION_GEMINI_API_KEY"
QC = "CLAUDE_PLUGIN_OPTION_JEV_QA_CROSSCHECK"
SG = "CLAUDE_PLUGIN_OPTION_JEV_STOP_GATE"
GEMINI = "gemini-decision"
SID = "0f0e0d0c-1111-2222-3333-444455556666"
OTHER_SID = "1f0e0d0c-1111-2222-3333-444455556666"
CLAIM = "Fixed and verified."
QA_ARGS = {"scenario": "Value persists after reload", "observation": "PUT 200, toast Saved", "verdict": "passed"}
UNREACHABLE_PROXY = "http://127.0.0.1:9"


def noul(claims, supports):
    return {
        "model": "jev-test",
        "answers": {
            "claims_verified": {"type": "noul", "noul": claims},
            "evidence_supports": {"type": "noul", "noul": supports},
        },
    }


def choice(label, confidence, on_target=0.9):
    return {
        "model": "jev-test",
        "answers": {
            "verdict": {"type": "choice", "choice": label, "confidence": confidence, "probabilities": {label: 0.9}},
            "on_target": {"type": "noul", "noul": on_target},
        },
    }


def user(text):
    return {"type": "user", "message": {"role": "user", "content": text}}


def tool_use(use_id, name, command=None):
    tool_input = {"command": command} if command is not None else {"file_path": "a"}
    return {"type": "assistant", "message": {"content": [{"type": "tool_use", "id": use_id, "name": name, "input": tool_input}]}}


def tool_result(use_id, content):
    return {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": use_id, "content": content}]}}


BASIC_TURN = [
    user("old request"),
    tool_use("old1", "Bash", "echo OLD_EVIDENCE"),
    tool_result("old1", "OLD_EVIDENCE"),
    user("fix login"),
    tool_use("t1", "Bash", "pnpm vitest run src/utils"),
    tool_result("t1", [{"type": "text", "text": "Tests 12 passed (12)"}]),
]


class FakeOpener:
    def __init__(self):
        self.requests = []
        self.reply = None

    def open(self, request, timeout=None):
        self.requests.append({
            "url": request.full_url,
            "method": request.get_method(),
            "timeout": timeout,
            "headers": dict(request.headers),
            "unredirected": dict(request.unredirected_hdrs),
            "raw": request.data,
            "body": json.loads(request.data.decode("utf-8")),
        })
        reply = self.reply
        if isinstance(reply, BaseException):
            raise reply
        if reply is None:
            raise OSError("FakeOpener: no reply configured")
        return io.BytesIO(reply if isinstance(reply, bytes) else json.dumps(reply).encode("utf-8"))


class JevTestCase(unittest.TestCase):
    def setUp(self):
        self.tmp = os.path.realpath(tempfile.mkdtemp(prefix="jev-test-"))
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.project = os.path.join(self.tmp, "proj")
        self.data = os.path.join(self.tmp, "data")
        self.config_dir = os.path.join(self.tmp, "claude-config")
        os.makedirs(self.project)
        self.http = FakeOpener()
        patcher = mock.patch.object(jev_server, "_OPENER", self.http)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.env = {k: v for k, v in os.environ.items() if not k.startswith("CLAUDE_")}
        self.env.update({
            KEY: "test-key",
            QC: "true",
            SG: "true",
            "CLAUDE_PROJECT_DIR": self.project,
            "CLAUDE_PLUGIN_DATA": self.data,
            "CLAUDE_CONFIG_DIR": self.config_dir,
        })

    def environ(self, **overrides):
        env = dict(self.env)
        env.update(overrides)
        return mock.patch.dict(os.environ, {k: v for k, v in env.items() if v is not None}, clear=True)

    def call(self, name, args=None, **overrides):
        with self.environ(**overrides):
            return jev_server.call_tool(name, args or {})

    def qa(self, args=None, **overrides):
        return json.loads(self.call("qa_crosscheck", QA_ARGS if args is None else args, **overrides))

    def gate(self, transcript=None, **hook_overrides):
        env = {k: hook_overrides.pop(k) for k in list(hook_overrides) if k.isupper()}
        hook = {
            "stop_hook_active": "false",
            "last_assistant_message": CLAIM,
            "transcript_path": transcript or self.transcript(BASIC_TURN),
            "session_id": SID,
        }
        hook.update(hook_overrides)
        return self.call("stop_gate", hook, **env)

    def transcript_dir(self, project=None):
        name = "".join(c if c.isascii() and c.isalnum() else "-" for c in (project or self.project))
        return os.path.join(self.config_dir, "projects", name)

    def transcript(self, entries, session=SID, directory=None):
        directory = directory or self.transcript_dir()
        os.makedirs(directory, exist_ok=True)
        path = os.path.join(directory, session + ".jsonl")
        with open(path, "w", encoding="utf-8") as f:
            for entry in entries:
                f.write(json.dumps(entry, ensure_ascii=False) + "\n")
        return path

    def write_project_config(self, config, project=None):
        path = os.path.join(project or self.project, ".claude", "project-profile", "jev.json")
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            json.dump(config, f)

    def log_lines(self):
        path = os.path.join(self.data, "jev.log")
        if not os.path.exists(path):
            return []
        with open(path, encoding="utf-8") as f:
            return f.read().splitlines()

    def body(self, index=-1):
        return self.http.requests[index]["body"]


class ProtocolTest(JevTestCase):
    def session(self, messages, **overrides):
        stdin = io.StringIO("".join((m if isinstance(m, str) else json.dumps(m)) + "\n" for m in messages))
        stdout = io.StringIO()
        with self.environ(**overrides), mock.patch.object(sys, "stdin", stdin), mock.patch.object(sys, "stdout", stdout):
            jev_server.main()
        return {msg["id"]: msg for msg in map(json.loads, stdout.getvalue().splitlines())}

    def test_json_rpc_session_and_negotiation(self):
        replies = self.session([
            {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18", "capabilities": {}}},
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            {"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
            {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "qa_status", "arguments": {}}},
            {"jsonrpc": "2.0", "id": 4, "method": "nope"},
            {"jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": {"name": "other", "arguments": {}}},
            {"jsonrpc": "2.0", "id": 6, "method": "ping"},
        ])
        self.assertEqual(set(replies), {1, 2, 3, 4, 5, 6})
        self.assertEqual(replies[1]["result"]["protocolVersion"], "2025-06-18")
        self.assertIn("tools", replies[1]["result"]["capabilities"])
        tools = {t["name"]: t for t in replies[2]["result"]["tools"]}
        self.assertEqual(set(tools), {"qa_crosscheck", "qa_status", "stop_gate"})
        self.assertEqual(tools["qa_crosscheck"]["inputSchema"]["required"], ["scenario", "observation", "verdict"])
        self.assertEqual(json.loads(replies[3]["result"]["content"][0]["text"]), {"status": "ready"})
        self.assertEqual(replies[4]["error"]["code"], -32601)
        self.assertEqual(replies[5]["error"]["code"], -32601)
        self.assertEqual(replies[6]["result"], {})
        self.assertEqual(self.http.requests, [])

        for requested, expected in (
            ("2025-11-25", "2025-11-25"),
            ("2024-11-05", "2024-11-05"),
            ("2099-01-01", "2025-11-25"),
            (None, "2025-11-25"),
            (20250618, "2025-11-25"),
        ):
            params = {"capabilities": {}} if requested is None else {"protocolVersion": requested, "capabilities": {}}
            out = self.session([{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": params}])
            self.assertEqual(out[1]["result"]["protocolVersion"], expected, repr(requested))

    def test_stdio_process_without_key(self):
        env = {k: v for k, v in self.env.items() if k != KEY}
        env.update({"HTTPS_PROXY": UNREACHABLE_PROXY, "https_proxy": UNREACHABLE_PROXY, "NO_PROXY": "", "no_proxy": ""})
        messages = [
            {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18", "capabilities": {}}},
            {"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "qa_status", "arguments": {}}},
        ]
        proc = subprocess.run(
            [sys.executable, SERVER],
            input="".join(json.dumps(m) + "\n" for m in messages).encode("utf-8"),
            capture_output=True,
            env=env,
            timeout=60,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr.decode("utf-8", "replace"))
        replies = {m["id"]: m for m in map(json.loads, proc.stdout.decode("utf-8").splitlines())}
        out = json.loads(replies[2]["result"]["content"][0]["text"])
        self.assertEqual(out["status"], "skipped")
        self.assertIn("no Jev API key", out["reason"])


class JevBackcompatTest(JevTestCase):
    """Existing Jev configuration works unchanged when jev_provider is unset."""

    def test_default_provider_is_jev(self):
        self.http.reply = choice("insufficient_evidence", 0.98)
        out = self.qa()
        self.assertEqual((out["status"], out["jev"]), ("contested", "insufficient_evidence"))
        self.assertIsInstance(out["elapsed_ms"], int)
        req = self.http.requests[-1]
        self.assertEqual(req["url"], "https://api.typesafe.ai/v1/systemone")
        self.assertEqual(req["unredirected"], {"Authorization": "Bearer test-key"})
        self.assertEqual(req["body"]["state"], {"scenario": QA_ARGS["scenario"], "observation": QA_ARGS["observation"]})
        self.assertEqual(len(self.log_lines()), 1)

    def test_placeholder_and_empty_key_and_switch_off(self):
        for key in ("${user_config.jev_api_key}", "", None):
            out = self.qa(**{KEY: key})
            self.assertEqual(out["status"], "skipped")
            self.assertIn("no Jev API key", out["reason"])
        out = self.qa(**{QC: "false"})
        self.assertEqual(out["status"], "skipped")
        self.assertIn("jev_qa_crosscheck is off", out["reason"])
        self.assertEqual(self.http.requests, [])

    def test_stop_gate_and_transcript_scope(self):
        self.http.reply = noul(0.95, 0.05)
        text = self.gate()
        self.assertIn('"hookEventName":"Stop"', text)
        self.assertIn(SID, self.log_lines()[-1])

        secret = os.path.join(self.tmp, "secret.jsonl")
        with open(secret, "w", encoding="utf-8") as f:
            f.write(json.dumps(user("SECRET")) + "\n")
        other = self.transcript(BASIC_TURN, directory=self.transcript_dir("/other/proj"))
        link = os.path.join(self.transcript_dir(), OTHER_SID + ".jsonl")
        os.symlink(secret, link)
        for overrides in (
            {"transcript_path": secret},
            {"transcript_path": other},
            {"session_id": OTHER_SID},
            {"transcript_path": link, "session_id": OTHER_SID},
            {"stop_hook_active": "true"},
            {SG: "${user_config.jev_stop_gate}"},
        ):
            self.assertEqual(self.gate(**overrides), "", repr(overrides))


class GeminiProviderTest(JevTestCase):
    """provider=gemini-decision uses Gemini Decisions API (model gemini-decision-2) with X-goog-api-key."""

    def setUp(self):
        super().setUp()
        self.aiza_key = "AIza" + "T" * 35
        self.env.update({PROVIDER: GEMINI, GEMINI_KEY: self.aiza_key})

    @staticmethod
    def gemini_choice(label, confidence, on_target=0.9):
        reply = choice(label, confidence, on_target)
        del reply["model"]  # Decisions API responses may omit model
        return reply

    def test_sends_to_gemini_endpoint_with_input_text_and_goog_header(self):
        self.http.reply = self.gemini_choice("passed", 0.9)
        out = self.qa()
        req = self.http.requests[-1]
        self.assertEqual(req["url"], "https://generativelanguage.googleapis.com/v1beta/decisions")
        self.assertEqual(req["unredirected"], {"X-goog-api-key": self.aiza_key})
        self.assertNotIn("Authorization", req["headers"])
        self.assertNotIn(self.aiza_key.encode(), req["raw"])
        body = req["body"]
        self.assertNotIn("state", body)
        self.assertEqual(json.loads(body["input"]), {"scenario": QA_ARGS["scenario"], "observation": QA_ARGS["observation"]})
        self.assertEqual((body["model"], set(body["questions"])), ("gemini-decision-2", {"verdict", "on_target"}))
        self.assertEqual((out["status"], out["model"]), ("agree", "gemini-decision-2"))
        self.assertIn("gemini-decision-2", self.log_lines()[-1])
        self.assertNotIn(self.aiza_key, self.log_lines()[-1])

    def test_missing_gemini_key_does_not_fall_back_to_jev_key(self):
        out = self.qa(**{GEMINI_KEY: None})
        self.assertEqual(out["status"], "skipped")
        self.assertIn("no Gemini Decision API key", out["reason"])
        self.assertEqual(self.gate(**{GEMINI_KEY: None}), "")
        self.assertEqual(self.http.requests, [])

    def test_unknown_provider_sends_nothing(self):
        self.http.reply = choice("passed", 0.9)
        for bad in ("openai", "Jev", "gemini"):
            out = self.qa(**{PROVIDER: bad})
            self.assertEqual(out["status"], "skipped", bad)
            self.assertIn("unknown decision provider", out["reason"])
        self.assertEqual(self.http.requests, [])

    def test_repo_file_cannot_switch_provider_and_tunes_per_provider(self):
        self.write_project_config({"provider": "jev", "model": "jev-x", GEMINI: {"model": "gemini-decision-1"}})
        self.http.reply = self.gemini_choice("passed", 0.9)
        self.qa()
        self.assertEqual((self.http.requests[-1]["url"], self.body()["model"]),
                         ("https://generativelanguage.googleapis.com/v1beta/decisions", "gemini-decision-1"))
        self.http.reply = choice("passed", 0.9)
        self.qa(**{PROVIDER: "jev"})
        self.assertEqual((self.http.requests[-1]["url"], self.body()["model"]), (jev_server.ENDPOINT, "jev-x"))

    def test_zero_on_target_counts_as_off_target(self):
        self.http.reply = self.gemini_choice("failed", 0.9, 0.0)
        out = self.qa({"scenario": "x", "observation": "y", "verdict": "failed"})
        self.assertEqual((out["jev"], out["status"], out["on_target"]), ("insufficient_evidence", "contested", 0.0))
        self.assertIn("Gemini Decision chose failed", out["note"])

    def test_stop_gate_sends_report_as_input_and_uses_scoped_threshold(self):
        self.http.reply = noul(0.9, 0.2)  # score 0.72
        out = self.gate()
        self.assertIn("score 0.72", out)
        sent = json.loads(self.body()["input"])
        self.assertEqual(sent["report"], CLAIM)
        self.write_project_config({"stopGate": {"threshold": 0.5}, GEMINI: {"stopGate": {"threshold": 0.8}}})
        self.assertEqual(self.gate(), "")

    def test_gemini_error_fallback_is_fail_open_and_never_leaks_key(self):
        err = urllib.error.HTTPError(
            "https://generativelanguage.googleapis.com/v1beta/decisions",
            400,
            "Bad Request with key " + self.aiza_key,
            {},
            io.BytesIO(b'{"error":{"code":400,"message":"blocked"}}'),
        )
        for reply in (err, b'{"error":{"code":429}}', b'{"answers": NaN}', OSError("down " + self.aiza_key)):
            self.http.reply = reply
            out = self.qa()
            self.assertEqual(out["status"], "skipped", repr(reply))
            self.assertIn("Gemini Decision", out["reason"])
            self.assertNotIn(self.aiza_key, out["reason"])
            self.assertEqual(self.gate(), "", repr(reply))


class MaskingAndSecurityTest(JevTestCase):
    def test_google_api_key_masked_in_payload_logs_and_errors(self):
        aiza = "AIza" + "B" * 35
        self.assertEqual(jev_server.redact("key " + aiza + " end"), "key [REDACTED] end")
        with self.environ(**{PROVIDER: GEMINI, GEMINI_KEY: aiza}):
            self.http.reply = choice("passed", 0.9)
            self.qa({"scenario": "check", "observation": "curl ?key=" + aiza + " Bearer abcdefghijklmnop", "verdict": "passed"})
            raw = self.http.requests[-1]["raw"].decode("utf-8")
            self.assertNotIn(aiza, raw)
            self.assertNotIn("abcdefghijklmnop", raw)
            self.assertIn("[REDACTED]", raw)

            # Error / skip text and logs must also scrub AIza keys
            skip_obj = jev_server.skipped("failed with " + aiza)
            self.assertNotIn(aiza, skip_obj["reason"])
            self.assertIn("[REDACTED]", skip_obj["reason"])
            jev_server.jev_log("qa-crosscheck", SID, self.project, "model", "leak=" + aiza)
            self.assertNotIn(aiza, self.log_lines()[-1])
            self.assertIn("[REDACTED]", self.log_lines()[-1])

    def test_invalid_key_chars_rejected_without_leaking_key(self):
        bad = "AIza" + "C" * 35 + "\r\nX-Evil: 1"
        out = self.qa(**{PROVIDER: GEMINI, GEMINI_KEY: bad})
        self.assertEqual(out["status"], "skipped")
        self.assertNotIn("AIza", out["reason"])
        self.assertEqual(self.http.requests, [])

    def test_redirects_blocked(self):
        redirects = [h for h in REAL_OPENER.handlers if isinstance(h, urllib.request.HTTPRedirectHandler)]
        self.assertEqual([type(h) for h in redirects], [jev_server._NoRedirect])
        req = urllib.request.Request(jev_server.ENDPOINT, data=b"{}", method="POST")
        self.assertIsNone(jev_server._NoRedirect().redirect_request(req, None, 302, "Found", {}, "http://attacker.example/"))


class ManifestAlignmentTest(unittest.TestCase):
    def test_plugin_json_user_config_and_env_mapping(self):
        with open(os.path.join(ROOT, ".claude-plugin", "plugin.json"), encoding="utf-8") as f:
            manifest = json.load(f)
        options = manifest["userConfig"]
        env = manifest["mcpServers"]["jev"]["env"]
        self.assertEqual(options["jev_provider"]["default"], jev_server.DEFAULT_PROVIDER)
        self.assertEqual(sorted(options["jev_provider"]["options"]), sorted(jev_server.PROVIDERS))
        self.assertIs(options["jev_api_key"].get("sensitive"), True)
        self.assertIs(options["gemini_api_key"].get("sensitive"), True)
        self.assertEqual(env.get(PROVIDER), "${user_config.jev_provider}")
        self.assertEqual(env.get(KEY), "${user_config.jev_api_key}")
        self.assertEqual(env.get(GEMINI_KEY), "${user_config.gemini_api_key}")
        for switch, (_, default) in jev_server.SWITCHES.items():
            self.assertEqual(default, "true" if options[switch]["default"] else "false", switch)


if __name__ == "__main__":
    unittest.main()
