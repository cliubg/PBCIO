"""PBCIO 独立研究能力内核。

该包不依赖 PBCIO 后端配置、本机 skill 或本机私有数据，可被 PBCIO、HTTP 服务或独立命令行直接复用。
"""
from .coverage import evaluate_asset_coverage
from .framework import FrameworkError, FrameworkStore
from .knowledge import import_markdown_dir, import_markdown_file, topic_coverage
from .news import (
    CLSTelegraphProvider,
    NewsError,
    NewsItem,
    NewsStore,
    RssNewsProvider,
    fetch_and_store,
)

__all__ = [
    "CLSTelegraphProvider",
    "FrameworkError",
    "FrameworkStore",
    "NewsError",
    "NewsItem",
    "NewsStore",
    "RssNewsProvider",
    "evaluate_asset_coverage",
    "fetch_and_store",
    "import_markdown_dir",
    "import_markdown_file",
    "topic_coverage",
]
