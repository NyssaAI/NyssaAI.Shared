using System.Text.Json.Serialization;

namespace NyssaAI.Configuration.Values;

/// <summary>
/// Removal outcome payload returned by the broker <c>remove</c> operation.
/// </summary>
internal sealed record BrokerIpcRemoval
{
    /// <summary>Gets a value indicating whether the remote vault retains a copy of the removed secret.</summary>
    [JsonPropertyName("remoteValueRemains")]
    public bool RemoteValueRemains { get; init; }
}
