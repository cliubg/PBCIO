"""资产覆盖检查：把数据管理的实际水位映射到资产类别，并显式列出缺口和不可移植来源。"""
from __future__ import annotations

from typing import Any, Iterable

# 资产类别 -> 必需数据源与数据集；用于检查覆盖，而不是假装覆盖全部标的。
ASSET_CLASS_REQUIREMENTS: dict[str, list[tuple[str, str]]] = {
    "A股": [("daily", "tushare"), ("daily", "shenwan"), ("index_valuation", "csi")],
    "港股": [("daily", "hsi")],
    "美股": [("daily", "yahoo"), ("catalog", "nasdaq")],
    "指数": [("index_valuation", "csi"), ("index_constituents", "csi")],
    "债券": [("yield_curve", "chinabond"), ("yield_curve", "treasury")],
    "外汇": [("series", "fed_h10"), ("series", "chinamoney")],
    "商品": [("series", "eia"), ("series", "tushare"), ("futures_daily", "tushare")],
    "公募基金": [("fund_nav", "tushare"), ("fund_profiles", "tushare")],
    "宏观": [("series", "fred"), ("series", "eia"), ("series", "fed_h10")],
}
NON_PORTABLE_SOURCES = {"local-funddb"}
LOCAL_SNAPSHOT_DATASETS = {"fund_perf", "fund_size", "etf", "etf_snapshot", "fund_style", "fund_timing"}


def evaluate_asset_coverage(rows: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    """输入数据覆盖行（dataset/source/last_date/rows），返回每个资产类别的就绪状态。"""
    index: dict[tuple[str, str], dict[str, Any]] = {}
    for row in rows:
        dataset = str(row.get("dataset") or "")
        source = str(row.get("source") or "")
        if dataset and source:
            index[(dataset, source)] = row
    out: list[dict[str, Any]] = []
    for asset_class, required in ASSET_CLASS_REQUIREMENTS.items():
        present: list[dict[str, Any]] = []
        missing: list[dict[str, str]] = []
        warnings: list[str] = []
        for dataset, source in required:
            row = index.get((dataset, source))
            if row is None:
                missing.append({"dataset": dataset, "source": source})
                continue
            present.append({
                "dataset": dataset,
                "source": source,
                "rows": row.get("rows"),
                "last_date": row.get("last_date"),
                "entities": row.get("entities"),
                "symbols": row.get("symbols"),
            })
            if source in NON_PORTABLE_SOURCES:
                warnings.append(f"数据源 {source} 是本机快照，不能直接随仓库部署")
        # 公募基金类别还引用了本机快照数据集，单独提示可移植风险
        if asset_class == "公募基金":
            for (dataset, source) in index:
                if source in NON_PORTABLE_SOURCES and dataset in LOCAL_SNAPSHOT_DATASETS:
                    warnings.append(f"当前资产类别使用了本机快照来源 {source}（{dataset}），部署前需替换为仓库内数据源")
        latest_dates = sorted(p["last_date"] for p in present if p.get("last_date"))
        out.append({
            "asset_class": asset_class,
            "ready": not missing,
            "present": present,
            "missing": missing,
            "warnings": list(dict.fromkeys(warnings)),
            "last_date": latest_dates[-1] if latest_dates else None,
            "covered_items": f"{len(present)}/{len(required)}",
        })
    return out
