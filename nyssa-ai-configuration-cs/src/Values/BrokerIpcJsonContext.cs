using System.Text.Json.Serialization;

namespace NyssaAI.Configuration.Values;

/// <summary>
/// Source-generated JSON serialization context for host-local configuration broker IPC payloads.
/// </summary>
[JsonSourceGenerationOptions(
    DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    PropertyNameCaseInsensitive = true)]
[JsonSerializable(typeof(BrokerIpcRequest))]
[JsonSerializable(typeof(BrokerIpcResponse))]
[JsonSerializable(typeof(BrokerIpcError))]
[JsonSerializable(typeof(BrokerIpcEntryMetadata))]
[JsonSerializable(typeof(BrokerIpcRemoval))]
[JsonSerializable(typeof(BrokerIpcMove))]
[JsonSerializable(typeof(BrokerIpcRecovery))]
[JsonSerializable(typeof(string))]
internal sealed partial class BrokerIpcJsonContext : JsonSerializerContext
{
}
