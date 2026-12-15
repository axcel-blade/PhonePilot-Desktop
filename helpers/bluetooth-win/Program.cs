using PhonePilot.Bluetooth;

// Started by PhonePilot core, which talks to it over stdin and stdout. It ends when core does.
if (args.Length != 1 || !Guid.TryParse(args[0], out var service))
{
    Console.Error.WriteLine("This program is started by PhonePilot. Run \"pnpm core start\" instead.");
    return 1;
}

using var core = new FrameStream(Console.OpenStandardInput(), Console.OpenStandardOutput());
using var listener = new Listener(core, service);
using var stop = new CancellationTokenSource();
var watching = listener.WatchAsync(stop.Token);

while (await core.ReadAsync() is { } frame)
{
    switch (frame.Type)
    {
        case FrameType.Data:
            // Core waits for "written" before it sends more, so this never piles up. Not awaited, so
            // one slow phone cannot hold up another.
            _ = listener.SendAsync(frame.Connection, frame.Payload);
            break;
        case FrameType.Closed:
            listener.Close(frame.Connection);
            break;
        default:
            throw new InvalidDataException("Unexpected frame from core.");
    }
}

await stop.CancelAsync();
try
{
    await watching;
}
catch (OperationCanceledException)
{
    // Expected.
}
return 0;
