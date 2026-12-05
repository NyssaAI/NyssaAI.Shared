using System.Data.Common;
using Npgsql;
using NyssaAI.DbGateway.Configuration;

namespace NyssaAI.DbGateway.Providers;

/// <summary>Owns one lazily initialized Npgsql data source and opens independent pooled connections.</summary>
internal sealed class DbProviderPostgres : IDbProvider
{
    private readonly string _connectionString;
    private readonly object _gate = new();
    private NpgsqlDataSource? _dataSource;
    private bool _disposed;

    private DbProviderPostgres(string connectionString) => _connectionString = connectionString;

    public string DatabaseProvider => "postgresql";

    public DbDialect Dialect => DbDialect.PostgreSql;

    public static Func<IDbProvider> Prepare(DbGatewayConfiguration settings)
    {
        ArgumentNullException.ThrowIfNull(settings);
        settings.Validate();
        try
        {
            var parsed = new NpgsqlConnectionStringBuilder(settings.ConnectionString);
            PostgresDataSourceFactory.ValidateBuilder(parsed);
            var connectionString = settings.ConnectionString;
            return () => new DbProviderPostgres(connectionString);
        }
        catch (ArgumentException)
        {
            throw new ArgumentException("PostgreSQL connection settings are invalid.", nameof(settings));
        }
    }

    public async Task<DbConnection> OpenConnectionAsync(CancellationToken cancellationToken = default)
    {
        var dataSource = PostgresDataSourceFactory.AcquireDataSource(
            this,
            _connectionString,
            _gate,
            ref _dataSource,
            ref _disposed,
            cancellationToken);
        return await PostgresDataSourceFactory.OpenConnectionAsync(dataSource, cancellationToken).ConfigureAwait(false);
    }

    public ValueTask DisposeAsync() =>
        PostgresDataSourceFactory.DisposeDataSourceAsync(_gate, ref _dataSource, ref _disposed);
}
