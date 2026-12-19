$ErrorActionPreference = 'Stop'
$index = [int]$env:YBOX_ADAPTER
$proxy = Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' -ErrorAction SilentlyContinue
foreach ($nic in [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
    $config = $nic.GetIPProperties()
    $v4 = $nic.Supports([Net.NetworkInformation.NetworkInterfaceComponent]::IPv4)
    $v6 = $nic.Supports([Net.NetworkInformation.NetworkInterfaceComponent]::IPv6)
    if (!(($v4 -and $config.GetIPv4Properties().Index -eq $index) -or ($v6 -and $config.GetIPv6Properties().Index -eq $index))) { continue }
    $addresses = @($config.GatewayAddresses | ForEach-Object { $_.Address })
    $gateway = $addresses | Sort-Object { $_.AddressFamily -ne 'InterNetwork' } | Select-Object -First 1
    $samples = @()
    if ($gateway) {
        $ping = [Net.NetworkInformation.Ping]::new()
        try {
            for ($i=0; $i -lt 3; $i++) {
                try {
                    $reply = $ping.Send($gateway, 800)
                    if ($reply.Status -eq 'Success') { $samples += $reply.RoundtripTime }
                } catch {}
            }
        } finally { $ping.Dispose() }
    }
    $result = @{
        gateway = $(if ($gateway) { $gateway.ToString() })
        gatewayMs = $(if ($samples.Count) { ($samples | Measure-Object -Average).Average })
        replies = $samples.Count
        dns = @($config.DnsAddresses | ForEach-Object { $_.ToString() })
        proxy = [bool]($proxy.ProxyEnable -and $proxy.ProxyServer)
        pac = [bool]$proxy.AutoConfigURL
        envProxy = [bool]($env:HTTP_PROXY -or $env:HTTPS_PROXY -or $env:ALL_PROXY)
    }
    [Console]::WriteLine(($result | ConvertTo-Json -Compress))
    exit 0
}
exit 1
