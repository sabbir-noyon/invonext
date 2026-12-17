[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('Start', 'Status', 'Stop', 'Credentials')]
    [string]$Action,
    [ValidateSet('Sample')]
    [string]$Workspace = 'Sample',
    [switch]$WithIntegration
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$cache = Join-Path $root '.npm-cache'
$runtime = Join-Path $cache 'workspace-sample'
$envFile = Join-Path $runtime '.env'
$supervisor = Join-Path $PSScriptRoot 'workspace-process.mjs'
$composeFile = Join-Path $root 'compose.yaml'
$project = 'invonext-p02-sample'
$url = 'http://127.0.0.1:3320'
$ownerEmail = 'daniel.mitchell@whitford-packaging.example.invalid'
$legacyOwnerEmail = 'owner@harbor-supply.example.invalid'
$localSid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$ports = @{ web = 3320; api = 3321; simulator = 3322; postgres = 55432; redis = 56379 }
$roles = @('api', 'web', 'simulator', 'worker')
$originalEnv = @{}

function Assert-PlainPath([string]$Path) {
    if ((Test-Path -LiteralPath $Path) -and
        ((Get-Item -LiteralPath $Path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "A linked workspace path is unsupported: $Path"
    }
}

function Find-Executable([string]$Name, [string]$Preferred) {
    if ($Preferred -and (Test-Path -LiteralPath $Preferred -PathType Leaf)) { return $Preferred }
    return (Get-Command -Name $Name -CommandType Application | Select-Object -First 1).Source
}

function Set-LocalEnv([string]$Name, [AllowNull()][string]$Value) {
    if (!$originalEnv.ContainsKey($Name)) {
        $originalEnv[$Name] = [Environment]::GetEnvironmentVariable($Name, 'Process')
    }
    [Environment]::SetEnvironmentVariable($Name, $Value, 'Process')
}

function New-ProtectedDirectory {
    if (!(Test-Path -LiteralPath $cache)) { [void][IO.Directory]::CreateDirectory($cache) }
    if (!(Test-Path -LiteralPath $runtime)) {
        [void][IO.Directory]::CreateDirectory($runtime)
        $acl = New-Object Security.AccessControl.DirectorySecurity
        $acl.SetAccessRuleProtection($true, $false)
        $rule = [Security.AccessControl.FileSystemAccessRule]::new(
            $localSid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
        $acl.AddAccessRule($rule)
        Set-Acl -LiteralPath $runtime -AclObject $acl
    }
}

function Assert-ProtectedPath([string]$Path) {
    Assert-PlainPath $Path
    $acl = Get-Acl -LiteralPath $Path
    $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
    if ($rules.Count -eq 0 -or @($rules | Where-Object {
        $_.IdentityReference -ne $localSid
    }).Count -ne 0) {
        throw "Only the current Windows user may access the sample configuration: $Path"
    }
}

function Save-Text([string]$Path, [string]$Value) {
    Assert-PlainPath $Path
    $temporary = "$Path.$([Guid]::NewGuid().ToString('N')).tmp"
    [IO.File]::WriteAllText($temporary, $Value, [Text.Encoding]::ASCII)
    if (Test-Path -LiteralPath $Path) {
        [IO.File]::Replace($temporary, $Path, [System.Management.Automation.Language.NullString]::Value)
    }
    else { [IO.File]::Move($temporary, $Path) }
}

function New-Secret {
    $bytes = New-Object byte[] 32
    $random = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $random.GetBytes($bytes) }
    finally { $random.Dispose() }
    return [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}

function Get-SampleEnvironment([string]$PostgresPassword, [string]$RedisPassword, [string]$IntegrationKey, [string]$ConnectorSecret, [string]$OwnerPassword) {
    return [ordered]@{
        INVONEXT_WORKSPACE = $Workspace
        POSTGRES_USER = 'invonext_p02_sample'
        POSTGRES_PASSWORD = $PostgresPassword
        REDIS_PASSWORD = $RedisPassword
        DATABASE_URL = ('postgresql://invonext_p02_sample:{0}@127.0.0.1:55432/invonext_p02' -f $PostgresPassword)
        REDIS_URL = ('redis://:{0}@127.0.0.1:56379/0' -f $RedisPassword)
        API_PORT = '3321'
        APP_ORIGIN = $url
        BULLMQ_PREFIX = $project
        INTEGRATION_KEY = $IntegrationKey
        PARTNER_CONNECTOR_ID = '90dd1364-cc93-44e7-88b9-87cd464f4ecf'
        PARTNER_CONNECTOR_SECRET = $ConnectorSecret
        SAMPLE_OWNER_EMAIL = $ownerEmail
        SAMPLE_OWNER_PASSWORD = $OwnerPassword
    }
}

function Read-SampleEnvironment {
    Assert-ProtectedPath $envFile
    $values = @{}
    foreach ($line in [IO.File]::ReadLines($envFile)) {
        if ($line -cnotmatch '^([A-Z][A-Z0-9_]*)=(.+)$' -or $values.ContainsKey($Matches[1])) {
            throw 'The sample configuration contains an invalid or duplicate entry.'
        }
        $values[$Matches[1]] = $Matches[2]
    }
    foreach ($name in @('POSTGRES_PASSWORD', 'REDIS_PASSWORD', 'INTEGRATION_KEY', 'PARTNER_CONNECTOR_SECRET', 'SAMPLE_OWNER_PASSWORD')) {
        if ($values[$name] -cnotmatch '^[A-Za-z0-9_-]{43}$') {
            throw "The sample configuration has an invalid $name."
        }
    }
    $expected = Get-SampleEnvironment $values.POSTGRES_PASSWORD $values.REDIS_PASSWORD $values.INTEGRATION_KEY $values.PARTNER_CONNECTOR_SECRET $values.SAMPLE_OWNER_PASSWORD
    if ($values.SAMPLE_OWNER_EMAIL -ceq $legacyOwnerEmail) {
        $expected.SAMPLE_OWNER_EMAIL = $legacyOwnerEmail
    }
    if ($values.Count -ne $expected.Count) { throw 'Unexpected sample configuration fields.' }
    foreach ($name in $expected.Keys) {
        if ($values[$name] -cne $expected[$name]) { throw "The sample configuration has an unexpected $name." }
    }
    return $values
}

function Docker([string[]]$Arguments) {
    $result = & $docker @Arguments
    if ($LASTEXITCODE -ne 0) { throw 'Docker Desktop returned an error for the selected workspace.' }
    return $result
}

function Compose([string[]]$Arguments) {
    $options = @('--context', 'desktop-linux', 'compose', '--project-name', $project,
        '--project-directory', $root, '--env-file', $envFile, '--file', $composeFile)
    return Docker ($options + $Arguments)
}

function Has-Engine {
    $ErrorActionPreference = 'Continue'
    $result = & $docker --context desktop-linux info --format '{{.OSType}}' 2>$null
    return $LASTEXITCODE -eq 0 -and $result -eq 'linux'
}

function Get-ServiceIds {
    return @(Docker @('--context', 'desktop-linux', 'ps', '-aq', '--no-trunc', '--filter', "label=com.docker.compose.project=$project"))
}

function Assert-Service([string]$Name, [string]$Id, [string]$ContainerPort, [string]$Destination) {
    $identity = @(((Docker @('--context', 'desktop-linux', 'inspect', $Id)) -join [char]10) | ConvertFrom-Json)[0]
    $mounts = @($identity.Mounts)
    if ($identity.Config.Labels.'com.docker.compose.project' -cne $project -or
        $identity.Config.Labels.'com.docker.compose.service' -cne $Name -or
        $mounts.Count -ne 1 -or $mounts[0].Type -cne 'volume' -or
        $mounts[0].Name -cne "${project}_$Name-data" -or $mounts[0].Destination -cne $Destination) {
        throw "The selected $Name container does not have the expected workspace labels and named volume."
    }
    if ($identity.State.Status -ceq 'running') {
        $binding = Compose @('port', $Name, $ContainerPort)
        if ($binding -cne "127.0.0.1:$($ports[$Name])") {
            throw "Unexpected port binding for $Name."
        }
        return $true
    }
    return $false
}

function Get-ContainerState {
    $result = @{}
    $all = @(Get-ServiceIds)
    $matched = 0
    foreach ($name in @('postgres', 'redis')) {
        $ids = @(Compose @('ps', '--all', '--quiet', $name))
        if ($ids.Count -gt 1) { throw "Multiple containers found for $name." }
        $result[$name] = $false
        if ($ids.Count -eq 1) {
            if ($ids[0] -cnotmatch '^[0-9a-f]{12,64}$' -or
                @($all | Where-Object { $_.StartsWith($ids[0], [StringComparison]::Ordinal) }).Count -ne 1) {
                throw 'Unexpected Compose container identity.'
            }
            $matched++
            if ($name -eq 'postgres') {
                $result[$name] = Assert-Service $name $ids[0] '5432' '/var/lib/postgresql'
            } else {
                $result[$name] = Assert-Service $name $ids[0] '6379' '/data'
            }
        }
    }
    if ($all.Count -ne $matched) { throw 'Unexpected containers belong to the selected Compose project.' }
    return $result
}

function Assert-ComposePlan {
    $config = ((Compose @('config', '--format', 'json')) -join [char]10) | ConvertFrom-Json
    if ($config.name -cne $project -or @($config.services.PSObject.Properties).Count -ne 2 -or
        @($config.volumes.PSObject.Properties).Count -ne 2) {
        throw 'The resolved Compose plan does not identify the sample data services and volumes.'
    }
    $definitions = @{
        postgres = @{ Image = 'postgres:18.7-alpine'; Internal = 5432; Mount = '/var/lib/postgresql' }
        redis = @{ Image = 'redis:8.12.0-alpine'; Internal = 6379; Mount = '/data' }
    }
    foreach ($name in $definitions.Keys) {
        $spec = $definitions[$name]
        $service = $config.services.$name
        $volume = "$name-data"
        $vol = $config.volumes.$volume
        if ($service.image -cne $spec.Image -or @($service.volumes).Count -ne 1 -or @($service.ports).Count -ne 1 -or
            $service.volumes[0].type -cne 'volume' -or $service.volumes[0].source -cne $volume -or
            $service.volumes[0].target -cne $spec.Mount -or
            $vol.name -cne ('{0}_{1}' -f $project, $volume) -or
            $vol.PSObject.Properties['external'] -or $vol.PSObject.Properties['driver_opts'] -or
            $service.ports[0].host_ip -cne '127.0.0.1' -or $service.ports[0].protocol -cne 'tcp' -or
            $service.ports[0].published -ne $ports[$name] -or $service.ports[0].target -ne $spec.Internal) {
            throw "Unexpected data volume, image or port in the resolved Compose plan for $name."
        }
    }
}

function Get-ListenerTable {
    $result = @{}
    foreach ($line in (& netstat.exe -ano -p tcp)) {
        if ($line -match '^\s*TCP\s+(\S+):(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$') {
            $port = [int]$Matches[2]
            if (!$result.ContainsKey($port)) { $result[$port] = @() }
            $result[$port] += [pscustomobject]@{ Address = $Matches[1]; ProcessId = [int]$Matches[3] }
        }
    }
    if ($LASTEXITCODE -ne 0) { throw 'The local TCP listeners could not be inspected.' }
    return $result
}

function Get-RoleProcess([string]$Role) {
    $path = Join-Path $runtime "$Role.run"
    Assert-PlainPath $path
    if (!(Test-Path -LiteralPath $path)) { return $null }
    $id = [IO.File]::ReadAllText($path).Trim()
    if ($id -cnotmatch '^[a-f0-9]{32}$') { throw "Unexpected ownership state for $Role." }
    $expected = [Regex]::Escape($supervisor) + '"?\s+' + [Regex]::Escape($Role) + '\s+' + $id + '\s*$'
    $items = @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object {
        $_.CommandLine -and $_.CommandLine -match $expected
    })
    if ($items.Count -gt 1) { throw "Multiple native processes claim the $Role identity." }
    if ($items.Count -eq 1) {
        return [pscustomobject]@{ ProcessId = $items[0].ProcessId; RunId = $id }
    }
    return $null
}

function Assert-PortOwners([hashtable]$Containers) {
    $listeners = Get-ListenerTable
    foreach ($role in @('api', 'web', 'simulator')) {
        $found = @($listeners[$ports[$role]] | Where-Object { $_ })
        if ($found.Count -eq 0) { continue }
        $owner = Get-RoleProcess $role
        if (!$owner -or @($found | Where-Object {
            $_.Address -ne '127.0.0.1' -or $_.ProcessId -ne $owner.ProcessId
        }).Count -ne 0) {
            throw "Port $($ports[$role]) is already used by a listener outside the selected workspace."
        }
    }
    foreach ($name in @('postgres', 'redis')) {
        if (!$Containers[$name] -and $listeners.ContainsKey($ports[$name])) {
            throw "Port $($ports[$name]) is already used by a listener outside the selected workspace."
        }
    }
}

function Assert-Resources {
    $system = Get-CimInstance Win32_OperatingSystem
    $freeMiB = [int][Math]::Floor($system.FreePhysicalMemory / 1024)
    $systemDrive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($env:SystemRoot))
    $workspaceDrive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($root))
    if ($freeMiB -lt 640 -or $systemDrive.AvailableFreeSpace -lt 2GB -or $workspaceDrive.AvailableFreeSpace -lt 2GB) {
        throw "Sample startup requires at least 640 MiB available RAM and 2 GiB free on the system and workspace drives. RAM currently available: $freeMiB MiB."
    }
    Write-Host "Resources checked. $freeMiB MiB of physical memory available."
}

function Assert-Build {
    $pairs = @(
        @{ Files = @('apps/api/dist/main.js', 'apps/api/dist/sample-workspace.js', 'apps/api/dist/worker.js', 'apps/api/dist/partner-simulator.js'); Source = @('apps/api/src', 'apps/api/prisma', 'apps/api/package.json', 'apps/api/tsconfig.json', 'apps/api/tsconfig.build.json', 'package-lock.json') },
        @{ Files = @('apps/web/.next/BUILD_ID'); Source = @('apps/web/app', 'apps/web/public', 'apps/web/package.json', 'apps/web/next.config.ts', 'apps/web/tsconfig.json', 'package-lock.json') }
    )
    foreach ($pair in $pairs) {
        $newest = @($pair.Source | ForEach-Object {
            $source = Join-Path $root $_
            if (Test-Path -LiteralPath $source -PathType Container) {
                Get-ChildItem -LiteralPath $source -File -Recurse | Select-Object -ExpandProperty LastWriteTimeUtc
            } elseif (Test-Path -LiteralPath $source -PathType Leaf) { (Get-Item -LiteralPath $source).LastWriteTimeUtc }
        } | Sort-Object -Descending | Select-Object -First 1)
        foreach ($file in $pair.Files) {
            $target = Join-Path $root $file
            if (!(Test-Path -LiteralPath $target -PathType Leaf) -or
                (Get-Item -LiteralPath $target).LastWriteTimeUtc -lt $newest[0]) {
                throw "The production build is missing or stale ($file). Stop the workspace and run npm.cmd run db:generate and npm.cmd run build from the repository root after installing the locked dependencies."
            }
        }
    }
    $manifest = Get-Content -LiteralPath (Join-Path $root 'apps/web/.next/routes-manifest.json') -Raw | ConvertFrom-Json
    $rewrites = @($manifest.rewrites.afterFiles)
    if (@($manifest.rewrites.beforeFiles).Count -ne 0 -or @($manifest.rewrites.fallback).Count -ne 0 -or
        $rewrites.Count -ne 1 -or $rewrites[0].source -cne '/api/v1/:path*' -or
        $rewrites[0].destination -cne 'http://127.0.0.1:3321/api/v1/:path*') {
        throw 'Rebuild the portal for the approved loopback API before starting the sample workspace.'
    }
    $runningEntries = @{
        api = 'apps/api/dist/main.js'
        worker = 'apps/api/dist/worker.js'
        simulator = 'apps/api/dist/partner-simulator.js'
        web = 'apps/web/.next/BUILD_ID'
    }
    foreach ($role in $roles) {
        if ((Get-RoleProcess $role) -and
            (Get-Item -LiteralPath (Join-Path $root $runningEntries[$role])).LastWriteTimeUtc -gt
            (Get-Item -LiteralPath (Join-Path $runtime "$role.run")).LastWriteTimeUtc) {
            throw "The $role build changed while the process was running. Stop and start the sample workspace to use the new build."
        }
    }
}

function Run-Node([string[]]$Arguments) {
    & $node @Arguments
    if ($LASTEXITCODE -ne 0) { throw 'The selected workspace command failed. Review its output before resuming.' }
}

function Start-Role([string]$Role) {
    $owner = Get-RoleProcess $Role
    if ($owner) { return Get-Process -Id $owner.ProcessId }
    $id = [Guid]::NewGuid().ToString('N')
    Save-Text (Join-Path $runtime "$Role.run") $id
    $spawn = @{
        FilePath = $node
        ArgumentList = @(('--env-file="{0}"' -f $envFile), ('"{0}"' -f $supervisor), $Role, $id)
        WorkingDirectory = $root
        WindowStyle = 'Hidden'
        RedirectStandardOutput = (Join-Path $runtime "$Role.log")
        RedirectStandardError = (Join-Path $runtime "$Role-error.log")
    }
    Assert-PlainPath $spawn.RedirectStandardOutput
    Assert-PlainPath $spawn.RedirectStandardError
    return Start-Process @spawn -PassThru
}

function Stop-Role([string]$Role) {
    $owner = Get-RoleProcess $Role
    if (!$owner) { return }
    $signal = Join-Path $runtime "stop-$Role-$($owner.RunId)"
    Save-Text $signal 'stop'
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    while ((Get-RoleProcess $Role) -and [DateTime]::UtcNow -lt $deadline) {
        Start-Sleep -Milliseconds 300
    }
    if (Get-RoleProcess $Role) { throw "Graceful shutdown of $Role has not completed. Dependent services are retained for recovery." }
    Remove-Item -LiteralPath $signal
}

function Get-HttpStatus([string]$Url) {
    try { return [int](Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 2).StatusCode }
    catch [Net.WebException] {
        if ($_.Exception.Response -is [Net.HttpWebResponse]) {
            return [int]$_.Exception.Response.StatusCode
        }
        return 0
    }
}

function Test-Listener([string]$Role, [int]$ProcessId) {
    $found = @((Get-ListenerTable)[$ports[$Role]] | Where-Object { $_ })
    return $found.Count -eq 1 -and $found[0].Address -eq '127.0.0.1' -and $found[0].ProcessId -eq $ProcessId
}

function Wait-Role([string]$Role, [Diagnostics.Process]$Process, [string]$Endpoint) {
    # On a cold Windows start, the process can take longer to bind than the HTTP dependency checks need.
    $boot = [Diagnostics.Stopwatch]::StartNew()
    $readiness = $null
    $status = 0
    $recovery = "Inspect the $Role logs in $runtime and run Status after Start exits."
    Write-Host "Waiting for the $Role loopback listener."
    do {
        if ($Process.HasExited) { throw "$Role exited during startup (exit code $($Process.ExitCode)). $recovery" }
        if (Test-Listener $Role $Process.Id) {
            if (!$Endpoint) { return }
            if (!$readiness) {
                Write-Host "$Role is listening. Waiting for HTTP readiness."
                $readiness = [Diagnostics.Stopwatch]::StartNew()
            }
            $status = Get-HttpStatus $Endpoint
            if ($status -eq 200) { return }
        }
        else { $status = 0 }
        if (!$readiness -and $boot.Elapsed.TotalSeconds -ge 90) {
            throw "$Role did not open its owned loopback listener within 90 seconds. $recovery"
        }
        if ($readiness -and $readiness.Elapsed.TotalSeconds -ge 35) {
            $result = if ($status) { "last HTTP status $status" } else { 'no HTTP response' }
            throw "$Role did not become HTTP ready within 35 seconds of listening ($result). $recovery"
        }
        Start-Sleep -Milliseconds 400
    } while ($true)
}

function Show-Status {
    Write-Host "Workspace $Workspace ($project). Local address $url."
    if (Has-Engine) {
        $state = Get-ContainerState
        foreach ($name in @('postgres', 'redis')) {
            $serviceStatus = if ($state[$name]) {
                $id = Compose @('ps', '--quiet', $name)
                Docker @('--context', 'desktop-linux', 'inspect', '--format', '{{.State.Health.Status}}', $id)
            } else { 'stopped' }
            Write-Host "$name $serviceStatus"
        }
    } else { Write-Host 'Docker Desktop Linux engine is stopped or unavailable.' }
    foreach ($role in $roles) {
        $owner = Get-RoleProcess $role
        if (!$owner) { Write-Host "$role stopped"; continue }
        $state = if ($role -eq 'worker') { 'process owned; see the startup queue check and worker log' }
        elseif (!(Test-Listener $role $owner.ProcessId)) { 'starting or missing its loopback listener' }
        elseif ($role -eq 'simulator') { 'loopback listener ready' }
        else {
            $endpoint = if ($role -eq 'api') { 'http://127.0.0.1:3321/api/v1/health/ready' } else { "$url/api/v1/health/ready" }
            $status = Get-HttpStatus $endpoint
            if ($status -eq 200) { 'HTTP ready' }
            elseif ($status) { "HTTP readiness failed ($status)" }
            else { 'no HTTP readiness response' }
        }
        Write-Host "$role PID $($owner.ProcessId), $state."
    }
}

if ($WithIntegration -and $Action -ne 'Start') { throw '-WithIntegration applies only to Start.' }
if ((Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).name -cne 'invonext' -or
    !(Test-Path -LiteralPath $composeFile -PathType Leaf)) {
    throw 'The launcher must be run from an InvoNext workspace.'
}

Assert-PlainPath $cache
Assert-PlainPath $runtime
if ($Action -ne 'Start' -and !(Test-Path -LiteralPath $runtime)) {
    Write-Host 'The sample workspace has not been initialized.'
    return
}
if ($Action -eq 'Start') { New-ProtectedDirectory }
Assert-ProtectedPath $runtime

$lockPath = Join-Path $runtime 'workspace.lock'
Assert-PlainPath $lockPath
try { $lock = [IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None') }
catch [IO.IOException] {
    $code = $_.Exception.GetBaseException().HResult -band 0xffff
    if ($code -notin @(32, 33)) { throw }
    [Console]::Error.WriteLine("The $Workspace workspace is busy. Wait for the other workspace command to finish, then retry $Action.")
    exit 1
}
try {
    if ($Action -eq 'Credentials') {
        if (!(Test-Path -LiteralPath $envFile -PathType Leaf)) { throw 'Start the sample workspace first.' }
        $values = Read-SampleEnvironment
        Write-Host "Sign in as $($values.SAMPLE_OWNER_EMAIL). Open $envFile privately and read SAMPLE_OWNER_PASSWORD."
        return
    }

    $preferredDocker = if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'Programs\DockerDesktop\resources\bin\docker.exe' } else { '' }
    $docker = Find-Executable 'docker.exe' $preferredDocker
    foreach ($key in @('DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH',
            'COMPOSE_PROFILES', 'COMPOSE_REMOVE_ORPHANS', 'COMPOSE_ENV_FILES', 'COMPOSE_DISABLE_ENV_FILE')) {
        Set-LocalEnv $key $null
    }
    $context = Docker @('context', 'inspect', 'desktop-linux', '--format', '{{.Endpoints.docker.Host}}')
    if ($context -cne 'npipe:////./pipe/dockerDesktopLinuxEngine') { throw 'The expected local Docker Desktop Linux context is unavailable.' }

    if (Test-Path -LiteralPath $envFile -PathType Leaf) {
        $values = Read-SampleEnvironment
        if ($Action -eq 'Start' -and $values.SAMPLE_OWNER_EMAIL -ceq $legacyOwnerEmail) {
            throw 'The existing sample workspace requires its protected identity update before Start. Retain its configuration and volumes.'
        }
        if ($Action -ne 'Start') {
            foreach ($key in @('POSTGRES_USER', 'POSTGRES_PASSWORD', 'REDIS_PASSWORD')) { Set-LocalEnv $key $values[$key] }
        }
    }
    if ($Action -eq 'Stop') {
        foreach ($role in @('worker', 'simulator', 'web', 'api')) { Stop-Role $role }
        if ((Has-Engine) -and @(Get-ServiceIds).Count -gt 0) {
            if (!(Test-Path -LiteralPath $envFile -PathType Leaf)) { throw 'Sample configuration is missing. Container identities cannot be reconciled.' }
            $null = Get-ContainerState
            $null = Compose @('stop', '--timeout', '45', 'postgres', 'redis')
            $after = Get-ContainerState
            if ($after.postgres -or $after.redis) { throw 'The selected Compose services did not stop.' }
        }
        Write-Host "Workspace $Workspace stopped. Persistent volumes retained. Docker Desktop lifecycle is independent."
        return
    }
    if ($Action -eq 'Status') {
        if ((Has-Engine) -and @(Get-ServiceIds).Count -gt 0 -and !(Test-Path -LiteralPath $envFile -PathType Leaf)) {
            throw 'Sample containers exist without their configuration.'
        }
        if (Test-Path -LiteralPath $envFile -PathType Leaf) { Show-Status }
        else { Write-Host 'The sample workspace has not been initialized.' }
        return
    }

    $pinned = (Get-Content -LiteralPath (Join-Path $root '.nvmrc') -Raw).Trim()
    $preferredNode = if ($env:NVM_HOME) { Join-Path $env:NVM_HOME "installs\v$pinned\node.exe" } else { '' }
    $node = Find-Executable 'node.exe' $preferredNode
    foreach ($key in @('NODE_OPTIONS', 'INVONEXT_API_ORIGIN', 'PARTNER_ACK_RESPONSES', 'PARTNER_ACK_RETRY_AFTER',
            'PROVISION_EMAIL', 'PROVISION_PASSWORD', 'PRISMA_SCHEMA_ENGINE_BINARY')) { Set-LocalEnv $key $null }
    Set-LocalEnv 'Path' "$([IO.Path]::GetDirectoryName($node));$([IO.Path]::GetDirectoryName($docker));$env:Path"
    $nodeVersion = & $node --version
    if ($LASTEXITCODE -ne 0 -or $nodeVersion -cne "v$pinned") { throw "Use Node.js $pinned for InvoNext." }
    Assert-Build
    Assert-Resources
    if (!(Has-Engine)) {
        Assert-PortOwners @{ postgres = $false; redis = $false }
        $null = Docker @('desktop', 'start', '--timeout', '90')
        if (!(Has-Engine)) { throw 'Docker Desktop Linux engine did not become available.' }
    }

    if (!(Test-Path -LiteralPath $envFile -PathType Leaf)) {
        $known = @(('{0}_postgres-data' -f $project), ('{0}_redis-data' -f $project))
        $volumes = @(Docker @('--context', 'desktop-linux', 'volume', 'ls', '--format', '{{.Name}}') |
            Where-Object { $_ -cin $known })
        if (@(Get-ServiceIds).Count -gt 0 -or $volumes.Count -gt 0) {
            throw 'Sample containers or volumes already exist. Recover their original configuration before starting.'
        }
        $values = Get-SampleEnvironment (New-Secret) (New-Secret) (New-Secret) (New-Secret) (New-Secret)
        $lines = @($values.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" })
        Save-Text $envFile (($lines -join [char]10) + [char]10)
        $values = Read-SampleEnvironment
    }

    foreach ($key in $values.Keys) { Set-LocalEnv $key $values[$key] }
    $selected = Get-ContainerState
    Assert-PortOwners $selected
    Assert-ComposePlan
    $null = Compose @('up', '-d', '--wait', '--wait-timeout', '90', '--no-recreate', 'postgres', 'redis')
    $selected = Get-ContainerState
    if (!$selected.postgres -or !$selected.redis) { throw 'The selected data services are unavailable.' }
    $database = Compose @('exec', '-T', 'postgres', 'psql', '-X', '-A', '-t', '-w', '-v', 'ON_ERROR_STOP=1',
        '-U', 'invonext_p02_sample', '-d', 'invonext_p02', '-c', 'SELECT current_database(), current_user')
    if ($database -cne 'invonext_p02|invonext_p02_sample') { throw 'Unexpected PostgreSQL identity.' }

    Set-LocalEnv 'NEXT_TELEMETRY_DISABLED' '1'
    $peerState = Join-Path $runtime 'partner-receipts.json'
    Assert-PlainPath $peerState
    Set-LocalEnv 'PARTNER_ACK_STATE_FILE' $peerState
    $engine = Join-Path $root 'node_modules\@prisma\engines\schema-engine-windows.exe'
    if (Test-Path -LiteralPath $engine -PathType Leaf) { Set-LocalEnv 'PRISMA_SCHEMA_ENGINE_BINARY' $engine }
    if (!(Get-RoleProcess 'api') -and !(Get-RoleProcess 'worker')) {
        Push-Location (Join-Path $root 'apps\api')
        try { Run-Node @((Join-Path $root 'node_modules\prisma\build\index.js'), 'migrate', 'deploy', '--config', 'prisma.config.ts') }
        finally { Pop-Location }
        Run-Node @("--env-file=$envFile", (Join-Path $root 'apps\api\dist\sample-workspace.js'))
    }
    $api = Start-Role 'api'
    Wait-Role 'api' $api 'http://127.0.0.1:3321/api/v1/health/ready'
    $web = Start-Role 'web'
    Wait-Role 'web' $web "$url/api/v1/health/ready"
    if ($WithIntegration) {
        $simulator = Start-Role 'simulator'
        Wait-Role 'simulator' $simulator ''
        $null = Start-Role 'worker'
        Run-Node @("--env-file=$envFile", (Join-Path $root 'apps\api\dist\smoke-queue.js'))
    }
    Show-Status
    Write-Host "Open $url/sign-in. Account: $ownerEmail"
    Write-Host 'Use -Action Credentials to locate the protected passphrase.'
}
finally {
    foreach ($name in $originalEnv.Keys) {
        [Environment]::SetEnvironmentVariable($name, $originalEnv[$name], 'Process')
    }
    $lock.Dispose()
}
