# Prepares pack images for Discord Art Assets upload:
# center-crop to square + resize to 1024x1024 (Discord recommendation), JPEG q90.
#
#   powershell -File scripts/prepare-upload.ps1

param(
    [string]$Source = "assets\discord",
    [string]$Target = "assets\discord-upload",
    [int]$Size = 1024
)

Add-Type -AssemblyName System.Drawing

if (-not (Test-Path $Source)) {
    Write-Error "No source folder: $Source"
    exit 1
}

New-Item -ItemType Directory -Force -Path $Target | Out-Null
Get-ChildItem -Path $Target -File | Remove-Item -Force -ErrorAction SilentlyContinue

$jpegCodec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() |
    Where-Object { $_.MimeType -eq 'image/jpeg' }

$done = 0
$failed = 0

foreach ($file in (Get-ChildItem -Path $Source -File | Where-Object { $_.Extension -match '^\.(jpg|jpeg|png)$' })) {
    $image = $null
    $bitmap = $null
    $graphics = $null
    $params = $null
    try {
        $image = [System.Drawing.Image]::FromFile($file.FullName)
        $side = [Math]::Min($image.Width, $image.Height)
        $srcX = [int](($image.Width - $side) / 2)
        $srcY = [int](($image.Height - $side) / 2)

        $bitmap = New-Object System.Drawing.Bitmap $Size, $Size
        $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
        $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
        $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality

        $destRect = New-Object System.Drawing.Rectangle 0, 0, $Size, $Size
        $srcRect = New-Object System.Drawing.Rectangle $srcX, $srcY, $side, $side
        $graphics.DrawImage($image, $destRect, $srcRect, [System.Drawing.GraphicsUnit]::Pixel)

        if ($file.Extension -match '^\.png$') {
            $out = Join-Path $Target ($file.BaseName + ".png")
            $bitmap.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
        } else {
            $out = Join-Path $Target ($file.BaseName + ".jpg")
            $params = New-Object System.Drawing.Imaging.EncoderParameters 1
            $params.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), 90
            $bitmap.Save($out, $jpegCodec, $params)
        }
        $done += 1
    } catch {
        $failed += 1
        Write-Warning ("failed: " + $file.Name)
    } finally {
        if ($params) { $params.Dispose() }
        if ($graphics) { $graphics.Dispose() }
        if ($bitmap) { $bitmap.Dispose() }
        if ($image) { $image.Dispose() }
    }
}

$sum = (Get-ChildItem -Path $Target -File | Measure-Object -Property Length -Sum).Sum
$totalMb = [Math]::Round($sum / 1MB, 1)
Write-Output "done: $done files, failed: $failed, size: $totalMb MB"
Write-Output "folder: $((Resolve-Path $Target).Path)"
