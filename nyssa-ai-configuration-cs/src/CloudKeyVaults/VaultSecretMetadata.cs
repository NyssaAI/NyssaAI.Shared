namespace NyssaAI.Configuration.Contracts;

/// <summary>
/// Non-sensitive metadata describing a secret stored in an external <see cref="ICloudKeyVault"/>.
/// Secret values are never included.
/// </summary>
public sealed record VaultSecretMetadata
{
    /// <summary>Gets the provider-specific unique identifier for the secret.</summary>
    public required string Id { get; init; }

    /// <summary>Gets the logical key or name of the secret in the vault.</summary>
    public required string Key { get; init; }

    /// <summary>Gets the optional project or scope identifier owning the secret.</summary>
    public string? ProjectId { get; init; }
}
