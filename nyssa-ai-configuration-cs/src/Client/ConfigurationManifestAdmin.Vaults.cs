using NyssaAI.Configuration.CloudKeyVaults.Bitwarden;
using NyssaAI.Configuration.Contracts;
using NyssaAI.Configuration.Encryption;
using NyssaAI.Configuration.Manifest;
using NyssaAI.Configuration.OsKeyring;
using NyssaAI.Results;

namespace NyssaAI.Configuration.Client;

public static partial class ConfigurationManifestAdmin
{
    /// <summary>
    /// Unseals a named root vault entry from the manifest and lists non-sensitive secret metadata
    /// stored in that vault without exposing bootstrap credentials or secret values.
    /// </summary>
    /// <param name="manifestPath">The configuration manifest path.</param>
    /// <param name="vaultName">The vault name under root <c>keyVaults</c>.</param>
    /// <param name="keyring">Optional keyring used to unseal manifest bootstrap secrets; defaults to the platform keyring.</param>
    /// <param name="vaultFactories">Optional custom <see cref="ICloudKeyVaultFactory"/> map keyed by vault kind.</param>
    /// <param name="cancellationToken">Token used to cancel the remote listing.</param>
    public static ValueTask<Result<IReadOnlyList<VaultSecretMetadata>>> ScanVaultAsync(
        string manifestPath,
        string vaultName,
        IKeyring? keyring = null,
        IReadOnlyDictionary<string, ICloudKeyVaultFactory>? vaultFactories = null,
        CancellationToken cancellationToken = default) =>
        ExecuteOnVaultAsync(
            manifestPath,
            vaultName,
            keyring,
            vaultFactories,
            static (vault, ct) => vault.ListSecretsAsync(ct),
            cancellationToken);

    /// <summary>
    /// Renames a secret in place inside a configured manifest vault by its provider-native identifier
    /// without reading or altering the secret value.
    /// </summary>
    /// <param name="manifestPath">The configuration manifest path.</param>
    /// <param name="vaultName">The vault name under root <c>keyVaults</c>.</param>
    /// <param name="secretId">The provider-native secret identifier.</param>
    /// <param name="newKey">The replacement secret key name.</param>
    /// <param name="keyring">Optional keyring used to unseal manifest bootstrap secrets; defaults to the platform keyring.</param>
    /// <param name="vaultFactories">Optional custom <see cref="ICloudKeyVaultFactory"/> map keyed by vault kind.</param>
    /// <param name="cancellationToken">Token used to cancel the rename.</param>
    public static async ValueTask<Result> RenameVaultSecretAsync(
        string manifestPath,
        string vaultName,
        string secretId,
        string newKey,
        IKeyring? keyring = null,
        IReadOnlyDictionary<string, ICloudKeyVaultFactory>? vaultFactories = null,
        CancellationToken cancellationToken = default)
    {
        var outcome = await ExecuteOnVaultAsync<bool>(
            manifestPath,
            vaultName,
            keyring,
            vaultFactories,
            async (vault, ct) =>
            {
                var res = await vault.RenameSecretAsync(secretId, newKey, ct).ConfigureAwait(false);
                return res.IsFailure ? Result<bool>.Failure(res.Errors) : Result<bool>.Success(true);
            },
            cancellationToken).ConfigureAwait(false);

        return outcome.IsFailure ? Result.Failure(outcome.Errors) : Result.Success();
    }

    /// <summary>
    /// Deletes a secret directly by its provider-native identifier inside a configured manifest vault.
    /// </summary>
    /// <param name="manifestPath">The configuration manifest path.</param>
    /// <param name="vaultName">The vault name under root <c>keyVaults</c>.</param>
    /// <param name="secretId">The provider-native secret identifier.</param>
    /// <param name="keyring">Optional keyring used to unseal manifest bootstrap secrets; defaults to the platform keyring.</param>
    /// <param name="vaultFactories">Optional custom <see cref="ICloudKeyVaultFactory"/> map keyed by vault kind.</param>
    /// <param name="cancellationToken">Token used to cancel the deletion.</param>
    public static ValueTask<Result<ConfigurationRemoval>> DeleteVaultSecretAsync(
        string manifestPath,
        string vaultName,
        string secretId,
        IKeyring? keyring = null,
        IReadOnlyDictionary<string, ICloudKeyVaultFactory>? vaultFactories = null,
        CancellationToken cancellationToken = default) =>
        ExecuteOnVaultAsync(
            manifestPath,
            vaultName,
            keyring,
            vaultFactories,
            (vault, ct) => vault.DeleteSecretByIdAsync(secretId, ct),
            cancellationToken);

    private static async ValueTask<Result<T>> ExecuteOnVaultAsync<T>(
        string manifestPath,
        string vaultName,
        IKeyring? keyring,
        IReadOnlyDictionary<string, ICloudKeyVaultFactory>? vaultFactories,
        Func<ICloudKeyVault, CancellationToken, ValueTask<Result<T>>> action,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();

        if (string.IsNullOrWhiteSpace(manifestPath))
            return Result<T>.Failure(ManifestPathBlank);

        var nameValid = ManifestVaultValidator.ValidateVaultName(vaultName);
        if (nameValid.IsFailure)
            return Result<T>.Failure(nameValid.Errors);

        var fullPath = Path.GetFullPath(manifestPath);
        var read = ConfigurationManifestReader.Read(fullPath);
        if (read.IsFailure)
            return Result<T>.Failure(read.Errors);

        if (read.Value is null)
            return Result<T>.Failure(ManifestFileMissing(fullPath));

        if (read.Value.KeyVaults is null || !read.Value.KeyVaults.TryGetValue(vaultName, out var vaultEntry))
            return Result<T>.Failure(VaultNotListed(fullPath, vaultName));

        var singleVault = new Dictionary<string, VaultManifestEntry>(StringComparer.Ordinal) { [vaultName] = vaultEntry };
        var resolved = ManifestVaultResolver.ResolveKeyVaults(
            new BootstrapOptions(),
            singleVault,
            keyring ?? KeyringDefault.Create(),
            new LocalEncryption());
        if (resolved.IsFailure)
            return Result<T>.Failure(resolved.Errors);

        var options = resolved.Value[0];
        try
        {
            if (vaultFactories is null || !vaultFactories.TryGetValue(options.Kind, out var factory) || factory is null)
            {
                if (options.Kind is not (CloudKeyVaultFactoryBitwarden.DefaultKind or CloudKeyVaultFactoryBitwarden.ShortKind or CloudKeyVaultFactoryBitwarden.LegacyKind))
                    return Result<T>.Failure(VaultKindUnregistered(vaultName, options.Kind, vaultFactories?.Keys ?? []));

                factory = new CloudKeyVaultFactoryBitwarden(options.Kind);
            }

            var created = factory.Create(options, tokens: null);
            if (created.IsFailure)
                return Result<T>.Failure(created.Errors);

            var vault = created.Value;
            try
            {
                return await action(vault, cancellationToken).ConfigureAwait(false);
            }
            finally
            {
                if (vault is IAsyncDisposable asyncDisposable)
                    await asyncDisposable.DisposeAsync().ConfigureAwait(false);
                else if (vault is IDisposable disposable)
                    disposable.Dispose();
            }
        }
        finally
        {
            options.Secrets.Clear();
        }
    }
}
