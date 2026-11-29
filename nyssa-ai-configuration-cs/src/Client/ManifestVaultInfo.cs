namespace NyssaAI.Configuration.Client;

/// <summary>
/// Non-sensitive metadata describing a shared root <c>keyVaults</c> entry in a configuration manifest.
/// </summary>
public sealed record ManifestVaultInfo
{
    /// <summary>Gets the vault name.</summary>
    public required string Name { get; init; }

    /// <summary>Gets the vault kind.</summary>
    public required string Kind { get; init; }

    /// <summary>Gets the optional vault endpoint URI.</summary>
    public string? Endpoint { get; init; }

    /// <summary>Gets the optional normalized credential address (<c>namespace/key</c>).</summary>
    public string? Credential { get; init; }

    /// <summary>Gets the optional secret cache time-to-live in seconds.</summary>
    public int? CacheTtlSeconds { get; init; }

    /// <summary>Gets non-secret vault settings.</summary>
    public IReadOnlyDictionary<string, string> Settings { get; init; } =
        new Dictionary<string, string>(StringComparer.Ordinal);

    /// <summary>Gets the names of sealed secret keys stored for this vault without exposing or unsealing their values.</summary>
    public IReadOnlyList<string> SecretKeyNames { get; init; } = [];
}
