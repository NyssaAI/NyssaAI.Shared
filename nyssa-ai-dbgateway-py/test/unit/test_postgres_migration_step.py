"""Unit tests for MigrationStep.postgres validation, SHA-256 fingerprinting, and SQLite guard."""

import hashlib
import os
import sqlite3
import tempfile
from collections.abc import Mapping, Sequence

import pytest

from nyssa_ai_dbgateway.migrations.migration_catalog import MigrationCatalog
from nyssa_ai_dbgateway.migrations.migration_release_pin import MigrationReleasePin
from nyssa_ai_dbgateway.migrations.migration_runner import MigrationRunner
from nyssa_ai_dbgateway.migrations.migration_step import MigrationStep
from nyssa_ai_dbgateway.migrations.migrations_table_name import MIGRATIONS_TABLE_NAME
from nyssa_ai_dbgateway.providers.db_provider_sqlite import DbProviderSqlite
from nyssa_ai_dbgateway.types import DbDialect, DbGatewayConfiguration


def _compute_expected_fingerprint(number: int, up_sql: str, down_sql: str | None) -> str:
    down_len = len(down_sql) if down_sql is not None else -1
    payload = f"{number}:{len(up_sql)}:{up_sql}:{down_len}:{down_sql or ''}"
    return hashlib.sha256(payload.encode("utf-8")).hexdigest().lower()


def _read_sqlite_table_names(db_path: str) -> list[str]:
    conn = sqlite3.connect(db_path)
    try:
        rows = conn.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name;"
        ).fetchall()
        return [str(row[0]) for row in rows]
    finally:
        conn.close()


def test_postgres_migration_step_valid_step_and_fingerprint_matches_csharp() -> None:
    up1 = "CREATE TABLE embeddings (id UUID PRIMARY KEY, vec vector(3) NOT NULL)"
    down1 = "DROP TABLE embeddings"
    up2 = "CREATE INDEX embeddings_idx ON embeddings (id)"

    step1 = MigrationStep.postgres(number=1, up_sql=up1, down_sql=down1, command_timeout_seconds=45)
    step2 = MigrationStep.postgres(number=2, up_sql=up2)

    catalog = MigrationCatalog.create(
        steps=[step1, step2],
        releases=[
            MigrationReleasePin("1.0.0", 1),
            MigrationReleasePin("2.0.0", 2),
        ],
    )

    assert len(catalog.steps) == 2
    assert step1.is_postgres_only is True
    assert step1.number == 1
    assert step1.postgres_up_sql == up1
    assert step1.postgres_down_sql == down1
    assert step1.command_timeout_seconds == 45  # type: ignore[attr-defined]
    assert step1.get_up_sql("postgres") == up1
    assert step1.get_down_sql("postgres") == down1

    assert step2.is_postgres_only is True
    assert step2.number == 2
    assert step2.postgres_up_sql == up2
    assert step2.postgres_down_sql is None
    assert step2.command_timeout_seconds is None  # type: ignore[attr-defined]
    assert step2.get_up_sql("postgres") == up2
    assert step2.get_down_sql("postgres") is None

    expected_fp1 = _compute_expected_fingerprint(1, up1, down1)
    expected_fp2 = _compute_expected_fingerprint(2, up2, None)
    assert MigrationCatalog.fingerprint(step1, "postgres") == expected_fp1
    assert step1.compute_fingerprint("postgres") == expected_fp1
    assert MigrationCatalog.fingerprint(step2, "postgres") == expected_fp2
    assert step2.compute_fingerprint("postgres") == expected_fp2

    with pytest.raises(ValueError):
        step1.get_up_sql("sqlite")
    with pytest.raises(ValueError):
        step1.get_down_sql("sqlite")


@pytest.mark.parametrize(
    "invalid_up_sql",
    [
        "",
        "   ",
        "BEGIN; CREATE TABLE items (id INT); COMMIT;",
        "SET search_path TO public;",
        "-- comment only",
    ],
)
def test_postgres_migration_step_blank_or_non_transactional_up_sql_raises_value_error(
    invalid_up_sql: str,
) -> None:
    with pytest.raises(ValueError):
        step = MigrationStep.postgres(number=1, up_sql=invalid_up_sql)
        MigrationCatalog.create(
            steps=[step],
            releases=[MigrationReleasePin("1.0.0", 1)],
        )


def test_postgres_migration_step_non_transactional_down_sql_or_negative_timeout_raises_value_error() -> None:
    with pytest.raises(ValueError):
        step = MigrationStep.postgres(
            number=1,
            up_sql="CREATE TABLE items (id UUID PRIMARY KEY)",
            down_sql="ROLLBACK;",
        )
        MigrationCatalog.create(
            steps=[step],
            releases=[MigrationReleasePin("1.0.0", 1)],
        )

    with pytest.raises(ValueError):
        step = MigrationStep.postgres(
            number=1,
            up_sql="CREATE TABLE items (id UUID PRIMARY KEY)",
            command_timeout_seconds=-1,
        )
        MigrationCatalog.create(
            steps=[step],
            releases=[MigrationReleasePin("1.0.0", 1)],
        )


@pytest.mark.parametrize("target_release", ["2.0.0", "1.0.0"])
def test_migrate_catalog_with_postgres_step_run_against_sqlite_fails_fast_before_any_ddl(
    target_release: str,
) -> None:
    with tempfile.TemporaryDirectory() as tmp_dir:
        db_path = os.path.join(tmp_dir, f"guard-{target_release}.db")
        catalog = MigrationCatalog.create(
            steps=[
                MigrationStep.universal(
                    number=1,
                    up_sql="CREATE TABLE guard_check (id INTEGER PRIMARY KEY);",
                    down_sql="DROP TABLE guard_check;",
                ),
                MigrationStep.postgres(
                    number=2,
                    up_sql="CREATE TABLE pg_vectors (id UUID PRIMARY KEY, vec vector(3));",
                    down_sql="DROP TABLE pg_vectors;",
                ),
            ],
            releases=[
                MigrationReleasePin("1.0.0", 1),
                MigrationReleasePin("2.0.0", 2),
            ],
        )

        provider = DbProviderSqlite.prepare(
            DbGatewayConfiguration(
                database_provider="sqlite",
                connection_string=f"Data Source={db_path}",
            )
        )
        runner = MigrationRunner(provider, catalog)

        with pytest.raises(ValueError):
            runner.migrate(target_release)

        assert _read_sqlite_table_names(db_path) == []


def test_migrate_single_postgres_step_run_against_sqlite_fails_fast_before_creating_history_table() -> None:
    with tempfile.TemporaryDirectory() as tmp_dir:
        db_path = os.path.join(tmp_dir, "single-pg-guard.db")
        catalog = MigrationCatalog.create(
            steps=[
                MigrationStep.postgres(
                    number=1,
                    up_sql="CREATE TABLE pg_only (id UUID PRIMARY KEY);",
                )
            ],
            releases=[MigrationReleasePin("1.0.0", 1)],
        )

        provider = DbProviderSqlite.prepare(
            DbGatewayConfiguration(
                database_provider="sqlite",
                connection_string=f"Data Source={db_path}",
            )
        )
        runner = MigrationRunner(provider, catalog)

        with pytest.raises(ValueError):
            runner.migrate("1.0.0")

        with pytest.raises(ValueError):
            runner.migrate_up()

        assert _read_sqlite_table_names(db_path) == []


class _RecordingPostgresConnection:
    def __init__(
        self,
        *,
        lock_result: object = True,
        standard_conforming_strings: object = "on",
        fail_on_sql_substring: str | None = None,
    ) -> None:
        self.events: list[str] = []
        self.executed_non_queries: list[tuple[str, Sequence[object] | Mapping[str, object] | None]] = []
        self._lock_result = lock_result
        self._standard_conforming_strings = standard_conforming_strings
        self._fail_on_sql_substring = fail_on_sql_substring
        self.closed = False

    def execute_non_query(
        self,
        sql: str,
        params: Sequence[object] | Mapping[str, object] | None = None,
        timeout_seconds: int = 30,
    ) -> int:
        self.events.append(f"non_query:{sql.strip()}")
        self.executed_non_queries.append((sql, params))
        if self._fail_on_sql_substring and self._fail_on_sql_substring in sql:
            raise RuntimeError(f"Simulated SQL failure: {self._fail_on_sql_substring}")
        return 1

    def execute_scalar(
        self,
        sql: str,
        params: Sequence[object] | Mapping[str, object] | None = None,
        timeout_seconds: int = 30,
    ) -> object:
        self.events.append(f"scalar:{sql.strip()}")
        if "pg_try_advisory_xact_lock(564535375002)" in sql:
            return self._lock_result
        if "SHOW standard_conforming_strings" in sql:
            return self._standard_conforming_strings
        return None

    def execute_query(
        self,
        sql: str,
        params: Sequence[object] | Mapping[str, object] | None = None,
        timeout_seconds: int = 30,
    ) -> tuple[list[str], list[tuple[object, ...]]]:
        self.events.append(f"query:{sql.strip()}")
        return ["number", "fingerprint"], []

    def begin_transaction(self) -> None:
        self.events.append("begin_transaction")

    def commit(self) -> None:
        self.events.append("commit")

    def rollback(self) -> None:
        self.events.append("rollback")

    def close(self) -> None:
        self.events.append("close")
        self.closed = True


class _FakePostgresProvider:
    def __init__(self, conn: _RecordingPostgresConnection, database_provider: str = "postgresql") -> None:
        self._conn = conn
        self._database_provider = database_provider

    @property
    def database_provider(self) -> str:
        return self._database_provider

    @property
    def dialect(self) -> DbDialect:
        return "postgres"

    def open_connection(self) -> _RecordingPostgresConnection:
        return self._conn


@pytest.mark.parametrize("provider_name", ["postgresql", "pglite"])
def test_postgres_migrate_runs_lock_session_check_history_and_steps_in_single_transaction(
    provider_name: str,
) -> None:
    conn = _RecordingPostgresConnection()
    provider = _FakePostgresProvider(conn, database_provider=provider_name)
    catalog = MigrationCatalog.create(
        steps=[
            MigrationStep.postgres(number=1, up_sql="CREATE TABLE step_one (id UUID PRIMARY KEY);"),
            MigrationStep.postgres(number=2, up_sql="CREATE TABLE step_two (id UUID PRIMARY KEY);"),
        ],
        releases=[
            MigrationReleasePin("1.0.0", 1),
            MigrationReleasePin("2.0.0", 2),
        ],
    )

    report = MigrationRunner(provider, catalog).migrate("2.0.0")

    assert report.initial_version == 0
    assert report.current_version == 2
    assert list(report.applied_steps) == [1, 2]
    assert conn.events.count("begin_transaction") == 1
    assert conn.events.count("commit") == 1
    assert conn.events.count("rollback") == 0
    assert conn.closed is True

    assert conn.events[0] == "begin_transaction"
    assert conn.events[1] == "scalar:SELECT pg_try_advisory_xact_lock(564535375002);"
    assert conn.events[2] == "scalar:SHOW standard_conforming_strings;"
    assert MIGRATIONS_TABLE_NAME in conn.events[3]
    assert conn.events[4].startswith("query:SELECT number, fingerprint")
    assert conn.events[-2:] == ["commit", "close"]
    assert all("pg_advisory_lock(" not in evt and "pg_advisory_unlock" not in evt for evt in conn.events)


def test_postgres_migrate_raises_runtime_error_when_advisory_xact_lock_returns_false() -> None:
    conn = _RecordingPostgresConnection(lock_result=False)
    provider = _FakePostgresProvider(conn)
    catalog = MigrationCatalog.create(
        steps=[MigrationStep.postgres(number=1, up_sql="CREATE TABLE step_one (id UUID PRIMARY KEY);")],
        releases=[MigrationReleasePin("1.0.0", 1)],
    )

    with pytest.raises(RuntimeError, match="Another migration runner owns this database."):
        MigrationRunner(provider, catalog).migrate("1.0.0")

    assert conn.events == [
        "begin_transaction",
        "scalar:SELECT pg_try_advisory_xact_lock(564535375002);",
        "rollback",
        "close",
    ]
    assert conn.executed_non_queries == []
    assert conn.closed is True


@pytest.mark.parametrize("conforming_value", ["off", None])
def test_postgres_migrate_raises_runtime_error_when_standard_conforming_strings_not_on(
    conforming_value: object,
) -> None:
    conn = _RecordingPostgresConnection(standard_conforming_strings=conforming_value)
    provider = _FakePostgresProvider(conn)
    catalog = MigrationCatalog.create(
        steps=[MigrationStep.postgres(number=1, up_sql="CREATE TABLE step_one (id UUID PRIMARY KEY);")],
        releases=[MigrationReleasePin("1.0.0", 1)],
    )

    with pytest.raises(RuntimeError, match="standard_conforming_strings=on"):
        MigrationRunner(provider, catalog).migrate("1.0.0")

    assert conn.events == [
        "begin_transaction",
        "scalar:SELECT pg_try_advisory_xact_lock(564535375002);",
        "scalar:SHOW standard_conforming_strings;",
        "rollback",
        "close",
    ]
    assert conn.executed_non_queries == []
    assert conn.closed is True


def test_postgres_migrate_rolls_back_single_transaction_when_later_step_fails() -> None:
    conn = _RecordingPostgresConnection(fail_on_sql_substring="CREATE TABLE step_two")
    provider = _FakePostgresProvider(conn)
    catalog = MigrationCatalog.create(
        steps=[
            MigrationStep.postgres(number=1, up_sql="CREATE TABLE step_one (id UUID PRIMARY KEY);"),
            MigrationStep.postgres(number=2, up_sql="CREATE TABLE step_two (id UUID PRIMARY KEY);"),
        ],
        releases=[MigrationReleasePin("2.0.0", 2)],
    )

    with pytest.raises(RuntimeError, match="Simulated SQL failure"):
        MigrationRunner(provider, catalog).migrate("2.0.0")

    assert conn.events.count("begin_transaction") == 1
    assert conn.events.count("rollback") == 1
    assert conn.events.count("commit") == 0
    assert conn.events[-2:] == ["rollback", "close"]
    assert conn.closed is True
