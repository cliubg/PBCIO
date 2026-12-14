"""单资产稳健优化端点（S1，task-71）：POST /api/custom/pbcio/single/optimize。

按设计 /Users/chengliu/pbcio-runtime/audit-20261212/optimize-capability-design.md §2.2/§2.4：

- 同步 REST（make_worker_task + run_worker_task，worker 域执行），保留既有 SSE 端点不动；
- 结构性入参错误（多标的、未知 objective、空网格、超上限组合、非法 backtest_kwargs、
  窗口切不出 K 段）→ HTTP 422；服务器区间护栏 → 400；
- 数据不足 / 执行失败 / 全部组合不合格 → HTTP 200 + {"available": false, "reason": ...}；
- 数据契约：单资产走 worker 域 repo daily[strategy 引擎]（不 import opt_data），
  note 回显来源=repo daily[strategy 引擎]+窗口+K段+成本参数；
- overfit_warnings 7 码派生（设计 §2.4 阈值表）：segment_disperse / champion_split /
  narrow_peak / is_oos_degradation / few_trades / thin_folds / walk_degradation。
"""

from __future__ import annotations

import logging
from datetime import date
from typing import Any

from fastapi import HTTPException, Request
from pydantic import BaseModel, Field, field_validator, model_validator

from app.backtest import guards
from app.backtest.optimizer import (
    GRID_MAX_COMBINATIONS,
    _validate_backtest_kwargs,
    count_combinations,
)
from app.backtest.robust_optimizer import RobustOptimizeConfig, split_validation_windows
from app.backtest.strategy import StrategyBacktestConfig

logger = logging.getLogger(__name__)

# 单资产同步端点的组合数上限: 同步 REST 占用请求线程, 网格爆炸时拒绝而不是排队。
# 引擎硬上限 GRID_MAX_COMBINATIONS=2000 (host core), 此处更严。
SINGLE_GRID_MAX = 500
# 响应只带排名前 N 的组合明细 (前端表格分页用)。
RESULTS_TOP_K = 50


class SingleOptimizeWindow(BaseModel):
    start: date
    end: date

    @model_validator(mode="after")
    def _check_range(self):
        if self.start > self.end:
            raise ValueError("window.start 必须早于或等于 window.end")
        return self


class SingleOptimizeConstraints(BaseModel):
    min_trades_total: int = Field(default=30, ge=0)
    k_segments: int = Field(default=4, ge=2, le=6)
    stage2_top_n: int = Field(default=20, ge=0)
    backtest_kwargs: dict[str, Any] = Field(default_factory=dict)


class SingleOptimizeRequest(BaseModel):
    symbol: str = Field(min_length=1, max_length=64)
    strategy_id: str = Field(min_length=1, max_length=64)
    param_grid: dict[str, Any] = Field(min_length=1)
    objective: str = "sortino"
    window: SingleOptimizeWindow
    constraints: SingleOptimizeConstraints = Field(default_factory=SingleOptimizeConstraints)
    include_curve: bool = True

    @field_validator("symbol")
    @classmethod
    def _single_symbol(cls, value: str) -> str:
        if "," in value:
            raise ValueError("单资产端点只接受单个标的 (symbol 不能含逗号)")
        return value


# ---------------------------------------------------------------------------
# 过拟合警示 7 码派生 (设计 §2.4 阈值表; 纯函数, 只读 result 不改写)
# ---------------------------------------------------------------------------


def derive_overfit_warnings(result: dict, min_trades_total: int) -> list[dict]:
    """从稳健优化结果派生过拟合警示列表。

    阈值按设计 §2.4：spread>0.3 warn / >0.6 high；冠军不收敛且 K≥3 warn；
    邻域孤峰/孤立 warn；样本内相对折外衰减>30% warn；参照行交易数低于门槛 high；
    K<3 info；walkforward 衰减>0.3 或一致性<0.5 warn（S1 结果不含 walkforward
    字段 → 该码不触发，留给 Phase3 walkforward 接线）。
    """
    warnings: list[dict] = []
    k = int(result.get("k_segments") or 0)
    best = result.get("best_row_detail")
    rows = result.get("results") or []
    # 参照行: 优先 best_row; 全部组合不合格时取排名首个非 error 行 (被除名的第一名)。
    ref = best if best is not None else next((r for r in rows if not r.get("error")), None)

    def _add(code: str, level: str, message: str, evidence: dict) -> None:
        warnings.append({"code": code, "level": level, "message": message, "evidence": evidence})

    # 1) segment_disperse: 冠军 K 段得分极差 (归一空间) — 段间离散即不稳定信号。
    if best is not None and best.get("spread") is not None:
        spread = float(best["spread"])
        if spread > 0.6:
            _add(
                "segment_disperse", "high",
                f"冠军参数各验证段得分极差 {spread:.3f} > 0.6, 段间表现高度不一致",
                {"spread": spread, "median": best.get("median"), "worst": best.get("worst"),
                 "threshold_warn": 0.3, "threshold_high": 0.6},
            )
        elif spread > 0.3:
            _add(
                "segment_disperse", "warn",
                f"冠军参数各验证段得分极差 {spread:.3f} > 0.3, 段间表现不一致",
                {"spread": spread, "median": best.get("median"), "worst": best.get("worst"),
                 "threshold_warn": 0.3, "threshold_high": 0.6},
            )

    # 2) champion_split: 各段冠军不收敛且 K≥3 (K=2 时"不收敛"是常态, 不报)。
    conv = result.get("convergence") or {}
    label = conv.get("label")
    if label and label != "unanimous" and k >= 3:
        _add(
            "champion_split", "warn",
            f"各验证段冠军未收敛 (label={label}, max_count={conv.get('max_count')}/{k}), 最优参数不可信",
            {"label": label, "max_count": conv.get("max_count"), "k_segments": k},
        )

    # 3) narrow_peak: 冠军邻域孤峰/孤立 — 参数选择敏感, 高概率过拟合。
    plateau = result.get("plateau") or {}
    if plateau.get("label") in {"peak", "isolated"}:
        _add(
            "narrow_peak", "warn",
            f"冠军参数邻域为{plateau.get('label')} (label={plateau.get('label')}), 参数敏感易过拟合",
            {"label": plateau.get("label"), "ratio": plateau.get("ratio"),
             "n_valid": plateau.get("n_valid")},
        )

    # 4) is_oos_degradation: 全窗样本内相对 K 段折外的得分衰减 >30%。
    if best is not None and best.get("degradation_pct") is not None:
        degradation_pct = float(best["degradation_pct"])
        if degradation_pct > 0.3:
            _add(
                "is_oos_degradation", "warn",
                f"样本内相对折外得分衰减 {degradation_pct:.1%} > 30%, 样本内成绩虚高",
                {"degradation": best.get("degradation"), "degradation_pct": degradation_pct,
                 "threshold": 0.3},
            )

    # 5) few_trades: 参照行 K 段合计交易数低于门槛 — 统计不可信 (高置信)。
    if min_trades_total and ref is not None and ref.get("trades_total") is not None:
        trades_total = ref["trades_total"]
        if isinstance(trades_total, (int, float)) and trades_total < min_trades_total:
            _add(
                "few_trades", "high",
                f"参照行 K 段合计交易数 {int(trades_total)} < 门槛 {min_trades_total}, 统计不可信",
                {"trades_total": trades_total, "min_trades_total": min_trades_total,
                 "disqualify_reason": ref.get("disqualify_reason")},
            )

    # 6) thin_folds: K<3 时中位/最差统计噪声放大。
    if 0 < k < 3:
        _add(
            "thin_folds", "info",
            f"验证段数 K={k} < 3, 中位/最差统计噪声放大, 建议 K≥3",
            {"k_segments": k, "minimum": 3},
        )

    # 7) walk_degradation: walkforward 独立指标; S1 结果不含 walkforward 字段 → 不触发。
    walkforward = result.get("walkforward")
    if isinstance(walkforward, dict):
        wf_degradation = walkforward.get("degradation")
        wf_consistency = walkforward.get("consistency")
        if (wf_degradation is not None and wf_degradation > 0.3) or (
            wf_consistency is not None and wf_consistency < 0.5
        ):
            _add(
                "walk_degradation", "warn",
                f"walkforward 衰减异常 (degradation={wf_degradation}, consistency={wf_consistency})",
                {"degradation": wf_degradation, "consistency": wf_consistency,
                 "threshold_degradation": 0.3, "threshold_consistency": 0.5},
            )

    return warnings


# ---------------------------------------------------------------------------
# 执行缝 (生产走 worker 子进程; 测试 monkeypatch 这两处)
# ---------------------------------------------------------------------------


def _run_robust(rcfg: RobustOptimizeConfig, data_dir) -> dict:
    """稳健优化执行缝: worker 子进程跑 RobustOptimizeService (与 SSE 端点同域)。"""
    from app.backtest.worker import make_worker_task, run_worker_task
    from app.services.workload import workload
    from app.services.heavy_job_limiter import shared_heavy_job_limiter

    task = make_worker_task("robust_optimize", data_dir, rcfg)
    with shared_heavy_job_limiter.slot("normal"):
        workload.record("backtest.task", "executed")
        return run_worker_task(task)


def _run_best_backtest(bcfg: StrategyBacktestConfig, data_dir) -> dict:
    """最优参数全窗终跑缝: worker 子进程回测, 返回 asdict(StrategyBacktestResult)。"""
    from app.backtest.worker import make_worker_task, run_worker_task
    from app.services.workload import workload
    from app.services.heavy_job_limiter import shared_heavy_job_limiter

    task = make_worker_task("backtest", data_dir, bcfg)
    with shared_heavy_job_limiter.slot("normal"):
        workload.record("backtest.task", "executed")
        return run_worker_task(task)


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------


def _no_best_reason(result: dict) -> str:
    """best_params 缺席时的可读原因 (按 结果状态 → 首行状态 逐级回退)。"""
    if result.get("cancelled"):
        return "优化被取消, 无最优参数"
    rows = result.get("results") or []
    first = rows[0] if rows else None
    if first is None:
        return "无参数组合可评估 (数据不足或全部组合报错)"
    if first.get("disqualified"):
        return f"无参数组合通过门槛: {first.get('disqualify_reason') or 'K 段合计交易数不足'}"
    if first.get("error"):
        return f"全部参数组合回测失败: {first.get('error')}"
    return "无可用参数组合"


def _best_backtest_or_none(
    request: Request, body: SingleOptimizeRequest, best_params: dict, data_dir
) -> dict | None:
    """最优参数全窗终跑 (worker 域): 失败仅记日志, 不影响优化结果本体。"""
    try:
        bcfg = StrategyBacktestConfig(
            strategy_id=body.strategy_id,
            symbols=[body.symbol],
            start=body.window.start,
            end=body.window.end,
            params=dict(best_params),
            **body.constraints.backtest_kwargs,
        )
        run = _run_best_backtest(bcfg, data_dir)
    except Exception as exc:  # noqa: BLE001 - 曲线是补充信息, 任何执行失败都不回滚主结果
        logger.warning("单资产优化 best_backtest 失败 (不影响优化结果): %r", exc)
        return None
    if run.get("error"):
        logger.warning("单资产优化 best_backtest 返回错误: %s", run.get("error"))
        return None
    return {"stats": run.get("stats"), "equity_curve": run.get("equity_curve") or []}


def optimize_single(request: Request, body: SingleOptimizeRequest) -> dict:
    """单资产稳健优化主流程: 校验 → worker 执行 → 警示派生 → 曲线终跑 → 组装。"""
    start = body.window.start
    end = body.window.end
    k_segments = body.constraints.k_segments
    min_trades = body.constraints.min_trades_total
    cost_desc = (
        ", ".join(f"{key}={value}" for key, value in sorted(body.constraints.backtest_kwargs.items()))
        or "默认"
    )
    note = (
        f"单资产稳健优化: 数据来源=repo daily[strategy 引擎 {body.strategy_id}], "
        f"标的={body.symbol}, 窗口={start.isoformat()}~{end.isoformat()}, "
        f"K段={k_segments}, 交易数门槛={min_trades}, 成本参数={cost_desc}"
    )
    base: dict[str, Any] = {
        "available": False,
        "reason": None,
        "params": body.model_dump(mode="json"),
        "best_params": None,
        "best_score": None,
        "objective": body.objective,
        "direction": None,
        "windows": None,
        "n_combinations": None,
        "n_completed": None,
        "results": None,
        "best_backtest": None,
        "overfit_warnings": [],
        "note": note,
    }

    # ---- 结构性校验 (422) / 服务器区间护栏 (400) ----
    try:
        guards.validate_primary_objective(body.objective)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    try:
        _validate_backtest_kwargs(body.constraints.backtest_kwargs)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    try:
        split_validation_windows(start, end, k_segments)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    from app.api.backtest import _guard_server_backtest_range

    _guard_server_backtest_range(start, end)  # 400: settings.backtest_range_guard 内存护栏

    # ---- 策略存在性 + 网格组合数预检 (422); 引擎缺席时跳过 (worker 内仍会校验) ----
    engine = getattr(request.app.state, "strategy_engine", None)
    if engine is not None:
        try:
            definition = engine.get(body.strategy_id)  # 未知策略 → ValueError
            params_meta = definition.meta.get("params", [])
            n_combinations = count_combinations(params_meta, body.param_grid)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        if n_combinations > SINGLE_GRID_MAX:
            raise HTTPException(
                status_code=422,
                detail=(
                    f"参数组合数 {n_combinations} 超过单资产同步端点上限 {SINGLE_GRID_MAX}"
                    f" (引擎上限 {GRID_MAX_COMBINATIONS}); 请增大 step 或缩小范围"
                ),
            )

    data_dir = request.app.state.repo.store.data_dir
    rcfg = RobustOptimizeConfig(
        strategy_id=body.strategy_id,
        symbols=[body.symbol],
        start=start,
        end=end,
        param_grid=body.param_grid,
        objective=body.objective,
        k_segments=k_segments,
        min_trades_total=min_trades,
        stage2_top_n=body.constraints.stage2_top_n,
        backtest_kwargs=dict(body.constraints.backtest_kwargs),
    )
    try:
        result = _run_robust(rcfg, data_dir)
    except Exception as exc:  # noqa: BLE001 - 执行层失败统一降级 available=false (200)
        base["reason"] = f"优化执行失败: {exc}"
        return base

    # ---- 结果组装 (截断 top-N, 警示派生) ----
    results = result.get("results") or []
    base.update({
        "objective": result.get("objective") or body.objective,
        "direction": result.get("direction"),
        "windows": result.get("windows"),
        "n_combinations": result.get("n_combinations"),
        "n_completed": result.get("n_completed"),
        "results": results[:RESULTS_TOP_K],
        "overfit_warnings": derive_overfit_warnings(result, min_trades),
    })
    best_params = result.get("best_params")
    if best_params is None:
        base["reason"] = _no_best_reason(result)
        return base

    base["available"] = True
    base["best_params"] = best_params
    base["best_score"] = result.get("best_score")
    if body.include_curve:
        base["best_backtest"] = _best_backtest_or_none(request, body, best_params, data_dir)
    return base
