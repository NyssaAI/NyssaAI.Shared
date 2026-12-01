using System.ComponentModel;
using System.Diagnostics;
using System.Text.Json;
using NyssaAI.Configuration.Contracts;
using NyssaAI.Results;

namespace NyssaAI.Configuration.CloudKeyVaults.Bitwarden;

public sealed partial class CloudKeyVaultBitwarden
{
    private void NotifyListedSecrets(List<BwsSecretEntry> items)
    {
        var callback = _onSecretListed;
        if (callback is null)
            return;

        foreach (var item in items)
        {
            if (item.Value is null)
                continue;
            if (!string.IsNullOrWhiteSpace(item.Id))
                callback(item.Id.Trim(), item.Value);
            var resolvedKey = item.ResolvedKey;
            if (!string.IsNullOrWhiteSpace(resolvedKey))
            {
                var trimmed = resolvedKey.Trim();
                callback(trimmed, item.Value);
                var dotIndex = trimmed.IndexOf('.', StringComparison.Ordinal);
                if (dotIndex > 0 && !trimmed.Contains('/', StringComparison.Ordinal))
                    callback(string.Concat(trimmed.AsSpan(0, dotIndex), "/", trimmed.AsSpan(dotIndex + 1)), item.Value);
            }
        }
    }

    private async ValueTask<Result<IReadOnlyDictionary<string, string>>> ResolveEnvironmentAsync(
        CancellationToken cancellationToken)
    {
        string? token = _accessToken;
        if (_tokens is not null)
        {
            var resolved = await _tokens.GetAccessTokenAsync(cancellationToken).ConfigureAwait(false);
            if (resolved.IsFailure)
                return Result<IReadOnlyDictionary<string, string>>.Failure(resolved.Errors);
            token = resolved.Value;
        }

        if (string.IsNullOrWhiteSpace(token))
            return Result<IReadOnlyDictionary<string, string>>.Failure(AccessTokenRequired(_name));

        var env = new Dictionary<string, string>(StringComparer.Ordinal) { [AccessTokenEnvironmentVariable] = token };
        if (!string.IsNullOrWhiteSpace(_organizationId))
            env[OrganizationIdEnvironmentVariable] = _organizationId;
        if (!string.IsNullOrWhiteSpace(_serverUrl))
            env[ServerUrlEnvironmentVariable] = _serverUrl;

        return Result<IReadOnlyDictionary<string, string>>.Success(env);
    }

    private async ValueTask<Result<List<BwsSecretEntry>>> ListSecretEntriesAsync(
        IReadOnlyDictionary<string, string> env,
        CancellationToken cancellationToken)
    {
        IReadOnlyList<string> args = string.IsNullOrWhiteSpace(_projectId)
            ? ["secret", "list", "--output", "json"]
            : ["secret", "list", _projectId, "--output", "json"];

        var output = await _runner(_binaryPath, args, env, cancellationToken).ConfigureAwait(false);
        if (output.IsFailure)
        {
            var message = output.Errors[0].TechnicalMessage;
            if (message.Contains("404", StringComparison.Ordinal) && message.Contains("not found", StringComparison.OrdinalIgnoreCase))
                return Result<List<BwsSecretEntry>>.Success([]);
            return Result<List<BwsSecretEntry>>.Failure(output.Errors);
        }

        try
        {
            var items = JsonSerializer.Deserialize(output.Value, BwsJsonContext.Default.ListBwsSecretEntry);
            return items is null
                ? Result<List<BwsSecretEntry>>.Failure(InvalidPayload(_name, "empty secret list response"))
                : Result<List<BwsSecretEntry>>.Success(items);
        }
        catch (JsonException exception)
        {
            return Result<List<BwsSecretEntry>>.Failure(InvalidPayload(_name, exception.Message));
        }
    }

    private static BwsSecretEntry? FindMatchingItem(List<BwsSecretEntry> items, ConfigurationPointer pointer)
    {
        var slashKey = pointer.Value;
        var dotKey = $"{pointer.Namespace}.{pointer.Key}";
        return items.FirstOrDefault(item =>
            string.Equals(item.ResolvedKey, slashKey, StringComparison.Ordinal)
            || string.Equals(item.ResolvedKey, dotKey, StringComparison.Ordinal)
            || string.Equals(item.Id, slashKey, StringComparison.Ordinal));
    }

    private static string? TryGetSetting(IDictionary<string, string> dictionary, string key) =>
        dictionary.TryGetValue(key, out var value) && !string.IsNullOrWhiteSpace(value) ? value.Trim() : null;

    private async ValueTask<Result<string>> RunProcessAsync(
        string binaryPath,
        IReadOnlyList<string> arguments,
        IReadOnlyDictionary<string, string> environment,
        CancellationToken cancellationToken)
    {
        var startInfo = new ProcessStartInfo
        {
            FileName = binaryPath, RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false, CreateNoWindow = true,
        };
        foreach (var argument in arguments) startInfo.ArgumentList.Add(argument);
        foreach (var (key, value) in environment) startInfo.Environment[key] = value;

        using var process = new Process { StartInfo = startInfo };
        try { process.Start(); }
        catch (Exception exception) when (exception is Win32Exception or FileNotFoundException or InvalidOperationException)
        {
            return Result<string>.Failure(CommandFailed(_name, $"CLI binary could not be started ({exception.GetType().Name})"));
        }

        var stdOutTask = process.StandardOutput.ReadToEndAsync(cancellationToken);
        var stdErrTask = process.StandardError.ReadToEndAsync(cancellationToken);
        await process.WaitForExitAsync(cancellationToken).ConfigureAwait(false);
        var stdOut = await stdOutTask.ConfigureAwait(false);
        var stdErr = (await stdErrTask.ConfigureAwait(false)).Trim();

        if (process.ExitCode == 0)
            return Result<string>.Success(stdOut);

        var category = stdErr.Contains("401", StringComparison.Ordinal) || stdErr.Contains("403", StringComparison.Ordinal)
            || stdErr.Contains("unauthorized", StringComparison.OrdinalIgnoreCase) || stdErr.Contains("unauthenticated", StringComparison.OrdinalIgnoreCase)
            ? ErrorCategory.Forbidden
            : ErrorCategory.Unavailable;

        return Result<string>.Failure(CommandFailed(_name, $"exit code {process.ExitCode}: {stdErr}", category));
    }
}
