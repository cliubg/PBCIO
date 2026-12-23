from __future__ import annotations

from app.custom.assistant import tasks


def test_create_list_update_and_corrupt_file(tmp_path):
    created = tasks.create_task(tmp_path, {"title": "测试任务", "goal": "看最新一期", "params": {"snap": "2026-12-18"}})
    tid = created["task"]["id"]
    assert tid.startswith("task-")
    listed = tasks.list_tasks(tmp_path)["tasks"]
    assert listed[0]["title"] == "测试任务" and listed[0]["params"]["snap"] == "2026-12-18"
    updated = tasks.update_task(tmp_path, tid, {"conclusion": "完成", "status": "done"})
    assert updated["task"]["conclusion"] == "完成"
    assert updated["task"]["status"] == "done"
    (tmp_path / "user_data" / "research_tasks.json").write_text("{bad json", encoding="utf-8")
    assert tasks.list_tasks(tmp_path)["tasks"] == []
    try:
        tasks.create_task(tmp_path, {"title": "不应覆盖"})
        assert False, "损坏文件时不应覆盖写入"
    except ValueError as exc:
        assert "损坏" in str(exc)
    assert (tmp_path / "user_data" / "research_tasks.json").read_text(encoding="utf-8") == "{bad json"


def test_record_decision_appends_and_requires_note(tmp_path):
    created = tasks.create_task(tmp_path, {"title": "资产罗盘跨期对比", "method": "asset_compass", "params": {"from_date": "2025-12-31", "to_date": "2026-12-18"}})
    tid = created["task"]["id"]
    first = tasks.record_decision(tmp_path, tid, "确认保存该结论", {"conclusion": "高胜率高赔率组切换", "result_summary": "9 类资产变化"})
    assert first["task"]["status"] == "saved"
    assert first["task"]["conclusion"] == "高胜率高赔率组切换"
    assert first["task"]["decisions"][0]["note"] == "确认保存该结论"
    second = tasks.record_decision(tmp_path, tid, "再次确认")
    assert len(second["task"]["decisions"]) == 2
    assert second["task"]["conclusion"] == "高胜率高赔率组切换"
    try:
        tasks.record_decision(tmp_path, tid, "   ")
        assert False, "空决策应拒绝"
    except ValueError as exc:
        assert "不能为空" in str(exc)
    try:
        tasks.record_decision(tmp_path, "missing", "x")
        assert False, "未知任务应拒绝"
    except ValueError as exc:
        assert "未找到" in str(exc)
