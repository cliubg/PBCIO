"""task-30：组合优化 HTTP API 接线测试（POST /portfolio/optimize）。

覆盖验收三组：各方法（max-sharpe/frontier/risk-parity/mean-cvar）、
数据不足 available=false、约束边界（权重上下限求解内生效、risk-parity
越界不可用、结构性入参 422）。全部使用合成 parquet（tmp_path），不依赖
生产数据；HTTP 层用 FastAPI+TestClient（routes._service monkeypatch 范式）。
"""

from datetime import date, timedelta

import numpy as np
import pandas as pd
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.custom.pbcio import routes
from app.custom.pbcio.opt_api import PortfolioOptimizeRequest, optimize_portfolio
from app.custom.pbcio.store import ResearchStore

SYMBOLS = ["AAA", "BBB", "CCC"]
# AAA 显著漂移更优：无约束 max-sharpe 会集中到 AAA（用于证明约束绑定）
_DRIFTS = {"AAA": 0.0030, "BBB": 0.0005, "CCC": 0.0001}


def publish_daily(store: ResearchStore, *, n_days: int = 250) -> None:
    dates = [d.strftime("%Y-%m-%d") for d in pd.bdate_range("2025-01-06", periods=n_days)]
    rows = []
    for index, symbol in enumerate(SYMBOLS):
        rng = np.random.default_rng(7 + index)
        price = 100.0
        for day in dates:
            price *= 1 + rng.normal(_DRIFTS[symbol], 0.008)
            rows.append({"symbol": symbol, "date": day, "close": round(price, 4)})
    store.publish("daily", "tushare", rows)


def service_for(tmp_path) -> object:
    from app.custom.pbcio.service import ResearchService

    service = ResearchService(tmp_path)
    publish_daily(service.store)
    return service


def make_client(monkeypatch, service) -> TestClient:
    monkeypatch.setattr(routes, "_service", lambda _request: service)
    app = FastAPI()
    app.include_router(routes.router)
    return TestClient(app)


def optimize(client: TestClient, payload: dict) -> dict:
    response = client.post("/api/custom/pbcio/portfolio/optimize", json=payload)
    assert response.status_code == 200, response.text
    return response.json()


# ---------------------------------------------------------------------------
# 各方法
# ---------------------------------------------------------------------------


def test_portfolio_symbols_derived_from_manifest(tmp_path, monkeypatch):
    """GET /portfolio/symbols 按 source 返回 manifest 派生池（task-42，无硬编码）。"""
    client = make_client(monkeypatch, service_for(tmp_path))
    data = client.get("/api/custom/pbcio/portfolio/symbols").json()
    assert data == {"source": "tushare", "symbols": sorted(SYMBOLS)}
    other = client.get(
        "/api/custom/pbcio/portfolio/symbols", params={"source": "yahoo"}
    ).json()
    assert other == {"source": "yahoo", "symbols": []}


def test_max_sharpe_available_with_normalized_weights(tmp_path, monkeypatch):
    client = make_client(monkeypatch, service_for(tmp_path))
    data = optimize(client, {"assets": SYMBOLS, "method": "max-sharpe"})
    assert data["available"] is True
    assert data["reason"] is None
    weights = data["selected"]["weights"]
    assert set(weights) == set(SYMBOLS)
    assert sum(weights.values()) == pytest.approx(1.0, abs=1e-4)
    assert data["params"]["mode"] == "max-sharpe"  # max-sharpe 方法强制该模式
    assert data["params"]["assets"] == SYMBOLS
    assert data["selected"]["sharpe"] > 0
    assert data["max_sharpe"] and data["min_vol"]
    assert len(data["frontier"]) >= 8
    assert data["asset_stats"]["AAA"]["observations"] >= 60
    # 数据位来源标注（防假数据）：note 回显数据集与窗口参数
    assert "daily[tushare]" in data["note"]
    assert data["params"]["start"] in data["note"]


def test_frontier_mode_min_vol_selects_min_vol_point(tmp_path, monkeypatch):
    client = make_client(monkeypatch, service_for(tmp_path))
    data = optimize(
        client, {"assets": SYMBOLS, "method": "frontier", "mode": "min-vol"}
    )
    assert data["available"] is True
    assert data["params"]["mode"] == "min-vol"
    assert data["selected"]["weights"] == data["min_vol"]["weights"]
    assert len(data["frontier"]) >= 8
    assert data["selected"]["volatility"] <= data["max_sharpe"]["volatility"] + 1e-6


def test_risk_parity_is_long_only_with_contributions(tmp_path, monkeypatch):
    client = make_client(monkeypatch, service_for(tmp_path))
    data = optimize(client, {"assets": SYMBOLS, "method": "risk-parity"})
    assert data["available"] is True
    weights = data["selected"]["weights"]
    assert sum(weights.values()) == pytest.approx(1.0, abs=1e-4)
    assert all(weight > 0 for weight in weights.values())
    contributions = data["selected"]["risk_contributions"]
    assert set(contributions) == set(SYMBOLS)
    assert sum(contributions.values()) == pytest.approx(1.0, abs=1e-4)


def test_mean_cvar_reports_tail_risk(tmp_path, monkeypatch):
    client = make_client(monkeypatch, service_for(tmp_path))
    data = optimize(
        client,
        {"assets": SYMBOLS, "method": "mean-cvar", "cvar_confidence": 0.95},
    )
    assert data["available"] is True
    assert data["selected"]["cvar"] > 0
    assert data["min_vol"]["var"] > 0  # min-CVaR 槽位携带 VaR 阈值
    assert all("cvar" in row for row in data["frontier"])
    assert "95%" in data["note"]


# ---------------------------------------------------------------------------
# 数据不足 → available=false
# ---------------------------------------------------------------------------


def test_unknown_symbol_reports_unavailable(tmp_path, monkeypatch):
    client = make_client(monkeypatch, service_for(tmp_path))
    data = optimize(client, {"assets": [SYMBOLS[0], "NOPE"]})
    assert data["available"] is False
    assert "不在可用标的池" in data["reason"]
    assert data["selected"] is None


def test_insufficient_history_reports_unavailable(tmp_path):
    store = ResearchStore(tmp_path)
    dates = [d.strftime("%Y-%m-%d") for d in pd.bdate_range("2025-01-06", periods=20)]
    rows = [
        {"symbol": symbol, "date": day, "close": 100.0 + index}
        for index, symbol in enumerate(SYMBOLS)
        for day in dates
    ]
    store.publish("daily", "tushare", rows)
    data = optimize_portfolio(store, PortfolioOptimizeRequest(assets=SYMBOLS))
    assert data["available"] is False
    assert "数据不足" in data["reason"]
    assert "有效交易日" in data["reason"]


# ---------------------------------------------------------------------------
# 约束边界
# ---------------------------------------------------------------------------


def test_weight_bounds_bind_in_solver(tmp_path):
    store = ResearchStore(tmp_path)
    publish_daily(store)
    # 无约束对照：AAA 漂移优势 → 权重集中（证明上下限确实绑定）
    free = optimize_portfolio(
        store, PortfolioOptimizeRequest(assets=SYMBOLS, method="max-sharpe")
    )
    assert free["available"] is True
    assert free["selected"]["weights"]["AAA"] > 0.5
    assert free["selected"]["weights"]["CCC"] < 0.2

    bounded = optimize_portfolio(
        store,
        PortfolioOptimizeRequest(
            assets=SYMBOLS,
            method="max-sharpe",
            constraints={"weight_min": 0.2, "weight_max": 0.5},
        ),
    )
    assert bounded["available"] is True, bounded["reason"]
    for name, weight in bounded["selected"]["weights"].items():
        assert weight >= 0.2 - 1e-3, f"{name}={weight} 低于下限"
        assert weight <= 0.5 + 1e-3, f"{name}={weight} 高于上限"
    assert "已生效" in bounded["note"]


def test_risk_parity_out_of_bounds_reports_unavailable(tmp_path):
    store = ResearchStore(tmp_path)
    publish_daily(store)
    # ERC ≈ 1/3 每标，上限 0.2 不可行 → 该方法无求解内权重约束入口，明确报不可用
    data = optimize_portfolio(
        store,
        PortfolioOptimizeRequest(
            assets=SYMBOLS,
            method="risk-parity",
            constraints={"weight_max": 0.2},
        ),
    )
    assert data["available"] is False
    assert "约束" in data["reason"]


def test_risk_budget_reweights_risk_contributions(tmp_path):
    store = ResearchStore(tmp_path)
    publish_daily(store)
    data = optimize_portfolio(
        store,
        PortfolioOptimizeRequest(
            assets=SYMBOLS,
            method="risk-parity",
            constraints={"risk_budget": [0.6, 0.2, 0.2]},
        ),
    )
    assert data["available"] is True, data["reason"]
    contributions = data["selected"]["risk_contributions"]
    assert contributions["AAA"] == pytest.approx(0.6, abs=0.05)
    # BBB/CCC 预算相同（0.2），不要求彼此顺序
    assert contributions["BBB"] + contributions["CCC"] == pytest.approx(0.4, abs=0.05)
    assert contributions["AAA"] > max(contributions["BBB"], contributions["CCC"])
    assert sum(data["selected"]["weights"].values()) == pytest.approx(1.0, abs=1e-4)


def test_structural_input_errors_return_422(tmp_path, monkeypatch):
    client = make_client(monkeypatch, service_for(tmp_path))
    base = {"assets": SYMBOLS}
    cases = [
        {**base, "assets": [SYMBOLS[0]]},  # 标的 <2
        {**base, "assets": [SYMBOLS[0], SYMBOLS[0]]},  # 重复标的
        {**base, "method": "unknown-method"},  # 枚举外方法
        {
            **base,
            "constraints": {"weight_min": 0.8, "weight_max": 0.3},
        },  # 下限 > 上限
        {
            **base,
            "constraints": {"risk_budget": [1.0]},
        },  # risk_budget 长度不匹配且方法不符
        {
            **base,
            "method": "max-sharpe",
            "constraints": {"risk_budget": [1.0, 1.0, 1.0]},
        },  # risk_budget 仅限 risk-parity
        {
            **base,
            "method": "risk-parity",
            "constraints": {"risk_budget": [1.0, 1.0]},
        },  # risk_budget 长度必须与 assets 一致
        {**base, "constraints": {"risk_budget": [1.0, 1.0, 0.0]}},  # 非正预算
    ]
    for payload in cases:
        response = client.post("/api/custom/pbcio/portfolio/optimize", json=payload)
        assert response.status_code == 422, (payload, response.status_code)


# ---------------------------------------------------------------------------
# P3a（task-71，设计 §3.2）：随机组合云透出 + 资产级年化统计
# ---------------------------------------------------------------------------


def test_random_portfolios_and_asset_stats_exposed(tmp_path, monkeypatch):
    """optimize 响应携带 random_portfolios（Dirichlet 采样降采样≤500 点）与资产级统计。"""
    client = make_client(monkeypatch, service_for(tmp_path))
    data = optimize(client, {"assets": SYMBOLS, "method": "max-sharpe"})
    assert data["available"] is True

    points = data["random_portfolios"]
    assert 100 <= len(points) <= 500  # runner 采样 1000 组，响应降采样到上限内
    assert set(points[0]) == {"return", "volatility", "sharpe"}
    assert all(point["volatility"] >= 0 for point in points)
    # 采样口径进 note（设计 §3.2 文案要求：Dirichlet + 分布背景）
    assert "Dirichlet" in data["note"]
    assert "分布背景" in data["note"]

    stats = data["asset_stats"]
    for asset in SYMBOLS:
        # 同一 returns 矩阵按 252 年化直算（与 PortfolioOptimizer.summary 同源）
        assert stats[asset]["annual_return"] == pytest.approx(
            _DRIFTS[asset] * 252, abs=0.5
        )
        assert stats[asset]["volatility"] == pytest.approx(0.008 * np.sqrt(252), rel=0.3)
        assert np.isfinite(stats[asset]["sharpe"])
    assert stats["AAA"]["annual_return"] > stats["CCC"]["annual_return"]


def test_random_out_downsamples_to_cap():
    """_random_out：超上限等距抽取、不超则原样、空输入回空列表。"""
    from app.custom.pbcio.opt_api import _RANDOM_MAX, _random_out

    frame = pd.DataFrame(
        {"return": np.arange(1000.0), "volatility": np.zeros(1000), "sharpe": np.ones(1000)}
    )
    out = _random_out(frame)
    assert len(out) == _RANDOM_MAX
    assert out[0] == {"return": 0.0, "volatility": 0.0, "sharpe": 1.0}
    assert len(_random_out(frame.iloc[:100])) == 100
    assert _random_out(None) == []


# ---------------------------------------------------------------------------
# 窗口终点口径（批次 5，同 opt_scenario task-88）
# ---------------------------------------------------------------------------


def test_window_end_derived_from_data_cutoff(tmp_path, monkeypatch):
    """批次 5：params.end=数据实际截止日（不再是今天），起点按 window_days 回推，
    note/资产统计同口径（同 opt_scenario task-88 做法）。"""
    client = make_client(monkeypatch, service_for(tmp_path))
    data = optimize(client, {"assets": SYMBOLS, "method": "max-sharpe"})
    assert data["available"] is True, data["reason"]
    # 夹具 publish_daily 发布 2025-01-06 起 250 个工作日，数据止于 2025 年末
    cutoff = pd.bdate_range("2025-01-06", periods=250)[-1].strftime("%Y-%m-%d")
    assert data["params"]["end"] == cutoff
    assert data["params"]["end"] != date.today().isoformat()
    assert data["params"]["start"] == (
        date.fromisoformat(cutoff) - timedelta(days=1095)
    ).isoformat()
    assert "终点=数据实际截止日" in data["note"]
    assert data["asset_stats"]["AAA"]["last_date"] == cutoff
