# Download and stage LibreOffice for the Windows installer bundle.
# Runs on Windows (locally or on the windows-latest CI runner).
#
# Produces vendor/libreoffice/win32-x64/LibreOffice/ (an administrative MSI
# extract containing program/soffice.exe), picked up by electron-builder's
# win.extraResources and found at runtime via INNO_BUNDLED_TOOLS_DIR.
#
# Usage: pwsh scripts/prepare-libreoffice.ps1 [-Version 26.8.3] [-Sha256 <hex>] [-RequireSha256]
param(
  [string]$Version = "26.8.3",
  [string]$Sha256 = $env:LO_SHA256,
  [switch]$RequireSha256
)

$ErrorActionPreference = "Stop"
$StrictSha256 = $RequireSha256.IsPresent -or ($env:LO_REQUIRE_SHA256 -eq "1")
$NotoRef = if ($env:NOTO_CJK_REF) { $env:NOTO_CJK_REF } else { "main" }
$RepoRoot = Split-Path -Parent $PSScriptRoot
$DestDir = Join-Path $RepoRoot "vendor/libreoffice/win32-x64"
$Msi = "LibreOffice_${Version}_Win_x86-64.msi"
$Url = "https://download.documentfoundation.org/libreoffice/stable/$Version/win/x86_64/$Msi"

$AlreadyStaged = Test-Path (Join-Path $DestDir "LibreOffice/program/soffice.exe")
if ($AlreadyStaged) {
  Write-Host "already staged: $DestDir/LibreOffice"
} else {
$TmpDir = Join-Path $env:TEMP ("lo-stage-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $TmpDir | Out-Null
try {
  $MsiPath = Join-Path $TmpDir $Msi
  Write-Host "downloading $Url"
  curl.exe --proto '=https' --tlsv1.2 -fL --retry 3 -o $MsiPath $Url

  if ($Sha256) {
    $Actual = (Get-FileHash -Algorithm SHA256 $MsiPath).Hash.ToLower()
    if ($Actual -ne $Sha256.ToLower()) { throw "SHA-256 mismatch: expected $Sha256, got $Actual" }
  } elseif ($StrictSha256) {
    throw "Missing required SHA-256 checksum for $Msi"
  } else {
    Write-Warning "Skipping SHA-256 verification for $Msi (checksum parameter/env unset)"
  }

  # Administrative install extracts the payload without installing anything.
  $ExtractDir = Join-Path $TmpDir "extract"
  New-Item -ItemType Directory -Path $ExtractDir | Out-Null
  $proc = Start-Process msiexec.exe -ArgumentList "/a `"$MsiPath`" /qn TARGETDIR=`"$ExtractDir`"" -Wait -PassThru
  if ($proc.ExitCode -ne 0) { throw "msiexec /a failed with exit code $($proc.ExitCode)" }

  New-Item -ItemType Directory -Path $DestDir -Force | Out-Null
  $Soffice = Get-ChildItem -Path $ExtractDir -Filter soffice.exe -Recurse -File | Select-Object -First 1
  if (-not $Soffice) { throw "LibreOffice administrative extract did not contain program/soffice.exe" }
  # The MSI product directory can change between releases (for example,
  # "LibreOffice" vs a versioned product name). Anchor on the actual engine.
  $OfficeRoot = Split-Path -Parent $Soffice.DirectoryName
  Move-Item $OfficeRoot (Join-Path $DestDir "LibreOffice")
  Write-Host "staged at $DestDir/LibreOffice"
} finally {
  Remove-Item -Recurse -Force $TmpDir -ErrorAction SilentlyContinue
}

}

# Bundle both serif and sans CJK fallbacks; keep source font choices distinct.
$FontsDir = Join-Path $DestDir "LibreOffice/share/fonts/truetype"
New-Item -ItemType Directory -Path $FontsDir -Force | Out-Null
foreach ($Family in @("Sans", "Serif")) {
  $FamilyUpper = $Family.ToUpperInvariant()
  foreach ($Weight in @("Regular", "Bold")) {
    $WeightUpper = $Weight.ToUpperInvariant()
    $Font = "Noto${Family}SC-${Weight}.otf"
    $Target = Join-Path $FontsDir $Font
    $ExpectedFontSha = [Environment]::GetEnvironmentVariable("NOTO_${FamilyUpper}_${WeightUpper}_SHA256")
    if (-not (Test-Path $Target)) {
      $TempTarget = "$Target.tmp"
      Write-Host "fetching $Font"
      curl.exe --proto '=https' --tlsv1.2 -fL --retry 3 -o $TempTarget `
        "https://raw.githubusercontent.com/googlefonts/noto-cjk/$NotoRef/$Family/SubsetOTF/SC/$Font"
      if ($LASTEXITCODE -ne 0) { throw "Font download failed: $Font" }
      if (-not (Test-Path $TempTarget) -or (Get-Item $TempTarget).Length -le 0) { throw "Downloaded font is empty: $Font" }
      if ($ExpectedFontSha) {
        $ActualFont = (Get-FileHash -Algorithm SHA256 $TempTarget).Hash.ToLower()
        if ($ActualFont -ne $ExpectedFontSha.ToLower()) {
          Remove-Item -Force $TempTarget -ErrorAction SilentlyContinue
          throw "Font SHA-256 mismatch for ${Font}: expected $ExpectedFontSha, got $ActualFont"
        }
      } elseif ($StrictSha256) {
        Remove-Item -Force $TempTarget -ErrorAction SilentlyContinue
        throw "Missing required SHA-256 checksum for $Font"
      } else {
        Write-Warning "Skipping SHA-256 verification for $Font (checksum env var unset)"
      }
      Move-Item -Force $TempTarget $Target
    }
  }
  $LicensePath = Join-Path $FontsDir "Noto${Family}-LICENSE.txt"
  $LicenseTemp = "$LicensePath.tmp"
  curl.exe --proto '=https' --tlsv1.2 -fL --retry 3 -o $LicenseTemp `
    "https://raw.githubusercontent.com/googlefonts/noto-cjk/$NotoRef/$Family/LICENSE"
  if ($LASTEXITCODE -ne 0) { throw "Font license download failed: $Family" }
  Move-Item -Force $LicenseTemp $LicensePath
}
