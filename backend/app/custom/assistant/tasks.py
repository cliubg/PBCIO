"""PBCIO 本地研究任务存储，原子写入 data/user_data/research_tasks.json。"""
from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from app.services.fs_utils import atomic_write_text

MAX_TASKS = 100
_FILENAME = "research_tasks.json"
_ALLOWED = {
    "title", "goal", "page_id", "method", "method_version", "params", "data_cutoff",
    "snapshot_ref", "result_summary", "conclusion", "status", "decisions",
}


def _path(data_dir: Path | str) -> Path:
    p = Path(data_dir) / "user_data" / _FILENAME
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _read(data_dir: Path | str) -> list[dict[str, Any]]:
    path = _path(data_dir)
    if not path.exists():
        return []
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        raise ValueError("研究任务文件损坏，未读取也未覆盖") from exc
    if isinstance(raw, dict):
        raw = raw.get("tasks")
    if not isinstance(raw, list):
        raise ValueError("研究任务文件格式无效")
    return [item for item in raw if isinstance(item, dict) and isinstance(item.get("id"), str)]


def _write(data_dir: Path | str, tasks: list[dict[str, Any]]) -> None:
    path = _path(data_dir)
    payload = {"schema_version": 1, "tasks": tasks[:MAX_TASKS]}
    atomic_write_text(path, json.dumps(payload, ensure_ascii=False, indent=2))


def _clean(payload: dict[str, Any], *, partial: bool = False) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise ValueError("任务参数必须是对象")
    out = {k: v for k, v in payload.items() if k in _ALLOWED and v is not None}
    if partial:
        return out
    title = str(out.get("title") or "").strip()
    if not title:
        raise ValueError("研究任务必须有标题")
    out["title"] = title[:200]
    out["goal"] = str(out.get("goal") or "").strip()[:2000]
    out.setdefault("status", "active")
    out.setdefault("params", {})
    out.setdefault("decisions", [])
    return out


def list_tasks(data_dir: Path | str) -> dict[str, Any]:
    try:
        tasks = _read(data_dir)
    except ValueError:
        tasks = []
    tasks.sort(key=lambda item: str(item.get("updated_at") or ""), reverse=True)
    return {"tasks": tasks}


def get_task(data_dir: Path | str, task_id: str) -> dict[str, Any]:
    tid = str(task_id or "").strip()
    for item in _read(data_dir):
        if item.get("id") == tid:
            return {"task": item}
    raise ValueError(f"未找到研究任务 {tid}")


def create_task(data_dir: Path | str, payload: dict[str, Any]) -> dict[str, Any]:
    tasks = _read(data_dir)
    item = _clean(payload)
    now = _now()
    item.update({
        "id": f"task-{datetime.now(timezone.utc).strftime('%Y%m%d-%H%M%S')}-{uuid.uuid4().hex[:6]}",
        "created_at": now,
        "updated_at": now,
    })
    tasks.insert(0, item)
    _write(data_dir, tasks)
    return {"task": item, "ok": True}


def update_task(data_dir: Path | str, task_id: str, patch: dict[str, Any]) -> dict[str, Any]:
    tasks = _read(data_dir)
    tid = str(task_id or "").strip()
    for index, item in enumerate(tasks):
        if item.get("id") != tid:
            continue
        clean = _clean(patch, partial=True)
        if "title" in clean:
            clean["title"] = str(clean["title"]).strip()[:200] or item.get("title")
        if "decisions" in clean and not isinstance(clean["decisions"], list):
            raise ValueError("decisions 必须是列表")
        item = {**item, **clean, "updated_at": _now()}
        tasks[index] = item
        _write(data_dir, tasks)
        return {"task": item, "ok": True}
    raise ValueError(f"未找到研究任务 {tid}")


def record_decision(
    data_dir: Path | str,
    task_id: str,
    note: str,
    fields: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """在任务上追加一条决策记录并更新结论字段，一次读写完成。"""
    tasks = _read(data_dir)
    tid = str(task_id or "").strip()
    text = str(note or "").strip()
    if not text:
        raise ValueError("决策记录不能为空")
    allowed_fields = {
        k: v for k, v in (fields or {}).items()
        if k in _ALLOWED and k not in {"id", "created_at", "updated_at", "decisions", "status"}
    }
    for index, item in enumerate(tasks):
        if item.get("id") != tid:
            continue
        clean = _clean(allowed_fields, partial=True)
        if "title" in clean:
            clean["title"] = str(clean["title"]).strip()[:200] or item.get("title")
        if "params" in clean and not isinstance(clean["params"], dict):
            raise ValueError("params 必须是对象")
        decisions = list(item.get("decisions") or [])
        decisions.append({"note": text, "created_at": _now()})
        patch = {**clean, "decisions": decisions, "status": "saved", "updated_at": _now()}
        if not clean.get("conclusion") and not item.get("conclusion"):
            patch["conclusion"] = text
        item = {**item, **patch}
        tasks[index] = item
        _write(data_dir, tasks)
        return {"task": item, "ok": True}
    raise ValueError(f"未找到研究任务 {tid}")
