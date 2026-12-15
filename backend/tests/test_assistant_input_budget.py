"""热修1(2026-12-15): 发给模型的上下文硬上限。

用户实测: 长会话整包历史 + 每轮思考(reasoning_content 3 万字级) + 工具往返
累积把单次请求顶到 ~12 万 token, 触发「输入过长…超过上下文窗口 128000」。
本文件锁定收口行为: 历史按 token 硬上限从最旧丢弃、单条正文/思考超长截断
并标注、工具轮超预算成对丢弃且在 system 注明截断; 预算内不误伤。
"""
from __future__ import annotations

import json
from typing import Any

import pytest

from app.custom.assistant import chat_service
from app.custom.assistant import tools as assistant_tools


async def _drain(gen) -> list[str]:
    return [line async for line in gen]


def _cjk(n: int) -> str:
    return "中" * n


def test_history_token_budget_drops_oldest_keeps_latest_question() -> None:
    history = [{"role": "user", "content": f"问题{i}"} for i in range(20)]
    history += [{"role": "assistant", "content": _cjk(3000)} for _ in range(20)]
    history.append({"role": "user", "content": "最新问题"})

    truncated, was_truncated = chat_service._truncate_history(history)

    assert was_truncated is True
    assert truncated[-1]["content"] == "最新问题"
    # 8000 token 硬上限: 每条 3000 字中文 ≈ 3000 token, 只容得下少量消息
    assert chat_service._estimate_input_tokens(truncated) <= chat_service._HISTORY_TOKEN_BUDGET
    # 从最旧丢弃: 最早的问题已不在窗口内
    assert all("问题0" != m["content"] for m in truncated)
    # 截断后仍以 user 开头
    assert truncated[0]["role"] == "user"


def test_history_reasoning_and_content_are_capped_with_markers() -> None:
    history = [
        {"role": "user", "content": "问"},
        {"role": "assistant", "content": "答" * 21000, "reasoning_content": "思" * 30000,
         "reasoning_context": "current"},
    ]

    truncated, was_truncated = chat_service._truncate_history(history, reasoning_context="current")

    assert was_truncated is True
    assistant = truncated[-1]
    assert len(assistant["content"]) <= chat_service._MAX_MESSAGE_CHARS
    assert assistant["content"].endswith(chat_service._TRUNCATED_MARK)
    assert len(assistant["reasoning_content"]) <= chat_service._MAX_REASONING_CHARS
    assert assistant["reasoning_content"].startswith("…[思考已截断]")


def test_small_history_is_untouched() -> None:
    history = [{"role": "user", "content": "问"}, {"role": "assistant", "content": "答"}]
    truncated, was_truncated = chat_service._truncate_history(history)
    assert truncated == [{"role": "user", "content": "问"}, {"role": "assistant", "content": "答"}]
    assert was_truncated is False


def test_shrink_tool_rounds_drops_oldest_pairs_and_keeps_latest() -> None:
    def round_block(i: int) -> list[dict[str, Any]]:
        return [
            {"role": "assistant", "tool_calls": [{"id": f"t{i}", "type": "function",
                                                 "function": {"name": "list_strategies", "arguments": "{}"}}],
             "content": "", "reasoning_content": "推理" * 200},
            {"role": "tool", "tool_call_id": f"t{i}", "content": json.dumps({"ok": True, "result": {"rows": ["x" * 500]}})},
        ]

    req_messages: list[dict[str, Any]] = [
        {"role": "system", "content": "s"},
        {"role": "user", "content": "最新问题"},
        *round_block(1), *round_block(2), *round_block(3),
    ]

    dropped = chat_service._shrink_tool_rounds(req_messages, budget_tokens=1000)

    assert dropped == 2
    # 最新一轮完整保留
    assert req_messages[-2]["tool_calls"][0]["id"] == "t3"
    assert req_messages[-1]["tool_call_id"] == "t3"
    # 旧轮成对消失, 无孤儿 tool 消息
    assert [m.get("tool_call_id") for m in req_messages if m["role"] == "tool"] == ["t3"]
    assert chat_service._estimate_input_tokens(req_messages) <= 1000


def test_shrink_tool_rounds_never_drops_the_only_round() -> None:
    req_messages: list[dict[str, Any]] = [
        {"role": "system", "content": "s"},
        {"role": "user", "content": "问"},
        {"role": "assistant", "tool_calls": [{"id": "t1", "type": "function",
                                             "function": {"name": "x", "arguments": "{}"}}]},
        {"role": "tool", "tool_call_id": "t1", "content": "大" * 5000},
    ]
    dropped = chat_service._shrink_tool_rounds(req_messages, budget_tokens=10)
    assert dropped == 0
    assert len(req_messages) == 4


async def test_chat_stream_shrinks_tool_rounds_annotates_and_continues(monkeypatch: pytest.MonkeyPatch) -> None:
    captured: dict[str, Any] = {}
    script = [
        {"tool_calls": [{"id": "one", "name": "list_strategies", "arguments": "{}"}]},
        {"tool_calls": [{"id": "two", "name": "list_strategies", "arguments": "{}"}]},
        {"text_pieces": ["结论"]},
    ]

    async def fake_round(messages, tool_schemas, *, temperature=0.3, timeout=240.0):
        captured.setdefault("rounds", []).append([dict(m) for m in messages])
        step = script.pop(0)
        for piece in step.get("text_pieces", []):
            yield {"type": "text", "delta": piece}
        yield {"type": "round_end", "tool_calls": step.get("tool_calls", []), "reasoning_content": "推" * 2500}

    async def big_execute(*args, **kwargs):
        return {"ok": True, "result": {"rows": [_cjk(800)]}}

    monkeypatch.setattr(chat_service, "ai_configured", lambda: True)
    monkeypatch.setattr(chat_service, "is_codex_cli_provider", lambda: False)
    monkeypatch.setattr(chat_service, "build_system_prompt", lambda *args, **kwargs: "系统提示")
    monkeypatch.setattr(chat_service, "current_ai_context_window", lambda: 4000)
    monkeypatch.setattr(chat_service, "current_ai_max_output_tokens", lambda: 100)
    monkeypatch.setattr(chat_service, "stream_openai_round", fake_round)
    monkeypatch.setattr(assistant_tools, "execute_assistant_tool", big_execute)

    events = [json.loads(line) for line in await _drain(chat_service.chat_stream(
        history=[{"role": "user", "content": "最新问题"}],
    ))]

    assert not [e for e in events if e["type"] == "error"]
    assert [e for e in events if e["type"] == "delta"] == [{"type": "delta", "content": "结论"}]
    assert len(captured["rounds"]) == 3
    # 后续轮请求里旧工具轮已成对丢弃, system 标注截断
    final = captured["rounds"][-1]
    tool_ids = [m.get("tool_call_id") for m in final if m["role"] == "tool"]
    assert tool_ids == ["two"]
    assert "工具往返已截断" in final[0]["content"]
    # 每轮发出前都压在窗口-输出预留内(守卫未拦 = 估算 ≤ 3900)
    assert all(chat_service._estimate_input_tokens(round_msgs) <= 3900 for round_msgs in captured["rounds"])


async def test_chat_stream_history_truncation_note_in_request(monkeypatch: pytest.MonkeyPatch) -> None:
    captured: dict[str, Any] = {}
    script = [{"text_pieces": ["好的"]}]

    async def fake_round(messages, tool_schemas, *, temperature=0.3, timeout=240.0):
        captured.setdefault("rounds", []).append([dict(m) for m in messages])
        step = script.pop(0)
        for piece in step.get("text_pieces", []):
            yield {"type": "text", "delta": piece}
        yield {"type": "round_end", "tool_calls": []}

    monkeypatch.setattr(chat_service, "ai_configured", lambda: True)
    monkeypatch.setattr(chat_service, "is_codex_cli_provider", lambda: False)
    monkeypatch.setattr(chat_service, "stream_openai_round", fake_round)
    history = [{"role": "user", "content": _cjk(3000)} for _ in range(20)]
    history.append({"role": "user", "content": "最新问题"})

    events = [json.loads(line) for line in await _drain(chat_service.chat_stream(history=history))]

    assert events[0]["type"] == "notice"
    system_prompt = captured["rounds"][0][0]["content"]
    assert "上下文超限" in system_prompt
    assert "…[已截断]" in system_prompt


def test_guard_error_message_is_actionable(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(chat_service, "current_ai_context_window", lambda: 100)
    monkeypatch.setattr(chat_service, "current_ai_max_output_tokens", lambda: 10)
    with pytest.raises(ValueError) as excinfo:
        chat_service._guard_input_budget([{"role": "user", "content": "中" * 200}])
    message = str(excinfo.value)
    assert "上下文窗口 100" in message
    assert "新对话" in message
    assert "设置 → AI" in message
