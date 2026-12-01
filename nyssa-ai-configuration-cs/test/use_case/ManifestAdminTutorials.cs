using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using NyssaAI.Configuration.Client;
using NyssaAI.Configuration.CloudKeyVaults.Bitwarden;
using NyssaAI.Configuration.Contracts;
using NyssaAI.Configuration.UseCaseTests.fixtures;
using NyssaAI.Results;
using Xunit;

namespace NyssaAI.Configuration.UseCaseTests;

/// <summary>
/// Exercises manifest-admin inspection, application CRUD, path-free shared-namespace promotion,
/// vault metadata scanning, manifest health checks, and entry metadata enumeration.
/// </summary>
public sealed class ManifestAdminTutorials : IClassFixture<WorkstationFactory>
{
    private readonly WorkstationFactory _hostFactory;

    /// <summary>Initializes a new <see cref="ManifestAdminTutorials"/>.</summary>
    public ManifestAdminTutorials(WorkstationFactory hostFactory) => _hostFactory = hostFactory;

    [Fact]
    public async Task ManifestAdmin_RegistersAttachesAndInspectsMetadataWithoutDecryptingAsync()
    {
        using var workstation = _hostFactory.CreateBlankWorkstation();
        var ct = TestContext.Current.CancellationToken;
        var manifestPath = Path.Combine(workstation.Home, ".nyssa-ai", "admin-manifest.json");
        var appDir = Path.Combine(workstation.Home, ".nyssa-ai", "orders");

        var services = workstation.CreateServices();
        services.AddNyssaConfiguration(options =>
        {
            options.ApplicationName = "orders";
            options.ConfigDirectory = appDir;
            options.Bootstrap.ConfigManifest = manifestPath;
        });
        workstation.StartApplication(services);

        var config = workstation.Host.GetRequiredService<IConfiguration>();
        await config.SetAsync("database", "host", "localhost", cancellationToken: ct);
        await config.SetAsync("database", "password", "super-secret", "aesLocal", ct);

        Assert.True(ConfigurationManifestAdmin.RegisterSharedNamespace(manifestPath, "common-smtp", "shared/common-smtp.json").IsSuccess);
        Assert.True(ConfigurationManifestAdmin.AttachSharedNamespace(manifestPath, "orders", "common-smtp").IsSuccess);

        var snapshot = ConfigurationManifestAdmin.ReadManifest(manifestPath);
        Assert.True(snapshot.IsSuccess);
        var app = Assert.Single(snapshot.Value.Applications);
        Assert.Equal("orders", app.Name);
        Assert.Empty(snapshot.Value.KeyVaults);

        var namespaces = ConfigurationManifestAdmin.ListApplicationNamespaces(manifestPath, "orders");
        Assert.True(namespaces.IsSuccess);
        Assert.Contains(namespaces.Value, ns => ns.Namespace == "database" && !ns.IsShared && ns.ExistsOnDisk);
        Assert.Contains(namespaces.Value, ns => ns.Namespace == "common-smtp" && ns.IsShared && !ns.ExistsOnDisk);

        var metadata = await config.ListEntryMetadataAsync("database", ct);
        Assert.Equal(2, metadata.Count);
        Assert.Equal("host", metadata[0].Key);
        Assert.Equal("plaintext", metadata[0].Provider);
        Assert.False(metadata[0].IsSecret);
        Assert.Equal("password", metadata[1].Key);
        Assert.Equal("aesLocal", metadata[1].Provider);
        Assert.True(metadata[1].IsSecret);
    }

    [Fact]
    public async Task ManifestAdmin_ApplicationCrudPathFreeSharingHealthAndVaultScanAsync()
    {
        using var workstation = _hostFactory.CreateBlankWorkstation();
        var ct = TestContext.Current.CancellationToken;
        var manifestPath = Path.Combine(workstation.Home, ".nyssa-ai", "parity-manifest.json");

        Assert.True(ConfigurationManifestAdmin.SetApplication(manifestPath, "orders", lockTimeoutMs: 4000).IsSuccess);
        Assert.True(ConfigurationManifestAdmin.SetApplication(manifestPath, "billing").IsSuccess);

        var ordersSmtp = Path.Combine(workstation.Home, ".nyssa-ai", "orders", "smtp.json");
        await File.WriteAllTextAsync(ordersSmtp, """{"host":{"value":"smtp.nyssa.internal"}}""", ct);

        Assert.True(ConfigurationManifestAdmin.ShareNamespace(
            manifestPath,
            "smtp",
            "billing",
            sourceApplicationName: "orders").IsSuccess);

        var sharedSmtp = Path.Combine(workstation.Home, ".nyssa-ai", "shared", "smtp.json");
        Assert.False(File.Exists(ordersSmtp));
        Assert.True(File.Exists(sharedSmtp));

        ConfigurationServiceCollectionExtensions.SetManifestKeyVault(
            manifestPath,
            new VaultOptions
            {
                Name = "bws-prod",
                Kind = "bitwarden-secrets",
                Settings = { ["projectId"] = "proj-1" },
                Secrets = { ["accessToken"] = "bws-token-1" },
            },
            workstation.Keyring);

        ManifestHealthReport health = ConfigurationManifestAdmin.CheckHealth(manifestPath).ThrowIfError();
        Assert.True(health.Exists);
        Assert.True(health.IsPrivateFile);
        Assert.Equal(2, health.ApplicationCount);
        Assert.Equal(1, health.VaultCount);
        Assert.Equal(1, health.SharedNamespaceCount);
        Assert.Empty(health.Issues);

        var factories = new Dictionary<string, ICloudKeyVaultFactory>(StringComparer.Ordinal)
        {
            ["bitwarden-secrets"] = new CloudKeyVaultFactoryBitwarden(
                runner: (_, _, _, _) => ValueTask.FromResult(Result<string>.Success(
                    JsonSerializer.Serialize(new[]
                    {
                        new { id = "sec-2", key = "payments/key", projectId = "proj-1", value = "hidden" },
                        new { id = "sec-1", key = "auth/secret", projectId = "proj-1", value = "hidden" },
                    })))),
        };

        IReadOnlyList<VaultSecretMetadata> secrets = (await ConfigurationManifestAdmin.ScanVaultAsync(
            manifestPath,
            "bws-prod",
            workstation.Keyring,
            factories,
            ct)).ThrowIfError();
        Assert.Equal(2, secrets.Count);
        Assert.Equal("auth/secret", secrets[0].Key);
        Assert.Equal("payments/key", secrets[1].Key);

        Assert.True(ConfigurationManifestAdmin.UnshareNamespace(manifestPath, "smtp", "orders").IsSuccess);
        Assert.True(ConfigurationManifestAdmin.RemoveApplication(manifestPath, "billing").IsSuccess);
        Assert.Empty(ConfigurationManifestAdmin.ReadManifest(manifestPath).ThrowIfError().NamespaceRegistry);
        Assert.True(File.Exists(sharedSmtp));
    }
}
