"""扶摇请求配额闸门 —— 财务挖掘等批量后台任务的每日请求纪律。

背景: 12-15/12-16 财务挖掘 (income/indicators 全市场单股单请求) 在上午烧光
扶摇每日配额, 收盘管道与盘中行情拿不到配额导致日线缺失。闸门在批量调用方
逐个请求前过闸, 撞 4001 当天立即停止并记状态文件, 次日断点续跑。

分级:
  P0  收盘管道 (除权 dump 等) + 盘中行情 —— 不经过本闸门, 永远可尝试;
  P1  用户显式触发的同步 (手动同步/助手指令) —— 独立日预算, 无窗口限制;
  P2  自动财务挖掘 (metrics/报表周计划) —— 日预算 + 错峰窗口 (默认 22:30-07:00)。

配置: preferences.json 的 fuyao_quota 键可覆盖默认值
  {enabled, p1_daily_budget, p2_daily_budget, p2_window_start, p2_window_end}
状态文件: <data_dir>/cache/fuyao/quota_state.json (原子写), 按日期日切:
计数与撞墙每日重置, 断点 (progress) 跨日保留供次日续跑。
"""

from __future__ import annotations

import json
import logging
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from datetime import time as wall_time
from pathlib import Path
from zoneinfo import ZoneInfo

logger = logging.getLogger(__name__)

P0 = "p0"
P1 = "p1"
P2 = "p2"
CLASSES = (P0, P1, P2)

# 保守默认: 无配额总量信息, 按调用数预算。全市场 metrics 单轮 ≈4940,
# 报表三表单轮 ≈7410 → P2 一晚恰好跑完其中一轮, 两项同夜叠加时第二项到线即停。
DEFAULT_BUDGETS: dict[str, int] = {P1: 20_000, P2: 8_000}
DEFAULT_WINDOW_START = "22:30"
DEFAULT_WINDOW_END = "07:00"
DEFAULT_ENABLED = True

# 撞墙判据: 信封 code=4001 (请求频率/日配额受限)。任何 4001 都按"当日配额
# 耗尽"保守处理, 状态文件记录原始 message 供事后复核。
WALL_CODES = ("4001",)

CN_TZ = ZoneInfo("Asia/Shanghai")
STATE_FILENAME = "quota_state.json"


class FuyaoQuotaStoppedError(Exception):
    """闸门叫停批量任务: 预算耗尽 / 当日撞墙 / 窗口外。"""

    def __init__(self, reason: str, detail: str = "") -> None:
        self.reason = reason
        self.detail = detail
        message = f"fuyao quota gate stopped: {reason}"
        if detail:
            message += f" ({detail})"
        super().__init__(message)


@dataclass
class Grant:
    """acquire 结果。ok=False 时 reason 说明拒绝原因, detail 附补充信息。"""

    ok: bool
    reason: str = ""
    detail: str = ""
    used: int = 0
    limit: int = 0


def is_quota_wall(error: BaseException) -> bool:
    """错误是否判定为撞配额墙 (code=4001)。"""
    return str(getattr(error, "code", "")) in WALL_CODES


def _parse_hhmm(text: str) -> wall_time:
    hour, _, minute = str(text).partition(":")
    try:
        return wall_time(int(hour) % 24, int(minute) % 60)
    except ValueError:
        return _parse_hhmm(DEFAULT_WINDOW_START)


def _beijing_now() -> datetime:
    return datetime.now(CN_TZ)


class FuyaoQuotaGate:
    """扶摇每日配额闸门。单进程一个实例, 状态原子落盘, 可跨进程共享。"""

    def __init__(self, state_path: Path | None = None, config: dict | None = None) -> None:
        self._state_path = Path(state_path) if state_path is not None else None
        self._config_override = config
        self._config: dict | None = None
        self._lock = threading.RLock()

    # ---- 配置 ----
    def _read_config(self) -> dict:
        if self._config is None:
            self._config = self._load_config()
        return self._config

    def _load_config(self) -> dict:
        if self._config_override is not None:
            return self._config_override
        try:
            from app.services import preferences
            value = preferences.load().get("fuyao_quota")
        except Exception:  # noqa: BLE001
            return {}
        return value if isinstance(value, dict) else {}

    @property
    def enabled(self) -> bool:
        return bool(self._read_config().get("enabled", DEFAULT_ENABLED))

    def budget_of(self, budget_class: str) -> int:
        default = DEFAULT_BUDGETS.get(budget_class, 0)
        value = self._read_config().get(f"{budget_class}_daily_budget", default)
        try:
            return max(0, int(value))
        except (TypeError, ValueError):
            return default

    def window_bounds(self) -> tuple[wall_time, wall_time]:
        cfg = self._read_config()
        return (
            _parse_hhmm(cfg.get("p2_window_start", DEFAULT_WINDOW_START)),
            _parse_hhmm(cfg.get("p2_window_end", DEFAULT_WINDOW_END)),
        )

    # ---- 状态文件 ----
    def _state_file(self) -> Path:
        if self._state_path is not None:
            return self._state_path
        from app.config import settings
        return settings.data_dir / "cache" / "fuyao" / STATE_FILENAME

    def _load_state(self) -> dict:
        try:
            return json.loads(self._state_file().read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        except Exception:  # noqa: BLE001
            return {}

    def _save_state(self, state: dict) -> None:
        path = self._state_file()
        path.parent.mkdir(parents=True, exist_ok=True)
        from app.services.fs_utils import atomic_write_text
        atomic_write_text(path, json.dumps(state, indent=2, ensure_ascii=False))

    def _fresh_state(self) -> dict:
        """锁内调用: 读盘, 日期变化时重置当日计数与撞墙 (断点跨日保留)。"""
        today = _beijing_now().date().isoformat()
        state = self._load_state()
        if state.get("date") != today:
            previous_wall = bool(state.get("wall_hit"))
            state = {
                "date": today,
                "counts": {},
                "wall_hit": False,
                "wall_code": None,
                "wall_message": None,
                "wall_at": None,
                "progress": state.get("progress", {}) or {},
            }
            self._save_state(state)
            if previous_wall:
                logger.info("扶摇配额闸门: 新的一天, 撞墙状态已重置, 断点保留 %s",
                            sorted(state["progress"]))
        return state

    # ---- 窗口 ----
    def in_window(self, now: datetime | None = None) -> bool:
        """当前是否在 P2 错峰窗口内 (北京时间)。"""
        t = (now or _beijing_now()).timetz().replace(tzinfo=None)
        start, end = self.window_bounds()
        if start < end:
            return start <= t < end
        return t >= start or t < end

    def seconds_until_window(self, now: datetime | None = None) -> float:
        """距当前错峰窗口开启的秒数 (已在窗口内返回 0)。"""
        t = now or _beijing_now()
        if self.in_window(t):
            return 0.0
        start, _ = self.window_bounds()
        today_start = datetime.combine(t.date(), start, tzinfo=CN_TZ)
        if t < today_start:
            return (today_start - t).total_seconds()
        return (today_start + timedelta(days=1) - t).total_seconds()

    def seconds_until_next_window(self, now: datetime | None = None) -> float:
        """距下一个窗口开启的秒数; 当前在窗口内时指"本窗口结束后再开"的那个。"""
        t = now or _beijing_now()
        start, _ = self.window_bounds()
        today_start = datetime.combine(t.date(), start, tzinfo=CN_TZ)
        if self.in_window(t):
            return (today_start + timedelta(days=1) - t).total_seconds()
        if t < today_start:
            return (today_start - t).total_seconds()
        return (today_start + timedelta(days=1) - t).total_seconds()

    def wait_for_p2_window(self, stop_check: Callable[[], bool] | None = None) -> bool:
        """阻塞直到错峰窗口开启 (供调度器工作线程调用)。返回 False=被停止。

        闸门逃生开关 (enabled=false) 时直接放行, 不等待窗口。
        """
        if not self.enabled:
            return True
        while True:
            if stop_check is not None and not stop_check():
                return False
            delay = self.seconds_until_window()
            if delay <= 0:
                return True
            time.sleep(min(delay, 30.0))

    # ---- 闸门 ----
    def acquire(self, budget_class: str, scope: str = "") -> Grant:
        """批量任务逐请求过闸: 放行则预占 1 次调用并落盘计数。"""
        if budget_class == P0:
            return Grant(True, reason="p0_unmetered", limit=-1)
        if budget_class not in (P1, P2):
            raise ValueError(f"未知调用分级: {budget_class}")
        with self._lock:
            if not self.enabled:
                return Grant(True, reason="disabled")
            state = self._fresh_state()
            if state.get("wall_hit"):
                return Grant(
                    False, reason="wall_hit",
                    detail=f"{state.get('wall_code') or ''} {state.get('wall_message') or ''}".strip(),
                )
            if budget_class == P2 and not self.in_window():
                start, end = self.window_bounds()
                return Grant(
                    False, reason="window_closed",
                    detail=f"P2 错峰窗口 {start:%H:%M}-{end:%H:%M} (北京时间)",
                )
            limit = self.budget_of(budget_class)
            counts = state.setdefault("counts", {})
            used = int(counts.get(budget_class, 0))
            if limit >= 0 and used >= limit:
                return Grant(False, reason="budget_exhausted", used=used, limit=limit)
            counts[budget_class] = used + 1
            self._save_state(state)
            return Grant(True, used=used + 1, limit=limit)

    def note_wall_hit(self, code=None, message: str = "") -> None:
        """记录当日撞墙: 此后当日 P1/P2 批量任务停发, P0 不受影响。"""
        with self._lock:
            state = self._fresh_state()
            if not state.get("wall_hit"):
                state["wall_hit"] = True
                state["wall_code"] = str(code) if code is not None else None
                state["wall_message"] = message or ""
                state["wall_at"] = _beijing_now().isoformat(timespec="seconds")
                self._save_state(state)
            logger.error(
                "扶摇配额墙 code=%s (%s): 今日 P1/P2 批量任务停发, 次日续跑, P0 不受影响",
                code, message,
            )

    # ---- 断点 ----
    def checkpoint(self, scope: str, index: int) -> None:
        if not scope:
            return
        with self._lock:
            state = self._fresh_state()
            state.setdefault("progress", {})[scope] = max(0, int(index))
            self._save_state(state)

    def resume_from(self, scope: str) -> int:
        with self._lock:
            state = self._fresh_state()
        try:
            return max(0, int(state.get("progress", {}).get(scope, 0)))
        except (TypeError, ValueError):
            return 0

    def complete(self, scope: str) -> None:
        if not scope:
            return
        with self._lock:
            state = self._fresh_state()
            if state.get("progress", {}).pop(scope, None) is not None:
                self._save_state(state)

    # ---- 可观测 ----
    def status(self) -> dict:
        self._config = None  # 读最新配置
        with self._lock:
            state = self._fresh_state()
        start, end = self.window_bounds()
        now = _beijing_now()
        return {
            "enabled": self.enabled,
            "date": state.get("date"),
            "counts": dict(state.get("counts", {})),
            "budgets": {cls: self.budget_of(cls) for cls in (P1, P2)},
            "wall_hit": bool(state.get("wall_hit")),
            "wall_code": state.get("wall_code"),
            "wall_message": state.get("wall_message"),
            "wall_at": state.get("wall_at"),
            "p2_window": {
                "start": f"{start:%H:%M}",
                "end": f"{end:%H:%M}",
                "open": self.in_window(now),
            },
            "progress": dict(state.get("progress", {})),
        }


_gate: FuyaoQuotaGate | None = None
_gate_lock = threading.Lock()


def get_gate() -> FuyaoQuotaGate:
    """全局闸门单例。"""
    global _gate
    if _gate is None:
        with _gate_lock:
            if _gate is None:
                _gate = FuyaoQuotaGate()
    return _gate


def reset_gate() -> None:
    """重建全局闸门实例 (测试用)。"""
    global _gate
    with _gate_lock:
        _gate = None
