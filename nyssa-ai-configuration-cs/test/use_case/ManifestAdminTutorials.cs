using Microsoft.Extensions.DependencyInjection;
using NyssaAI.Configuration.Client;
using NyssaAI.Configuration.UseCaseTests.fixtures;
using Xunit;

namespace NyssaAI.Configuration.UseCaseTests;

/// <summary>
/// Exercises manifest-admin inspection, shared-namespace registration/attachment, and entry
/// metadata enumeration without decrypting secret payloads.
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
}
