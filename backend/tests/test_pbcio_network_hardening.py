"""task-60：网络类失败的可诊断性与重试窗口加固。

回归背景：eastmoney-daily-hsi 计划作业 8e164d34（2026-12-12T14:55Z）三次尝试
全部落在一次持续 >107s 的网络瞬断内，回执只有「eastmoney 网络请求失败」，
底层 httpx 异常被 `from None` 丢弃，无法定位根因。
"""

from datetime import UTC, datetime, timedelta

import httpx
import pytest

from app.custom.pbcio.jobs import ResearchJobs
from app.custom.pbcio.store import write_json
from app.data_providers.pbcio import SourceError, create_provider


def client(handler):
    return httpx.Client(transport=httpx.MockTransport(handler))


def test_network_error_carries_cause_but_never_query_credentials():
    secret = "secret-do-not-log"

    def handler(request):
        raise httpx.ConnectError(f"connection failed {request.url}", request=request)

    provider = create_provider(
        "eastmoney", {"min_interval": 0, "retries": 0}, client=client(handler),
    )
    with pytest.raises(SourceError) as error:
        provider.request(
            "GET", "https://push2his.eastmoney.com/api/qt/stock/kline/get",
            params={"token": secret, "secid": "100.HSI"},
        )
    message = str(error.value)
    assert error.value.category == "network"
    assert "网络请求失败" in message
    assert "ConnectError" in message
    # 诊断信息保留主机名，但查询串（凭据所在处）必须被剥离。
    assert "push2his.eastmoney.com" in message
    assert secret not in message
    assert "?" not in message
    # 仍保持 raise … from None：不保留异常链。
    assert error.value.__cause__ is None
    assert error.value.__suppress_context__ is True


def test_network_failure_retries_ride_out_a_thirty_minute_outage(tmp_path):
    def collect(_request):
        raise SourceError(
            "test", "network",
            "eastmoney 网络请求失败: ConnectError: All connection attempts failed",
        )

    worker = ResearchJobs(tmp_path, collect, lambda: [])
    job_id = worker.submit({"dataset": "daily", "params": {"symbol": "HSI.HK"}})["id"]

    waits = []
    for expected_attempt in range(1, 8):
        job = worker.get(job_id)
        if job.get("retry_at"):
            # 让上一档退避立即到期，逐档验证退避序列。
            job["retry_at"] = (datetime.now(UTC) - timedelta(seconds=1)).isoformat()
            write_json(worker.root / f"{job_id}.json", job)
        job = worker.run_one(job_id)
        assert job["attempts"] == expected_attempt
        if expected_attempt < 7:
            assert job["status"] == "queued"
            wait = datetime.fromisoformat(job["retry_at"]) - datetime.fromisoformat(job["finished_at"])
            waits.append(round(wait.total_seconds()))
        else:
            assert job["status"] == "failed"
            assert job["error_category"] == "network"
            assert "ConnectError" in job["error"]
    # 六档退避 30/60/120/240/480/960s，总窗口约 30 分钟（旧值 3 次≈2 分钟）。
    assert waits == [30, 60, 120, 240, 480, 960]
