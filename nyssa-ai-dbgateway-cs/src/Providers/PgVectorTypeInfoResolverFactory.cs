#pragma warning disable NPG9001

using System.Buffers;
using System.Buffers.Binary;
using Npgsql.Internal;
using Npgsql.Internal.Postgres;

namespace NyssaAI.DbGateway.Providers;

/// <summary>Resolves PostgreSQL <c>vector</c> and <c>vector[]</c> binary wire mappings for <see cref="T:float[]"/> without reflection.</summary>
internal sealed class PgVectorTypeInfoResolverFactory : PgTypeInfoResolverFactory
{
    public override IPgTypeInfoResolver CreateResolver() => new Resolver();

    public override IPgTypeInfoResolver CreateArrayResolver() => new ArrayResolver();

    private static TypeInfoMappingCollection CreateBaseMappings()
    {
        var mappings = new TypeInfoMappingCollection();
        mappings.AddType<float[]>(
            "vector",
            static (options, mapping, _) => mapping.CreateInfo(options, new PgVectorConverter()),
            MatchRequirement.DataTypeName);
        return mappings;
    }

    private sealed class Resolver : IPgTypeInfoResolver
    {
        private readonly TypeInfoMappingCollection _mappings = CreateBaseMappings();

        public PgTypeInfo? GetTypeInfo(Type? type, DataTypeName? dataTypeName, PgSerializerOptions options) =>
            _mappings.Find(type, dataTypeName, options);
    }

    private sealed class ArrayResolver : IPgTypeInfoResolver
    {
        private readonly TypeInfoMappingCollection _mappings;

        internal ArrayResolver()
        {
            _mappings = new TypeInfoMappingCollection(CreateBaseMappings());
            _mappings.AddArrayType<float[]>("vector");
        }

        public PgTypeInfo? GetTypeInfo(Type? type, DataTypeName? dataTypeName, PgSerializerOptions options) =>
            _mappings.Find(type, dataTypeName, options);
    }

    private sealed class PgVectorConverter : PgBufferedConverter<float[]>
    {
        private const int HeaderByteCount = 4;
        private const int StackallocByteLimit = 1024;

        public override bool CanConvert(DataFormat format, out BufferRequirements bufferRequirements)
        {
            bufferRequirements = BufferRequirements.None;
            return format == DataFormat.Binary;
        }

        public override Size GetSize(SizeContext context, float[] value, ref object? writeState)
        {
            ArgumentNullException.ThrowIfNull(value);
            if (value.Length > short.MaxValue)
                throw new ArgumentOutOfRangeException(nameof(value), "Vector dimension exceeds the pgvector 16-bit limit.");
            return checked(HeaderByteCount + value.Length * sizeof(float));
        }

        protected override float[] ReadCore(PgReader reader)
        {
            Span<byte> header = stackalloc byte[HeaderByteCount];
            reader.ReadBytes(header);
            var dimensions = BinaryPrimitives.ReadInt16BigEndian(header);
            var unused = BinaryPrimitives.ReadInt16BigEndian(header[2..]);
            if (dimensions < 0 || unused != 0)
                throw new InvalidOperationException("Invalid pgvector binary wire frame header.");

            var payloadByteCount = checked(dimensions * sizeof(float));
            if (reader.CurrentRemaining != payloadByteCount)
                throw new InvalidOperationException("pgvector binary wire frame length does not match its dimension header.");

            if (dimensions == 0)
                return [];

            byte[]? rented = null;
            Span<byte> payload = payloadByteCount <= StackallocByteLimit
                ? stackalloc byte[payloadByteCount]
                : (rented = ArrayPool<byte>.Shared.Rent(payloadByteCount)).AsSpan(0, payloadByteCount);
            try
            {
                reader.ReadBytes(payload);
                var result = new float[dimensions];
                for (var i = 0; i < dimensions; i++)
                {
                    result[i] = BinaryPrimitives.ReadSingleBigEndian(payload.Slice(i * sizeof(float), sizeof(float)));
                }
                return result;
            }
            finally
            {
                if (rented is not null)
                    ArrayPool<byte>.Shared.Return(rented);
            }
        }

        protected override void WriteCore(PgWriter writer, float[] value)
        {
            ArgumentNullException.ThrowIfNull(value);
            if (value.Length > short.MaxValue)
                throw new ArgumentOutOfRangeException(nameof(value), "Vector dimension exceeds the pgvector 16-bit limit.");

            var totalBytes = checked(HeaderByteCount + value.Length * sizeof(float));
            byte[]? rented = null;
            Span<byte> frame = totalBytes <= StackallocByteLimit
                ? stackalloc byte[totalBytes]
                : (rented = ArrayPool<byte>.Shared.Rent(totalBytes)).AsSpan(0, totalBytes);
            try
            {
                BinaryPrimitives.WriteInt16BigEndian(frame, (short)value.Length);
                BinaryPrimitives.WriteInt16BigEndian(frame[2..], 0);
                for (var i = 0; i < value.Length; i++)
                {
                    BinaryPrimitives.WriteSingleBigEndian(frame.Slice(HeaderByteCount + i * sizeof(float), sizeof(float)), value[i]);
                }
                writer.WriteBytes(frame);
            }
            finally
            {
                if (rented is not null)
                    ArrayPool<byte>.Shared.Return(rented);
            }
        }
    }
}
