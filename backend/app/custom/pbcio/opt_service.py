# MIT License
# Copyright (c) 2026 Michelia-L
# Ported from: ai-wealthpilot/src/portfolio/optimize_service.py
#
# PBCIO port deviations (see opt-phase1-receipt.md):
#   * run_surplus (LDI liabilities/inflation/curve plumbing) is dropped —
#     Phase1 scope is MVO / resampled MVO / mean-CVaR / risk parity / BL;
#   * src.config + src.data + src.portfolio liability imports replaced by
#     sibling relative imports (opt_optimizer / opt_views);
#   * run_bl derives display names from the caller's universe keys instead
#     of the upstream DEFAULT_ASSET_CLASSES table.
"""Optimization method runners — the engine-dispatch service layer.

Sits behind POST /api/portfolio/optimize: each runner takes a prepared
returns frame plus already-resolved inputs (request scalars, and auxiliary
data such as AUM weights or discount curves injected by the router) and
returns the shared tuple::

    (optimizer, selected, max_sharpe, min_vol, frontier, random_ports, extra)

``extra`` is a plain dict of method-specific insight fields (the BLInsight /
SurplusInsight payloads) or ``{}`` — the API layer wraps it in the response
schema. No FastAPI, schema, or cache imports live here; request validation
and HTTP error mapping stay in api.routers.portfolio.
"""

from collections.abc import Callable

import numpy as np
import pandas as pd

from .opt_optimizer import BlackLittermanOptimizer, PortfolioOptimizer
from .opt_views import ViewInput, ViewProcessor

FRONTIER_POINTS = 50
RESAMPLED_FRONTIER_POINTS = 20
RANDOM_PORTFOLIOS = 1000

# (optimizer, selected, max_sharpe, min_vol, frontier, random_portfolios, extra)
OptimizeRunResult = tuple[
    PortfolioOptimizer, dict, dict, dict, pd.DataFrame, pd.DataFrame, dict
]


def run_mvo(
    returns: pd.DataFrame,
    *,
    method: str,
    mode: str,
    allow_short: bool,
    n_simulations: int,
    risk_free_rate: float,
    group_constraints: dict | None = None,
    expected_returns: pd.Series | None = None,
) -> OptimizeRunResult:
    """Traditional or Resampled (Michaud) MVO.

    When group_constraints is given (classic MVO only), the selected
    portfolio honors those per-group min/max limits while the max_sharpe /
    min_vol control portfolios stay unconstrained as a cost reference.
    """
    optimizer = PortfolioOptimizer(
        returns, risk_free_rate=risk_free_rate, expected_returns=expected_returns
    )
    max_sharpe = optimizer.maximize_sharpe(allow_short=allow_short)
    min_vol = optimizer.minimize_volatility(allow_short=allow_short)

    if method == "resampled":
        if mode == "max-sharpe":
            selected = optimizer.resampled_maximize_sharpe(
                n_simulations=n_simulations, allow_short=allow_short
            )
        else:
            selected = optimizer.resampled_minimize_volatility(
                n_simulations=n_simulations, allow_short=allow_short
            )
        frontier = optimizer.resampled_efficient_frontier(
            n_points=RESAMPLED_FRONTIER_POINTS,
            n_simulations=n_simulations,
            allow_short=allow_short,
        )
    else:
        if group_constraints:
            if mode == "max-sharpe":
                selected = optimizer.maximize_sharpe(
                    allow_short=allow_short, group_constraints=group_constraints
                )
            else:
                selected = optimizer.optimize_with_asset_class_constraints(
                    group_constraints, allow_short=allow_short
                )
        else:
            selected = max_sharpe if mode == "max-sharpe" else min_vol
        frontier = optimizer.efficient_frontier(
            n_points=FRONTIER_POINTS, allow_short=allow_short
        )

    random_ports = optimizer.random_portfolios(n_portfolios=RANDOM_PORTFOLIOS)
    return optimizer, selected, max_sharpe, min_vol, frontier, random_ports, {}


def run_cvar(
    returns: pd.DataFrame,
    *,
    mode: str,
    allow_short: bool,
    cvar_confidence: float,
    risk_free_rate: float,
    expected_returns: pd.Series | None = None,
) -> OptimizeRunResult:
    """Mean-CVaR optimization (Rockafellar-Uryasev LP on daily scenarios).

    A single frontier solve feeds both the chart and the max-STARR
    reference point. Mode mapping: min-vol → the global min-CVaR
    portfolio; max-sharpe → the frontier point maximizing
    (return − rf) / CVaR (Stable Tail Adjusted Return Ratio).
    """
    optimizer = PortfolioOptimizer(
        returns, risk_free_rate=risk_free_rate, expected_returns=expected_returns
    )
    beta = cvar_confidence

    frontier = optimizer.cvar_efficient_frontier(
        n_points=FRONTIER_POINTS, beta=beta, allow_short=allow_short
    )
    min_cvar = optimizer.minimize_cvar(beta=beta, allow_short=allow_short)

    # Max-STARR reference: the frontier point with the best return per
    # unit of tail loss. cvar≈0 rows are masked before the ratio so a
    # degenerate zero-tail-loss point cannot win via inf; falls back to
    # the min-CVaR portfolio when no finite ratio remains (the downstream
    # empty-frontier check then surfaces a clean 422).
    max_ratio = min_cvar
    if not frontier.empty:
        weight_cols = [
            c
            for c in frontier.columns
            if c not in ("return", "volatility", "sharpe", "cvar")
        ]
        safe_cvar = frontier["cvar"].where(frontier["cvar"] > 1e-12)
        ratio = ((frontier["return"] - optimizer.risk_free_rate) / safe_cvar).dropna()
        if not ratio.empty:
            best = frontier.loc[ratio.idxmax()]
            max_ratio = {
                "weights": {name: float(best[name]) for name in weight_cols},
                "return": float(best["return"]),
                "volatility": float(best["volatility"]),
                "sharpe": float(best["sharpe"]),
                "cvar": float(best["cvar"]),
                "success": True,
            }

    max_sharpe = max_ratio
    min_vol = min_cvar
    selected = max_ratio if mode == "max-sharpe" else min_cvar
    random_ports = optimizer.random_portfolios(n_portfolios=RANDOM_PORTFOLIOS)
    return optimizer, selected, max_sharpe, min_vol, frontier, random_ports, {}


def run_risk_parity(
    returns: pd.DataFrame,
    *,
    allow_short: bool,
    risk_free_rate: float,
    expected_returns: pd.Series | None = None,
) -> OptimizeRunResult:
    """Risk parity (Equal Risk Contribution).

    The ERC portfolio is return-agnostic, so mode does not apply: the
    selected slot carries the ERC portfolio while the max_sharpe/min_vol
    slots hold classic MVO portfolios as benchmarks on the same efficient
    frontier. Long-only by construction (Spinu log-barrier).
    """
    if allow_short:
        raise ValueError(
            "Risk parity is long-only by construction (Spinu log-barrier)."
        )
    optimizer = PortfolioOptimizer(
        returns,
        risk_free_rate=risk_free_rate,
        expected_returns=expected_returns,
    )
    selected = optimizer.risk_parity()
    max_sharpe = optimizer.maximize_sharpe(allow_short=False)
    min_vol = optimizer.minimize_volatility(allow_short=False)
    frontier = optimizer.efficient_frontier(n_points=FRONTIER_POINTS, allow_short=False)
    random_ports = optimizer.random_portfolios(n_portfolios=RANDOM_PORTFOLIOS)
    return optimizer, selected, max_sharpe, min_vol, frontier, random_ports, {}


def bl_view_impacts(
    returns: pd.DataFrame,
    optimizer: BlackLittermanOptimizer,
    view_inputs: list[ViewInput],
    names: list[str],
    *,
    allow_short: bool,
    risk_free_rate: float,
    locale: str = "zh",
) -> list[dict]:
    """Per-view impact: L1 weight distance between the prior portfolio
    (max-Sharpe under the bare prior) and the max-Sharpe portfolio with
    only that single view applied.

    Disclosure only — the combined posterior above is what gets
    optimized; this answers "how much did each view actually move".
    """
    prior_series = pd.Series(optimizer.Pi, index=names)
    base = PortfolioOptimizer(
        returns,
        risk_free_rate=risk_free_rate,
        expected_returns=prior_series,
    )
    w0 = base.maximize_sharpe(allow_short=allow_short)["weights"]

    impacts: list[dict] = []
    for v in view_inputs:
        single = BlackLittermanOptimizer(
            returns,
            risk_free_rate=risk_free_rate,
            market_cap_weights=optimizer.market_cap_weights,
            delta=optimizer.delta,
            tau=optimizer.tau,
        )
        if optimizer.prior_source != "equilibrium":
            single.use_prior(optimizer.Pi, optimizer.prior_source)
        single.apply_views([v], locale=locale)
        w1 = single.bl_maximize_sharpe(allow_short=allow_short)["weights"]
        impact = float(sum(abs(w1[n] - w0[n]) for n in names))
        if v.view_type == "relative":
            label = f"{v.asset_long} > {v.asset_short} ({v.expected_return:+.1%})"
        else:
            label = f"{v.asset_long} → {v.expected_return:.1%}"
        impacts.append({"label": label, "impact": impact})
    return impacts


def run_bl(
    returns: pd.DataFrame,
    *,
    keys: list[str],
    views: list[dict],
    mode: str,
    allow_short: bool,
    risk_free_rate: float,
    delta: float,
    tau: float,
    custom_market_weights: dict[str, float] | None,
    resolve_aum_weights: Callable[[], np.ndarray | None],
    expected_returns: pd.Series | None = None,
    cme_fallback: list[str] | None = None,
    locale: str = "zh",
) -> OptimizeRunResult:
    """Black-Litterman optimization. Requires at least one view.

    Prior: CAPM equilibrium by default; when expected_return_source="cme"
    the CME vector replaces it (uncovered assets re-anchor to their
    equilibrium returns, disclosed via cme_fallback_assets).

    Market-cap weights resolve custom > aum > equal; ``resolve_aum_weights``
    is called lazily (only when custom weights are absent or all-zero) so
    the caller's TTL-cached AUM fetch doesn't run when it isn't needed.
    ``views`` are plain dicts (BLViewInput dumps) keyed by asset class key.
    """
    if not views:
        raise ValueError("Black-Litterman optimization requires at least one view.")

    # PBCIO port: upstream derived display names from the
    # DEFAULT_ASSET_CLASSES table; here the caller's universe keys are the
    # returns-frame column labels themselves (no hardcoded asset list).
    names = list(keys)
    name_of = {key: key for key in keys}

    market_weights = None
    weights_source = "equal"
    if custom_market_weights:
        w = np.array([custom_market_weights.get(k, 0.0) for k in keys], dtype=float)
        if w.sum() > 0:
            market_weights = w / w.sum()
            weights_source = "custom"
    if market_weights is None:
        # ETF AUM as a rough market-cap proxy, resolved lazily by the
        # caller (TTL-cached there) so the fetch only happens when needed.
        aum_weights = resolve_aum_weights()
        if aum_weights is not None:
            market_weights = aum_weights
            weights_source = "aum"

    optimizer = BlackLittermanOptimizer(
        returns,
        risk_free_rate=risk_free_rate,
        market_cap_weights=market_weights,
        delta=delta,
        tau=tau,
    )

    if expected_returns is not None:
        # CME prior: covered assets take the CME value; uncovered ones
        # re-anchor to their equilibrium return (BL-consistent fallback).
        equilibrium = optimizer.implied_equilibrium_returns()
        fallback = set(cme_fallback or [])
        prior = np.array(
            [
                equilibrium[i] if name in fallback else float(expected_returns[name])
                for i, name in enumerate(names)
            ]
        )
        optimizer.use_prior(prior, source="cme")

    view_inputs = [
        ViewInput(
            view_type=v["view_type"],
            asset_long=name_of.get(v["asset_long"], v["asset_long"]),
            asset_short=(
                name_of.get(v["asset_short"], v["asset_short"])
                if v.get("asset_short")
                else None
            ),
            expected_return=v["expected_return"],
            confidence=v["confidence"],
        )
        for v in views
    ]
    optimizer.apply_views(view_inputs, locale=locale)
    max_sharpe = optimizer.bl_maximize_sharpe(allow_short=allow_short)
    min_vol = optimizer.bl_minimize_volatility(allow_short=allow_short)
    frontier = optimizer.bl_efficient_frontier(
        n_points=FRONTIER_POINTS, allow_short=allow_short
    )

    selected = max_sharpe if mode == "max-sharpe" else min_vol
    random_ports = optimizer.random_portfolios(n_portfolios=RANDOM_PORTFOLIOS)

    equilibrium = optimizer.implied_equilibrium_returns()
    posterior = optimizer.mu_bl

    # Diagnostics: contradictory relative-view cycles + far-from-prior views
    view_processor = ViewProcessor(names, locale)
    sigma_vec = np.sqrt(np.diag(optimizer.cov_matrix.values))
    bl_warnings = view_processor.detect_relative_cycles(
        view_inputs
    ) + view_processor.divergence_warnings(view_inputs, optimizer.Pi, sigma_vec)
    impacts = bl_view_impacts(
        returns,
        optimizer,
        view_inputs,
        names,
        allow_short=allow_short,
        risk_free_rate=risk_free_rate,
        locale=locale,
    )

    extra = {
        "equilibrium_returns": {
            n: float(r) for n, r in zip(names, equilibrium, strict=False)
        },
        "posterior_returns": {
            n: float(r) for n, r in zip(names, posterior, strict=False)
        },
        "prior_source": optimizer.prior_source,
        "prior_returns": (
            {n: float(r) for n, r in zip(names, optimizer.Pi, strict=False)}
            if optimizer.prior_source == "cme"
            else None
        ),
        "warnings": bl_warnings,
        "view_impacts": impacts,
        "market_weights_source": weights_source,
    }
    return optimizer, selected, max_sharpe, min_vol, frontier, random_ports, extra

