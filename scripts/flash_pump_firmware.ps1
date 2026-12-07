param(
    [ValidatePattern('^COM[0-9]+$')]
    [string]$Port
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$ports = @(Get-PnpDevice -PresentOnly -Class Ports | ForEach-Object {
    if ($_.Status -eq 'OK' -and $_.InstanceId -match '^(USB|FTDIBUS)\\' -and
        $_.FriendlyName -match '\((COM[0-9]+)\)$') {
        $Matches[1]
    }
} | Sort-Object -Unique)

if (!$ports.Count) {
    throw 'Chưa thấy cổng USB của ESP32. Cắm bo điều khiển bơm bằng cáp truyền dữ liệu.'
}
if (!$Port) {
    if ($ports.Count -ne 1) {
        throw "Có nhiều cổng USB ($($ports -join ', ')). Rút các bo khác hoặc chọn đúng bo bằng -Port COMx."
    }
    $Port = $ports[0]
}
if ($Port -notin $ports) {
    throw "$Port chưa được Windows nhận là cổng USB của ESP32."
}

$config = Join-Path $root 'firmware\ptit_pump_controller\pump_config.h'
if (!(Test-Path -LiteralPath $config)) {
    throw 'Thiếu pump_config.h. Dùng pump_config.example.h để nhập Wi-Fi, Worker và token của bộ bơm.'
}
$settings = Get-Content -LiteralPath $config -Raw
if ($settings -match '"your-wifi"|"your-wifi-password"|your-worker\.example|replace-with-worker-pump-device-token' -or
    $settings -notmatch '-----BEGIN CERTIFICATE-----') {
    throw 'Cần điền thông tin kết nối và chứng chỉ HTTPS trong pump_config.h.'
}

$python = Join-Path $root '.venv\Scripts\python.exe'
if (!(Test-Path -LiteralPath $python)) {
    $python = (Get-Command python -ErrorAction Stop).Source
}
& $python -m esptool version
if ($LASTEXITCODE -ne 0) { throw 'Python chưa có esptool.' }

Write-Output "Đang nạp bộ điều khiển bơm qua $Port."
& (Join-Path $PSScriptRoot 'build_pump_firmware.ps1') -PumpConfig $config

$cli = Join-Path $root '.runtime\arduino-cli\arduino-cli.exe'
if (!(Test-Path -LiteralPath $cli)) { $cli = (Get-Command arduino-cli -ErrorAction Stop).Source }
$stage = Join-Path $env:LOCALAPPDATA 'PTIT-Garden-Camera\pump-firmware\device'
$properties = & $cli compile --fqbn esp32:esp32:esp32 --show-properties=expanded (Join-Path $stage 'ptit_pump_controller')
if ($LASTEXITCODE -ne 0) { throw 'Không đọc được cấu hình nạp của ESP32.' }
$platform = ($properties | Where-Object { $_ -like 'runtime.platform.path=*' } | Select-Object -First 1) -replace '^runtime.platform.path=', ''
if (!$platform) { throw 'Không tìm thấy ESP32 Arduino core.' }
$bootApp = Join-Path $platform 'tools\partitions\boot_app0.bin'
$build = Join-Path $stage 'build'

& $python -m esptool --chip esp32 --port $Port --baud 115200 --before default_reset --after hard_reset write_flash `
    --flash_mode dio --flash_freq 80m --flash_size detect `
    0x1000 (Join-Path $build 'ptit_pump_controller.ino.bootloader.bin') `
    0x8000 (Join-Path $build 'ptit_pump_controller.ino.partitions.bin') `
    0xe000 $bootApp `
    0x10000 (Join-Path $build 'ptit_pump_controller.ino.bin')
if ($LASTEXITCODE -ne 0) { throw 'Nạp firmware bộ bơm thất bại.' }
Write-Output 'Đã nạp firmware. Kiểm tra báo kết nối trong mục Tưới tiêu trên web.'
