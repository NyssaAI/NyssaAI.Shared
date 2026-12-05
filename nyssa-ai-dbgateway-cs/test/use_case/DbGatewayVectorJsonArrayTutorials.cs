using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using NyssaAI.DbGateway.Configuration;
using NyssaAI.DbGateway.Migrations;
using NyssaAI.DbGateway.Providers;
using NyssaAI.DbGateway.UseCaseTests.Domain;
using NyssaAI.DbGateway.UseCaseTests.Fixtures;
using Xunit;

namespace NyssaAI.DbGateway.UseCaseTests;

[Collection("Database")]
public sealed class DbGatewayVectorJsonArrayTutorials
{
    private static MigrationCatalog VectorCatalog { get; } = MigrationCatalog.Create(
        steps:
        [
            MigrationStep.Postgres(
                number: 1,
                upSql: """
                    CREATE EXTENSION IF NOT EXISTS vector;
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
                    )
                    """,
                downSql: "DROP TABLE tutorial_vector_docs")
        ],
        releases:
        [
            new() { Release = "0.0.0", Number = 0 },
            new() { Release = "1.0.0", Number = 1 }
        ]);

    [Theory]
    [InlineData("postgresql")]
    [InlineData("pglite")]
    public async Task VectorJsonArrayWorkflow_PostgresAndPglite_MigratesAndRoundTripsPgvectorJsonbAndArrays(string providerName)
    {
        using var workspace = new DatabaseWorkspace();
        var services = new ServiceCollection();
        services.AddNyssaDbGateway(
            new DbGatewayConfiguration
            {
                DatabaseProvider = providerName,
                ConnectionString = workspace.ConnectionString(providerName)
            },
            migrations: VectorCatalog);

        await using var container = services.BuildServiceProvider();
        var provider = container.GetRequiredService<IDbProvider>();
        await ResetVectorSchemaAsync(provider, TestContext.Current.CancellationToken);

        var migrations = container.GetRequiredService<IMigrationRunner>();
        var upgrade = await migrations.MigrateAsync("1.0.0", TestContext.Current.CancellationToken);
        Assert.Equal(0, upgrade.FromNumber);
        Assert.Equal(1, upgrade.ToNumber);
        Assert.Equal(1, upgrade.AppliedCount);

        var gateway = container.GetRequiredService<IDbGateway>();
        Assert.Equal(providerName, gateway.DatabaseProvider);
        Assert.Equal(DbDialect.PostgreSql, gateway.Dialect);

        var idExact = Guid.Parse("00000000-0000-0000-0000-000000000001");
        var idNear = Guid.Parse("00000000-0000-0000-0000-000000000002");
        var idOrthogonal = Guid.Parse("00000000-0000-0000-0000-000000000003");
        var relatedA = Guid.Parse("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa");
        var relatedB = Guid.Parse("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb");

        await gateway.ExecuteAsync(new InsertVectorDocCommand
        {
            Id = idExact,
            Embedding = new[] { 1.0f, 0.0f, 0.0f },
            NullableEmbedding = null,
            MetadataJson = """{"title":"exact","rank":1}""",
            Tags = ["alpha", "vector"],
            RelatedIds = [relatedA, relatedB],
            Scores = [100L, 9_000_000_000L],
            Counts = [1, 2, 3],
            OptionalTags = null
        }, TestContext.Current.CancellationToken);

        await gateway.ExecuteAsync(new InsertVectorDocCommand
        {
            Id = idNear,
            Embedding = new[] { 0.75f, 0.5f, 0.0f },
            NullableEmbedding = new[] { 0.25f, -0.5f, 1.0f },
            MetadataJson = """{"title":"near","rank":2}""",
            Tags = ["beta", "jsonb"],
            RelatedIds = [relatedB],
            Scores = [200L],
            Counts = [4, 5],
            OptionalTags = ["opt"]
        }, TestContext.Current.CancellationToken);

        await gateway.ExecuteAsync(new InsertVectorDocCommand
        {
            Id = idOrthogonal,
            Embedding = new[] { 0.0f, 1.0f, 0.0f },
            NullableEmbedding = null,
            MetadataJson = null,
            Tags = ["gamma"],
            RelatedIds = [],
            Scores = [],
            Counts = [],
            OptionalTags = null
        }, TestContext.Current.CancellationToken);

        var loadedExact = await gateway.ExecuteAsync(new GetVectorDocByIdCommand { Id = idExact }, TestContext.Current.CancellationToken);
        Assert.NotNull(loadedExact);
        Assert.Equal([1.0f, 0.0f, 0.0f], loadedExact.Embedding);
        Assert.Null(loadedExact.NullableEmbedding);
        Assert.NotNull(loadedExact.MetadataJson);
        using (var doc = JsonDocument.Parse(loadedExact.MetadataJson))
        {
            Assert.Equal("exact", doc.RootElement.GetProperty("title").GetString());
            Assert.Equal(1, doc.RootElement.GetProperty("rank").GetInt32());
        }
        Assert.Equal(["alpha", "vector"], loadedExact.Tags);
        Assert.Equal([relatedA, relatedB], loadedExact.RelatedIds);
        Assert.Equal([100L, 9_000_000_000L], loadedExact.Scores);
        Assert.Equal([1, 2, 3], loadedExact.Counts);
        Assert.Null(loadedExact.OptionalTags);

        var loadedNear = await gateway.ExecuteAsync(new GetVectorDocByIdCommand { Id = idNear }, TestContext.Current.CancellationToken);
        Assert.NotNull(loadedNear);
        Assert.NotNull(loadedNear.NullableEmbedding);
        Assert.Equal([0.25f, -0.5f, 1.0f], loadedNear.NullableEmbedding);
        Assert.NotNull(loadedNear.OptionalTags);
        Assert.Equal(["opt"], loadedNear.OptionalTags);

        var loadedOrthogonal = await gateway.ExecuteAsync(new GetVectorDocByIdCommand { Id = idOrthogonal }, TestContext.Current.CancellationToken);
        Assert.NotNull(loadedOrthogonal);
        Assert.Null(loadedOrthogonal.MetadataJson);
        Assert.Empty(loadedOrthogonal.RelatedIds);
        Assert.Empty(loadedOrthogonal.Scores);
        Assert.Empty(loadedOrthogonal.Counts);

        var orderedIds = await gateway.QueryAsync(new SearchNearestVectorIdsQuery
        {
            QueryVector = new[] { 1.0f, 0.0f, 0.0f }
        }, TestContext.Current.CancellationToken);
        Assert.Equal([idExact, idNear, idOrthogonal], orderedIds);

        var filteredByArrays = await gateway.QueryAsync(new FilterByScalarArraysQuery
        {
            Ids = [idExact, idNear, idOrthogonal],
            FirstTags = ["alpha", "gamma"],
            FirstScores = [100L],
            Ranks = [1]
        }, TestContext.Current.CancellationToken);
        Assert.Equal([idExact], filteredByArrays);

        var downgrade = await migrations.MigrateAsync("0.0.0", TestContext.Current.CancellationToken);
        Assert.Equal(1, downgrade.FromNumber);
        Assert.Equal(0, downgrade.ToNumber);
        Assert.Equal(1, downgrade.AppliedCount);
    }

    [Fact]
    public async Task PgliteProvider_PostgresUriConnectionString_ExecutesQueriesAndPostgresMigrations()
    {
        using var workspace = new DatabaseWorkspace();
        var postgresUri = ToPostgresUri(workspace.ConnectionString("pglite"));
        var services = new ServiceCollection();
        services.AddNyssaDbGateway(
            new DbGatewayConfiguration
            {
                DatabaseProvider = "pglite",
                ConnectionString = postgresUri
            },
            migrations: VectorCatalog);

        await using var container = services.BuildServiceProvider();
        var provider = container.GetRequiredService<IDbProvider>();
        await ResetVectorSchemaAsync(provider, TestContext.Current.CancellationToken);

        var migrations = container.GetRequiredService<IMigrationRunner>();
        var report = await migrations.MigrateAsync("1.0.0", TestContext.Current.CancellationToken);
        Assert.Equal(1, report.AppliedCount);

        var gateway = container.GetRequiredService<IDbGateway>();
        var id = Guid.NewGuid();
        await gateway.ExecuteAsync(new InsertVectorDocCommand
        {
            Id = id,
            Embedding = new[] { 0.125f, -0.5f, 1.0f },
            NullableEmbedding = null,
            MetadataJson = """{"provider":"pglite"}""",
            Tags = ["uri"],
            RelatedIds = [id],
            Scores = [42L],
            Counts = [7],
            OptionalTags = null
        }, TestContext.Current.CancellationToken);

        var loaded = await gateway.ExecuteAsync(new GetVectorDocByIdCommand { Id = id }, TestContext.Current.CancellationToken);
        Assert.NotNull(loaded);
        Assert.Equal([0.125f, -0.5f, 1.0f], loaded.Embedding);
        Assert.Equal(["uri"], loaded.Tags);
    }

    [Fact]
    public async Task VectorAndJsonRoundTrip_SqliteBackwardCompatibility_PersistsAndReadsBlobsAndJson()
    {
        using var workspace = new DatabaseWorkspace();
        var sqliteCatalog = MigrationCatalog.Create(
            steps:
            [
                MigrationStep.Universal(
                    number: 1,
                    upSql: "CREATE TABLE tutorial_sqlite_vectors (id TEXT PRIMARY KEY, embedding BLOB NOT NULL, nullable_embedding BLOB NULL, metadata TEXT NULL)",
                    downSql: "DROP TABLE tutorial_sqlite_vectors")
            ],
            releases:
            [
                new() { Release = "0.0.0", Number = 0 },
                new() { Release = "1.0.0", Number = 1 }
            ]);

        var services = new ServiceCollection();
        services.AddNyssaDbGateway(
            new DbGatewayConfiguration
            {
                DatabaseProvider = "sqlite",
                ConnectionString = workspace.ConnectionString("sqlite")
            },
            migrations: sqliteCatalog);

        await using var container = services.BuildServiceProvider();
        var migrations = container.GetRequiredService<IMigrationRunner>();
        await migrations.MigrateAsync("1.0.0", TestContext.Current.CancellationToken);

        var gateway = container.GetRequiredService<IDbGateway>();
        Assert.Equal("sqlite", gateway.DatabaseProvider);
#pragma warning disable CS0618
        Assert.Equal(DbDialect.Sqlite, gateway.Dialect);
#pragma warning restore CS0618

        var firstId = Guid.NewGuid();
        var secondId = Guid.NewGuid();

        await gateway.ExecuteAsync(new InsertSqliteVectorRowCommand
        {
            Id = firstId,
            Embedding = new[] { 0.125f, -0.5f, 1.0f },
            NullableEmbedding = null,
            MetadataJson = """{"engine":"sqlite","count":3}"""
        }, TestContext.Current.CancellationToken);

        await gateway.ExecuteAsync(new InsertSqliteVectorRowCommand
        {
            Id = secondId,
            Embedding = new[] { 0.25f, 0.5f, -0.25f },
            NullableEmbedding = new[] { 0.5f, -0.25f, 0.75f },
            MetadataJson = null
        }, TestContext.Current.CancellationToken);

        var first = await gateway.ExecuteAsync(new GetSqliteVectorRowByIdCommand { Id = firstId }, TestContext.Current.CancellationToken);
        Assert.NotNull(first);
        Assert.Equal([0.125f, -0.5f, 1.0f], first.Embedding);
        Assert.Null(first.NullableEmbedding);
        Assert.NotNull(first.MetadataJson);
        using (var doc = JsonDocument.Parse(first.MetadataJson))
        {
            Assert.Equal("sqlite", doc.RootElement.GetProperty("engine").GetString());
            Assert.Equal(3, doc.RootElement.GetProperty("count").GetInt32());
        }

        var second = await gateway.ExecuteAsync(new GetSqliteVectorRowByIdCommand { Id = secondId }, TestContext.Current.CancellationToken);
        Assert.NotNull(second);
        Assert.Equal([0.25f, 0.5f, -0.25f], second.Embedding);
        Assert.NotNull(second.NullableEmbedding);
        Assert.Equal([0.5f, -0.25f, 0.75f], second.NullableEmbedding);
        Assert.Null(second.MetadataJson);
    }

    private static async Task ResetVectorSchemaAsync(IDbProvider provider, CancellationToken cancellationToken)
    {
        await using var connection = await provider.OpenConnectionAsync(cancellationToken);
        await using (var probe = connection.CreateCommand())
        {
            probe.CommandText = "SELECT EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'vector');";
            var available = await probe.ExecuteScalarAsync(cancellationToken);
            if (available is not true)
            {
                Assert.Skip("The pgvector extension is not installed on this PostgreSQL server.");
            }
        }

        await using var command = connection.CreateCommand();
        command.CommandText = "CREATE EXTENSION IF NOT EXISTS vector; DROP TABLE IF EXISTS tutorial_vector_docs; DROP TABLE IF EXISTS nyssa_dbgateway_migrations;";
        await command.ExecuteNonQueryAsync(cancellationToken);

        if (connection is Npgsql.NpgsqlConnection npgsqlConnection)
        {
            await npgsqlConnection.ReloadTypesAsync(cancellationToken);
        }
    }

    private static string ToPostgresUri(string connectionString)
    {
        if (connectionString.StartsWith("postgres://", StringComparison.OrdinalIgnoreCase) ||
            connectionString.StartsWith("postgresql://", StringComparison.OrdinalIgnoreCase))
        {
            return connectionString;
        }

        var values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var segment in connectionString.Split(';', StringSplitOptions.RemoveEmptyEntries))
        {
            var idx = segment.IndexOf('=');
            if (idx > 0)
            {
                values[segment[..idx].Trim()] = segment[(idx + 1)..].Trim();
            }
        }

        var host = values.GetValueOrDefault("Host") ?? "127.0.0.1";
        var port = values.GetValueOrDefault("Port") ?? "5432";
        var database = values.GetValueOrDefault("Database") ?? "postgres";
        var user = values.GetValueOrDefault("Username") ?? values.GetValueOrDefault("User Id") ?? "postgres";
        var password = values.GetValueOrDefault("Password") ?? string.Empty;
        var sslMode = values.GetValueOrDefault("SSL Mode");
        var query = string.Equals(sslMode, "Disable", StringComparison.OrdinalIgnoreCase) ? "?sslmode=disable" : string.Empty;

        return $"postgres://{Uri.EscapeDataString(user)}:{Uri.EscapeDataString(password)}@{host}:{port}/{Uri.EscapeDataString(database)}{query}";
    }
}
