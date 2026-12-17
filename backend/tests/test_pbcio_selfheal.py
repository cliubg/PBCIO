"""数据自愈 MVP：主备切换状态机、口径门禁、回滚与每日对账。"""
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from app.custom.pbcio import selfheal
from app.custom.pbcio.routing import rollback
from app.custom.pbcio.service import ResearchService
from app.custom.pbcio.store import read_json
from app.data_providers.pbcio import SourceError

SH = ZoneInfo("Asia/Shanghai")


def make_service(tmp_path, *, selfheal_config=None):
    service = ResearchService(tmp_path)
    service.configure_source('yahoo', {}, True)
    service.configure_source('eastmoney', {}, True)
    if selfheal_config is not None:
        service.set_selfheal_config(selfheal_config)
    return service


def default_config(**target_overrides):
    target = {'dataset': 'daily', 'symbol': 'HSI.HK', 'primary': 'yahoo', 'backup': 'eastmoney',
              'caliber_verified': True, 'failover_enabled': True, 'reconcile_enabled': True}
    target.update(target_overrides)
    return {'enabled': True, 'failure_threshold': 3, 'targets': [target]}


def publish_days(service, source, symbol, days):
    service.store.publish('daily', source, [
        {'symbol': symbol, 'date': day, 'close': 100.0 + index, 'currency': 'HKD', 'price_basis': 'raw'}
        for index, day in enumerate(days)])


def patch_failure(monkeypatch, service):
    def fail(request):
        raise SourceError(request['source'], 'provider', '取数失败')
    monkeypatch.setattr(service, '_collect', fail)


def patch_success(monkeypatch, service):
    def ok(request):
        return {'rows_received': 1}
    monkeypatch.setattr(service, '_collect', ok)


def run_failed_job(service, source='yahoo'):
    job = service.submit(source, 'daily', {'symbol': 'HSI.HK', 'rolling_days': 7})['job']
    result = service.jobs.run_one(job['id'])
    assert result['status'] == 'failed'
    return result


def events_of(service, kind):
    return [row for row in service.selfheal_events(500) if row['kind'] == kind]


# ---------------------------------------------------------------- 主备切换


def test_failover_switches_at_threshold_with_audit_event_and_rollback(tmp_path, monkeypatch):
    service = make_service(tmp_path, selfheal_config=default_config())
    publish_days(service, 'yahoo', 'HSI.HK', ['2026-12-11'])
    publish_days(service, 'eastmoney', 'HSI.HK', ['2026-12-11'])
    patch_failure(monkeypatch, service)
    for _ in range(2):
        run_failed_job(service)
    assert 'daily:HSI.HK' not in service.config()['routes']
    assert not events_of(service, 'failover_switched')
    run_failed_job(service)
    assert service.config()['routes']['daily:HSI.HK'] == 'eastmoney'
    switched = events_of(service, 'failover_switched')
    assert len(switched) == 1
    event = switched[0]
    assert (event['from_source'], event['to_source']) == ('yahoo', 'eastmoney')
    assert (event['consecutive_failures'], event['threshold']) == (3, 3)
    route_events = read_json(service.store.root / 'route_events.json', [])
    assert route_events[-1]['trigger'] == 'auto_failover'
    assert route_events[-1]['status'] == 'applied'
    assert route_events[-1]['id'] == event['route_event_id']
    # 切备源执行：触发请求以备源补跑
    resubmitted = [job for job in service.jobs.list() if job['request']['source'] == 'eastmoney']
    assert len(resubmitted) == 1
    assert resubmitted[0]['status'] == 'queued'
    assert resubmitted[0]['request']['params'] == {'symbol': 'HSI.HK', 'rolling_days': 7}
    assert event['detail']['resubmitted'] is True
    # 自动切换建了备源更新计划，且可被既有 rollback 撤销
    created_schedule_id = event['detail']['created_schedule_id']
    assert any(plan['id'] == created_schedule_id and plan['enabled'] for plan in service.config()['schedules'])
    rollback(service, event['route_event_id'])
    assert 'daily:HSI.HK' not in service.config()['routes']
    assert not next(plan for plan in service.config()['schedules'] if plan['id'] == created_schedule_id)['enabled']


def test_failover_needs_full_threshold_and_success_resets_counter(tmp_path, monkeypatch):
    service = make_service(tmp_path, selfheal_config=default_config())
    publish_days(service, 'yahoo', 'HSI.HK', ['2026-12-11'])
    patch_failure(monkeypatch, service)
    run_failed_job(service)
    run_failed_job(service)
    state = read_json(service.store.root / 'selfheal_state.json', {})
    assert state['pairs']['daily:HSI.HK']['consecutive_failures'] == 2
    assert 'daily:HSI.HK' not in service.config()['routes']
    patch_success(monkeypatch, service)
    job = service.submit('yahoo', 'daily', {'symbol': 'HSI.HK', 'rolling_days': 7})['job']
    assert service.jobs.run_one(job['id'])['status'] == 'succeeded'
    state = read_json(service.store.root / 'selfheal_state.json', {})
    assert state['pairs']['daily:HSI.HK']['consecutive_failures'] == 0
    assert events_of(service, 'failover_recovered')
    patch_failure(monkeypatch, service)
    for _ in range(3):
        run_failed_job(service)
    assert service.config()['routes']['daily:HSI.HK'] == 'eastmoney'


def test_failover_blocked_without_caliber_verification_or_switch_toggle(tmp_path, monkeypatch):
    for index, overrides in enumerate(({'caliber_verified': False}, {'failover_enabled': False})):
        service = make_service(tmp_path / f"case{index}", selfheal_config=default_config(**overrides))
        patch_failure(monkeypatch, service)
        for _ in range(3):
            run_failed_job(service)
        assert 'daily:HSI.HK' not in service.config()['routes']
        blocked = events_of(service, 'failover_blocked')
        assert len(blocked) == 1
        assert blocked[0]['consecutive_failures'] == 3
        assert not events_of(service, 'failover_switched')


def test_backup_exhaustion_stops_automatic_actions(tmp_path, monkeypatch):
    service = make_service(tmp_path, selfheal_config=default_config())
    patch_failure(monkeypatch, service)
    for _ in range(3):
        run_failed_job(service)
    assert service.config()['routes']['daily:HSI.HK'] == 'eastmoney'
    for _ in range(3):
        run_failed_job(service, source='eastmoney')
    assert service.config()['routes']['daily:HSI.HK'] == 'eastmoney'
    exhausted = events_of(service, 'failover_backup_exhausted')
    assert len(exhausted) == 1
    assert exhausted[0]['from_source'] == 'eastmoney'
    assert len(events_of(service, 'failover_switched')) == 1


def test_selfheal_off_by_default_keeps_current_behavior(tmp_path, monkeypatch):
    service = make_service(tmp_path)
    assert service.config()['selfheal'] == {'enabled': False, 'failure_threshold': 3,
                                            'reconcile': {'enabled': False, 'time': '09:30',
                                                          'publication_lag_days': 2, 'lookback_days': 15},
                                            'targets': []}
    patch_failure(monkeypatch, service)
    for _ in range(3):
        run_failed_job(service)
    assert 'daily:HSI.HK' not in service.config()['routes']
    assert service.selfheal_events(500) == []


# ---------------------------------------------------------------- 每日对账


def reconcile_service(tmp_path, *, yahoo_days, eastmoney_days, **target_overrides):
    service = make_service(tmp_path, selfheal_config=default_config(**target_overrides))
    publish_days(service, 'yahoo', 'HSI.HK', yahoo_days)
    publish_days(service, 'eastmoney', 'HSI.HK', eastmoney_days)
    return service


WINDOW = ['2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11']


def test_reconcile_detects_gap_and_submits_backfill_via_existing_planner(tmp_path):
    service = reconcile_service(tmp_path, yahoo_days=[day for day in WINDOW if day != '2026-12-10'],
                                eastmoney_days=WINDOW,
                                publication_lag_days=1, lookback_days=5, failover_enabled=False)
    result = selfheal.run_reconcile(service, now=datetime(2026, 12, 14, 10, 0, tzinfo=SH))
    assert [gap['missing_dates'] for gap in result['gaps']] == [['2026-12-10']]
    assert result['gaps'][0]['rolling_days'] == 11
    queued = service.jobs.list()
    assert len(queued) == 1
    assert queued[0]['request'] == {'source': 'yahoo', 'dataset': 'daily',
                                    'params': {'symbol': 'HSI.HK', 'rolling_days': 11}}
    submitted = events_of(service, 'reconcile_backfill_submitted')
    assert len(submitted) == 1
    assert submitted[0]['gap']['missing_dates'] == ['2026-12-10']
    assert submitted[0]['job_id'] == queued[0]['id']
    assert events_of(service, 'reconcile_check')


def test_reconcile_without_gap_takes_no_action(tmp_path):
    service = reconcile_service(tmp_path, yahoo_days=WINDOW, eastmoney_days=WINDOW,
                                publication_lag_days=1, lookback_days=5, failover_enabled=False)
    result = selfheal.run_reconcile(service, now=datetime(2026, 12, 14, 10, 0, tzinfo=SH))
    assert result['gaps'] == [] and result['submitted'] == []
    assert service.jobs.list() == []
    assert not events_of(service, 'reconcile_backfill_submitted')
    check = events_of(service, 'reconcile_check')
    assert check and check[-1]['detail'] == {'checked': 1, 'gaps': 0, 'submitted': 0, 'errors': 0}


def test_reconcile_ignores_dates_no_source_published(tmp_path):
    # 全部源都没有 2026-12-10（节假日或未发布），不得误判为缺口。
    service = reconcile_service(tmp_path, yahoo_days=[day for day in WINDOW if day != '2026-12-10'],
                                eastmoney_days=[day for day in WINDOW if day != '2026-12-10'],
                                publication_lag_days=1, lookback_days=5, failover_enabled=False)
    result = selfheal.run_reconcile(service, now=datetime(2026, 12, 14, 10, 0, tzinfo=SH))
    assert result['gaps'] == []
    assert service.jobs.list() == []


def test_reconcile_runs_once_daily_only_after_configured_time(tmp_path):
    service = reconcile_service(tmp_path, yahoo_days=WINDOW, eastmoney_days=WINDOW,
                                publication_lag_days=1, lookback_days=5, failover_enabled=False)
    service.set_selfheal_config({**default_config(publication_lag_days=1, lookback_days=5, failover_enabled=False),
                                 'reconcile': {'enabled': True, 'time': '09:30'}})
    assert selfheal.maybe_run_reconcile(service, now=datetime(2026, 12, 14, 8, 0, tzinfo=SH)) is None
    assert service.selfheal_status()['last_reconcile_date'] is None
    run = selfheal.maybe_run_reconcile(service, now=datetime(2026, 12, 14, 10, 0, tzinfo=SH))
    assert run is not None and run['checked'] == ['daily:HSI.HK']
    assert service.selfheal_status()['last_reconcile_date'] == '2026-12-14'
    assert selfheal.maybe_run_reconcile(service, now=datetime(2026, 12, 14, 11, 0, tzinfo=SH)) is None
    assert len(events_of(service, 'reconcile_check')) == 1


def test_reconcile_reports_error_when_active_source_disabled(tmp_path):
    service = reconcile_service(tmp_path, yahoo_days=[day for day in WINDOW if day != '2026-12-10'],
                                eastmoney_days=WINDOW,
                                publication_lag_days=1, lookback_days=5, failover_enabled=False)
    service.configure_source('yahoo', {}, False)
    result = selfheal.run_reconcile(service, now=datetime(2026, 12, 14, 10, 0, tzinfo=SH))
    assert len(result['gaps']) == 1 and result['submitted'] == []
    assert service.jobs.list() == []
    errors = events_of(service, 'reconcile_error')
    assert errors and '启用' in errors[0]['reason']


# ---------------------------------------------------------------- 配置校验


def test_set_config_validates_pairs_and_reports_status(tmp_path):
    service = make_service(tmp_path)
    with pytest.raises(ValueError, match='备源不能与主源相同'):
        service.set_selfheal_config({'targets': [{'dataset': 'daily', 'symbol': 'HSI.HK',
                                                  'primary': 'yahoo', 'backup': 'yahoo'}]})
    with pytest.raises(ValueError, match='自动切换需要配置备源'):
        service.set_selfheal_config({'targets': [{'dataset': 'daily', 'symbol': 'HSI.HK',
                                                  'primary': 'yahoo', 'failover_enabled': True}]})
    with pytest.raises(ValueError, match='主源不支持所选数据集'):
        service.set_selfheal_config({'targets': [{'dataset': 'fund_nav', 'symbol': 'HSI.HK',
                                                  'primary': 'eastmoney'}]})
    with pytest.raises(ValueError, match='自愈目标重复'):
        service.set_selfheal_config({'targets': [{'dataset': 'daily', 'symbol': 'HSI.HK', 'primary': 'yahoo'},
                                                 {'dataset': 'daily', 'symbol': 'HSI.HK', 'primary': 'yahoo'}]})
    saved = service.set_selfheal_config(default_config())
    assert saved['selfheal']['targets'][0]['backup'] == 'eastmoney'
    status = service.selfheal_status()
    assert status['config']['enabled'] is True
    assert status['targets'][0]['active_source'] == 'yahoo'
    assert status['targets'][0]['consecutive_failures'] == 0
    assert events_of(service, 'config_updated')


# ---------------------------------------------------------------- 多源读取兜底（路由缺失）


def test_read_fallback_uses_selfheal_active_source_when_route_missing(tmp_path):
    """路由缺失 + 多来源都有该标的时，按自愈目标的活跃源读取，而不是返回多源歧义空结果。"""
    service = make_service(tmp_path, selfheal_config=default_config())
    publish_days(service, 'yahoo', 'HSI.HK', ['2026-12-10'])
    publish_days(service, 'eastmoney', 'HSI.HK', ['2026-12-11'])
    assert 'daily:HSI.HK' not in service.config()['routes']

    result = service.observations('daily', 'HSI.HK', start='2026-12-01')
    assert result['rows'] and result['source'] == 'yahoo'
    assert 'reason' not in result

    # 显式路由仍优先：切到备源后读备源
    service.set_routes({**service.config()['routes'], 'daily:HSI.HK': 'eastmoney'})
    switched = service.observations('daily', 'HSI.HK', start='2026-12-01')
    assert switched['source'] == 'eastmoney'
    assert switched['rows'][0]['date'] == '2026-12-11'


def test_read_without_selfheal_target_keeps_ambiguity_reason(tmp_path):
    """未声明自愈目标的多源标的，行为不变：返回空结果 + 多源歧义提示。"""
    service = make_service(tmp_path)
    publish_days(service, 'yahoo', 'HSI.HK', ['2026-12-10'])
    publish_days(service, 'eastmoney', 'HSI.HK', ['2026-12-11'])

    result = service.observations('daily', 'HSI.HK', start='2026-12-01')
    assert result['rows'] == []
    assert '多个来源' in result.get('reason', '')
