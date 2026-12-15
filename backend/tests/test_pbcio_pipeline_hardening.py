"""管道加固回归 (2026-12-15 扶摇 4001 配额打穿事故, D 节 1/2):

1. sync_adj 撞 ProviderRequestError → 软失败: 后续 stage 照跑, 回执 adj_factor=partial,
   job 聚合如实 failed (PipelineStageError), 不连坐其他 Dataset, 不伪造 succeeded。
2. gap-fill 窗口终点含当日收盘 (不止当天零点), 「覆盖 N 天」按含首尾真实语义。
3. 原成功路径零回归: 软失败不存在时回执仍 succeeded、无 stage_errors。
"""

import json
from datetime import timedelta
from types import SimpleNamespace

import pytest

from app.data_providers.base import ProviderRequestError
from app.jobs.daily_pipeline import PipelineStageError, cn_today
from app.tickflow.capabilities import Cap


def _patch_pipeline_env(tmp_path, monkeypatch, *, pull_a_share=True, pull_index=False):
    from app.jobs import daily_pipeline
    from app.services import data_integrity, instrument_sync, preferences

    prefs = {
        "pipeline_pull_a_share": pull_a_share,
        "pipeline_pull_index": pull_index,
        "pipeline_pull_etf": False,
        "pipeline_regime_enabled": False,
        "minute_sync_enabled": False,
        "adj_factor_provider": "tickflow",
        "daily_data_provider": "tickflow",
    }
    monkeypatch.setattr(daily_pipeline.settings, "data_dir", tmp_path)
    monkeypatch.setattr(preferences, "load", lambda: dict(prefs))
    monkeypatch.setattr(instrument_sync, "sync_instruments", lambda *_: 0)
    monkeypatch.setattr(daily_pipeline, "_resolve_universe", lambda *_: [])
    monkeypatch.setattr(daily_pipeline, "_invalidate", lambda *_: None)
    monkeypatch.setattr(daily_pipeline, "_refresh_single_view", lambda *_: None)
    monkeypatch.setattr(daily_pipeline, "_refresh_views", lambda *_: None)
    monkeypatch.setattr(data_integrity, "scan_recent_integrity", lambda *_, **__: [])
    monkeypatch.setattr(daily_pipeline, "run_pipeline", lambda **_: 0)
    events: list[tuple[str, str]] = []

    def _recorder(stage, _pct, msg, **_kw):
        events.append((stage, msg))

    return daily_pipeline, prefs, events, _recorder


def _make_repo(tmp_path, *, latest_daily=None):
    return SimpleNamespace(
        store=SimpleNamespace(data_dir=tmp_path),
        latest_daily_date=lambda: latest_daily,
        symbols_lagging=lambda *_, **__: [],
    )


def test_sync_adj_quota_error_soft_fails_and_later_stages_continue(tmp_path, monkeypatch):
    """配额打穿只废 sync_adj 一个阶段: compute_enriched/指数日K 照跑,
    回执 adj_factor=partial + stage 错误, job 聚合如实 failed。"""
    from app.services import pipeline_jobs

    daily_pipeline, _prefs, events, recorder = _patch_pipeline_env(
        tmp_path, monkeypatch, pull_a_share=False, pull_index=True,
    )
    # 进入 sync_adj 分支: ADJ_FACTOR 能力开; 指数/ETF 日K 后续阶段也开
    capset = SimpleNamespace(
        has=lambda key: key in (Cap.ADJ_FACTOR, Cap.KLINE_DAILY_BATCH),
    )
    monkeypatch.setattr(
        daily_pipeline, "_adjustment_symbols", lambda *_: [],
    )
    monkeypatch.setattr(
        daily_pipeline.kline_sync, "sync_adj_factor",
        lambda *_, **__: (_ for _ in ()).throw(
            ProviderRequestError(
                "扶摇接口错误 code=4001: User quota exceeded: daily_limited"
            ),
        ),
    )
    monkeypatch.setattr(
        daily_pipeline.index_sync, "sync_index_instruments",
        lambda *_, **__: 0,
    )
    monkeypatch.setattr(
        daily_pipeline.index_sync, "sync_and_persist_index_daily",
        lambda *_, **__: 0,
    )
    monkeypatch.setattr(
        pipeline_jobs, "job_store", SimpleNamespace(active_id=lambda: "syncadj1"),
    )
    repo = _make_repo(tmp_path)

    with pytest.raises(PipelineStageError) as excinfo:
        daily_pipeline.run_now(repo, capset, on_progress=recorder)

    # 软失败上浮为 job 终态失败, 但错误指向 sync_adj 而非整条管道崩溃
    assert "sync_adj" in str(excinfo.value)
    assert "4001" in str(excinfo.value)

    # 后续 stage 照跑: 计算指标、指数日K、视图刷新、done 都在 sync_adj 之后发生
    stages = [stage for stage, _ in events]
    assert stages.index("sync_adj") < stages.index("compute_enriched")
    assert stages.index("sync_adj") < stages.index("sync_index")
    assert stages.index("sync_adj") < stages.index("refresh_views")
    assert stages.index("sync_adj") < stages.index("done")

    archived = json.loads(
        (tmp_path / "pipeline_receipt" / "syncadj1.json").read_text(encoding="utf-8"),
    )
    # 回执如实: job 聚合 failed, adj_factor=partial, 不伪造 succeeded
    assert archived["status"] == "failed"
    datasets = archived["datasets"]
    assert datasets["adj_factor"]["status"] == "partial"
    assert datasets["adj_factor"]["error_category"] == "partial_sync"
    assert "4001" in datasets["adj_factor"]["error"]
    # 其余 stage 不被连坐: 指数阶段已跑过, 五个 Dataset 均非 failed
    for dataset in ("daily", "index_daily", "instruments", "enriched"):
        assert datasets[dataset]["status"] != "failed", dataset
    # 指数阶段成功执行 (stage_state 已回写 succeeded; 空库 latest 缺失 → missing 属数据事实)
    assert datasets["index_daily"]["status"] in ("succeeded", "missing")


def test_gap_fill_window_includes_current_day_close(tmp_path, monkeypatch):
    """15:35 收盘后 today_exists=False: batch 窗口终点=当日收盘 (非当天零点),
    「覆盖 N 天」按含首尾真实语义 (昨天+今天=2 天)。"""
    daily_pipeline, _prefs, events, recorder = _patch_pipeline_env(
        tmp_path, monkeypatch, pull_a_share=True, pull_index=False,
    )
    capset = SimpleNamespace(has=lambda key: False)
    today = cn_today()
    yesterday = today - timedelta(days=1)
    repo = _make_repo(tmp_path, latest_daily=yesterday)

    captured: dict = {}

    def _fake_batch(_universe, _repo, _capset, *, start_date=None, end_date=None,
                    on_chunk_done=None, **_kw):
        captured["start"] = start_date
        captured["end"] = end_date
        return 0

    monkeypatch.setattr(
        daily_pipeline.kline_sync, "sync_and_persist_daily_batch", _fake_batch,
    )

    result = daily_pipeline.run_now(repo, capset, on_progress=recorder)

    # 窗口: 起点=本地最新日, 终点含当日收盘 (23:59:59), 不止当天零点
    assert captured["start"].date() == yesterday
    assert captured["end"].date() == today
    assert (captured["end"].hour, captured["end"].minute, captured["end"].second) == (23, 59, 59)

    # 覆盖天数日志为真实语义: [昨天, 今天] 含首尾 = 2 天
    done_msgs = [msg for stage, msg in events if stage == "sync_daily" and msg.startswith("日K 完成")]
    assert done_msgs and done_msgs[0] == "日K 完成,覆盖 2 天(含当日)"
    assert result["daily_days"] == 2

    # 成功路径零回归: 无软失败, 回执 succeeded
    assert result["stage_errors"] == []
    assert result["pipeline_receipt"]["status"] == "succeeded"


def test_soft_fail_absent_keeps_sync_adj_success_path(tmp_path, monkeypatch):
    """sync_adj 正常返回时走原成功路径: 无 stage_errors、回执 succeeded、adj 未连坐。"""
    from app.services import pipeline_jobs

    daily_pipeline, _prefs, events, recorder = _patch_pipeline_env(
        tmp_path, monkeypatch, pull_a_share=False, pull_index=False,
    )
    capset = SimpleNamespace(has=lambda key: key == Cap.ADJ_FACTOR)
    monkeypatch.setattr(daily_pipeline, "_adjustment_symbols", lambda *_: [])
    monkeypatch.setattr(
        daily_pipeline.kline_sync, "sync_adj_factor",
        lambda *_, **__: (0, []),
    )
    monkeypatch.setattr(
        daily_pipeline, "adjustment_coverage_summary",
        lambda *_, **__: None,
    )
    monkeypatch.setattr(
        pipeline_jobs, "job_store", SimpleNamespace(active_id=lambda: "adjok1"),
    )
    repo = _make_repo(tmp_path)

    result = daily_pipeline.run_now(repo, capset, on_progress=recorder)

    assert result["stage_errors"] == []
    assert result["pipeline_receipt"]["status"] == "succeeded"
    assert result["pipeline_receipt"]["datasets"]["adj_factor"]["status"] != "partial"
    archived = json.loads(
        (tmp_path / "pipeline_receipt" / "adjok1.json").read_text(encoding="utf-8"),
    )
    assert archived["status"] == "succeeded"
    assert any(msg.startswith("除权因子完成") for _, msg in events)
