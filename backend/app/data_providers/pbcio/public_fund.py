"""公开基金规模与 ETF 份额数据源（可选依赖 akshare）。

用于替代本机 fund.db 快照中的基金规模、ETF 档案和 ETF 份额口径；
风格暴露与择时指标没有公开等价字段，不在此伪造。
"""
from __future__ import annotations

from typing import Any

from app.research_core.funds import normalize_exchange_etf_scale, normalize_sina_fund_scale

from .base import FetchResult, ResearchProvider, SourceError


class PublicFundProvider(ResearchProvider):
    name = "public-fund"
    datasets = ("fund_size", "etf", "etf_snapshot")
    minimum_interval = 1.0

    def _akshare(self):
        try:
            import akshare as ak  # type: ignore[import-not-found]
        except ImportError as exc:
            raise SourceError(self.name, "dependency", "未安装 akshare；请先安装或在其他来源中配置公开基金规模") from exc
        return ak

    def fetch(self, dataset: str, params: dict[str, Any] | None = None) -> FetchResult:
        if dataset not in self.datasets:
            raise SourceError(self.name, "unsupported", "public-fund 仅提供 fund_size、etf、etf_snapshot")
        params = dict(params or {})
        ak = self._akshare()
        if dataset == "fund_size":
            symbol = str(params.get("category") or params.get("symbol") or "股票型基金")
            try:
                frame = ak.fund_scale_open_sina(symbol=symbol)
                rows = normalize_sina_fund_scale(frame.to_dict(orient="records"))
            except Exception as exc:  # noqa: BLE001
                raise SourceError(self.name, "upstream", f"公开基金规模抓取失败：{exc}") from exc
            rows = rows[: int(params.get("limit") or len(rows))]
            return self.result(
                rows,
                category=symbol,
                dataset_note="新浪开放式基金规模；总募集规模与最近总份额分开保存，单位按来源口径",
                source_url="https://fund.eastmoney.com/",
                single_partition=True,
            )
        rows: list[dict[str, Any]] = []
        failures: list[str] = []
        wanted = str(params.get("exchange") or "ALL").upper()
        exchanges = [wanted] if wanted in {"SSE", "SZSE"} else ["SSE", "SZSE"]
        for exchange in exchanges:
            try:
                frame = ak.fund_etf_scale_sse() if exchange == "SSE" else ak.fund_etf_scale_szse()
                rows.extend(normalize_exchange_etf_scale(frame.to_dict(orient="records"), exchange=exchange))
            except Exception as exc:  # noqa: BLE001
                failures.append(exchange)
        if not rows:
            raise SourceError(self.name, "upstream", f"交易所 ETF 份额均未抓取成功：{'、'.join(failures) or '空结果'}")
        if dataset == "etf":
            dedup: dict[str, dict[str, Any]] = {}
            for row in rows:
                dedup[str(row.get("symbol") or row.get("code"))] = row
            rows = list(dedup.values())
        limit = params.get("limit")
        if limit is not None:
            rows = rows[: int(limit)]
        return self.result(
            rows,
            dataset_note="交易所 ETF 份额；统计日或快照日按源字段保留，缺失日期不补造",
            failed_exchanges=failures,
            partial=bool(failures),
            single_partition=True,
        )
