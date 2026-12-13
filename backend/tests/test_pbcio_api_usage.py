"""task-44：上游 API 用量计量（QuotaBlock 数据源）的契约与计数测试。"""
from __future__ import annotations

from datetime import date

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.custom.pbcio import routes
from app.custom.pbcio.api_usage import ApiUsageTracker
from app.custom.pbcio.service import ResearchService
from app.data_providers.pbcio import create_provider


def _client(handler):
    return httpx.Client(transport=httpx.MockTransport(handler))


class _Clock:
    def __init__(self, today: date) -> None:
        self.value = today

    def __call__(self) -> date:
        return self.value


def test_calls_accumulate_within_the_same_natural_day(tmp_path):
    clock = _Clock(date(2026, 12, 13))
    tracker = ApiUsageTracker(tmp_path, today=clock)
    tracker.record("tushare")
    tracker.record("tushare")
    tracker.record("chinamoney")
    snapshot = tracker.snapshot()
    assert snapshot["date"] == "2026-12-13"
    assert snapshot["counts"] == {"tushare": 2, "chinamoney": 1}


def test_natural_day_rollover_resets_counts_and_restart_keeps_today(tmp_path):
    clock = _Clock(date(2026, 12, 13))
    tracker = ApiUsageTracker(tmp_path, today=clock)
    tracker.record("tushare")

    clock.value = date(2026, 12, 14)
    assert tracker.snapshot() == {"date": "2026-12-14", "counts": {}}
    tracker.record("tushare")

    # 跨日重启：昨天的计数不带入；同日重启：当天计数保留。
    assert ApiUsageTracker(tmp_path, today=clock).snapshot() == {
        "date": "2026-12-14",
        "counts": {"tushare": 1},
    }
    assert ApiUsageTracker(tmp_path, today=clock).snapshot()["counts"] == {"tushare": 1}


def test_same_day_restart_preserves_counts(tmp_path):
    clock = _Clock(date(2026, 12, 13))
    first = ApiUsageTracker(tmp_path, today=clock)
    first.record("tushare")
    first.record("tushare")
    second = ApiUsageTracker(tmp_path, today=clock)
    assert second.snapshot()["counts"] == {"tushare": 2}


def test_provider_request_counts_through_hook_and_is_off_by_default(tmp_path):
    def handler(_request):
        return httpx.Response(200, json={"ok": True})

    tracker = ApiUsageTracker(tmp_path)
    source = create_provider(
        "tushare", {"token": "test", "min_interval": 0}, client=_client(handler)
    )
    # 默认不接钩：计量零副作用。
    assert source.on_api_call is None
    source.request("GET", "https://example.test/ping")
    assert tracker.snapshot()["counts"] == {}

    source.on_api_call = tracker.record
    source.request("GET", "https://example.test/ping")
    source.request("GET", "https://example.test/ping")
    assert tracker.snapshot()["counts"] == {"tushare": 2}


def test_broken_meter_never_breaks_fetch(tmp_path):
    def handler(_request):
        return httpx.Response(200, json={"ok": True})

    def boom(_source):
        raise RuntimeError("meter down")

    source = create_provider(
        "tushare", {"token": "test", "min_interval": 0}, client=_client(handler)
    )
    source.on_api_call = boom
    response = source.request("GET", "https://example.test/ping")
    assert response.status_code == 200


def test_usage_reports_tushare_quota_and_unlimited_sources(tmp_path):
    service = ResearchService(tmp_path)
    service._api_usage.record("tushare")
    service._api_usage.record("tushare")

    usage = service.usage()
    assert usage["date"] == date.today().isoformat()
    assert usage["apiCallsToday"] == 2
    assert usage["apiQuotaLimit"] == 100000
    assert usage["sources"]["tushare"] == {
        "calls": 2,
        "dailyLimit": 100000,
        "perMinuteLimit": 200,
        "remaining": 99998,
    }
    # 未配置每日上限的源：有计数、无额度。
    assert usage["sources"]["yahoo"]["dailyLimit"] is None
    assert usage["sources"]["yahoo"]["remaining"] is None

    # 保存的配置可覆盖套餐默认额度。
    service.configure_source("tushare", {"daily_quota": 5000}, enabled=True)
    assert service.usage()["sources"]["tushare"]["dailyLimit"] == 5000


def test_usage_endpoint_returns_quotablock_fields(tmp_path, monkeypatch):
    service = ResearchService(tmp_path)
    service._api_usage.record("tushare")
    monkeypatch.setattr(routes, "_service", lambda _: service)
    app = FastAPI()
    app.include_router(routes.router)
    with TestClient(app) as client:
        response = client.get("/api/custom/pbcio/usage")
    assert response.status_code == 200
    payload = response.json()
    assert payload["apiCallsToday"] == 1
    assert payload["apiQuotaLimit"] == 100000
    assert payload["sources"]["tushare"]["calls"] == 1
    assert payload["date"] == date.today().isoformat()
