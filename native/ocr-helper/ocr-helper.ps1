param(
  [string]$ImagePath = '',
  [string]$Lang = 'en',
  [switch]$ListLangs
)

# Catchword OCR helper：封装 Windows 自带 OCR（Windows.Media.Ocr）
# 契约见 docs/04-contracts.md §5：stdout 输出单行 UTF-8 JSON；退出码 0 成功 / 1 其他 / 2 参数错误 / 3 语言不可用
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

function Write-Json($obj) {
  Write-Output ($obj | ConvertTo-Json -Compress -Depth 8)
}

try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime] | Out-Null
  [Windows.Globalization.Language, Windows.Foundation, ContentType=WindowsRuntime] | Out-Null
  [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime] | Out-Null
  [Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType=WindowsRuntime] | Out-Null
  [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime] | Out-Null
  [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType=WindowsRuntime] | Out-Null

  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]

  function Await($WinRtTask, $ResultType) {
    $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
    $netTask = $asTask.Invoke($null, @($WinRtTask))
    $netTask.Wait(-1) | Out-Null
    return $netTask.Result
  }

  $available = @()
  foreach ($l in [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages) { $available += $l.LanguageTag }

  if ($ListLangs) {
    Write-Json @{ ok = $true; languages = @($available) }
    exit 0
  }

  if ([string]::IsNullOrWhiteSpace($ImagePath)) {
    Write-Json @{ ok = $false; error = @{ code = 'BAD_ARGS'; message = 'ImagePath is required' } }
    exit 2
  }
  if (-not (Test-Path -LiteralPath $ImagePath)) {
    Write-Json @{ ok = $false; error = @{ code = 'IMAGE_NOT_FOUND'; message = 'image not found' } }
    exit 1
  }

  $want = $Lang.ToLowerInvariant()
  $langTag = $null
  if ($want -eq 'en') {
    $langTag = $available | Where-Object { $_ -like 'en-*' } | Select-Object -First 1
  } elseif ($want -eq 'zh') {
    $langTag = $available | Where-Object { $_ -like 'zh-*' } | Select-Object -First 1
  } else {
    $langTag = $available | Where-Object { $_ -eq $Lang } | Select-Object -First 1
  }
  if (-not $langTag) {
    Write-Json @{ ok = $false; error = @{ code = 'LANG_NOT_AVAILABLE'; message = ('no OCR language for ' + $Lang); available = @($available) } }
    exit 3
  }

  $language = [Windows.Globalization.Language]::new([string]$langTag)
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($language)
  if ($null -eq $engine) {
    Write-Json @{ ok = $false; error = @{ code = 'ENGINE_UNAVAILABLE'; message = 'ocr engine unavailable' } }
    exit 1
  }

  $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($ImagePath)) ([Windows.Storage.StorageFile])
  $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $ocr = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])

  $linesOut = @()
  foreach ($line in $ocr.Lines) {
    $wordsOut = @()
    $minX = [double]::MaxValue
    $minY = [double]::MaxValue
    $maxX = 0.0
    $maxY = 0.0
    foreach ($w in $line.Words) {
      $r = $w.BoundingRect
      $wb = @{
        x = [math]::Round([double]$r.X, 1)
        y = [math]::Round([double]$r.Y, 1)
        w = [math]::Round([double]$r.Width, 1)
        h = [math]::Round([double]$r.Height, 1)
      }
      $wordsOut += @{ text = $w.Text; box = $wb }
      if ($r.X -lt $minX) { $minX = $r.X }
      if ($r.Y -lt $minY) { $minY = $r.Y }
      if (($r.X + $r.Width) -gt $maxX) { $maxX = $r.X + $r.Width }
      if (($r.Y + $r.Height) -gt $maxY) { $maxY = $r.Y + $r.Height }
    }
    if ($wordsOut.Count -eq 0) { continue }
    $lb = @{
      x = [math]::Round([double]$minX, 1)
      y = [math]::Round([double]$minY, 1)
      w = [math]::Round([double]($maxX - $minX), 1)
      h = [math]::Round([double]($maxY - $minY), 1)
    }
    $linesOut += @{ text = $line.Text; box = $lb; words = @($wordsOut) }
  }

  Write-Json @{
    ok = $true
    engine = 'windows-ocr'
    lang = [string]$langTag
    image = @{ width = $decoder.PixelWidth; height = $decoder.PixelHeight }
    lines = @($linesOut)
  }
  exit 0
} catch {
  Write-Json @{ ok = $false; error = @{ code = 'OCR_FAILED'; message = $_.Exception.Message } }
  exit 1
}
