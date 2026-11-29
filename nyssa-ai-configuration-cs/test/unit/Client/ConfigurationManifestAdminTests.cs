using Microsoft.Extensions.DependencyInjection;
using NyssaAI.Configuration.Client;
using NyssaAI.Configuration.Manifest;
using NyssaAI.Configuration.Tests.Support;
using NyssaAI.Results;

namespace NyssaAI.Configuration.Tests.Client;

public sealed class ConfigurationManifestAdminTests
{
    [Fact]
    public void ReadManifest_WhenAbsent_ReturnsEmptySnapshot()
    {
        using var home = new TemporaryDirectory();
        var path = ConfigurationManifestReader.DefaultPathFor(home.Path);

        var snapshot = ConfigurationManifestAdmin.ReadManifest(path);

        Assert.True(snapshot.IsSuccess, snapshot.ToString());
        Assert.Empty(snapshot.Value.Applications);
        Assert.Empty(snapshot.Value.KeyVaults);
        Assert.Empty(snapshot.Value.NamespaceRegistry);
    }

    [Fact]
    public void ReadManifest_WhenPopulated_ReturnsAppsVaultSecretNamesAndRegistryWithoutUnsealing()
    {
        using var home = new TemporaryDirectory();
        var path = ConfigurationManifestReader.DefaultPathFor(home.Path);
        var keyring = new FakeTestKeyring();

        Assert.True(ConfigurationManifestWriter.SetConfigurationDirectory(path, "orders", "apps/orders").IsSuccess);
        ConfigurationServiceCollectionExtensions.SetManifestKeyVault(
            path,
            new VaultOptions
            {
                Name = "bws-prod",
                Kind = "bitwarden",
                Endpoint = new Uri("https://vault.example.test"),
                Credential = "oauth/bws",
                CacheTTLSeconds = 30,
                Secrets = { ["accessToken"] = "secret-token-never-exposed" },
            },
            keyring);
        Assert.True(ConfigurationManifestAdmin.RegisterSharedNamespace(path, "common-smtp", "shared/common-smtp.json").IsSuccess);
        Assert.True(ConfigurationManifestAdmin.AttachSharedNamespace(path, "orders", "common-smtp").IsSuccess);

        var snapshot = ConfigurationManifestAdmin.ReadManifest(path);

        Assert.True(snapshot.IsSuccess, snapshot.ToString());
        var app = Assert.Single(snapshot.Value.Applications);
        Assert.Equal("orders", app.Name);
        Assert.Equal(Path.GetFullPath(Path.Combine(Path.GetDirectoryName(path)!, "apps/orders")), app.ConfigurationDirectory);
        Assert.Equal(["common-smtp"], app.SharedNamespaces);

        var vault = Assert.Single(snapshot.Value.KeyVaults);
        Assert.Equal("bws-prod", vault.Name);
        Assert.Equal("bitwarden", vault.Kind);
        Assert.Equal(["accessToken"], vault.SecretKeyNames);

        Assert.Equal("shared/common-smtp.json", snapshot.Value.NamespaceRegistry["common-smtp"]);
    }

    [Fact]
    public void RegisterAndAttachSharedNamespace_ValidatesErrorsAndPreservesAcrossVaultUpdates()
    {
        using var home = new TemporaryDirectory();
        var path = ConfigurationManifestReader.DefaultPathFor(home.Path);
        var keyring = new FakeTestKeyring();

        Assert.Equal(ErrorCategory.Validation, ConfigurationManifestAdmin.RegisterSharedNamespace(path, "../bad", "shared/x.json").Errors[0].Category);
        Assert.Equal(ErrorCategory.Validation, ConfigurationManifestAdmin.RegisterSharedNamespace(path, "good", path).Errors[0].Category);

        Assert.True(ConfigurationManifestWriter.SetConfigurationDirectory(path, "orders", "apps/orders").IsSuccess);
        Assert.Equal(ErrorCategory.NotFound, ConfigurationManifestAdmin.AttachSharedNamespace(path, "orders", "missing-ns").Errors[0].Category);
        Assert.True(ConfigurationManifestAdmin.RegisterSharedNamespace(path, "common-smtp", "shared/common-smtp.json").IsSuccess);
        Assert.Equal(ErrorCategory.NotFound, ConfigurationManifestAdmin.AttachSharedNamespace(path, "missing-app", "common-smtp").Errors[0].Category);

        Assert.True(ConfigurationManifestAdmin.AttachSharedNamespace(path, "orders", "common-smtp").IsSuccess);
        Assert.True(ConfigurationManifestAdmin.AttachSharedNamespace(path, "orders", "common-smtp").IsSuccess);

        ConfigurationServiceCollectionExtensions.SetManifestKeyVault(
            path,
            new VaultOptions { Name = "v1", Kind = "bitwarden" },
            keyring);

        var snapshot = ConfigurationManifestAdmin.ReadManifest(path);
        Assert.True(snapshot.IsSuccess);
        Assert.Equal("shared/common-smtp.json", snapshot.Value.NamespaceRegistry["common-smtp"]);
        Assert.Equal(["common-smtp"], snapshot.Value.Applications.Single().SharedNamespaces);
    }

    [Fact]
    public void ListApplicationNamespaces_ReturnsOwnedAndSharedNamespaces()
    {
        using var home = new TemporaryDirectory();
        var path = ConfigurationManifestReader.DefaultPathFor(home.Path);
        var appDir = Path.Combine(home.Path, ".nyssa-ai", "apps", "orders");
        Directory.CreateDirectory(appDir);
        File.WriteAllText(Path.Combine(appDir, "database.json"), "{}");
        File.WriteAllText(Path.Combine(appDir, ".ignored.json"), "{}");

        Assert.True(ConfigurationManifestWriter.SetConfigurationDirectory(path, "orders", "apps/orders").IsSuccess);
        Assert.True(ConfigurationManifestAdmin.RegisterSharedNamespace(path, "common-smtp", "shared/common-smtp.json").IsSuccess);
        Assert.True(ConfigurationManifestAdmin.RegisterSharedNamespace(path, "common-db", "shared/common-db.json").IsSuccess);
        Assert.True(ConfigurationManifestAdmin.AttachSharedNamespace(path, "orders", "common-smtp").IsSuccess);
        Assert.True(ConfigurationManifestAdmin.AttachSharedNamespace(path, "orders", "common-db").IsSuccess);

        var sharedDir = Path.Combine(home.Path, ".nyssa-ai", "shared");
        Directory.CreateDirectory(sharedDir);
        File.WriteAllText(Path.Combine(sharedDir, "common-smtp.json"), "{}");

        var list = ConfigurationManifestAdmin.ListApplicationNamespaces(path, "orders");

        Assert.True(list.IsSuccess, list.ToString());
        Assert.Equal(3, list.Value.Count);
        Assert.Equal(new ManifestNamespaceInfo { Namespace = "common-db", IsShared = true, ExistsOnDisk = false }, list.Value[0]);
        Assert.Equal(new ManifestNamespaceInfo { Namespace = "common-smtp", IsShared = true, ExistsOnDisk = true }, list.Value[1]);
        Assert.Equal(new ManifestNamespaceInfo { Namespace = "database", IsShared = false, ExistsOnDisk = true }, list.Value[2]);

        var missingApp = ConfigurationManifestAdmin.ListApplicationNamespaces(path, "missing");
        Assert.Equal(ErrorCategory.NotFound, missingApp.Errors[0].Category);
    }

    [Fact]
    public void AutoProvisionApplicationFalse_DoesNotCreateMissingApplicationSection()
    {
        using var home = new TemporaryDirectory();
        var path = ConfigurationManifestReader.DefaultPathFor(home.Path);
        var services = new ServiceCollection();
        services.AddSingleton<Contracts.IKeyring>(new FakeTestKeyring());
        services.AddNyssaConfiguration(options =>
        {
            options.ApplicationName = "unregistered-app";
            options.ConfigDirectory = Path.Combine(home.Path, "unregistered");
            options.Bootstrap.ConfigManifest = path;
            options.Bootstrap.AutoProvisionApplication = false;
        });

        using var provider = services.BuildServiceProvider();
        using var scope = provider.CreateScope();

        Assert.Throws<InvalidOperationException>(() => scope.ServiceProvider.GetRequiredService<IConfiguration>());
        Assert.False(File.Exists(path));
    }

    private sealed class FakeTestKeyring : Contracts.IKeyring
    {
        private readonly Dictionary<string, string> _store = new(StringComparer.Ordinal);
        public Result<string?> Get(string service, string key) => Result<string?>.Success(_store.GetValueOrDefault($"{service}/{key}"));
        public Result Set(string service, string key, string secret) { _store[$"{service}/{key}"] = secret; return Result.Success(); }
        public Result Delete(string service, string key) { _store.Remove($"{service}/{key}"); return Result.Success(); }
    }
}
