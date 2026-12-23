from __future__ import annotations

from types import SimpleNamespace

from app.custom.assistant import actions, tasks
from app.custom.assistant import tools as assistant_tools
from app.custom.assistant import tasks as task_store
from app.custom.pbcio import assistant_tools as pbcio_tools


def test_schemas_include_compass_and_task_tools():
    names = {item["function"]["name"] for item in pbcio_tools.schemas()}
    for name in ("compass_list_snapshots", "compass_get_snapshot", "compass_compare_snapshots", "compass_explain_asset", "compass_task_create", "compass_task_get", "compass_task_update", "compass_save_decision"):
        assert name in names
    assert "compass_save_decision" in actions.ACTION_TOOLS
    assert actions.ACTION_SPECS["compass_save_decision"].confirmation == "always"
    resolved = actions.resolve_action_context({"page_id": "ai.workspace", "action_ids": ["compass_save_decision"]})
    assert resolved.allows("compass_save_decision")
    assert resolved.page_id == "ai.workspace"


def test_compass_handlers_return_tool_results():
    ctx = SimpleNamespace(data_dir=None)
    listed = pbcio_tools.compass_list_snapshots({}, ctx)
    assert listed["latest"] == "2026-12-18"
    comp = pbcio_tools.compass_compare_snapshots({"from_date": "2025-12-31", "to_date": "2026-12-18"}, ctx)
    assert any(row["name"] == "核心美债" for row in comp["assets"])
    exp = pbcio_tools.compass_explain_asset({"asset": "美债", "date": "2026-12-18"}, ctx)
    assert exp["quad"] == "M1"


def test_task_tools_and_save_decision(tmp_path):
    ctx = SimpleNamespace(data_dir=tmp_path)
    created = pbcio_tools.compass_task_create({"title": "资产罗盘跨期对比", "goal": "比较两期变化", "method": "asset_compass", "params": {"from_date": "2025-12-31", "to_date": "2026-12-18"}}, ctx)
    task_id = created["task"]["id"]
    got = pbcio_tools.compass_task_get({"task_id": task_id}, ctx)
    assert got["task"]["title"] == "资产罗盘跨期对比"
    updated = pbcio_tools.compass_task_update({"task_id": task_id, "conclusion": "高胜率高赔率组切换"}, ctx)
    assert updated["task"]["conclusion"] == "高胜率高赔率组切换"
    saved = pbcio_tools.compass_save_decision({"task_id": task_id, "decision_note": "确认保存该结论"}, ctx)
    assert saved["action_ok"] is True
    assert saved["task"]["status"] == "saved"
    assert len(saved["task"]["decisions"]) == 1
    assert saved["task"]["decisions"][0]["note"] == "确认保存该结论"
    listed = task_store.list_tasks(tmp_path)["tasks"]
    assert len(listed) == 1
