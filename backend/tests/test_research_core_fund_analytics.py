from __future__ import annotations

import math

import pytest

from app.research_core.fund_analytics import compute_style_exposures, compute_timing_metrics
from app.research_core.metrics import MetricsError


def _dates(n: int):
    return [f"2026-01-{i:02d}" for i in range(1, n + 1)]


def test_timing_regression_recovers_known_alpha_beta_gamma():
    dates = _dates(30)
    bench_returns = [0.002 * ((i % 5) - 2) for i in range(30)]
    fund_returns = [0.0005 + 1.1 * b + 0.4 * b * b for b in bench_returns]
    bench_rows = [{"date": dates[0], "close": 100.0}]
    fund_rows = [{"date": dates[0], "nav": 1.0}]
    bv, fv = 100.0, 1.0
    for i, (b, f) in enumerate(zip(bench_returns, fund_returns), start=1):
        bv *= 1 + b
        fv *= 1 + f
        bench_rows.append({"date": dates[i] if i < len(dates) else f"2026-02-{i-28:02d}", "close": bv})
        fund_rows.append({"date": dates[i] if i < len(dates) else f"2026-02-{i-28:02d}", "nav": fv})
    out = compute_timing_metrics(fund_rows, bench_rows, symbol="000001.OF")
    assert out["beta"] == pytest.approx(1.1, abs=1e-6)
    assert out["timing"] == pytest.approx(0.4, abs=1e-6)
    assert out["sel"] == pytest.approx(0.0005, abs=1e-6)
    assert out["r2"] == pytest.approx(1.0, abs=1e-9)


def test_style_regression_recovers_exposures_and_rejects_missing_factors():
    dates = _dates(25)
    factor_returns = {name: [0.001 * math.sin((i + 1) * (j + 1)) for i in range(25)] for j, name in enumerate(("lv", "lg", "sv", "sg", "bond"))}
    fund_returns = [0.0002 + 0.5 * factor_returns["lv"][i] + 0.2 * factor_returns["lg"][i] + 0.1 * factor_returns["sv"][i] + 0.1 * factor_returns["sg"][i] + 0.1 * factor_returns["bond"][i] for i in range(25)]
    def rows(prefix, returns):
        out = [{"date": dates[0], prefix: 1.0}]
        value = 1.0
        for i, r in enumerate(returns):
            value *= 1 + r
            out.append({"date": dates[i + 1] if i + 1 < len(dates) else f"2026-02-{i - 23:02d}", prefix: value})
        return out
    fund = rows("nav", fund_returns)
    factors = {name: [{**row, "close": row["nav"]} if "nav" in row else row for row in rows("nav", vals)] for name, vals in factor_returns.items()}
    # 用 value 字段方便通用收益提取
    factors = {name: [{"date": row["date"], "value": row["nav"]} for row in series] for name, series in factors.items()}
    out = compute_style_exposures(fund, factors, symbol="000001.OF")
    assert out["lv"] == pytest.approx(0.5, abs=1e-5)
    assert out["bond"] == pytest.approx(0.1, abs=1e-5)
    assert out["r2"] == pytest.approx(1.0, abs=1e-9)
    with pytest.raises(MetricsError, match="缺少风格因子"):
        compute_style_exposures(fund, {"lv": factors["lv"]})
