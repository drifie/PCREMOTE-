/**
 * Remote input events for Screen Peek control (touch / mouse / keyboard / typing).
 *
 * Every input comes from the already-paired phone (the API auth between the app
 * and server guards these routes) and is validated as a closed shape before
 * anything is executed: action names are fixed, strings are length-capped,
 * coordinates are normalized fractions 0..1 of the whole virtual desktop,
 * and the text is passed to PowerShell through the environment (PCR_TEXT) —
 * never spliced into the script text. The script performs only the requested
 * input on the user's own interactive desktop and prints nothing sensitive.
 */

export type InputAction =
  | { type: 'click'; x: number; y: number; button?: 'left' | 'right' | 'middle'; double?: boolean }
  | { type: 'move'; x: number; y: number }
  | { type: 'drag'; fromX: number; fromY: number; toX: number; toY: number }
  | { type: 'scroll'; x: number; y: number; deltaY: number }
  | { type: 'key'; key: string }
  | { type: 'keys'; keys: string[] }
  | { type: 'type'; text: string };

const LEFT = 'left';
const RIGHT = 'right';
const MIDDLE = 'middle';

export const MAX_INPUT_TEXT = 2000;
export const MAX_KEY_CHORD = 5;

/** Real key names SendInput accepts ('VK_*' strings). Everything else is rejected. */
const KEY_NAMES = new Set([
  'VK_ESCAPE', 'VK_TAB', 'VK_RETURN', 'VK_SPACE', 'VK_BACK',
  'VK_LEFT', 'VK_UP', 'VK_RIGHT', 'VK_DOWN',
  'VK_HOME', 'VK_END', 'VK_PRIOR', 'VK_NEXT', 'VK_INSERT', 'VK_DELETE',
  'VK_F1', 'VK_F2', 'VK_F3', 'VK_F4', 'VK_F5', 'VK_F6',
  'VK_F7', 'VK_F8', 'VK_F9', 'VK_F10', 'VK_F11', 'VK_F12',
  'VK_SHIFT', 'VK_CONTROL', 'VK_MENU',
  'VK_LWIN', 'VK_RWIN',
  'VK_CAPITAL', 'VK_NUMLOCK', 'VK_SCROLL',
  'VK_VOLUME_MUTE', 'VK_VOLUME_DOWN', 'VK_VOLUME_UP',
  'VK_MEDIA_PLAY_PAUSE', 'VK_MEDIA_STOP', 'VK_MEDIA_PREV_TRACK', 'VK_MEDIA_NEXT_TRACK',
]);

function isSingleAscii(v: unknown): v is string {
  return typeof v === 'string' && v.length === 1 && /^[\x20-\x7e]$/.test(v);
}

function isKeyName(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  if (KEY_NAMES.has(v.toUpperCase())) return true;
  if (isSingleAscii(v)) return true;
  return /^VK_NUMPAD[0-9]$/.test(v);
}

function isFrac(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
}

export function parseInputEvent(body: unknown): InputAction | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  const type = typeof b['type'] === 'string' ? (b['type'] as string) : '';

  switch (type) {
    case 'click': {
      if (!isFrac(b['x']) || !isFrac(b['y'])) return null;
      const btn = b['button'];
      const button = btn === RIGHT ? RIGHT : btn === MIDDLE ? MIDDLE : LEFT;
      return { type: 'click', x: b['x'] as number, y: b['y'] as number, button, double: b['double'] === true };
    }
    case 'move': {
      if (!isFrac(b['x']) || !isFrac(b['y'])) return null;
      return { type: 'move', x: b['x'] as number, y: b['y'] as number };
    }
    case 'drag': {
      if (!isFrac(b['fromX']) || !isFrac(b['fromY']) || !isFrac(b['toX']) || !isFrac(b['toY'])) return null;
      return { type: 'drag', fromX: b['fromX'] as number, fromY: b['fromY'] as number, toX: b['toX'] as number, toY: b['toY'] as number };
    }
    case 'scroll': {
      if (!isFrac(b['x']) || !isFrac(b['y'])) return null;
      const d = b['deltaY'];
      if (typeof d !== 'number' || !Number.isFinite(d)) return null;
      return { type: 'scroll', x: b['x'] as number, y: b['y'] as number, deltaY: Math.max(-50, Math.min(50, Math.trunc(d))) };
    }
    case 'key': {
      if (!isKeyName(b['key'])) return null;
      return { type: 'key', key: (b['key'] as string).toUpperCase() };
    }
    case 'keys': {
      const keys = b['keys'];
      if (!Array.isArray(keys) || keys.length === 0 || keys.length > MAX_KEY_CHORD) return null;
      if (!keys.every((k) => isKeyName(k))) return null;
      return { type: 'keys', keys: keys.map((k) => (k as string).toUpperCase()) };
    }
    case 'type': {
      const text = b['text'];
      if (typeof text !== 'string' || text.length === 0 || text.length > MAX_INPUT_TEXT) return null;
      return { type: 'type', text };
    }
    default:
      return null;
  }
}

/**
 * PowerShell (SendInput) that performs `event` on the interactive desktop.
 * Inputs (env only): PCR_ACTION, PCR_X1, PCR_Y1, PCR_X2, PCR_Y2, PCR_DELTA,
 * PCR_BUTTON, PCR_DOUBLE, PCR_KEY, PCR_KEYS, PCR_TEXT.
 * Exit code 3 = screen/desktop unavailable (locked), 0 = done, anything else = failure.
 *
 * Text is typed with KEYEVENTF_UNICODE scan codes (raw UTF-16 code units),
 * so punctuation never becomes a SendKeys escape sequence.
 */
export const INPUT_SCRIPT = String.raw`$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -Namespace PcRemote -Name InputNative -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint cInputs, INPUT[] pInputs, int cbSize);
[DllImport("user32.dll", SetLastError = true)] public static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
[DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr desktop);
[DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern bool GetUserObjectInformationW(IntPtr obj, int index, System.Text.StringBuilder info, int length, out int needed);
[StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public UIntPtr dwExtraInfo; }
[StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public UIntPtr dwExtraInfo; }
[StructLayout(LayoutKind.Explicit)] public struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
[StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public INPUTUNION u; }
'@
try { $aware = [PcRemote.InputNative]::SetProcessDpiAwarenessContext([IntPtr]::new(-4)) } catch { $aware = $false }
if (-not $aware) { [void][PcRemote.InputNative]::SetProcessDPIAware() }
$desk = [PcRemote.InputNative]::OpenInputDesktop(0, $false, 1)
if ($desk -eq [IntPtr]::Zero) { [Console]::Error.Write('input desktop not accessible'); exit 3 }
try {
  $sb = New-Object System.Text.StringBuilder 256
  $needed = 0
  $ok = [PcRemote.InputNative]::GetUserObjectInformationW($desk, 2, $sb, 512, [ref]$needed)
  $deskName = $sb.ToString()
} finally { [void][PcRemote.InputNative]::CloseDesktop($desk) }
if ($ok -and $deskName -ne 'Default') { [Console]::Error.Write('input desktop is ' + $deskName); exit 3 }
$vx = [PcRemote.InputNative]::GetSystemMetrics(76)
$vy = [PcRemote.InputNative]::GetSystemMetrics(77)
$vw = [PcRemote.InputNative]::GetSystemMetrics(78)
$vh = [PcRemote.InputNative]::GetSystemMetrics(79)
if ($vw -le 0 -or $vh -le 0) { [Console]::Error.Write('no screen'); exit 3 }
$size = [System.Runtime.InteropServices.Marshal]::SizeOf([type][PcRemote.InputNative+INPUT])
function ToPx($fx, $fy) {
  $x = $vx + [int][Math]::Round(([double]$fx) * ($vw - 1))
  $y = $vy + [int][Math]::Round(([double]$fy) * ($vh - 1))
  if ($x -lt $vx) { $x = $vx }
  if ($y -lt $vy) { $y = $vy }
  if ($x -gt $vx + $vw - 1) { $x = $vx + $vw - 1 }
  if ($y -gt $vy + $vh - 1) { $y = $vy + $vh - 1 }
  return @($x, $y)
}
function Mouse($flags, $data) {
  $inp = New-Object PcRemote.InputNative+INPUT
  $inp.type = 0
  $inp.u.mi.dwFlags = [uint32]$flags
  $inp.u.mi.mouseData = [uint32]$data
  return $inp
}
function Key($vk, $down) {
  $inp = New-Object PcRemote.InputNative+INPUT
  $inp.type = 1
  $inp.u.ki.wVk = [uint16]$vk
  if (-not $down) { $inp.u.ki.dwFlags = 2 }
  return $inp
}
function SendAll($inputs) {
  if ($inputs.Count -eq 0) { return }
  $arr = $inputs.ToArray([type][PcRemote.InputNative+INPUT])
  $sent = [PcRemote.InputNative]::SendInput([uint32]$arr.Length, $arr, $size)
  if ($sent -ne $arr.Length) { throw ('SendInput sent ' + $sent + ' of ' + $arr.Length) }
}
function VkCode($name) {
  if ($name.Length -eq 1) {
    return [int][Enum]::Parse([System.Windows.Forms.Keys], $name.ToUpperInvariant())
  }
  return [int][Enum]::Parse([System.Windows.Forms.Keys], $name)
}
$action = $env:PCR_ACTION
if ($action -eq 'click') {
  $p = ToPx $env:PCR_X1 $env:PCR_Y1
  [void][PcRemote.InputNative]::SetCursorPos($p[0], $p[1])
  $btn = $env:PCR_BUTTON
  $down = 2; $up = 4
  if ($btn -eq 'right') { $down = 8; $up = 16 }
  elseif ($btn -eq 'middle') { $down = 32; $up = 64 }
  $list = New-Object System.Collections.Generic.List[PcRemote.InputNative+INPUT]
  $list.Add((Mouse $down 0)); $list.Add((Mouse $up 0))
  if ($env:PCR_DOUBLE -eq '1') { $list.Add((Mouse $down 0)); $list.Add((Mouse $up 0)) }
  SendAll $list
}
elseif ($action -eq 'move') {
  $p = ToPx $env:PCR_X1 $env:PCR_Y1
  [void][PcRemote.InputNative]::SetCursorPos($p[0], $p[1])
}
elseif ($action -eq 'drag') {
  $a = ToPx $env:PCR_X1 $env:PCR_Y1
  $b = ToPx $env:PCR_X2 $env:PCR_Y2
  [void][PcRemote.InputNative]::SetCursorPos($a[0], $a[1])
  $list = New-Object System.Collections.Generic.List[PcRemote.InputNative+INPUT]
  $list.Add((Mouse 2 0))
  SendAll $list
  for ($i = 1; $i -le 12; $i++) {
    $t = $i / 12.0
    $x = [int][Math]::Round($a[0] + ($b[0] - $a[0]) * $t)
    $y = [int][Math]::Round($a[1] + ($b[1] - $a[1]) * $t)
    [void][PcRemote.InputNative]::SetCursorPos($x, $y)
    Start-Sleep -Milliseconds 16
  }
  $list2 = New-Object System.Collections.Generic.List[PcRemote.InputNative+INPUT]
  $list2.Add((Mouse 4 0))
  SendAll $list2
}
elseif ($action -eq 'scroll') {
  $p = ToPx $env:PCR_X1 $env:PCR_Y1
  [void][PcRemote.InputNative]::SetCursorPos($p[0], $p[1])
  $d = [int]$env:PCR_DELTA
  $list = New-Object System.Collections.Generic.List[PcRemote.InputNative+INPUT]
  $list.Add((Mouse 2048 ($d * 120)))
  SendAll $list
}
elseif ($action -eq 'key') {
  $code = VkCode $env:PCR_KEY
  $list = New-Object System.Collections.Generic.List[PcRemote.InputNative+INPUT]
  $list.Add((Key $code $true)); $list.Add((Key $code $false))
  SendAll $list
}
elseif ($action -eq 'keys') {
  $names = $env:PCR_KEYS -split ','
  $codes = @()
  foreach ($n in $names) { $codes += (VkCode $n) }
  $list = New-Object System.Collections.Generic.List[PcRemote.InputNative+INPUT]
  foreach ($c in $codes) { $list.Add((Key $c $true)) }
  for ($i = $codes.Length - 1; $i -ge 0; $i--) { $list.Add((Key $codes[$i] $false)) }
  SendAll $list
}
elseif ($action -eq 'type') {
  $text = $env:PCR_TEXT
  $list = New-Object System.Collections.Generic.List[PcRemote.InputNative+INPUT]
  foreach ($ch in $text.ToCharArray()) {
    $down = New-Object PcRemote.InputNative+INPUT
    $down.type = 1
    $down.u.ki.wScan = [uint16][int]$ch
    $down.u.ki.dwFlags = 4
    $up = New-Object PcRemote.InputNative+INPUT
    $up.type = 1
    $up.u.ki.wScan = [uint16][int]$ch
    $up.u.ki.dwFlags = 6
    $list.Add($down); $list.Add($up)
  }
  SendAll $list
}
else { [Console]::Error.Write('unknown action'); exit 1 }
exit 0
`;
