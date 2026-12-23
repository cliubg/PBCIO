"""基金风格暴露与择时指标：基于公开净值和基准序列的标准回归，注明非 Wind 原口径。"""
from __future__ import annotations

import math
from datetime import date
from typing import Any, Iterable

from .metrics import MetricsError, _series

STYLE_FACTORS = ("lv", "lg", "sv", "sg", "bond")


def _solve_linear(matrix: list[list[float]], vector: list[float]) -> list[float]:
    """高斯消元求解线性方程组；用于小维度 OLS 正规方程。"""
    n = len(vector)
    a = [row[:] + [vector[i]] for i, row in enumerate(matrix)]
    for col in range(n):
        pivot = max(range(col, n), key=lambda r: abs(a[r][col]))
        if abs(a[pivot][col]) < 1e-12:
            raise MetricsError("回归矩阵奇异，样本不足或因子共线")
        a[col], a[pivot] = a[pivot], a[col]
        div = a[col][col]
        a[col] = [value / div for value in a[col]]
        for row in range(n):
            if row == col:
                continue
            factor = a[row][col]
            if factor:
                a[row] = [a[row][j] - factor * a[col][j] for j in range(n + 1)]
    return [a[i][n] for i in range(n)]


def ols(y: list[float], x_rows: list[list[float]]) -> dict[str, Any]:
    """带截距的最小二乘回归，返回系数与 R²。"""
    if len(y) != len(x_rows) or len(y) < 3:
        raise MetricsError("回归样本不足")
    n = len(y)
    k = len(x_rows[0]) + 1
    design = [[1.0, *row] for row in x_rows]
    xtx = [[sum(design[i][a] * design[i][b] for i in range(n)) for b in range(k)] for a in range(k)]
    xty = [sum(design[i][a] * y[i] for i in range(n)) for a in range(k)]
    coef = _solve_linear(xtx, xty)
    preds = [sum(coef[j] * design[i][j] for j in range(k)) for i in range(n)]
    mean = sum(y) / n
    ss_tot = sum((value - mean) ** 2 for value in y)
    ss_res = sum((y[i] - preds[i]) ** 2 for i in range(n))
    r2 = 1 - ss_res / ss_tot if ss_tot > 0 else 0.0
    return {"intercept": coef[0], "coef": coef[1:], "r2": r2, "n": n}


def _returns(rows: Iterable[Any], *, field: str = "nav") -> dict[date, float]:
    series = _series([
        {"date": r.get("date"), "nav": r.get(field, r.get("value", r.get("close")))}
        if isinstance(r, dict) else r for r in rows
    ])
    out: dict[date, float] = {}
    for (d0, v0), (d1, v1) in zip(series, series[1:]):
        if v0 <= 0 or v1 <= 0:
            raise MetricsError("价格或净值必须为正数")
        out[d1] = v1 / v0 - 1
    return out


def compute_timing_metrics(
    fund_rows: Iterable[Any],
    benchmark_rows: Iterable[Any],
    *,
    benchmark: str = "000300.SH",
    symbol: str = "",
    periods_per_year: int = 252,
) -> dict[str, Any]:
    """Treynor-Mazuy 择时回归：alpha、beta 与二次项 timing。"""
    fund = _returns(fund_rows, field="nav")
    bench = _returns(benchmark_rows, field="close")
    dates = sorted(set(fund) & set(bench))
    if len(dates) < 20:
        raise MetricsError("基金与基准的共同收益日不足 20 个")
    y = [fund[d] for d in dates]
    x_rows = [[bench[d], bench[d] ** 2] for d in dates]
    reg = ols(y, x_rows)
    alpha, beta, timing = reg["intercept"], reg["coef"][0], reg["coef"][1]
    return {
        "symbol": symbol,
        "bench": benchmark,
        "start": dates[0].isoformat(),
        "end": dates[-1].isoformat(),
        "cycle": "日度",
        "sel": alpha,
        "sel_ann": alpha * periods_per_year,
        "timing": timing,
        "beta": beta,
        "r2": reg["r2"],
        "observations": reg["n"],
        "method": "Treynor-Mazuy 二次项回归，公开净值与基准日线自算，非 Wind 原口径",
    }


def compute_style_exposures(
    fund_rows: Iterable[Any],
    factor_rows: dict[str, Iterable[Any]],
    *,
    symbol: str = "",
) -> dict[str, Any]:
    """多因子风格暴露回归：基金日收益对五个风格因子日收益回归，输出暴露与 R²。"""
    missing = [name for name in STYLE_FACTORS if name not in factor_rows]
    if missing:
        raise MetricsError(f"缺少风格因子：{', '.join(missing)}")
    fund = _returns(fund_rows, field="nav")
    factors = {name: _returns(factor_rows[name], field="value" if any(isinstance(r, dict) and "value" in r for r in factor_rows[name]) else "close") for name in STYLE_FACTORS}
    dates = sorted(set(fund) & set.intersection(*(set(series) for series in factors.values())))
    if len(dates) < 20:
        raise MetricsError("基金与风格因子共同收益日不足 20 个")
    y = [fund[d] for d in dates]
    x_rows = [[factors[name][d] for name in STYLE_FACTORS] for d in dates]
    reg = ols(y, x_rows)
    out = {name: value for name, value in zip(STYLE_FACTORS, reg["coef"])}
    out.update({
        "symbol": symbol, "start": dates[0].isoformat(), "end": dates[-1].isoformat(),
        "r2": reg["r2"], "observations": reg["n"],
        "method": "五因子风格回归，公开净值与风格指数日线自算，非 Wind 原口径",
    })
    return out
