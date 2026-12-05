using System.Text.Json.Serialization;

namespace NyssaAI.Configuration.Values;

/// <summary>
/// Wire request payload sent to the host-local configuration broker under protocol <c>mode: "config"</c>.
/// </summary>
internal sealed record BrokerIpcRequest
{
    /// <summary>Gets the broker protocol mode (always <c>"config"</c>).</summary>
    [JsonPropertyName("mode")]
    public required string Mode { get; init; }

    /// <summary>Gets the requested config operation name.</summary>
    [JsonPropertyName("operation")]
    public required string Operation { get; init; }

    /// <summary>Gets the calling application identity declared in the manifest.</summary>
    [JsonPropertyName("application")]
    public required string Application { get; init; }

    /// <summary>Gets the target configuration namespace.</summary>
    [JsonPropertyName("namespace")]
    public required string Namespace { get; init; }

    /// <summary>Gets the optional entry key name.</summary>
    [JsonPropertyName("key")]
    public string? Key { get; init; }

    /// <summary>Gets the optional serialized value or plaintext string payload.</summary>
    [JsonPropertyName("value")]
    public string? Value { get; init; }

    /// <summary>Gets the optional storage provider name.</summary>
    [JsonPropertyName("provider")]
    public string? Provider { get; init; }

    /// <summary>Gets whether the keyed <see cref="Value"/> is JSON-encoded.</summary>
    [JsonPropertyName("json")]
    public bool? Json { get; init; }

    /// <summary>Gets the optional exported recovery handle token.</summary>
    [JsonPropertyName("recoveryHandle")]
    public string? RecoveryHandle { get; init; }

    /// <summary>Returns a redacted diagnostic string omitting secret payloads and handles.</summary>
    public override string ToString() =>
        $"BrokerIpcRequest {{ Mode = {Mode}, Operation = {Operation}, Application = {Application}, "
        + $"Namespace = {Namespace}, Key = {Key}, Provider = {Provider}, Json = {Json}, "
        + $"Value = {(Value is null ? "null" : "[REDACTED]")}, "
        + $"RecoveryHandle = {(RecoveryHandle is null ? "null" : "[REDACTED]")} }}";
}
