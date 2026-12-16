"""扶摇(同花顺金融数据 API)内置数据源插件。"""

from app.plugins.fuyao.quota import (
    P0,
    P1,
    P2,
    FuyaoQuotaGate,
    FuyaoQuotaStoppedError,
    get_gate,
)

__all__ = ["P0", "P1", "P2", "FuyaoQuotaGate", "FuyaoQuotaStoppedError", "get_gate"]

