param([switch]$Wokwi, [string]$PumpConfig)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$source = Join-Path $root 'firmware\ptit_pump_controller'
$cli = Join-Path $root '.runtime\arduino-cli\arduino-cli.exe'
if (!(Test-Path -LiteralPath $cli)) {
    $cli = (Get-Command arduino-cli -ErrorAction Stop).Source
}
if ($Wokwi -and $PumpConfig) { throw 'Wokwi uses the fixed loopback demo configuration.' }
$profile = if ($Wokwi) { 'wokwi' } else { 'device' }
$stage = Join-Path $env:LOCALAPPDATA "PTIT-Garden-Camera\pump-firmware\$profile"
$sketch = Join-Path $stage 'ptit_pump_controller'
$build = Join-Path $stage 'build'
$stagedConfig = Join-Path $sketch 'pump_config.h'
New-Item -ItemType Directory -Path $sketch -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $source 'ptit_pump_controller.ino'), (Join-Path $source 'pump_config.example.h') -Destination $sketch -Force

try {
    if ($PumpConfig) {
        Copy-Item -LiteralPath (Resolve-Path -LiteralPath $PumpConfig).Path -Destination $stagedConfig -Force
    }
    $flags = if ($Wokwi) { @('--build-property', 'compiler.cpp.extra_flags=-DPTIT_PUMP_WOKWI') } else { @() }
    $properties = & $cli compile --fqbn esp32:esp32:esp32 --show-properties=expanded $sketch
    if ($LASTEXITCODE -ne 0) { throw 'Could not read the ESP32 build settings.' }
    $compilerPath = ($properties | Where-Object { $_ -like 'compiler.path=*' } | Select-Object -First 1) -replace '^compiler.path=', ''
    if (!$compilerPath -or !(Test-Path -LiteralPath (Join-Path $compilerPath 'xtensa-esp32-elf-g++.exe'))) {
        $toolPath = ($properties | Where-Object { $_ -like 'runtime.tools.xtensa-esp32-elf-gcc.path=*' } | Select-Object -First 1) -replace '^runtime.tools.xtensa-esp32-elf-gcc.path=', ''
        if ($toolPath) {
            $nestedBin = Join-Path $toolPath 'xtensa-esp32-elf\bin'
            if (Test-Path -LiteralPath (Join-Path $nestedBin 'xtensa-esp32-elf-g++.exe')) {
                $flags += @('--build-property', "compiler.path=$nestedBin/")
            }
        }
    }
    if (!($properties -like 'runtime.tools.esptool_py.path=*')) {
        $esptoolDir = Join-Path $root '.venv\Scripts'
        if (Test-Path -LiteralPath (Join-Path $esptoolDir 'esptool.exe')) {
            $flags += @('--build-property', "runtime.tools.esptool_py.path=$esptoolDir")
        }
    }
    & $cli compile --fqbn esp32:esp32:esp32 --build-path $build @flags $sketch
    if ($LASTEXITCODE -ne 0) { throw 'ESP32 firmware build failed.' }
    if ($Wokwi) {
        $output = Join-Path $source '.wokwi-build'
        New-Item -ItemType Directory -Path $output -Force | Out-Null
        Copy-Item -LiteralPath (Join-Path $build 'ptit_pump_controller.ino.bin'), (Join-Path $build 'ptit_pump_controller.ino.elf') -Destination $output -Force
        Write-Output "Wokwi firmware: $output"
    } else {
        Write-Output "ESP32 firmware: $build"
    }
} finally {
    if ($PumpConfig -and (Test-Path -LiteralPath $stagedConfig)) {
        Remove-Item -LiteralPath $stagedConfig
    }
}
