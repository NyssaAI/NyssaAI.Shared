using System.Buffers.Binary;
using System.Data;
using System.Data.Common;
using Microsoft.Data.Sqlite;
using Npgsql;
using NpgsqlTypes;
using NyssaAI.DbGateway.Commands;
using Xunit;

namespace NyssaAI.DbGateway.Tests.Commands;

public sealed class VectorJsonArrayBinderAndReaderTests
{
    [Fact]
    public void AddVector_PostgreSqlDialect_BindsUnknownPgvectorTextLiteral()
    {
        using var command = new NpgsqlCommand();
        var binder = new DbParameterBinder(command, DbDialect.PostgreSql);
        var slice = new float[] { 99f, 0.125f, -0.5f, 1.0f, 99f }.AsMemory(1, 3);

        binder.AddVector("embedding", slice);
        binder.AddNullableVector("@secondary", new float[] { 0.5f, -1.25f });

        Assert.Equal(2, command.Parameters.Count);
        var primary = Assert.IsType<NpgsqlParameter>(command.Parameters[0]);
        Assert.Equal("@embedding", primary.ParameterName);
        Assert.Equal(NpgsqlDbType.Unknown, primary.NpgsqlDbType);
        Assert.Equal("[0.125,-0.5,1]", primary.Value);

        var secondary = Assert.IsType<NpgsqlParameter>(command.Parameters[1]);
        Assert.Equal("@secondary", secondary.ParameterName);
        Assert.Equal(NpgsqlDbType.Unknown, secondary.NpgsqlDbType);
        Assert.Equal("[0.5,-1.25]", secondary.Value);
    }

    [Fact]
    public void AddVector_SqliteDialect_BindsLittleEndianFloat32Blob()
    {
        using var command = new SqliteCommand();
#pragma warning disable CS0618
        var binder = new DbParameterBinder(command, DbDialect.Sqlite);
#pragma warning restore CS0618
        var values = new[] { 0.125f, -0.5f, 1.0f };

        binder.AddVector("embedding", values);
        binder.AddNullableVector("@secondary", new[] { 0.25f, -2.0f });

        Assert.Equal(2, command.Parameters.Count);
        Assert.Equal("@embedding", command.Parameters[0].ParameterName);
        Assert.Equal(DbType.Binary, command.Parameters[0].DbType);
        Assert.Equal(ToLittleEndianBytes(values), Assert.IsType<byte[]>(command.Parameters[0].Value));

        Assert.Equal("@secondary", command.Parameters[1].ParameterName);
        Assert.Equal(DbType.Binary, command.Parameters[1].DbType);
        Assert.Equal(ToLittleEndianBytes([0.25f, -2.0f]), Assert.IsType<byte[]>(command.Parameters[1].Value));
    }

    [Fact]
    public void AddNullableVector_NullValue_BindsDBNullOnBothDialects()
    {
        using var pgCommand = new NpgsqlCommand();
        var pgBinder = new DbParameterBinder(pgCommand, DbDialect.PostgreSql);
        pgBinder.AddNullableVector("embedding", null);

        Assert.Single(pgCommand.Parameters);
        Assert.Equal("@embedding", pgCommand.Parameters[0].ParameterName);
        Assert.Equal(DBNull.Value, pgCommand.Parameters[0].Value);

        using var sqliteCommand = new SqliteCommand();
#pragma warning disable CS0618
        var sqliteBinder = new DbParameterBinder(sqliteCommand, DbDialect.Sqlite);
#pragma warning restore CS0618
        sqliteBinder.AddNullableVector("embedding", null);

        Assert.Single(sqliteCommand.Parameters);
        Assert.Equal("@embedding", sqliteCommand.Parameters[0].ParameterName);
        Assert.Equal(DBNull.Value, sqliteCommand.Parameters[0].Value);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void AddVectorAndNullableVector_EmptyOrNonFiniteValues_ThrowsArgumentException(bool useSqlite)
    {
        using DbCommand command = useSqlite ? new SqliteCommand() : new NpgsqlCommand();
#pragma warning disable CS0618
        var dialect = useSqlite ? DbDialect.Sqlite : DbDialect.PostgreSql;
#pragma warning restore CS0618
        var binder = new DbParameterBinder(command, dialect);

        float[][] invalidVectors =
        [
            [],
            [0.1f, float.NaN, 0.3f],
            [float.PositiveInfinity, 1.0f],
            [1.0f, float.NegativeInfinity]
        ];

        foreach (var invalid in invalidVectors)
        {
            Assert.Throws<ArgumentException>(() => binder.AddVector("vec", invalid));
            Assert.Throws<ArgumentException>(() => binder.AddNullableVector("vec", new ReadOnlyMemory<float>(invalid)));
        }

        Assert.Throws<ArgumentException>(() => binder.AddVector(" ", new[] { 1.0f }));
        Assert.Throws<ArgumentException>(() => binder.AddNullableVector("@", new[] { 1.0f }));
        Assert.Empty(command.Parameters);
    }

    [Fact]
    public void AddJson_ValidJsonAndNull_BindsJsonbOnPostgresAndStringOnSqlite()
    {
        const string jsonObject = """{"role":"assistant","score":1}""";
        const string jsonArray = """[1,"two",true]""";

        using var pgCommand = new NpgsqlCommand();
        var pgBinder = new DbParameterBinder(pgCommand, DbDialect.PostgreSql);
        pgBinder.AddJson("obj", jsonObject);
        pgBinder.AddJson("@arr", jsonArray);
        pgBinder.AddJson("empty", null);

        Assert.Equal(3, pgCommand.Parameters.Count);
        var pgObj = Assert.IsType<NpgsqlParameter>(pgCommand.Parameters[0]);
        Assert.Equal("@obj", pgObj.ParameterName);
        Assert.Equal(NpgsqlDbType.Jsonb, pgObj.NpgsqlDbType);
        Assert.Equal(jsonObject, pgObj.Value);

        var pgArr = Assert.IsType<NpgsqlParameter>(pgCommand.Parameters[1]);
        Assert.Equal("@arr", pgArr.ParameterName);
        Assert.Equal(NpgsqlDbType.Jsonb, pgArr.NpgsqlDbType);
        Assert.Equal(jsonArray, pgArr.Value);

        var pgNull = Assert.IsType<NpgsqlParameter>(pgCommand.Parameters[2]);
        Assert.Equal("@empty", pgNull.ParameterName);
        Assert.Equal(NpgsqlDbType.Jsonb, pgNull.NpgsqlDbType);
        Assert.Equal(DBNull.Value, pgNull.Value);

        using var sqliteCommand = new SqliteCommand();
#pragma warning disable CS0618
        var sqliteBinder = new DbParameterBinder(sqliteCommand, DbDialect.Sqlite);
#pragma warning restore CS0618
        sqliteBinder.AddJson("obj", jsonObject);
        sqliteBinder.AddJson("@arr", jsonArray);
        sqliteBinder.AddJson("empty", null);

        Assert.Equal(3, sqliteCommand.Parameters.Count);
        Assert.Equal(DbType.String, sqliteCommand.Parameters[0].DbType);
        Assert.Equal(jsonObject, sqliteCommand.Parameters[0].Value);
        Assert.Equal(DbType.String, sqliteCommand.Parameters[1].DbType);
        Assert.Equal(jsonArray, sqliteCommand.Parameters[1].Value);
        Assert.Equal(DbType.String, sqliteCommand.Parameters[2].DbType);
        Assert.Equal(DBNull.Value, sqliteCommand.Parameters[2].Value);
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("{invalid")]
    [InlineData("[1, 2")]
    [InlineData("undefined")]
    [InlineData("{'single':'quote'}")]
    [InlineData("""{"a":1,}""")]
    [InlineData("123abc")]
    public void AddJson_BlankOrInvalidJson_ThrowsArgumentException(string invalidJson)
    {
        using var pgCommand = new NpgsqlCommand();
        var pgBinder = new DbParameterBinder(pgCommand, DbDialect.PostgreSql);
        Assert.Throws<ArgumentException>(() => pgBinder.AddJson("payload", invalidJson));
        Assert.Empty(pgCommand.Parameters);

        using var sqliteCommand = new SqliteCommand();
#pragma warning disable CS0618
        var sqliteBinder = new DbParameterBinder(sqliteCommand, DbDialect.Sqlite);
#pragma warning restore CS0618
        Assert.Throws<ArgumentException>(() => sqliteBinder.AddJson("payload", invalidJson));
        Assert.Empty(sqliteCommand.Parameters);
    }

    [Fact]
    public void AddScalarArrays_PostgreSqlDialect_BindsTypedArraysEmptyArraysAndDBNull()
    {
        using var command = new NpgsqlCommand();
        var binder = new DbParameterBinder(command, DbDialect.PostgreSql);
        var guid1 = Guid.Parse("11111111-1111-1111-1111-111111111111");
        var guid2 = Guid.Parse("22222222-2222-2222-2222-222222222222");

        binder.AddStringArray("tags", ["alpha", "beta"]);
        binder.AddGuidArray("ids", [guid1, guid2]);
        binder.AddInt64Array("bigs", [10L, 9_000_000_000L]);
        binder.AddInt32Array("ints", [1, -2, 3]);
        binder.AddStringArray("emptyTags", []);
        binder.AddGuidArray("emptyIds", []);
        binder.AddInt64Array("emptyBigs", []);
        binder.AddInt32Array("emptyInts", []);
        binder.AddStringArray("nullTags", null);
        binder.AddGuidArray("nullIds", null);
        binder.AddInt64Array("nullBigs", null);
        binder.AddInt32Array("nullInts", null);

        Assert.Equal(12, command.Parameters.Count);

        var tags = Assert.IsType<NpgsqlParameter>(command.Parameters[0]);
        Assert.Equal("@tags", tags.ParameterName);
        Assert.Equal(NpgsqlDbType.Array | NpgsqlDbType.Text, tags.NpgsqlDbType);
        Assert.Equal(["alpha", "beta"], Assert.IsAssignableFrom<IReadOnlyList<string>>(tags.Value));
        var ids = Assert.IsType<NpgsqlParameter>(command.Parameters[1]);
        Assert.Equal("@ids", ids.ParameterName);
        Assert.Equal(NpgsqlDbType.Array | NpgsqlDbType.Uuid, ids.NpgsqlDbType);
        Assert.Equal([guid1, guid2], Assert.IsAssignableFrom<IReadOnlyList<Guid>>(ids.Value));
        var bigs = Assert.IsType<NpgsqlParameter>(command.Parameters[2]);
        Assert.Equal("@bigs", bigs.ParameterName);
        Assert.Equal(NpgsqlDbType.Array | NpgsqlDbType.Bigint, bigs.NpgsqlDbType);
        Assert.Equal([10L, 9_000_000_000L], Assert.IsAssignableFrom<IReadOnlyList<long>>(bigs.Value));
        var ints = Assert.IsType<NpgsqlParameter>(command.Parameters[3]);
        Assert.Equal("@ints", ints.ParameterName);
        Assert.Equal(NpgsqlDbType.Array | NpgsqlDbType.Integer, ints.NpgsqlDbType);
        Assert.Equal([1, -2, 3], Assert.IsAssignableFrom<IReadOnlyList<int>>(ints.Value));

        Assert.Empty(Assert.IsAssignableFrom<IReadOnlyList<string>>(command.Parameters[4].Value));
        Assert.Empty(Assert.IsAssignableFrom<IReadOnlyList<Guid>>(command.Parameters[5].Value));
        Assert.Empty(Assert.IsAssignableFrom<IReadOnlyList<long>>(command.Parameters[6].Value));
        Assert.Empty(Assert.IsAssignableFrom<IReadOnlyList<int>>(command.Parameters[7].Value));
        Assert.Equal(DBNull.Value, command.Parameters[8].Value);
        Assert.Equal(DBNull.Value, command.Parameters[9].Value);
        Assert.Equal(DBNull.Value, command.Parameters[10].Value);
        Assert.Equal(DBNull.Value, command.Parameters[11].Value);
        Assert.Equal(NpgsqlDbType.Array | NpgsqlDbType.Text, Assert.IsType<NpgsqlParameter>(command.Parameters[8]).NpgsqlDbType);
        Assert.Equal(NpgsqlDbType.Array | NpgsqlDbType.Uuid, Assert.IsType<NpgsqlParameter>(command.Parameters[9]).NpgsqlDbType);
        Assert.Equal(NpgsqlDbType.Array | NpgsqlDbType.Bigint, Assert.IsType<NpgsqlParameter>(command.Parameters[10]).NpgsqlDbType);
        Assert.Equal(NpgsqlDbType.Array | NpgsqlDbType.Integer, Assert.IsType<NpgsqlParameter>(command.Parameters[11]).NpgsqlDbType);

        Assert.Throws<ArgumentException>(() => binder.AddStringArray("", ["a"]));
        Assert.Throws<ArgumentException>(() => binder.AddGuidArray("@", [guid1]));
        Assert.Throws<ArgumentException>(() => binder.AddInt64Array(" ", [1L]));
        Assert.Throws<ArgumentException>(() => binder.AddInt32Array("", [1]));
    }

    [Fact]
    public async Task GetVectorAndGetNullableVector_ReadsFloatArrayPgvectorStringSqliteBlobAndNull()
    {
        float[] expected = [0.125f, -0.5f, 1.0f];
        var blob = ToLittleEndianBytes(expected);

        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync(TestContext.Current.CancellationToken);
        await using var command = connection.CreateCommand();
        command.CommandText = "SELECT '[0.125,-0.5,1]', @vecBlob, NULL";
        var blobParam = command.CreateParameter();
        blobParam.ParameterName = "@vecBlob";
        blobParam.Value = blob;
        command.Parameters.Add(blobParam);

        await using var sqliteReader = await command.ExecuteReaderAsync(TestContext.Current.CancellationToken);
        var recordReader = new DbRecordReader(sqliteReader);
        Assert.True(await recordReader.ReadAsync(TestContext.Current.CancellationToken));
        Assert.Equal(expected, recordReader.GetVector(0));
        Assert.Equal(expected, recordReader.GetVector(1));
        Assert.Equal(expected, recordReader.GetNullableVector(0));
        Assert.Equal(expected, recordReader.GetNullableVector(1));
        Assert.Null(recordReader.GetNullableVector(2));
        Assert.ThrowsAny<Exception>(() => recordReader.GetVector(2));

        using var stubReader = new StubDbDataReader(expected, "[0.125,-0.5,1]", blob, DBNull.Value, new byte[] { 1, 2, 3 }, "invalid");
        var stubRecordReader = new DbRecordReader(stubReader);
        Assert.True(await stubRecordReader.ReadAsync(TestContext.Current.CancellationToken));
        Assert.Equal(expected, stubRecordReader.GetVector(0));
        Assert.Equal(expected, stubRecordReader.GetVector(1));
        Assert.Equal(expected, stubRecordReader.GetVector(2));
        Assert.Null(stubRecordReader.GetNullableVector(3));
        Assert.ThrowsAny<Exception>(() => stubRecordReader.GetVector(3));
        Assert.ThrowsAny<Exception>(() => stubRecordReader.GetVector(4));
        Assert.ThrowsAny<Exception>(() => stubRecordReader.GetVector(5));
    }

    [Fact]
    public async Task GetScalarArrays_ReadsTypedArraysEmptyArraysAndDBNull()
    {
        var guid1 = Guid.Parse("11111111-1111-1111-1111-111111111111");
        var guid2 = Guid.Parse("22222222-2222-2222-2222-222222222222");

        using var stubReader = new StubDbDataReader(
            new[] { "alpha", "beta" },
            Array.Empty<string>(),
            new[] { guid1, guid2 },
            Array.Empty<Guid>(),
            new[] { 10L, 9_000_000_000L },
            Array.Empty<long>(),
            new[] { 1, -2, 3 },
            Array.Empty<int>(),
            DBNull.Value);

        var reader = new DbRecordReader(stubReader);
        Assert.True(await reader.ReadAsync(TestContext.Current.CancellationToken));

        Assert.Equal(["alpha", "beta"], reader.GetStringArray(0));
        var nullableTags = reader.GetNullableStringArray(0);
        Assert.NotNull(nullableTags);
        Assert.Equal(["alpha", "beta"], nullableTags);
        Assert.Empty(reader.GetStringArray(1));
        Assert.Equal([guid1, guid2], reader.GetGuidArray(2));
        var nullableGuids = reader.GetNullableGuidArray(2);
        Assert.NotNull(nullableGuids);
        Assert.Equal([guid1, guid2], nullableGuids);
        Assert.Empty(reader.GetGuidArray(3));
        Assert.Equal([10L, 9_000_000_000L], reader.GetInt64Array(4));
        var nullableLongs = reader.GetNullableInt64Array(4);
        Assert.NotNull(nullableLongs);
        Assert.Equal([10L, 9_000_000_000L], nullableLongs);
        Assert.Empty(reader.GetInt64Array(5));
        Assert.Equal([1, -2, 3], reader.GetInt32Array(6));
        var nullableInts = reader.GetNullableInt32Array(6);
        Assert.NotNull(nullableInts);
        Assert.Equal([1, -2, 3], nullableInts);
        Assert.Empty(reader.GetInt32Array(7));
        Assert.Null(reader.GetNullableStringArray(8));
        Assert.Null(reader.GetNullableGuidArray(8));
        Assert.Null(reader.GetNullableInt64Array(8));
        Assert.Null(reader.GetNullableInt32Array(8));
        Assert.ThrowsAny<Exception>(() => reader.GetStringArray(8));
        Assert.ThrowsAny<Exception>(() => reader.GetGuidArray(8));
        Assert.ThrowsAny<Exception>(() => reader.GetInt64Array(8));
        Assert.ThrowsAny<Exception>(() => reader.GetInt32Array(8));
    }

    private static byte[] ToLittleEndianBytes(ReadOnlySpan<float> values)
    {
        var bytes = new byte[values.Length * sizeof(float)];
        for (var i = 0; i < values.Length; i++)
        {
            BinaryPrimitives.WriteSingleLittleEndian(bytes.AsSpan(i * sizeof(float), sizeof(float)), values[i]);
        }
        return bytes;
    }
}
