"""按自然日累计各源上游 API 调用次数，为前端 QuotaBlock 提供真数据（task-44）。

计量点挂在 provider 的统一出站咽喉（base.request / ifind_http._post），
状态落 user_data/pbcio/api_usage.json；跨自然日清零，进程重启后同日计数不丢。
计量是旁路：任何计量异常都不允许打断取数。
"""
from __future__ import annotations

import threading
from collections.abc import Callable
from datetime import date
from pathlib import Path
from typing import Any

from .store import read_json, write_json


class ApiUsageTracker:
    """按自然日、按来源累计上游出站调用次数。"""

    def __init__(self, data_dir: Path, *, today: Callable[[], date] | None = None) -> None:
        self._path = Path(data_dir) / "user_data" / "pbcio" / "api_usage.json"
        self._today = today or date.today
        self._lock = threading.Lock()
        self._date = self._today()
        self._counts: dict[str, int] = {}
        self._load()

    def _load(self) -> None:
        try:
            data = read_json(self._path, {})
        except (OSError, ValueError, TypeError):
            data = {}
        counts = data.get("counts") if isinstance(data, dict) else None
        if isinstance(counts, dict) and data.get("date") == self._date.isoformat():
            self._counts = {
                str(source): int(value)
                for source, value in counts.items()
                if isinstance(value, int) and not isinstance(value, bool) and value > 0
            }
        else:
            # 跨日重启：昨天的计数不带入今天。
            self._counts = {}

    def _rollover(self) -> None:
        today = self._today()
        if today != self._date:
            self._date = today
            self._counts = {}

    def record(self, source: str) -> None:
        """记录一次上游出站调用并立即落盘（原子写，与 manifest 写同机制）。"""
        with self._lock:
            self._rollover()
            self._counts[source] = self._counts.get(source, 0) + 1
            write_json(
                self._path,
                {"date": self._date.isoformat(), "counts": dict(self._counts)},
                private=True,
            )

    def snapshot(self) -> dict[str, Any]:
        """只读当前计数；跨日时返回清零后的当日视图。"""
        with self._lock:
            self._rollover()
            return {"date": self._date.isoformat(), "counts": dict(self._counts)}
