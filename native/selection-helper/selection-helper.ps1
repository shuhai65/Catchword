param(
  [int]$MinDrag = 6
)

# Catchword selection helper: global low-level mouse hook + WinForms message loop.
# Detects left-button drag selection (move >= MinDrag px) OR double/triple click
# (2+ clicks within 400ms and 5px). It does NOT touch the clipboard when a
# selection is detected: it emits the position immediately so the "translate"
# icon appears without delay, and only simulates Ctrl+C when the main process
# asks for the text (after the user clicks the icon).
#
# IMPORTANT: WH_MOUSE_LL callbacks are delivered through the installing
# thread's message queue. The script therefore runs a WinForms message loop
# (Application.Run + Timer); a plain blocking loop (WaitOne/Sleep) would stop
# dispatching hook callbacks and make the whole system's mouse lag badly.
# Clipboard capture runs on a dedicated STA worker thread so the message loop
# keeps pumping while waiting for Ctrl+C.
#
# stdout (one JSON line per event):
#   {"type":"ready"}
#   {"type":"pointerdown","x":123,"y":456}
#   {"type":"selection","x":123,"y":456}
#   {"type":"captured","text":"..."}
#   {"type":"error","message":"..."}
# stdin (one command per line):
#   capture  -> simulate Ctrl+C, read selection text, restore clipboard, emit captured
#   quit     -> exit
#
# NOTE: keep this file ASCII-only so Windows PowerShell 5.1 parses it reliably.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

Add-Type -AssemblyName System.Windows.Forms
Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @"
using System;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

public static class CatchwordMouseHook {
  public struct POINT { public int X; public int Y; }
  public delegate IntPtr HookProc(int nCode, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll", SetLastError = true)]
  static extern IntPtr SetWindowsHookEx(int idHook, HookProc lpfn, IntPtr hMod, uint dwThreadId);
  [DllImport("user32.dll", SetLastError = true)]
  static extern bool UnhookWindowsHookEx(IntPtr hhk);
  [DllImport("user32.dll")]
  static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")]
  static extern bool GetCursorPos(out POINT lpPoint);
  [DllImport("user32.dll")]
  static extern uint GetClipboardSequenceNumber();
  [DllImport("kernel32.dll")]
  static extern IntPtr GetModuleHandle(string lpModuleName);
  [DllImport("user32.dll")]
  static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

  const int WH_MOUSE_LL = 14;
  const int WM_LBUTTONDOWN = 0x0201;
  const int WM_LBUTTONUP = 0x0202;
  const int WM_RBUTTONDOWN = 0x0204;
  const uint KEYEVENTF_KEYUP = 0x0002;
  const byte VK_CONTROL = 0x11;
  const byte VK_C = 0x43;
  const int DRAG_MIN_SQ = 36;

  static HookProc proc;
  static IntPtr hook = IntPtr.Zero;
  static int downX, downY;
  static bool down = false;
  static int lastUpX, lastUpY, lastUpTime = 0, clickCount = 0;

  static readonly object clipLock = new object();
  static IDataObject savedClipboard = null;
  static bool clipboardChanged = false;
  static volatile bool captureDone = true;
  static volatile string capturedText = "";

  public static ConcurrentQueue<string> Events = new ConcurrentQueue<string>();
  public static ConcurrentQueue<string> Commands = new ConcurrentQueue<string>();

  // Read stdin on a background thread: Console.In.ReadLineAsync() blocks the calling
  // thread on PowerShell 5.1 / .NET Framework, which would stop the WinForms message
  // loop from pumping (and stall every mouse event system-wide).
  public static void StartStdinReader() {
    Thread t = new Thread(delegate() {
      try {
        while (true) {
          string line = Console.In.ReadLine();
          if (line == null) { Commands.Enqueue("quit"); break; }
          string cmd = line.Trim();
          if (cmd.Length > 0) Commands.Enqueue(cmd);
        }
      } catch {
        Commands.Enqueue("quit");
      }
    });
    t.IsBackground = true;
    t.Start();
  }

  public static void Start() {
    proc = new HookProc(HookCallback);
    hook = SetWindowsHookEx(WH_MOUSE_LL, proc, GetModuleHandle(null), 0);
    if (hook == IntPtr.Zero) throw new Exception("hook failed " + Marshal.GetLastWin32Error());
  }

  public static void Stop() {
    if (hook != IntPtr.Zero) { UnhookWindowsHookEx(hook); hook = IntPtr.Zero; }
  }

  static IntPtr HookCallback(int nCode, IntPtr wParam, IntPtr lParam) {
    if (nCode >= 0) {
      int msg = wParam.ToInt32();
      if (msg == WM_LBUTTONDOWN) {
        POINT p; GetCursorPos(out p);
        int now = Environment.TickCount;
        // multi-click: second/third press within 400ms and 5px counts as double/triple click
        if (now - lastUpTime <= 400 && Math.Abs(p.X - lastUpX) <= 5 && Math.Abs(p.Y - lastUpY) <= 5) {
          clickCount = clickCount + 1;
        } else {
          clickCount = 1;
        }
        downX = p.X; downY = p.Y; down = true;
        // notify main process on a fresh press so it can hide a stale icon;
        // skip for the 2nd/3rd press of a multi-click so the icon does not flicker
        if (clickCount <= 1) Events.Enqueue("d," + p.X + "," + p.Y);
      } else if (msg == WM_RBUTTONDOWN) {
        POINT p; GetCursorPos(out p);
        Events.Enqueue("d," + p.X + "," + p.Y);
      } else if (msg == WM_LBUTTONUP && down) {
        down = false;
        POINT p; GetCursorPos(out p);
        int dx = p.X - downX, dy = p.Y - downY;
        bool dragged = dx * dx + dy * dy >= DRAG_MIN_SQ;
        lastUpX = p.X; lastUpY = p.Y; lastUpTime = Environment.TickCount;
        // emit on drag end OR double/triple click (word/sentence selection without dragging)
        if (dragged || clickCount >= 2) { Events.Enqueue("s," + p.X + "," + p.Y); }
        if (dragged) { clickCount = 0; }
      }
    }
    return CallNextHookEx(hook, nCode, wParam, lParam);
  }

  public static void SendCtrlC() {
    keybd_event(VK_CONTROL, 0, 0, UIntPtr.Zero);
    keybd_event(VK_C, 0, 0, UIntPtr.Zero);
    keybd_event(VK_C, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
    keybd_event(VK_CONTROL, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
  }

  // Save clipboard -> Ctrl+C -> wait for the clipboard sequence to change -> read text.
  // Runs on a dedicated STA worker thread (see StartCapture) so the hook message loop keeps pumping.
  static string CaptureSelection() {
    savedClipboard = null;
    clipboardChanged = false;
    try { savedClipboard = Clipboard.GetDataObject(); } catch { savedClipboard = null; }
    uint seq = GetClipboardSequenceNumber();
    SendCtrlC();

    Stopwatch sw = Stopwatch.StartNew();
    while (sw.ElapsedMilliseconds < 500) {
      Thread.Sleep(8);
      if (GetClipboardSequenceNumber() != seq) { clipboardChanged = true; break; }
    }

    string text = "";
    if (clipboardChanged) {
      for (int j = 0; j < 8; j++) {
        try {
          text = Clipboard.GetText();
          if (text.Length > 0) break;
        } catch {
          text = "";
        }
        Thread.Sleep(8);
      }
    }
    return text ?? "";
  }

  public static void StartCapture() {
    if (!captureDone) return;
    captureDone = false;
    capturedText = "";
    Thread t = new Thread(delegate() {
      string result = "";
      try {
        lock (clipLock) { result = CaptureSelection(); }
      } catch {
        result = "";
      }
      capturedText = result ?? "";
      captureDone = true;
    });
    t.SetApartmentState(ApartmentState.STA);
    t.IsBackground = true;
    t.Start();
  }

  public static bool CaptureDone {
    get { return captureDone; }
  }

  public static string TakeCapturedText() {
    string text = capturedText;
    capturedText = "";
    return text ?? "";
  }

  public static void RestoreClipboardAsync() {
    Thread t = new Thread(delegate() {
      try {
        lock (clipLock) {
          if (savedClipboard != null) Clipboard.SetDataObject(savedClipboard, true);
          else if (clipboardChanged) Clipboard.Clear();
          savedClipboard = null;
          clipboardChanged = false;
        }
      } catch { }
    });
    t.SetApartmentState(ApartmentState.STA);
    t.IsBackground = true;
    t.Start();
  }
}
"@

function Emit($obj) {
  $json = $obj | ConvertTo-Json -Compress
  [Console]::Out.WriteLine($json)
  [Console]::Out.Flush()
}

try {
  [CatchwordMouseHook]::Start()
  [CatchwordMouseHook]::StartStdinReader()
  Emit @{ type = 'ready' }
} catch {
  Emit @{ type = 'error'; message = $_.Exception.Message }
  exit 1
}

$state = @{
  capturing = $false
  quit = $false
}

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 10
$timer.Add_Tick({
  # 1. drain mouse hook events and forward them to the main process
  $evt = $null
  while ([CatchwordMouseHook]::Events.TryDequeue([ref]$evt)) {
    $parts = $evt.Split(',')
    $kind = $parts[0]
    $x = [int]$parts[1]
    $y = [int]$parts[2]
    if ($kind -eq 'd') {
      Emit @{ type = 'pointerdown'; x = $x; y = $y }
    } elseif ($kind -eq 's') {
      Emit @{ type = 'selection'; x = $x; y = $y }
    }
  }

  # 2. capture finished on the worker thread: emit text first, then restore clipboard asynchronously
  if ($state.capturing -and [CatchwordMouseHook]::CaptureDone) {
    $state.capturing = $false
    $text = [CatchwordMouseHook]::TakeCapturedText()
    if ($text -and $text.Trim().Length -gt 0) {
      Emit @{ type = 'captured'; text = $text }
    } else {
      Emit @{ type = 'captured'; text = '' }
    }
    [CatchwordMouseHook]::RestoreClipboardAsync()
  }

  # 3. stdin commands (read on a background thread): capture / quit
  $cmd = $null
  while ([CatchwordMouseHook]::Commands.TryDequeue([ref]$cmd)) {
    if ($cmd -eq 'quit') {
      $state.quit = $true
    } elseif ($cmd -eq 'capture' -and -not $state.capturing) {
      $state.capturing = $true
      [CatchwordMouseHook]::StartCapture()
    }
  }

  if ($state.quit) {
    $timer.Stop()
    [CatchwordMouseHook]::Stop()
    [System.Windows.Forms.Application]::ExitThread()
  }
})
$timer.Start()
[System.Windows.Forms.Application]::Run()
