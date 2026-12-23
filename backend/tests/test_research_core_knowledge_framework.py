from __future__ import annotations

from pathlib import Path

import pytest

from app.research_core.framework import FrameworkError, FrameworkStore
from app.research_core.knowledge import import_markdown_dir, topic_coverage
from app.research_core.news import NewsStore


def test_markdown_archive_import_and_topic_coverage(tmp_path: Path):
    archive = tmp_path / "archive"
    (archive / "财联社").mkdir(parents=True)
    (archive / "财联社" / "2026-12-20-债市.md").write_text('''---
title: 债市周报：利率下行
date: 2026-12-20
channel: 财联社
url: https://www.cls.cn/detail/1
tags: 债市, 利率
---

# 债市周报：利率下行

本周债券收益率下行，资金面保持平稳。
''', encoding="utf-8")
    (archive / "专题.md").write_text("# 黄金配置专题\n\n黄金与实际利率的关系复盘。\n", encoding="utf-8")
    store = NewsStore(tmp_path / "kb.db")
    stats = import_markdown_dir(store, archive)
    assert stats["imported"] == 2 and stats["inserted"] == 2 and stats["failed"] == []
    coverage = topic_coverage(store, ["债市", "黄金", "原油"])
    by_topic = {item["topic"]: item for item in coverage}
    assert by_topic["债市"]["covered"] and by_topic["债市"]["sources"] == ["财联社"]
    assert by_topic["债市"]["latest"].startswith("2026-12-20")
    assert by_topic["黄金"]["covered"]
    assert by_topic["原油"]["covered"] is False


def test_framework_feedback_confirm_rollback_and_baseline_lock(tmp_path: Path):
    store = FrameworkStore(tmp_path / "framework.db")
    store.register_baseline("asset_compass", "v2_median", {"weights": {"动量": 0.8}, "window": "median"})
    active = store.initialize("资产配置框架", "asset_compass", "v2_median", {
        "dimensions": ["动量", "反转"], "weights": {"动量": 0.8, "反转": 0.2}, "rules": ["按中位数分组"],
    })
    assert active["version"] == 1 and active["status"] == "active"
    draft = store.propose("资产配置框架", {"weights": {"动量": 0.7, "反转": 0.3}}, note="用户反馈调整权重")
    assert draft["status"] == "draft" and draft["version"] == 2
    assert store.active("资产配置框架")["version"] == 1  # 未确认不生效
    confirmed = store.confirm(draft["id"])
    assert confirmed["status"] == "active" and confirmed["spec"]["weights"] == {"动量": 0.7, "反转": 0.3}
    rolled = store.rollback("资产配置框架", 1)
    assert rolled["version"] == 3 and rolled["parent_version"] == 1
    assert rolled["spec"]["weights"] == {"动量": 0.8, "反转": 0.2}
    assert [v["status"] for v in store.versions("资产配置框架")] == ["archived", "archived", "active"]
    with pytest.raises(FrameworkError, match="底层数据与方法口径"):
        store.propose("资产配置框架", {"scoring_formula": "改掉原始打分"})
    with pytest.raises(FrameworkError, match="底层数据与方法口径"):
        store.propose("资产配置框架", {"baseline_version": "v999"})
    with pytest.raises(FrameworkError, match="基线"):
        store.register_baseline("asset_compass", "v2_median", {"weights": {"动量": 0.5}})
    with pytest.raises(FrameworkError, match="不能为负"):
        store.propose("资产配置框架", {"weights": {"动量": -1}})


def test_pbcio_news_tool_reads_archived_citations(tmp_path: Path):
    from types import SimpleNamespace
    from app.custom.pbcio import assistant_tools
    from app.research_core.news import NewsItem

    db = tmp_path / "user_data" / "research_core" / "news.db"
    store = NewsStore(db)
    store.upsert([NewsItem(
        source="财联社电报", source_kind="cls_telegraph", title="债市收益率下行",
        url="https://www.cls.cn/detail/9", published_at="2026-12-23T02:00:00Z",
        fetched_at="2026-12-23T02:01:00Z", summary="资金面平稳", raw_id="9",
    )])
    ctx = SimpleNamespace(data_dir=tmp_path)
    out = assistant_tools.research_news_search({"query": "债市", "limit": 5}, ctx)
    assert out["count"] == 1
    assert out["items"][0]["source"] == "财联社电报"
    assert out["items"][0]["published_at"] == "2026-12-23T02:00:00+00:00"
    assert "research_news_search" in {item["function"]["name"] for item in assistant_tools.schemas()}


def test_extra_assistant_tools_for_knowledge_and_framework(tmp_path: Path):
    from types import SimpleNamespace
    from app.custom.pbcio import assistant_tools
    from app.research_core.framework import FrameworkStore
    from app.research_core.news import NewsItem

    store = NewsStore(tmp_path / "user_data" / "research_core" / "news.db")
    store.upsert([NewsItem(
        source="财联社", source_kind="rss", title="黄金配置专题",
        url="https://example.com/gold", published_at="2026-12-22T00:00:00Z",
        fetched_at="2026-12-23T00:00:00Z", raw_id="gold", content="黄金与实际利率",
    )])
    fw = FrameworkStore(tmp_path / "user_data" / "research_core" / "frameworks.db")
    fw.register_baseline("asset_compass", "v2_median", {"weights": {"动量": 0.8}})
    fw.initialize("资产配置框架", "asset_compass", "v2_median", {"dimensions": ["动量"]})
    ctx = SimpleNamespace(data_dir=tmp_path)
    cov = assistant_tools.research_knowledge_coverage({"topics": ["黄金", "原油"]}, ctx)
    assert cov["topics"][0]["covered"] is True and cov["topics"][1]["covered"] is False
    got = assistant_tools.research_framework_get({"name": "资产配置框架"}, ctx)
    assert got["framework"]["version"] == 1 and got["baseline"]["version"] == "v2_median"
    names = {item["function"]["name"] for item in assistant_tools.schemas()}
    assert {"research_knowledge_coverage", "research_framework_get"} <= names


def test_store_stats_and_active_frameworks(tmp_path: Path):
    from app.research_core.news import NewsItem

    store = NewsStore(tmp_path / "n.db")
    assert store.stats() == {"count": 0, "latest": None, "sources": []}
    store.upsert([NewsItem(source="财联社电报", source_kind="test", title="测试", url="https://example.com/1",
                           published_at="2026-12-23T00:00:00Z", fetched_at="2026-12-23T01:00:00Z", raw_id="1")])
    assert store.stats()["count"] == 1 and store.stats()["sources"] == ["财联社电报"]
    fw = FrameworkStore(tmp_path / "f.db")
    fw.register_baseline("m", "v1", {"k": 1})
    fw.initialize("测试框架", "m", "v1", {"dimensions": ["动量"]})
    assert [f["name"] for f in fw.active_frameworks()] == ["测试框架"]
