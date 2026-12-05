using System.Collections.Concurrent;
using System.IO.Pipes;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using NyssaAI.Configuration.Client;
using NyssaAI.Configuration.UseCaseTests.fixtures;
using Xunit;

namespace NyssaAI.Configuration.UseCaseTests;

/// <summary>
/// Exercises manifest discovery precedence, global and per-application broker policy administration,
/// <see cref="ManifestBrokerInfo"/> snapshot inspection, and live brokered configuration access.
/// </summary>
public sealed class BrokerRoutingTutorials : IClassFixture<WorkstationFactory>
{
    private readonly WorkstationFactory _hostFactory;

    /// <summary>Initializes a new <see cref="BrokerRoutingTutorials"/>.</summary>
    public BrokerRoutingTutorials(WorkstationFactory hostFactory) => _hostFactory = hostFactory;

    [Fact]
    public async Task BrokerPolicyAdmin_DiscoversLocalManifestConfiguresBrokerAndRoutesClientCallsAsync()
    {
        using var workstation = _hostFactory.CreateBlankWorkstation();
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        cts.CancelAfter(TimeSpan.FromSeconds(15));
        var ct = cts.Token;

        // Arrange: a local application manifest placed under <RuntimeRoot>/.nyssa-ai/config-manifest.json
        var runtimeRoot = Directory.CreateDirectory(Path.Combine(workstation.Home, "service-runtime")).FullName;
        var localManifest = BootstrapOptions.ManifestPathFor(runtimeRoot);

        var brokerStore = new ConcurrentDictionary<string, string>(StringComparer.Ordinal);
        await using var mockBroker = TutorialBrokerServer.Start(request =>
        {
            var op = request.GetProperty("operation").GetString();
            var ns = request.GetProperty("namespace").GetString()!;
            var key = request.TryGetProperty("key", out var keyEl) ? keyEl.GetString() ?? string.Empty : string.Empty;
            var address = $"{ns}/{key}";

            return op switch
            {
                "set" => Store(address, request.GetProperty("value").GetString()!),
                "get" => brokerStore.TryGetValue(address, out var value)
                    ? JsonSerializer.Serialize(new { ok = true, value })
                    : """{"ok":false,"error":{"category":"NotFound","userMessage":"Missing.","technicalMessage":"missing"}}""",
                _ => """{"ok":false,"error":{"category":"Validation","userMessage":"Unsupported.","technicalMessage":"unsupported"}}""",
            };

            string Store(string k, string v)
            {
                brokerStore[k] = v;
                return """{"ok":true}""";
            }
        });

        Assert.True(ConfigurationManifestAdmin.SetApplication(localManifest, Workstation.ApplicationName).IsSuccess);
        Assert.True(ConfigurationManifestAdmin.SetBrokerPolicy(localManifest, isEnabled: true, endpoint: mockBroker.Endpoint).IsSuccess);
        Assert.True(ConfigurationManifestAdmin.SetApplicationBrokerOverride(localManifest, Workstation.ApplicationName, true).IsSuccess);

        // Act: resolve effective manifest path via RuntimeRoot and inspect ManifestBrokerInfo
        var bootstrap = new BootstrapOptions { RuntimeRoot = runtimeRoot };
        var effectivePath = BootstrapOptions.ResolveEffectiveManifestPath(bootstrap, out var isLocalManifest);

        var snapshot = ConfigurationManifestAdmin.ReadManifest(effectivePath).ThrowIfError();
        ManifestBrokerInfo brokerInfo = snapshot.Broker;

        var services = workstation.CreateServices();
        services.AddNyssaConfiguration(options =>
        {
            options.Bootstrap.RuntimeRoot = runtimeRoot;
        });
        workstation.StartApplication(services);

        var configuration = workstation.Host.GetRequiredService<IConfiguration>();
        await configuration.SetAsync("database", "password", "brokered-secret", "aesLocal", ct);
        var fetched = await configuration.GetAsync("database", "password", ct);

        // Assert
        Assert.True(isLocalManifest);
        Assert.Equal(Path.GetFullPath(localManifest), Path.GetFullPath(effectivePath));
        Assert.True(brokerInfo.IsEnabled);
        Assert.Equal(mockBroker.Endpoint, brokerInfo.Endpoint);
        Assert.True(Assert.Single(snapshot.Applications).EffectiveUseBroker);
        Assert.Equal("brokered-secret", fetched);
        Assert.Equal("brokered-secret", brokerStore["database/password"]);
    }

    private sealed class TutorialBrokerServer : IAsyncDisposable
    {
        private readonly Func<JsonElement, string> _handler;
        private readonly CancellationTokenSource _cts = new();
        private readonly Socket? _unixSocket;
        private readonly Task _acceptLoop;
        private readonly ConcurrentBag<Task> _activeConnections = [];

        private TutorialBrokerServer(string endpoint, Func<JsonElement, string> handler)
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

        public static TutorialBrokerServer Start(Func<JsonElement, string> handler)
        {
            var endpoint = OperatingSystem.IsWindows()
                ? $"nyssa-config-tutorial-{Guid.NewGuid():N}"
                : Path.Combine(Path.GetTempPath(), $"nct-{Guid.NewGuid():N}"[..16] + ".sock");
            return new TutorialBrokerServer(endpoint, handler);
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
