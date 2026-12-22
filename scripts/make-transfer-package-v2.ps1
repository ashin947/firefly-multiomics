$ErrorActionPreference = 'Stop'
$source = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$stage = Join-Path ([IO.Path]::GetTempPath()) ('firefly-transfer-' + [guid]::NewGuid().ToString('N'))
$archive = Join-Path $source 'firefly-transfer-20261130.zip'
New-Item -ItemType Directory -Path $stage | Out-Null

$excluded = @(
  (Join-Path $source '.git'),
  (Join-Path $source 'node_modules'),
  (Join-Path $source 'out'),
  (Join-Path $source 'dist'),
  (Join-Path $source '.tmp'),
  (Join-Path $source '.tmp-r'),
  (Join-Path $source '.repro'),
  (Join-Path $source '.smoke-tmp'),
  (Join-Path $source 'test-results'),
  (Join-Path $source 'Firefly-App'),
  (Join-Path $source 'resources\demo\te.degproj\results')
)
& robocopy $source $stage /E /COPY:DAT /R:1 /W:1 /XD $excluded | Out-Host
if ($LASTEXITCODE -gt 7) { throw "robocopy failed with exit code $LASTEXITCODE" }

$inputDir = Join-Path $stage 'transfer-input\metabolomics'
New-Item -ItemType Directory -Path $inputDir -Force | Out-Null
$report = Get-ChildItem -LiteralPath 'F:\0708' -Filter 'Report.html' -File -Recurse | Select-Object -First 1
$xlsx = Get-ChildItem -LiteralPath 'F:\0708' -Filter '*.xlsx' -File -Recurse | Sort-Object Length -Descending | Select-Object -First 1
if (-not $report) { throw 'Report.html was not found below F:\0708' }
if (-not $xlsx) { throw 'No xlsx file was found below F:\0708' }
Copy-Item -LiteralPath $report.FullName (Join-Path $inputDir 'Report.html')
Copy-Item -LiteralPath $xlsx.FullName (Join-Path $inputDir 'crab-metabolomics.xlsx')

Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $archive -CompressionLevel Optimal -Force
$archiveInfo = Get-Item -LiteralPath $archive
$staged = Get-ChildItem -LiteralPath $stage -Recurse -File | Measure-Object Length -Sum
[PSCustomObject]@{
  Archive = $archiveInfo.FullName
  ArchiveBytes = $archiveInfo.Length
  ArchiveGB = [math]::Round($archiveInfo.Length / 1GB, 3)
  StagedFiles = $staged.Count
  StagedBytes = $staged.Sum
  ExternalReport = $report.FullName
  ExternalXlsx = $xlsx.FullName
}
