using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.DependencyInjection;
using NyssaAI.DbGateway.Configuration;
using NyssaAI.DbGateway.Migrations;
using Xunit;

namespace NyssaAI.DbGateway.Tests.Migrations;

public sealed class PostgresMigrationStepTests : IDisposable
{
    private readonly string _directory = Directory.CreateTempSubdirectory("nyssa-dbgateway-pg-migrations-").FullName;

    public void Dispose() => Directory.Delete(_directory, recursive: true);

    [Fact]
    public void Postgres_ValidStepAndFingerprint_ComputesExactCrossLanguageSha256()
    {
        const string up1 = "CREATE TABLE embeddings (id UUID PRIMARY KEY, vec vector(3) NOT NULL)";
        const string down1 = "DROP TABLE embeddings";
        const string up2 = "CREATE INDEX embeddings_idx ON embeddings (id)";

        var step1 = MigrationStep.Postgres(number: 1, upSql: up1, downSql: down1, commandTimeoutSeconds: 45);
        var step2 = MigrationStep.Postgres(number: 2, upSql: up2);

        var catalog = MigrationCatalog.Create(
            steps: [step1, step2],
            releases:
            [
                new() { Release = "1.0.0", Number = 1 },
                new() { Release = "2.0.0", Number = 2 }
            ]);

        Assert.Equal(2, catalog.Steps.Count);
        Assert.True(step1.IsPostgresOnly);
        Assert.Equal(1, step1.Number);
        Assert.Equal(up1, step1.PostgresUpSql);
        Assert.Equal(down1, step1.PostgresDownSql);
        Assert.Equal(45, step1.CommandTimeoutSeconds);

        Assert.True(step2.IsPostgresOnly);
        Assert.Equal(2, step2.Number);
        Assert.Equal(up2, step2.PostgresUpSql);
        Assert.Null(step2.PostgresDownSql);
        Assert.Null(step2.CommandTimeoutSeconds);

        Assert.Equal(ComputeExpectedFingerprint(1, up1, down1), MigrationCatalog.Fingerprint(step1, DbDialect.PostgreSql));
        Assert.Equal(ComputeExpectedFingerprint(2, up2, null), MigrationCatalog.Fingerprint(step2, DbDialect.PostgreSql));
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("BEGIN; CREATE TABLE items (id INT); COMMIT;")]
    [InlineData("SET search_path TO public;")]
    [InlineData("-- comment only")]
    public void Postgres_BlankOrNonTransactionalUpSql_ThrowsArgumentException(string invalidUpSql)
    {
        Assert.Throws<ArgumentException>(() =>
        {
            var step = MigrationStep.Postgres(number: 1, upSql: invalidUpSql);
            MigrationCatalog.Create(
                steps: [step],
                releases: [new() { Release = "1.0.0", Number = 1 }]);
        });
    }

    [Fact]
    public void Postgres_NonTransactionalDownSqlOrNegativeTimeout_ThrowsArgumentException()
    {
        Assert.Throws<ArgumentException>(() =>
        {
            var step = MigrationStep.Postgres(
                number: 1,
                upSql: "CREATE TABLE items (id UUID PRIMARY KEY)",
                downSql: "ROLLBACK;");
            MigrationCatalog.Create(
                steps: [step],
                releases: [new() { Release = "1.0.0", Number = 1 }]);
        });

        Assert.Throws<ArgumentException>(() =>
        {
            var step = MigrationStep.Postgres(
                number: 1,
                upSql: "CREATE TABLE items (id UUID PRIMARY KEY)",
                commandTimeoutSeconds: -1);
            MigrationCatalog.Create(
                steps: [step],
                releases: [new() { Release = "1.0.0", Number = 1 }]);
        });
    }

    [Theory]
    [InlineData("2.0.0")]
    [InlineData("1.0.0")]
    public async Task MigrateAsync_CatalogWithPostgresStepRunAgainstSqlite_FailsFastBeforeAnyDdl(string targetRelease)
    {
        var dbPath = Path.Join(_directory, $"guard-{targetRelease}.db");
        var catalog = MigrationCatalog.Create(
            steps:
            [
                MigrationStep.Universal(
                    number: 1,
                    upSql: "CREATE TABLE guard_check (id INTEGER PRIMARY KEY)",
                    downSql: "DROP TABLE guard_check"),
                MigrationStep.Postgres(
                    number: 2,
                    upSql: "CREATE TABLE pg_vectors (id UUID PRIMARY KEY, vec vector(3))",
                    downSql: "DROP TABLE pg_vectors")
            ],
            releases:
            [
                new() { Release = "1.0.0", Number = 1 },
                new() { Release = "2.0.0", Number = 2 }
            ]);

        var services = new ServiceCollection();
        services.AddNyssaDbGateway(
            new DbGatewayConfiguration
            {
                DatabaseProvider = "sqlite",
                ConnectionString = $"Data Source={dbPath}"
            },
            migrations: catalog);

        await using var container = services.BuildServiceProvider();
        var runner = container.GetRequiredService<IMigrationRunner>();

        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            runner.MigrateAsync(targetRelease, TestContext.Current.CancellationToken));

        var tables = await ReadSqliteTableNamesAsync(dbPath, TestContext.Current.CancellationToken);
        Assert.Empty(tables);
    }

    [Fact]
    public async Task MigrateAsync_SinglePostgresStepRunAgainstSqlite_FailsFastBeforeCreatingHistoryTable()
    {
        var dbPath = Path.Join(_directory, "single-pg-guard.db");
        var catalog = MigrationCatalog.Create(
            steps:
            [
                MigrationStep.Postgres(
                    number: 1,
                    upSql: "CREATE TABLE pg_only (id UUID PRIMARY KEY)")
            ],
            releases:
            [
                new() { Release = "1.0.0", Number = 1 }
            ]);

        var services = new ServiceCollection();
        services.AddNyssaDbGateway(
            new DbGatewayConfiguration
            {
                DatabaseProvider = "sqlite",
                ConnectionString = $"Data Source={dbPath}"
            },
            migrations: catalog);

        await using var container = services.BuildServiceProvider();
        var runner = container.GetRequiredService<IMigrationRunner>();

        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            runner.MigrateAsync("1.0.0", TestContext.Current.CancellationToken));

        var tables = await ReadSqliteTableNamesAsync(dbPath, TestContext.Current.CancellationToken);
        Assert.Empty(tables);
    }

    private static string ComputeExpectedFingerprint(long number, string upSql, string? downSql)
    {
        var payload = string.Create(
            CultureInfo.InvariantCulture,
            $"{number}:{upSql.Length}:{upSql}:{downSql?.Length ?? -1}:{downSql}");
        return Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(payload)));
    }

    private static async Task<List<string>> ReadSqliteTableNamesAsync(string dbPath, CancellationToken cancellationToken)
    {
        await using var connection = new SqliteConnection($"Data Source={dbPath};Pooling=False");
        await connection.OpenAsync(cancellationToken);
        await using var command = connection.CreateCommand();
        command.CommandText = "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name";
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        var tables = new List<string>();
        while (await reader.ReadAsync(cancellationToken))
        {
            tables.Add(reader.GetString(0));
        }
        return tables;
    }
}
