namespace NyssaAI.Configuration.Client;

/// <summary>
/// Non-sensitive metadata describing one application entry in a configuration manifest.
/// </summary>
public sealed record ManifestApplicationInfo
{
    /// <summary>Gets the application name.</summary>
    public required string Name { get; init; }

    /// <summary>Gets the resolved configuration directory path, or empty when omitted in the manifest.</summary>
    public required string ConfigurationDirectory { get; init; }

    /// <summary>Gets the lock timeout in milliseconds, when specified or convertible from <c>lockTimeout</c>.</summary>
    public int? LockTimeoutMs { get; init; }

    /// <summary>Gets the shared namespaces registered in <c>namespaceRegistry</c> that this application opts into.</summary>
    public IReadOnlyList<string> SharedNamespaces { get; init; } = [];

    /// <summary>Gets whether this application explicitly overrides broker usage, or null when using default.</summary>
    public bool? UseBroker { get; init; }

    /// <summary>Gets a value indicating whether broker usage is effective for this application.</summary>
    public bool EffectiveUseBroker { get; init; }
}
