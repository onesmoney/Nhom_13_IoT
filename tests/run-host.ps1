$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
$vsRoot = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $vsRoot) { throw 'Visual Studio C++ Build Tools are required for the host tests.' }
$vcvars = Join-Path $vsRoot 'VC\Auxiliary\Build\vcvars64.bat'
$buildDir = Join-Path $projectRoot '.pio\host-tests'
New-Item -ItemType Directory -Force -Path $buildDir | Out-Null
Push-Location $buildDir
try {
  # cmd is used only to load the compiler environment and compile/run tests.
  $compile = 'call "' + $vcvars + '" >nul && cl /nologo /std:c++17 /EHsc /W4 /D_CRT_SECURE_NO_WARNINGS /I"' + $projectRoot + '\tests\host" /I"' + $projectRoot + '\include" "' + $projectRoot + '\src\OfflineQueue.cpp" "' + $projectRoot + '\src\DhtSensor.cpp" "' + $projectRoot + '\tests\host\offline_queue_test.cpp" /Fe:offline_queue_test.exe && offline_queue_test.exe'
  & cmd /d /s /c $compile
  if ($LASTEXITCODE -ne 0) { throw "Host tests failed: $LASTEXITCODE" }
} finally { Pop-Location }
