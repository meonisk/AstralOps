# Relay Windows file notifications through the already shared project container.
# No SSH credentials or file contents are read on the Windows host.
$ErrorActionPreference = 'Stop'
$OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$mutex = New-Object System.Threading.Mutex($false, 'Local\AstralOpsFolderNotifications')
try { if (!$mutex.WaitOne(0)) { exit } } catch [Threading.AbandonedMutexException] {}
# Register the same owner-side monitor for the next Windows sign-in.
$startup = [Environment]::GetFolderPath('Startup')
$link = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $startup 'AstralOps Folder Monitor.lnk'))
$link.TargetPath = [Diagnostics.Process]::GetCurrentProcess().MainModule.FileName
$link.Arguments = '-NoProfile -NonInteractive -WindowStyle Hidden -File "' + $PSCommandPath + '"'
$link.WindowStyle = 7
$link.Save()
$watchers = @{}
$pending = @{}
function Unwatch($id) {
    $watchers[$id].Dispose()
    foreach ($eventName in 'Changed','Created','Deleted','Renamed','Error') {
        Unregister-Event -SourceIdentifier "$id/$eventName" -ErrorAction SilentlyContinue
    }
    $watchers.Remove($id)
    $pending.Remove($id)
}
function Sync-Watchers {
    $base = Join-Path $env:LOCALAPPDATA 'AstralOps/Shares'
    $active = @{}
    # Read only the folder granted in the owner's configuration.
    if (!(Get-Command docker -ErrorAction SilentlyContinue)) { return }
    $names = docker ps --filter label=com.docker.compose.service=workspace --format '{{.Names}}' 2>$null
    foreach ($name in $names) {
        if ($name -notmatch '^(pc-[0-9a-f]{24})-workspace-1$') { continue }
        $id = $Matches[1]
        $cfg = Join-Path $base "$id/owner.json"
        if (!(Test-Path -LiteralPath $cfg)) { continue }
        $dir = (Get-Content -Raw -LiteralPath $cfg | ConvertFrom-Json).folder
        if (!(Test-Path -LiteralPath $dir -PathType Container)) { continue }
        $mounts = docker inspect --format '{{json .Mounts}}' $name 2>$null | ConvertFrom-Json
        $mount = $mounts | Where-Object { $_.Destination -eq '/workspace' -and $_.Type -eq 'bind' }
        if (!$mount -or [IO.Path]::GetFullPath($mount.Source) -ne [IO.Path]::GetFullPath($dir)) { continue }
        $active[$id] = $true
        if ($watchers.ContainsKey($id) -and $watchers[$id].Path -ne $dir) { Unwatch $id }
        if ($watchers.ContainsKey($id)) {
            docker exec -u 0 $name touch /keys/astralops-fs/alive 2>$null
            continue
        }
        docker exec -u 0 $name mkdir -p /keys/astralops-fs
        (Get-Content -Raw (Join-Path $PSScriptRoot 'folder-snapshot.pl')).Replace("`r","") | docker exec -i -u 0 $name tee /keys/astralops-fs/reader.pl | Out-Null
        if ($LASTEXITCODE) { continue }
        $publish = 'set -eu; d=/keys/astralops-fs; runuser -u agent -- perl "$d/reader.pl" > "$d/.pending"; chmod 644 "$d/.pending"; mv "$d/.pending" "$d/$1"; find "$d" -name "2*-*" -mtime +2 -delete; if [ "$(du -sk "$d" | cut -f1)" -gt 131072 ]; then ls "$d" | grep "^2" | head -32 | while read f; do rm -f -- "$d/$f"; done; fi'
        ($publish + "; exit 0 #") | docker exec -i -u 0 $name tee /keys/astralops-fs/publish.sh | Out-Null
        if ($LASTEXITCODE) { continue }
        docker exec -u 0 $name touch /keys/astralops-fs/alive
        $w = New-Object System.IO.FileSystemWatcher($dir)
        $w.IncludeSubdirectories = $true
        $w.InternalBufferSize = 65536
        $w.NotifyFilter = [IO.NotifyFilters]'FileName,LastWrite,Size'
        foreach ($eventName in 'Changed','Created','Deleted','Renamed','Error') {
            Register-ObjectEvent $w $eventName -SourceIdentifier "$id/$eventName" | Out-Null
        }
        $watchers[$id] = $w
        $pending[$id] = @{}
        $w.EnableRaisingEvents = $true
    }
    foreach ($id in @($watchers.Keys)) { if (!$active[$id]) { Unwatch $id } }
}
function Queue-Path($id, $path, $kind) {
    if (!$path) { return }
    $path = $path.Replace('\','/')
    if ($path -match '(^|/)(\.git|node_modules|DerivedDataCache|Intermediate)(/|$)') { return }
    if ($pending[$id].Count -ge 4000) { $pending[$id]['.'] = 'gap'; return }
    if ($kind -eq 'edit' -and $pending[$id][$path] -eq 'create') { return }
    if ($kind -eq 'create' -and $pending[$id][$path] -eq 'delete') { $kind = 'edit' }
    $pending[$id][$path]=$kind
}
try {
    $next = [datetime]::MinValue
    while ($true) {
        if ([datetime]::UtcNow -ge $next) {
            try { Sync-Watchers } catch { Write-Verbose $_ }
            $next = [datetime]::UtcNow.AddSeconds(15)
        }
        foreach ($event in @(Get-Event)) {
            $id,$kind = $event.SourceIdentifier.Split('/')
            if ($watchers.ContainsKey($id)) {
                $arg = $event.SourceEventArgs
                switch ($kind) {
                    'Renamed' { Queue-Path $id $arg.OldName 'delete'; Queue-Path $id $arg.Name 'create' }
                    'Changed' { Queue-Path $id $arg.Name 'edit' }
                    'Created' { Queue-Path $id $arg.Name 'create' }
                    'Deleted' { Queue-Path $id $arg.Name 'delete' }
                    'Error'   { $pending[$id]['.'] = 'gap' }
                }
            }
            Remove-Event -EventIdentifier $event.EventIdentifier
        }
        foreach ($id in @($watchers.Keys)) {
            $paths = @($pending[$id].Keys | Select-Object -First 48)
            if (!$paths.Count) { continue }
            $rows = @(foreach ($path in $paths) { @{path=$path;kind=$pending[$id][$path]} })
            $batch = [datetime]::UtcNow.ToString('yyyyMMddHHmmssfffffff') + '-' + [guid]::NewGuid().ToString('N')
            $json = ConvertTo-Json -Compress -Depth 3 -InputObject @{stamp=[datetime]::UtcNow.ToString('o');rows=$rows}
            try { $json | docker exec -i -u 0 "$id-workspace-1" sh /keys/astralops-fs/publish.sh $batch 2>$null } catch { continue }
            if ($LASTEXITCODE -eq 0) { foreach ($path in $paths) { $pending[$id].Remove($path) } }
        }
        Start-Sleep -Milliseconds 600
    }
} finally {
    foreach ($id in @($watchers.Keys)) { Unwatch $id }
    $mutex.ReleaseMutex()
}
