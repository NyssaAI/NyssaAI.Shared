using System.Globalization;
using NyssaAI.Configuration.Manifest;
using NyssaAI.Results;

namespace NyssaAI.Configuration.Client;

/// <summary>
/// Administrative operations for reading configuration manifest metadata and managing registered shared namespaces.
/// </summary>
public static class ConfigurationManifestAdmin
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
        var applications = (manifest.Applications ?? [])
            .OrderBy(kv => kv.Key, StringComparer.Ordinal)
            .Select(kv => ToApplicationInfo(fullPath, kv.Key, kv.Value))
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

        if (string.IsNullOrWhiteSpace(section.ConfigurationDirectory))
            return Result<IReadOnlyList<ManifestNamespaceInfo>>.Failure(ConfigurationManifestReader.DirectoryNotNamed(fullPath, applicationName));

        var map = new Dictionary<string, ManifestNamespaceInfo>(StringComparer.Ordinal);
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
    /// Registers or updates a shared namespace file path in the manifest's root <c>namespaceRegistry</c>.
    /// </summary>
    /// <param name="manifestPath">The configuration manifest path; created when absent.</param>
    /// <param name="namespace">The shared namespace identifier.</param>
    /// <param name="filePath">The namespace file path, absolute or relative to the manifest directory.</param>
    /// <param name="lockTimeout">Optional bounded wait for the manifest lock; defaults to 10 seconds.</param>
    public static Result RegisterSharedNamespace(
        string manifestPath,
        string @namespace,
        string filePath,
        TimeSpan? lockTimeout = null)
    {
        if (string.IsNullOrWhiteSpace(manifestPath))
            return Result.Failure(ManifestPathBlank);

        if (!ManifestNamespaceRegistry.IsValidNamespaceName(@namespace))
        {
            return Result.Failure(Error.FromMessages(
                $"Invalid shared namespace name '{@namespace}'.",
                $"manifest: '{@namespace}' is not a valid namespace identifier",
                ErrorCategory.Validation));
        }

        if (string.IsNullOrWhiteSpace(filePath) || filePath.Any(char.IsControl))
        {
            return Result.Failure(Error.FromMessages(
                "Shared namespace file path must be non-blank.",
                "manifest: shared namespace file path was blank or contained control characters",
                ErrorCategory.Validation));
        }

        var fullPath = Path.GetFullPath(manifestPath);
        var resolvedTarget = ConfigurationManifestReader.ResolveDirectory(fullPath, filePath);
        var comparison = OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;
        if (string.Equals(resolvedTarget, fullPath, comparison))
        {
            return Result.Failure(Error.FromMessages(
                "Shared namespace file path cannot point to config-manifest.json.",
                "manifest: shared namespace target cannot equal manifest path",
                ErrorCategory.Validation));
        }

        var locked = ManifestFileLock.Acquire(fullPath, lockTimeout ?? ConfigurationManifestWriter.DefaultLockTimeout);
        if (locked.IsFailure)
            return Result.Failure(locked.Errors);

        using var lockStream = locked.Value;

        var existing = ConfigurationManifestReader.Read(fullPath);
        if (existing.IsFailure)
            return Result.Failure(existing.Errors);

        var manifest = existing.Value ?? new ConfigurationManifest
        {
            KeyVaults = new Dictionary<string, VaultManifestEntry>(StringComparer.Ordinal),
            Applications = new Dictionary<string, ApplicationManifestEntry>(StringComparer.Ordinal),
        };

        var registry = new Dictionary<string, string>(manifest.NamespaceRegistry ?? [], StringComparer.Ordinal)
        {
            [@namespace] = filePath,
        };

        return ManifestFileLock.Publish(fullPath, manifest with { NamespaceRegistry = registry });
    }

    /// <summary>
    /// Opts an application declared in the manifest into a registered shared namespace.
    /// </summary>
    /// <param name="manifestPath">The configuration manifest path.</param>
    /// <param name="applicationName">The application section name.</param>
    /// <param name="namespace">The shared namespace registered in <c>namespaceRegistry</c>.</param>
    /// <param name="lockTimeout">Optional bounded wait for the manifest lock; defaults to 10 seconds.</param>
    public static Result AttachSharedNamespace(
        string manifestPath,
        string applicationName,
        string @namespace,
        TimeSpan? lockTimeout = null)
    {
        if (string.IsNullOrWhiteSpace(manifestPath))
            return Result.Failure(ManifestPathBlank);
        if (string.IsNullOrWhiteSpace(applicationName))
            return Result.Failure(ApplicationNameBlank);

        if (!ManifestNamespaceRegistry.IsValidNamespaceName(@namespace))
        {
            return Result.Failure(Error.FromMessages(
                $"Invalid shared namespace name '{@namespace}'.",
                $"manifest: '{@namespace}' is not a valid namespace identifier",
                ErrorCategory.Validation));
        }

        var fullPath = Path.GetFullPath(manifestPath);
        var locked = ManifestFileLock.Acquire(fullPath, lockTimeout ?? ConfigurationManifestWriter.DefaultLockTimeout);
        if (locked.IsFailure)
            return Result.Failure(locked.Errors);

        using var lockStream = locked.Value;

        var existing = ConfigurationManifestReader.Read(fullPath);
        if (existing.IsFailure)
            return Result.Failure(existing.Errors);

        var manifest = existing.Value;
        if (manifest is null)
            return Result.Failure(ConfigurationManifestReader.ManifestNotFound(fullPath, applicationName));

        if (manifest.NamespaceRegistry is null || !manifest.NamespaceRegistry.ContainsKey(@namespace))
        {
            return Result.Failure(Error.FromMessages(
                $"Shared namespace '{@namespace}' is not registered in namespaceRegistry.",
                $"manifest: '{@namespace}' missing from namespaceRegistry",
                ErrorCategory.NotFound));
        }

        if (manifest.Applications is null || !manifest.Applications.TryGetValue(applicationName, out var section))
            return Result.Failure(ConfigurationManifestReader.ApplicationNotListed(fullPath, applicationName));

        var current = section.SharedNamespaces ?? [];
        if (current.Contains(@namespace, StringComparer.Ordinal))
            return Result.Success();

        var applications = new Dictionary<string, ApplicationManifestEntry>(manifest.Applications, StringComparer.Ordinal)
        {
            [applicationName] = section with { SharedNamespaces = [.. current, @namespace] },
        };

        return ManifestFileLock.Publish(fullPath, manifest with { Applications = applications });
    }

    private static ManifestApplicationInfo ToApplicationInfo(
        string manifestPath,
        string applicationName,
        ApplicationManifestEntry entry)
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

    private static Error ManifestPathBlank { get; } = Error.FromMessages(
        "The configuration manifest path is not valid.",
        "manifest: manifestPath must not be blank",
        ErrorCategory.Validation);

    private static Error ApplicationNameBlank { get; } = Error.FromMessages(
        "Application name is required.",
        "manifest: application name must not be blank",
        ErrorCategory.Validation);
}
