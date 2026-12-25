# Hosted runners are administrators. Run the actual host code in a disposable standard
# account and inspect the links it creates, even on runners with Developer Mode enabled.
param([switch]$Prove, [switch]$CheckJunctions)
$ErrorActionPreference = "Stop"

if ($CheckJunctions) {
    if (!$args.Count) { throw "No Antigravity directories to check." }
    foreach ($path in $args) {
        if ((Get-Item -LiteralPath $path -Force).LinkType -ne "Junction") {
            throw "Expected a junction at $path."
        }
    }
    Write-Output "PASS: Windows identified all $($args.Count) shared directories as junctions"
    exit 0
}

if ($Prove) {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = [Security.Principal.WindowsPrincipal]::new($identity)
    if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw "The Antigravity proof must run without administrator rights."
    }
    Write-Output "PASS: running Antigravity account tests as a standard Windows user"
    # Unsealed on purpose (docs/development.md, "The seal"): the proof is of junctions in a standard user's own profile,
    # this throwaway account's on a disposable runner, which holds no sign-in, and it starts no harness.
    $env:USERPROFILE = [Environment]::GetFolderPath("UserProfile")
    $env:HOME = $env:USERPROFILE
    $env:TEMP = $env:TMP = Join-Path $env:HOME "AppData\Local\Temp"
    New-Item -ItemType Directory -Force -Path $env:TEMP | Out-Null
    node node_modules/tsx/dist/cli.mjs --tsconfig tsconfig.scripts.json scripts/test-antigravity-run-directories.ts --standard-user
    exit $LASTEXITCODE
}

if ($env:GITHUB_ACTIONS -ne "true") { throw "This proof runs on disposable CI runners only." }
$name = "agy-" + [guid]::NewGuid().ToString("N").Substring(0, 10)
$password = ConvertTo-SecureString ([guid]::NewGuid().ToString("N") + "aB!4") -AsPlainText -Force
$account = New-LocalUser -Name $name -Password $password
try {
    Add-LocalGroupMember -SID "S-1-5-32-545" -Member $account
    $credential = [pscredential]::new("$env:COMPUTERNAME\$name", $password)
    $out = Join-Path $env:RUNNER_TEMP "$name.out"
    $err = Join-Path $env:RUNNER_TEMP "$name.err"
    $proof = Start-Process -FilePath (Get-Command pwsh).Source -Credential $credential -LoadUserProfile -Wait -PassThru `
        -WorkingDirectory $PWD.Path -ArgumentList "-NoProfile -NonInteractive -File scripts/windows-host/antigravity-accounts.ps1 -Prove" `
        -RedirectStandardOutput $out -RedirectStandardError $err
    Get-Content $out, $err
    if ($proof.ExitCode -ne 0) { throw "Standard account proof failed ($($proof.ExitCode))." }
} finally {
    Remove-LocalUser -SID $account.SID
}
