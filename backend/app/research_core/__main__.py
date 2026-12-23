"""独立命令行入口：不启动 PBCIO、不依赖本机 skill 即可抓取和检索资讯。

用法示例：
    python -m app.custom.research_core fetch --provider cls --limit 20 --db data/news.db
    python -m app.custom.research_core fetch --provider rss --source "欧洲央行" --url https://www.ecb.europa.eu/rss/press.html --db data/news.db
    python -m app.custom.research_core search --query 港股 --db data/news.db
    python -m app.custom.research_core recent --limit 10 --db data/news.db
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .framework import FrameworkStore
from .knowledge import import_markdown_dir, topic_coverage
from .news import AkshareStockNewsProvider, CLSTelegraphProvider, NewsError, NewsStore, RssNewsProvider, fetch_and_store


def _print(items, *, as_json: bool = True) -> None:
    payload = [item.citation() if hasattr(item, "citation") else item for item in items]
    print(json.dumps(payload, ensure_ascii=False, indent=2))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="research_core", description="PBCIO 独立资讯内核")
    sub = parser.add_subparsers(dest="command", required=True)

    fetch = sub.add_parser("fetch", help="抓取并写入资讯库")
    fetch.add_argument("--provider", choices=("cls", "rss", "akshare-em"), required=True)
    fetch.add_argument("--db", default="data/news.db")
    fetch.add_argument("--limit", type=int, default=20)
    fetch.add_argument("--url", default="", help="RSS 地址；provider 为 rss 时必填")
    fetch.add_argument("--source", default="", help="来源名称；provider 为 rss 时必填")
    fetch.add_argument("--category", default="", help="财联社电报分类：red、announcement、watch、hk_us、fund、remind")
    fetch.add_argument("--symbol", default="", help="股票代码；provider 为 akshare-em 时必填")

    search = sub.add_parser("search", help="检索已归档资讯并输出来源引用")
    search.add_argument("--query", required=True)
    search.add_argument("--db", default="data/news.db")
    search.add_argument("--limit", type=int, default=20)
    search.add_argument("--source", default="")

    recent = sub.add_parser("recent", help="列出来源最新资讯")
    recent.add_argument("--db", default="data/news.db")
    recent.add_argument("--limit", type=int, default=20)
    recent.add_argument("--source", default="")

    kb_import = sub.add_parser("kb-import", help="导入 Markdown 知识库归档")
    kb_import.add_argument("--root", required=True)
    kb_import.add_argument("--db", default="data/news.db")
    kb_import.add_argument("--source", default="研究归档")

    topics = sub.add_parser("topics", help="扫描专题词覆盖情况")
    topics.add_argument("--topics", required=True, help="逗号分隔主题词")
    topics.add_argument("--db", default="data/news.db")

    fw = sub.add_parser("framework", help="分析框架版本操作")
    fw.add_argument("--db", default="data/frameworks.db")
    fw_sub = fw.add_subparsers(dest="fw_command", required=True)
    fw_init = fw_sub.add_parser("init", help="登记基线并初始化框架")
    fw_init.add_argument("--name", required=True)
    fw_init.add_argument("--baseline-method", required=True)
    fw_init.add_argument("--baseline-version", required=True)
    fw_init.add_argument("--spec", required=True, help="分析层 JSON，例如包含 dimensions 和 weights 的对象")
    fw_propose = fw_sub.add_parser("propose", help="提交反馈草稿")
    fw_propose.add_argument("--name", required=True)
    fw_propose.add_argument("--changes", required=True, help="改动 JSON")
    fw_propose.add_argument("--note", default="")
    fw_confirm = fw_sub.add_parser("confirm", help="确认草稿生效")
    fw_confirm.add_argument("--version-id", required=True)
    fw_rollback = fw_sub.add_parser("rollback", help="回滚到历史版本")
    fw_rollback.add_argument("--name", required=True)
    fw_rollback.add_argument("--version", type=int, required=True)
    fw_rollback.add_argument("--note", default="")
    fw_show = fw_sub.add_parser("show", help="读取当前生效框架")
    fw_show.add_argument("--name", required=True)

    args = parser.parse_args(argv)
    try:
        store = NewsStore(args.db)
        if args.command == "fetch":
            if args.provider == "cls":
                provider = CLSTelegraphProvider(category=args.category)
            elif args.provider == "akshare-em":
                provider = AkshareStockNewsProvider(args.symbol, limit=args.limit)
            else:
                provider = RssNewsProvider(source=args.source, url=args.url)
            result = fetch_and_store(provider, store, limit=args.limit)
            print(json.dumps(result, ensure_ascii=False, indent=2))
            return 0
        if args.command == "search":
            _print(store.search(args.query, limit=args.limit, source=args.source))
            return 0
        if args.command == "kb-import":
            print(json.dumps(import_markdown_dir(store, args.root, default_source=args.source), ensure_ascii=False, indent=2))
            return 0
        if args.command == "topics":
            terms = [part.strip() for part in args.topics.replace("，", ",").split(",") if part.strip()]
            print(json.dumps(topic_coverage(store, terms), ensure_ascii=False, indent=2))
            return 0
        if args.command == "framework":
            fw_store = FrameworkStore(args.db)
            if args.fw_command == "init":
                spec = json.loads(args.spec)
                fw_store.register_baseline(args.baseline_method, args.baseline_version, {"source": "cli", "immutable": True})
                print(json.dumps(fw_store.initialize(args.name, args.baseline_method, args.baseline_version, spec), ensure_ascii=False, indent=2))
            elif args.fw_command == "propose":
                print(json.dumps(fw_store.propose(args.name, json.loads(args.changes), note=args.note), ensure_ascii=False, indent=2))
            elif args.fw_command == "confirm":
                print(json.dumps(fw_store.confirm(args.version_id), ensure_ascii=False, indent=2))
            elif args.fw_command == "rollback":
                print(json.dumps(fw_store.rollback(args.name, args.version, note=args.note), ensure_ascii=False, indent=2))
            else:
                active = fw_store.active(args.name)
                print(json.dumps({"active": active, "versions": fw_store.versions(args.name)}, ensure_ascii=False, indent=2))
            return 0
        _print(store.recent(limit=args.limit, source=args.source))
        return 0
    except NewsError as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        return 2
    except Exception as exc:  # noqa: BLE001 - CLI 给出单一可读错误
        print(json.dumps({"ok": False, "error": f"{type(exc).__name__}: {exc}"}, ensure_ascii=False))
        return 1


if __name__ == "__main__":
    sys.exit(main())
