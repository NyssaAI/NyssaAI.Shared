using System.Text.Json;
using NyssaAI.Configuration.Contracts;
using NyssaAI.Configuration.Recovery;
using NyssaAI.Results;

namespace NyssaAI.Configuration.Values;

/// <summary>
/// Maps broker wire payloads and error responses to configuration contracts and recovery progress.
/// </summary>
internal static class BrokerIpcPayloadMapper
{
    public static Result<string> ExtractValueString(JsonElement? element, string @namespace, string key)
    {
        if (element is not { } el || el.ValueKind == JsonValueKind.Undefined)
        {
            return Result<string>.Failure(Error.FromMessages(
                "The configuration broker response was incomplete.",
                $"broker: response for '{@namespace}/{key}' omitted 'value'",
                ErrorCategory.Unexpected));
        }

        return Result<string>.Success(el.ValueKind == JsonValueKind.String
            ? el.GetString() ?? string.Empty
            : el.GetRawText());
    }

    public static Result<TValue> Deserialize<TValue>(string @namespace, string? key, Func<TValue?> deserialize)
    {
        TValue? deserialized;
        try
        {
            deserialized = deserialize();
        }
        catch (Exception ex) when (ex is JsonException or NotSupportedException)
        {
            return Result<TValue>.Failure(Error.FromExceptions(ex, "The configuration value could not be read.", ErrorCategory.Validation));
        }

        return deserialized is null
            ? Result<TValue>.Failure(ConfigurationStore.ValueWasNull(@namespace, key ?? "namespaceSettings"))
            : Result<TValue>.Success(deserialized);
    }

    public static IReadOnlyList<ConfigurationEntryMetadata> MapMetadata(BrokerIpcEntryMetadata[]? items)
    {
        if (items is null || items.Length == 0)
            return [];

        var list = new List<ConfigurationEntryMetadata>(items.Length);
        foreach (var item in items)
        {
            list.Add(new ConfigurationEntryMetadata
            {
                Key = item.Key ?? string.Empty,
                Provider = item.Provider ?? string.Empty,
                IsSecret = item.IsSecret,
                ReauthRequired = item.ReauthRequired,
            });
        }

        return list;
    }

    public static ConfigurationRecoveryHandle? ImportOptionalHandle(string? token) =>
        string.IsNullOrWhiteSpace(token) ? null : ConfigurationRecoveryHandle.Import(token);

    public static ConfigurationRecoveryStatus ParseRecoveryStatus(string? status) =>
        status?.Trim().ToLowerInvariant() switch
        {
            "completed" => ConfigurationRecoveryStatus.Completed,
            "unfinished" => ConfigurationRecoveryStatus.Unfinished,
            "conflict" => ConfigurationRecoveryStatus.Conflict,
            "manualreconciliation" or "manual_reconciliation" or "manual" => ConfigurationRecoveryStatus.ManualReconciliation,
            _ => ConfigurationRecoveryStatus.Unfinished,
        };

    public static ConfigurationOperationProgress CreateProgress(
        string @namespace,
        ConfigurationOperationKind kind,
        ConfigurationRecoveryStatus status) => new()
        {
            OperationId = Guid.Empty,
            Namespace = @namespace,
            Kind = kind,
            Steps = [],
            Publication = status == ConfigurationRecoveryStatus.Completed
                ? ConfigurationPublicationState.Published
                : ConfigurationPublicationState.Unknown,
            Recovery = status,
        };
}
