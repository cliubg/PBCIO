from __future__ import annotations

from datetime import date, timedelta
from statistics import mean

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.custom.pbcio import routes
from app.custom.pbcio.index_analysis import (
    ERP_BAND_MIN_HISTORY_DAYS,
    ERP_BAND_WINDOW_DAYS,
    erp_band,
)
from app.custom.pbcio.service import ResearchService

START = date(2024, 1, 1)
PE_BASE = 15.0
BOND_BASE = 2.8


def _valuation_rows(count: int = 500, *, source: str = "csi", symbol: str = "000300.SH") -> list[dict]:
    return [
        {
            "date": (START + timedelta(days=index)).isoformat(),
            "pe": PE_BASE + (index % 7) * 0.5,
            "symbol": symbol,
            "source": source,
        }
        for index in range(count)
    ]


def _bond_rows(count: int = 520, *, source: str = "chinabond", symbol: str = "CGB.CN") -> list[dict]:
    rows = []
    for index in range(count):
        day = (START + timedelta(days=index)).isoformat()
        rows.append({
            "date": day, "term_years": 10.0, "tenor": "10Y",
            "raw_value_percent": BOND_BASE + index * 0.001,
            "symbol": symbol, "source": source,
        })
        # 非 10 年期限必须被排除；若误入会把股债收益差拉到 -90 以下。
        rows.append({
            "date": day, "term_years": 3.0, "tenor": "3Y",
            "raw_value_percent": 99.0, "symbol": symbol, "source": source,
        })
    return rows


def _expected_erp(day_index: int) -> float:
    pe = PE_BASE + (day_index % 7) * 0.5
    bond_yield = BOND_BASE + day_index * 0.001
    return 100.0 / pe - bond_yield


def _service_client(monkeypatch, service: ResearchService) -> TestClient:
    monkeypatch.setattr(routes, "_service", lambda _: service)
    app = FastAPI()
    app.include_router(routes.router)
    return TestClient(app, base_url="http://localhost", client=("127.0.0.1", 12345))


def test_erp_band_outputs_rolling_band_after_one_year():
    result = erp_band(_valuation_rows(500), _bond_rows(520))

    assert result["available"] is True
    assert result["window_days"] == ERP_BAND_WINDOW_DAYS == 1095
    assert result["min_history_days"] == ERP_BAND_MIN_HISTORY_DAYS == 365
    series = result["series"]
    assert series[0]["date"] == (START + timedelta(days=365)).isoformat()
    assert len(series) == 500 - 365
    assert result["as_of"] == series[-1]["date"] == (START + timedelta(days=499)).isoformat()
    assert result["start"] == series[0]["date"]
    assert result["samples"] == len(series)
    assert result["z"] == series[-1]["z"]
    assert result["current"] == series[-1]
    assert result["bond_source"] == "国债曲线"
    for point in series:
        assert set(point) == {"date", "erp", "mean3y", "upper", "lower", "z"}
        assert point["lower"] <= point["mean3y"] <= point["upper"]
        if point["z"] is not None and point["upper"] > point["mean3y"]:
            derived = (point["erp"] - point["mean3y"]) / (point["upper"] - point["mean3y"])
            assert abs(derived - point["z"]) < 0.01
    # 非 10 年期限被排除：ERP 应落在 100/PE − 2.8~3.3 的量级，而非 -90。
    assert all(-10.0 < point["erp"] < 60.0 for point in series)


def test_erp_band_window_rolls_over_1095_natural_days():
    count = 1500
    result = erp_band(_valuation_rows(count), _bond_rows(count + 20))
    series = result["series"]

    target_index = 1400
    target = next(
        point for point in series
        if point["date"] == (START + timedelta(days=target_index)).isoformat()
    )
    window_indices = range(target_index - ERP_BAND_WINDOW_DAYS, target_index + 1)
    expected_mean = mean(_expected_erp(index) for index in window_indices)
    full_history_mean = mean(_expected_erp(index) for index in range(0, target_index + 1))

    assert expected_mean != full_history_mean
    assert abs(target["mean3y"] - expected_mean) < 0.01
    assert abs(target["lower"] - (target["mean3y"] - (target["upper"] - target["mean3y"]))) < 1e-9
    assert abs(target["erp"] - _expected_erp(target_index)) < 1e-3


def test_erp_band_waits_for_one_year_of_history():
    result = erp_band(_valuation_rows(300), _bond_rows(320))

    assert result["available"] is False
    assert result["series"] == []
    assert result["samples"] == 0
    assert result["z"] is None
    assert "1 年" in result["reason"]


def test_erp_band_reports_missing_inputs():
    missing_pe = erp_band([], _bond_rows(40))
    assert missing_pe["available"] is False
    assert "市盈率" in missing_pe["reason"]

    missing_bond = erp_band(_valuation_rows(40), [])
    assert missing_bond["available"] is False
    assert "10 年期国债" in missing_bond["reason"]


def test_erp_band_keeps_zero_deviation_z_explicit():
    flat_valuations = [
        {"date": (START + timedelta(days=index)).isoformat(), "pe": 20.0}
        for index in range(500)
    ]
    flat_bonds = [
        {"date": (START + timedelta(days=index)).isoformat(), "term_years": 10.0, "raw_value_percent": 3.0}
        for index in range(500)
    ]

    result = erp_band(flat_valuations, flat_bonds)

    assert result["available"] is True
    assert result["z"] is None
    assert all(point["z"] is None for point in result["series"])


def test_index_erp_band_endpoint_returns_series_and_current_z(monkeypatch, tmp_path):
    service = ResearchService(tmp_path)
    service.store.publish("index_valuation", "csi", _valuation_rows(500))
    service.store.publish("yield_curve", "chinabond", _bond_rows(520))
    client = _service_client(monkeypatch, service)

    response = client.get(
        "/api/custom/pbcio/index-erp-band", params={"symbol": "399300.SZ"},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["available"] is True
    assert payload["symbol"] == "000300.SH"
    assert payload["bond_market"] == "CN"
    assert payload["bond_symbol"] == "CGB.CN"
    assert payload["valuation_sources"] == ["csi"]
    assert payload["z"] is not None
    assert payload["current"]["date"] == payload["as_of"]
    assert payload["series"][-1] == payload["current"]
    assert payload["inputs"]["valuation"]["sources"] == ["csi"]
    assert payload["inputs"]["bond"]["source"] == "chinabond"


def test_index_erp_band_endpoint_returns_empty_without_valuation_source(monkeypatch, tmp_path):
    service = ResearchService(tmp_path)
    service.store.publish("index_valuation", "csi", _valuation_rows(500))
    service.store.publish("yield_curve", "chinabond", _bond_rows(520))
    client = _service_client(monkeypatch, service)

    response = client.get(
        "/api/custom/pbcio/index-erp-band", params={"symbol": "HSI.HK"},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["available"] is False
    assert payload["series"] == []
    assert payload["z"] is None
    assert "估值数据源" in payload["reason"]
