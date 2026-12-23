"""分析框架版本管理：反馈可改分析层，确认后生效，可回滚；底层方法与口径锁死。

- 分析框架层允许改维度、权重、规则、叙事结构和关注条件；
- 底层数据与方法口径登记为不可变基线，只能新建版本，不能被建议或确认悄悄覆盖。
"""
from __future__ import annotations

import json
import sqlite3
import uuid
from pathlib import Path
from typing import Any

from .news import NewsError, now_iso

ALLOWED_SPEC_KEYS = frozenset({
    "dimensions",
    "weights",
    "rules",
    "narrative_structure",
    "watch_conditions",
    "notes",
})
PROTECTED_KEYS = frozenset({
    "baseline",
    "baseline_method",
    "baseline_version",
    "data_caliber",
    "scoring_formula",
    "backtest_rules",
    "raw_method",
    "weights_source",
})


class FrameworkError(NewsError):
    """分析框架校验或状态错误。"""


def validate_spec(spec: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(spec, dict):
        raise FrameworkError("分析框架必须是对象")
    blocked = sorted(PROTECTED_KEYS & set(spec))
    if blocked:
        raise FrameworkError(f"底层数据与方法口径不允许通过反馈修改：{', '.join(blocked)}")
    unknown = sorted(set(spec) - ALLOWED_SPEC_KEYS)
    if unknown:
        raise FrameworkError(f"分析框架包含未允许字段：{', '.join(unknown)}")
    out = dict(spec)
    if "weights" in out:
        weights = out["weights"]
        if not isinstance(weights, dict) or not weights:
            raise FrameworkError("weights 必须是非空对象")
        cleaned: dict[str, float] = {}
        for key, value in weights.items():
            if not isinstance(key, str) or not key.strip():
                raise FrameworkError("weights 的键必须是维度名称")
            if isinstance(value, bool) or not isinstance(value, (int, float)):
                raise FrameworkError(f"权重 {key} 必须是数字")
            if value < 0:
                raise FrameworkError(f"权重 {key} 不能为负")
            cleaned[key] = float(value)
        if sum(cleaned.values()) <= 0:
            raise FrameworkError("权重总和必须大于 0")
        out["weights"] = cleaned
    for key in ("dimensions", "rules", "narrative_structure", "watch_conditions"):
        if key in out:
            value = out[key]
            if not isinstance(value, list):
                raise FrameworkError(f"{key} 必须是列表")
    if "notes" in out and not isinstance(out["notes"], str):
        raise FrameworkError("notes 必须是文本")
    return out


class FrameworkStore:
    """SQLite 版本库：基线不可变，分析框架按草稿、生效、历史版本管理。"""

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
                CREATE TABLE IF NOT EXISTS method_baselines (
                    method_id TEXT NOT NULL,
                    version TEXT NOT NULL,
                    definition_json TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    PRIMARY KEY (method_id, version)
                )
            """)
            conn.execute("""
                CREATE TABLE IF NOT EXISTS analysis_frameworks (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    version INTEGER NOT NULL,
                    status TEXT NOT NULL,
                    baseline_method TEXT NOT NULL,
                    baseline_version TEXT NOT NULL,
                    spec_json TEXT NOT NULL,
                    parent_version INTEGER,
                    change_note TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    confirmed_at TEXT
                )
            """)
            conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS uq_framework_version ON analysis_frameworks(name, version)")

    def register_baseline(self, method_id: str, version: str, definition: dict[str, Any]) -> dict[str, Any]:
        if not method_id.strip() or not version.strip() or not isinstance(definition, dict):
            raise FrameworkError("基线需要 method_id、version 和定义对象")
        payload = json.dumps(definition, ensure_ascii=False, sort_keys=True)
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM method_baselines WHERE method_id = ? AND version = ?",
                (method_id.strip(), version.strip()),
            ).fetchone()
            if row is not None:
                if row["definition_json"] != payload:
                    raise FrameworkError("同一方法版本不允许改写基线定义，请登记新版本")
                return self._baseline_dict(row)
            conn.execute(
                "INSERT INTO method_baselines (method_id, version, definition_json, created_at) VALUES (?, ?, ?, ?)",
                (method_id.strip(), version.strip(), payload, now_iso()),
            )
            row = conn.execute(
                "SELECT * FROM method_baselines WHERE method_id = ? AND version = ?",
                (method_id.strip(), version.strip()),
            ).fetchone()
        return self._baseline_dict(row)

    def _baseline_dict(self, row: sqlite3.Row) -> dict[str, Any]:
        return {
            "method_id": row["method_id"],
            "version": row["version"],
            "definition": json.loads(row["definition_json"]),
            "created_at": row["created_at"],
        }

    def get_baseline(self, method_id: str, version: str) -> dict[str, Any]:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM method_baselines WHERE method_id = ? AND version = ?",
                (method_id, version),
            ).fetchone()
        if row is None:
            raise FrameworkError(f"未登记方法基线 {method_id} {version}")
        return self._baseline_dict(row)

    def _row_dict(self, row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "name": row["name"],
            "version": row["version"],
            "status": row["status"],
            "baseline_method": row["baseline_method"],
            "baseline_version": row["baseline_version"],
            "spec": json.loads(row["spec_json"]),
            "parent_version": row["parent_version"],
            "change_note": row["change_note"],
            "created_at": row["created_at"],
            "confirmed_at": row["confirmed_at"],
        }

    def _latest_version(self, conn: sqlite3.Connection, name: str) -> int:
        row = conn.execute("SELECT MAX(version) AS v FROM analysis_frameworks WHERE name = ?", (name,)).fetchone()
        return int(row["v"] or 0)

    def initialize(self, name: str, baseline_method: str, baseline_version: str,
                   spec: dict[str, Any], *, note: str = "初始版本") -> dict[str, Any]:
        clean = validate_spec(spec)
        self.get_baseline(baseline_method, baseline_version)
        with self._connect() as conn:
            active = conn.execute(
                "SELECT * FROM analysis_frameworks WHERE name = ? AND status = 'active'", (name,)
            ).fetchone()
            if active is not None:
                return self._row_dict(active)
            now = now_iso()
            record_id = uuid.uuid4().hex
            conn.execute("""
                INSERT INTO analysis_frameworks
                (id, name, version, status, baseline_method, baseline_version, spec_json, parent_version, change_note, created_at, confirmed_at)
                VALUES (?, ?, 1, 'active', ?, ?, ?, NULL, ?, ?, ?)
            """, (record_id, name, baseline_method, baseline_version, json.dumps(clean, ensure_ascii=False), note, now, now))
            row = conn.execute("SELECT * FROM analysis_frameworks WHERE id = ?", (record_id,)).fetchone()
        return self._row_dict(row)

    def active_frameworks(self) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute("SELECT * FROM analysis_frameworks WHERE status = 'active' ORDER BY name").fetchall()
        return [self._row_dict(row) for row in rows]

    def active(self, name: str) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM analysis_frameworks WHERE name = ? AND status = 'active'", (name,)
            ).fetchone()
        return self._row_dict(row) if row else None

    def versions(self, name: str) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM analysis_frameworks WHERE name = ? ORDER BY version ASC", (name,)
            ).fetchall()
        return [self._row_dict(row) for row in rows]

    def get_version(self, version_id: str) -> dict[str, Any]:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM analysis_frameworks WHERE id = ?", (version_id,)).fetchone()
        if row is None:
            raise FrameworkError("未找到指定框架版本")
        return self._row_dict(row)

    def propose(self, name: str, changes: dict[str, Any], *, note: str = "") -> dict[str, Any]:
        active = self.active(name)
        if active is None:
            raise FrameworkError(f"分析框架 {name} 尚未初始化")
        if not isinstance(changes, dict) or not changes:
            raise FrameworkError("反馈改动不能为空")
        blocked = sorted(PROTECTED_KEYS & set(changes))
        if blocked:
            raise FrameworkError(f"底层数据与方法口径不允许通过反馈修改：{', '.join(blocked)}")
        merged = validate_spec({**active["spec"], **changes})
        with self._connect() as conn:
            version = self._latest_version(conn, name) + 1
            record_id = uuid.uuid4().hex
            conn.execute("""
                INSERT INTO analysis_frameworks
                (id, name, version, status, baseline_method, baseline_version, spec_json, parent_version, change_note, created_at, confirmed_at)
                VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, NULL)
            """, (
                record_id, name, version, active["baseline_method"], active["baseline_version"],
                json.dumps(merged, ensure_ascii=False), active["version"], str(note or "").strip(), now_iso(),
            ))
            row = conn.execute("SELECT * FROM analysis_frameworks WHERE id = ?", (record_id,)).fetchone()
        return self._row_dict(row)

    def confirm(self, version_id: str) -> dict[str, Any]:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM analysis_frameworks WHERE id = ?", (version_id,)).fetchone()
            if row is None:
                raise FrameworkError("未找到指定框架版本")
            if row["status"] != "draft":
                raise FrameworkError("只有草稿版本可以确认生效")
            now = now_iso()
            conn.execute("UPDATE analysis_frameworks SET status = 'archived' WHERE name = ? AND status = 'active'", (row["name"],))
            conn.execute(
                "UPDATE analysis_frameworks SET status = 'active', confirmed_at = ? WHERE id = ?", (now, version_id)
            )
            updated = conn.execute("SELECT * FROM analysis_frameworks WHERE id = ?", (version_id,)).fetchone()
        return self._row_dict(updated)

    def rollback(self, name: str, target_version: int, *, note: str = "") -> dict[str, Any]:
        with self._connect() as conn:
            target = conn.execute(
                "SELECT * FROM analysis_frameworks WHERE name = ? AND version = ?", (name, int(target_version))
            ).fetchone()
            if target is None:
                raise FrameworkError(f"未找到 {name} 第 {target_version} 版")
            next_version = self._latest_version(conn, name) + 1
            record_id = uuid.uuid4().hex
            now = now_iso()
            conn.execute("UPDATE analysis_frameworks SET status = 'archived' WHERE name = ? AND status = 'active'", (name,))
            conn.execute("""
                INSERT INTO analysis_frameworks
                (id, name, version, status, baseline_method, baseline_version, spec_json, parent_version, change_note, created_at, confirmed_at)
                VALUES (?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?)
            """, (
                record_id, name, next_version, target["baseline_method"], target["baseline_version"],
                target["spec_json"], int(target_version),
                str(note or f"回滚到第 {target_version} 版"), now, now,
            ))
            row = conn.execute("SELECT * FROM analysis_frameworks WHERE id = ?", (record_id,)).fetchone()
        return self._row_dict(row)
