# MIT License
# Copyright (c) 2026 Michelia-L
# Ported from: ai-wealthpilot/src/portfolio/risk_constraints.py
#
# PBCIO port deviations (see opt-phase1-receipt.md):
#   * the upstream ASSET_GROUPS membership table keyed by the US-centric
#     DEFAULT_ASSET_CLASSES universe is replaced by a required `groups`
#     argument so the asset universe is injected by the caller (no
#     hardcoded ticker/asset list in this module);
#   * `names` maps universe keys to returns-DataFrame column labels and
#     defaults to identity.
"""
Client risk-level weight caps for constrained portfolio optimization.

Maps a client profile's bilingual risk tolerance label (e.g.
"Moderately Conservative / 稳健型") to per-group maximum weights over the
caller's asset universe (the `groups` mapping passed to
`build_group_constraints`). Only the risk-seeking groups (equity,
alternative) are capped — bonds and cash are left uncapped, so the
conservative end is protected implicitly by the equity/alternative
ceilings.
"""

from collections.abc import Mapping, Sequence

# Per-risk-level group caps. Keys are the Chinese level names as they
# appear in the profiler's bilingual labels ("... / 保守型" etc.).
RISK_LEVEL_CAPS: dict[str, dict[str, float]] = {
    "保守型": {"equity": 0.15, "alternative": 0.10},
    "稳健型": {"equity": 0.30, "alternative": 0.15},
    "平衡型": {"equity": 0.50, "alternative": 0.20},
    "成长型": {"equity": 0.70, "alternative": 0.25},
    "进取型": {"equity": 0.90, "alternative": 0.30},
}


def caps_for_tolerance(tolerance_level: str, locale: str = "zh") -> dict[str, float]:
    """Resolve a bilingual tolerance label to its group caps.

    Matches on the Chinese level stem (保守/稳健/平衡/成长/进取) so both
    the full bilingual label and the bare Chinese name resolve.

    Args:
        tolerance_level: e.g. "Moderately Conservative / 稳健型".
        locale: Language for the ValueError message ("zh" / "en").

    Returns:
        A copy of the group's cap dict, e.g. {"equity": 0.3, "alternative": 0.15}.

    Raises:
        ValueError: If the label contains no known level name.
    """
    text = tolerance_level or ""
    for level_key, caps in RISK_LEVEL_CAPS.items():
        # "保守型"[:-1] == "保守": the stem also matches the full "保守型".
        if level_key[:-1] in text:
            return dict(caps)
    if locale == "en":
        raise ValueError(f"Unrecognized risk tolerance level: {tolerance_level!r}")
    raise ValueError(f"无法识别的风险等级: {tolerance_level!r}")


def build_group_constraints(
    caps: dict[str, float],
    selected_keys: Sequence[str],
    *,
    groups: Mapping[str, Sequence[str]],
    names: Mapping[str, str] | None = None,
) -> dict:
    """Build optimize_with_asset_class_constraints-shaped group limits.

    Only capped groups that intersect the selected asset keys are kept;
    group members are translated to asset labels (the columns of the
    returns DataFrame the optimizer sees).

    Args:
        caps: Group caps from caps_for_tolerance, e.g. {"equity": 0.15}.
        selected_keys: universe keys in this optimization run.
        groups: Asset-group membership for the caller's universe, e.g.
            {"equity": ["CSI300", "CSI1000"], "alternative": ["GOLD"]}.
        names: Optional mapping from universe key to the label used as the
            returns-DataFrame column; defaults to the key itself.

    Returns:
        Dict like {'equity': {'assets': ['CSI300'], 'min': 0.0,
        'max': 0.15}}; empty when no capped group is in the selection.
    """
    if not groups:
        raise ValueError("build_group_constraints requires a non-empty groups mapping")
    label_of = dict(names) if names else {}
    selected = set(selected_keys)
    constraints = {}
    for group_name, cap in caps.items():
        if group_name not in groups:
            raise ValueError(f"未知资产组: {group_name}")
        members = [k for k in groups[group_name] if k in selected]
        if not members:
            continue
        constraints[group_name] = {
            "assets": [label_of.get(k, k) for k in members],
            "min": 0.0,
            "max": cap,
        }
    return constraints
