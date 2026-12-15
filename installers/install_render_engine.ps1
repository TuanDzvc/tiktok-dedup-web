param(
    [Parameter(Mandatory = $true)][string]$Archive,
    [Parameter(Mandatory = $true)][string]$Destination,
    [Parameter(Mandatory = $true)][string]$ErrorFile
)

$ErrorActionPreference = 'Stop'
try {
    $destinationPath = [IO.Path]::GetFullPath($Destination)
    $parent = Split-Path -Parent $destinationPath
    $editorName = 'TikFlow Preset Editor.exe'
    $runningEditor = Get-Process -Name 'TikFlow Preset Editor' -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -eq (Join-Path $destinationPath $editorName) }
    if ($runningEditor) { throw 'Preset Editor or Render Worker is running.' }

    $stage = Join-Path $parent ('tf-' + [guid]::NewGuid().ToString('N').Substring(0, 12))
    $backup = "$stage.old"
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::ExtractToDirectory($Archive, $stage)
    $source = Join-Path $stage 'TikFlow Preset Editor'
    foreach ($file in @($editorName, '_internal\native\NativeD3DCompositor_v66.exe', '_internal\native\tikflow_render_worker_v1.txt')) {
        if (-not (Test-Path -LiteralPath (Join-Path $source $file) -PathType Leaf)) {
            throw "Render Engine package is missing $file"
        }
    }

    if ([IO.Directory]::Exists($destinationPath)) { [IO.Directory]::Move($destinationPath, $backup) }
    try {
        [IO.Directory]::Move($source, $destinationPath)
    } catch {
        if ([IO.Directory]::Exists($backup)) { [IO.Directory]::Move($backup, $destinationPath) }
        throw
    }
    if ([IO.Directory]::Exists($backup)) { Remove-Item -LiteralPath $backup -Recurse -Force -ErrorAction SilentlyContinue }
} catch {
    $_.Exception.Message | Set-Content -LiteralPath $ErrorFile -Encoding ASCII
    exit 1
} finally {
    if ($stage -and [IO.Directory]::Exists($stage)) {
        Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
    }
}
