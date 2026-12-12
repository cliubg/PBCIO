import sqlite3

import pytest

from app.custom.pbcio.store import ResearchStore
from app.data_providers.pbcio import create_provider, probe_request, provider_specs
from app.data_providers.pbcio.base import SourceError
from app.data_providers.pbcio.local_funddb import LocalFundDbProvider

DDL = {
    "fund_perf": (
        "CREATE TABLE fund_perf (code TEXT, window TEXT, start TEXT, end TEXT, ret REAL, "
        "ret_ann REAL, rank INTEGER, updated_at TEXT, PRIMARY KEY (code, window))"
    ),
    "fund_size": (
        "CREATE TABLE fund_size (code TEXT, asof TEXT, scale REAL, total_asset REAL, "
        "shares REAL, scale_chg REAL, updated_at TEXT, PRIMARY KEY (code, asof))"
    ),
    "etf": (
        "CREATE TABLE etf (code TEXT PRIMARY KEY, name TEXT, nav REAL, scale REAL, "
        "snapshot TEXT, updated_at TEXT)"
    ),
    "etf_snapshot": (
        "CREATE TABLE etf_snapshot (snap TEXT, code TEXT, scale REAL, ret_1y REAL, "
        "PRIMARY KEY (snap, code))"
    ),
    "fund_style": (
        "CREATE TABLE fund_style (code TEXT, date TEXT, lv REAL, lg REAL, sv REAL, "
        "sg REAL, bond REAL, r2 REAL, PRIMARY KEY (code, date))"
    ),
    "fund_timing": (
        "CREATE TABLE fund_timing (code TEXT PRIMARY KEY, start TEXT, end TEXT, cycle TEXT, "
        "bench TEXT, sel REAL, sel_ann REAL, timing REAL, beta REAL, updated_at TEXT)"
    ),
}

INSERTS = {
    "fund_perf": [
        ("110022.OF", "近1年", "2025-12-11", "2026-12-11", 0.12, 0.12, 42, "2026-12-12T06:00:00"),
        ("110022.OF", "近3年", "2023-12-11", "2026-12-11", 0.35, 0.105, 17, "2026-12-12T06:00:00"),
    ],
    "fund_size": [
        ("110022.OF", "2026-09-30", 120.5, 130.0, 8.2, -0.01, "2026-12-12T06:00:00"),
        ("110023.OF", "--", 0.0, 0.0, 0.0, 0.0, "2026-12-12T06:00:00"),
    ],
    "etf": [("510300.SH", "沪深300ETF", 4.1, 410.0, "2026-12-12", "2026-12-12T06:00:00")],
    "etf_snapshot": [("2026-12-12", "510300.SH", 410.0, 0.08)],
    "fund_style": [("110022.OF", "2026-09-30", 0.5, 0.3, 0.1, 0.05, 0.2, 0.9)],
    "fund_timing": [("110022.OF", "2025-12-11", "2026-12-11", "月", "881001.WI", 0.6, 0.1, 0.4, 0.9, "2026-12-12T06:00:00")],
}


def _make_db(tmp_path):
    path = tmp_path / "fund.db"
    connection = sqlite3.connect(path)
    try:
        for table, ddl in DDL.items():
            connection.execute(ddl)
            connection.executemany(
                f"INSERT INTO {table} VALUES ({','.join('?' for _ in INSERTS[table][0])})",
                INSERTS[table],
            )
        connection.commit()
    finally:
        connection.close()
    return path


def _provider(tmp_path):
    return LocalFundDbProvider({"db_path": str(_make_db(tmp_path))}, client=None)


def test_fetch_keeps_source_rows_and_adds_stable_record_identity(tmp_path):
    result = _provider(tmp_path).fetch("fund_perf", {})
    assert [row["record_id"] for row in result.rows] == [
        "fund_perf:110022.OF:近1年",
        "fund_perf:110022.OF:近3年",
    ]
    assert {row["date"] for row in result.rows} == {"2026-12-11"}
    assert {row["symbol"] for row in result.rows} == {"110022.OF"}
    assert result.metadata["single_partition"] is True
    assert result.metadata["replace_entities"] is True
    assert "Wind 终端导出" in result.metadata["provenance"]
    assert "本机研究自用" in result.metadata["license"]
    assert result.metadata["snapshot_file"] == "fund.db"


def test_undated_source_rows_are_kept_without_invented_dates(tmp_path):
    result = _provider(tmp_path).fetch("fund_size", {})
    assert result.metadata["undated_rows"] == 1
    undated = [row for row in result.rows if row["date"] == ""]
    assert len(undated) == 1 and undated[0]["asof"] == "--"
    dated = [row for row in result.rows if row["date"]]
    assert dated[0]["date"] == "2026-09-30"


def test_filtered_fetch_is_marked_incremental(tmp_path):
    provider = _provider(tmp_path)
    result = provider.fetch("fund_perf", {"start_date": "2026-01-01", "end_date": "2026-12-31"})
    assert len(result.rows) == 2
    assert "incremental" in result.metadata and "replace_entities" not in result.metadata
    with pytest.raises(SourceError) as empty:
        provider.fetch("fund_perf", {"start_date": "2030-01-01"})
    assert empty.value.category == "empty"


def test_missing_file_and_unsupported_dataset_raise_source_error(tmp_path):
    provider = LocalFundDbProvider({"db_path": str(tmp_path / "absent.db")}, client=None)
    with pytest.raises(SourceError) as missing:
        provider.fetch("fund_perf", {})
    assert missing.value.category == "configuration"
    with pytest.raises(SourceError) as unsupported:
        _provider(tmp_path).fetch("nav", {})
    assert unsupported.value.category == "unsupported"


def test_registry_exposes_local_funddb_connection_and_specs(tmp_path):
    assert probe_request("local-funddb") == {
        "source": "local-funddb",
        "dataset": "fund_perf",
        "params": {"limit": 3},
    }
    spec = next(item for item in provider_specs() if item["name"] == "local-funddb")
    assert spec["datasets"] == list(LocalFundDbProvider.datasets)
    fields = {field["name"]: field for field in spec["config_fields"]}
    assert fields["db_path"]["default"] == "~/Downloads/fund.db"
    provider = create_provider("local-funddb", {"db_path": str(_make_db(tmp_path))})
    assert isinstance(provider, LocalFundDbProvider)
    assert provider.fetch("etf", {}).rows[0]["symbol"] == "510300.SH"


def test_single_partition_publish_rebuilds_idempotently_and_merges_incremental(tmp_path):
    store = ResearchStore(tmp_path)
    provider = _provider(tmp_path)
    first = provider.fetch("fund_perf", {})
    outcome = store.publish("fund_perf", "local-funddb", first.rows, first.metadata)
    entries = store.manifest()["datasets"]["fund_perf"]["local-funddb"]
    assert list(entries) == ["__all__"]
    assert entries["__all__"]["rows"] == 2
    generation = store.manifest()["generation"]

    # Re-import of a fresh full snapshot replaces the partition instead of duplicating it.
    again = store.publish("fund_perf", "local-funddb", first.rows, first.metadata)
    assert again["generation"] == generation + 1
    assert store.manifest()["datasets"]["fund_perf"]["local-funddb"]["__all__"]["rows"] == 2

    # A filtered import merges by record identity and keeps earlier records.
    extra = dict(first.rows[0])
    extra["record_id"] = "fund_perf:110022.OF:近6月"
    extra["window"] = "近6月"
    store.publish(
        "fund_perf",
        "local-funddb",
        [extra],
        {**first.metadata, "incremental": True, "replace_entities": False},
    )
    assert store.manifest()["datasets"]["fund_perf"]["local-funddb"]["__all__"]["rows"] == 3
    roles = {item["dataset"]: item.get("date_role") for item in store.coverage()}
    assert roles["fund_perf"] == "业绩窗口截止日"
