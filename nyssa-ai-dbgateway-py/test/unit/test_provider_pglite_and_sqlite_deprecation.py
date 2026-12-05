"""Unit tests for PGLite provider preparation and SQLite deprecation warnings."""

import os
import tempfile

import pytest

from nyssa_ai_dbgateway.commands.data_record_reader import DataRecordReader
from nyssa_ai_dbgateway.commands.parameter_binder import ParameterBinder
from nyssa_ai_dbgateway.gateway.db_gateway_client import DbGatewayClient
from nyssa_ai_dbgateway.providers.db_provider_pglite import DbProviderPglite
from nyssa_ai_dbgateway.providers.db_provider_registry import DbProviderRegistry
from nyssa_ai_dbgateway.providers.db_provider_sqlite import DbProviderSqlite
from nyssa_ai_dbgateway.types import DbDialect, DbGatewayConfiguration


class _CreateCompatTable:
    def get_sql(self, dialect: DbDialect) -> str:
        return "CREATE TABLE compat_items (val TEXT NOT NULL);"

    def bind_parameters(self, parameters: ParameterBinder, dialect: DbDialect) -> None:
        return None


class _InsertCompatRow:
    def __init__(self, value: str) -> None:
        self._value = value

    def get_sql(self, dialect: DbDialect) -> str:
        return "INSERT INTO compat_items (val) VALUES (@val);"

    def bind_parameters(self, parameters: ParameterBinder, dialect: DbDialect) -> None:
        parameters.add("@val", self._value)


class _ReadCompatRow:
    def get_sql(self, dialect: DbDialect) -> str:
        return "SELECT val FROM compat_items LIMIT 1;"

    def bind_parameters(self, parameters: ParameterBinder, dialect: DbDialect) -> None:
        return None

    def map_result(self, reader: DataRecordReader) -> str | None:
        try:
            return None if reader.is_null(0) else reader.get_string(0)
        except IndexError:
            return None


@pytest.mark.parametrize(
    "connection_string",
    [
        "postgresql://postgres:postgres@127.0.0.1:55439/nyssa_test",
        "postgres://postgres:postgres@127.0.0.1:55439/nyssa_test",
        "postgres://localhost:5432/nyssa_test?sslmode=disable",
        "host=127.0.0.1 port=55439 dbname=nyssa_test user=postgres password=postgres",
        "host=localhost dbname=nyssa_test",
    ],
)
def test_pglite_prepare_valid_wire_connection_strings_succeeds_without_io(
    connection_string: str,
) -> None:
    settings = DbGatewayConfiguration(
        database_provider="pglite",
        connection_string=connection_string,
    )

    provider = DbProviderPglite.prepare(settings)

    assert provider.database_provider == "pglite"
    assert provider.dialect == "postgres"


@pytest.mark.parametrize(
    "invalid_connection_string",
    [
        "",
        "   ",
        "\t\n",
        "postgres://",
        "postgresql://",
        "http://127.0.0.1:5432/nyssa_test",
        "sqlite://local.db",
        "dbname=nyssa_test",
        "host=localhost port=0 dbname=nyssa_test",
    ],
)
def test_pglite_prepare_blank_or_invalid_connection_string_raises_value_error(
    invalid_connection_string: str,
) -> None:
    settings = DbGatewayConfiguration(
        database_provider="pglite",
        connection_string=invalid_connection_string,
    )

    with pytest.raises(ValueError):
        DbProviderPglite.prepare(settings)


@pytest.mark.parametrize(
    ("provider_name", "connection_string"),
    [
        ("pglite", "postgresql://postgres:postgres@127.0.0.1:55439/nyssa_test"),
        ("  PGLITE  ", "postgres://postgres:postgres@127.0.0.1:55439/nyssa_test"),
    ],
)
def test_pglite_registry_and_gateway_create_report_pglite_and_postgres_dialect(
    provider_name: str,
    connection_string: str,
) -> None:
    settings = DbGatewayConfiguration(
        database_provider=provider_name,
        connection_string=connection_string,
    )

    factory = DbProviderRegistry.register_database_providers(settings)
    provider = factory()
    gateway = DbGatewayClient.create(settings)

    assert provider.database_provider == "pglite"
    assert provider.dialect == "postgres"
    assert gateway.database_provider == "pglite"
    assert gateway.dialect == "postgres"


@pytest.mark.parametrize(
    "invalid_connection_string",
    [
        "",
        "   ",
        "postgres://",
        "http://127.0.0.1:5432/nyssa_test",
        "dbname=nyssa_test",
    ],
)
def test_pglite_gateway_create_invalid_connection_string_raises_value_error(
    invalid_connection_string: str,
) -> None:
    settings = DbGatewayConfiguration(
        database_provider="pglite",
        connection_string=invalid_connection_string,
    )

    with pytest.raises(ValueError) as exc_info:
        DbGatewayClient.create(settings)

    assert "unknown database provider" not in str(exc_info.value).lower()


def test_sqlite_prepare_emits_deprecation_warning_and_preserves_connection() -> None:
    settings = DbGatewayConfiguration(
        database_provider="sqlite",
        connection_string="Data Source=:memory:",
    )

    with pytest.deprecated_call() as warnings_record:
        provider = DbProviderSqlite.prepare(settings)

    assert len(warnings_record) >= 1
    assert str(warnings_record[0].message).strip() != ""
    assert provider.database_provider == "sqlite"
    assert provider.dialect == "sqlite"

    conn = provider.open_connection()
    try:
        assert conn.execute_scalar("SELECT 1;") == 1
    finally:
        conn.close()


def test_sqlite_gateway_create_emits_deprecation_warning_and_preserves_commands_and_transactions() -> None:
    with tempfile.TemporaryDirectory() as tmp_dir:
        db_path = os.path.join(tmp_dir, "compat.db")
        settings = DbGatewayConfiguration(
            database_provider="sqlite",
            connection_string=f"Data Source={db_path}",
        )

        with pytest.deprecated_call():
            client = DbGatewayClient.create(settings)

        assert client.database_provider == "sqlite"
        assert client.dialect == "sqlite"

        client.execute(_CreateCompatTable())
        client.execute(_InsertCompatRow("backward-compatible"))
        loaded = client.execute_command(_ReadCompatRow())

        assert loaded == "backward-compatible"
        assert client.scalar("SELECT COUNT(*) FROM compat_items;") == 1

        def insert_in_tx(tx_val: str) -> str:
            with client.begin_transaction() as tx:
                tx.execute(_InsertCompatRow(tx_val))
            return tx_val

        insert_in_tx("tx-row")
        assert client.scalar("SELECT COUNT(*) FROM compat_items;") == 2
