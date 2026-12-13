"""task-50：IPS Phase A 测试（schema 校验正反例 + 端点往返 + 确定性渲染）。

覆盖：结构校验（移植 min≤target≤max、波动率区间、再平衡规则依赖）、语义
校验三阈值（SAA 权重和 ±1pp、风险亏损锚点、波动带 ±3pp）、POST 校验+存档
+渲染与幂等（内容寻址 policy_id）、GET 列表/全文往返、渲染确定性。
HTTP 层用 FastAPI+TestClient（routes._service monkeypatch 范式），存档落在
tmp_path 的 user_data/pbcio/ips/，不依赖生产数据。
"""

import re

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.custom.pbcio import routes
from app.custom.pbcio.ips_api import (
    IpsPolicyRequest,
    policy_id_of,
    render_ips_markdown,
    save_ips_policy,
    validate_policy,
)
from app.custom.pbcio.service import ResearchService


def make_policy(**overrides) -> dict:
    """有效基线政策（moderate 等级，各语义阈值恰好通过）。"""
    policy = {
        "name": "测试组合政策",
        "prepared_by": "PBCIO",
        "version": "1.0",
        "universe": {
            "symbols": ["000300.SH", "510500.SH"],
            "benchmark": "沪深300",
            "note": "",
        },
        "return_objective": {
            "required_nominal_return": 0.08,
            "required_real_return": 0.055,
            "calculation_basis": "按目标金额与期限的 TVM 推导",
            "narrative": "追求长期稳健增值。",
        },
        "risk_tolerance": {
            "overall_risk_level": "moderate",
            "max_acceptable_annual_loss": -0.15,
            "target_volatility_min": 0.10,
            "target_volatility_max": 0.14,
            "narrative": "可承受年度 15% 以内的亏损。",
        },
        "constraints": {
            "max_single_weight": 0.4,
            "max_sector_weight": None,
            "min_cash_weight": 0.05,
            "allocation": [
                {"asset_class": "A股", "target_weight": 0.5, "min_weight": 0.3,
                 "max_weight": 0.7, "rationale": "核心增长"},
                {"asset_class": "债券", "target_weight": 0.3, "min_weight": 0.1,
                 "max_weight": 0.5, "rationale": "稳定底仓"},
                {"asset_class": "现金", "target_weight": 0.2, "min_weight": 0.0,
                 "max_weight": 0.4, "rationale": "流动性"},
            ],
        },
        "rebalancing": {
            "rule": "threshold",
            "threshold_pp": 5.0,
            "frequency": "",
            "triggers": ["单标的偏离超过阈值"],
        },
        "liquidity_compliance": {
            "immediate_needs": 100000.0,
            "ongoing_needs": 60000.0,
            "emergency_reserve_months": 6,
            "regulations": ["证券投资基金法"],
            "narrative": "保留 6 个月支出的应急储备。",
        },
    }
    policy.update(overrides)
    return policy


def make_client(monkeypatch, tmp_path) -> TestClient:
    service = ResearchService(tmp_path)
    monkeypatch.setattr(routes, "_service", lambda _request: service)
    app = FastAPI()
    app.include_router(routes.router)
    return TestClient(app)


# ---------------------------------------------------------------------------
# 结构校验（正反例；移植语义）
# ---------------------------------------------------------------------------


def test_valid_policy_passes_structure_and_semantics():
    policy = IpsPolicyRequest.model_validate(make_policy())
    assert validate_policy(policy) == []


def test_ported_allocation_weight_range_enforced():
    """移植 ips_models.py:207-235：min≤target≤max 违反即结构错误。"""
    bad = make_policy()
    bad["constraints"]["allocation"][0]["min_weight"] = 0.9  # > target 0.5
    with pytest.raises(ValidationError, match="min_weight"):
        IpsPolicyRequest.model_validate(bad)

    bad = make_policy()
    bad["constraints"]["allocation"][0]["max_weight"] = 0.4  # < target 0.5
    with pytest.raises(ValidationError, match="max_weight"):
        IpsPolicyRequest.model_validate(bad)


def test_structural_errors_return_422(tmp_path, monkeypatch):
    client = make_client(monkeypatch, tmp_path)

    duplicate = make_policy()
    duplicate["universe"]["symbols"] = ["000300.SH", "000300.SH"]
    assert client.post("/api/custom/pbcio/ips", json=duplicate).status_code == 422

    too_few = make_policy()
    too_few["universe"]["symbols"] = ["000300.SH"]
    assert client.post("/api/custom/pbcio/ips", json=too_few).status_code == 422

    vol_inverted = make_policy()
    vol_inverted["risk_tolerance"]["target_volatility_min"] = 0.2
    vol_inverted["risk_tolerance"]["target_volatility_max"] = 0.1
    assert client.post("/api/custom/pbcio/ips", json=vol_inverted).status_code == 422

    no_threshold = make_policy()
    no_threshold["rebalancing"] = {"rule": "threshold", "threshold_pp": None,
                                   "frequency": "", "triggers": []}
    assert client.post("/api/custom/pbcio/ips", json=no_threshold).status_code == 422


# ---------------------------------------------------------------------------
# 语义校验（移植三阈值）
# ---------------------------------------------------------------------------


def test_semantic_saa_weight_sum_issue():
    bad = make_policy()
    bad["constraints"]["allocation"][0]["target_weight"] = 0.6  # 合计 1.1
    issues = validate_policy(IpsPolicyRequest.model_validate(bad))
    assert [issue["code"] for issue in issues] == ["saa_weight_sum"]


def test_semantic_risk_loss_anchor_issue():
    """moderate 锚点 -15%：声明 -25%（更宽松）即不一致。"""
    bad = make_policy()
    bad["risk_tolerance"]["max_acceptable_annual_loss"] = -0.25
    issues = validate_policy(IpsPolicyRequest.model_validate(bad))
    assert [issue["code"] for issue in issues] == ["risk_loss_anchor"]


def test_semantic_vol_band_issue_with_3pp_tolerance():
    """conservative 带 4%–8%（±3pp）：目标 30%–35% 不相交。"""
    bad = make_policy()
    bad["risk_tolerance"]["overall_risk_level"] = "conservative"
    bad["risk_tolerance"]["max_acceptable_annual_loss"] = -0.05
    bad["risk_tolerance"]["target_volatility_min"] = 0.30
    bad["risk_tolerance"]["target_volatility_max"] = 0.35
    issues = validate_policy(IpsPolicyRequest.model_validate(bad))
    assert [issue["code"] for issue in issues] == ["risk_vol_band"]


def test_semantic_issue_returns_400_without_archive(tmp_path, monkeypatch):
    client = make_client(monkeypatch, tmp_path)
    bad = make_policy()
    bad["constraints"]["allocation"][0]["target_weight"] = 0.6
    response = client.post("/api/custom/pbcio/ips", json=bad)
    assert response.status_code == 400
    detail = response.json()["detail"]
    assert detail["code"] == "ips_invalid"
    assert detail["issues"][0]["code"] == "saa_weight_sum"
    ips_dir = tmp_path / "user_data" / "pbcio" / "ips"
    assert not ips_dir.exists() or not list(ips_dir.glob("ips_*.json"))


# ---------------------------------------------------------------------------
# 端点：校验 + 存档 + 渲染，幂等，GET 往返
# ---------------------------------------------------------------------------


def test_post_renders_and_archives(tmp_path, monkeypatch):
    client = make_client(monkeypatch, tmp_path)
    response = client.post("/api/custom/pbcio/ips", json=make_policy())
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["valid"] is True and data["issues"] == []
    assert re.fullmatch(r"[0-9a-f]{16}", data["policy_id"])
    markdown = data["markdown"]
    for heading in ("# 投资政策声明书（IPS）", "## 一、执行摘要", "## 二、标的池",
                    "## 三、收益目标", "## 四、风险承受能力", "## 五、投资约束",
                    "## 六、再平衡规则", "## 七、流动性与合规约束",
                    "## 八、风险披露与合规声明"):
        assert heading in markdown
    assert "000300.SH" in markdown and "510500.SH" in markdown
    assert "平衡（moderate）" in markdown
    assert "战略配置（SAA）" in markdown
    assert "确定性，无 LLM 参与" in markdown
    files = list((tmp_path / "user_data" / "pbcio" / "ips").glob("ips_*.json"))
    assert len(files) == 1


def test_post_is_idempotent_by_content_address(tmp_path, monkeypatch):
    client = make_client(monkeypatch, tmp_path)
    first = client.post("/api/custom/pbcio/ips", json=make_policy()).json()
    second = client.post("/api/custom/pbcio/ips", json=make_policy()).json()
    assert first["policy_id"] == second["policy_id"]
    ips_dir = tmp_path / "user_data" / "pbcio" / "ips"
    assert len(list(ips_dir.glob("ips_*.json"))) == 1
    listing = client.get("/api/custom/pbcio/ips").json()
    assert listing["count"] == 1
    assert listing["items"][0]["policy_id"] == first["policy_id"]
    assert listing["items"][0]["symbols_count"] == 2


def test_get_roundtrip_returns_policy_and_markdown(tmp_path, monkeypatch):
    client = make_client(monkeypatch, tmp_path)
    posted = client.post("/api/custom/pbcio/ips", json=make_policy()).json()
    record = client.get(
        "/api/custom/pbcio/ips", params={"policy_id": posted["policy_id"]}
    ).json()
    assert record["policy_id"] == posted["policy_id"]
    assert record["schema"] == "pbcio.ips.v1"
    assert record["policy"] == make_policy()
    assert record["markdown"] == posted["markdown"]
    missing = client.get("/api/custom/pbcio/ips", params={"policy_id": "f" * 16})
    assert missing.status_code == 404


# ---------------------------------------------------------------------------
# 确定性渲染
# ---------------------------------------------------------------------------


def test_render_is_deterministic_and_pure():
    policy = make_policy()
    rendered_a = render_ips_markdown(policy, policy_id="a" * 16, prepared_on="2026-12-13")
    rendered_b = render_ips_markdown(policy, policy_id="a" * 16, prepared_on="2026-12-13")
    assert rendered_a == rendered_b
    assert "政策标识：" + "a" * 16 in rendered_a
    assert "不构成投资建议" in rendered_a


def test_policy_id_is_stable_content_address():
    a = IpsPolicyRequest.model_validate(make_policy())
    b = IpsPolicyRequest.model_validate(make_policy())
    assert policy_id_of(a) == policy_id_of(b)
    changed = make_policy()
    changed["name"] = "另一个政策"
    assert policy_id_of(IpsPolicyRequest.model_validate(changed)) != policy_id_of(a)


def test_save_rejects_semantic_issues_with_http_400(tmp_path):
    service = ResearchService(tmp_path)
    bad = make_policy()
    bad["risk_tolerance"]["max_acceptable_annual_loss"] = -0.25
    policy = IpsPolicyRequest.model_validate(bad)
    with pytest.raises(Exception) as excinfo:
        save_ips_policy(service, policy)
    assert getattr(excinfo.value, "status_code", None) == 400
