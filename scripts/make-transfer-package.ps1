$ErrorActionPreference = 'Stop'
$source = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$stage = Join-Path ([IO.Path]::GetTempPath()) ('firefly-transfer-' + [guid]::NewGuid().ToString('N'))
$archive = Join-Path $source 'firefly-transfer-20261130.zip'
New-Item -ItemType Directory -Path $stage | Out-Null

$excludedDirs = @(
  (Join-Path $source '.git'),
  (Join-Path $source 'node_modules'),
  (Join-Path $source 'out'),
  (Join-Path $source 'dist'),
  (Join-Path $source '.tmp'),
  (Join-Path $source '.tmp-r'),
  (Join-Path $source '.repro'),
  (Join-Path $source '.smoke-tmp'),
  (Join-Path $source 'test-results'),
  (Join-Path $source 'Firefly-App')
)
$xd = $excludedDirs -join ' '
& robocopy $source $stage /E /COPY:DAT /R:1 /W:1 /XD $excludedDirs (Join-Path $source 'resources\demo\te.degproj\results') | Out-Host
if ($LASTEXITCODE -gt 7) { throw "robocopy failed with exit code $LASTEXITCODE" }

$inputDir = Join-Path $stage 'transfer-input\metabolomics'
New-Item -ItemType Directory -Path $inputDir -Force | Out-Null
Copy-Item 'F:\0708\螃蟹代谢组\非靶代谢\Report.html' (Join-Path $inputDir 'Report.html')
Copy-Item 'F:\0708\螃蟹代谢组\非靶代谢\00.data\螃蟹代谢.xlsx' (Join-Path $inputDir 'crab-metabolomics.xlsx')

Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $archive -CompressionLevel Optimal -Force
$archiveInfo = Get-Item $archive
$files = Get-ChildItem $stage -Recurse -File | Measure-Object Length -Sum
[PSCustomObject]@{
  Archive = $archiveInfo.FullName
  ArchiveBytes = $archiveInfo.Length
  ArchiveGB = [math]::Round($archiveInfo.Length / 1GB, 3)
  StagedFiles = $files.Count
  StagedBytes = $files.Sum
  Stage = $stage
}
