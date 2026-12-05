using System.Buffers;
using System.Buffers.Binary;
using System.Data;
using System.Data.Common;
using System.Globalization;
using System.Text;
using System.Text.Json;
using Npgsql;
using NpgsqlTypes;

namespace NyssaAI.DbGateway.Commands;

/// <summary>Implements dialect-aware parameter coercion over an ADO.NET <see cref="DbCommand"/>.</summary>
internal sealed class DbParameterBinder : IParameterBinder
{
    private readonly DbCommand _command;
    private readonly DbDialect _dialect;

    internal DbParameterBinder(DbCommand command, DbDialect dialect)
    {
        ArgumentNullException.ThrowIfNull(command);
        _command = command;
        _dialect = dialect;
    }

#pragma warning disable CS0618
    private bool IsSqlite => _dialect == DbDialect.Sqlite;
#pragma warning restore CS0618

    public void Add(string name, string? value)
    {
        if (value is null)
            AddNull(name, DbType.String);
        else
            AddRaw(name, DbType.String, value);
    }

    public void Add(string name, long value) => AddRaw(name, DbType.Int64, value);

    public void Add(string name, long? value)
    {
        if (value is null) AddNull(name, DbType.Int64);
        else Add(name, value.Value);
    }

    public void Add(string name, int value) => AddRaw(name, DbType.Int32, value);

    public void Add(string name, int? value)
    {
        if (value is null) AddNull(name, DbType.Int32);
        else Add(name, value.Value);
    }

    public void Add(string name, double value) => AddRaw(name, DbType.Double, value);

    public void Add(string name, double? value)
    {
        if (value is null) AddNull(name, DbType.Double);
        else Add(name, value.Value);
    }

    public void Add(string name, decimal value) => AddRaw(name, DbType.Decimal, value);

    public void Add(string name, decimal? value)
    {
        if (value is null) AddNull(name, DbType.Decimal);
        else Add(name, value.Value);
    }

    public void Add(string name, bool value) =>
        AddRaw(name, IsSqlite ? DbType.Int64 : DbType.Boolean, IsSqlite ? (value ? 1L : 0L) : value);

    public void Add(string name, bool? value)
    {
        if (value is null) AddNull(name, IsSqlite ? DbType.Int64 : DbType.Boolean);
        else Add(name, value.Value);
    }

    public void Add(string name, Guid value)
    {
        if (IsSqlite)
            AddRaw(name, DbType.String, value.ToString("D", CultureInfo.InvariantCulture));
        else
            AddRaw(name, DbType.Guid, value);
    }

    public void Add(string name, Guid? value)
    {
        if (value is null) AddNull(name, IsSqlite ? DbType.String : DbType.Guid);
        else Add(name, value.Value);
    }

    public void Add(string name, DateTimeOffset value)
    {
        var utc = value.ToUniversalTime();
        if (IsSqlite)
            AddRaw(name, DbType.String, utc.ToString("O", CultureInfo.InvariantCulture));
        else
            AddRaw(name, DbType.DateTimeOffset, utc);
    }

    public void Add(string name, DateTimeOffset? value)
    {
        if (value is null) AddNull(name, IsSqlite ? DbType.String : DbType.DateTimeOffset);
        else Add(name, value.Value);
    }

    public void Add(string name, byte[]? value)
    {
        if (value is null) AddNull(name, DbType.Binary);
        else AddRaw(name, DbType.Binary, value);
    }

    public void AddNull(string name, DbType dbType)
    {
        var normalized = NormalizeName(name);
        AddNormalizedRaw(normalized, dbType, DBNull.Value);
    }

    public void AddVector(string name, ReadOnlyMemory<float> values)
    {
        var normalized = NormalizeName(name);
        BindValidatedVector(normalized, values.Span);
    }

    public void AddNullableVector(string name, ReadOnlyMemory<float>? values)
    {
        var normalized = NormalizeName(name);
        if (values is null)
        {
            if (IsSqlite)
                AddNormalizedRaw(normalized, DbType.Binary, DBNull.Value);
            else
                AddNpgsql(normalized, NpgsqlDbType.Unknown, DBNull.Value);
            return;
        }
        BindValidatedVector(normalized, values.Value.Span);
    }

    public void AddJson(string name, string? json)
    {
        var normalized = NormalizeName(name);
        if (json is not null)
            ValidateJson(json);

        if (IsSqlite)
            AddNormalizedRaw(normalized, DbType.String, (object?)json ?? DBNull.Value);
        else
            AddNpgsql(normalized, NpgsqlDbType.Jsonb, (object?)json ?? DBNull.Value);
    }

    public void AddStringArray(string name, IReadOnlyList<string>? values) =>
        AddTypedArray(name, values, NpgsqlDbType.Text, static (writer, item) => writer.WriteStringValue(item));

    public void AddGuidArray(string name, IReadOnlyList<Guid>? values) =>
        AddTypedArray(name, values, NpgsqlDbType.Uuid, static (writer, item) => writer.WriteStringValue(item));

    public void AddInt64Array(string name, IReadOnlyList<long>? values) =>
        AddTypedArray(name, values, NpgsqlDbType.Bigint, static (writer, item) => writer.WriteNumberValue(item));

    public void AddInt32Array(string name, IReadOnlyList<int>? values) =>
        AddTypedArray(name, values, NpgsqlDbType.Integer, static (writer, item) => writer.WriteNumberValue(item));

    private void BindValidatedVector(string normalizedName, ReadOnlySpan<float> span)
    {
        if (span.IsEmpty)
            throw new ArgumentException("Vector values cannot be empty.");
        foreach (var value in span)
        {
            if (!float.IsFinite(value))
                throw new ArgumentException("Vector values must be finite floating-point numbers.");
        }

        if (IsSqlite)
            AddNormalizedRaw(normalizedName, DbType.Binary, ToLittleEndianBytes(span));
        else
            AddNpgsql(normalizedName, NpgsqlDbType.Unknown, FormatPgVector(span));
    }

    private void AddTypedArray<T>(
        string name,
        IReadOnlyList<T>? values,
        NpgsqlDbType elementType,
        Action<Utf8JsonWriter, T> writeElement)
    {
        var normalized = NormalizeName(name);
        if (IsSqlite)
        {
            object sqliteValue = values is null ? DBNull.Value : SerializeJsonArray(values, writeElement);
            AddNormalizedRaw(normalized, DbType.String, sqliteValue);
            return;
        }

        object postgresValue = values is null ? DBNull.Value : (values as T[] ?? [.. values]);
        AddNpgsql(normalized, NpgsqlDbType.Array | elementType, postgresValue);
    }

    private void AddRaw(string name, DbType dbType, object value) =>
        AddNormalizedRaw(NormalizeName(name), dbType, value);

    private void AddNormalizedRaw(string normalizedName, DbType dbType, object value)
    {
        var parameter = _command.CreateParameter();
        parameter.ParameterName = normalizedName;
        parameter.DbType = dbType;
        parameter.Value = value;
        _command.Parameters.Add(parameter);
    }

    private void AddNpgsql(string normalizedName, NpgsqlDbType npgsqlDbType, object value)
    {
        var parameter = _command.CreateParameter();
        parameter.ParameterName = normalizedName;
        if (parameter is NpgsqlParameter npgsqlParameter)
            npgsqlParameter.NpgsqlDbType = npgsqlDbType;
        parameter.Value = value;
        _command.Parameters.Add(parameter);
    }

    private static string FormatPgVector(ReadOnlySpan<float> values)
    {
        var builder = new StringBuilder(values.Length * 8 + 2);
        builder.Append('[');
        for (var i = 0; i < values.Length; i++)
        {
            if (i > 0)
                builder.Append(',');
            builder.Append(values[i].ToString("G9", CultureInfo.InvariantCulture));
        }
        builder.Append(']');
        return builder.ToString();
    }

    private static byte[] ToLittleEndianBytes(ReadOnlySpan<float> values)
    {
        var bytes = new byte[checked(values.Length * sizeof(float))];
        for (var i = 0; i < values.Length; i++)
        {
            BinaryPrimitives.WriteSingleLittleEndian(bytes.AsSpan(i * sizeof(float), sizeof(float)), values[i]);
        }
        return bytes;
    }

    private static void ValidateJson(string json)
    {
        if (string.IsNullOrWhiteSpace(json))
            throw new ArgumentException("JSON payload cannot be blank.", nameof(json));

        var utf8 = Encoding.UTF8.GetBytes(json);
        var reader = new Utf8JsonReader(utf8);
        try
        {
            if (!reader.Read())
                throw new ArgumentException("JSON payload is empty.", nameof(json));
            reader.Skip();
            if (reader.Read())
                throw new ArgumentException("JSON payload contains trailing content.", nameof(json));
        }
        catch (JsonException exception)
        {
            throw new ArgumentException("JSON payload is invalid.", nameof(json), exception);
        }
    }

    private static string SerializeJsonArray<T>(IReadOnlyList<T> values, Action<Utf8JsonWriter, T> writeElement)
    {
        var buffer = new ArrayBufferWriter<byte>();
        using (var writer = new Utf8JsonWriter(buffer))
        {
            writer.WriteStartArray();
            for (var i = 0; i < values.Count; i++)
            {
                writeElement(writer, values[i]);
            }
            writer.WriteEndArray();
        }
        return Encoding.UTF8.GetString(buffer.WrittenSpan);
    }

    private static string NormalizeName(string name)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(name);
        var trimmed = name.Trim();
        if (trimmed.StartsWith('@'))
        {
            if (trimmed.Length == 1)
                throw new ArgumentException("Parameter name cannot be only '@'.", nameof(name));
            return trimmed;
        }
        return "@" + trimmed;
    }
}
