using System.Text.Json.Serialization;

namespace NyssaAI.Configuration.Manifest;

/// <summary>
/// BrokerManifestEntry describes the shared broker configuration section in a configuration manifest.
/// </summary>
internal sealed record BrokerManifestEntry
{
    /// <summary>Gets a value indicating whether the configuration broker is enabled.</summary>
    [JsonPropertyName("isEnabled")]
    public bool IsEnabled { get; init; }

    /// <summary>Gets the configuration broker endpoint URL, or null when omitted.</summary>
    [JsonPropertyName("endpoint")]
    public string? Endpoint { get; init; }
}
