using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using NyssaAI.Results;

using NyssaAI.Configuration.CloudKeyVaults.Bitwarden;
using NyssaAI.Configuration.Contracts;
using NyssaAI.Configuration.Manifest;

namespace NyssaAI.Configuration.Client;

/// <summary>Registers Nyssa configuration for one application and manages shared manifest key vaults.</summary>
/// <remarks>
/// Every registration is scoped and the first one wins. Resolving <see cref="IConfiguration"/> opens
/// the store, so an unreadable manifest fails at startup naming the path and section. Applications
/// may replace <see cref="IKeyring"/>, <see cref="ISecretCache"/>, <see cref="TimeProvider"/>,
/// <see cref="IBrowserLauncher"/>, <c>IHttpClientFactory</c>, and <see cref="ICloudKeyVaultFactory"/>.
/// </remarks>
public static class ConfigurationServiceCollectionExtensions
{
    /// <summary>The keyring service name under which local and manifest encryption keys are filed.</summary>
    public const string KeyringService = "nyssa-ai-configuration";

    /// <summary>The keyring account name under which the shared manifest secret encryption key is filed.</summary>
    public const string ManifestKeyAccount = "_manifest";

    /// <summary>Registers Nyssa configuration with every default: the entry assembly's name, the application's base directory, the user's manifest.</summary>
    /// <param name="services">The container to register with.</param>
    public static IServiceCollection AddNyssaConfiguration(this IServiceCollection services) =>
        services.AddNyssaConfiguration(new NyssaConfigurationOptions());

    /// <summary>Registers Nyssa configuration, letting the caller edit the startup options before they are used.</summary>
    /// <param name="services">The container to register with.</param>
    /// <param name="configure">Edits a fresh <see cref="NyssaConfigurationOptions"/> whose every value is already its default.</param>
    public static IServiceCollection AddNyssaConfiguration(this IServiceCollection services, Action<NyssaConfigurationOptions> configure)
    {
        ArgumentNullException.ThrowIfNull(configure);

        var options = new NyssaConfigurationOptions();
        configure(options);
        return services.AddNyssaConfiguration(options);
    }

    /// <summary>
    /// Registers Nyssa configuration from a prepared <see cref="NyssaConfigurationOptions"/>, and
    /// is where the configuration root is composed: the manifest section, root key vaults, the
    /// encryption key, the providers, and the store over them. This is the only place in the
    /// package that names concrete types across features.
    /// </summary>
    /// <remarks>
    /// The manifest section is the bootstrap: it gates which configuration directory is consulted
    /// at all, while root <c>keyVaults</c> entries define shared cloud key vaults across
    /// applications. An application that has never been set up has no section, and one is
    /// provisioned for it — naming the directory its options carry and preserving any existing
    /// root <c>keyVaults</c> — so referencing the package and registering it is the whole of what
    /// a developer must do. Only absence is filled in, so a manifest that exists but cannot be
    /// read, or is malformed, still fails. The application's local encryption key is likewise
    /// created when absent, whereas manifest vault secrets are unsealed strictly read-only from
    /// <c>nyssa-ai-configuration/_manifest</c>.
    /// </remarks>
    /// <param name="services">The container to register with.</param>
    /// <param name="options">The startup options. The instance is held for the lifetime of the registration, so a caller that keeps editing it edits what startup will read.</param>
    public static IServiceCollection AddNyssaConfiguration(this IServiceCollection services, NyssaConfigurationOptions options)
    {
        ArgumentNullException.ThrowIfNull(services);
        ArgumentNullException.ThrowIfNull(options);

        // The startup options themselves, so an application — or a test — can see what the
        // library decided: which name it took from the entry assembly, and the two paths.
        services.TryAddSingleton(options);

        services.TryAddScoped<ConfigurationClient>(provider =>
            ConfigurationClientComposer.Compose(provider, options));

        services.TryAddScoped<IConfiguration>(provider => provider.GetRequiredService<ConfigurationClient>());
        services.TryAddScoped<IConfigurationReader>(provider => provider.GetRequiredService<ConfigurationClient>());
        services.TryAddScoped<IConfigurationWriter>(provider => provider.GetRequiredService<ConfigurationClient>());
        services.TryAddScoped<IConfigurationMaintainer>(provider => provider.GetRequiredService<ConfigurationClient>());
        services.TryAddScoped<IConfigurationOAuthWriter>(provider => provider.GetRequiredService<ConfigurationClient>());
        services.TryAddScoped<IConfigurationExtensions>(provider => provider.GetRequiredService<ConfigurationClient>());

        return services;
    }

    /// <summary>Registers the built-in Bitwarden Secrets Manager (<c>bws</c>) cloud key vault factory.</summary>
    /// <param name="services">The container to register with.</param>
    /// <param name="factory">Optional pre-configured Bitwarden vault factory.</param>
    public static IServiceCollection AddBitwardenSecretsVault(
        this IServiceCollection services,
        CloudKeyVaultFactoryBitwarden? factory = null)
    {
        ArgumentNullException.ThrowIfNull(services);
        services.TryAddEnumerable(ServiceDescriptor.Singleton<ICloudKeyVaultFactory>(
            factory ?? new CloudKeyVaultFactoryBitwarden()));
        return services;
    }

    /// <summary>
    /// Records or updates one root <c>keyVaults</c> entry in the configuration manifest, sealing
    /// any <see cref="VaultOptions.Secrets"/> with AES-256-GCM under the manifest encryption key at
    /// keyring service <see cref="KeyringService"/>, account <see cref="ManifestKeyAccount"/>.
    /// </summary>
    /// <param name="manifestPath">The manifest file path; created when absent.</param>
    /// <param name="vault">The vault definition to record.</param>
    /// <param name="keyring">Optional credential store for the manifest key; uses the platform default when null.</param>
    /// <param name="preserveExistingSecrets">
    /// When true, retains existing encrypted secret envelopes already on disk for keys not present
    /// in <see cref="VaultOptions.Secrets"/> without decrypting or re-encrypting them.
    /// </param>
    /// <param name="lockTimeout">Optional bounded wait for the manifest lock; defaults to 10 seconds.</param>
    public static void SetManifestKeyVault(
        string manifestPath,
        VaultOptions vault,
        IKeyring? keyring = null,
        bool preserveExistingSecrets = false,
        TimeSpan? lockTimeout = null)
    {
        ArgumentNullException.ThrowIfNull(manifestPath);
        ArgumentNullException.ThrowIfNull(vault);

        if (string.IsNullOrWhiteSpace(manifestPath))
            throw Failed([ManifestPathBlank]);

        var validated = ManifestVaultResolver.ValidateProgrammaticVault(vault);
        if (validated.IsFailure)
            throw Failed(validated.Errors);

        var entry = new VaultManifestEntry
        {
            Name = validated.Value.Name,
            Kind = validated.Value.Kind,
            Endpoint = validated.Value.Endpoint?.OriginalString,
            Credential = validated.Value.Credential,
            CacheTTLSeconds = validated.Value.CacheTTLSeconds,
            Settings = new Dictionary<string, string>(validated.Value.Settings, StringComparer.Ordinal),
        };

        Func<Result<Dictionary<string, ManifestSecretEnvelope>>>? sealSecrets = null;
        if (validated.Value.Secrets.Count > 0)
            sealSecrets = () => ManifestVaultResolver.SealManifestSecrets(validated.Value.Name, validated.Value.Secrets, keyring);

        var written = ConfigurationManifestWriter.SetKeyVault(
            manifestPath,
            entry,
            sealSecrets,
            preserveExistingSecrets,
            lockTimeout);
        if (written.IsFailure)
            throw Failed(written.Errors);
    }

    /// <summary>
    /// Removes one named vault from the root <c>keyVaults</c> map in the configuration manifest.
    /// </summary>
    /// <param name="manifestPath">The manifest file path.</param>
    /// <param name="vaultName">The vault map key to remove.</param>
    /// <param name="lockTimeout">Optional bounded wait for the manifest lock; defaults to 10 seconds.</param>
    /// <returns><c>true</c> if the vault was present and removed; <c>false</c> when the manifest or vault did not exist.</returns>
    public static bool RemoveManifestKeyVault(
        string manifestPath,
        string vaultName,
        TimeSpan? lockTimeout = null)
    {
        ArgumentNullException.ThrowIfNull(manifestPath);
        ArgumentNullException.ThrowIfNull(vaultName);

        if (string.IsNullOrWhiteSpace(manifestPath))
            throw Failed([ManifestPathBlank]);

        var removed = ConfigurationManifestWriter.RemoveKeyVault(manifestPath, vaultName, lockTimeout);
        if (removed.IsFailure)
            throw Failed(removed.Errors);

        return removed.Value;
    }

    // What a failure anywhere in the composition becomes: the resolve that asked for the
    // configuration fails, naming every technical message, because there is no configuration to
    // hand back and no honest way to carry on without one.
    private static InvalidOperationException Failed(IReadOnlyList<Error> errors) =>
        new(string.Join("; ", errors.Select(error => error.TechnicalMessage)));

    private static Error ManifestPathBlank { get; } = Error.FromMessages(
        "The configuration manifest path is not valid.",
        "manifest: manifestPath must not be blank",
        ErrorCategory.Validation);
}
