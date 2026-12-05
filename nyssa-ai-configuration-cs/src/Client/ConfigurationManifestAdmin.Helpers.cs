using NyssaAI.Configuration.Manifest;
using NyssaAI.Results;

namespace NyssaAI.Configuration.Client;

public static partial class ConfigurationManifestAdmin
{
    private static bool IsValidApplicationName(string? applicationName) =>
        !string.IsNullOrWhiteSpace(applicationName)
        && applicationName is not "." and not ".."
        && !applicationName.Any(character => character is '/' or '\\' || char.IsControl(character));

    private static ConfigurationManifest CreateEmptyManifest() => new()
    {
        KeyVaults = new Dictionary<string, VaultManifestEntry>(StringComparer.Ordinal),
        Applications = new Dictionary<string, ApplicationManifestEntry>(StringComparer.Ordinal),
    };

    private static ApplicationManifestEntry WithAttachedNamespace(ApplicationManifestEntry section, string @namespace)
    {
        var current = section.SharedNamespaces ?? [];
        return current.Contains(@namespace, StringComparer.Ordinal)
            ? section
            : section with { SharedNamespaces = [.. current, @namespace] };
    }

    private static Result MoveToPrivateFile(string sourceFile, string destinationFile)
    {
        try
        {
            File.Move(sourceFile, destinationFile, overwrite: false);
            if (!OperatingSystem.IsWindows())
                File.SetUnixFileMode(destinationFile, UnixFileMode.UserRead | UnixFileMode.UserWrite);

            return Result.Success();
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            return Result.Failure(ManifestFileLock.NotWritable(destinationFile, exception));
        }
    }

    private static Error ManifestPathBlank { get; } = Error.FromMessages(
        "The configuration manifest path is not valid.",
        "manifest: manifestPath must not be blank",
        ErrorCategory.Validation);

    private static Error ApplicationNameBlank { get; } = Error.FromMessages(
        "Application name is required.",
        "manifest: application name must not be blank",
        ErrorCategory.Validation);

    private static Error ApplicationNameInvalid(string? applicationName) => Error.FromMessages(
        "Application name is not valid.",
        $"manifest: application name '{ManifestVaultValidator.SanitizeForError(applicationName ?? string.Empty)}' must be non-blank and must not contain path separators or control characters",
        ErrorCategory.Validation);

    private static Error LockTimeoutMsInvalid(int value) => Error.FromMessages(
        "The lock timeout must be a positive integer.",
        $"manifest: lockTimeoutMs '{value}' must be greater than zero",
        ErrorCategory.Validation);

    private static Error ConfigurationDirectoryInvalid { get; } = Error.FromMessages(
        "Configuration directory is not valid.",
        "manifest: configurationDirectory must not contain control characters",
        ErrorCategory.Validation);

    private static Error BrokerEndpointInvalid { get; } = Error.FromMessages(
        "The broker endpoint is not valid.",
        "manifest: broker endpoint must be non-blank and must not contain control characters",
        ErrorCategory.Validation);

    private static Error LockTimeoutInvalid { get; } = Error.FromMessages(
        "The lock timeout must be positive.",
        "manifest: lockTimeout must be greater than zero",
        ErrorCategory.Validation);

    private static Error InvalidNamespace(string @namespace) => Error.FromMessages(
        $"Invalid shared namespace name '{@namespace}'.",
        $"manifest: '{@namespace}' is not a valid namespace identifier",
        ErrorCategory.Validation);

    private static Error SharedFilePathBlank { get; } = Error.FromMessages(
        "Shared namespace file path must be non-blank.",
        "manifest: shared namespace file path was blank or contained control characters",
        ErrorCategory.Validation);

    private static Error SharedFileTargetsManifest { get; } = Error.FromMessages(
        "Shared namespace file path cannot point to config-manifest.json.",
        "manifest: shared namespace target cannot equal manifest path",
        ErrorCategory.Validation);

    private static Error NamespaceNotRegistered(string @namespace) => Error.FromMessages(
        $"Shared namespace '{@namespace}' is not registered in namespaceRegistry.",
        $"manifest: '{@namespace}' missing from namespaceRegistry",
        ErrorCategory.NotFound);

    private static Error ManifestFileMissing(string path) => Error.FromMessages(
        "The configuration manifest could not be found.",
        $"manifest: no manifest at '{path}'",
        ErrorCategory.NotFound);

    private static Error VaultNotListed(string path, string vaultName) => Error.FromMessages(
        "The requested vault was not found in the configuration manifest.",
        $"manifest: '{path}' has no keyVaults entry named '{vaultName}'",
        ErrorCategory.NotFound);

    private static Error VaultKindUnregistered(string vault, string kind, IEnumerable<string> registered) => Error.FromMessages(
        "A configured vault is not available in this application.",
        $"manifest: vault '{vault}' is of kind '{kind}', but no ICloudKeyVaultFactory of that kind is registered; "
        + $"registered kinds: {(registered.Any() ? string.Join(", ", registered.Order(StringComparer.Ordinal)) : "none")}",
        ErrorCategory.Validation);
}
