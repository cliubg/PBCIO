"""Daily spot crude prices from the U.S. Energy Information Administration."""
from __future__ import annotations

import math
import re
from datetime import date, datetime, timedelta
from typing import Any

from .base import FetchResult, ResearchProvider, SourceError, numeric, resolve_secret
from .macro import TableParser

_EIA_SERIES = {
    "DCOILWTICO": ("RWTCD", "Cushing, OK WTI Spot Price FOB", "WTI 库欣现货"),
    "DCOILBRENTEU": ("RBRTED", "Europe Brent Spot Price FOB", "Brent 欧洲现货"),
}
# 商品框架用到的 EIA API v2 周度序列（不在现货目录里展示）：库存、产量、炼厂开工。
_EIA_API_SERIES = {
    "WCESTUS1": {"endpoint": "petroleum/stoc/wstk/data/", "name": "美国商业原油库存（不含战略储备）", "unit": "千桶"},
    "WCSSTUS1": {"endpoint": "petroleum/stoc/wstk/data/", "name": "美国战略石油储备原油库存", "unit": "千桶"},
    "WCRFPUS2": {"endpoint": "petroleum/sum/sndw/data/", "name": "美国原油产量", "unit": "千桶/日"},
    "WCRRIUS2": {"endpoint": "petroleum/pnp/wiup/data/", "name": "美国炼厂原油净投入", "unit": "千桶/日"},
    "WPULEUS3": {"endpoint": "petroleum/pnp/wiup/data/", "name": "美国炼厂产能利用率", "unit": "%"},
    "WGFUPUS2": {"endpoint": "petroleum/sum/sndw/data/", "name": "美国汽油产品供应", "unit": "千桶/日"},
    "WKJUPUS2": {"endpoint": "petroleum/sum/sndw/data/", "name": "美国航煤产品供应", "unit": "千桶/日"},
    "WDIUPUS2": {"endpoint": "petroleum/sum/sndw/data/", "name": "美国馏分油产品供应", "unit": "千桶/日"},
    "STEO_COPS_OPEC": {"endpoint": "steo/data/", "name": "OPEC 剩余产能（EIA STEO）", "unit": "百万桶/日",
                       "frequency": "monthly", "facet": "seriesId"},
}
_OPEC_MEMBERS = ("DZA", "COG", "GNQ", "GAB", "IRN", "IRQ", "KWT", "LBY", "NGA", "SAU", "ARE", "VEN")
_OPEC_URL = "https://api.eia.gov/v2/international/data/"
_EIA_API_ROOT = "https://api.eia.gov/v2/"
_WEEK = re.compile(r"(\d{4}) ([A-Za-z]{3})-\s*(\d{1,2}) to ([A-Za-z]{3})-\s*(\d{1,2})")


def parse_eia_daily_spot(content: str, title: str) -> dict[str, float]:
    if title not in content or "Dollars per Barrel" not in content:
        raise SourceError("eia", "identity", "未识别美国能源信息署的原油现货序列或每桶美元单位")
    parser = TableParser()
    parser.feed(content)
    if ["Week Of", "Mon", "Tue", "Wed", "Thu", "Fri"] not in parser.rows:
        raise SourceError("eia", "invalid_data", "美国能源信息署的日度表头发生变化")
    observations = {}
    for row in parser.rows:
        week = _WEEK.fullmatch(row[0]) if len(row) == 6 else None
        if not week:
            continue
        year, month, day, last_month, last_day = week.groups()
        monday = datetime.strptime(f"{year} {month} {day}", "%Y %b %d").date()
        friday = monday + timedelta(days=4)
        if monday.weekday() != 0 or friday.strftime("%b") != last_month or friday.day != int(last_day):
            raise SourceError("eia", "invalid_data", "原油数据的日期与周表列不一致")
        for offset, raw in enumerate(row[1:]):
            if raw.strip().upper() in {"", "NA", "ND", "--"}:
                continue
            value = numeric(raw)
            if value is None or not math.isfinite(value):
                raise SourceError("eia", "invalid_data", "原油现货数据含无效报价")
            stamp = (monday + timedelta(days=offset)).isoformat()
            if stamp in observations and observations[stamp] != value:
                raise SourceError("eia", "invalid_data", "原油现货同日出现不同报价")
            observations[stamp] = value
    if not observations:
        raise SourceError("eia", "invalid_data", "原油现货表没有可用日线数据")
    return observations


class EiaSpotProvider(ResearchProvider):
    name = "eia"
    datasets = ("catalog", "series")
    minimum_interval = 1.0

    @staticmethod
    def _definition(symbol: str) -> dict[str, Any]:
        code, _, name = _EIA_SERIES[symbol]
        return {"symbol": symbol, "native_symbol": code, "name": name, "market": "GLOBAL",
                "asset_type": "series", "currency": "USD", "unit": "USD/barrel",
                "frequency": "daily", "price_basis": "spot", "publication_source": "U.S. EIA",
                "source_url": f"https://www.eia.gov/dnav/pet/hist/{code}.htm"}

    @staticmethod
    def _api_definition(symbol: str) -> dict[str, Any]:
        spec = _EIA_API_SERIES[symbol]
        steo = spec["endpoint"].startswith("steo")
        return {"symbol": symbol, "native_symbol": symbol, "name": spec["name"], "market": "US",
                "asset_type": "series", "currency": None, "unit": spec["unit"],
                "frequency": spec.get("frequency", "weekly"), "publication_source": "U.S. EIA",
                "source_url": "https://www.eia.gov/outlooks/steo/" if steo
                else "https://www.eia.gov/dnav/pet/hist/LeafHandler.ashx?n=PET&s=" + symbol + "&f=W"}

    def _fetch_api_series(self, symbol: str, params: dict[str, Any]) -> FetchResult:
        """EIA API v2 周度/月度序列（库存/产量/炼厂/成品油/STEO）；与日度现货同属 series 数据集，按 symbol 分派。"""
        key = resolve_secret(self.config, "api_key")
        if not key:
            raise SourceError(self.name, "credential", "请配置已有 EIA API Key")
        spec = _EIA_API_SERIES[symbol]
        payload = self.get_json(_EIA_API_ROOT + spec["endpoint"], params=[
            ("api_key", key), ("frequency", spec.get("frequency", "weekly")), ("data[0]", "value"),
            ("sort[0][column]", "period"), ("sort[0][direction]", "desc"),
            ("length", "5000"), (f"facets[{spec.get('facet', 'series')}][]", symbol),
        ])
        records = (payload.get("response") or {}).get("data") if isinstance(payload, dict) else None
        if not isinstance(records, list):
            raise SourceError(self.name, "invalid_data", "EIA 序列返回格式无效")
        definition = self._api_definition(symbol)
        end = date.fromisoformat(str(params.get("end_date") or params.get("date") or date.today()))
        start = date.fromisoformat(str(params.get("start_date") or params.get("date") or "1900-01-01"))
        if end < start:
            raise SourceError(self.name, "input", "EIA 序列历史的起止日期无效")
        first, last = start.isoformat(), end.isoformat()
        rows = []
        for item in records:
            period = str(item.get("period") or "")
            value = numeric(item.get("value"))
            stamp = f"{period}-01" if re.fullmatch(r"\d{4}-\d{2}", period) else period
            if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", stamp) or value is None or not math.isfinite(value):
                continue
            if first <= stamp <= last:
                rows.append({**definition, "date": stamp, "value": value})
        if not rows:
            raise SourceError(self.name, "invalid_data", "EIA 序列没有可用数据")
        rows.sort(key=lambda row: row["date"])
        return self.result(rows, source_url=definition["source_url"], publisher="U.S. EIA", series_name=definition["name"])

    def _fetch_opec_crude(self, params: dict[str, Any]) -> FetchResult:
        """OPEC 12 个成员国原油产量合计（EIA 国际能源月度实际值，千桶/日）。"""
        key = resolve_secret(self.config, "api_key")
        if not key:
            raise SourceError(self.name, "credential", "请配置已有 EIA API Key")
        query = [("api_key", key), ("frequency", "monthly"), ("data[0]", "value"),
                 ("sort[0][column]", "period"), ("sort[0][direction]", "desc"), ("length", "5000"),
                 ("facets[productId][]", "57"), ("facets[activityId][]", "1")]
        query += [("facets[countryRegionId][]", code) for code in _OPEC_MEMBERS]
        payload = self.get_json(_OPEC_URL, params=query)
        records = (payload.get("response") or {}).get("data") if isinstance(payload, dict) else None
        if not isinstance(records, list):
            raise SourceError(self.name, "invalid_data", "EIA OPEC 产量返回格式无效")
        totals: dict[str, float] = {}
        counts: dict[str, int] = {}
        for item in records:
            period = str(item.get("period") or "")
            value = numeric(item.get("value"))
            if not re.fullmatch(r"\d{4}-\d{2}", period) or value is None or not math.isfinite(value):
                continue
            totals[period] = totals.get(period, 0.0) + value
            counts[period] = counts.get(period, 0) + 1
        end = date.fromisoformat(str(params.get("end_date") or params.get("date") or date.today()))
        start = date.fromisoformat(str(params.get("start_date") or params.get("date") or "1900-01-01"))
        if end < start:
            raise SourceError(self.name, "input", "EIA OPEC 产量历史的起止日期无效")
        first, last = start.isoformat(), end.isoformat()
        rows = []
        for period in sorted(totals):
            stamp = f"{period}-01"
            if counts[period] != len(_OPEC_MEMBERS) or not (first <= stamp <= last):
                continue
            rows.append({
                "symbol": "EIA_OPEC_CRUDE", "native_symbol": "OPEC_12_CRUDE", "name": "OPEC 12 国原油产量合计",
                "market": "GLOBAL", "asset_type": "series", "currency": None, "unit": "千桶/日",
                "frequency": "monthly", "publication_source": "U.S. EIA",
                "source_url": "https://www.eia.gov/international/data/world", "date": stamp, "value": totals[period],
            })
        if not rows:
            raise SourceError(self.name, "invalid_data", "EIA OPEC 产量没有可用数据")
        return self.result(rows, source_url="https://www.eia.gov/international/data/world", publisher="U.S. EIA",
                           series_name="OPEC 12 国原油产量合计")

    def fetch(self, dataset: str, params: dict[str, Any] | None = None) -> FetchResult:
        params = params or {}
        if dataset == "series" and params.get("symbols"):
            symbols = params.pop("symbols")
            if not isinstance(symbols, list) or len(symbols) > 25:
                raise SourceError(self.name, "input", "EIA 周度序列每批最多二十五个代码")
            rows, failures = [], []
            for symbol in dict.fromkeys(str(value) for value in symbols):
                try:
                    rows.extend(self.fetch(dataset, {**params, "symbol": symbol}).rows)
                except SourceError as error:
                    failures.append({"symbol": symbol, "category": error.category})
            return self.result(rows, failed_symbols=failures, partial=bool(failures),
                               batch_mode="bounded_single_security_requests")
        if dataset == "catalog":
            return self.result([self._definition(symbol) for symbol in _EIA_SERIES])
        if dataset != "series":
            raise SourceError(self.name, "unsupported", "美国能源信息署源提供 WTI 和 Brent 日度现货及周度库存、产量与炼厂开工")
        symbol = str(params.get("symbol") or "")
        if symbol == "EIA_OPEC_CRUDE":
            return self._fetch_opec_crude(params)
        if symbol in _EIA_API_SERIES:
            return self._fetch_api_series(symbol, params)
        if symbol not in _EIA_SERIES:
            raise SourceError(self.name, "identity", "请选择 WTI 库欣现货、Brent 欧洲现货或 EIA 周度序列")
        definition = self._definition(symbol)
        if params.get("series_id") not in (None, "", symbol, definition["native_symbol"]):
            raise SourceError(self.name, "identity", "EIA 原始序列代码与所选标的不一致")
        end = date.fromisoformat(str(params.get("end_date") or params.get("date") or date.today()))
        default_start = end - timedelta(days=min(366, end.toordinal() - 1))
        start = date.fromisoformat(str(params.get("start_date") or params.get("date") or default_start))
        if end < start:
            raise SourceError(self.name, "input", "原油现货历史的起止日期无效")
        _, title, _ = _EIA_SERIES[symbol]
        history = parse_eia_daily_spot(self.request("GET", definition["source_url"]).text, title)
        first, last = start.isoformat(), end.isoformat()
        rows = [{**definition, "date": stamp, "value": value} for stamp, value in sorted(history.items()) if first <= stamp <= last]
        return self.result(rows, source_url=definition["source_url"], publisher="U.S. EIA", series_name=title)


def spot_definitions() -> list[dict[str, Any]]:
    """CMD-DATA-01: WTI/Brent 目录身份（每桶美元现货，非定盘价、非期货结算价）。"""
    return [
        {
            "source": EiaSpotProvider.name,
            "quote_identity": "现货",
            **EiaSpotProvider._definition(symbol),
        }
        for symbol in _EIA_SERIES
    ]
