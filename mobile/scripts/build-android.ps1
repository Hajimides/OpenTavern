param(
    [ValidateSet('debug', 'release')]
    [string]$Variant = 'debug'
)

$ErrorActionPreference = 'Stop'
$mobileRoot = Split-Path -Parent $PSScriptRoot

$jdkCandidates = @(
    (Get-ChildItem 'C:\Program Files\Microsoft' -Directory -Filter 'jdk-17*' -ErrorAction SilentlyContinue |
        Sort-Object Name -Descending |
        Select-Object -First 1 -ExpandProperty FullName),
    $env:JAVA_HOME,
    'C:\Program Files\Android\Android Studio\jbr'
) | Where-Object { $_ -and (Test-Path (Join-Path $_ 'bin\java.exe')) }

if (-not $jdkCandidates) {
    throw 'No JDK was found. Install JDK 17 or set JAVA_HOME.'
}

$androidSdkCandidates = @(
    $env:ANDROID_HOME,
    $env:ANDROID_SDK_ROOT,
    (Join-Path $env:LOCALAPPDATA 'Android\Sdk')
) | Where-Object { $_ -and (Test-Path $_) }

if (-not $androidSdkCandidates) {
    throw 'No Android SDK was found. Install it with Android Studio or set ANDROID_HOME.'
}

$env:JAVA_HOME = $jdkCandidates[0]
$env:ANDROID_HOME = $androidSdkCandidates[0]
$env:ANDROID_SDK_ROOT = $androidSdkCandidates[0]

Push-Location $mobileRoot
try {
    & npm.cmd run cap:sync
    if ($LASTEXITCODE -ne 0) {
        throw "Capacitor sync failed with exit code $LASTEXITCODE."
    }

    Push-Location 'android'
    try {
        $task = if ($Variant -eq 'release') { 'assembleRelease' } else { 'assembleDebug' }
        & .\gradlew.bat $task --console=plain
        if ($LASTEXITCODE -ne 0) {
            throw "Gradle build failed with exit code $LASTEXITCODE."
        }
    } finally {
        Pop-Location
    }
} finally {
    Pop-Location
}
