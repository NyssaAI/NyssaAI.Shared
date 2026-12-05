using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using NyssaAI.Configuration.Client;
using NyssaAI.Configuration.Contracts;
using NyssaAI.Configuration.Encryption;
using NyssaAI.Configuration.Tests.Support;
using NyssaAI.Results;

namespace NyssaAI.Configuration.Tests.Client;

public sealed class ScopedKeyringCustodyTests
{
    [Fact]
    public async Task LocalApplicationManifest_UsesDirectoryScopedKeyringSlotIsolatedFromUserMasterManifest()
    {
        using var home = new TemporaryDirectory();
        var ct = TestContext.Current.CancellationToken;
        var keyring = new RecordingKeyring();

        var masterManifest = BootstrapOptions.ManifestPathFor(Path.Combine(home.Path, "user-home"));
        var masterDir = Path.Combine(home.Path, "master-orders");
        Assert.True(ConfigurationManifestAdmin.SetApplication(masterManifest, "orders", masterDir).IsSuccess);

        var runtimeRoot = Path.Combine(home.Path, "deployed-service");
        var localManifest = BootstrapOptions.ManifestPathFor(runtimeRoot);
        Assert.True(ConfigurationManifestAdmin.SetApplication(localManifest, "orders", "orders-local-data").IsSuccess);

        // 1. User Master Manifest path uses ("nyssa-ai-configuration", "orders")
        var masterServices = new ServiceCollection();
        masterServices.AddSingleton<IKeyring>(keyring);
        masterServices.AddNyssaConfiguration(options =>
        {
            options.ApplicationName = "orders";
            options.Bootstrap.ConfigManifest = masterManifest;
        });

        await using (var masterProvider = masterServices.BuildServiceProvider())
        using (var masterScope = masterProvider.CreateScope())
        {
            var masterConfig = masterScope.ServiceProvider.GetRequiredService<IConfiguration>();
            await masterConfig.SetAsync("database", "password", "master-secret", "aesLocal", ct);
            Assert.Equal("master-secret", await masterConfig.GetAsync("database", "password", ct));
        }

        Assert.True(keyring.Contains(ConfigurationServiceCollectionExtensions.KeyringService, "orders"));
        var masterKeyMaterial = keyring.Get(ConfigurationServiceCollectionExtensions.KeyringService, "orders").Value!;

        // 2. Local Application Manifest path uses ("nyssa-ai-configuration", "orders@local:<16-hex>")
        var localServices = new ServiceCollection();
        localServices.AddSingleton<IKeyring>(keyring);
        localServices.AddNyssaConfiguration(options =>
        {
            options.ApplicationName = "orders";
            options.Bootstrap.RuntimeRoot = runtimeRoot;
        });

        await using (var localProvider = localServices.BuildServiceProvider())
        using (var localScope = localProvider.CreateScope())
        {
            var localConfig = localScope.ServiceProvider.GetRequiredService<IConfiguration>();
            await localConfig.SetAsync("database", "password", "local-secret", "aesLocal", ct);
            Assert.Equal("local-secret", await localConfig.GetAsync("database", "password", ct));
        }

        var expectedLocalKey = ComputeLocalKeyName("orders", localManifest);
        Assert.True(keyring.Contains(ConfigurationServiceCollectionExtensions.KeyringService, expectedLocalKey));
        var localKeyMaterial = keyring.Get(ConfigurationServiceCollectionExtensions.KeyringService, expectedLocalKey).Value!;
        Assert.NotEqual(masterKeyMaterial, localKeyMaterial);
        Assert.Equal(masterKeyMaterial, keyring.Get(ConfigurationServiceCollectionExtensions.KeyringService, "orders").Value);

        // Re-opening master still reads master-secret cleanly.
        await using (var masterVerifyProvider = masterServices.BuildServiceProvider())
        using (var masterVerifyScope = masterVerifyProvider.CreateScope())
        {
            var masterConfig = masterVerifyScope.ServiceProvider.GetRequiredService<IConfiguration>();
            Assert.Equal("master-secret", await masterConfig.GetAsync("database", "password", ct));
        }
    }

    [Fact]
    public async Task SharedNamespace_TwoSameUserApps_SealAndUnsealAesLocalEntriesViaSharedKeyringSlot()
    {
        using var home = new TemporaryDirectory();
        var ct = TestContext.Current.CancellationToken;
        var keyring = new RecordingKeyring();
        var manifestPath = BootstrapOptions.ManifestPathFor(home.Path);

        Assert.True(ConfigurationManifestAdmin.SetApplication(manifestPath, "app-alpha").IsSuccess);
        Assert.True(ConfigurationManifestAdmin.SetApplication(manifestPath, "app-beta").IsSuccess);
        Assert.True(ConfigurationManifestAdmin.ShareNamespace(manifestPath, "common-db", "app-alpha").IsSuccess);
        Assert.True(ConfigurationManifestAdmin.ShareNamespace(manifestPath, "common-db", "app-beta").IsSuccess);

        var alphaServices = new ServiceCollection();
        alphaServices.AddSingleton<IKeyring>(keyring);
        alphaServices.AddNyssaConfiguration(options =>
        {
            options.ApplicationName = "app-alpha";
            options.Bootstrap.ConfigManifest = manifestPath;
        });

        var betaServices = new ServiceCollection();
        betaServices.AddSingleton<IKeyring>(keyring);
        betaServices.AddNyssaConfiguration(options =>
        {
            options.ApplicationName = "app-beta";
            options.Bootstrap.ConfigManifest = manifestPath;
        });

        await using var alphaProvider = alphaServices.BuildServiceProvider();
        await using var betaProvider = betaServices.BuildServiceProvider();

        using (var alphaScope = alphaProvider.CreateScope())
        {
            var alpha = alphaScope.ServiceProvider.GetRequiredService<IConfiguration>();
            await alpha.SetAsync("common-db", "password", "shared-secret-v1", "aesLocal", ct);
            await alpha.SetAsync("private-ns", "token", "alpha-private-secret", "aesLocal", ct);
        }

        // Verify shared keyring slot exists and is distinct from app-alpha's private key.
        Assert.True(keyring.Contains(ConfigurationServiceCollectionExtensions.KeyringService, "_shared/common-db"));
        Assert.True(keyring.Contains(ConfigurationServiceCollectionExtensions.KeyringService, "app-alpha"));
        Assert.NotEqual(
            keyring.Get(ConfigurationServiceCollectionExtensions.KeyringService, "_shared/common-db").Value,
            keyring.Get(ConfigurationServiceCollectionExtensions.KeyringService, "app-alpha").Value);

        // Verify AAD is ("shared/common-db", "password") on the sealed disk entry.
        var sharedFile = Path.Combine(Path.GetDirectoryName(manifestPath)!, "shared", "common-db.json");
        using (var sharedDoc = JsonDocument.Parse(await File.ReadAllTextAsync(sharedFile, ct)))
        {
            var sealedCiphertext = sharedDoc.RootElement.GetProperty("password").GetProperty("value").GetString()!;
            var sharedKeyBytes = Convert.FromBase64String(
                keyring.Get(ConfigurationServiceCollectionExtensions.KeyringService, "_shared/common-db").Value!);
            var cipher = ConfigurationCipherAesGcm.Create(sharedKeyBytes).ThrowIfError();
            Assert.Equal("shared-secret-v1", cipher.Open(sealedCiphertext, "shared/common-db", "password").ThrowIfError());
            Assert.True(cipher.Open(sealedCiphertext, "common-db", "password").IsFailure);
        }

        // Beta unseals alpha's shared secret and rotates it while preserving aesLocal.
        using (var betaScope = betaProvider.CreateScope())
        {
            var beta = betaScope.ServiceProvider.GetRequiredService<IConfiguration>();
            Assert.Equal("shared-secret-v1", await beta.GetAsync("common-db", "password", ct));
            await beta.SetAsync("common-db", "password", "shared-secret-v2", cancellationToken: ct);
        }

        // Alpha reads beta's rotated secret.
        using (var alphaScope2 = alphaProvider.CreateScope())
        {
            var alpha = alphaScope2.ServiceProvider.GetRequiredService<IConfiguration>();
            Assert.Equal("shared-secret-v2", await alpha.GetAsync("common-db", "password", ct));
        }

        // Unlisted private namespace remains isolated to app-alpha.
        using (var betaScope2 = betaProvider.CreateScope())
        {
            var beta = betaScope2.ServiceProvider.GetRequiredService<IConfiguration>();
            var missing = await Assert.ThrowsAsync<ResultException>(() => beta.GetAsync("private-ns", "token", ct).AsTask());
            Assert.Equal(ErrorCategory.NotFound, Assert.Single(missing.Errors).Category);
        }
    }

    private static string ComputeLocalKeyName(string applicationName, string localManifestPath)
    {
        var manifestDir = Path.GetFullPath(Path.GetDirectoryName(localManifestPath)!)
            .Replace('\\', '/')
            .TrimEnd('/');
        if (OperatingSystem.IsWindows())
            manifestDir = manifestDir.ToLowerInvariant();
        var hex16 = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(manifestDir)))[..16];
        return $"{applicationName}@local:{hex16}";
    }

    private sealed class RecordingKeyring : IKeyring
    {
        private readonly Dictionary<string, string> _store = new(StringComparer.Ordinal);

        public bool Contains(string service, string key) => _store.ContainsKey($"{service}/{key}");

        public Result<string?> Get(string service, string key) =>
            Result<string?>.Success(_store.GetValueOrDefault($"{service}/{key}"));

        public Result Set(string service, string key, string secret)
        {
            _store[$"{service}/{key}"] = secret;
            return Result.Success();
        }

        public Result Delete(string service, string key)
        {
            _store.Remove($"{service}/{key}");
            return Result.Success();
        }
    }
}
