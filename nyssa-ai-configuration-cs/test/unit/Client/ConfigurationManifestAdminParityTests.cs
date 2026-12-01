using NyssaAI.Configuration.Client;
using NyssaAI.Configuration.CloudKeyVaults.Bitwarden;
using NyssaAI.Configuration.Contracts;
using NyssaAI.Configuration.Manifest;
using NyssaAI.Configuration.Tests.Support;
using NyssaAI.Results;

namespace NyssaAI.Configuration.Tests.Client;

public sealed class ConfigurationManifestAdminParityTests
{
    [Fact]
    public void SetApplication_ValidatesInputsAndCreatesOrUpdatesApplicationPreservingExistingFields()
    {
        using var home = new TemporaryDirectory();
        var path = ConfigurationManifestReader.DefaultPathFor(home.Path);

        Assert.Equal(ErrorCategory.Validation, ConfigurationManifestAdmin.SetApplication(" ", "orders").Errors[0].Category);
        Assert.Equal(ErrorCategory.Validation, ConfigurationManifestAdmin.SetApplication(path, " ").Errors[0].Category);
        Assert.Equal(ErrorCategory.Validation, ConfigurationManifestAdmin.SetApplication(path, "bad/app").Errors[0].Category);
        Assert.Equal(ErrorCategory.Validation, ConfigurationManifestAdmin.SetApplication(path, "bad\\app").Errors[0].Category);
        Assert.Equal(ErrorCategory.Validation, ConfigurationManifestAdmin.SetApplication(path, "bad\napp").Errors[0].Category);
        Assert.Equal(ErrorCategory.Validation, ConfigurationManifestAdmin.SetApplication(path, "orders", lockTimeoutMs: 0).Errors[0].Category);
        Assert.Equal(ErrorCategory.Validation, ConfigurationManifestAdmin.SetApplication(path, "orders", lockTimeoutMs: -5).Errors[0].Category);

        Assert.True(ConfigurationManifestAdmin.SetApplication(path, "orders", lockTimeoutMs: 2500).IsSuccess);
        var defaultAppDir = Path.GetFullPath(Path.Combine(Path.GetDirectoryName(path)!, "orders"));
        Assert.True(Directory.Exists(defaultAppDir));

        Assert.True(ConfigurationManifestAdmin.ShareNamespace(path, "common-smtp", "orders").IsSuccess);

        // Updating without configurationDirectory or lockTimeoutMs preserves both and SharedNamespaces.
        Assert.True(ConfigurationManifestAdmin.SetApplication(path, "orders").IsSuccess);
        var snapshot = ConfigurationManifestAdmin.ReadManifest(path);
        Assert.True(snapshot.IsSuccess);
        var app = Assert.Single(snapshot.Value.Applications);
        Assert.Equal(defaultAppDir, app.ConfigurationDirectory);
        Assert.Equal(2500, app.LockTimeoutMs);
        Assert.Equal(["common-smtp"], app.SharedNamespaces);

        // Updating explicit configurationDirectory and lockTimeoutMs preserves SharedNamespaces.
        Assert.True(ConfigurationManifestAdmin.SetApplication(path, "orders", "custom/orders", 5000).IsSuccess);
        var updatedSnapshot = ConfigurationManifestAdmin.ReadManifest(path);
        var updatedApp = Assert.Single(updatedSnapshot.Value.Applications);
        Assert.Equal(Path.GetFullPath(Path.Combine(Path.GetDirectoryName(path)!, "custom/orders")), updatedApp.ConfigurationDirectory);
        Assert.True(Directory.Exists(updatedApp.ConfigurationDirectory));
        Assert.Equal(5000, updatedApp.LockTimeoutMs);
        Assert.Equal(["common-smtp"], updatedApp.SharedNamespaces);
    }

    [Fact]
    public void RemoveApplication_PrunesUnreferencedSharedNamespacesWithoutDeletingFilesOnDisk()
    {
        using var home = new TemporaryDirectory();
        var path = ConfigurationManifestReader.DefaultPathFor(home.Path);

        Assert.Equal(ErrorCategory.NotFound, ConfigurationManifestAdmin.RemoveApplication(path, "orders").Errors[0].Category);

        Assert.True(ConfigurationManifestAdmin.SetApplication(path, "orders").IsSuccess);
        Assert.True(ConfigurationManifestAdmin.SetApplication(path, "billing").IsSuccess);
        Assert.Equal(ErrorCategory.NotFound, ConfigurationManifestAdmin.RemoveApplication(path, "missing").Errors[0].Category);

        Assert.True(ConfigurationManifestAdmin.ShareNamespace(path, "shared-both", "orders").IsSuccess);
        Assert.True(ConfigurationManifestAdmin.ShareNamespace(path, "shared-both", "billing").IsSuccess);
        Assert.True(ConfigurationManifestAdmin.ShareNamespace(path, "orders-only", "orders").IsSuccess);

        var manifestDir = Path.GetDirectoryName(path)!;
        var ordersOnlyFile = Path.Combine(manifestDir, "shared", "orders-only.json");
        File.WriteAllText(ordersOnlyFile, """{"entries":{}}""");

        Assert.True(ConfigurationManifestAdmin.RemoveApplication(path, "orders").IsSuccess);

        var snapshot = ConfigurationManifestAdmin.ReadManifest(path);
        Assert.True(snapshot.IsSuccess);
        Assert.Equal("billing", Assert.Single(snapshot.Value.Applications).Name);
        Assert.True(snapshot.Value.NamespaceRegistry.ContainsKey("shared-both"));
        Assert.False(snapshot.Value.NamespaceRegistry.ContainsKey("orders-only"));
        Assert.True(File.Exists(ordersOnlyFile));
    }

    [Fact]
    public void ShareAndUnshareNamespace_MigratesSourceFilePreservesPermissionsAndGarbageCollectsRegistry()
    {
        using var home = new TemporaryDirectory();
        var path = ConfigurationManifestReader.DefaultPathFor(home.Path);

        Assert.True(ConfigurationManifestAdmin.SetApplication(path, "orders").IsSuccess);
        Assert.True(ConfigurationManifestAdmin.SetApplication(path, "billing").IsSuccess);

        Assert.Equal(ErrorCategory.Validation, ConfigurationManifestAdmin.ShareNamespace(path, "../invalid", "orders").Errors[0].Category);
        Assert.Equal(ErrorCategory.NotFound, ConfigurationManifestAdmin.ShareNamespace(path, "smtp", "unknown-app").Errors[0].Category);
        Assert.Equal(ErrorCategory.NotFound, ConfigurationManifestAdmin.ShareNamespace(path, "smtp", "billing", "unknown-source").Errors[0].Category);

        var manifestDir = Path.GetDirectoryName(path)!;
        var sourceFile = Path.Combine(manifestDir, "orders", "smtp.json");
        const string payload = """{"host":{"value":"smtp.internal"}}""";
        File.WriteAllText(sourceFile, payload);

        var shared = ConfigurationManifestAdmin.ShareNamespace(path, "smtp", "billing", sourceApplicationName: "orders");
        Assert.True(shared.IsSuccess, shared.ToString());

        var sharedFile = Path.Combine(manifestDir, "shared", "smtp.json");
        Assert.False(File.Exists(sourceFile));
        Assert.True(File.Exists(sharedFile));
        Assert.Equal(payload, File.ReadAllText(sharedFile));
        if (!OperatingSystem.IsWindows())
            Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(sharedFile));

        var afterShare = ConfigurationManifestAdmin.ReadManifest(path).Value;
        Assert.Equal("shared/smtp.json", afterShare.NamespaceRegistry["smtp"]);
        Assert.All(afterShare.Applications, app => Assert.Contains("smtp", app.SharedNamespaces));

        // Unsharing from orders keeps registry entry because billing still references smtp.
        Assert.True(ConfigurationManifestAdmin.UnshareNamespace(path, "smtp", "orders").IsSuccess);
        Assert.True(ConfigurationManifestAdmin.UnshareNamespace(path, "smtp", "orders").IsSuccess); // idempotent
        Assert.True(ConfigurationManifestAdmin.ReadManifest(path).Value.NamespaceRegistry.ContainsKey("smtp"));

        // Unsharing from the last application removes the namespaceRegistry entry while keeping the file on disk.
        Assert.True(ConfigurationManifestAdmin.UnshareNamespace(path, "smtp", "billing").IsSuccess);
        Assert.False(ConfigurationManifestAdmin.ReadManifest(path).Value.NamespaceRegistry.ContainsKey("smtp"));
        Assert.True(File.Exists(sharedFile));
    }

    [Fact]
    public async Task ScanVaultAsync_UnsealsManifestVaultAndListsOrderedMetadataWithoutExposingSecrets()
    {
        using var home = new TemporaryDirectory();
        var path = ConfigurationManifestReader.DefaultPathFor(home.Path);
        var keyring = new FakeTestKeyring();
        var ct = TestContext.Current.CancellationToken;

        var missingManifest = await ConfigurationManifestAdmin.ScanVaultAsync(path, "bws-prod", keyring, cancellationToken: ct);
        Assert.Equal(ErrorCategory.NotFound, missingManifest.Errors[0].Category);

        ConfigurationServiceCollectionExtensions.SetManifestKeyVault(
            path,
            new VaultOptions
            {
                Name = "bws-prod",
                Kind = "bitwarden-secrets",
                Settings = { ["projectId"] = "proj-default" },
                Secrets = { ["accessToken"] = "super-secret-bws-token" },
            },
            keyring);

        var missingVault = await ConfigurationManifestAdmin.ScanVaultAsync(path, "missing", keyring, cancellationToken: ct);
        Assert.Equal(ErrorCategory.NotFound, missingVault.Errors[0].Category);

        string? observedToken = null;
        var factories = new Dictionary<string, ICloudKeyVaultFactory>(StringComparer.Ordinal)
        {
            ["bitwarden-secrets"] = new CloudKeyVaultFactoryBitwarden(
                runner: (_, args, env, _) =>
                {
                    observedToken = env[CloudKeyVaultBitwarden.AccessTokenEnvironmentVariable];
                    Assert.Equal(["secret", "list", "proj-default", "--output", "json"], args);
                    return ValueTask.FromResult(Result<string>.Success(
                        """
                        [
                          {"id":"id-2","key":"zeta/key","projectId":"proj-explicit","value":"DO-NOT-EXPOSE-1"},
                          {"id":"id-1","key":"alpha/key","value":"DO-NOT-EXPOSE-2"}
                        ]
                        """));
                }),
        };

        var scanned = await ConfigurationManifestAdmin.ScanVaultAsync(path, "bws-prod", keyring, factories, ct);
        Assert.True(scanned.IsSuccess, scanned.ToString());
        Assert.Equal("super-secret-bws-token", observedToken);
        Assert.Equal(
            [
                new VaultSecretMetadata { Id = "id-1", Key = "alpha/key", ProjectId = "proj-default" },
                new VaultSecretMetadata { Id = "id-2", Key = "zeta/key", ProjectId = "proj-explicit" },
            ],
            scanned.Value);
    }

    [Fact]
    public async Task RenameVaultSecretAsync_AndDeleteVaultSecretAsync_UnsealManifestVaultAndInvokeVaultOperations()
    {
        using var home = new TemporaryDirectory();
        var path = ConfigurationManifestReader.DefaultPathFor(home.Path);
        var keyring = new FakeTestKeyring();
        var ct = TestContext.Current.CancellationToken;

        var missingManifestRename = await ConfigurationManifestAdmin.RenameVaultSecretAsync(
            path,
            "bws-prod",
            "id-1",
            "new/key",
            keyring,
            cancellationToken: ct);
        Assert.Equal(ErrorCategory.NotFound, missingManifestRename.Errors[0].Category);

        var missingManifestDelete = await ConfigurationManifestAdmin.DeleteVaultSecretAsync(
            path,
            "bws-prod",
            "id-1",
            keyring,
            cancellationToken: ct);
        Assert.Equal(ErrorCategory.NotFound, missingManifestDelete.Errors[0].Category);

        ConfigurationServiceCollectionExtensions.SetManifestKeyVault(
            path,
            new VaultOptions
            {
                Name = "bws-prod",
                Kind = "bitwarden-secrets",
                Settings = { ["projectId"] = "proj-default" },
                Secrets = { ["accessToken"] = "super-secret-bws-token" },
            },
            keyring);

        var missingVaultRename = await ConfigurationManifestAdmin.RenameVaultSecretAsync(
            path,
            "missing",
            "id-1",
            "new/key",
            keyring,
            cancellationToken: ct);
        Assert.Equal(ErrorCategory.NotFound, missingVaultRename.Errors[0].Category);

        var recordedCalls = new List<(IReadOnlyList<string> Args, string Token)>();
        var factories = new Dictionary<string, ICloudKeyVaultFactory>(StringComparer.Ordinal)
        {
            ["bitwarden-secrets"] = new CloudKeyVaultFactoryBitwarden(
                runner: (_, args, env, _) =>
                {
                    recordedCalls.Add((args, env[CloudKeyVaultBitwarden.AccessTokenEnvironmentVariable]));
                    return ValueTask.FromResult(Result<string>.Success(string.Empty));
                }),
        };

        var renamed = await ConfigurationManifestAdmin.RenameVaultSecretAsync(
            path,
            "bws-prod",
            "  id-1  ",
            "  alpha/renamed  ",
            keyring,
            factories,
            ct);
        Assert.True(renamed.IsSuccess, renamed.ToString());

        var deleted = await ConfigurationManifestAdmin.DeleteVaultSecretAsync(
            path,
            "bws-prod",
            "  id-2  ",
            keyring,
            factories,
            ct);
        Assert.True(deleted.IsSuccess, deleted.ToString());
        Assert.False(deleted.Value.RemoteValueRemains);

        Assert.Equal(2, recordedCalls.Count);
        Assert.Equal("super-secret-bws-token", recordedCalls[0].Token);
        Assert.Equal(["secret", "edit", "--key", "alpha/renamed", "--output", "none", "id-1"], recordedCalls[0].Args);
        Assert.Equal("super-secret-bws-token", recordedCalls[1].Token);
        Assert.Equal(["secret", "delete", "id-2"], recordedCalls[1].Args);

        var invalidRename = await ConfigurationManifestAdmin.RenameVaultSecretAsync(
            path,
            "bws-prod",
            " ",
            "alpha/renamed",
            keyring,
            factories,
            ct);
        Assert.Equal(ErrorCategory.Validation, invalidRename.Errors[0].Category);
    }

    [Fact]
    public void CheckHealth_ReportsAbsentHealthyAndPermissiveOrMalformedManifests()
    {
        using var home = new TemporaryDirectory();
        var path = ConfigurationManifestReader.DefaultPathFor(home.Path);

        Assert.Equal(ErrorCategory.Validation, ConfigurationManifestAdmin.CheckHealth(" ").Errors[0].Category);

        var absent = ConfigurationManifestAdmin.CheckHealth(path).Value;
        Assert.False(absent.Exists);
        Assert.False(absent.IsPrivateFile);
        Assert.Equal(0, absent.ApplicationCount);
        Assert.Empty(absent.Issues);

        var keyring = new FakeTestKeyring();
        Assert.True(ConfigurationManifestAdmin.SetApplication(path, "orders").IsSuccess);
        Assert.True(ConfigurationManifestAdmin.ShareNamespace(path, "common", "orders").IsSuccess);
        ConfigurationServiceCollectionExtensions.SetManifestKeyVault(
            path,
            new VaultOptions { Name = "v1", Kind = "bitwarden-secrets" },
            keyring);

        var healthy = ConfigurationManifestAdmin.CheckHealth(path).Value;
        Assert.True(healthy.Exists);
        Assert.True(healthy.IsPrivateFile);
        Assert.Equal(1, healthy.ApplicationCount);
        Assert.Equal(1, healthy.VaultCount);
        Assert.Equal(1, healthy.SharedNamespaceCount);
        Assert.Empty(healthy.Issues);

        if (!OperatingSystem.IsWindows())
        {
            File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.OtherRead);
            var permissive = ConfigurationManifestAdmin.CheckHealth(path).Value;
            Assert.True(permissive.Exists);
            Assert.False(permissive.IsPrivateFile);
            Assert.Equal(1, permissive.ApplicationCount);
            Assert.NotEmpty(permissive.Issues);
        }

        File.WriteAllText(path, "{ invalid json");
        var malformed = ConfigurationManifestAdmin.CheckHealth(path).Value;
        Assert.True(malformed.Exists);
        Assert.NotEmpty(malformed.Issues);
    }

    private sealed class FakeTestKeyring : IKeyring
    {
        private readonly Dictionary<string, string> _store = new(StringComparer.Ordinal);
        public Result<string?> Get(string service, string key) => Result<string?>.Success(_store.GetValueOrDefault($"{service}/{key}"));
        public Result Set(string service, string key, string secret) { _store[$"{service}/{key}"] = secret; return Result.Success(); }
        public Result Delete(string service, string key) { _store.Remove($"{service}/{key}"); return Result.Success(); }
    }
}
