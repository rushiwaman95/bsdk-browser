$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$Destination = Join-Path $ProjectRoot 'resources\tor'
$Temp = Join-Path $env:TEMP 'bsdk-tor-expert-bundle'
Write-Host 'Download the Windows x86_64 Tor Expert Bundle from the official Tor Project:' -ForegroundColor Cyan
Write-Host 'https://download.torproject.org/tor/'
Write-Host 'Choose the stable Tor Expert Bundle for Windows (x86_64), plus its .asc signature.'
$Archive = Read-Host 'Enter the full path to the downloaded .tar.gz file'
if (!(Test-Path -LiteralPath $Archive)) { throw "Archive not found: $Archive" }
if (Test-Path $Temp) { Remove-Item $Temp -Recurse -Force }
New-Item -ItemType Directory -Path $Temp -Force | Out-Null
New-Item -ItemType Directory -Path $Destination -Force | Out-Null
# Windows 10/11 includes tar.exe. Extract the complete bundle, preserving tor/data layout.
tar.exe -xzf $Archive -C $Temp
if ($LASTEXITCODE -ne 0) { throw 'Extraction failed. Install 7-Zip or use a valid .tar.gz archive.' }
$TorExe = Get-ChildItem -Path $Temp -Filter tor.exe -Recurse -File | Select-Object -First 1
if (!$TorExe) { throw 'tor.exe was not found in the archive.' }
$BundleRoot = $TorExe.Directory.Parent.FullName
# Copy the complete extracted bundle; main process searches recursively for tor.exe and geoip files.
Get-ChildItem -Path $Temp -Force | ForEach-Object {
  Copy-Item -Path $_.FullName -Destination $Destination -Recurse -Force
}
$InstalledTor = Get-ChildItem -Path $Destination -Filter tor.exe -Recurse -File | Select-Object -First 1
if (!$InstalledTor) { throw 'Tor copy verification failed.' }
Write-Host "Tor installed at: $($InstalledTor.FullName)" -ForegroundColor Green
Write-Host 'Next: npm install, then npm start.'
