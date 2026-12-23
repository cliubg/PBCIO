"""投研知识库内核：Markdown 归档导入、检索引用和专题覆盖扫描。

与资讯内核共用统一模型和存储结构，不依赖 PBCIO、本机 skill 或私有目录。
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

from .news import NewsError, NewsItem, NewsStore, clean_text, now_iso


def _parse_frontmatter(text: str) -> tuple[dict[str, str], str]:
    if not text.startswith("---"):
        return {}, text
    lines = text.splitlines()
    meta: dict[str, str] = {}
    end = None
    for index, line in enumerate(lines[1:], start=1):
        if line.strip() == "---":
            end = index
            break
        if ":" in line:
            key, value = line.split(":", 1)
            meta[key.strip()] = value.strip().strip("'\"")
    if end is None:
        return {}, text
    return meta, "\n".join(lines[end + 1:]).strip()


def _markdown_title(meta: dict[str, str], body: str, fallback: str) -> str:
    if meta.get("title"):
        return meta["title"]
    for line in body.splitlines():
        if line.startswith("# "):
            return line[2:].strip()
    return fallback


def import_markdown_file(
    store: NewsStore,
    path: str | Path,
    *,
    default_source: str = "研究归档",
) -> NewsItem:
    file_path = Path(path)
    if not file_path.is_file():
        raise NewsError(f"归档文件不存在：{file_path}")
    if file_path.stat().st_size > 2 * 1024 * 1024:
        raise NewsError(f"归档文件过大，拒绝导入：{file_path}")
    raw = file_path.read_text(encoding="utf-8", errors="replace")
    meta, body = _parse_frontmatter(raw)
    source = clean_text(meta.get("channel") or meta.get("source") or default_source) or default_source
    title = clean_text(_markdown_title(meta, body, file_path.stem)) or file_path.stem
    url = clean_text(meta.get("url") or meta.get("link") or "")
    if not url:
        url = file_path.resolve().as_uri()
    tags = tuple(part.strip() for part in (meta.get("tags") or meta.get("topic") or "").split(",") if part.strip())
    return NewsItem(
        source=source,
        source_kind="markdown_archive",
        title=title,
        url=url,
        published_at=meta.get("date") or meta.get("published_at"),
        fetched_at=now_iso(),
        summary=clean_text(body, 300),
        content=body,
        tags=tags,
        raw_id=f"file:{file_path.resolve()}",
    )


def import_markdown_dir(
    store: NewsStore,
    root: str | Path,
    *,
    default_source: str = "研究归档",
) -> dict[str, Any]:
    directory = Path(root)
    if not directory.is_dir():
        raise NewsError(f"归档目录不存在：{directory}")
    items: list[NewsItem] = []
    failed: list[dict[str, str]] = []
    for path in sorted(directory.rglob("*.md")):
        try:
            items.append(import_markdown_file(store, path, default_source=default_source))
        except NewsError as exc:
            failed.append({"path": str(path), "error": str(exc)})
    stats = store.upsert(items)
    return {"files": len(items) + len(failed), "imported": len(items), **stats, "failed": failed}


def topic_coverage(store: NewsStore, topics: list[str], *, limit: int = 200) -> list[dict[str, Any]]:
    """按主题词扫描已有归档覆盖情况，返回匹配数量、来源和最新日期。"""
    result: list[dict[str, Any]] = []
    for topic in topics:
        term = clean_text(topic)
        if not term:
            continue
        matches = store.search(term, limit=limit)
        dates = [item.published_at for item in matches if item.published_at]
        sources = sorted({item.source for item in matches})
        result.append({
            "topic": term,
            "covered": bool(matches),
            "matches": len(matches),
            "sources": sources,
            "latest": max(dates) if dates else None,
            "items": [item.citation() for item in matches[:3]],
        })
    return result
