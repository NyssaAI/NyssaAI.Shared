using NyssaAI.Results;

using NyssaAI.Configuration.Contracts;

namespace NyssaAI.Configuration.Encryption;

/// <summary>
/// ConfigurationProviderLocalEncryption stores secrets in the configuration document itself,
/// sealed by an <see cref="IConfigurationCipher"/> rather than held by an external secret service.
/// </summary>
internal sealed class ConfigurationProviderLocalEncryption : IConfigurationProvider
{
    public bool IsLocalOnly => true;

    private readonly IConfigurationCipher _cipher;
    private readonly Func<string, bool, Result<IConfigurationCipher?>>? _sharedCipherResolver;

    /// <summary>Creates a provider over one cipher.</summary>
    /// <param name="cipher">The cipher that seals and opens stored values.</param>
    /// <param name="name">The name entries use to select this provider.</param>
    /// <param name="sharedCipherResolver">
    /// Optional resolver invoked with <c>(namespace, createIfMissing)</c> to obtain a shared-namespace
    /// cipher, returning null when the namespace is not shared or no shared key has been provisioned yet.
    /// </param>
    public ConfigurationProviderLocalEncryption(
        IConfigurationCipher cipher,
        string name = "aesLocal",
        Func<string, bool, Result<IConfigurationCipher?>>? sharedCipherResolver = null)
    {
        _cipher = cipher;
        Name = name;
        _sharedCipherResolver = sharedCipherResolver;
    }

    /// <inheritdoc/>
    public string Name { get; }

    /// <inheritdoc/>
    public ValueTask<Result<string>> ReadAsync(ConfigurationValue entry, string @namespace, string key, CancellationToken cancellationToken = default)
    {
        if (_sharedCipherResolver is not null)
        {
            var sharedCipher = _sharedCipherResolver(@namespace, false);
            if (sharedCipher.IsFailure)
                return ValueTask.FromResult(Result<string>.Failure(sharedCipher.Errors));

            if (sharedCipher.Value is not null)
            {
                var opened = sharedCipher.Value.Open(entry.Value, $"shared/{@namespace}", key);
                if (opened.IsSuccess)
                    return ValueTask.FromResult(opened);

                // Fall back to the caller's application cipher when reading legacy single-app ciphertext
                // that was sealed prior to promoting the namespace to sharedNamespaces.
                var fallback = _cipher.Open(entry.Value, @namespace, key);
                return ValueTask.FromResult(fallback.IsSuccess ? fallback : opened);
            }
        }

        return ValueTask.FromResult(_cipher.Open(entry.Value, @namespace, key));
    }

    /// <inheritdoc/>
    public ValueTask<Result<ConfigurationValue>> WriteAsync(string value, string @namespace, string key, CancellationToken cancellationToken = default)
    {
        var sealCipher = _cipher;
        var aadNamespace = @namespace;

        if (_sharedCipherResolver is not null)
        {
            var sharedCipher = _sharedCipherResolver(@namespace, true);
            if (sharedCipher.IsFailure)
                return ValueTask.FromResult(Result<ConfigurationValue>.Failure(sharedCipher.Errors));

            if (sharedCipher.Value is not null)
            {
                sealCipher = sharedCipher.Value;
                aadNamespace = $"shared/{@namespace}";
            }
        }

        var sealedValue = sealCipher.Seal(value, aadNamespace, key);
        return ValueTask.FromResult(sealedValue.IsFailure
            ? Result<ConfigurationValue>.Failure(sealedValue.Errors)
            : Result<ConfigurationValue>.Success(new ConfigurationValue
            {
                Value = sealedValue.Value,
                Encrypted = true,
                Provider = Name,
            }));
    }

    /// <inheritdoc/>
    /// <remarks>
    /// The ciphertext is the entry's own value, so there is nothing outside it to withdraw:
    /// removing or overwriting the entry completes deletion.
    /// </remarks>
    public ValueTask<Result<ConfigurationRemoval>> EraseAsync(
        ConfigurationValue entry,
        string @namespace,
        string key,
        CancellationToken cancellationToken = default) =>
        ValueTask.FromResult(Result<ConfigurationRemoval>.Success(new ConfigurationRemoval { RemoteValueRemains = false }));
}
