"""task-24 Phase1：wealthpilot 组合优化核心移植测试。

验收三组断言：均值方差、有效前沿、约束求解；另覆盖 runner 编排
（MVO/CVaR/风险平价/BL）与数据契约（复权收益矩阵、manifest 标的池）。
全部使用固定种子合成收益 + tmp_path 合成 parquet，不依赖生产数据。
"""

import numpy as np
import pandas as pd
import pytest

from app.custom.pbcio.opt_constraints import (
    build_group_constraints,
    caps_for_tolerance,
)
from app.custom.pbcio.opt_data import (
    adjusted_close,
    available_symbols,
    returns_matrix,
)
from app.custom.pbcio.opt_optimizer import PortfolioOptimizer
from app.custom.pbcio.opt_service import run_bl, run_cvar, run_mvo, run_risk_parity
from app.custom.pbcio.store import ResearchStore

ASSETS = ["A", "B", "C", "D"]


def make_returns(n_days: int = 252, seed: int = 7) -> pd.DataFrame:
    """固定种子的合成日收益（含共同因子相关结构）。"""
    rng = np.random.default_rng(seed)
    means = np.array([0.0004, 0.0006, 0.0003, 0.0005])
    vols = np.array([0.012, 0.018, 0.008, 0.015])
    data = rng.normal(means, vols, size=(n_days, len(ASSETS)))
    data += rng.normal(0.0, 0.006, size=(n_days, 1))  # 共同因子 → 相关性
    return pd.DataFrame(data, columns=ASSETS)


def weights_of(result: dict) -> pd.Series:
    return pd.Series(result["weights"], dtype=float)


# ---------------------------------------------------------------------------
# 均值方差
# ---------------------------------------------------------------------------


def test_min_variance_portfolio_is_normalized_and_long_only():
    optimizer = PortfolioOptimizer(make_returns())
    result = optimizer.minimize_volatility()
    assert result["success"] is True
    weights = weights_of(result)
    assert weights.sum() == pytest.approx(1.0, abs=1e-6)
    assert (weights >= -1e-8).all()
    assert result["volatility"] > 0.0
    # 返回值与 portfolio_performance 自洽（年化波动 = √(w'Σw)）
    _, vol, sharpe = optimizer.portfolio_performance(weights.to_numpy())
    assert vol == pytest.approx(result["volatility"], rel=1e-6)
    assert sharpe == pytest.approx(result["sharpe"], rel=1e-6)


def test_max_sharpe_beats_equal_weight():
    optimizer = PortfolioOptimizer(make_returns())
    result = optimizer.maximize_sharpe()
    assert result["success"] is True
    weights = weights_of(result)
    assert weights.sum() == pytest.approx(1.0, abs=1e-6)
    equal_weight_sharpe = optimizer.portfolio_performance(np.full(len(ASSETS), 0.25))[2]
    # 最优点不劣于任意可行点（等权是可行点）
    assert result["sharpe"] >= equal_weight_sharpe - 1e-9


# ---------------------------------------------------------------------------
# 有效前沿
# ---------------------------------------------------------------------------


def test_efficient_frontier_points_are_feasible_and_monotonic():
    optimizer = PortfolioOptimizer(make_returns())
    frontier = optimizer.efficient_frontier(n_points=10)
    assert len(frontier) >= 8  # 允许个别点求解失败被跳过
    weight_cols = [c for c in frontier.columns if c in ASSETS]
    assert weight_cols == ASSETS
    row_sums = frontier[weight_cols].sum(axis=1)
    np.testing.assert_allclose(row_sums.to_numpy(), 1.0, atol=1e-6)
    assert (frontier[weight_cols].to_numpy() >= -1e-8).all()
    assert frontier["volatility"].gt(0.0).all()
    # 目标收益按 linspace 递增，跳点不改变顺序
    assert frontier["return"].is_monotonic_increasing
    # 前沿任一点的波动不低于全局最小方差
    min_vol = optimizer.minimize_volatility()["volatility"]
    assert frontier["volatility"].min() >= min_vol - 1e-8
    assert frontier["return"].max() > frontier["return"].min()


# ---------------------------------------------------------------------------
# 约束求解
# ---------------------------------------------------------------------------


def test_risk_level_caps_build_group_constraints():
    caps = caps_for_tolerance("Moderately Conservative / 稳健型")
    assert caps == {"equity": 0.30, "alternative": 0.15}
    groups = {"equity": ["A", "B"], "alternative": ["C"], "bond": ["D"]}
    constraints = build_group_constraints(caps, ASSETS, groups=groups)
    assert constraints == {
        "equity": {"assets": ["A", "B"], "min": 0.0, "max": 0.30},
        "alternative": {"assets": ["C"], "min": 0.0, "max": 0.15},
    }
    # 未识别的风险等级 / 空 groups / caps 引用未知组 都必须显式失败
    with pytest.raises(ValueError, match="无法识别的风险等级"):
        caps_for_tolerance("随意型")
    with pytest.raises(ValueError, match="non-empty groups mapping"):
        build_group_constraints(caps, ASSETS, groups={})
    with pytest.raises(ValueError, match="未知资产组"):
        build_group_constraints({"alternative": 0.1}, ASSETS, groups={"equity": ["A"]})


def test_max_sharpe_respects_group_caps():
    returns = make_returns()
    caps = caps_for_tolerance("保守型")  # equity ≤ 0.15, alternative ≤ 0.10
    groups = {"equity": ["A", "B"], "alternative": ["C"], "bond": ["D"]}
    constraints = build_group_constraints(caps, ASSETS, groups=groups)
    optimizer = PortfolioOptimizer(returns)
    result = optimizer.maximize_sharpe(group_constraints=constraints)
    assert result["success"] is True
    weights = weights_of(result)
    assert weights.sum() == pytest.approx(1.0, abs=1e-6)
    assert weights["A"] + weights["B"] <= 0.15 + 1e-6
    assert weights["C"] <= 0.10 + 1e-6


def test_risk_parity_equalizes_risk_contributions():
    optimizer, selected, _, _, _, _, _ = run_risk_parity(
        make_returns(), allow_short=False, risk_free_rate=0.045
    )
    weights = np.array([selected["weights"][a] for a in ASSETS])
    assert weights.sum() == pytest.approx(1.0, abs=1e-6)
    assert (weights > 0.0).all()
    contributions = optimizer.risk_contributions(weights)
    # ERC：每个资产的风险贡献 ≈ 1/n。SLSQP 默认 ftol 下实测最大偏差
    # 4.0e-5（相对 1.6e-4），属求解器收敛精度，容差取 1e-4 仍比 1/n 小 2500 倍。
    np.testing.assert_allclose(contributions, 1.0 / len(ASSETS), atol=1e-4)


# ---------------------------------------------------------------------------
# runner 编排（optimize_service 端口）
# ---------------------------------------------------------------------------


def test_run_mvo_classic_returns_frontier_and_normalized_weights():
    returns = make_returns()
    result = run_mvo(
        returns,
        method="classic",
        mode="max-sharpe",
        allow_short=False,
        n_simulations=200,
        risk_free_rate=0.045,
    )
    optimizer, selected, max_sharpe, min_vol, frontier, random_ports, extra = result
    assert isinstance(optimizer, PortfolioOptimizer)
    for slot in (selected, max_sharpe, min_vol):
        weights = weights_of(slot)
        assert weights.sum() == pytest.approx(1.0, abs=1e-6)
    assert 8 <= len(frontier) <= 50  # FRONTIER_POINTS=50, 失败点跳过
    assert len(random_ports) == 1000
    assert extra == {}


def test_run_cvar_min_vol_carries_tail_loss():
    returns = make_returns()
    _, selected, _, min_vol, frontier, _, _ = run_cvar(
        returns,
        mode="min-vol",
        allow_short=False,
        cvar_confidence=0.95,
        risk_free_rate=0.045,
    )
    assert selected is min_vol  # min-vol 模式选中全局最小 CVaR 组合
    assert min_vol["cvar"] > 0.0
    assert weights_of(min_vol).sum() == pytest.approx(1.0, abs=1e-6)
    assert {"return", "volatility", "sharpe", "cvar"} <= set(frontier.columns)
    assert frontier["cvar"].gt(0.0).all()


def test_run_bl_applies_absolute_view():
    returns = make_returns()
    views = [
        {
            "view_type": "absolute",
            "asset_long": "A",
            "expected_return": 0.20,
            "confidence": 80,
        }
    ]
    _, selected, _, _, frontier, _, extra = run_bl(
        returns,
        keys=ASSETS,
        views=views,
        mode="max-sharpe",
        allow_short=False,
        risk_free_rate=0.045,
        delta=2.5,
        tau=0.025,
        custom_market_weights=None,
        resolve_aum_weights=lambda: None,
    )
    assert weights_of(selected).sum() == pytest.approx(1.0, abs=1e-6)
    assert list(extra["posterior_returns"]) == ASSETS
    assert extra["market_weights_source"] == "equal"
    assert extra["view_impacts"] and extra["view_impacts"][0]["impact"] >= 0.0
    assert len(frontier) >= 8


# ---------------------------------------------------------------------------
# 数据契约（opt_data + ResearchStore）
# ---------------------------------------------------------------------------


def publish_demo_daily(store: ResearchStore) -> None:
    store.publish(
        "daily",
        "demo",
        [
            {"symbol": "A", "date": "2026-01-05", "close": 100.0},
            {"symbol": "A", "date": "2026-01-06", "close": 105.0},
            {"symbol": "A", "date": "2026-01-07", "close": 110.0},
            {"symbol": "B", "date": "2026-01-05", "close": 50.0},
            {"symbol": "B", "date": "2026-01-06", "close": 45.0},
            {"symbol": "B", "date": "2026-01-07", "close": 47.5},
        ],
    )
    store.publish(
        "adj_factor",
        "demo",
        [
            {"symbol": "A", "date": "2026-01-05", "adj_factor": 2.0},
            {"symbol": "A", "date": "2026-01-06", "adj_factor": 2.1},
            {"symbol": "A", "date": "2026-01-07", "adj_factor": 2.2},
        ],
    )


def test_returns_matrix_uses_adjusted_close_and_date_intersection(tmp_path):
    store = ResearchStore(tmp_path)
    publish_demo_daily(store)
    returns = returns_matrix(store, ["A", "B"], source="demo", min_observations=2)
    assert list(returns.columns) == ["A", "B"]  # 列序 = 标的池入参序
    assert len(returns) == 2  # 3 个交集交易日 → 2 个收益日
    expected_a = [
        (105.0 * 2.1) / (100.0 * 2.0) - 1.0,
        (110.0 * 2.2) / (105.0 * 2.1) - 1.0,
    ]
    expected_b = [45.0 / 50.0 - 1.0, 47.5 / 45.0 - 1.0]
    np.testing.assert_allclose(returns["A"].to_numpy(), expected_a, atol=1e-12)
    np.testing.assert_allclose(returns["B"].to_numpy(), expected_b, atol=1e-12)
    assert returns.abs().to_numpy().max() < 1.0  # 比例收益为小数制
    assert not returns.isna().any().any()


def test_returns_matrix_validation_errors(tmp_path):
    store = ResearchStore(tmp_path)
    publish_demo_daily(store)
    with pytest.raises(ValueError, match="标的池为空"):
        returns_matrix(store, [], source="demo")
    with pytest.raises(ValueError, match="重复标的"):
        returns_matrix(store, ["A", "A"], source="demo")
    with pytest.raises(ValueError, match="对齐后有效交易日"):
        returns_matrix(store, ["A", "B"], source="demo")  # 默认 min_observations=60
    with pytest.raises(ValueError, match="无数据"):
        adjusted_close(store, "ZZZ", source="demo")


def test_available_symbols_derived_from_manifest(tmp_path):
    store = ResearchStore(tmp_path)
    publish_demo_daily(store)
    assert available_symbols(store, source="demo") == ["A", "B"]
    assert available_symbols(store, dataset="adj_factor") == ["A"]
    assert available_symbols(store, source="absent") == []
