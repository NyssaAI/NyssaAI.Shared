namespace NyssaAI.Configuration.Client;

/// <summary>
/// ManifestBrokerInfo describes whether the broker is enabled and its endpoint URL in non-sensitive snapshots.
/// </summary>
public sealed record ManifestBrokerInfo
{
    /// <summary>Gets a value indicating whether the configuration broker is enabled.</summary>
    public bool IsEnabled { get; init; }

    /// <summary>Gets the configuration broker endpoint URL, or null when omitted.</summary>
    public string? Endpoint { get; init; }
}
