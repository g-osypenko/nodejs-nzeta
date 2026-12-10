# The owner's PC takes the server's nightly database dumps (docs/product/deploy.md).
# A Windows scheduled task runs it daily; by hand: powershell -File deploy\vps\pull-backups.ps1
# Only dumps not here yet are copied; nothing is deleted on either side.
param(
    [string]$Server = 'root@46.62.174.66',
    [string]$Target = 'D:\nzeta_backups'
)
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force -Path $Target | Out-Null
$log = Join-Path $Target 'pull.log'
$ssh = @('-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20')
try {
    $remote = & ssh.exe @ssh $Server 'ls /srv/nzeta/backups' | Where-Object { $_ -like 'nzeta-*.dump' }
    if ($LASTEXITCODE -ne 0) { throw "ssh exit $LASTEXITCODE" }
    $new = @($remote | Where-Object { -not (Test-Path (Join-Path $Target $_)) })
    foreach ($name in $new) {
        & scp.exe @ssh -q "${Server}:/srv/nzeta/backups/$name" (Join-Path $Target "$name.part")
        if ($LASTEXITCODE -ne 0) { throw "scp $name exit $LASTEXITCODE" }
        Move-Item -Force (Join-Path $Target "$name.part") (Join-Path $Target $name)
    }
    Add-Content $log "$(Get-Date -Format s) ok: $($new.Count) new, $(@($remote).Count) on the server"
}
catch {
    Add-Content $log "$(Get-Date -Format s) FAILED: $_"
    exit 1
}
