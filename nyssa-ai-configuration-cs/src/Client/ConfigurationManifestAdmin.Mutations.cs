using NyssaAI.Configuration.FileSecurity;
using NyssaAI.Configuration.Manifest;
using NyssaAI.Results;

namespace NyssaAI.Configuration.Client;

public static partial class ConfigurationManifestAdmin
{
    /// <summary>
    /// Creates or updates an application entry in the configuration manifest under the sidecar lock.
    /// </summary>
    /// <param name="manifestPath">The configuration manifest path; created when absent.</param>
    /// <param name="applicationName">The application section name.</param>
    /// <param name="configurationDirectory">Optional configuration directory; defaults to <paramref name="applicationName"/> for new applications and preserves the existing value on update when omitted.</param>
    /// <param name="lockTimeoutMs">Optional positive document lock timeout in milliseconds; preserved on update when omitted.</param>
    /// <param name="lockTimeout">Optional bounded wait for the manifest lock; defaults to 10 seconds.</param>
    public static Result SetApplication(
        string manifestPath,
        string applicationName,
        string? configurationDirectory = null,
        int? lockTimeoutMs = null,
        TimeSpan? lockTimeout = null)
    {
        if (string.IsNullOrWhiteSpace(manifestPath))
            return Result.Failure(ManifestPathBlank);

        if (!IsValidApplicationName(applicationName))
            return Result.Failure(ApplicationNameInvalid(applicationName));

        if (lockTimeoutMs is <= 0)
            return Result.Failure(LockTimeoutMsInvalid(lockTimeoutMs.Value));

        if (configurationDirectory is not null && configurationDirectory.Any(char.IsControl))
            return Result.Failure(ConfigurationDirectoryInvalid);

        var fullPath = Path.GetFullPath(manifestPath);
        var locked = ManifestFileLock.Acquire(fullPath, lockTimeout ?? ConfigurationManifestWriter.DefaultLockTimeout);
        if (locked.IsFailure)
            return Result.Failure(locked.Errors);

        using var lockStream = locked.Value;

        var existing = ConfigurationManifestReader.Read(fullPath);
        if (existing.IsFailure)
            return Result.Failure(existing.Errors);

        var manifest = existing.Value ?? CreateEmptyManifest();
        var applications = new Dictionary<string, ApplicationManifestEntry>(manifest.Applications ?? [], StringComparer.Ordinal);
        ApplicationManifestEntry updated;

        if (applications.TryGetValue(applicationName, out var previous))
        {
            var resolvedDir = string.IsNullOrWhiteSpace(configurationDirectory)
                ? (string.IsNullOrWhiteSpace(previous.ConfigurationDirectory) ? applicationName : previous.ConfigurationDirectory)
                : configurationDirectory;

            updated = previous with
            {
                ConfigurationDirectory = resolvedDir,
                LockTimeoutMs = lockTimeoutMs ?? previous.LockTimeoutMs,
                LockTimeout = lockTimeoutMs.HasValue ? null : previous.LockTimeout,
                KeyVault = null,
            };
        }
        else
        {
            var resolvedDir = string.IsNullOrWhiteSpace(configurationDirectory) ? applicationName : configurationDirectory;
            updated = new ApplicationManifestEntry
            {
                ConfigurationDirectory = resolvedDir,
                LockTimeoutMs = lockTimeoutMs,
            };
        }

        var physicalDirectory = ConfigurationManifestReader.ResolveDirectory(fullPath, updated.ConfigurationDirectory!);
        var createdDir = ProtectedFileSystem.CreateDirectory(physicalDirectory);
        if (createdDir.IsFailure)
            return createdDir;

        applications[applicationName] = updated;
        return ManifestFileLock.Publish(fullPath, manifest with { Applications = applications });
    }

    /// <summary>
    /// Sets the global configuration broker policy in the manifest under the sidecar lock.
    /// </summary>
    /// <param name="manifestPath">The configuration manifest path; created when absent.</param>
    /// <param name="isEnabled">Whether the broker is enabled.</param>
    /// <param name="endpoint">Optional broker endpoint URL.</param>
    /// <param name="lockTimeout">Optional bounded wait for the manifest lock; defaults to 10 seconds.</param>
    public static Result SetBrokerPolicy(
        string manifestPath,
        bool isEnabled,
        string? endpoint = null,
        TimeSpan? lockTimeout = null)
    {
        if (string.IsNullOrWhiteSpace(manifestPath))
            return Result.Failure(ManifestPathBlank);

        if (endpoint is not null && (string.IsNullOrWhiteSpace(endpoint) || endpoint.Any(char.IsControl)))
            return Result.Failure(BrokerEndpointInvalid);

        if (lockTimeout is { } lt && lt <= TimeSpan.Zero)
            return Result.Failure(LockTimeoutInvalid);

        return ManifestBrokerWriter.SetBrokerPolicy(
            Path.GetFullPath(manifestPath),
            isEnabled,
            endpoint,
            lockTimeout);
    }

    /// <summary>
    /// Sets the per-application configuration broker override in the manifest under the sidecar lock.
    /// </summary>
    /// <param name="manifestPath">The configuration manifest path.</param>
    /// <param name="applicationName">The application section name.</param>
    /// <param name="useBroker">Whether to use the broker, or null to clear the override.</param>
    /// <param name="lockTimeout">Optional bounded wait for the manifest lock; defaults to 10 seconds.</param>
    public static Result SetApplicationBrokerOverride(
        string manifestPath,
        string applicationName,
        bool? useBroker,
        TimeSpan? lockTimeout = null)
    {
        if (string.IsNullOrWhiteSpace(manifestPath))
            return Result.Failure(ManifestPathBlank);

        if (!IsValidApplicationName(applicationName))
            return Result.Failure(ApplicationNameInvalid(applicationName));

        if (lockTimeout is { } lt && lt <= TimeSpan.Zero)
            return Result.Failure(LockTimeoutInvalid);

        return ManifestBrokerWriter.SetApplicationBrokerOverride(
            Path.GetFullPath(manifestPath),
            applicationName,
            useBroker,
            lockTimeout);
    }

    /// <summary>
    /// Removes an application entry from the configuration manifest and prunes unreferenced <c>namespaceRegistry</c> entries without deleting namespace files on disk.
    /// </summary>
    /// <param name="manifestPath">The configuration manifest path.</param>
    /// <param name="applicationName">The application section name to remove.</param>
    /// <param name="lockTimeout">Optional bounded wait for the manifest lock; defaults to 10 seconds.</param>
    public static Result RemoveApplication(
        string manifestPath,
        string applicationName,
        TimeSpan? lockTimeout = null)
    {
        if (string.IsNullOrWhiteSpace(manifestPath))
            return Result.Failure(ManifestPathBlank);
        if (string.IsNullOrWhiteSpace(applicationName))
            return Result.Failure(ApplicationNameBlank);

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

        var applications = new Dictionary<string, ApplicationManifestEntry>(manifest.Applications, StringComparer.Ordinal);
        applications.Remove(applicationName);

        var activeShared = applications.Values
            .SelectMany(app => app.SharedNamespaces ?? [])
            .ToHashSet(StringComparer.Ordinal);

        var registry = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var (ns, path) in manifest.NamespaceRegistry ?? [])
        {
            if (activeShared.Contains(ns))
                registry[ns] = path;
        }

        return ManifestFileLock.Publish(fullPath, manifest with { Applications = applications, NamespaceRegistry = registry });
    }
}
