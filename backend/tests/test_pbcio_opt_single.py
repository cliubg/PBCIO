"""task-71 S1：单资产稳健优化端点接线测试（POST /single/optimize）。

覆盖设计 §2.4 测试计划：正常路径（最优参数 + 曲线 + 警示字段齐）、422 结构性
错误（多标的 / 未知 objective / 空网格 / 超上限组合 / 未知策略 / 窗口太短）、
available=false（执行失败 / 全部组合不合格）、overfit_warnings 7 码各 ≥1 例
（构造数据单测）、真实 RobustOptimizeService 进程内编排（假回测服务，同
test_optimizer_run 范式）。全部使用进程内夹具，不依赖生产数据。
"""

from __future__ import annotations

from dataclasses import asdict
from datetime import date
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.backtest.robust_optimizer import RobustOptimizeService
from app.backtest.strategy import StrategyBacktestResult
from app.custom.pbcio import opt_single, routes
from app.custom.pbcio.opt_single import derive_overfit_warnings

# 9 组合网格 (0.01~0.05 step 0.005); 峰值在 0.025, 平缓坡 (邻域衰减 < tol)
PARAMS_META = [
    {"id": "ma_proximity", "type": "float", "default": 0.02,
     "min": 0.01, "max": 0.05, "step": 0.005},
]
GRID = {"ma_proximity": {"min": 0.01, "max": 0.05, "step": 0.005}}
GRID_SIZE = 9
PEAK = 0.025

# 超上限网格: 46×46 = 2116 组合 (> SINGLE_GRID_MAX=500, 也 > 引擎 2000)
_WIDE_META = [
    {"id": "x", "type": "float", "default": 0.0, "min": 0.0, "max": 45.0, "step": 1.0},
    {"id": "y", "type": "float", "default": 0.0, "min": 0.0, "max": 45.0, "step": 1.0},
]
_WIDE_GRID = {
    "x": {"min": 0.0, "max": 45.0, "step": 1.0},
    "y": {"min": 0.0, "max": 45.0, "step": 1.0},
}


def score_fn(params: dict) -> float:
    """平缓坡峰值: 邻域衰减 0.025 < tol 0.1 → plateau (正常路径不触发尖峰警报)。"""
    return 2.0 - abs(float(params.get("ma_proximity", PEAK)) - PEAK) * 5.0


class _FakeRunResult:
    def __init__(self, stats: dict, error: str | None = None):
        self.stats = stats
        self.error = error


class _FakeBacktestService:
    """只按参数打分的假回测服务 (进程内编排测试用, 与窗口无关)。"""

    def __init__(self, fn):
        self._fn = fn

    def run(self, config, cancel_event=None, result_policy=None, prepared=None):
        score = self._fn(config.params or {})
        return _FakeRunResult(stats={
            "sortino": score,
            "sharpe": score / 2.0,
            "n_trades": 120,
            "total_return": score,
            "max_drawdown": -0.1,
        })


class _FakeStrategyEngine:
    def __init__(self, meta):
        self._definition = SimpleNamespace(meta={"params": meta})

    def get(self, strategy_id: str):
        if strategy_id != "ma_cross":
            raise ValueError(f"策略不存在: {strategy_id}")
        return self._definition


def make_client(tmp_path, *, engine=None) -> TestClient:
    app = FastAPI()
    app.include_router(routes.router)
    app.state.repo = SimpleNamespace(store=SimpleNamespace(data_dir=tmp_path))
    app.state.strategy_engine = engine if engine is not None else _FakeStrategyEngine(PARAMS_META)
    return TestClient(app)


def post(client: TestClient, **overrides) -> object:
    payload = {
        "symbol": "000001.SZ",
        "strategy_id": "ma_cross",
        "param_grid": GRID,
        "objective": "sortino",
        "window": {"start": "2024-01-01", "end": "2024-06-30"},
        "constraints": {"k_segments": 2, "min_trades_total": 30},
    }
    payload.update(overrides)
    return client.post("/api/custom/pbcio/single/optimize", json=payload)


def _fake_best_backtest(bcfg, _data_dir) -> dict:
    """真 StrategyBacktestResult → asdict (与 worker 返回同构)。"""
    return asdict(StrategyBacktestResult(
        run_id="s1-test",
        config={"strategy_id": bcfg.strategy_id, "params": dict(bcfg.params or {})},
        stats={"sortino": 2.0, "n_trades": 240, "total_return": 1.8},
        equity_curve=[
            {"date": "2024-01-02", "value": 1.0},
            {"date": "2024-06-28", "value": 1.3},
        ],
    ))


def _patch_inprocess(monkeypatch, engine) -> None:
    """把执行缝换成 真 RobustOptimizeService + 假回测服务 的进程内调用。"""

    def _run(rcfg, _data_dir):
        return RobustOptimizeService(_FakeBacktestService(score_fn), engine).robust_optimize(rcfg)

    monkeypatch.setattr(opt_single, "_run_robust", _run)
    monkeypatch.setattr(opt_single, "_run_best_backtest", _fake_best_backtest)


# ---------------------------------------------------------------------------
# 正常路径
# ---------------------------------------------------------------------------


def test_happy_path_best_params_curve_and_warnings(tmp_path, monkeypatch):
    engine = _FakeStrategyEngine(PARAMS_META)
    client = make_client(tmp_path, engine=engine)
    _patch_inprocess(monkeypatch, engine)

    response = post(client)
    assert response.status_code == 200, response.text
    data = response.json()

    # 最优参数 = 平缓坡峰值 0.025; 方向/窗口/规模回显
    assert data["available"] is True
    assert data["reason"] is None
    assert data["best_params"]["ma_proximity"] == pytest.approx(PEAK)
    assert data["objective"] == "sortino"
    assert data["direction"] == "max"
    assert len(data["windows"]) == 2
    assert data["n_combinations"] == GRID_SIZE
    assert data["n_completed"] == GRID_SIZE
    assert 0 < len(data["results"]) <= opt_single.RESULTS_TOP_K
    assert data["results"][0]["rank"] == 1

    # 警示字段齐 + 派生正确: K=2 → thin_folds(info); 平缓坡 → 无尖峰警报
    codes = [w["code"] for w in data["overfit_warnings"]]
    assert codes == ["thin_folds"]
    assert data["overfit_warnings"][0]["level"] == "info"

    # best_backtest 终跑曲线非空 (真 dataclass → asdict 同 worker)
    assert data["best_backtest"] is not None
    assert len(data["best_backtest"]["equity_curve"]) == 2
    assert data["best_backtest"]["stats"]["sortino"] == pytest.approx(2.0)

    # note 数据来源回显 (防假数据): 来源 + 策略 + 窗口 + K段 + 成本参数
    assert "repo daily[" in data["note"]
    assert "ma_cross" in data["note"]
    assert "2024-01-01" in data["note"]
    assert "K段=2" in data["note"]
    assert "成本参数=默认" in data["note"]


def test_include_curve_false_skips_best_backtest(tmp_path, monkeypatch):
    engine = _FakeStrategyEngine(PARAMS_META)
    client = make_client(tmp_path, engine=engine)
    _patch_inprocess(monkeypatch, engine)

    data = post(client, include_curve=False).json()
    assert data["available"] is True
    assert data["best_backtest"] is None
    assert data["best_params"]["ma_proximity"] == pytest.approx(PEAK)


# ---------------------------------------------------------------------------
# 422 结构性错误
# ---------------------------------------------------------------------------


def test_422_multi_symbol_rejected(tmp_path):
    client = make_client(tmp_path)
    response = post(client, symbol="000001.SZ,600519.SH")
    assert response.status_code == 422
    assert "单个标的" in str(response.json()["detail"])


def test_422_unknown_objective_rejected(tmp_path):
    client = make_client(tmp_path)
    response = post(client, objective="bogus_metric")
    assert response.status_code == 422
    assert "不适合作稳健优化" in str(response.json()["detail"])


def test_422_empty_grid_rejected(tmp_path):
    client = make_client(tmp_path)
    response = post(client, param_grid={})
    assert response.status_code == 422


def test_422_grid_over_cap_rejected(tmp_path):
    client = make_client(tmp_path, engine=_FakeStrategyEngine(_WIDE_META))
    response = post(client, param_grid=_WIDE_GRID)
    assert response.status_code == 422
    detail = str(response.json()["detail"])
    assert "超过单资产同步端点上限" in detail
    assert str(opt_single.SINGLE_GRID_MAX) in detail


def test_422_unknown_strategy_rejected(tmp_path):
    client = make_client(tmp_path)
    response = post(client, strategy_id="no_such_strategy")
    assert response.status_code == 422
    assert "策略不存在" in str(response.json()["detail"])


def test_422_window_too_short_rejected(tmp_path):
    client = make_client(tmp_path)
    response = post(
        client,
        window={"start": "2024-01-01", "end": "2024-01-10"},
        constraints={"k_segments": 2},
    )
    assert response.status_code == 422
    assert "区间太短" in str(response.json()["detail"])


# ---------------------------------------------------------------------------
# available=false (200)
# ---------------------------------------------------------------------------


def test_available_false_on_execution_failure(tmp_path, monkeypatch):
    client = make_client(tmp_path)

    def _boom(_rcfg, _data_dir):
        raise RuntimeError("数据不足: 000001.SZ 在窗口内无可用日线")

    monkeypatch.setattr(opt_single, "_run_robust", _boom)
    data = post(client).json()
    assert data["available"] is False
    assert "数据不足" in data["reason"]
    assert data["best_params"] is None
    assert data["best_backtest"] is None
    assert data["overfit_warnings"] == []
    assert data["note"]  # note 仍回显来源


def test_available_false_when_all_combos_disqualified(tmp_path, monkeypatch):
    engine = _FakeStrategyEngine(PARAMS_META)
    client = make_client(tmp_path, engine=engine)
    _patch_inprocess(monkeypatch, engine)

    # 门槛高到不可能达标 (2 段×120=240 笔 < 999999) → 全部组合除名
    data = post(client, constraints={"k_segments": 2, "min_trades_total": 999999}).json()
    assert data["available"] is False
    assert "通过门槛" in data["reason"]
    assert data["best_params"] is None
    assert data["best_backtest"] is None
    # 参照行交易数低于门槛 → few_trades (high); 结果仍透出 (透明垫底)
    codes = [w["code"] for w in data["overfit_warnings"]]
    assert "few_trades" in codes
    assert data["results"][0]["disqualified"] is True
    assert data["n_completed"] == GRID_SIZE


# ---------------------------------------------------------------------------
# overfit_warnings 7 码 (构造数据, 设计 §2.4 阈值表)
# ---------------------------------------------------------------------------


def _best(**overrides) -> dict:
    row = {"params": {"p": 1}, "score": 1.0, "spread": 0.1, "median": 1.0,
           "worst": 0.9, "trades_total": 120, "disqualified": False}
    row.update(overrides)
    return row


def _result(best=None, **overrides) -> dict:
    result = {
        "k_segments": 4,
        "min_trades_total": 30,
        "best_row_detail": best,
        "convergence": {"label": "unanimous", "max_count": 4},
        "plateau": {"label": "plateau", "ratio": 1.0},
        "results": [],
    }
    result.update(overrides)
    return result


def _codes(warnings) -> list:
    return [w["code"] for w in warnings]


def test_warning_segment_disperse_thresholds():
    warn = derive_overfit_warnings(_result(_best(spread=0.4)), 30)
    assert _codes(warn) == ["segment_disperse"]
    assert warn[0]["level"] == "warn"
    high = derive_overfit_warnings(_result(_best(spread=0.75)), 30)
    assert _codes(high) == ["segment_disperse"]
    assert high[0]["level"] == "high"
    # 阈值内 (<=0.3) 不报
    assert _codes(derive_overfit_warnings(_result(_best(spread=0.3)), 30)) == []


def test_warning_champion_split_needs_k3():
    split = _result(_best(), convergence={"label": "scattered", "max_count": 1})
    assert _codes(derive_overfit_warnings(split, 30)) == ["champion_split"]
    # K=2 时不收敛是常态, 不报 champion_split (但 thin_folds 仍会因 k<3 触发)
    scattered = _result(_best(), k_segments=2,
                        convergence={"label": "scattered", "max_count": 1})
    codes = _codes(derive_overfit_warnings(scattered, 30))
    assert "champion_split" not in codes
    assert codes == ["thin_folds"]


def test_warning_narrow_peak_labels():
    for label in ("peak", "isolated"):
        warnings = derive_overfit_warnings(_result(_best(), plateau={"label": label}), 30)
        assert _codes(warnings) == ["narrow_peak"]
    # plateau/slope 不报
    assert _codes(derive_overfit_warnings(_result(_best(), plateau={"label": "plateau"}), 30)) == []
    assert _codes(derive_overfit_warnings(_result(_best(), plateau={"label": "slope"}), 30)) == []


def test_warning_is_oos_degradation():
    warnings = derive_overfit_warnings(_result(_best(degradation=0.35, degradation_pct=0.35)), 30)
    assert _codes(warnings) == ["is_oos_degradation"]
    below = _result(_best(degradation=0.1, degradation_pct=0.1))
    assert _codes(derive_overfit_warnings(below, 30)) == []


def test_warning_few_trades_on_best_and_disqualified_ref():
    # best 行交易数不足 (构造数据验证阈值)
    warnings = derive_overfit_warnings(_result(_best(trades_total=10)), 30)
    assert _codes(warnings) == ["few_trades"]
    assert warnings[0]["level"] == "high"
    # best 缺席 → 参照首个非 error 行 (被除名第一名)
    disqualified = _best(trades_total=10, disqualified=True,
                         disqualify_reason="K 段合计交易数 10 < 30")
    ref_result = _result(None, results=[disqualified, {"params": {"p": 2}, "error": "boom"}])
    assert _codes(derive_overfit_warnings(ref_result, 30)) == ["few_trades"]
    # min_trades_total=0 关闭门槛 → 不报
    assert _codes(derive_overfit_warnings(_result(_best(trades_total=10)), 0)) == []


def test_warning_thin_folds_info():
    warnings = derive_overfit_warnings(_result(_best(), k_segments=2), 30)
    assert _codes(warnings) == ["thin_folds"]
    assert warnings[0]["level"] == "info"
    assert _codes(derive_overfit_warnings(_result(_best(), k_segments=4), 30)) == []


def test_warning_walk_degradation_only_with_walkforward_field():
    # S1 结果不含 walkforward → 恒不触发
    assert _codes(derive_overfit_warnings(_result(_best()), 30)) == []
    bad = _result(_best(), walkforward={"degradation": 0.5, "consistency": 0.9})
    assert _codes(derive_overfit_warnings(bad, 30)) == ["walk_degradation"]
    inconsistent = _result(_best(), walkforward={"degradation": 0.1, "consistency": 0.4})
    assert _codes(derive_overfit_warnings(inconsistent, 30)) == ["walk_degradation"]
    healthy = _result(_best(), walkforward={"degradation": 0.1, "consistency": 0.9})
    assert _codes(derive_overfit_warnings(healthy, 30)) == []


# ---------------------------------------------------------------------------
# task-87 契约（W1 契约钉字段）：constraints.backtest_kwargs 与后端白名单对齐
# ---------------------------------------------------------------------------

# 与 frontend/src/custom/pbcio/SingleOptimize.tsx 实际 payload 逐键一致。
_FRONTEND_BACKTEST_KWARGS = {
    "slippage_bps": 5.0,
    "fees_pct": 0.0002,
    "holding_days": 5,
    "matching": "open_t+1",
}


def test_frontend_backtest_kwargs_pass_validate_and_config():
    """① 前端实际 payload 四键过 _validate_backtest_kwargs + StrategyBacktestConfig。"""
    from app.backtest.optimizer import _validate_backtest_kwargs
    from app.backtest.strategy import StrategyBacktestConfig

    kwargs = dict(_FRONTEND_BACKTEST_KWARGS)
    _validate_backtest_kwargs(kwargs)  # 不抛 = 白名单通过
    cfg = StrategyBacktestConfig(
        strategy_id="ma_cross",
        symbols=["000001.SZ"],
        start=date(2024, 1, 1),
        end=date(2024, 6, 30),
        **kwargs,
    )
    assert cfg.matching == "open_t+1"
    assert cfg.entry_fill == "open_t+1"
    assert cfg.exit_fill == "open_t+1"
    assert cfg.slippage_bps == 5.0
    assert cfg.fees_pct == 0.0002
    assert cfg.holding_days == 5


def test_frontend_payload_cost_keys_accepted_http(tmp_path, monkeypatch):
    """四键走完整 HTTP 路径（含 best_backtest 的 StrategyBacktestConfig 构造）→ 200。"""
    engine = _FakeStrategyEngine(PARAMS_META)
    client = make_client(tmp_path, engine=engine)
    _patch_inprocess(monkeypatch, engine)
    response = post(
        client,
        constraints={
            "k_segments": 2,
            "min_trades_total": 30,
            "backtest_kwargs": dict(_FRONTEND_BACKTEST_KWARGS),
        },
    )
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["available"] is True
    assert "matching=open_t+1" in data["note"]  # 成本参数回显（sorted items）
    assert "slippage_bps=5.0" in data["note"]


def test_422_mapping_typo_key_rejected(tmp_path):
    """② 旧键 mapping（matching 拼写漂移）→ 422，且合法列表含正确键 matching。"""
    from app.backtest.optimizer import _validate_backtest_kwargs

    with pytest.raises(ValueError, match="mapping"):
        _validate_backtest_kwargs({"mapping": "open_t+1"})

    client = make_client(tmp_path)
    response = post(
        client,
        constraints={
            "k_segments": 2,
            "min_trades_total": 30,
            "backtest_kwargs": {"mapping": "open_t+1"},
        },
    )
    assert response.status_code == 422
    detail = str(response.json()["detail"])
    assert "mapping" in detail
    assert "matching" in detail


def test_opt_bt_fields_aligns_with_strategy_config():
    """③ _OPT_BT_FIELDS 透传字段 ⊆ StrategyBacktestConfig，matching 枚举一致。"""
    from dataclasses import fields
    from typing import get_args, get_type_hints

    from app.api.backtest import _OPT_BT_FIELDS, _opt_backtest_kwargs
    from app.backtest.optimizer import _RESERVED_BT_KEYS
    from app.backtest.strategy import StrategyBacktestConfig

    valid = {f.name for f in fields(StrategyBacktestConfig)} - _RESERVED_BT_KEYS
    assert set(_OPT_BT_FIELDS) <= valid
    assert "matching" in _OPT_BT_FIELDS

    matching_values = set(get_args(get_type_hints(
        StrategyBacktestConfig, localns={"DailySnapshotRef": object}
    )["matching"]))
    assert matching_values == {"close_t", "open_t+1"}
    for value in matching_values:
        cfg = StrategyBacktestConfig(
            strategy_id="ma_cross",
            symbols=["000001.SZ"],
            start=date(2024, 1, 1),
            end=date(2024, 6, 30),
            matching=value,
        )
        assert cfg.matching == value

    # 透传函数产出键集 = _OPT_BT_FIELDS，matching 取值不越出枚举
    kwargs = _opt_backtest_kwargs(
        "open_t+1", 0.0002, None, None, 5.0, 10, 1.0, 1_000_000.0, "equal", "position", 5
    )
    assert set(kwargs) == set(_OPT_BT_FIELDS)
    assert kwargs["matching"] in matching_values
