using System.Collections.Concurrent;
using System.IO.Pipes;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Extensions.DependencyInjection;
using NyssaAI.Configuration.Client;
using NyssaAI.Configuration.Contracts;
using NyssaAI.Configuration.FileSecurity;
using NyssaAI.Configuration.Recovery;
using NyssaAI.Configuration.Tests.Support;
using NyssaAI.Configuration.Values;
using NyssaAI.Results;

namespace NyssaAI.Configuration.Tests.Values;

public sealed class BrokerIpcClientTests
{
    [Fact]
    public async Task BrokerIpcClient_ExecutesAllConfigOperationsOverLocalPipeOrSocket()
    {
        using var home = new TemporaryDirectory();
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        cts.CancelAfter(TimeSpan.FromSeconds(15));
        var ct = cts.Token;

        var requests = new ConcurrentQueue<JsonElement>();
        await using var server = MockBrokerServer.Start(request =>
        {
            requests.Enqueue(request.Clone());
            Assert.Equal("config", request.GetProperty("mode").GetString());
            Assert.Equal("broker-app", request.GetProperty("application").GetString());

            var op = request.GetProperty("operation").GetString();
            return op switch
            {
                "list" => """{"ok":true,"keys":["apiKey","host"]}""",
                "listMetadata" => """{"ok":true,"metadata":[{"key":"apiKey","provider":"aesLocal","isSecret":true,"reauthRequired":false},{"key":"host","provider":"plaintext","isSecret":false,"reauthRequired":false}]}""",
                "get" when request.GetProperty("key").GetString() == "host" => """{"ok":true,"value":"smtp.broker.test"}""",
                "get" when request.GetProperty("key").GetString() == "endpoint" => """{"ok":true,"value":"{\"Host\":\"smtp.keyed.test\",\"Port\":465}"}""",
                "getNamespace" => """{"ok":true,"value":"{\"Host\":\"smtp.ns.test\",\"Port\":587}"}""",
                "set" => """{"ok":true}""",
                "setNamespace" => """{"ok":true}""",
                "mergeNamespace" => """{"ok":true}""",
                "remove" when request.GetProperty("key").GetString() == "apiKey" => """{"ok":true,"removal":{"remoteValueRemains":true}}""",
                "remove" => """{"ok":true,"removal":{"remoteValueRemains":false}}""",
                "move" when request.TryGetProperty("provider", out var p) && p.ValueKind == JsonValueKind.String => """{"ok":true,"move":{"sourceWithdrawn":false}}""",
                "move" => """{"ok":true,"move":{"sourceWithdrawn":true}}""",
                "recover" => """{"ok":true,"recovery":{"status":"completed"}}""",
                _ => """{"ok":false,"error":{"category":"Validation","userMessage":"Unsupported.","technicalMessage":"unexpected operation"}}""",
            };
        });

        var manifestPath = BootstrapOptions.ManifestPathFor(home.Path);
        WriteBrokerManifest(manifestPath, "broker-app", server.Endpoint);

        var unusedLocalDir = Path.Combine(home.Path, "never-created-local-dir");
        var services = new ServiceCollection();
        services.AddSingleton<IKeyring>(new FailingKeyring());
        services.AddNyssaConfiguration(options =>
        {
            options.ApplicationName = "broker-app";
            options.ConfigDirectory = unusedLocalDir;
            options.Bootstrap.ConfigManifest = manifestPath;
        });

        await using var provider = services.BuildServiceProvider();
        using var scope = provider.CreateScope();
        var config = scope.ServiceProvider.GetRequiredService<IConfiguration>();

        // 1. list
        var keys = await config.ListAsync("mail", ct);
        Assert.Equal(["apiKey", "host"], keys);

        // 2. listMetadata
        var metadata = await config.ListEntryMetadataAsync("mail", ct);
        Assert.Equal(2, metadata.Count);
        Assert.Equal("apiKey", metadata[0].Key);
        Assert.Equal("aesLocal", metadata[0].Provider);
        Assert.True(metadata[0].IsSecret);
        Assert.False(metadata[0].ReauthRequired);
        Assert.Equal("host", metadata[1].Key);
        Assert.Equal("plaintext", metadata[1].Provider);
        Assert.False(metadata[1].IsSecret);

        // 3. get
        Assert.Equal("smtp.broker.test", await config.GetAsync("mail", "host", ct));

        // 4. getNamespace (reflection & JsonTypeInfo)
        var nsDto = await config.GetAsAsync<BrokerMailEndpoint>("mail", ct);
        Assert.Equal("smtp.ns.test", nsDto.Host);
        Assert.Equal(587, nsDto.Port);

        var nsDtoAot = await config.GetAsAsync("mail", BrokerIpcJsonContext.Default.BrokerMailEndpoint, ct);
        Assert.Equal("smtp.ns.test", nsDtoAot.Host);
        Assert.Equal(587, nsDtoAot.Port);

        // 5. get keyed (reflection & JsonTypeInfo)
        var keyedDto = await config.GetAsAsync<BrokerMailEndpoint>("mail", "endpoint", ct);
        Assert.Equal("smtp.keyed.test", keyedDto.Host);
        Assert.Equal(465, keyedDto.Port);

        var keyedDtoAot = await config.GetAsAsync("mail", "endpoint", BrokerIpcJsonContext.Default.BrokerMailEndpoint, ct);
        Assert.Equal("smtp.keyed.test", keyedDtoAot.Host);
        Assert.Equal(465, keyedDtoAot.Port);

        // 6. set
        await config.SetAsync("mail", "password", "broker-secret", "aesLocal", ct);

        // 7. setNamespace
        await config.SetAsAsync("mail", new BrokerMailEndpoint { Host = "smtp.replace.test", Port = 2525 }, ct);

        // 8. set keyed (SetAsAsync)
        await config.SetAsAsync("mail", "endpoint", new BrokerMailEndpoint { Host = "smtp.keyed-write.test", Port = 8465 }, "aesLocal", ct);

        // 9. mergeNamespace
        await config.MergeSettingsAsync("mail", new BrokerMailPatch { Port = 9587 }, ct);

        // 10. remove (RemoteValueRemains true and false)
        var removal = await config.RemoveAsync("mail", "apiKey", ct);
        Assert.True(removal.RemoteValueRemains);
        var localRemoval = await config.RemoveAsync("mail", "host", ct);
        Assert.False(localRemoval.RemoteValueRemains);

        // 11. move (SourceWithdrawn false and true, including move to plaintext)
        var move = await config.MoveAsync("mail", "apiKey", "aesLocal", ct);
        Assert.False(move.SourceWithdrawn);
        var moveToPlain = await config.MoveAsync("mail", "apiKey", toProvider: null, ct);
        Assert.True(moveToPlain.SourceWithdrawn);

        // 12. recover
        var handle = ConfigurationRecoveryHandle.Import("broker-recovery-handle-xyz");
        var recovery = await config.RecoverAsync(handle, ct);
        Assert.Equal(ConfigurationRecoveryStatus.Completed, recovery.Status);

        // Verify exact wire requests recorded by mock server.
        var recorded = requests.ToArray();
        Assert.Equal(16, recorded.Length);

        var setRequest = recorded[7];
        Assert.Equal("set", setRequest.GetProperty("operation").GetString());
        Assert.Equal("mail", setRequest.GetProperty("namespace").GetString());
        Assert.Equal("password", setRequest.GetProperty("key").GetString());
        Assert.Equal("broker-secret", setRequest.GetProperty("value").GetString());
        Assert.Equal("aesLocal", setRequest.GetProperty("provider").GetString());
        Assert.True(!setRequest.TryGetProperty("json", out var setJsonFlag) || !setJsonFlag.GetBoolean());

        var setNsRequest = recorded[8];
        Assert.Equal("setNamespace", setNsRequest.GetProperty("operation").GetString());
        Assert.Equal("mail", setNsRequest.GetProperty("namespace").GetString());
        using (var setNsPayload = UnwrapJsonValue(setNsRequest.GetProperty("value")))
        {
            Assert.Equal("smtp.replace.test", setNsPayload.RootElement.GetProperty("Host").GetString());
            Assert.Equal(2525, setNsPayload.RootElement.GetProperty("Port").GetInt32());
        }

        var setKeyedRequest = recorded[9];
        Assert.Equal("set", setKeyedRequest.GetProperty("operation").GetString());
        Assert.Equal("mail", setKeyedRequest.GetProperty("namespace").GetString());
        Assert.Equal("endpoint", setKeyedRequest.GetProperty("key").GetString());
        Assert.Equal("aesLocal", setKeyedRequest.GetProperty("provider").GetString());
        Assert.True(setKeyedRequest.GetProperty("json").GetBoolean());
        using (var setKeyedPayload = UnwrapJsonValue(setKeyedRequest.GetProperty("value")))
        {
            Assert.Equal("smtp.keyed-write.test", setKeyedPayload.RootElement.GetProperty("Host").GetString());
            Assert.Equal(8465, setKeyedPayload.RootElement.GetProperty("Port").GetInt32());
        }

        var mergeRequest = recorded[10];
        Assert.Equal("mergeNamespace", mergeRequest.GetProperty("operation").GetString());
        Assert.Equal("mail", mergeRequest.GetProperty("namespace").GetString());
        using (var mergePayload = UnwrapJsonValue(mergeRequest.GetProperty("value")))
        {
            Assert.Equal(9587, mergePayload.RootElement.GetProperty("Port").GetInt32());
        }

        var removeRequest = recorded[11];
        Assert.Equal("remove", removeRequest.GetProperty("operation").GetString());
        Assert.Equal("mail", removeRequest.GetProperty("namespace").GetString());
        Assert.Equal("apiKey", removeRequest.GetProperty("key").GetString());

        var removePlainRequest = recorded[12];
        Assert.Equal("remove", removePlainRequest.GetProperty("operation").GetString());
        Assert.Equal("host", removePlainRequest.GetProperty("key").GetString());

        var moveRequest = recorded[13];
        Assert.Equal("move", moveRequest.GetProperty("operation").GetString());
        Assert.Equal("mail", moveRequest.GetProperty("namespace").GetString());
        Assert.Equal("apiKey", moveRequest.GetProperty("key").GetString());
        Assert.Equal("aesLocal", moveRequest.GetProperty("provider").GetString());

        var movePlainRequest = recorded[14];
        Assert.Equal("move", movePlainRequest.GetProperty("operation").GetString());
        Assert.Equal("mail", movePlainRequest.GetProperty("namespace").GetString());
        Assert.Equal("apiKey", movePlainRequest.GetProperty("key").GetString());
        Assert.True(!movePlainRequest.TryGetProperty("provider", out var movePlainProvider) || movePlainProvider.ValueKind == JsonValueKind.Null);

        var recoverRequest = recorded[15];
        Assert.Equal("recover", recoverRequest.GetProperty("operation").GetString());
        Assert.Equal("broker-recovery-handle-xyz", recoverRequest.GetProperty("recoveryHandle").GetString());

        // Local directory must never be created in broker mode.
        Assert.False(Directory.Exists(unusedLocalDir));
    }

    [Fact]
    public async Task BrokerIpcClient_WhenEndpointUnreachable_FailsClosedWithUnavailableWithoutCreatingLocalDirectories()
    {
        using var home = new TemporaryDirectory();
        var ct = TestContext.Current.CancellationToken;
        var manifestPath = BootstrapOptions.ManifestPathFor(home.Path);
        var unusedLocalDir = Path.Combine(home.Path, "never-created-fallback");
        var missingEndpoint = OperatingSystem.IsWindows()
            ? $"nyssa-config-missing-{Guid.NewGuid():N}"
            : Path.Combine(Path.GetTempPath(), $"nc-miss-{Guid.NewGuid():N}"[..16] + ".sock");

        WriteBrokerManifest(manifestPath, "broker-app", missingEndpoint);

        var services = new ServiceCollection();
        services.AddSingleton<IKeyring>(new FailingKeyring());
        services.AddNyssaConfiguration(options =>
        {
            options.ApplicationName = "broker-app";
            options.ConfigDirectory = unusedLocalDir;
            options.Bootstrap.ConfigManifest = manifestPath;
        });

        await using var provider = services.BuildServiceProvider();
        using var scope = provider.CreateScope();
        var config = scope.ServiceProvider.GetRequiredService<IConfiguration>();

        var failure = await Assert.ThrowsAsync<ResultException>(() => config.GetAsync("mail", "host", ct).AsTask());

        Assert.Equal(ErrorCategory.Unavailable, Assert.Single(failure.Errors).Category);
        Assert.False(Directory.Exists(unusedLocalDir));
    }

    [Fact]
    public async Task BrokerIpcClient_WhenBrokerDeniesOrReportsNotFound_MapsErrorCategories()
    {
        using var home = new TemporaryDirectory();
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        cts.CancelAfter(TimeSpan.FromSeconds(15));
        var ct = cts.Token;

        await using var server = MockBrokerServer.Start(request =>
        {
            var ns = request.GetProperty("namespace").GetString();
            return ns switch
            {
                "restricted" => """{"ok":false,"error":{"category":"Forbidden","userMessage":"Access denied by configuration broker.","technicalMessage":"broker: caller denied for broker-app/restricted"}}""",
                _ => """{"ok":false,"error":{"category":"NotFound","userMessage":"The configuration entry was not found.","technicalMessage":"broker: missing entry"}}""",
            };
        });

        var manifestPath = BootstrapOptions.ManifestPathFor(home.Path);
        WriteBrokerManifest(manifestPath, "broker-app", server.Endpoint);

        var services = new ServiceCollection();
        services.AddSingleton<IKeyring>(new FailingKeyring());
        services.AddNyssaConfiguration(options =>
        {
            options.ApplicationName = "broker-app";
            options.Bootstrap.ConfigManifest = manifestPath;
        });

        await using var provider = services.BuildServiceProvider();
        using var scope = provider.CreateScope();
        var config = scope.ServiceProvider.GetRequiredService<IConfiguration>();

        var forbidden = await Assert.ThrowsAsync<ResultException>(() => config.GetAsync("restricted", "apiKey", ct).AsTask());
        var forbiddenError = Assert.Single(forbidden.Errors);
        Assert.Equal(ErrorCategory.Forbidden, forbiddenError.Category);
        Assert.Equal("Access denied by configuration broker.", forbiddenError.UserMessage);
        Assert.Contains("broker-app/restricted", forbiddenError.TechnicalMessage, StringComparison.Ordinal);

        var notFound = await Assert.ThrowsAsync<ResultException>(() => config.GetAsync("mail", "missing", ct).AsTask());
        Assert.Equal(ErrorCategory.NotFound, Assert.Single(notFound.Errors).Category);
    }

    [Fact]
    public void BrokerIpcPayloads_ToString_RedactsRecoveryHandle()
    {
        const string secretHandle = "secret-recovery-handle-do-not-log";

        var moveWithHandle = new BrokerIpcMove
        {
            From = "vaultA",
            To = "aesLocal",
            SourceWithdrawn = false,
            RecoveryHandle = secretHandle,
        };
        var moveText = moveWithHandle.ToString();
        Assert.Contains("[REDACTED]", moveText, StringComparison.Ordinal);
        Assert.DoesNotContain(secretHandle, moveText, StringComparison.Ordinal);
        Assert.Contains("vaultA", moveText, StringComparison.Ordinal);
        Assert.Contains("RecoveryHandle = null", (moveWithHandle with { RecoveryHandle = null }).ToString(), StringComparison.Ordinal);

        var recoveryWithHandle = new BrokerIpcRecovery
        {
            Status = "unfinished",
            RecoveryHandle = secretHandle,
        };
        var recoveryText = recoveryWithHandle.ToString();
        Assert.Contains("[REDACTED]", recoveryText, StringComparison.Ordinal);
        Assert.DoesNotContain(secretHandle, recoveryText, StringComparison.Ordinal);
        Assert.Contains("unfinished", recoveryText, StringComparison.Ordinal);
        Assert.Contains("RecoveryHandle = null", (recoveryWithHandle with { RecoveryHandle = null }).ToString(), StringComparison.Ordinal);

        var errorWithHandle = new BrokerIpcError
        {
            Category = "Conflict",
            UserMessage = "Could not complete.",
            TechnicalMessage = "broker: partial conflict",
            RecoveryHandle = secretHandle,
        };
        var errorText = errorWithHandle.ToString();
        Assert.Contains("[REDACTED]", errorText, StringComparison.Ordinal);
        Assert.DoesNotContain(secretHandle, errorText, StringComparison.Ordinal);
        Assert.Contains("Conflict", errorText, StringComparison.Ordinal);
        Assert.Contains("RecoveryHandle = null", (errorWithHandle with { RecoveryHandle = null }).ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task BrokerIpcClient_MoveNormalizesDefaultAndLiteralProvidersCaseInsensitively()
    {
        using var home = new TemporaryDirectory();
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        cts.CancelAfter(TimeSpan.FromSeconds(15));
        var ct = cts.Token;

        var requests = new ConcurrentQueue<JsonElement>();
        await using var server = MockBrokerServer.Start(request =>
        {
            requests.Enqueue(request.Clone());
            return """{"ok":true,"move":{"sourceWithdrawn":true}}""";
        });

        var manifestPath = BootstrapOptions.ManifestPathFor(home.Path);
        WriteBrokerManifest(manifestPath, "broker-app", server.Endpoint);

        var services = new ServiceCollection();
        services.AddSingleton<IKeyring>(new FailingKeyring());
        services.AddNyssaConfiguration(options =>
        {
            options.ApplicationName = "broker-app";
            options.Bootstrap.ConfigManifest = manifestPath;
        });

        await using var provider = services.BuildServiceProvider();
        using var scope = provider.CreateScope();
        var config = scope.ServiceProvider.GetRequiredService<IConfiguration>();

        foreach (var dest in new[] { "default", "DEFAULT", " Default ", "literal", "Literal", "   ", null })
        {
            var moved = await config.MoveAsync("mail", "apiKey", dest, ct);
            Assert.True(moved.SourceWithdrawn);
        }

        var trimmedMove = await config.MoveAsync("mail", "apiKey", "  aesLocal  ", ct);
        Assert.True(trimmedMove.SourceWithdrawn);

        var recorded = requests.ToArray();
        Assert.Equal(8, recorded.Length);
        for (var i = 0; i < 7; i++)
        {
            Assert.True(!recorded[i].TryGetProperty("provider", out var p) || p.ValueKind == JsonValueKind.Null);
        }
        Assert.Equal("aesLocal", recorded[7].GetProperty("provider").GetString());
    }

    private static void WriteBrokerManifest(string manifestPath, string applicationName, string endpoint)
    {
        var dir = Path.GetDirectoryName(manifestPath)!;
        Assert.True(ProtectedFileSystem.CreateDirectory(dir).IsSuccess);
        var json = $$"""
            {
              "version": 1,
              "broker": {
                "isEnabled": true,
                "endpoint": {{JsonSerializer.Serialize(endpoint)}}
              },
              "applications": {
                {{JsonSerializer.Serialize(applicationName)}}: {
                  "useBroker": true
                }
              }
            }
            """;
        Assert.True(ProtectedFileSystem.WriteAllText(manifestPath, json).IsSuccess);
    }

    private static JsonDocument UnwrapJsonValue(JsonElement element) =>
        element.ValueKind == JsonValueKind.String
            ? JsonDocument.Parse(element.GetString()!)
            : JsonDocument.Parse(element.GetRawText());

    private sealed class FailingKeyring : IKeyring
    {
        public Result<string?> Get(string service, string key) =>
            Result<string?>.Failure(Error.FromMessages("Unavailable", "broker mode must not touch keyring", ErrorCategory.Unavailable));

        public Result Set(string service, string key, string secret) =>
            Result.Failure(Error.FromMessages("Unavailable", "broker mode must not touch keyring", ErrorCategory.Unavailable));

        public Result Delete(string service, string key) =>
            Result.Failure(Error.FromMessages("Unavailable", "broker mode must not touch keyring", ErrorCategory.Unavailable));
    }

    private sealed class MockBrokerServer : IAsyncDisposable
    {
        private readonly Func<JsonElement, string> _handler;
        private readonly CancellationTokenSource _cts = new();
        private readonly Socket? _unixSocket;
        private readonly Task _acceptLoop;
        private readonly ConcurrentBag<Task> _activeConnections = [];

        private MockBrokerServer(string endpoint, Func<JsonElement, string> handler)
        {
            Endpoint = endpoint;
            _handler = handler;

            if (OperatingSystem.IsWindows())
            {
                _acceptLoop = AcceptWindowsAsync(_cts.Token);
            }
            else
            {
                _unixSocket = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
                _unixSocket.Bind(new UnixDomainSocketEndPoint(endpoint));
                _unixSocket.Listen(16);
                _acceptLoop = AcceptUnixAsync(_unixSocket, _cts.Token);
            }
        }

        public string Endpoint { get; }

        public static MockBrokerServer Start(Func<JsonElement, string> handler)
        {
            var endpoint = OperatingSystem.IsWindows()
                ? $"nyssa-config-test-{Guid.NewGuid():N}"
                : Path.Combine(Path.GetTempPath(), $"nc-{Guid.NewGuid():N}"[..16] + ".sock");
            return new MockBrokerServer(endpoint, handler);
        }

        private NamedPipeServerStream CreatePipeServer() =>
            new(
                Endpoint,
                PipeDirection.InOut,
                NamedPipeServerStream.MaxAllowedServerInstances,
                PipeTransmissionMode.Byte,
                PipeOptions.Asynchronous);

        private async Task AcceptWindowsAsync(CancellationToken ct)
        {
            NamedPipeServerStream? pending = CreatePipeServer();
            try
            {
                while (!ct.IsCancellationRequested)
                {
                    await pending.WaitForConnectionAsync(ct).ConfigureAwait(false);
                    var connected = pending;
                    pending = CreatePipeServer();

                    var connectionTask = Task.Run(async () =>
                    {
                        await using (connected.ConfigureAwait(false))
                        {
                            try
                            {
                                await HandleStreamAsync(connected, ct).ConfigureAwait(false);
                            }
                            catch (OperationCanceledException) { }
                            catch (IOException) { }
                        }
                    }, CancellationToken.None);
                    _activeConnections.Add(connectionTask);
                }
            }
            catch (OperationCanceledException) { }
            finally
            {
                if (pending is not null)
                    await pending.DisposeAsync().ConfigureAwait(false);
            }
        }

        private async Task AcceptUnixAsync(Socket listener, CancellationToken ct)
        {
            try
            {
                while (!ct.IsCancellationRequested)
                {
                    var accepted = await listener.AcceptAsync(ct).ConfigureAwait(false);
                    var connectionTask = Task.Run(async () =>
                    {
                        await using var stream = new NetworkStream(accepted, ownsSocket: true);
                        try
                        {
                            await HandleStreamAsync(stream, ct).ConfigureAwait(false);
                        }
                        catch (OperationCanceledException) { }
                        catch (IOException) { }
                    }, CancellationToken.None);
                    _activeConnections.Add(connectionTask);
                }
            }
            catch (OperationCanceledException) { }
            catch (SocketException) { }
        }

        private async Task HandleStreamAsync(Stream stream, CancellationToken ct)
        {
            var utf8NoBom = new UTF8Encoding(encoderShouldEmitUTF8Identifier: false);
            using var reader = new StreamReader(stream, utf8NoBom, detectEncodingFromByteOrderMarks: false, leaveOpen: true);
            await using var writer = new StreamWriter(stream, utf8NoBom, leaveOpen: true) { NewLine = "\n" };

            while (!ct.IsCancellationRequested)
            {
                var line = await reader.ReadLineAsync(ct).ConfigureAwait(false);
                if (line is null)
                    break;

                using var doc = JsonDocument.Parse(line);
                var responseJson = _handler(doc.RootElement.Clone());
                await writer.WriteLineAsync(responseJson.AsMemory(), ct).ConfigureAwait(false);
                await writer.FlushAsync(ct).ConfigureAwait(false);
            }
        }

        public async ValueTask DisposeAsync()
        {
            await _cts.CancelAsync().ConfigureAwait(false);
            _unixSocket?.Dispose();
            try { await _acceptLoop.ConfigureAwait(false); }
            catch (OperationCanceledException) { }
            if (!_activeConnections.IsEmpty)
                await Task.WhenAll(_activeConnections).ConfigureAwait(false);
            if (!OperatingSystem.IsWindows() && File.Exists(Endpoint))
            {
                try { File.Delete(Endpoint); }
                catch (IOException) { }
            }
            _cts.Dispose();
        }
    }
}

public sealed record BrokerMailEndpoint
{
    public string Host { get; init; } = string.Empty;
    public int Port { get; init; }
}

public sealed record BrokerMailPatch
{
    public int Port { get; init; }
}

[JsonSerializable(typeof(BrokerMailEndpoint))]
[JsonSerializable(typeof(BrokerMailPatch))]
internal sealed partial class BrokerIpcJsonContext : JsonSerializerContext
{
}
