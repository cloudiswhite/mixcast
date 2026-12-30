$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$root = Split-Path $PSScriptRoot -Parent
$base = 'https://nodejs.org/dist/latest-v22.x'
$arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
$tmp = Join-Path $env:TEMP ('mixcast-node-' + [guid]::NewGuid())
New-Item -ItemType Directory $tmp | Out-Null
try {
  $sums = (New-Object Net.WebClient).DownloadString("$base/SHASUMS256.txt") -split "`n"
  $line = $sums | Where-Object { $_ -match "node-v[\d.]+-win-$arch\.zip" } | Select-Object -First 1
  $hash, $name = $line.Trim() -split '\s+'
  $zip = Join-Path $tmp $name
  Invoke-WebRequest "$base/$name" -OutFile $zip -UseBasicParsing
  if ((Get-FileHash $zip -Algorithm SHA256).Hash -ne $hash) { throw 'Unduhan Node.js rusak. Coba lagi.' }
  Expand-Archive $zip $tmp
  $dest = Join-Path $root '.node'
  if (Test-Path $dest) { Remove-Item $dest -Recurse -Force }
  Move-Item (Join-Path $tmp ([IO.Path]::GetFileNameWithoutExtension($name))) $dest
} catch { Write-Host "  $($_.Exception.Message)"; exit 1 }
finally { Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue }
