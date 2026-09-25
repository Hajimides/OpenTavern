param(
    [ValidateSet('debug', 'release')]
    [string]$Variant = 'debug'
)

$ErrorActionPreference = 'Stop'
$mobileRoot = Split-Path -Parent $PSScriptRoot

$jdkCandidates = @(
    (Get-ChildItem 'C:\Program Files\Microsoft' -Directory -Filter 'jdk-21*' -ErrorAction SilentlyContinue |
        Sort-Object Name -Descending |
        Select-Object -First 1 -ExpandProperty FullName),
    $env:JAVA_HOME,
    'C:\Program Files\Android\Android Studio\jbr'
) | Where-Object { $_ -and (Test-Path (Join-Path $_ 'bin\java.exe')) }

function Test-Jdk21([string]$JdkPath) {
    $javaProcess = $null
    try {
        $startInfo = New-Object System.Diagnostics.ProcessStartInfo
        $startInfo.FileName = Join-Path $JdkPath 'bin\java.exe'
        $startInfo.Arguments = '-version'
        $startInfo.UseShellExecute = $false
        $startInfo.RedirectStandardError = $true
        $javaProcess = [System.Diagnostics.Process]::Start($startInfo)
        $javaVersion = $javaProcess.StandardError.ReadToEnd()
        $javaProcess.WaitForExit()
        $majorVersion = [regex]::Match($javaVersion, 'version\s+["'']?(\d+)')
        return $javaProcess.ExitCode -eq 0 -and $majorVersion.Success -and [int]$majorVersion.Groups[1].Value -ge 21
    } catch {
        return $false
    } finally {
        if ($javaProcess) { $javaProcess.Dispose() }
    }
}

$jdkHome = $jdkCandidates | Where-Object { Test-Jdk21 $_ } | Select-Object -First 1

if (-not $jdkHome) {
    throw 'JDK 21 or newer is required. Install JDK 21 or set JAVA_HOME.'
}

$androidSdkCandidates = @(
    $env:ANDROID_HOME,
    $env:ANDROID_SDK_ROOT,
    (Join-Path $env:LOCALAPPDATA 'Android\Sdk')
) | Where-Object { $_ -and (Test-Path $_) }

if (-not $androidSdkCandidates) {
    throw 'No Android SDK was found. Install it with Android Studio or set ANDROID_HOME.'
}

$env:JAVA_HOME = $jdkHome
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

        $apkDir = if ($Variant -eq 'release') {
            Join-Path (Get-Location) 'app\build\outputs\apk\release'
        } else {
            Join-Path (Get-Location) 'app\build\outputs\apk\debug'
        }
        $built = Get-ChildItem $apkDir -Filter '*.apk' -ErrorAction SilentlyContinue |
            Sort-Object LastWriteTime -Descending |
            Select-Object -First 1
        if ($built) {
            $dist = Join-Path $mobileRoot 'dist'
            New-Item -ItemType Directory -Force -Path $dist | Out-Null
            $pkg = Get-Content (Join-Path $mobileRoot 'package.json') -Raw | ConvertFrom-Json
            $ver = if ($pkg.version) { $pkg.version } else { '0.0.0' }
            $name = "OpenTavern-$ver-$Variant.apk"
            $dest = Join-Path $dist $name
            Copy-Item $built.FullName $dest -Force
            Write-Host "APK copied to $dest ($([math]::Round($built.Length/1MB, 2)) MB)"
        }
    } finally {
        Pop-Location
    }
} finally {
    Pop-Location
}
