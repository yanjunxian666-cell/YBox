$ErrorActionPreference = 'Stop'
$target = [Net.IPAddress]::Parse($env:YBOX_IP)
$trace = $env:YBOX_TRACE -eq '1'
$ping = [Net.NetworkInformation.Ping]::new()
$bytes = [byte[]]::new(32)
try {
    for ($seq = 1; !$trace -or $seq -le 30; $seq++) {
        $ttl = if ($trace) { $seq } else { 128 }
        $options = [Net.NetworkInformation.PingOptions]::new($ttl, $false)
        $timer = [Diagnostics.Stopwatch]::StartNew()
        $reply = $ping.Send($target, 1500, $bytes, $options)
        $elapsed = $timer.ElapsedMilliseconds
        $status = $reply.Status.ToString()
        $address = if ($reply.Address -and $status -ne 'TimedOut') { $reply.Address.ToString() }
        $ms = if ($status -eq 'Success') { $reply.RoundtripTime } elseif ($status -eq 'TtlExpired') { $elapsed }
        [Console]::WriteLine((@{seq=$seq;address=$address;ms=$ms;status=$status} | ConvertTo-Json -Compress))
        if ($trace -and $status -eq 'Success') { break }
        if (!$trace) { Start-Sleep -Milliseconds ([Math]::Max(0, [int](1000 - $timer.ElapsedMilliseconds))) }
    }
} finally { $ping.Dispose() }
