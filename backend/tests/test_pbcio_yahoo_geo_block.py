"""task-63：Yahoo 403 地域封锁页与 API 权限问题的区分。

回归背景：2026-12-13 晚 yahoo daily/series 四个计划作业全部
「该批次全部标的未成功（permission）」，回执只有「yahoo 返回 HTTP 403」——
实际是 Yahoo 对中国大陆出口 IP 的地域封锁页（sad panda），与 API 权限无关。
"""

import httpx
import pytest

from app.data_providers.pbcio import SourceError, create_provider

GEO_BLOCK_HTML = """<!DOCTYPE html><html><head><title>Yahoo</title></head>
<body>As of November 1st, 2021 Yahoo's suite of services will no longer
be accessible from mainland China. Yahoo products and services remain
unaffected in all other global locations.</body></html>"""


def client(handler):
    return httpx.Client(transport=httpx.MockTransport(handler))


def test_403_geo_block_notice_is_not_mistaken_for_api_permission():
    def handler(request):
        return httpx.Response(403, text=GEO_BLOCK_HTML, request=request)

    provider = create_provider("yahoo", {"retries": 0}, client=client(handler))
    with pytest.raises(SourceError) as error:
        provider.request(
            "GET", "https://query1.finance.yahoo.com/v8/finance/chart/AAPL",
        )
    message = str(error.value)
    # 语义保持 permission（不自动重试）：同一出口 IP 上重试无意义。
    assert error.value.category == "permission"
    assert "yahoo 返回 HTTP 403" in message
    assert "地域封锁" in message
    assert "非 API 权限问题" in message


def test_plain_403_message_is_unchanged():
    def handler(request):
        return httpx.Response(403, text="forbidden", request=request)

    provider = create_provider("yahoo", {"retries": 0}, client=client(handler))
    with pytest.raises(SourceError) as error:
        provider.request(
            "GET", "https://query1.finance.yahoo.com/v8/finance/chart/AAPL",
        )
    assert str(error.value) == "yahoo 返回 HTTP 403"
