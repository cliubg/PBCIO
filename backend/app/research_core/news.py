"""资讯与热点内核：来源适配器、统一资讯模型、去重存储与引用检索。

设计边界：
- 只使用标准库，不依赖 PBCIO 页面、本机 skill 或本机数据目录；
- 每个来源必须给出标题、来源名称、原文链接、发布时间和抓取时间；
- 不绕过付费墙，不把未抓到的正文伪装成已归档内容。
"""
from __future__ import annotations

import hashlib
import html
import json
import re
import sqlite3
import ssl
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Any, Iterable, Protocol

_UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
_MAX_FETCH_BYTES = 5 * 1024 * 1024
_TAG_RE = re.compile(r"<[^>]+>")


class NewsError(ValueError):
    """资讯抓取、解析或存储中的可解释错误。"""


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def clean_text(value: Any, limit: int = 0) -> str:
    text = html.unescape(_TAG_RE.sub(" ", str(value or "")))
    text = re.sub(r"\s+", " ", text).strip()
    if limit > 0 and len(text) > limit:
        return text[:limit].rstrip() + "…"
    return text


def iso_utc(value: Any) -> str | None:
    """把常见 RSS 时间或时间戳转成 UTC ISO 字符串；无法解析时返回 None。"""
    if value in (None, ""):
        return None
    if isinstance(value, (int, float)):
        try:
            return datetime.fromtimestamp(float(value), timezone.utc).isoformat(timespec="seconds")
        except (OverflowError, OSError, ValueError):
            return None
    text = str(value).strip()
    if text.isdigit():
        return iso_utc(int(text))
    try:
        dt = parsedate_to_datetime(text)
    except (TypeError, ValueError, IndexError):
        dt = None
    if dt is None:
        try:
            dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
        except ValueError:
            return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).isoformat(timespec="seconds")


@dataclass(frozen=True)
class NewsItem:
    source: str
    source_kind: str
    title: str
    url: str
    published_at: str | None
    fetched_at: str
    summary: str = ""
    content: str = ""
    tags: tuple[str, ...] = ()
    raw_id: str = ""
    content_hash: str = ""
    id: str = field(default="")

    def __post_init__(self) -> None:
        if not self.source.strip():
            raise NewsError("资讯缺少来源名称")
        if not self.url.strip():
            raise NewsError("资讯缺少原文链接")
        title = clean_text(self.title)
        summary = clean_text(self.summary)
        content = str(self.content or "").strip()
        if not title:
            title = clean_text(content, 80)
        if not title:
            raise NewsError("资讯缺少标题和正文")
        if not summary:
            summary = clean_text(content, 300)
        object.__setattr__(self, "title", title)
        object.__setattr__(self, "summary", summary)
        object.__setattr__(self, "published_at", iso_utc(self.published_at))
        object.__setattr__(self, "fetched_at", iso_utc(self.fetched_at) or now_iso())
        object.__setattr__(self, "tags", tuple(dict.fromkeys(clean_text(t) for t in self.tags if clean_text(t))))
        key = self.raw_id or self.url
        object.__setattr__(self, "id", hashlib.sha256(f"{self.source_kind}:{key}".encode()).hexdigest()[:24])
        object.__setattr__(self, "content_hash", hashlib.sha256((title + "\n" + summary + "\n" + content).encode()).hexdigest()[:32])

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    def citation(self) -> dict[str, str]:
        return {
            "title": self.title,
            "source": self.source,
            "published_at": self.published_at or "",
            "url": self.url,
            "fetched_at": self.fetched_at,
        }


class NewsProvider(Protocol):
    source: str

    def fetch(self, limit: int = 20) -> list[NewsItem]: ...


def _ssl_context() -> ssl.SSLContext:
    """优先使用 certifi 的 CA 包，避免部分 Python 环境缺少系统根证书导致 HTTPS 失败。"""
    try:
        import certifi  # type: ignore[import-not-found]
    except ImportError:
        return ssl.create_default_context()
    return ssl.create_default_context(cafile=certifi.where())


def _fetch_bytes(url: str, *, timeout: float = 15.0, headers: dict[str, str] | None = None) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": _UA, "Accept": "*/*", **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=_ssl_context()) as resp:
            data = resp.read(_MAX_FETCH_BYTES + 1)
    except Exception as exc:  # noqa: BLE001 - 统一包装成可解释错误
        raise NewsError(f"抓取失败：{url}（{exc}）") from exc
    if len(data) > _MAX_FETCH_BYTES:
        raise NewsError(f"响应体过大，拒绝解析：{url}")
    return data


def _local_name(tag: str) -> str:
    return tag.rsplit("}", 1)[-1].lower()


def _child_text(node: ET.Element, *names: str) -> str:
    for child in node:
        if _local_name(child.tag) in names:
            if _local_name(child.tag) == "link" and child.attrib.get("href"):
                return child.attrib["href"].strip()
            text = "".join(child.itertext()).strip()
            if text:
                return text
    return ""


def _xml_root(data: bytes, label: str) -> ET.Element:
    head = data[:512].decode("utf-8", "ignore").lower()
    if "<!doctype" in head or "<!entity" in head:
        raise NewsError(f"{label} 拒绝解析包含 DOCTYPE/ENTITY 的 XML")
    try:
        return ET.fromstring(data)
    except ET.ParseError as exc:
        raise NewsError(f"{label} XML 解析失败：{exc}") from exc


class RssNewsProvider:
    """通用 RSS 2.0 / Atom 适配器；每个 feed 必须显式配置来源名称。"""

    def __init__(self, source: str, url: str, *, timeout: float = 15.0) -> None:
        if not source.strip() or not url.startswith(("http://", "https://")):
            raise NewsError("RSS 来源需要名称和 http/https 地址")
        self.source = source.strip()
        self.url = url
        self.timeout = timeout

    def parse(self, data: bytes, *, fetched_at: str | None = None) -> list[NewsItem]:
        root = _xml_root(data, self.source)
        root_name = _local_name(root.tag)
        nodes: list[ET.Element] = []
        if root_name == "rss":
            channel = next((child for child in root if _local_name(child.tag) == "channel"), None)
            if channel is not None:
                nodes = [child for child in channel if _local_name(child.tag) == "item"]
        elif root_name == "feed":
            nodes = [child for child in root if _local_name(child.tag) == "entry"]
        else:
            raise NewsError(f"{self.source} 不是 RSS/Atom 格式")
        fetched = fetched_at or now_iso()
        items: list[NewsItem] = []
        for node in nodes:
            title = _child_text(node, "title")
            link = _child_text(node, "link")
            raw_id = _child_text(node, "guid", "id")
            published = iso_utc(_child_text(node, "pubdate", "published", "updated", "date"))
            summary = clean_text(_child_text(node, "description", "summary"), 500)
            content = _child_text(node, "encoded", "content")
            tags = tuple(
                clean_text(child.text)
                for child in node
                if _local_name(child.tag) in ("category", "subject") and child.text
            )
            if not link:
                continue
            try:
                items.append(NewsItem(
                    source=self.source,
                    source_kind="rss",
                    title=title or clean_text(content, 80),
                    url=link,
                    published_at=published,
                    fetched_at=fetched,
                    summary=summary,
                    content=clean_text(content, 4000),
                    tags=tags,
                    raw_id=raw_id or link,
                ))
            except NewsError:
                continue
            if len(items) >= 200:
                break
        return items

    def fetch(self, limit: int = 20) -> list[NewsItem]:
        data = _fetch_bytes(self.url, timeout=self.timeout, headers={"Accept": "application/rss+xml, application/xml, text/xml, */*"})
        return self.parse(data)[:max(1, min(int(limit), 200))]


_CLS_API = "https://www.cls.cn/v1/roll/get_roll_list"
_CLS_HEADERS = {
    "Referer": "https://www.cls.cn/telegraph",
    "Accept": "application/json, text/plain, */*",
}


def _cls_sign(params: dict[str, str]) -> str:
    joined = "&".join(f"{key}={params[key]}" for key in sorted(params))
    sha1 = hashlib.sha1(joined.encode()).hexdigest()
    return hashlib.md5(sha1.encode()).hexdigest()


class CLSTelegraphProvider:
    """财联社电报公开接口适配器：统一输出标题、来源、时间、原文链接和标签。"""

    source = "财联社电报"

    def __init__(self, *, category: str = "", timeout: float = 15.0) -> None:
        self.category = category
        self.timeout = timeout

    def _request_url(self, limit: int) -> str:
        params = {
            "app": "CailianpressWeb",
            "os": "web",
            "sv": "8.4.6",
            "refresh_type": "1",
            "rn": str(max(1, min(int(limit), 50))),
            "last_time": str(int(time.time())),
            "category": self.category,
        }
        params["sign"] = _cls_sign(params)
        return _CLS_API + "?" + urllib.parse.urlencode(params)

    def parse(self, payload: dict[str, Any], *, fetched_at: str | None = None) -> list[NewsItem]:
        if not isinstance(payload, dict):
            raise NewsError("财联社返回格式异常")
        if str(payload.get("errno", 0)) not in ("0", "None"):
            raise NewsError(f"财联社接口返回错误：{payload.get('msg') or payload.get('errno')}")
        data = payload.get("data")
        rows = data.get("roll_data") if isinstance(data, dict) else None
        if rows is None:
            return []
        if not isinstance(rows, list):
            raise NewsError("财联社返回的 data.roll_data 不是列表")
        fetched = fetched_at or now_iso()
        items: list[NewsItem] = []
        for row in rows:
            if not isinstance(row, dict):
                continue
            raw_id = str(row.get("id") or "")
            content = str(row.get("content") or "").strip()
            title = str(row.get("title") or "").strip()
            if not title:
                match = re.match(r"【([^】]{2,120})】", content)
                title = match.group(1) if match else clean_text(content, 80)
            url = str(row.get("shareurl") or row.get("share_url") or "").strip()
            if not url and raw_id:
                url = f"https://www.cls.cn/detail/{raw_id}"
            if not url:
                continue
            subjects = row.get("subjects") if isinstance(row.get("subjects"), list) else []
            tags = tuple(
                str(item.get("subject_name")).strip()
                for item in subjects
                if isinstance(item, dict) and item.get("subject_name")
            )
            try:
                items.append(NewsItem(
                    source=self.source,
                    source_kind="cls_telegraph",
                    title=title,
                    url=url,
                    published_at=iso_utc(row.get("ctime")),
                    fetched_at=fetched,
                    summary=clean_text(content, 300),
                    content=content,
                    tags=tags,
                    raw_id=raw_id or url,
                ))
            except NewsError:
                continue
        return items

    def fetch(self, limit: int = 20) -> list[NewsItem]:
        data = _fetch_bytes(self._request_url(limit), timeout=self.timeout, headers=_CLS_HEADERS)
        try:
            payload = json.loads(data.decode("utf-8", "ignore"))
        except json.JSONDecodeError as exc:
            raise NewsError(f"财联社返回非 JSON：{exc}") from exc
        return self.parse(payload)[:max(1, min(int(limit), 50))]


class NewsStore:
    """SQLite 资讯库：去重落库、来源检索和引用输出。"""

    def __init__(self, path: str | Path) -> None:
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._init()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.path), timeout=10)
        conn.row_factory = sqlite3.Row
        return conn

    def _init(self) -> None:
        with self._connect() as conn:
            conn.execute("""
                CREATE TABLE IF NOT EXISTS news_items (
                    id TEXT PRIMARY KEY,
                    source TEXT NOT NULL,
                    source_kind TEXT NOT NULL,
                    title TEXT NOT NULL,
                    url TEXT NOT NULL,
                    published_at TEXT,
                    fetched_at TEXT NOT NULL,
                    summary TEXT NOT NULL DEFAULT '',
                    content TEXT NOT NULL DEFAULT '',
                    tags_json TEXT NOT NULL DEFAULT '[]',
                    raw_id TEXT NOT NULL DEFAULT '',
                    content_hash TEXT NOT NULL DEFAULT ''
                )
            """)
            conn.execute("CREATE INDEX IF NOT EXISTS idx_news_published ON news_items(published_at DESC)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_news_source ON news_items(source, published_at DESC)")

    def upsert(self, items: Iterable[NewsItem]) -> dict[str, int]:
        inserted = updated = 0
        with self._connect() as conn:
            for item in items:
                row = conn.execute("SELECT content_hash FROM news_items WHERE id = ?", (item.id,)).fetchone()
                conn.execute("""
                    INSERT INTO news_items (id, source, source_kind, title, url, published_at, fetched_at,
                                            summary, content, tags_json, raw_id, content_hash)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(id) DO UPDATE SET
                        title=excluded.title, url=excluded.url, published_at=excluded.published_at,
                        fetched_at=excluded.fetched_at, summary=excluded.summary, content=excluded.content,
                        tags_json=excluded.tags_json, content_hash=excluded.content_hash
                """, (
                    item.id, item.source, item.source_kind, item.title, item.url, item.published_at,
                    item.fetched_at, item.summary, item.content, json.dumps(list(item.tags), ensure_ascii=False),
                    item.raw_id, item.content_hash,
                ))
                if row is None:
                    inserted += 1
                elif row["content_hash"] != item.content_hash:
                    updated += 1
        return {"inserted": inserted, "updated": updated}

    def _to_item(self, row: sqlite3.Row) -> NewsItem:
        return NewsItem(
            source=row["source"], source_kind=row["source_kind"], title=row["title"], url=row["url"],
            published_at=row["published_at"], fetched_at=row["fetched_at"], summary=row["summary"],
            content=row["content"], tags=tuple(json.loads(row["tags_json"] or "[]")),
            raw_id=row["raw_id"], content_hash=row["content_hash"], id=row["id"],
        )

    def recent(self, *, limit: int = 20, source: str = "") -> list[NewsItem]:
        limit = max(1, min(int(limit), 200))
        with self._connect() as conn:
            if source:
                rows = conn.execute(
                    "SELECT * FROM news_items WHERE source = ? ORDER BY COALESCE(published_at, fetched_at) DESC LIMIT ?",
                    (source, limit),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM news_items ORDER BY COALESCE(published_at, fetched_at) DESC LIMIT ?",
                    (limit,),
                ).fetchall()
        return [self._to_item(row) for row in rows]

    def stats(self) -> dict[str, Any]:
        with self._connect() as conn:
            count = conn.execute("SELECT COUNT(*) AS n FROM news_items").fetchone()["n"]
            latest = conn.execute("SELECT MAX(COALESCE(published_at, fetched_at)) AS d FROM news_items").fetchone()["d"]
            sources = [row["source"] for row in conn.execute("SELECT DISTINCT source FROM news_items ORDER BY source").fetchall()]
        return {"count": int(count), "latest": latest, "sources": sources}

    def search(self, query: str, *, limit: int = 20, source: str = "") -> list[NewsItem]:
        needle = clean_text(query)
        if not needle:
            return self.recent(limit=limit, source=source)
        like = f"%{needle}%"
        limit = max(1, min(int(limit), 200))
        sql = """
            SELECT * FROM news_items
            WHERE (title LIKE ? OR summary LIKE ? OR content LIKE ? OR tags_json LIKE ?)
        """
        params: list[Any] = [like, like, like, like]
        if source:
            sql += " AND source = ?"
            params.append(source)
        sql += " ORDER BY COALESCE(published_at, fetched_at) DESC LIMIT ?"
        params.append(limit)
        with self._connect() as conn:
            rows = conn.execute(sql, params).fetchall()
        return [self._to_item(row) for row in rows]


def fetch_and_store(provider: NewsProvider, store: NewsStore, *, limit: int = 20) -> dict[str, Any]:
    items = provider.fetch(limit=limit)
    stats = store.upsert(items)
    return {
        "source": provider.source,
        "fetched": len(items),
        **stats,
        "items": [item.citation() for item in items],
    }


class AkshareStockNewsProvider:
    """东方财富个股新闻适配器（可选依赖 akshare；按需导入，不作为内核必需依赖）。"""

    def __init__(self, symbol: str, *, source_name: str = "东方财富个股新闻", limit: int = 20) -> None:
        self.symbol = str(symbol or "").strip()
        if not self.symbol:
            raise NewsError("akshare 个股新闻需要股票代码")
        self.source = source_name
        self.limit = max(1, min(int(limit), 50))

    def parse(self, records: list[dict[str, Any]], *, fetched_at: str | None = None) -> list[NewsItem]:
        fetched = fetched_at or now_iso()
        items: list[NewsItem] = []
        for row in records:
            if not isinstance(row, dict):
                continue
            title = str(row.get("新闻标题") or "").strip()
            url = str(row.get("新闻链接") or "").strip()
            content = str(row.get("新闻内容") or "").strip()
            if not title or not url:
                continue
            published = str(row.get("发布时间") or "").strip()
            if published and "+" not in published and not published.endswith("Z"):
                published = published.replace(" ", "T") + "+08:00"
            source = clean_text(row.get("文章来源")) or self.source
            tags = tuple(t for t in (str(row.get("关键词") or "").strip(), self.symbol) if t)
            try:
                items.append(NewsItem(
                    source=source,
                    source_kind="akshare_em",
                    title=title,
                    url=url,
                    published_at=published,
                    fetched_at=fetched,
                    summary=clean_text(content, 300),
                    content=content,
                    tags=tags,
                    raw_id=url,
                ))
            except NewsError:
                continue
        return items[: self.limit]

    def fetch(self, limit: int | None = None) -> list[NewsItem]:
        try:
            import akshare as ak  # type: ignore[import-not-found]
        except ImportError as exc:
            raise NewsError("未安装 akshare（可选依赖）；安装后再启用东方财富个股新闻适配器") from exc
        count = max(1, min(int(limit or self.limit), 50))
        try:
            frame = ak.stock_news_em(symbol=self.symbol)
            records = frame.to_dict(orient="records") if hasattr(frame, "to_dict") else list(frame)
        except Exception as exc:  # noqa: BLE001
            raise NewsError(f"akshare 抓取失败：{exc}") from exc
        return self.parse(records)[:count]
