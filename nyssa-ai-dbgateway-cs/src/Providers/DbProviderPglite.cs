using System.Data.Common;
using Npgsql;
using NyssaAI.DbGateway.Configuration;

namespace NyssaAI.DbGateway.Providers;

/// <summary>Opens independently owned Pglite database connections backed by the PostgreSQL wire protocol.</summary>
internal sealed class DbProviderPglite : IDbProvider
{
    private readonly string _connectionString;
    private readonly object _gate = new();
    private NpgsqlDataSource? _dataSource;
    private bool _disposed;

    private DbProviderPglite(string connectionString) => _connectionString = connectionString;

    /// <inheritdoc />
    public string DatabaseProvider => "pglite";

    /// <inheritdoc />
    public DbDialect Dialect => DbDialect.PostgreSql;

    /// <summary>Prepares a Pglite connection factory from gateway settings.</summary>
    public static Func<IDbProvider> Prepare(DbGatewayConfiguration settings)
    {
        ArgumentNullException.ThrowIfNull(settings);
        settings.Validate();
        try
        {
            var parsed = PostgresDataSourceFactory.ParsePgliteConnectionString(settings.ConnectionString);
            if (!parsed.ShouldSerialize("Maximum Pool Size"))
                parsed.MaxPoolSize = 1;
            if (!parsed.ShouldSerialize("SSL Mode") && PostgresDataSourceFactory.IsLoopbackOrUnixSocketHost(parsed.Host!))
                parsed.SslMode = SslMode.Disable;

            var normalized = parsed.ConnectionString;
            return () => new DbProviderPglite(normalized);
        }
        catch (ArgumentException)
        {
            throw new ArgumentException("Pglite connection settings are invalid.", nameof(settings));
        }
    }

    /// <inheritdoc />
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

    /// <inheritdoc />
    public ValueTask DisposeAsync() =>
        PostgresDataSourceFactory.DisposeDataSourceAsync(_gate, ref _dataSource, ref _disposed);
}
