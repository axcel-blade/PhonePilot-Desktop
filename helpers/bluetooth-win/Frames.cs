using System.Buffers.Binary;

namespace PhonePilot.Bluetooth;

/// <summary>What a frame on stdin or stdout means. Core uses the same numbers.</summary>
internal enum FrameType : byte
{
    /// <summary>To core: JSON with "state" (ready, off or unsupported) and, when ready, "address".</summary>
    Status = 0,

    /// <summary>To core: a phone connected.</summary>
    Opened = 1,

    /// <summary>Both ways: bytes to or from a phone.</summary>
    Data = 2,

    /// <summary>Both ways: the connection ended, or must end.</summary>
    Closed = 3,

    /// <summary>To core: the last data for this connection was sent, so the next may follow.</summary>
    Written = 4,
}

internal readonly record struct Frame(FrameType Type, uint Connection, byte[] Payload);

/// <summary>Frames are: type (1 byte), connection (4), length (4), payload. Numbers are big-endian.</summary>
internal sealed class FrameStream(Stream input, Stream output) : IDisposable
{
    private const int HeaderSize = 9;
    private const int MaxPayload = 64 * 1024;
    private readonly SemaphoreSlim _writing = new(1, 1);

    /// <summary>Returns null when core closed the pipe.</summary>
    public async Task<Frame?> ReadAsync()
    {
        var header = new byte[HeaderSize];
        if (await input.ReadAtLeastAsync(header, HeaderSize, throwOnEndOfStream: false) < HeaderSize)
        {
            return null;
        }
        var length = BinaryPrimitives.ReadUInt32BigEndian(header.AsSpan(5));
        if (length > MaxPayload)
        {
            throw new InvalidDataException("The frame is too large.");
        }
        var payload = new byte[length];
        await input.ReadExactlyAsync(payload);
        return new Frame((FrameType)header[0], BinaryPrimitives.ReadUInt32BigEndian(header.AsSpan(1)), payload);
    }

    public async Task WriteAsync(FrameType type, uint connection, ReadOnlyMemory<byte> payload = default)
    {
        var frame = new byte[HeaderSize + payload.Length];
        frame[0] = (byte)type;
        BinaryPrimitives.WriteUInt32BigEndian(frame.AsSpan(1), connection);
        BinaryPrimitives.WriteUInt32BigEndian(frame.AsSpan(5), (uint)payload.Length);
        payload.CopyTo(frame.AsMemory(HeaderSize));
        await _writing.WaitAsync();
        try
        {
            await output.WriteAsync(frame);
            await output.FlushAsync();
        }
        finally
        {
            _writing.Release();
        }
    }

    public void Dispose() => _writing.Dispose();
}
