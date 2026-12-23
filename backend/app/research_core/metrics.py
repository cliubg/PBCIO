"""策略、组合与基金业绩指标内核：只做可复核的数学计算，不预测、不编造。"""
from __future__ import annotations

import math
from datetime import date, timedelta
from typing import Any, Iterable


class MetricsError(ValueError):
    """输入序列或参数不足/异常。"""


def _parse_date(value: Any) -> date:
    if isinstance(value, date):
        return value
    try:
        return date.fromisoformat(str(value)[:10])
    except ValueError as exc:
        raise MetricsError(f"日期格式无效：{value}") from exc


def _series(rows: Iterable[Any]) -> list[tuple[date, float]]:
    out: dict[date, float] = {}
    for row in rows:
        if isinstance(row, dict):
            d = row.get("date") or row.get("end") or row.get("asof")
            v = row.get("nav", row.get("value", row.get("close")))
        else:
            try:
                d, v = row
            except Exception as exc:  # noqa: BLE001
                raise MetricsError("序列元素需要包含日期和数值") from exc
        if d is None or v is None:
            raise MetricsError("序列缺少日期或数值")
        try:
            num = float(v)
        except (TypeError, ValueError) as exc:
            raise MetricsError(f"数值无效：{v}") from exc
        if not math.isfinite(num):
            raise MetricsError("数值不是有限数")
        out[_parse_date(d)] = num
    series = sorted(out.items())
    if len(series) < 2:
        raise MetricsError("至少需要两个日期点才能计算")
    return series


def performance_summary(rows: Iterable[Any], *, periods_per_year: int = 252, risk_free_rate: float = 0.0) -> dict[str, Any]:
    """按净值或收盘序列计算区间收益、年化波动、最大回撤、夏普、索提诺和卡玛。"""
    series = _series(rows)
    dates = [d for d, _ in series]
    values = [v for _, v in series]
    if any(v <= 0 for v in values):
        raise MetricsError("净值序列必须为正数")
    returns = [values[i] / values[i - 1] - 1 for i in range(1, len(values))]
    observations = len(returns)
    start, end = dates[0], dates[-1]
    years = max((end - start).days / 365.25, 1e-9)
    cumulative = values[-1] / values[0] - 1
    annualized = (1 + cumulative) ** (1 / years) - 1 if cumulative > -1 else -1.0
    mean_daily = sum(returns) / observations
    variance = sum((r - mean_daily) ** 2 for r in returns) / max(observations - 1, 1)
    volatility = math.sqrt(variance) * math.sqrt(periods_per_year)
    rf_daily = risk_free_rate / periods_per_year
    sharpe = (mean_daily - rf_daily) / math.sqrt(variance) * math.sqrt(periods_per_year) if variance > 0 else None
    downside = [min(r - rf_daily, 0.0) ** 2 for r in returns]
    down_dev = math.sqrt(sum(downside) / max(observations - 1, 1)) * math.sqrt(periods_per_year)
    sortino = (mean_daily - rf_daily) * periods_per_year / down_dev if down_dev > 0 else None
    peak = values[0]
    max_drawdown = 0.0
    for value in values:
        peak = max(peak, value)
        max_drawdown = min(max_drawdown, value / peak - 1)
    calmar = annualized / abs(max_drawdown) if max_drawdown < 0 else None
    win_rate = sum(1 for r in returns if r > 0) / observations
    return {
        "start_date": start.isoformat(),
        "end_date": end.isoformat(),
        "observations": observations,
        "cumulative_return": cumulative,
        "annualized_return": annualized,
        "annualized_volatility": volatility,
        "max_drawdown": max_drawdown,
        "sharpe": sharpe,
        "sortino": sortino,
        "calmar": calmar,
        "win_rate": win_rate,
    }


def _value_on_or_before(series: list[tuple[date, float]], target: date, *, max_gap_days: int = 7) -> tuple[date, float] | None:
    found = None
    for d, v in series:
        if d <= target:
            found = (d, v)
        else:
            break
    if found is None or (target - found[0]).days > max_gap_days:
        return None
    return found


def fund_performance_windows(
    code: str,
    nav_rows: Iterable[Any],
    *,
    as_of: str | date | None = None,
) -> list[dict[str, Any]]:
    """从净值序列计算常见窗口收益，输出与基金业绩表一致的字段；不计算排名。"""
    series = _series(nav_rows)
    end_date, end_nav = series[-1]
    if as_of is not None:
        target = _parse_date(as_of)
        found = _value_on_or_before(series, target)
        if found is None:
            raise MetricsError("截止日早于净值序列起点")
        end_date, end_nav = found
    windows = [
        ("近1月", timedelta(days=30)),
        ("近3月", timedelta(days=91)),
        ("近6月", timedelta(days=182)),
        ("近1年", timedelta(days=365)),
        ("近3年", timedelta(days=1095)),
    ]
    rows: list[dict[str, Any]] = []
    for label, span in windows:
        start = _value_on_or_before(series, end_date - span)
        if start is None or start[1] <= 0:
            continue
        start_date, start_nav = start
        ret = end_nav / start_nav - 1
        years = max((end_date - start_date).days / 365.25, 1e-9)
        ret_ann = (1 + ret) ** (1 / years) - 1 if ret > -1 else -1.0
        rows.append({
            "symbol": code,
            "date": end_date.isoformat(),
            "window": label,
            "start": start_date.isoformat(),
            "end": end_date.isoformat(),
            "ret": ret,
            "ret_ann": ret_ann,
            "record_id": f"fund_perf:{code}:{label}",
        })
    ytd_start = _value_on_or_before(series, date(end_date.year, 1, 1))
    if ytd_start is not None and ytd_start[1] > 0:
        ret = end_nav / ytd_start[1] - 1
        rows.append({
            "symbol": code,
            "date": end_date.isoformat(),
            "window": "今年以来",
            "start": ytd_start[0].isoformat(),
            "end": end_date.isoformat(),
            "ret": ret,
            "ret_ann": ret,
            "record_id": f"fund_perf:{code}:今年以来",
        })
    return rows


def weighted_contributions(weights: dict[str, float], period_returns: dict[str, float]) -> dict[str, Any]:
    """按权重与区间收益计算各资产收益贡献；缺失资产的收益按未提供处理，不补零混算。"""
    if not weights:
        raise MetricsError("权重不能为空")
    total_weight = sum(float(v) for v in weights.values())
    if total_weight <= 0:
        raise MetricsError("权重总和必须大于 0")
    contributions: dict[str, float] = {}
    missing: list[str] = []
    for asset, weight in weights.items():
        if asset not in period_returns:
            missing.append(asset)
            continue
        contributions[asset] = float(weight) / total_weight * float(period_returns[asset])
    return {
        "contributions": contributions,
        "missing": missing,
        "portfolio_return": sum(contributions.values()) if not missing else None,
        "weights_normalized": {k: float(v) / total_weight for k, v in weights.items()},
    }
