using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using NyssaAI.Logging.Configuration;
using NyssaAI.Logging.UseCaseTests.Domain;
using NyssaAI.Logging.UseCaseTests.Fixtures;
using OpenTelemetry.Logs;
using Xunit;

namespace NyssaAI.Logging.UseCaseTests;

/// <summary>Send an application's logging to a rotating JSON file it can search later.</summary>
public sealed class LoggingTutorials
{
    /// <summary>Add Nyssa's JSON file to the logging an application already configures.
    /// There is no Nyssa logger to resolve: a class asks for ILogger&lt;T&gt; as it always would,
    /// and this package is one more destination the host writes to.
    /// </summary>
    [Fact]
    public void Write_Logs_To_A_Json_File()
    {
        // Arrange
        // Configure Microsoft logging as usual, and name a file for Nyssa to write
        using (var workspace = new LogWorkspace())
        {
            var services = new ServiceCollection()
                .AddLogging(builder =>
                    builder.SetMinimumLevel(LogLevel.Information).AddNyssaJsonFile(workspace.LogPath)
                )
                .AddScoped<OrderService>();

            // Act
            using (var provider = ServiceContainer.BuildValidated(services))
            using (var scope = provider.Services.CreateScope())
            {
                // The class takes the framework's own logger; nothing in it names Nyssa
                scope.ServiceProvider.GetRequiredService<OrderService>().Place(1042);
            }

            // Assert
            // The container is closed, so the file is flushed and can be read
            var record = Assert.Single(workspace.ReadRecords());
            Assert.Equal("Information", record.GetProperty("Level").GetString());
            Assert.Equal("Order 1042 placed", record.GetProperty("Message").GetString());
            // Module is the logger's category, which for ILogger<OrderService> names the class
            Assert.Equal(typeof(OrderService).FullName, record.GetProperty("Module").GetString());
        }
    }

    /// <summary>Configure logging in one call, for an application that configures none of its own.
    /// Standard error is set up by default; naming a file adds the rotating JSON log alongside it.
    /// The returned logging builder exposes Services to continue application registration.
    /// </summary>
    [Fact]
    public void Configure_Logging_In_One_Call()
    {
        // Arrange
        using (var stderr = new StderrCapture())
        using (var workspace = new LogWorkspace())
        {
            var services = new ServiceCollection()
                .AddNyssaLogging(workspace.LogPath, LogLevel.Information)
                .Services.AddScoped<OrderService>();

            // Act
            using (var provider = ServiceContainer.BuildValidated(services))
            using (var scope = provider.Services.CreateScope())
            {
                scope.ServiceProvider.GetRequiredService<OrderService>().Place(1042);
            }

            // Assert
            // Both configured destinations received the record.
            Assert.Contains("Order 1042 placed", stderr.Text, StringComparison.Ordinal);
            var record = Assert.Single(workspace.ReadRecords());
            Assert.Equal("Order 1042 placed", record.GetProperty("Message").GetString());
        }
    }

    /// <summary>Log to standard error alone, writing nothing to disk.
    /// Omit the file path for an interactive tool, a container that ships its stderr elsewhere, or
    /// a test: logging is configured and nothing touches the filesystem.
    /// </summary>
    [Fact]
    public void Log_To_Standard_Error_Only()
    {
        // Arrange
        using (var stderr = new StderrCapture())
        using (var workspace = new LogWorkspace())
        {
            var services = new ServiceCollection().AddNyssaLogging(minimumLevel: LogLevel.Information).Services;

            // Act
            using (var provider = ServiceContainer.BuildValidated(services))
            {
                var logger = provider.Services.GetRequiredService<ILogger<LoggingTutorials>>();
                logger.LogInformation("Inventory checked for {Sku}", "ABC-123");
                logger.LogDebug("This debug message must be filtered out");
            }

            // Assert
            Assert.Contains("Inventory checked for ABC-123", stderr.Text, StringComparison.Ordinal);
            Assert.DoesNotContain("This debug message", stderr.Text, StringComparison.Ordinal);
            // No file was named, so none was created
            Assert.False(File.Exists(workspace.LogPath));
        }
    }

    /// <summary>Chain file and terminal destinations with the real OpenTelemetry provider.</summary>
    [Fact]
    public void Chain_Destinations_And_OpenTelemetry()
    {
        using (var stdout = new StdoutCapture())
        using (var stderr = new StderrCapture())
        using (var workspace = new LogWorkspace())
        {
            var records = new List<OpenTelemetry.Logs.LogRecord>();
            var services = new ServiceCollection();
            services
                .AddNyssaLogging()
                .WithRotatingJsonLog(workspace.LogPath)
                .WithStdErr()
                .WithConsole()
                .AddOpenTelemetry(options => options.AddInMemoryExporter(records));
            using (var provider = ServiceContainer.BuildValidated(services))
            {
                provider
                    .Services.GetRequiredService<ILogger<LoggingTutorials>>()
                    .LogInformation("Order {OrderId} placed", 1042);
            }

            Assert.Contains("Order 1042 placed", stdout.Text, StringComparison.Ordinal);
            Assert.Contains("Order 1042 placed", stderr.Text, StringComparison.Ordinal);
            var telemetry = Assert.Single(records);
            Assert.Equal("Order {OrderId} placed", telemetry.Body);
            Assert.Equal(typeof(LoggingTutorials).FullName, telemetry.CategoryName);
            Assert.Contains(telemetry.Attributes!, field => field.Key == "OrderId" && Equals(field.Value, 1042));
            var file = Assert.Single(
                Directory.GetFiles(
                    Path.GetDirectoryName(workspace.LogPath)!,
                    "*-" + Path.GetFileName(workspace.LogPath)
                )
            );
            using (var json = System.Text.Json.JsonDocument.Parse(Assert.Single(File.ReadAllLines(file))))
            {
                Assert.Equal("Order 1042 placed", json.RootElement.GetProperty("Message").GetString());
            }
        }
    }

    /// <summary>Configure Nyssa's provider-neutral OpenTelemetry logging path with an application exporter.</summary>
    [Fact]
    public void AddNyssaLogging_WithOtelEnabled_ExportsStructuredLogs()
    {
        using var stderr = new StderrCapture();
        var records = new List<OpenTelemetry.Logs.LogRecord>();
        var services = new ServiceCollection();

        services.AddNyssaLogging(
            enableOtel: true,
            configureOtel: options => options.AddInMemoryExporter(records)
        );

        using (var provider = ServiceContainer.BuildValidated(services))
        {
            provider
                .Services.GetRequiredService<ILogger<LoggingTutorials>>()
                .LogError(
                    new EventId(42, "OrderAccepted"),
                    new InvalidOperationException("payment declined"),
                    "Order {OrderId} placed with {Details}",
                    1042,
                    new Dictionary<string, object>
                    {
                        ["currency"] = "USD",
                        ["approved"] = true,
                        ["occurredAt"] = new DateTimeOffset(
                            2026,
                            11,
                            29,
                            17,
                            52,
                            27,
                            629,
                            TimeSpan.FromHours(2)
                        ),
                        ["ratio"] = double.PositiveInfinity,
                    }
                );
        }

        var telemetry = Assert.Single(records);
        Assert.Equal("Order {OrderId} placed with {Details}", telemetry.Body);
        Assert.Contains(telemetry.Attributes!, field => field.Key == "OrderId" && Equals(field.Value, 1042));
        Assert.Contains(
            telemetry.Attributes!,
            field => field.Key == "Details"
                && Equals(
                    field.Value,
                    "{\"currency\":\"USD\",\"approved\":true,\"occurredAt\":\"2026-11-29T15:52:27.629Z\",\"ratio\":\"Infinity\"}"
                )
        );
        Assert.Contains(
            telemetry.Attributes!,
            field => field.Key == "code.namespace" && Equals(field.Value, typeof(LoggingTutorials).FullName)
        );
        Assert.Contains(
            telemetry.Attributes!,
            field => field.Key == "event.name" && Equals(field.Value, "OrderAccepted")
        );
        Assert.DoesNotContain(telemetry.Attributes!, field => field.Key == "{OriginalFormat}");
        Assert.Contains(
            telemetry.Attributes!,
            field => field.Key == "exception.message" && Equals(field.Value, "payment declined")
        );
        Assert.Equal(typeof(LoggingTutorials).FullName, telemetry.CategoryName);
        Assert.Equal(DateTimeKind.Utc, telemetry.Timestamp.Kind);
        Assert.Equal(0, telemetry.Timestamp.Ticks % TimeSpan.TicksPerMillisecond);
    }

    /// <summary>Log a message whose values become searchable fields instead of text.
    /// Name the event with an EventId and put values in {Placeholders} rather than string-formatting
    /// them in. Nyssa writes the event name as Operation and each placeholder as a typed entry in
    /// AdditionalFields, so a log search can filter on OrderId = 1042 instead of pattern-matching
    /// the message.
    /// </summary>
    [Fact]
    public void Log_Structured_Messages()
    {
        // Arrange
        using (var workspace = new LogWorkspace())
        {
            var services = new ServiceCollection().AddLogging(builder =>
                builder.SetMinimumLevel(LogLevel.Information).AddNyssaJsonFile(workspace.LogPath)
            );

            // Act
            using (var provider = ServiceContainer.BuildValidated(services))
            {
                var logger = provider.Services.GetRequiredService<ILogger<LoggingTutorials>>();
                // Name the event, then give every searchable value its own {Placeholder}.
                // Pass the values, not the object: an object as a single placeholder is written as text.
                logger.LogInformation(
                    new EventId(10, "OrderAccepted"),
                    "Order {OrderId} accepted for {Amount}, shipping {Shipping} to {City}, {Region} {PostalCode}",
                    1042,
                    39.50m,
                    ShippingService.Express,
                    "Seattle",
                    "WA",
                    "98101"
                );
            }

            // Assert
            var record = Assert.Single(workspace.ReadRecords());
            Assert.Equal("OrderAccepted", record.GetProperty("Operation").GetString());
            var fields = record.GetProperty("AdditionalFields");
            Assert.Equal(1042, fields.GetProperty("OrderId").GetInt32()); // int stays a number
            Assert.Equal(39.50m, fields.GetProperty("Amount").GetDecimal()); // decimal stays a number
            Assert.Equal("Express", fields.GetProperty("Shipping").GetString()); // enum is written as its name
            Assert.Equal("Seattle", fields.GetProperty("City").GetString()); // each address part is its own field
            Assert.Equal("98101", fields.GetProperty("PostalCode").GetString());
        }
    }

    /// <summary>Choose which records reach the file.
    /// The host's minimum level applies to every destination it composes, and a file's minimumLevel
    /// narrows that file further. Here standard error keeps everything from Information up while the
    /// file takes only Warning and above, so a shipped log stays small without silencing the terminal.
    /// </summary>
    [Fact]
    public void Choose_Which_Records_Reach_The_File()
    {
        // Arrange
        using (var stderr = new StderrCapture())
        using (var workspace = new LogWorkspace())
        {
            var services = new ServiceCollection().AddLogging(builder =>
                builder
                    .SetMinimumLevel(LogLevel.Information)
                    .WithStdErr()
                    .AddNyssaJsonFile(workspace.LogPath, LogLevel.Warning)
            );

            // Act
            using (var provider = ServiceContainer.BuildValidated(services))
            {
                var logger = provider.Services.GetRequiredService<ILogger<LoggingTutorials>>();
                logger.LogInformation("Inventory checked for {Sku}", "ABC-123"); // below the file's filter
                logger.LogWarning("Inventory low for {Sku}", "ABC-123");
            }

            // Assert
            Assert.Contains("Inventory checked for ABC-123", stderr.Text, StringComparison.Ordinal);
            Assert.Contains("Inventory low for ABC-123", stderr.Text, StringComparison.Ordinal);
            var record = Assert.Single(workspace.ReadRecords());
            Assert.Equal("Inventory low for ABC-123", record.GetProperty("Message").GetString());
        }
    }

    /// <summary>Keep running when a log file cannot be opened.
    /// A path with no directory, a read-only volume, a full disk: that destination drops out, the
    /// reason goes to stderr, and the application starts and logs normally through everything else
    /// it configured. An unwritable log is not a reason to fail startup.
    /// </summary>
    [Fact]
    public void Keep_Running_When_The_Log_File_Cannot_Be_Opened()
    {
        // Arrange
        // Two destinations: one usable, and "relative.log", which names no directory
        using (var stderr = new StderrCapture())
        using (var workspace = new LogWorkspace())
        {
            var services = new ServiceCollection().AddLogging(builder =>
                builder
                    .SetMinimumLevel(LogLevel.Information)
                    .AddNyssaJsonFile("relative.log")
                    .AddNyssaJsonFile(workspace.LogPath)
            );

            // Act
            // Composition succeeds: the unusable file is reported on stderr and left out
            using (var provider = ServiceContainer.BuildValidated(services))
            {
                provider.Services.GetRequiredService<ILogger<LoggingTutorials>>().LogWarning("Still running");
            }

            // Assert
            Assert.Contains("relative.log", stderr.Text, StringComparison.Ordinal);
            Assert.Contains("erro:", stderr.Text, StringComparison.Ordinal);
            // The destination that worked received the record
            var record = Assert.Single(workspace.ReadRecords());
            Assert.Equal("Still running", record.GetProperty("Message").GetString());
        }
    }

    /// <summary>Configure logging with safe defaults, per-package levels, and OpenTelemetry span correlation.</summary>
    [Fact]
    public void Configure_With_Safe_Defaults_And_OpenTelemetry_Spans()
    {
        using (var stderr = new StderrCapture())
        using (var workspace = new LogWorkspace())
        {
            var logDir = Path.GetDirectoryName(workspace.LogPath)!;
            var services = new ServiceCollection();
            var telemetry = services.ConfigureNyssaLogging(
                appName: "billing-worker",
                logDir: logDir,
                minimumLevel: LogLevel.Information,
                enableOtel: true)
                .SetPackageLevel("NyssaAI.Logging.UseCaseTests", LogLevel.Debug);
            services.AddScoped<OrderService>();

            using (var provider = ServiceContainer.BuildValidated(services))
            using (var scope = provider.Services.CreateScope())
            {
                using (var span = telemetry.StartSpan(
                    "place-order",
                    new Dictionary<string, object?> { ["CustomerTier"] = "Enterprise" },
                    "OrderPlacement"))
                {
                    span.SetAttribute("Region", "US-West");
                    scope.ServiceProvider.GetRequiredService<OrderService>().Place(1042);
                }
            }

            var datedFile = Assert.Single(Directory.GetFiles(logDir, "*-billing-worker-log.json"));
            using var json = System.Text.Json.JsonDocument.Parse(Assert.Single(File.ReadAllLines(datedFile)));
            var root = json.RootElement;
            Assert.Equal("Order 1042 placed", root.GetProperty("Message").GetString());
            Assert.Equal("OrderPlacement", root.GetProperty("Operation").GetString());
            var fields = root.GetProperty("AdditionalFields");
            Assert.Equal(1042, fields.GetProperty("OrderId").GetInt32());
            Assert.Equal("Enterprise", fields.GetProperty("CustomerTier").GetString());
            Assert.Equal("US-West", fields.GetProperty("Region").GetString());
            Assert.False(string.IsNullOrWhiteSpace(fields.GetProperty("TraceId").GetString()));
            Assert.False(string.IsNullOrWhiteSpace(fields.GetProperty("SpanId").GetString()));
        }
    }
}
