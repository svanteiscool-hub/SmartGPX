param(
  [Parameter(Mandatory = $true)][string]$Select,
  [Parameter(Mandatory = $true)][string]$Area,
  [Parameter(Mandatory = $true)][string]$Pen,
  [Parameter(Mandatory = $true)][string]$Eraser
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$icons = @{select = $Select; area = $Area; pen = $Pen; eraser = $Eraser}
foreach ($icon in $icons.GetEnumerator()) {
  $source = [System.Drawing.Bitmap]::new($icon.Value)
  $bitmap = [System.Drawing.Bitmap]::new(48, 48, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $graphic = [System.Drawing.Graphics]::FromImage($bitmap)
  try {
    $graphic.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $scale = 44 / [Math]::Max($source.Width, $source.Height)
    $width = [int]($source.Width * $scale)
    $height = [int]($source.Height * $scale)
    $graphic.DrawImage($source, [int]((48 - $width) / 2), [int]((48 - $height) / 2), $width, $height)
    $output = Join-Path $PSScriptRoot "../src/assets/editor-$($icon.Key).png"
    $bitmap.Save($output, [System.Drawing.Imaging.ImageFormat]::Png)
  } finally {
    $graphic.Dispose()
    $bitmap.Dispose()
    $source.Dispose()
  }
}
