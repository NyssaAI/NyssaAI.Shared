#pragma warning disable NPG9001

using System.Data.Common;
using System.Globalization;
using System.Net;
using Npgsql;

namespace NyssaAI.DbGateway.Providers;

/// <summary>Builds Native AOT <see cref="NpgsqlDataSource"/> instances and normalizes PostgreSQL/Pglite connection settings.</summary>
internal static class PostgresDataSourceFactory
{
    internal static NpgsqlDataSource Create(string connectionString)
    {
        var builder = new NpgsqlSlimDataSourceBuilder(connectionString);
        builder.EnableTransportSecurity();
        builder.EnableArrays();
        builder.EnableJsonTypes();
        builder.AddTypeInfoResolverFactory(new PgVectorTypeInfoResolverFactory());
        return builder.Build();
    }

    internal static NpgsqlDataSource AcquireDataSource(
        object owner,
        string connectionString,
        object gate,
        ref NpgsqlDataSource? dataSource,
        ref bool disposed,
        CancellationToken cancellationToken)
    {
        lock (gate)
        {
            ObjectDisposedException.ThrowIf(disposed, owner);
            cancellationToken.ThrowIfCancellationRequested();
            return dataSource ??= Create(connectionString);
        }
    }

    internal static async Task<DbConnection> OpenConnectionAsync(NpgsqlDataSource dataSource, CancellationToken cancellationToken)
    {
        NpgsqlConnection? pending = null;
        try
        {
            cancellationToken.ThrowIfCancellationRequested();
            pending = dataSource.CreateConnection();
            await pending.OpenAsync(cancellationToken).ConfigureAwait(false);
            cancellationToken.ThrowIfCancellationRequested();
            var opened = pending;
            pending = null;
            return opened;
        }
        catch (OperationCanceledException exception) when (cancellationToken.IsCancellationRequested)
        {
            throw new OperationCanceledException("Database connection opening was canceled.", exception, cancellationToken);
        }
        catch (NpgsqlException exception) when (cancellationToken.IsCancellationRequested &&
            exception.InnerException is OperationCanceledException canceled && canceled.CancellationToken == cancellationToken)
        {
            throw new OperationCanceledException("Database connection opening was canceled.", exception, cancellationToken);
        }
        finally
        {
            if (pending is not null)
                await pending.DisposeAsync().ConfigureAwait(false);
        }
    }

    internal static ValueTask DisposeDataSourceAsync(object gate, ref NpgsqlDataSource? dataSource, ref bool disposed)
    {
        NpgsqlDataSource? owned;
        lock (gate)
        {
            if (disposed)
                return ValueTask.CompletedTask;
            disposed = true;
            owned = dataSource;
            dataSource = null;
        }
        return owned?.DisposeAsync() ?? ValueTask.CompletedTask;
    }

    internal static NpgsqlConnectionStringBuilder ParsePgliteConnectionString(string connectionString)
    {
        var trimmed = connectionString.TrimStart();
        if (trimmed.Contains("://", StringComparison.Ordinal))
        {
            if (!trimmed.StartsWith("postgres://", StringComparison.OrdinalIgnoreCase) &&
                !trimmed.StartsWith("postgresql://", StringComparison.OrdinalIgnoreCase))
            {
                throw new ArgumentException("Pglite connection URI must use postgres:// or postgresql://.", nameof(connectionString));
            }
            return ParsePostgresUri(trimmed);
        }

        var builder = new NpgsqlConnectionStringBuilder(connectionString);
        ValidateBuilder(builder);
        return builder;
    }

    internal static void ValidateBuilder(NpgsqlConnectionStringBuilder builder)
    {
        if (string.IsNullOrWhiteSpace(builder.Host) || builder.MinPoolSize > builder.MaxPoolSize || !HasValidEmbeddedPorts(builder.Host))
            throw new ArgumentException("PostgreSQL connection settings are invalid.", nameof(builder));
    }

    internal static bool HasValidEmbeddedPorts(string host)
    {
        if (!host.Contains(','))
            return Path.IsPathRooted(host) || host[0] == '@' || HasValidEmbeddedPort(host.AsSpan());

        foreach (var entry in host.Split(','))
        {
            var trimmed = entry.AsSpan().Trim();
            if (trimmed.IsEmpty)
                return false;
            if (!Path.IsPathRooted(trimmed) && trimmed[0] != '@' && !HasValidEmbeddedPort(trimmed))
                return false;
        }
        return true;
    }

    internal static bool IsLoopbackOrUnixSocketHost(string host)
    {
        if (string.IsNullOrWhiteSpace(host))
            return false;

        foreach (var entry in host.Split(','))
        {
            var trimmed = entry.AsSpan().Trim();
            if (trimmed.IsEmpty)
                return false;
            if (Path.IsPathRooted(trimmed) || trimmed[0] == '@')
                continue;

            var hostOnly = SplitEmbeddedPort(trimmed, out _).Trim(['[', ']']);
            if (hostOnly.Equals("localhost", StringComparison.OrdinalIgnoreCase))
                continue;
            if (IPAddress.TryParse(hostOnly, out var address) && IPAddress.IsLoopback(address))
                continue;
            return false;
        }
        return true;
    }

    private static NpgsqlConnectionStringBuilder ParsePostgresUri(string uriText)
    {
        if (!Uri.TryCreate(uriText, UriKind.Absolute, out var uri) || uri.Port == 0)
            throw new ArgumentException("Pglite connection URI is invalid.", nameof(uriText));

        var builder = new NpgsqlConnectionStringBuilder();
        if (!string.IsNullOrWhiteSpace(uri.DnsSafeHost))
            builder.Host = uri.DnsSafeHost;
        if (uri.Port > 0)
            builder.Port = uri.Port;

        if (!string.IsNullOrEmpty(uri.UserInfo))
        {
            var colonIndex = uri.UserInfo.IndexOf(':');
            if (colonIndex >= 0)
            {
                var user = Uri.UnescapeDataString(uri.UserInfo[..colonIndex]);
                var password = Uri.UnescapeDataString(uri.UserInfo[(colonIndex + 1)..]);
                if (!string.IsNullOrEmpty(user))
                    builder.Username = user;
                builder.Password = password;
            }
            else
            {
                builder.Username = Uri.UnescapeDataString(uri.UserInfo);
            }
        }

        var path = uri.AbsolutePath.TrimStart('/');
        if (!string.IsNullOrEmpty(path))
        {
            if (path.Contains('/'))
                throw new ArgumentException("Pglite connection URI contains an invalid database path.", nameof(uriText));
            builder.Database = Uri.UnescapeDataString(path);
        }

        if (!string.IsNullOrEmpty(uri.Query))
            ApplyUriQueryParameters(builder, uri.Query);

        ValidateBuilder(builder);
        return builder;
    }

    private static void ApplyUriQueryParameters(NpgsqlConnectionStringBuilder builder, string query)
    {
        foreach (var segment in query.TrimStart('?').Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            var eq = segment.IndexOf('=');
            if (eq <= 0)
                throw new ArgumentException("Pglite connection URI contains a malformed query parameter.", nameof(query));

            var key = Uri.UnescapeDataString(segment[..eq].Replace('+', ' '));
            var value = Uri.UnescapeDataString(segment[(eq + 1)..].Replace('+', ' '));
            switch (key.ToLowerInvariant())
            {
                case "host":
                    builder.Host = value;
                    break;
                case "port":
                    if (!int.TryParse(value, NumberStyles.Integer, CultureInfo.InvariantCulture, out var port) || port <= 0)
                        throw new ArgumentException("Pglite connection URI contains an invalid port.", nameof(query));
                    builder.Port = port;
                    break;
                case "dbname":
                case "database":
                    builder.Database = value;
                    break;
                case "user":
                case "username":
                    builder.Username = value;
                    break;
                case "password":
                    builder.Password = value;
                    break;
                case "sslmode":
                    builder["SSL Mode"] = NormalizeSslMode(value);
                    break;
                case "connect_timeout":
                    if (!int.TryParse(value, NumberStyles.Integer, CultureInfo.InvariantCulture, out var timeout) || timeout < 0)
                        throw new ArgumentException("Pglite connection URI contains an invalid timeout.", nameof(query));
                    builder.Timeout = timeout;
                    break;
                case "application_name":
                    builder.ApplicationName = value;
                    break;
                default:
                    builder[key] = value;
                    break;
            }
        }
    }

    private static string NormalizeSslMode(string value) =>
        value.ToLowerInvariant() switch
        {
            "verify-ca" => "VerifyCA",
            "verify-full" => "VerifyFull",
            _ => value
        };

    private static bool HasValidEmbeddedPort(ReadOnlySpan<char> host)
    {
        _ = SplitEmbeddedPort(host, out var portSpan);
        return portSpan.IsEmpty || (int.TryParse(portSpan, NumberStyles.None, CultureInfo.InvariantCulture, out var port) && port > 0);
    }

    private static ReadOnlySpan<char> SplitEmbeddedPort(ReadOnlySpan<char> host, out ReadOnlySpan<char> portPart)
    {
        var separator = host.LastIndexOf(':');
        if (separator < 0)
        {
            portPart = [];
            return host;
        }

        var previousColon = host[..separator].LastIndexOf(':');
        var closingBracket = host.LastIndexOf(']');
        var hasPort = previousColon < 0 || (separator > closingBracket && previousColon < closingBracket);
        if (!hasPort)
        {
            portPart = [];
            return host;
        }

        portPart = host[(separator + 1)..];
        return host[..separator];
    }
}
