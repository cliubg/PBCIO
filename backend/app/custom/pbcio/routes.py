"""Management and read endpoints for the PBCIO research service."""
from __future__ import annotations

import asyncio
import hashlib
import json
from contextlib import asynccontextmanager
from datetime import date
from pathlib import Path
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from app.api.auth import require_management
from app.data_providers.pbcio_demo.schema import DemoSampleError

from .ips_api import IpsPolicyRequest, get_ips_policy, save_ips_policy
from .opt_api import PortfolioOptimizeRequest, optimize_portfolio, portfolio_symbols
from .opt_scenario import ScenarioRequest, run_scenario
from .opt_single import SingleOptimizeRequest, optimize_single
from .service import get_service
from .store import read_json


@asynccontextmanager
async def research_lifespan(app):
    def version():
        repo = getattr(app.state, "repo", None)
        if repo is None:
            return ""
        service = get_service(repo.store.data_dir, repo)
        config = service.config()
        public = {"routes": config["routes"], "enabled": {key: value.get("enabled") for key, value in config["sources"].items()}}
        fingerprint = hashlib.sha256(json.dumps(public, sort_keys=True).encode()).hexdigest()[:16]
        return str(service.store.manifest()["generation"]) + ":" + fingerprint

    providers = getattr(app.state, "data_version_providers", None)
    if providers is None:
        providers = {}
        app.state.data_version_providers = providers
    providers["research"] = version
    try:
        yield
    finally:
        providers.pop("research", None)
        repo = getattr(app.state, "repo", None)
        if repo is not None:
            await asyncio.to_thread(get_service(repo.store.data_dir, repo).jobs.close)


router = APIRouter(prefix="/api/custom/pbcio", tags=["PBCIO research"], lifespan=research_lifespan)
_MANAGE = [Depends(require_management)]


@router.get("/runtime")
def runtime(request: Request):
    from app.pbcio_runtime import runtime_identity

    return runtime_identity(request.app.state.repo.store.data_dir)


def _service(request: Request):
    repo = request.app.state.repo
    return get_service(repo.store.data_dir, repo)


class SourceConfig(BaseModel):
    config: dict[str, Any] = Field(default_factory=dict)
    enabled: bool | None = None


class CredentialMigrationRequest(BaseModel):
    dry_run: bool = True


class SyncRequest(BaseModel):
    source: str = Field(min_length=1, max_length=64)
    dataset: str = Field(min_length=1, max_length=64)
    params: dict[str, Any] = Field(default_factory=dict)
    priority: int = Field(1, ge=0, le=10)


class ScheduleRequest(BaseModel):
    schedules: list[dict] = Field(max_length=100)


class RoutingRequest(BaseModel):
    routes: dict[str, str] = Field(max_length=500)


class RoutePreviewRequest(BaseModel):
    dataset: str = Field(min_length=1, max_length=64)
    source: str = Field(min_length=1, max_length=64)
    symbol: str = Field(default="", max_length=80)
    scope: str = "symbol"


class RouteApplyRequest(RoutePreviewRequest):
    preview_token: str = Field(pattern=r"^[a-f0-9]{64}$")
    acknowledge_changes: bool = False
    update_schedule: bool = True


class RouteRollbackRequest(BaseModel):
    event_id: str = Field(pattern=r"^[a-f0-9]{32}$")


class FavoriteRequest(BaseModel):
    symbol: str = Field(min_length=1, max_length=80)
    enabled: bool = True


class ReminderRequest(BaseModel):
    symbol: str = Field(min_length=1, max_length=80)
    level: float = Field(gt=0, allow_inf_nan=False)
    direction: str
    reminder_id: str = ""
    enabled: bool = True


class ComparisonRequest(BaseModel):
    symbols: list[str] = Field(min_length=1, max_length=8)
    start_date: date
    end_date: date
    dataset: str = "daily"


@router.get("/catalog")
def catalog(
    request: Request, q: str = Query("", max_length=120), market: str = "", asset_type: str = "",
    category: str = "", operation: str = "", investment: str = "", invest_type: str = Query("", max_length=80), exchange: str = "", security_type: str = "", common_only: bool = False, offset: int = Query(0, ge=0), limit: int = Query(50, ge=1, le=100000),
):
    return _service(request).catalog(q=q, market=market, asset_type=asset_type, category=category, operation=operation, investment=investment, invest_type=invest_type, exchange=exchange, security_type=security_type, common_only=common_only, offset=offset, limit=limit)


@router.get("/index-analysis")
def index_analysis(
    request: Request,
    symbol: str = Query(..., min_length=1, max_length=32),
    bond_market: str = Query("CN", pattern="^(CN|US)$"),
):
    return _service(request).index_analysis(symbol, bond_market)


@router.get("/index-erp-band")
def index_erp_band(
    request: Request,
    symbol: str = Query(..., min_length=1, max_length=32),
):
    return _service(request).index_erp_band(symbol)


@router.get("/index-market-environment")
def index_market_environment(
    request: Request,
    benchmark: Annotated[list[str] | None, Query()] = None,
    bond_market: Annotated[list[str] | None, Query()] = None,
    as_of: date | None = None,
):
    try:
        return _service(request).index_market_environment(
            benchmark or [],
            bond_market or [],
            as_of,
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.get("/index-risk-matrix")
def index_risk_matrix(request: Request):
    return _service(request).index_risk_matrix()


@router.get("/index-market-overview")
def index_market_overview(request: Request, days: int = Query(366, ge=30, le=2000)):
    return _service(request).index_market_overview(days)


@router.get("/index-coverage")
def index_coverage(request: Request):
    return _service(request).index_coverage()


@router.get("/index-relative")
def index_relative(
    request: Request,
    symbol: str = Query(..., min_length=1, max_length=32),
    benchmark: str = Query(..., min_length=1, max_length=32),
    start_date: date | None = None,
    end_date: date | None = None,
):
    try:
        return _service(request).index_relative(
            symbol, benchmark,
            start_date.isoformat() if start_date else "",
            end_date.isoformat() if end_date else "",
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.get("/index-cross-section")
def index_cross_section(
    request: Request,
    market: str = Query("CN", pattern="^(CN|HK|US)$"),
    category: str = Query("宽基", max_length=20),
    days: int = Query(366, ge=30, le=2000),
    limit: int = Query(20, ge=1, le=30),
    offset: int = Query(0, ge=0),
):
    return _service(request).index_cross_section(market, category, days, limit, offset)


@router.get("/sources")
def sources(request: Request):
    return _service(request).sources()


@router.get("/usage")
def usage(request: Request):
    """QuotaBlock（task-44）：当日上游 API 调用计数与套餐上限。"""
    return _service(request).usage()


@router.get("/samples")
def samples(request: Request):
    from .sample_service import catalog, error_detail, get_sample_provider

    try:
        return catalog(get_sample_provider(request))
    except DemoSampleError as exc:
        status, detail = error_detail(exc)
        raise HTTPException(status, detail) from exc


@router.get("/samples/{bundle_id}")
def sample_manifest(request: Request, bundle_id: str):
    from .sample_service import error_detail, get_sample_provider, manifest

    try:
        return manifest(get_sample_provider(request), bundle_id)
    except DemoSampleError as exc:
        status, detail = error_detail(exc, bundle_id=bundle_id)
        raise HTTPException(status, detail) from exc


@router.get("/samples/{bundle_id}/health")
def sample_health(request: Request, bundle_id: str):
    from .sample_service import error_detail, get_sample_provider, health

    try:
        return health(get_sample_provider(request), bundle_id)
    except DemoSampleError as exc:
        status, detail = error_detail(exc, bundle_id=bundle_id)
        raise HTTPException(status, detail) from exc


@router.post("/sources/credentials/migrate", dependencies=_MANAGE)
def migrate_credentials(request: Request, body: CredentialMigrationRequest):
    try:
        return _service(request).migrate_source_credentials(dry_run=body.dry_run)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.put("/sources/{name}", dependencies=_MANAGE)
def configure_source(request: Request, name: str, body: SourceConfig):
    try:
        return _service(request).configure_source(name, body.config, body.enabled)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.post('/sources/{name}/test', dependencies=_MANAGE)
def test_source_connection(request: Request, name: str):
    try:
        return _service(request).test_source_connection(name)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.get("/coverage")
def coverage(request: Request):
    service = _service(request)
    return {"datasets": service.store.coverage(), "generation": service.store.manifest()["generation"]}


@router.get("/observations/{dataset}")
def observations(
    request: Request, dataset: str, symbol: str = Query("", max_length=80), source: str = "",
    data_mode: str = Query("published", pattern=r"^(sample|published)$"),
    bundle_id: str = "", asset_type: str = "",
    start_date: date | None = None, end_date: date | None = None, limit: int = Query(5000, ge=1, le=100000),
    table: str = "", period_end: str = "", currency: str = "", accession: str = "", form: str = "",
    term_years: float | None = Query(None, gt=0, le=100),
    manager_as_of: date | None = None, share_class: str = Query("", pattern=r"^[A-Z]?$"),
):
    if data_mode == "sample":
        from .sample_service import error_detail, get_sample_provider, observation

        try:
            return observation(
                get_sample_provider(request),
                bundle_id,
                dataset,
                {
                    "asset_type": asset_type,
                    "symbol": symbol,
                    "start_date": start_date.isoformat() if start_date else "",
                    "end_date": end_date.isoformat() if end_date else "",
                },
                source=source,
            )
        except DemoSampleError as exc:
            status, detail = error_detail(exc, dataset=dataset, bundle_id=bundle_id)
            raise HTTPException(status, detail) from exc
    try:
        return _service(request).observations(
            dataset, symbol, source=source,
            start=start_date.isoformat() if start_date else "", end=end_date.isoformat() if end_date else "", limit=limit,
            filters={"table": table, "period_end": period_end, "currency": currency, "accession": accession, "form": form,
                     "source_share_class": share_class,
                     **({"term_years": term_years} if term_years is not None else {}),
                     **({"manager_as_of": manager_as_of.isoformat()} if manager_as_of else {})},
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.post("/sync", dependencies=_MANAGE)
def sync(request: Request, body: SyncRequest):
    try:
        return _service(request).submit(body.source, body.dataset, body.params, body.priority)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.get("/jobs")
def jobs(request: Request, limit: int = Query(100, ge=1, le=10000), summary: bool = False):
    worker = _service(request).jobs
    return {"jobs": worker.list_summaries(limit) if summary else worker.list(limit)}


@router.get("/jobs/{job_id}")
def job(request: Request, job_id: str):
    try:
        return {"job": _service(request).jobs.get(job_id)}
    except (ValueError, KeyError) as exc:
        raise HTTPException(404, "任务不存在") from exc


@router.post("/jobs/{job_id}/retry", dependencies=_MANAGE)
def retry(request: Request, job_id: str):
    try:
        return {"job": _service(request).jobs.retry(job_id)}
    except (ValueError, KeyError) as exc:
        raise HTTPException(404, "任务不存在") from exc


@router.put("/schedules", dependencies=_MANAGE)
def schedules(request: Request, body: ScheduleRequest):
    try:
        return _service(request).set_schedules(body.schedules)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.put("/routes", dependencies=_MANAGE)
def routing(request: Request, body: RoutingRequest):
    try:
        return _service(request).set_routes(body.routes)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.post("/routes/preview")
def route_preview(request: Request, body: RoutePreviewRequest):
    from .routing import preview

    try:
        return preview(_service(request), **body.model_dump())
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.post("/routes/apply", dependencies=_MANAGE)
def route_apply(request: Request, body: RouteApplyRequest):
    from .routing import apply

    try:
        return apply(_service(request), **body.model_dump())
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.get("/routes/events")
def route_events(request: Request):
    return {"events": read_json(_service(request).store.root / "route_events.json", [])[-100:]}


@router.post("/routes/rollback", dependencies=_MANAGE)
def route_rollback(request: Request, body: RouteRollbackRequest):
    from .routing import rollback

    try:
        return rollback(_service(request), body.event_id)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


class SelfhealConfigRequest(BaseModel):
    enabled: bool = False
    failure_threshold: int = Field(3, ge=1, le=10)
    reconcile: dict[str, Any] = Field(default_factory=dict)
    targets: list[dict[str, Any]] = Field(default_factory=list, max_length=50)


@router.get("/selfheal/status")
def selfheal_status(request: Request):
    return _service(request).selfheal_status()


@router.get("/selfheal/events")
def selfheal_events(request: Request, limit: int = Query(100, ge=1, le=500)):
    return {"events": _service(request).selfheal_events(limit)}


@router.put("/selfheal/config", dependencies=_MANAGE)
def selfheal_config(request: Request, body: SelfhealConfigRequest):
    try:
        return _service(request).set_selfheal_config(body.model_dump())
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.post("/compare")
def compare(request: Request, body: ComparisonRequest):
    if body.start_date > body.end_date:
        raise HTTPException(400, "起始日应早于或等于截止日")
    if body.dataset not in {"daily", "series"}:
        raise HTTPException(400, "比较数据集无效")
    return _service(request).compare(body.symbols, body.start_date.isoformat(), body.end_date.isoformat(), body.dataset)


@router.post("/portfolio/optimize")
def portfolio_optimize(request: Request, body: PortfolioOptimizeRequest):
    """组合优化（task-30）：数据不足/约束不可行 → available=false（200）。"""
    return optimize_portfolio(_service(request).store, body)


@router.post("/single/optimize")
def single_optimize(request: Request, body: SingleOptimizeRequest):
    """单资产稳健优化（S1，task-71）：结构性错误 → 422；数据/执行失败 → 200 + available=false。"""
    return optimize_single(request, body)


@router.get("/portfolio/symbols")
def portfolio_symbols_route(request: Request, source: str = "tushare"):
    """组合优化标的池（task-42）：manifest 派生、只读。"""
    return portfolio_symbols(_service(request).store, source)


@router.post("/portfolio/scenario")
def portfolio_scenario(request: Request, body: ScenarioRequest):
    """组合情景回放（P3b，task-71）：结构性错误 → 422；数据/窗口问题 → available=false。"""
    return run_scenario(_service(request).store, body)


@router.get("/ips")
def ips_get(request: Request, policy_id: str | None = Query(None, max_length=64)):
    """IPS 存档（task-50 Phase A）：无参=摘要列表，带 policy_id=全文+渲染文档。"""
    return get_ips_policy(_service(request), policy_id)


@router.post("/ips")
def ips_post(request: Request, body: IpsPolicyRequest):
    """IPS 校验+存档+渲染（task-50 Phase A，幂等）：结构错误 422、语义问题 400。"""
    return save_ips_policy(_service(request), body)


@router.get("/credit-spread")
def spread(
    request: Request, credit_symbol: str, benchmark_symbol: str,
    term_years: float = Query(3, gt=0, le=100), start_date: date | None = None, end_date: date | None = None,
    benchmark_term_years: float | None = Query(None, gt=0, le=100),
):
    return _service(request).spread(
        credit_symbol, benchmark_symbol, term_years,
        start_date.isoformat() if start_date else "", end_date.isoformat() if end_date else "",
        benchmark_term_years,
    )


@router.get("/bond-spread")
def bond_spread(
    request: Request, symbol: str = Query(min_length=1, max_length=80),
    benchmark_symbol: str = Query(min_length=1, max_length=80),
    start_date: date | None = None, end_date: date | None = None,
):
    try:
        return _service(request).bond_spread(
            symbol, benchmark_symbol, start_date.isoformat() if start_date else "",
            end_date.isoformat() if end_date else "",
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.get("/technical")
def technical(request: Request, symbol: str, start_date: date | None = None, end_date: date | None = None):
    return _service(request).technical(
        symbol, start_date.isoformat() if start_date else "",
        end_date.isoformat() if end_date else "",
    )


@router.get("/financial-metrics")
def financial_metrics(request: Request, symbol: str, period: date, currency: str, accession: str = "", period_start: date | None = None):
    return _service(request).financial_metrics(symbol, period.isoformat(), currency, accession, period_start.isoformat() if period_start else "")


@router.get("/fund-performance")
def fund_performance(request: Request, symbol: str, benchmark: str, start_date: date, end_date: date):
    if start_date > end_date:
        raise HTTPException(400, "起始日应早于或等于截止日")
    return _service(request).fund_performance(symbol, benchmark, start_date.isoformat(), end_date.isoformat())


@router.get("/funds/{symbol}/performance-windows")
def fund_performance_windows_route(request: Request, symbol: str, as_of: str = ""):
    """从已发布基金净值计算常见窗口收益，不依赖本机 fund.db 快照。"""
    return _service(request).fund_performance_windows(symbol, as_of)


@router.get("/funds/{symbol}/timing")
def fund_timing_route(request: Request, symbol: str, benchmark: str = "000300.SH", start_date: str = "", end_date: str = ""):
    """Treynor-Mazuy 择时回归：公开净值与基准日线自算，非 Wind 原口径。"""
    return _service(request).fund_timing_metrics(symbol, benchmark, start_date, end_date)


@router.get("/funds/{symbol}/style")
def fund_style_route(request: Request, symbol: str, lv: str, lg: str, sv: str, sg: str, bond: str,
                     source: str = "", start_date: str = "", end_date: str = ""):
    """五因子风格暴露回归：需提供五类风格指数代码，公开数据自算，非 Wind 原口径。"""
    return _service(request).fund_style_exposures(symbol, {"lv": lv, "lg": lg, "sv": sv, "sg": sg, "bond": bond}, source, start_date, end_date)


@router.get("/futures-basis")
def basis(
    request: Request, contract: str, spot: str, expiry_date: date,
    start_date: date | None = None, end_date: date | None = None,
):
    try:
        return _service(request).basis(
            contract, spot, expiry_date.isoformat(),
            start_date.isoformat() if start_date else "", end_date.isoformat() if end_date else "",
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.get("/futures-matrix")
def futures_matrix(request: Request, product: str, as_of: date):
    try:
        return _service(request).futures_matrix(product, as_of.isoformat())
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.get("/favorites")
def favorites(request: Request):
    return {"symbols": _service(request).config()["favorites"]}


@router.post("/favorites", dependencies=_MANAGE)
def save_favorite(request: Request, body: FavoriteRequest):
    return _service(request).favorite(body.symbol, body.enabled)


@router.get("/reminders")
def reminders(request: Request):
    return _service(request).reminders()


@router.post("/reminders", dependencies=_MANAGE)
def save_reminder(request: Request, body: ReminderRequest):
    try:
        return _service(request).save_reminder(body.symbol, body.level, body.direction, reminder_id=body.reminder_id, enabled=body.enabled)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


# ---------- 资产罗盘只读接口（页面与 AI 助手共用） ----------
@router.get("/compass/snapshots")
def compass_snapshots():
    from . import compass

    try:
        return compass.list_snapshots()
    except ValueError as exc:
        raise HTTPException(503, str(exc)) from exc


@router.get("/compass/snapshot")
def compass_snapshot(date: str = ""):
    from . import compass

    try:
        return compass.get_snapshot(date or None)
    except ValueError as exc:
        raise HTTPException(404, str(exc)) from exc


@router.get("/compass/compare")
def compass_compare(from_date: str, to_date: str):
    from . import compass

    try:
        return compass.compare_snapshots(from_date, to_date)
    except ValueError as exc:
        raise HTTPException(404, str(exc)) from exc


@router.get("/compass/asset")
def compass_asset(name: str, date: str = ""):
    from . import compass

    try:
        return compass.explain_asset(name, date or None)
    except ValueError as exc:
        raise HTTPException(404, str(exc)) from exc


def _research_core_store(request: Request):
    from app.research_core.news import NewsStore

    repo = getattr(request.app.state, "repo", None)
    if repo is None:
        raise HTTPException(status_code=503, detail="数据目录不可用")
    return NewsStore(Path(repo.store.data_dir) / "user_data" / "research_core" / "news.db")


@router.get("/research/news")
def research_news(request: Request, query: str = "", source: str = "", limit: int = 20):
    """读取独立资讯内核落库的新闻，返回可引用字段；为空时返回空列表，不编造。"""
    store = _research_core_store(request)
    items = store.search(query, limit=max(1, min(limit, 100)), source=source) if query else store.recent(limit=max(1, min(limit, 100)), source=source)
    return {
        "items": [
            {**item.citation(), "summary": item.summary, "tags": list(item.tags), "source_kind": item.source_kind}
            for item in items
        ],
        "count": len(items),
    }


@router.get("/research/knowledge/coverage")
def research_knowledge_coverage(request: Request, topics: str = ""):
    """按主题词扫描知识库归档覆盖；主题词用逗号分隔。"""
    from app.research_core.knowledge import topic_coverage

    terms = [part.strip() for part in topics.replace("，", ",").split(",") if part.strip()]
    return {"topics": topic_coverage(_research_core_store(request), terms)}


@router.get("/research/framework/{name}")
def research_framework(request: Request, name: str):
    """读取当前生效的分析框架和版本历史；底层基线单独返回。"""
    from app.research_core.framework import FrameworkStore

    repo = getattr(request.app.state, "repo", None)
    if repo is None:
        raise HTTPException(status_code=503, detail="数据目录不可用")
    store = FrameworkStore(Path(repo.store.data_dir) / "user_data" / "research_core" / "frameworks.db")
    active = store.active(name)
    if active is None:
        raise HTTPException(status_code=404, detail=f"未找到分析框架 {name}")
    baseline = store.get_baseline(active["baseline_method"], active["baseline_version"])
    return {"framework": active, "versions": store.versions(name), "baseline": baseline}


@router.get("/research/coverage-map")
def research_coverage_map(request: Request):
    """按资产类别检查数据管理覆盖，显式返回缺失数据源及不可移植的本机快照来源。"""
    from app.research_core.coverage import evaluate_asset_coverage

    service = _service(request)
    return {"assets": evaluate_asset_coverage(service.store.coverage())}


class FrameworkChangeRequest(BaseModel):
    changes: dict[str, Any]
    note: str = ""


def _framework_store(request: Request):
    from app.research_core.framework import FrameworkStore

    repo = getattr(request.app.state, "repo", None)
    if repo is None:
        raise HTTPException(status_code=503, detail="数据目录不可用")
    return FrameworkStore(Path(repo.store.data_dir) / "user_data" / "research_core" / "frameworks.db")


@router.post("/research/framework/{name}/propose")
def research_framework_propose(request: Request, name: str, body: FrameworkChangeRequest):
    """提交分析框架反馈草稿；不立即生效，等待 confirm 明确确认。"""
    from app.research_core.framework import FrameworkError

    try:
        return {"draft": _framework_store(request).propose(name, body.changes, note=body.note)}
    except FrameworkError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/research/framework/confirm/{version_id}")
def research_framework_confirm(request: Request, version_id: str):
    """确认草稿并生效；底层方法与口径基线不能被本接口修改。"""
    from app.research_core.framework import FrameworkError

    try:
        return {"framework": _framework_store(request).confirm(version_id)}
    except FrameworkError as exc:
        status = 404 if "未找到" in str(exc) else 400
        raise HTTPException(status_code=status, detail=str(exc)) from exc


@router.post("/research/framework/{name}/rollback/{target_version}")
def research_framework_rollback(request: Request, name: str, target_version: int, body: dict | None = None):
    """回滚到历史版本：生成新的生效版本，保留完整版本历史。"""
    from app.research_core.framework import FrameworkError

    try:
        note = str((body or {}).get("note") or "")
        return {"framework": _framework_store(request).rollback(name, target_version, note=note)}
    except FrameworkError as exc:
        status = 404 if "未找到" in str(exc) else 400
        raise HTTPException(status_code=status, detail=str(exc)) from exc


@router.get("/research/overview")
def research_overview(request: Request):
    """统一研究工作台概览：市场覆盖、策略状态、组合标的池、资讯统计、知识库统计与生效框架。"""
    from app.custom.pbcio_quant.service import QuantService
    from app.research_core.coverage import evaluate_asset_coverage
    from app.research_core.framework import FrameworkStore
    from app.research_core.news import NewsStore

    repo = getattr(request.app.state, "repo", None)
    if repo is None:
        raise HTTPException(status_code=503, detail="数据目录不可用")
    service = _service(request)
    data_dir = Path(repo.store.data_dir)
    news_store = NewsStore(data_dir / "user_data" / "research_core" / "news.db")
    framework_store = FrameworkStore(data_dir / "user_data" / "research_core" / "frameworks.db")
    try:
        strategies = QuantService(data_dir).list_strategies()
    except Exception:  # noqa: BLE001 - 某模块不可用不拖垮整个概览
        strategies = []
    try:
        portfolio = portfolio_symbols(service.store, "tushare")
    except Exception:  # noqa: BLE001
        portfolio = {"source": "tushare", "symbols": []}
    return {
        "coverage": evaluate_asset_coverage(service.store.coverage()),
        "strategies": [
            {key: item.get(key) for key in ("id", "name", "status", "health", "last_inference_health", "input_as_of", "reason")}
            for item in strategies
        ],
        "portfolio": {"source": portfolio.get("source"), "symbol_count": len(portfolio.get("symbols") or [])},
        "news": news_store.stats(),
        "knowledge": news_store.stats(),
        "frameworks": framework_store.active_frameworks(),
    }
