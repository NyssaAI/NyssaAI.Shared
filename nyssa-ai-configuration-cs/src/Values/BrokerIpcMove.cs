using System.Text.Json.Serialization;

namespace NyssaAI.Configuration.Values;

/// <summary>
/// Move outcome payload returned by the broker <c>move</c> operation.
/// </summary>
internal sealed record BrokerIpcMove
{
    /// <summary>Gets the optional source provider name.</summary>
    [JsonPropertyName("from")]
    public string? From { get; init; }

    /// <summary>Gets the optional destination provider name.</summary>
    [JsonPropertyName("to")]
    public string? To { get; init; }

    /// <summary>Gets a value indicating whether the previous provider's copy was withdrawn.</summary>
    [JsonPropertyName("sourceWithdrawn")]
    public bool SourceWithdrawn { get; init; }

    /// <summary>Gets the optional exported recovery handle when source cleanup remained unfinished.</summary>
    [JsonPropertyName("recoveryHandle")]
    public string? RecoveryHandle { get; init; }

    /// <summary>Returns a redacted diagnostic string omitting recovery handle tokens.</summary>
    public override string ToString() =>
        $"BrokerIpcMove {{ From = {From}, To = {To}, SourceWithdrawn = {SourceWithdrawn}, "
        + $"RecoveryHandle = {(RecoveryHandle is null ? "null" : "[REDACTED]")} }}";
}
