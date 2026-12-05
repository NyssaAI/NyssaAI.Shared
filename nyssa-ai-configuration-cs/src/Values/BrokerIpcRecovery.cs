using System.Text.Json.Serialization;

namespace NyssaAI.Configuration.Values;

/// <summary>
/// Recovery outcome payload returned by the broker <c>recover</c> operation.
/// </summary>
internal sealed record BrokerIpcRecovery
{
    /// <summary>Gets the recovery status string returned by the broker.</summary>
    [JsonPropertyName("status")]
    public string? Status { get; init; }

    /// <summary>Gets the optional replacement recovery handle when further continuation remains.</summary>
    [JsonPropertyName("recoveryHandle")]
    public string? RecoveryHandle { get; init; }

    /// <summary>Returns a redacted diagnostic string omitting recovery handle tokens.</summary>
    public override string ToString() =>
        $"BrokerIpcRecovery {{ Status = {Status}, "
        + $"RecoveryHandle = {(RecoveryHandle is null ? "null" : "[REDACTED]")} }}";
}
