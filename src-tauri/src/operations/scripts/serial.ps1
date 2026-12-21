$ErrorActionPreference = 'Stop'
$parity = @{n='None';o='Odd';e='Even';m='Mark';s='Space'}
$port = [System.IO.Ports.SerialPort]::new(
    $env:YBOX_DEVICE, [int]$env:YBOX_BAUD, $parity[$env:YBOX_PARITY],
    [int]$env:YBOX_BITS, [int]$env:YBOX_STOP
)
try {
    $port.Encoding = [System.Text.Encoding]::UTF8
    $port.WriteTimeout = 3000
    $port.Open()
    [Console]::Title = "YBox - $env:YBOX_DEVICE ($env:YBOX_BAUD baud)"
    [Console]::WriteLine('Connected. Press Ctrl+] to disconnect.')
    [Console]::TreatControlCAsInput = $true
    while ($port.IsOpen) {
        if ($port.BytesToRead) { [Console]::Write($port.ReadExisting()) }
        if ([Console]::KeyAvailable) {
            $key = [Console]::ReadKey($true)
            if ([int]$key.KeyChar -eq 29) { break }
            if ([int]$key.KeyChar -ne 0) { $port.Write([string]$key.KeyChar) }
        } else { Start-Sleep -Milliseconds 12 }
    }
} catch {
    [Console]::WriteLine($_.Exception.Message)
    [Console]::WriteLine('Press any key to close.')
    [void][Console]::ReadKey($true)
} finally {
    $port.Dispose()
}
