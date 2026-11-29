namespace NyssaAI.Configuration.Client;

/// <summary>
/// Non-sensitive summary of a configuration namespace belonging to or shared with an application.
/// </summary>
public sealed record ManifestNamespaceInfo
{
    /// <summary>Gets the namespace identifier.</summary>
    public required string Namespace { get; init; }

    /// <summary>Gets a value indicating whether the namespace comes from <c>namespaceRegistry</c> via <c>sharedNamespaces</c>.</summary>
    public bool IsShared { get; init; }

    /// <summary>Gets a value indicating whether the underlying namespace JSON file currently exists on disk.</summary>
    public bool ExistsOnDisk { get; init; }
}
