"""Data self-healing: same-caliber primary/backup failover and daily gap reconciliation.

Off by default and configuration-driven: without a ``selfheal`` section in
research.json every hook is a no-op and behavior matches the shipped system.

Two capabilities:

1. Failover — a configured target (dataset + symbol) names a primary source and
   an optional same-caliber backup. Job-level terminal failures on the active
   source (the routed source, else the primary) are counted; after N consecutive
   failures the route is switched to the backup (only when a human has attested
   ``caliber_verified``; cross-caliber switching is never automatic). The route
   change is written to the existing route_events.json with the same schema as
   manual routing.apply, so the existing rollback endpoint reverts it, and the
   triggering request is resubmitted against the backup. Every automatic action
   writes a queryable audit event to selfheal_events.json.

2. Reconciliation — once a day (default 09:30 Asia/Shanghai) each
   reconcile-enabled target compares published coverage against expected dates
   (weekdays up to the publication lag, cross-checked against peer sources so
   exchange holidays do not read as gaps) and submits a backfill through the
   existing planner paths (service.submit with rolling_days). No gap means no
   job, no route change — only a reconcile_check status event.

State (selfheal_state.json) and events (selfheal_events.json) live under the
research store root. The design note with the open decisions is at
pbcio-runtime/quality-20261214/数据自愈_设计说明.md.
"""
from __future__ import annotations

import contextlib
import logging
import re
import uuid
from datetime import date, datetime, timedelta
from datetime import time as dt_time
from typing import Any
from zoneinfo import ZoneInfo

from .store import now_iso, read_json, write_json

logger = logging.getLogger(__name__)

_SHANGHAI = ZoneInfo("Asia/Shanghai")
_EVENTS_FILE = "selfheal_events.json"
_STATE_FILE = "selfheal_state.json"
_EVENT_LIMIT = 500
DEFAULT_FAILURE_THRESHOLD = 3
MAX_FAILURE_THRESHOLD = 10
MAX_TARGETS = 50
DEFAULT_RECONCILE = {"enabled": False, "time": "09:30", "publication_lag_days": 2, "lookback_days": 15}
_TARGET_FIELDS = (
    "dataset", "symbol", "primary", "backup", "caliber_verified", "failover_enabled",
    "reconcile_enabled", "failure_threshold", "publication_lag_days", "lookback_days",
)
_HHMM = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")


# ---------------------------------------------------------------- config


def normalize_section(raw: Any) -> dict:
    """Total, never-raising view of the selfheal section with safe defaults."""
    data = raw if isinstance(raw, dict) else {}
    enabled = data.get("enabled") is True
    threshold = data.get("failure_threshold")
    if isinstance(threshold, bool) or not isinstance(threshold, int) or not 1 <= threshold <= MAX_FAILURE_THRESHOLD:
        threshold = DEFAULT_FAILURE_THRESHOLD
    raw_reconcile = data.get("reconcile") if isinstance(data.get("reconcile"), dict) else {}
    reconcile = {**DEFAULT_RECONCILE, **{key: raw_reconcile[key] for key in DEFAULT_RECONCILE if key in raw_reconcile}}
    if not isinstance(reconcile["enabled"], bool):
        reconcile["enabled"] = DEFAULT_RECONCILE["enabled"]
    if not isinstance(reconcile["time"], str) or not _HHMM.fullmatch(reconcile["time"]):
        reconcile["time"] = DEFAULT_RECONCILE["time"]
    for key, low, high in (("publication_lag_days", 0, 10), ("lookback_days", 3, 90)):
        value = reconcile[key]
        if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
            reconcile[key] = DEFAULT_RECONCILE[key]
    targets = [normalize_target(item) for item in (data.get("targets") or []) if _usable_target(item)]
    return {"enabled": enabled, "failure_threshold": threshold, "reconcile": reconcile, "targets": targets}


def _usable_target(item: Any) -> bool:
    return isinstance(item, dict) and bool(item.get("dataset")) and bool(item.get("symbol")) and bool(item.get("primary"))


def normalize_target(item: dict) -> dict:
    target = {"dataset": str(item["dataset"]), "symbol": str(item["symbol"]), "primary": str(item["primary"]),
              "backup": str(item.get("backup") or ""),
              "caliber_verified": item.get("caliber_verified") is True,
              "failover_enabled": item.get("failover_enabled") is True,
              "reconcile_enabled": item.get("reconcile_enabled") is True,
              "failure_threshold": item.get("failure_threshold"),
              "publication_lag_days": item.get("publication_lag_days"),
              "lookback_days": item.get("lookback_days")}
    for key, low, high in (("failure_threshold", 1, MAX_FAILURE_THRESHOLD),
                           ("publication_lag_days", 0, 10), ("lookback_days", 3, 90)):
        value = target[key]
        if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
            target[key] = None
    return target


def target_key(target: dict) -> str:
    return f"{target['dataset']}:{target['symbol']}"


def active_source(target: dict, config: dict) -> str:
    """Source the pair currently reads/executes on: explicit route first, else primary."""
    return (config.get("routes") or {}).get(target_key(target)) or target["primary"]


def find_target(config: dict, dataset: str, symbol: str) -> dict | None:
    """按 (dataset, symbol) 找自愈目标；未命中返回 None。"""
    for target in (config.get("selfheal") or {}).get("targets", []):
        if target.get("dataset") == dataset and target.get("symbol") == symbol:
            return target
    return None


def read_fallback_source(config: dict, dataset: str, symbol: str, available: list[str]) -> str:
    """读取路由缺失且多源歧义时的只读兜底：用自愈目标的活跃源（显式路由优先，否则主源）。

    只读兜底不改路由：显式路由、路由切换（含 failover）仍按原语义优先。
    """
    target = find_target(config, dataset, symbol)
    if not target:
        return ""
    active = active_source(target, config)
    return active if active in available else ""


def _threshold(section: dict, target: dict) -> int:
    return int(target.get("failure_threshold") or section["failure_threshold"])


def validate_section(values: Any, specs: list[dict]) -> dict:
    """Strict validation for the management setter; raises ValueError with user text."""
    if not isinstance(values, dict):
        raise ValueError("自愈配置须为对象")
    section = normalize_section(values)
    if values.get("enabled") is not None and not isinstance(values.get("enabled"), bool):
        raise ValueError("enabled 须为布尔值")
    raw_targets = values.get("targets") or []
    if not isinstance(raw_targets, list):
        raise ValueError("targets 须为列表")
    if len(raw_targets) > MAX_TARGETS:
        raise ValueError(f"自愈目标最多 {MAX_TARGETS} 条")
    if values.get("failure_threshold") is not None and section["failure_threshold"] != values.get("failure_threshold"):
        raise ValueError(f"failure_threshold 须为 1 至 {MAX_FAILURE_THRESHOLD} 的整数")
    raw_reconcile = values.get("reconcile")
    if raw_reconcile is not None:
        if not isinstance(raw_reconcile, dict):
            raise ValueError("reconcile 须为对象")
        for key, message in (("enabled", "reconcile.enabled 须为布尔值"),
                             ("time", "reconcile.time 须为 HH:MM"),
                             ("publication_lag_days", "reconcile.publication_lag_days 须为 0 至 10 的整数"),
                             ("lookback_days", "reconcile.lookback_days 须为 3 至 90 的整数")):
            if key in raw_reconcile and section["reconcile"][key] != raw_reconcile[key]:
                raise ValueError(message)
    known = {spec["name"]: set(spec.get("datasets", [])) for spec in specs}
    seen = set()
    normalized = []
    for item in raw_targets:
        if not isinstance(item, dict):
            raise ValueError("自愈目标须为对象")
        for field in ("dataset", "symbol", "primary"):
            if not isinstance(item.get(field), str) or not item.get(field, "").strip():
                raise ValueError(f"自愈目标缺少 {field}")
        dataset, symbol, primary = item["dataset"], item["symbol"], item["primary"]
        if len(symbol) > 80:
            raise ValueError("标的代码过长")
        if dataset not in known.get(primary, set()):
            raise ValueError("自愈目标的主源不支持所选数据集")
        backup = item.get("backup") or ""
        if backup:
            if backup == primary:
                raise ValueError("备源不能与主源相同")
            if dataset not in known.get(backup, set()):
                raise ValueError("自愈目标的备源不支持所选数据集")
        if item.get("failover_enabled") is True and not backup:
            raise ValueError("自动切换需要配置备源")
        key = f"{dataset}:{symbol}"
        if key in seen:
            raise ValueError(f"自愈目标重复：{key}")
        seen.add(key)
        normalized.append(normalize_target(item))
    return {"enabled": section["enabled"], "failure_threshold": section["failure_threshold"],
            "reconcile": section["reconcile"], "targets": normalized}


# ---------------------------------------------------------------- events and state


def read_events(service, limit: int = 100) -> list[dict]:
    events = read_json(service.store.root / _EVENTS_FILE, [])
    return events[-limit:]


def _record_event(service, kind: str, **fields) -> dict:
    event = {"id": uuid.uuid4().hex, "at": now_iso(), "kind": kind,
             "dataset": fields.get("dataset", ""), "symbol": fields.get("symbol", "")}
    for key in ("from_source", "to_source", "consecutive_failures", "threshold", "reason",
                "route_event_id", "job_id", "gap", "detail"):
        value = fields.get(key)
        if value is not None and value != "" and value != {}:
            event[key] = value
    with service._lock:
        path = service.store.root / _EVENTS_FILE
        events = read_json(path, [])
        write_json(path, [*events[-(_EVENT_LIMIT - 1):], event], private=True)
    return event


def _load_state(service) -> dict:
    state = read_json(service.store.root / _STATE_FILE, {})
    return state if isinstance(state, dict) else {}


def _save_state(service, state: dict) -> None:
    with service._lock:
        write_json(service.store.root / _STATE_FILE, state, private=True)


def build_status(service) -> dict:
    section = normalize_section(service.config().get("selfheal"))
    state = _load_state(service)
    pairs = state.get("pairs", {})
    config = service.config()
    targets = []
    for target in section["targets"]:
        key = target_key(target)
        entry = pairs.get(key, {})
        targets.append({**{field: target[field] for field in _TARGET_FIELDS},
                        "active_source": active_source(target, config),
                        "consecutive_failures": entry.get("consecutive_failures", 0),
                        "last_failure_at": entry.get("last_failure_at"),
                        "last_error": entry.get("last_error")})
    return {"config": {"enabled": section["enabled"], "failure_threshold": section["failure_threshold"],
                       "reconcile": section["reconcile"]},
            "targets": targets, "last_reconcile_date": state.get("last_reconcile_date")}


# ---------------------------------------------------------------- failover


def on_job_outcome(service, job: dict) -> None:
    """Failover state machine; wired to ResearchJobs on_finish (terminal outcomes)."""
    section = normalize_section(service.config().get("selfheal"))
    if not section["enabled"] or not section["targets"]:
        return
    if job.get("status") not in {"failed", "succeeded", "partial"}:
        return
    request = job.get("request") or {}
    params = request.get("params") or {}
    symbol = params.get("symbol")
    if not isinstance(symbol, str) or not symbol.strip() or params.get("symbols") or params.get("all_symbols"):
        return
    dataset = str(request.get("dataset") or "")
    source = str(request.get("source") or "")
    target = next((item for item in section["targets"]
                   if item["dataset"] == dataset and item["symbol"] == symbol), None)
    if target is None:
        return
    with service._lock:
        config = service.config()
        active = active_source(target, config)
        if source != active:
            return
        key = target_key(target)
        state = _load_state(service)
        entry = state.setdefault("pairs", {}).setdefault(key, {"consecutive_failures": 0})
        threshold = _threshold(section, target)
        if job["status"] != "failed":
            prior = int(entry.get("consecutive_failures") or 0)
            if prior:
                entry["consecutive_failures"] = 0
                entry["last_success_at"] = now_iso()
                _save_state(service, state)
                _record_event(service, "failover_recovered", dataset=dataset, symbol=symbol,
                              from_source=source, consecutive_failures=prior, threshold=threshold,
                              job_id=job.get("id"), reason=f"{source} 恢复成功，失败计数清零")
            return
        entry["consecutive_failures"] = int(entry.get("consecutive_failures") or 0) + 1
        entry["last_failure_at"] = now_iso()
        entry["last_error"] = str(job.get("error") or "")[:200]
        count = int(entry["consecutive_failures"])
        if count < threshold:
            _save_state(service, state)
            return
        entry["consecutive_failures"] = 0
        _save_state(service, state)
        if active != target["primary"]:
            _record_event(service, "failover_backup_exhausted", dataset=dataset, symbol=symbol,
                          from_source=source, consecutive_failures=count, threshold=threshold,
                          job_id=job.get("id"),
                          reason=f"备源 {source} 连续 {count} 次任务失败，已停止自动动作，请人工处理")
            return
        if not (target.get("failover_enabled") and target.get("caliber_verified")):
            reasons = []
            if not target.get("caliber_verified"):
                reasons.append("口径未人工确认")
            if not target.get("failover_enabled"):
                reasons.append("该目标未启用自动切换")
            _record_event(service, "failover_blocked", dataset=dataset, symbol=symbol,
                          from_source=source, consecutive_failures=count, threshold=threshold,
                          job_id=job.get("id"),
                          reason="；".join(reasons) + f"，{count} 次失败未自动切换")
            return
        _switch_to_backup(service, config, target, job, consecutive_failures=count, threshold=threshold)


def _ensure_symbol_update_plan(config: dict, *, dataset: str, symbol: str, source: str) -> dict | None:
    """Mirror routing.apply's update-plan rule for a symbol-level source switch."""
    exact_plan = any(plan.get("enabled") and plan.get("request", {}).get("source") == source
                     and plan["request"].get("dataset") == dataset
                     and plan["request"].get("params", {}).get("symbol") == symbol
                     for plan in config["schedules"])
    if exact_plan or len(config["schedules"]) >= 100:
        return None
    plan = {"id": "selfheal-" + uuid.uuid4().hex, "name": "备源更新 " + f"{dataset}:{symbol}",
            "enabled": True, "interval_minutes": 1440,
            "priority": 2 if symbol.endswith(".US") else 0,
            "request": {"source": source, "dataset": dataset, "params": {"symbol": symbol, "rolling_days": 7}}}
    config["schedules"].append(plan)
    return plan


def _switch_to_backup(service, config: dict, target: dict, job: dict, *,
                      consecutive_failures: int, threshold: int) -> None:
    dataset, symbol = target["dataset"], target["symbol"]
    key = target_key(target)
    backup = target.get("backup")
    if not backup:
        _record_event(service, "failover_blocked", dataset=dataset, symbol=symbol,
                      from_source=target["primary"], consecutive_failures=consecutive_failures,
                      threshold=threshold, job_id=job.get("id"), reason="该目标未配置备源，未自动切换")
        return
    previous_route = config["routes"].get(key)
    created_plan = _ensure_symbol_update_plan(config, dataset=dataset, symbol=symbol, source=backup)
    config["routes"][key] = backup
    route_event = {"id": uuid.uuid4().hex, "changed_at": now_iso(), "key": key,
                   "previous_route": previous_route, "previous_source": target["primary"],
                   "source": backup, "first_date": None, "last_date": None, "changes": {},
                   "status": "applied",
                   "created_schedule_id": created_plan["id"] if created_plan else None,
                   "trigger": "auto_failover"}
    path = service.store.root / "route_events.json"
    events = read_json(path, [])
    write_json(path, [*events[-199:], route_event], private=True)
    write_json(service.config_path, config, private=True)
    resubmit_id = None
    request = dict(job.get("request") or {})
    request["source"] = backup
    try:
        submitted = service.jobs.submit(request, priority=int(job.get("priority") or 1))
        resubmit_id = submitted.get("id")
    except Exception:
        logger.exception("PBCIO 自愈切换后补跑提交失败 (%s)", key)
    _record_event(service, "failover_switched", dataset=dataset, symbol=symbol,
                  from_source=target["primary"], to_source=backup,
                  consecutive_failures=consecutive_failures, threshold=threshold,
                  route_event_id=route_event["id"], job_id=resubmit_id or job.get("id"),
                  detail={"resubmitted": resubmit_id is not None,
                          "created_schedule_id": created_plan["id"] if created_plan else None},
                  reason=f"{target['primary']} 连续 {consecutive_failures} 次任务失败，已切换备源 {backup} 并补跑")


# ---------------------------------------------------------------- reconciliation


def maybe_run_reconcile(service, now: datetime | None = None) -> dict | None:
    """Daily timing gate for run_reconcile; called from the maintenance tick."""
    section = normalize_section(service.config().get("selfheal"))
    if not section["enabled"] or not section["reconcile"]["enabled"]:
        return None
    if not any(target.get("reconcile_enabled") for target in section["targets"]):
        return None
    local = _as_local(now)
    match = _HHMM.fullmatch(section["reconcile"]["time"])
    due = dt_time(int(match.group(1)), int(match.group(2))) if match else dt_time(9, 30)
    if (local.hour, local.minute) < (due.hour, due.minute):
        return None
    today = local.date().isoformat()
    with service._lock:
        state = _load_state(service)
        if state.get("last_reconcile_date") == today:
            return None
        state["last_reconcile_date"] = today
        _save_state(service, state)
    try:
        return run_reconcile(service, now=local)
    except Exception as exc:
        logger.exception("PBCIO 每日对账失败")
        with contextlib.suppress(Exception):
            _record_event(service, "reconcile_error", reason=f"每日对账失败（{type(exc).__name__}）")
        return None


def _as_local(now: datetime | date | None) -> datetime:
    if now is None:
        return datetime.now(_SHANGHAI)
    if isinstance(now, datetime):
        return (now if now.tzinfo else now.replace(tzinfo=_SHANGHAI)).astimezone(_SHANGHAI)
    return datetime.combine(now, dt_time(12), tzinfo=_SHANGHAI)


def run_reconcile(service, now: datetime | None = None) -> dict:
    """Compare coverage against expected dates; submit backfills through existing planners."""
    section = normalize_section(service.config().get("selfheal"))
    local = _as_local(now)
    results = {"checked": [], "gaps": [], "submitted": [], "errors": []}
    config = service.config()
    for target in section["targets"]:
        if not target.get("reconcile_enabled"):
            continue
        dataset, symbol = target["dataset"], target["symbol"]
        source = active_source(target, config)
        try:
            gap = detect_gap(service, target, source, section, local)
        except Exception as exc:
            logger.exception("PBCIO 对账检查失败 (%s:%s)", dataset, symbol)
            results["errors"].append({"key": target_key(target), "error": type(exc).__name__})
            _record_event(service, "reconcile_error", dataset=dataset, symbol=symbol, from_source=source,
                          reason=f"对账检查失败（{type(exc).__name__}）")
            continue
        results["checked"].append(target_key(target))
        if not gap:
            continue
        results["gaps"].append(gap)
        try:
            submitted = service.submit(source, dataset, {"symbol": symbol, "rolling_days": gap["rolling_days"]})
            job_id = (submitted.get("job") or {}).get("id")
            results["submitted"].append(job_id)
            _record_event(service, "reconcile_backfill_submitted", dataset=dataset, symbol=symbol,
                          from_source=source, job_id=job_id,
                          gap={"missing_dates": gap["missing_dates"], "last_published": gap["last_published"],
                               "expected_last": gap["expected_last"]},
                          reason=f"对账发现 {len(gap['missing_dates'])} 个缺口日期，已提交补数")
        except ValueError as exc:
            results["errors"].append({"key": target_key(target), "error": str(exc)})
            _record_event(service, "reconcile_error", dataset=dataset, symbol=symbol, from_source=source,
                          gap={"missing_dates": gap["missing_dates"], "last_published": gap["last_published"],
                               "expected_last": gap["expected_last"]},
                          reason=f"补数提交失败：{exc}")
    _record_event(service, "reconcile_check",
                  detail={"checked": len(results["checked"]), "gaps": len(results["gaps"]),
                          "submitted": len(results["submitted"]), "errors": len(results["errors"])},
                  reason="每日对账完成")
    return results


def detect_gap(service, target: dict, source: str, section: dict, now: datetime) -> dict | None:
    """Expected = weekdays up to the publication lag, proven by peer sources when available."""
    dataset, symbol = target["dataset"], target["symbol"]
    reconcile = section["reconcile"]
    lag = int(target.get("publication_lag_days") if target.get("publication_lag_days") is not None
              else reconcile["publication_lag_days"])
    lookback = int(target.get("lookback_days") if target.get("lookback_days") is not None
                   else reconcile["lookback_days"])
    cutoff = now.date() - timedelta(days=lag)
    window_start = cutoff - timedelta(days=lookback)
    expected = _weekdays(window_start, cutoff)
    published = _published_dates(service, dataset, symbol, source, window_start, cutoff)
    missing = [day for day in expected if day not in published]
    if not missing:
        return None
    peers = set()
    for peer in _peer_sources(service, dataset, symbol):
        if peer != source:
            peers |= _published_dates(service, dataset, symbol, peer, window_start, cutoff)
    if peers:
        # 休市/未发布日没有任何源有数据 → 不算缺口；有源发布过才是真缺口。
        missing = [day for day in missing if day in peers]
    if not missing:
        return None
    earliest = date.fromisoformat(min(missing))
    rolling = min((now.date() - earliest).days + 7, 366)
    return {"dataset": dataset, "symbol": symbol, "source": source, "missing_dates": missing,
            "last_published": max(published) if published else None,
            "expected_last": cutoff.isoformat(), "rolling_days": max(rolling, 1)}


def _weekdays(start: date, end: date) -> list[str]:
    days = []
    day = start
    while day <= end:
        if day.weekday() < 5:
            days.append(day.isoformat())
        day += timedelta(days=1)
    return days


def _published_dates(service, dataset: str, symbol: str, source: str, start: date, end: date) -> set[str]:
    rows = service.observations(dataset, symbol, source=source,
                                start=start.isoformat(), end=end.isoformat(), limit=2000)["rows"]
    return {row["date"] for row in rows if isinstance(row.get("date"), str)}


def _peer_sources(service, dataset: str, symbol: str) -> list[str]:
    providers = service.store.manifest()["datasets"].get(dataset, {})
    return [name for name, entries in providers.items() if symbol in entries]


# ---------------------------------------------------------------- management setter


def set_config(service, values: Any) -> dict:
    section = validate_section(values, service.source_specs())
    with service._lock:
        config = service.config()
        config["selfheal"] = section
        write_json(service.config_path, config, private=True)
    _record_event(service, "config_updated",
                  detail={"enabled": section["enabled"], "failure_threshold": section["failure_threshold"],
                          "reconcile_enabled": section["reconcile"]["enabled"],
                          "targets": len(section["targets"])},
                  reason="自愈配置已更新")
    return {"selfheal": section}
