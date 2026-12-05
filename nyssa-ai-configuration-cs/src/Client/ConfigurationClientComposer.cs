using System.Security.Cryptography;
using System.Text;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using NyssaAI.Configuration.CloudKeyVaults;
using NyssaAI.Configuration.Contracts;
using NyssaAI.Configuration.Encryption;
using NyssaAI.Configuration.FileSecurity;
using NyssaAI.Configuration.Manifest;
using NyssaAI.Configuration.OAuth.Infrastructure;
using NyssaAI.Configuration.OsKeyring;
using NyssaAI.Configuration.Recovery;
using NyssaAI.Configuration.Values;
using NyssaAI.Results;

namespace NyssaAI.Configuration.Client;

/// <summary>
/// Composes a scoped <see cref="ConfigurationClient"/> from resolved manifest settings, routing
/// either to the local broker IPC client or to local encrypted namespace documents.
/// </summary>
internal static class ConfigurationClientComposer
{
    private const int KeyLength = 32;

    public static ConfigurationClient Compose(IServiceProvider provider, NyssaConfigurationOptions options)
    {
        var applicationName = options.ApplicationName;
        var manifestPath = BootstrapOptions.ResolveEffectiveManifestPath(options.Bootstrap, out var isLocalManifest);
        var logger = provider.GetService<ILoggerFactory>()?.CreateLogger("NyssaAI.Configuration");
        var clock = provider.GetService<TimeProvider>() ?? TimeProvider.System;
        var keyring = provider.GetService<IKeyring>() ?? KeyringDefault.Create();

        var section = ConfigurationManifestReader.ReadApplication(manifestPath, applicationName, options.Bootstrap.BypassBroker);
        if (options.Bootstrap.AutoProvisionApplication
            && section.IsFailure
            && section.Errors[0].Category == ErrorCategory.NotFound)
        {
            section = ProvisionSection(
                manifestPath,
                applicationName,
                options.ConfigDirectory,
                options.Bootstrap.LockTimeout,
                options.Bootstrap.BypassBroker,
                logger);
        }

        if (section.IsFailure)
            throw Failed(section.Errors);

        if (section.Value.EffectiveUseBroker)
        {
            var endpoint = BrokerIpcTransport.ResolveEndpoint(section.Value.BrokerEndpoint);
            var timeout = section.Value.LockTimeout ?? options.Bootstrap.LockTimeout;
            TryLogInformation(
                logger,
                "Routing configuration for {ApplicationName} via local broker endpoint {BrokerEndpoint} (manifest: {ManifestPath})",
                applicationName,
                endpoint,
                manifestPath);

            var brokerValues = new ConfigurationValuesBrokerIpc(applicationName, endpoint, timeout, logger, clock);
            return new ConfigurationClient(brokerValues);
        }

        return ComposeLocal(provider, options, section.Value, manifestPath, isLocalManifest, keyring, clock, logger);
    }

    private static ConfigurationClient ComposeLocal(
        IServiceProvider provider,
        NyssaConfigurationOptions options,
        ApplicationManifestSettings section,
        string manifestPath,
        bool isLocalManifest,
        IKeyring keyring,
        TimeProvider clock,
        ILogger? logger)
    {
        var applicationName = options.ApplicationName;
        IEncryption encryption = new LocalEncryption();

        var keyVaults = ManifestVaultResolver.ResolveKeyVaults(options.Bootstrap, section.KeyVaults, keyring, encryption);
        if (keyVaults.IsFailure)
            throw Failed(keyVaults.Errors);

        var directory = section.ConfigurationDirectory;
        var created = ProtectedFileSystem.CreateDirectory(directory);
        if (created.IsFailure)
            throw Failed(created.Errors);

        var keyAccount = isLocalManifest
            ? ComputeLocalKeyAccount(applicationName, manifestPath)
            : applicationName;

        var key = GetOrCreateKey(applicationName, keyAccount, keyring, logger);
        if (key.IsFailure)
            throw Failed(key.Errors);

        var cipher = encryption.OpenCipher(key.Value);
        IRecovery recovery = new ConfigurationRecovery(key.Value, applicationName, directory);
        CryptographicOperations.ZeroMemory(key.Value);
        if (cipher.IsFailure)
            throw Failed(cipher.Errors);

        var sharedNamespaces = new HashSet<string>(section.NamespaceFiles.Keys, StringComparer.Ordinal);
        Func<string, bool, Result<IConfigurationCipher?>>? sharedCipherResolver = sharedNamespaces.Count == 0
            ? null
            : (@namespace, createIfMissing) => ResolveSharedCipher(
                @namespace,
                createIfMissing,
                sharedNamespaces,
                keyring,
                encryption,
                logger);

        IValues values = new LocalValues();
        var documents = values.OpenDocuments(
            directory,
            section.LockTimeout ?? options.Bootstrap.LockTimeout,
            section.NamespaceFiles);
        HttpClient? ownedClient = null;
        var client = provider.GetService<IHttpClientFactory>()?.CreateClient();
        if (client is null)
        {
            ownedClient = new HttpClient(
                new SocketsHttpHandler { PooledConnectionLifetime = TimeSpan.FromMinutes(2) },
                disposeHandler: true);
            client = ownedClient;
        }
        var browser = provider.GetService<IBrowserLauncher>() ?? new BrowserLauncherShell();

        var providers = new List<IConfigurationProvider>
        {
            encryption.OpenProvider(cipher.Value, "aesLocal", sharedCipherResolver),
            new OAuthTokenProvider(cipher.Value, documents, client, browser, clock, logger),
        };

        var storeReference = new StoreReference();
        var credentials = new List<ProviderCredential>();
        foreach (var vaultEntry in keyVaults.Value)
        {
            var built = CloudKeyVaultBuilder.Build(vaultEntry, provider, storeReference, providers, credentials);
            if (built.IsFailure)
            {
                ownedClient?.Dispose();
                throw Failed(built.Errors);
            }
        }

        var store = ConfigurationStore.Create(documents, providers, credentials, logger, recovery, provider.GetService<ISecretCache>());
        if (store.IsFailure)
        {
            ownedClient?.Dispose();
            throw Failed(store.Errors);
        }

        storeReference.Current = store.Value;
        return new ConfigurationClient(store.Value, ownedClient);
    }

    internal static string ComputeLocalKeyAccount(string applicationName, string manifestPath)
    {
        var manifestDir = Path.GetFullPath(Path.GetDirectoryName(manifestPath)!)
            .Replace('\\', '/')
            .TrimEnd('/');
        if (OperatingSystem.IsWindows())
            manifestDir = manifestDir.ToLowerInvariant();
        var hex16 = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(manifestDir)))[..16];
        return $"{applicationName}@local:{hex16}";
    }

    private static Result<IConfigurationCipher?> ResolveSharedCipher(
        string @namespace,
        bool createIfMissing,
        HashSet<string> sharedNamespaces,
        IKeyring keyring,
        IEncryption encryption,
        ILogger? logger)
    {
        if (!sharedNamespaces.Contains(@namespace))
            return Result<IConfigurationCipher?>.Success(null);

        var sharedAccount = $"_shared/{@namespace}";
        byte[] material;
        if (createIfMissing)
        {
            var key = KeyringManagedSecret.GetOrCreate(
                ConfigurationServiceCollectionExtensions.KeyringService,
                sharedAccount,
                KeyLength,
                keyring);
            if (key.IsFailure)
                return Result<IConfigurationCipher?>.Failure(KeyUnavailable(@namespace, sharedAccount, key.Errors[0]));

            if (key.Value.Created)
            {
                TryLogInformation(
                    logger,
                    "Created shared encryption key for namespace {Namespace}; filed at keyring service '{Service}', entry '{Entry}'",
                    @namespace,
                    ConfigurationServiceCollectionExtensions.KeyringService,
                    sharedAccount);
            }

            material = key.Value.Material;
        }
        else
        {
            var key = KeyringManagedSecret.Get(
                ConfigurationServiceCollectionExtensions.KeyringService,
                sharedAccount,
                KeyLength,
                keyring);
            if (key.IsFailure)
                return Result<IConfigurationCipher?>.Failure(KeyUnavailable(@namespace, sharedAccount, key.Errors[0]));

            if (key.Value is null)
                return Result<IConfigurationCipher?>.Success(null);

            material = key.Value;
        }

        try
        {
            var opened = encryption.OpenCipher(material);
            return opened.IsFailure
                ? Result<IConfigurationCipher?>.Failure(opened.Errors)
                : Result<IConfigurationCipher?>.Success(opened.Value);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(material);
        }
    }

    private static Result<byte[]> GetOrCreateKey(string applicationName, string keyAccount, IKeyring keyring, ILogger? logger)
    {
        var key = KeyringManagedSecret.GetOrCreate(ConfigurationServiceCollectionExtensions.KeyringService, keyAccount, KeyLength, keyring);
        if (key.IsFailure)
            return Result<byte[]>.Failure(KeyUnavailable(applicationName, keyAccount, key.Errors[0]));

        if (key.Value.Created)
        {
            TryLogInformation(
                logger,
                "Created encryption key for {Tool}: none was in the credential store; "
                + "the key is filed at keyring service '{Service}', entry '{Entry}'",
                applicationName,
                ConfigurationServiceCollectionExtensions.KeyringService,
                keyAccount);
        }

        return Result<byte[]>.Success(key.Value.Material);
    }

    private static Result<ApplicationManifestSettings> ProvisionSection(
        string manifestPath,
        string applicationName,
        string configurationDirectory,
        TimeSpan? lockTimeout,
        bool bypassBroker,
        ILogger? logger)
    {
        var recorded = ConfigurationManifestWriter.SetConfigurationDirectory(
            manifestPath, applicationName, configurationDirectory, lockTimeout);

        if (recorded.IsFailure)
            return Result<ApplicationManifestSettings>.Failure(recorded.Errors);

        TryLogInformation(
            logger,
            "Created configuration manifest section for {ApplicationName} in {ManifestPath}, naming directory {ConfigurationDirectory}",
            applicationName,
            manifestPath,
            recorded.Value);

        return ConfigurationManifestReader.ReadApplication(manifestPath, applicationName, bypassBroker);
    }

    private static void TryLogInformation(ILogger? logger, string message, params object?[] args)
    {
        try
        {
            logger?.LogInformation(message, args);
        }
        catch
        {
            // Diagnostic sink failures never alter startup composition.
        }
    }

    private static InvalidOperationException Failed(IReadOnlyList<Error> errors) =>
        new(string.Join("; ", errors.Select(error => error.TechnicalMessage)));

    private static Error KeyUnavailable(string scopeName, string keyAccount, Error cause) => Error.FromMessages(
        "The application's encryption key is not available.",
        $"configuration: the encryption key for '{scopeName}' at keyring service '{ConfigurationServiceCollectionExtensions.KeyringService}', entry '{keyAccount}' "
        + $"could not be obtained: {cause.TechnicalMessage}; the application needs a reachable credential store",
        cause.Category);
}
