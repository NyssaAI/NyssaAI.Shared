using NyssaAI.DbGateway.Commands;

namespace NyssaAI.DbGateway.UseCaseTests.Domain;

public sealed record VectorDocRow
{
    public required Guid Id { get; init; }
    public required float[] Embedding { get; init; }
    public float[]? NullableEmbedding { get; init; }
    public string? MetadataJson { get; init; }
    public required string[] Tags { get; init; }
    public required Guid[] RelatedIds { get; init; }
    public required long[] Scores { get; init; }
    public required int[] Counts { get; init; }
    public string[]? OptionalTags { get; init; }
}

public sealed record InsertVectorDocCommand : IDbNonQuery
{
    public required Guid Id { get; init; }
    public required ReadOnlyMemory<float> Embedding { get; init; }
    public ReadOnlyMemory<float>? NullableEmbedding { get; init; }
    public string? MetadataJson { get; init; }
    public required IReadOnlyList<string> Tags { get; init; }
    public required IReadOnlyList<Guid> RelatedIds { get; init; }
    public required IReadOnlyList<long> Scores { get; init; }
    public required IReadOnlyList<int> Counts { get; init; }
    public IReadOnlyList<string>? OptionalTags { get; init; }

    public string GetSql(DbDialect dialect) => """
        INSERT INTO tutorial_vector_docs
            (id, embedding, nullable_embedding, metadata, tags, related_ids, scores, counts, optional_tags)
        VALUES
            (@id, @embedding, @nullableEmbedding, @metadata, @tags, @relatedIds, @scores, @counts, @optionalTags)
        """;

    public void BindParameters(IParameterBinder parameters, DbDialect dialect)
    {
        parameters.Add("@id", Id);
        parameters.AddVector("@embedding", Embedding);
        parameters.AddNullableVector("@nullableEmbedding", NullableEmbedding);
        parameters.AddJson("@metadata", MetadataJson);
        parameters.AddStringArray("@tags", Tags);
        parameters.AddGuidArray("@relatedIds", RelatedIds);
        parameters.AddInt64Array("@scores", Scores);
        parameters.AddInt32Array("@counts", Counts);
        parameters.AddStringArray("@optionalTags", OptionalTags);
    }
}

public sealed record GetVectorDocByIdCommand : IDbCommand<VectorDocRow?>
{
    public required Guid Id { get; init; }

    public string GetSql(DbDialect dialect) => """
        SELECT id, embedding, nullable_embedding, metadata, tags, related_ids, scores, counts, optional_tags
        FROM tutorial_vector_docs
        WHERE id = @id
        """;

    public void BindParameters(IParameterBinder parameters, DbDialect dialect) =>
        parameters.Add("@id", Id);

    public async ValueTask<VectorDocRow?> MapResultAsync(IDataRecordReader reader, CancellationToken cancellationToken = default)
    {
        if (!await reader.ReadAsync(cancellationToken))
            return null;

        return new VectorDocRow
        {
            Id = reader.GetGuid(0),
            Embedding = reader.GetVector(1),
            NullableEmbedding = reader.GetNullableVector(2),
            MetadataJson = reader.GetNullableString(3),
            Tags = reader.GetStringArray(4),
            RelatedIds = reader.GetGuidArray(5),
            Scores = reader.GetInt64Array(6),
            Counts = reader.GetInt32Array(7),
            OptionalTags = reader.GetNullableStringArray(8)
        };
    }
}

public sealed record SearchNearestVectorIdsQuery : IDbQuery<Guid>
{
    public required ReadOnlyMemory<float> QueryVector { get; init; }

    public string GetSql(DbDialect dialect) =>
        "SELECT id FROM tutorial_vector_docs ORDER BY embedding <=> @query, id";

    public void BindParameters(IParameterBinder parameters, DbDialect dialect) =>
        parameters.AddVector("@query", QueryVector);

    public Guid MapRow(IDataRecordReader reader) => reader.GetGuid(0);
}

public sealed record FilterByScalarArraysQuery : IDbQuery<Guid>
{
    public required IReadOnlyList<Guid> Ids { get; init; }
    public required IReadOnlyList<string> FirstTags { get; init; }
    public required IReadOnlyList<long> FirstScores { get; init; }
    public required IReadOnlyList<int> Ranks { get; init; }

    public string GetSql(DbDialect dialect) => """
        SELECT id
        FROM tutorial_vector_docs
        WHERE id = ANY(@ids)
          AND tags[1] = ANY(@firstTags)
          AND scores[1] = ANY(@firstScores)
          AND (metadata->>'rank')::int = ANY(@ranks)
        ORDER BY id
        """;

    public void BindParameters(IParameterBinder parameters, DbDialect dialect)
    {
        parameters.AddGuidArray("@ids", Ids);
        parameters.AddStringArray("@firstTags", FirstTags);
        parameters.AddInt64Array("@firstScores", FirstScores);
        parameters.AddInt32Array("@ranks", Ranks);
    }

    public Guid MapRow(IDataRecordReader reader) => reader.GetGuid(0);
}

public sealed record SqliteVectorRow
{
    public required Guid Id { get; init; }
    public required float[] Embedding { get; init; }
    public float[]? NullableEmbedding { get; init; }
    public string? MetadataJson { get; init; }
}

public sealed record InsertSqliteVectorRowCommand : IDbNonQuery
{
    public required Guid Id { get; init; }
    public required ReadOnlyMemory<float> Embedding { get; init; }
    public ReadOnlyMemory<float>? NullableEmbedding { get; init; }
    public string? MetadataJson { get; init; }

    public string GetSql(DbDialect dialect) =>
        "INSERT INTO tutorial_sqlite_vectors (id, embedding, nullable_embedding, metadata) VALUES (@id, @embedding, @nullableEmbedding, @metadata)";

    public void BindParameters(IParameterBinder parameters, DbDialect dialect)
    {
        parameters.Add("@id", Id);
        parameters.AddVector("@embedding", Embedding);
        parameters.AddNullableVector("@nullableEmbedding", NullableEmbedding);
        parameters.AddJson("@metadata", MetadataJson);
    }
}

public sealed record GetSqliteVectorRowByIdCommand : IDbCommand<SqliteVectorRow?>
{
    public required Guid Id { get; init; }

    public string GetSql(DbDialect dialect) =>
        "SELECT id, embedding, nullable_embedding, metadata FROM tutorial_sqlite_vectors WHERE id = @id";

    public void BindParameters(IParameterBinder parameters, DbDialect dialect) =>
        parameters.Add("@id", Id);

    public async ValueTask<SqliteVectorRow?> MapResultAsync(IDataRecordReader reader, CancellationToken cancellationToken = default)
    {
        if (!await reader.ReadAsync(cancellationToken))
            return null;

        return new SqliteVectorRow
        {
            Id = reader.GetGuid(0),
            Embedding = reader.GetVector(1),
            NullableEmbedding = reader.GetNullableVector(2),
            MetadataJson = reader.GetNullableString(3)
        };
    }
}
