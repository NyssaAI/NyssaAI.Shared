"""Use-case tests for PostgreSQL, PGLite, pgvector embeddings, jsonb, 1-D arrays, and SQLite backward compatibility."""

import json
import os
import sqlite3
import struct
import tempfile
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from urllib.parse import quote
from uuid import UUID, uuid4

import psycopg
import pytest

from nyssa_ai_dbgateway.commands.data_record_reader import DataRecordReader
from nyssa_ai_dbgateway.commands.parameter_binder import ParameterBinder
from nyssa_ai_dbgateway.gateway.db_gateway_client import DbGatewayClient
from nyssa_ai_dbgateway.migrations.migration_catalog import MigrationCatalog
from nyssa_ai_dbgateway.migrations.migration_release_pin import MigrationReleasePin
from nyssa_ai_dbgateway.migrations.migration_runner import MigrationRunner
from nyssa_ai_dbgateway.migrations.migration_step import MigrationStep
from nyssa_ai_dbgateway.migrations.migrations_table_name import MIGRATIONS_TABLE_NAME
from nyssa_ai_dbgateway.providers.db_provider_registry import DbProviderRegistry
from nyssa_ai_dbgateway.types import DbDialect, DbGatewayConfiguration


def _get_postgres_connection_string() -> str:
    conn_str = os.environ.get("NYSSAAI_DBGATEWAY_POSTGRES") or os.environ.get("NYSSAAI_REPOSITORY_POSTGRES")
    if not conn_str or not conn_str.strip():
        raise RuntimeError("Set NYSSAAI_DBGATEWAY_POSTGRES to an isolated PostgreSQL test database.")
    return conn_str


def _to_postgres_uri(connection_string: str) -> str:
    if connection_string.lower().startswith("postgres://"):
        return connection_string
    if connection_string.lower().startswith("postgresql://"):
        return "postgres://" + connection_string[len("postgresql://") :]

    info = psycopg.conninfo.conninfo_to_dict(connection_string)
    user = quote(str(info.get("user", "postgres")), safe="")
    password = quote(str(info.get("password", "")), safe="")
    host = str(info.get("host", "127.0.0.1"))
    port = str(info.get("port", "5432"))
    dbname = quote(str(info.get("dbname", "postgres")), safe="")
    sslmode = info.get("sslmode")
    query = f"?sslmode={sslmode}" if sslmode else ""
    return f"postgres://{user}:{password}@{host}:{port}/{dbname}{query}"


def _build_vector_catalog() -> MigrationCatalog:
    return MigrationCatalog.create(
        steps=[
            MigrationStep.postgres(
                number=1,
                up_sql="""
                    CREATE TABLE tutorial_vector_docs (
                        id UUID PRIMARY KEY,
                        embedding vector(3) NOT NULL,
                        nullable_embedding vector(3) NULL,
                        metadata jsonb NULL,
                        tags text[] NOT NULL,
                        related_ids uuid[] NOT NULL,
                        scores bigint[] NOT NULL,
                        counts integer[] NOT NULL,
                        optional_tags text[] NULL
                    );
                """,
                down_sql="DROP TABLE tutorial_vector_docs;",
            )
        ],
        releases=[
            MigrationReleasePin("0.0.0", 0),
            MigrationReleasePin("1.0.0", 1),
        ],
    )


def _reset_vector_schema(conn_str: str) -> None:
    conn = psycopg.connect(conn_str, autocommit=True)
    try:
        with conn.cursor() as cursor:
            cursor.execute("CREATE EXTENSION IF NOT EXISTS vector;")
            cursor.execute("DROP TABLE IF EXISTS tutorial_vector_docs;")
            cursor.execute(f"DROP TABLE IF EXISTS {MIGRATIONS_TABLE_NAME};")
    finally:
        conn.close()


@pytest.fixture()
def clean_postgres_vector_schema() -> Iterator[str]:
    conn_str = _get_postgres_connection_string()
    _reset_vector_schema(conn_str)
    try:
        yield conn_str
    finally:
        _reset_vector_schema(conn_str)


@dataclass(frozen=True, slots=True)
class VectorDocRow:
    """Loaded PostgreSQL vector document row."""

    id: UUID
    embedding: list[float]
    nullable_embedding: list[float] | None
    metadata_json: str | None
    tags: list[str]
    related_ids: list[UUID]
    scores: list[int]
    counts: list[int]
    optional_tags: list[str] | None


@dataclass(frozen=True, slots=True)
class InsertVectorDocCommand:
    """Typed non-query inserting vector, jsonb, and 1-D scalar arrays."""

    id: UUID
    embedding: Sequence[float]
    nullable_embedding: Sequence[float] | None
    metadata_json: str | None
    tags: Sequence[str]
    related_ids: Sequence[UUID]
    scores: Sequence[int]
    counts: Sequence[int]
    optional_tags: Sequence[str] | None = None

    def get_sql(self, dialect: DbDialect) -> str:
        return """
            INSERT INTO tutorial_vector_docs
                (id, embedding, nullable_embedding, metadata, tags, related_ids, scores, counts, optional_tags)
            VALUES
                (@id, @embedding, @nullableEmbedding, @metadata, @tags, @relatedIds, @scores, @counts, @optionalTags);
        """

    def bind_parameters(self, parameters: ParameterBinder, dialect: DbDialect) -> None:
        parameters.add("@id", self.id)
        parameters.add_vector("@embedding", self.embedding)
        parameters.add_nullable_vector("@nullableEmbedding", self.nullable_embedding)
        parameters.add_json("@metadata", self.metadata_json)
        parameters.add_string_array("@tags", self.tags)
        parameters.add_guid_array("@relatedIds", self.related_ids)
        parameters.add_int64_array("@scores", self.scores)
        parameters.add_int32_array("@counts", self.counts)
        parameters.add_string_array("@optionalTags", self.optional_tags)


@dataclass(frozen=True, slots=True)
class GetVectorDocByIdCommand:
    """Typed command reading a persisted PostgreSQL vector document row."""

    id: UUID

    def get_sql(self, dialect: DbDialect) -> str:
        return """
            SELECT id, embedding, nullable_embedding, metadata, tags, related_ids, scores, counts, optional_tags
            FROM tutorial_vector_docs
            WHERE id = @id;
        """

    def bind_parameters(self, parameters: ParameterBinder, dialect: DbDialect) -> None:
        parameters.add("@id", self.id)

    def map_result(self, reader: DataRecordReader) -> VectorDocRow | None:
        try:
            doc_id = reader.get_uuid(0)
        except IndexError:
            return None

        return VectorDocRow(
            id=doc_id,
            embedding=reader.get_vector(1),
            nullable_embedding=reader.get_nullable_vector(2),
            metadata_json=None if reader.is_null(3) else reader.get_string(3),
            tags=reader.get_string_array(4),
            related_ids=reader.get_guid_array(5),
            scores=reader.get_int64_array(6),
            counts=reader.get_int32_array(7),
            optional_tags=reader.get_nullable_string_array(8),
        )


@dataclass(frozen=True, slots=True)
class SearchNearestVectorIdsQuery:
    """Typed query ordering rows by pgvector cosine distance (<=>)."""

    query_vector: Sequence[float]

    def get_sql(self, dialect: DbDialect) -> str:
        return "SELECT id FROM tutorial_vector_docs ORDER BY embedding <=> @query, id;"

    def bind_parameters(self, parameters: ParameterBinder, dialect: DbDialect) -> None:
        parameters.add_vector("@query", self.query_vector)

    def map_row(self, reader: DataRecordReader) -> UUID:
        return reader.get_uuid(0)


@dataclass(frozen=True, slots=True)
class FilterByScalarArraysQuery:
    """Typed query filtering via PostgreSQL 1-D scalar arrays and JSONB operator."""

    ids: Sequence[UUID]
    first_tags: Sequence[str]
    first_scores: Sequence[int]
    ranks: Sequence[int]

    def get_sql(self, dialect: DbDialect) -> str:
        return """
            SELECT id
            FROM tutorial_vector_docs
            WHERE id = ANY(@ids)
              AND tags[1] = ANY(@firstTags)
              AND scores[1] = ANY(@firstScores)
              AND (metadata->>'rank')::int = ANY(@ranks)
            ORDER BY id;
        """

    def bind_parameters(self, parameters: ParameterBinder, dialect: DbDialect) -> None:
        parameters.add_guid_array("@ids", self.ids)
        parameters.add_string_array("@firstTags", self.first_tags)
        parameters.add_int64_array("@firstScores", self.first_scores)
        parameters.add_int32_array("@ranks", self.ranks)

    def map_row(self, reader: DataRecordReader) -> UUID:
        return reader.get_uuid(0)


@dataclass(frozen=True, slots=True)
class SqliteVectorRow:
    """Loaded SQLite backward-compatibility vector and JSON row."""

    id: UUID
    embedding: list[float]
    nullable_embedding: list[float] | None
    metadata_json: str | None


@dataclass(frozen=True, slots=True)
class InsertSqliteVectorRowCommand:
    """Typed non-query inserting vector blob and JSON text into SQLite."""

    id: UUID
    embedding: Sequence[float]
    nullable_embedding: Sequence[float] | None
    metadata_json: str | None

    def get_sql(self, dialect: DbDialect) -> str:
        return (
            "INSERT INTO tutorial_sqlite_vectors (id, embedding, nullable_embedding, metadata) "
            "VALUES (@id, @embedding, @nullableEmbedding, @metadata);"
        )

    def bind_parameters(self, parameters: ParameterBinder, dialect: DbDialect) -> None:
        parameters.add("@id", self.id)
        parameters.add_vector("@embedding", self.embedding)
        parameters.add_nullable_vector("@nullableEmbedding", self.nullable_embedding)
        parameters.add_json("@metadata", self.metadata_json)


@dataclass(frozen=True, slots=True)
class GetSqliteVectorRowByIdCommand:
    """Typed command reading a persisted SQLite vector and JSON row."""

    id: UUID

    def get_sql(self, dialect: DbDialect) -> str:
        return "SELECT id, embedding, nullable_embedding, metadata FROM tutorial_sqlite_vectors WHERE id = @id;"

    def bind_parameters(self, parameters: ParameterBinder, dialect: DbDialect) -> None:
        parameters.add("@id", self.id)

    def map_result(self, reader: DataRecordReader) -> SqliteVectorRow | None:
        try:
            row_id = reader.get_uuid(0)
        except IndexError:
            return None

        return SqliteVectorRow(
            id=row_id,
            embedding=reader.get_vector(1),
            nullable_embedding=reader.get_nullable_vector(2),
            metadata_json=None if reader.is_null(3) else reader.get_string(3),
        )


@pytest.mark.parametrize("provider_name", ["postgresql", "pglite"])
def test_vector_json_array_workflow_postgres_and_pglite_round_trips_pgvector_jsonb_and_arrays(
    clean_postgres_vector_schema: str,
    provider_name: str,
) -> None:
    catalog = _build_vector_catalog()
    settings = DbGatewayConfiguration(
        database_provider=provider_name,
        connection_string=clean_postgres_vector_schema,
    )
    provider = DbProviderRegistry.register_database_providers(settings)()
    runner = MigrationRunner(provider, catalog)

    upgrade = runner.migrate("1.0.0")
    assert upgrade.initial_version == 0
    assert upgrade.current_version == 1
    assert list(upgrade.applied_steps) == [1]

    gateway = DbGatewayClient.create(settings)
    assert gateway.database_provider == provider_name
    assert gateway.dialect == "postgres"

    id_exact = UUID("00000000-0000-0000-0000-000000000001")
    id_near = UUID("00000000-0000-0000-0000-000000000002")
    id_orthogonal = UUID("00000000-0000-0000-0000-000000000003")
    related_a = UUID("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa")
    related_b = UUID("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb")

    gateway.execute(
        InsertVectorDocCommand(
            id=id_exact,
            embedding=[1.0, 0.0, 0.0],
            nullable_embedding=None,
            metadata_json='{"title":"exact","rank":1}',
            tags=["alpha", "vector"],
            related_ids=[related_a, related_b],
            scores=[100, 9_000_000_000],
            counts=[1, 2, 3],
            optional_tags=None,
        )
    )
    gateway.execute(
        InsertVectorDocCommand(
            id=id_near,
            embedding=[0.75, 0.5, 0.0],
            nullable_embedding=[0.25, -0.5, 1.0],
            metadata_json='{"title":"near","rank":2}',
            tags=["beta", "jsonb"],
            related_ids=[related_b],
            scores=[200],
            counts=[4, 5],
            optional_tags=["opt"],
        )
    )
    gateway.execute(
        InsertVectorDocCommand(
            id=id_orthogonal,
            embedding=[0.0, 1.0, 0.0],
            nullable_embedding=None,
            metadata_json=None,
            tags=["gamma"],
            related_ids=[],
            scores=[],
            counts=[],
            optional_tags=None,
        )
    )

    loaded_exact = gateway.execute_command(GetVectorDocByIdCommand(id=id_exact))
    assert loaded_exact is not None
    assert loaded_exact.embedding == pytest.approx([1.0, 0.0, 0.0])
    assert loaded_exact.nullable_embedding is None
    assert loaded_exact.metadata_json is not None
    assert json.loads(loaded_exact.metadata_json) == {"title": "exact", "rank": 1}
    assert loaded_exact.tags == ["alpha", "vector"]
    assert loaded_exact.related_ids == [related_a, related_b]
    assert loaded_exact.scores == [100, 9_000_000_000]
    assert loaded_exact.counts == [1, 2, 3]
    assert loaded_exact.optional_tags is None

    loaded_near = gateway.execute_command(GetVectorDocByIdCommand(id=id_near))
    assert loaded_near is not None
    assert loaded_near.nullable_embedding == pytest.approx([0.25, -0.5, 1.0])
    assert loaded_near.optional_tags == ["opt"]

    loaded_orthogonal = gateway.execute_command(GetVectorDocByIdCommand(id=id_orthogonal))
    assert loaded_orthogonal is not None
    assert loaded_orthogonal.metadata_json is None
    assert loaded_orthogonal.related_ids == []
    assert loaded_orthogonal.scores == []
    assert loaded_orthogonal.counts == []

    ordered_ids = gateway.query(SearchNearestVectorIdsQuery(query_vector=[1.0, 0.0, 0.0]))
    assert ordered_ids == [id_exact, id_near, id_orthogonal]

    filtered_ids = gateway.query(
        FilterByScalarArraysQuery(
            ids=[id_exact, id_near, id_orthogonal],
            first_tags=["alpha", "gamma"],
            first_scores=[100],
            ranks=[1],
        )
    )
    assert filtered_ids == [id_exact]

    downgrade = runner.migrate("0.0.0")
    assert downgrade.initial_version == 1
    assert downgrade.current_version == 0
    assert list(downgrade.reverted_steps) == [1]


def test_pglite_provider_postgres_uri_connection_string_executes_queries_and_postgres_migrations(
    clean_postgres_vector_schema: str,
) -> None:
    postgres_uri = _to_postgres_uri(clean_postgres_vector_schema)
    catalog = _build_vector_catalog()
    settings = DbGatewayConfiguration(
        database_provider="pglite",
        connection_string=postgres_uri,
    )
    provider = DbProviderRegistry.register_database_providers(settings)()
    runner = MigrationRunner(provider, catalog)

    report = runner.migrate("1.0.0")
    assert list(report.applied_steps) == [1]

    gateway = DbGatewayClient.create(settings)
    doc_id = uuid4()
    gateway.execute(
        InsertVectorDocCommand(
            id=doc_id,
            embedding=[0.125, -0.5, 1.0],
            nullable_embedding=None,
            metadata_json='{"provider":"pglite"}',
            tags=["uri"],
            related_ids=[doc_id],
            scores=[42],
            counts=[7],
            optional_tags=None,
        )
    )

    loaded = gateway.execute_command(GetVectorDocByIdCommand(id=doc_id))
    assert loaded is not None
    assert loaded.embedding == pytest.approx([0.125, -0.5, 1.0])
    assert loaded.tags == ["uri"]
    assert loaded.metadata_json is not None
    assert json.loads(loaded.metadata_json) == {"provider": "pglite"}


def test_vector_and_json_round_trip_sqlite_backward_compatibility_persists_blobs_and_json() -> None:
    with tempfile.TemporaryDirectory() as tmp_dir:
        db_path = os.path.join(tmp_dir, "sqlite_vectors.db")
        sqlite_catalog = MigrationCatalog.create(
            steps=[
                MigrationStep.universal(
                    number=1,
                    up_sql=(
                        "CREATE TABLE tutorial_sqlite_vectors ("
                        "id TEXT PRIMARY KEY, "
                        "embedding BLOB NOT NULL, "
                        "nullable_embedding BLOB NULL, "
                        "metadata TEXT NULL"
                        ");"
                    ),
                    down_sql="DROP TABLE tutorial_sqlite_vectors;",
                )
            ],
            releases=[
                MigrationReleasePin("0.0.0", 0),
                MigrationReleasePin("1.0.0", 1),
            ],
        )
        settings = DbGatewayConfiguration(
            database_provider="sqlite",
            connection_string=f"Data Source={db_path}",
        )
        provider = DbProviderRegistry.register_database_providers(settings)()
        MigrationRunner(provider, sqlite_catalog).migrate("1.0.0")

        gateway = DbGatewayClient.create(settings)
        assert gateway.database_provider == "sqlite"
        assert gateway.dialect == "sqlite"

        first_id = uuid4()
        second_id = uuid4()

        gateway.execute(
            InsertSqliteVectorRowCommand(
                id=first_id,
                embedding=[0.125, -0.5, 1.0],
                nullable_embedding=None,
                metadata_json='{"engine":"sqlite","count":3}',
            )
        )
        gateway.execute(
            InsertSqliteVectorRowCommand(
                id=second_id,
                embedding=[0.25, 0.5, -0.25],
                nullable_embedding=[0.5, -0.25, 0.75],
                metadata_json=None,
            )
        )

        first = gateway.execute_command(GetSqliteVectorRowByIdCommand(id=first_id))
        assert first is not None
        assert first.embedding == pytest.approx([0.125, -0.5, 1.0])
        assert first.nullable_embedding is None
        assert first.metadata_json is not None
        assert json.loads(first.metadata_json) == {"engine": "sqlite", "count": 3}

        second = gateway.execute_command(GetSqliteVectorRowByIdCommand(id=second_id))
        assert second is not None
        assert second.embedding == pytest.approx([0.25, 0.5, -0.25])
        assert second.nullable_embedding == pytest.approx([0.5, -0.25, 0.75])
        assert second.metadata_json is None

        # Verify persisted little-endian float32 BLOB bytes through an independent observer connection.
        raw_conn = sqlite3.connect(db_path)
        try:
            raw_row = raw_conn.execute(
                "SELECT embedding FROM tutorial_sqlite_vectors WHERE id = ?;",
                (str(first_id),),
            ).fetchone()
        finally:
            raw_conn.close()

        assert raw_row is not None
        assert raw_row[0] == struct.pack("<3f", 0.125, -0.5, 1.0)
