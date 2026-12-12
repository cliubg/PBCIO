"""A 股日线 → 复权日收益矩阵（PBCIO ResearchStore 契约）。

组合优化的数据入口：只经 ResearchStore 读 manifest 已发布的 parquet
（不直读文件、不新增数据源），标的池由调用方以参数传入（不硬编码）。

契约要点（对应 CONTRIBUTING §3.1/§3.2/§3.3）：
- daily 行的 pct_chg 是百分数（-1.3561 == -1.36%），本模块一律不用它，
  收益由复权价自算为小数制比例收益；
- 复权价 = close × adj_factor（tushare adj_factor 语义），比例收益对
  每日恒定的缩放不变；无 adj_factor 的标的（指数）直接用 close；
- 交易日历对齐 = 参与标的的日期交集（dropna），窗口按实际交易日计数。
"""

import pandas as pd

from .store import ResearchStore

# 单标的读取上限：库内 A 股日线约 2k 行/标的，留足余量。
_ROW_LIMIT = 500_000


def available_symbols(
    store: ResearchStore,
    *,
    dataset: str = "daily",
    source: str | None = None,
) -> list[str]:
    """从 manifest 派生可用标的池（按字典序），不做任何硬编码。"""
    providers = store.manifest()["datasets"].get(dataset, {})
    symbols: set[str] = set()
    for provider, entities in providers.items():
        if source and provider != source:
            continue
        symbols.update(key for key in entities if not key.startswith("__all__"))
    return sorted(symbols)


def adjusted_close(
    store: ResearchStore,
    symbol: str,
    *,
    source: str = "tushare",
    adj_source: str | None = None,
    start: str = "",
    end: str = "",
) -> pd.Series:
    """单标的复权收盘价序列（index=交易日, dtype=float）。

    有 adj_factor 的标的返回 close × adj_factor；没有（指数）返回原始 close。
    """
    rows = store.rows(
        "daily", symbol=symbol, source=source, start=start, end=end, limit=_ROW_LIMIT
    )
    if not rows:
        raise ValueError(f"标的 {symbol} 在 daily[{source}] 无数据")
    close = pd.Series(
        {str(row["date"]): float(row["close"]) for row in rows},
        name=symbol,
        dtype=float,
    )
    close = close[~close.index.duplicated(keep="last")].sort_index()

    adj_rows = store.rows(
        "adj_factor",
        symbol=symbol,
        source=adj_source or source,
        start=start,
        end=end,
        limit=_ROW_LIMIT,
    )
    if not adj_rows:
        return close
    adj = pd.Series(
        {str(row["date"]): float(row["adj_factor"]) for row in adj_rows}, dtype=float
    )
    adj = adj[~adj.index.duplicated(keep="last")].sort_index()
    factor = adj.reindex(close.index).ffill().bfill()
    if factor.isna().any():
        raise ValueError(f"标的 {symbol} 的 adj_factor 对齐后仍缺失")
    return close * factor


def returns_matrix(
    store: ResearchStore,
    symbols: list[str],
    *,
    source: str = "tushare",
    adj_source: str | None = None,
    start: str = "",
    end: str = "",
    min_observations: int = 60,
) -> pd.DataFrame:
    """构建日收益矩阵：index=交易日, columns=标的（保持入参顺序）。

    各标的复权价按日期交集对齐后计算比例收益，首行 NaN 剔除；
    对齐后有效交易日少于 min_observations 抛 ValueError（协方差估计
    需要的最低样本量，调用方可按标的池调小）。
    """
    if not symbols:
        raise ValueError("标的池为空：至少传入一个标的")
    if len(set(symbols)) != len(symbols):
        raise ValueError("标的池存在重复标的")

    prices = pd.DataFrame(
        {
            symbol: adjusted_close(
                store,
                symbol,
                source=source,
                adj_source=adj_source,
                start=start,
                end=end,
            )
            for symbol in symbols
        }
    ).sort_index()
    aligned = prices.dropna()  # 交易日历 = 参与标的的日期交集
    returns = (aligned / aligned.shift(1) - 1.0).dropna()
    if len(returns) < min_observations:
        raise ValueError(
            f"对齐后有效交易日 {len(returns)} < {min_observations}（标的池 {len(symbols)} 个）"
        )
    return returns[list(symbols)]
