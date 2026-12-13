from datetime import date

import pytest

from app.data_providers.pbcio.base import SourceError
from app.data_providers.pbcio.eastmoney import (
    eastmoney_index_secid,
    normalize_eastmoney_index_kline,
)


def test_maps_cn_hk_and_us_index_symbols():
    assert eastmoney_index_secid("000300.SH") == ("1.000300", "CN", "000300")
    assert eastmoney_index_secid("399006.SZ") == ("0.399006", "CN", "399006")
    assert eastmoney_index_secid("HSI.HK") == ("100.HSI", "HK", "HSI")
    assert eastmoney_index_secid("SPX.US") == ("100.SPX", "US", "SPX")


def test_normalizes_eastmoney_index_kline_rows():
    payload = {"rc": 0, "data": {"name": "沪深300", "klines": [
        "2026-12-04,3990.00,4000.00,4010.00,3980.00,100,200.5,1.2",
        "2026-12-07,4000.00,4010.00,4020.00,3990.00,110,220.5,1.1",
    ]}}
    rows = normalize_eastmoney_index_kline("000300.SH", payload, date(2026, 12, 1), date(2026, 12, 7))
    assert [row["date"] for row in rows] == ["2026-12-04", "2026-12-07"]
    assert rows[-1]["close"] == 4010.0 and rows[-1]["currency"] == "CNY"
    assert rows[-1]["price_basis"] == "price_index"


def test_rejects_out_of_range_or_invalid_rows():
    payload = {"rc": 0, "data": {"klines": ["2026-01-01,1,1,1,1,1,1,0"]}}
    with pytest.raises(SourceError):
        normalize_eastmoney_index_kline("SPX.US", payload, date(2026, 12, 1), date(2026, 12, 7))


def test_maps_dxy_series_to_udi_secid():
    # task-72：美元指数走东财 UDI，GLOBAL 市场（无后缀指数代码）
    assert eastmoney_index_secid("DXY") == ("100.UDI", "GLOBAL", "UDI")
    assert eastmoney_index_secid("dxy") == ("100.UDI", "GLOBAL", "UDI")


def test_normalizes_dxy_series_rows_with_usd_currency():
    payload = {"rc": 0, "data": {"name": "美元指数", "klines": [
        "2026-12-10,105.10,105.30,105.50,105.00,100,200.5,0.2",
        "2026-12-11,105.30,105.49,105.60,105.20,110,220.5,0.1",
    ]}}
    rows = normalize_eastmoney_index_kline("DXY", payload, date(2026, 12, 1), date(2026, 12, 11))
    assert [row["date"] for row in rows] == ["2026-12-10", "2026-12-11"]
    assert rows[-1]["close"] == 105.49 and rows[-1]["currency"] == "USD"
    assert rows[-1]["market"] == "GLOBAL"
    assert rows[-1]["record_id"] == "DXY|2026-12-11"


def test_series_fetch_publishes_value_unit_frequency():
    from app.data_providers.pbcio import create_provider

    provider = create_provider("eastmoney", {"min_interval": 0})
    payload = {"rc": 0, "data": {"name": "美元指数", "klines": [
        "2026-12-11,105.30,105.49,105.60,105.20,110,220.5,0.1",
    ]}}
    calls = []

    def fake_get_json(url, **kwargs):
        calls.append((url, kwargs))
        return payload

    provider.get_json = fake_get_json
    result = provider.fetch("series", {"symbol": "DXY", "start_date": "2026-12-01", "end_date": "2026-12-11"})
    url, kwargs = calls[0]
    assert "push2his.eastmoney.com" in url
    assert kwargs["params"]["secid"] == "100.UDI"
    assert kwargs["params"]["klt"] == 101
    assert kwargs["headers"]["Referer"] == "https://quote.eastmoney.com/"
    row = result.rows[-1]
    assert row["value"] == row["close"] == 105.49
    assert row["unit"] == "index_points"
    assert row["frequency"] == "daily"
    assert row["series_definition"] == "UDI"
    assert result.metadata["secid"] == "100.UDI"
    assert result.metadata["frequency"] == "daily"


def test_series_rejects_symbols_outside_catalog():
    from app.data_providers.pbcio import create_provider

    provider = create_provider("eastmoney", {"min_interval": 0})
    with pytest.raises(SourceError) as excinfo:
        provider.fetch("series", {"symbol": "HSI.HK"})
    assert excinfo.value.category == "unsupported"
    with pytest.raises(SourceError):
        provider.fetch("series", {"symbol": "DXY", "start_date": "2026-12-11", "end_date": "2026-12-01"})
