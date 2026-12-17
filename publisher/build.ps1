$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

if (-not (Test-Path "publish.json")) {
  Copy-Item "publish.json.example" "publish.json"
  Write-Host "Criei publish.json a partir do publish.json.example (host em branco, porta 1935)."
}
python -m pip install --user -r requirements.txt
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
python -m PyInstaller --noconfirm --onefile --windowed --name SpartanLive --icon "..\assets\Spartan-Live.ico" --add-data "..\assets\Spartan-Live.ico;." --add-data "..\assets\Spartan-Live-ON.ico;." --add-data "..\assets\aguardando-nova-tela.jpg;." --add-binary "ffmpeg\ffmpeg.exe;." --add-data "publish.json;." @extra --collect-all pyaudiowpatch --collect-all soxr --distpath dist --workpath build spartan_live.py
python stamp_icon.py "dist\SpartanLive.exe" "..\assets\Spartan-Live.ico"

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
