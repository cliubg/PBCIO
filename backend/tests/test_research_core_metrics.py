from __future__ import annotations

import pytest

from app.research_core.metrics import (
    MetricsError,
    fund_performance_windows,
    performance_summary,
    weighted_contributions,
)


def test_performance_summary_known_series():
    rows = [
        {"date": "2026-01-01", "nav": 100},
        {"date": "2026-01-02", "nav": 110},
        {"date": "2026-01-03", "nav": 99},
        {"date": "2026-01-04", "nav": 121},
    ]
    out = performance_summary(rows)
    assert out["observations"] == 3
    assert out["cumulative_return"] == pytest.approx(0.21)
    assert out["max_drawdown"] == pytest.approx(-0.10)
    assert out["win_rate"] == pytest.approx(2 / 3)
    assert out["annualized_volatility"] > 0
    with pytest.raises(MetricsError):
        performance_summary([{"date": "2026-01-01", "nav": 100}])


def test_fund_performance_windows_from_nav():
    rows = [
        {"date": "2025-12-11", "nav": 1.0},
        {"date": "2025-12-31", "nav": 1.0},
        {"date": "2026-06-11", "nav": 1.1},
        {"date": "2026-12-11", "nav": 1.2},
    ]
    out = fund_performance_windows("110022.OF", rows)
    windows = {row["window"]: row for row in out}
    assert windows["近1年"]["ret"] == pytest.approx(0.20)
    assert windows["近1年"]["record_id"] == "fund_perf:110022.OF:近1年"
    assert windows["今年以来"]["ret"] == pytest.approx(1.2 / 1.0 - 1)
    assert "近1月" not in windows  # 窗口内无起点数据时不编造
    assert all(row["symbol"] == "110022.OF" for row in out)


def test_weighted_contributions_reports_missing_without_faking():
    out = weighted_contributions({"A": 0.6, "B": 0.4}, {"A": 0.10})
    assert out["contributions"] == {"A": pytest.approx(0.06)}
    assert out["missing"] == ["B"]
    assert out["portfolio_return"] is None
    assert out["weights_normalized"]["A"] == pytest.approx(0.6)
    with pytest.raises(MetricsError):
        weighted_contributions({}, {})
