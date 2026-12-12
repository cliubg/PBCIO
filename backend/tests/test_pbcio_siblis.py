from datetime import date

import httpx
import pytest

from app.data_providers.pbcio import (
    create_provider,
    probe_request,
    provider_specs,
)
from app.data_providers.pbcio.base import SourceError
from app.data_providers.pbcio.siblis import (
    SiblisProvider,
    _parse_ratio_csv,
    parse_siblis_valuation,
)

PE_CSV = (
    "ticker,trading_day (EOD),pe_trailing\n"
    "HSI,2023-12-29,9.76\n"
    "HSI,2025-12-31,12.89\n"
    "HSI,2026-09-30,12.17\n"
)
FORWARD_CSV = (
    "ticker,trading_day (EOD),pe_forward\n"
    "HSI,2023-12-29,10.1\n"
    "HSI,2026-09-30,10.48\n"
)
NO_DATA = '{"error": "no_data", "ticker": "HSI", "ratio": "cape"}'


def test_parse_ratio_csv_reads_values_and_tolerates_no_data():
    assert _parse_ratio_csv(PE_CSV, "pe-trailing") == {
        "2023-12-29": 9.76, "2025-12-31": 12.89, "2026-09-30": 12.17,
    }
    assert _parse_ratio_csv(NO_DATA, "cape") == {}
    with pytest.raises(SourceError) as error:
        _parse_ratio_csv("not,a.csv", "pe-trailing")
    assert error.value.category == "invalid_data"


def test_parse_siblis_valuation_merges_columns_and_filters_window():
    columns = {
        "pe": _parse_ratio_csv(PE_CSV, "pe-trailing"),
        "pe_forward": _parse_ratio_csv(FORWARD_CSV, "pe-forward"),
    }
    rows = parse_siblis_valuation(
        columns, "HSI.HK", date(2024, 1, 1), date(2026, 12, 11), "HKD",
    )
    assert [row["date"] for row in rows] == ["2025-12-31", "2026-09-30"]
    first = rows[0]
    assert first["symbol"] == "HSI.HK"
    assert first["pe"] == 12.89
    assert first["record_id"] == "HSI.HK|2025-12-31"
    assert first["date_role"] == "index_valuation_date"
    assert first["frequency"] == "monthly"
    assert first["currency"] == "HKD"
    assert first["valuation_field"] == "siblis.pe_trailing"
    # 2023-12-29 has no forward value: column stays absent, not fabricated.
    assert "pe_forward" not in rows[0]
    assert rows[1]["pe_forward"] == 10.48


def test_parse_siblis_valuation_rejects_empty_window():
    columns = {"pe": _parse_ratio_csv(PE_CSV, "pe-trailing")}
    with pytest.raises(SourceError) as error:
        parse_siblis_valuation(columns, "HSI.HK", date(2027, 1, 1), date(2027, 2, 1), "HKD")
    assert error.value.category == "empty"


def test_fetch_reads_three_ratio_columns_through_http():
    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if "pe-trailing" in url:
            return httpx.Response(200, text=PE_CSV)
        if "pe-forward" in url:
            return httpx.Response(200, text=FORWARD_CSV)
        return httpx.Response(200, text=NO_DATA)

    provider = create_provider(
        "siblis", {"min_interval": 0, "retries": 0},
        client=httpx.Client(transport=httpx.MockTransport(handler)),
    )
    result = provider.fetch("index_valuation", {
        "symbol": "HSI.HK", "start_date": "2023-01-01", "end_date": "2026-12-11",
    })
    assert [row["date"] for row in result.rows] == [
        "2023-12-29", "2025-12-31", "2026-09-30",
    ]
    assert result.rows[0]["pe"] == 9.76
    assert "cape" not in result.rows[0]
    assert result.source == "siblis"
    assert all(row["source"] == "siblis" for row in result.rows)
    assert result.metadata["frequency"] == "monthly"
    assert result.metadata["historical_scope"] == "publisher_free_month_ends"


def test_fetch_rejects_unknown_symbol_and_dataset():
    provider = create_provider("siblis", {"min_interval": 0, "retries": 0})
    with pytest.raises(SourceError) as symbol_error:
        provider.fetch("index_valuation", {"symbol": "000300.SH"})
    assert symbol_error.value.category == "input"
    with pytest.raises(SourceError) as dataset_error:
        provider.fetch("daily", {})
    assert dataset_error.value.category == "unsupported"


def test_siblis_is_registered_in_the_host_catalog():
    probe = probe_request("siblis")
    assert probe["source"] == "siblis"
    assert probe["dataset"] == "index_valuation"
    assert probe["params"]["symbol"] == "HSI.HK"
    specs = {row["name"]: row for row in provider_specs()}
    assert specs["siblis"]["datasets"] == ["index_valuation"]
    assert specs["siblis"]["valuation_markets"] == ["HK", "US", "JP"]
    provider = create_provider("siblis")
    assert isinstance(provider, SiblisProvider)
    assert provider.datasets == ("index_valuation",)
