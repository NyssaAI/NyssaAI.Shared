using System.IO.Pipes;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Logging;
using NyssaAI.Results;

namespace NyssaAI.Configuration.Values;

/// <summary>
/// Sends newline-delimited UTF-8 JSON requests to the host-local configuration broker over
/// Windows Named Pipes or POSIX Unix Domain Sockets without reflection.
/// </summary>
internal sealed class BrokerIpcTransport
{
    private const string WindowsPipePrefix = @"\\.\pipe\";
    private const string DefaultWindowsPipe = "nyssa-config";
    private const string DefaultMacOsSocket = "/var/run/nyssa-config/nyssa-config.sock";
    private const string DefaultLinuxSocket = "/run/nyssa-config/nyssa-config.sock";

    private static readonly UTF8Encoding Utf8NoBom = new(encoderShouldEmitUTF8Identifier: false);
    private static readonly TimeSpan DefaultOperationTimeout = TimeSpan.FromSeconds(10);

    private readonly string _endpoint;
    private readonly TimeSpan _operationTimeout;
    private readonly ILogger? _logger;
    private readonly TimeProvider _timeProvider;

    /// <summary>Creates a broker IPC transport targeting the configured or platform-default endpoint.</summary>
    public BrokerIpcTransport(
        string? endpoint,
        TimeSpan? timeout = null,
        ILogger? logger = null,
        TimeProvider? timeProvider = null)
    {
        _endpoint = ResolveEndpoint(endpoint);
        _operationTimeout = timeout is { } t && t > TimeSpan.Zero ? t : DefaultOperationTimeout;
        _logger = logger;
        _timeProvider = timeProvider ?? TimeProvider.System;
    }

    /// <summary>Gets the resolved pipe or Unix socket endpoint.</summary>
    public string Endpoint => _endpoint;

    /// <summary>Resolves a manifest endpoint string or falls back to the platform default broker endpoint.</summary>
    public static string ResolveEndpoint(string? endpoint)
    {
        if (!string.IsNullOrWhiteSpace(endpoint))
            return endpoint;

        if (OperatingSystem.IsWindows())
            return DefaultWindowsPipe;

        return OperatingSystem.IsMacOS() ? DefaultMacOsSocket : DefaultLinuxSocket;
    }

    /// <summary>
    /// Executes one request/response round-trip against the broker, failing closed with
    /// <see cref="ErrorCategory.Unavailable"/> when unreachable and mapping broker error categories.
    /// </summary>
    public async ValueTask<(Result<BrokerIpcResponse> Result, string? RecoveryHandle)> SendAsync(
        BrokerIpcRequest request,
        CancellationToken cancellationToken)
    {
        if (cancellationToken.IsCancellationRequested)
            return (Result<BrokerIpcResponse>.Failure(Error.Canceled(new OperationCanceledException(cancellationToken))), null);

        var started = _timeProvider.GetTimestamp();
        var connected = await ConnectAsync(cancellationToken).ConfigureAwait(false);
        if (connected.IsFailure)
        {
            var elapsed = _timeProvider.GetElapsedTime(started);
            LogTransportFailure(request.Operation, connected.Errors[0].Category, elapsed);
            return (Result<BrokerIpcResponse>.Failure(connected.Errors), null);
        }

        try
        {
            var payload = JsonSerializer.Serialize(request, BrokerIpcJsonContext.Default.BrokerIpcRequest);
            using var operationCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            operationCts.CancelAfter(_operationTimeout);

            string? responseLine;
            await using (var stream = connected.Value)
            {
                await using var writer = new StreamWriter(stream, Utf8NoBom, leaveOpen: true) { NewLine = "\n" };
                using var reader = new StreamReader(stream, Utf8NoBom, detectEncodingFromByteOrderMarks: false, leaveOpen: true);

                await writer.WriteLineAsync(payload.AsMemory(), operationCts.Token).ConfigureAwait(false);
                await writer.FlushAsync(operationCts.Token).ConfigureAwait(false);
                responseLine = await reader.ReadLineAsync(operationCts.Token).ConfigureAwait(false);
            }

            if (responseLine is null)
            {
                var closed = BrokerUnavailable("broker connection closed before returning a response");
                LogTransportFailure(request.Operation, closed.Category, _timeProvider.GetElapsedTime(started));
                return (Result<BrokerIpcResponse>.Failure(closed), null);
            }

            var response = JsonSerializer.Deserialize(responseLine, BrokerIpcJsonContext.Default.BrokerIpcResponse);
            if (response is null)
            {
                var empty = Error.FromMessages(
                    "The configuration broker returned an empty response.",
                    $"broker: empty JSON response from '{_endpoint}' for operation '{request.Operation}'",
                    ErrorCategory.Unexpected);
                LogTransportFailure(request.Operation, empty.Category, _timeProvider.GetElapsedTime(started));
                return (Result<BrokerIpcResponse>.Failure(empty), null);
            }

            var elapsed = _timeProvider.GetElapsedTime(started);
            if (!response.Ok)
            {
                var mapped = MapBrokerError(response.Error, request.Operation);
                LogBrokerRejection(request.Operation, request.Namespace, mapped.Category, elapsed);
                return (Result<BrokerIpcResponse>.Failure(mapped), response.Error?.RecoveryHandle);
            }

            LogSuccess(request.Operation, request.Namespace, elapsed);
            return (Result<BrokerIpcResponse>.Success(response), response.Recovery?.RecoveryHandle ?? response.Move?.RecoveryHandle);
        }
        catch (OperationCanceledException canceled)
        {
            var error = Error.FromCancellation(canceled, cancellationToken);
            LogTransportFailure(request.Operation, error.Category, _timeProvider.GetElapsedTime(started));
            return (Result<BrokerIpcResponse>.Failure(error), null);
        }
        catch (JsonException jsonEx)
        {
            var error = Error.FromException(jsonEx, "The configuration broker returned an invalid response.", ErrorCategory.Unexpected);
            LogTransportFailure(request.Operation, error.Category, _timeProvider.GetElapsedTime(started));
            return (Result<BrokerIpcResponse>.Failure(error), null);
        }
        catch (Exception ex) when (ex is IOException or SocketException or TimeoutException or ObjectDisposedException)
        {
            var error = BrokerUnavailable($"{ex.GetType().Name}: {ex.Message}");
            LogTransportFailure(request.Operation, error.Category, _timeProvider.GetElapsedTime(started));
            return (Result<BrokerIpcResponse>.Failure(error), null);
        }
        catch (UnauthorizedAccessException ex)
        {
            var error = BrokerForbidden($"{ex.GetType().Name}: {ex.Message}");
            LogTransportFailure(request.Operation, error.Category, _timeProvider.GetElapsedTime(started));
            return (Result<BrokerIpcResponse>.Failure(error), null);
        }
    }

    private async ValueTask<Result<Stream>> ConnectAsync(CancellationToken cancellationToken)
    {
        var connectMs = (int)Math.Clamp((long)_operationTimeout.TotalMilliseconds, 100L, 1500L);
        if (OperatingSystem.IsWindows())
            return await ConnectWindowsPipeAsync(connectMs, cancellationToken).ConfigureAwait(false);

        return await ConnectUnixSocketAsync(TimeSpan.FromMilliseconds(connectMs), cancellationToken).ConfigureAwait(false);
    }

    private async ValueTask<Result<Stream>> ConnectWindowsPipeAsync(int connectMs, CancellationToken cancellationToken)
    {
        var pipeName = _endpoint.StartsWith(WindowsPipePrefix, StringComparison.OrdinalIgnoreCase)
            ? _endpoint[WindowsPipePrefix.Length..]
            : _endpoint;

        if (string.IsNullOrWhiteSpace(pipeName))
            return Result<Stream>.Failure(EndpointInvalid(_endpoint));

        var pipe = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut, PipeOptions.Asynchronous);
        try
        {
            await pipe.ConnectAsync(connectMs, cancellationToken).ConfigureAwait(false);
            return Result<Stream>.Success(pipe);
        }
        catch (OperationCanceledException canceled)
        {
            await pipe.DisposeAsync().ConfigureAwait(false);
            return Result<Stream>.Failure(Error.FromCancellation(canceled, cancellationToken));
        }
        catch (UnauthorizedAccessException ex)
        {
            await pipe.DisposeAsync().ConfigureAwait(false);
            return Result<Stream>.Failure(BrokerForbidden($"{ex.GetType().Name}: {ex.Message}"));
        }
        catch (ArgumentException)
        {
            await pipe.DisposeAsync().ConfigureAwait(false);
            return Result<Stream>.Failure(EndpointInvalid(_endpoint));
        }
        catch (Exception ex) when (ex is IOException or TimeoutException or PlatformNotSupportedException)
        {
            await pipe.DisposeAsync().ConfigureAwait(false);
            return Result<Stream>.Failure(BrokerUnavailable($"{ex.GetType().Name}: {ex.Message}"));
        }
    }

    private async ValueTask<Result<Stream>> ConnectUnixSocketAsync(TimeSpan connectTimeout, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(_endpoint))
            return Result<Stream>.Failure(EndpointInvalid(_endpoint));

        var socket = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
        try
        {
            using var connectCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            connectCts.CancelAfter(connectTimeout);
            await socket.ConnectAsync(new UnixDomainSocketEndPoint(_endpoint), connectCts.Token).ConfigureAwait(false);
            return Result<Stream>.Success(new NetworkStream(socket, ownsSocket: true));
        }
        catch (OperationCanceledException canceled)
        {
            socket.Dispose();
            return Result<Stream>.Failure(Error.FromCancellation(canceled, cancellationToken));
        }
        catch (UnauthorizedAccessException ex)
        {
            socket.Dispose();
            return Result<Stream>.Failure(BrokerForbidden($"{ex.GetType().Name}: {ex.Message}"));
        }
        catch (ArgumentException)
        {
            socket.Dispose();
            return Result<Stream>.Failure(EndpointInvalid(_endpoint));
        }
        catch (Exception ex) when (ex is SocketException or IOException or TimeoutException or PlatformNotSupportedException)
        {
            socket.Dispose();
            return Result<Stream>.Failure(BrokerUnavailable($"{ex.GetType().Name}: {ex.Message}"));
        }
    }

    private static Error MapBrokerError(BrokerIpcError? error, string operation)
    {
        var category = ParseCategory(error?.Category);
        var userMessage = string.IsNullOrWhiteSpace(error?.UserMessage)
            ? "The configuration broker rejected the request."
            : error.UserMessage;
        var technicalMessage = string.IsNullOrWhiteSpace(error?.TechnicalMessage)
            ? $"broker: operation '{operation}' failed with category {category}"
            : error.TechnicalMessage;
        return Error.FromMessages(userMessage, technicalMessage, category);
    }

    private static ErrorCategory ParseCategory(string? category)
    {
        if (string.IsNullOrWhiteSpace(category))
            return ErrorCategory.Unexpected;

        return category.Trim().ToLowerInvariant() switch
        {
            "validation" => ErrorCategory.Validation,
            "notfound" => ErrorCategory.NotFound,
            "forbidden" => ErrorCategory.Forbidden,
            "conflict" => ErrorCategory.Conflict,
            "unavailable" => ErrorCategory.Unavailable,
            "canceled" or "cancelled" => ErrorCategory.Canceled,
            "indeterminate" => ErrorCategory.Indeterminate,
            _ => ErrorCategory.Unexpected,
        };
    }

    private Error BrokerUnavailable(string detail) => Error.FromMessages(
        "The configuration broker is unavailable.",
        $"broker: could not reach configuration broker at '{_endpoint}': {detail}",
        ErrorCategory.Unavailable);

    private Error BrokerForbidden(string detail) => Error.FromMessages(
        "Access to the configuration broker was denied.",
        $"broker: access denied for endpoint '{_endpoint}': {detail}",
        ErrorCategory.Forbidden);

    private static Error EndpointInvalid(string endpoint) => Error.FromMessages(
        "The configuration broker endpoint is not valid.",
        $"broker: endpoint '{endpoint}' is not valid for the current platform",
        ErrorCategory.Validation);

    private void LogSuccess(string operation, string @namespace, TimeSpan elapsed)
    {
        try
        {
            _logger?.LogDebug(
                "Broker IPC {Operation} for namespace {Namespace} completed in {ElapsedMs:0.###}ms via {Endpoint}",
                operation, @namespace, elapsed.TotalMilliseconds, _endpoint);
        }
        catch
        {
            // Diagnostic sink failures never alter configuration results.
        }
    }

    private void LogBrokerRejection(string operation, string @namespace, ErrorCategory category, TimeSpan elapsed)
    {
        try
        {
            _logger?.LogWarning(
                "Broker IPC {Operation} for namespace {Namespace} rejected with {Category} in {ElapsedMs:0.###}ms",
                operation, @namespace, category, elapsed.TotalMilliseconds);
        }
        catch
        {
            // Diagnostic sink failures never alter configuration results.
        }
    }

    private void LogTransportFailure(string operation, ErrorCategory category, TimeSpan elapsed)
    {
        try
        {
            if (category == ErrorCategory.Canceled)
            {
                _logger?.LogDebug(
                    "Broker IPC {Operation} canceled after {ElapsedMs:0.###}ms via {Endpoint}",
                    operation, elapsed.TotalMilliseconds, _endpoint);
            }
            else
            {
                _logger?.LogError(
                    "Broker IPC {Operation} failed ({Category}) in {ElapsedMs:0.###}ms via {Endpoint}",
                    operation, category, elapsed.TotalMilliseconds, _endpoint);
            }
        }
        catch
        {
            // Diagnostic sink failures never alter configuration results.
        }
    }
}
