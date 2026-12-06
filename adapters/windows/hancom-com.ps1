[CmdletBinding(DefaultParameterSetName='Run')]
param(
    [Parameter(Mandatory,ParameterSetName='Run')][string]$InputPath,
    [Parameter(ParameterSetName='Run')][string]$PdfPath,
    [Parameter(Mandatory,ParameterSetName='Run')][string]$ReceiptPath,
    [Parameter(ParameterSetName='Run')][string]$ConfigPath,
    [Parameter(ParameterSetName='Run')][ValidateRange(15,900)][int]$TimeoutSeconds=120,
    [Parameter(Mandatory,ParameterSetName='Worker')][string]$RequestPath
)
$ErrorActionPreference='Stop'
$artifactsDir = Join-Path $PSScriptRoot '../../artifacts'
if (!(Test-Path -LiteralPath $artifactsDir)) { New-Item -ItemType Directory -Path $artifactsDir -Force | Out-Null }
$root = (Resolve-Path -LiteralPath $artifactsDir).Path
$sessionId = (Get-Process -Id $PID).SessionId

function Resolve-AdapterConfig([string]$Path) {
    $resolved = if ($Path) { $Path } elseif ($env:HWPX_HANCOM_CONFIG) { $env:HWPX_HANCOM_CONFIG } else { Join-Path $PSScriptRoot '../../config/hancom-adapter.json' }
    if (!(Test-Path -LiteralPath $resolved -PathType Leaf)) {
        throw "Optional Hancom COM adapter is not configured. Copy config/hancom-adapter.example.json to config/hancom-adapter.json or set -ConfigPath / HWPX_HANCOM_CONFIG."
    }
    $cfg = Get-Content -LiteralPath $resolved -Raw -Encoding UTF8 | ConvertFrom-Json
    if ([string]::IsNullOrWhiteSpace($cfg.securityModuleName) -or [string]::IsNullOrWhiteSpace($cfg.securityModulePath)) {
        throw "Hancom COM adapter config must specify securityModuleName and securityModulePath."
    }
    if ([string]::IsNullOrWhiteSpace($cfg.comProgId)) { $cfg | Add-Member -Force -NotePropertyName comProgId -NotePropertyValue 'HWPFrame.HwpObject' }
    if ([string]::IsNullOrWhiteSpace($cfg.registryPath)) { $cfg | Add-Member -Force -NotePropertyName registryPath -NotePropertyValue 'HKCU:\Software\HNC\HwpAutomation\Modules' }
    if ([string]::IsNullOrWhiteSpace($cfg.automationExecutablePattern)) { $cfg | Add-Member -Force -NotePropertyName automationExecutablePattern -NotePropertyValue '*\HOffice*\Bin\Hwp.exe' }
    if ([string]::IsNullOrWhiteSpace($cfg.mutexPrefix)) { $cfg | Add-Member -Force -NotePropertyName mutexPrefix -NotePropertyValue 'Local\HwpxHarness.HancomAutomation.' }
    $cfg
}

function Expand-AdapterPath([string]$RawPath) {
    $expanded = [Environment]::ExpandEnvironmentVariables($RawPath)
    if ($expanded -match '^\$\{APPDATA\}[\\/](.+)$') { return Join-Path $env:APPDATA $Matches[1] }
    if ($expanded -match '^\$\{LOCALAPPDATA\}[\\/](.+)$') { return Join-Path $env:LOCALAPPDATA $Matches[1] }
    $expanded
}

function Resolve-TestPath([string]$Path, [bool]$Existing) {
    $absolute = if ($Existing) { (Get-Item -LiteralPath $Path).FullName }
        else { Join-Path (Resolve-Path -LiteralPath (Split-Path -Parent ([IO.Path]::GetFullPath($Path)))).Path (Split-Path -Leaf $Path) }
    if (!$absolute.StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Use test files below artifacts.' }
    $absolute
}

function Get-AutomationProcesses([string]$ExePattern) {
    Get-CimInstance Win32_Process -Filter "Name = 'Hwp.exe' AND SessionId = $sessionId" |
        Where-Object { $_.CommandLine -match '(?:^|\s)[-/]Automation(?:\s|$)' -and $_.ExecutablePath -like $ExePattern }
}

function Write-Json($Value, [string]$Path) {
    [IO.File]::WriteAllText($Path, ($Value | ConvertTo-Json -Depth 8), [Text.UTF8Encoding]::new($false))
}

function Release-Com($Reference) {
    if ($null -ne $Reference -and [Runtime.InteropServices.Marshal]::IsComObject($Reference)) {
        [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($Reference)
    }
}

if ($PSCmdlet.ParameterSetName -eq 'Worker') {
    $request = Get-Content -LiteralPath (Resolve-TestPath $RequestPath $true) -Raw -Encoding UTF8 | ConvertFrom-Json
    $cfg = Resolve-AdapterConfig $request.configPath
    $file = Resolve-TestPath $request.input $true
    $proof = Resolve-TestPath $request.proof $false
    $receipt = Resolve-TestPath $request.receipt $false
    $pdf = if ($request.pdf) { Resolve-TestPath $request.pdf $false } else { $null }
    if ([IO.Path]::GetExtension($file).ToLowerInvariant() -notin '.hwp','.hwpx' -or
        ($pdf -and ([IO.Path]::GetExtension($pdf).ToLowerInvariant() -ne '.pdf' -or (Test-Path -LiteralPath $pdf)))) {
        throw 'Use a test HWP/HWPX and a new PDF path.'
    }
    $state = [ordered]@{ status='running'; phase='check-module'; moduleRegistered=$false; hidden=$false; opened=$false;
        printed=$false; pages=$null; reportReady=$false; supervisorAccepted=$false }
    $hwp=$windows=$window=$action=$owned=$null
    try {
        $state.draftSha256 = (Get-FileHash -LiteralPath $file).Hash.ToLowerInvariant()
        $expected = Expand-AdapterPath $cfg.securityModulePath
        $registered = Get-ItemPropertyValue -LiteralPath $cfg.registryPath -Name $cfg.securityModuleName
        if (![string]::Equals([IO.Path]::GetFullPath($registered), [IO.Path]::GetFullPath($expected), [StringComparison]::OrdinalIgnoreCase) -or
            !(Test-Path -LiteralPath $expected -PathType Leaf)) { throw 'The configured Hancom security module could not be verified.' }
        $before = @(Get-Process Hwp -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id)
        $start = (Get-Date).AddSeconds(-1)
        $state.phase = 'register-module'
        $hwp = New-Object -ComObject $cfg.comProgId
        try { $state.moduleRegistered = [bool]$hwp.RegisterModule('FilePathCheckDLL', $cfg.securityModuleName) }
        finally {
            $matches = @(Get-AutomationProcesses $cfg.automationExecutablePattern | Where-Object { $_.ProcessId -notin $before -and $_.CreationDate -ge $start })
            if ($matches.Count -eq 1) {
                $owned = $matches[0]
                $created = (Get-Process -Id $owned.ProcessId).StartTime.ToUniversalTime().ToFileTimeUtc()
                Write-Json @{ pid=[int]$owned.ProcessId; created=$created;
                    cimCreated=$owned.CreationDate.ToUniversalTime().ToFileTimeUtc() } $proof
            }
        }
        if (!$state.moduleRegistered) { throw 'Hancom refused to register the configured file path checker; no file was opened.' }
        if (!$owned) { throw 'The new Hancom automation process could not be identified.' }
        $state.phase = 'open'
        $windows = $hwp.XHwpWindows
        $window = $windows.Item(0)
        $window.Visible = $false
        if ($window.Visible) { throw 'Hancom did not hide its automation window.' }
        $state.hidden = $true
        Write-Json $state $receipt
        $state.opened = [bool]$hwp.Open($file, [IO.Path]::GetExtension($file).TrimStart('.').ToUpperInvariant(), 'forceopen:true')
        if (!$state.opened) { throw 'Hancom could not open the test file.' }
        $state.phase = 'paginate'
        Write-Json $state $receipt
        $action = $hwp.HAction
        $action.Run('MoveDocEnd') | Out-Null
        Release-Com $action
        $action = $null
        $state.pages = [int]$hwp.PageCount
        if ($state.pages -lt 1) { throw 'Hancom did not report a page count.' }
        if ($pdf) {
            $state.phase = 'print-pdf'
            Write-Json $state $receipt
            $state.printed = [bool]$hwp.SaveAs($pdf,'PDF','')
            if (!$state.printed -or !(Test-Path -LiteralPath $pdf -PathType Leaf) -or (Get-Item -LiteralPath $pdf).Length -lt 8) {
                throw 'Hancom PDF output failed.'
            }
            $stream = [IO.File]::OpenRead($pdf)
            try {
                $prefix = [byte[]]::new(5)
                if ($stream.Read($prefix,0,5) -ne 5 -or [Text.Encoding]::ASCII.GetString($prefix) -ne '%PDF-') { throw 'Invalid Hancom PDF output.' }
            } finally { $stream.Dispose() }
            $state.pdfSha256 = (Get-FileHash -LiteralPath $pdf).Hash.ToLowerInvariant()
        }
        if ((Get-FileHash -LiteralPath $file).Hash.ToLowerInvariant() -ne $state.draftSha256) {
            throw 'The Hancom input changed during the test.'
        }
        $state.phase = 'quit'
        $state.status = 'printed-or-opened'
    } catch {
        $state.status = 'failed'
        $state.error = $_.Exception.Message
    } finally {
        Write-Json $state $receipt
        Release-Com $action
        Release-Com $window
        Release-Com $windows
        if ($owned) {
            try { $hwp.Quit() } catch { $state.status='failed'; $state.error=$_.Exception.Message }
        }
        Release-Com $hwp
        Write-Json $state $receipt
    }
    if ($state.status -eq 'failed') { exit 1 }
    exit 0
}

function Invoke-HancomWorker {
    $cfg = Resolve-AdapterConfig $ConfigPath
    $resolvedConfigPath = if ($ConfigPath) { $ConfigPath } elseif ($env:HWPX_HANCOM_CONFIG) { $env:HWPX_HANCOM_CONFIG } else { Join-Path $PSScriptRoot '../../config/hancom-adapter.json' }
    $testInput = Resolve-TestPath $InputPath $true
    $receipt = Resolve-TestPath $ReceiptPath $false
    $pdf = if ($PdfPath) { Resolve-TestPath $PdfPath $false } else { $null }
    if (Test-Path -LiteralPath $receipt) { throw 'Use a new receipt path for each Hancom trial.' }
    $requestFile = Join-Path (Split-Path -Parent $receipt) ('hancom-request-' + [guid]::NewGuid().ToString('N') + '.json')
    $proofFile = [IO.Path]::ChangeExtension($requestFile,'owner.json')
    Write-Json @{input=$testInput; pdf=$pdf; receipt=$receipt; proof=$proofFile; configPath=$resolvedConfigPath} $requestFile
    $powershell = Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe'
    $parameters = @('-NoLogo','-NoProfile','-NonInteractive','-Sta','-File',('"'+$PSCommandPath+'"'),'-RequestPath',('"'+$requestFile+'"'))
    $worker = Start-Process -FilePath $powershell -ArgumentList $parameters -WindowStyle Hidden -PassThru
    $completed = $false
    $reclaimed = $false
    $released = $false
    try { $completed = $worker.WaitForExit($TimeoutSeconds * 1000) }
    finally {
        if (!$worker.HasExited) { $worker.Kill(); [void]$worker.WaitForExit(5000) }
        if (Test-Path -LiteralPath $proofFile) {
            $proof = Get-Content -LiteralPath $proofFile -Raw -Encoding UTF8 | ConvertFrom-Json
            $remaining = Get-AutomationProcesses $cfg.automationExecutablePattern | Where-Object { $_.ProcessId -eq $proof.pid -and
                $_.CreationDate.ToUniversalTime().ToFileTimeUtc() -eq [long]$proof.cimCreated }
            if ($remaining) {
                $process = Get-Process -Id $proof.pid -ErrorAction SilentlyContinue
                if ($process -and $process.StartTime.ToUniversalTime().ToFileTimeUtc() -eq [long]$proof.created) {
                    if (!$process.WaitForExit(15000)) { $process.Kill(); $reclaimed=$true; [void]$process.WaitForExit(5000) }
                }
            }
            $released = !(Get-Process -Id $proof.pid -ErrorAction SilentlyContinue)
        }
    }
    $result = if (Test-Path -LiteralPath $receipt) { Get-Content -LiteralPath $receipt -Raw -Encoding UTF8 | ConvertFrom-Json } else {
        [pscustomobject]@{status='failed'; phase='worker-start'; moduleRegistered=$false; opened=$false; printed=$false;
            reportReady=$false; supervisorAccepted=$false}
    }
    $result | Add-Member -NotePropertyName processReleased -NotePropertyValue $released
    $result | Add-Member -NotePropertyName processReclaimed -NotePropertyValue $reclaimed
    if (!$completed) { $result.status='failed'; $result | Add-Member -Force -NotePropertyName error -NotePropertyValue 'Hancom automation timed out.' }
    if ($completed -and $worker.ExitCode -eq 0 -and $released -and !$reclaimed -and $result.status -eq 'printed-or-opened') {
        $result.status='passed'
    } else { $result.status='failed' }
    Write-Json $result $receipt
    if ($result.status -ne 'passed') { throw "Hancom $($result.phase) failed. See $receipt" }
    $result
}

$cfgOuter = Resolve-AdapterConfig $ConfigPath
$mutexName = $cfgOuter.mutexPrefix + [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$mutex = [Threading.Mutex]::new($false, $mutexName)
$held = $false
try {
    try { $held = $mutex.WaitOne([TimeSpan]::FromMinutes(15)) }
    catch [Threading.AbandonedMutexException] { $held = $true }
    if (!$held) { throw 'Another Hancom automation print is still running.' }
    Invoke-HancomWorker
} finally {
    if ($held) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
