using System.Globalization;
using NyssaAI.Configuration.FileSecurity;
using NyssaAI.Configuration.Manifest;
using NyssaAI.Results;

namespace NyssaAI.Configuration.Client;

/// <summary>
/// Administrative operations for reading configuration manifest metadata, checking manifest health,
/// scanning external vault metadata, and managing application sections and shared namespaces.
/// </summary>
public static partial class ConfigurationManifestAdmin
{
    /// <summary>
    /// Reads manifest metadata (applications, root key vaults, and shared namespace mappings)
    /// without unsealing vault secrets. Returns an empty snapshot when the manifest file is absent.
    /// </summary>
    /// <param name="manifestPath">The configuration manifest path.</param>
    public static Result<ManifestSnapshot> ReadManifest(string manifestPath)
    {
        if (string.IsNullOrWhiteSpace(manifestPath))
            return Result<ManifestSnapshot>.Failure(ManifestPathBlank);

        var fullPath = Path.GetFullPath(manifestPath);
        var read = ConfigurationManifestReader.Read(fullPath);
        if (read.IsFailure)
            return Result<ManifestSnapshot>.Failure(read.Errors);

        if (read.Value is null)
            return Result<ManifestSnapshot>.Success(new ManifestSnapshot());

        var manifest = read.Value;
        var globalBrokerEnabled = manifest.Broker?.IsEnabled ?? false;
        var applications = (manifest.Applications ?? [])
            .OrderBy(kv => kv.Key, StringComparer.Ordinal)
            .Select(kv => ToApplicationInfo(fullPath, kv.Key, kv.Value, globalBrokerEnabled))
            .ToList();

        var vaults = (manifest.KeyVaults ?? [])
            .OrderBy(kv => kv.Key, StringComparer.Ordinal)
            .Select(kv => ToVaultInfo(kv.Key, kv.Value))
            .ToList();

        var registry = manifest.NamespaceRegistry is not null
            ? new Dictionary<string, string>(manifest.NamespaceRegistry, StringComparer.Ordinal)
            : new Dictionary<string, string>(StringComparer.Ordinal);

        return Result<ManifestSnapshot>.Success(new ManifestSnapshot
        {
            Applications = applications,
            KeyVaults = vaults,
            Broker = new ManifestBrokerInfo
            {
                IsEnabled = globalBrokerEnabled,
                Endpoint = manifest.Broker?.Endpoint,
            },
            NamespaceRegistry = registry,
        });
    }

    /// <summary>
    /// Lists configuration namespaces owned by an application or opted into via <c>sharedNamespaces</c>.
    /// </summary>
    /// <param name="manifestPath">The configuration manifest path.</param>
    /// <param name="applicationName">The application declared in the manifest.</param>
    public static Result<IReadOnlyList<ManifestNamespaceInfo>> ListApplicationNamespaces(
        string manifestPath,
        string applicationName)
    {
        if (string.IsNullOrWhiteSpace(manifestPath))
            return Result<IReadOnlyList<ManifestNamespaceInfo>>.Failure(ManifestPathBlank);
        if (string.IsNullOrWhiteSpace(applicationName))
            return Result<IReadOnlyList<ManifestNamespaceInfo>>.Failure(ApplicationNameBlank);

        var fullPath = Path.GetFullPath(manifestPath);
        var read = ConfigurationManifestReader.Read(fullPath);
        if (read.IsFailure)
            return Result<IReadOnlyList<ManifestNamespaceInfo>>.Failure(read.Errors);

        if (read.Value is null)
            return Result<IReadOnlyList<ManifestNamespaceInfo>>.Failure(ConfigurationManifestReader.ManifestNotFound(fullPath, applicationName));

        if (read.Value.Applications is null || !read.Value.Applications.TryGetValue(applicationName, out var section))
            return Result<IReadOnlyList<ManifestNamespaceInfo>>.Failure(ConfigurationManifestReader.ApplicationNotListed(fullPath, applicationName));

        var effectiveUseBroker = section.UseBroker ?? read.Value.Broker?.IsEnabled ?? false;
        if (!effectiveUseBroker && string.IsNullOrWhiteSpace(section.ConfigurationDirectory))
            return Result<IReadOnlyList<ManifestNamespaceInfo>>.Failure(ConfigurationManifestReader.DirectoryNotNamed(fullPath, applicationName));

        var map = new Dictionary<string, ManifestNamespaceInfo>(StringComparer.Ordinal);
        if (!string.IsNullOrWhiteSpace(section.ConfigurationDirectory))
        {
            var appDir = ConfigurationManifestReader.ResolveDirectory(fullPath, section.ConfigurationDirectory);
            if (Directory.Exists(appDir))
            {
                foreach (var file in Directory.EnumerateFiles(appDir, "*.json", SearchOption.TopDirectoryOnly))
                {
                    var name = Path.GetFileNameWithoutExtension(file);
                    if (string.IsNullOrWhiteSpace(name)
                        || name.StartsWith('.')
                        || string.Equals(name, ConfigurationManifestReader.FileName[..^".json".Length], StringComparison.OrdinalIgnoreCase))
                    {
                        continue;
                    }

                    map[name] = new ManifestNamespaceInfo { Namespace = name, IsShared = false, ExistsOnDisk = true };
                }
            }
        }

        var registry = read.Value.NamespaceRegistry;
        foreach (var sharedName in section.SharedNamespaces ?? [])
        {
            var exists = registry is not null
                && registry.TryGetValue(sharedName, out var relPath)
                && File.Exists(ConfigurationManifestReader.ResolveDirectory(fullPath, relPath));

            map[sharedName] = new ManifestNamespaceInfo { Namespace = sharedName, IsShared = true, ExistsOnDisk = exists };
        }

        return Result<IReadOnlyList<ManifestNamespaceInfo>>.Success(
            map.Values.OrderBy(n => n.Namespace, StringComparer.Ordinal).ToList());
    }

    /// <summary>
    /// Inspects manifest presence, private-file permissions, readability, structural validity, and entry counts.
    /// </summary>
    /// <param name="manifestPath">The configuration manifest path.</param>
    public static Result<ManifestHealthReport> CheckHealth(string manifestPath)
    {
        if (string.IsNullOrWhiteSpace(manifestPath))
            return Result<ManifestHealthReport>.Failure(ManifestPathBlank);

        var fullPath = Path.GetFullPath(manifestPath);
        if (!File.Exists(fullPath))
        {
            return Result<ManifestHealthReport>.Success(new ManifestHealthReport
            {
                ManifestPath = fullPath,
                Exists = false,
                IsPrivateFile = false,
                ApplicationCount = 0,
                VaultCount = 0,
                SharedNamespaceCount = 0,
                Issues = [],
            });
        }

        var issues = new List<string>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        void RecordErrors(IReadOnlyList<Error> errors)
        {
            foreach (var error in errors)
            {
                if (seen.Add(error.TechnicalMessage))
                    issues.Add(error.TechnicalMessage);
            }
        }

        var privateFile = DirectorySafety.VerifyPrivateFile(fullPath);
        var isPrivate = privateFile.IsSuccess;
        if (privateFile.IsFailure)
            RecordErrors(privateFile.Errors);

        var parentDir = Path.GetDirectoryName(fullPath);
        if (!string.IsNullOrWhiteSpace(parentDir))
        {
            var parentSafe = DirectorySafety.Verify(parentDir);
            if (parentSafe.IsFailure)
                RecordErrors(parentSafe.Errors);
        }

        var read = ConfigurationManifestReader.Read(fullPath);
        if (read.IsFailure || read.Value is null)
        {
            if (read.IsFailure)
                RecordErrors(read.Errors);

            return Result<ManifestHealthReport>.Success(new ManifestHealthReport
            {
                ManifestPath = fullPath,
                Exists = true,
                IsPrivateFile = isPrivate,
                ApplicationCount = 0,
                VaultCount = 0,
                SharedNamespaceCount = 0,
                Issues = issues,
            });
        }

        var manifest = read.Value;
        var globalBrokerEnabled = manifest.Broker?.IsEnabled ?? false;
        foreach (var (appName, section) in manifest.Applications ?? [])
        {
            var effectiveUseBroker = section.UseBroker ?? globalBrokerEnabled;
            if (string.IsNullOrWhiteSpace(section.ConfigurationDirectory))
            {
                if (!effectiveUseBroker)
                {
                    var missingDir = ConfigurationManifestReader.DirectoryNotNamed(fullPath, appName);
                    RecordErrors([missingDir]);
                }

                continue;
            }

            var resolvedDir = ConfigurationManifestReader.ResolveDirectory(fullPath, section.ConfigurationDirectory);
            var dirSafe = DirectorySafety.Verify(resolvedDir);
            if (dirSafe.IsFailure)
                RecordErrors(dirSafe.Errors);
        }

        return Result<ManifestHealthReport>.Success(new ManifestHealthReport
        {
            ManifestPath = fullPath,
            Exists = true,
            IsPrivateFile = isPrivate,
            ApplicationCount = manifest.Applications?.Count ?? 0,
            VaultCount = manifest.KeyVaults?.Count ?? 0,
            SharedNamespaceCount = manifest.NamespaceRegistry?.Count ?? 0,
            Issues = issues,
        });
    }

    private static ManifestApplicationInfo ToApplicationInfo(
        string manifestPath,
        string applicationName,
        ApplicationManifestEntry entry,
        bool globalBrokerEnabled)
    {
        var lockTimeoutMs = entry.LockTimeoutMs;
        if (!lockTimeoutMs.HasValue && entry.LockTimeout is not null)
        {
            if (int.TryParse(entry.LockTimeout, CultureInfo.InvariantCulture, out var parsedMs) && parsedMs > 0)
                lockTimeoutMs = parsedMs;
            else if (TimeSpan.TryParse(entry.LockTimeout, CultureInfo.InvariantCulture, out var span) && span > TimeSpan.Zero)
                lockTimeoutMs = (int)Math.Round(span.TotalMilliseconds);
        }

        return new ManifestApplicationInfo
        {
            Name = applicationName,
            ConfigurationDirectory = string.IsNullOrWhiteSpace(entry.ConfigurationDirectory)
                ? string.Empty
                : ConfigurationManifestReader.ResolveDirectory(manifestPath, entry.ConfigurationDirectory),
            LockTimeoutMs = lockTimeoutMs,
            SharedNamespaces = entry.SharedNamespaces ?? [],
            UseBroker = entry.UseBroker,
            EffectiveUseBroker = entry.UseBroker ?? globalBrokerEnabled,
        };
    }

    private static ManifestVaultInfo ToVaultInfo(string name, VaultManifestEntry entry) => new()
    {
        Name = name,
        Kind = entry.Kind ?? string.Empty,
        Endpoint = entry.Endpoint,
        Credential = entry.Credential,
        CacheTtlSeconds = entry.CacheTTLSeconds,
        Settings = entry.Settings ?? new Dictionary<string, string>(StringComparer.Ordinal),
        SecretKeyNames = entry.Secrets is not null
            ? [.. entry.Secrets.Keys.OrderBy(k => k, StringComparer.Ordinal)]
            : [],
    };
}
