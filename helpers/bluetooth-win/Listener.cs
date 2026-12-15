using System.Collections.Concurrent;
using System.Globalization;
using System.Runtime.InteropServices.WindowsRuntime;
using System.Text.Json;
using Windows.Devices.Bluetooth;
using Windows.Devices.Bluetooth.Rfcomm;
using Windows.Devices.Radios;
using Windows.Networking.Sockets;
using Windows.Storage.Streams;

namespace PhonePilot.Bluetooth;

/// <summary>
/// Accepts RFCOMM connections and passes their bytes to core unread. Core encrypts and authenticates
/// every connection itself, so nothing here is trusted with keys or contents.
/// </summary>
internal sealed class Listener(FrameStream core, Guid service) : IDisposable
{
    private const int MaxConnections = 8;
    private const uint ReadSize = 16 * 1024;
    private static readonly TimeSpan CheckInterval = TimeSpan.FromSeconds(5);

    private readonly ConcurrentDictionary<uint, StreamSocket> _sockets = new();
    private RfcommServiceProvider? _provider;
    private StreamSocketListener? _listener;
    private string _lastStatus = "";
    private uint _nextId;

    /// <summary>Starts listening whenever Bluetooth is on, and again after it was off.</summary>
    public async Task WatchAsync(CancellationToken stop)
    {
        using var timer = new PeriodicTimer(CheckInterval);
        do
        {
            try
            {
                await CheckAsync();
            }
            catch (Exception error) when (error is not OperationCanceledException)
            {
                StopListening();
                await ReportAsync(new { state = "off", message = error.Message });
            }
        }
        while (await timer.WaitForNextTickAsync(stop));
    }

    private async Task CheckAsync()
    {
        var adapter = await BluetoothAdapter.GetDefaultAsync();
        if (adapter is null || !adapter.IsClassicSupported)
        {
            StopListening();
            await ReportAsync(new { state = "unsupported" });
            return;
        }
        var radio = await adapter.GetRadioAsync();
        if (radio?.State != RadioState.On)
        {
            StopListening();
            await ReportAsync(new { state = "off" });
            return;
        }
        if (_provider is null)
        {
            await StartListeningAsync();
        }
        await ReportAsync(new { state = "ready", address = FormatAddress(adapter.BluetoothAddress) });
    }

    private async Task StartListeningAsync()
    {
        var provider = await RfcommServiceProvider.CreateAsync(RfcommServiceId.FromUuid(service));
        var listener = new StreamSocketListener();
        listener.ConnectionReceived += async (sender, args) => await ServeAsync(args.Socket);
        try
        {
            // Windows also encrypts the radio link, and only lets devices in that are paired with it.
            await listener.BindServiceNameAsync(
                provider.ServiceId.AsString(),
                SocketProtectionLevel.BluetoothEncryptionWithAuthentication);
            provider.StartAdvertising(listener);
        }
        catch
        {
            listener.Dispose();
            throw;
        }
        (_provider, _listener) = (provider, listener);
    }

    private void StopListening()
    {
        _provider?.StopAdvertising();
        _listener?.Dispose();
        (_provider, _listener) = (null, null);
    }

    private async Task ServeAsync(StreamSocket socket)
    {
        var id = Interlocked.Increment(ref _nextId);
        if (_sockets.Count >= MaxConnections || !_sockets.TryAdd(id, socket))
        {
            socket.Dispose();
            return;
        }
        try
        {
            await core.WriteAsync(FrameType.Opened, id);
            var buffer = new Windows.Storage.Streams.Buffer(ReadSize);
            while (true)
            {
                var read = await socket.InputStream.ReadAsync(buffer, ReadSize, InputStreamOptions.Partial);
                if (read.Length == 0)
                {
                    break;
                }
                await core.WriteAsync(FrameType.Data, id, read.ToArray());
            }
        }
        catch (Exception)
        {
            // The phone went away, or core closed the connection. Both end up below.
        }
        Close(id);
        await core.WriteAsync(FrameType.Closed, id);
    }

    public async Task SendAsync(uint id, byte[] data)
    {
        if (!_sockets.TryGetValue(id, out var socket))
        {
            return;
        }
        try
        {
            await socket.OutputStream.WriteAsync(data.AsBuffer());
            await core.WriteAsync(FrameType.Written, id);
        }
        catch (Exception)
        {
            Close(id); // makes ServeAsync report it
        }
    }

    public void Close(uint id)
    {
        if (_sockets.TryRemove(id, out var socket))
        {
            socket.Dispose();
        }
    }

    private async Task ReportAsync(object status)
    {
        var text = JsonSerializer.Serialize(status);
        if (text == _lastStatus)
        {
            return;
        }
        _lastStatus = text;
        await core.WriteAsync(FrameType.Status, 0, System.Text.Encoding.UTF8.GetBytes(text));
    }

    private static string FormatAddress(ulong address) =>
        string.Join(':', Enumerable.Range(0, 6).Select(i =>
            ((address >> (40 - (8 * i))) & 0xff).ToString("X2", CultureInfo.InvariantCulture)));

    public void Dispose()
    {
        StopListening();
        foreach (var id in _sockets.Keys)
        {
            Close(id);
        }
    }
}
