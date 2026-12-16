"""扶摇配额闸门与 provider 撞墙/预算行为测试 (不依赖真实网络)。

覆盖: 预算线停发、4001 撞墙当天停发并记状态、P2 错峰窗口、P0 永不受阻、
次日重置与断点续跑、配置默认与逃生开关、provider 层 4001/预算即停不刷余股。
"""

from __future__ import annotations

from datetime import datetime, timedelta
from pathlib import Path

import pytest

from app.plugins.fuyao import client as fc
from app.plugins.fuyao import provider as fp
from app.plugins.fuyao import quota as qmod
from app.plugins.fuyao.provider import FuyaoProvider
from app.plugins.fuyao.quota import (
    P0,
    P1,
    P2,
    FuyaoQuotaGate,
    FuyaoQuotaStoppedError,
)
from app.services.financial_sync import FinancialScheduler, _fetch_table

_TZ = qmod.CN_TZ


def _fixed_now(day_hour: int, hour: int, minute: int = 0) -> datetime:
    return datetime(2026, 12, day_hour, hour, minute, tzinfo=_TZ)


def _gate(tmp_path: Path, config: dict | None = None) -> FuyaoQuotaGate:
    return FuyaoQuotaGate(state_path=tmp_path / "quota_state.json", config=config)


def _freeze(monkeypatch, now: datetime) -> None:
    monkeypatch.setattr(qmod, "_beijing_now", lambda: now)


def test_budget_line_stops_p2(tmp_path, monkeypatch):
    gate = _gate(tmp_path, {"p2_daily_budget": 5, "p2_window_start": "00:00", "p2_window_end": "23:59"})
    _freeze(monkeypatch, _fixed_now(16, 12, 0))
    for i in range(5):
        grant = gate.acquire(P2)
        assert grant.ok and grant.used == i + 1
    denied = gate.acquire(P2)
    assert not denied.ok
    assert denied.reason == "budget_exhausted"
    assert denied.used == 5
    state = qmod.json.loads((tmp_path / "quota_state.json").read_text())
    assert state["counts"][P2] == 5


def test_wall_hit_blocks_p1_p2_but_not_p0(tmp_path, monkeypatch):
    gate = _gate(tmp_path)
    _freeze(monkeypatch, _fixed_now(16, 12, 0))
    gate.note_wall_hit("4001", "daily_limited")
    p2 = gate.acquire(P2)
    p1 = gate.acquire(P1)
    p0 = gate.acquire(P0)
    assert not p2.ok and p2.reason == "wall_hit"
    assert "4001" in p2.detail and "daily_limited" in p2.detail
    assert not p1.ok and p1.reason == "wall_hit"
    assert p0.ok and p0.reason == "p0_unmetered"
    state = qmod.json.loads((tmp_path / "quota_state.json").read_text())
    assert state["wall_hit"] is True
    assert state["wall_code"] == "4001"
    assert state["wall_message"] == "daily_limited"
    assert state["wall_at"]


def test_window_closed_blocks_p2_only(tmp_path, monkeypatch):
    gate = _gate(tmp_path)
    _freeze(monkeypatch, _fixed_now(16, 10, 0))  # 10:00 核心时段
    p2 = gate.acquire(P2)
    p1 = gate.acquire(P1)
    assert not p2.ok and p2.reason == "window_closed"
    assert p1.ok


def test_window_open_allows_p2(tmp_path, monkeypatch):
    gate = _gate(tmp_path)
    _freeze(monkeypatch, _fixed_now(16, 23, 0))
    assert gate.acquire(P2).ok
    _freeze(monkeypatch, _fixed_now(17, 6, 30))  # 跨午夜后段仍在窗口内
    assert gate.acquire(P2).ok


def test_next_day_reset_keeps_progress(tmp_path, monkeypatch):
    gate = _gate(tmp_path)
    yesterday = _fixed_now(15, 23, 0)
    _freeze(monkeypatch, yesterday)
    gate.note_wall_hit("4001", "daily_limited")
    gate.checkpoint("financial:income", 123)
    assert not gate.acquire(P1).ok  # 昨日撞墙
    # 次日: 撞墙与计数清零, 断点保留
    _freeze(monkeypatch, yesterday + timedelta(days=1))
    assert gate.acquire(P1).ok
    assert gate.status()["wall_hit"] is False
    assert gate.status()["counts"][P1] == 1
    assert gate.resume_from("financial:income") == 123


def test_checkpoint_resume_complete(tmp_path, monkeypatch):
    gate = _gate(tmp_path)
    _freeze(monkeypatch, _fixed_now(16, 23, 0))
    assert gate.resume_from("financial:income") == 0
    gate.checkpoint("financial:income", 7)
    assert gate.resume_from("financial:income") == 7
    gate.complete("financial:income")
    assert gate.resume_from("financial:income") == 0
    assert gate.status()["progress"] == {}


def test_defaults_when_config_missing(tmp_path, monkeypatch):
    gate = _gate(tmp_path)
    _freeze(monkeypatch, _fixed_now(16, 23, 0))
    assert gate.enabled is True
    assert gate.budget_of(P2) == 8000
    assert gate.budget_of(P1) == 20000
    start, end = gate.window_bounds()
    assert (start.hour, start.minute) == (22, 30)
    assert (end.hour, end.minute) == (7, 0)
    assert gate.acquire(P2).ok


def test_disabled_gate_allows_all(tmp_path, monkeypatch):
    gate = _gate(tmp_path, {"enabled": False})
    _freeze(monkeypatch, _fixed_now(16, 10, 0))
    assert gate.acquire(P2).ok and gate.acquire(P2).reason == "disabled"
    assert gate.acquire(P1).ok


def test_config_override_budgets_and_window(tmp_path, monkeypatch):
    gate = _gate(tmp_path, {
        "p1_daily_budget": 3,
        "p2_daily_budget": 4,
        "p2_window_start": "02:00",
        "p2_window_end": "05:00",
    })
    _freeze(monkeypatch, _fixed_now(16, 3, 0))
    assert gate.budget_of(P1) == 3 and gate.budget_of(P2) == 4
    assert gate.acquire(P2).ok  # 03:00 在 02:00-05:00 窗口内
    _freeze(monkeypatch, _fixed_now(16, 6, 0))
    assert not gate.acquire(P2).ok  # 06:00 窗口外


def test_seconds_until_window_and_next(tmp_path, monkeypatch):
    gate = _gate(tmp_path)
    _freeze(monkeypatch, _fixed_now(16, 10, 0))
    assert gate.seconds_until_window() == pytest.approx(12.5 * 3600)   # 今晚 22:30
    assert gate.seconds_until_next_window() == pytest.approx(12.5 * 3600)
    _freeze(monkeypatch, _fixed_now(16, 23, 0))
    assert gate.seconds_until_window() == 0                            # 窗口内
    assert gate.seconds_until_next_window() == pytest.approx(23.5 * 3600)  # 明晚 22:30
    _freeze(monkeypatch, _fixed_now(16, 8, 0))
    assert gate.seconds_until_window() == pytest.approx(14.5 * 3600)
    assert gate.seconds_until_next_window() == pytest.approx(14.5 * 3600)


def test_status_snapshot(tmp_path, monkeypatch):
    gate = _gate(tmp_path, {"p2_daily_budget": 42})
    _freeze(monkeypatch, _fixed_now(16, 10, 0))
    gate.acquire(P1)
    gate.checkpoint("financial:income", 5)
    status = gate.status()
    assert status["enabled"] is True
    assert status["date"] == "2026-12-16"
    assert status["counts"][P1] == 1
    assert status["budgets"][P2] == 42
    assert status["wall_hit"] is False
    assert status["p2_window"] == {"start": "22:30", "end": "07:00", "open": False}
    assert status["progress"] == {"financial:income": 5}


# ================================================================
# provider 层: 逐标的过闸, 4001/预算即停不再刷余股
# ================================================================

_INCOME_ROW = {
    "period": "quarterly",
    "fiscal_year": 2026,
    "fiscal_period": "Q2",
    "report_date_ms": 1786723200000,
    "period_end_ms": 1782748800000,
    "currency": "CNY",
    "operating_income": 100.0,
    "net_profit": 20.0,
    "parent_holder_net_profit": 18.0,
    "basic_eps": 1.0,
}


class _StatementClient:
    """按位置返回利润表行; fail_at 位置起抛 4001。"""

    def __init__(self, wall_after: int | None = None):
        self.wall_after = wall_after
        self.stmt_calls: list[str] = []

    def financial_statements(self, stmt, thscode, limit=1):
        self.stmt_calls.append(thscode)
        if self.wall_after is not None and len(self.stmt_calls) > self.wall_after:
            raise fc.FuyaoError("扶摇接口错误 code=4001: daily_limited",
                                code="4001", api_message="daily_limited")
        return [dict(_INCOME_ROW, thscode=thscode)]


def _provider_with_gate(monkeypatch, fake, gate: FuyaoQuotaGate) -> FuyaoProvider:
    monkeypatch.setattr(
        fp, "fuyao_client", type("M", (), {"FuyaoClient": lambda **kw: fake})
    )
    monkeypatch.setattr(fp, "get_api_key", lambda: "test-key")
    monkeypatch.setattr(fp, "_HIST_INTERVAL_S", 0)
    monkeypatch.setattr(fp, "get_gate", lambda: gate)
    return FuyaoProvider()


def test_provider_4001_stops_immediately(tmp_path, monkeypatch):
    gate = _gate(tmp_path, {"p1_daily_budget": 100})
    fake = _StatementClient(wall_after=2)
    provider = _provider_with_gate(monkeypatch, fake, gate)
    symbols = [f"{600000 + i:06d}.SH" for i in range(10)]
    with pytest.raises(FuyaoQuotaStoppedError) as exc:
        provider.get_financials("income", symbols, budget_class="p1")
    assert exc.value.reason == "wall_hit"
    # 第 3 个标的撞墙后立即停: 共 3 次请求, 不再刷剩余 7 只
    assert len(fake.stmt_calls) == 3
    assert gate.status()["wall_hit"] is True
    assert gate.status()["wall_message"] == "daily_limited"
    assert gate.resume_from("financial:income") == 2


def test_provider_budget_exhaustion_stops(tmp_path, monkeypatch):
    gate = _gate(tmp_path, {"p1_daily_budget": 2})
    fake = _StatementClient()
    provider = _provider_with_gate(monkeypatch, fake, gate)
    symbols = [f"{600000 + i:06d}.SH" for i in range(5)]
    with pytest.raises(FuyaoQuotaStoppedError) as exc:
        provider.get_financials("income", symbols, budget_class="p1")
    assert exc.value.reason == "budget_exhausted"
    assert len(fake.stmt_calls) == 2
    assert gate.resume_from("financial:income") == 2


def test_provider_resume_after_budget_stop(tmp_path, monkeypatch):
    gate = _gate(tmp_path, {"p1_daily_budget": 2})
    fake = _StatementClient()
    provider = _provider_with_gate(monkeypatch, fake, gate)
    symbols = [f"{600000 + i:06d}.SH" for i in range(5)]
    with pytest.raises(FuyaoQuotaStoppedError):
        provider.get_financials("income", symbols, budget_class="p1")
    # 提高预算后续跑: 只拉剩余 3 只 (断点=2)
    gate._config_override = {"p1_daily_budget": 100}
    gate._config = None
    df = provider.get_financials("income", symbols, budget_class="p1")
    assert df.height == 3
    assert fake.stmt_calls[-3:] == symbols[2:]
    # 跑完后断点清除
    assert gate.resume_from("financial:income") == 0
    assert gate.status()["progress"] == {}


def test_provider_full_run_clears_checkpoint(tmp_path, monkeypatch):
    gate = _gate(tmp_path, {"p1_daily_budget": 100})
    fake = _StatementClient()
    provider = _provider_with_gate(monkeypatch, fake, gate)
    symbols = [f"{600000 + i:06d}.SH" for i in range(3)]
    df = provider.get_financials("income", symbols, budget_class="p1")
    assert df.height == 3
    assert gate.resume_from("financial:income") == 0


def test_metrics_indicator_4001_stops(tmp_path, monkeypatch):
    """indicators 端点撞 4001 同样当日停发, 不继续刷余股。"""

    class _MetricsClient:
        def __init__(self):
            self.ind_calls: list[str] = []

        def financial_statements(self, stmt, thscode, limit=1):
            return [dict(_INCOME_ROW, thscode=thscode)]

        def financial_indicators(self, thscode, report):
            self.ind_calls.append(f"{thscode}@{report}")
            if len(self.ind_calls) >= 2:
                raise fc.FuyaoError("扶摇接口错误 code=4001: daily_limited",
                                    code="4001", api_message="daily_limited")
            return []

        def valuations_snapshot(self, thscodes):
            return []

        def price_snapshot_batch(self, thscodes):
            return []

    gate = _gate(tmp_path, {"p1_daily_budget": 100})
    provider = _provider_with_gate(monkeypatch, _MetricsClient(), gate)
    symbols = [f"{600000 + i:06d}.SH" for i in range(5)]
    with pytest.raises(FuyaoQuotaStoppedError) as exc:
        provider.get_financials("metrics", symbols, budget_class="p1")
    assert exc.value.reason == "wall_hit"
    assert len(provider._get_client().ind_calls) == 2
    assert gate.resume_from("financial:metrics:indicators") == 1


# ================================================================
# financial_sync 层: 闸门叫停的传播与报表轮续跑
# ================================================================

def test_fetch_table_rethrows_quota_stop(monkeypatch):
    from app.services import financial_sync
    from app.tickflow.capabilities import CapabilitySet

    class _Fuyaoish:
        name = "fuyao"

        def get_financials(self, *args, **kwargs):
            raise FuyaoQuotaStoppedError("wall_hit", "daily_limited")

    monkeypatch.setattr(financial_sync, "_financial_is_custom", lambda: True)
    from app.data_providers import custom as custom_sources
    monkeypatch.setattr(custom_sources, "get_provider", lambda name: _Fuyaoish())
    with pytest.raises(FuyaoQuotaStoppedError) as exc:
        _fetch_table("income", ["600519.SH"], CapabilitySet(), budget_class="p2")
    assert exc.value.reason == "wall_hit"


def test_fetch_table_other_provider_untouched(monkeypatch):
    """非 fuyao 自定义源不接收 budget_class 参数, 异常按原语义吞掉返回空表。"""
    from app.services import financial_sync
    from app.tickflow.capabilities import CapabilitySet

    class _Other:
        name = "other"

        def get_financials(self, table, symbols, latest_only=True):
            raise RuntimeError("boom")

    monkeypatch.setattr(financial_sync, "_financial_is_custom", lambda: True)
    from app.data_providers import custom as custom_sources
    monkeypatch.setattr(custom_sources, "get_provider", lambda name: _Other())
    df = _fetch_table("income", ["600519.SH"], CapabilitySet(), budget_class="p2")
    assert df.is_empty()


def test_run_reports_once_stops_and_flags(monkeypatch):
    fs = FinancialScheduler()
    calls: list[str] = []

    def _run_now(table, budget_class="p2"):
        calls.append(table)
        if table == "balance_sheet":
            raise FuyaoQuotaStoppedError("budget_exhausted")
        return {table: 1}

    monkeypatch.setattr(fs, "run_now", _run_now)
    result = fs.run_reports_once()
    assert calls == ["income", "balance_sheet"]
    assert result["income"] == 1
    assert result["_quota_stopped"] == {"table": "balance_sheet", "reason": "budget_exhausted"}


def test_run_reports_once_resumes_from_table(monkeypatch):
    fs = FinancialScheduler()
    calls: list[str] = []

    def _run_now(table, budget_class="p2"):
        calls.append(table)
        return {table: 1}

    monkeypatch.setattr(fs, "run_now", _run_now)
    result = fs.run_reports_once(start_table="cash_flow")
    assert calls == ["cash_flow", "shares"]
    assert "_quota_stopped" not in result
