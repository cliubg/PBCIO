"""恒生官方月末 P/E 工作簿解析与 index_valuation 取数。"""

from __future__ import annotations

import io
import zipfile
from datetime import date
from types import SimpleNamespace

import pytest

from app.data_providers.pbcio.base import SourceError
from app.data_providers.pbcio.hsi import HsiProvider, normalize_hsi_valuation


def make_workbook(header: str, data: list[tuple[date, float]]) -> bytes:
    """最小 xlsx：标题行 + 表头行 + (日期序列号, PE) 数据行。"""
    shared = ["MONTH-END WEIGHTED AVERAGE P/E RATIO (times)", header]

    def s_cell(ref: str, text: str) -> str:
        return f'<c r="{ref}" t="s"><v>{shared.index(text)}</v></c>'

    def n_cell(ref: str, value: float) -> str:
        return f'<c r="{ref}"><v>{value}</v></c>'

    rows = [
        f'<row r="1">{s_cell("A1", shared[0])}</row>',
        f'<row r="3">{s_cell("B3", header)}</row>',
    ]
    for offset, (stamp, pe) in enumerate(data, start=4):
        serial = (stamp - date(1899, 12, 30)).days
        rows.append(f'<row r="{offset}">{n_cell(f"A{offset}", serial)}{n_cell(f"B{offset}", pe)}</row>')
    sst = "".join(f"<si><t>{text}</t></si>" for text in shared)
    shared_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
        f'count="{len(shared)}" uniqueCount="{len(shared)}">{sst}</sst>'
    )
    sheet_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        f'<sheetData>{"".join(rows)}</sheetData></worksheet>'
    )
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as book:
        book.writestr("xl/sharedStrings.xml", shared_xml)
        book.writestr("xl/worksheets/sheet1.xml", sheet_xml)
    return buffer.getvalue()


def test_hsi_valuation_parses_month_end_rows():
    content = make_workbook("Hang Seng Index", [
        (date(2026, 9, 30), 13.79),
        (date(2026, 10, 30), 13.04),
        (date(2026, 11, 30), 12.82),
    ])
    rows = normalize_hsi_valuation(content, "HSI.HK")
    assert [row["date"] for row in rows] == ["2026-09-30", "2026-10-30", "2026-11-30"]
    assert rows[-1]["pe"] == 12.82
    assert rows[-1]["index_name"] == "Hang Seng Index"
    assert rows[-1]["symbol"] == "HSI.HK"
    assert rows[-1]["date_role"] == "index_valuation_date"
    assert rows[-1]["frequency"] == "monthly"
    assert rows[-1]["valuation_field"] == "hsi.historical_pe"
    # 带源前缀的 record_id，避免与 siblis 同 symbol+date 互覆。
    assert rows[-1]["record_id"] == "hsi|HSI.HK|2026-11-30"
    assert rows[-1]["currency"] == "HKD"


def test_hsi_valuation_filters_window_and_rejects_empty():
    content = make_workbook("Hang Seng Index", [
        (date(2026, 9, 30), 13.79),
        (date(2026, 11, 30), 12.82),
    ])
    rows = normalize_hsi_valuation(content, "HSCEI.HK", start_date="2026-10-01")
    assert [row["date"] for row in rows] == ["2026-11-30"]
    assert rows[0]["symbol"] == "HSCEI.HK"
    with pytest.raises(SourceError) as empty:
        normalize_hsi_valuation(content, "HSI.HK", end_date="2026-01-01")
    assert empty.value.category == "invalid_data"


def test_hsi_valuation_rejects_unparsable_workbook():
    with pytest.raises(SourceError) as broken:
        normalize_hsi_valuation(b"not a zip file", "HSI.HK")
    assert broken.value.category == "invalid_data"


class StubHsi(HsiProvider):
    """按 slug 返回字节或抛 SourceError 的桩。"""

    def __init__(self, files: dict[str, object]) -> None:
        super().__init__({})
        self.files = files

    def request(self, method: str, url: str, **kwargs: object):
        slug = url.rsplit("/", 1)[-1].removesuffix(".xlsx")
        value = self.files.get(slug)
        if isinstance(value, SourceError):
            raise value
        if value is None:
            raise SourceError("hsi", "http", "hsi 返回 HTTP 404")
        return SimpleNamespace(content=value, status_code=200)


def test_hsi_valuation_fetch_reports_partial_failures():
    content = make_workbook("Hang Seng Index", [(date(2026, 11, 30), 12.82)])
    provider = StubHsi({"hsi": content})  # hscei 缺失 -> 404
    result = provider.fetch("index_valuation", {"symbols": ["HSI.HK", "HSCEI.HK"]})
    assert [row["symbol"] for row in result.rows] == ["HSI.HK"]
    assert result.metadata["failed_symbols"] == [{"symbol": "HSCEI.HK", "category": "http"}]
    assert result.metadata["partial"] is True
    assert result.rows[0]["source"] == "hsi"


def test_hsi_valuation_fetch_rejects_unknown_and_empty():
    provider = StubHsi({})
    with pytest.raises(SourceError) as unknown:
        provider.fetch("index_valuation", {"symbol": "HSTECH.HK"})
    assert unknown.value.category == "unknown_symbol"
    with pytest.raises(SourceError) as window:
        provider.fetch("index_valuation", {"symbol": "HSI.HK", "start_date": "2026-12-01", "end_date": "2026-11-01"})
    assert window.value.category == "input"


def test_hsi_valuation_fetch_defaults_to_both_indexes():
    content = make_workbook("Hang Seng Index", [(date(2026, 11, 30), 12.82)])
    provider = StubHsi({"hsi": content, "hscei": content})
    result = provider.fetch("index_valuation", {})
    assert sorted(row["symbol"] for row in result.rows) == ["HSCEI.HK", "HSI.HK"]
    assert result.metadata["partial"] is False
    assert "index_valuation" in HsiProvider.datasets
