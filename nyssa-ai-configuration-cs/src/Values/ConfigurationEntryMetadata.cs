namespace NyssaAI.Configuration.Contracts;

/// <summary>
/// Non-sensitive metadata describing one stored configuration entry without resolving or decrypting its value.
/// </summary>
public sealed record ConfigurationEntryMetadata
{
    /// <summary>Gets the entry key name.</summary>
    public required string Key { get; init; }

    /// <summary>Gets the storage provider name (<c>plaintext</c> for literal entries, or the configured provider name).</summary>
    public required string Provider { get; init; }

    /// <summary>Gets a value indicating whether the entry represents an encrypted or provider-backed secret.</summary>
    public bool IsSecret { get; init; }

    /// <summary>Gets a value indicating whether the provider requires interactive re-authorization.</summary>
    public bool ReauthRequired { get; init; }
}
