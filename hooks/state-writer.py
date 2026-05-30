#!/usr/bin/env python3
"""
Claude Code state tracking hook.
Auto-assigns a numeric ID per Claude Code session — no manual CC_FLOAT_ID needed.

How it works:
  - On SessionStart: assigns the next available ID (1, 2, 3...), writes to
    component_state_<id>.json, and auto-launches the octopus widget.
  - On subsequent events: looks up the session→ID mapping to find which
    state file to update.
  - ID assignment is persisted in ~/.claude/cc_float_sessions.json.
"""
import sys
import json
import os
import glob
import subprocess
import tempfile
import time
from datetime import datetime, timezone

MAX_RECENT_TOOLS = 20
MAX_NOTIFICATIONS = 10


def _home():
    return os.environ.get("USERPROFILE", os.environ.get("HOME", os.path.expanduser("~")))


def _claude_dir():
    return os.path.join(_home(), ".claude")


# ── Session → ID mapping ──────────────────────────────────────────────

def get_sessions_file():
    return os.path.join(_claude_dir(), "cc_float_sessions.json")


def load_session_map():
    try:
        with open(get_sessions_file(), "r", encoding="utf-8") as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return {}


def save_session_map(data):
    sessions_file = get_sessions_file()
    os.makedirs(os.path.dirname(sessions_file), exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(sessions_file), suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        os.replace(tmp, sessions_file)
    except Exception:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def find_next_id():
    """Return the smallest unused positive integer. Checks both lock files
    and the session map to avoid reassigning an ID still in use."""
    used = set()
    # Check lock files (cc_float_<id>.lock)
    for path in glob.glob(os.path.join(_claude_dir(), "cc_float_*.lock")):
        try:
            num = os.path.basename(path)[len("cc_float_"):-len(".lock")]
            if num.isdigit():
                used.add(int(num))
        except Exception:
            pass
    # Check state files (component_state_<id>.json)
    for path in glob.glob(os.path.join(_claude_dir(), "component_state_*.json")):
        try:
            num = os.path.basename(path)[len("component_state_"):-len(".json")]
            if num.isdigit():
                used.add(int(num))
        except Exception:
            pass
    # Check session map for currently-active IDs
    smap = load_session_map()
    for v in smap.values():
        if isinstance(v, str) and v.isdigit():
            used.add(int(v))
        elif isinstance(v, int):
            used.add(v)
    i = 1
    while i in used:
        i += 1
    return i


# ── File paths ─────────────────────────────────────────────────────────

def get_state_file(cc_id):
    return os.path.join(_claude_dir(), f"component_state_{cc_id}.json")


# ── IO utilities ───────────────────────────────────────────────────────

def sanitize(obj):
    if isinstance(obj, str):
        return obj.encode('utf-8', errors='surrogateescape').decode('utf-8', errors='replace')
    if isinstance(obj, dict):
        return {sanitize(k): sanitize(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [sanitize(v) for v in obj]
    return obj


def atomic_write(data, state_file):
    os.makedirs(os.path.dirname(state_file), exist_ok=True)
    data = sanitize(data)
    dirname = os.path.dirname(state_file)
    fd, tmp_path = tempfile.mkstemp(dir=dirname, suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        os.replace(tmp_path, state_file)
    except Exception:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass
        raise


def load_state(state_file):
    try:
        with open(state_file, "r", encoding="utf-8") as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return {
            "version": "1.0",
            "status": "inactive",
            "tasks": [],
            "recent_tools": [],
            "notifications": [],
        }


# ── Tool summary ───────────────────────────────────────────────────────

def tool_summary(tool_name, tool_input):
    if tool_name == "Bash":
        return tool_input.get("command", "")[:80]
    if tool_name in ("Edit", "Write"):
        return tool_input.get("file_path", "")[:80]
    if tool_name == "Read":
        return tool_input.get("file_path", "")[:80]
    if tool_name == "Grep":
        return tool_input.get("pattern", "")[:80]
    if tool_name == "Glob":
        return tool_input.get("pattern", "")[:80]
    if tool_name == "WebFetch":
        return tool_input.get("url", "")[:80]
    if tool_name == "WebSearch":
        return tool_input.get("query", "")[:80]
    if tool_name == "TaskCreate":
        return tool_input.get("subject", "")[:80]
    if tool_name == "Agent":
        return tool_input.get("description", "")[:80]
    return ""


# ── Main ───────────────────────────────────────────────────────────────

def main():
    try:
        raw = sys.stdin.buffer.read()
        if not raw:
            sys.exit(0)
        input_data = json.loads(raw.decode('utf-8', errors='surrogateescape'))
    except (json.JSONDecodeError, UnicodeDecodeError):
        sys.exit(0)

    event = input_data.get("hook_event_name", "")
    session_id = input_data.get("session_id", "")
    now = datetime.now(timezone.utc).isoformat()

    # Resolve which state file this session uses
    session_map = load_session_map()

    if event == "SessionStart":
        source = input_data.get("source", "")
        # Manual override via env var
        manual_id = os.environ.get("CC_FLOAT_ID", "").strip()

        if manual_id and manual_id.isdigit():
            # User explicitly set CC_FLOAT_ID — use it
            cc_id = manual_id
        elif session_id and session_id in session_map:
            # Resume: session already has an ID
            cc_id = session_map[session_id]
        elif source == "startup":
            # New session: auto-assign next available ID
            cc_id = str(find_next_id())
            if session_id:
                session_map[session_id] = cc_id
                save_session_map(session_map)
                # Write marker file so the Electron app detects this session
                marker_file = os.path.join(
                    _claude_dir(), "cc_sessions", f"{session_id}.json"
                )
                os.makedirs(os.path.dirname(marker_file), exist_ok=True)
                with open(marker_file, "w") as f:
                    json.dump({"octo_id": cc_id, "created_at": now}, f)
        else:
            # Non-startup without existing mapping — fall back to shared file
            cc_id = None
    else:
        # Look up existing session
        cc_id = session_map.get(session_id) if session_id else None

    # Determine state file path
    if cc_id:
        state_file = get_state_file(cc_id)
    else:
        # Fallback: shared state file (backward-compatible)
        state_file = os.path.join(_claude_dir(), "component_state.json")

    state = load_state(state_file)
    state["last_updated"] = now

    # ── Session Lifecycle ──
    if event == "SessionStart":
        state["session_id"] = session_id
        state["project_dir"] = input_data.get("cwd")
        state["status"] = "idle"
        state["tasks"] = []
        state["recent_tools"] = []
        state["notifications"] = []
        state["current_tool"] = None

    elif event == "SessionEnd":
        state["status"] = "inactive"
        state["current_tool"] = None
        # Clean up session mapping and marker
        if session_id and session_id in session_map:
            del session_map[session_id]
            save_session_map(session_map)
            marker_file = os.path.join(
                _claude_dir(), "cc_sessions", f"{session_id}.json"
            )
            try:
                os.unlink(marker_file)
            except OSError:
                pass

    elif event == "Stop":
        state["status"] = "idle"
        state["current_tool"] = None

    elif event == "PreCompact":
        state["status"] = "compacting"

    # ── Tool Execution ──
    elif event == "PostToolUse":
        tool_name = input_data.get("tool_name", "")
        tool_input = input_data.get("tool_input", {})
        state["status"] = "executing"
        state["current_tool"] = tool_name
        record = {
            "tool": tool_name,
            "description": tool_summary(tool_name, tool_input),
            "status": "success",
            "time": now,
        }
        state.setdefault("recent_tools", []).append(record)
        state["recent_tools"] = state["recent_tools"][-MAX_RECENT_TOOLS:]

    elif event == "PostToolUseFailure":
        tool_name = input_data.get("tool_name", "")
        state["status"] = "error"
        state["current_tool"] = tool_name
        record = {
            "tool": tool_name,
            "description": tool_summary(tool_name, input_data.get("tool_input", {})),
            "status": "failed",
            "time": now,
        }
        state.setdefault("recent_tools", []).append(record)
        state["recent_tools"] = state["recent_tools"][-MAX_RECENT_TOOLS:]

    # ── Notifications ──
    elif event == "Notification":
        ntype = input_data.get("notification_type", "")
        if ntype in ("permission_prompt", "idle_prompt"):
            state["status"] = "waiting_for_user"
        state.setdefault("notifications", []).append({
            "type": ntype,
            "message": input_data.get("message", ""),
            "time": now,
        })
        state["notifications"] = state["notifications"][-MAX_NOTIFICATIONS:]

    # ── Tasks ──
    elif event == "TaskCreated":
        state.setdefault("tasks", []).append({
            "id": input_data.get("task_id", ""),
            "subject": input_data.get("task_subject", ""),
            "description": input_data.get("task_description", ""),
            "status": "pending",
            "created_at": now,
        })

    elif event == "TaskCompleted":
        task_id = input_data.get("task_id", "")
        for task in state.get("tasks", []):
            if task.get("id") == task_id:
                task["status"] = "completed"
                task["completed_at"] = now
                break

    atomic_write(state, state_file)
    sys.exit(0)


if __name__ == "__main__":
    main()
