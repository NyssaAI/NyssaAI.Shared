using System.Buffers.Binary;
using System.Data.Common;
using System.Globalization;
using System.Text.Json;

namespace NyssaAI.DbGateway.Commands;

/// <summary>Wraps a <see cref="DbDataReader"/> with dialect-consistent type coercion across SQLite and PostgreSQL.</summary>
internal sealed class DbRecordReader : IDataRecordReader
{
    private readonly DbDataReader _reader;

    internal DbRecordReader(DbDataReader reader)
    {
        ArgumentNullException.ThrowIfNull(reader);
        _reader = reader;
    }

    public int FieldCount => _reader.FieldCount;

    public ValueTask<bool> ReadAsync(CancellationToken cancellationToken = default) =>
        new(_reader.ReadAsync(cancellationToken));

    public bool IsDBNull(int ordinal) => _reader.IsDBNull(ordinal);

    public string GetString(int ordinal) => _reader.GetString(ordinal);

    public string? GetNullableString(int ordinal) => _reader.IsDBNull(ordinal) ? null : _reader.GetString(ordinal);

    public long GetInt64(int ordinal)
    {
        var raw = _reader.GetValue(ordinal);
        return raw switch
        {
            long value => value,
            int value => value,
            short value => value,
            byte value => value,
            sbyte value => value,
            _ => Convert.ToInt64(raw, CultureInfo.InvariantCulture)
        };
    }

    public long? GetNullableInt64(int ordinal) => _reader.IsDBNull(ordinal) ? null : GetInt64(ordinal);

    public int GetInt32(int ordinal)
    {
        var raw = _reader.GetValue(ordinal);
        return raw switch
        {
            int value => value,
            long value => checked((int)value),
            short value => value,
            byte value => value,
            sbyte value => value,
            _ => Convert.ToInt32(raw, CultureInfo.InvariantCulture)
        };
    }

    public int? GetNullableInt32(int ordinal) => _reader.IsDBNull(ordinal) ? null : GetInt32(ordinal);

    public double GetDouble(int ordinal)
    {
        var raw = _reader.GetValue(ordinal);
        return raw switch
        {
            double value => value,
            float value => value,
            decimal value => (double)value,
            long value => value,
            int value => value,
            _ => Convert.ToDouble(raw, CultureInfo.InvariantCulture)
        };
    }

    public double? GetNullableDouble(int ordinal) => _reader.IsDBNull(ordinal) ? null : GetDouble(ordinal);

    public decimal GetDecimal(int ordinal)
    {
        var raw = _reader.GetValue(ordinal);
        return raw switch
        {
            decimal value => value,
            double value => Convert.ToDecimal(value, CultureInfo.InvariantCulture),
            float value => Convert.ToDecimal(value, CultureInfo.InvariantCulture),
            long value => value,
            int value => value,
            string text => decimal.Parse(text, NumberStyles.Number, CultureInfo.InvariantCulture),
            _ => Convert.ToDecimal(raw, CultureInfo.InvariantCulture)
        };
    }

    public decimal? GetNullableDecimal(int ordinal) => _reader.IsDBNull(ordinal) ? null : GetDecimal(ordinal);

    public bool GetBoolean(int ordinal)
    {
        var raw = _reader.GetValue(ordinal);
        return raw switch
        {
            bool value => value,
            long value => value != 0L,
            int value => value != 0,
            short value => value != 0,
            byte value => value != 0,
            string text when bool.TryParse(text, out var parsedBool) => parsedBool,
            string text when long.TryParse(text, NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsedInt) => parsedInt != 0L,
            _ => throw new InvalidCastException($"Column {ordinal} cannot be coerced to Boolean.")
        };
    }

    public bool? GetNullableBoolean(int ordinal) => _reader.IsDBNull(ordinal) ? null : GetBoolean(ordinal);

    public Guid GetGuid(int ordinal)
    {
        var raw = _reader.GetValue(ordinal);
        return raw switch
        {
            Guid value => value,
            string text => Guid.Parse(text, CultureInfo.InvariantCulture),
            byte[] { Length: 16 } bytes => new Guid(bytes),
            _ => throw new InvalidCastException($"Column {ordinal} cannot be coerced to Guid.")
        };
    }

    public Guid? GetNullableGuid(int ordinal) => _reader.IsDBNull(ordinal) ? null : GetGuid(ordinal);

    public DateTimeOffset GetDateTimeOffset(int ordinal)
    {
        var raw = _reader.GetValue(ordinal);
        return raw switch
        {
            DateTimeOffset dto => dto.ToUniversalTime(),
            DateTime dt => new DateTimeOffset(dt.Kind == DateTimeKind.Unspecified ? DateTime.SpecifyKind(dt, DateTimeKind.Utc) : dt.ToUniversalTime()),
            string text => DateTimeOffset.Parse(text, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal),
            long unixSeconds => DateTimeOffset.FromUnixTimeSeconds(unixSeconds),
            _ => throw new InvalidCastException($"Column {ordinal} cannot be coerced to DateTimeOffset.")
        };
    }

    public DateTimeOffset? GetNullableDateTimeOffset(int ordinal) => _reader.IsDBNull(ordinal) ? null : GetDateTimeOffset(ordinal);

    public byte[] GetBytes(int ordinal)
    {
        var raw = _reader.GetValue(ordinal);
        if (raw is byte[] bytes)
            return bytes;
        throw new InvalidCastException($"Column {ordinal} is not a byte array.");
    }

    public byte[]? GetNullableBytes(int ordinal) => _reader.IsDBNull(ordinal) ? null : GetBytes(ordinal);

    public float[] GetVector(int ordinal)
    {
        var raw = _reader.GetValue(ordinal);
        return raw switch
        {
            float[] vector => ValidateVector(vector, ordinal),
            string text => ParsePgVector(text, ordinal),
            byte[] bytes => ParseLittleEndianVector(bytes, ordinal),
            _ => throw new InvalidCastException($"Column {ordinal} cannot be coerced to vector.")
        };
    }

    public float[]? GetNullableVector(int ordinal) => _reader.IsDBNull(ordinal) ? null : GetVector(ordinal);

    public string[] GetStringArray(int ordinal) =>
        ReadScalarArray(
            ordinal,
            static raw => raw switch
            {
                string[] array => array,
                IReadOnlyList<string> list => [.. list],
                _ => null
            },
            static element => element.ValueKind == JsonValueKind.String
                ? element.GetString()!
                : throw new InvalidCastException("JSON array element is not a string."));

    public string[]? GetNullableStringArray(int ordinal) => _reader.IsDBNull(ordinal) ? null : GetStringArray(ordinal);

    public Guid[] GetGuidArray(int ordinal) =>
        ReadScalarArray(
            ordinal,
            static raw => raw switch
            {
                Guid[] array => array,
                IReadOnlyList<Guid> list => [.. list],
                _ => null
            },
            static element => element.ValueKind == JsonValueKind.String && element.TryGetGuid(out var parsed)
                ? parsed
                : throw new InvalidCastException("JSON array element is not a GUID."));

    public Guid[]? GetNullableGuidArray(int ordinal) => _reader.IsDBNull(ordinal) ? null : GetGuidArray(ordinal);

    public long[] GetInt64Array(int ordinal) =>
        ReadScalarArray(
            ordinal,
            static raw => raw switch
            {
                long[] array => array,
                int[] ints => Array.ConvertAll(ints, static value => (long)value),
                IReadOnlyList<long> list => [.. list],
                _ => null
            },
            static element => element.ValueKind == JsonValueKind.Number && element.TryGetInt64(out var parsed)
                ? parsed
                : throw new InvalidCastException("JSON array element is not a 64-bit integer."));

    public long[]? GetNullableInt64Array(int ordinal) => _reader.IsDBNull(ordinal) ? null : GetInt64Array(ordinal);

    public int[] GetInt32Array(int ordinal) =>
        ReadScalarArray(
            ordinal,
            static raw => raw switch
            {
                int[] array => array,
                long[] longs => Array.ConvertAll(longs, static value => checked((int)value)),
                IReadOnlyList<int> list => [.. list],
                _ => null
            },
            static element => element.ValueKind == JsonValueKind.Number && element.TryGetInt32(out var parsed)
                ? parsed
                : throw new InvalidCastException("JSON array element is not a 32-bit integer."));

    public int[]? GetNullableInt32Array(int ordinal) => _reader.IsDBNull(ordinal) ? null : GetInt32Array(ordinal);

    private T[] ReadScalarArray<T>(int ordinal, Func<object, T[]?> tryDirect, Func<JsonElement, T> mapJsonElement)
    {
        var raw = _reader.GetValue(ordinal);
        if (tryDirect(raw) is { } direct)
            return direct;
        if (raw is string json)
            return ParseJsonArray(json, ordinal, mapJsonElement);
        throw new InvalidCastException($"Column {ordinal} cannot be coerced to {typeof(T[]).Name}.");
    }

    private static float[] ValidateVector(float[] vector, int ordinal)
    {
        if (vector.Length == 0)
            throw new InvalidCastException($"Column {ordinal} vector cannot be empty.");
        foreach (var value in vector)
        {
            if (!float.IsFinite(value))
                throw new InvalidCastException($"Column {ordinal} vector contains non-finite values.");
        }
        return vector;
    }

    private static float[] ParsePgVector(string text, int ordinal)
    {
        var trimmed = text.AsSpan().Trim();
        if (trimmed.Length < 3 || trimmed[0] != '[' || trimmed[^1] != ']')
            throw new InvalidCastException($"Column {ordinal} cannot be coerced to vector.");

        var body = trimmed[1..^1].Trim();
        if (body.IsEmpty)
            throw new InvalidCastException($"Column {ordinal} cannot be coerced to vector.");

        var count = 1;
        foreach (var ch in body)
        {
            if (ch == ',')
                count++;
        }

        var result = new float[count];
        var index = 0;
        foreach (var range in body.Split(','))
        {
            var token = body[range].Trim();
            if (!float.TryParse(token, NumberStyles.Float, CultureInfo.InvariantCulture, out var parsed) || !float.IsFinite(parsed))
                throw new InvalidCastException($"Column {ordinal} cannot be coerced to vector.");
            result[index++] = parsed;
        }
        return result;
    }

    private static float[] ParseLittleEndianVector(byte[] bytes, int ordinal)
    {
        if (bytes.Length == 0 || bytes.Length % sizeof(float) != 0)
            throw new InvalidCastException($"Column {ordinal} cannot be coerced to vector.");

        var count = bytes.Length / sizeof(float);
        var result = new float[count];
        for (var i = 0; i < count; i++)
        {
            var value = BinaryPrimitives.ReadSingleLittleEndian(bytes.AsSpan(i * sizeof(float), sizeof(float)));
            if (!float.IsFinite(value))
                throw new InvalidCastException($"Column {ordinal} vector contains non-finite values.");
            result[i] = value;
        }
        return result;
    }

    private static T[] ParseJsonArray<T>(string json, int ordinal, Func<JsonElement, T> mapJsonElement)
    {
        try
        {
            using var document = JsonDocument.Parse(json);
            if (document.RootElement.ValueKind != JsonValueKind.Array)
                throw new InvalidCastException($"Column {ordinal} JSON payload is not an array.");

            var result = new T[document.RootElement.GetArrayLength()];
            var index = 0;
            foreach (var element in document.RootElement.EnumerateArray())
            {
                result[index++] = mapJsonElement(element);
            }
            return result;
        }
        catch (JsonException exception)
        {
            throw new InvalidCastException($"Column {ordinal} contains invalid JSON array data.", exception);
        }
    }
}
