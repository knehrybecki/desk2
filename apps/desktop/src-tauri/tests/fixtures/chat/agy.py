#!/usr/bin/env python3
"""Synthetic ACP peer: models, explicit ask policy and an inert permission request."""
import json
import os
import sys

assert sys.argv[1:] == ["acp"], sys.argv
assert os.environ.get("AGY_CLI_DISABLE_AUTO_UPDATE") == "true"
mode = os.environ.get("TEST_MODE", "normal")
sid = "fake-agy-session"
models = {
    "currentModelId": "gemini-4-neon-low",
    "availableModels": [
        {"modelId": "gemini-4-neon-low", "name": "Gemini Neon (Low)"},
        {"modelId": "gemini-4-neon-high", "name": "Gemini Neon (High)"},
    ],
}
# The mode Desk has to set, and the answer it has to give, for an agent with modes of its own.
wanted = os.environ.get("TEST_POLICY", "default")
answer = os.environ.get("TEST_ANSWER", "no")
policy = {"id": "mode", "type": "select", "category": "mode", "currentValue": "default",
          "options": [{"value": wanted, "name": "Wanted"}]}


def send(**msg):
    print(json.dumps(dict(jsonrpc="2.0", **msg)), flush=True)


def read():
    line = sys.stdin.readline()
    if not line:
        sys.exit(0)
    with open("frames", "a") as out:
        out.write(line)
    return json.loads(line)


while True:
    msg = read()
    method = msg.get("method")
    if method == "initialize":
        send(id=msg["id"], result={"protocolVersion": 1, "agentCapabilities": {"loadSession": True}})
    elif method in ("session/new", "session/load", "session/resume"):
        if mode == "provider-error":
            send(id=msg["id"], error={"code": -32000, "message": "This client is no longer supported for Gemini Code Assist for individuals; migrate to Antigravity."})
        else:
            send(id=msg["id"], result={"sessionId": sid, "models": models,
                                      "configOptions": [] if mode == "missing-policy" else [policy]})
    elif method == "session/set_model":
        assert msg["params"] == {"sessionId": sid, "modelId": "gemini-4-neon-high"}
        if mode == "model-error":
            send(id=msg["id"], error={"code": -32602, "message": "Model unavailable"})
        else:
            models["currentModelId"] = "gemini-4-neon-high"
            send(id=msg["id"], result={})
    elif method == "session/set_config_option":
        assert msg["params"] == {"sessionId": sid, "configId": "mode", "value": wanted}
        if mode == "policy-error":
            send(id=msg["id"], error={"code": -32601, "message": "unsupported"})
        else:
            confirmed = dict(policy, currentValue="auto" if mode == "wrong-policy" else wanted)
            send(id=msg["id"], result={"configOptions": [confirmed]})
    elif method == "session/prompt":
        assert msg["params"]["sessionId"] == sid
        send(method="session/update", params={"sessionId": sid, "update": {
            "sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "hello"}}})
        send(id=901, method="session/request_permission", params={"sessionId": sid,
            "toolCall": {"toolCallId": "inert-read", "title": "Read"},
            "options": [{"kind": "allow_once", "optionId": "yes"}, {"kind": "reject_once", "optionId": "no"}]})
        reply = read()
        assert reply["result"]["outcome"]["optionId"] == answer
        send(id=msg["id"], result={"stopReason": "end_turn"})
    else:
        raise AssertionError(msg)
