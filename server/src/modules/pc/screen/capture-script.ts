/**
 * PowerShell that captures the whole virtual desktop (all monitors) at physical resolution and
 * prints "<screenW> <screenH> <imageW> <imageH>\n<base64 JPEG>" to stdout.
 *
 * Inputs (env only): PCR_MAX_WIDTH, PCR_QUALITY.
 * Exit code 3 = screen unavailable (locked / secure desktop / no session), anything else non-zero = failure.
 * Read-only: it changes nothing on the PC (DPI awareness is per process and ends with it).
 */
export const SCREEN_UNAVAILABLE_EXIT = 3;

export const CAPTURE_SCRIPT = String.raw`$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -Namespace PcRemote -Name ScreenNative -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
[DllImport("user32.dll", SetLastError = true)] public static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
[DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr desktop);
[DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern bool GetUserObjectInformationW(IntPtr obj, int index, System.Text.StringBuilder info, int length, out int needed);
'@
# Physical pixels, not DPI-scaled ones.
try { $aware = [PcRemote.ScreenNative]::SetProcessDpiAwarenessContext([IntPtr]::new(-4)) } catch { $aware = $false }
if (-not $aware) { [void][PcRemote.ScreenNative]::SetProcessDPIAware() }
# Locked PC / UAC prompt: the input desktop is not "Default" (or not even openable).
$desk = [PcRemote.ScreenNative]::OpenInputDesktop(0, $false, 1)
if ($desk -eq [IntPtr]::Zero) { [Console]::Error.Write('input desktop not accessible'); exit 3 }
try {
  $sb = New-Object System.Text.StringBuilder 256
  $needed = 0
  $ok = [PcRemote.ScreenNative]::GetUserObjectInformationW($desk, 2, $sb, 512, [ref]$needed)
  $deskName = $sb.ToString()
} finally { [void][PcRemote.ScreenNative]::CloseDesktop($desk) }
if ($ok -and $deskName -ne 'Default') { [Console]::Error.Write('input desktop is ' + $deskName); exit 3 }
$x = [PcRemote.ScreenNative]::GetSystemMetrics(76)
$y = [PcRemote.ScreenNative]::GetSystemMetrics(77)
$w = [PcRemote.ScreenNative]::GetSystemMetrics(78)
$h = [PcRemote.ScreenNative]::GetSystemMetrics(79)
if ($w -le 0 -or $h -le 0) { [Console]::Error.Write('no screen'); exit 3 }
$maxW = [int]$env:PCR_MAX_WIDTH
$q = [int]$env:PCR_QUALITY
$bmp = New-Object System.Drawing.Bitmap $w, $h
$g = [System.Drawing.Graphics]::FromImage($bmp)
try { $g.CopyFromScreen($x, $y, 0, 0, $bmp.Size) }
catch { [Console]::Error.Write($_.Exception.Message); exit 3 }
finally { $g.Dispose() }
$tw = $w
$th = $h
$out = $bmp
if ($maxW -gt 0 -and $w -gt $maxW) {
  $tw = $maxW
  $th = [int][Math]::Max(1, [Math]::Round($h * $maxW / $w))
  $out = New-Object System.Drawing.Bitmap $tw, $th
  $g2 = [System.Drawing.Graphics]::FromImage($out)
  $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g2.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $attrs = New-Object System.Drawing.Imaging.ImageAttributes
  $attrs.SetWrapMode([System.Drawing.Drawing2D.WrapMode]::TileFlipXY)
  $g2.DrawImage($bmp, (New-Object System.Drawing.Rectangle 0, 0, $tw, $th), 0, 0, $w, $h, [System.Drawing.GraphicsUnit]::Pixel, $attrs)
  $attrs.Dispose()
  $g2.Dispose()
  $bmp.Dispose()
}
$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
$params = New-Object System.Drawing.Imaging.EncoderParameters 1
$params.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality, [long]$q)
$ms = New-Object System.IO.MemoryStream
$out.Save($ms, $codec, $params)
$out.Dispose()
[Console]::Out.Write([string]$w + ' ' + [string]$h + ' ' + [string]$tw + ' ' + [string]$th + [char]10)
[Console]::Out.Write([Convert]::ToBase64String($ms.ToArray()))
`;
