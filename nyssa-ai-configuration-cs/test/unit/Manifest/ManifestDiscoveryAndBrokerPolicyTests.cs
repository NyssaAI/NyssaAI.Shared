using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using NyssaAI.Configuration.Client;
using NyssaAI.Configuration.Contracts;
using NyssaAI.Configuration.FileSecurity;
using NyssaAI.Configuration.Manifest;
using NyssaAI.Configuration.Tests.Support;
using NyssaAI.Results;

namespace NyssaAI.Configuration.Tests.Manifest;

public sealed class ManifestDiscoveryAndBrokerPolicyTests
{
    [Fact]
    public void ResolveEffectiveManifestPath_ExplicitConfigManifestPinWins_OverLocalApplicationManifest()
    {
        using var home = new TemporaryDirectory();
        var runtimeRoot = Path.Combine(home.Path, "runtime");
        var localManifest = BootstrapOptions.ManifestPathFor(runtimeRoot);
        WritePrivateManifest(localManifest, """{ "version": 1, "applications": {} }""");
        var explicitManifest = Path.Combine(home.Path, "explicit", "config-manifest.json");

        var bootstrap = new BootstrapOptions
        {
            RuntimeRoot = runtimeRoot,
            ConfigManifest = explicitManifest,
            BypassBroker = true,
        };

        var resolved = BootstrapOptions.ResolveEffectiveManifestPath(bootstrap, out var isLocalManifest);

        Assert.Equal(Path.GetFullPath(explicitManifest), Path.GetFullPath(resolved));
        Assert.False(isLocalManifest);
    }

    [Fact]
    public void ResolveEffectiveManifestPath_ExplicitDefaultManifestPinWins_OverLocalApplicationManifest()
    {
        using var home = new TemporaryDirectory();
        var runtimeRoot = Path.Combine(home.Path, "runtime");
        var localManifest = BootstrapOptions.ManifestPathFor(runtimeRoot);
        WritePrivateManifest(localManifest, """{ "version": 1, "applications": {} }""");

        var bootstrap = new BootstrapOptions
        {
            RuntimeRoot = runtimeRoot,
            ConfigManifest = BootstrapOptions.DefaultConfigManifest,
        };

        var resolved = BootstrapOptions.ResolveEffectiveManifestPath(bootstrap, out var isLocalManifest);

        Assert.Equal(BootstrapOptions.DefaultConfigManifest, resolved);
        Assert.False(isLocalManifest);
    }

    [Fact]
    public void ResolveEffectiveManifestPath_AllowLocalManifestDiscoveryFalse_SkipsLocalAndUsesDefault()
    {
        using var home = new TemporaryDirectory();
        var runtimeRoot = Path.Combine(home.Path, "runtime");
        var localManifest = BootstrapOptions.ManifestPathFor(runtimeRoot);
        WritePrivateManifest(localManifest, """{ "version": 1, "applications": {} }""");

        var bootstrap = new BootstrapOptions
        {
            RuntimeRoot = runtimeRoot,
            AllowLocalManifestDiscovery = false,
        };

        var resolved = BootstrapOptions.ResolveEffectiveManifestPath(bootstrap, out var isLocalManifest);

        Assert.Equal(BootstrapOptions.DefaultConfigManifest, resolved);
        Assert.False(isLocalManifest);
    }

    [Fact]
    public void ResolveEffectiveManifestPath_LocalManifestPresent_WinsAndSetsIsLocalManifestTrue()
    {
        using var home = new TemporaryDirectory();
        var runtimeRoot = Path.Combine(home.Path, "runtime");
        var localManifest = BootstrapOptions.ManifestPathFor(runtimeRoot);
        WritePrivateManifest(localManifest, """{ "version": 1, "applications": {} }""");

        var bootstrap = new BootstrapOptions
        {
            RuntimeRoot = runtimeRoot,
        };

        var resolved = BootstrapOptions.ResolveEffectiveManifestPath(bootstrap, out var isLocalManifest);

        Assert.Equal(Path.GetFullPath(localManifest), Path.GetFullPath(resolved));
        Assert.True(isLocalManifest);
    }

    [Fact]
    public void ResolveEffectiveManifestPath_LocalManifestAbsent_FallsBackToDefaultConfigManifest()
    {
        using var home = new TemporaryDirectory();
        var runtimeRoot = Path.Combine(home.Path, "runtime");
        Directory.CreateDirectory(runtimeRoot);

        var bootstrap = new BootstrapOptions
        {
            RuntimeRoot = runtimeRoot,
        };

        var resolved = BootstrapOptions.ResolveEffectiveManifestPath(bootstrap, out var isLocalManifest);

        Assert.Equal(BootstrapOptions.DefaultConfigManifest, resolved);
        Assert.False(isLocalManifest);
    }

    [Fact]
    public void ReadManifestAndReadApplication_EvaluateBrokerTruthTableAndMakeDirectoryOptionalWhenBrokerEnabled()
    {
        using var home = new TemporaryDirectory();
        var manifestPath = BootstrapOptions.ManifestPathFor(home.Path);
        WritePrivateManifest(
            manifestPath,
            """
            {
              "version": 1,
              "broker": {
                "isEnabled": true,
                "endpoint": "nyssa-config-custom"
              },
              "applications": {
                "inherited-broker-app": {},
                "explicit-opt-out": {
                  "useBroker": false,
                  "configurationDirectory": "local-opt-out"
                },
                "explicit-opt-out-no-dir": {
                  "useBroker": false
                },
                "explicit-opt-in": {
                  "useBroker": true
                }
              }
            }
            """);

        var snapshotResult = ConfigurationManifestAdmin.ReadManifest(manifestPath);
        Assert.True(snapshotResult.IsSuccess, snapshotResult.ToString());
        var snapshot = snapshotResult.Value;
        Assert.True(snapshot.Broker.IsEnabled);
        Assert.Equal("nyssa-config-custom", snapshot.Broker.Endpoint);

        var inherited = snapshot.Applications.Single(app => app.Name == "inherited-broker-app");
        Assert.Null(inherited.UseBroker);
        Assert.True(inherited.EffectiveUseBroker);
        Assert.Equal(string.Empty, inherited.ConfigurationDirectory);

        var optOut = snapshot.Applications.Single(app => app.Name == "explicit-opt-out");
        Assert.False(optOut.UseBroker);
        Assert.False(optOut.EffectiveUseBroker);

        var optIn = snapshot.Applications.Single(app => app.Name == "explicit-opt-in");
        Assert.True(optIn.UseBroker);
        Assert.True(optIn.EffectiveUseBroker);

        var readInherited = ConfigurationManifestReader.ReadApplication(manifestPath, "inherited-broker-app");
        Assert.True(readInherited.IsSuccess, readInherited.ToString());
        Assert.True(readInherited.Value.EffectiveUseBroker);
        Assert.Equal("nyssa-config-custom", readInherited.Value.BrokerEndpoint);

        var readOptOut = ConfigurationManifestReader.ReadApplication(manifestPath, "explicit-opt-out");
        Assert.True(readOptOut.IsSuccess, readOptOut.ToString());
        Assert.False(readOptOut.Value.EffectiveUseBroker);

        var readOptOutMissingDir = ConfigurationManifestReader.ReadApplication(manifestPath, "explicit-opt-out-no-dir");
        Assert.True(readOptOutMissingDir.IsFailure);
        Assert.Equal(ErrorCategory.NotFound, Assert.Single(readOptOutMissingDir.Errors).Category);
    }

    [Fact]
    public void ReadManifestAndReadApplication_WhenGlobalBrokerDisabled_AllowsPerAppUseBrokerTrue()
    {
        using var home = new TemporaryDirectory();
        var manifestPath = BootstrapOptions.ManifestPathFor(home.Path);
        WritePrivateManifest(
            manifestPath,
            """
            {
              "version": 1,
              "broker": {
                "isEnabled": false,
                "endpoint": "nyssa-config-custom"
              },
              "applications": {
                "local-default": {
                  "configurationDirectory": "local-default"
                },
                "broker-opt-in": {
                  "useBroker": true
                }
              }
            }
            """);

        var snapshot = ConfigurationManifestAdmin.ReadManifest(manifestPath).ThrowIfError();
        Assert.False(snapshot.Broker.IsEnabled);
        Assert.Equal("nyssa-config-custom", snapshot.Broker.Endpoint);

        var localApp = snapshot.Applications.Single(app => app.Name == "local-default");
        Assert.Null(localApp.UseBroker);
        Assert.False(localApp.EffectiveUseBroker);

        var brokerOptIn = snapshot.Applications.Single(app => app.Name == "broker-opt-in");
        Assert.True(brokerOptIn.UseBroker);
        Assert.True(brokerOptIn.EffectiveUseBroker);

        var readOptIn = ConfigurationManifestReader.ReadApplication(manifestPath, "broker-opt-in");
        Assert.True(readOptIn.IsSuccess, readOptIn.ToString());
        Assert.True(readOptIn.Value.EffectiveUseBroker);
        Assert.Equal("nyssa-config-custom", readOptIn.Value.BrokerEndpoint);
    }

    [Fact]
    public async Task AddNyssaConfiguration_WithBypassBrokerTrue_ForcesLocalModeEvenWhenBrokerEnabled()
    {
        using var home = new TemporaryDirectory();
        var manifestPath = BootstrapOptions.ManifestPathFor(home.Path);
        var localDir = Path.Combine(home.Path, "local-app");
        var unreachableEndpoint = OperatingSystem.IsWindows()
            ? $"nyssa-config-unreachable-{Guid.NewGuid():N}"
            : Path.Combine(home.Path, "missing.sock");

        WritePrivateManifest(
            manifestPath,
            $$"""
            {
              "version": 1,
              "broker": {
                "isEnabled": true,
                "endpoint": {{JsonSerializer.Serialize(unreachableEndpoint)}}
              },
              "applications": {
                "bypass-app": {
                  "useBroker": true,
                  "configurationDirectory": {{JsonSerializer.Serialize(localDir)}}
                }
              }
            }
            """);

        var services = new ServiceCollection();
        services.AddSingleton<IKeyring>(new InMemoryKeyring());
        services.AddNyssaConfiguration(options =>
        {
            options.ApplicationName = "bypass-app";
            options.Bootstrap.ConfigManifest = manifestPath;
            options.Bootstrap.BypassBroker = true;
        });

        await using var provider = services.BuildServiceProvider();
        using var scope = provider.CreateScope();
        var configuration = scope.ServiceProvider.GetRequiredService<IConfiguration>();
        var ct = TestContext.Current.CancellationToken;

        await configuration.SetAsync("mail", "host", "local.bypass.test", cancellationToken: ct);
        Assert.Equal("local.bypass.test", await configuration.GetAsync("mail", "host", ct));
        Assert.True(File.Exists(Path.Combine(localDir, "mail.json")));
    }

    [Fact]
    public void SetBrokerPolicy_ValidatesPreservesSiblingsAndOmitsBrokerWhenDisabledWithNullEndpoint()
    {
        using var home = new TemporaryDirectory();
        var manifestPath = BootstrapOptions.ManifestPathFor(home.Path);
        var keyring = new InMemoryKeyring();

        Assert.Equal(ErrorCategory.Validation, ConfigurationManifestAdmin.SetBrokerPolicy(" ", true).Errors[0].Category);
        Assert.Equal(ErrorCategory.Validation, ConfigurationManifestAdmin.SetBrokerPolicy(manifestPath, true, "bad\nendpoint").Errors[0].Category);

        Assert.True(ConfigurationManifestAdmin.SetApplication(manifestPath, "orders", lockTimeoutMs: 4500).IsSuccess);
        Assert.True(ConfigurationManifestAdmin.ShareNamespace(manifestPath, "common-smtp", "orders").IsSuccess);
        ConfigurationServiceCollectionExtensions.SetManifestKeyVault(
            manifestPath,
            new VaultOptions
            {
                Name = "bws-prod",
                Kind = "bitwarden-secrets",
                Settings = { ["projectId"] = "proj-1" },
                Secrets = { ["accessToken"] = "token-secret" },
            },
            keyring);

        var enabled = ConfigurationManifestAdmin.SetBrokerPolicy(manifestPath, isEnabled: true, endpoint: "nyssa-config-custom");
        Assert.True(enabled.IsSuccess, enabled.ToString());

        var afterEnable = ConfigurationManifestAdmin.ReadManifest(manifestPath).ThrowIfError();
        Assert.True(afterEnable.Broker.IsEnabled);
        Assert.Equal("nyssa-config-custom", afterEnable.Broker.Endpoint);
        var app = Assert.Single(afterEnable.Applications);
        Assert.True(app.EffectiveUseBroker);
        Assert.Equal(4500, app.LockTimeoutMs);
        Assert.Equal(["common-smtp"], app.SharedNamespaces);
        Assert.Contains("common-smtp", afterEnable.NamespaceRegistry.Keys);
        Assert.Equal("bws-prod", Assert.Single(afterEnable.KeyVaults).Name);

        // Disabling with non-null endpoint retains the broker object with endpoint.
        var disabledWithEndpoint = ConfigurationManifestAdmin.SetBrokerPolicy(manifestPath, isEnabled: false, endpoint: "nyssa-config-custom");
        Assert.True(disabledWithEndpoint.IsSuccess, disabledWithEndpoint.ToString());
        using (var doc = JsonDocument.Parse(File.ReadAllText(manifestPath)))
        {
            Assert.True(doc.RootElement.TryGetProperty("broker", out var brokerEl));
            Assert.False(brokerEl.GetProperty("isEnabled").GetBoolean());
            Assert.Equal("nyssa-config-custom", brokerEl.GetProperty("endpoint").GetString());
        }

        // Disabling with null endpoint writes compact manifest omitting "broker".
        var compacted = ConfigurationManifestAdmin.SetBrokerPolicy(manifestPath, isEnabled: false, endpoint: null);
        Assert.True(compacted.IsSuccess, compacted.ToString());

        var afterCompact = ConfigurationManifestAdmin.ReadManifest(manifestPath).ThrowIfError();
        Assert.False(afterCompact.Broker.IsEnabled);
        Assert.Null(afterCompact.Broker.Endpoint);
        Assert.False(Assert.Single(afterCompact.Applications).EffectiveUseBroker);
        Assert.Equal(["common-smtp"], Assert.Single(afterCompact.Applications).SharedNamespaces);
        Assert.Equal("bws-prod", Assert.Single(afterCompact.KeyVaults).Name);

        using (var doc = JsonDocument.Parse(File.ReadAllText(manifestPath)))
        {
            Assert.False(doc.RootElement.TryGetProperty("broker", out _));
        }
    }

    [Fact]
    public void SetApplicationBrokerOverride_ValidatesPreservesFieldsAndClearsOverrideWhenNull()
    {
        using var home = new TemporaryDirectory();
        var manifestPath = BootstrapOptions.ManifestPathFor(home.Path);
        var keyring = new InMemoryKeyring();

        Assert.Equal(ErrorCategory.Validation, ConfigurationManifestAdmin.SetApplicationBrokerOverride(" ", "orders", true).Errors[0].Category);
        Assert.Equal(ErrorCategory.Validation, ConfigurationManifestAdmin.SetApplicationBrokerOverride(manifestPath, "bad/app", true).Errors[0].Category);
        Assert.Equal(ErrorCategory.NotFound, ConfigurationManifestAdmin.SetApplicationBrokerOverride(manifestPath, "orders", true).Errors[0].Category);

        Assert.True(ConfigurationManifestAdmin.SetApplication(manifestPath, "orders", "apps/orders", lockTimeoutMs: 3000).IsSuccess);
        Assert.True(ConfigurationManifestAdmin.ShareNamespace(manifestPath, "common-smtp", "orders").IsSuccess);
        ConfigurationServiceCollectionExtensions.SetManifestKeyVault(
            manifestPath,
            new VaultOptions { Name = "v1", Kind = "bitwarden-secrets" },
            keyring);
        Assert.True(ConfigurationManifestAdmin.SetBrokerPolicy(manifestPath, isEnabled: true).IsSuccess);

        // Opt out while global broker is enabled.
        var optOut = ConfigurationManifestAdmin.SetApplicationBrokerOverride(manifestPath, "orders", false);
        Assert.True(optOut.IsSuccess, optOut.ToString());
        var snap1 = ConfigurationManifestAdmin.ReadManifest(manifestPath).ThrowIfError();
        var app1 = Assert.Single(snap1.Applications);
        Assert.False(app1.UseBroker);
        Assert.False(app1.EffectiveUseBroker);
        Assert.EndsWith(Path.Combine("apps", "orders"), app1.ConfigurationDirectory, StringComparison.Ordinal);
        Assert.Equal(3000, app1.LockTimeoutMs);
        Assert.Equal(["common-smtp"], app1.SharedNamespaces);
        Assert.Equal("v1", Assert.Single(snap1.KeyVaults).Name);

        // Clear override -> inherits global broker.isEnabled == true and omits "useBroker" on disk.
        var cleared = ConfigurationManifestAdmin.SetApplicationBrokerOverride(manifestPath, "orders", null);
        Assert.True(cleared.IsSuccess, cleared.ToString());
        var snap2 = ConfigurationManifestAdmin.ReadManifest(manifestPath).ThrowIfError();
        var app2 = Assert.Single(snap2.Applications);
        Assert.Null(app2.UseBroker);
        Assert.True(app2.EffectiveUseBroker);
        using (var doc = JsonDocument.Parse(File.ReadAllText(manifestPath)))
        {
            var appJson = doc.RootElement.GetProperty("applications").GetProperty("orders");
            Assert.False(appJson.TryGetProperty("useBroker", out _));
        }

        // Disable global broker, then opt in for this application.
        Assert.True(ConfigurationManifestAdmin.SetBrokerPolicy(manifestPath, isEnabled: false).IsSuccess);
        var optIn = ConfigurationManifestAdmin.SetApplicationBrokerOverride(manifestPath, "orders", true);
        Assert.True(optIn.IsSuccess, optIn.ToString());
        var snap3 = ConfigurationManifestAdmin.ReadManifest(manifestPath).ThrowIfError();
        var app3 = Assert.Single(snap3.Applications);
        Assert.True(app3.UseBroker);
        Assert.True(app3.EffectiveUseBroker);
    }

    [Fact]
    public void CheckHealth_AllowsOmittedConfigurationDirectoryOnlyWhenEffectiveUseBrokerIsTrue()
    {
        using var home = new TemporaryDirectory();
        var healthyManifest = BootstrapOptions.ManifestPathFor(Path.Combine(home.Path, "healthy"));
        WritePrivateManifest(
            healthyManifest,
            """
            {
              "version": 1,
              "broker": { "isEnabled": true },
              "applications": {
                "broker-inherited": {},
                "broker-explicit": { "useBroker": true }
              }
            }
            """);

        var healthy = ConfigurationManifestAdmin.CheckHealth(healthyManifest).ThrowIfError();
        Assert.True(healthy.Exists);
        Assert.True(healthy.IsPrivateFile);
        Assert.Equal(2, healthy.ApplicationCount);
        Assert.Empty(healthy.Issues);

        var perAppOptInManifest = BootstrapOptions.ManifestPathFor(Path.Combine(home.Path, "opt-in"));
        WritePrivateManifest(
            perAppOptInManifest,
            """
            {
              "version": 1,
              "applications": {
                "broker-opt-in": { "useBroker": true }
              }
            }
            """);

        var optInHealth = ConfigurationManifestAdmin.CheckHealth(perAppOptInManifest).ThrowIfError();
        Assert.Empty(optInHealth.Issues);

        var optOutMissingDirManifest = BootstrapOptions.ManifestPathFor(Path.Combine(home.Path, "opt-out"));
        WritePrivateManifest(
            optOutMissingDirManifest,
            """
            {
              "version": 1,
              "broker": { "isEnabled": true },
              "applications": {
                "opt-out-no-dir": { "useBroker": false }
              }
            }
            """);

        var optOutHealth = ConfigurationManifestAdmin.CheckHealth(optOutMissingDirManifest).ThrowIfError();
        Assert.NotEmpty(optOutHealth.Issues);
    }

    [Fact]
    public void AddNyssaConfiguration_WhenLocalManifestIsWritableByOthers_FailsClosedWithoutFallback()
    {
        using var home = new TemporaryDirectory();
        var runtimeRoot = Path.Combine(home.Path, "runtime");
        var localManifest = BootstrapOptions.ManifestPathFor(runtimeRoot);
        WritePrivateManifest(
            localManifest,
            """
            {
              "version": 1,
              "applications": {
                "local-unsafe": { "configurationDirectory": "local-data" }
              }
            }
            """);

        if (OperatingSystem.IsWindows())
        {
            var info = new FileInfo(localManifest);
            var security = info.GetAccessControl();
            security.AddAccessRule(new System.Security.AccessControl.FileSystemAccessRule(
                new System.Security.Principal.SecurityIdentifier(System.Security.Principal.WellKnownSidType.WorldSid, null),
                System.Security.AccessControl.FileSystemRights.Write,
                System.Security.AccessControl.AccessControlType.Allow));
            info.SetAccessControl(security);
        }
        else
        {
            File.SetUnixFileMode(localManifest, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.OtherWrite);
        }

        var services = new ServiceCollection();
        services.AddSingleton<IKeyring>(new InMemoryKeyring());
        services.AddNyssaConfiguration(options =>
        {
            options.ApplicationName = "local-unsafe";
            options.Bootstrap.RuntimeRoot = runtimeRoot;
        });

        using var provider = services.BuildServiceProvider();
        using var scope = provider.CreateScope();

        var ex = Assert.Throws<InvalidOperationException>(() => scope.ServiceProvider.GetRequiredService<IConfiguration>());
        Assert.Contains(localManifest, ex.Message, StringComparison.Ordinal);
        Assert.Contains("writable", ex.Message, StringComparison.OrdinalIgnoreCase);
        Assert.False(Directory.Exists(Path.Combine(Path.GetDirectoryName(localManifest)!, "local-data")));
    }

    private static void WritePrivateManifest(string manifestPath, string json)
    {
        var dir = Path.GetDirectoryName(manifestPath)!;
        Assert.True(ProtectedFileSystem.CreateDirectory(dir).IsSuccess);
        Assert.True(ProtectedFileSystem.WriteAllText(manifestPath, json).IsSuccess);
    }

    private sealed class InMemoryKeyring : IKeyring
    {
        private readonly Dictionary<string, string> _stored = new(StringComparer.Ordinal);

        public Result<string?> Get(string service, string key) =>
            Result<string?>.Success(_stored.GetValueOrDefault($"{service}/{key}"));

        public Result Set(string service, string key, string secret)
        {
            _stored[$"{service}/{key}"] = secret;
            return Result.Success();
        }

        public Result Delete(string service, string key)
        {
            _stored.Remove($"{service}/{key}");
            return Result.Success();
        }
    }
}
