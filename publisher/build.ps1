$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

if (-not (Test-Path "publish.json")) {
  Copy-Item "publish.json.example" "publish.json"
  Write-Host "Criei publish.json a partir do publish.json.example (host em branco, porta 1935)."
}
$PyExe = "python"
try {
  $candidate = & py -3.14 -c "import sys; print(sys.executable)" 2>$null
  if ($LASTEXITCODE -eq 0 -and $candidate) { $PyExe = "$candidate".Trim() }
} catch { }
if (-not (Test-Path $PyExe) -and $PyExe -ne "python") { $PyExe = "python" }
& $PyExe -c "import sys; print('Python do build:', sys.version.split()[0])"
& $PyExe -m pip install --user -r requirements.txt
$extra = @(
  "--exclude-module", "tkinter",
  "--exclude-module", "PySide6.QtQml",
  "--exclude-module", "PySide6.QtQuick",
  "--exclude-module", "PySide6.QtQuickWidgets",
  "--exclude-module", "PySide6.QtNetwork",
  "--exclude-module", "PySide6.QtSql",
  "--exclude-module", "PySide6.QtSvg",
  "--exclude-module", "PySide6.QtPdf",
  "--exclude-module", "PySide6.QtOpenGL",
  "--exclude-module", "PySide6.QtDBus",
  "--exclude-module", "PySide6.QtTest"
)
if (Test-Path "ffmpeg\LICENSE.txt") {
  $extra += "--add-data"
  $extra += "ffmpeg\LICENSE.txt;."
}
& $PyExe -m PyInstaller --noconfirm --onefile --windowed --name SpartanLive --icon "..\assets\Spartan-Live.ico" --add-data "..\assets\Spartan-Live.ico;." --add-data "..\assets\Spartan-Live-ON.ico;." --add-data "..\assets\cade-a-live.jpeg;." --add-data "..\site\VERSION;." --add-binary "ffmpeg\ffmpeg.exe;." --add-data "publish.json;." @extra --collect-all pyaudiowpatch --collect-all soxr --distpath dist --workpath build spartan_live.py
if ($LASTEXITCODE -ne 0) { throw "PyInstaller falhou." }
& $PyExe stamp_icon.py "dist\SpartanLive.exe" "..\assets\Spartan-Live.ico"
if ($LASTEXITCODE -ne 0) { throw "stamp_icon falhou." }

Write-Host "Pronto: dist\SpartanLive.exe"

# Atualiza o executável usado no PC. Se ele estiver aberto, o Windows trava o
# arquivo; nesse caso encerra SOMENTE o processo SpartanLive e tenta de novo.
$target = "C:\POGRAMAS\SpartanLive.exe"
if (Test-Path (Split-Path $target)) {
  try {
    Copy-Item "dist\SpartanLive.exe" $target -Force
    Write-Host "Atualizado $target"
  } catch {
    Write-Host "SpartanLive esta em uso; encerrando o processo e repetindo a copia..."
    Stop-Process -Name SpartanLive -Force -ErrorAction SilentlyContinue
    $copied = $false
    for ($i = 0; $i -lt 20; $i++) {
      Start-Sleep -Milliseconds 500
      try {
        Copy-Item "dist\SpartanLive.exe" $target -Force
        $copied = $true
        break
      } catch { }
    }
    if (-not $copied) {
      throw "Nao consegui substituir ${target}: o arquivo continua travado."
    }
    Write-Host "Atualizado $target"
  }
}
