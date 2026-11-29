using System.Globalization;

namespace NyssaAI.Logging.FileLogging;

internal static class UtcTimestampFormatter
{
    public static string FormatUtcTimestampMilliseconds(DateTimeOffset timestamp) =>
        timestamp.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture);

    public static string FormatUtcTimestampMilliseconds(DateTime timestamp)
    {
        var normalized = timestamp.Kind == DateTimeKind.Unspecified
            ? DateTime.SpecifyKind(timestamp, DateTimeKind.Utc)
            : timestamp;
        return FormatUtcTimestampMilliseconds(new DateTimeOffset(normalized));
    }

    public static string FormatUtcDate(DateOnly date) =>
        date.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
}
