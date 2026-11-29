using System.Diagnostics;
using System.Globalization;
using NyssaAI.Logging.FileLogging;
using OtelLogRecord = OpenTelemetry.Logs.LogRecord;

namespace NyssaAI.Logging.Telemetry;

internal sealed class NyssaOtelLogRecordProcessor : OpenTelemetry.BaseProcessor<OtelLogRecord>
{
    public override void OnEnd(OtelLogRecord logRecord)
    {
        NormalizeTimestamp(logRecord);
        var attributes = logRecord.Attributes?.ToList() ?? [];
        attributes.RemoveAll(attribute => attribute.Key == "{OriginalFormat}");
        SetAttribute(attributes, "code.namespace", logRecord.CategoryName);

        var operation = !string.IsNullOrWhiteSpace(logRecord.EventId.Name)
            ? logRecord.EventId.Name
            : Activity.Current?.OperationName;
        if (!string.IsNullOrWhiteSpace(operation))
        {
            SetAttribute(attributes, "event.name", operation);
        }

        if (logRecord.Exception is not null)
        {
            SetAttribute(attributes, "exception.message", logRecord.Exception.Message);
        }

        logRecord.Attributes = attributes
            .Select(attribute => new KeyValuePair<string, object?>(
                attribute.Key,
                NormalizeAttributeValue(attribute.Value)))
            .ToList();
    }

    private static void NormalizeTimestamp(OtelLogRecord logRecord)
    {
        if (logRecord.Timestamp == DateTime.MinValue)
        {
            return;
        }

        var timestamp = logRecord.Timestamp.Kind switch
        {
            DateTimeKind.Local => logRecord.Timestamp.ToUniversalTime(),
            DateTimeKind.Unspecified => DateTime.SpecifyKind(logRecord.Timestamp, DateTimeKind.Utc),
            _ => logRecord.Timestamp,
        };
        var ticks = timestamp.Ticks - timestamp.Ticks % TimeSpan.TicksPerMillisecond;
        logRecord.Timestamp = new DateTime(ticks, DateTimeKind.Utc);
    }

    private static object? NormalizeAttributeValue(object? value) =>
        value switch
        {
            null or string or bool or byte or sbyte or short or ushort or int or uint or long or ulong => value,
            double number when double.IsFinite(number) => number,
            float number when float.IsFinite(number) => number,
            double number => number.ToString(CultureInfo.InvariantCulture),
            float number => number.ToString(CultureInfo.InvariantCulture),
            decimal number => number.ToString(CultureInfo.InvariantCulture),
            DateTime timestamp => UtcTimestampFormatter.FormatUtcTimestampMilliseconds(timestamp),
            DateTimeOffset timestamp => UtcTimestampFormatter.FormatUtcTimestampMilliseconds(timestamp),
            DateOnly date => UtcTimestampFormatter.FormatUtcDate(date),
            Guid id => id.ToString(),
            Enum enumeration => enumeration.ToString(),
            _ => LogRecordSerializer.SerializeFieldValue(value),
        };

    private static void SetAttribute(
        List<KeyValuePair<string, object?>> attributes,
        string name,
        object? value)
    {
        if (value is null)
        {
            return;
        }

        var index = attributes.FindIndex(attribute => attribute.Key == name);
        var attribute = new KeyValuePair<string, object?>(name, value);
        if (index >= 0)
        {
            attributes[index] = attribute;
            return;
        }

        attributes.Add(attribute);
    }
}
