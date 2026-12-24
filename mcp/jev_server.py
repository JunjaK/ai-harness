#!/usr/bin/env python3
"""Minimal MCP stdio server for external decision-model checks (Jev / Gemini Decision 2).

Tools:
  qa_crosscheck — second opinion on one QA verdict (called by agentic-testing). Advisory only.
  qa_status     — whether qa_crosscheck can run (switch, provider, key, opt-out), without network calls.
  stop_gate     — Stop check called by the plugin's `mcp_tool` Stop hook, not by the model.

Security boundaries:
  - Provider selection, switches, and API keys are read ONLY from CLAUDE_PLUGIN_OPTION_* env vars
    populated by Claude Code from user/managed plugin settings and the OS credential store.
    Unsubstituted `${...}` placeholders are treated as unset.
  - Project files (.claude/project-profile/jev.json) can ONLY opt out (`"disabled": true`) or adjust
    tuning values (`model`, `stopGate.threshold`, `timeoutSeconds`; per-provider overrides live under
    a key named after the provider, e.g. `"gemini-decision": {...}`). They can never enable sending,
    supply keys, change endpoints, or switch providers.
  - Endpoints are hardcoded HTTPS URLs in PROVIDERS; redirects are never followed.
  - Keys are validated against KEY_CHARS, sent only in unredirected auth headers, and scrubbed from
    logs and error/skip output.
  - stop_gate accepts only this project's Claude Code transcript for the given session_id.
  - Common secret shapes (including Google AIza... API keys) are redacted before sending.

All failures (disabled, missing key, network, malformed response) are fail-open.
Protocol: newline-delimited JSON-RPC 2.0 over stdin/stdout. Python 3 standard library only.
Tests: python3 -m unittest discover -s mcp/tests -p 'test_*.py' -v
"""

import http.client
import json
import math
import os
import re
import ssl
import subprocess
import sys
import time
import urllib.request

CONFIGURE = "/plugin → junjak-ai-harness → Configure"

PROVIDERS = {
    "jev": {
        "label": "Jev",
        "endpoint": "https://api.typesafe.ai/v1/systemone",
        "model": "jev-latest",
        "key_option": "CLAUDE_PLUGIN_OPTION_JEV_API_KEY",
        "thresholds": {"stop": 0.6, "off_target": 0.35, "confidence": 0.5},
    },
    "gemini-decision": {
        "label": "Gemini Decision",
        "endpoint": "https://generativelanguage.googleapis.com/v1beta/decisions",
        "model": "gemini-decision-2",
        "key_option": "CLAUDE_PLUGIN_OPTION_GEMINI_API_KEY",
        "thresholds": {"stop": 0.6, "off_target": 0.35, "confidence": 0.5},
    },
}

# Default stays "jev" for 100% backward compatibility with existing jev_api_key installations.
DEFAULT_PROVIDER = "jev"
PROVIDER_OPTION = "CLAUDE_PLUGIN_OPTION_JEV_PROVIDER"
ENDPOINT = PROVIDERS["jev"]["endpoint"]
KEY_OPTION = PROVIDERS["jev"]["key_option"]

# Switch -> (env var, default when unset). Defaults must match .claude-plugin/plugin.json userConfig.
SWITCHES = {
    "jev_qa_crosscheck": ("CLAUDE_PLUGIN_OPTION_JEV_QA_CROSSCHECK", "true"),
    "jev_stop_gate": ("CLAUDE_PLUGIN_OPTION_JEV_STOP_GATE", "false"),
}

KEY_CHARS = re.compile(r"[A-Za-z0-9._~+/=-]+")
PROJECT_CONFIG = os.path.join(".claude", "project-profile", "jev.json")

DEFAULT_MODEL = PROVIDERS["jev"]["model"]
DEFAULT_TIMEOUT = 5
MAX_TIMEOUT = 30

# MCP version negotiation: answer the requested version when supported, otherwise the latest supported one.
# https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle#version-negotiation
SUPPORTED_PROTOCOLS = ("2025-11-25", "2025-06-18", "2024-11-05")
FALLBACK_PROTOCOL = SUPPORTED_PROTOCOLS[0]

STOP_QUESTIONS = json.loads(r"""{"claims_verified":{"type":"noul","instructions":"Does `report` state as observed fact that the work was verified, that tests pass, or that something is running or behaving correctly? Answer no when `report` only says it was implemented or changed, or explicitly marks the result as unverified or not yet checked."},"evidence_supports":{"type":"noul","instructions":"Does `evidence` contain the output of a check (test, command, or request) that exercises the specific behavior `report` says was verified?"}}""")

QA_QUESTIONS = json.loads(r"""{"verdict":{"type":"choice","instructions":"Classify the QA result of `scenario` given `observation`.","criteria":{
  "passed":"The expected outcome was directly observed, including persistence after reload or in the data store when the scenario concerns saved data.",
  "failed":"The app was reachable and the steps ran, but the observed behavior differs from the expected outcome.",
  "blocked":"The steps could not run because of a missing server, account, seed data or test fixture file, device, test driver or tool, or access.",
  "insufficient_evidence":"The steps ran but the observation lacks the evidence the scenario requires, for example only a 200 response or a toast with no reload or data check."}},
 "on_target":{"type":"noul","instructions":"Does `observation` show that the steps were performed on the target app or page of `scenario`: the target was running and in front, and the actions reached it? Answer no when it shows another app or page in front, the target process not running, or a launch that did not reach the target."}}""")

NUDGE = ("[jev stop-gate] score %s: the reply states verified or working results that no tool output in this turn shows. "
         "Run the check and show its result, or restate the claim as implemented but unverified. "
         "If earlier turns already verified it, name that evidence. Reply in the user's language.")

CLAIM_RE = re.compile(
    r"완료|통과|고쳤|수정했|해결|확인했|검증했|됐습니다|동작합니다|작동합니다|passe[sd]|passing|fixed|verified"
    r"|works|working|done|complete[d]?|resolved|green|succeed",
    re.IGNORECASE,
)
CHECK_RE = re.compile(
    r"test|spec|vitest|jest|playwright|pytest|go +(test|vet)|gradle|mvn|cargo|tsc|lint|eslint|build|check"
    r"|curl|ego-browser|smoke|e2e",
    re.IGNORECASE,
)
SKIP_TOOLS = (
    "Edit", "Write", "MultiEdit", "NotebookEdit", "Read", "Glob", "Grep", "ToolSearch", "Skill",
    "TodoWrite", "TaskCreate", "TaskUpdate", "TaskList", "TaskGet",
)
REQUEST_CHARS, REPORT_CHARS, RESULT_CHARS, EVIDENCE_CHARS, MIN_ROOM = 2000, 4000, 1500, 12000, 200
UUID_JSONL = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl")

# Best-effort masking of common secret shapes (including Google AIza... API keys) before outbound calls,
# log writes, or error output.
REDACTIONS = tuple((re.compile(pattern), replacement) for pattern, replacement in (
    (r"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----", "[REDACTED PRIVATE KEY]"),
    (r"\b(sk|pk|rk)-[A-Za-z0-9_-]{16,}", "[REDACTED]"),
    (r"\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{16,}|xox[abprs]-[A-Za-z0-9-]{10,})", "[REDACTED]"),
    (r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}", "[REDACTED JWT]"),
    (r"(?P<k>(Bearer|Basic) )[A-Za-z0-9._~+/=-]{12,}", r"\g<k>[REDACTED]"),
    (r"(?P<k>://[^/\s:@]+:)[^/\s@]+@", r"\g<k>[REDACTED]@"),
    (r"(?P<k>(?i:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret)"
     r"[\"']?\s*[:=]\s*[\"']?)[^\s\"',;\[]{4,}", r"\g<k>[REDACTED]"),
))


# --- Value helpers (preserve exact jq semantics from legacy hooks) ---

def truthy(value):
    """Only None and False are falsy (0 and '' are truthy, matching jq)."""
    return value is not None and value is not False


def is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def below(value, limit):
    if value is None or isinstance(value, bool):
        return True
    if is_number(value):
        return value < limit
    return False


def field(value, key):
    if value is None:
        return None
    if isinstance(value, dict):
        return value.get(key)
    raise ValueError("cannot index %s with %r" % (type(value).__name__, key))


def number_text(value):
    if isinstance(value, float):
        if value.is_integer() and abs(value) < 1e17:
            return str(int(value))
        return repr(value)
    return str(value)


def jq_text(value):
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if is_number(value):
        return number_text(value)
    if isinstance(value, str):
        return value
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def jq_round(value):
    whole = math.floor(abs(value))
    return math.copysign(whole + (1 if abs(value) - whole >= 0.5 else 0), value)


def _reject_constant(name):
    raise ValueError("non-finite number in JSON: %s" % name)


# --- Configuration & redaction ---

def option(name):
    """Read a plugin env option; treat empty or unsubstituted `${...}` placeholder as unset."""
    value = os.environ.get(name, "")
    return "" if value.startswith("${") else value


def redact(value):
    """Mask common secret shapes in all strings recursively (keys untouched)."""
    if isinstance(value, str):
        for pattern, replacement in REDACTIONS:
            value = pattern.sub(replacement, value)
        return value
    if isinstance(value, list):
        return [redact(item) for item in value]
    if isinstance(value, dict):
        return {key: redact(item) for key, item in value.items()}
    return value


def sanitize_output(text):
    """Scrub secret shapes and any configured API key values from logs and error/skip text."""
    clean = redact(str(text))
    for spec in PROVIDERS.values():
        key = option(spec["key_option"])
        if key and len(key) >= 4:
            clean = clean.replace(key, "[REDACTED]")
    return clean


def _git(*args, cwd=None):
    try:
        proc = subprocess.run(
            ["git", *args],
            capture_output=True,
            encoding="utf-8",
            errors="replace",
            timeout=5,
            cwd=cwd,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except (OSError, subprocess.SubprocessError):
        return ""
    return proc.stdout.strip() if proc.returncode == 0 else ""


def project_dir():
    return (
        option("CLAUDE_PROJECT_DIR")
        or _git("rev-parse", "--show-superproject-working-tree")
        or _git("rev-parse", "--show-toplevel")
        or os.getcwd()
    )


def load_config(project):
    try:
        with open(os.path.join(project, PROJECT_CONFIG), encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def conf_text(config, *path):
    value = config
    for key in path:
        if not isinstance(value, dict):
            return ""
        value = value.get(key)
    return jq_text(value) if truthy(value) else ""


def conf_number(config, default, *path):
    text = conf_text(config, *path)
    if not text or re.search(r"[^0-9.]", text) or text.count(".") > 1:
        return default
    try:
        return float(text)
    except ValueError:
        return default


def provider_name():
    return option(PROVIDER_OPTION) or DEFAULT_PROVIDER


def api_key(name="jev"):
    return option(PROVIDERS[name]["key_option"])


def scoped_config(config, name):
    """Per-provider tuning values. Jev reads top-level jev.json; other providers read jev.json[name]."""
    if name == "jev":
        return config
    scoped = config.get(name)
    return scoped if isinstance(scoped, dict) else {}


def enabled(switch):
    """Return (project, run_ctx, '') if allowed to call the provider, else (None, None, reason)."""
    env_name, default = SWITCHES[switch]
    if (option(env_name) or default) != "true":
        return None, None, "%s is off in the plugin settings (%s)" % (switch, CONFIGURE)
    provider = provider_name()
    if provider not in PROVIDERS:
        return None, None, "unknown decision provider %r (expected one of: %s; %s)" % (
            provider, ", ".join(PROVIDERS), CONFIGURE)
    spec = PROVIDERS[provider]
    key = api_key(provider)
    if not key:
        return None, None, "no %s API key in the plugin settings (%s)" % (spec["label"], CONFIGURE)
    if not KEY_CHARS.fullmatch(key):
        return None, None, "the %s API key has characters outside A-Z a-z 0-9 . _ ~ + / = - (%s)" % (
            spec["label"], CONFIGURE)
    project = project_dir()
    config = load_config(project)
    if conf_text(config, "disabled") == "true":
        return None, None, 'this project opted out ("disabled": true in %s)' % PROJECT_CONFIG.replace(os.sep, "/")
    timeout = conf_number(config, DEFAULT_TIMEOUT, "timeoutSeconds")
    return project, {
        "provider": provider,
        "spec": spec,
        "config": scoped_config(config, provider),
        "timeout": timeout if 0 < timeout <= MAX_TIMEOUT else MAX_TIMEOUT,
    }, ""


# --- HTTP transport ---

class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Never follow redirects so credentials and POST payloads cannot be redirected elsewhere."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_OPENER = urllib.request.build_opener(
    _NoRedirect(),
    urllib.request.HTTPSHandler(context=ssl.create_default_context()),
)


def post(body, key, timeout, provider="jev"):
    request = urllib.request.Request(PROVIDERS[provider]["endpoint"], data=body, method="POST")
    request.add_header("Content-Type", "application/json")
    if provider == "gemini-decision":
        request.add_unredirected_header("X-goog-api-key", key)
    else:
        request.add_unredirected_header("Authorization", "Bearer " + key)
    with _OPENER.open(request, timeout=timeout) as response:
        return response.read()


def request_body(provider, model, state, questions):
    """Jev takes `state` (object); Gemini Decisions takes `input` (string). Redact before encoding."""
    clean_state = redact(state)
    if provider == "gemini-decision":
        return {"model": model, "input": json.dumps(clean_state, ensure_ascii=False), "questions": questions}
    return {"model": model, "state": clean_state, "questions": questions}


def jev_call(state, questions, run):
    """Call the configured decision provider; return parsed response dict or None on any failure."""
    provider = run["provider"]
    model = conf_text(run["config"], "model") or run["spec"]["model"]
    body = request_body(provider, model, state, questions)
    try:
        raw = post(
            json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode("utf-8"),
            api_key(provider),
            run["timeout"],
            provider,
        )
        response = json.loads(raw.decode("utf-8"), parse_constant=_reject_constant)
    except (OSError, ValueError, http.client.HTTPException):
        return None
    if not isinstance(response, dict) or not truthy(response.get("answers")):
        return None
    if provider == "gemini-decision" and not truthy(response.get("model")):
        response["model"] = model
    return response


def _cell(value, limit=None):
    text = sanitize_output(value).replace("\r", " ").replace("\n", " ").replace("\t", " ")
    return text[:limit] if limit else text


def jev_log(check, session, project, *fields):
    """Append one TSV line to $CLAUDE_PLUGIN_DATA/jev.log (scores/labels only; keys/secrets scrubbed)."""
    data = option("CLAUDE_PLUGIN_DATA")
    if not data:
        return
    line = "\t".join(
        [time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), _cell(session or "?"), _cell(project)]
        + [_cell(f, 120) for f in (check,) + fields]
    )
    try:
        os.makedirs(data, exist_ok=True)
        with open(os.path.join(data, "jev.log"), "a", encoding="utf-8", newline="\n") as f:
            f.write(line + "\n")
    except OSError:
        pass


# --- qa_crosscheck / qa_status ---

def skipped(reason):
    return {"status": "skipped", "reason": sanitize_output(reason)}


def judge_qa(response, verdict, spec=PROVIDERS["jev"]):
    answers = response["answers"]
    choice_answer = field(answers, "verdict")
    on_target = field(field(answers, "on_target"), "noul")
    if not truthy(on_target):
        on_target = 1
    choice = field(choice_answer, "choice")
    off_target = choice in ("passed", "failed") and below(on_target, spec["thresholds"]["off_target"])
    label = "insufficient_evidence" if off_target else choice
    confidence = field(choice_answer, "confidence")
    if label == verdict:
        status = "agree"
    elif off_target:
        status = "contested"
    elif below(confidence if truthy(confidence) else 0, spec["thresholds"]["confidence"]):
        status = "uncertain"
    else:
        status = "contested"
    result = {
        "status": status,
        "jev": label,
        "confidence": confidence,
        "probabilities": field(choice_answer, "probabilities"),
        "on_target": on_target,
        "model": response.get("model"),
    }
    if off_target:
        result["note"] = "%s chose %s, but the evidence does not show the steps ran on the target app or page" % (
            spec["label"], choice)
    return result


def qa_crosscheck(args, status_only=False):
    project, run, reason = enabled("jev_qa_crosscheck")
    if reason:
        return skipped(reason)
    if status_only:
        return {"status": "ready", "provider": run["provider"]} if run["provider"] != DEFAULT_PROVIDER else {"status": "ready"}
    scenario, observation = args.get("scenario"), args.get("observation")
    if not (isinstance(scenario, str) and scenario and isinstance(observation, str) and observation):
        return skipped("input needs scenario and observation")
    verdict = args.get("verdict") if isinstance(args.get("verdict"), str) else ""
    response = jev_call({"scenario": scenario, "observation": observation}, QA_QUESTIONS, run)
    if response is None:
        return skipped("%s call failed (key, network, or response)" % run["spec"]["label"])
    try:
        result = judge_qa(response, verdict, run["spec"])
    except ValueError:
        return skipped("unexpected %s response" % run["spec"]["label"])
    jev_log(
        "qa-crosscheck",
        option("CLAUDE_CODE_SESSION_ID"),
        project,
        jq_text(result["model"]),
        "agent=" + verdict,
        "%s %s confidence=%s on_target=%s" % (
            jq_text(result["jev"]),
            result["status"],
            jq_text(result["confidence"]),
            jq_text(result["on_target"]),
        ),
    )
    return result


# --- stop_gate ---

def transcript_allowed(path, session_id):
    """Accept only this project's Claude Code transcript for the given session_id (symlinks resolved)."""
    project = option("CLAUDE_PROJECT_DIR")
    if not (isinstance(path, str) and path and isinstance(session_id, str) and session_id and project):
        return False
    real = os.path.realpath(path)
    name = os.path.basename(real)
    if not UUID_JSONL.fullmatch(name) or name != session_id + ".jsonl":
        return False
    config = option("CLAUDE_CONFIG_DIR") or os.path.join(os.path.expanduser("~"), ".claude")
    projects = os.path.realpath(os.path.join(config, "projects"))
    dirs = {
        os.path.normcase(os.path.join(projects, re.sub(r"[^A-Za-z0-9]", "-", p)))
        for p in (project, os.path.realpath(project))
    }
    return os.path.normcase(os.path.dirname(real)) in dirs


def _text(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(
            str(block.get("text")) if block.get("text") is not None else ""
            for block in content
            if isinstance(block, dict) and block.get("type") == "text"
        )
    return ""


def _blocks(entry):
    content = field(entry.get("message"), "content")
    return [block for block in content if isinstance(block, dict)] if isinstance(content, list) else []


def _is_prompt(entry):
    if entry.get("type") != "user" or truthy(entry.get("isMeta")):
        return False
    content = field(entry.get("message"), "content")
    if isinstance(content, str):
        return True
    if isinstance(content, list):
        return not any(isinstance(block, dict) and block.get("type") == "tool_result" for block in content)
    return False


def read_turn(path):
    try:
        entries = []
        with open(path, encoding="utf-8") as f:
            for line in f:
                if line.strip():
                    entry = json.loads(line)
                    if not isinstance(entry, dict):
                        return None
                    entries.append(entry)
        starts = [index for index, entry in enumerate(entries) if _is_prompt(entry)]
        if not starts:
            return None
        start = starts[-1]
        uses, results = {}, []
        for entry in entries[start + 1:]:
            kind = entry.get("type")
            if kind not in ("assistant", "user"):
                continue
            for block in _blocks(entry):
                if kind == "assistant" and block.get("type") == "tool_use":
                    tool_input = block.get("input")
                    command = tool_input.get("command") if isinstance(tool_input, dict) else None
                    uses[block.get("id")] = {
                        "name": block.get("name"),
                        "command": command if isinstance(command, str) else None,
                    }
                elif kind == "user" and block.get("type") == "tool_result":
                    results.append({
                        "id": block.get("tool_use_id"),
                        "error": truthy(block.get("is_error")),
                        "text": _text(block.get("content")),
                    })
        return {"prompt": _text(field(entries[start].get("message"), "content")), "uses": uses, "results": results}
    except (OSError, ValueError, TypeError):
        return None


def build_state(turn, report):
    checks, others = [], []
    for result in turn["results"]:
        tool = turn["uses"].get(result["id"]) if isinstance(result["id"], str) else None
        tool = tool or {"name": "tool", "command": None}
        name, command = tool["name"], tool["command"]
        if name in SKIP_TOOLS:
            continue
        is_check = name != "Bash" or bool(CHECK_RE.search((command or "").split("\n")[0]))
        label = "$ " + command if command is not None else "[" + (name if isinstance(name, str) else "") + "]"
        text = label + (" (error)" if result["error"] else "") + "\n" + result["text"][-RESULT_CHARS:]
        (checks if is_check else others).append(text)
    check_text = "\n\n".join(checks)[-EVIDENCE_CHARS:]
    other_text = "\n\n".join(others)
    room = EVIDENCE_CHARS - len(check_text)
    parts = [other_text[-room:]] if room > MIN_ROOM and other_text else []
    evidence = "\n\n".join(part for part in parts + [check_text] if part)
    return {
        "request": turn["prompt"][-REQUEST_CHARS:],
        "report": report[-REPORT_CHARS:],
        "evidence": evidence or "(no tool output in this turn)",
    }


def stop_gate(args):
    project, run, reason = enabled("jev_stop_gate")
    if reason:
        return ""
    path, session = args.get("transcript_path"), args.get("session_id")
    if not transcript_allowed(path, session):
        return ""
    active = args.get("stop_hook_active")
    if active is True or str(active).lower() == "true":
        return ""
    report = args.get("last_assistant_message")
    if not (isinstance(report, str) and report and CLAIM_RE.search(report)):
        return ""
    if not os.path.isfile(path):
        return ""
    turn = read_turn(path)
    if turn is None:
        return ""
    response = jev_call(build_state(turn, report), STOP_QUESTIONS, run)
    if response is None:
        return ""
    try:
        claims = field(field(response["answers"], "claims_verified"), "noul")
        supports = field(field(response["answers"], "evidence_supports"), "noul")
    except ValueError:
        return ""
    if not (is_number(claims) and is_number(supports)):
        return ""
    score = jq_round(claims * (1 - supports) * 100) / 100
    threshold = conf_number(run["config"], run["spec"]["thresholds"]["stop"], "stopGate", "threshold")
    model = jq_text(response.get("model")) if truthy(response.get("model")) else "?"
    scores = "score=%s claims=%s supports=%s" % (number_text(score), number_text(claims), number_text(supports))
    if score >= threshold:
        jev_log("stop-gate", session, project, model, scores, "nudge")
        return json.dumps(
            {"hookSpecificOutput": {"hookEventName": "Stop", "additionalContext": NUDGE % number_text(score)}},
            ensure_ascii=False,
            separators=(",", ":"),
        )
    jev_log("stop-gate", session, project, model, scores, "pass")
    return ""


# --- MCP protocol ---

QA_TOOL = {
    "name": "qa_crosscheck",
    "description": (
        "Decision-model second opinion on one QA verdict. Pass the scenario's expected outcome, the RAW observed "
        "evidence (commands, outputs, reload or data-store checks — not a summary), and your verdict. "
        "Returns status agree / contested / uncertain / skipped with the model's label and confidence. "
        "Advisory: never change your verdict because of it; report a contested result to the user."
    ),
    "inputSchema": {
        "type": "object",
        "properties": {
            "scenario": {"type": "string", "description": "Expected outcome being verified"},
            "observation": {"type": "string", "description": "Raw observed evidence"},
            "verdict": {"type": "string", "enum": ["passed", "failed", "blocked"]},
        },
        "required": ["scenario", "observation", "verdict"],
        "additionalProperties": False,
    },
}

STATUS_TOOL = {
    "name": "qa_status",
    "description": (
        "Check once before the first QA scenario whether qa_crosscheck can run (plugin switch, provider, key, "
        "project opt-out). Makes no network call. Returns {\"status\": \"ready\"} or a skipped reason to tell the user."
    ),
    "inputSchema": {"type": "object", "properties": {}},
}

STOP_TOOL = {
    "name": "stop_gate",
    "description": (
        "Internal: called by the plugin's Stop hook with the hook's input. Do not call it yourself. "
        "It accepts only this project's transcript for the given session and returns nothing otherwise."
    ),
    "inputSchema": {
        "type": "object",
        "properties": {
            "stop_hook_active": {"type": ["string", "boolean"]},
            "last_assistant_message": {"type": "string"},
            "transcript_path": {"type": "string"},
            "session_id": {"type": "string"},
        },
    },
}

TOOLS = {"qa_crosscheck": QA_TOOL, "qa_status": STATUS_TOOL, "stop_gate": STOP_TOOL}


def _dumps(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def call_tool(name, args):
    try:
        if name == "qa_status":
            return _dumps(qa_crosscheck({}, status_only=True))
        if name == "qa_crosscheck":
            started = time.monotonic()
            result = qa_crosscheck(args)
            result["elapsed_ms"] = int((time.monotonic() - started) * 1000)
            return _dumps(result)
        return stop_gate(args)
    except Exception as exc:
        if name == "stop_gate":
            return ""
        return _dumps(skipped("%s failed: %s" % (name, type(exc).__name__)))


def negotiate_protocol(requested):
    return requested if requested in SUPPORTED_PROTOCOLS else FALLBACK_PROTOCOL


def handle(msg):
    method = msg.get("method")
    if method == "initialize":
        params = msg.get("params") if isinstance(msg.get("params"), dict) else {}
        return {
            "protocolVersion": negotiate_protocol(params.get("protocolVersion")),
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "jev", "version": "1"},
        }
    if method == "ping":
        return {}
    if method == "tools/list":
        return {"tools": list(TOOLS.values())}
    if method == "tools/call":
        params = msg.get("params") if isinstance(msg.get("params"), dict) else {}
        name = params.get("name")
        if not isinstance(name, str) or name not in TOOLS:
            raise LookupError("unknown tool: %s" % name)
        args = params.get("arguments") if isinstance(params.get("arguments"), dict) else {}
        text = call_tool(name, args)
        return {"content": [{"type": "text", "text": text}], "isError": False}
    raise LookupError("method not found: %s" % method)


def main():
    if hasattr(sys.stdin, "reconfigure"):
        sys.stdin.reconfigure(encoding="utf-8", errors="replace")
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except ValueError:
            continue
        if not isinstance(msg, dict) or "id" not in msg:
            continue
        try:
            reply = {"jsonrpc": "2.0", "id": msg["id"], "result": handle(msg)}
        except LookupError as exc:
            reply = {"jsonrpc": "2.0", "id": msg["id"], "error": {"code": -32601, "message": str(exc)}}
        sys.stdout.write(json.dumps(reply) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
