from __future__ import annotations

from app.custom.research_core.coverage import evaluate_asset_coverage


def test_coverage_map_reports_ready_missing_and_non_portable_source():
    rows = [
        {"dataset": "daily", "source": "tushare", "rows": 100, "last_date": "2026-12-22", "entities": 2, "symbols": 2},
        {"dataset": "daily", "source": "shenwan", "rows": 200, "last_date": "2026-12-22"},
        {"dataset": "index_valuation", "source": "csi", "rows": 50, "last_date": "2026-12-21"},
        {"dataset": "daily", "source": "hsi", "rows": 20, "last_date": "2026-12-22"},
        {"dataset": "fund_nav", "source": "tushare", "rows": 999, "last_date": "2026-12-22"},
        {"dataset": "fund_profiles", "source": "tushare", "rows": 9},
        {"dataset": "fund_perf", "source": "local-funddb", "rows": 50, "last_date": "2026-12-11"},
    ]
    result = {item["asset_class"]: item for item in evaluate_asset_coverage(rows)}
    assert result["A股"]["ready"] is True
    assert result["A股"]["last_date"] == "2026-12-22"
    assert result["港股"]["covered_items"] == "1/1"
    assert result["美股"]["ready"] is False and result["美股"]["missing"]
    assert result["公募基金"]["ready"] is True
    assert any("本机快照" in w for w in result["公募基金"]["warnings"])
    assert result["宏观"]["ready"] is False
