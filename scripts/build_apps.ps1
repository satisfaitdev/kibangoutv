$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$sdk = "$env:LOCALAPPDATA\Android\Sdk"
$bt = "$sdk\build-tools\35.0.0"
$androidJar = "$sdk\platforms\android-35\android.jar"
$csc = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
$downloads = "$root\downloads"
$winIcon = "$root\apps\windows\kibangou.ico"
New-Item -ItemType Directory -Force -Path $downloads | Out-Null

# 1. Build Windows .exe (Embedded WebView2 Standalone)
Write-Host "Building KibangouTV-Windows.exe..."
$wv2Core = "$root\apps\windows\wv2\lib\net462\Microsoft.Web.WebView2.Core.dll"
$wv2Win = "$root\apps\windows\wv2\lib\net462\Microsoft.Web.WebView2.WinForms.dll"
$wv2Loader = "$root\apps\windows\wv2\runtimes\win-x64\native\WebView2Loader.dll"
& $csc /nologo /platform:x64 /target:winexe `
  /win32icon:"$winIcon" `
  /reference:$wv2Core /reference:$wv2Win `
  /resource:"$wv2Core,Microsoft.Web.WebView2.Core.dll" `
  /resource:"$wv2Win,Microsoft.Web.WebView2.WinForms.dll" `
  /resource:"$wv2Loader,WebView2Loader.dll" `
  /out:"$downloads\KibangouTV-Windows.exe" "$root\apps\windows\KibangouTV.cs" "$root\apps\windows\StreamRelay.cs"
if ($LASTEXITCODE -ne 0) { throw "Windows build failed" }

# 2. Ensure signing keystore via environment (fallback local dev keystore only if missing)
$keystore = if ($env:KIB_KEYSTORE_PATH) { $env:KIB_KEYSTORE_PATH } else { "$root\apps\kibangou-release.keystore" }
$ksAlias  = if ($env:KIB_KEY_ALIAS) { $env:KIB_KEY_ALIAS } else { "kibangou" }
$ksPass   = if ($env:KIB_KEYSTORE_PASS) { $env:KIB_KEYSTORE_PASS } else { "kibangou2026" }
$keyPass  = if ($env:KIB_KEY_PASS) { $env:KIB_KEY_PASS } else { $ksPass }
if (!(Test-Path $keystore)) {
    & keytool -genkeypair -v -keystore $keystore -storepass $ksPass -keypass $keyPass -alias $ksAlias -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=KibangouTV, O=KibangouTV, C=CG" | Out-Null
}

function Build-AndroidApk($name, $appDir, $outApk) {
    Write-Host "Building $name..."
    $buildDir = "$appDir\build"
    if (Test-Path $buildDir) { Remove-Item -Recurse -Force $buildDir }
    New-Item -ItemType Directory -Force -Path "$buildDir\res\drawable", "$buildDir\compiled", "$buildDir\classes", "$buildDir\dex" | Out-Null
    Copy-Item "$root\icon-192.png" "$buildDir\res\drawable\ic_launcher.png"

    & "$bt\aapt2.exe" compile --dir "$buildDir\res" -o "$buildDir\res.zip"
    if ($LASTEXITCODE -ne 0) { throw "$name aapt2 compile failed" }

    & "$bt\aapt2.exe" link -o "$buildDir\unaligned.apk" -I $androidJar --manifest "$appDir\AndroidManifest.xml" "$buildDir\res.zip" --java "$buildDir\gen"
    if ($LASTEXITCODE -ne 0) { throw "$name aapt2 link failed" }

    $javaFiles = Get-ChildItem -Recurse -Filter "*.java" -Path "$appDir\src", "$buildDir\gen" | ForEach-Object { $_.FullName }
    & javac -source 11 -target 11 -classpath $androidJar -d "$buildDir\classes" $javaFiles
    if ($LASTEXITCODE -ne 0) { throw "$name javac failed" }

    $classFiles = Get-ChildItem -Recurse -Filter "*.class" -Path "$buildDir\classes" | ForEach-Object { $_.FullName }
    & "$bt\d8.bat" --lib $androidJar --output "$buildDir\dex" $classFiles
    if ($LASTEXITCODE -ne 0) { throw "$name d8 failed" }

    # Inject classes.dex into unaligned.apk (zip)
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [System.IO.Compression.ZipFile]::Open("$buildDir\unaligned.apk", "Update")
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, "$buildDir\dex\classes.dex", "classes.dex") | Out-Null
    $zip.Dispose()

    & "$bt\zipalign.exe" -f -p 4 "$buildDir\unaligned.apk" "$buildDir\aligned.apk"
    if ($LASTEXITCODE -ne 0) { throw "$name zipalign failed" }

    & "$bt\apksigner.bat" sign --ks $keystore --ks-key-alias $ksAlias --ks-pass "pass:$ksPass" --key-pass "pass:$keyPass" --out $outApk "$buildDir\aligned.apk"
    if ($LASTEXITCODE -ne 0) { throw "$name apksigner failed" }
}

Build-AndroidApk "KibangouTV-Mobile" "$root\apps\android-mobile" "$downloads\KibangouTV-Mobile.apk"
Build-AndroidApk "KibangouTV-TV" "$root\apps\android-tv" "$downloads\KibangouTV-TV.apk"

Get-ChildItem $downloads | Select-Object Name, Length
