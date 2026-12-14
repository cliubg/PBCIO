"""组合优化 HTTP 编排（task-30）：POST /api/custom/pbcio/portfolio/optimize。

数据只经 opt_data（ResearchStore manifest→parquet 契约，不直读文件），
求解只经 opt_service runner（Phase1 移植核心，本模块不改核心语义）。

响应契约（对齐 wealthpilot OptimizeResponse 的 params/selected/
max_sharpe/min_vol/frontier/asset_stats 骨架，BL/surplus 不在本单）：
- 结构性入参错误（标的<2、weight_min>weight_max、risk_budget 长度或
  方法不匹配、重复标的、method/mode 枚举）→ pydantic 422；
- 数据不足 / 标的不在池 / 求解未收敛 / 约束不可行 → HTTP 200 +
  {"available": false, "reason": ...}（前端据此隐藏，不显示占位文案）；
- note 固定回显数据来源参数与窗口（数据位标注来源，禁止假数据文案）；
- 窗口终点=数据实际截止日（批次 5，同 opt_scenario task-88 口径，不再
  =date.today()），起点按 window_days 回推，params/note 同口径。
"""

from __future__ import annotations

import logging
from datetime import date, timedelta
from typing import Literal

import numpy as np
import pandas as pd
from pydantic import BaseModel, Field, model_validator

from .opt_data import available_symbols, returns_matrix
from .opt_optimizer import TRADING_DAYS_PER_YEAR
from .opt_service import (
    FRONTIER_POINTS,
    RESAMPLED_FRONTIER_POINTS,
    run_cvar,
    run_mvo,
    run_risk_parity,
)

logger = logging.getLogger(__name__)

# 约束求解松弛：SLSQP/LP 数值容差内允许的越界量（权重为 0~1 小数）。
_BOUND_SLACK = 1e-3

# 随机组合背景点上限：runner 每次已采样 RANDOM_PORTFOLIOS=1000 组（Dirichlet），
# 响应等距降采样到 500 点，够看分布形状又不撑大 payload（设计 §3.2 P3a）。
_RANDOM_MAX = 500


class OptimizeConstraints(BaseModel):
    """权重上下限与风险预算（风险预算仅 risk-parity 方法）。"""

    weight_min: float = Field(0.0, ge=0.0, le=1.0)
    weight_max: float = Field(1.0, ge=0.0, le=1.0)
    risk_budget: list[float] | None = Field(default=None, max_length=50)

    @model_validator(mode="after")
    def _check_budget_values(self) -> OptimizeConstraints:
        if self.risk_budget is not None and any(b <= 0 for b in self.risk_budget):
            raise ValueError("risk_budget 必须全部为正数")
        return self


class PortfolioOptimizeRequest(BaseModel):
    """组合优化请求：标的池 + 窗口 + 方法 + 约束。"""

    assets: list[str] = Field(min_length=2, max_length=50)
    method: Literal["max-sharpe", "frontier", "risk-parity", "mean-cvar"] = "max-sharpe"
    mode: Literal["max-sharpe", "min-vol"] = "max-sharpe"
    window_days: int = Field(1095, ge=90, le=3650)
    source: str = Field("tushare", min_length=1, max_length=64)
    risk_free_rate: float = Field(0.045, ge=-0.05, le=0.2)
    cvar_confidence: float = Field(0.95, ge=0.8, le=0.99)
    constraints: OptimizeConstraints | None = None

    @model_validator(mode="after")
    def _check_request(self) -> PortfolioOptimizeRequest:
        if len(set(self.assets)) != len(self.assets):
            raise ValueError("assets 存在重复标的")
        constraints = self.constraints
        if constraints is None:
            return self
        if constraints.weight_min > constraints.weight_max:
            raise ValueError("weight_min 不能大于 weight_max")
        if constraints.risk_budget is not None:
            if self.method != "risk-parity":
                raise ValueError("risk_budget 仅适用于 risk-parity 方法")
            if len(constraints.risk_budget) != len(self.assets):
                raise ValueError("risk_budget 长度必须与 assets 一致")
        return self


def _round(value: float, digits: int = 6) -> float:
    return round(float(value), digits)


def _portfolio_out(result: dict) -> dict:
    """runner 结果 → 响应片段（权重/年化指标，统一 6 位小数）。"""
    out: dict = {
        "weights": {name: _round(weight) for name, weight in result["weights"].items()},
        "annual_return": _round(result["return"]),
        "volatility": _round(result["volatility"]),
        "sharpe": _round(result["sharpe"]),
    }
    for key in ("cvar", "var"):
        if key in result:
            out[key] = _round(result[key])
    if "risk_contributions" in result:
        out["risk_contributions"] = {
            name: _round(value) for name, value in result["risk_contributions"].items()
        }
    return out


def _frontier_out(frontier: pd.DataFrame) -> list[dict]:
    if frontier is None or frontier.empty:
        return []
    records: list[dict] = []
    for row in frontier.to_dict(orient="records"):
        records.append({key: _round(value) for key, value in row.items()})
    return records


def _random_out(random_ports: pd.DataFrame | None) -> list[dict]:
    """随机组合云 → 响应片段（超过 _RANDOM_MAX 时等距降采样，6 位小数）。"""
    if random_ports is None or random_ports.empty:
        return []
    frame = random_ports
    if len(frame) > _RANDOM_MAX:
        stride = -(-len(frame) // _RANDOM_MAX)  # ceil：等距抽取
        frame = frame.iloc[::stride]
    return [
        {key: _round(value) for key, value in row.items()}
        for row in frame.to_dict(orient="records")
    ]


def _asset_groups(payload: PortfolioOptimizeRequest) -> dict | None:
    """权重上下限 → 逐标的分组约束（每标的一组，供 group_constraints 用）。"""
    constraints = payload.constraints
    if constraints is None:
        return None
    if constraints.weight_min == 0.0 and constraints.weight_max == 1.0:
        return None
    return {
        asset: {"assets": [asset], "min": constraints.weight_min, "max": constraints.weight_max}
        for asset in payload.assets
    }


def _constrained_frontier(optimizer, groups: dict, n_points: int = FRONTIER_POINTS) -> pd.DataFrame:
    """带组约束的逐点有效前沿（核心 efficient_frontier 不接受组约束）。"""
    mean = optimizer.mean_returns
    targets = np.linspace(float(mean.min()), float(mean.max()), n_points)
    rows: list[dict] = []
    for target in targets:
        try:
            result = optimizer.optimize_with_asset_class_constraints(
                groups, target_return=float(target)
            )
        except Exception as exc:  # noqa: BLE001 — 逐点失败降级，同核心前沿语义
            logger.debug("constrained frontier point failed: %s", exc)
            continue
        if result.get("success"):
            row = {
                "return": result["return"],
                "volatility": result["volatility"],
                "sharpe": result["sharpe"],
            }
            row.update(result["weights"])
            rows.append(row)
    return pd.DataFrame(rows)


def _budgeted_risk_parity(optimizer, budget: list[float]) -> dict:
    """带风险预算的 Spinu 泛化（服务层新增，不改移植核心）。

    min ½·w'Σw − Σ bᵢ·ln(wᵢ) 的最优点满足 RCᵢ ∝ bᵢ，归一后风险贡献
    占比 ≈ bᵢ/Σb；与核心 risk_parity（b=1/N）同一凸规划族。
    """
    from scipy.optimize import minimize

    cov = optimizer.cov_values
    weights_budget = np.asarray(budget, dtype=float)
    weights_budget = weights_budget / weights_budget.sum()
    n = len(weights_budget)
    result = minimize(
        fun=lambda w: 0.5 * w @ cov @ w - float(weights_budget @ np.log(w)),
        jac=lambda w: cov @ w - weights_budget / w,
        x0=weights_budget.copy(),
        method="SLSQP",
        bounds=[(1e-10, None)] * n,
    )
    if not result.success:
        raise ValueError(f"风险预算求解失败（status {result.status}: {result.message}）")
    weights = result.x / result.x.sum()
    annual_return, volatility, sharpe = optimizer.portfolio_performance(weights)
    contributions = optimizer.risk_contributions(weights)
    return {
        "weights": dict(zip(optimizer.asset_names, weights, strict=False)),
        "return": annual_return,
        "volatility": volatility,
        "sharpe": sharpe,
        "success": True,
        "risk_contributions": dict(
            zip(optimizer.asset_names, contributions, strict=False)
        ),
    }


def _bounds_violation(weights: dict, payload: PortfolioOptimizeRequest) -> str | None:
    """越界检查：返回首个越界标的描述，合规返回 None。"""
    constraints = payload.constraints
    if constraints is None:
        return None
    for name, weight in weights.items():
        if weight < constraints.weight_min - _BOUND_SLACK:
            return f"{name}={weight:.4f} 低于下限 {constraints.weight_min}"
        if weight > constraints.weight_max + _BOUND_SLACK:
            return f"{name}={weight:.4f} 高于上限 {constraints.weight_max}"
    return None


def portfolio_symbols(store, source: str = "tushare") -> dict:
    """标的池清单（task-42）：manifest 派生、只读，供前端渲染可选 chips。"""
    return {"source": source, "symbols": available_symbols(store, source=source)}


def optimize_portfolio(store, payload: PortfolioOptimizeRequest) -> dict:
    """执行组合优化：数据不足或约束不可行 → available=false（HTTP 200）。

    批次 5：窗口终点从数据实际截止日推导（不再 =date.today()，同 opt_scenario
    task-88 口径），起点按 window_days 回推，params/note 同口径。
    """
    params: dict = {
        "assets": list(payload.assets),
        "method": payload.method,
        "mode": payload.mode,
        "window_days": payload.window_days,
        "source": payload.source,
        "risk_free_rate": payload.risk_free_rate,
        "cvar_confidence": payload.cvar_confidence,
        "constraints": (
            payload.constraints.model_dump() if payload.constraints is not None else None
        ),
    }
    # 终点先取今天占位建矩阵，拿到对齐收益后按数据实际截止日改写窗口（批次 5，
    # 同 opt_scenario task-88 口径）。
    end = date.today()
    start = end - timedelta(days=payload.window_days)
    params["start"] = start.isoformat()
    params["end"] = end.isoformat()

    def _response(available: bool, **kwargs) -> dict:
        base: dict = {
            "available": available,
            "reason": None,
            "params": params,
            "selected": None,
            "max_sharpe": None,
            "min_vol": None,
            "frontier": None,
            "random_portfolios": None,
            "asset_stats": None,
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

    # 2b) 窗口终点=数据实际截止日（批次 5，同 opt_scenario task-88：不再 =今天），
    # 起点按 window_days 回推并回切矩阵，使 params/note/资产统计同口径。
    end = date.fromisoformat(str(returns.index[-1]))
    start = end - timedelta(days=payload.window_days)
    returns = returns.loc[start.isoformat():]
    params["start"] = start.isoformat()
    params["end"] = end.isoformat()

    groups = _asset_groups(payload)
    effective_mode = "max-sharpe" if payload.method == "max-sharpe" else payload.mode
    params["mode"] = effective_mode

    # 3) 按方法分派 runner
    try:
        if payload.method in ("max-sharpe", "frontier"):
            optimizer, selected, max_sharpe, min_vol, frontier, random_ports, _extra = run_mvo(
                returns,
                method="classic",
                mode=effective_mode,
                allow_short=False,
                n_simulations=RESAMPLED_FRONTIER_POINTS,
                risk_free_rate=payload.risk_free_rate,
                group_constraints=groups,
            )
            if groups is not None:
                frontier = _constrained_frontier(optimizer, groups)
        elif payload.method == "mean-cvar":
            optimizer, selected, max_sharpe, min_vol, frontier, random_ports, _extra = run_cvar(
                returns,
                mode=effective_mode,
                allow_short=False,
                cvar_confidence=payload.cvar_confidence,
                risk_free_rate=payload.risk_free_rate,
            )
        else:  # risk-parity
            optimizer, selected, max_sharpe, min_vol, frontier, random_ports, _extra = (
                run_risk_parity(
                    returns,
                    allow_short=False,
                    risk_free_rate=payload.risk_free_rate,
                )
            )
            budget = (
                payload.constraints.risk_budget
                if payload.constraints is not None
                else None
            )
            if budget:
                selected = _budgeted_risk_parity(optimizer, budget)
    except ValueError as exc:
        return _fail(f"求解失败：{exc}")
    except Exception as exc:
        logger.exception("portfolio optimize failed")
        return _fail(f"求解失败：{exc}")

    if not selected.get("success", True):
        return _fail("优化求解未收敛（success=false），请调整标的池、窗口或约束")

    # 4) 约束后置校验（risk-parity/mean-cvar 无求解内权重约束入口）
    violation = _bounds_violation(selected["weights"], payload)
    if violation is not None:
        return _fail(
            f"{payload.method} 方法下 {violation}；该方法不支持求解内权重上下限，"
            "请改用 max-sharpe/frontier 或放宽约束"
        )

    # 5) 随机组合云（runner 已算的 Dirichlet 采样，此前被丢弃）+ 数据位来源标注
    random_points = _random_out(random_ports)
    n_days = len(returns)
    last_date = str(returns.index[-1])
    note_parts = [
        f"收益=daily[{payload.source}] 复权比例收益，窗口 {start.isoformat()}→{end.isoformat()}，"
        f"对齐后有效交易日 {n_days}（终点=数据实际截止日 {last_date}）",
        "年化 252 交易日",
        f"无风险利率 {payload.risk_free_rate:.2%}",
        "权重和=1、不允许做空",
    ]
    if groups is not None:
        note_parts.append(
            f"权重上下限 [{payload.constraints.weight_min}, {payload.constraints.weight_max}] 已生效"
        )
    if payload.method == "risk-parity" and payload.constraints and payload.constraints.risk_budget:
        note_parts.append(f"风险预算={payload.constraints.risk_budget}")
    if payload.method == "mean-cvar":
        note_parts.append(f"CVaR 置信度 {payload.cvar_confidence:.0%}")
    if random_points:
        sampled = len(random_ports)
        if len(random_points) < sampled:
            note_parts.append(
                f"随机组合背景={len(random_points)} 点"
                f"（Dirichlet 采样 {sampled} 组等距降采样），仅作分布背景"
            )
        else:
            note_parts.append(f"随机采样 {sampled} 组权重（Dirichlet），仅作分布背景")

    # 资产级统计：与 PortfolioOptimizer.summary 同源（同一 returns 矩阵按 252 年化）
    annual = returns.mean() * TRADING_DAYS_PER_YEAR
    vol = returns.std(ddof=1) * np.sqrt(TRADING_DAYS_PER_YEAR)
    asset_stats = {
        asset: {
            "observations": n_days,
            "first_date": str(returns.index[0]),
            "last_date": str(returns.index[-1]),
            "annual_return": _round(annual[asset]),
            "volatility": _round(vol[asset]),
            "sharpe": (
                _round((annual[asset] - payload.risk_free_rate) / vol[asset])
                if vol[asset] > 0
                else 0.0
            ),
        }
        for asset in payload.assets
    }
    return _response(
        True,
        selected=_portfolio_out(selected),
        max_sharpe=_portfolio_out(max_sharpe),
        min_vol=_portfolio_out(min_vol),
        frontier=_frontier_out(frontier),
        random_portfolios=random_points,
        asset_stats=asset_stats,
        note="；".join(note_parts) + "。",
    )
