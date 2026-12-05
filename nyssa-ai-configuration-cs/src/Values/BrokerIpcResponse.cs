using System.Text.Json;
using System.Text.Json.Serialization;

namespace NyssaAI.Configuration.Values;

/// <summary>
/// Wire response payload returned by the host-local configuration broker.
/// </summary>
internal sealed record BrokerIpcResponse
{
    /// <summary>Gets a value indicating whether the operation succeeded.</summary>
    [JsonPropertyName("ok")]
    public bool Ok { get; init; }

    /// <summary>Gets the optional resolved value or serialized JSON payload.</summary>
    [JsonPropertyName("value")]
    public JsonElement? Value { get; init; }

    /// <summary>Gets whether the returned keyed string value is JSON-encoded.</summary>
    [JsonPropertyName("json")]
    public bool? Json { get; init; }

    /// <summary>Gets the optional ordinal list of keys returned by <c>list</c>.</summary>
    [JsonPropertyName("keys")]
    public string[]? Keys { get; init; }

    /// <summary>Gets the optional entry metadata items returned by <c>listMetadata</c>.</summary>
    [JsonPropertyName("metadata")]
    public BrokerIpcEntryMetadata[]? Metadata { get; init; }

    /// <summary>Gets the optional removal details returned by <c>remove</c>.</summary>
    [JsonPropertyName("removal")]
    public BrokerIpcRemoval? Removal { get; init; }

    /// <summary>Gets the optional move details returned by <c>move</c>.</summary>
    [JsonPropertyName("move")]
    public BrokerIpcMove? Move { get; init; }

    /// <summary>Gets the optional recovery outcome returned by <c>recover</c>.</summary>
    [JsonPropertyName("recovery")]
    public BrokerIpcRecovery? Recovery { get; init; }

    /// <summary>Gets the optional structured error returned when <see cref="Ok"/> is false.</summary>
    [JsonPropertyName("error")]
    public BrokerIpcError? Error { get; init; }

    /// <summary>Returns a redacted diagnostic string omitting resolved secret payloads.</summary>
    public override string ToString() =>
        $"BrokerIpcResponse {{ Ok = {Ok}, Value = {(Value.HasValue ? "[REDACTED]" : "null")}, "
        + $"KeysCount = {Keys?.Length ?? 0}, MetadataCount = {Metadata?.Length ?? 0}, ErrorCategory = {Error?.Category} }}";
}
