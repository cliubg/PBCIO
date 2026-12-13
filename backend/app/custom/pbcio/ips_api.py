"""IPS 投资政策声明工作流后端 Phase A（task-50）：schema 校验 + 存档 + 确定性渲染。

政策要素（2026-12-13 派单口径）：标的池 / 预期收益 / 风险容忍度 / 约束
（单标的上限、行业上限、最低现金、战略配置）/ 再平衡规则 / 流动性与合规约束。

确定性：无 LLM 也输出完整 Markdown 政策文档（Phase B 才接 assistant 起草）。
错误分层对齐 opt 先例（opt_api.py:1-13）：结构性入参错误 → pydantic 422；
语义校验问题 → HTTP 400 + issues 列表（不存档）；成功 → 校验 + 存档 + 渲染。
POST 幂等：policy_id = 规范化 policy 内容 sha256 前 16 位，同内容重复提交
落同一文件（内容寻址 + write_json 原子写，无需读改写锁）。

存档位置：data_dir/user_data/pbcio/ips/ips_<policy_id>.json（与既有
research.json 同级，write_json(private=True) 原子落盘）。

Ported from ai-wealthpilot (MIT, Copyright (c) 2026 Michelia-L) —
以下片段按 MIT 许可移植，保留来源标注：
- src/agents/ips_models.py:14-21   RiskToleranceLevel 五级枚举（原样）
- src/agents/ips_models.py:207-235 AssetAllocationTarget min≤target≤max
  校验语义（权重 [0,1] 区间约束与报错文案风格）
- src/config.py:405-414            RISK_VOLATILITY_BANDS 五级波动带与
  SAA_VOLATILITY_TOLERANCE_PP=0.03（±3pp 容差）
- src/agents/ips_agents.py         风险等级最大可接受年亏损锚点
  −5%/−10%/−15%/−20%/−30%（生成器提示词中的单一数据源数字）
- src/agents/ips_storage.py:201+   Markdown 导出的中文章节标签与表格结构
不搬：LangGraph/PydanticAI 工作流、LLM agents、PDF 导出（fpdf2 为 LGPL）。
"""

from __future__ import annotations

import hashlib
import json
import re
from datetime import UTC, datetime
from enum import StrEnum
from pathlib import Path
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, Field, model_validator

from .store import read_json, write_json

SCHEMA_ID = "pbcio.ips.v1"

# --- 移植自 ai-wealthpilot src/config.py:405-414 ---------------------------
RISK_VOLATILITY_BANDS: dict[str, tuple[float, float]] = {
    "conservative": (0.04, 0.08),
    "moderately_conservative": (0.08, 0.12),
    "moderate": (0.10, 0.15),
    "moderately_aggressive": (0.13, 0.18),
    "aggressive": (0.16, 0.25),
}
SAA_VOLATILITY_TOLERANCE_PP = 0.03

# 移植自 ips_agents.py 生成器提示词：max_acceptable_annual_loss 按等级取锚点
RISK_LOSS_ANCHORS: dict[str, float] = {
    "conservative": -0.05,
    "moderately_conservative": -0.10,
    "moderate": -0.15,
    "moderately_aggressive": -0.20,
    "aggressive": -0.30,
}

RISK_LEVEL_LABELS: dict[str, str] = {
    "conservative": "保守",
    "moderately_conservative": "稳健",
    "moderate": "平衡",
    "moderately_aggressive": "成长",
    "aggressive": "进取",
}

REBALANCE_RULE_LABELS: dict[str, str] = {
    "threshold": "阈值触发",
    "calendar": "定期",
    "both": "阈值触发 + 定期",
}

# 战略配置权重和与 1 的允许偏差（移植 validate_saa_node 的 |Σw−1|>0.01 CRITICAL）
SAA_WEIGHT_SUM_TOLERANCE = 0.01

_SYMBOL_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,31}")


class RiskToleranceLevel(StrEnum):
    """风险承受能力五级枚举（原样移植 ips_models.py:14-21）。"""

    CONSERVATIVE = "conservative"
    MODERATELY_CONSERVATIVE = "moderately_conservative"
    MODERATE = "moderate"
    MODERATELY_AGGRESSIVE = "moderately_aggressive"
    AGGRESSIVE = "aggressive"


# ---------------------------------------------------------------------------
# Schema（结构性错误由 pydantic → HTTP 422）
# ---------------------------------------------------------------------------


class IpsUniverse(BaseModel):
    """标的池：Phase A 只收池内代码（池清单由 GET /portfolio/symbols 提供）。"""

    symbols: list[str] = Field(min_length=2, max_length=50)
    benchmark: str = Field("", max_length=128)
    note: str = Field("", max_length=500)

    @model_validator(mode="after")
    def _check_symbols(self) -> IpsUniverse:
        cleaned = [symbol.strip() for symbol in self.symbols]
        if any(not symbol for symbol in cleaned):
            raise ValueError("标的代码不能为空")
        if len(set(cleaned)) != len(cleaned):
            raise ValueError("标的池存在重复代码")
        invalid = next(
            (symbol for symbol in cleaned if not _SYMBOL_RE.fullmatch(symbol)), None
        )
        if invalid is not None:
            raise ValueError(f"标的代码格式无效：{invalid}")
        self.symbols = cleaned
        return self


class IpsReturnObjective(BaseModel):
    """收益目标（预期收益要求）。"""

    required_nominal_return: float = Field(ge=-0.05, le=0.5)
    required_real_return: float = Field(ge=-0.05, le=0.5)
    calculation_basis: str = Field("", max_length=1000)
    narrative: str = Field("", max_length=2000)


class IpsRiskTolerance(BaseModel):
    """风险容忍度：等级 + 最大可接受年亏损 + 目标波动率区间。"""

    overall_risk_level: RiskToleranceLevel
    max_acceptable_annual_loss: float = Field(le=0.0, ge=-0.5)
    target_volatility_min: float = Field(ge=0.0, le=1.0)
    target_volatility_max: float = Field(ge=0.0, le=1.0)
    narrative: str = Field("", max_length=2000)

    @model_validator(mode="after")
    def _check_volatility_range(self) -> IpsRiskTolerance:
        if self.target_volatility_min > self.target_volatility_max:
            raise ValueError("目标波动率下限不能高于上限")
        return self


class IpsAllocationTarget(BaseModel):
    """战略配置单项（移植 ips_models.py:207-235：权重 [0,1] 且 min≤target≤max）。"""

    asset_class: str = Field(min_length=1, max_length=64)
    target_weight: float = Field(ge=0, le=1)
    min_weight: float = Field(ge=0, le=1)
    max_weight: float = Field(ge=0, le=1)
    rationale: str = Field("", max_length=500)

    @model_validator(mode="after")
    def _validate_weight_range(self) -> IpsAllocationTarget:
        if self.min_weight > self.target_weight:
            raise ValueError(
                f"min_weight ({self.min_weight}) must be <= "
                f"target_weight ({self.target_weight}) for {self.asset_class}"
            )
        if self.target_weight > self.max_weight:
            raise ValueError(
                f"target_weight ({self.target_weight}) must be <= "
                f"max_weight ({self.max_weight}) for {self.asset_class}"
            )
        return self


class IpsConstraints(BaseModel):
    """投资约束：单标的上限 / 行业上限 / 最低现金 / 战略配置。"""

    max_single_weight: float = Field(ge=0.0, le=1.0)
    max_sector_weight: float | None = Field(default=None, ge=0.0, le=1.0)
    min_cash_weight: float = Field(0.0, ge=0.0, le=1.0)
    allocation: list[IpsAllocationTarget] = Field(default_factory=list, max_length=30)

    @model_validator(mode="after")
    def _check_allocation_classes(self) -> IpsConstraints:
        names = [item.asset_class for item in self.allocation]
        if len(set(names)) != len(names):
            raise ValueError("战略配置存在重复资产类别")
        return self


class IpsRebalancing(BaseModel):
    """再平衡规则：阈值（百分点）/ 定期 / 两者，触发条件可选。"""

    rule: Literal["threshold", "calendar", "both"] = "threshold"
    threshold_pp: float | None = Field(default=None, ge=0.1, le=100)
    frequency: str = Field("", max_length=64)
    triggers: list[str] = Field(default_factory=list, max_length=10)

    @model_validator(mode="after")
    def _check_rule_requirements(self) -> IpsRebalancing:
        if self.rule in ("threshold", "both") and self.threshold_pp is None:
            raise ValueError("阈值型再平衡必须给出 threshold_pp（百分点）")
        if self.rule in ("calendar", "both") and not self.frequency.strip():
            raise ValueError("定期型再平衡必须给出 frequency")
        return self


class IpsLiquidityCompliance(BaseModel):
    """流动性与合规约束。"""

    immediate_needs: float = Field(ge=0.0)
    ongoing_needs: float = Field(0.0, ge=0.0)
    emergency_reserve_months: int = Field(6, ge=0, le=120)
    regulations: list[str] = Field(default_factory=list, max_length=20)
    narrative: str = Field("", max_length=2000)


class IpsPolicyRequest(BaseModel):
    """IPS Phase A 顶层请求（六要素齐备即通过结构校验）。"""

    name: str = Field(min_length=1, max_length=128)
    prepared_by: str = Field("PBCIO", max_length=128)
    version: str = Field("1.0", max_length=16)
    universe: IpsUniverse
    return_objective: IpsReturnObjective
    risk_tolerance: IpsRiskTolerance
    constraints: IpsConstraints
    rebalancing: IpsRebalancing
    liquidity_compliance: IpsLiquidityCompliance


# ---------------------------------------------------------------------------
# 语义校验（移植确定性阈值；问题列表 → HTTP 400，不存档）
# ---------------------------------------------------------------------------


def validate_policy(policy: IpsPolicyRequest) -> list[dict]:
    """语义校验：返回问题列表（空=通过）。

    移植阈值：
    - |Σ 战略配置目标权重 − 1| > 0.01 → 问题（ips_workflow validate_saa_node）；
    - 最大可接受年亏损宽于等级锚点（−5%/−10%/−15%/−20%/−30%）→ 问题
      （双轨制取更保守值，宽于锚点即不一致）；
    - 目标波动率区间与等级波动带 ±3pp 容差不相交 → 问题
      （RISK_VOLATILITY_BANDS + SAA_VOLATILITY_TOLERANCE_PP）。
    """
    issues: list[dict] = []
    risk = policy.risk_tolerance
    level = risk.overall_risk_level.value

    allocation = policy.constraints.allocation
    if allocation:
        weight_sum = sum(item.target_weight for item in allocation)
        if abs(weight_sum - 1.0) > SAA_WEIGHT_SUM_TOLERANCE:
            issues.append({
                "code": "saa_weight_sum",
                "section": "constraints",
                "message": (
                    f"战略配置目标权重合计 {weight_sum:.2%}，与 100% 相差超过 "
                    f"{SAA_WEIGHT_SUM_TOLERANCE:.0%}（阈值 ±1 个百分点）"
                ),
            })

    anchor = RISK_LOSS_ANCHORS[level]
    if risk.max_acceptable_annual_loss < anchor:
        issues.append({
            "code": "risk_loss_anchor",
            "section": "risk_tolerance",
            "message": (
                f"最大可接受年亏损 {risk.max_acceptable_annual_loss:.1%} 宽于 "
                f"{RISK_LEVEL_LABELS[level]}等级锚点 {anchor:.1%}"
                "（应取更保守值）"
            ),
        })

    band_low, band_high = RISK_VOLATILITY_BANDS[level]
    if (
        risk.target_volatility_max < band_low - SAA_VOLATILITY_TOLERANCE_PP
        or risk.target_volatility_min > band_high + SAA_VOLATILITY_TOLERANCE_PP
    ):
        issues.append({
            "code": "risk_vol_band",
            "section": "risk_tolerance",
            "message": (
                f"目标波动率 {risk.target_volatility_min:.1%}–"
                f"{risk.target_volatility_max:.1%} 与 {RISK_LEVEL_LABELS[level]}等级带 "
                f"{band_low:.0%}–{band_high:.0%}（±3pp 容差）不相交"
            ),
        })

    return issues


# ---------------------------------------------------------------------------
# 存档（内容寻址幂等）与读取
# ---------------------------------------------------------------------------


def ips_dir(service) -> Path:
    """存档目录：与 research.json 同级的 user_data/pbcio/ips/。"""
    return service.config_path.parent / "ips"


def policy_id_of(policy: IpsPolicyRequest) -> str:
    """内容寻址 policy_id：规范化 JSON 的 sha256 前 16 位（同内容同 ID）。"""
    canonical = json.dumps(
        policy.model_dump(mode="json"), ensure_ascii=False, sort_keys=True
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:16]


def save_ips_policy(service, policy: IpsPolicyRequest) -> dict:
    """校验 + 存档 + 渲染（POST 幂等：同内容覆盖同一文件）。"""
    issues = validate_policy(policy)
    if issues:
        raise HTTPException(
            status_code=400, detail={"code": "ips_invalid", "issues": issues}
        )

    policy_id = policy_id_of(policy)
    directory = ips_dir(service)
    directory.mkdir(parents=True, exist_ok=True)
    saved_at = _now_iso()
    payload = policy.model_dump(mode="json")
    markdown = render_ips_markdown(
        payload, policy_id=policy_id, prepared_on=saved_at[:10]
    )
    record = {
        "schema": SCHEMA_ID,
        "policy_id": policy_id,
        "saved_at": saved_at,
        "policy": payload,
        "markdown": markdown,
    }
    path = directory / f"ips_{policy_id}.json"
    write_json(path, record, private=True)
    return {
        "valid": True,
        "issues": [],
        "policy_id": policy_id,
        "file": path.name,
        "saved_at": saved_at,
        "markdown": markdown,
    }


def get_ips_policy(service, policy_id: str | None) -> dict:
    """读取：不带 policy_id 返回存档摘要列表；带则返回全文（含渲染文档）。"""
    directory = ips_dir(service)
    files = sorted(directory.glob("ips_*.json")) if directory.exists() else []
    if policy_id is None:
        items = []
        for path in reversed(files):
            record = read_json(path, None)
            if not record:
                continue
            stored = record.get("policy", {})
            items.append({
                "policy_id": record.get("policy_id", ""),
                "name": stored.get("name", ""),
                "version": stored.get("version", ""),
                "risk_level": stored.get("risk_tolerance", {}).get(
                    "overall_risk_level", ""
                ),
                "symbols_count": len(stored.get("universe", {}).get("symbols", [])),
                "saved_at": record.get("saved_at", ""),
            })
        return {"items": items, "count": len(items)}

    if not re.fullmatch(r"[0-9a-f]{16}", policy_id):
        raise HTTPException(status_code=404, detail="IPS 存档不存在")
    path = directory / f"ips_{policy_id}.json"
    record = read_json(path, None) if path.exists() else None
    if not record:
        raise HTTPException(status_code=404, detail="IPS 存档不存在")
    return record


# ---------------------------------------------------------------------------
# 确定性 Markdown 渲染（结构与中文章节标签移植 ips_storage.py 导出）
# ---------------------------------------------------------------------------


def _now_iso() -> str:
    return datetime.now(UTC).isoformat()


def _pct(value: float, digits: int = 2) -> str:
    return f"{value:.{digits}%}"


def _section_return(policy: dict) -> list[str]:
    objective = policy["return_objective"]
    lines = [
        "## 三、收益目标",
        "",
        "| 指标 | 数值 |",
        "|------|------|",
        f"| 要求名义年化收益率 | {_pct(objective['required_nominal_return'])} |",
        f"| 要求实际年化收益率 | {_pct(objective['required_real_return'])} |",
        "",
    ]
    if objective.get("calculation_basis"):
        lines += [f"计算依据：{objective['calculation_basis']}", ""]
    if objective.get("narrative"):
        lines += [objective["narrative"], ""]
    return lines


def _section_risk(policy: dict) -> list[str]:
    risk = policy["risk_tolerance"]
    level = risk["overall_risk_level"]
    band_low, band_high = RISK_VOLATILITY_BANDS[level]
    lines = [
        "## 四、风险承受能力",
        "",
        f"- 综合风险等级：{RISK_LEVEL_LABELS[level]}（{level}）",
        f"- 最大可接受年度亏损：{_pct(risk['max_acceptable_annual_loss'], 1)}",
        "- 目标波动率区间："
        f"{_pct(risk['target_volatility_min'])}–{_pct(risk['target_volatility_max'])}",
        f"- 等级波动带（参考，±3pp 容差）：{_pct(band_low, 0)}–{_pct(band_high, 0)}",
        "",
    ]
    if risk.get("narrative"):
        lines += [risk["narrative"], ""]
    return lines


def _section_constraints(policy: dict) -> list[str]:
    constraints = policy["constraints"]
    sector = (
        _pct(constraints["max_sector_weight"])
        if constraints.get("max_sector_weight") is not None
        else "未设置"
    )
    lines = [
        "## 五、投资约束",
        "",
        f"- 单标的上限：{_pct(constraints['max_single_weight'])}",
        f"- 行业上限：{sector}",
        f"- 最低现金：{_pct(constraints['min_cash_weight'])}",
        "",
    ]
    allocation = constraints.get("allocation") or []
    if allocation:
        lines += [
            "### 战略配置（SAA）",
            "",
            "| 资产类别 | 目标权重 | 最低权重 | 最高权重 | 配置理由 |",
            "|----------|----------|----------|----------|----------|",
        ]
        for item in allocation:
            lines.append(
                f"| {item['asset_class']} | {_pct(item['target_weight'])} | "
                f"{_pct(item['min_weight'])} | {_pct(item['max_weight'])} | "
                f"{item.get('rationale', '')} |"
            )
        lines.append("")
    return lines


def render_ips_markdown(policy: dict, *, policy_id: str, prepared_on: str = "") -> str:
    """确定性 Markdown 政策文档（同一输入必得同一输出，无 LLM 参与）。"""
    universe = policy["universe"]
    risk = policy["risk_tolerance"]
    level = risk["overall_risk_level"]
    rebalance = policy["rebalancing"]
    liquidity = policy["liquidity_compliance"]
    constraints = policy["constraints"]

    header = [
        "# 投资政策声明书（IPS）",
        "",
        f"- 政策名称：{policy['name']}",
        f"- 编制方：{policy['prepared_by']}",
        f"- 版本：{policy['version']}",
    ]
    if prepared_on:
        header.append(f"- 编制日期：{prepared_on}")

    codes = "、".join("`" + symbol + "`" for symbol in universe["symbols"])
    summary = (
        f"本政策覆盖 {len(universe['symbols'])} 个标的的组合投资管理。"
        f"风险等级{RISK_LEVEL_LABELS[level]}，最大可接受年度亏损 "
        f"{_pct(risk['max_acceptable_annual_loss'], 1)}，目标波动率 "
        f"{_pct(risk['target_volatility_min'])}–{_pct(risk['target_volatility_max'])}；"
        f"要求名义年化收益 {_pct(policy['return_objective']['required_nominal_return'])}；"
        f"单标的上限 {_pct(constraints['max_single_weight'])}，最低现金 "
        f"{_pct(constraints['min_cash_weight'])}；再平衡{REBALANCE_RULE_LABELS[rebalance['rule']]}。"
    )
    lines = [
        *header,
        "",
        "## 一、执行摘要",
        "",
        summary,
        "",
        "## 二、标的池",
        "",
        f"- 标的（{len(universe['symbols'])} 个）：{codes}",
    ]
    if universe.get("benchmark"):
        lines.append(f"- 基准：{universe['benchmark']}")
    if universe.get("note"):
        lines.append(f"- 备注：{universe['note']}")
    lines.append("")

    lines += _section_return(policy)
    lines += _section_risk(policy)
    lines += _section_constraints(policy)

    lines += [
        "## 六、再平衡规则",
        "",
        f"- 规则：{REBALANCE_RULE_LABELS[rebalance['rule']]}",
    ]
    if rebalance.get("threshold_pp") is not None:
        lines.append(f"- 阈值：±{rebalance['threshold_pp']:g} 个百分点")
    if rebalance.get("frequency"):
        lines.append(f"- 频率：{rebalance['frequency']}")
    for trigger in rebalance.get("triggers") or []:
        lines.append(f"- 触发条件：{trigger}")
    lines.append("")

    lines += [
        "## 七、流动性与合规约束",
        "",
        f"- 即时流动性需求（12 个月内）：{liquidity['immediate_needs']:,.2f}",
        f"- 年度持续提现需求：{liquidity['ongoing_needs']:,.2f}",
        f"- 应急储备：{liquidity['emergency_reserve_months']} 个月支出",
    ]
    for regulation in liquidity.get("regulations") or []:
        lines.append(f"- 适用法规：{regulation}")
    lines.append("")
    if liquidity.get("narrative"):
        lines += [liquidity["narrative"], ""]

    lines += [
        "## 八、风险披露与合规声明",
        "",
        "本政策文件基于提交参数确定性渲染，不构成投资建议或收益承诺；"
        "历史表现不代表未来，投资须自担风险。",
        "",
        "---",
        "",
        f"政策标识：{policy_id} · 渲染器：{SCHEMA_ID}（确定性，无 LLM 参与）",
        "",
    ]
    return "\n".join(lines)
