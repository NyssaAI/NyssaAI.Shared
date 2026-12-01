namespace NyssaAI.Configuration.Client;

/// <summary>
/// Diagnostic health summary for a configuration manifest file without unsealing secret values.
/// </summary>
public sealed record ManifestHealthReport
{
    /// <summary>Gets the resolved full path to the configuration manifest file.</summary>
    public required string ManifestPath { get; init; }

    /// <summary>Gets a value indicating whether the manifest file exists on disk.</summary>
    public required bool Exists { get; init; }

    /// <summary>Gets a value indicating whether the manifest file exists and passes private-file permission checks.</summary>
    public required bool IsPrivateFile { get; init; }

    /// <summary>Gets the number of application sections declared in the manifest.</summary>
    public required int ApplicationCount { get; init; }

    /// <summary>Gets the number of root key vaults declared in the manifest.</summary>
    public required int VaultCount { get; init; }

    /// <summary>Gets the number of shared namespaces registered in <c>namespaceRegistry</c>.</summary>
    public required int SharedNamespaceCount { get; init; }

    /// <summary>Gets any permission, schema, or structural diagnostic issues detected during inspection.</summary>
    public IReadOnlyList<string> Issues { get; init; } = [];
}
