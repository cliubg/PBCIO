"""组合情景回放 HTTP 编排（P3b，task-71）：POST /api/custom/pbcio/portfolio/scenario。

设计出处：/Users/chengliu/pbcio-runtime/audit-20261212/optimize-capability-design.md
§3.3/§3.4（window=历史子窗口重放，对比同窗口等权基准；shock=单日一次性
冲击，对比同权重未冲击基线）。数据只经 opt_data（ResearchStore manifest→
parquet 契约），被测组合点位只经 opt_service.run_mvo（与 optimize 同源），
本模块不改核心语义。

响应契约（沿用 opt_api 的 _response/_fail 模式）：
- 结构性入参错误（weights/portfolio 缺一或并存、weights 和≠1、shock 资产
  不在池内、scenarios 越界、window 缺 start/end 等）→ pydantic 422；
- 数据不足 / 标的不在池 / 求解失败 → HTTP 200 +
  {"available": false, "reason": ...}；
- 单条情景越界或窗口过短（task-88）→ 该条返回
  {"skipped": true, "skip_reason": "…（数据截止 YYYY-MM-DD）"}，指标位为 null，
  其余情景照常计算，不再整体 available=false；
- 窗口终点=数据实际截止日（task-88，不再 =date.today()），params 回显推导后窗口；
- note 固定回显数据来源参数、窗口与年化口径（数据位标注来源，禁止假数据文案）。
"""

from __future__ import annotations

import math
from datetime import date, timedelta
from typing import Literal

import numpy as np
import pandas as pd
from pydantic import BaseModel, Field, model_validator

from .opt_data import available_symbols, returns_matrix
from .opt_optimizer import TRADING_DAYS_PER_YEAR
from .opt_service import RESAMPLED_FRONTIER_POINTS, run_mvo

# 权重和松弛：与 opt_api._BOUND_SLACK 同值（SLSQP 数值容差内的越界量）。
_WEIGHT_SUM_SLACK = 1e-3
# 情景窗口最短有效交易日（设计 §3.3 护栏）。
_MIN_SCENARIO_DAYS = 20
# 情景条数上限（设计 §3.3 护栏，与 ScenarioRequest.max_length 同值）。
_MAX_SCENARIOS = 10


def _round(value: float, digits: int = 6) -> float:
    return round(float(value), digits)


class ScenarioSpec(BaseModel):
    """单个情景：type=window（历史窗口重放）或 shock（单日一次性冲击）。"""

    type: Literal["window", "shock"]
    name: str = Field(min_length=1, max_length=128)
    # window 必填：起止日须落在数据首末日内（越界/短窗 → 该条 skipped=true）。
    start: date | None = None
    end: date | None = None
    # shock 必填：被冲击标的与单日收益冲击（如 -0.20 = 单日 -20%）。
    asset: str | None = None
    return_shock: float | None = None

    @model_validator(mode="after")
    def _check_spec(self) -> ScenarioSpec:
        if self.type == "window":
            if self.start is None or self.end is None:
                raise ValueError(f"window 情景 {self.name} 必须提供 start 与 end")
            if self.start > self.end:
                raise ValueError(f"window 情景 {self.name} 的 start 不能晚于 end")
        else:  # shock
            if not self.asset:
                raise ValueError(f"shock 情景 {self.name} 必须提供 asset")
            if self.return_shock is None:
                raise ValueError(f"shock 情景 {self.name} 必须提供 return_shock")
            if not math.isfinite(self.return_shock):
                raise ValueError(f"shock 情景 {self.name} 的 return_shock 必须是有限数")
        return self


class ScenarioRequest(BaseModel):
    """情景回放请求：标的池 + 被测组合（weights 与 portfolio 二选一）+ 情景列表。"""

    assets: list[str] = Field(min_length=2, max_length=50)
    source: str = Field("tushare", min_length=1, max_length=64)
    window_days: int = Field(1095, ge=90, le=3650)
    risk_free_rate: float = Field(0.045, ge=-0.05, le=0.2)
    weights: dict[str, float] | None = None
    portfolio: Literal["selected", "max_sharpe", "min_vol"] | None = None
    scenarios: list[ScenarioSpec] = Field(min_length=1, max_length=_MAX_SCENARIOS)

    @model_validator(mode="after")
    def _check_request(self) -> ScenarioRequest:
        if len(set(self.assets)) != len(self.assets):
            raise ValueError("assets 存在重复标的")
        if (self.weights is None) == (self.portfolio is None):
            raise ValueError("weights 与 portfolio 必须二选一（显式权重或被测组合点）")
        if self.weights is not None:
            unknown = [key for key in self.weights if key not in self.assets]
            if unknown:
                raise ValueError(f"weights 含池外标的 {unknown[0]}")
            if any(value < 0 for value in self.weights.values()):
                raise ValueError("weights 不允许负权重（不做空）")
            total = sum(self.weights.values())
            if abs(total - 1.0) > _WEIGHT_SUM_SLACK:
                raise ValueError(
                    f"weights 和必须为 1（当前 {total:.6f}，容差 {_WEIGHT_SUM_SLACK}）"
                )
        for spec in self.scenarios:
            if spec.type == "shock" and spec.asset not in self.assets:
                raise ValueError(
                    f"shock 情景 {spec.name} 的 asset {spec.asset} 不在 assets 内"
                )
        return self


def _metrics(daily: pd.Series) -> dict:
    """日收益序列 → {cum_return, max_drawdown, volatility}（6 位小数）。

    口径：净值 = Π(1+r)；max_drawdown = min(净值/历史峰值 - 1)；
    volatility = 日收益样本标准差 × √252。
    """
    nav = (1.0 + daily).cumprod()
    peak = nav.cummax()
    return {
        "cum_return": _round(nav.iloc[-1] - 1.0),
        "max_drawdown": _round(float((nav / peak - 1.0).min())),
        "volatility": _round(float(daily.std(ddof=1) * np.sqrt(TRADING_DAYS_PER_YEAR))),
    }


def _skipped_outcome(spec: ScenarioSpec, reason: str) -> dict:
    """task-88：单条情景跳过行（不计算指标），原因含数据截止日，前端渲染「已跳过+原因」。"""
    return {
        "name": spec.name,
        "type": spec.type,
        "skipped": True,
        "skip_reason": reason,
        "window": None,
        "portfolio": None,
        "benchmark": None,
        "delta": None,
    }


def _resolve_portfolio(
    returns: pd.DataFrame, which: str, risk_free_rate: float
) -> tuple[dict, str]:
    """portfolio= 点位解析：跑 run_mvo classic 解（与 optimize 同源），返回权重与依据文案。"""
    _optimizer, selected, max_sharpe, min_vol, _frontier, _random, _extra = run_mvo(
        returns,
        method="classic",
        mode="max-sharpe",
        allow_short=False,
        n_simulations=RESAMPLED_FRONTIER_POINTS,
        risk_free_rate=risk_free_rate,
    )
    chosen = {"selected": selected, "max_sharpe": max_sharpe, "min_vol": min_vol}[which]
    if not chosen.get("success", True):
        raise ValueError("优化求解未收敛（success=false）")
    return dict(chosen["weights"]), f"portfolio={which}（run_mvo classic 解）"


def run_scenario(store, payload: ScenarioRequest) -> dict:
    """执行情景回放：数据不足/标的不在池/求解失败 → available=false（HTTP 200）；

    task-88：单条情景越界或窗口过短 → 该条 skipped=true + skip_reason（含数据截止
    日），其余情景照常计算；窗口终点从数据实际截止日推导（不再 =date.today()）。
    """
    params: dict = {
        "assets": list(payload.assets),
        "source": payload.source,
        "window_days": payload.window_days,
        "risk_free_rate": payload.risk_free_rate,
        "weights": payload.weights,
        "portfolio": payload.portfolio,
        "scenarios": [spec.model_dump(mode="json") for spec in payload.scenarios],
    }
    # 终点先取今天占位建矩阵，拿到对齐收益后按数据实际截止日改写窗口（task-88）。
    end = date.today()
    start = end - timedelta(days=payload.window_days)
    params["start"] = start.isoformat()
    params["end"] = end.isoformat()

    def _response(available: bool, **kwargs) -> dict:
        base: dict = {
            "available": available,
            "reason": None,
            "params": params,
            "scenarios": None,
            "note": None,
        }
        base.update(kwargs)
        return base

    def _fail(reason: str) -> dict:
        return _response(False, reason=reason)

    # 1) 标的池校验（manifest 派生，无硬编码）
    pool = available_symbols(store, source=payload.source)
    missing = [asset for asset in payload.assets if asset not in pool]
    if missing:
        return _fail(
            f"标的 {missing[0]} 不在可用标的池（daily[{payload.source}]，池内 {len(pool)} 个）"
        )

    # 2) 数据窗口 → 收益矩阵（opt_data 契约，数据不足抛 ValueError）
    try:
        returns = returns_matrix(
            store,
            payload.assets,
            source=payload.source,
            start=start.isoformat(),
            end=end.isoformat(),
        )
    except ValueError as exc:
        return _fail(f"数据不足：{exc}")

    # 2b) 窗口终点=数据实际截止日（task-88 W3：不再 =今天），起点按 window_days
    # 回推并回切矩阵，使 params/note/情景越界判定同口径。
    end = date.fromisoformat(str(returns.index[-1]))
    start = end - timedelta(days=payload.window_days)
    returns = returns.loc[start.isoformat():]
    params["start"] = start.isoformat()
    params["end"] = end.isoformat()

    # 3) 被测组合权重：显式 weights，或 portfolio= 点位解析（run_mvo classic）
    try:
        if payload.weights is not None:
            weights = {
                asset: float(payload.weights.get(asset, 0.0)) for asset in payload.assets
            }
            basis = "显式权重"
        else:
            weights, basis = _resolve_portfolio(
                returns, payload.portfolio, payload.risk_free_rate
            )
    except ValueError as exc:
        return _fail(f"求解失败：{exc}")

    weight_vector = np.array([weights[asset] for asset in payload.assets], dtype=float)
    first_date, last_date = str(returns.index[0]), str(returns.index[-1])

    # 4) 逐情景求值（task-88：越界/短窗只跳过该条，其余照常，不整体 _fail）
    outcomes: list[dict] = []
    n_skipped = 0
    for spec in payload.scenarios:
        if spec.type == "window":
            start_iso, end_iso = spec.start.isoformat(), spec.end.isoformat()
            if start_iso < first_date or end_iso > last_date:
                n_skipped += 1
                outcomes.append(_skipped_outcome(
                    spec,
                    f"窗口 {start_iso}~{end_iso} 越出数据范围 {first_date}~{last_date}"
                    f"（数据截止 {last_date}）",
                ))
                continue
            sub = returns.loc[start_iso:end_iso]
            if len(sub) < _MIN_SCENARIO_DAYS:
                n_skipped += 1
                outcomes.append(_skipped_outcome(
                    spec,
                    f"窗口 {start_iso}~{end_iso} 内有效交易日 {len(sub)} < {_MIN_SCENARIO_DAYS}"
                    f"（数据截止 {last_date}）",
                ))
                continue
            port_daily = sub @ weight_vector
            bench_daily = sub.mean(axis=1)  # 同窗口等权基准（1/N）
            window = {
                "start": start_iso,
                "end": end_iso,
                "observations": len(sub),
            }
        else:  # shock：首日该资产收益 += return_shock，其余日不变
            asset_index = payload.assets.index(spec.asset)
            port_daily = (returns @ weight_vector).copy()
            port_daily.iloc[0] += weight_vector[asset_index] * spec.return_shock
            bench_daily = returns @ weight_vector  # 同权重未冲击基线
            window = {
                "start": first_date,
                "end": last_date,
                "observations": len(returns),
            }

        portfolio_out = _metrics(port_daily)
        benchmark_out = _metrics(bench_daily)
        outcomes.append(
            {
                "name": spec.name,
                "type": spec.type,
                "skipped": False,
                "skip_reason": None,
                "window": window,
                "portfolio": portfolio_out,
                "benchmark": benchmark_out,
                "delta": {
                    key: _round(portfolio_out[key] - benchmark_out[key])
                    for key in portfolio_out
                },
            }
        )

    # 5) 数据位来源标注（禁止假数据文案）
    note_parts = [
        f"收益=daily[{payload.source}] 复权比例收益，窗口 {start.isoformat()}→{end.isoformat()}，"
        f"对齐后有效交易日 {len(returns)}（终点=数据实际截止日 {last_date}）",
        "年化 252 交易日",
        f"被测组合={basis}（权重和=1、不做空）",
        "情景基准：window=同窗口等权，shock=同权重未冲击基线",
        f"情景数 {len(outcomes)}"
        + (f"（跳过 {n_skipped}）" if n_skipped else ""),
    ]
    if payload.portfolio is not None:
        note_parts.insert(3, f"无风险利率 {payload.risk_free_rate:.2%}")
    return _response(True, scenarios=outcomes, note="；".join(note_parts) + "。")
