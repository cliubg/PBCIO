"""资产罗盘只读快照服务：页面与 AI 助手共用的方法和数据口径。"""
from __future__ import annotations

import json
import os
from functools import lru_cache
from pathlib import Path
from typing import Any

METHOD_ID = "asset_compass"
METHOD_VERSION = "asset_compass_v2_median"
_DISPLAY = {"核心美债": "美债"}
_QUAD_NAME = {"M1": "高胜率高赔率", "M2": "高胜率低赔率", "M3": "低胜率高赔率", "M4": "低胜率低赔率"}
_QUAD_ACTION = {"M1": "重点持有、超配", "M2": "趋势跟随、持有", "M3": "左侧布局、建仓", "M4": "风险规避、减仓"}


def _data_path() -> Path:
    env = os.environ.get("PBCIO_COMPASS_DATA", "").strip()
    if env:
        return Path(env)
    return Path(__file__).with_name("compass_data.json")


@lru_cache(maxsize=1)
def _load() -> dict[str, Any]:
    path = _data_path()
    if not path.exists():
        raise ValueError(f"资产罗盘数据文件不存在：{path}")
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or not isinstance(data.get("snapshots"), list):
        raise ValueError("资产罗盘数据格式无效")
    return data


def method_meta() -> dict[str, Any]:
    data = _load()
    return {
        "method_id": METHOD_ID,
        "method_version": str(data.get("method_version") or METHOD_VERSION),
        "data_cutoff": data.get("cutoff"),
        "snapshot_count": len(data.get("snapshots", [])),
        "sources": list(data.get("sources", [])),
    }


def display_name(name: str) -> str:
    return _DISPLAY.get(name, name)


def _snapshots() -> list[dict[str, Any]]:
    return list(_load()["snapshots"])


def list_snapshots() -> dict[str, Any]:
    snaps = _snapshots()
    dates = [str(s["date"]) for s in snaps]
    return {"dates": dates, "latest": dates[-1] if dates else None, **method_meta()}


def _find_snapshot(date: str | None) -> dict[str, Any]:
    snaps = _snapshots()
    if not snaps:
        raise ValueError("资产罗盘没有快照数据")
    if date in (None, ""):
        return snaps[-1]
    target = str(date).strip()
    for snap in snaps:
        if str(snap.get("date")) == target:
            return snap
    raise ValueError(f"未找到快照日期 {target}，可用范围为 {snaps[0]['date']} 至 {snaps[-1]['date']}")


def _score_payload(name: str, score: dict[str, Any]) -> dict[str, Any]:
    quad = str(score.get("quad") or "")
    return {
        "name": name,
        "display_name": display_name(name),
        "胜率": score.get("胜率"),
        "赔率": score.get("赔率"),
        "quad": quad,
        "quad_name": _QUAD_NAME.get(quad, ""),
        "quad_action": _QUAD_ACTION.get(quad, ""),
        "动量": score.get("动量"),
        "基本面": score.get("基本面"),
        "流动性": score.get("流动性"),
        "反转": score.get("反转"),
        "便宜": score.get("便宜"),
    }


def get_snapshot(date: str | None = None) -> dict[str, Any]:
    data = _load()
    snap = _find_snapshot(date)
    scores = snap.get("scores", {})
    assets = []
    for asset in data.get("assets", []):
        name = str(asset["name"])
        if name in scores:
            assets.append({**asset, **_score_payload(name, scores[name])})
    groups = {q: [display_name(n) for n in scores if str(scores[n].get("quad")) == q] for q in ("M1", "M2", "M3", "M4")}
    return {
        "date": snap.get("date"),
        "cutoff": data.get("cutoff"),
        "cuts": snap.get("cuts", {}),
        "groups": {q: {"name": _QUAD_NAME[q], "action": _QUAD_ACTION[q], "assets": groups[q]} for q in groups},
        "assets": assets,
        **method_meta(),
    }


def compare_snapshots(from_date: str, to_date: str) -> dict[str, Any]:
    data = _load()
    a = _find_snapshot(from_date)
    b = _find_snapshot(to_date)
    symbols = [str(x["name"]) for x in data.get("assets", [])]
    sa = a.get("scores", {})
    sb = b.get("scores", {})
    rows = []
    changed_groups = []
    for name in symbols:
        if name not in sa or name not in sb:
            continue
        x, y = sa[name], sb[name]
        qa, qb = str(x.get("quad") or ""), str(y.get("quad") or "")
        win_x, win_y = x.get("胜率"), y.get("胜率")
        odd_x, odd_y = x.get("赔率"), y.get("赔率")
        row = {
            "name": name,
            "display_name": display_name(name),
            "from": _score_payload(name, x),
            "to": _score_payload(name, y),
            "win_change": None if win_x is None or win_y is None else round(float(win_y) - float(win_x), 4),
            "odds_change": None if odd_x is None or odd_y is None else round(float(odd_y) - float(odd_x), 4),
            "quad_changed": bool(qa and qb and qa != qb),
        }
        rows.append(row)
        if row["quad_changed"]:
            changed_groups.append({"name": name, "display_name": display_name(name), "from": qa, "to": qb, "from_name": _QUAD_NAME.get(qa, ""), "to_name": _QUAD_NAME.get(qb, "")})
    return {
        "from_date": a.get("date"), "to_date": b.get("date"),
        "from_cuts": a.get("cuts", {}), "to_cuts": b.get("cuts", {}),
        "assets": rows, "changed_groups": changed_groups,
        "method_id": METHOD_ID, "method_version": METHOD_VERSION, "data_cutoff": data.get("cutoff"),
        "note": "差值均为 to_date 减 from_date；正数表示上升。",
    }


def explain_asset(asset: str, date: str | None = None) -> dict[str, Any]:
    data = _load()
    key = str(asset or "").strip()
    if not key:
        raise ValueError("缺少资产名称")
    match = None
    for item in data.get("assets", []):
        name = str(item["name"])
        if key in (name, display_name(name)):
            match = item
            break
    if match is None:
        names = "、".join(display_name(str(x["name"])) for x in data.get("assets", []))
        raise ValueError(f"未找到资产 {key}，可用资产：{names}")
    snap = _find_snapshot(date)
    name = str(match["name"])
    score = snap.get("scores", {}).get(name)
    if score is None:
        raise ValueError(f"快照 {snap.get('date')} 中没有 {display_name(name)} 的得分")
    return {
        "date": snap.get("date"),
        "asset": match,
        **_score_payload(name, score),
        **method_meta(),
    }
