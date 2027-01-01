#!/usr/bin/env python3
"""A local stdio peer. Fail on the wrong sequence or a second live agent."""
import json
import os
import sys

args = sys.argv[1:]
mode = os.environ.get("TEST_AGENT", "codex")
session = "0197a3d8-d0e2-7107-831b-a43876e3ef18"
resume = os.environ.get("TEST_RESUME") == "1"
with open("starts", "a") as log:
    print(os.getpid(), *args, file=log)
if os.path.exists("pid"):
    try:
        os.kill(int(open("pid").read()), 0)
    except ProcessLookupError:
        pass
    else:
        open("overlap", "w").close()
        sys.exit(9)
with open("pid", "w") as pid:
    print(os.getpid(), file=pid)


def send(**msg):
    print(json.dumps(msg), flush=True)


def read(method=None):
    line = sys.stdin.readline()
    if not line:
        sys.exit(0)
    msg = json.loads(line)
    if method:
        assert msg["method"] == method, msg
    return msg


if mode == "terminal":
    import time
    assert args in [["resume", session], ["--resume", session], ["--session", session]], args
    open("terminal", "w").close()
    time.sleep(30)
    sys.exit()

if mode == "claude":
    assert "-p" in args and "--verbose" in args
    for flag in ["--input-format", "--output-format"]:
        assert args[args.index(flag) + 1] == "stream-json"
    assert "--include-partial-messages" in args and "--permission-prompt-tool" in args
    assert args[args.index("--permission-prompt-tool") + 1] == "stdio"
    assert "--model=example" in args and "--effort=high" in args
    assert os.environ["CLAUDE_CONFIG_DIR"].endswith("selected")
    assert ("--resume=" + session in args) == resume

    def next_message():
        """The next line that is not a question to the CLI itself. Such a question gets its answer at once."""
        while True:
            msg = read()
            asked = msg.get("request", {})
            if asked.get("subtype") in ["set_model", "set_permission_mode", "apply_flag_settings"]:
                with open("adjusted", "a") as log:
                    print(json.dumps(asked, sort_keys=True), file=log)
                kind = "error" if asked.get("model") == "unknown" else "success"
                send(type="control_response", response={"subtype": kind, "request_id": msg["request_id"]})
                continue
            if asked.get("subtype") != "get_context_usage":
                return msg
            send(type="control_response", response={"subtype": "success", "request_id": msg["request_id"], "response": {"totalTokens": 5}})

    while True:
        prompt = next_message()["message"]["content"]
        send(type="system", subtype="init", session_id=session)
        if prompt == "background":
            helper = {"parent_tool_use_id": "helper"}
            send(type="assistant", message={"content": [{"type": "tool_use", "name": "Agent", "id": "helper", "input": {"subagent_type": "Explore"}}]})
            send(type="user", message={"content": [{"type": "tool_result", "tool_use_id": "helper", "content": "started"}]}, tool_use_result={"isAsync": True})
            send(type="result", subtype="success", result="")
            # The helper works on after the answer. When it is done, the CLI answers without a message.
            send(type="assistant", message={"content": [{"type": "tool_use", "name": "Read", "id": "step", "input": {}}]}, **helper)
            send(type="user", message={"content": [{"type": "tool_result", "tool_use_id": "step", "content": "ok"}]}, **helper)
            send(type="system", subtype="task_notification", tool_use_id="helper")
            send(type="system", subtype="init", session_id=session)
            send(type="stream_event", event={"type": "message_start"})
            send(type="stream_event", event={"type": "content_block_delta", "delta": {"type": "text_delta", "text": "found"}})
            send(type="result", subtype="success", result="found", origin={"kind": "task-notification"})
            continue
        send(type="stream_event", event={"type": "content_block_delta", "delta": {"type": "text_delta", "text": prompt}})
        send(type="assistant", message={"content": [{"type": "text", "text": prompt}, {"type": "tool_use", "name": "Read", "id": "tool", "input": {}}]})
        send(type="control_request", request_id="q", request={"subtype": "can_use_tool", "tool_name": "Read", "input": {}})
        reply = next_message()
        if prompt == "cancel":
            assert reply["request"]["subtype"] == "interrupt"
        else:
            assert reply["response"]["request_id"] == "q"
            # Desk may put a note before the words.
            assert prompt.endswith(reply["response"]["response"]["behavior"])
        send(type="result", subtype="success")

if mode == "fallback":
    if args == ["app-server"]:
        sys.exit("error: unrecognized subcommand 'app-server'")
    assert args[0] == "exec" and "--json" in args
    assert args[args.index("--sandbox") + 1] == "read-only"
    assert sys.stdin.read() == "test\n"
    send(type="thread.started", thread_id=session)
    send(type="turn.completed")
    sys.exit()

if mode in ["codex", "reject"]:
    assert args == ["app-server"], args
    init = read("initialize")
    assert init["params"]["clientInfo"]["name"]
    if mode == "reject":
        send(id=init["id"], error={"code": -32000, "message": "access denied"})
        sys.exit()
    send(id=init["id"], result={"userAgent": "test"})
    assert "id" not in read("initialized")
    start = read("thread/resume" if resume else "thread/start")
    assert start["params"].get("threadId") == (session if resume else None)
    if resume:
        assert start["params"]["excludeTurns"] is True
        assert "model" not in start["params"]
    assert start["params"]["approvalsReviewer"] == "user"
    assert start["params"]["approvalPolicy"] == "untrusted"
    assert start["params"]["sandbox"] == "read-only"
    send(id=start["id"], result={"thread": {"id": session}})
    for num in range(10):
        turn = read()
        params = turn["params"]
        turn_id = str(num)
        ids = {"threadId": session, "turnId": turn_id}
        if turn["method"] == "thread/compact/start":
            assert params == {"threadId": session}
            started = {"threadId": session, "turn": {"id": turn_id}}
            # The empty answer can come before the turn starts or after.
            if num % 2:
                send(method="turn/started", params=started)
            send(id=turn["id"], result={})
            if not num % 2:
                send(method="turn/started", params=started)
            item = {"type": "contextCompaction", "id": "c"}
            send(method="item/started", params=dict(ids, item=item))
            if num == 2:
                error = {"message": "no room for a summary"}
                send(method="turn/completed", params={"threadId": session, "turn": {"id": turn_id, "status": "failed", "error": error}})
                continue
            send(method="item/completed", params=dict(ids, item=item))
            send(method="turn/completed", params={"threadId": session, "turn": {"id": turn_id, "status": "completed"}})
            continue
        assert turn["method"] == "turn/start"
        assert params["threadId"] == session and params["model"] == "example" and params["effort"] == "high"
        prompt = params["input"][0]["text"]
        send(method="item/agentMessage/delta", params=dict(ids, threadId="other", itemId="a", delta="wrong"))
        send(method="turn/started", params={"threadId": session, "turn": {"id": turn_id}})
        send(id=turn["id"], result={"turn": {"id": turn_id}})
        send(method="item/agentMessage/delta", params=dict(ids, itemId="a", delta=prompt))
        send(method="item/completed", params=dict(ids, item={"id": "a", "type": "agentMessage", "text": prompt}))
        patch = prompt == "deny"
        kind = "fileChange" if patch else "commandExecution"
        item = {"type": kind, "id": "tool", "command": "ls", "changes": [{"path": "one"}]}
        send(method="item/started", params=dict(ids, item=item))
        rid = "007" if patch else 7
        send(id=rid, method="item/" + kind + "/requestApproval", params=dict(ids, itemId="tool", command="ls"))
        if prompt == "cancel":
            req = read("turn/interrupt")
            assert req["params"] == ids
            send(id=req["id"], result={})
            # The RPC acknowledgement may precede the final notification.
            continue
        else:
            answer = read()
            assert answer["id"] == rid and answer["result"]["decision"] == ("decline" if patch else "accept")
        status = "interrupted" if prompt == "cancel" else "completed"
        send(method="turn/completed", params={"threadId": session, "turn": {"id": turn_id, "status": status}})
else:
    assert args == (["--acp", "--approval-mode", "default"] if mode == "gemini" else ["acp"]), args
    if mode == "gemini":
        assert os.environ["NO_BROWSER"] == "true"
    init = read("initialize")
    assert init["jsonrpc"] == "2.0" and init["params"]["protocolVersion"] == 1
    caps = {"loadSession": True} if mode == "gemini" else {"sessionCapabilities": {"resume": {}}}
    send(jsonrpc="2.0", id=init["id"], result={"protocolVersion": 1, "agentCapabilities": caps})
    start = read(("session/load" if mode == "gemini" else "session/resume") if resume else "session/new")
    assert start["params"].get("sessionId") == (session if resume else None)
    assert os.path.samefile(start["params"]["cwd"], ".") and start["params"]["mcpServers"] == []
    if resume:
        send(jsonrpc="2.0", method="session/update", params={"sessionId": session, "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "old"}}})
    send(jsonrpc="2.0", id=start["id"], result={
        "sessionId": session,
        "modes": {"currentModeId": "default", "availableModes": [{"id": "default", "name": "Ask"}]},
        "models": {"currentModelId": "example", "availableModels": [{"modelId": "example", "name": "Example"}]},
    })
    while True:
        policy = read("session/set_mode")
        assert policy["params"] == {"sessionId": session, "modeId": "default"}
        send(jsonrpc="2.0", id=policy["id"], result={})
        turn = read("session/prompt")
        assert turn["params"]["sessionId"] == session
        prompt = turn["params"]["prompt"][0]["text"]
        send(jsonrpc="2.0", id=41, method="session/request_permission", params={"sessionId": "other", "options": []})
        assert read()["result"]["outcome"]["outcome"] == "cancelled"
        for update in [{"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": prompt}},
                       {"sessionUpdate": "tool_call", "toolCallId": "tool", "title": "Read"}]:
            send(jsonrpc="2.0", method="session/update", params={"sessionId": session, "update": update})
        opts = [{"kind": "allow_always", "optionId": "never"}, {"kind": "allow_once", "optionId": "a"}, {"kind": "reject_once", "optionId": "b"}]
        send(jsonrpc="2.0", id=42, method="session/request_permission", params={"sessionId": session, "toolCall": {"toolCallId": "tool", "title": "Read"}, "options": opts})
        if prompt == "cancel":
            replies = [read(), read()]
            assert any(r.get("method") == "session/cancel" and r["params"]["sessionId"] == session and "id" not in r for r in replies)
            assert any(r.get("id") == 42 and r["result"]["outcome"]["outcome"] == "cancelled" for r in replies)
        else:
            answer = read()
            assert answer["id"] == 42 and answer["jsonrpc"] == "2.0"
            assert answer["result"]["outcome"] == {"outcome": "selected", "optionId": "a" if prompt == "allow" else "b"}
        send(jsonrpc="2.0", id=turn["id"], result={"stopReason": "cancelled" if prompt == "cancel" else "end_turn"})
