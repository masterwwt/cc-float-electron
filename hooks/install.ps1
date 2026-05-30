# Install CC Float hooks for Claude Code
# Run: powershell -ExecutionPolicy Bypass -File install.ps1

$ErrorActionPreference = "Stop"
$CLAUDE_DIR = "$env:USERPROFILE\.claude"
$HOOKS_DIR = "$CLAUDE_DIR\hooks"
$SETTINGS_FILE = "$CLAUDE_DIR\settings.local.json"

Write-Host "=== CC Float Hook Installer ===" -ForegroundColor Cyan

# 1. Create directories
if (-not (Test-Path $HOOKS_DIR)) {
    New-Item -ItemType Directory -Path $HOOKS_DIR -Force | Out-Null
    Write-Host "[✓] Created $HOOKS_DIR" -ForegroundColor Green
} else {
    Write-Host "[✓] $HOOKS_DIR exists" -ForegroundColor Green
}

# 2. Copy hook script
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Copy-Item "$scriptDir\state-writer.py" "$HOOKS_DIR\state-writer.py" -Force
Write-Host "[✓] Installed state-writer.py" -ForegroundColor Green

# 3. Check Python
$pythonOk = $false
try {
    $pyVer = python --version 2>&1
    Write-Host "[✓] Python found: $pyVer" -ForegroundColor Green
    $pythonOk = $true
} catch {
    Write-Host "[!] Python not found on PATH. Hook will fail." -ForegroundColor Red
    Write-Host "    Install Python from https://python.org and ensure it's on PATH"
}

# 4. Write auto-launch config for per-terminal support
$configFile = "$CLAUDE_DIR\cc_float_config.json"
$projectDir = (Get-Item (Split-Path -Parent $scriptDir)).FullName
$config = @{
    electron_path = $projectDir
    installed_at  = (Get-Date -Format "yyyy-MM-ddTHH:mm:ssK")
}
$config | ConvertTo-Json -Depth 2 | Set-Content $configFile -Encoding UTF8
Write-Host "[✓] Wrote auto-launch config to $configFile" -ForegroundColor Green

# 5. Merge settings.local.json
if (-not (Test-Path $SETTINGS_FILE)) {
    # Create new settings.local.json from template
    $templateFile = "$scriptDir\settings.template.json"
    if (Test-Path $templateFile) {
        # Replace $HOME placeholder with actual path
        $content = Get-Content $templateFile -Raw -Encoding UTF8
        $content = $content -replace '\$HOME', $env:USERPROFILE
        # Use forward slashes for JSON
        $content = $content -replace '\\\\', '/'
        $content = $content -replace '\\', '/'
        Set-Content $SETTINGS_FILE -Value $content -Encoding UTF8
        Write-Host "[✓] Created $SETTINGS_FILE" -ForegroundColor Green
    }
} else {
    Write-Host "[i] $SETTINGS_FILE already exists. Hook config must be added manually."
    Write-Host "    Copy the hooks section from hooks\settings.template.json"
    Write-Host "    into your existing $SETTINGS_FILE"
    Write-Host "    (Replace `$HOME with your actual home path: $env:USERPROFILE)"
}

Write-Host ""
Write-Host "=== Installation Complete ===" -ForegroundColor Cyan
Write-Host "Restart Claude Code for hooks to take effect."
Write-Host ""
Write-Host "Per-terminal setup (each terminal gets its own octopus):"
Write-Host "  PowerShell: `$env:CC_FLOAT_ID=1; claude"
Write-Host "  CMD:        set CC_FLOAT_ID=1 && claude"
Write-Host "  Bash:       CC_FLOAT_ID=1 claude"
Write-Host "The octopus widget will auto-launch when Claude Code starts."
