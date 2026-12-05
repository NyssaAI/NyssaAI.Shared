using NyssaAI.Results;

namespace NyssaAI.Configuration.Manifest;

/// <summary>
/// Updates manifest broker policy and per-application broker overrides under exclusive sidecar locking.
/// </summary>
internal static class ManifestBrokerWriter
{
    /// <summary>
    /// Updates the global broker policy section under exclusive manifest locking, omitting the
    /// <c>broker</c> section on disk when disabled with a null endpoint.
    /// </summary>
    public static Result SetBrokerPolicy(
        string path,
        bool isEnabled,
        string? endpoint = null,
        TimeSpan? lockTimeout = null)
    {
        var locked = ManifestFileLock.Acquire(path, lockTimeout ?? ConfigurationManifestWriter.DefaultLockTimeout);
        if (locked.IsFailure)
            return Result.Failure(locked.Errors);

        using var lockStream = locked.Value;

        var existing = ConfigurationManifestReader.Read(path);
        if (existing.IsFailure)
            return Result.Failure(existing.Errors);

        var manifest = existing.Value ?? new ConfigurationManifest
        {
            KeyVaults = new Dictionary<string, VaultManifestEntry>(StringComparer.Ordinal),
            Applications = new Dictionary<string, ApplicationManifestEntry>(StringComparer.Ordinal),
        };

        var broker = !isEnabled && endpoint is null
            ? null
            : new BrokerManifestEntry
            {
                IsEnabled = isEnabled,
                Endpoint = endpoint,
            };

        return ManifestFileLock.Publish(path, manifest with
        {
            Broker = broker,
            Applications = manifest.Applications ?? new Dictionary<string, ApplicationManifestEntry>(StringComparer.Ordinal),
        });
    }

    /// <summary>
    /// Updates one application's per-application <c>useBroker</c> override under exclusive manifest locking.
    /// </summary>
    public static Result SetApplicationBrokerOverride(
        string path,
        string applicationName,
        bool? useBroker,
        TimeSpan? lockTimeout = null)
    {
        if (!File.Exists(path))
            return Result.Failure(ConfigurationManifestReader.ManifestNotFound(path, applicationName));

        var locked = ManifestFileLock.Acquire(path, lockTimeout ?? ConfigurationManifestWriter.DefaultLockTimeout);
        if (locked.IsFailure)
            return Result.Failure(locked.Errors);

        using var lockStream = locked.Value;

        var existing = ConfigurationManifestReader.Read(path);
        if (existing.IsFailure)
            return Result.Failure(existing.Errors);

        var manifest = existing.Value;
        if (manifest is null)
            return Result.Failure(ConfigurationManifestReader.ManifestNotFound(path, applicationName));

        if (manifest.Applications is null || !manifest.Applications.TryGetValue(applicationName, out var section))
            return Result.Failure(ConfigurationManifestReader.ApplicationNotListed(path, applicationName));

        var applications = new Dictionary<string, ApplicationManifestEntry>(manifest.Applications, StringComparer.Ordinal)
        {
            [applicationName] = section with
            {
                UseBroker = useBroker,
                KeyVault = null,
            },
        };

        return ManifestFileLock.Publish(path, manifest with { Applications = applications });
    }
}
