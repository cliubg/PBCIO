"""Read-only import of the local fund snapshot database (user's Wind + Tushare pipeline).

The snapshot is produced outside this application. This provider never writes the
source files, never derives missing values, and keeps every source row it reads,
including rows whose observation date the source left blank.
"""

from __future__ import annotations

import sqlite3
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .base import FetchResult, ResearchProvider, SourceError, iso_date

DEFAULT_DB_PATH = "~/Downloads/fund.db"

# dataset -> (table, observation-date column, stable record-id template or None)
_TABLES: dict[str, tuple[str, str, str | None]] = {
    "fund_perf": ("fund_perf", "end", "fund_perf:{code}:{window}"),
    "fund_size": ("fund_size", "asof", None),
    "etf": ("etf", "snapshot", "etf:{code}"),
    "etf_snapshot": ("etf_snapshot", "snap", None),
    "fund_style": ("fund_style", "date", None),
    "fund_timing": ("fund_timing", "end", "fund_timing:{code}"),
}

_NOTES: dict[str, str] = {
    "fund_perf": "每只基金每个业绩窗口一条记录，end 为窗口截止日；区间回报含分红再投口径与不复投口径不可混比，风险指标基准为万得全A（881001.WI）",
    "fund_size": "规模与份额按 asof 观察日（季频）；asof 无效的源行原样保留但 date 为空，不补造日期",
    "etf": "每只 ETF 一条当前档案，date 为源快照日 snapshot；ret_* 为源口径区间回报",
    "etf_snapshot": "ETF 规模与近 1 年收益快照，按 snap + code 一条记录",
    "fund_style": "风格暴露 lv/lg/sv/sg/bond/r2，date 为源观察日（季频）",
    "fund_timing": "每只基金一条择时指标，end 为窗口截止日，cycle 为调仓频率",
}


class LocalFundDbProvider(ResearchProvider):
    """只读打开本机 fund.db，按数据集导出真实行，不做任何补造或推断。"""

    name = "local-funddb"
    datasets = tuple(_TABLES)
    minimum_interval = 0.0

    def _db_path(self) -> Path:
        configured = str(self.config.get("db_path") or DEFAULT_DB_PATH).strip()
        return Path(configured).expanduser()

    def fetch(self, dataset: str, params: dict[str, Any] | None = None) -> FetchResult:
        params = dict(params or {})
        if dataset not in _TABLES:
            raise SourceError(self.name, "unsupported", "本机快照仅提供 fund_perf、fund_size、etf、etf_snapshot、fund_style、fund_timing")
        table, date_column, record_template = _TABLES[dataset]
        path = self._db_path()
        if not path.is_file():
            raise SourceError(self.name, "configuration", f"本机快照文件不存在：{path}")

        clauses: list[str] = []
        args: list[Any] = []
        raw_symbols = params.get("symbols") or ([params.get("symbol")] if params.get("symbol") else [])
        symbols = [str(value) for value in raw_symbols if value]
        if symbols:
            clauses.append(f"code IN ({','.join('?' for _ in symbols)})")
            args.extend(symbols)
        for key, operator in (("start_date", ">="), ("end_date", "<=")):
            if params.get(key):
                iso_date(params[key])  # reject malformed windows before touching the file
                clauses.append(f"{date_column} {operator} ?")
                args.append(str(params[key]))
        sql = f"SELECT * FROM {table}"
        if clauses:
            sql += " WHERE " + " AND ".join(clauses)
        limit = params.get("limit")
        if limit is not None:
            try:
                limit = int(limit)
            except (TypeError, ValueError) as exc:
                raise SourceError(self.name, "input", "limit 必须是整数") from exc
            if limit < 1:
                raise SourceError(self.name, "input", "limit 必须为正整数")
            sql += " LIMIT ?"
            args.append(limit)

        try:
            connection = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=10)
            connection.row_factory = sqlite3.Row
            with connection:
                records = [dict(row) for row in connection.execute(sql, args).fetchall()]
        except sqlite3.Error as exc:
            raise SourceError(self.name, "upstream", f"读取本机快照失败：{exc}") from exc
        finally:
            try:
                connection.close()
            except Exception:  # pragma: no cover - connection may never have opened
                pass

        rows: list[dict[str, Any]] = []
        undated = 0
        for record in records:
            code = str(record.pop("code", "") or "")
            if not code:
                continue
            try:
                stamp = iso_date(record.get(date_column))
            except ValueError:
                stamp = None
            if stamp is None:
                # Keep the source row untouched; an observation date is never invented.
                undated += 1
            row: dict[str, Any] = {"symbol": code, "date": stamp or "", **record}
            if record_template:
                row["record_id"] = record_template.format(code=code, window=record.get("window", ""))
            rows.append(row)
        if not rows:
            raise SourceError(self.name, "empty", "本机快照在所选范围内没有可导入记录，保留上次有效发布")

        snapshot_updates = sorted(str(value) for value in (row.get("updated_at") for row in rows) if value)
        metadata: dict[str, Any] = {
            "provenance": "用户本地快照管道（Wind 终端导出 + Tushare 补跑混合，口径以源文件为准）",
            "license": "Wind 许可限制：本机研究自用，勿外传",
            "dataset_note": _NOTES[dataset],
            "snapshot_file": path.name,
            "snapshot_file_mtime": datetime.fromtimestamp(path.stat().st_mtime, UTC).isoformat(),
            "rows_read": len(rows),
            "undated_rows": undated,
            # 单分区发布：全量导入重建分区，带过滤的增量导入按记录身份合并。
            "single_partition": True,
        }
        if snapshot_updates:
            metadata["snapshot_updated_at"] = snapshot_updates[-1]
        xlsx = str(self.config.get("xlsx_path") or "").strip()
        if xlsx:
            xlsx_path = Path(xlsx).expanduser()
            if xlsx_path.is_file():
                metadata["xlsx_reference"] = {
                    "file": xlsx_path.name,
                    "mtime": datetime.fromtimestamp(xlsx_path.stat().st_mtime, UTC).isoformat(),
                }
        filtered = bool(symbols or params.get("start_date") or params.get("end_date") or limit is not None)
        if filtered:
            metadata["incremental"] = True
        else:
            metadata["replace_entities"] = True
        return self.result(rows, **metadata)
