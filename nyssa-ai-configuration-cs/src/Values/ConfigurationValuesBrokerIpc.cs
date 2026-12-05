using System.Diagnostics.CodeAnalysis;
using System.Text.Json;
using System.Text.Json.Serialization.Metadata;
using Microsoft.Extensions.Logging;
using NyssaAI.Configuration.Client;
using NyssaAI.Configuration.Contracts;
using NyssaAI.Configuration.Recovery;
using NyssaAI.Results;

namespace NyssaAI.Configuration.Values;

/// <summary>
/// Routes configuration value operations to the host-local configuration broker over IPC
/// without creating local directories or accessing the caller's OS keyring.
/// </summary>
internal sealed class ConfigurationValuesBrokerIpc : IConfigurationValues
{
    private const string ModeConfig = "config";
    private const string OpenGenericJustification =
        "TValue is caller-supplied and cannot be enumerated into a source-generated context at this project's compile time; "
        + "callers publishing with Native AOT use the overload that takes a JsonTypeInfo<TValue>.";

    private readonly string _applicationName;
    private readonly BrokerIpcTransport _transport;

    /// <summary>Creates a broker-backed configuration value store for one application.</summary>
    public ConfigurationValuesBrokerIpc(
        string applicationName,
        string? endpoint,
        TimeSpan? timeout = null,
        ILogger? logger = null,
        TimeProvider? timeProvider = null)
    {
        _applicationName = applicationName;
        _transport = new BrokerIpcTransport(endpoint, timeout, logger, timeProvider);
    }

    /// <inheritdoc/>
    public async ValueTask<Result<string>> GetAsync(string @namespace, string key, CancellationToken cancellationToken = default)
    {
        var (outcome, _) = await SendAsync("get", @namespace, key: key, cancellationToken: cancellationToken).ConfigureAwait(false);
        return outcome.IsFailure
            ? Result<string>.Failure(outcome.Errors)
            : BrokerIpcPayloadMapper.ExtractValueString(outcome.Value.Value, @namespace, key);
    }

    /// <inheritdoc/>
    public async ValueTask<Result> SetAsync(
        string @namespace,
        string key,
        string value,
        string? provider = null,
        CancellationToken cancellationToken = default)
    {
        var (outcome, _) = await SendAsync(
            "set",
            @namespace,
            key: key,
            value: value,
            provider: string.IsNullOrEmpty(provider) ? null : provider,
            cancellationToken: cancellationToken).ConfigureAwait(false);

        return outcome.IsFailure ? Result.Failure(outcome.Errors) : Result.Success();
    }

    /// <inheritdoc/>
    public async ValueTask<Result<ConfigurationRemoval>> RemoveAsync(
        string @namespace,
        string key,
        CancellationToken cancellationToken = default)
    {
        var (outcome, _) = await SendAsync("remove", @namespace, key: key, cancellationToken: cancellationToken).ConfigureAwait(false);
        return outcome.IsFailure
            ? Result<ConfigurationRemoval>.Failure(outcome.Errors)
            : Result<ConfigurationRemoval>.Success(new ConfigurationRemoval
            {
                RemoteValueRemains = outcome.Value.Removal?.RemoteValueRemains ?? false,
            });
    }

    /// <inheritdoc/>
    public ValueTask<Result> ReauthorizeAsync(string @namespace, string key, CancellationToken cancellationToken = default) =>
        ValueTask.FromResult(Result.Failure(InteractiveOAuthNotSupported));

    /// <inheritdoc/>
    public ValueTask<Result> AuthorizeAsync(string @namespace, string key, OAuthOptions options, CancellationToken cancellationToken = default) =>
        ValueTask.FromResult(Result.Failure(InteractiveOAuthNotSupported));

    /// <inheritdoc/>
    public ValueTask<Result> AuthorizeProviderAsync(string provider, CancellationToken cancellationToken = default) =>
        ValueTask.FromResult(Result.Failure(InteractiveOAuthNotSupported));

    /// <inheritdoc/>
    public async ValueTask<Result<IReadOnlyList<string>>> ListAsync(string @namespace, CancellationToken cancellationToken = default)
    {
        var (outcome, _) = await SendAsync("list", @namespace, cancellationToken: cancellationToken).ConfigureAwait(false);
        return outcome.IsFailure
            ? Result<IReadOnlyList<string>>.Failure(outcome.Errors)
            : Result<IReadOnlyList<string>>.Success(outcome.Value.Keys ?? []);
    }

    /// <inheritdoc/>
    public async ValueTask<Result<IReadOnlyList<ConfigurationEntryMetadata>>> ListEntryMetadataAsync(
        string @namespace,
        CancellationToken cancellationToken = default)
    {
        var (outcome, _) = await SendAsync("listMetadata", @namespace, cancellationToken: cancellationToken).ConfigureAwait(false);
        return outcome.IsFailure
            ? Result<IReadOnlyList<ConfigurationEntryMetadata>>.Failure(outcome.Errors)
            : Result<IReadOnlyList<ConfigurationEntryMetadata>>.Success(BrokerIpcPayloadMapper.MapMetadata(outcome.Value.Metadata));
    }

    /// <inheritdoc/>
    [RequiresUnreferencedCode(OpenGenericJustification)]
    [RequiresDynamicCode(OpenGenericJustification)]
    public async ValueTask<Result<TValue>> GetAsAsync<TValue>(
        string @namespace,
        string? key,
        CancellationToken cancellationToken = default)
    {
        var prepared = await ReadJsonPayloadAsync<TValue>(@namespace, key, cancellationToken).ConfigureAwait(false);
        return prepared.IsFailure
            ? Result<TValue>.Failure(prepared.Errors)
            : BrokerIpcPayloadMapper.Deserialize(@namespace, key, () => JsonSerializer.Deserialize<TValue>(prepared.Value));
    }

    /// <inheritdoc/>
    public async ValueTask<Result<TValue>> GetAsAsync<TValue>(
        string @namespace,
        string? key,
        JsonTypeInfo<TValue> typeInfo,
        CancellationToken cancellationToken = default)
    {
        var prepared = await ReadJsonPayloadAsync<TValue>(@namespace, key, cancellationToken).ConfigureAwait(false);
        return prepared.IsFailure
            ? Result<TValue>.Failure(prepared.Errors)
            : BrokerIpcPayloadMapper.Deserialize(@namespace, key, () => JsonSerializer.Deserialize(prepared.Value, typeInfo));
    }

    /// <inheritdoc/>
    [RequiresUnreferencedCode(OpenGenericJustification)]
    [RequiresDynamicCode(OpenGenericJustification)]
    public ValueTask<ConfigurationAttempt> SetAsAsync<TValue>(
        string @namespace,
        string? key,
        TValue value,
        string? provider = null,
        CancellationToken cancellationToken = default) =>
        WriteSerializedAsync(@namespace, key, () => JsonSerializer.Serialize(value), provider, replaceNamespace: true, cancellationToken);

    /// <inheritdoc/>
    [RequiresUnreferencedCode(OpenGenericJustification)]
    [RequiresDynamicCode(OpenGenericJustification)]
    public ValueTask<ConfigurationAttempt> MergeSettingsAsync<TValue>(
        string @namespace,
        TValue value,
        CancellationToken cancellationToken = default) =>
        WriteSerializedAsync(@namespace, null, () => JsonSerializer.Serialize(value), null, replaceNamespace: false, cancellationToken);

    /// <inheritdoc/>
    public ValueTask<ConfigurationAttempt> SetAsAsync<TValue>(
        string @namespace,
        string? key,
        TValue value,
        JsonTypeInfo<TValue> typeInfo,
        string? provider = null,
        CancellationToken cancellationToken = default) =>
        WriteSerializedAsync(@namespace, key, () => JsonSerializer.Serialize(value, typeInfo), provider, replaceNamespace: true, cancellationToken);

    /// <inheritdoc/>
    public ValueTask<ConfigurationAttempt> MergeSettingsAsync<TValue>(
        string @namespace,
        JsonTypeInfo<TValue> typeInfo,
        TValue value,
        CancellationToken cancellationToken = default) =>
        WriteSerializedAsync(@namespace, null, () => JsonSerializer.Serialize(value, typeInfo), null, replaceNamespace: false, cancellationToken);

    /// <inheritdoc/>
    public async ValueTask<ConfigurationAttempt<ConfigurationMove>> MoveAsync(
        string @namespace,
        string key,
        string? toProvider = null,
        CancellationToken cancellationToken = default)
    {
        var trimmedProvider = toProvider?.Trim();
        var targetProvider = string.IsNullOrEmpty(trimmedProvider)
            || string.Equals(trimmedProvider, "Default", StringComparison.OrdinalIgnoreCase)
            || string.Equals(trimmedProvider, "literal", StringComparison.OrdinalIgnoreCase)
            ? null
            : trimmedProvider;
        var (outcome, token) = await SendAsync("move", @namespace, key: key, provider: targetProvider, cancellationToken: cancellationToken)
            .ConfigureAwait(false);
        var recoveryHandle = BrokerIpcPayloadMapper.ImportOptionalHandle(token);

        if (outcome.IsFailure)
        {
            return new ConfigurationAttempt<ConfigurationMove>
            {
                Result = Result<ConfigurationMove>.Failure(outcome.Errors),
                Progress = recoveryHandle is null ? null : BrokerIpcPayloadMapper.CreateProgress(@namespace, ConfigurationOperationKind.Move, ConfigurationRecoveryStatus.Unfinished),
                RecoveryHandle = recoveryHandle,
            };
        }

        return Result<ConfigurationMove>.Success(new ConfigurationMove
        {
            Namespace = @namespace,
            Key = key,
            From = outcome.Value.Move?.From ?? string.Empty,
            To = outcome.Value.Move?.To ?? (targetProvider ?? string.Empty),
            SourceWithdrawn = outcome.Value.Move?.SourceWithdrawn ?? true,
            RecoveryHandle = recoveryHandle,
        });
    }

    /// <inheritdoc/>
    public async ValueTask<ConfigurationAttempt<ConfigurationRecoveryOutcome>> RecoverAsync(
        ConfigurationRecoveryHandle handle,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(handle);

        var (outcome, nextToken) = await SendAsync("recover", string.Empty, recoveryHandle: handle.Export(), cancellationToken: cancellationToken)
            .ConfigureAwait(false);
        var nextHandle = BrokerIpcPayloadMapper.ImportOptionalHandle(nextToken);

        if (outcome.IsFailure)
        {
            return new ConfigurationAttempt<ConfigurationRecoveryOutcome>
            {
                Result = Result<ConfigurationRecoveryOutcome>.Failure(outcome.Errors),
                Progress = nextHandle is null ? null : BrokerIpcPayloadMapper.CreateProgress(string.Empty, ConfigurationOperationKind.Replace, ConfigurationRecoveryStatus.Unfinished),
                RecoveryHandle = nextHandle,
            };
        }

        var status = BrokerIpcPayloadMapper.ParseRecoveryStatus(outcome.Value.Recovery?.Status);
        var progress = BrokerIpcPayloadMapper.CreateProgress(string.Empty, ConfigurationOperationKind.Replace, status);
        return Result<ConfigurationRecoveryOutcome>.Success(new ConfigurationRecoveryOutcome
        {
            Status = status,
            Progress = progress,
            RecoveryHandle = nextHandle,
        });
    }

    /// <inheritdoc/>
    public IReadOnlyList<string> GetAvailableSecretProviders() => ["aesLocal", "literal"];

    /// <inheritdoc/>
    public void ClearCache()
    {
    }

    private ValueTask<(Result<BrokerIpcResponse> Result, string? RecoveryHandle)> SendAsync(
        string operation,
        string @namespace,
        string? key = null,
        string? value = null,
        string? provider = null,
        bool? json = null,
        string? recoveryHandle = null,
        CancellationToken cancellationToken = default) =>
        _transport.SendAsync(
            new BrokerIpcRequest
            {
                Mode = ModeConfig,
                Operation = operation,
                Application = _applicationName,
                Namespace = @namespace,
                Key = key,
                Value = value,
                Provider = provider,
                Json = json,
                RecoveryHandle = recoveryHandle,
            },
            cancellationToken);

    private async ValueTask<Result<string>> ReadJsonPayloadAsync<TValue>(
        string @namespace,
        string? key,
        CancellationToken cancellationToken)
    {
        var operation = key is null ? "getNamespace" : "get";
        var (outcome, _) = await SendAsync(operation, @namespace, key: key, cancellationToken: cancellationToken).ConfigureAwait(false);
        if (outcome.IsFailure)
            return Result<string>.Failure(outcome.Errors);

        var extracted = BrokerIpcPayloadMapper.ExtractValueString(outcome.Value.Value, @namespace, key ?? "namespaceSettings");
        if (extracted.IsFailure)
            return extracted;

        return key is not null && typeof(TValue) == typeof(string) && outcome.Value.Json != true
            ? Result<string>.Success(JsonSerializer.Serialize(extracted.Value, BrokerIpcJsonContext.Default.String))
            : extracted;
    }

    private async ValueTask<ConfigurationAttempt> WriteSerializedAsync(
        string @namespace,
        string? key,
        Func<string> serialize,
        string? provider,
        bool replaceNamespace,
        CancellationToken cancellationToken)
    {
        string serialized;
        try
        {
            serialized = serialize();
        }
        catch (Exception ex) when (ex is JsonException or NotSupportedException)
        {
            return Result.Failure(Error.FromExceptions(ex, "The configuration value could not be stored.", ErrorCategory.Validation));
        }

        var operation = key is not null ? "set" : (replaceNamespace ? "setNamespace" : "mergeNamespace");
        var kind = key is not null || replaceNamespace ? ConfigurationOperationKind.Replace : ConfigurationOperationKind.Merge;
        var (outcome, recoveryToken) = await SendAsync(
            operation,
            @namespace,
            key: key,
            value: serialized,
            provider: key is null || string.IsNullOrEmpty(provider) ? null : provider,
            json: key is not null ? true : null,
            cancellationToken: cancellationToken).ConfigureAwait(false);

        if (outcome.IsSuccess)
            return Result.Success();

        var recoveryHandle = BrokerIpcPayloadMapper.ImportOptionalHandle(recoveryToken);
        return new ConfigurationAttempt
        {
            Result = Result.Failure(outcome.Errors),
            Progress = recoveryHandle is null ? null : BrokerIpcPayloadMapper.CreateProgress(@namespace, kind, ConfigurationRecoveryStatus.Unfinished),
            RecoveryHandle = recoveryHandle,
        };
    }

    private static Error InteractiveOAuthNotSupported { get; } = Error.FromMessages(
        "Interactive sign-in is not supported in broker mode.",
        "configuration: interactive OAuth authorization is not available when routing through the configuration broker",
        ErrorCategory.Validation);
}
