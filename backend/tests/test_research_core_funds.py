from __future__ import annotations

from app.research_core.funds import normalize_exchange_etf_scale, normalize_sina_fund_scale


def test_normalize_sina_fund_scale_keeps_units_and_dates():
    rows = normalize_sina_fund_scale([{
        "序号": 1, "基金代码": "510300", "基金简称": "华泰柏瑞沪深300ETF",
        "单位净值": 4.0348, "总募集规模": 3296860.0, "最近总份额": 24119600000.0,
        "成立日期": "2012-05-04", "基金经理": "柳军", "更新日期": "2026-12-22",
    }], fetched_at="2026-12-23T01:00:00Z")
    assert len(rows) == 1
    row = rows[0]
    assert row["symbol"] == "510300.OF"
    assert row["shares"] == 24119600000.0
    assert row["asof"] == "2026-12-22"
    assert row["record_id"] == "fund_size:510300:2026-12-22"
    assert row["source"] == "sina_fund_scale"


def test_normalize_exchange_etf_scale_supports_sse_and_szse():
    sse = normalize_exchange_etf_scale([{
        "序号": 1, "基金代码": "510010", "基金简称": "治理ETF", "ETF类型": "单市",
        "统计日期": "2025-01-15", "基金份额": 201524400.0,
    }], exchange="SSE")
    assert sse[0]["symbol"] == "510010.SH" and sse[0]["shares"] == 201524400.0
    assert sse[0]["snapshot"] == "2025-01-15"
    szse = normalize_exchange_etf_scale([{
        "基金代码": "158000", "基金简称": "港股通金融ETF鹏华", "基金类别": "ETF",
        "上市日期": "2026-08-26", "基金份额": 20925835, "基金管理人": "鹏华基金管理有限公司", "净值": 1.0169,
    }], exchange="SZSE")
    assert szse[0]["symbol"] == "158000.SZ" and szse[0]["nav"] == 1.0169
    assert szse[0]["manager"] == "鹏华基金管理有限公司"
