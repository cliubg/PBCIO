"""PBCIO 独立研究能力内核。

该包不依赖 PBCIO 后端配置、本机 skill 或本机私有数据，可被 PBCIO、HTTP 服务或独立命令行直接复用。
"""
from .coverage import evaluate_asset_coverage
from .framework import FrameworkError, FrameworkStore
from .fund_analytics import compute_style_exposures, compute_timing_metrics
from .funds import PublicFundScaleProvider, normalize_exchange_etf_scale, normalize_sina_fund_scale
from .metrics import MetricsError, fund_performance_windows, performance_summary, weighted_contributions
from .knowledge import import_markdown_dir, import_markdown_file, topic_coverage
from .news import (
    AkshareStockNewsProvider,
    CLSTelegraphProvider,
    NewsError,
    NewsItem,
    NewsStore,
    RssNewsProvider,
    fetch_and_store,
)

__all__ = [
    "AkshareStockNewsProvider",
    "CLSTelegraphProvider",
    "FrameworkError",
    "FrameworkStore",
    "NewsError",
    "NewsItem",
    "NewsStore",
    "RssNewsProvider",
    "evaluate_asset_coverage",
    "MetricsError",
    "compute_style_exposures",
    "compute_timing_metrics",
    "PublicFundScaleProvider",
    "normalize_exchange_etf_scale",
    "normalize_sina_fund_scale",
    "fetch_and_store",
    "fund_performance_windows",
    "performance_summary",
    "weighted_contributions",
    "import_markdown_dir",
    "import_markdown_file",
    "topic_coverage",
]
