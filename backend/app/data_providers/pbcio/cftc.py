"""CFTC Commitments of Traders (legacy futures-only, COMEX gold/silver)."""
from __future__ import annotations

import re
from typing import Any

from .base import FetchResult, ResearchProvider, SourceError, numeric

_CFTC_URL = "https://www.cftc.gov/dea/futures/deacmxsf.htm"
_CFTC_SERIES = {
    "CFTC_GOLD": ("GOLD - COMMODITY EXCHANGE INC.", "COMEX 黄金非商业净多头"),
    "CFTC_SILVER": ("SILVER - COMMODITY EXCHANGE INC.", "COMEX 白银非商业净多头"),
}


def parse_cftc_legacy(content: str, contract: str) -> dict[str, Any] | None:
    """从 CFTC 旧版期货持仓页（纯文本表）抽取指定合约的当周非商业净多头。"""
    index = content.find(contract)
    if index < 0:
        return None
    flat = re.sub(r"\s+", " ", content[index:index + 1800])
    date_match = re.search(r"FUTURES ONLY POSITIONS AS OF (\d{2})/(\d{2})/(\d{2})", flat)
    oi_match = re.search(r"OPEN INTEREST:\s*([\d,]+)", flat)
    commit_match = re.search(
        r"COMMITMENTS\s+([\d,]+)\s+([\d,]+)\s+([\d,]+)\s+([\d,]+)\s+([\d,]+)\s+([\d,]+)\s+([\d,]+)\s+([\d,]+)\s+([\d,]+)",
        flat,
    )
    if not (date_match and oi_match and commit_match):
        return None
    month, day, year = date_match.groups()
    open_interest = numeric(oi_match.group(1).replace(",", ""))
    values = [numeric(group.replace(",", "")) for group in commit_match.groups()]
    if open_interest is None or any(value is None for value in values):
        return None
    changes = re.search(
        r"CHANGES FROM [\d/]+ \(CHANGE IN OPEN INTEREST:\s*(-?[\d,]+)\)\s+(-?[\d,]+)\s+(-?[\d,]+)\s+(-?[\d,]+)\s+(-?[\d,]+)\s+(-?[\d,]+)\s+(-?[\d,]+)\s+(-?[\d,]+)\s+(-?[\d,]+)\s+(-?[\d,]+)",
        flat,
    )
    change_values = [numeric(group.replace(",", "")) for group in changes.groups()] if changes else []
    change_ok = len(change_values) == 10 and all(value is not None for value in change_values)
    return {
        "date": f"20{year}-{month}-{day}",
        "open_interest": open_interest,
        "noncomm_long": values[0], "noncomm_short": values[1], "noncomm_spread": values[2],
        "comm_long": values[3], "comm_short": values[4],
        "nonreportable_long": values[7], "nonreportable_short": values[8],
        "value": values[0] - values[1],
        "net_change": (change_values[1] - change_values[2]) if change_ok else None,
        "open_interest_change": change_values[0] if change_ok else None,
    }


class CftcProvider(ResearchProvider):
    name = "cftc"
    datasets = ("series",)
    minimum_interval = 0.5

    def fetch(self, dataset: str, params: dict[str, Any] | None = None) -> FetchResult:
        params = params or {}
        if dataset == "series" and params.get("symbols"):
            symbols = params.pop("symbols")
            if not isinstance(symbols, list) or len(symbols) > 25:
                raise SourceError(self.name, "input", "CFTC 持仓每批最多二十五个代码")
            rows, failures = [], []
            for symbol in dict.fromkeys(str(value) for value in symbols):
                try:
                    rows.extend(self.fetch(dataset, {**params, "symbol": symbol}).rows)
                except SourceError as error:
                    failures.append({"symbol": symbol, "category": error.category})
            return self.result(rows, failed_symbols=failures, partial=bool(failures),
                               batch_mode="bounded_single_security_requests")
        if dataset != "series":
            raise SourceError(self.name, "unsupported", "CFTC 源提供 COMEX 黄金与白银周度持仓序列")
        symbol = str(params.get("symbol") or "")
        if symbol not in _CFTC_SERIES:
            raise SourceError(self.name, "identity", "请选择 CFTC 黄金或白银持仓序列")
        contract, title = _CFTC_SERIES[symbol]
        content = self.request("GET", _CFTC_URL).text
        parsed = parse_cftc_legacy(content, contract)
        if not parsed:
            raise SourceError(self.name, "invalid_data", "CFTC 持仓页面未找到对应品种或表头已变")
        row = {
            "symbol": symbol, "native_symbol": contract, "name": title, "market": "US",
            "asset_type": "series", "currency": None, "unit": "张", "frequency": "weekly",
            "publication_source": "U.S. CFTC", "source_url": _CFTC_URL, **parsed,
        }
        return self.result([row], source_url=_CFTC_URL, publisher="U.S. CFTC", series_name=title)
