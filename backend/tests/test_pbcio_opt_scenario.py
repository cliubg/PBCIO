"""task-71 P3b：组合情景回放 HTTP API（POST /portfolio/scenario）。

覆盖设计 §3.3 测试要求：合成收益矩阵上 window/shock 各 1 组已知输入→已知
输出（独立重算 cumprod/cummax/std 口径）、越界与短窗分支、结构性入参 422、
note 来源标注、portfolio= 点位解析。全部使用合成 parquet（tmp_path），
不依赖生产数据；HTTP 层用 FastAPI+TestClient（routes._service monkeypatch 范式）。
"""

from datetime import date

import numpy as np
import pandas as pd
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.custom.pbcio import routes
from app.custom.pbcio.opt_scenario import ScenarioRequest, run_scenario
from app.custom.pbcio.service import ResearchService
from app.custom.pbcio.store import ResearchStore

SYMBOLS = ["AAA", "BBB", "CCC"]
# 确定性日收益：AAA 第 _CRASH_DAY 天单日 -5%，其余按基础漂移 + 轮转 wobble
# （wobble 保证方差非零，期望值仍可由发布序列独立重算）。
_BASE_RETURNS = {"AAA": 0.010, "BBB": 0.005, "CCC": 0.002}
_CRASH_DAY = 10
_CRASH_RETURN = -0.05
_WOBBLE = 0.001
_N_DAYS = 120


def _ret(symbol: str, index: int) -> float:
    if symbol == "AAA" and index == _CRASH_DAY:
        return _CRASH_RETURN
    return _BASE_RETURNS[symbol] + _WOBBLE * ((index % 3) - 1)


def _path(symbol: str, n_days: int = _N_DAYS) -> list[float]:
    """与 publish 完全同式的价格路径（round6 落盘口径）。"""
    price = 100.0
    path: list[float] = []
    for index in range(n_days):
        price *= 1 + _ret(symbol, index)
        path.append(round(price, 6))
    return path


def publish_deterministic(store: ResearchStore) -> tuple[list[str], dict[str, list[float]]]:
    dates = [d.strftime("%Y-%m-%d") for d in pd.bdate_range("2025-01-06", periods=_N_DAYS)]
    paths = {symbol: _path(symbol) for symbol in SYMBOLS}
    rows = [
        {"symbol": symbol, "date": day, "close": paths[symbol][index]}
        for symbol in SYMBOLS
        for index, day in enumerate(dates)
    ]
    store.publish("daily", "tushare", rows)
    return dates, paths


def make_client(monkeypatch, service) -> TestClient:
    monkeypatch.setattr(routes, "_service", lambda _request: service)
    app = FastAPI()
    app.include_router(routes.router)
    return TestClient(app)


def service_for(tmp_path) -> tuple[object, list[str], dict[str, list[float]]]:
    service = ResearchService(tmp_path)
    dates, paths = publish_deterministic(service.store)
    return service, dates, paths


def scenario(client: TestClient, payload: dict) -> dict:
    response = client.post("/api/custom/pbcio/portfolio/scenario", json=payload)
    assert response.status_code == 200, response.text
    return response.json()


def _metrics_np(daily: np.ndarray) -> dict:
    """独立重算口径：与端点 _metrics 同定义（numpy 手写，非调用被测代码）。"""
    nav = np.cumprod(1 + daily)
    peak = np.maximum.accumulate(nav)
    return {
        "cum_return": float(nav[-1] - 1.0),
        "max_drawdown": float(np.min(nav / peak - 1.0)),
        "volatility": float(np.std(daily, ddof=1) * np.sqrt(252)),
    }


# ---------------------------------------------------------------------------
# 已知输入 → 已知输出（window / shock 各一组）
# ---------------------------------------------------------------------------


def test_window_scenario_known_values(tmp_path, monkeypatch):
    """window 情景：全 AAA 权重在常涨窗口 → cum 手算、mdd=0、基准=同窗等权。"""
    service, dates, paths = service_for(tmp_path)
    client = make_client(monkeypatch, service)
    data = scenario(
        client,
        {
            "assets": SYMBOLS,
            "weights": {"AAA": 1.0},  # 子集权重：BBB/CCC 补 0
            "scenarios": [
                {
                    "type": "window",
                    "name": "quiet",
                    "start": dates[20],
                    "end": dates[39],  # 恰 20 个交易日（returns 索引 20..39）
                }
            ],
        },
    )
    assert data["available"] is True, data["reason"]
    out = data["scenarios"][0]
    assert out["type"] == "window"
    assert out["window"] == {"start": dates[20], "end": dates[39], "observations": 20}

    # 独立重算（同一发布公式，窗口内收益全为正 → mdd=0）
    idx = range(20, 40)
    port_rets = np.array([paths["AAA"][i] / paths["AAA"][i - 1] - 1 for i in idx])
    bench_rets = np.array(
        [np.mean([paths[s][i] / paths[s][i - 1] - 1 for s in SYMBOLS]) for i in idx]
    )
    exp_port, exp_bench = _metrics_np(port_rets), _metrics_np(bench_rets)
    assert out["portfolio"]["cum_return"] == pytest.approx(exp_port["cum_return"], abs=1e-5)
    assert out["portfolio"]["max_drawdown"] == pytest.approx(0.0, abs=1e-5)
    assert out["portfolio"]["volatility"] == pytest.approx(exp_port["volatility"], abs=1e-5)
    assert out["benchmark"]["cum_return"] == pytest.approx(exp_bench["cum_return"], abs=1e-5)
    assert out["benchmark"]["max_drawdown"] == pytest.approx(0.0, abs=1e-5)
    assert out["benchmark"]["volatility"] == pytest.approx(exp_bench["volatility"], abs=1e-5)
    for key in ("cum_return", "max_drawdown", "volatility"):
        assert out["delta"][key] == pytest.approx(
            out["portfolio"][key] - out["benchmark"][key], abs=1e-6
        )
    assert out["portfolio"]["cum_return"] > out["benchmark"]["cum_return"]  # AAA 漂移更高

    assert "daily[tushare]" in data["note"]
    assert "同窗口等权" in data["note"]
    assert "显式权重" in data["note"]


def test_shock_scenario_known_values(tmp_path):
    """shock 情景：全 AAA 权重 + 首日 -20% 冲击 → 首日改写传导、基准=未冲击基线。"""
    store = ResearchStore(tmp_path)
    dates, paths = publish_deterministic(store)
    data = run_scenario(
        store,
        ScenarioRequest(
            assets=SYMBOLS,
            weights={"AAA": 1.0},
            scenarios=[
                {"type": "shock", "name": "crash", "asset": "AAA", "return_shock": -0.20}
            ],
        ),
    )
    assert data["available"] is True, data["reason"]
    out = data["scenarios"][0]
    assert out["type"] == "shock"
    assert out["window"]["observations"] == len(dates) - 1  # 首日收益被 shift 丢弃

    base = np.array([paths["AAA"][i] / paths["AAA"][i - 1] - 1 for i in range(1, len(dates))])
    shocked = base.copy()
    shocked[0] += -0.20  # 首日该资产收益 += return_shock（权重 1.0）
    exp_port = _metrics_np(shocked)
    exp_bench = _metrics_np(base)
    # 传导公式直证：只改首日，其余连乘不变
    assert (1 + base[0] - 0.20) * np.prod(1 + base[1:]) - 1 == pytest.approx(
        exp_port["cum_return"], abs=1e-12
    )
    # 基线全窗连乘 = 价格首尾比（望远镜消去）
    assert paths["AAA"][-1] / paths["AAA"][0] - 1 == pytest.approx(
        exp_bench["cum_return"], abs=1e-6
    )

    assert out["portfolio"]["cum_return"] == pytest.approx(exp_port["cum_return"], abs=1e-5)
    assert out["portfolio"]["max_drawdown"] == pytest.approx(exp_port["max_drawdown"], abs=1e-5)
    assert out["portfolio"]["volatility"] == pytest.approx(exp_port["volatility"], abs=1e-5)
    assert out["benchmark"]["cum_return"] == pytest.approx(exp_bench["cum_return"], abs=1e-5)
    assert out["delta"]["cum_return"] == pytest.approx(
        out["portfolio"]["cum_return"] - out["benchmark"]["cum_return"], abs=1e-6
    )
    assert out["delta"]["cum_return"] < 0  # 单日冲击显著损害全窗累计
    assert "同权重未冲击基线" in data["note"]


# ---------------------------------------------------------------------------
# 护栏分支：越界 / 短窗逐条跳过（task-88）+ 标的不在池
# ---------------------------------------------------------------------------


def test_out_of_range_and_short_window_skip_per_row(tmp_path, monkeypatch):
    """task-88：越界/短窗单条只跳过该条（skipped=true + 原因含数据截止），不再整体失败。"""
    service, dates, _paths = service_for(tmp_path)
    client = make_client(monkeypatch, service)
    data = scenario(
        client,
        {
            "assets": SYMBOLS,
            "weights": {"AAA": 1.0},
            "scenarios": [
                {"type": "window", "name": "old", "start": "2020-01-01", "end": "2020-02-01"},
                {"type": "window", "name": "tiny", "start": dates[20], "end": dates[24]},
            ],
        },
    )
    assert data["available"] is True  # 整体不再因单条情景失败
    assert data["reason"] is None
    rows = data["scenarios"]
    assert [row["name"] for row in rows] == ["old", "tiny"]

    out_of_range, short = rows
    assert out_of_range["skipped"] is True
    assert "越出数据范围" in out_of_range["skip_reason"]
    assert f"数据截止 {dates[-1]}" in out_of_range["skip_reason"]
    assert out_of_range["portfolio"] is None
    assert out_of_range["benchmark"] is None
    assert out_of_range["delta"] is None
    assert out_of_range["window"] is None

    assert short["skipped"] is True
    assert "有效交易日" in short["skip_reason"]
    assert "< 20" in short["skip_reason"]
    assert f"数据截止 {dates[-1]}" in short["skip_reason"]
    assert short["portfolio"] is None


def test_mixed_scenarios_skip_only_invalid_rows(tmp_path, monkeypatch):
    """混合情景：合法 window/shock 照常出指标，仅越界条跳过，顺序与入参一致。"""
    service, dates, _paths = service_for(tmp_path)
    client = make_client(monkeypatch, service)
    data = scenario(
        client,
        {
            "assets": SYMBOLS,
            "weights": {"AAA": 1.0},
            "scenarios": [
                {
                    "type": "window",
                    "name": "quiet",
                    "start": dates[20],
                    "end": dates[39],
                },
                {"type": "window", "name": "old", "start": "2020-01-01", "end": "2020-02-01"},
                {"type": "shock", "name": "crash", "asset": "AAA", "return_shock": -0.20},
            ],
        },
    )
    assert data["available"] is True
    rows = data["scenarios"]
    assert [row["name"] for row in rows] == ["quiet", "old", "crash"]
    assert rows[0]["skipped"] is False
    assert rows[0]["skip_reason"] is None
    assert rows[0]["window"]["observations"] == 20
    assert rows[0]["portfolio"]["cum_return"] is not None
    assert rows[1]["skipped"] is True
    assert rows[1]["skip_reason"] is not None
    assert rows[2]["skipped"] is False
    assert rows[2]["window"]["observations"] == len(dates) - 1
    assert "跳过 1" in data["note"]


def test_window_end_derived_from_data_cutoff(tmp_path, monkeypatch):
    """task-88 W3：params.end=数据实际截止日（不再是今天），shock 窗口同口径。"""
    service, dates, _paths = service_for(tmp_path)
    client = make_client(monkeypatch, service)
    data = scenario(
        client,
        {
            "assets": SYMBOLS,
            "weights": {"AAA": 1.0},
            "scenarios": [
                {"type": "shock", "name": "crash", "asset": "AAA", "return_shock": -0.20}
            ],
        },
    )
    assert data["available"] is True, data["reason"]
    assert data["params"]["end"] == dates[-1]
    assert data["params"]["end"] != date.today().isoformat()  # 夹具数据止于 2025 年中
    assert data["scenarios"][0]["window"]["end"] == dates[-1]
    assert "终点=数据实际截止日" in data["note"]


def test_unknown_symbol_reports_unavailable(tmp_path, monkeypatch):
    service, _dates, _paths = service_for(tmp_path)
    client = make_client(monkeypatch, service)
    data = scenario(
        client,
        {
            "assets": [SYMBOLS[0], "NOPE"],
            "weights": {SYMBOLS[0]: 1.0},
            "scenarios": [
                {"type": "window", "name": "w", "start": "2025-01-20", "end": "2025-02-14"}
            ],
        },
    )
    assert data["available"] is False
    assert "不在可用标的池" in data["reason"]


# ---------------------------------------------------------------------------
# 结构性入参 → 422
# ---------------------------------------------------------------------------


def test_structural_input_errors_return_422(tmp_path, monkeypatch):
    service, _dates, _paths = service_for(tmp_path)
    client = make_client(monkeypatch, service)
    win = {"type": "window", "name": "w", "start": "2025-01-20", "end": "2025-02-14"}
    shock = {"type": "shock", "name": "s", "asset": "NOPE", "return_shock": -0.1}
    many = [
        {"type": "shock", "name": f"s{i}", "asset": "AAA", "return_shock": -0.1}
        for i in range(11)
    ]
    cases = [
        {"assets": SYMBOLS, "scenarios": [win]},  # weights/portfolio 都缺
        {
            "assets": SYMBOLS,
            "weights": {"AAA": 1.0},
            "portfolio": "max_sharpe",
            "scenarios": [win],
        },  # 二选一却并存
        {"assets": SYMBOLS, "weights": {"AAA": 0.9}, "scenarios": [win]},  # 和≠1
        {
            "assets": SYMBOLS,
            "weights": {"AAA": 1.5, "BBB": -0.5},
            "scenarios": [win],
        },  # 负权重
        {
            "assets": SYMBOLS,
            "weights": {"AAA": 0.5, "NOPE": 0.5},
            "scenarios": [win],
        },  # 池外权重键
        {"assets": SYMBOLS, "weights": {"AAA": 1.0}, "scenarios": [shock]},  # shock 资产不在池
        {"assets": SYMBOLS, "weights": {"AAA": 1.0}, "scenarios": many},  # >10 条
        {"assets": SYMBOLS, "weights": {"AAA": 1.0}, "scenarios": []},  # 空列表
        {
            "assets": SYMBOLS,
            "weights": {"AAA": 1.0},
            "scenarios": [{"type": "window", "name": "w", "start": "2025-01-20"}],
        },  # window 缺 end
        {
            "assets": SYMBOLS,
            "weights": {"AAA": 1.0},
            "scenarios": [
                {"type": "window", "name": "w", "start": "2025-02-14", "end": "2025-01-20"}
            ],
        },  # start > end
        {
            "assets": [SYMBOLS[0], SYMBOLS[0]],
            "weights": {SYMBOLS[0]: 1.0},
            "scenarios": [win],
        },  # 重复标的
    ]
    for payload in cases:
        response = client.post("/api/custom/pbcio/portfolio/scenario", json=payload)
        assert response.status_code == 422, (payload, response.status_code)


# ---------------------------------------------------------------------------
# portfolio= 点位解析 + note 来源标注
# ---------------------------------------------------------------------------


def test_portfolio_point_resolution_and_note(tmp_path, monkeypatch):
    service, _dates, _paths = service_for(tmp_path)
    client = make_client(monkeypatch, service)
    data = scenario(
        client,
        {
            "assets": SYMBOLS,
            "portfolio": "min_vol",
            "scenarios": [
                {"type": "window", "name": "w", "start": "2025-01-20", "end": "2025-02-14"}
            ],
        },
    )
    assert data["available"] is True, data["reason"]
    assert data["params"]["portfolio"] == "min_vol"
    assert data["params"]["weights"] is None
    assert len(data["scenarios"]) == 1
    assert data["scenarios"][0]["portfolio"]["cum_return"] is not None
    # note 来源标注（数据位来源 + 点位解析依据 + 年化口径）
    assert "daily[tushare]" in data["note"]
    assert "portfolio=min_vol（run_mvo classic 解）" in data["note"]
    assert "无风险利率" in data["note"]
    assert "年化 252 交易日" in data["note"]
