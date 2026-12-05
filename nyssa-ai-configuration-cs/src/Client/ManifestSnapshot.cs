namespace NyssaAI.Configuration.Client;

/// <summary>
/// Read-only snapshot of a configuration manifest's non-sensitive metadata: registered applications,
/// root key vaults (secret key names only, never unsealed values), and shared namespace mappings.
/// </summary>
public sealed record ManifestSnapshot
{
    /// <summary>Gets the applications declared in the manifest, ordered by name.</summary>
    public IReadOnlyList<ManifestApplicationInfo> Applications { get; init; } = [];

    /// <summary>Gets the root key vaults declared in the manifest, ordered by name.</summary>
    public IReadOnlyList<ManifestVaultInfo> KeyVaults { get; init; } = [];

    /// <summary>Gets the configuration broker metadata declared in the manifest.</summary>
    public ManifestBrokerInfo Broker { get; init; } = new();

    /// <summary>Gets the registered shared namespace file paths, keyed by namespace name.</summary>
    public IReadOnlyDictionary<string, string> NamespaceRegistry { get; init; } =
        new Dictionary<string, string>(StringComparer.Ordinal);
}
