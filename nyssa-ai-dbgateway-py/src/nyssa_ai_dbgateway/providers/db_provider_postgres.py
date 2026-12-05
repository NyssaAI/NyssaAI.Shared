# Responsibility: PostgreSQL database provider implementation.
# Public interface:
# `-- DbProviderPostgres
#     +-- database_provider
#     +-- dialect
#     +-- new(connection_string)
#     +-- open_connection()
#     `-- prepare(settings)
"""PostgreSQL database provider."""

import psycopg
from nyssa_ai_dbgateway.types import DbDialect, DbGatewayConfiguration
from nyssa_ai_dbgateway.validate_db_gateway_configuration import validate_db_gateway_configuration
from nyssa_ai_dbgateway.providers.db_connection_adapter import DbConnectionAdapter
from nyssa_ai_dbgateway.providers.normalize_postgres_connection_string import (
    normalize_postgres_connection_string,
)
from nyssa_ai_dbgateway.providers.postgres_connection_adapter import PostgresConnectionAdapter


class DbProviderPostgres:
    """Database provider for PostgreSQL using psycopg."""

    def __init__(self, connection_string: str) -> None:
        self._connection_string = connection_string

    @property
    def database_provider(self) -> str:
        return "postgresql"

    @property
    def dialect(self) -> DbDialect:
        return "postgres"

    def open_connection(self) -> DbConnectionAdapter:
        conn = psycopg.connect(self._connection_string, autocommit=True)
        return PostgresConnectionAdapter(conn)

    @staticmethod
    def prepare(settings: DbGatewayConfiguration) -> "DbProviderPostgres":
        validate_db_gateway_configuration(settings)
        normalized = normalize_postgres_connection_string(
            settings.connection_string,
            default_loopback_ssl_disable=False,
        )
        return DbProviderPostgres(normalized)
