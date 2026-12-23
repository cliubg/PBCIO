"""PBCIO 独立研究能力内核。

该包不依赖 PBCIO 后端配置、本机 skill 或本机私有数据，可被 PBCIO、HTTP 服务或独立命令行直接复用。
"""
from .news import (
    CLSTelegraphProvider,
    NewsItem,
    NewsStore,
    RssNewsProvider,
    fetch_and_store,
)

__all__ = [
    "CLSTelegraphProvider",
    "NewsItem",
    "NewsStore",
    "RssNewsProvider",
    "fetch_and_store",
]
