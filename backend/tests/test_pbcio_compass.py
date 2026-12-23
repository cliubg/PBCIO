from __future__ import annotations

import pytest

from app.custom.pbcio import compass


def test_list_snapshots_returns_132_dates():
    out = compass.list_snapshots()
    assert len(out["dates"]) == 132
    assert out["dates"][0] == "2016-01-29"
    assert out["latest"] == "2026-12-18"
    assert out["method_id"] == "asset_compass"


def test_get_snapshot_default_latest_and_unknown_date():
    latest = compass.get_snapshot()
    assert latest["date"] == "2026-12-18"
    assert len(latest["assets"]) == 11
    names = {a["name"] for a in latest["assets"]}
    assert "核心美债" in names and "中证红利" in names
    old = compass.get_snapshot("2025-12-31")
    assert old["date"] == "2025-12-31"
    gold = next(a for a in old["assets"] if a["name"] == "黄金")
    assert gold["胜率"] == pytest.approx(0.9364, abs=1e-3)
    with pytest.raises(ValueError, match="未找到快照日期"):
        compass.get_snapshot("2024-01-01")


def test_compare_snapshots_returns_deterministic_changes():
    out = compass.compare_snapshots("2025-12-31", "2026-12-18")
    assert out["from_date"] == "2025-12-31" and out["to_date"] == "2026-12-18"
    assert len(out["assets"]) == 11
    by_name = {row["name"]: row for row in out["assets"]}
    assert by_name["核心美债"]["from"]["quad"] == "M4"
    assert by_name["核心美债"]["to"]["quad"] == "M1"
    assert by_name["中债综合"]["from"]["quad"] == "M3"
    assert by_name["中债综合"]["to"]["quad"] == "M1"
    assert by_name["沪深300"]["quad_changed"] is True
    changed = {row["name"]: (row["from"], row["to"]) for row in out["changed_groups"]}
    assert changed["核心美债"] == ("M4", "M1")
    again = compass.compare_snapshots("2025-12-31", "2026-12-18")
    assert again == out


def test_explain_asset_handles_display_alias_and_unknown():
    out = compass.explain_asset("美债", "2026-12-18")
    assert out["asset"]["name"] == "核心美债"
    assert out["quad"] == "M1"
    assert out["quad_name"] == "高胜率高赔率"
    assert out["data_cutoff"] == "2026-12-18"
    with pytest.raises(ValueError, match="未找到资产"):
        compass.explain_asset("不存在的资产")
