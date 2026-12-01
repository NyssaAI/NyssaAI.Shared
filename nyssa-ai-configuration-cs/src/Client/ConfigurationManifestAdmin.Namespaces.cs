using NyssaAI.Configuration.FileSecurity;
using NyssaAI.Configuration.Manifest;
using NyssaAI.Results;

namespace NyssaAI.Configuration.Client;

public static partial class ConfigurationManifestAdmin
{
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
            return Result.Failure(InvalidNamespace(@namespace));
        if (string.IsNullOrWhiteSpace(filePath) || filePath.Any(char.IsControl))
            return Result.Failure(SharedFilePathBlank);

        var fullPath = Path.GetFullPath(manifestPath);
        var resolvedTarget = ConfigurationManifestReader.ResolveDirectory(fullPath, filePath);
        var comparison = OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;
        if (string.Equals(resolvedTarget, fullPath, comparison))
            return Result.Failure(SharedFileTargetsManifest);

        var locked = ManifestFileLock.Acquire(fullPath, lockTimeout ?? ConfigurationManifestWriter.DefaultLockTimeout);
        if (locked.IsFailure)
            return Result.Failure(locked.Errors);

        using var lockStream = locked.Value;

        var existing = ConfigurationManifestReader.Read(fullPath);
        if (existing.IsFailure)
            return Result.Failure(existing.Errors);

        var manifest = existing.Value ?? CreateEmptyManifest();
        var registry = new Dictionary<string, string>(manifest.NamespaceRegistry ?? [], StringComparer.Ordinal) { [@namespace] = filePath };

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
            return Result.Failure(InvalidNamespace(@namespace));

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
            return Result.Failure(NamespaceNotRegistered(@namespace));

        if (manifest.Applications is null || !manifest.Applications.TryGetValue(applicationName, out var section))
            return Result.Failure(ConfigurationManifestReader.ApplicationNotListed(fullPath, applicationName));

        if ((section.SharedNamespaces ?? []).Contains(@namespace, StringComparer.Ordinal))
            return Result.Success();

        var applications = new Dictionary<string, ApplicationManifestEntry>(manifest.Applications, StringComparer.Ordinal)
        {
            [applicationName] = WithAttachedNamespace(section, @namespace),
        };

        return ManifestFileLock.Publish(fullPath, manifest with { Applications = applications });
    }

    /// <summary>
    /// Shares a namespace with <paramref name="applicationName"/> using a managed <c>shared/&lt;namespace&gt;.json</c> path,
    /// optionally migrating an existing owned namespace document from <paramref name="sourceApplicationName"/>.
    /// </summary>
    /// <param name="manifestPath">The configuration manifest path.</param>
    /// <param name="namespace">The namespace identifier to share.</param>
    /// <param name="applicationName">The target application opting into the shared namespace.</param>
    /// <param name="sourceApplicationName">Optional source application whose existing <c>&lt;namespace&gt;.json</c> should be promoted into shared storage.</param>
    /// <param name="lockTimeout">Optional bounded wait for the manifest lock; defaults to 10 seconds.</param>
    public static Result ShareNamespace(
        string manifestPath,
        string @namespace,
        string applicationName,
        string? sourceApplicationName = null,
        TimeSpan? lockTimeout = null)
    {
        if (string.IsNullOrWhiteSpace(manifestPath))
            return Result.Failure(ManifestPathBlank);
        if (string.IsNullOrWhiteSpace(applicationName))
            return Result.Failure(ApplicationNameBlank);
        if (sourceApplicationName is not null && string.IsNullOrWhiteSpace(sourceApplicationName))
            return Result.Failure(ApplicationNameBlank);
        if (!ManifestNamespaceRegistry.IsValidNamespaceName(@namespace))
            return Result.Failure(InvalidNamespace(@namespace));

        var fullPath = Path.GetFullPath(manifestPath);
        if (!File.Exists(fullPath))
            return Result.Failure(ConfigurationManifestReader.ManifestNotFound(fullPath, applicationName));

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

        if (manifest.Applications is null || !manifest.Applications.ContainsKey(applicationName))
            return Result.Failure(ConfigurationManifestReader.ApplicationNotListed(fullPath, applicationName));

        if (sourceApplicationName is not null && !manifest.Applications.ContainsKey(sourceApplicationName))
            return Result.Failure(ConfigurationManifestReader.ApplicationNotListed(fullPath, sourceApplicationName));

        var registry = new Dictionary<string, string>(manifest.NamespaceRegistry ?? [], StringComparer.Ordinal);
        if (!registry.TryGetValue(@namespace, out var registeredPath))
        {
            registeredPath = $"shared/{@namespace}.json";
            registry[@namespace] = registeredPath;
        }

        var resolvedSharedPath = ConfigurationManifestReader.ResolveDirectory(fullPath, registeredPath);
        var sharedDirCreated = ProtectedFileSystem.CreateDirectory(Path.GetDirectoryName(resolvedSharedPath)!);
        if (sharedDirCreated.IsFailure)
            return sharedDirCreated;

        if (sourceApplicationName is not null)
        {
            var sourceSection = manifest.Applications[sourceApplicationName];
            if (!string.IsNullOrWhiteSpace(sourceSection.ConfigurationDirectory))
            {
                var sourceDir = ConfigurationManifestReader.ResolveDirectory(fullPath, sourceSection.ConfigurationDirectory);
                var sourceFile = Path.Combine(sourceDir, $"{@namespace}.json");
                if (File.Exists(sourceFile) && !File.Exists(resolvedSharedPath))
                {
                    var moved = MoveToPrivateFile(sourceFile, resolvedSharedPath);
                    if (moved.IsFailure)
                        return moved;
                }
            }
        }

        var applications = new Dictionary<string, ApplicationManifestEntry>(manifest.Applications, StringComparer.Ordinal);
        if (sourceApplicationName is not null)
            applications[sourceApplicationName] = WithAttachedNamespace(applications[sourceApplicationName], @namespace);
        applications[applicationName] = WithAttachedNamespace(applications[applicationName], @namespace);

        return ManifestFileLock.Publish(fullPath, manifest with { NamespaceRegistry = registry, Applications = applications });
    }

    /// <summary>
    /// Detaches <paramref name="namespace"/> from <paramref name="applicationName"/> and removes the <c>namespaceRegistry</c>
    /// entry when no remaining application references it, leaving any <c>.json</c> file on disk intact.
    /// </summary>
    /// <param name="manifestPath">The configuration manifest path.</param>
    /// <param name="namespace">The shared namespace identifier.</param>
    /// <param name="applicationName">The application section name.</param>
    /// <param name="lockTimeout">Optional bounded wait for the manifest lock; defaults to 10 seconds.</param>
    public static Result UnshareNamespace(
        string manifestPath,
        string @namespace,
        string applicationName,
        TimeSpan? lockTimeout = null)
    {
        if (string.IsNullOrWhiteSpace(manifestPath))
            return Result.Failure(ManifestPathBlank);
        if (string.IsNullOrWhiteSpace(applicationName))
            return Result.Failure(ApplicationNameBlank);
        if (!ManifestNamespaceRegistry.IsValidNamespaceName(@namespace))
            return Result.Failure(InvalidNamespace(@namespace));

        var fullPath = Path.GetFullPath(manifestPath);
        if (!File.Exists(fullPath))
            return Result.Failure(ConfigurationManifestReader.ManifestNotFound(fullPath, applicationName));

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

        if (manifest.Applications is null || !manifest.Applications.TryGetValue(applicationName, out var section))
            return Result.Failure(ConfigurationManifestReader.ApplicationNotListed(fullPath, applicationName));

        var remaining = (section.SharedNamespaces ?? [])
            .Where(ns => !string.Equals(ns, @namespace, StringComparison.Ordinal))
            .ToArray();

        var applications = new Dictionary<string, ApplicationManifestEntry>(manifest.Applications, StringComparer.Ordinal)
        {
            [applicationName] = section with { SharedNamespaces = remaining.Length > 0 ? remaining : null },
        };

        var registry = new Dictionary<string, string>(manifest.NamespaceRegistry ?? [], StringComparer.Ordinal);
        var stillReferenced = applications.Values.Any(app =>
            app.SharedNamespaces is not null && app.SharedNamespaces.Contains(@namespace, StringComparer.Ordinal));
        if (!stillReferenced)
            registry.Remove(@namespace);

        return ManifestFileLock.Publish(fullPath, manifest with { NamespaceRegistry = registry, Applications = applications });
    }
}
