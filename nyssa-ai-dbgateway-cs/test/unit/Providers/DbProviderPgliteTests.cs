using Microsoft.Extensions.DependencyInjection;
using NyssaAI.DbGateway.Commands;
using NyssaAI.DbGateway.Configuration;
using NyssaAI.DbGateway.Migrations;
using NyssaAI.DbGateway.Providers;
using Xunit;

namespace NyssaAI.DbGateway.Tests.Providers;

public sealed class DbProviderPgliteTests : IDisposable
{
    private readonly string _directory = Directory.CreateTempSubdirectory("nyssa-dbgateway-pglite-").FullName;

    public void Dispose() => Directory.Delete(_directory, recursive: true);

    [Theory]
    [InlineData("Host=127.0.0.1;Port=55439;Database=nyssa_test;Username=postgres;Password=postgres;SSL Mode=Disable")]
    [InlineData("Host=localhost;Database=nyssa_test")]
    [InlineData("postgres://postgres:postgres@127.0.0.1:55439/nyssa_test")]
    [InlineData("postgres://localhost:5432/nyssa_test?sslmode=disable")]
    public async Task Prepare_HostAndPostgresUriConnectionStrings_SucceedsWithoutIOAndReportsPgliteDialect(string connectionString)
    {
        var factory = DbProviderPglite.Prepare(new DbGatewayConfiguration
        {
            DatabaseProvider = "pglite",
            ConnectionString = connectionString
        });

        Assert.NotNull(factory);
        await using var provider = factory();
        Assert.Equal("pglite", provider.DatabaseProvider);
        Assert.Equal(DbDialect.PostgreSql, provider.Dialect);
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("Database=nyssa_test")]
    [InlineData("Host=localhost:0;Database=nyssa_test")]
    [InlineData("postgres://")]
    [InlineData("http://127.0.0.1:5432/nyssa_test")]
    [InlineData("sqlite://local.db")]
    public void Prepare_BlankOrInvalidConnectionString_ThrowsArgumentException(string invalidConnectionString)
    {
        Assert.Throws<ArgumentException>(() =>
            DbProviderPglite.Prepare(new DbGatewayConfiguration
            {
                DatabaseProvider = "pglite",
                ConnectionString = invalidConnectionString
            }));
    }

    [Fact]
    public void Prepare_NullSettings_ThrowsArgumentNullException() =>
        Assert.Throws<ArgumentNullException>(() => DbProviderPglite.Prepare(null!));

    [Theory]
    [InlineData("  PGLITE  ", "Host=127.0.0.1;Port=55439;Database=nyssa_test;Username=postgres;Password=postgres;SSL Mode=Disable")]
    [InlineData("pglite", "postgres://postgres:postgres@127.0.0.1:55439/nyssa_test")]
    public async Task AddNyssaDbGateway_PgliteProvider_RegistersGatewayProviderAndMigrations(string providerName, string connectionString)
    {
        var services = new ServiceCollection();
        services.AddNyssaDbGateway(new DbGatewayConfiguration
        {
            DatabaseProvider = providerName,
            ConnectionString = connectionString
        });

        await using var container = services.BuildServiceProvider();
        var provider = container.GetRequiredService<IDbProvider>();
        var gateway = container.GetRequiredService<IDbGateway>();
        var migrations = container.GetRequiredService<IMigrationRunner>();

        Assert.Equal("pglite", provider.DatabaseProvider);
        Assert.Equal(DbDialect.PostgreSql, provider.Dialect);
        Assert.Equal("pglite", gateway.DatabaseProvider);
        Assert.Equal(DbDialect.PostgreSql, gateway.Dialect);
        Assert.NotNull(migrations);
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("Database=nyssa_test")]
    [InlineData("postgres://")]
    [InlineData("http://127.0.0.1:5432/nyssa_test")]
    public void AddNyssaDbGateway_PgliteWithInvalidConnectionString_ThrowsArgumentException(string invalidConnectionString)
    {
        var services = new ServiceCollection();
        Assert.Throws<ArgumentException>(() =>
            services.AddNyssaDbGateway(new DbGatewayConfiguration
            {
                DatabaseProvider = "pglite",
                ConnectionString = invalidConnectionString
            }));
    }

    [Fact]
    public async Task DisposeAsync_DisposedPgliteProvider_RejectsSubsequentOpenConnection()
    {
        var factory = DbProviderPglite.Prepare(new DbGatewayConfiguration
        {
            DatabaseProvider = "pglite",
            ConnectionString = "Host=127.0.0.1;Port=55439;Database=nyssa_test;Username=postgres;Password=postgres;SSL Mode=Disable"
        });
        var provider = factory();
        await provider.DisposeAsync();

        await Assert.ThrowsAsync<ObjectDisposedException>(() =>
            provider.OpenConnectionAsync(TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task DbDialect_Sqlite_HasObsoleteMetadataWhileSqliteProviderRemainsFunctional()
    {
        var member = typeof(DbDialect).GetField("Sqlite");
        Assert.NotNull(member);
        var obsolete = member.GetCustomAttributes(typeof(ObsoleteAttribute), inherit: false)
            .OfType<ObsoleteAttribute>()
            .SingleOrDefault();
        Assert.NotNull(obsolete);
        Assert.False(string.IsNullOrWhiteSpace(obsolete.Message));

        var dbPath = Path.Join(_directory, "compat.db");
        var services = new ServiceCollection();
        services.AddNyssaDbGateway(new DbGatewayConfiguration
        {
            DatabaseProvider = "sqlite",
            ConnectionString = $"Data Source={dbPath}"
        });

        await using var container = services.BuildServiceProvider();
        var provider = container.GetRequiredService<IDbProvider>();
        Assert.Equal("sqlite", provider.DatabaseProvider);
#pragma warning disable CS0618
        Assert.Equal(DbDialect.Sqlite, provider.Dialect);
#pragma warning restore CS0618

        await using (var rawConnection = await provider.OpenConnectionAsync(TestContext.Current.CancellationToken))
        {
            Assert.Equal(System.Data.ConnectionState.Open, rawConnection.State);
        }

        var gateway = container.GetRequiredService<IDbGateway>();
        await gateway.ExecuteAsync(new CreateCompatTable(), TestContext.Current.CancellationToken);
        await gateway.ExecuteAsync(new InsertCompatRow { Value = "backward-compatible" }, TestContext.Current.CancellationToken);
        var loaded = await gateway.ExecuteAsync(new ReadCompatRow(), TestContext.Current.CancellationToken);

        Assert.Equal("backward-compatible", loaded);
    }

    private sealed record CreateCompatTable : IDbNonQuery
    {
        public string GetSql(DbDialect dialect) => "CREATE TABLE compat_items (val TEXT NOT NULL)";
        public void BindParameters(IParameterBinder parameters, DbDialect dialect)
        {
        }
    }

    private sealed record InsertCompatRow : IDbNonQuery
    {
        public required string Value { get; init; }
        public string GetSql(DbDialect dialect) => "INSERT INTO compat_items (val) VALUES (@val)";
        public void BindParameters(IParameterBinder parameters, DbDialect dialect) => parameters.Add("@val", Value);
    }

    private sealed record ReadCompatRow : IDbCommand<string?>
    {
        public string GetSql(DbDialect dialect) => "SELECT val FROM compat_items LIMIT 1";
        public void BindParameters(IParameterBinder parameters, DbDialect dialect)
        {
        }

        public async ValueTask<string?> MapResultAsync(IDataRecordReader reader, CancellationToken cancellationToken = default) =>
            await reader.ReadAsync(cancellationToken) ? reader.GetString(0) : null;
    }
}
