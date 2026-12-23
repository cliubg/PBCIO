from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.research_core import news as core
from app.research_core.news import (
    CLSTelegraphProvider,
    NewsError,
    NewsItem,
    NewsStore,
    RssNewsProvider,
    fetch_and_store,
)

RSS = b'''<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel><title>ECB Press</title>
<item>
  <title>ECB keeps rates unchanged</title>
  <link>https://www.ecb.europa.eu/press/pr/date/2026/html/pr261218.en.html</link>
  <guid isPermaLink="false">ecb-2026-12-18</guid>
  <pubDate>Fri, 18 Dec 2026 13:15:00 GMT</pubDate>
  <description>&lt;p&gt;The Governing Council &lt;b&gt;kept&lt;/b&gt; interest rates unchanged.&lt;/p&gt;</description>
  <category>Monetary policy</category>
</item>
<item>
  <title>No link should be skipped</title>
  <pubDate>bad date</pubDate>
</item>
</channel></rss>'''

ATOM = b'''<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom"><title>Demo</title>
<entry><title>Inflation update</title><id>tag:example.com,2026:1</id>
<link href="https://example.com/news/1"/><updated>2026-12-22T08:00:00Z</updated>
<summary>Prices moved lower.</summary><category term="macro"/></entry></feed>'''


def test_rss_provider_parses_rss_and_atom_with_citations():
    provider = RssNewsProvider("欧洲央行", "https://example.com/rss")
    items = provider.parse(RSS, fetched_at="2026-12-23T01:00:00Z")
    assert len(items) == 1
    item = items[0]
    assert item.source == "欧洲央行"
    assert item.title == "ECB keeps rates unchanged"
    assert item.url.startswith("https://www.ecb.europa.eu/")
    assert item.published_at == "2026-12-18T13:15:00+00:00"
    assert item.summary == "The Governing Council kept interest rates unchanged."
    assert item.tags == ("Monetary policy",)
    cite = item.citation()
    assert cite["source"] == "欧洲央行" and cite["published_at"] and cite["url"]

    atom = provider.parse(ATOM, fetched_at="2026-12-23T01:00:00Z")
    assert len(atom) == 1
    assert atom[0].url == "https://example.com/news/1"
    assert atom[0].published_at == "2026-12-22T08:00:00+00:00"


def test_rss_provider_rejects_doctype():
    provider = RssNewsProvider("测试源", "https://example.com/rss")
    with pytest.raises(NewsError, match="DOCTYPE"):
        provider.parse(b'<!DOCTYPE foo [<!ENTITY x "y">]><rss><channel></channel></rss>')


def test_cls_provider_parses_rows_and_builds_title_and_url():
    payload = {
        "errno": 0, "msg": "",
        "data": {"roll_data": [{
            "id": 2569947, "title": "",
            "content": "【稀土管理条例裁量权基准印发】财联社12月23日电，工业和信息化部印发相关基准表。",
            "ctime": 1797998343, "level": "C",
            "shareurl": "https://api3.cls.cn/share/article/2569947?os=web",
            "subjects": [{"subject_name": "期货市场情报"}, {"subject_name": "稀土永磁"}],
        }]},
    }
    provider = CLSTelegraphProvider()
    items = provider.parse(payload, fetched_at="2026-12-23T01:00:00Z")
    assert len(items) == 1
    item = items[0]
    assert item.title == "稀土管理条例裁量权基准印发"
    assert item.url.startswith("https://api3.cls.cn/share/article/2569947")
    assert item.tags == ("期货市场情报", "稀土永磁")
    assert item.published_at and item.published_at.startswith("2026-12-23T")
    assert item.source_kind == "cls_telegraph"


def test_provider_fetch_uses_network_boundary(monkeypatch):
    provider = RssNewsProvider("欧洲央行", "https://example.com/rss")
    monkeypatch.setattr(core, "_fetch_bytes", lambda *args, **kwargs: RSS)
    items = provider.fetch(limit=5)
    assert len(items) == 1 and items[0].title == "ECB keeps rates unchanged"

    cls = CLSTelegraphProvider()
    url = cls._request_url(10)
    assert "sign=" in url and "rn=10" in url
    monkeypatch.setattr(core, "_fetch_bytes", lambda *args, **kwargs: json.dumps({
        "errno": 0, "data": {"roll_data": [{"id": 1, "title": "快讯", "content": "正文", "ctime": 1797998343}]},
    }).encode())
    items = cls.fetch(limit=5)
    assert len(items) == 1 and items[0].title == "快讯"
    assert items[0].url == "https://www.cls.cn/detail/1"


def test_store_dedupes_searches_and_outputs_citations(tmp_path: Path):
    store = NewsStore(tmp_path / "news.db")
    item = NewsItem(
        source="财联社电报", source_kind="cls_telegraph", title="恒生指数涨超 2%",
        url="https://www.cls.cn/detail/1", published_at="2026-12-23T04:00:00+08:00",
        fetched_at="2026-12-23T01:00:00Z", summary="港股早盘走强", tags=("港股动态",), raw_id="1",
    )
    assert store.upsert([item]) == {"inserted": 1, "updated": 0}
    assert store.upsert([item]) == {"inserted": 0, "updated": 0}
    changed = NewsItem(
        source="财联社电报", source_kind="cls_telegraph", title="恒生指数涨超 2%",
        url="https://www.cls.cn/detail/1", published_at="2026-12-23T04:00:00+08:00",
        fetched_at="2026-12-23T02:00:00Z", summary="港股早盘涨幅扩大", tags=("港股动态",), raw_id="1",
    )
    assert store.upsert([changed]) == {"inserted": 0, "updated": 1}
    found = store.search("港股", limit=5)
    assert len(found) == 1
    assert found[0].citation()["source"] == "财联社电报"
    assert found[0].published_at == "2026-12-22T20:00:00+00:00"
    assert store.recent(limit=5)[0].summary == "港股早盘涨幅扩大"
    assert store.search("不存在的关键词") == []


def test_fetch_and_store_returns_source_stats(tmp_path: Path):
    class FakeProvider:
        source = "测试源"
        def fetch(self, limit: int = 20):
            return [NewsItem(
                source=self.source, source_kind="test", title="测试资讯",
                url="https://example.com/1", published_at="2026-12-23T00:00:00Z",
                fetched_at="2026-12-23T01:00:00Z",
            )]

    result = fetch_and_store(FakeProvider(), NewsStore(tmp_path / "n.db"), limit=3)
    assert result["source"] == "测试源"
    assert result["fetched"] == 1 and result["inserted"] == 1
    assert result["items"][0]["title"] == "测试资讯"


def test_akshare_stock_news_parser_keeps_source_author_and_link():
    from app.research_core.news import AkshareStockNewsProvider

    provider = AkshareStockNewsProvider("600519.SH")
    items = provider.parse([{
        "关键词": "600519", "新闻标题": "贵州茅台实施中期分红", "新闻内容": "公司实施中期权益分派。",
        "发布时间": "2026-12-11 18:07:57", "文章来源": "证券时报",
        "新闻链接": "http://finance.eastmoney.com/a/202612113953596480.html",
    }], fetched_at="2026-12-23T01:00:00Z")
    assert len(items) == 1
    item = items[0]
    assert item.source == "证券时报"
    assert item.source_kind == "akshare_em"
    assert item.published_at == "2026-12-11T10:07:57+00:00"
    assert item.url.startswith("http://finance.eastmoney.com/")
    assert item.tags == ("600519", "600519.SH")
