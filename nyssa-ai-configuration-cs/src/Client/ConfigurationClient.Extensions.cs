using NyssaAI.Configuration.Contracts;
using NyssaAI.Configuration.SecretInput;
using NyssaAI.Results;

namespace NyssaAI.Configuration.Client;

internal sealed partial class ConfigurationClient
{
    // Explicit, per SP10d: the extension surface stays public and documented, but a caller reaches
    // it only by naming IConfigurationOAuthWriter or IConfigurationExtensions, which is the signal they are the second audience.
    ValueTask<Result> IConfigurationOAuthWriter.AuthorizeAsync(
        string @namespace,
        string key,
        OAuthOptions options,
        CancellationToken cancellationToken) =>
        _entries.AuthorizeAsync(@namespace, key, options, cancellationToken);

    ValueTask<Result> IConfigurationOAuthWriter.AuthorizeProviderAsync(
        string provider,
        CancellationToken cancellationToken) =>
        _entries.AuthorizeProviderAsync(provider, cancellationToken);

    ValueTask<Result> IConfigurationOAuthWriter.ReauthorizeAsync(
        string @namespace,
        string key,
        CancellationToken cancellationToken) =>
        _entries.ReauthorizeAsync(@namespace, key, cancellationToken);

    async ValueTask<Result<SecretReceipt>> IConfigurationSecretWriter.CaptureSecretAsync(
        string @namespace,
        string key,
        CaptureSecretOptions? options,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();

        var registered = _entries.GetAvailableSecretProviders();
        IReadOnlyList<string> available;
        if (!string.IsNullOrWhiteSpace(options?.ForcedProvider))
        {
            if (!registered.Contains(options.ForcedProvider, StringComparer.OrdinalIgnoreCase))
            {
                return Result<SecretReceipt>.Failure(Error.FromMessages(
                    "The requested secret storage destination is not available.",
                    $"Forced secret storage provider '{options.ForcedProvider}' is not available.",
                    ErrorCategory.Validation));
            }
            available = [options.ForcedProvider];
        }
        else if (options?.AllowedProviders is { Count: > 0 } allowed)
        {
            available = registered.Where(p => allowed.Contains(p, StringComparer.OrdinalIgnoreCase)).ToList();
            if (available.Count == 0)
            {
                return Result<SecretReceipt>.Failure(Error.FromMessages(
                    "No valid secret storage providers were configured.",
                    "No allowed secret storage providers are available.",
                    ErrorCategory.Validation));
            }
        }
        else
        {
            available = registered;
        }

        var preferred = options?.ForcedProvider ?? options?.PreferredProvider;
        if (string.IsNullOrWhiteSpace(preferred) || !available.Contains(preferred, StringComparer.OrdinalIgnoreCase))
            preferred = available.Contains("aesLocal", StringComparer.OrdinalIgnoreCase) ? "aesLocal" : available[0];

        var inputProvider = options?.InputProvider ?? new AdaptiveSecretInputProvider(options?.Mode ?? SecretCaptureMode.Auto);
        var promptMessage = options?.PromptMessage ?? $"Enter secret for {@namespace}:{key}";
        var timeout = options?.Timeout ?? TimeSpan.FromMinutes(2);
        var confirm = options?.Confirm ?? true;

        var request = new SecretPromptRequest
        {
            Namespace = @namespace,
            Key = key,
            PromptMessage = promptMessage,
            AvailableProviders = available,
            PreferredProvider = preferred,
            Confirm = confirm,
            Timeout = timeout,
        };

        var captureResult = await inputProvider.CaptureAsync(request, cancellationToken).ConfigureAwait(false);
        if (captureResult.IsFailure)
            return Result<SecretReceipt>.Failure(captureResult.Errors);

        using var capturedSecret = captureResult.Value;
        var destination = capturedSecret.SelectedProvider;

        var saveResult = await _entries.SetAsync(
            @namespace,
            key,
            capturedSecret.ValueString,
            destination,
            cancellationToken).ConfigureAwait(false);

        if (saveResult.IsFailure)
            return Result<SecretReceipt>.Failure(saveResult.Errors);

        return Result<SecretReceipt>.Success(new SecretReceipt
        {
            Namespace = @namespace,
            Key = key,
            Provider = destination,
            StoredAt = DateTimeOffset.UtcNow,
        });
    }
}
