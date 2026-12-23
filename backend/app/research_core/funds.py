"""公募基金公开数据源适配：规模、份额和 ETF 份额的标准化。

这些适配用于替代本机 fund.db 的 fund_size、etf、etf_snapshot 等快照；
需要可选依赖 akshare。风格暴露和择时指标没有公开等价接口，不在这里伪造。
"""
from __future__ import annotations

from datetime import date, datetime
from typing import Any

from .news import NewsError, clean_text, iso_utc, now_iso


def _date(value: Any) -> str | None:
    if isinstance(value, (date, datetime)):
        return value.date().isoformat() if isinstance(value, datetime) else value.isoformat()
    text = str(value or "").strip()
    if not text or text in {"--", "nan", "None"}:
        return None
    return text[:10]


def _num(value: Any) -> float | None:
    if value in (None, "", "--", "nan"):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if number == number and abs(number) != float("inf") else None


def normalize_sina_fund_scale(records: list[dict[str, Any]], *, fetched_at: str | None = None) -> list[dict[str, Any]]:
    """新浪开放式基金规模：保留原始单位口径，不推算不存在的规模变化。"""
    fetched = fetched_at or now_iso()
    rows: list[dict[str, Any]] = []
    for row in records:
        if not isinstance(row, dict):
            continue
        code = str(row.get("基金代码") or "").strip()
        if not code:
            continue
        asof = _date(row.get("更新日期"))
        rows.append({
            "symbol": f"{code}.OF" if code.isdigit() and len(code) == 6 else code,
            "code": code,
            "name": clean_text(row.get("基金简称")),
            "asof": asof,
            "date": asof,
            "unit_nav": _num(row.get("单位净值")),
            "total_raised": _num(row.get("总募集规模")),
            "shares": _num(row.get("最近总份额")),
            "inception_date": _date(row.get("成立日期")),
            "manager": clean_text(row.get("基金经理")),
            "updated_at": fetched,
            "source": "sina_fund_scale",
            "dataset_note": "新浪开放式基金规模，单位为源返回口径；总募集规模与最近总份额不可互换",
            "record_id": f"fund_size:{code}:{asof or 'undated'}",
        })
    return rows


def normalize_exchange_etf_scale(records: list[dict[str, Any]], *, exchange: str, fetched_at: str | None = None) -> list[dict[str, Any]]:
    """上交所/深交所 ETF 份额：保留交易所原始字段与统计日或快照日。"""
    ex = exchange.upper()
    fetched = fetched_at or now_iso()
    rows: list[dict[str, Any]] = []
    for row in records:
        if not isinstance(row, dict):
            continue
        code = str(row.get("基金代码") or "").strip()
        if not code:
            continue
        snapshot = _date(row.get("统计日期") or row.get("上市日期"))
        shares = _num(row.get("基金份额"))
        rows.append({
            "symbol": f"{code}.SH" if ex == "SSE" else f"{code}.SZ",
            "code": code,
            "name": clean_text(row.get("基金简称")),
            "exchange": ex,
            "snapshot": snapshot or "",
            "date": snapshot,
            "shares": shares,
            "nav": _num(row.get("净值")),
            "etf_type": clean_text(row.get("ETF类型") or row.get("基金类别")),
            "manager": clean_text(row.get("基金管理人")),
            "listed_date": _date(row.get("上市日期")),
            "updated_at": fetched,
            "source": f"{ex.lower()}_etf_scale",
            "dataset_note": "交易所 ETF 份额，统计日或快照日保留源字段；缺日期时不补造",
            "record_id": f"etf:{ex.lower()}:{code}:{snapshot or 'undated'}",
        })
    return rows


class PublicFundScaleProvider:
    """可选依赖 akshare 的公开基金规模/ETF 份额抓取器。"""

    source = "公开基金规模"

    @staticmethod
    def fetch_open_fund_scale(symbol: str = "股票型基金") -> list[dict[str, Any]]:
        try:
            import akshare as ak  # type: ignore[import-not-found]
        except ImportError as exc:
            raise NewsError("未安装 akshare（可选依赖）；安装后再启用公开基金规模适配器") from exc
        try:
            frame = ak.fund_scale_open_sina(symbol=symbol)
            records = frame.to_dict(orient="records")
        except Exception as exc:  # noqa: BLE001
            raise NewsError(f"公开基金规模抓取失败：{exc}") from exc
        return normalize_sina_fund_scale(records)

    @staticmethod
    def fetch_etf_scale(exchange: str = "SSE") -> list[dict[str, Any]]:
        try:
            import akshare as ak  # type: ignore[import-not-found]
        except ImportError as exc:
            raise NewsError("未安装 akshare（可选依赖）；安装后再启用 ETF 份额适配器") from exc
        ex = exchange.upper()
        if ex not in {"SSE", "SZSE"}:
            raise NewsError("exchange 只能是 SSE 或 SZSE")
        try:
            frame = ak.fund_etf_scale_sse() if ex == "SSE" else ak.fund_etf_scale_szse()
            records = frame.to_dict(orient="records")
        except Exception as exc:  # noqa: BLE001
            raise NewsError(f"ETF 份额抓取失败：{exc}") from exc
        return normalize_exchange_etf_scale(records, exchange=ex)
