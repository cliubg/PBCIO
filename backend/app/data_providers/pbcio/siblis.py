"""Siblis Research free global index valuation snapshots.

Keyless free tier of the Siblis Global Equity Valuations Database: month-end
valuation snapshots for the most followed global indices. The free tier holds
selected month-ends only (see /v1/dates); daily history needs a commercial
key, so this provider records `monthly` frequency and the publisher's own
observation dates instead of pretending to be a daily feed.
"""
from __future__ import annotations

import csv
import io
from datetime import date, timedelta
from typing import Any

from .base import FetchResult, ResearchProvider, SourceError, numeric

BASE_URL = "https://siblisresearch.com/api/v1"

# Panel symbol -> Siblis ticker, currency of the index.
TICKERS: dict[str, tuple[str, str]] = {
    "HSI.HK": ("HSI", "HKD"),
    "NDX.US": ("NDX", "USD"),
    "N225.JP": ("N225", "JPY"),
}

# Panel row field -> Siblis ratio slug.
RATIOS: dict[str, str] = {
    "pe": "pe-trailing",
    "pe_forward": "pe-forward",
    "cape": "cape",
}


def _parse_ratio_csv(content: str, ratio: str) -> dict[str, float]:
    """Parse one `?format=csv` response into {iso_date: value}."""
    text = content.lstrip()
    if text.startswith("{"):
        # Free-tier `{"error": "no_data"}` answer: treat as an empty column.
        return {}
    reader = csv.reader(io.StringIO(text))
    rows = list(reader)
    if not rows or len(rows[0]) < 3:
        raise SourceError("siblis", "invalid_data", "Siblis 返回的 CSV 缺少列")
    values: dict[str, float] = {}
    for row in rows[1:]:
        if len(row) < 3:
            continue
        stamp = str(row[1]).strip()[:10]
        value = numeric(row[2])
        if value is None:
            continue
        try:
            date.fromisoformat(stamp)
        except ValueError:
            raise SourceError("siblis", "invalid_data", "Siblis 数据日期无效") from None
        values[stamp] = value
    return values


def parse_siblis_valuation(
    columns: dict[str, dict[str, float]], symbol: str, start: date, end: date,
    currency: str,
) -> list[dict[str, Any]]:
    """Merge ratio columns into index_valuation rows inside [start, end]."""
    stamps = sorted(
        {stamp for column in columns.values() for stamp in column}
        & {stamp for stamp in columns.get("pe", {})}
    )
    rows: list[dict[str, Any]] = []
    seen: set[str] = set()
    for stamp in stamps:
        observed = date.fromisoformat(stamp)
        if observed < start or observed > end:
            continue
        if stamp in seen:
            raise SourceError("siblis", "invalid_data", "Siblis 数据包含重复日期")
        seen.add(stamp)
        row: dict[str, Any] = {
            "symbol": symbol, "date": stamp,
            "pe": columns["pe"][stamp],
            "date_role": "index_valuation_date", "frequency": "monthly",
            "asset_type": "index", "currency": currency, "source": "siblis",
            "valuation_field": "siblis.pe_trailing",
            "record_id": f"{symbol}|{stamp}",
        }
        for field in ("pe_forward", "cape"):
            value = columns.get(field, {}).get(stamp)
            if value is not None:
                row[field] = value
        rows.append(row)
    if not rows:
        raise SourceError("siblis", "empty", "所选区间没有 Siblis 估值数据")
    rows.sort(key=lambda row: row["date"])
    return rows


class SiblisProvider(ResearchProvider):
    name = "siblis"
    minimum_interval = 6.0
    datasets = ("index_valuation",)
    valuation_markets = ("HK", "US", "JP")
    valuation_categories = ("宽基",)

    def fetch(self, dataset: str, params: dict[str, Any] | None = None) -> FetchResult:
        if dataset != "index_valuation":
            raise SourceError(self.name, "unsupported", "该来源只提供指数月度估值")
        params = dict(params or {})
        symbol = str(params.get("symbol") or "HSI.HK").strip().upper()
        if symbol not in TICKERS:
            supported = "、".join(sorted(TICKERS))
            raise SourceError(self.name, "input", f"Siblis 估值当前只覆盖：{supported}")
        ticker, currency = TICKERS[symbol]
        end = date.fromisoformat(str(params.get("end_date") or params.get("date") or date.today()))
        start_text = params.get("start_date")
        start = date.fromisoformat(str(start_text)) if start_text else end - timedelta(days=365 * 3)
        if start > end:
            raise SourceError(self.name, "input", "Siblis 估值起止日期无效")

        columns: dict[str, dict[str, float]] = {}
        urls: dict[str, str] = {}
        for field, slug in RATIOS.items():
            url = f"{BASE_URL}/{ticker}/{slug}?format=csv"
            response = self.request("GET", url, headers={"Accept": "text/csv"})
            values = _parse_ratio_csv(response.text, slug)
            if values:
                columns[field] = values
                urls[field] = url
        if "pe" not in columns:
            raise SourceError(self.name, "empty", "Siblis 免费层没有该指数的估值快照")
        rows = parse_siblis_valuation(columns, symbol, start, end, currency)
        return self.result(
            rows,
            source_url=urls.get("pe", f"{BASE_URL}/{ticker}/pe-trailing?format=csv"),
            frequency="monthly",
            historical_scope="publisher_free_month_ends",
        )
