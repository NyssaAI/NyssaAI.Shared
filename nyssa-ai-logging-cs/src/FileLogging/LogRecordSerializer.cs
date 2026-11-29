using System.Collections;
using System.Text.Json;

namespace NyssaAI.Logging.FileLogging;

/// <summary>
/// Serializes a <see cref="LogRecord"/> to a single UTF-8 JSON line using <see cref="Utf8JsonWriter"/>
/// without reflection so file logging stays safe under trimming and Native AOT.
/// </summary>
internal static class LogRecordSerializer
{
    internal static string SerializeFieldValue(object value)
    {
        using var buffer = new MemoryStream();
        using (var json = new Utf8JsonWriter(buffer))
        {
            WriteValue(json, value);
        }

        return System.Text.Encoding.UTF8.GetString(buffer.ToArray());
    }

    /// <summary>
    /// Serialize a record to one UTF-8 JSON line. Written field by field with
    /// Utf8JsonWriter rather than JsonSerializer, because reflection-based serialization is
    /// not safe under trimming or native AOT.
    /// </summary>
    public static byte[] Serialize(LogRecord record)
    {
        using var buffer = new MemoryStream();

        using (var json = new Utf8JsonWriter(buffer))
        {
            json.WriteStartObject();
            json.WriteString("Timestamp", record.Timestamp);
            json.WriteString("Level", record.Level);
            json.WriteString("Message", record.Message);
            json.WriteString("Module", record.Module);
            json.WriteString("Operation", record.Operation);

            json.WriteString("Exception", record.Exception);

            json.WriteStartObject("AdditionalFields");
            foreach (var field in record.AdditionalFields)
            {
                WriteField(json, field.Key, field.Value);
            }

            json.WriteEndObject();
            json.WriteEndObject();
        }

        return buffer.ToArray();
    }

    /// <summary>
    /// Write one structured field. Values arrive as object from the logging state, so each
    /// supported type is matched explicitly; anything else is written as text.
    /// </summary>
    private static void WriteField(Utf8JsonWriter json, string name, object? value)
    {
        json.WritePropertyName(name);
        WriteValue(json, value);
    }

    private static void WriteValue(Utf8JsonWriter json, object? value)
    {
        if (value is JsonElement element)
        {
            element.WriteTo(json);
            return;
        }

        if (value is JsonDocument document)
        {
            document.RootElement.WriteTo(json);
            return;
        }

        if (value is IEnumerable<KeyValuePair<string, object?>> fields)
        {
            json.WriteStartObject();
            foreach (var field in fields)
            {
                WriteField(json, field.Key, field.Value);
            }
            json.WriteEndObject();
            return;
        }

        if (value is IDictionary dictionary)
        {
            json.WriteStartObject();
            foreach (DictionaryEntry field in dictionary)
            {
                WriteField(json, field.Key?.ToString() ?? string.Empty, field.Value);
            }
            json.WriteEndObject();
            return;
        }

        if (value is IEnumerable values && value is not string)
        {
            json.WriteStartArray();
            foreach (var item in values)
            {
                WriteValue(json, item);
            }
            json.WriteEndArray();
            return;
        }

        switch (value)
        {
            case null:
                json.WriteNullValue();
                break;
            case string text:
                json.WriteStringValue(text);
                break;
            case bool flag:
                json.WriteBooleanValue(flag);
                break;
            case int number:
                json.WriteNumberValue(number);
                break;
            case long number:
                json.WriteNumberValue(number);
                break;
            case uint number:
                json.WriteNumberValue(number);
                break;
            case ulong number:
                json.WriteNumberValue(number);
                break;
            case short number:
                json.WriteNumberValue(number);
                break;
            case ushort number:
                json.WriteNumberValue(number);
                break;
            case byte number:
                json.WriteNumberValue(number);
                break;
            case sbyte number:
                json.WriteNumberValue(number);
                break;
            case double number:
                WriteNumber(json, number);
                break;
            case float number:
                WriteNumber(json, number);
                break;
            case decimal number:
                json.WriteNumberValue(number);
                break;
            case DateTime timestamp:
                json.WriteStringValue(UtcTimestampFormatter.FormatUtcTimestampMilliseconds(timestamp));
                break;
            case DateTimeOffset timestamp:
                json.WriteStringValue(UtcTimestampFormatter.FormatUtcTimestampMilliseconds(timestamp));
                break;
            case DateOnly date:
                json.WriteStringValue(UtcTimestampFormatter.FormatUtcDate(date));
                break;
            case Guid id:
                json.WriteStringValue(id);
                break;
            default:
                json.WriteStringValue(value.ToString() ?? string.Empty);
                break;
        }
    }

    private static void WriteNumber(Utf8JsonWriter json, double value)
    {
        if (double.IsFinite(value))
        {
            json.WriteNumberValue(value);
            return;
        }

        json.WriteStringValue(value.ToString(System.Globalization.CultureInfo.InvariantCulture));
    }

    private static void WriteNumber(Utf8JsonWriter json, float value)
    {
        if (float.IsFinite(value))
        {
            json.WriteNumberValue(value);
            return;
        }

        json.WriteStringValue(value.ToString(System.Globalization.CultureInfo.InvariantCulture));
    }
}
