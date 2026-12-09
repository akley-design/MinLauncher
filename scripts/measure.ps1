<#
.SYNOPSIS
    Measures the launcher and writes the samples into a file of measurements.

.DESCRIPTION
    The script is the outside observer of `docs/PROTOCOL.md`: it starts
    the launcher, waits for its window, waits for the player to click
    "Play", waits for the window of the game, and writes down what it
    saw. It never touches the launcher it measures: it reads the
    processes, the windows and the clock, and nothing else.

    The click of a person is captured passively with a low-level mouse
    hook that lives on its own thread. The hook only reads the
    timestamps of the clicks; it does not move the mouse, does not click
    and does not write anything into the launcher.

    The click that the script makes itself (`-AutoPlay`) is measured
    where it is made. The event of the click goes into the queue of the
    system, and the system takes it when it can - on a busy machine
    that is half a minute after the click, and the hook would then say
    that the game appeared before the click was made.

.PARAMETER Launcher
    The executable to measure. The default is the release build of the
    launcher, in the build directory of the project.

.PARAMETER Runs
    How many times the launcher is started in the warm phase. The
    protocol asks for thirty.

.PARAMETER ColdRuns
    How many times the launcher is started with an empty cache. The
    cache is the regenerable data of the launcher (the libraries, the
    assets and the runtimes); the accounts, the settings and the
    installed versions are not touched.

.PARAMETER GameWaitSeconds
    How long to wait before the memory of the game is read. The
    protocol asks for sixty seconds: the game needs that long to load
    and to settle.

.PARAMETER TimeoutSeconds
    How long to wait for the window of the launcher, for the process of
    the game and for the window of the game.

.PARAMETER Out
    The file the samples are written into. The samples that are already
    in the file are kept, so the measurement can be continued.

.PARAMETER Scenario
    The scenario the measurements belong to. It is usually the version
    of the game.

.PARAMETER GameVersion
    The version of the game that was measured. It goes into the
    metadata of the file.

.PARAMETER NoGame
    Do not wait for the game: only the launcher is measured.

.PARAMETER AutoPlay
    Click the button "Play" by itself, with a real mouse event.

    The measurement needs a click on "Play", and the click has to be a
    real one: the hook of the mouse reads the input of the mouse, and a
    message sent to the window is not that. The script therefore moves
    the cursor to the point of the button and presses it with
    `SendInput` - the same event a hand on the mouse puts into the queue
    of the system, and the same event the hook reads.

    Without this switch the click belongs to the operator: the script
    starts the launcher, waits, and the operator presses the button.

.PARAMETER Background
    Start the launcher minimized and keep the game behind other windows.
    With -AutoPlay, invoke "Play" through UI Automation without moving
    the mouse or taking focus from another app.

.EXAMPLE
    .\scripts\measure.ps1 -Runs 3 -Out benchmarks\ours.json

.EXAMPLE
    .\scripts\measure.ps1 -Runs 30 -ColdRuns 3 -Out benchmarks\ours.json
#>
[CmdletBinding()]
param(
    [string] $Launcher = "",
    [int]    $Runs = 30,
    [int]    $ColdRuns = 1,
    [int]    $GameWaitSeconds = 60,
    [int]    $TimeoutSeconds = 180,
    [string] $Out = (Join-Path $PSScriptRoot "..\benchmarks\ours.json"),
    [string] $Scenario = "default",
    [string] $GameVersion = "",
    [switch] $NoGame,
    [switch] $AutoPlay,
    [switch] $Background
)

$ErrorActionPreference = "Stop"
$script:MeasureInBackground = [bool]$Background

# --------------------------------------------------------------------------
# The launcher that is measured
#
# The build directory of this project is not always the one next to the
# sources: `.cargo/config.toml` moves it to an ASCII path, because the
# resource compiler of Windows reads the paths of the files it embeds
# through the ANSI code page, and the home directory of this machine
# has Cyrillic in it. The path of the release build is therefore read
# from that file and not assumed.
# --------------------------------------------------------------------------

function Get-LauncherPath {
    $root = Split-Path -Parent $PSScriptRoot
    $config = Join-Path $root ".cargo\config.toml"
    $directory = $null

    if (Test-Path -LiteralPath $config) {
        $line = Select-String -Path $config -Pattern '^\s*target-dir\s*=\s*"(?<path>[^"]+)"' |
            Select-Object -First 1
        if ($line) { $directory = $line.Matches[0].Groups["path"].Value }
    }

    if (-not $directory) { $directory = Join-Path $root "target" }

    $path = Join-Path $directory "release\minlaucher.exe"
    if (Test-Path -LiteralPath $path) { return $path }

    return (Join-Path $root "target\release\minlaucher.exe")
}


# The numbers of the report are read by another program, so they are
# written the same way everywhere.
[System.Threading.Thread]::CurrentThread.CurrentCulture = [System.Globalization.CultureInfo]::InvariantCulture

if (-not $Launcher) {
    $Launcher = Get-LauncherPath
    Write-Host "the launcher was not named, the release build is used: $Launcher"
}

$Launcher = [System.IO.Path]::GetFullPath($Launcher)
$Out = [System.IO.Path]::GetFullPath($Out)

if (-not (Test-Path -LiteralPath $Launcher)) {
    Write-Error "there is no launcher at $Launcher"
    exit 2
}

# --------------------------------------------------------------------------
# The mouse hook
#
# A low-level mouse hook is called on the thread that installed it, in
# the message loop of that thread. A hook installed on the thread of
# the script would never fire, because the script does not pump
# messages: the hook therefore lives on a thread of its own with a
# message loop of its own.
# --------------------------------------------------------------------------

$HookSource = @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

public static class ClickWatch
{
    private delegate IntPtr HookProc(int nCode, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    private static extern IntPtr SetWindowsHookEx(int idHook, HookProc lpfn, IntPtr hMod, uint dwThreadId);

    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    private static extern bool UnhookWindowsHookEx(IntPtr hhk);

    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", CharSet = CharSet.Auto)]
    private static extern int GetMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);

    [DllImport("user32.dll", CharSet = CharSet.Auto)]
    private static extern bool TranslateMessage(ref MSG lpMsg);

    [DllImport("user32.dll", CharSet = CharSet.Auto)]
    private static extern IntPtr DispatchMessage(ref MSG lpMsg);

    [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    private static extern IntPtr GetModuleHandle(string lpModuleName);

    [DllImport("winmm.dll")]
    private static extern uint timeBeginPeriod(uint uPeriod);

    [DllImport("winmm.dll")]
    private static extern uint timeEndPeriod(uint uPeriod);

    [StructLayout(LayoutKind.Sequential)]
    private struct MSG
    {
        public IntPtr hwnd;
        public uint message;
        public IntPtr wParam;
        public IntPtr lParam;
        public uint time;
        public int pt_x;
        public int pt_y;
    }

    private const int WH_MOUSE_LL = 14;
    private const uint WM_LBUTTONDOWN = 0x0201;

    private static HookProc _proc;
    private static IntPtr _hook = IntPtr.Zero;
    private static uint _period;
    private static long _lastClick;
    private static long _clicks;

    /// The timestamp of the last left click, in Stopwatch ticks.
    public static long LastClick { get { return Interlocked.Read(ref _lastClick); } }

    /// How many left clicks were seen.
    public static long Clicks { get { return Interlocked.Read(ref _clicks); } }

    /// The timestamp of the last left click, in milliseconds.
    public static double LastClickMs()
    {
        return Interlocked.Read(ref _lastClick) * 1000.0 / Stopwatch.Frequency;
    }

    public static void Install()
    {
        _period = timeBeginPeriod(1);
        _proc = HookCallback;
        var thread = new Thread(Run);
        thread.IsBackground = true;
        thread.Start();
    }

    private static void Run()
    {
        _hook = SetWindowsHookEx(WH_MOUSE_LL, _proc, GetModuleHandle(null), 0);
        MSG msg;
        while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0)
        {
            TranslateMessage(ref msg);
            DispatchMessage(ref msg);
        }
    }

    private static IntPtr HookCallback(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode >= 0 && (uint)wParam == WM_LBUTTONDOWN)
        {
            Interlocked.Exchange(ref _lastClick, Stopwatch.GetTimestamp());
            Interlocked.Increment(ref _clicks);
        }
        return CallNextHookEx(_hook, nCode, wParam, lParam);
    }

    public static void Remove()
    {
        if (_hook != IntPtr.Zero)
        {
            UnhookWindowsHookEx(_hook);
            _hook = IntPtr.Zero;
        }
        if (_period != 0)
        {
            timeEndPeriod(_period);
            _period = 0;
        }
    }
}

/// The window of the process.
///
/// The protocol says that the window has to become *visible*: the
/// moment the handle exists is not that moment. A window of Tauri is
/// created long before the page of the interface is drawn, and the
/// handle of a window that was never shown is worth nothing.
///
/// `IsWindowVisible` is the rule the protocol names, and it is the
/// rule an outside party can reproduce on the other side of the
/// comparison: the window of the process is visible.
public static class WindowWatch
{
    private const uint SWP_NOSIZE = 0x0001;
    private const uint SWP_NOMOVE = 0x0002;
    private const uint SWP_NOACTIVATE = 0x0010;
    private const uint SWP_SHOWWINDOW = 0x0040;

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hwnd);

    [DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr hwnd, int command);

    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(IntPtr hwnd, IntPtr insertAfter, int x, int y, int cx, int cy, uint flags);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr hwnd, System.Text.StringBuilder buffer, int count);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hwnd, System.Text.StringBuilder buffer, int count);

    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT
    {
        public int left;
        public int top;
        public int right;
        public int bottom;
    }

    /// Whether the window of the process is on the screen.
    public static bool IsVisible(IntPtr hwnd)
    {
        if (hwnd == IntPtr.Zero) { return false; }
        return IsWindowVisible(hwnd);
    }

    /// Put a visible window behind other windows without activating it.
    public static bool SendToBack(IntPtr hwnd)
    {
        if (hwnd == IntPtr.Zero) { return false; }
        return SetWindowPos(hwnd, new IntPtr(1), 0, 0, 0, 0,
            SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE | SWP_SHOWWINDOW);
    }

    /// Show a minimized window without activating it.
    public static bool ShowWithoutActivate(IntPtr hwnd)
    {
        return hwnd != IntPtr.Zero && ShowWindow(hwnd, 8);
    }

    /// Whether the window is the window of the game and not the
    /// console of a virtual machine started without `javaw`.
    ///
    /// The game of Minecraft is a window with a picture in it. The
    /// console of a `java.exe` is a window too, and it is on the screen
    /// from the first moment - measuring it would measure the wrong
    /// window.
    public static bool IsGameWindow(IntPtr hwnd)
    {
        if (!IsVisible(hwnd)) { return false; }
        var buffer = new System.Text.StringBuilder(256);
        GetClassName(hwnd, buffer, buffer.Capacity);
        return buffer.ToString() != "ConsoleWindowClass";
    }

    /// The name of the window and the class of it, for the log.
    ///
    /// The measurement has to show which window it took, so that a
    /// number can be checked against the game that was really running.
    public static string Describe(IntPtr hwnd)
    {
        var title = new System.Text.StringBuilder(256);
        GetWindowText(hwnd, title, title.Capacity);
        var klass = new System.Text.StringBuilder(256);
        GetClassName(hwnd, klass, klass.Capacity);
        RECT rect;
        var size = "?";
        if (GetWindowRect(hwnd, out rect))
        {
            size = (rect.right - rect.left) + "x" + (rect.bottom - rect.top);
        }
        return "'" + title.ToString() + "' [" + klass.ToString() + "] " + size;
    }
}

/// The click of the operator.
///
/// The measurement needs a click on "Play", and the click has to be a
/// real one: the hook above sees the input of the mouse, and a
/// message sent to the window is not input of the mouse. The click is
/// therefore made by `SendInput`, which puts a true mouse event into
/// the queue of the system - the same event a hand on the mouse would
/// put there, and the same event the hook reads.
///
/// The click is not made in the window of the launcher directly: the
/// cursor is moved to the point of the button first, so that the
/// launcher sees the click where a player would make it.
public static class MouseClick
{
    /// The moment of the last click that the script made, in the ticks
    /// of the performance counter.
    private static long _lastClick;
    private static string _lastFailure = "";

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT
    {
        public int x;
        public int y;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT
    {
        public int left;
        public int top;
        public int right;
        public int bottom;
    }

    /// The moment of the last click that the script made, in
    /// milliseconds of the performance counter.
    ///
    /// The hook of the mouse is the right instrument for a click of a
    /// person, but not for a click the script makes itself: the event
    /// goes into the queue of the system and the system takes it when
    /// it can - on a busy machine that is half a minute later, and the
    /// moment of the click would be the moment the system got round to
    /// it. The click of the script is therefore measured where it is
    /// made.
    public static double LastClickMs()
    {
        return Interlocked.Read(ref _lastClick) * 1000.0 / Stopwatch.Frequency;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct INPUT
    {
        public uint type;
        public INPUTUNION u;
    }

    [StructLayout(LayoutKind.Explicit)]
    private struct INPUTUNION
    {
        [FieldOffset(0)] public MOUSEINPUT mi;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MOUSEINPUT
    {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [DllImport("user32.dll")]
    private static extern bool SetCursorPos(int x, int y);

    [DllImport("user32.dll")]
    private static extern bool GetCursorPos(out POINT point);

    [DllImport("user32.dll")]
    private static extern IntPtr WindowFromPoint(POINT point);

    [DllImport("user32.dll")]
    private static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);

    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hwnd);

    [DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr hwnd, int nCmdShow);

    [DllImport("user32.dll")]
    private static extern int GetSystemMetrics(int nIndex);

    [DllImport("user32.dll")]
    private static extern bool BringWindowToTop(IntPtr hwnd);

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern IntPtr SetFocus(IntPtr hwnd);

    [DllImport("user32.dll")]
    private static extern bool AttachThreadInput(uint attach, uint attachTo, bool doAttach);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hwnd, IntPtr processId);

    [DllImport("kernel32.dll")]
    private static extern uint GetCurrentThreadId();

    private const uint INPUT_MOUSE = 0;
    private const uint MOUSEEVENTF_MOVE = 0x0001;
    private const uint MOUSEEVENTF_ABSOLUTE = 0x8000;
    private const uint MOUSEEVENTF_VIRTUALDESK = 0x4000;
    private const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    private const uint MOUSEEVENTF_LEFTUP = 0x0004;
    private const uint GA_ROOT = 2;

    private const int SM_XVIRTUALSCREEN = 76;
    private const int SM_YVIRTUALSCREEN = 77;
    private const int SM_CXVIRTUALSCREEN = 78;
    private const int SM_CYVIRTUALSCREEN = 79;

    /// Brings the window in front of the others.
    ///
    /// `SetForegroundWindow` alone is not enough: Windows lets a
    /// process take the front only when it is the foreground process
    /// already, and the console of the measurement is. A click that
    /// lands on a window that is behind another one only brings that
    /// window to the front and is lost - and the button is never
    /// pressed.
    ///
    /// The way around it is the way a person does it: the threads of
    /// the script and of the window are tied together for a moment,
    /// and the window is brought to the front from inside that tie.
    /// The tie is taken away right away.
    ///
    /// Returns whether the window is in front afterwards.
    public static bool Focus(IntPtr hwnd)
    {
        if (hwnd == IntPtr.Zero) { return false; }
        ShowWindow(hwnd, 9);       // SW_RESTORE

        uint self = GetCurrentThreadId();
        uint foreground = GetWindowThreadProcessId(GetForegroundWindow(), IntPtr.Zero);
        uint target = GetWindowThreadProcessId(hwnd, IntPtr.Zero);

        bool tiedToForeground = foreground != 0 && foreground != self;
        bool tiedToTarget = target != 0 && target != self;
        if (tiedToForeground) { AttachThreadInput(self, foreground, true); }
        if (tiedToTarget) { AttachThreadInput(self, target, true); }

        BringWindowToTop(hwnd);
        SetForegroundWindow(hwnd);
        SetFocus(hwnd);

        if (tiedToTarget) { AttachThreadInput(self, target, false); }
        if (tiedToForeground) { AttachThreadInput(self, foreground, false); }

        return GetForegroundWindow() == hwnd;
    }

    /// Clicks the point of the screen. Returns false when the system
    /// refused the input.
    public static string LastFailure { get { return _lastFailure; } }

    public static bool PointHitsWindow(int x, int y, IntPtr target)
    {
        RECT bounds;
        if (!GetWindowRect(target, out bounds) ||
            x < bounds.left || x >= bounds.right || y < bounds.top || y >= bounds.bottom)
        {
            return false;
        }

        IntPtr hit = WindowFromPoint(new POINT { x = x, y = y });
        return GetAncestor(hit, GA_ROOT) == target;
    }

    public static bool Click(int x, int y, IntPtr target)
    {
        _lastFailure = "";
        if (!SetCursorPos(x, y))
        {
            _lastFailure = "SetCursorPos failed";
            return false;
        }

        // The cursor has to be there before the button goes down, or
        // the button is pressed at the place the cursor came from.
        System.Threading.Thread.Sleep(60);

        POINT cursor;
        if (!GetCursorPos(out cursor) || Math.Abs(cursor.x - x) > 2 || Math.Abs(cursor.y - y) > 2)
        {
            _lastFailure = "the system cursor did not reach the UI Automation button coordinates";
            return false;
        }

        IntPtr hit = WindowFromPoint(new POINT { x = x, y = y });
        IntPtr root = GetAncestor(hit, GA_ROOT);
        if (root != target)
        {
            RECT targetRect;
            string bounds = GetWindowRect(target, out targetRect)
                ? string.Format("[{0},{1}..{2},{3}]", targetRect.left, targetRect.top, targetRect.right, targetRect.bottom)
                : "unknown";
            _lastFailure = string.Format("button point ({0},{1}) hit root 0x{2:X}, not target 0x{3:X}; target bounds {4}", x, y, root.ToInt64(), target.ToInt64(), bounds);
            return false;
        }

        int left = GetSystemMetrics(SM_XVIRTUALSCREEN);
        int top = GetSystemMetrics(SM_YVIRTUALSCREEN);
        int width = GetSystemMetrics(SM_CXVIRTUALSCREEN);
        int height = GetSystemMetrics(SM_CYVIRTUALSCREEN);
        if (width <= 0 || height <= 0) { return false; }

        int ax = (int)(((x - left) * 65535.0) / width);
        int ay = (int)(((y - top) * 65535.0) / height);

        var inputs = new INPUT[3];
        inputs[0].type = INPUT_MOUSE;
        inputs[0].u.mi.dx = ax;
        inputs[0].u.mi.dy = ay;
        inputs[0].u.mi.dwFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
        inputs[1].type = INPUT_MOUSE;
        inputs[1].u.mi.dwFlags = MOUSEEVENTF_LEFTDOWN;
        inputs[2].type = INPUT_MOUSE;
        inputs[2].u.mi.dwFlags = MOUSEEVENTF_LEFTUP;

        // The moment of the click is the moment the event is made.
        Interlocked.Exchange(ref _lastClick, Stopwatch.GetTimestamp());

        uint sent = SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
        if (sent != inputs.Length)
        {
            _lastFailure = "SendInput did not send the complete click";
            return false;
        }
        return true;
    }
}
'@

Add-Type -TypeDefinition $HookSource -Language CSharp | Out-Null

# The tree of the accessibility of Windows is what the interface of the
# launcher is read through.
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

# --------------------------------------------------------------------------
# The helpers
# --------------------------------------------------------------------------

function Get-TimestampMs {
    <#
        The clock of the measurement: the performance counter of the
        machine, in milliseconds. It is not the clock of the wall and
        it does not jump when the clock of the system is corrected.
    #>
    return [double]([System.Diagnostics.Stopwatch]::GetTimestamp() * 1000.0 /
        [System.Diagnostics.Stopwatch]::Frequency)
}

# The two clocks of the machine, tied together once.
#
# The counter of the performance is the clock of the measurement, and the
# clock of the wall is the clock of the operating system: it is the one
# that says when the process of the game was created. A moment of the
# second is turned into a moment of the first with this anchor, and the
# distance between them is a real distance.
$script:ClockAnchorWall = [DateTime]::UtcNow
$script:ClockAnchorMs = Get-TimestampMs

function ConvertTo-WallTime {
    <#
        A moment of the counter of the performance as a moment of the
        clock of the wall.

        The counter of the performance is measured in milliseconds, and
        the anchor is kept in the same unit: a moment of the clock of
        the wall is the anchor plus the number of milliseconds that
        passed since the anchor was taken.
    #>
    param([double] $Ms)

    return $script:ClockAnchorWall.AddMilliseconds($Ms - $script:ClockAnchorMs)
}

function Get-JavaProcesses {
    <#
        The processes of the virtual machine. The game runs in one of
        them, and the launcher may start a few of its own.
    #>
    return @(Get-Process -Name java, javaw -ErrorAction SilentlyContinue)
}

function Stop-LeftOverGames {
    <#
        Stops the game of the launcher that is still running.

        Only the game of the launcher is stopped, and not the java of
        anything else on the machine: the game is found by the path of
        its runtime, and that path lies in the directory of the
        launcher.

        A game that lives on into the next run would be measured
        there. Its window is a window of the game, and it would be
        taken for the game of the click of that run - and the number
        would be the length of nothing.
    #>
    foreach ($process in (Get-Process -Name java, javaw -ErrorAction SilentlyContinue)) {
        try {
            $path = $process.Path
        } catch {
            continue
        }
        if ($null -eq $path) { continue }
        if ($path -like "*MinLauncher*runtimes*") {
            Write-Host "  stopping the game that is still running"
            Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
        }
    }
}

function Stop-StaleProcesses {
    <#
        Stops what a previous run left running.

        The launcher is single-instance: the second copy of it quits at
        once and hands the window to the first. A launcher that is
        already running would therefore make every measurement of the
        script a measurement of a process that exits in a second - and
        the run would be counted as a launcher that never showed a
        window.

        The game of the launcher is stopped too: it holds two
        gigabytes, and a game that is running while the next one starts
        would be measured as the memory of the game.
    #>
    param(
        [Parameter(Mandatory)] [string] $LauncherPath,
        [switch] $Games
    )

    $fullPath = [System.IO.Path]::GetFullPath($LauncherPath)
    Get-Process -Name "minlaucher" -ErrorAction SilentlyContinue |
        Where-Object {
            try { [System.IO.Path]::GetFullPath($_.Path) -ieq $fullPath }
            catch { $false }
        } |
        Stop-Process -Force -ErrorAction SilentlyContinue

    if ($Games) { Stop-LeftOverGames }
}

function Set-AutomaticRestart {
    <#
        Switches the auto-restart of the launcher off for the time of
        the measurement, and keeps the settings so that they can be
        given back exactly as they were.

        The game of this machine falls over when it is closed: it asks
        the server of the sessions for an answer, the server is not
        reachable, and the game goes down with an error. The launcher
        sees a game that fell over and starts it again - five seconds
        later, with a window of its own. The run after that one would
        find that window and take it for the game of its own click,
        and the number would be the length of nothing.

        The rules of the restart are read once, when the game is
        started, so the switch has to be off before the launcher
        starts.

        Only the one word is changed and the document is not written
        again: everything else in it stays as it was. The file is
        written without a byte order mark, because the reader of the
        settings is Rust and a mark at the beginning of the file is
        not JSON.
    #>
    $path = Join-Path $env:APPDATA "MinLauncher\settings.json"
    if (-not (Test-Path -LiteralPath $path)) {
        Write-Warning "there are no settings; the automatic restart cannot be switched off"
        return [pscustomobject]@{ Existed = $false; Text = "" }
    }

    $text = [System.IO.File]::ReadAllText($path)
    $regex = [regex]::new('("restart"\s*:\s*\{[^}]*?"enabled"\s*:\s*)(true|false)')
    if (-not $regex.Match($text).Success) {
        throw "the rules of the restart are not in the settings; they cannot be switched off"
    }

    $changed = $regex.Replace($text, '${1}false', 1)
    [System.IO.File]::WriteAllText($path, $changed, (New-Object System.Text.UTF8Encoding($false)))

    $check = $regex.Match([System.IO.File]::ReadAllText($path))
    if (-not $check.Success -or $check.Groups[2].Value -ne "false") {
        throw "the automatic restart could not be switched off"
    }

    Write-Host "  the automatic restart of the launcher is switched off for the measurement"
    return [pscustomobject]@{ Existed = $true; Text = $text }
}

function Restore-AutomaticRestart {
    <#
        Gives the settings of the launcher back as they were before
        the measurement.
    #>
    param($Backup)

    if ($null -eq $Backup) { return }

    $path = Join-Path $env:APPDATA "MinLauncher\settings.json"
    if (-not $Backup.Existed) {
        if (Test-Path -LiteralPath $path) {
            Remove-Item -LiteralPath $path -Force
        }
        return
    }

    [System.IO.File]::WriteAllText($path, $Backup.Text, (New-Object System.Text.UTF8Encoding($false)))
}

# The name of the play button, written without a single Cyrillic
# letter in the source.
#
# PowerShell 5.1 reads a script without a byte order mark through the
# code page of ANSI, and a name written in the source arrives broken.
# A broken name matches nothing, and the search would go on until the
# timeout without an error. The name is therefore built from the code
# points of the letters.
$script:PlayName = [string]::Concat(
    [char]0x0418,   # U+0418
    [char]0x0433,   # U+0433
    [char]0x0440,   # U+0440
    [char]0x0430,   # U+0430
    [char]0x0442,   # U+0442
    [char]0x044C)   # U+044C

function Get-LauncherPage {
    <#
        The document of the page of the launcher.

        The interface is a web view, and it is read through the tree of
        the accessibility of Windows - the same tree a screen reader
        reads. The tree of a web view is built only when a client asks
        for it, and the call that asks for it is `FindAll` over the
        whole document.
    #>
    param([System.Diagnostics.Process] $Process)

    try {
        $Process.Refresh()
        $handle = $Process.MainWindowHandle
        if ($handle -eq [IntPtr]::Zero) { return $null }
        $window = [System.Windows.Automation.AutomationElement]::FromHandle($handle)
    } catch {
        return $null
    }

    $document = $window.FindFirst(
        [System.Windows.Automation.TreeScope]::Descendants,
        (New-Object System.Windows.Automation.PropertyCondition(
            [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
            [System.Windows.Automation.ControlType]::Document)))
    if ($null -eq $document) { return $null }

    return [pscustomobject]@{
        Window   = $window
        Document = $document
    }
}

function Get-Elements {
    param($Root)
    if ($null -eq $Root) { return @() }
    return $Root.FindAll(
        [System.Windows.Automation.TreeScope]::Descendants,
        [System.Windows.Automation.Condition]::TrueCondition)
}

function Find-Element {
    <#
        The element with exactly this name and this kind.
    #>
    param($Root, [string] $Name, [string] $Type = "")
    $condition = New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::NameProperty, $Name)
    if ($Type -ne "") {
        $controlType = switch ($Type) {
            "Button" { [System.Windows.Automation.ControlType]::Button }
            "Hyperlink" { [System.Windows.Automation.ControlType]::Hyperlink }
            default { throw "unsupported UI Automation control type: $Type" }
        }
        $typeCondition = New-Object System.Windows.Automation.PropertyCondition(
            [System.Windows.Automation.AutomationElement]::ControlTypeProperty, $controlType)
        $condition = New-Object System.Windows.Automation.AndCondition($condition, $typeCondition)
    }
    return $Root.FindFirst(
        [System.Windows.Automation.TreeScope]::Descendants,
        $condition)
}

function Find-ChooseButton {
    <#
        The button that chooses the account of the list.

        The name of the button is not the text on it: the item of an
        account joins the letter of the avatar, the name and the kind
        into one name, and the button repeats the name of the account.
        The button is therefore the one whose name is a part of the name
        of the item.
    #>
    param($Root)
    foreach ($element in (Get-Elements $Root)) {
        $current = $element.Current
        if ($current.ControlType.ProgrammaticName -notlike "*ListItem*") { continue }
        foreach ($child in (Get-Elements $element)) {
            if ($child.Current.ControlType.ProgrammaticName -notlike "*Button*") { continue }
            if (-not $child.Current.Name) { continue }
            if ($current.Name.Contains($child.Current.Name)) { return $child }
        }
    }
    return $null
}

function Invoke-Element {
    param($Element)
    $pattern = $null
    if ($Element.TryGetCurrentPattern(
            [System.Windows.Automation.InvokePattern]::Pattern,
            [ref]$pattern)) {
        $pattern.Invoke()
        return $true
    }
    return $false
}

function Click-Play {
    <#
        Makes the click of the operator on the button "Play" and returns
        the moment of that click.

        The click has to be a real one - the hook of the mouse reads
        the input of the mouse, and a message sent to the window is not
        that. The cursor is therefore moved to the point of the button
        and the button is pressed with `SendInput`, which puts a true
        mouse event into the queue of the system.

        The navigation to the screen of the game is not measured, so it
        is done through the tree of the accessibility: that is a click
        of the instrument, not a click of the player, and it happens
        before the button that is measured.
    #>
    param(
        [System.Diagnostics.Process] $Process,
        [int] $TimeoutSeconds,
        [switch] $Background
    )

    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    $clicked = $false
    $backgroundClickMs = 0.0

    while ((Get-Date) -lt $deadline) {
        Write-Verbose "waiting for launcher page accessibility tree"
        $page = Get-LauncherPage -Process $Process
        if ($null -eq $page) {
            Start-Sleep -Milliseconds 500
            continue
        }

        Write-Verbose "searching for Play in launcher accessibility tree"
        $button = Find-Element $page.Document $script:PlayName "Button"
        if ($null -eq $button) {
            # The launcher may have opened on another screen. The link
            # "Play" of the menu brings it back to the screen of the game.
            $link = Find-Element $page.Document $script:PlayName "Hyperlink"
            if ($null -ne $link) {
                $null = Invoke-Element $link
                Start-Sleep -Seconds 2
            }
            continue
        }

        Write-Verbose "checking whether Play is enabled"
        if (-not $button.Current.IsEnabled) {
            # The button is greyed out until an account is chosen.
            $choose = Find-ChooseButton $page.Document
            if ($null -ne $choose) {
                $null = Invoke-Element $choose
                Start-Sleep -Seconds 2
            }
            continue
        }

        if ($Background) {
            Write-Host "  invoking Play through UI Automation in background mode"
            $backgroundClickMs = Get-TimestampMs
            Write-Verbose "calling UI Automation InvokePattern on Play"
            if (-not (Invoke-Element $button)) {
                throw "the Play button does not support UI Automation invoke"
            }
            Write-Verbose "UI Automation InvokePattern returned"
            $clicked = $true
            break
        }

        # The window has to be in front: the click goes to the window
        # that is under the cursor, and the console of the measurement
        # may be there. A click on a window that is behind another one
        # only brings that window to the front and is lost.
        if (-not [MouseClick]::Focus($page.Window.Current.NativeWindowHandle)) {
            Write-Warning "  the window of the launcher would not come to the front"
            Start-Sleep -Milliseconds 500
            continue
        }

        $rect = $button.Current.BoundingRectangle
        if ($rect.IsEmpty) {
            Start-Sleep -Milliseconds 500
            continue
        }

        $x = [int]($rect.Left + $rect.Width / 2)
        $y = [int]($rect.Top + $rect.Height / 2)
        Write-Host ("  clicking Play at {0},{1}" -f $x, $y)
        if (-not [MouseClick]::Click($x, $y, $page.Window.Current.NativeWindowHandle)) {
            throw "the click could not be made: $([MouseClick]::LastFailure)"
        }
        $clicked = $true
        break
    }

    if (-not $clicked) {
        throw "the button Play was not found within $TimeoutSeconds seconds"
    }

    # The button changes to "Starting…" (or disappears into the running
    # state) as soon as the frontend accepts the launch request. If it is
    # still enabled after this short acknowledgement window, the physical
    # click missed the UI or the request failed before the game process was
    # created; do not turn that into an unexplained game-window timeout.
    $ackDeadline = (Get-Date).AddSeconds(2)
    while ((Get-Date) -lt $ackDeadline) {
        $page = Get-LauncherPage -Process $Process
        if ($null -eq $page) {
            Start-Sleep -Milliseconds 100
            continue
        }

        $starting = Find-Element $page.Document "Запуск…" "Button"
        if ($null -ne $starting) {
            if ($Background) { return $backgroundClickMs }
            return [MouseClick]::LastClickMs()
        }

        $play = Find-Element $page.Document $script:PlayName "Button"
        if ($null -eq $play -or -not $play.Current.IsEnabled) {
            if ($Background) { return $backgroundClickMs }
            return [MouseClick]::LastClickMs()
        }
        Start-Sleep -Milliseconds 100
    }

    throw "the Play click was not acknowledged: the button remained enabled"
}

function Wait-ForWindow {
    <#
        Waits until the window of the process is visible, and returns the
        moment it became visible.

        The window is looked for through the handle of the main window:
        a window without a title is not a window a player can use. The
        handle alone is not enough - the protocol says the window has to
        become *visible*, and the handle of a window that was created
        but never shown exists long before that. The window is checked
        with `IsWindowVisible`, the same rule the other side of the
        comparison can apply.
    #>
    param(
        [System.Diagnostics.Process] $Process,
        [int] $TimeoutSeconds,
        [string] $What
    )

    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        if ($Process.HasExited) {
            throw "the $What exited before its window appeared"
        }
        $Process.Refresh()
        $handle = $Process.MainWindowHandle
        if ($handle -ne [IntPtr]::Zero -and [WindowWatch]::IsVisible($handle)) {
            return (Get-TimestampMs)
        }
        Start-Sleep -Milliseconds 20
    }

    throw "the window of the $What did not appear within $TimeoutSeconds seconds"
}

function Wait-ForGame {
    <#
        Waits for the game and returns it together with the moment its
        window became visible.

        The game is found by its **window**, and not by the fact that a
        new process of the virtual machine appeared. The launcher asks
        the Java of the system for its version with `java -version`, and
        that process lives long enough to be caught by the wrong guess.

        The title of the window is not used either: the title of the
        game is the name of the version, and it is not known
        beforehand.

        The moment is taken when the window is seen. The loop asks for
        the windows of the processes that appeared after the click, and
        a console window is not the window of the game.
    #>
    param(
        [int[]] $KnownIds,
        [int] $TimeoutSeconds,
        [System.Diagnostics.Process] $LauncherProcess
    )

    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    $trace = $env:MINLAUNCHER_MEASURE_DEBUG -eq "1"
    $seen = @{}
    while ((Get-Date) -lt $deadline) {
        foreach ($process in (Get-JavaProcesses)) {
            if ($KnownIds -contains $process.Id) { continue }
            try {
                $process.Refresh()
                if ($process.HasExited) { continue }
                $handle = $process.MainWindowHandle
            } catch {
                # The process is gone between the list and the check.
                continue
            }
            if ($trace -and $handle -ne [IntPtr]::Zero) {
                $key = "$($process.Id):$($handle.ToInt64())"
                if (-not $seen.ContainsKey($key)) {
                    $seen[$key] = $true
                    Write-Host ("    [trace] pid {0} window {1} {2}" -f `
                        $process.Id, $handle.ToInt64(), [WindowWatch]::Describe($handle))
                }
            }
            if ([WindowWatch]::IsGameWindow($handle)) {
                $appearedAt = Get-TimestampMs
                if ($script:MeasureInBackground) {
                    if ([WindowWatch]::SendToBack($handle)) {
                        Write-Host "  the game window was sent behind other apps"
                    } else {
                        Write-Warning "  the game window could not be sent behind other apps"
                    }
                }
                # The window that was taken is written down, so that the
                # number can be checked against the game that was really
                # running.
                Write-Host ("  the game was found: {0} (pid {1}), the window is {2}" -f `
                    $process.ProcessName, $process.Id, [WindowWatch]::Describe($handle))
                return [pscustomobject]@{
                    Process    = $process
                    AppearedAt = $appearedAt
                }
            }
        }
        Start-Sleep -Milliseconds 10
    }

    $diagnostic = ""
    $page = Get-LauncherPage -Process $LauncherProcess
    if ($null -ne $page) {
        $play = Find-Element $page.Document $script:PlayName "Button"
        if ($null -ne $play) {
            $diagnostic = "; Play button remains enabled=$($play.Current.IsEnabled)"
        } else {
            $launching = Find-Element $page.Document "Запуск…" "Button"
            if ($null -ne $launching) {
                $diagnostic = "; launcher still reports that it is starting"
            }
        }
    }
    throw "the window of the game did not appear within $TimeoutSeconds seconds$diagnostic"
}

function Close-Game {
    <#
        The game is closed by its window, not killed: the agent writes
        its report from a shutdown hook, and a killed process does not
        run its hooks. Without this the measurements of the game would
        be lost.
    #>
    param([System.Diagnostics.Process] $Process)

    if ($null -eq $Process) { return }
    try {
        if (-not $Process.HasExited) {
            [void] $Process.CloseMainWindow()
            if (-not $Process.WaitForExit(30000)) {
                Write-Warning "  the game did not close; it is killed"
                Stop-Process -Id $Process.Id -Force -ErrorAction SilentlyContinue
            }
        }
    } catch {
        # The game is already gone: that is what was wanted.
    }
}

function Wait-ForPage {
    <#
        Waits until the Play button is available and enabled, and
        returns the moment the launcher can start an installed game.

        This is an observation and not a metric of the protocol. The
        window of the launcher becomes visible long before the page of
        the interface is on it, and the two moments are told apart in
        the report: the metric M1 and M2 is the moment the window
        became visible - the rule the other side of the comparison can
        apply to a launcher of any kind - and this one says when a
        player could have pressed the button.

        The page is read through the accessibility tree of Windows.
        Find-Element uses an exact named-control query and returns the
        first match without copying the full tree into PowerShell.
    #>
    param(
        [System.Diagnostics.Process] $Process,
        [int] $TimeoutSeconds
    )

    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        $page = Get-LauncherPage -Process $Process
        if ($null -ne $page) {
            # Shell elements can exist while the versions and accounts
            # are still loading; the enabled Play button marks readiness.
            $play = Find-Element $page.Document $script:PlayName "Button"
            if ($null -ne $play -and $play.Current.IsEnabled) {
                # A foreground window can cover the launcher that was
                # just started. Accessibility still exposes its button,
                # but the player cannot use it until the launcher is
                # brought forward. Use the same activation path as the
                # measured click before checking the on-screen hit test.
                if (-not [MouseClick]::Focus($page.Window.Current.NativeWindowHandle)) {
                    Start-Sleep -Milliseconds 20
                    continue
                }

                $rect = $play.Current.BoundingRectangle
                if (-not $rect.IsEmpty) {
                    $x = [int]($rect.Left + $rect.Width / 2)
                    $y = [int]($rect.Top + $rect.Height / 2)
                    if ([MouseClick]::PointHitsWindow(
                        $x,
                        $y,
                        $page.Window.Current.NativeWindowHandle
                    )) {
                        return (Get-TimestampMs)
                    }
                }
            }
        }
        Start-Sleep -Milliseconds 20
    }

    return $null
}

function Start-Launcher {
    <#
        Starts the launcher and waits for its window. Returns the
        process, the length of the start in milliseconds and the moment
        the interface of the launcher was drawn.
    #>
    param(
        [string] $Path,
        [int] $TimeoutSeconds
    )

    $started = Get-TimestampMs
    if ($script:MeasureInBackground) {
        $process = Start-Process -FilePath $Path -WorkingDirectory (Split-Path -Parent $Path) -WindowStyle Minimized -PassThru
    } else {
        $process = Start-Process -FilePath $Path -WorkingDirectory (Split-Path -Parent $Path) -PassThru
    }
    $appeared = Wait-ForWindow -Process $process -TimeoutSeconds $TimeoutSeconds -What "launcher"
    $page = Wait-ForPage -Process $process -TimeoutSeconds $TimeoutSeconds

    $pageMilliseconds = $null
    if ($null -ne $page) {
        $pageMilliseconds = ($page - $started)
    } else {
        Write-Warning "  the interface of the launcher was not drawn; the observation is not made"
    }
    if ($script:MeasureInBackground) {
        $shown = [WindowWatch]::ShowWithoutActivate($process.MainWindowHandle)
        $behind = [WindowWatch]::SendToBack($process.MainWindowHandle)
        if (-not $shown -or -not $behind) {
            Write-Warning "  the launcher window could not be kept behind other apps"
        }
    }

    return [pscustomobject]@{
        Process         = $process
        StartedAt       = $started
        Milliseconds    = ($appeared - $started)
        PageMilliseconds = $pageMilliseconds
    }
}

function Stop-ProcessQuietly {
    param([System.Diagnostics.Process] $Process)
    if ($null -eq $Process) { return }
    try {
        if (-not $Process.HasExited) {
            Stop-Process -Id $Process.Id -Force -ErrorAction SilentlyContinue
        }
    } catch {
        # The process is already gone: that is what was wanted.
    }
}

function Clear-LauncherCache {
    <#
        Empties the regenerable data of the launcher. The accounts,
        the settings and the installed versions live in another
        directory and are not touched.

        The cache is *moved* and not deleted: the warm phase needs it,
        and the warm phase is what measures M3 and M8. A deleted cache
        would have to be downloaded again - 670 MB - and the launcher
        would spend the whole run downloading instead of starting the
        game. The moved copy is put back by `Restore-LauncherCache`.
    #>
    $cache = Join-Path $env:LOCALAPPDATA "MinLauncher"
    if (-not (Test-Path -LiteralPath $cache)) { return $null }

    if ((Split-Path -Leaf $cache) -ne "MinLauncher") {
        throw "refusing to clear $cache : it is not the cache of the launcher"
    }

    $backup = "$cache.cold"
    if (Test-Path -LiteralPath $backup) {
        Remove-Item -LiteralPath $backup -Recurse -Force
    }

    Write-Host "  moving the cache at $cache out of the way"
    Move-Item -LiteralPath $cache -Destination $backup
    return $backup
}

function Restore-LauncherCache {
    <#
        Puts the cache back where it was before the cold phase.

        The launcher that ran with the empty cache has filled a new one
        - it has fetched the manifest of the versions, at least. That
        new one is thrown away: it is the cache of a cold run, and the
        warm phase has to see the same cache the machine had before.
    #>
    param([string] $Backup)

    if ([string]::IsNullOrEmpty($Backup)) { return }
    if (-not (Test-Path -LiteralPath $Backup)) {
        throw "the cache was not moved : $Backup is not there"
    }

    $cache = Join-Path $env:LOCALAPPDATA "MinLauncher"
    if (Test-Path -LiteralPath $cache) {
        Remove-Item -LiteralPath $cache -Recurse -Force
    }

    Write-Host "  putting the cache back"
    Move-Item -LiteralPath $Backup -Destination $cache
}

function Add-Sample {
    param(
        [hashtable] $Samples,
        [string] $Metric,
        [double] $Value
    )

    if (-not $Samples.ContainsKey($Metric)) {
        $Samples[$Metric] = New-Object System.Collections.ArrayList
    }
    [void] $Samples[$Metric].Add($Value)
}

function Read-FirstFrameSamples {
    param([string] $Directory)

    $snapshot = @{}
    foreach ($file in Get-ChildItem -LiteralPath $Directory -Filter "*.json" -File -ErrorAction SilentlyContinue) {
        try {
            $document = Get-Content -LiteralPath $file.FullName -Raw | ConvertFrom-Json
            $values = @($document.samples.first_frame_after_jvm_ms)
            if ($null -ne $document.samples.first_frame_after_jvm_ms) {
                $snapshot[$file.FullName] = [double[]] $values
            }
        } catch {
            Write-Warning "cannot read first-frame samples from $($file.Name) : $($_.Exception.Message)"
        }
    }
    return $snapshot
}

function Get-NewFirstFrameSamples {
    param(
        [hashtable] $Before,
        [hashtable] $After
    )

    $added = [System.Collections.Generic.List[double]]::new()
    foreach ($path in $Before.Keys) {
        if (-not $After.ContainsKey($path)) {
            throw "first-frame sample history disappeared during a run: $path"
        }
    }
    foreach ($path in $After.Keys) {
        $oldCount = if ($Before.ContainsKey($path)) { $Before[$path].Count } else { 0 }
        $values = $After[$path]
        if ($values.Count -lt $oldCount) {
            throw "first-frame sample history shrank during a run: $path"
        }
        for ($index = $oldCount; $index -lt $values.Count; $index++) {
            $added.Add([double] $values[$index])
        }
    }
    return $added.ToArray()
}

function Read-Samples {
    <#
        The samples that are already in the file. The measurement can
        be continued: the samples of the earlier runs stay.
    #>
    param([string] $Path)

    $samples = @{}
    if (-not (Test-Path -LiteralPath $Path)) { return $samples }

    try {
        $document = Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json
    } catch {
        Write-Warning "cannot read $Path : $($_.Exception.Message)"
        return $samples
    }

    if (-not $document.samples) { return $samples }
    foreach ($property in $document.samples.PSObject.Properties) {
        $samples[$property.Name] = New-Object System.Collections.ArrayList
        foreach ($value in @($property.Value)) {
            [void] $samples[$property.Name].Add([double] $value)
        }
    }

    return $samples
}

function Read-FailedRuns {
    <#
        How many runs of the game did not come, counted by the earlier
        measurements of the same file.

        The measurement can be continued: the samples of the earlier runs
        stay in the file, and the count of the runs that failed has to
        stay with them. A count that is written anew by every run says
        only about the last run, and a reader of the file then sees eight
        runs of the game and a count of zero - and believes that nothing
        failed.
    #>
    param([string] $Path)

    if (-not (Test-Path -LiteralPath $Path)) { return 0 }

    try {
        $document = Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json
    } catch {
        return 0
    }

    if (-not $document.meta -or $null -eq $document.meta.failed_runs) { return 0 }
    return [int] $document.meta.failed_runs
}

function Merge-LauncherMeasurements {
    <#
        The launcher measures what only it can see: the length of an
        installation and the behaviour of the game. It writes those
        numbers into its own directory, in the same format, and they
        are added to the file here.

        The choice between the files of the launcher is made here and
        not in the report, so that the file of the measurement says
        exactly what was measured:

        * the installation of the version that was measured;
        * the run of the game with the mod - the game the launcher
          promises. The run without the mod is only a fallback.

        When several presets were measured, the last run wins: it is
        the state the game is in now.
    #>
    param(
        [hashtable] $Samples,
        [string] $BenchmarksDir,
        [string] $Scenario
    )

    if (-not (Test-Path -LiteralPath $BenchmarksDir)) { return }

    $files = @()
    foreach ($file in Get-ChildItem -LiteralPath $BenchmarksDir -Filter "*.json" -ErrorAction SilentlyContinue) {
        try {
            $document = Get-Content -LiteralPath $file.FullName -Raw | ConvertFrom-Json
        } catch {
            Write-Warning "cannot read $($file.Name) : $($_.Exception.Message)"
            continue
        }
        if (-not $document.samples) { continue }

        $files += [pscustomobject]@{
            Written  = $file.LastWriteTimeUtc
            Scenario = $document.scenario
            Samples  = $document.samples
        }
    }

    $metrics = @()
    foreach ($file in $files) {
        foreach ($property in $file.Samples.PSObject.Properties) {
            $metrics += $property.Name
        }
    }

    foreach ($metric in ($metrics | Sort-Object -Unique)) {
        $candidates = @()
        foreach ($file in $files) {
            $property = $file.Samples.PSObject.Properties[$metric]
            if ($null -eq $property) { continue }
            $candidates += [pscustomobject]@{
                Scenario = $file.Scenario
                Written  = $file.Written
                Values   = @($property.Value)
            }
        }

        $best = $null
        if ($metric -like "in_game_*") {
            # The run with the mod wins over the run without it.
            $withMod = @($candidates | Where-Object {
                $_.Scenario -like "in_game/*" -and $_.Scenario -ne "in_game/off"
            })
            if ($withMod.Count -gt 0) {
                $best = $withMod | Sort-Object Written -Descending | Select-Object -First 1
            } else {
                $best = $candidates |
                    Where-Object { $_.Scenario -like "in_game/*" } |
                    Sort-Object Written -Descending |
                    Select-Object -First 1
            }
        } else {
            # The installation belongs to the version that was measured.
            $best = $candidates |
                Where-Object { $_.Scenario -eq $Scenario } |
                Select-Object -First 1
        }

        if ($null -eq $best) {
            Write-Warning "the metric $metric was measured in another scenario; it was not merged"
            continue
        }
        if ($Samples.ContainsKey($metric)) {
            Write-Warning "the metric $metric is measured already; it was not merged"
            continue
        }

        $list = New-Object System.Collections.ArrayList
        foreach ($value in $best.Values) { [void] $list.Add([double] $value) }
        $Samples[$metric] = $list
        Write-Host "  merged $metric from $($best.Scenario)"
    }
}

function ConvertTo-SamplesJson {
    <#
        The samples as JSON. The numbers are written by hand: the
        converter of PowerShell writes them the way the machine is
        configured, and a comma instead of a point would make the file
        unreadable.
    #>
    param([hashtable] $Samples)

    $lines = @()
    foreach ($metric in ($Samples.Keys | Sort-Object)) {
        $values = @()
        foreach ($value in $Samples[$metric]) {
            $values += ([double] $value).ToString("R", [System.Globalization.CultureInfo]::InvariantCulture)
        }
        $lines += ('    "{0}": [{1}]' -f $metric, ($values -join ", "))
    }

    return "{`n" + ($lines -join ",`n") + "`n  }"
}

function Write-Document {
    param(
        [hashtable] $Meta,
        [hashtable] $Samples,
        [string] $Scenario,
        [string] $Path
    )

    $directory = Split-Path -Parent $Path
    if (-not (Test-Path -LiteralPath $directory)) {
        New-Item -ItemType Directory -Path $directory -Force | Out-Null
    }

    $metaJson = $Meta | ConvertTo-Json -Depth 4
    $text = "{`n" +
        "  `"meta`": $metaJson,`n" +
        "  `"scenario`": " + ($Scenario | ConvertTo-Json) + ",`n" +
        "  `"samples`": " + (ConvertTo-SamplesJson -Samples $Samples) + "`n" +
        "}`n"

    [System.IO.File]::WriteAllText($Path, $text, (New-Object System.Text.UTF8Encoding($false)))
}

function Save-Samples {
    <#
        Writes the samples into the file, and does not let a failure of
        the writing hide the failure that caused it.

        The file is written after every run: a measurement of thirty
        runs is an hour of work, and it must not be lost because the
        twenty-ninth run failed.
    #>
    param(
        [hashtable] $Meta,
        [hashtable] $Samples,
        [string] $Scenario,
        [string] $Path
    )

    try {
        Write-Document -Meta $Meta -Samples $Samples -Scenario $Scenario -Path $Path
    } catch {
        Write-Warning "the samples could not be written into $Path : $($_.Exception.Message)"
    }
}

# --------------------------------------------------------------------------
# The measurement
# --------------------------------------------------------------------------

$samples = Read-Samples -Path $Out

$name = [System.IO.Path]::GetFileNameWithoutExtension($Launcher)
$version = ""
try {
    $info = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($Launcher)
    if ($info.ProductVersion) { $version = $info.ProductVersion }
} catch {
    # The version of the file is a nicety, not a necessity.
}

$meta = [ordered]@{
    launcher    = $(if ($version) { "$name $version" } else { $name })
    os          = "windows"
    recorded_at = (Get-Date).ToUniversalTime().ToString("o", [System.Globalization.CultureInfo]::InvariantCulture)
}
if ($Background) { $meta["background"] = $true }

# The runs in which the game did not come. A run without a game has no
# numbers of the game, and a number that is missing is not a number that
# is zero: the count of them is written into the file, so that nobody
# reads a median of the runs that happened and thinks it is the median
# of all the runs.
#
# The count starts with the count that is already in the file: the
# measurement can be continued, and the runs that failed in the earlier
# measurements are still runs that failed. A count that is written anew
# by every run says only about the last run, and a reader of the file
# then sees eight runs of the game and a count of zero - and believes
# that nothing failed.
$failedRuns = Read-FailedRuns -Path $Out

try {
    $meta["cpu"] = (Get-CimInstance Win32_Processor -ErrorAction Stop |
        Select-Object -First 1 -ExpandProperty Name)
} catch {
    Write-Warning "the processor is not known : $($_.Exception.Message)"
}

if ($GameVersion) { $meta["game_version"] = $GameVersion }

$benchmarksDir = Join-Path $env:APPDATA "MinLauncher\benchmarks"

Write-Host "measuring $Launcher"
Write-Host "  the file of the measurements is $Out"

# The machine has to be in a known state: a launcher that is already
# running would take the window away from the one that is measured.
Stop-StaleProcesses -LauncherPath $Launcher -Games:(-not $NoGame)

# The auto-restart of the launcher is switched off for the time of the
# measurement: a game that falls over would be started again by the
# launcher, and the second game of that run would be measured by the
# next one.
$restartBackup = if ($NoGame) { $null } else { Set-AutomaticRestart }

[ClickWatch]::Install()
try {
    # --- the cold phase ------------------------------------------------
    #
    # The started instance is called `$instance` and not `$launcher`,
    # because the name of the parameter is `$Launcher` and the names of
    # the variables of PowerShell do not differ in their case. A
    # `[string]` parameter turns anything assigned to it into a string,
    # and a string has neither a window nor a time of start.
    for ($run = 1; $run -le $ColdRuns; $run++) {
        Write-Host "cold run $run of $ColdRuns"
        $coldCache = Clear-LauncherCache

        try {
            $instance = Start-Launcher -Path $Launcher -TimeoutSeconds $TimeoutSeconds
            Add-Sample -Samples $samples -Metric "launcher_cold_start" -Value $instance.Milliseconds
            Write-Host ("  the launcher was ready in {0:N1} ms" -f $instance.Milliseconds)
            if ($null -ne $instance.PageMilliseconds) {
                Add-Sample -Samples $samples -Metric "launcher_cold_page_ready" -Value $instance.PageMilliseconds
                Write-Host ("  the interface was drawn in {0:N1} ms" -f $instance.PageMilliseconds)
            }
            Stop-ProcessQuietly -Process $instance.Process
            Save-Samples -Meta $meta -Samples $samples -Scenario $Scenario -Path $Out
        } finally {
            # The cache comes back even when the run failed: without it
            # the warm phase below cannot start the game at all.
            Restore-LauncherCache -Backup $coldCache
        }
    }

    # --- the warm-up ---------------------------------------------------
    # The first run after the cold phase is thrown away: it is the run
    # that fills the cache, and a cold sample in a warm series is a
    # lie.
    Write-Host "the warm-up"
    $warmup = Start-Launcher -Path $Launcher -TimeoutSeconds $TimeoutSeconds
    Stop-ProcessQuietly -Process $warmup.Process
    Start-Sleep -Seconds 2

    # --- the warm phase ------------------------------------------------
    for ($run = 1; $run -le $Runs; $run++) {
        Write-Host "run $run of $Runs"

        $instance = $null
        try {
            $instance = Start-Launcher -Path $Launcher -TimeoutSeconds $TimeoutSeconds
            Add-Sample -Samples $samples -Metric "launcher_warm_start" -Value $instance.Milliseconds
            Write-Host ("  the launcher was ready in {0:N1} ms" -f $instance.Milliseconds)
            if ($null -ne $instance.PageMilliseconds) {
                Add-Sample -Samples $samples -Metric "launcher_warm_page_ready" -Value $instance.PageMilliseconds
                Write-Host ("  the interface was drawn in {0:N1} ms" -f $instance.PageMilliseconds)
            }

            $instance.Process.Refresh()
            Add-Sample -Samples $samples -Metric "launcher_rss" -Value ($instance.Process.WorkingSet64 / 1MB)

            if (-not $NoGame) {
                # The processes that are already running are listed now,
                # right before the click: the game of this run is the one
                # that appears after it. A game that was left over from
                # the run before would otherwise be taken for it.
                $known = @(Get-JavaProcesses | ForEach-Object { $_.Id })
                $firstFrameBefore = Read-FirstFrameSamples -Directory $benchmarksDir

                if ($AutoPlay) {
                    Write-Host "  clicking Play in the launcher to start the game"
                    $click = Click-Play -Process $instance.Process -TimeoutSeconds $TimeoutSeconds -Background:$Background
                } else {
                    Write-Host "  click Play in the launcher to start the game"
                    $click = 0
                }

                # A game that does not come is a failed run, and not the
                # end of the measurement: the machine is busy, the
                # network is broken, and the launcher says why in its log.
                # The run is counted and the measurement goes on, because
                # a measurement of thirty runs is not lost because the
                # third one did not happen.
                $game = $null
                try {
                    $game = Wait-ForGame `
                        -KnownIds $known `
                        -TimeoutSeconds $TimeoutSeconds `
                        -LauncherProcess $instance.Process
                } catch {
                    $failedRuns++
                    $meta["failed_runs"] = $failedRuns
                    Write-Warning "  the game did not come: $($_.Exception.Message)"
                }

                if ($null -ne $game) {
                    # The rule of the protocol: the last click before the game
                    # appeared. A click that is older than the start of the
                    # launcher belongs to another run and is not taken.
                    #
                    # The click of the script is measured where it is made. The
                    # hook of the mouse is the instrument for a click of a
                    # person, and it is read here, when the game appeared,
                    # because that is the last moment the rule talks about.
                    if (-not $AutoPlay) {
                        $click = [ClickWatch]::LastClickMs()
                    }
                    if ($click -le $instance.StartedAt) {
                        Write-Warning "  no click was seen; the run is not measured"
                        Stop-ProcessQuietly -Process $game.Process
                        continue
                    }

                    $appeared = $game.AppearedAt
                    Add-Sample -Samples $samples -Metric "click_to_window" -Value ($appeared - $click)
                    Write-Host ("  the game was ready in {0:N1} ms" -f ($appeared - $click))

                    # How much of that time was the launcher's and how much was
                    # the game's. The process of the game was created at a known
                    # moment of the clock of the wall, and the click was at a
                    # known moment of the counter of the performance: the anchor
                    # ties the two together.
                    try {
                        $started = $game.Process.StartTime.ToUniversalTime()
                        $clicked = ConvertTo-WallTime $click
                        $toProcess = ($started - $clicked).TotalMilliseconds
                        Add-Sample -Samples $samples -Metric "click_to_process" -Value $toProcess
                        Write-Host ("  the process of the game was started {0:N1} ms after the click" -f $toProcess)
                    } catch {
                        Write-Warning "  the moment the game was started is not known"
                    }

                    Write-Host "  waiting $GameWaitSeconds seconds for the game to settle"
                    Start-Sleep -Seconds $GameWaitSeconds

                    $gameProcess = $game.Process
                    $gameProcess.Refresh()
                    Add-Sample -Samples $samples -Metric "game_rss" -Value ($gameProcess.WorkingSet64 / 1MB)
                    Write-Host ("  the game used {0:N1} MiB" -f ($gameProcess.WorkingSet64 / 1MB))

                    # The game is closed, not killed: the agent writes its
                    # report from a shutdown hook, and a killed process does not
                    # run its hooks.
                    Close-Game -Process $gameProcess

                    # The launcher reads the report of the agent and writes the
                    # measurements of the game as soon as the game is gone.
                    Start-Sleep -Seconds 10
                    $firstFrameAfter = Read-FirstFrameSamples -Directory $benchmarksDir
                    $firstFrameAdded = @(Get-NewFirstFrameSamples -Before $firstFrameBefore -After $firstFrameAfter)
                    if ($firstFrameAdded.Count -eq 1) {
                        Add-Sample -Samples $samples -Metric "first_frame_after_jvm_ms" -Value $firstFrameAdded[0]
                        Write-Host ("  the first frame was drawn {0:N1} ms after the JVM started" -f $firstFrameAdded[0])
                    } else {
                        Write-Warning ("  first-frame measurement is incomplete: expected one new sample, found {0}" -f $firstFrameAdded.Count)
                    }
                }
            }
        } finally {
            # The launcher is stopped and the games that are left are
            # stopped, whatever happened in the run: a launcher that is
            # left running takes the window away from the next run, and
            # the plugin of the single instance closes the next launcher
            # without a word.
            if ($null -ne $instance) {
                Stop-ProcessQuietly -Process $instance.Process
            }
            if (-not $NoGame) { Stop-LeftOverGames }

            # The samples of the run that is done are on the disk: the
            # measurement of thirty runs is an hour of work, and it must
            # not be lost because of a later run.
            $meta["failed_runs"] = $failedRuns
            Save-Samples -Meta $meta -Samples $samples -Scenario $Scenario -Path $Out
        }
    }
} finally {
    [ClickWatch]::Remove()

    # The numbers the launcher took itself.
    if (-not $NoGame) {
        Merge-LauncherMeasurements -Samples $samples -BenchmarksDir $benchmarksDir -Scenario $Scenario
    }

    Save-Samples -Meta $meta -Samples $samples -Scenario $Scenario -Path $Out

    if (-not $NoGame) { Restore-AutomaticRestart -Backup $restartBackup }
}

Write-Host "the measurements are in $Out"
foreach ($metric in ($samples.Keys | Sort-Object)) {
    Write-Host ("  {0}: {1} samples" -f $metric, $samples[$metric].Count)
}
