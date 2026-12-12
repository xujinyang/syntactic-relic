[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ErrorActionPreference = "Continue"
Write-Output "=== Wave 2 QQ6 Starter Env Check (YCMA Game) ==="
Write-Output ("User      : " + (whoami))
Write-Output ("Node      : " + (node -v))
Write-Output ("npm.cmd   : " + (npm.cmd -v))
Write-Output ("uv        : " + (uv --version))
Write-Output ("Py3.12    : " + (& "C:\Users\wu\.local\bin\python3.12.exe" --version 2>&1))
Write-Output ("Git       : " + (git --version))
$hs = "C:\Users\wu\AppData\Local\ms-playwright\chromium_headless_shell-1254\chrome-headless-shell-win64\chrome-headless-shell.exe"
$ff = "C:\Users\wu\AppData\Local\ms-playwright\ffmpeg-1013\ffmpeg-win64.exe"
Write-Output ("PW Shell  : " + (Test-Path $hs) + " ($hs)")
Write-Output ("PW FFmpeg : " + (Test-Path $ff) + " ($ff)")
if (Get-Command nvidia-smi -ErrorAction SilentlyContinue) {
  Write-Output ("GPU       : " + (nvidia-smi --query-gpu=name,memory.free --format=csv,noheader))
}
Write-Output ("E: FreeGB : " + [math]::Round((Get-PSDrive E).Free / 1GB, 2))