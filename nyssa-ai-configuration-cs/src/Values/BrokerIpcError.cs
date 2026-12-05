using System.Text.Json.Serialization;

namespace NyssaAI.Configuration.Values;

/// <summary>
/// Structured error payload returned by the configuration broker on failure.
/// </summary>
internal sealed record BrokerIpcError
{
    /// <summary>Gets the error category name.</summary>
    [JsonPropertyName("category")]
    public string? Category { get; init; }

    /// <summary>Gets the user-safe error message.</summary>
    [JsonPropertyName("userMessage")]
    public string? UserMessage { get; init; }

    /// <summary>Gets the diagnostic technical message.</summary>
    [JsonPropertyName("technicalMessage")]
    public string? TechnicalMessage { get; init; }

    /// <summary>Gets the optional exported recovery handle when a partial operation failed safely.</summary>
    [JsonPropertyName("recoveryHandle")]
    public string? RecoveryHandle { get; init; }

    /// <summary>Returns a redacted diagnostic string omitting recovery handle tokens.</summary>
    public override string ToString() =>
        $"BrokerIpcError {{ Category = {Category}, UserMessage = {UserMessage}, "
        + $"TechnicalMessage = {TechnicalMessage}, "
        + $"RecoveryHandle = {(RecoveryHandle is null ? "null" : "[REDACTED]")} }}";
}
