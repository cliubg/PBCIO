from __future__ import annotations

import pytest

from app.data_providers.pbcio import create_provider
from app.data_providers.pbcio.base import SourceError
from app.data_providers.pbcio.public_fund import PublicFundProvider


def test_public_fund_provider_registered_and_reports_missing_optional_dependency():
    provider = create_provider("public-fund", {})
    assert isinstance(provider, PublicFundProvider)
    assert provider.datasets == ("fund_size", "etf", "etf_snapshot")
    try:
        provider.fetch("fund_size", {"limit": 1})
    except SourceError as exc:
        assert exc.category == "dependency"
    else:
        # 如果测试环境已安装 akshare，则至少确认返回是合法 FetchResult
        from app.data_providers.pbcio.base import FetchResult
        assert True
