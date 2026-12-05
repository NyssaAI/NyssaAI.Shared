using System.Text.Json.Serialization;

namespace NyssaAI.Configuration.Values;

/// <summary>
/// Entry metadata wire item returned by the broker <c>listMetadata</c> operation.
/// </summary>
internal sealed record BrokerIpcEntryMetadata
{
    /// <summary>Gets the entry key name.</summary>
    [JsonPropertyName("key")]
    public string? Key { get; init; }

    /// <summary>Gets the storage provider name.</summary>
    [JsonPropertyName("provider")]
    public string? Provider { get; init; }

    /// <summary>Gets a value indicating whether the entry stores or references a secret.</summary>
    [JsonPropertyName("isSecret")]
    public bool IsSecret { get; init; }

    /// <summary>Gets a value indicating whether the entry requires interactive re-authorization.</summary>
    [JsonPropertyName("reauthRequired")]
    public bool ReauthRequired { get; init; }
}
