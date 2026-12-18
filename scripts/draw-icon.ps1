param(
  [Parameter(Mandatory = $true)][string]$Output,
  [int]$Size = 256
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$bmp = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
$g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
$g.Clear([System.Drawing.Color]::Transparent)

$scale = $Size / 256.0
$g.ScaleTransform($scale, $scale)

$compact = $Size -le 32

function New-SquirclePath([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $k = $r * 0.62
  $x2 = $x + $w
  $y2 = $y + $h

  $path.StartFigure()
  $path.AddLine($x + $r, $y, $x2 - $r, $y)
  $path.AddBezier($x2 - $r, $y, $x2 - $r + $k, $y, $x2, $y + $r - $k, $x2, $y + $r)
  $path.AddLine($x2, $y + $r, $x2, $y2 - $r)
  $path.AddBezier($x2, $y2 - $r, $x2, $y2 - $r + $k, $x2 - $r + $k, $y2, $x2 - $r, $y2)
  $path.AddLine($x2 - $r, $y2, $x + $r, $y2)
  $path.AddBezier($x + $r, $y2, $x + $r - $k, $y2, $x, $y2 - $r + $k, $x, $y2 - $r)
  $path.AddLine($x, $y2 - $r, $x, $y + $r)
  $path.AddBezier($x, $y + $r, $x, $y + $r - $k, $x + $r - $k, $y, $x + $r, $y)
  $path.CloseFigure()
  return $path
}

function New-RoundRectPath([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = [Math]::Min([Math]::Min($w, $h), $r * 2.0)
  $path.AddArc($x, $y, $d, $d, 180, 90)
  $path.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $path.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $path.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  return $path
}

$pad = if ($compact) { 8.0 } else { 16.0 }
$box = 256.0 - $pad * 2.0
$rad = if ($compact) { 56.0 } else { 54.0 }

if (-not $compact) {
  $shadowPath = New-SquirclePath $pad ($pad + 4.5) $box $box $rad
  $shadowBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(40, 14, 11, 8))
  $g.FillPath($shadowBrush, $shadowPath)
  $shadowBrush.Dispose()
  $shadowPath.Dispose()
}

$cardPath = New-SquirclePath $pad $pad $box $box $rad
$bgRect = New-Object System.Drawing.RectangleF($pad, $pad, $box, $box)
$bgBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
  $bgRect,
  [System.Drawing.Color]::FromArgb(255, 44, 39, 34),
  [System.Drawing.Color]::FromArgb(255, 24, 21, 18),
  65.0
)
$g.FillPath($bgBrush, $cardPath)

if (-not $compact) {
  $innerPath = New-SquirclePath ($pad + 1.0) ($pad + 1.0) ($box - 2.0) ($box - 2.0) ($rad - 1.0)
  $rimBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    $bgRect,
    [System.Drawing.Color]::FromArgb(56, 255, 250, 242),
    [System.Drawing.Color]::FromArgb(14, 255, 250, 242),
    90.0
  )
  $rimPen = New-Object System.Drawing.Pen($rimBrush, 2.0)
  $g.DrawPath($rimPen, $innerPath)
  $rimPen.Dispose()
  $rimBrush.Dispose()
  $innerPath.Dispose()
}

$glyphState = $g.Save()
if ($compact) {
  $g.TranslateTransform(128.0, 128.0)
  $g.ScaleTransform(1.06, 1.06)
  $g.TranslateTransform(-128.0, -128.0)
}

# Letter P (outer contour + generous inner counter)
$pPath = New-Object System.Drawing.Drawing2D.GraphicsPath([System.Drawing.Drawing2D.FillMode]::Alternate)
$pTop = 73.0
$pBot = 181.0
$pLeft = 50.0
$pStemRight = 74.0
$pFlat = 95.0
$pBowlBot = 142.0
$pBowlR = ($pBowlBot - $pTop) / 2.0

$pPath.StartFigure()
$pPath.AddLine($pLeft, $pTop, $pFlat, $pTop)
$pPath.AddArc($pFlat - $pBowlR, $pTop, $pBowlR * 2.0, $pBowlR * 2.0, 270.0, 180.0)
$pPath.AddLine($pFlat, $pBowlBot, $pStemRight, $pBowlBot)
$pPath.AddLine($pStemRight, $pBot, $pLeft, $pBot)
$pPath.CloseFigure()

$cTop = 94.0
$cBot = 121.0
$cFlat = 94.0
$cR = ($cBot - $cTop) / 2.0
$pPath.StartFigure()
$pPath.AddLine($pStemRight, $cTop, $cFlat, $cTop)
$pPath.AddArc($cFlat - $cR, $cTop, $cR * 2.0, $cR * 2.0, 270.0, 180.0)
$pPath.AddLine($cFlat, $cBot, $pStemRight, $cBot)
$pPath.CloseFigure()

# Letter r (humanist spur + smooth shoulder arch)
$rPath = New-Object System.Drawing.Drawing2D.GraphicsPath([System.Drawing.Drawing2D.FillMode]::Winding)
$rPath.StartFigure()
$rPath.AddLine(142.0, 104.0, 163.0, 104.0)
$rPath.AddLine(163.0, 118.0, 163.5, 118.0)
$rPath.AddBezier(163.5, 118.0, 168.5, 106.0, 178.0, 102.5, 191.0, 103.5)
$rPath.AddLine(191.0, 103.5, 191.0, 124.5)
$rPath.AddBezier(191.0, 124.5, 175.5, 122.5, 165.5, 130.0, 165.5, 145.0)
$rPath.AddLine(165.5, 145.0, 165.5, 181.0)
$rPath.AddLine(165.5, 181.0, 142.0, 181.0)
$rPath.CloseFigure()

$ivoryRect = New-Object System.Drawing.RectangleF(46.0, 70.0, 164.0, 116.0)
$ivoryBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
  $ivoryRect,
  [System.Drawing.Color]::FromArgb(255, 253, 250, 244),
  [System.Drawing.Color]::FromArgb(255, 241, 235, 224),
  90.0
)
$g.FillPath($ivoryBrush, $pPath)
$g.FillPath($ivoryBrush, $rPath)

# Vermilion theme dot
$dotR = 12.0
$dotX = 190.0 - $dotR
$dotY = 166.5 - $dotR
$dotD = $dotR * 2.0
$barPath = New-Object System.Drawing.Drawing2D.GraphicsPath
$barPath.AddEllipse($dotX, $dotY, $dotD, $dotD)
$barRect = New-Object System.Drawing.RectangleF($dotX, $dotY, $dotD, $dotD)
$barBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
  $barRect,
  [System.Drawing.Color]::FromArgb(255, 224, 84, 62),
  [System.Drawing.Color]::FromArgb(255, 178, 59, 43),
  90.0
)
$g.FillPath($barBrush, $barPath)

$g.Restore($glyphState)

$outPath = [System.IO.Path]::GetFullPath($Output)
$bmp.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)

$barBrush.Dispose()
$barPath.Dispose()
$ivoryBrush.Dispose()
$rPath.Dispose()
$pPath.Dispose()
$bgBrush.Dispose()
$cardPath.Dispose()
$g.Dispose()
$bmp.Dispose()
