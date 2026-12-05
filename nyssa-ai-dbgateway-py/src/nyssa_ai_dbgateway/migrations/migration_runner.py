# Responsibility: Concurrency-safe migration runner applying and reverting versioned catalog steps.
# Public interface:
# `-- MigrationRunner
#     +-- get_current_version()
#     +-- get_history()
#     +-- migrate(target)
#     +-- migrate_up()
#     +-- new(provider, catalog)
#     `-- verify(strict)
"""Migration runner executing versioned database migrations."""

import time
from contextlib import suppress

from nyssa_ai_dbgateway.logging.emit_gateway_log import emit_gateway_log
from nyssa_ai_dbgateway.migrations.migration_catalog import MigrationCatalog
from nyssa_ai_dbgateway.migrations.migration_report import MigrationReport
from nyssa_ai_dbgateway.migrations.migrations_table_name import (
    MIGRATIONS_TABLE_NAME,
    SQL_LOCK_POSTGRES,
    SQL_SELECT_HISTORY,
    SQL_STANDARD_CONFORMING_STRINGS,
    SQL_TABLE_POSTGRES,
    SQL_TABLE_SQLITE,
)
from nyssa_ai_dbgateway.providers.db_connection_adapter import DbConnectionAdapter
from nyssa_ai_dbgateway.providers.db_provider import DbProvider
from nyssa_ai_dbgateway.types import DbDialect


def _execute_step_sql(
    conn: DbConnectionAdapter,
    sql: str,
    timeout_seconds: int | None,
) -> None:
    if timeout_seconds is not None:
        conn.execute_non_query(sql, timeout_seconds=timeout_seconds)
    else:
        conn.execute_non_query(sql)


class MigrationRunner:
    """Orchestrates schema migrations with fingerprint verification and concurrency locking."""

    def __init__(
        self,
        provider: DbProvider,
        catalog: MigrationCatalog,
    ) -> None:
        self._provider = provider
        self._catalog = catalog

    def get_history(self) -> list[tuple[int, str]]:
        """Return list of (number, fingerprint) applied so far."""
        conn = self._provider.open_connection()
        try:
            self._ensure_table(conn)
            return self._read_history(conn)
        finally:
            conn.close()

    def get_current_version(self) -> int:
        """Return latest applied migration number."""
        history = self.get_history()
        return history[-1][0] if history else 0

    def verify(self, strict: bool = True) -> None:
        """Verify that existing database migration history matches current catalog fingerprints."""
        history = self.get_history()
        for num, fp in history:
            step = self._catalog.get_step(num)
            if step is None:
                if strict:
                    raise ValueError(f"Applied migration step {num} is missing from catalog.")
                continue
            expected_fp = step.compute_fingerprint(self._provider.dialect)
            if fp != expected_fp:
                raise ValueError(
                    f"Migration step {num} fingerprint mismatch. Database: {fp}, Catalog: {expected_fp}."
                )

    def migrate_up(self) -> MigrationReport:
        """Migrate up to the catalog's latest step."""
        return self.migrate(self._catalog.latest_step_number)

    def migrate(self, target: str | int) -> MigrationReport:
        """Migrate database to target step number or release tag."""
        target_version = self._catalog.resolve_target_version(target)
        if target_version < 0 or target_version > self._catalog.latest_step_number:
            raise ValueError(
                f"Target version {target_version} is out of bounds (0..{self._catalog.latest_step_number})."
            )

        dialect = self._provider.dialect
        if dialect == "sqlite" and any(step.is_postgres_only for step in self._catalog.steps):
            raise ValueError(
                "Migrations containing PostgreSQL-only steps cannot be executed against SQLite."
            )
        if dialect not in ("sqlite", "postgres"):
            raise ValueError(f"Unsupported migration dialect '{dialect}'.")

        started = time.monotonic()
        conn = self._provider.open_connection()
        in_transaction = False

        try:
            conn.begin_transaction()
            in_transaction = True

            if dialect == "postgres":
                self._acquire_postgres_lock_and_verify_session(conn)

            self._ensure_table(conn)

            history = self._read_history(conn)
            initial_version = history[-1][0] if history else 0
            self._verify_history(history, dialect)

            applied, reverted, current = self._apply_steps(conn, dialect, initial_version, target_version)

            conn.commit()
            in_transaction = False

            emit_gateway_log(
                "info",
                "migrations.migrate",
                {
                    "elapsed_ms": (time.monotonic() - started) * 1000,
                    "outcome": "success",
                    "initial_version": initial_version,
                    "current_version": current,
                    "target_version": target_version,
                },
            )
            return MigrationReport(
                initial_version=initial_version,
                current_version=current,
                applied_steps=applied,
                reverted_steps=reverted,
                target_version=target_version,
            )
        except Exception as err:
            if in_transaction:
                with suppress(Exception):
                    conn.rollback()
            emit_gateway_log(
                "error",
                "migrations.migrate",
                {
                    "elapsed_ms": (time.monotonic() - started) * 1000,
                    "outcome": "failure",
                    "target_version": target_version,
                },
                err,
            )
            raise
        finally:
            conn.close()

    @staticmethod
    def _acquire_postgres_lock_and_verify_session(conn: DbConnectionAdapter) -> None:
        if conn.execute_scalar(SQL_LOCK_POSTGRES) is not True:
            raise RuntimeError("Another migration runner owns this database.")
        conforming = conn.execute_scalar(SQL_STANDARD_CONFORMING_STRINGS)
        if not isinstance(conforming, str) or conforming != "on":
            raise RuntimeError("Migrations require PostgreSQL standard_conforming_strings=on.")

    def _verify_history(self, history: list[tuple[int, str]], dialect: DbDialect) -> None:
        for num, fp in history:
            step = self._catalog.get_step(num)
            if step is not None and step.compute_fingerprint(dialect) != fp:
                raise ValueError(f"Corrupted migration history on step {num}.")

    def _apply_steps(
        self,
        conn: DbConnectionAdapter,
        dialect: DbDialect,
        initial_version: int,
        target_version: int,
    ) -> tuple[list[int], list[int], int]:
        applied: list[int] = []
        reverted: list[int] = []
        current = initial_version

        if target_version > initial_version:
            for step_num in range(initial_version + 1, target_version + 1):
                step = self._catalog.get_step(step_num)
                if step is None:
                    raise ValueError(f"Missing migration step {step_num}.")
                up_sql = step.get_up_sql(dialect)
                fp = step.compute_fingerprint(dialect)
                _execute_step_sql(conn, up_sql, step.command_timeout_seconds)
                insert_sql = (
                    f"INSERT INTO {MIGRATIONS_TABLE_NAME} (number, fingerprint) VALUES (@p0, @p1);"
                    if dialect == "sqlite"
                    else f"INSERT INTO {MIGRATIONS_TABLE_NAME} (number, fingerprint) VALUES ($1, $2);"
                )
                params: dict[str, object] | list[object] = (
                    {"p0": step_num, "p1": fp} if dialect == "sqlite" else [step_num, fp]
                )
                conn.execute_non_query(insert_sql, params)
                applied.append(step_num)
                current = step_num
        elif target_version < initial_version:
            down_steps: list[tuple[int, str, int | None]] = []
            for step_num in range(initial_version, target_version, -1):
                step = self._catalog.get_step(step_num)
                if step is None:
                    raise ValueError(f"Missing migration step {step_num} for rollback.")
                down_sql = step.get_down_sql(dialect)
                if down_sql is None:
                    raise ValueError(f"Migration step {step_num} does not define rollback down_sql.")
                down_steps.append((step_num, down_sql, step.command_timeout_seconds))

            for step_num, down_sql, timeout_seconds in down_steps:
                _execute_step_sql(conn, down_sql, timeout_seconds)
                delete_sql = (
                    f"DELETE FROM {MIGRATIONS_TABLE_NAME} WHERE number = @p0;"
                    if dialect == "sqlite"
                    else f"DELETE FROM {MIGRATIONS_TABLE_NAME} WHERE number = $1;"
                )
                params = {"p0": step_num} if dialect == "sqlite" else [step_num]
                conn.execute_non_query(delete_sql, params)
                reverted.append(step_num)
                current = step_num - 1

        return applied, reverted, current

    def _ensure_table(self, conn: DbConnectionAdapter) -> None:
        table_sql = SQL_TABLE_SQLITE if self._provider.dialect == "sqlite" else SQL_TABLE_POSTGRES
        conn.execute_non_query(table_sql)

    @staticmethod
    def _read_history(conn: DbConnectionAdapter) -> list[tuple[int, str]]:
        _, rows = conn.execute_query(SQL_SELECT_HISTORY)
        history: list[tuple[int, str]] = []
        for r in rows:
            num_val = r[0]
            num = int(num_val) if isinstance(num_val, (int, str)) else 0
            history.append((num, str(r[1])))
        return history
