# -*- coding: utf-8 -*-
"""Captura a tela e publica em Full HD no Spartan Live."""

import base64
import ctypes
import ipaddress
from ctypes import wintypes
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import winreg
from urllib.parse import quote

from PySide6.QtCore import Qt, QTimer, QRectF, QPoint, QEvent, QObject, QSize, Signal, QUrl
from PySide6.QtGui import QPainter, QColor, QPen, QFont, QFontMetrics, QPainterPath, QIcon, QCursor, QImage, QPixmap, QDesktopServices
from PySide6.QtWidgets import (
    QApplication, QWidget, QVBoxLayout, QHBoxLayout, QGridLayout,
    QLabel, QLineEdit, QCheckBox, QScrollArea, QFrame, QMessageBox, QPushButton,
    QSizePolicy, QDialog, QListWidget, QListWidgetItem, QFileDialog,
)

import numpy as np
import soxr

try:
    import pyaudiowpatch as pyaudio
except ImportError:
    pyaudio = None


def app_dir():
    if getattr(sys, "frozen", False):
        return os.path.dirname(sys.executable)
    return os.path.dirname(os.path.abspath(__file__))


def bundle_dir():
    packed = getattr(sys, "_MEIPASS", "")
    if packed and os.path.isdir(packed):
        return packed
    return os.path.dirname(os.path.abspath(__file__))


def existing_file(*names):
    folders = [
        app_dir(),
        bundle_dir(),
        os.path.join(os.path.dirname(os.path.abspath(__file__)), "ffmpeg"),
        os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "assets")),
    ]
    for folder in folders:
        for name in names:
            path = os.path.join(folder, name)
            if os.path.isfile(path):
                return path
    return ""


RUN_KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"
RUN_NAME = "SpartanLive"


def startup_command(exe):
    return f'"{exe}"'


def apply_startup(enabled, exe, store):
    if enabled:
        store[RUN_NAME] = startup_command(exe)
    else:
        store.pop(RUN_NAME, None)
    return store


def read_startup_enabled():
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_KEY, 0, winreg.KEY_READ) as key:
            winreg.QueryValueEx(key, RUN_NAME)
            return True
    except OSError:
        return False


def write_startup(enabled):
    if getattr(sys, "frozen", False):
        command = startup_command(sys.executable)
    else:
        command = f'"{sys.executable}" "{os.path.abspath(sys.argv[0])}"'
    try:
        with winreg.CreateKeyEx(winreg.HKEY_CURRENT_USER, RUN_KEY, 0, winreg.KEY_SET_VALUE) as key:
            if enabled:
                winreg.SetValueEx(key, RUN_NAME, 0, winreg.REG_SZ, command)
            else:
                try:
                    winreg.DeleteValue(key, RUN_NAME)
                except OSError:
                    pass
    except OSError:
        return False
    return True


def settings_path():
    root = os.environ.get("APPDATA") or os.path.expanduser("~")
    folder = os.path.join(root, "SpartanLive")
    os.makedirs(folder, exist_ok=True)
    return os.path.join(folder, "config.json")


# A senha da conta fica no config.json criptografada pelo DPAPI do Windows: só
# este usuário deste PC abre. Copiar o arquivo para outro PC não revela nada.
SECRET_PREFIX = "dpapi:v1:"
SECRET_ENTROPY = b"SpartanLive/config/v1"
CRYPTPROTECT_UI_FORBIDDEN = 0x1


class _DATA_BLOB(ctypes.Structure):
    _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_byte))]


def _data_blob(data):
    raw = bytes(data)
    buffer = ctypes.create_string_buffer(raw, len(raw))
    return _DATA_BLOB(len(raw), ctypes.cast(buffer, ctypes.POINTER(ctypes.c_byte)))


def _blob_bytes(blob):
    if not blob.cbData or not blob.pbData:
        return b""
    return ctypes.string_at(blob.pbData, blob.cbData)


def _crypt32():
    library = ctypes.WinDLL("crypt32", use_last_error=True)
    library.CryptProtectData.restype = wintypes.BOOL
    library.CryptUnprotectData.restype = wintypes.BOOL
    return library


def _kernel32():
    library = ctypes.WinDLL("kernel32", use_last_error=True)
    library.LocalFree.argtypes = [ctypes.c_void_p]
    library.LocalFree.restype = ctypes.c_void_p
    return library


def protect_secret(text):
    """Criptografa a senha que vai para o config.json.

    Devolve "" quando não dá para criptografar: nunca cai para texto puro.
    """
    secret = str(text or "")
    if not secret:
        return ""
    try:
        crypt32 = _crypt32()
        kernel32 = _kernel32()
        data_in = _data_blob(secret.encode("utf-8"))
        entropy = _data_blob(SECRET_ENTROPY)
        data_out = _DATA_BLOB()
        ok = crypt32.CryptProtectData(
            ctypes.byref(data_in), "Spartan Live", ctypes.byref(entropy),
            None, None, CRYPTPROTECT_UI_FORBIDDEN, ctypes.byref(data_out),
        )
        if not ok or not data_out.pbData:
            return ""
        try:
            return SECRET_PREFIX + base64.b64encode(_blob_bytes(data_out)).decode("ascii")
        finally:
            kernel32.LocalFree(ctypes.cast(data_out.pbData, ctypes.c_void_p))
    except Exception:
        return ""


def unprotect_secret(stored):
    """Devolve a senha guardada. Outro PC, outro usuário do Windows ou blob ruim: ""."""
    text = str(stored or "")
    if not text.startswith(SECRET_PREFIX):
        return ""
    try:
        raw = base64.b64decode(text[len(SECRET_PREFIX):], validate=True)
    except Exception:
        return ""
    if not raw:
        return ""
    try:
        crypt32 = _crypt32()
        kernel32 = _kernel32()
        data_in = _data_blob(raw)
        entropy = _data_blob(SECRET_ENTROPY)
        data_out = _DATA_BLOB()
        ok = crypt32.CryptUnprotectData(
            ctypes.byref(data_in), None, ctypes.byref(entropy),
            None, None, CRYPTPROTECT_UI_FORBIDDEN, ctypes.byref(data_out),
        )
        if not ok or not data_out.pbData:
            return ""
        try:
            return _blob_bytes(data_out).decode("utf-8", "replace")
        finally:
            kernel32.LocalFree(ctypes.cast(data_out.pbData, ctypes.c_void_p))
    except Exception:
        return ""


def stored_secret(settings):
    """Senha do config.json. Devolve (senha, precisa_regravar).

    O formato antigo guardava "password" em texto puro: a senha volta marcada
    para regravar, e quem chama grava já criptografada e apaga o texto.
    """
    data = settings if isinstance(settings, dict) else {}
    plain = str(data.get("password") or "")
    stored = str(data.get("password_enc") or "")
    if stored:
        secret = unprotect_secret(stored)
        if secret:
            return secret, bool(plain)
    if plain:
        return plain, True
    return "", bool(stored)


_LOG_LOCK = threading.Lock()
_log_pruned = False


def log_path():
    return os.path.join(os.path.dirname(settings_path()), "spartan.log")


def prune_log_text(text, now, keep_days=30):
    limit = now - keep_days * 86400
    kept = []
    for line in str(text).splitlines():
        try:
            stamp = time.mktime(time.strptime(line[:19], "%Y-%m-%dT%H:%M:%S"))
        except (ValueError, OverflowError):
            continue
        if stamp >= limit:
            kept.append(line)
    if not kept:
        return ""
    return "\n".join(kept) + "\n"


LOG_LINE_MAX = 700


def log_event(message):
    global _log_pruned
    text = " ".join(str(message).split())[:LOG_LINE_MAX]
    if not text:
        return
    path = log_path()
    line = time.strftime("%Y-%m-%dT%H:%M:%S") + " " + text + "\n"
    try:
        with _LOG_LOCK:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            if os.path.isfile(path) and (not _log_pruned or os.path.getsize(path) > 300000):
                with open(path, "r", encoding="utf-8", errors="replace") as handle:
                    blob = prune_log_text(handle.read(), time.time())
                with open(path, "w", encoding="utf-8") as handle:
                    handle.write(blob)
                _log_pruned = True
            with open(path, "a", encoding="utf-8") as handle:
                handle.write(line)
    except OSError:
        return


def looks_like_ip(host):
    text = str(host or "").strip()
    if text.startswith("[") and text.endswith("]"):
        return True
    parts = text.split(".")
    if len(parts) != 4:
        return False
    for part in parts:
        if not part.isdigit() or not 0 <= int(part) <= 255:
            return False
    return True


def is_private_host(host):
    text = clean_host(host, "").strip("[]").lower()
    if not text:
        return False
    if text == "localhost" or text.endswith(".local") or text.endswith(".lan"):
        return True
    try:
        ip = ipaddress.ip_address(text)
        return ip.is_private or ip.is_loopback or ip.is_link_local
    except ValueError:
        return False


def site_targets(host, path):
    text = clean_host(host, "")
    if not text:
        return []
    # Nunca manda senha por HTTP para um host público. IP privado/LAN usa o
    # endereço direto; domínio público exige HTTPS.
    if looks_like_ip(text) and not is_private_host(text):
        return []
    if looks_like_ip(text) or is_private_host(text):
        return [f"http://{text}:8097{path}"]
    return [f"https://{text}{path}"]


def notify_targets(host, action):
    if action not in ("stop", "claim", "switch", "thumb", "viewers", "share", "login"):
        return []
    return site_targets(host, f"/api/{action}")


def app_version():
    candidates = [
        os.path.join(bundle_dir(), "VERSION"),
        existing_file("VERSION"),
        os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "site", "VERSION")),
    ]
    for path in candidates:
        try:
            with open(path, "r", encoding="utf-8") as handle:
                version = handle.read().strip()
            if re.fullmatch(r"\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?", version):
                return version
        except OSError:
            continue
    return "0.0.0"


def version_tuple(value):
    match = re.match(r"^\s*v?(\d+)\.(\d+)\.(\d+)", str(value or ""))
    if not match:
        return None
    return tuple(int(part) for part in match.groups())


def is_newer_version(candidate, current):
    newer = version_tuple(candidate)
    older = version_tuple(current)
    if newer is None or older is None:
        return False
    return newer > older


def fetch_site_version(host):
    for url in site_targets(host, "/api/version"):
        request = urllib.request.Request(
            url,
            headers={"Accept": "application/json", "User-Agent": f"SpartanLive/{app_version()}"},
            method="GET",
        )
        try:
            with urllib.request.urlopen(request, timeout=3) as response:
                payload = json.loads(response.read().decode("utf-8", "replace"))
            version = str((payload or {}).get("version") or "").strip()
            if version_tuple(version):
                return version
        except Exception:
            continue
    return ""


def notify_publisher(host, nick, user, password, action, extra=None, room=""):
    """Avisa o site. Devolve "ok", "auth" (conta recusada), "net" ou "" (nada a fazer)."""
    targets = notify_targets(host, action)
    if not targets or not nick or not user or not password:
        return ""
    payload = {"name": nick, "user": user, "password": password}
    if room:
        payload["room"] = room
    if isinstance(extra, dict):
        payload.update(extra)
    body = json.dumps(payload).encode("utf-8")
    last_error = "falhou"
    refused = False
    for url in targets:
        request = urllib.request.Request(
            url,
            data=body,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=4) as response:
                response.read()
            log_event(f"{action} aceito apelido={nick}")
            return "ok"
        except urllib.error.HTTPError as error:
            # 401/403 é a conta: senha errada, conta sem senha ou apelido de outra pessoa.
            if error.code in (401, 403):
                refused = True
            last_error = f"{type(error).__name__} {error.code}"
        except Exception as error:
            last_error = type(error).__name__
    log_event(f"{action} falhou apelido={nick} {last_error}")
    return "auth" if refused else "net"


def notify_stopped(host, nick, user, password, room=""):
    notify_publisher(host, nick, user, password, "stop", room=room)


def login_account(host, user, password):
    """Confere a conta no site. Devolve (estado, papel, troca_senha).

    estado: "ok" entrou, "auth" conta ou senha não conferem, "wait" tentativas
    demais (429 do site) e "net" não cheguei no servidor. Só "ok" esconde o
    formulário: recusa, 429 e falta de rede mantêm apelido e senha à mostra.
    """
    targets = notify_targets(host, "login")
    if not targets or not user or not password:
        return "net", "", False
    body = json.dumps({"user": str(user), "password": str(password)}).encode("utf-8")
    for url in targets:
        request = urllib.request.Request(
            url,
            data=body,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=4) as response:
                reply = response.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as error:
            log_event(f"login recusado apelido={user} http={error.code}")
            if error.code in (401, 403):
                return "auth", "", False
            if error.code == 429:
                return "wait", "", False
            continue
        except Exception as error:
            log_event(f"login falhou apelido={user} {type(error).__name__}")
            continue
        try:
            data = json.loads(reply)
        except ValueError:
            data = {}
        if not isinstance(data, dict):
            data = {}
        log_event(f"login aceito apelido={user}")
        return "ok", str(data.get("role") or ""), bool(data.get("mustChange"))
    return "net", "", False


def clean_room_list(raw):
    out = []
    if not isinstance(raw, list):
        return out
    for item in raw:
        if not isinstance(item, dict):
            continue
        rid = str(item.get("id") or "").strip().lower()
        slug = str(item.get("slug") or "").strip().lower()
        name = str(item.get("name") or "").strip()
        if not rid or not name:
            continue
        out.append({"id": rid, "slug": slug, "name": name, "url": str(item.get("url") or "")})
    return out


def login_account_full(host, user, password):
    """Login com a lista de salas e o endereço de RTMPS devolvido pelo site."""
    targets = notify_targets(host, "login")
    if not targets or not user or not password:
        return {"state": "net"}
    body = json.dumps({"user": str(user), "password": str(password)}).encode("utf-8")
    for url in targets:
        request = urllib.request.Request(
            url,
            data=body,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=4) as response:
                reply = response.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as error:
            log_event(f"login recusado apelido={user} http={error.code}")
            if error.code in (401, 403):
                return {"state": "auth"}
            if error.code == 429:
                return {"state": "wait"}
            continue
        except Exception as error:
            log_event(f"login falhou apelido={user} {type(error).__name__}")
            continue
        try:
            data = json.loads(reply)
        except ValueError:
            data = {}
        if not isinstance(data, dict):
            data = {}
        log_event(f"login aceito apelido={user} salas={len(data.get('rooms') or [])}")
        return {
            "state": "ok",
            "role": str(data.get("role") or ""),
            "mustChange": bool(data.get("mustChange")),
            "rooms": clean_room_list(data.get("rooms")),
            "rtmpsHost": str(data.get("rtmpsHost") or "").strip(),
            "rtmpsPort": int(data.get("rtmpsPort") or 1936),
        }
    return {"state": "net"}


def fetch_publish_token(host, user, password, room=""):
    targets = site_targets(host, "/api/publisher/publish-token")
    if not targets or not user or not password:
        return {}
    data = {"user": str(user), "password": str(password)}
    if room:
        data["room"] = str(room)
    body = json.dumps(data).encode("utf-8")
    for url in targets:
        request = urllib.request.Request(
            url,
            data=body,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=4) as response:
                answer = json.loads(response.read().decode("utf-8", "replace"))
            if isinstance(answer, dict) and answer.get("token"):
                log_event("token de publicacao recebido")
                return answer
        except urllib.error.HTTPError as error:
            log_event(f"token de publicacao recusado http={error.code}")
            if error.code in (401, 403):
                return {"error": "denied"}
            continue
        except Exception as error:
            log_event(f"token de publicacao falhou {type(error).__name__}")
            continue
    return {}


def grab_thumb(ffmpeg, monitor):
    folder = tempfile.mkdtemp(prefix="spartan-thumb-")
    target = os.path.join(folder, "frame.jpg")
    if monitor.get("kind") == "window" and int(monitor.get("hwnd") or 0) > 0:
        try:
            user32 = ctypes.windll.user32
            gdi32 = ctypes.windll.gdi32
            hwnd = int(monitor["hwnd"])

            class RECT(ctypes.Structure):
                _fields_ = [("left", ctypes.c_long), ("top", ctypes.c_long), ("right", ctypes.c_long), ("bottom", ctypes.c_long)]

            crect = RECT()
            user32.GetClientRect(hwnd, ctypes.byref(crect))
            cw = max(2, (int(crect.right - crect.left)) & ~1)
            ch = max(2, (int(crect.bottom - crect.top)) & ~1)
            flags = 3
            if cw <= 16 or ch <= 16:
                wrect = RECT()
                user32.GetWindowRect(hwnd, ctypes.byref(wrect))
                cw = max(2, (int(wrect.right - wrect.left)) & ~1)
                ch = max(2, (int(wrect.bottom - wrect.top)) & ~1)
                flags = 2
            if cw > 16 and ch > 16 and user32.IsWindow(hwnd) and not user32.IsIconic(hwnd):
                screen_dc = user32.GetDC(None)
                mem_dc = gdi32.CreateCompatibleDC(screen_dc)
                bmi = _BITMAPINFOHEADER()
                bmi.biSize = ctypes.sizeof(_BITMAPINFOHEADER)
                bmi.biWidth = cw
                bmi.biHeight = -ch
                bmi.biPlanes = 1
                bmi.biBitCount = 32
                bmi.biCompression = 0
                bits = ctypes.c_void_p()
                bmp = gdi32.CreateDIBSection(screen_dc, ctypes.byref(bmi), 0, ctypes.byref(bits), None, 0)
                old = gdi32.SelectObject(mem_dc, bmp)
                try:
                    if user32.PrintWindow(hwnd, mem_dc, flags) and bits.value:
                        raw = ctypes.string_at(bits.value, cw * ch * 4)
                        cmd = [
                            ffmpeg, "-hide_banner", "-loglevel", "error",
                            "-f", "rawvideo", "-pix_fmt", "bgra",
                            "-video_size", f"{cw}x{ch}", "-i", "pipe:0",
                            "-frames:v", "1", "-vf", "scale=1280:-2", "-q:v", "5", "-y", target,
                        ]
                        subprocess.run(
                            cmd, input=raw, timeout=8,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                            creationflags=subprocess.CREATE_NO_WINDOW, check=False,
                        )
                        if os.path.isfile(target) and os.path.getsize(target) >= 32:
                            with open(target, "rb") as handle:
                                return handle.read()
                finally:
                    if old:
                        gdi32.SelectObject(mem_dc, old)
                    if bmp:
                        gdi32.DeleteObject(bmp)
                    gdi32.DeleteDC(mem_dc)
                    user32.ReleaseDC(None, screen_dc)
        except Exception:
            pass
        finally:
            try:
                os.remove(target)
            except OSError:
                pass
            try:
                os.rmdir(folder)
            except OSError:
                pass
        return b""
    command = [
        ffmpeg, "-hide_banner", "-loglevel", "error",
        "-f", "gdigrab", "-framerate", "1",
        "-offset_x", str(int(monitor["left"])),
        "-offset_y", str(int(monitor["top"])),
        "-video_size", f"{int(monitor['width'])}x{int(monitor['height'])}",
        "-i", "desktop",
        "-frames:v", "1",
        "-vf", "scale=1280:-2",
        "-q:v", "5",
        "-y", target,
    ]
    try:
        subprocess.run(
            command,
            timeout=8,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=subprocess.CREATE_NO_WINDOW,
            check=False,
        )
        if not os.path.isfile(target) or os.path.getsize(target) < 32:
            return b""
        with open(target, "rb") as handle:
            return handle.read()
    except (OSError, subprocess.SubprocessError):
        return b""
    finally:
        try:
            os.remove(target)
        except OSError:
            pass
        try:
            os.rmdir(folder)
        except OSError:
            pass


def upload_thumb(host, nick, user, password, data, room=""):
    targets = notify_targets(host, "thumb")
    if not targets or not nick or not user or not password or not data:
        return
    headers = {
        "Content-Type": "image/jpeg",
        "x-spartan-user": str(user),
        "x-spartan-password": str(password),
        "x-spartan-name": str(nick),
    }
    if room:
        headers["x-spartan-room"] = str(room)
    for url in targets:
        request = urllib.request.Request(
            url,
            data=data,
            headers=headers,
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=8) as response:
                response.read()
            log_event(f"thumb aceita apelido={nick}")
            return
        except Exception as error:
            last = type(error).__name__
    log_event(f"thumb falhou apelido={nick} {last}")


def audience_counts(body):
    def clean(value):
        try:
            return max(0, int(value or 0))
        except (TypeError, ValueError):
            return 0

    if not isinstance(body, dict):
        return 0, 0, 0
    return clean(body.get("viewers")), clean(body.get("guests")), clean(body.get("permanent"))


def clean_display_nick(value):
    text = " ".join(str(value or "").split())
    if not 2 <= len(text) <= 24:
        return ""
    for ch in text:
        if ch.isascii() and (ch.isalnum() or ch in " _-"):
            continue
        return ""
    return text


def audience_kind_mark(kind):
    if kind == "permanent":
        return "∞"
    if kind == "temporary":
        return "⏳"
    if kind == "owner":
        return "👁"
    return ""


def audience_people(body):
    rows = body.get("people") if isinstance(body, dict) else None
    out = []
    for item in rows or []:
        if not isinstance(item, dict):
            continue
        nick = clean_display_nick(item.get("nick"))
        kind = str(item.get("kind") or "")
        if not nick or kind not in ("owner", "temporary", "permanent"):
            continue
        out.append({"nick": nick, "kind": kind})
    out.sort(key=lambda row: row["nick"].casefold())
    return out


def filter_audience(people, kind=""):
    rows = []
    for item in people or []:
        if not isinstance(item, dict):
            continue
        row_kind = str(item.get("kind") or "")
        if kind and row_kind != kind:
            continue
        nick = clean_display_nick(item.get("nick"))
        if not nick:
            continue
        rows.append({"nick": nick, "kind": row_kind})
    rows.sort(key=lambda row: row["nick"].casefold())
    return rows


def audience_status(viewers, guests, permanent=0):
    account, temporary, forever = audience_counts({
        "viewers": viewers, "guests": guests, "permanent": permanent,
    })
    if account <= 0 and temporary <= 0 and forever <= 0:
        return []
    return [
        f"👁 {account} assistindo",
        f"⏳ {temporary} pelo link",
        f"∞ {forever} permanente",
    ]


def fetch_viewers(host, nick, user, password, room=""):
    viewers, guests, permanent, _people = fetch_audience(host, nick, user, password, room)
    return viewers, guests, permanent


def fetch_audience(host, nick, user, password, room=""):
    targets = notify_targets(host, "viewers")
    if not targets or not nick or not user or not password:
        return 0, 0, 0, []
    payload_data = {"name": nick, "user": user, "password": password}
    if room:
        payload_data["room"] = room
    payload = json.dumps(payload_data).encode("utf-8")
    for url in targets:
        request = urllib.request.Request(
            url,
            data=payload,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=3) as response:
                body = json.loads(response.read().decode("utf-8", "replace"))
            viewers, guests, permanent = audience_counts(body)
            return viewers, guests, permanent, audience_people(body)
        except Exception:
            continue
    return 0, 0, 0, []


def post_share(host, nick, user, password, guests_temp, guests_perm, room=""):
    targets = notify_targets(host, "share")
    if not targets or not nick or not user or not password:
        return False
    temp = bool(guests_temp)
    perm = bool(guests_perm)
    payload_data = {
        "name": nick,
        "user": user,
        "password": password,
        # accessId 2 = temporário, accessId 3 = permanente
        "guestsTemp": temp,
        "guestsPerm": perm,
        "allowTemp": temp,
        "allowPerm": perm,
    }
    if room:
        payload_data["room"] = room
    payload = json.dumps(payload_data).encode("utf-8")
    last = "falhou"
    for url in targets:
        request = urllib.request.Request(
            url,
            data=payload,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=3) as response:
                if 200 <= response.status < 300:
                    log_event(f"share aceito apelido={nick} temp={temp} perm={perm}")
                    return True
                last = f"http{response.status}"
        except Exception as error:
            last = type(error).__name__
    log_event(f"share falhou apelido={nick} temp={temp} perm={perm} {last}")
    return False


class _JobBasicLimit(ctypes.Structure):
    _fields_ = [
        ("PerProcessUserTimeLimit", ctypes.c_int64),
        ("PerJobUserTimeLimit", ctypes.c_int64),
        ("LimitFlags", ctypes.c_uint32),
        ("MinimumWorkingSetSize", ctypes.c_size_t),
        ("MaximumWorkingSetSize", ctypes.c_size_t),
        ("ActiveProcessLimit", ctypes.c_uint32),
        ("Affinity", ctypes.c_size_t),
        ("PriorityClass", ctypes.c_uint32),
        ("SchedulingClass", ctypes.c_uint32),
    ]


class _JobExtendedLimit(ctypes.Structure):
    _fields_ = [
        ("BasicLimitInformation", _JobBasicLimit),
        ("IoReadOperationCount", ctypes.c_uint64),
        ("IoWriteOperationCount", ctypes.c_uint64),
        ("IoOtherOperationCount", ctypes.c_uint64),
        ("IoReadTransferCount", ctypes.c_uint64),
        ("IoWriteTransferCount", ctypes.c_uint64),
        ("IoOtherTransferCount", ctypes.c_uint64),
        ("ProcessMemoryLimit", ctypes.c_size_t),
        ("JobMemoryLimit", ctypes.c_size_t),
        ("PeakProcessMemoryUsed", ctypes.c_size_t),
        ("PeakJobMemoryUsed", ctypes.c_size_t),
    ]


def assign_kill_with_parent(process, job=None):
    kernel = ctypes.windll.kernel32
    kernel.CreateJobObjectW.restype = ctypes.c_void_p
    job_created = job is None
    if job is None:
        job = kernel.CreateJobObjectW(None, None)
        if not job:
            return None
        info = _JobExtendedLimit()
        info.BasicLimitInformation.LimitFlags = 0x2000
        if not kernel.SetInformationJobObject(job, 9, ctypes.byref(info), ctypes.sizeof(info)):
            kernel.CloseHandle(job)
            return None
    handle = getattr(process, "_handle", None)
    if not handle or not kernel.AssignProcessToJobObject(job, int(handle)):
        if job_created:
            kernel.CloseHandle(job)
            return None
        return job
    return job


def reap_retired(procs, active_ids=()):
    """Tira da lista o processo que já morreu. Não fecha cano e não mexe no que ainda está no ar."""
    alive = []
    for proc in procs:
        if proc is None:
            continue
        if id(proc) in active_ids:
            alive.append(proc)
            continue
        try:
            running = proc.poll() is None
        except Exception:
            continue
        if not running:
            continue
        try:
            proc.wait(timeout=0)
        except subprocess.TimeoutExpired:
            alive.append(proc)
        except Exception:
            alive.append(proc)
    return alive


def load_json(path, default):
    try:
        with open(path, "r", encoding="utf-8") as handle:
            data = json.load(handle)
        if isinstance(data, dict):
            return data
    except (OSError, json.JSONDecodeError):
        pass
    return default


NICK_PATTERN = re.compile(r"[a-z0-9_-]{2,24}\Z")


def clean_nick(text):
    """Deixa o apelido no formato da conta do site: minúsculo, ASCII, _ e -."""
    kept = "".join(ch for ch in str(text or "") if ch.isascii() and (ch.isalnum() or ch in "_-"))
    return kept.lower()[:24]


def valid_nick(nick):
    """Apelido do caminho da live: só ASCII minúsculo, igual ao nome da conta no site."""
    return bool(NICK_PATTERN.match(str(nick or "")))


def account_credentials(nick, password):
    """Conta do site: o apelido É o usuário, a senha é a da conta.

    Devolve (user, senha) ou ("", "") quando falta alguma coisa — aí quem chama
    avisa a pessoa em vez de tentar publicar sem conta. O apelido não é
    "limpo" aqui de propósito: trocar "josé" por "jos" entraria na conta errada.
    """
    user = str(nick or "").strip().lower()
    secret = str(password or "")
    if not valid_nick(user) or not secret:
        return "", ""
    return user, secret


def credentials_denied(status):
    """O site recusou a conta (senha errada ou apelido de outra pessoa)."""
    return status == "auth"


class _GUID(ctypes.Structure):
    _fields_ = [
        ("Data1", ctypes.c_uint32),
        ("Data2", ctypes.c_uint16),
        ("Data3", ctypes.c_uint16),
        ("Data4", ctypes.c_ubyte * 8),
    ]


class _DXGI_RECT(ctypes.Structure):
    _fields_ = [
        ("left", ctypes.c_long),
        ("top", ctypes.c_long),
        ("right", ctypes.c_long),
        ("bottom", ctypes.c_long),
    ]


class _DXGI_OUTPUT_DESC(ctypes.Structure):
    _fields_ = [
        ("DeviceName", ctypes.c_wchar * 32),
        ("DesktopCoordinates", _DXGI_RECT),
        ("AttachedToDesktop", ctypes.c_int),
        ("Rotation", ctypes.c_uint),
        ("Monitor", ctypes.c_void_p),
    ]


class _LUID(ctypes.Structure):
    _fields_ = [("LowPart", ctypes.c_uint32), ("HighPart", ctypes.c_int32)]


class _DXGI_ADAPTER_DESC(ctypes.Structure):
    _fields_ = [
        ("Description", ctypes.c_wchar * 128),
        ("VendorId", ctypes.c_uint),
        ("DeviceId", ctypes.c_uint),
        ("SubSysId", ctypes.c_uint),
        ("Revision", ctypes.c_uint),
        ("DedicatedVideoMemory", ctypes.c_size_t),
        ("DedicatedSystemMemory", ctypes.c_size_t),
        ("SharedSystemMemory", ctypes.c_size_t),
        ("AdapterLuid", _LUID),
    ]


def dxgi_adapter_capture_score(description, vendor_id, dedicated_vram):
    """Placa dedicada com VRAM alta ganha da iGPU. O Basic Render Driver some da lista."""
    name = str(description or "").lower()
    if "microsoft basic render" in name or "basic render driver" in name:
        return -1
    vram = max(0, int(dedicated_vram or 0))
    vendor = int(vendor_id or 0)
    score = vram
    if vendor in (0x10DE, 0x1002) and vram >= (512 * 1024 * 1024):
        score += 10**12
    return score


def pick_best_dxgi_adapter(rows):
    """Índice da melhor placa para capturar janela de jogo. -1 se a lista estiver vazia."""
    best_i = -1
    best_score = -1
    for index, row in enumerate(rows or []):
        score = dxgi_adapter_capture_score(
            row.get("description"),
            row.get("vendor_id"),
            row.get("dedicated_vram"),
        )
        if score > best_score:
            best_score = score
            best_i = index
    return best_i


def capture_clock_wait_s(mode):
    """Janela (WGC/PrintWindow) demora mais a emitir o primeiro horário do ffmpeg."""
    return 10.0 if mode == "window" else 4.0


def wgc_miss_limit(fps):
    """Quantos misses seguidos até cair no PrintWindow (~1 s)."""
    return max(30, int(fps or 30))


BORDER_MODE_AUTO = "auto"
BORDER_MODE_BORDERLESS = "sem_borda"
BORDER_MODE_PERFORMANCE = "desempenho"
BORDERLESS_BUILD = 20348
PRINTWINDOW_MAX_FRAMES = 2.0


def border_mode_from_setting(raw):
    """Texto da config -> modo de borda. Valor estranho vira automático."""
    value = str(raw or "").strip().lower()
    if value in (BORDER_MODE_BORDERLESS, "sem-borda", "borda_oculta", "sem"):
        return BORDER_MODE_BORDERLESS
    if value in (BORDER_MODE_PERFORMANCE, "com_borda", "desempenho_maximo"):
        return BORDER_MODE_PERFORMANCE
    return BORDER_MODE_AUTO


def windows_build_number():
    """Build do Windows (19045 no 10, 26200 no 11)."""
    try:
        return int(sys.getwindowsversion().build or 0)
    except Exception:
        return 0


def borderless_capture_supported(build=None):
    """IGraphicsCaptureSession3 (esconder a borda do WGC) só existe do build 20348 em diante.

    No Windows 10 (19044/19045) a interface não existe: quem pega janela por Windows
    Graphics Capture fica com a caixa amarela na tela do amigo. É por isso que lá a
    janela vai pelo PrintWindow."""
    number = windows_build_number() if build is None else int(build or 0)
    return number >= BORDERLESS_BUILD


def window_capture_plan(preference, remembered, hide_available):
    """Como pegar a janela: "printwindow" (sem borda), "wgc" (rápido) ou "probe" (testar).

    Ordem: escolha do usuário, memória do programa, e só depois a prova do PrintWindow."""
    mode = border_mode_from_setting(preference)
    if mode == BORDER_MODE_BORDERLESS:
        return "printwindow"
    if mode == BORDER_MODE_PERFORMANCE:
        return "wgc"
    memory = str(remembered or "").strip().lower()
    if memory == "wgc":
        return "wgc"
    if hide_available:
        return "wgc"
    if memory == "printwindow":
        return "printwindow"
    return "probe"


def probe_verdict(state, seconds, fps):
    """Resultado da prova do PrintWindow: "printwindow" (sem borda) ou "wgc" (rápido).

    "ok" dentro de dois quadros = o PrintWindow dá conta no fps atual. Preto, falhou ou
    travou = WGC (imagem preta costuma ser tela de carregamento, então não se memoriza).
    `seconds` é o custo médio por quadro."""
    if state != "ok":
        return "wgc"
    interval = 1.0 / float(max(1, int(fps or 30)))
    return "wgc" if float(seconds or 0) > interval * PRINTWINDOW_MAX_FRAMES else "printwindow"


def probe_log_motivo(state, seconds):
    """Texto do log da prova: custo por quadro quando tem imagem, segundos quando não voltou."""
    if state in ("travou", "falhou"):
        return f"prova={state} {float(seconds or 0):.2f}s"
    return f"prova={state} {float(seconds or 0) * 1000.0:.1f}ms/q"


def format_adapter_mb(vram):
    return max(0, int(vram or 0)) // (1024 * 1024)


def format_dxgi_adapters_log(rows, pick_index=-1):
    """Uma linha com as placas e qual seria escolhida para WGC."""
    parts = []
    for row in rows or []:
        name = str(row.get("description") or "?").strip() or "?"
        parts.append(f"{name}:{format_adapter_mb(row.get('dedicated_vram'))}MB")
    if not parts:
        return "gpus=nenhuma"
    text = "gpus=" + ";".join(parts)
    if isinstance(pick_index, int) and 0 <= pick_index < len(rows):
        pick = str(rows[pick_index].get("description") or "").strip()
        if pick:
            text += f" pick={pick}"
    return text


def format_capture_target_log(monitor):
    """Identifica tela ou janela no log, sem caminho longo."""
    if not isinstance(monitor, dict):
        return "alvo=?"
    if monitor.get("kind") == "window":
        exe = str(monitor.get("exe") or "-").strip() or "-"
        title = " ".join(str(monitor.get("title") or "").split())[:40] or "-"
        return (
            f"alvo=window exe={exe} hwnd={int(monitor.get('hwnd') or 0)} "
            f"pid={int(monitor.get('pid') or 0)} titulo={title}"
        )
    return (
        f"alvo=screen {int(monitor.get('width') or 0)}x{int(monitor.get('height') or 0)} "
        f"left={int(monitor.get('left') or 0)} top={int(monitor.get('top') or 0)} "
        f"out={monitor.get('output', '-')}"
    )


def windows_build_log():
    try:
        ver = sys.getwindowsversion()
        return f"win={ver.major}.{ver.minor}.{ver.build}"
    except Exception:
        return "win=?"


def list_dxgi_adapters():
    """Placas DXGI para log e escolha. Sem manter ponteiro COM."""
    try:
        dxgi = ctypes.WinDLL("dxgi")
        factory = ctypes.c_void_p()
        iid = _guid("770aae78-f26f-4dba-a829-253c83d1b387")
        if dxgi.CreateDXGIFactory1(ctypes.byref(iid), ctypes.byref(factory)) < 0 or not factory.value:
            return []
        rows = []
        try:
            for adapter_index in range(16):
                adapter = ctypes.c_void_p()
                if _com(factory, 7, ctypes.c_long, ctypes.c_uint, ctypes.POINTER(ctypes.c_void_p))(
                    factory, adapter_index, ctypes.byref(adapter),
                ) < 0 or not adapter.value:
                    break
                try:
                    desc = _DXGI_ADAPTER_DESC()
                    if _com(adapter, 8, ctypes.c_long, ctypes.POINTER(_DXGI_ADAPTER_DESC))(
                        adapter, ctypes.byref(desc),
                    ) < 0:
                        continue
                    name = str(desc.Description or "")
                    if dxgi_adapter_capture_score(name, desc.VendorId, desc.DedicatedVideoMemory) < 0:
                        continue
                    rows.append({
                        "description": name,
                        "vendor_id": int(desc.VendorId),
                        "dedicated_vram": int(desc.DedicatedVideoMemory),
                    })
                finally:
                    _release(adapter)
        finally:
            _release(factory)
        return rows
    except Exception:
        return []


def _guid(value):
    text = value.replace("-", "")
    tail = bytes.fromhex(text[16:])
    return _GUID(
        int(text[0:8], 16),
        int(text[8:12], 16),
        int(text[12:16], 16),
        (ctypes.c_ubyte * 8)(*tail),
    )


def _com(ptr, index, restype, *argtypes):
    table = ctypes.cast(ptr, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p))).contents
    proto = ctypes.WINFUNCTYPE(restype, ctypes.c_void_p, *argtypes)
    return proto(table[index])


def _release(ptr):
    if ptr:
        _com(ptr, 2, ctypes.c_ulong)(ptr)


def _winrt_close(ptr):
    """Fecha o objeto WinRT antes de soltar. Sem isso a sessão de captura fica viva."""
    if not ptr or not ptr.value:
        return
    closable = ctypes.c_void_p()
    try:
        hr = _com(ptr, 0, ctypes.c_long, ctypes.POINTER(_GUID), ctypes.POINTER(ctypes.c_void_p))(
            ptr, ctypes.byref(_guid("30d5a829-7fa4-4026-83bb-d75bae4ea99e")), ctypes.byref(closable),
        )
    except Exception:
        return
    if hr < 0 or not closable.value:
        return
    try:
        _com(closable, 6, ctypes.c_long)(closable)
    except Exception:
        pass
    finally:
        _release(closable)


def _dxgi_outputs():
    dxgi = ctypes.WinDLL("dxgi")
    factory = ctypes.c_void_p()
    iid = _guid("770aae78-f26f-4dba-a829-253c83d1b387")
    if dxgi.CreateDXGIFactory1(ctypes.byref(iid), ctypes.byref(factory)) < 0 or not factory.value:
        return []
    outputs = []
    try:
        for adapter_index in range(16):
            adapter = ctypes.c_void_p()
            if _com(factory, 7, ctypes.c_long, ctypes.c_uint, ctypes.POINTER(ctypes.c_void_p))(
                factory, adapter_index, ctypes.byref(adapter),
            ) < 0 or not adapter.value:
                break
            try:
                for output_index in range(16):
                    output = ctypes.c_void_p()
                    if _com(adapter, 7, ctypes.c_long, ctypes.c_uint, ctypes.POINTER(ctypes.c_void_p))(
                        adapter, output_index, ctypes.byref(output),
                    ) < 0 or not output.value:
                        break
                    try:
                        desc = _DXGI_OUTPUT_DESC()
                        if _com(output, 7, ctypes.c_long, ctypes.POINTER(_DXGI_OUTPUT_DESC))(
                            output, ctypes.byref(desc),
                        ) < 0 or not desc.AttachedToDesktop:
                            continue
                        box = desc.DesktopCoordinates
                        outputs.append({
                            "left": int(box.left),
                            "top": int(box.top),
                            "width": int(box.right - box.left),
                            "height": int(box.bottom - box.top),
                        })
                    finally:
                        _release(output)
            finally:
                _release(adapter)
    finally:
        _release(factory)
    return outputs


def list_dxgi_outputs():
    try:
        return _dxgi_outputs()
    except Exception:
        return []


def match_output_index(monitor, outputs):
    left = int(monitor["left"])
    top = int(monitor["top"])
    for index, output in enumerate(outputs or []):
        if int(output["left"]) == left and int(output["top"]) == top:
            return index
    return None


def capture_output_index(monitor, output_idx):
    found = monitor.get("output") if isinstance(monitor, dict) else None
    if isinstance(found, int) and not isinstance(found, bool) and found >= 0:
        return found
    return int(output_idx)


def list_monitors():
    user32 = ctypes.windll.user32
    try:
        user32.SetProcessDPIAware()
    except Exception:
        pass

    class RECT(ctypes.Structure):
        _fields_ = [
            ("left", ctypes.c_long),
            ("top", ctypes.c_long),
            ("right", ctypes.c_long),
            ("bottom", ctypes.c_long),
        ]

    monitors = []

    @ctypes.WINFUNCTYPE(ctypes.c_int, ctypes.c_void_p, ctypes.c_void_p, ctypes.POINTER(RECT), ctypes.c_longlong)
    def callback(_monitor, _hdc, rect, _data):
        box = rect.contents
        monitors.append({
            "left": int(box.left),
            "top": int(box.top),
            "width": int(box.right - box.left),
            "height": int(box.bottom - box.top),
        })
        return 1

    user32.EnumDisplayMonitors(None, None, callback, 0)
    if not monitors:
        monitors.append({"left": 0, "top": 0, "width": 1920, "height": 1080})
    outputs = list_dxgi_outputs()
    for index, monitor in enumerate(monitors):
        found = match_output_index(monitor, outputs)
        monitor["output"] = index if found is None else found
    return monitors


def monitor_label(index, monitor):
    if monitor.get("kind") == "window":
        return window_label(monitor)
    label = f"Tela {index + 1} — {monitor['width']}x{monitor['height']}"
    if monitor["left"] == 0 and monitor["top"] == 0:
        label += " (principal)"
    return label


WINDOW_AUDIO_TOKEN = "__window_audio__"
WINDOW_AUDIO_LABEL = "Som da janela / jogo selecionado"
_IGNORED_WINDOW_EXES = frozenset({
    "spartanlive.exe",
    "applicationframehost.exe",
    "shellexperiencehost.exe",
    "searchhost.exe",
    "searchapp.exe",
    "startmenuexperiencehost.exe",
    "textinputhost.exe",
    "lockapp.exe",
    "systemsettings.exe",
})
_IGNORED_WINDOW_CLASSES = frozenset({
    "Progman",
    "WorkerW",
    "Shell_TrayWnd",
    "Shell_SecondaryTrayWnd",
    "Windows.UI.Core.CoreWindow",
})


def window_label(window):
    title = " ".join(str(window.get("title") or "").split())
    if len(title) > 44:
        title = title[:41].rstrip() + "..."
    exe = str(window.get("exe") or "").strip()
    if exe:
        return f"Janela: {title} ({exe})"
    return f"Janela: {title}"


def list_windows(own_pid=None):
    """Lista todas as janelas e jogos visíveis na barra de tarefas em tempo real."""
    try:
        user32 = ctypes.windll.user32
        kernel32 = ctypes.windll.kernel32
        dwmapi = ctypes.windll.dwmapi
    except Exception:
        return []
    my_pid = int(own_pid if own_pid is not None else os.getpid())
    found = []
    seen_hwnds = set()

    class RECT(ctypes.Structure):
        _fields_ = [
            ("left", ctypes.c_long),
            ("top", ctypes.c_long),
            ("right", ctypes.c_long),
            ("bottom", ctypes.c_long),
        ]

    WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    @WNDENUMPROC
    def _enum_cb(hwnd, _lparam):
        try:
            h_val = int(hwnd or 0)
            if not h_val or h_val in seen_hwnds:
                return True
            if not user32.IsWindowVisible(hwnd):
                return True
            cloaked = ctypes.c_int(0)
            if dwmapi.DwmGetWindowAttribute(hwnd, 14, ctypes.byref(cloaked), ctypes.sizeof(cloaked)) == 0 and cloaked.value:
                return True
            ex_style = user32.GetWindowLongW(hwnd, -20)
            if (ex_style & 0x00000080) and not (ex_style & 0x00040000):
                return True
            owner = user32.GetWindow(hwnd, 4)
            if owner and not (ex_style & 0x00040000):
                return True
            length = user32.GetWindowTextLengthW(hwnd)
            if length <= 0:
                return True
            tbuf = ctypes.create_unicode_buffer(length + 1)
            user32.GetWindowTextW(hwnd, tbuf, length + 1)
            title = tbuf.value.strip()
            if not title or title == "Spartan Live":
                return True
            cbuf = ctypes.create_unicode_buffer(128)
            user32.GetClassNameW(hwnd, cbuf, 128)
            if cbuf.value in _IGNORED_WINDOW_CLASSES:
                return True
            pid = wintypes.DWORD(0)
            user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            pid_val = int(pid.value or 0)
            if not pid_val or pid_val == my_pid:
                return True
            exe = ""
            hproc = kernel32.OpenProcess(0x1000, False, pid_val)
            if hproc:
                try:
                    ebuf = ctypes.create_unicode_buffer(512)
                    sz = wintypes.DWORD(512)
                    if kernel32.QueryFullProcessImageNameW(hproc, 0, ebuf, ctypes.byref(sz)):
                        exe = os.path.basename(ebuf.value)
                finally:
                    kernel32.CloseHandle(hproc)
            if exe.lower() in _IGNORED_WINDOW_EXES:
                return True
            crect = RECT()
            user32.GetClientRect(hwnd, ctypes.byref(crect))
            cw = int(crect.right - crect.left)
            ch = int(crect.bottom - crect.top)
            if cw <= 16 or ch <= 16:
                wrect = RECT()
                user32.GetWindowRect(hwnd, ctypes.byref(wrect))
                cw = max(cw, int(wrect.right - wrect.left))
                ch = max(ch, int(wrect.bottom - wrect.top))
            if cw <= 16 or ch <= 16:
                cw, ch = 1280, 720
            seen_hwnds.add(h_val)
            found.append({
                "kind": "window",
                "hwnd": h_val,
                "pid": pid_val,
                "exe": exe,
                "title": title,
                "left": 0,
                "top": 0,
                "width": max(2, cw & ~1),
                "height": max(2, ch & ~1),
            })
        except Exception:
            pass
        return True

    try:
        user32.EnumWindows(_enum_cb, 0)
    except Exception:
        pass
    return found


def split_and_filter_targets(targets, query=""):
    """Separa alvos em Telas (monitores) e Janelas/Programas, filtrando por título, exe ou rótulo."""
    needle = " ".join(str(query or "").strip().lower().split())
    screens = []
    windows = []
    for idx, item in enumerate(targets or []):
        label = monitor_label(idx, item)
        title = str(item.get("title") or "").strip()
        exe = str(item.get("exe") or "").strip()
        is_win = item.get("kind") == "window"
        if needle:
            haystack = f"{label} {title} {exe}".lower()
            if needle not in haystack:
                continue
        entry = {
            "index": idx,
            "label": label,
            "target": item,
            "kind": "window" if is_win else "screen",
            "title": title if is_win else label,
            "subtitle": exe if is_win else f"{int(item.get('width', 1920))}×{int(item.get('height', 1080))}",
        }
        if is_win:
            windows.append(entry)
        else:
            screens.append(entry)
    return {"screens": screens, "windows": windows}


def capture_target_preview_bgra(target, thumb_w=208, thumb_h=117):
    """Captura uma miniatura BGRA rápida em memória de um monitor ou janela/jogo."""
    tw = max(16, int(thumb_w) & ~1)
    th = max(16, int(thumb_h) & ~1)
    total = tw * th * 4
    try:
        user32 = ctypes.windll.user32
        gdi32 = ctypes.windll.gdi32
    except Exception:
        return tw, th, bytes(total)

    class RECT(ctypes.Structure):
        _fields_ = [
            ("left", ctypes.c_long),
            ("top", ctypes.c_long),
            ("right", ctypes.c_long),
            ("bottom", ctypes.c_long),
        ]

    screen_dc = user32.GetDC(None)
    if not screen_dc:
        return tw, th, bytes(total)
    dst_dc = gdi32.CreateCompatibleDC(screen_dc)
    bmi = _BITMAPINFOHEADER()
    bmi.biSize = ctypes.sizeof(_BITMAPINFOHEADER)
    bmi.biWidth = tw
    bmi.biHeight = -th
    bmi.biPlanes = 1
    bmi.biBitCount = 32
    bmi.biCompression = 0
    dst_bits = ctypes.c_void_p()
    dst_bmp = gdi32.CreateDIBSection(screen_dc, ctypes.byref(bmi), 0, ctypes.byref(dst_bits), None, 0)
    old_dst = gdi32.SelectObject(dst_dc, dst_bmp) if dst_bmp else None
    gdi32.SetStretchBltMode(dst_dc, 3)

    src_dc = None
    src_bmp = None
    old_src = None
    try:
        if not dst_bits.value:
            return tw, th, bytes(total)
        ctypes.memset(dst_bits.value, 18, total)
        if isinstance(target, dict) and target.get("kind") == "window":
            hwnd = int(target.get("hwnd") or 0)
            if hwnd and user32.IsWindow(hwnd) and not user32.IsIconic(hwnd):
                crect = RECT()
                user32.GetClientRect(hwnd, ctypes.byref(crect))
                cw = int(crect.right - crect.left)
                ch = int(crect.bottom - crect.top)
                flags = 3
                if cw <= 8 or ch <= 8:
                    wrect = RECT()
                    user32.GetWindowRect(hwnd, ctypes.byref(wrect))
                    cw = int(wrect.right - wrect.left)
                    ch = int(wrect.bottom - wrect.top)
                    flags = 2
                if cw > 8 and ch > 8:
                    src_dc = gdi32.CreateCompatibleDC(screen_dc)
                    src_bmp = gdi32.CreateCompatibleBitmap(screen_dc, cw, ch)
                    old_src = gdi32.SelectObject(src_dc, src_bmp)
                    if user32.PrintWindow(hwnd, src_dc, flags):
                        ox, oy, fw, fh = fit_aspect_box(cw, ch, tw, th)
                        gdi32.StretchBlt(dst_dc, ox, oy, fw, fh, src_dc, 0, 0, cw, ch, 0x00CC0020)
        elif isinstance(target, dict):
            left = int(target.get("left", 0))
            top = int(target.get("top", 0))
            mw = max(16, int(target.get("width", 1920)))
            mh = max(16, int(target.get("height", 1080)))
            ox, oy, fw, fh = fit_aspect_box(mw, mh, tw, th)
            gdi32.StretchBlt(dst_dc, ox, oy, fw, fh, screen_dc, left, top, mw, mh, 0x00CC0020)
        raw = bytearray(ctypes.string_at(dst_bits.value, total))
        raw[3::4] = b"\xff" * (tw * th)
        return tw, th, bytes(raw)
    except Exception:
        return tw, th, bytes(total)
    finally:
        if old_src and src_dc:
            gdi32.SelectObject(src_dc, old_src)
        if src_bmp:
            gdi32.DeleteObject(src_bmp)
        if src_dc:
            gdi32.DeleteDC(src_dc)
        if old_dst and dst_dc:
            gdi32.SelectObject(dst_dc, old_dst)
        if dst_bmp:
            gdi32.DeleteObject(dst_bmp)
        if dst_dc:
            gdi32.DeleteDC(dst_dc)
        user32.ReleaseDC(None, screen_dc)


def preview_pixmap_for_target(target, thumb_w=208, thumb_h=117):
    tw, th, raw = capture_target_preview_bgra(target, thumb_w, thumb_h)
    img = QImage(raw, tw, th, tw * 4, QImage.Format.Format_ARGB32).copy()
    return QPixmap.fromImage(img)


QUALITY_OPTIONS = (
    ("1080p60", "1080p 60", 1920, 1080, 60),
    ("1080p30", "1080p 30", 1920, 1080, 30),
    ("720p60", "720p 60", 1280, 720, 60),
    ("720p30", "720p 30", 1280, 720, 30),
    ("480p30", "480p 30", 854, 480, 30),
)


def parse_quality(value, fps=None):
    text = str(value or "").strip()
    for item in QUALITY_OPTIONS:
        if text in (item[0], item[1]):
            return item
    try:
        if int(fps) < 60:
            return QUALITY_OPTIONS[1]
    except (TypeError, ValueError):
        pass
    return QUALITY_OPTIONS[0]


def encoder_args(encoder, fps, height=1080):
    gop = str(fps)
    hardware = encoder != "libx264"
    if int(height) <= 480:
        limit = "1500k"
        window = "3000k"
    elif int(height) <= 720:
        rate = (8 if fps >= 60 else 5) if hardware else (6 if fps >= 60 else 4)
        limit = f"{rate}M"
        window = f"{rate * 2}M"
    else:
        rate = 10 if fps >= 60 else 6
        limit = f"{rate}M"
        window = f"{rate * 2}M"
    common = ["-b:v", limit, "-maxrate", limit, "-bufsize", window, "-g", gop, "-bf", "0", "-pix_fmt", "yuv420p"]
    if encoder == "h264_nvenc":
        return ["-c:v", "h264_nvenc", "-preset", "p5", "-tune", "hq", "-rc", "cbr", "-profile:v", "high", *common]
    if encoder == "h264_amf":
        return ["-c:v", "h264_amf", "-quality", "quality", "-rc", "cbr", *common]
    if encoder == "h264_qsv":
        return ["-c:v", "h264_qsv", "-preset", "medium", "-profile:v", "high", *common]
    preset = "ultrafast" if (int(height) <= 480 or (int(height) <= 720 and fps >= 60)) else "veryfast"
    return ["-c:v", "libx264", "-preset", preset, "-tune", "zerolatency", "-profile:v", "high", *common]


CAPTURE_CEILING_W = 3840
CAPTURE_CEILING_H = 2160
WINDOW_SIZE_SETTLE = 3.0


def monitor_within_ceiling(width, height):
    """4K é o maior monitor que a redução na placa precisa aguentar."""
    try:
        width = int(width)
        height = int(height)
    except (TypeError, ValueError):
        return False
    return 0 < width <= CAPTURE_CEILING_W and 0 < height <= CAPTURE_CEILING_H


def fitted_even_size(src_w, src_h, dst_w, dst_h):
    _x, _y, fw, fh = fit_aspect_box(src_w, src_h, dst_w, dst_h)
    return max(2, int(fw) - (int(fw) % 2)), max(2, int(fh) - (int(fh) % 2))


def scale_filter(width=1920, height=1080, mode="gdigrab", source_w=0, source_h=0, gpu=""):
    if mode == "window":
        return "format=yuv420p"
    width = max(2, int(width))
    height = max(2, int(height))
    cpu = (
        f"scale={width}:{height}:force_original_aspect_ratio=decrease:flags=lanczos,"
        f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:black,format=yuv420p"
    )
    if mode != "ddagrab":
        return cpu
    try:
        source_w = int(source_w)
        source_h = int(source_h)
    except (TypeError, ValueError):
        source_w = source_h = 0
    shrinks = source_w > width or source_h > height
    if gpu not in ("amf", "cuda", "qsv") or not shrinks or not monitor_within_ceiling(source_w, source_h):
        return f"hwdownload,format=bgra,{cpu}"
    fw, fh = fitted_even_size(source_w, source_h, width, height)
    if gpu == "amf":
        head = f"vpp_amf=w={fw}:h={fh}:format=nv12,hwdownload,format=nv12"
    elif gpu == "cuda":
        head = f"hwmap=derive_device=cuda,scale_cuda=w={fw}:h={fh}:format=nv12,hwdownload,format=nv12"
    else:
        head = f"hwmap=derive_device=qsv,scale_qsv=w={fw}:h={fh}:format=nv12,hwdownload,format=nv12"
    return f"{head},pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:black,format=yuv420p"


def gpu_scale_works(ffmpeg, video_filter):
    proc = subprocess.Popen(
        [
            ffmpeg, "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", "ddagrab=output_idx=0:framerate=30:draw_mouse=0",
            "-vf", video_filter,
            "-frames:v", "1", "-f", "null", "-",
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    try:
        return proc.wait(timeout=8) == 0
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait(timeout=3)
        return False
    except OSError:
        return False


def probe_gpu_scale(ffmpeg):
    """A placa que está desenhando a tela reduz o quadro antes da cópia. Senão, segue na memória."""
    trials = (
        ("amf", "vpp_amf=w=640:h=360:format=nv12,hwdownload,format=nv12,format=yuv420p"),
        ("cuda", "hwmap=derive_device=cuda,scale_cuda=w=640:h=360:format=nv12,hwdownload,format=nv12,format=yuv420p"),
        ("qsv", "hwmap=derive_device=qsv,scale_qsv=w=640:h=360:format=nv12,hwdownload,format=nv12,format=yuv420p"),
    )
    for kind, video_filter in trials:
        try:
            if gpu_scale_works(ffmpeg, video_filter):
                return kind
        except Exception:
            continue
    return ""


def size_hold(sample, since, width, height, now, wait=WINDOW_SIZE_SETTLE):
    """O tamanho novo da janela só vale depois de ficar parado. Arrastar recomeça a espera."""
    try:
        width = int(width)
        height = int(height)
        now = float(now)
        wait = float(wait)
    except (TypeError, ValueError):
        return sample, since, None
    if width <= 8 or height <= 8:
        return sample, since, None
    size = (width, height)
    if size != sample or since is None:
        return size, now, None
    if now - float(since) < wait:
        return size, since, None
    return size, since, size


def prefer_capture(filter_listing):
    for line in (filter_listing or "").splitlines():
        parts = line.split()
        if len(parts) >= 2 and parts[1] == "ddagrab":
            return "ddagrab"
    return "gdigrab"


def ffmpeg_filters(ffmpeg):
    try:
        done = subprocess.run(
            [ffmpeg, "-hide_banner", "-filters"],
            capture_output=True,
            text=True,
            timeout=8,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
    except (OSError, subprocess.SubprocessError):
        return ""
    return f"{done.stdout or ''}\n{done.stderr or ''}"


def capture_input(mode, fps, monitor, output_idx, width=1920, height=1080):
    if mode == "window":
        vpipe = monitor.get("video_pipe") or "-"
        return [
            "-f", "rawvideo",
            "-pix_fmt", "bgra",
            "-video_size", f"{int(width)}x{int(height)}",
            "-framerate", str(int(fps)),
            "-i", vpipe,
        ]
    if mode == "ddagrab":
        index = capture_output_index(monitor, output_idx)
        spec = f"ddagrab=output_idx={index}:framerate={int(fps)}:draw_mouse=1"
        return ["-f", "lavfi", "-i", spec]
    return [
        "-f", "gdigrab",
        "-framerate", str(fps),
        "-offset_x", str(monitor["left"]),
        "-offset_y", str(monitor["top"]),
        "-video_size", f"{monitor['width']}x{monitor['height']}",
        "-draw_mouse", "1",
        "-i", "desktop",
    ]


AUDIO_RATE = 48000
AUDIO_CHUNK = 960  # 20 ms em estéreo


def capture_stalled(frame_seen, frame_at, now, limit=5.0):
    """A captura travou se o ffmpeg já emitia quadros e parou."""
    return frame_seen > 0 and now - frame_at > limit


def video_clock(line):
    """O horário real em que a captura da imagem começou, em segundos do relógio do Windows."""
    match = re.search(r"start:\s*([0-9]+(?:\.[0-9]+)?)", line or "")
    if not match:
        return None
    value = float(match.group(1))
    if value < 1_000_000_000:
        return None
    return value


def progress_seconds(line):
    """Segundos já gravados na imagem, lidos do progresso do ffmpeg."""
    text = (line or "").strip()
    if text.startswith("out_time_us="):
        try:
            return int(text.split("=", 1)[1]) / 1_000_000
        except ValueError:
            return None
    if text.startswith("out_time="):
        raw = text.split("=", 1)[1]
        try:
            hours, minutes, seconds = raw.split(":")
            return int(hours) * 3600 + int(minutes) * 60 + float(seconds)
        except ValueError:
            return None
    return None


def progress_speed(line):
    """Velocidade real de codificação/envio lida do progresso do ffmpeg (ex.: '0.82x' -> 0.82)."""
    text = (line or "").strip()
    if not text.startswith("speed="):
        return None
    raw = text.split("=", 1)[1].strip().rstrip("xX")
    if not raw or raw.upper() == "N/A":
        return None
    try:
        return float(raw)
    except ValueError:
        return None


def network_slow_streak(streak, speed, threshold=0.88):
    if speed is None:
        return streak
    return streak + 1 if float(speed) < threshold else 0


def clamp_gain(percent):
    return max(0, min(150, int(round(float(percent) / 5.0) * 5)))


def peak_level(stereo):
    if stereo is None or len(stereo) == 0:
        return 0.0
    peak = float(np.max(np.abs(stereo)))
    return min(1.0, max(0.0, peak * 1.8))


def plan_audio(buf, limit, chunk):
    """O som sai na ordem em que chegou. Acima do limite, o excesso antigo sai. Sem um bloco inteiro, o buraco é silêncio."""
    if limit < chunk:
        limit = chunk
    if len(buf) > limit:
        keep = max(chunk, (limit // 5) // 4 * 4)
        extra = len(buf) - keep
        extra -= extra % 4
        if extra > 0:
            del buf[:extra]
    if len(buf) >= chunk:
        return 0, chunk
    return chunk, 0


def wav_header():
    """Cabeçalho WAV de um fluxo contínuo. O tamanho grande evita o ffmpeg esperar o fim do arquivo."""
    rate, channels, bits = AUDIO_RATE, 2, 16
    size = 0x7FFFFF00
    block = channels * bits // 8
    return struct.pack(
        "<4sI4s4sIHHIIHH4sI",
        b"RIFF", 36 + size, b"WAVE", b"fmt ", 16, 1, channels, rate, rate * block, block, bits, b"data", size,
    )


def build_command(ffmpeg, mode, encoder, fps, monitor, output_idx, rtmp, with_audio=False, width=1920, height=1080, relay=None, gpu_scale=""):
    command = [
        ffmpeg,
        "-hide_banner",
        "-loglevel", "info" if with_audio else "warning",
        "-nostats",
        "-progress", "pipe:1",
    ]
    if with_audio:
        command.append("-use_wallclock_as_timestamps")
        command.append("1")
    command += [
        *capture_input(mode, fps, monitor, output_idx, width, height),
        "-filter:v", scale_filter(
            width, height, mode,
            monitor.get("width", 0) if isinstance(monitor, dict) else 0,
            monitor.get("height", 0) if isinstance(monitor, dict) else 0,
            gpu_scale if mode == "ddagrab" else "",
        ),
        *encoder_args(encoder, fps, height),
    ]
    if with_audio:
        command += [
            "-an",
            "-fps_mode", "passthrough",
            "-flush_packets", "1",
            "-f", "mpegts",
            "-listen", "1",
            relay,
        ]
        return command
    command += ["-an", "-muxdelay", "0", "-muxpreload", "0", "-f", "flv", "-flvflags", "no_duration_filesize", rtmp]
    return command


REPLAY_SEGMENT_S = 2
REPLAY_WRAP = 300


def replay_folder():
    return os.path.join(os.path.dirname(settings_path()), "replay")


def prepare_replay_dir(folder):
    os.makedirs(folder, exist_ok=True)
    for name in os.listdir(folder):
        if not name.endswith(".ts"):
            continue
        path = os.path.join(folder, name)
        if os.path.isfile(path):
            try:
                os.remove(path)
            except OSError:
                pass
    return folder


def list_replay_segments(folder):
    if not folder or not os.path.isdir(folder):
        return []
    files = [
        os.path.join(folder, name)
        for name in os.listdir(folder)
        if name.endswith(".ts") and os.path.isfile(os.path.join(folder, name))
    ]
    files.sort(key=lambda path: (os.path.getmtime(path), path))
    return files


def ready_replay_segments(files):
    """Cola todos menos o último pedaço, que ainda está sendo escrito."""
    paths = [path for path in (files or []) if path]
    if len(paths) < 2:
        return []
    return paths[:-1]


def snapshot_replay_segments(files, prefix="spartan-clip-"):
    """Congela os segmentos escolhidos: o buffer circular pode sobrescrever os
    arquivos originais enquanto o ffmpeg ainda está montando o clipe."""
    folder = tempfile.mkdtemp(prefix=prefix)
    paths = []
    for index, source in enumerate(files or []):
        if not source or not os.path.isfile(source) or os.path.getsize(source) <= 0:
            continue
        target = os.path.join(folder, f"part_{index:06d}.ts")
        # Cópia real, não hardlink: o buffer circular abre e trunca o arquivo
        # original no lugar, então um hardlink veria o conteúdo novo.
        shutil.copy2(source, target)
        paths.append(target)
    if not paths:
        shutil.rmtree(folder, ignore_errors=True)
        return "", []
    return folder, paths


def remove_replay_snapshot(folder):
    if folder:
        shutil.rmtree(folder, ignore_errors=True)


def write_replay_concat(files, list_path):
    with open(list_path, "w", encoding="utf-8") as handle:
        for path in files:
            escaped = os.path.abspath(path).replace("\\", "/").replace("'", r"'\''")
            handle.write(f"file '{escaped}'\n")


def build_replay_save_command(ffmpeg, list_path, dest):
    return [
        ffmpeg,
        "-hide_banner",
        "-loglevel", "warning",
        "-f", "concat",
        "-safe", "0",
        "-i", list_path,
        "-c", "copy",
        dest,
    ]


def start_action_label(site_on, restream_url, replay_on):
    if site_on or str(restream_url or "").strip():
        return "Transmitir"
    if replay_on:
        return "Guardar"
    return "Transmitir"


def build_mux_command(ffmpeg, pipe, relay, offset, rtmp, replay_dir=None, restream=None):
    """Copia a imagem já codificada e grava o som no mesmo horário, sem reescalar o vídeo."""
    primary = str(rtmp or "").strip()
    extra = str(restream or "").strip()
    if not primary:
        primary = extra
        extra = ""
    folder = str(replay_dir or "").strip()
    command = [
        ffmpeg,
        "-hide_banner",
        "-loglevel", "warning",
        "-itsoffset", f"{float(offset):.6f}",
        "-f", "wav",
        "-analyzeduration", "0",
        "-probesize", "512",
        "-i", pipe,
        "-f", "mpegts",
        "-analyzeduration", "200000",
        "-probesize", "100000",
        "-i", relay,
        "-map", "0:a:0",
        "-map", "1:v:0",
        "-c:v", "copy",
        "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-ac", "2",
        "-muxdelay", "0",
        "-muxpreload", "0",
        "-flush_packets", "1",
    ]
    if primary:
        command += ["-f", "flv", "-flvflags", "no_duration_filesize", primary]
        if extra and extra != primary:
            command.extend([
                "-map", "0:a:0",
                "-map", "1:v:0",
                "-c:v", "copy",
                "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-ac", "2",
                "-f", "flv",
                "-flvflags", "no_duration_filesize",
                extra,
            ])
        if folder:
            command.extend([
                "-map", "0:a:0",
                "-map", "1:v:0",
                "-c:v", "copy",
                "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-ac", "2",
                "-f", "segment",
                "-segment_time", str(REPLAY_SEGMENT_S),
                "-segment_wrap", str(REPLAY_WRAP),
                "-reset_timestamps", "1",
                os.path.join(folder, "seg_%03d.ts"),
            ])
        return command
    if folder:
        command += [
            "-f", "segment",
            "-segment_time", str(REPLAY_SEGMENT_S),
            "-segment_wrap", str(REPLAY_WRAP),
            "-reset_timestamps", "1",
            os.path.join(folder, "seg_%03d.ts"),
        ]
        return command
    command += ["-f", "null", "-"]
    return command


def playback_label(name):
    suffix = " [Loopback]"
    if name.endswith(suffix):
        return name[:-len(suffix)]
    return name


def merge_playback(names):
    playback = []
    for name in names:
        if name and name not in playback:
            playback.append(name)
    return playback


def list_sound_devices():
    if pyaudio is None:
        return [], []
    audio = pyaudio.PyAudio()
    try:
        api = audio.get_host_api_info_by_type(pyaudio.paWASAPI)["index"]
        found = []
        capture = []
        try:
            found.extend(info.get("name") or "" for info in audio.get_loopback_device_info_generator())
        except Exception:
            pass
        for index in range(audio.get_device_count()):
            info = audio.get_device_info_by_index(index)
            if info.get("hostApi") != api:
                continue
            name = info.get("name") or ""
            if info.get("isLoopbackDevice"):
                found.append(name)
            elif int(info.get("maxOutputChannels") or 0) > 0:
                try:
                    loop = audio.get_wasapi_loopback_analogue_by_dict(info)
                except Exception:
                    loop = None
                if loop and loop.get("name"):
                    found.append(loop.get("name"))
            elif int(info.get("maxInputChannels") or 0) > 0 and name not in capture:
                capture.append(name)
        return merge_playback(found), capture
    finally:
        audio.terminate()


def chosen_pc_audio(saved, devices, system_default):
    """O padrão é o alto-falante do Windows. Um aparelho salvo só vale se ele existir neste PC."""
    if saved == WINDOW_AUDIO_TOKEN:
        return WINDOW_AUDIO_TOKEN
    if isinstance(saved, str) and saved.startswith("exe:"):
        return saved
    if saved:
        if saved in devices:
            return saved
    elif saved == "":
        return ""
    if system_default in devices:
        return system_default
    return ""


def system_default_playback():
    if pyaudio is None:
        return ""
    audio = pyaudio.PyAudio()
    try:
        return audio.get_default_wasapi_loopback().get("name") or ""
    except Exception:
        return ""
    finally:
        audio.terminate()


def run_with_timeout(action, timeout):
    outcome = []
    failure = []

    def work():
        try:
            outcome.append(action())
        except Exception as error:
            failure.append(error)

    thread = threading.Thread(target=work, daemon=True)
    thread.start()
    thread.join(timeout)
    if thread.is_alive():
        raise TimeoutError("demorou")
    if failure:
        raise failure[0]
    return outcome[0] if outcome else None


def _layout(channels):
    """Ordem do WASAPI: frente, centro, grave, traseira e laterais. A frente fica em volume cheio."""
    table = {
        1: ((1.0,), (1.0,)),
        2: ((1.0, 0.0), (0.0, 1.0)),
        4: ((1.0, 0.0, 0.7071, 0.0), (0.0, 1.0, 0.0, 0.7071)),
        6: ((1.0, 0.0, 0.7071, 0.5, 0.7071, 0.0), (0.0, 1.0, 0.7071, 0.5, 0.0, 0.7071)),
        8: ((1.0, 0.0, 0.7071, 0.5, 0.7071, 0.0, 0.7071, 0.0), (0.0, 1.0, 0.7071, 0.5, 0.0, 0.7071, 0.0, 0.7071)),
    }
    if channels in table:
        return table[channels]
    left = [0.0] * channels
    right = [0.0] * channels
    left[0] = 1.0
    right[1 if channels > 1 else 0] = 1.0
    return tuple(left), tuple(right)


def downmix_float(data, channels, kind):
    """Converte o bloco do dispositivo para estéreo float, sem descartar o centro nem as laterais."""
    width = 4 if kind == "float" else 2
    frame = channels * width
    usable = len(data) - (len(data) % frame)
    if usable < frame:
        return np.zeros((0, 2), np.float32)
    raw = data[:usable]
    if kind == "float":
        samples = np.frombuffer(raw, dtype=np.float32).astype(np.float32, copy=True)
    else:
        samples = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    frames = samples.reshape(-1, channels)
    left_c, right_c = _layout(channels)
    left = frames @ np.asarray(left_c, dtype=np.float32)
    right = frames @ np.asarray(right_c, dtype=np.float32)
    stereo = np.column_stack((left, right))
    np.clip(stereo, -1.0, 1.0, out=stereo)
    return stereo


def next_chunk(buf, size):
    """Entrega um bloco real. Se ainda não chegou, o buraco é silêncio — nunca o bloco anterior."""
    if len(buf) >= size:
        chunk = bytes(buf[:size])
        del buf[:size]
        return chunk
    return bytes(size)


_PIPE_OUT = 2
_PIPE_CONNECTED = 535
_k32 = ctypes.WinDLL("kernel32", use_last_error=True)
_k32.CreateNamedPipeW.argtypes = [
    wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.DWORD,
    wintypes.DWORD, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p,
]
_k32.CreateNamedPipeW.restype = wintypes.HANDLE
_k32.ConnectNamedPipe.argtypes = [wintypes.HANDLE, ctypes.c_void_p]
_k32.ConnectNamedPipe.restype = wintypes.BOOL
_k32.WriteFile.argtypes = [
    wintypes.HANDLE, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD), ctypes.c_void_p,
]
_k32.WriteFile.restype = wintypes.BOOL


def _pipe_ok(handle):
    if not handle:
        return False
    invalid = int(ctypes.c_void_p(-1).value or 0)
    return int(handle) not in (0, -1, invalid, 0xFFFFFFFF)


def _pipe_write(handle, blob):
    data = bytes(blob)
    wrote = wintypes.DWORD()
    ok = _k32.WriteFile(handle, data, len(data), ctypes.byref(wrote), None)
    return bool(ok) and wrote.value == len(data)


class _WGCSizeInt32(ctypes.Structure):
    _fields_ = [("Width", ctypes.c_int32), ("Height", ctypes.c_int32)]


class _D3D11_TEXTURE2D_DESC(ctypes.Structure):
    _fields_ = [
        ("Width", ctypes.c_uint),
        ("Height", ctypes.c_uint),
        ("MipLevels", ctypes.c_uint),
        ("ArraySize", ctypes.c_uint),
        ("Format", ctypes.c_uint),
        ("SampleDesc_Count", ctypes.c_uint),
        ("SampleDesc_Quality", ctypes.c_uint),
        ("Usage", ctypes.c_uint),
        ("BindFlags", ctypes.c_uint),
        ("CPUAccessFlags", ctypes.c_uint),
        ("MiscFlags", ctypes.c_uint),
    ]


class _D3D11_MAPPED_SUBRESOURCE(ctypes.Structure):
    _fields_ = [
        ("pData", ctypes.c_void_p),
        ("RowPitch", ctypes.c_uint),
        ("DepthPitch", ctypes.c_uint),
    ]


class _WIN32_POINT(ctypes.Structure):
    _fields_ = [("x", wintypes.LONG), ("y", wintypes.LONG)]


class _CURSORINFO(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.DWORD),
        ("flags", wintypes.DWORD),
        ("hCursor", wintypes.HANDLE),
        ("ptScreenPos", _WIN32_POINT),
    ]


class _WGCWindowGrabber:
    """Captura acelerada Windows Graphics Capture. A borda amarela só some do build 20348 em diante."""

    def __init__(self, hwnd):
        self.hwnd = int(hwnd or 0)
        self.d3d_device = ctypes.c_void_p()
        self.d3d_ctx = ctypes.c_void_p()
        self.dxgi_dev = ctypes.c_void_p()
        self.winrt_d3d = ctypes.c_void_p()
        self.item = ctypes.c_void_p()
        self.pool = ctypes.c_void_p()
        self.session = ctypes.c_void_p()
        self.staging = ctypes.c_void_p()
        self.staging_size = (0, 0)
        self.pool_size = (0, 0)
        self.borderless_ok = False
        self.active = False
        self._ro_inited = False
        self.adapter_name = ""
        self.fail_reason = ""

    def _open_d3d_device(self, d3d11):
        """Abre D3D11 na placa dedicada quando o PC tem NVIDIA/AMD + iGPU."""
        self.adapter_name = ""
        ranked = []
        factory = ctypes.c_void_p()
        try:
            dxgi = ctypes.WinDLL("dxgi")
            iid = _guid("770aae78-f26f-4dba-a829-253c83d1b387")
            if dxgi.CreateDXGIFactory1(ctypes.byref(iid), ctypes.byref(factory)) >= 0 and factory.value:
                for adapter_index in range(16):
                    adapter = ctypes.c_void_p()
                    if _com(factory, 7, ctypes.c_long, ctypes.c_uint, ctypes.POINTER(ctypes.c_void_p))(
                        factory, adapter_index, ctypes.byref(adapter),
                    ) < 0 or not adapter.value:
                        break
                    desc = _DXGI_ADAPTER_DESC()
                    if _com(adapter, 8, ctypes.c_long, ctypes.POINTER(_DXGI_ADAPTER_DESC))(
                        adapter, ctypes.byref(desc),
                    ) < 0:
                        _release(adapter)
                        continue
                    score = dxgi_adapter_capture_score(
                        desc.Description, desc.VendorId, desc.DedicatedVideoMemory,
                    )
                    if score < 0:
                        _release(adapter)
                        continue
                    ranked.append((score, str(desc.Description or ""), adapter))
                ranked.sort(key=lambda row: row[0], reverse=True)
                picked = False
                for _score, name, adapter in ranked:
                    if (
                        not picked
                        and d3d11.D3D11CreateDevice(
                            adapter, 0, None, 0x20, None, 0, 7,
                            ctypes.byref(self.d3d_device), None, ctypes.byref(self.d3d_ctx),
                        ) >= 0
                        and self.d3d_device.value
                    ):
                        self.adapter_name = name
                        picked = True
                    _release(adapter)
                ranked.clear()
                if picked:
                    return True
                self.d3d_device = ctypes.c_void_p()
                self.d3d_ctx = ctypes.c_void_p()
        except Exception:
            for _score, _name, adapter in ranked:
                try:
                    if adapter.value:
                        _release(adapter)
                except Exception:
                    pass
            ranked.clear()
            self.d3d_device = ctypes.c_void_p()
            self.d3d_ctx = ctypes.c_void_p()
        finally:
            if factory.value:
                try:
                    _release(factory)
                except Exception:
                    pass

        if d3d11.D3D11CreateDevice(
            None, 1, None, 0x20, None, 0, 7,
            ctypes.byref(self.d3d_device), None, ctypes.byref(self.d3d_ctx),
        ) >= 0 and self.d3d_device.value:
            if not self.adapter_name:
                self.adapter_name = "padrao"
            return True
        return False

    def open(self):
        self.fail_reason = ""
        if not self.hwnd:
            self.fail_reason = "sem-hwnd"
            return False
        try:
            combase = ctypes.WinDLL("combase")
            d3d11 = ctypes.WinDLL("d3d11")
            combase.RoInitialize.argtypes = [ctypes.c_uint32]
            combase.RoInitialize.restype = ctypes.c_long
            if combase.RoInitialize(1) >= 0:
                self._ro_inited = True
            combase.WindowsCreateString.argtypes = [wintypes.LPCWSTR, ctypes.c_uint32, ctypes.POINTER(ctypes.c_void_p)]
            combase.WindowsCreateString.restype = ctypes.c_long
            combase.WindowsDeleteString.argtypes = [ctypes.c_void_p]
            combase.WindowsDeleteString.restype = ctypes.c_long
            combase.RoGetActivationFactory.argtypes = [ctypes.c_void_p, ctypes.POINTER(_GUID), ctypes.POINTER(ctypes.c_void_p)]
            combase.RoGetActivationFactory.restype = ctypes.c_long

            if not self._open_d3d_device(d3d11):
                self.fail_reason = "d3d"
                self.close()
                return False

            iid_dxgi_dev = _guid("54ec77fa-1377-44e6-8c32-88fd5f44c84c")
            if _com(self.d3d_device, 0, ctypes.c_long, ctypes.POINTER(_GUID), ctypes.POINTER(ctypes.c_void_p))(
                self.d3d_device, ctypes.byref(iid_dxgi_dev), ctypes.byref(self.dxgi_dev),
            ) < 0 or not self.dxgi_dev.value:
                self.fail_reason = "dxgi-dev"
                self.close()
                return False

            create_winrt = d3d11.CreateDirect3D11DeviceFromDXGIDevice
            create_winrt.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p)]
            create_winrt.restype = ctypes.c_long
            if create_winrt(self.dxgi_dev, ctypes.byref(self.winrt_d3d)) < 0 or not self.winrt_d3d.value:
                self.fail_reason = "winrt-d3d"
                self.close()
                return False

            iid_interop = _guid("3628E81B-3CAC-4C60-B7F4-23CE0E0C3356")
            iid_item = _guid("79c3f95b-31f7-4ec2-a464-632ef5d30760")
            hs = ctypes.c_void_p()
            cls_item = "Windows.Graphics.Capture.GraphicsCaptureItem"
            combase.WindowsCreateString(cls_item, len(cls_item), ctypes.byref(hs))
            interop = ctypes.c_void_p()
            try:
                combase.RoGetActivationFactory(hs, ctypes.byref(iid_interop), ctypes.byref(interop))
            finally:
                if hs.value:
                    combase.WindowsDeleteString(hs)
            if not interop.value:
                self.fail_reason = "interop"
                self.close()
                return False
            try:
                if _com(interop, 3, ctypes.c_long, wintypes.HWND, ctypes.POINTER(_GUID), ctypes.POINTER(ctypes.c_void_p))(
                    interop, self.hwnd, ctypes.byref(iid_item), ctypes.byref(self.item),
                ) < 0 or not self.item.value:
                    self.fail_reason = "item"
                    self.close()
                    return False
            finally:
                _release(interop)

            sz = _WGCSizeInt32()
            if _com(self.item, 7, ctypes.c_long, ctypes.POINTER(_WGCSizeInt32))(self.item, ctypes.byref(sz)) < 0:
                self.fail_reason = "tamanho"
                self.close()
                return False
            w = max(64, int(sz.Width))
            h = max(64, int(sz.Height))
            sz.Width, sz.Height = w, h
            self.pool_size = (w, h)

            iid_pool_statics2 = _guid("589B103F-6BBC-5DF5-A991-02E28B3B66D5")
            hs2 = ctypes.c_void_p()
            cls_pool = "Windows.Graphics.Capture.Direct3D11CaptureFramePool"
            combase.WindowsCreateString(cls_pool, len(cls_pool), ctypes.byref(hs2))
            pool_statics = ctypes.c_void_p()
            try:
                combase.RoGetActivationFactory(hs2, ctypes.byref(iid_pool_statics2), ctypes.byref(pool_statics))
            finally:
                if hs2.value:
                    combase.WindowsDeleteString(hs2)
            if not pool_statics.value:
                self.fail_reason = "pool-statics"
                self.close()
                return False
            try:
                if _com(
                    pool_statics, 6, ctypes.c_long,
                    ctypes.c_void_p, ctypes.c_int32, ctypes.c_int32, _WGCSizeInt32, ctypes.POINTER(ctypes.c_void_p),
                )(pool_statics, self.winrt_d3d, 87, 2, sz, ctypes.byref(self.pool)) < 0 or not self.pool.value:
                    self.fail_reason = "pool"
                    self.close()
                    return False
            finally:
                _release(pool_statics)

            if _com(self.pool, 10, ctypes.c_long, ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p))(
                self.pool, self.item, ctypes.byref(self.session),
            ) < 0 or not self.session.value:
                self.fail_reason = "sessao"
                self.close()
                return False

            # Cursor capture enabled
            iid_sess2 = _guid("2C39AE40-7D2E-5044-804E-8B6799D4CF9E")
            sess2 = ctypes.c_void_p()
            if _com(self.session, 0, ctypes.c_long, ctypes.POINTER(_GUID), ctypes.POINTER(ctypes.c_void_p))(
                self.session, ctypes.byref(iid_sess2), ctypes.byref(sess2),
            ) >= 0 and sess2.value:
                try:
                    _com(sess2, 7, ctypes.c_long, ctypes.c_ubyte)(sess2, 1)
                finally:
                    _release(sess2)

            # Disable yellow border (IGraphicsCaptureSession3.IsBorderRequired = False)
            # If the OS build doesn't support hiding the border, decline WGC so PrintWindow captures borderlessly!
            iid_sess3 = _guid("F2CDD966-22AE-5EA1-9596-3A289344C3BE")
            sess3 = ctypes.c_void_p()
            if _com(self.session, 0, ctypes.c_long, ctypes.POINTER(_GUID), ctypes.POINTER(ctypes.c_void_p))(
                self.session, ctypes.byref(iid_sess3), ctypes.byref(sess3),
            ) >= 0 and sess3.value:
                try:
                    if _com(sess3, 7, ctypes.c_long, ctypes.c_ubyte)(sess3, 0) >= 0:
                        self.borderless_ok = True
                finally:
                    _release(sess3)

            # Sem API de borda (Windows 10) ou se o sistema recusar, o WGC segue mesmo assim:
            # PrintWindow em jogo DirectX pode travar. Quem decide trocar para o PrintWindow é o
            # WindowVideoFeeder, que antes faz uma prova com prazo (probe_window_printwindow).
            if _com(self.session, 6, ctypes.c_long)(self.session) < 0:
                self.fail_reason = "start"
                self.close()
                return False
            self.active = True
            return True
        except Exception as error:
            self.fail_reason = f"excecao:{type(error).__name__}"
            self.close()
            return False

    def grab_into_hdc(self, hdc_dst, dst_w, dst_h, bmi_ptr, dst_bits_ptr):
        if not self.active or not self.pool.value:
            return False
        frame = ctypes.c_void_p()
        if _com(self.pool, 7, ctypes.c_long, ctypes.POINTER(ctypes.c_void_p))(self.pool, ctypes.byref(frame)) < 0 or not frame.value:
            return False
        surface = ctypes.c_void_p()
        access = ctypes.c_void_p()
        tex = ctypes.c_void_p()
        try:
            if _com(frame, 6, ctypes.c_long, ctypes.POINTER(ctypes.c_void_p))(frame, ctypes.byref(surface)) < 0 or not surface.value:
                return False
            iid_access = _guid("A9B3D012-3DF2-4EE3-B8D1-8695F457D3C1")
            if _com(surface, 0, ctypes.c_long, ctypes.POINTER(_GUID), ctypes.POINTER(ctypes.c_void_p))(
                surface, ctypes.byref(iid_access), ctypes.byref(access),
            ) < 0 or not access.value:
                return False
            iid_tex2d = _guid("6f15aaf2-d208-4e89-9ab4-489535d34f9c")
            if _com(access, 3, ctypes.c_long, ctypes.POINTER(_GUID), ctypes.POINTER(ctypes.c_void_p))(
                access, ctypes.byref(iid_tex2d), ctypes.byref(tex),
            ) < 0 or not tex.value:
                return False
            desc = _D3D11_TEXTURE2D_DESC()
            _com(tex, 10, None, ctypes.POINTER(_D3D11_TEXTURE2D_DESC))(tex, ctypes.byref(desc))
            tw, th = int(desc.Width), int(desc.Height)
            if tw <= 4 or th <= 4:
                return False
            if (tw, th) != self.pool_size:
                self.pool_size = (tw, th)
                sz = _WGCSizeInt32(tw, th)
                _com(self.pool, 6, ctypes.c_long, ctypes.c_void_p, ctypes.c_int32, ctypes.c_int32, _WGCSizeInt32)(
                    self.pool, self.winrt_d3d, 87, 2, sz,
                )
            if not self.staging.value or self.staging_size != (tw, th):
                if self.staging.value:
                    _release(self.staging)
                    self.staging = ctypes.c_void_p()
                sdesc = _D3D11_TEXTURE2D_DESC(tw, th, 1, 1, desc.Format, 1, 0, 3, 0, 0x20000, 0)
                if _com(
                    self.d3d_device, 5, ctypes.c_long,
                    ctypes.POINTER(_D3D11_TEXTURE2D_DESC), ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p),
                )(self.d3d_device, ctypes.byref(sdesc), None, ctypes.byref(self.staging)) < 0 or not self.staging.value:
                    return False
                self.staging_size = (tw, th)

            _com(self.d3d_ctx, 47, None, ctypes.c_void_p, ctypes.c_void_p)(self.d3d_ctx, self.staging, tex)
            mapped = _D3D11_MAPPED_SUBRESOURCE()
            if _com(
                self.d3d_ctx, 14, ctypes.c_long,
                ctypes.c_void_p, ctypes.c_uint, ctypes.c_uint, ctypes.c_uint, ctypes.POINTER(_D3D11_MAPPED_SUBRESOURCE),
            )(self.d3d_ctx, self.staging, 0, 1, 0, ctypes.byref(mapped)) < 0 or not mapped.pData:
                return False
            try:
                blit_fitted_bgra(
                    hdc_dst, dst_bits_ptr, dst_w, dst_h,
                    mapped.pData, int(mapped.RowPitch), tw, th,
                )
                return True
            finally:
                _com(self.d3d_ctx, 15, None, ctypes.c_void_p, ctypes.c_uint)(self.d3d_ctx, self.staging, 0)
        except Exception:
            return False
        finally:
            _release(tex)
            _release(access)
            _release(surface)
            _release(frame)

    def close(self):
        self.active = False
        for attr in ("session", "pool"):
            _winrt_close(getattr(self, attr, None))
        for attr in ("staging", "session", "pool", "item", "winrt_d3d", "dxgi_dev", "d3d_ctx", "d3d_device"):
            ptr = getattr(self, attr, None)
            if ptr is not None and ptr.value:
                try:
                    _release(ptr)
                except Exception:
                    pass
                setattr(self, attr, ctypes.c_void_p())
        if self._ro_inited:
            self._ro_inited = False
            try:
                ctypes.WinDLL("combase").RoUninitialize()
            except Exception:
                pass


WINDOW_GONE_GRACE = 2.0
CLOSED_WINDOW_CHOICE = "Escolhe uma tela"
FALLBACK_IMAGE = "cade-a-live.jpeg"


def window_presence(is_window, is_iconic):
    """A janela minimizada continua a mesma. Só a que deixou de existir conta como fechada."""
    if is_window and is_iconic:
        return "minimized"
    if is_window:
        return "open"
    return "gone"


def replacement_window(known_hwnds, windows, gone_hwnd, pid, exe):
    """A única janela nova do mesmo programa, criada depois que a compartilhada existia."""
    known = set()
    for raw in list(known_hwnds or []) + [gone_hwnd]:
        try:
            hwnd = int(raw or 0)
        except (TypeError, ValueError):
            continue
        if hwnd:
            known.add(hwnd)
    try:
        pid_num = int(pid or 0)
    except (TypeError, ValueError):
        pid_num = 0
    exe_name = str(exe or "").strip().lower()
    fresh = []
    for window in windows or []:
        if not isinstance(window, dict):
            continue
        try:
            hwnd = int(window.get("hwnd") or 0)
            window_pid = int(window.get("pid") or 0)
        except (TypeError, ValueError):
            continue
        if not hwnd or hwnd in known:
            continue
        same_pid = pid_num > 0 and window_pid == pid_num
        same_exe = bool(exe_name) and str(window.get("exe") or "").strip().lower() == exe_name
        if same_pid or same_exe:
            fresh.append(window)
    if len(fresh) == 1:
        return fresh[0]
    return None


WINDOW_REPLACE_STABLE = 0.5


def process_is_running(pid):
    """O processo da janela compartilhada ainda existe."""
    try:
        pid_num = int(pid or 0)
    except (TypeError, ValueError):
        return False
    if pid_num <= 0:
        return False
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel32.GetExitCodeProcess.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
    kernel32.GetExitCodeProcess.restype = wintypes.BOOL
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    handle = kernel32.OpenProcess(0x1000, False, pid_num)
    if not handle:
        return False
    try:
        code = wintypes.DWORD()
        if not kernel32.GetExitCodeProcess(handle, ctypes.byref(code)):
            return False
        return int(code.value) == 259
    finally:
        kernel32.CloseHandle(handle)


def replacement_is_stable(candidate_hwnd, candidate_since, hwnd, now, stable_after=WINDOW_REPLACE_STABLE):
    """A mesma janela nova precisa permanecer um instante antes de ser seguida."""
    try:
        current = int(hwnd or 0)
    except (TypeError, ValueError):
        current = 0
    try:
        previous = int(candidate_hwnd or 0)
    except (TypeError, ValueError):
        previous = 0
    moment = float(now or 0)
    if not current:
        return False, 0, 0.0
    if current != previous:
        return False, current, moment
    since = float(candidate_since or moment)
    return (moment - since) >= float(stable_after), previous, since


def window_gone_action(elapsed, replacement, process_alive, prompted=False, stable=False, grace=WINDOW_GONE_GRACE):
    """Processo vivo espera a janela. Processo morto pede outra tela e não segue mais."""
    if prompted:
        return "wait"
    if replacement and stable and process_alive:
        return "follow"
    if not process_alive and float(elapsed or 0) >= float(grace):
        return "prompt"
    return "wait"


def cover_source_box(src_w, src_h, dst_w, dst_h):
    """Recorte central da arte para preencher o quadro sem esticar."""
    sw = max(1, int(src_w))
    sh = max(1, int(src_h))
    dw = max(1, int(dst_w))
    dh = max(1, int(dst_h))
    if sw * dh > sh * dw:
        crop_h = sh
        crop_w = max(1, min(sw, int(round(sh * dw / float(dh)))))
    else:
        crop_w = sw
        crop_h = max(1, min(sh, int(round(sw * dh / float(dw)))))
    return max(0, (sw - crop_w) // 2), max(0, (sh - crop_h) // 2), crop_w, crop_h


def target_identity(target):
    """Monitor pela posição. Janela pelo identificador, porque o lugar na lista se repete."""
    if not isinstance(target, dict):
        return ()
    if target.get("kind") == "window":
        try:
            hwnd = int(target.get("hwnd") or 0)
        except (TypeError, ValueError):
            hwnd = 0
        return ("window", hwnd)
    try:
        return (
            "screen",
            int(target.get("left") or 0),
            int(target.get("top") or 0),
            int(target.get("width") or 0),
            int(target.get("height") or 0),
        )
    except (TypeError, ValueError):
        return ("screen", 0, 0, 0, 0)


def same_live_target(index, live_index, live_identity, monitors):
    """O mesmo lugar na lista só conta se a janela for a mesma."""
    if index != live_index:
        return False
    if not live_identity:
        return True
    if not isinstance(index, int) or not 0 <= index < len(monitors or []):
        return True
    return target_identity(monitors[index]) == tuple(live_identity)


def load_fallback_bgra(width, height, path=""):
    """A arte de espera no tamanho do quadro, BGRA de cima para baixo."""
    width = max(2, int(width)) & ~1
    height = max(2, int(height)) & ~1
    image_path = path or existing_file(FALLBACK_IMAGE)
    if not image_path:
        return b""
    image = QImage(image_path)
    if image.isNull() or image.width() < 1 or image.height() < 1:
        return b""
    x, y, crop_w, crop_h = cover_source_box(image.width(), image.height(), width, height)
    cropped = image.copy(int(x), int(y), int(crop_w), int(crop_h))
    scaled = cropped.scaled(
        width, height,
        Qt.AspectRatioMode.IgnoreAspectRatio,
        Qt.TransformationMode.SmoothTransformation,
    )
    frame = scaled.convertToFormat(QImage.Format.Format_ARGB32)
    line = int(frame.bytesPerLine())
    view = bytes(frame.constBits())
    out = bytearray(width * height * 4)
    row_bytes = width * 4
    for row in range(height):
        start = row * line
        out[row * row_bytes:(row + 1) * row_bytes] = view[start:start + row_bytes]
    out[3::4] = b"\xff" * (width * height)
    return bytes(out)


def fit_aspect_box(src_w, src_h, dst_w, dst_h):
    """Calcula a caixa centralizada mantendo a proporção da janela dentro do quadro final."""
    sw = max(1, int(src_w))
    sh = max(1, int(src_h))
    dw = max(2, int(dst_w))
    dh = max(2, int(dst_h))
    scale = min(dw / float(sw), dh / float(sh))
    fw = max(2, min(dw, int(round(sw * scale))))
    fh = max(2, min(dh, int(round(sh * scale))))
    return (dw - fw) // 2, (dh - fh) // 2, fw, fh


def blit_fitted_bgra(hdc_dst, dst_bits, dst_w, dst_h, src_ptr, src_pitch, src_w, src_h):
    """Encaixa o quadro na live. No mesmo tamanho, copia. Fora dele, reduz suave, sem pixel pulando."""
    dst_w = max(2, int(dst_w))
    dst_h = max(2, int(dst_h))
    src_w = max(1, int(src_w))
    src_h = max(1, int(src_h))
    src_pitch = max(src_w * 4, int(src_pitch))
    if src_w == dst_w and src_h == dst_h and src_pitch == dst_w * 4:
        ctypes.memmove(dst_bits, src_ptr, dst_w * dst_h * 4)
        return
    gdi32 = ctypes.windll.gdi32
    user32 = ctypes.windll.user32
    header = _BITMAPINFOHEADER()
    header.biSize = ctypes.sizeof(_BITMAPINFOHEADER)
    header.biWidth = src_w
    header.biHeight = -src_h
    header.biPlanes = 1
    header.biBitCount = 32
    bits = ctypes.c_void_p()
    screen = user32.GetDC(None)
    bitmap = gdi32.CreateDIBSection(screen, ctypes.byref(header), 0, ctypes.byref(bits), None, 0)
    source = gdi32.CreateCompatibleDC(screen)
    try:
        if not bitmap or not bits.value or not source:
            return
        gdi32.SelectObject(source, bitmap)
        row_bytes = src_w * 4
        for row in range(src_h):
            ctypes.memmove(bits.value + row * row_bytes, src_ptr + row * src_pitch, row_bytes)
        ox, oy, fw, fh = fit_aspect_box(src_w, src_h, dst_w, dst_h)
        if fw < dst_w or fh < dst_h:
            ctypes.memset(dst_bits, 0, dst_w * dst_h * 4)
        gdi32.SetStretchBltMode(hdc_dst, 4)
        gdi32.SetBrushOrgEx(hdc_dst, 0, 0, None)
        gdi32.StretchBlt(hdc_dst, ox, oy, fw, fh, source, 0, 0, src_w, src_h, 0x00CC0020)
    finally:
        if source:
            gdi32.DeleteDC(source)
        if bitmap:
            gdi32.DeleteObject(bitmap)
        if screen:
            user32.ReleaseDC(None, screen)


def frame_looks_blank(pixels, width, height, samples=12, ceiling=12):
    """Quadro praticamente preto, amostrado num grid, sem varrer a imagem inteira."""
    width = int(width or 0)
    height = int(height or 0)
    if width < 2 or height < 2 or not pixels:
        return False
    if len(pixels) < width * height * 4:
        return False
    count = max(4, int(samples))
    for index in range(count):
        x = (width * (index * 3 + 1)) // (count + 1)
        y = (height * ((index * 5) % count + 1)) // (count + 1)
        offset = (y * width + x) * 4
        if pixels[offset] > ceiling or pixels[offset + 1] > ceiling or pixels[offset + 2] > ceiling:
            return False
    return True


def frame_pointer_blank(bits, width, height, samples=12, ceiling=12):
    width = int(width or 0)
    height = int(height or 0)
    address = int(bits or 0)
    if width < 2 or height < 2 or not address:
        return False
    count = max(4, int(samples))
    for index in range(count):
        x = (width * (index * 3 + 1)) // (count + 1)
        y = (height * ((index * 5) % count + 1)) // (count + 1)
        pixel = (ctypes.c_ubyte * 4).from_address(address + (y * width + x) * 4)
        if pixel[0] > ceiling or pixel[1] > ceiling or pixel[2] > ceiling:
            return False
    return True


class _WIN32_RECT(ctypes.Structure):
    _fields_ = [
        ("left", ctypes.c_long),
        ("top", ctypes.c_long),
        ("right", ctypes.c_long),
        ("bottom", ctypes.c_long),
    ]


PRINTWINDOW_PROBE_TIMEOUT = 1.2
PRINTWINDOW_PROBE_FRAMES = 3
PRINTWINDOW_RATE_SECONDS = 2.0
PRINTWINDOW_RATE_FLOOR = 0.8


def capture_rate_poor(frames, seconds, fps, floor=PRINTWINDOW_RATE_FLOOR):
    """A captura não sustentou o fps pedido: quadros entregues abaixo do esperado.

    Um PrintWindow rápido num quadro isolado não garante taxa: em fullhd o custo por
    quadro passa do intervalo e a transmissão vira VFR (GOP de 60 quadros esticado para
    1,5 s), o que desmonta as partes do HLS e enrosca a live de todo mundo. A conta da
    taxa real decide a troca para o WGC."""
    span = float(seconds or 0)
    if span <= 0:
        return False
    wanted = float(fps or 30) * span * max(0.1, float(floor))
    return float(frames or 0) < wanted


def probe_window_printwindow(hwnd, timeout_s=PRINTWINDOW_PROBE_TIMEOUT,
                             frames=PRINTWINDOW_PROBE_FRAMES):
    """Alguns quadros da janela pelo PrintWindow, com prazo: (estado, segundos/quadro).

    estado: "ok" (tem imagem), "preto" (pintou tudo preto), "falhou" (não pintou) ou
    "travou" (não voltou no prazo). Jogo que engancha o PrintWindow não pode segurar a
    transmissão: o prazo devolve o controle e a captura volta para o WGC.

    O tempo volta por quadro (média): um quadro sozinho pode enganar a prova, e é a taxa
    que diz se a janela aguenta o fps do fullhd."""
    hwnd = int(hwnd or 0)
    if not hwnd:
        return "falhou", 0.0
    try:
        user32 = ctypes.windll.user32
        gdi32 = ctypes.windll.gdi32
        box = _WIN32_RECT()
        cw = ch = 0
        if user32.GetClientRect(hwnd, ctypes.byref(box)):
            cw = int(box.right - box.left)
            ch = int(box.bottom - box.top)
        flags = 3  # PW_CLIENTONLY | PW_RENDERFULLCONTENT
        if cw <= 8 or ch <= 8:
            frame = _WIN32_RECT()
            if user32.GetWindowRect(hwnd, ctypes.byref(frame)):
                cw = int(frame.right - frame.left)
                ch = int(frame.bottom - frame.top)
            flags = 2  # PW_RENDERFULLCONTENT
        if cw <= 8 or ch <= 8:
            return "falhou", 0.0
        screen_dc = user32.GetDC(None)
        mem_dc = gdi32.CreateCompatibleDC(screen_dc)
        bmi = _BITMAPINFOHEADER()
        bmi.biSize = ctypes.sizeof(_BITMAPINFOHEADER)
        bmi.biWidth = cw
        bmi.biHeight = -ch
        bmi.biPlanes = 1
        bmi.biBitCount = 32
        bmi.biCompression = 0
        bits = ctypes.c_void_p()
        bitmap = gdi32.CreateDIBSection(screen_dc, ctypes.byref(bmi), 0, ctypes.byref(bits), None, 0)
        if not mem_dc or not bitmap or not bits.value:
            if bitmap:
                gdi32.DeleteObject(bitmap)
            if mem_dc:
                gdi32.DeleteDC(mem_dc)
            if screen_dc:
                user32.ReleaseDC(None, screen_dc)
            return "falhou", 0.0
        old = gdi32.SelectObject(mem_dc, bitmap)
        answer = {"painted": 0}
        limit = max(0.2, float(timeout_s))
        started = time.perf_counter()

        def paint():
            for _ in range(max(1, int(frames or 1))):
                try:
                    if not bool(user32.PrintWindow(hwnd, mem_dc, flags)):
                        break
                except Exception:
                    break
                answer["painted"] += 1
                if time.perf_counter() - started >= limit:
                    break

        worker = threading.Thread(target=paint, daemon=True)
        worker.start()
        worker.join(limit + 0.2)
        seconds = time.perf_counter() - started
        if worker.is_alive():
            # A linha ainda pode estar dentro do PrintWindow: não apaga o que ela usa.
            return "travou", seconds
        painted = int(answer["painted"])
        try:
            if painted <= 0:
                return "falhou", seconds
            per_frame = seconds / float(painted)
            return ("preto" if frame_pointer_blank(bits.value, cw, ch) else "ok"), per_frame
        finally:
            if old:
                gdi32.SelectObject(mem_dc, old)
            gdi32.DeleteObject(bitmap)
            gdi32.DeleteDC(mem_dc)
            user32.ReleaseDC(None, screen_dc)
    except Exception:
        return "falhou", 0.0


def process_is_elevated():
    try:
        return bool(ctypes.windll.shell32.IsUserAnAdmin())
    except Exception:
        return False


def relaunch_elevated():
    """Abre de novo pelo controle de conta do Windows. Não mexe no jogo."""
    shell32 = ctypes.windll.shell32
    shell32.ShellExecuteW.argtypes = [
        wintypes.HWND, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.LPCWSTR, ctypes.c_int,
    ]
    shell32.ShellExecuteW.restype = wintypes.HINSTANCE
    if getattr(sys, "frozen", False):
        exe = sys.executable
        params = None
    else:
        exe = sys.executable
        params = f'"{os.path.abspath(__file__)}"'
    result = shell32.ShellExecuteW(None, "runas", exe, params, None, 1)
    return int(result) > 32


def program_sound_label(window):
    title = " ".join(str(window.get("title") or "").split())
    if len(title) > 44:
        title = title[:41].rstrip() + "..."
    exe = str(window.get("exe") or "").strip()
    if exe and title:
        return f"{title} ({exe})"
    return exe or title or "Programa"


def group_sound_sources(device_names, windows, query=""):
    """Dispositivos primeiro. Depois um som por processo, com busca nos dois."""
    needle = " ".join(str(query or "").strip().lower().split())
    devices = [
        {"label": "Sem som do PC", "token": "", "pid": 0},
        {"label": WINDOW_AUDIO_LABEL, "token": WINDOW_AUDIO_TOKEN, "pid": 0},
    ]
    for name in device_names or []:
        label = playback_label(name)
        devices.append({"label": label, "token": name, "pid": 0})
    programs = []
    seen = set()
    used_labels = {item["label"] for item in devices}
    for window in windows or []:
        if not isinstance(window, dict) or window.get("kind") != "window":
            continue
        try:
            pid = int(window.get("pid") or 0)
        except (TypeError, ValueError):
            continue
        exe = str(window.get("exe") or "").strip()
        if not pid or not exe or pid in seen:
            continue
        seen.add(pid)
        label = program_sound_label(window)
        if label in used_labels:
            label = f"{label} [{pid}]"
        used_labels.add(label)
        programs.append({"label": label, "token": "exe:" + exe.lower(), "pid": pid, "exe": exe})
    if needle:
        devices = [item for item in devices if needle in item["label"].lower() or needle in str(item["token"]).lower()]
        programs = [
            item for item in programs
            if needle in item["label"].lower() or needle in item.get("exe", "").lower()
        ]
    return devices, programs


def resolve_program_pid(exe, windows, remembered_pid=0, alive=None):
    """O processo escolhido continua. Se ele morreu, entra outro do mesmo programa."""
    exe_name = str(exe or "").strip().lower()

    def is_alive(pid):
        if not pid:
            return False
        if alive is None:
            return process_is_running(pid)
        return bool(alive(pid))

    remembered = 0
    try:
        remembered = int(remembered_pid or 0)
    except (TypeError, ValueError):
        remembered = 0
    if remembered and is_alive(remembered):
        return remembered
    for window in windows or []:
        if not isinstance(window, dict):
            continue
        if str(window.get("exe") or "").strip().lower() != exe_name:
            continue
        try:
            pid = int(window.get("pid") or 0)
        except (TypeError, ValueError):
            continue
        if is_alive(pid):
            return pid
    return 0


class WindowVideoFeeder:
    """Captura somente a janela/jogo escolhido e entrega quadros BGRA contínuos.

    Sem borda amarela sempre que o Windows deixar: no Windows 11 o WGC esconde a borda;
    no Windows 10 a janela vai pelo PrintWindow, com uma prova de ~1 s antes."""

    def __init__(self, hwnd, pipe_name, width, height, fps, pid=0, exe="",
                 border_mode=BORDER_MODE_AUTO, border_memory=None, remember_border=None):
        self.hwnd = int(hwnd or 0)
        self.pid = int(pid or 0)
        self.exe = str(exe or "")
        self.border_mode = border_mode_from_setting(border_mode)
        self.border_memory = dict(border_memory) if isinstance(border_memory, dict) else {}
        self.remember_border = remember_border
        self.pipe_name = pipe_name
        self.width = max(2, int(width) & ~1)
        self.height = max(2, int(height) & ~1)
        self.fps = max(1, int(fps))
        self.pipe = None
        self.stop = False
        self.thread = None
        self.notice = None
        self._prompted = False
        self._seen = {self.hwnd} if self.hwnd else set()
        self._seen_at = 0.0
        self._gone_at = None
        self._lookup_at = 0.0
        self._frozen = None
        self._candidate_hwnd = 0
        self._candidate_since = 0.0
        self._waiting_note = False

    def remember_open_siblings(self):
        if self._gone_at is not None or self._prompted:
            return
        now = time.perf_counter()
        if now - self._seen_at < 0.5:
            return
        self._seen_at = now
        self._remember_siblings()

    def take_notice(self):
        notice = self.notice
        self.notice = None
        return notice

    def _card_bytes(self, frame_bytes):
        card = getattr(self, "_fallback_card_bytes", None)
        if card is not None:
            return card
        try:
            card = load_fallback_bgra(self.width, self.height)
        except Exception:
            card = b""
        if len(card) != frame_bytes:
            card = b""
        self._fallback_card_bytes = card
        return card

    def _watch_blank(self, bits, _nbytes, now):
        try:
            blank = frame_pointer_blank(bits, self.width, self.height)
        except Exception:
            return
        if not blank:
            self._blank_since = None
            self._blank_noted = False
            return
        if self._blank_since is None:
            self._blank_since = now
        if self._blank_noted or now - self._blank_since < 1.5:
            return
        self._blank_noted = True
        if self.notice is None:
            self.notice = ("black", None)

    def _remember_siblings(self):
        try:
            windows = list_windows()
        except Exception:
            return
        exe_name = self.exe.strip().lower()
        for window in windows:
            try:
                hwnd = int(window.get("hwnd") or 0)
                window_pid = int(window.get("pid") or 0)
            except (TypeError, ValueError):
                continue
            if not hwnd:
                continue
            same_pid = self.pid > 0 and window_pid == self.pid
            same_exe = bool(exe_name) and str(window.get("exe") or "").strip().lower() == exe_name
            if hwnd == self.hwnd or same_pid or same_exe:
                self._seen.add(hwnd)

    def _adopt(self, window):
        try:
            self.hwnd = int(window.get("hwnd") or 0)
            self.pid = int(window.get("pid") or self.pid or 0)
        except (TypeError, ValueError):
            return
        self.exe = str(window.get("exe") or self.exe or "")
        if self.hwnd:
            self._seen.add(self.hwnd)

    def _remembered_capture(self):
        """O que a config guardou para este programa: "printwindow", "wgc" ou nada."""
        name = self.exe.strip().lower()
        if not name:
            return ""
        return str(self.border_memory.get(name) or "").strip().lower()

    def _keep_capture_memory(self, value):
        """Guarda qual captura deu certo para este programa (config.json)."""
        if value not in ("printwindow", "wgc"):
            return
        name = self.exe.strip().lower()
        if not name or self._remembered_capture() == value:
            return
        self.border_memory[name] = value
        hook = self.remember_border
        if hook is None:
            return
        try:
            hook(name, value)
        except Exception:
            pass

    def _probe_printwindow(self):
        """Prova de ~1 s (alguns quadros): o PrintWindow dá conta desta janela? (escolha, motivo)."""
        state, seconds = probe_window_printwindow(self.hwnd)
        verdict = probe_verdict(state, seconds, self.fps)
        if state == "ok":
            self._keep_capture_memory(verdict)
        elif state in ("falhou", "travou"):
            self._keep_capture_memory("wgc")
        return verdict, probe_log_motivo(state, seconds)

    def _capture_choice(self):
        """Como pegar esta janela: "printwindow" (sem borda) ou "wgc" (rápido)."""
        remembered = self._remembered_capture()
        plan = window_capture_plan(self.border_mode, remembered, borderless_capture_supported())
        if plan == "printwindow":
            if border_mode_from_setting(self.border_mode) == BORDER_MODE_BORDERLESS:
                # Escolha do usuário, mas PrintWindow travado engancha a transmissão inteira:
                # a prova com prazo decide se dá para ir sem borda.
                state, seconds = probe_window_printwindow(self.hwnd)
                if state == "travou":
                    self._keep_capture_memory("wgc")
                    return "wgc", probe_log_motivo(state, seconds)
            return "printwindow", ("lembrado" if remembered == "printwindow" else "escolha")
        if plan == "wgc":
            if border_mode_from_setting(self.border_mode) == BORDER_MODE_PERFORMANCE:
                return "wgc", "escolha"
            return "wgc", ("lembrado" if remembered == "wgc" else "borda-oculta")
        return self._probe_printwindow()

    def open_pipe(self):
        self.close()
        self.stop = False
        buf_sz = max(1 << 22, self.width * self.height * 4 * 2)
        handle = _k32.CreateNamedPipeW(self.pipe_name, _PIPE_OUT, 0, 1, buf_sz, 65536, 0, None)
        if not _pipe_ok(handle):
            raise OSError(f"não abri o cano de vídeo da janela ({ctypes.get_last_error()})")
        self.pipe = handle
        self.thread = threading.Thread(target=self._run, daemon=True)
        self.thread.start()

    def _run(self):
        handle = self.pipe
        if not _pipe_ok(handle):
            return
        connected = _k32.ConnectNamedPipe(handle, None)
        if not connected and ctypes.get_last_error() not in (0, _PIPE_CONNECTED):
            return

        user32 = ctypes.windll.user32
        gdi32 = ctypes.windll.gdi32

        class RECT(ctypes.Structure):
            _fields_ = [
                ("left", ctypes.c_long),
                ("top", ctypes.c_long),
                ("right", ctypes.c_long),
                ("bottom", ctypes.c_long),
            ]

        screen_dc = user32.GetDC(None)
        dst_dc = gdi32.CreateCompatibleDC(screen_dc)
        bmi = _BITMAPINFOHEADER()
        bmi.biSize = ctypes.sizeof(_BITMAPINFOHEADER)
        bmi.biWidth = self.width
        bmi.biHeight = -self.height
        bmi.biPlanes = 1
        bmi.biBitCount = 32
        bmi.biCompression = 0
        dst_bits = ctypes.c_void_p()
        dst_bmp = gdi32.CreateDIBSection(screen_dc, ctypes.byref(bmi), 0, ctypes.byref(dst_bits), None, 0)
        old_dst = gdi32.SelectObject(dst_dc, dst_bmp)
        gdi32.SetStretchBltMode(dst_dc, 3)

        src_dc = gdi32.CreateCompatibleDC(screen_dc)
        src_bmp = None
        old_src = None
        src_size = (0, 0)

        frame_bytes = self.width * self.height * 4
        if dst_bits.value:
            ctypes.memset(dst_bits.value, 0, frame_bytes)

        wgc = _WGCWindowGrabber(self.hwnd)
        choice, motivo = self._capture_choice()
        use_wgc = wgc.open() if choice == "wgc" else False
        if (
            choice == "wgc"
            and use_wgc
            and not wgc.borderless_ok
            and border_mode_from_setting(self.border_mode) == BORDER_MODE_AUTO
        ):
            # O sistema diz ter a API da borda mas recusou esconder: vale a prova do PrintWindow.
            wgc.close()
            wgc = _WGCWindowGrabber(self.hwnd)
            choice, motivo = self._probe_printwindow()
            use_wgc = wgc.open() if choice == "wgc" else False
        if use_wgc:
            borda = "oculta" if wgc.borderless_ok else "amarela"
            log_event(
                f"janela wgc gpu={wgc.adapter_name or '?'} borda={borda} motivo={motivo} "
                f"hwnd={self.hwnd} pid={self.pid} exe={self.exe or '-'} fps={self.fps}"
            )
        else:
            if not motivo or motivo == "wgc":
                motivo = wgc.fail_reason or motivo or "?"
            log_event(
                f"janela PrintWindow motivo={motivo} "
                f"hwnd={self.hwnd} pid={self.pid} exe={self.exe or '-'} fps={self.fps}"
            )
        wgc_miss = 0
        pw_miss = 0
        miss_limit = wgc_miss_limit(self.fps)
        rate_frames = 0
        rate_since = 0.0
        rate_poor = 0
        rate_fallback = False

        def client_size():
            box = RECT()
            cw = ch = 0
            if user32.GetClientRect(self.hwnd, ctypes.byref(box)):
                cw = int(box.right - box.left)
                ch = int(box.bottom - box.top)
            if cw <= 8 or ch <= 8:
                frame = RECT()
                if user32.GetWindowRect(self.hwnd, ctypes.byref(frame)):
                    cw = int(frame.right - frame.left)
                    ch = int(frame.bottom - frame.top)
            return cw, ch

        opened_w, opened_h = client_size()
        size_sample = (opened_w, opened_h) if opened_w > 8 and opened_h > 8 else (0, 0)
        size_since = time.perf_counter()
        fitted_size = size_sample if size_sample != (0, 0) else None

        interval = 1.0 / float(self.fps)
        next_at = time.perf_counter()
        wrote = wintypes.DWORD(0)

        try:
            while not self.stop:
                now = time.perf_counter()
                delay = next_at - now
                if delay > 0:
                    time.sleep(delay if delay < interval else interval)
                    continue
                next_at += interval
                if time.perf_counter() - next_at > interval * 3:
                    next_at = time.perf_counter()

                grabbed = False
                alive = bool(user32.IsWindow(self.hwnd))
                iconic = bool(alive and user32.IsIconic(self.hwnd))
                presence = window_presence(alive, iconic)
                if presence == "open":
                    self._gone_at = None
                    self._frozen = None
                    self._candidate_hwnd = 0
                    self._candidate_since = 0.0
                    self._waiting_note = False
                    cw, ch = client_size()
                    size_sample, size_since, settled = size_hold(size_sample, size_since, cw, ch, now)
                    if use_wgc and settled and settled != fitted_size:
                        wgc.close()
                        wgc = _WGCWindowGrabber(self.hwnd)
                        use_wgc = wgc.open()
                        wgc_miss = 0
                        fitted_size = settled
                        src_size = (0, 0)
                    if use_wgc:
                        grabbed = wgc.grab_into_hdc(dst_dc, self.width, self.height, ctypes.byref(bmi), dst_bits.value)
                        if grabbed:
                            self._wgc_seen = True
                            wgc_miss = 0
                        else:
                            wgc_miss += 1
                            if wgc_miss >= miss_limit:
                                log_event(
                                    f"wgc sem quadro, PrintWindow gpu={wgc.adapter_name or '?'} "
                                    f"miss={wgc_miss} hwnd={self.hwnd} exe={self.exe or '-'}"
                                )
                                wgc.close()
                                use_wgc = False
                                wgc_miss = 0
                    if not grabbed and not use_wgc:
                        crect = RECT()
                        user32.GetClientRect(self.hwnd, ctypes.byref(crect))
                        cw = int(crect.right - crect.left)
                        ch = int(crect.bottom - crect.top)
                        flags = 3  # PW_CLIENTONLY | PW_RENDERFULLCONTENT
                        if cw <= 8 or ch <= 8:
                            wrect = RECT()
                            user32.GetWindowRect(self.hwnd, ctypes.byref(wrect))
                            cw = int(wrect.right - wrect.left)
                            ch = int(wrect.bottom - wrect.top)
                            flags = 2  # PW_RENDERFULLCONTENT
                        if cw > 8 and ch > 8:
                            if (cw, ch) != src_size or not src_bmp:
                                if old_src:
                                    gdi32.SelectObject(src_dc, old_src)
                                if src_bmp:
                                    gdi32.DeleteObject(src_bmp)
                                src_bmp = gdi32.CreateCompatibleBitmap(screen_dc, cw, ch)
                                old_src = gdi32.SelectObject(src_dc, src_bmp)
                                src_size = (cw, ch)
                            if user32.PrintWindow(self.hwnd, src_dc, flags):
                                ci = _CURSORINFO()
                                ci.cbSize = ctypes.sizeof(_CURSORINFO)
                                if user32.GetCursorInfo(ctypes.byref(ci)) and (ci.flags & 1):
                                    pt = _WIN32_POINT(ci.ptScreenPos.x, ci.ptScreenPos.y)
                                    if user32.ScreenToClient(self.hwnd, ctypes.byref(pt)):
                                        if 0 <= pt.x < cw and 0 <= pt.y < ch:
                                            user32.DrawIconEx(src_dc, pt.x, pt.y, ci.hCursor, 0, 0, 0, None, 3)
                                ox, oy, fw, fh = fit_aspect_box(cw, ch, self.width, self.height)
                                if fw < self.width or fh < self.height:
                                    ctypes.memset(dst_bits.value, 0, frame_bytes)
                                if (ox, oy) == (0, 0) and (fw, fh) == (cw, ch):
                                    # Mesmo tamanho: cópia direta. O StretchBlt custa o dobro
                                    # e o quadro do fullhd não cabe mais no intervalo do fps.
                                    gdi32.BitBlt(dst_dc, 0, 0, fw, fh, src_dc, 0, 0, 0x00CC0020)
                                else:
                                    # COLORONCOLOR (3): no 1080p mediu 16-22 ms contra 36-43 ms
                                    # do HALFTONE (4). É a diferença entre 60 fps e ~25 fps.
                                    gdi32.SetStretchBltMode(dst_dc, 3)
                                    gdi32.StretchBlt(
                                        dst_dc, ox, oy, fw, fh, src_dc, 0, 0, cw, ch, 0x00CC0020
                                    )
                                grabbed = True
                                pw_miss = 0
                                if rate_since <= 0.0:
                                    rate_since = now
                                rate_frames += 1
                                span = now - rate_since
                                if span >= PRINTWINDOW_RATE_SECONDS:
                                    slow = capture_rate_poor(rate_frames, span, self.fps)
                                    rate_poor = rate_poor + 1 if slow else 0
                                    if (
                                        rate_poor >= 2
                                        and not rate_fallback
                                        and border_mode_from_setting(self.border_mode) != BORDER_MODE_BORDERLESS
                                    ):
                                        # Dois períodos seguidos abaixo do fps: o GOP estica, as
                                        # partes do HLS desmontam e a live de todos enrosca.
                                        rate_fallback = True
                                        log_event(
                                            f"PrintWindow lento para {self.fps}fps "
                                            f"taxa={rate_frames / span:.0f}fps, volta o wgc "
                                            f"hwnd={self.hwnd} exe={self.exe or '-'}"
                                        )
                                        self._keep_capture_memory("wgc")
                                        wgc.close()
                                        wgc = _WGCWindowGrabber(self.hwnd)
                                        use_wgc = wgc.open()
                                        wgc_miss = 0
                                    rate_frames = 0
                                    rate_since = now
                            else:
                                pw_miss += 1
                                forced = border_mode_from_setting(self.border_mode) == BORDER_MODE_BORDERLESS
                                if pw_miss >= miss_limit and not forced:
                                    # O jogo parou de aceitar o PrintWindow: antes imagem preta que travada.
                                    log_event(
                                        f"PrintWindow sem quadro, volta o wgc borda=amarela "
                                        f"miss={pw_miss} hwnd={self.hwnd} exe={self.exe or '-'}"
                                    )
                                    pw_miss = 0
                                    self._keep_capture_memory("wgc")
                                    wgc.close()
                                    wgc = _WGCWindowGrabber(self.hwnd)
                                    use_wgc = wgc.open()
                    if dst_bits.value and (grabbed or getattr(self, "_wgc_seen", False)):
                        self._watch_blank(dst_bits.value, frame_bytes, now)
                elif presence == "minimized":
                    self._gone_at = None
                else:
                    if self._gone_at is None:
                        self._gone_at = now
                        if dst_bits.value and self._frozen is None:
                            self._frozen = ctypes.string_at(dst_bits.value, frame_bytes)
                    if now - self._lookup_at >= 0.1:
                        self._lookup_at = now
                        try:
                            found = replacement_window(
                                self._seen, list_windows(), self.hwnd, self.pid, self.exe,
                            )
                        except Exception:
                            found = None
                        try:
                            alive_proc = process_is_running(self.pid)
                        except Exception:
                            alive_proc = False
                        found_hwnd = 0
                        if isinstance(found, dict):
                            try:
                                found_hwnd = int(found.get("hwnd") or 0)
                            except (TypeError, ValueError):
                                found_hwnd = 0
                        stable, self._candidate_hwnd, self._candidate_since = replacement_is_stable(
                            self._candidate_hwnd, self._candidate_since, found_hwnd, now,
                        )
                        action = window_gone_action(
                            now - self._gone_at, found, alive_proc, self._prompted, stable,
                        )
                        if action == "follow" and found:
                            self._adopt(found)
                            wgc.close()
                            wgc = _WGCWindowGrabber(self.hwnd)
                            choice, motivo = self._capture_choice()
                            use_wgc = wgc.open() if choice == "wgc" else False
                            if use_wgc:
                                borda = "oculta" if wgc.borderless_ok else "amarela"
                                log_event(
                                    f"janela wgc gpu={wgc.adapter_name or '?'} borda={borda} motivo={motivo} "
                                    f"hwnd={self.hwnd} pid={self.pid} exe={self.exe or '-'} fps={self.fps}"
                                )
                            else:
                                if not motivo or motivo == "wgc":
                                    motivo = wgc.fail_reason or motivo or "?"
                                log_event(
                                    f"janela PrintWindow motivo={motivo} "
                                    f"hwnd={self.hwnd} pid={self.pid} exe={self.exe or '-'} fps={self.fps}"
                                )
                            wgc_miss = 0
                            src_size = (0, 0)
                            fresh_w, fresh_h = client_size()
                            size_sample = (fresh_w, fresh_h) if fresh_w > 8 and fresh_h > 8 else (0, 0)
                            size_since = now
                            fitted_size = size_sample if size_sample != (0, 0) else None
                            self._gone_at = None
                            self._frozen = None
                            self._candidate_hwnd = 0
                            self._candidate_since = 0.0
                            self._waiting_note = False
                            self.notice = ("follow", dict(found))
                        elif action == "prompt" and not self._prompted:
                            self._prompted = True
                            self._waiting_note = False
                            self.notice = ("prompt", None)
                        elif action == "wait" and alive_proc and not self._waiting_note and self.notice is None:
                            self._waiting_note = True
                            self.notice = ("waiting", None)
                    if dst_bits.value:
                        card = self._card_bytes(frame_bytes)
                        if card:
                            ctypes.memmove(dst_bits.value, card, frame_bytes)
                        elif self._frozen:
                            ctypes.memmove(dst_bits.value, self._frozen, frame_bytes)

                if not _k32.WriteFile(handle, dst_bits, frame_bytes, ctypes.byref(wrote), None):
                    break
        finally:
            wgc.close()
            if old_src:
                gdi32.SelectObject(src_dc, old_src)
            if src_bmp:
                gdi32.DeleteObject(src_bmp)
            gdi32.DeleteDC(src_dc)
            if old_dst:
                gdi32.SelectObject(dst_dc, old_dst)
            if dst_bmp:
                gdi32.DeleteObject(dst_bmp)
            gdi32.DeleteDC(dst_dc)
            user32.ReleaseDC(None, screen_dc)

    def close(self):
        self.stop = True
        handle = self.pipe
        self.pipe = None
        if handle:
            try:
                ctypes.windll.kernel32.CancelIoEx(int(handle), None)
            except Exception:
                pass
            try:
                ctypes.windll.kernel32.CloseHandle(int(handle))
            except Exception:
                pass
        thread = self.thread
        self.thread = None
        if thread is not None and thread is not threading.current_thread():
            thread.join(timeout=1)


class _WASAPI_WAVEFORMATEX(ctypes.Structure):
    _fields_ = [
        ("wFormatTag", wintypes.WORD),
        ("nChannels", wintypes.WORD),
        ("nSamplesPerSec", wintypes.DWORD),
        ("nAvgBytesPerSec", wintypes.DWORD),
        ("nBlockAlign", wintypes.WORD),
        ("wBitsPerSample", wintypes.WORD),
        ("cbSize", wintypes.WORD),
    ]


class _AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS(ctypes.Structure):
    _fields_ = [
        ("TargetProcessId", wintypes.DWORD),
        ("ProcessLoopbackMode", ctypes.c_int),
    ]


class _AUDIOCLIENT_ACTIVATION_PARAMS(ctypes.Structure):
    _fields_ = [
        ("ActivationType", ctypes.c_int),
        ("ProcessLoopbackParams", _AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS),
    ]


class _PROPVARIANT_BLOB(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.ULONG),
        ("pBlobData", ctypes.c_void_p),
    ]


class _WASAPI_PROPVARIANT(ctypes.Structure):
    _fields_ = [
        ("vt", wintypes.USHORT),
        ("wReserved1", wintypes.USHORT),
        ("wReserved2", wintypes.USHORT),
        ("wReserved3", wintypes.USHORT),
        ("blob", _PROPVARIANT_BLOB),
    ]


_QI_T = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p, ctypes.POINTER(_GUID), ctypes.POINTER(ctypes.c_void_p))
_ADDREF_T = ctypes.WINFUNCTYPE(wintypes.ULONG, ctypes.c_void_p)
_RELEASE_T = ctypes.WINFUNCTYPE(wintypes.ULONG, ctypes.c_void_p)
_COMPLETED_T = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p, ctypes.c_void_p)


class _ActivateHandlerVtbl(ctypes.Structure):
    _fields_ = [
        ("QueryInterface", _QI_T),
        ("AddRef", _ADDREF_T),
        ("Release", _RELEASE_T),
        ("ActivateCompleted", _COMPLETED_T),
    ]


class _ActivateHandlerObj(ctypes.Structure):
    _fields_ = [("lpVtbl", ctypes.POINTER(_ActivateHandlerVtbl))]


class ProcessLoopbackStream:
    """Captura de som isolada de um único processo (PID) via WASAPI Process Loopback."""

    def __init__(self, pid):
        self.pid = int(pid or 0)
        self.audio_client = ctypes.c_void_p()
        self.capture_client = ctypes.c_void_p()
        self.event = None
        self._spartan_closed = False
        self._open()

    def _open(self):
        if self.pid <= 0:
            raise RuntimeError("Nenhuma janela selecionada para capturar o som.")
        ole32 = ctypes.windll.ole32
        mmdevapi = ctypes.windll.mmdevapi
        kernel32 = ctypes.windll.kernel32
        ole32.CoInitializeEx(None, 0)

        iid_unknown = _guid("00000000-0000-0000-C000-000000000046")
        iid_agile = _guid("94ea2b94-e9cc-49e0-c0ff-ee64ca8f5b90")
        iid_handler = _guid("41D949AB-9862-444A-80F6-C261334DA5EB")
        iid_audio_client = _guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2")
        iid_capture_client = _guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317")

        done_event = kernel32.CreateEventW(None, True, False, None)

        @_QI_T
        def _qi(this, riid, ppv):
            if not ppv:
                return -2147467261
            raw = bytes(riid.contents)
            if raw in (bytes(iid_unknown), bytes(iid_handler), bytes(iid_agile)):
                ppv[0] = this
                return 0
            ppv[0] = None
            return -2147467262

        @_ADDREF_T
        def _addref(_this):
            return 1

        @_RELEASE_T
        def _release_cb(_this):
            return 1

        @_COMPLETED_T
        def _completed(_this, _op):
            kernel32.SetEvent(done_event)
            return 0

        vtbl = _ActivateHandlerVtbl(_qi, _addref, _release_cb, _completed)
        handler = _ActivateHandlerObj(ctypes.pointer(vtbl))

        params = _AUDIOCLIENT_ACTIVATION_PARAMS(
            1, _AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS(self.pid, 0),
        )
        prop = _WASAPI_PROPVARIANT(
            65, 0, 0, 0, _PROPVARIANT_BLOB(ctypes.sizeof(params), ctypes.addressof(params)),
        )

        activate_fn = mmdevapi.ActivateAudioInterfaceAsync
        activate_fn.argtypes = [
            wintypes.LPCWSTR,
            ctypes.POINTER(_GUID),
            ctypes.POINTER(_WASAPI_PROPVARIANT),
            ctypes.c_void_p,
            ctypes.POINTER(ctypes.c_void_p),
        ]
        activate_fn.restype = ctypes.c_long

        op_ptr = ctypes.c_void_p()
        try:
            hr = activate_fn(
                "VAD\\Process_Loopback",
                ctypes.byref(iid_audio_client),
                ctypes.byref(prop),
                ctypes.addressof(handler),
                ctypes.byref(op_ptr),
            )
            if hr < 0 or not op_ptr.value:
                raise RuntimeError("O Windows não abriu o som exclusivo desta janela.")
            kernel32.WaitForSingleObject(done_event, 3000)
            hr_act = ctypes.c_long(-1)
            hr2 = _com(
                op_ptr, 3, ctypes.c_long,
                ctypes.POINTER(ctypes.c_long), ctypes.POINTER(ctypes.c_void_p),
            )(op_ptr, ctypes.byref(hr_act), ctypes.byref(self.audio_client))
            if hr2 < 0 or hr_act.value < 0 or not self.audio_client.value:
                raise RuntimeError("Não consegui abrir o som exclusivo desta janela.")
        finally:
            if op_ptr.value:
                _release(op_ptr)
            if done_event:
                kernel32.CloseHandle(done_event)

        wfx = _WASAPI_WAVEFORMATEX(3, 2, AUDIO_RATE, AUDIO_RATE * 8, 8, 32, 0)
        flags = 0x00020000 | 0x00040000 | 0x80000000 | 0x08000000
        hr_init = _com(
            self.audio_client, 3, ctypes.c_long,
            ctypes.c_int, wintypes.DWORD, ctypes.c_longlong, ctypes.c_longlong,
            ctypes.POINTER(_WASAPI_WAVEFORMATEX), ctypes.c_void_p,
        )(self.audio_client, 0, flags, 200000, 0, ctypes.byref(wfx), None)
        if hr_init < 0:
            self.close()
            raise RuntimeError("Formato de som da janela não suportado.")

        self.event = kernel32.CreateEventW(None, False, False, None)
        if _com(self.audio_client, 13, ctypes.c_long, wintypes.HANDLE)(self.audio_client, self.event) < 0:
            self.close()
            raise RuntimeError("Falha ao vincular evento de som da janela.")

        if _com(
            self.audio_client, 14, ctypes.c_long,
            ctypes.POINTER(_GUID), ctypes.POINTER(ctypes.c_void_p),
        )(self.audio_client, ctypes.byref(iid_capture_client), ctypes.byref(self.capture_client)) < 0 or not self.capture_client.value:
            self.close()
            raise RuntimeError("Não consegui iniciar o leitor de som da janela.")

        if _com(self.audio_client, 10, ctypes.c_long)(self.audio_client) < 0:
            self.close()
            raise RuntimeError("Não consegui dar partida no som da janela.")

    def read(self, count, exception_on_overflow=False):
        if self._spartan_closed or not self.capture_client.value:
            raise OSError("fechado")
        kernel32 = ctypes.windll.kernel32
        out = bytearray()
        target_bytes = max(1, int(count)) * 8
        deadline = time.perf_counter() + 0.04
        while len(out) < target_bytes and not self._spartan_closed:
            pkt = wintypes.UINT(0)
            if _com(self.capture_client, 5, ctypes.c_long, ctypes.POINTER(wintypes.UINT))(
                self.capture_client, ctypes.byref(pkt),
            ) < 0:
                break
            while pkt.value > 0 and not self._spartan_closed:
                data_ptr = ctypes.c_void_p()
                frames = wintypes.UINT(0)
                flags = wintypes.DWORD(0)
                if _com(
                    self.capture_client, 3, ctypes.c_long,
                    ctypes.POINTER(ctypes.c_void_p),
                    ctypes.POINTER(wintypes.UINT),
                    ctypes.POINTER(wintypes.DWORD),
                    ctypes.c_void_p,
                    ctypes.c_void_p,
                )(self.capture_client, ctypes.byref(data_ptr), ctypes.byref(frames), ctypes.byref(flags), None, None) < 0:
                    break
                nbytes = int(frames.value) * 8
                if nbytes > 0:
                    if (flags.value & 2) or not data_ptr.value:
                        out.extend(bytes(nbytes))
                    else:
                        out.extend(ctypes.string_at(data_ptr.value, nbytes))
                _com(self.capture_client, 4, ctypes.c_long, wintypes.UINT)(self.capture_client, frames.value)
                if _com(self.capture_client, 5, ctypes.c_long, ctypes.POINTER(wintypes.UINT))(
                    self.capture_client, ctypes.byref(pkt),
                ) < 0:
                    break
            if len(out) >= target_bytes or time.perf_counter() >= deadline:
                break
            if self.event:
                kernel32.WaitForSingleObject(self.event, 15)
        if not out:
            return bytes(max(128, int(count)) * 8)
        return bytes(out)

    def stop_stream(self):
        if self.audio_client.value:
            try:
                _com(self.audio_client, 11, ctypes.c_long)(self.audio_client)
            except Exception:
                pass

    def close(self):
        self._spartan_closed = True
        self.stop_stream()
        if self.capture_client.value:
            try:
                _release(self.capture_client)
            except Exception:
                pass
            self.capture_client = ctypes.c_void_p()
        if self.audio_client.value:
            try:
                _release(self.audio_client)
            except Exception:
                pass
            self.audio_client = ctypes.c_void_p()
        if self.event:
            try:
                ctypes.windll.kernel32.CloseHandle(self.event)
            except Exception:
                pass
            self.event = None


class LiveAudio:
    """Lê o WASAPI no formato do aparelho, reamostra com soxr e soma em float. Um buraco vira silêncio."""

    def __init__(self, pc_name, mic_name, pc_gain=1.0, mic_gain=1.0):
        self.pc_name = pc_name
        self.mic_name = mic_name
        self.pc_gain = max(0.0, min(1.5, float(pc_gain)))
        self.mic_gain = max(0.0, min(1.5, float(mic_gain)))
        self.mic_muted = False
        self.levels = {"pc": 0.0, "mic": 0.0}
        self.audio = None
        self.keep_audio = None
        self.streams = []
        self.keepalive = None
        self.queues = {}
        self.resample = {}
        self.buf = bytearray()
        self.lock = threading.Lock()
        self.stop = False
        self._epoch = 0
        self.writing = False
        self.pipe = None
        self.clock = None
        self.thread = None
        self.jobs = []
        self.pumps = []
        self.silence = b""

    def set_gains(self, pc_gain=None, mic_gain=None, mic_muted=None):
        if pc_gain is not None:
            self.pc_gain = max(0.0, min(1.5, float(pc_gain)))
        if mic_gain is not None:
            self.mic_gain = max(0.0, min(1.5, float(mic_gain)))
        if mic_muted is not None:
            self.mic_muted = bool(mic_muted)

    def start(self):
        if pyaudio is None:
            raise RuntimeError("Não consegui acessar o som do Windows.")
        self.audio = pyaudio.PyAudio()
        try:
            self._open_devices()
        except Exception:
            self.close()
            raise
        self._start_pumps()

    def _open_devices(self):
        api = self.audio.get_host_api_info_by_type(pyaudio.paWASAPI)["index"]
        devices = [self.audio.get_device_info_by_index(i) for i in range(self.audio.get_device_count())]
        if self.pc_name:
            if str(self.pc_name).startswith("pid:"):
                try:
                    target_pid = int(str(self.pc_name).split(":", 1)[1])
                except ValueError:
                    target_pid = 0
                self._open_process_capture(target_pid, "pc")
            else:
                source = self._find(devices, api, self.pc_name, loopback=True)
                self._open_keepalive(devices, api, source)
                self._open_capture(source, "pc")
        if self.mic_name:
            source = self._find(devices, api, self.mic_name, loopback=False)
            self._open_capture(source, "mic")

    def _open_process_capture(self, pid, key):
        channels = 2
        rate = AUDIO_RATE
        block = AUDIO_CHUNK
        self.queues[key] = np.zeros((0, 2), np.float32)
        stream = ProcessLoopbackStream(pid)
        self.streams.append(stream)
        self.jobs.append((stream, channels, rate, key, block, "float"))

    def _find(self, devices, api, name, loopback):
        for info in devices:
            if info.get("hostApi") != api or bool(info.get("isLoopbackDevice")) != loopback:
                continue
            if info.get("name") != name:
                continue
            if int(info.get("maxInputChannels") or 0) > 0:
                return info
        kind = "som do PC" if loopback else "microfone"
        raise RuntimeError(f"Não achei o {kind} escolhido. Abre o programa de novo pra atualizar a lista.")

    def _open_capture(self, info, key):
        channels = int(info["maxInputChannels"])
        rate = int(info["defaultSampleRate"])
        block = max(128, rate // 50)
        self.queues[key] = np.zeros((0, 2), np.float32)
        if rate != AUDIO_RATE:
            self.resample[key] = soxr.ResampleStream(rate, AUDIO_RATE, 2, dtype="float32", quality=soxr.VHQ)
        stream = None
        kind = "float"
        try:
            stream = self.audio.open(
                format=pyaudio.paFloat32,
                channels=channels,
                rate=rate,
                input=True,
                frames_per_buffer=block,
                input_device_index=int(info["index"]),
            )
        except Exception:
            kind = "int16"
            stream = self.audio.open(
                format=pyaudio.paInt16,
                channels=channels,
                rate=rate,
                input=True,
                frames_per_buffer=block,
                input_device_index=int(info["index"]),
            )
        self.streams.append(stream)
        self.jobs.append((stream, channels, rate, key, block, kind))

    def _open_keepalive(self, devices, api, loopback):
        render_name = playback_label(loopback.get("name") or "")
        render = None
        for info in devices:
            if info.get("hostApi") != api or info.get("isLoopbackDevice"):
                continue
            if info.get("name") == render_name and int(info.get("maxOutputChannels") or 0) > 0:
                render = info
                break
        if render is None:
            return
        channels = int(render["maxOutputChannels"])
        rate = int(render["defaultSampleRate"])
        try:
            self.keep_audio = self._output_audio()
            self.keepalive = self.keep_audio.open(
                format=pyaudio.paInt16,
                channels=channels,
                rate=rate,
                output=True,
                frames_per_buffer=max(128, rate // 50),
                output_device_index=int(render["index"]),
            )
        except OSError:
            self.keepalive = None
            return
        self.silence = bytes(max(128, rate // 50) * channels * 2)

    def _output_audio(self):
        return pyaudio.PyAudio()

    def _start_pumps(self):
        epoch = self._epoch
        for stream, channels, rate, key, block, kind in self.jobs:
            thread = threading.Thread(
                target=self._pump_capture,
                args=(stream, channels, key, kind, block, epoch),
                daemon=True,
            )
            self.pumps.append(thread)
            thread.start()
        if self.keepalive is not None and self.silence:
            thread = threading.Thread(target=self._pump_silence, args=(epoch,), daemon=True)
            self.pumps.append(thread)
            thread.start()

    def _close_stream(self, stream):
        if stream is None or getattr(stream, "_spartan_closed", False):
            return
        stream._spartan_closed = True
        try:
            stream.stop_stream()
        except Exception:
            pass
        try:
            stream.close()
        except Exception:
            pass

    def _pump_capture(self, stream, channels, key, kind, block, epoch):
        try:
            while not self.stop and epoch == self._epoch:
                try:
                    data = stream.read(block, exception_on_overflow=False)
                except Exception:
                    return
                stereo = downmix_float(data, channels, kind)
                resampler = self.resample.get(key)
                if resampler is not None and len(stereo):
                    block_in = np.ascontiguousarray(stereo, dtype=np.float32)
                    stereo = np.asarray(resampler.resample_chunk(block_in), dtype=np.float32)
                if len(stereo) == 0:
                    continue
                gain = 0.0 if (key == "mic" and self.mic_muted) else (self.pc_gain if key == "pc" else self.mic_gain)
                if gain != 1.0:
                    stereo = np.clip(stereo * np.float32(gain), -1.0, 1.0)
                self.levels[key] = peak_level(stereo)
                with self.lock:
                    self.queues[key] = np.concatenate((self.queues[key], stereo))
                    self._mix_ready()
        finally:
            self._close_stream(stream)

    def _pump_silence(self, epoch):
        try:
            while not self.stop and epoch == self._epoch and self.keepalive is not None:
                try:
                    self.keepalive.write(self.silence)
                except Exception:
                    return
        finally:
            self._close_stream(self.keepalive)

    def _emit(self, mixed):
        pcm = np.clip(np.rint(mixed * 32767.0), -32767, 32767).astype(np.int16).tobytes()
        self.buf.extend(pcm)
        self._trim()

    def _mix_ready(self):
        keys = [key for key in ("pc", "mic") if key in self.queues]
        if not keys:
            return
        if len(keys) == 2:
            lengths = [len(self.queues[key]) for key in keys]
            if min(lengths) == 0 and max(lengths) >= AUDIO_CHUNK * 5:
                parts = []
                for key in keys:
                    have = self.queues[key]
                    if len(have) >= AUDIO_CHUNK:
                        parts.append(have[:AUDIO_CHUNK])
                        self.queues[key] = have[AUDIO_CHUNK:]
                    else:
                        parts.append(np.zeros((AUDIO_CHUNK, 2), np.float32))
                self._emit(np.clip(parts[0] + parts[1], -1.0, 1.0))
                return
            for key in keys:
                if len(self.queues[key]) > AUDIO_RATE:
                    self.queues[key] = self.queues[key][-AUDIO_CHUNK * 2:]
        ready = min(len(self.queues[key]) for key in keys)
        if ready <= 0:
            return
        parts = []
        for key in keys:
            parts.append(self.queues[key][:ready])
            self.queues[key] = self.queues[key][ready:]
        mixed = parts[0] if len(parts) == 1 else np.clip(parts[0] + parts[1], -1.0, 1.0)
        self._emit(mixed)

    def _trim(self):
        keep = AUDIO_RATE * 4 * 2
        if len(self.buf) > keep:
            del self.buf[:len(self.buf) - (AUDIO_RATE * 4 // 5)]

    def open_pipe(self, name):
        self.detach()
        handle = _k32.CreateNamedPipeW(name, _PIPE_OUT, 0, 1, 1 << 20, 65536, 0, None)
        if not _pipe_ok(handle):
            raise OSError(f"não abri o cano do som ({ctypes.get_last_error()})")
        self.pipe = handle

    def attach(self, clock):
        self.clock = clock
        self.writing = True
        self.thread = threading.Thread(target=self._write, daemon=True)
        self.thread.start()

    def detach(self):
        self.writing = False
        handle = self.pipe
        self.pipe = None
        if handle:
            ctypes.windll.kernel32.CloseHandle(int(handle))
        thread = self.thread
        if thread is not None and thread is not threading.current_thread():
            thread.join(timeout=1)
        self.thread = None

    def _write(self):
        handle = self.pipe
        if not _pipe_ok(handle):
            return
        connected = _k32.ConnectNamedPipe(handle, None)
        if not connected and ctypes.get_last_error() not in (0, _PIPE_CONNECTED):
            return
        if not self.writing or not _pipe_write(handle, wav_header()):
            return
        frame = AUDIO_CHUNK * 4
        limit = AUDIO_RATE * 4 // 5
        with self.lock:
            extra = len(self.buf) - (frame * 2)
            extra -= extra % 4
            if extra > 0:
                del self.buf[:extra]
        for _prime in range(2):
            with self.lock:
                silence, take = plan_audio(self.buf, limit, frame)
                chunk = bytes(frame) if silence else next_chunk(self.buf, frame)
            if not _pipe_write(handle, chunk):
                return
        next_at = time.perf_counter()
        while self.writing and not self.stop:
            delay = next_at - time.perf_counter()
            if delay > 0:
                time.sleep(delay if delay < 0.02 else 0.02)
                continue
            next_at += 0.02
            if time.perf_counter() - next_at > 0.1:
                next_at = time.perf_counter()
            with self.lock:
                silence, take = plan_audio(self.buf, limit, frame)
                chunk = bytes(frame) if silence else next_chunk(self.buf, frame)
            if not _pipe_write(handle, chunk):
                return

    def retarget(self, pc_name, mic_name):
        """Troca o aparelho sem reiniciar a imagem. O cano do ffmpeg continua o mesmo."""
        self.pc_name = pc_name or ""
        self.mic_name = mic_name or ""
        self._epoch += 1
        for thread in list(self.pumps):
            thread.join(timeout=1)
        for stream in list(self.streams):
            self._close_stream(stream)
        self._close_stream(self.keepalive)
        self.streams = []
        self.keepalive = None
        self.jobs = []
        self.pumps = []
        self.queues = {}
        self.resample = {}
        if not self.pc_name and not self.mic_name:
            return
        self._open_devices()
        self._start_pumps()

    def close(self):
        self.stop = True
        self.detach()
        for thread in self.pumps:
            thread.join(timeout=1)
        busy = any(thread.is_alive() for thread in self.pumps)
        if not busy:
            for stream in self.streams:
                self._close_stream(stream)
            self._close_stream(self.keepalive)
        if busy:
            return
        if self.audio is not None:
            try:
                self.audio.terminate()
            except Exception:
                pass
        if self.keep_audio is not None:
            try:
                self.keep_audio.terminate()
            except Exception:
                pass


def icon_file():
    return existing_file("Spartan-Live.ico")


def presence_icon(live):
    if live:
        found = existing_file("Spartan-Live-ON.ico")
        if found:
            return found
    return existing_file("Spartan-Live.ico")


def valid_saved_geom(geom, monitors):
    match = re.match(r"^(\d+)x(\d+)\+(-?\d+)\+(-?\d+)$", str(geom or "").strip())
    if not match:
        return None
    w, h, x, y = (int(part) for part in match.groups())
    # Abaixo do padrão a caixa não cabe o formulário; descarta e abre no tamanho atual.
    if w < DEFAULT_WIDTH or h < DEFAULT_HEIGHT:
        return None
    cx = x + w // 2
    cy = y + min(40, h // 2)
    for mon in monitors or []:
        ml = int(mon.get("left", 0))
        mt = int(mon.get("top", 0))
        mr = ml + int(mon.get("width", 1920))
        mb = mt + int(mon.get("height", 1080))
        if ml <= cx <= mr and mt <= cy <= mb:
            return f"{w}x{h}+{x}+{y}"
    return None


def center_on_workarea(area, width, height):
    left, top, right, bottom = area
    return (
        left + max(0, (right - left - width) // 2),
        top + max(0, (bottom - top - height) // 2),
    )


def primary_workarea():
    class RECT(ctypes.Structure):
        _fields_ = [
            ("left", ctypes.c_long),
            ("top", ctypes.c_long),
            ("right", ctypes.c_long),
            ("bottom", ctypes.c_long),
        ]

    rect = RECT()
    if ctypes.windll.user32.SystemParametersInfoW(0x0030, 0, ctypes.byref(rect), 0):
        return (int(rect.left), int(rect.top), int(rect.right), int(rect.bottom))
    user32 = ctypes.windll.user32
    return (0, 0, int(user32.GetSystemMetrics(0)), int(user32.GetSystemMetrics(1)))


def icon_png():
    return existing_file("Spartan-Live.png", "spartan-taskbar.png")


def rounded_points(x1, y1, x2, y2, radius):
    radius = min(radius, (x2 - x1) / 2, (y2 - y1) / 2)
    return [
        x1 + radius, y1, x2 - radius, y1, x2, y1, x2, y1 + radius,
        x2, y2 - radius, x2, y2, x2 - radius, y2, x1 + radius, y2,
        x1, y2, x1, y2 - radius, x1, y1 + radius, x1, y1,
    ]


class _QtVar:
    """Variável reativa compatível com .get(), .set() e .trace_add('write', cb)."""

    def __init__(self, value=None):
        self._value = value
        self._callbacks = []
        self._sync_fn = None

    def get(self):
        if self._sync_fn is not None:
            return self._sync_fn()
        return self._value

    def set(self, value):
        self._value = value
        for cb in list(self._callbacks):
            try:
                cb()
            except Exception:
                pass

    def trace_add(self, _mode, callback):
        self._callbacks.append(callback)
        return f"trace_{len(self._callbacks)}"


def _ensure_qt_app():
    os.environ.setdefault("QT_ENABLE_HIGHDPI_SCALING", "0")
    app = QApplication.instance()
    if app is None:
        app = QApplication(sys.argv[:1] or ["SpartanLive"])
    return app


class _ChoicePopup(QFrame):
    def __init__(self, owner, labels, field, fg, accent, line):
        super().__init__(None, Qt.WindowType.Popup | Qt.WindowType.FramelessWindowHint | Qt.WindowType.NoDropShadowWindowHint)
        self.owner = owner
        self.setStyleSheet(
            f"QFrame {{ background-color: {field}; border: 1px solid {line}; border-radius: 10px; }}"
            f"QScrollArea {{ background: transparent; border: none; }}"
        )
        layout = QVBoxLayout(self)
        layout.setContentsMargins(2, 4, 2, 4)
        layout.setSpacing(0)
        scroll = QScrollArea(self)
        scroll.setWidgetResizable(True)
        scroll.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        inner = QWidget()
        inner.setStyleSheet(f"background-color: {field}; border: none;")
        vbox = QVBoxLayout(inner)
        vbox.setContentsMargins(2, 2, 2, 2)
        vbox.setSpacing(1)
        for label in labels:
            item = QLabel(label, inner)
            item.setFont(QFont("Segoe UI", 10))
            item.setCursor(Qt.CursorShape.PointingHandCursor)
            item.setStyleSheet(
                f"QLabel {{ background-color: {field}; color: {fg}; padding: 7px 12px; border-radius: 6px; border: none; }}"
                f"QLabel:hover {{ background-color: {accent}; color: #f6f1f1; }}"
            )
            item.mousePressEvent = lambda _ev, val=label: self.owner.pick(val)
            vbox.addWidget(item)
        scroll.setWidget(inner)
        layout.addWidget(scroll)

    def hideEvent(self, event):
        super().hideEvent(event)
        if self.owner.popup is self:
            self.owner.popup = None


class _MenuPopup(QFrame):
    """Menu do botão Conta: duas linhas curtas, fecha ao clicar fora."""

    def __init__(self, items, field, fg, accent, line):
        super().__init__(None, Qt.WindowType.Popup | Qt.WindowType.FramelessWindowHint | Qt.WindowType.NoDropShadowWindowHint)
        self.setStyleSheet(
            f"QFrame {{ background-color: {field}; border: 1px solid {line}; border-radius: 10px; }}"
        )
        layout = QVBoxLayout(self)
        layout.setContentsMargins(4, 4, 4, 4)
        layout.setSpacing(1)
        for label, command in items:
            item = QLabel(label, self)
            item.setFont(QFont("Segoe UI", 10))
            item.setCursor(Qt.CursorShape.PointingHandCursor)
            item.setStyleSheet(
                f"QLabel {{ background-color: {field}; color: {fg}; padding: 7px 14px; border-radius: 6px; border: none; }}"
                f"QLabel:hover {{ background-color: {accent}; color: #f6f1f1; }}"
            )
            item.mousePressEvent = lambda _ev, cmd=command: self._pick(cmd)
            layout.addWidget(item)
        self.setFixedWidth(210)

    def _pick(self, command):
        self.hide()
        self.close()
        try:
            command()
        except Exception:
            pass


class _TargetCard(QFrame):
    """Cartão visual com miniatura ao vivo de uma tela ou janela/jogo."""

    def __init__(self, parent, entry, pixmap, selected, field, fg, muted, accent, on_pick):
        super().__init__(parent)
        self.entry = entry
        self.selected = bool(selected)
        self.field = field
        self.fg = fg
        self.muted = muted
        self.accent = accent
        self.on_pick = on_pick
        self.hovered = False
        self.setCursor(Qt.CursorShape.PointingHandCursor)
        self.setFixedSize(224, 172)

        layout = QVBoxLayout(self)
        layout.setContentsMargins(7, 7, 7, 7)
        layout.setSpacing(4)

        self.thumb_lbl = QLabel(self)
        self.thumb_lbl.setFixedSize(208, 117)
        self.thumb_lbl.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.thumb_lbl.setStyleSheet("background-color: #101010; border-radius: 6px; border: 1px solid #2a2a2a;")
        if pixmap is not None and not pixmap.isNull():
            self.thumb_lbl.setPixmap(pixmap)
        layout.addWidget(self.thumb_lbl, 0, Qt.AlignmentFlag.AlignHCenter)

        title_font = QFont("Segoe UI", 9, QFont.Weight.Bold)
        fm_title = QFontMetrics(title_font)
        shown_title = fm_title.elidedText(str(entry.get("title") or ""), Qt.TextElideMode.ElideRight, 204)
        self.title_lbl = QLabel(shown_title, self)
        self.title_lbl.setFont(title_font)
        self.title_lbl.setStyleSheet(f"color: {fg}; background: transparent; border: none;")
        layout.addWidget(self.title_lbl)

        sub_font = QFont("Segoe UI", 8)
        fm_sub = QFontMetrics(sub_font)
        shown_sub = fm_sub.elidedText(str(entry.get("subtitle") or ""), Qt.TextElideMode.ElideRight, 204)
        self.sub_lbl = QLabel(shown_sub, self)
        self.sub_lbl.setFont(sub_font)
        self.sub_lbl.setStyleSheet(f"color: {muted}; background: transparent; border: none;")
        layout.addWidget(self.sub_lbl)
        self._apply_style()

    def _apply_style(self):
        border = self.accent if (self.selected or self.hovered) else "#343434"
        bg = "#251c1c" if self.selected else ("#262626" if self.hovered else self.field)
        bw = 2 if (self.selected or self.hovered) else 1
        self.setStyleSheet(
            f"_TargetCard {{ background-color: {bg}; border: {bw}px solid {border}; border-radius: 10px; }}"
        )

    def enterEvent(self, event):
        self.hovered = True
        self._apply_style()
        super().enterEvent(event)

    def leaveEvent(self, event):
        self.hovered = False
        self._apply_style()
        super().leaveEvent(event)

    def mousePressEvent(self, event):
        if event.button() == Qt.MouseButton.LeftButton:
            self.on_pick(self.entry["label"])
            event.accept()


class _TargetPickerPopup(QFrame):
    """Painel visual com miniaturas de Telas e Janelas/Programas e campo de busca."""

    def __init__(self, owner, targets_provider, refresh_fn, bg, field, fg, muted, accent, line):
        super().__init__(None, Qt.WindowType.Popup | Qt.WindowType.FramelessWindowHint | Qt.WindowType.NoDropShadowWindowHint)
        self.owner = owner
        self.targets_provider = targets_provider
        self.refresh_fn = refresh_fn
        self.bg = bg
        self.field = field
        self.fg = fg
        self.muted = muted
        self.accent = accent
        self.line = line
        self._thumb_cache = {}
        self.cards = []
        self.setFixedSize(500, 480)
        self.setStyleSheet(
            f"_TargetPickerPopup {{ background-color: {bg}; border: 1px solid {line}; border-radius: 12px; }}"
            f"QScrollArea {{ background: transparent; border: none; }}"
        )

        root = QVBoxLayout(self)
        root.setContentsMargins(12, 10, 12, 10)
        root.setSpacing(8)

        top = QWidget(self)
        top.setStyleSheet("background: transparent; border: none;")
        top_row = QHBoxLayout(top)
        top_row.setContentsMargins(0, 0, 0, 0)
        top_row.setSpacing(6)

        self.search_input = QLineEdit(top)
        self.search_input.setPlaceholderText("Buscar tela, janela ou jogo...")
        self.search_input.setFont(QFont("Segoe UI", 10))
        self.search_input.setFixedHeight(32)
        self.search_input.setStyleSheet(
            f"""
            QLineEdit {{
                background-color: {field}; color: {fg};
                border: 1px solid {line}; border-radius: 8px; padding: 2px 10px;
            }}
            QLineEdit:focus {{ border: 1px solid {accent}; }}
            """
        )
        self.search_input.textChanged.connect(lambda _txt: self.rebuild_cards(refresh_thumbs=False))
        top_row.addWidget(self.search_input, 1)

        self.refresh_btn = _MiniTagButton(top, "↻ Atualizar", "#252525", fg, accent, self._on_manual_refresh)
        self.refresh_btn.setFixedHeight(30)
        top_row.addWidget(self.refresh_btn)

        close_btn = _MiniTagButton(top, "✕", "#252525", fg, accent, self.close)
        close_btn.setFixedHeight(30)
        top_row.addWidget(close_btn)
        root.addWidget(top)

        self.scroll = QScrollArea(self)
        self.scroll.setWidgetResizable(True)
        self.scroll.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self.scroll.setStyleSheet(
            f"""
            QScrollArea {{ background: {bg}; border: none; }}
            QScrollBar:vertical {{
                background: {bg}; width: 10px; margin: 2px; border-radius: 4px;
            }}
            QScrollBar::handle:vertical {{
                background: #3b3b3b; min-height: 24px; border-radius: 4px;
            }}
            QScrollBar::handle:vertical:hover {{ background: #525252; }}
            QScrollBar::add-line:vertical, QScrollBar::sub-line:vertical {{ height: 0px; width: 0px; }}
            QScrollBar::add-page:vertical, QScrollBar::sub-page:vertical {{ background: none; }}
            """
        )
        self.inner = QWidget()
        self.inner.setStyleSheet(f"background-color: {bg}; border: none;")
        self.inner_layout = QVBoxLayout(self.inner)
        self.inner_layout.setContentsMargins(2, 2, 2, 6)
        self.inner_layout.setSpacing(8)
        self.scroll.setWidget(self.inner)
        root.addWidget(self.scroll, 1)

        self.rebuild_cards(refresh_thumbs=True)
        self._targets_sig = self._target_signature(self.targets_provider() if callable(self.targets_provider) else [])

    def _target_signature(self, targets):
        return tuple(target_identity(target) for target in (targets or []))

    def _on_manual_refresh(self):
        if callable(self.refresh_fn):
            try:
                self.refresh_fn()
            except Exception:
                pass
        self.rebuild_cards(refresh_thumbs=True)
        self._targets_sig = self._target_signature(self.targets_provider() if callable(self.targets_provider) else [])

    def _on_auto_refresh(self):
        if callable(self.refresh_fn):
            try:
                self.refresh_fn()
            except Exception:
                pass
        targets = self.targets_provider() if callable(self.targets_provider) else []
        signature = self._target_signature(targets)
        if signature == getattr(self, "_targets_sig", None):
            return
        self._targets_sig = signature
        self.rebuild_cards(refresh_thumbs=False)

    def _cache_key(self, target):
        if isinstance(target, dict) and target.get("kind") == "window":
            return f"win:{int(target.get('hwnd') or 0)}"
        if isinstance(target, dict):
            return f"mon:{int(target.get('output', 0))}:{int(target.get('left', 0))}:{int(target.get('top', 0))}"
        return str(id(target))

    def _get_pixmap(self, target, refresh=False):
        key = self._cache_key(target)
        if not refresh and key in self._thumb_cache:
            return self._thumb_cache[key]
        pix = preview_pixmap_for_target(target, 208, 117)
        self._thumb_cache[key] = pix
        return pix

    def _clear_inner(self):
        self.cards = []
        while self.inner_layout.count():
            item = self.inner_layout.takeAt(0)
            w = item.widget()
            if w is not None:
                w.deleteLater()

    def _add_section(self, heading, entries, current_label, refresh_thumbs):
        if not entries:
            return
        hdr = QLabel(heading, self.inner)
        hdr.setFont(QFont("Segoe UI", 9, QFont.Weight.Bold))
        hdr.setStyleSheet(f"color: {self.muted}; background: transparent; border: none; padding: 2px 2px 0 2px;")
        self.inner_layout.addWidget(hdr)

        grid_host = QWidget(self.inner)
        grid_host.setStyleSheet("background: transparent; border: none;")
        grid = QGridLayout(grid_host)
        grid.setContentsMargins(0, 0, 0, 4)
        grid.setHorizontalSpacing(10)
        grid.setVerticalSpacing(10)

        for idx, entry in enumerate(entries):
            pix = self._get_pixmap(entry["target"], refresh=refresh_thumbs)
            card = _TargetCard(
                grid_host,
                entry,
                pix,
                entry["label"] == current_label,
                self.field,
                self.fg,
                self.muted,
                self.accent,
                self.owner.pick,
            )
            self.cards.append(card)
            grid.addWidget(card, idx // 2, idx % 2, Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignTop)
        grid.setColumnStretch(0, 1)
        grid.setColumnStretch(1, 1)
        self.inner_layout.addWidget(grid_host)

    def rebuild_cards(self, refresh_thumbs=False):
        if refresh_thumbs:
            self._thumb_cache.clear()
        self._clear_inner()
        targets = self.targets_provider() if callable(self.targets_provider) else []
        query = self.search_input.text() if hasattr(self, "search_input") else ""
        grouped = split_and_filter_targets(targets, query)
        current_label = self.owner.variable.get()

        self._add_section(f"Telas ({len(grouped['screens'])})", grouped["screens"], current_label, refresh_thumbs)
        self._add_section(
            f"Janelas e Programas ({len(grouped['windows'])})",
            grouped["windows"],
            current_label,
            refresh_thumbs,
        )

        if not grouped["screens"] and not grouped["windows"]:
            empty = QLabel("Nenhuma tela ou janela encontrada para essa busca.", self.inner)
            empty.setFont(QFont("Segoe UI", 10))
            empty.setAlignment(Qt.AlignmentFlag.AlignCenter)
            empty.setStyleSheet(f"color: {self.muted}; padding: 28px 12px; background: transparent; border: none;")
            self.inner_layout.addWidget(empty)

        self.inner_layout.addStretch(1)

    def showEvent(self, event):
        super().showEvent(event)
        timer = getattr(self, "_refresh_timer", None)
        if timer is None:
            timer = QTimer(self)
            timer.setInterval(1000)
            timer.timeout.connect(self._on_auto_refresh)
            self._refresh_timer = timer
        if not timer.isActive():
            timer.start()
        try:
            self.search_input.setFocus(Qt.FocusReason.PopupFocusReason)
        except Exception:
            pass

    def hideEvent(self, event):
        timer = getattr(self, "_refresh_timer", None)
        if timer is not None:
            timer.stop()
        super().hideEvent(event)
        if self.owner.popup is self:
            self.owner.popup = None


class _SoundPickerPopup(QFrame):
    """Dispositivos e sons de programas, com busca. Sem miniatura, para não pedir redesenho da janela."""

    def __init__(self, owner, provider, refresh_fn, bg, field, fg, muted, accent, line):
        super().__init__(None, Qt.WindowType.Popup | Qt.WindowType.FramelessWindowHint | Qt.WindowType.NoDropShadowWindowHint)
        self.owner = owner
        self.provider = provider
        self.refresh_fn = refresh_fn
        self.bg = bg
        self.field = field
        self.fg = fg
        self.muted = muted
        self.accent = accent
        self.line = line
        self.setFixedSize(420, 440)
        self.setStyleSheet(f"_SoundPickerPopup {{ background-color: {bg}; border: 1px solid {line}; border-radius: 12px; }}")
        root = QVBoxLayout(self)
        root.setContentsMargins(12, 10, 12, 10)
        root.setSpacing(8)
        self.search_input = QLineEdit(self)
        self.search_input.setPlaceholderText("Buscar dispositivo ou programa...")
        self.search_input.setFont(QFont("Segoe UI", 10))
        self.search_input.setFixedHeight(32)
        self.search_input.setStyleSheet(
            f"QLineEdit {{ background-color: {field}; color: {fg}; border: 1px solid {line}; border-radius: 8px; padding: 2px 10px; }}"
            f"QLineEdit:focus {{ border: 1px solid {accent}; }}"
        )
        self.search_input.textChanged.connect(lambda _text: self.rebuild())
        root.addWidget(self.search_input)
        self.scroll = QScrollArea(self)
        self.scroll.setWidgetResizable(True)
        self.scroll.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self.scroll.setStyleSheet(f"QScrollArea {{ background: {bg}; border: none; }}")
        self.inner = QWidget()
        self.inner.setStyleSheet(f"background-color: {bg}; border: none;")
        self.inner_layout = QVBoxLayout(self.inner)
        self.inner_layout.setContentsMargins(2, 2, 2, 6)
        self.inner_layout.setSpacing(4)
        self.scroll.setWidget(self.inner)
        root.addWidget(self.scroll, 1)
        self.rebuild()

    def rebuild(self):
        while self.inner_layout.count():
            item = self.inner_layout.takeAt(0)
            widget = item.widget()
            if widget is not None:
                widget.deleteLater()
        grouped = self.provider(self.search_input.text()) if callable(self.provider) else {"devices": [], "programs": []}
        current = self.owner.variable.get()
        self._add_section("Dispositivos", grouped.get("devices") or [], current)
        self._add_section("Janelas e programas", grouped.get("programs") or [], current)
        if not grouped.get("devices") and not grouped.get("programs"):
            empty = QLabel("Nenhum dispositivo ou programa para essa busca.", self.inner)
            empty.setStyleSheet(f"color: {self.muted}; background: transparent; border: none; padding: 16px;")
            self.inner_layout.addWidget(empty)
        self.inner_layout.addStretch(1)

    def _add_section(self, heading, rows, current):
        if not rows:
            return
        title = QLabel(heading, self.inner)
        title.setFont(QFont("Segoe UI", 9, QFont.Weight.Bold))
        title.setStyleSheet(f"color: {self.muted}; background: transparent; border: none;")
        self.inner_layout.addWidget(title)
        for row in rows:
            label = row["label"]
            button = QPushButton(label, self.inner)
            selected = label == current
            button.setCursor(Qt.CursorShape.PointingHandCursor)
            button.setStyleSheet(
                f"QPushButton {{ text-align: left; padding: 8px 10px; border-radius: 8px; border: 1px solid {self.accent if selected else self.line};"
                f"background: {self.field}; color: {self.fg}; }}"
                f"QPushButton:hover {{ border: 1px solid {self.accent}; }}"
            )
            button.clicked.connect(lambda _checked=False, label=label: self.owner.pick(label))
            self.inner_layout.addWidget(button)

    def showEvent(self, event):
        super().showEvent(event)
        if callable(self.refresh_fn):
            try:
                self.refresh_fn()
            except Exception:
                pass
            self.rebuild()
        try:
            self.search_input.setFocus(Qt.FocusReason.PopupFocusReason)
        except Exception:
            pass

    def hideEvent(self, event):
        super().hideEvent(event)
        if self.owner.popup is self:
            self.owner.popup = None


class Choice(QWidget):
    """Lista escura com canto arredondado e anti-aliasing nativo Qt."""

    def __init__(self, master, variable, labels, bg, field, fg, accent, before_open=None, targets_provider=None, refresh_cmd=None, sound_provider=None):
        _ensure_qt_app()
        super().__init__(master if isinstance(master, QWidget) else None)
        self.variable = variable
        self.labels = list(labels) or [""]
        self.bg = bg
        self.field = field
        self.fg = fg
        self.accent = accent
        self.line = "#343434"
        self.before_open = before_open
        self.targets_provider = targets_provider
        self.refresh_cmd = refresh_cmd
        self.sound_provider = sound_provider
        self.popup = None
        self.canvas = self
        self.setFixedHeight(44)
        self.setMinimumWidth(80)
        self.setCursor(Qt.CursorShape.PointingHandCursor)
        self.variable.trace_add("write", lambda *_args: self.redraw())

    def pack(self, **_kwargs):
        return

    def find_all(self):
        return [1]

    def type(self, _item):
        return "image"

    def itemcget(self, _item, key):
        return self.field if key == "fill" else ""

    def _wheel_cycle(self, event):
        if not self.labels or len(self.labels) <= 1:
            return "break"
        delta = int(getattr(event, "delta", 0) or 0)
        if delta == 0:
            return "break"
        step = -1 if delta > 0 else 1
        current = self.variable.get()
        try:
            idx = self.labels.index(current)
        except ValueError:
            idx = 0
        next_idx = max(0, min(len(self.labels) - 1, idx + step))
        if self.labels[next_idx] != current:
            self.variable.set(self.labels[next_idx])
        return "break"

    def wheelEvent(self, event):
        delta = event.angleDelta().y()
        self._wheel_cycle(type("Ev", (), {"delta": delta})())
        event.accept()

    def mousePressEvent(self, event):
        if event.button() == Qt.MouseButton.LeftButton:
            self.open_menu()
            event.accept()

    def redraw(self):
        self.update()

    def paintEvent(self, _event):
        painter = QPainter(self)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing, True)
        painter.setRenderHint(QPainter.RenderHint.TextAntialiasing, True)
        w = max(40, self.width())
        h = self.height()
        path = QPainterPath()
        path.addRoundedRect(QRectF(1.0, 1.0, w - 2.0, h - 2.0), 12.0, 12.0)
        painter.fillPath(path, QColor(self.field))
        pen = QPen(QColor(self.line), 1.0)
        painter.setPen(pen)
        painter.drawPath(path)

        font = QFont("Segoe UI", 10)
        painter.setFont(font)
        fm = QFontMetrics(font)
        shown = fm.elidedText(str(self.variable.get() or ""), Qt.TextElideMode.ElideRight, max(40, w - 48))
        painter.setPen(QColor(self.fg))
        painter.drawText(QRectF(16, 0, max(40, w - 48), h), int(Qt.AlignmentFlag.AlignVCenter | Qt.AlignmentFlag.AlignLeft), shown)

        arrow_font = QFont("Segoe UI", 11)
        painter.setFont(arrow_font)
        painter.setPen(QColor("#9a9a9a"))
        painter.drawText(QRectF(w - 30, 0, 20, h), int(Qt.AlignmentFlag.AlignCenter), "▾")
        painter.end()

    def open_menu(self):
        if callable(self.before_open):
            try:
                self.before_open()
            except Exception:
                pass
        self.close_menu()
        if callable(self.targets_provider):
            popup = _TargetPickerPopup(
                self,
                self.targets_provider,
                self.refresh_cmd,
                self.bg,
                self.field,
                self.fg,
                "#9a9a9a",
                self.accent,
                self.line,
            )
            global_pos = self.mapToGlobal(QPoint(0, self.height() + 4))
            screen = QApplication.screenAt(global_pos) or QApplication.primaryScreen()
            if screen is not None:
                avail = screen.availableGeometry()
                px = max(avail.left() + 8, min(global_pos.x(), avail.right() - popup.width() - 8))
                py = global_pos.y()
                if py + popup.height() > avail.bottom() - 8:
                    above = self.mapToGlobal(QPoint(0, -popup.height() - 4)).y()
                    py = above if above >= avail.top() + 8 else max(avail.top() + 8, avail.bottom() - popup.height() - 8)
                global_pos = QPoint(px, py)
            popup.move(global_pos)
            self.popup = popup
            popup.show()
            return
        if callable(self.sound_provider):
            popup = _SoundPickerPopup(
                self,
                self.sound_provider,
                self.before_open,
                self.bg,
                self.field,
                self.fg,
                "#9a9a9a",
                self.accent,
                self.line,
            )
            global_pos = self.mapToGlobal(QPoint(0, self.height() + 4))
            popup.move(global_pos)
            self.popup = popup
            popup.show()
            return
        w = max(self.width(), 220)
        row = 36
        h = min(320, 12 + row * len(self.labels))
        popup = _ChoicePopup(self, self.labels, self.field, self.fg, self.accent, self.line)
        popup.setFixedSize(w, h)
        global_pos = self.mapToGlobal(QPoint(0, self.height() + 4))
        popup.move(global_pos)
        self.popup = popup
        popup.show()

    def set_labels(self, labels):
        self.labels = list(labels) or [""]
        self.redraw()

    def pick(self, label):
        self.variable.set(label)
        self.close_menu()

    def close_menu(self):
        popup = self.popup
        self.popup = None
        if popup is not None:
            popup.close()


class _MiniTagButton(QLabel):
    def __init__(self, parent, text, bg, fg, accent, on_click):
        super().__init__(text, parent)
        self._text = text
        self._bg = bg
        self._fg = fg
        self._accent = accent
        self._on_click = on_click
        self.setFont(QFont("Segoe UI", 8, QFont.Weight.Bold))
        self.setCursor(Qt.CursorShape.PointingHandCursor)
        self.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.setFixedHeight(20)
        self.setContentsMargins(6, 1, 6, 1)
        self._apply_style(False)

    def _apply_style(self, hover):
        bg = self._accent if hover else self._bg
        fg = "#f6f1f1" if hover else self._fg
        self.setStyleSheet(f"QLabel {{ background-color: {bg}; color: {fg}; border-radius: 5px; padding: 1px 5px; }}")

    def enterEvent(self, event):
        self._apply_style(True)
        super().enterEvent(event)

    def leaveEvent(self, event):
        self._apply_style(False)
        super().leaveEvent(event)

    def mousePressEvent(self, event):
        if event.button() == Qt.MouseButton.LeftButton:
            self._on_click()
            event.accept()

    def cget(self, key):
        if key == "text":
            return self.text()
        return ""


class _VolumeTrackCanvas(QWidget):
    def __init__(self, pill):
        super().__init__(pill)
        self.pill = pill
        self.setFixedSize(112, 20)
        self.setCursor(Qt.CursorShape.PointingHandCursor)

    def mousePressEvent(self, event):
        if event.button() == Qt.MouseButton.LeftButton:
            self.pill._pick_x(event.position().x())
            event.accept()

    def mouseMoveEvent(self, event):
        if event.buttons() & Qt.MouseButton.LeftButton:
            self.pill._pick_x(event.position().x())
            event.accept()

    def paintEvent(self, _event):
        painter = QPainter(self)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing, True)
        painter.setRenderHint(QPainter.RenderHint.TextAntialiasing, True)
        w = self.width()
        h = self.height()
        bar_w = max(20, w - 42)
        val = clamp_gain(self.pill.variable.get() or 0)
        ratio = min(1.0, max(0.0, val / 150.0))
        y0 = h // 2 - 3
        track_path = QPainterPath()
        track_path.addRoundedRect(QRectF(4, y0, bar_w, 6), 3.0, 3.0)
        painter.fillPath(track_path, QColor("#2a2a2a"))
        fill_color = "#555555" if self.pill.muted or val == 0 else self.pill.accent
        if ratio > 0:
            fill_w = max(4.0, bar_w * ratio)
            fill_path = QPainterPath()
            fill_path.addRoundedRect(QRectF(4, y0, fill_w, 6), 3.0, 3.0)
            painter.fillPath(fill_path, QColor(fill_color))
        if self.pill.level > 0.02 and not self.pill.muted and val > 0:
            meter_w = max(2.0, bar_w * min(1.0, self.pill.level))
            painter.fillRect(QRectF(4, y0 + 7, meter_w, 2), QColor("#3dbe6e"))
        label = "Mudo" if self.pill.muted else f"{val}%"
        painter.setFont(QFont("Segoe UI", 8))
        painter.setPen(QColor(self.pill.fg))
        painter.drawText(QRectF(0, 0, w - 2, h), int(Qt.AlignmentFlag.AlignRight | Qt.AlignmentFlag.AlignVCenter), label)
        painter.end()


class VolumePill(QWidget):
    def __init__(self, master, variable, command, bg, field, fg, accent):
        _ensure_qt_app()
        super().__init__(master if isinstance(master, QWidget) else None)
        self.variable = variable
        self.command = command
        self.field = field
        self.fg = fg
        self.accent = accent
        self.level = 0.0
        self.muted = False
        row = QHBoxLayout(self)
        row.setContentsMargins(0, 0, 0, 0)
        row.setSpacing(4)
        self.zero_btn = _MiniTagButton(self, "0%", "#252525", fg, accent, lambda: self._set_exact(0))
        self.canvas = _VolumeTrackCanvas(self)
        self.hundred_btn = _MiniTagButton(self, "100%", "#252525", fg, accent, lambda: self._set_exact(100))
        row.addWidget(self.zero_btn)
        row.addWidget(self.canvas)
        row.addWidget(self.hundred_btn)
        self.variable.trace_add("write", lambda *_args: self.redraw())

    def _set_exact(self, val):
        self.variable.set(clamp_gain(val))
        if self.command:
            self.command()
        return "break"

    def _wheel(self, event):
        delta = int(getattr(event, "delta", 0) or 0)
        if delta == 0:
            return "break"
        step = 5 if delta > 0 else -5
        cur = clamp_gain(self.variable.get() or 0)
        self.variable.set(clamp_gain(cur + step))
        if self.command:
            self.command()
        return "break"

    def wheelEvent(self, event):
        self._wheel(type("Ev", (), {"delta": event.angleDelta().y()})())
        event.accept()

    def set_level(self, level, muted=False):
        level = max(0.0, min(1.0, float(level)))
        if abs(level - self.level) > 0.02 or bool(muted) != self.muted:
            self.level = level
            self.muted = bool(muted)
            self.redraw()

    def _pick_x(self, x):
        w = max(20, self.canvas.width() - 42)
        ratio = max(0.0, min(1.0, (x - 4.0) / w))
        val = clamp_gain(ratio * 150.0)
        self.variable.set(val)
        if self.command:
            self.command()

    def _pick(self, event):
        self._pick_x(getattr(event, "x", 0))
        return "break"

    def redraw(self):
        self.canvas.update()


class PillButton(QWidget):
    def __init__(self, master, text, command, bg, fill, fg, height=48):
        _ensure_qt_app()
        super().__init__(master if isinstance(master, QWidget) else None)
        self.label = text
        self.command = command
        self.bg = bg
        self.fill = fill
        self.fg = fg
        self._height = int(height)
        self.setFixedHeight(self._height)
        self.setMinimumWidth(80)
        self.setSizePolicy(QSizePolicy.Policy.Preferred, QSizePolicy.Policy.Fixed)
        self.setCursor(Qt.CursorShape.PointingHandCursor)

    def config(self, **kwargs):
        if "text" in kwargs:
            self.label = kwargs.pop("text")
        if "width" in kwargs:
            self.setMinimumWidth(int(kwargs.pop("width")))
        self.redraw()

    configure = config

    def redraw(self):
        self.update()

    def mousePressEvent(self, event):
        if event.button() == Qt.MouseButton.LeftButton and self.command:
            self.command()
            event.accept()

    def paintEvent(self, _event):
        painter = QPainter(self)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing, True)
        painter.setRenderHint(QPainter.RenderHint.TextAntialiasing, True)
        w = max(40, self.width())
        h = self.height()
        radius = 8.0
        path = QPainterPath()
        path.addRoundedRect(QRectF(1.0, 1.0, w - 2.0, h - 2.0), radius, radius)
        painter.fillPath(path, QColor(self.fill))
        font = QFont("Segoe UI", 10 if h <= 34 else 11, QFont.Weight.Bold)
        painter.setFont(font)
        painter.setPen(QColor(self.fg))
        painter.drawText(QRectF(0, 0, w, h), int(Qt.AlignmentFlag.AlignCenter), self.label)
        painter.end()

    def winfo_y(self):
        parent = self.parentWidget()
        while parent is not None and not isinstance(parent, _ContentWidget):
            parent = parent.parentWidget()
        return self.mapTo(parent or self.window(), QPoint(0, 0)).y()

    def winfo_height(self):
        return self.height()

    def winfo_width(self):
        return self.width()


def clean_host(value, fallback=""):
    text = (value or "").strip()
    if not text:
        return fallback
    for prefix in ("https://", "http://"):
        if text.lower().startswith(prefix):
            text = text[len(prefix):]
    text = text.split("/")[0].strip()
    if text.count(":") == 1:
        host, port = text.rsplit(":", 1)
        if port.isdigit():
            text = host
    return text or fallback


def parse_server(value):
    """Aceita host, host:porta, http(s)://host ou .../sala. Devolve (host, sala)."""
    text = str(value or "").strip()
    if not text:
        return "", ""
    lower = text.lower()
    for prefix in ("https://", "http://"):
        if lower.startswith(prefix):
            text = text[len(prefix):]
            break
    text = text.split("?", 1)[0].split("#", 1)[0]
    pieces = text.split("/")
    host = clean_host(pieces[0], "")
    room = ""
    if len(pieces) > 1:
        candidate = pieces[1].strip().lower()
        if re.fullmatch(r"[a-z0-9_-]{2,32}", candidate or ""):
            room = candidate
    return host, room


def rtmp_url(publish, nick):
    # A conta usa token curto; o .exe antigo pode mandar password no lugar.
    user = quote(str(publish.get("user") or ""), safe="")
    secret = quote(str(publish.get("token") or publish.get("password") or ""), safe="")
    host = clean_host(publish.get("rtmp_host") or publish.get("host"), "")
    room = str(publish.get("room") or "").strip().strip("/")
    if room == "principal":
        room = ""
    path = f"{room}/{nick}" if room else nick
    scheme = "rtmps" if publish.get("rtmps") else "rtmp"
    port = int(publish.get("port") or (1936 if scheme == "rtmps" else 1935))
    return f"{scheme}://{host}:{port}/{path}?user={user}&pass={secret}"


def clean_restream_url(value):
    text = str(value or "").strip()
    if not text or len(text) > 400 or any(ch.isspace() for ch in text):
        return ""
    lower = text.lower()
    if not (lower.startswith("rtmp://") or lower.startswith("rtmps://")):
        return ""
    return text


def available_encoders(ffmpeg):
    output = subprocess.check_output(
        [ffmpeg, "-hide_banner", "-encoders"],
        text=True,
        errors="replace",
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    order = ["h264_nvenc", "h264_amf", "h264_qsv", "libx264"]
    return [name for name in order if name in output]


def encoder_works(ffmpeg, encoder):
    proc = subprocess.Popen(
        [
            ffmpeg, "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", "color=c=black:s=640x360:r=30",
            "-frames:v", "1", "-c:v", encoder, "-f", "null", "-",
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    try:
        return proc.wait(timeout=8) == 0
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait(timeout=3)
        return False


def usable_encoders(ffmpeg):
    found = available_encoders(ffmpeg)
    working = [name for name in found if name != "libx264" and encoder_works(ffmpeg, name)]
    if "libx264" in found:
        working.append("libx264")
    return working


ENCODER_LABEL = {
    "h264_nvenc": "NVIDIA",
    "h264_amf": "AMD",
    "h264_qsv": "Intel",
    "libx264": "processador",
}


def explain_error(text):
    low = (text or "").lower()
    if "not configured" in low:
        return "O servidor ainda não aceita esse apelido. Tenta de novo em alguns segundos."
    if "connection refused" in low or "timed out" in low or "i/o error" in low or "error number -10049" in low:
        return "Não consegui chegar no servidor. Confere o IP e se a porta 1935 está aberta."
    if "auth" in low or "forbidden" in low or "401" in low or "403" in low:
        return "O servidor recusou a transmissão. Confira a conta, a sala e o link."
    if "10053" in low or "error closing file" in low:
        return "A tela mudou e a captura caiu. Se não voltar sozinha, clica em Transmitir de novo."
    if "invalid audio channel" in low:
        return "Esse aparelho de som não aceitou a captura. Escolhe outro canal, ou deixa sem som."
    if "error opening output files: invalid argument" in low:
        return "Não consegui abrir o envio. O servidor é o IP ou o domínio, por exemplo 192.168.1.10, sem http."
    return text or "A transmissão caiu."


WM_TRAY = 0x0400 + 20
WM_LBUTTONDOWN = 0x0201
WM_LBUTTONUP = 0x0202
WM_LBUTTONDBLCLK = 0x0203
WM_RBUTTONUP = 0x0205
WM_CONTEXTMENU = 0x007B
NIN_SELECT = 0x0400
NIN_KEYSELECT = 0x0401
NIF_MESSAGE = 0x1
NIF_ICON = 0x2
NIF_TIP = 0x4
NIM_ADD = 0
NIM_MODIFY = 1
NIM_DELETE = 2
_WNDPROC = ctypes.WINFUNCTYPE(
    ctypes.c_ssize_t, wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM
)


class NOTIFYICONDATAW(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.DWORD),
        ("hWnd", wintypes.HWND),
        ("uID", wintypes.UINT),
        ("uFlags", wintypes.UINT),
        ("uCallbackMessage", wintypes.UINT),
        ("hIcon", wintypes.HICON),
        ("szTip", wintypes.WCHAR * 128),
        ("dwState", wintypes.DWORD),
        ("dwStateMask", wintypes.DWORD),
        ("szInfo", wintypes.WCHAR * 256),
        ("uVersion", wintypes.UINT),
        ("szInfoTitle", wintypes.WCHAR * 64),
        ("dwInfoFlags", wintypes.DWORD),
        ("guidItem", ctypes.c_byte * 16),
        ("hBalloonIcon", wintypes.HICON),
    ]


class _ICONINFO(ctypes.Structure):
    _fields_ = [
        ("fIcon", wintypes.BOOL),
        ("xHotspot", wintypes.DWORD),
        ("yHotspot", wintypes.DWORD),
        ("hbmMask", wintypes.HBITMAP),
        ("hbmColor", wintypes.HBITMAP),
    ]


class _BITMAP(ctypes.Structure):
    _fields_ = [
        ("bmType", ctypes.c_long),
        ("bmWidth", ctypes.c_long),
        ("bmHeight", ctypes.c_long),
        ("bmWidthBytes", ctypes.c_long),
        ("bmPlanes", ctypes.c_ushort),
        ("bmBitsPixel", ctypes.c_ushort),
        ("bmBits", ctypes.c_void_p),
    ]


class _BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [
        ("biSize", wintypes.DWORD),
        ("biWidth", ctypes.c_long),
        ("biHeight", ctypes.c_long),
        ("biPlanes", wintypes.WORD),
        ("biBitCount", wintypes.WORD),
        ("biCompression", wintypes.DWORD),
        ("biSizeImage", wintypes.DWORD),
        ("biXPelsPerMeter", ctypes.c_long),
        ("biYPelsPerMeter", ctypes.c_long),
        ("biClrUsed", wintypes.DWORD),
        ("biClrImportant", wintypes.DWORD),
    ]


def tray_action(lparam):
    """O Windows manda o clique no trecho de baixo da mensagem. O número do ícone fica no de cima."""
    code = int(lparam) & 0xFFFF
    if code in (WM_LBUTTONUP, WM_LBUTTONDBLCLK, WM_LBUTTONDOWN, NIN_SELECT, NIN_KEYSELECT):
        return "open"
    if code in (WM_RBUTTONUP, WM_CONTEXTMENU):
        return "menu"
    return ""


def taskbar_exstyle(exstyle, visible):
    """Aberta, a janela fica na barra. Na bandeja, o botão sai."""
    if visible:
        return (int(exstyle) | 0x00040000) & ~0x00000080
    return (int(exstyle) & ~0x00040000) | 0x00000080


def icon_content_box(width, height, pixels, threshold=24):
    min_x, min_y = width, height
    max_x, max_y = -1, -1
    for y in range(height):
        row = y * width * 4
        for x in range(width):
            if pixels[row + x * 4 + 3] > threshold:
                if x < min_x:
                    min_x = x
                if y < min_y:
                    min_y = y
                if x > max_x:
                    max_x = x
                if y > max_y:
                    max_y = y
    if max_x < 0:
        return 0, 0, width, height
    return min_x, min_y, max_x + 1, max_y + 1


def fit_icon_pixels(width, height, pixels, size):
    """Recorta a margem vazia e amplia o desenho até preencher o quadrado, sem perder a transparência."""
    left, top, right, bottom = icon_content_box(width, height, pixels)
    span_x = max(1, right - left)
    span_y = max(1, bottom - top)
    scale = min(size / span_x, size / span_y)
    draw_w = max(1, min(size, int(round(span_x * scale))))
    draw_h = max(1, min(size, int(round(span_y * scale))))
    origin_x = (size - draw_w) // 2
    origin_y = (size - draw_h) // 2
    out = bytearray(size * size * 4)
    for y in range(draw_h):
        src_y0 = top + (y * span_y) // draw_h
        src_y1 = max(src_y0 + 1, top + ((y + 1) * span_y) // draw_h)
        for x in range(draw_w):
            src_x0 = left + (x * span_x) // draw_w
            src_x1 = max(src_x0 + 1, left + ((x + 1) * span_x) // draw_w)
            total_b = total_g = total_r = total_a = count = 0
            for src_y in range(src_y0, min(src_y1, bottom)):
                row = src_y * width
                for src_x in range(src_x0, min(src_x1, right)):
                    index = (row + src_x) * 4
                    total_b += pixels[index]
                    total_g += pixels[index + 1]
                    total_r += pixels[index + 2]
                    total_a += pixels[index + 3]
                    count += 1
            if not count:
                continue
            dest = ((origin_y + y) * size + origin_x + x) * 4
            out[dest] = total_b // count
            out[dest + 1] = total_g // count
            out[dest + 2] = total_r // count
            out[dest + 3] = total_a // count
    return bytes(out)


def load_square_icon(path, size):
    """A arte tem margem vazia. A bandeja mostra só o desenho, grande, no quadrado do ícone."""
    if not path:
        return None
    user32 = ctypes.WinDLL("user32", use_last_error=True)
    gdi32 = ctypes.WinDLL("gdi32", use_last_error=True)
    user32.LoadImageW.argtypes = [wintypes.HINSTANCE, wintypes.LPCWSTR, wintypes.UINT, ctypes.c_int, ctypes.c_int, wintypes.UINT]
    user32.LoadImageW.restype = wintypes.HANDLE
    user32.GetIconInfo.argtypes = [wintypes.HICON, ctypes.POINTER(_ICONINFO)]
    user32.DrawIconEx.argtypes = [wintypes.HDC, ctypes.c_int, ctypes.c_int, wintypes.HICON, ctypes.c_int, ctypes.c_int, wintypes.UINT, wintypes.HBRUSH, wintypes.UINT]
    user32.GetDC.restype = wintypes.HDC
    user32.ReleaseDC.argtypes = [wintypes.HWND, wintypes.HDC]
    user32.DestroyIcon.argtypes = [wintypes.HICON]
    user32.CreateIconIndirect.argtypes = [ctypes.POINTER(_ICONINFO)]
    user32.CreateIconIndirect.restype = wintypes.HICON
    gdi32.GetObjectW.argtypes = [wintypes.HGDIOBJ, ctypes.c_int, ctypes.c_void_p]
    gdi32.CreateCompatibleDC.argtypes = [wintypes.HDC]
    gdi32.CreateCompatibleDC.restype = wintypes.HDC
    gdi32.CreateDIBSection.argtypes = [wintypes.HDC, ctypes.c_void_p, wintypes.UINT, ctypes.POINTER(ctypes.c_void_p), wintypes.HANDLE, wintypes.DWORD]
    gdi32.CreateDIBSection.restype = wintypes.HBITMAP
    gdi32.CreateBitmap.argtypes = [ctypes.c_int, ctypes.c_int, wintypes.UINT, wintypes.UINT, ctypes.c_void_p]
    gdi32.CreateBitmap.restype = wintypes.HBITMAP
    gdi32.SelectObject.argtypes = [wintypes.HDC, wintypes.HGDIOBJ]
    gdi32.SelectObject.restype = wintypes.HGDIOBJ
    gdi32.DeleteDC.argtypes = [wintypes.HDC]
    gdi32.DeleteObject.argtypes = [wintypes.HGDIOBJ]

    def icon_size(handle):
        info = _ICONINFO()
        user32.GetIconInfo(handle, ctypes.byref(info))
        bitmap = _BITMAP()
        gdi32.GetObjectW(info.hbmColor, ctypes.sizeof(bitmap), ctypes.byref(bitmap))
        gdi32.DeleteObject(info.hbmColor)
        gdi32.DeleteObject(info.hbmMask)
        return max(1, int(bitmap.bmWidth)), max(1, abs(int(bitmap.bmHeight)))

    def blank(width, height):
        header = _BITMAPINFOHEADER()
        header.biSize = ctypes.sizeof(_BITMAPINFOHEADER)
        header.biWidth = width
        header.biHeight = -height
        header.biPlanes = 1
        header.biBitCount = 32
        bits = ctypes.c_void_p()
        bitmap_handle = gdi32.CreateDIBSection(screen, ctypes.byref(header), 0, ctypes.byref(bits), None, 0)
        if bits:
            ctypes.memset(bits, 0, width * height * 4)
        return bitmap_handle, bits

    source = user32.LoadImageW(None, path, 1, 0, 0, 0x0010)
    if not source:
        return None
    src_w, src_h = icon_size(source)
    screen = user32.GetDC(None)
    source_bitmap, source_bits = blank(src_w, src_h)
    source_dc = gdi32.CreateCompatibleDC(screen)
    gdi32.SelectObject(source_dc, source_bitmap)
    user32.DrawIconEx(source_dc, 0, 0, source, src_w, src_h, 0, None, 3)
    raw = ctypes.create_string_buffer(src_w * src_h * 4)
    if source_bits:
        ctypes.memmove(raw, source_bits, src_w * src_h * 4)
    box_left, box_top, box_right, box_bottom = icon_content_box(src_w, src_h, raw.raw)
    covers = (box_right - box_left) >= src_w * 0.9 and (box_bottom - box_top) >= src_h * 0.9
    color, dest_bits = blank(size, size)
    memory = gdi32.CreateCompatibleDC(screen)
    gdi32.SelectObject(memory, color)
    if covers and (src_w != size or src_h != size):
        user32.DestroyIcon(source)
        source = user32.LoadImageW(None, path, 1, size, size, 0x0010)
        if source:
            user32.DrawIconEx(memory, 0, 0, source, size, size, 0, None, 3)
    elif covers:
        user32.DrawIconEx(memory, 0, 0, source, size, size, 0, None, 3)
    elif dest_bits:
        fitted = fit_icon_pixels(src_w, src_h, raw.raw, size)
        ctypes.memmove(dest_bits, fitted, size * size * 4)
    mask = gdi32.CreateBitmap(size, size, 1, 1, None)
    icon = _ICONINFO()
    icon.fIcon = True
    icon.hbmColor = color
    icon.hbmMask = mask
    handle = user32.CreateIconIndirect(ctypes.byref(icon))
    gdi32.DeleteDC(memory)
    gdi32.DeleteDC(source_dc)
    gdi32.DeleteObject(color)
    gdi32.DeleteObject(source_bitmap)
    gdi32.DeleteObject(mask)
    user32.ReleaseDC(None, screen)
    if source:
        user32.DestroyIcon(source)
    return handle or None


DEFAULT_WIDTH = 580
DEFAULT_HEIGHT = 840
CAPTION_HEIGHT = 34
FOOTER_HEIGHT = 22
ROOT_TOP = 1
ROOT_BOTTOM = 6
RESIZE_GRIP = 6


def scroll_chrome_height():
    return CAPTION_HEIGHT + FOOTER_HEIGHT + ROOT_TOP + ROOT_BOTTOM


def scroll_bars_needed(view_w, view_h, base_w=DEFAULT_WIDTH, base_h=DEFAULT_HEIGHT):
    """Barras independentes: aparecem só quando a área fica menor que o conteúdo."""
    return int(view_w) < int(base_w), int(view_h) < int(base_h)


def resize_hit_test(x, y, width, height, grip=RESIZE_GRIP):
    """Zona de arraste das bordas e cantos da janela."""
    left = int(x) < int(grip)
    right = int(x) >= int(width) - int(grip)
    top = int(y) < int(grip)
    bottom = int(y) >= int(height) - int(grip)
    if top and left:
        return 13
    if top and right:
        return 14
    if bottom and left:
        return 16
    if bottom and right:
        return 17
    if left:
        return 10
    if right:
        return 11
    if top:
        return 12
    if bottom:
        return 15
    return 0


_RESIZE_CURSORS = {
    10: "size_we",
    11: "size_we",
    12: "size_ns",
    15: "size_ns",
    13: "size_nw_se",
    17: "size_nw_se",
    14: "size_ne_sw",
    16: "size_ne_sw",
}


_QT_EDGE_MAP = {
    10: Qt.Edge.LeftEdge,
    11: Qt.Edge.RightEdge,
    12: Qt.Edge.TopEdge,
    15: Qt.Edge.BottomEdge,
    13: Qt.Edge.TopEdge | Qt.Edge.LeftEdge,
    14: Qt.Edge.TopEdge | Qt.Edge.RightEdge,
    16: Qt.Edge.BottomEdge | Qt.Edge.LeftEdge,
    17: Qt.Edge.BottomEdge | Qt.Edge.RightEdge,
}

_QT_CURSOR_MAP = {
    10: Qt.CursorShape.SizeHorCursor,
    11: Qt.CursorShape.SizeHorCursor,
    12: Qt.CursorShape.SizeVerCursor,
    15: Qt.CursorShape.SizeVerCursor,
    13: Qt.CursorShape.SizeFDiagCursor,
    17: Qt.CursorShape.SizeFDiagCursor,
    14: Qt.CursorShape.SizeBDiagCursor,
    16: Qt.CursorShape.SizeBDiagCursor,
}


class _ScrollProxy:
    def __init__(self, fn):
        self._fn = fn

    def winfo_ismapped(self):
        return bool(self._fn())


class _LabelProxy(QLabel):
    def cget(self, key):
        if key == "text":
            return self.text()
        return ""

    def config(self, **kwargs):
        if "text" in kwargs:
            self.setText(str(kwargs["text"]))

    configure = config

    def winfo_y(self):
        parent = self.parentWidget()
        while parent is not None and not isinstance(parent, _ContentWidget):
            parent = parent.parentWidget()
        return self.mapTo(parent or self.window(), QPoint(0, 0)).y()

    def winfo_height(self):
        return self.height()

    def winfo_width(self):
        return self.width()


class _CheckProxy(QCheckBox):
    def winfo_y(self):
        parent = self.parentWidget()
        while parent is not None and not isinstance(parent, _ContentWidget):
            parent = parent.parentWidget()
        return self.mapTo(parent or self.window(), QPoint(0, 0)).y()

    def winfo_height(self):
        return self.height()

    def winfo_width(self):
        return self.width()


class _ScrollArea(QScrollArea):
    def wheelEvent(self, event):
        mods = event.modifiers()
        shift = bool(mods & Qt.KeyboardModifier.ShiftModifier)
        delta_y = event.angleDelta().y()
        delta_x = event.angleDelta().x()
        raw = delta_y if delta_y != 0 else delta_x
        if raw == 0:
            event.ignore()
            return
        step = int(-raw / 120 * 48) or (-16 if raw > 0 else 16)
        bar = self.horizontalScrollBar() if shift else self.verticalScrollBar()
        if bar is not None and bar.maximum() > 0:
            bar.setValue(max(bar.minimum(), min(bar.maximum(), bar.value() + step)))
            event.accept()
            return
        super().wheelEvent(event)


class _ContentWidget(QWidget):
    def sizeHint(self):
        layout = self.layout()
        if layout is not None:
            layout.activate()
            hint = layout.sizeHint()
            minimum = layout.minimumSize()
            # minimumSize ignora o stretch: a janela usa a sobra para afastar as ações,
            # mas nunca precisa nascer maior que o mínimo real do formulário.
            width = max(DEFAULT_WIDTH - 12, hint.width(), minimum.width())
            height = min(hint.height(), minimum.height()) if minimum.height() > 0 else hint.height()
            if width > 0 and height > 0:
                return QSize(width, height)
        return QSize(DEFAULT_WIDTH - 12, DEFAULT_HEIGHT - 44)

    def minimumSizeHint(self):
        return self.sizeHint()

    def winfo_reqheight(self):
        return self.sizeHint().height()

    def winfo_height(self):
        return self.height()

    def winfo_width(self):
        return self.width()


class App(QWidget):
    _dispatch_sig = Signal(object)

    def __init__(self):
        _ensure_qt_app()
        super().__init__(None, Qt.WindowType.Window | Qt.WindowType.FramelessWindowHint)
        self._main_thread_id = threading.get_ident()
        self._dispatch_sig.connect(self._on_dispatch)
        self.setWindowTitle("Spartan Live")
        self.bg = "#171717"
        self.fg = "#ececec"
        self.muted = "#9a9a9a"
        self.field = "#1c1c1c"
        self.accent = "#c14b4b"
        self._in_tray = False
        self._tray_added = False
        self._tray_hwnd = None
        self._tray_callback = None
        self._old_wndproc = None
        self._tray_pending = ctypes.c_int(0)
        self._on_air = False
        self._timers = {}
        self._timer_seq = 0
        self._edge_cursor_code = 0

        icon = icon_file()
        if icon:
            try:
                self.setWindowIcon(QIcon(icon))
            except Exception:
                pass
        width, height = DEFAULT_WIDTH, DEFAULT_HEIGHT
        origin_x, origin_y = center_on_workarea(primary_workarea(), width, height)
        self.setMinimumSize(240, 240)
        self.setGeometry(origin_x, origin_y, width, height)
        self.setMouseTracking(True)

        self.proc = None
        self.video_proc = None
        self._video_time = 0.0
        self._progress_sock = None
        self._av_ticket = 0
        self.reader = None
        self.video_reader = None
        self.progress_reader = None
        self._retired_procs = []
        self._retired_lock = threading.Lock()
        self._reaper_started = False
        self.running = False
        self.stopping = False
        self._switch_to = None
        self._switch_quality = None
        self._switch_ready = False
        self._switch_ticket = 0
        self._base_status = ""
        self._slow_net = False
        self._slow_streak = 0
        self._viewers_count = 0
        self._guests_count = 0
        self._permanent_count = 0
        self._audience_people = []
        self._audience_filter = ""
        self._audience_dialog = None
        self._replay_dir = None
        self._site_live = True
        self._live_account = ("", "")
        self._live_room = ""
        self._live_room_slug = ""
        self._live_rtmps = False
        self._live_rtmps_host = ""
        self._live_rtmps_port = 1935
        self._account_ok = False
        self._account_role = ""
        self._login_host = ""
        self._login_busy = False
        self._auto_login_done = False
        self._pending_start = False
        self._version_notice_busy = False
        self._version_notice_shown = False
        self._version_notice_hosts = set()
        self._dest_edit = False
        self._secret_rewrite = False
        self._account_popup = None
        self._restream_live = ""
        self._last_viewer_poll = 0.0
        self._hotkeys_installed = False
        self._window_feeder = None
        self.publish = load_json(existing_file("publish.json"), {})
        self.settings = load_json(settings_path(), {})
        saved_borders = self.settings.get("borda_exes")
        self._border_memory = dict(saved_borders) if isinstance(saved_borders, dict) else {}
        self.base_monitors = list_monitors()
        self.windows = list_windows()
        self.monitors = [*self.base_monitors, *self.windows]
        safe_geom = valid_saved_geom(self.settings.get("window_geom"), self.base_monitors)
        if safe_geom:
            self.geometry(safe_geom)
        self._build()
        if self._secret_rewrite:
            try:
                self.save_settings()
            except OSError:
                pass
        self._tray_job = None
        self._dragging = False
        self.show()
        self.after(0, self._borderless)
        self.after(0, self._install_tray_hook)
        self._tray_job = self.after(80, self._pump_tray)
        QApplication.instance().installEventFilter(self)
        self.after(350, self._auto_login)
        self.after(1200, self._check_version_notice)

    def _on_dispatch(self, callback):
        try:
            callback()
        except Exception:
            pass

    def after(self, ms, callback):
        if threading.get_ident() != getattr(self, "_main_thread_id", None):
            if int(ms) <= 0:
                self._dispatch_sig.emit(callback)
                return 0
            self._dispatch_sig.emit(lambda: self.after(ms, callback))
            return 0
        self._timer_seq += 1
        tid = self._timer_seq
        timer = QTimer(self)
        timer.setSingleShot(True)

        def _fire():
            finished = self._timers.pop(tid, None)
            try:
                callback()
            except Exception:
                pass
            if finished is not None:
                finished.deleteLater()

        timer.timeout.connect(_fire)
        self._timers[tid] = timer
        timer.start(max(0, int(ms)))
        return tid

    def after_cancel(self, tid):
        timer = self._timers.pop(tid, None)
        if timer is not None:
            timer.stop()
            timer.deleteLater()

    def geometry(self, spec=None):
        if spec is None:
            ms = getattr(self, "_manual_size", None)
            w, h = ms if ms else (self.width(), self.height())
            return f"{w}x{h}+{self.x()}+{self.y()}"
        m = re.match(r"^\s*(\d+)x(\d+)([+-]+\d+)([+-]+\d+)\s*$", str(spec))
        if m:
            w, h = int(m.group(1)), int(m.group(2))
            x = int(re.sub(r"^\+\+", "+", re.sub(r"^\+-", "-", m.group(3))))
            y = int(re.sub(r"^\+\+", "+", re.sub(r"^\+-", "-", m.group(4))))
            self._manual_size = (w, h)
            self._in_geometry = True
            try:
                self.move(x, y)
                self.resize(w, h)
                self._sync_viewport(w, h)
            finally:
                self._in_geometry = False

    def update_idletasks(self):
        QApplication.processEvents()
        ms = getattr(self, "_manual_size", None)
        if ms:
            self._sync_viewport(ms[0], ms[1])

    def update(self):
        super().update()
        QApplication.processEvents()
        ms = getattr(self, "_manual_size", None)
        if ms:
            self._sync_viewport(ms[0], ms[1])

    def winfo_width(self):
        ms = getattr(self, "_manual_size", None)
        return ms[0] if ms else self.width()

    def winfo_height(self):
        ms = getattr(self, "_manual_size", None)
        return ms[1] if ms else self.height()

    def winfo_x(self):
        return self.x()

    def winfo_y(self):
        return self.y()

    def _hwnd(self):
        try:
            return int(self.winId())
        except Exception:
            return 0

    def _borderless(self):
        try:
            hwnd = self._hwnd()
            if not hwnd:
                return
            user32 = ctypes.windll.user32
            ex = user32.GetWindowLongW(hwnd, -20)
            user32.SetWindowLongW(hwnd, -20, taskbar_exstyle(ex, not self._in_tray))
            self._set_win32_icons(hwnd, presence_icon(self._on_air))
        except Exception:
            pass

    def _set_win32_icons(self, hwnd, path):
        if not hwnd or not path:
            return
        try:
            user32 = ctypes.windll.user32
            small = load_square_icon(path, 16)
            big = load_square_icon(path, 32)
            if small:
                user32.SendMessageW(hwnd, 0x0080, 0, small)
            if big:
                user32.SendMessageW(hwnd, 0x0080, 1, big)
        except Exception:
            pass

    def paintEvent(self, _event):
        painter = QPainter(self)
        painter.fillRect(self.rect(), QColor(self.bg))
        pen = QPen(QColor("#343434"), 1)
        painter.setPen(pen)
        painter.drawRect(0, 0, self.width() - 1, self.height() - 1)
        painter.end()

    def resizeEvent(self, event):
        super().resizeEvent(event)
        sz = event.size()
        ms = getattr(self, "_manual_size", None)
        if ms and (sz.width(), sz.height()) != ms:
            self._sync_viewport(ms[0], ms[1])
            return
        self._sync_viewport(sz.width(), sz.height())

    def _over_scrollbar(self, watched, global_pos):
        if not hasattr(self, "scroll_area"):
            return False
        w = watched if isinstance(watched, QWidget) else QApplication.widgetAt(global_pos)
        vbar = self.scroll_area.verticalScrollBar()
        hbar = self.scroll_area.horizontalScrollBar()
        cur = w
        while cur is not None:
            if cur is vbar or cur is hbar:
                return True
            cur = cur.parentWidget()
        for bar, active in ((vbar, getattr(self, "_need_y", False)), (hbar, getattr(self, "_need_x", False))):
            if active and bar is not None and bar.isVisible():
                bp = bar.mapFromGlobal(global_pos)
                if 0 <= bp.x() < bar.width() and 0 <= bp.y() < bar.height():
                    return True
        return False

    def eventFilter(self, watched, event):
        if not self.isVisible():
            return False
        etype = event.type()
        if etype == QEvent.Type.Wheel and hasattr(self, "scroll_area"):
            w = watched if isinstance(watched, QWidget) else None
            cur = w
            nearest = None
            while cur is not None:
                if isinstance(cur, VolumePill):
                    return False
                if isinstance(cur, QScrollArea):
                    nearest = cur
                    break
                cur = cur.parentWidget()
            mods = event.modifiers()
            shift = bool(mods & Qt.KeyboardModifier.ShiftModifier)
            delta_y = event.angleDelta().y()
            delta_x = event.angleDelta().x()
            raw = delta_y if delta_y != 0 else delta_x
            # Popups (tela, som, microfone, qualidade) têm o próprio scroll.
            # Deixa a roda rolar a lista deles, não o formulário de fundo.
            if nearest is not None and nearest is not self.scroll_area:
                if raw != 0:
                    step = int(-raw / 120 * 48) or (-16 if raw > 0 else 16)
                    bar = nearest.horizontalScrollBar() if shift else nearest.verticalScrollBar()
                    if bar is not None and bar.maximum() > 0:
                        bar.setValue(max(bar.minimum(), min(bar.maximum(), bar.value() + step)))
                        event.accept()
                        return True
                return False
            if nearest is None and w is not None and w.window() is not self:
                return False
            if raw != 0:
                step = int(-raw / 120 * 48) or (-16 if raw > 0 else 16)
                bar = self.scroll_area.horizontalScrollBar() if shift else self.scroll_area.verticalScrollBar()
                if bar is not None and bar.maximum() > 0:
                    bar.setValue(max(bar.minimum(), min(bar.maximum(), bar.value() + step)))
                    event.accept()
                    return True
            return False
        if etype == QEvent.Type.MouseMove and not (event.buttons() & Qt.MouseButton.LeftButton):
            gp = QCursor.pos()
            if self._over_scrollbar(watched, gp):
                if self._edge_cursor_code != 0:
                    self._edge_cursor_code = 0
                    self.unsetCursor()
                return False
            lp = self.mapFromGlobal(gp)
            if 0 <= lp.x() < self.width() and 0 <= lp.y() < self.height():
                code = resize_hit_test(lp.x(), lp.y(), self.width(), self.height(), RESIZE_GRIP)
                if code != self._edge_cursor_code:
                    self._edge_cursor_code = code
                    if code in _QT_CURSOR_MAP:
                        self.setCursor(_QT_CURSOR_MAP[code])
                    else:
                        self.unsetCursor()
        elif etype == QEvent.Type.MouseButtonPress and event.button() == Qt.MouseButton.LeftButton:
            self._manual_size = None
            gp = QCursor.pos()
            if self._over_scrollbar(watched, gp):
                return False
            lp = self.mapFromGlobal(gp)
            if 0 <= lp.x() < self.width() and 0 <= lp.y() < self.height():
                code = resize_hit_test(lp.x(), lp.y(), self.width(), self.height(), RESIZE_GRIP)
                edges = _QT_EDGE_MAP.get(code)
                if edges is not None:
                    self._maximized = False
                    if getattr(self, "max_button", None):
                        self.max_button.configure(text="□")
                    wh = self.windowHandle()
                    if wh is not None and wh.startSystemResize(edges):
                        return True
        return False

    def _caption(self, root_layout):
        bar = QWidget(self)
        bar.setFixedHeight(CAPTION_HEIGHT)
        self._caption_bar = bar
        bar.setStyleSheet(f"background-color: {self.bg};")
        hbox = QHBoxLayout(bar)
        hbox.setContentsMargins(8, 0, 0, 0)
        hbox.setSpacing(0)
        self.account_button = _LabelProxy("Conta", bar)
        self.account_button.setFixedHeight(28)
        self.account_button.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.account_button.setFont(QFont("Segoe UI", 10, QFont.Weight.DemiBold))
        self.account_button.setCursor(Qt.CursorShape.PointingHandCursor)
        self.account_button.setStyleSheet(
            f"""
            QLabel {{
                background-color: #242424; color: {self.fg};
                border: 1px solid #4a4a4a; border-radius: 13px;
                padding: 0px 12px; margin: 3px 4px;
            }}
            QLabel:hover {{
                background-color: #302020; border-color: {self.accent}; color: #ffffff;
            }}
            """
        )
        self.account_button.setToolTip("Conta: servidor, Restreamer e sair.")
        self.account_button.mousePressEvent = (
            lambda ev: self._account_menu() if ev.button() == Qt.MouseButton.LeftButton else None
        )
        self.account_button.hide()
        hbox.addWidget(self.account_button)
        hbox.addStretch(1)
        self._maximized = False
        self._restore_geom = None
        for text, command, color in (
            ("—", self._minimize, self.fg),
            ("□", self._toggle_maximize, self.fg),
            ("✕", self.destroy, "#f0d0d0"),
        ):
            btn = _LabelProxy(text, bar)
            btn.setFixedSize(42, 34)
            btn.setAlignment(Qt.AlignmentFlag.AlignCenter)
            btn.setFont(QFont("Segoe UI", 11))
            btn.setCursor(Qt.CursorShape.PointingHandCursor)
            hover_bg = "#c14b4b" if command == self.destroy else "#2a2a2a"
            btn.setStyleSheet(
                f"QLabel {{ background-color: {self.bg}; color: {color}; }}"
                f"QLabel:hover {{ background-color: {hover_bg}; color: #ffffff; }}"
            )
            btn.mousePressEvent = lambda ev, cmd=command: cmd() if ev.button() == Qt.MouseButton.LeftButton else None
            hbox.addWidget(btn)
            if command == self._toggle_maximize:
                self.max_button = btn

        def _bar_press(ev):
            if ev.button() == Qt.MouseButton.LeftButton:
                lp = self.mapFromGlobal(QCursor.pos())
                code = resize_hit_test(lp.x(), lp.y(), self.width(), self.height(), RESIZE_GRIP)
                if code in _QT_EDGE_MAP:
                    wh = self.windowHandle()
                    if wh is not None:
                        wh.startSystemResize(_QT_EDGE_MAP[code])
                    return
                wh = self.windowHandle()
                if wh is not None:
                    wh.startSystemMove()

        def _bar_dblclick(ev):
            if ev.button() == Qt.MouseButton.LeftButton:
                self._toggle_maximize()

        bar.mousePressEvent = _bar_press
        bar.mouseDoubleClickEvent = _bar_dblclick
        root_layout.addWidget(bar)

    def _toggle_maximize(self):
        if getattr(self, "_maximized", False):
            self._maximized = False
            if getattr(self, "max_button", None):
                self.max_button.configure(text="□")
            geom = self._restore_geom
            if not geom:
                ox, oy = center_on_workarea(primary_workarea(), DEFAULT_WIDTH, DEFAULT_HEIGHT)
                geom = f"{DEFAULT_WIDTH}x{DEFAULT_HEIGHT}+{ox}+{oy}"
            self.geometry(geom)
            return "break"
        self._restore_geom = f"{max(200, self.width())}x{max(200, self.height())}+{self.x()}+{self.y()}"
        left, top, right, bottom = primary_workarea()
        self._maximized = True
        if getattr(self, "max_button", None):
            self.max_button.configure(text="❐")
        self.geometry(f"{max(200, right - left)}x{max(200, bottom - top)}+{left}+{top}")
        return "break"

    def _taskbar_button(self, visible):
        hwnd = self._hwnd()
        if not hwnd:
            return
        user32 = ctypes.windll.user32
        ex = user32.GetWindowLongW(hwnd, -20)
        user32.SetWindowLongW(hwnd, -20, taskbar_exstyle(ex, visible))
        user32.SetWindowPos(hwnd, 0, 0, 0, 0, 0, 0x0037)

    def _minimize(self):
        if self._show_tray():
            self._in_tray = True
            self._taskbar_button(False)
            self.hide()
            hwnd = self._hwnd()
            if hwnd:
                ctypes.windll.user32.ShowWindow(hwnd, 0)
            self._taskbar_button(False)
            return
        self.showMinimized()

    def _install_tray_hook(self):
        if self._tray_hwnd:
            return
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        user32.CreateWindowExW.argtypes = [
            wintypes.DWORD, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.DWORD,
            ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
            wintypes.HWND, wintypes.HMENU, wintypes.HINSTANCE, wintypes.LPVOID,
        ]
        user32.CreateWindowExW.restype = wintypes.HWND
        user32.SetWindowLongPtrW.argtypes = [wintypes.HWND, ctypes.c_int, ctypes.c_void_p]
        user32.SetWindowLongPtrW.restype = ctypes.c_void_p
        user32.DestroyWindow.argtypes = [wintypes.HWND]
        hwnd = user32.CreateWindowExW(0, "Static", "SpartanLiveTray", 0, 0, 0, 0, 0, -3, None, None, None)
        if not hwnd:
            return
        self._tray_callback = _WNDPROC(self._tray_message)
        previous = user32.SetWindowLongPtrW(hwnd, -4, ctypes.cast(self._tray_callback, ctypes.c_void_p))
        if not previous and ctypes.get_last_error():
            user32.DestroyWindow(hwnd)
            self._tray_callback = None
            return
        self._tray_hwnd = hwnd
        self._old_wndproc = previous

    def _tray_message(self, hwnd, msg, wparam, lparam):
        if msg == WM_TRAY:
            action = tray_action(lparam)
            if action == "open":
                self._tray_pending.value = 1
            elif action == "menu":
                self._tray_pending.value = 2
            return 0
        if self._old_wndproc:
            user32 = ctypes.WinDLL("user32", use_last_error=True)
            user32.CallWindowProcW.argtypes = [ctypes.c_void_p, wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
            user32.CallWindowProcW.restype = ctypes.c_ssize_t
            return user32.CallWindowProcW(self._old_wndproc, hwnd, msg, wparam, lparam)
        return 0

    def _pump_tray(self):
        pending = int(self._tray_pending.value)
        if pending:
            self._tray_pending.value = 0
            if pending == 1:
                self._restore_from_tray()
            elif pending == 2:
                self._tray_menu()
        self._tick_meters_and_viewers()
        self._tray_job = self.after(80, self._pump_tray)

    def _tray_icon(self):
        user32 = ctypes.windll.user32
        small = int(user32.GetSystemMetrics(49) or 16)
        large = int(user32.GetSystemMetrics(11) or 32)
        size = max(32, small * 2, large)
        return load_square_icon(presence_icon(self._on_air), size)

    def _notify(self, action, icon):
        shell32 = ctypes.WinDLL("shell32", use_last_error=True)
        shell32.Shell_NotifyIconW.argtypes = [wintypes.DWORD, ctypes.POINTER(NOTIFYICONDATAW)]
        shell32.Shell_NotifyIconW.restype = wintypes.BOOL
        data = NOTIFYICONDATAW()
        data.cbSize = ctypes.sizeof(NOTIFYICONDATAW)
        data.hWnd = self._tray_hwnd or self._hwnd()
        data.uID = 1
        data.uFlags = NIF_MESSAGE | NIF_TIP | (NIF_ICON if icon else 0)
        data.uCallbackMessage = WM_TRAY
        data.hIcon = icon or 0
        data.szTip = "Spartan Live — ao vivo" if self._on_air else "Spartan Live"
        return bool(shell32.Shell_NotifyIconW(action, ctypes.byref(data)))

    def _show_tray(self):
        self._install_tray_hook()
        if not self._tray_hwnd:
            return False
        icon = self._tray_icon()
        if not icon:
            return False
        action = NIM_MODIFY if self._tray_added else NIM_ADD
        ok = self._notify(action, icon)
        ctypes.windll.user32.DestroyIcon(icon)
        if ok:
            self._tray_added = True
        return ok

    def _hide_tray(self):
        if not self._tray_added:
            return
        self._notify(NIM_DELETE, None)
        self._tray_added = False

    def _restore_from_tray(self):
        self._in_tray = False
        self._taskbar_button(True)
        self.showNormal()
        self.raise_()
        self.activateWindow()
        hwnd = self._hwnd()
        if hwnd:
            ctypes.windll.user32.ShowWindow(hwnd, 9)
            ctypes.windll.user32.SetForegroundWindow(hwnd)
        self._taskbar_button(True)
        self._hide_tray()
        self._borderless()

    def _tray_menu(self):
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        user32.CreatePopupMenu.restype = wintypes.HMENU
        user32.AppendMenuW.argtypes = [wintypes.HMENU, wintypes.UINT, ctypes.c_size_t, wintypes.LPCWSTR]
        user32.TrackPopupMenu.argtypes = [wintypes.HMENU, wintypes.UINT, ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.HWND, ctypes.c_void_p]
        user32.TrackPopupMenu.restype = wintypes.UINT
        user32.DestroyMenu.argtypes = [wintypes.HMENU]
        user32.GetCursorPos.argtypes = [ctypes.c_void_p]
        menu = user32.CreatePopupMenu()
        user32.AppendMenuW(menu, 0, 1, "Abrir")
        user32.AppendMenuW(menu, 0, 2, "Sair")

        class POINT(ctypes.Structure):
            _fields_ = [("x", ctypes.c_long), ("y", ctypes.c_long)]

        point = POINT()
        user32.GetCursorPos(ctypes.byref(point))
        user32.SetForegroundWindow(self._hwnd())
        command = user32.TrackPopupMenu(menu, 0x0100 | 0x0080 | 0x0008 | 0x0020, point.x, point.y, 0, self._hwnd(), None)
        user32.DestroyMenu(menu)
        if command == 1:
            self._restore_from_tray()
        elif command == 2:
            self.destroy()

    def _paint_presence(self, live):
        self._on_air = bool(live)
        path = presence_icon(self._on_air)
        if path:
            try:
                self.setWindowIcon(QIcon(path))
                self._set_win32_icons(self._hwnd(), path)
            except Exception:
                pass
        if self._tray_added:
            self._show_tray()

    def _build(self):
        root_layout = QVBoxLayout(self)
        root_layout.setContentsMargins(6, ROOT_TOP, 6, ROOT_BOTTOM)
        root_layout.setSpacing(0)
        self._caption(root_layout)

        self.scroll_area = _ScrollArea(self)
        self.scroll_area.setWidgetResizable(False)
        self.scroll_area.setFrameShape(QFrame.Shape.NoFrame)
        self.scroll_area.setStyleSheet(
            f"""
            QScrollArea {{ background-color: {self.bg}; border: none; }}
            QScrollBar:vertical {{
                background: #202020; width: 12px; margin: 0px; border-radius: 6px;
            }}
            QScrollBar::handle:vertical {{
                background: #666666; min-height: 28px; border-radius: 5px; margin: 2px;
            }}
            QScrollBar::handle:vertical:hover {{
                background: #c14b4b;
            }}
            QScrollBar::add-line:vertical, QScrollBar::sub-line:vertical,
            QScrollBar::add-page:vertical, QScrollBar::sub-page:vertical {{
                background: none; height: 0px;
            }}
            QScrollBar:horizontal {{
                background: #202020; height: 12px; margin: 0px; border-radius: 6px;
            }}
            QScrollBar::handle:horizontal {{
                background: #666666; min-width: 28px; border-radius: 5px; margin: 2px;
            }}
            QScrollBar::handle:horizontal:hover {{
                background: #c14b4b;
            }}
            QScrollBar::add-line:horizontal, QScrollBar::sub-line:horizontal,
            QScrollBar::add-page:horizontal, QScrollBar::sub-page:horizontal {{
                background: none; width: 0px;
            }}
            """
        )
        root_layout.addWidget(self.scroll_area, 1)

        self.version_label = QLabel(f"Versão {app_version()}", self)
        self.version_label.setFont(QFont("Segoe UI", 8))
        self.version_label.setFixedHeight(FOOTER_HEIGHT)
        self.version_label.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.version_label.setStyleSheet(f"color: {self.muted}; padding: 0px;")
        root_layout.addWidget(self.version_label, 0)

        self.content = _ContentWidget()
        self.content.setStyleSheet(f"background-color: {self.bg};")
        self._content_layout = QVBoxLayout(self.content)
        self._content_layout.setContentsMargins(18, 2, 18, 12)
        self._content_layout.setSpacing(7)
        self.scroll_area.setWidget(self.content)

        self._need_x = False
        self._need_y = False
        self.v_scroll = _ScrollProxy(lambda: self._need_y)
        self.h_scroll = _ScrollProxy(lambda: self._need_x)

        title = QLabel("Spartan Live", self.content)
        title.setFont(QFont("Segoe UI", 18, QFont.Weight.Bold))
        title.setStyleSheet(f"color: {self.fg};")
        self._content_layout.addWidget(title)

        hint = QLabel("Escolhe a tela, o som e a imagem.", self.content)
        hint.setFont(QFont("Segoe UI", 10))
        hint.setStyleSheet(f"color: {self.muted};")
        self._content_layout.addWidget(hint)

        self.nick = _QtVar(clean_nick(self.settings.get("nick", "")))
        secret, self._secret_rewrite = stored_secret(self.settings)
        self.password = _QtVar(secret)
        self.host = _QtVar(clean_host(self.settings.get("host") or "", ""))
        self.restream = _QtVar(str(self.settings.get("restream") or ""))
        chosen = parse_quality(self.settings.get("quality"), self.settings.get("fps"))
        self.quality = _QtVar(chosen[0])
        self.monitor_index = _QtVar(int(self.settings.get("monitor") or 0))
        if self.monitor_index.get() >= len(self.monitors):
            self.monitor_index.set(0)

        account_row = QWidget(self.content)
        account_box = QHBoxLayout(account_row)
        account_box.setContentsMargins(0, 0, 0, 0)
        account_box.setSpacing(8)
        self.nick_entry = self._field(
            "Apelido",
            self.nick,
            hint="Nome da conta no site, em minúscula.",
            max_len=24,
            allow="nick",
            target=account_box,
        )
        self.password_entry = self._field(
            "Senha",
            self.password,
            hint="A senha dessa conta no site.",
            max_len=128,
            allow="secret",
            target=account_box,
        )
        account_box.setStretch(0, 1)
        account_box.setStretch(1, 1)
        self.login_button = PillButton(account_row, "Entrar", self._login_click, self.bg, self.accent, "#f6f1f1", height=36)
        self.login_button.setToolTip("Confere a conta no site. Depois disso ela fica no canto de cima.")
        account_box.addWidget(self.login_button, 0, Qt.AlignmentFlag.AlignBottom)
        self.nick_entry.returnPressed.connect(self._login_click)
        self.password_entry.returnPressed.connect(self._login_click)
        self.account_row = account_row
        self._content_layout.addWidget(account_row)

        room_row = QWidget(self.content)
        room_bar = QHBoxLayout(room_row)
        room_bar.setContentsMargins(0, 0, 0, 0)
        room_bar.setSpacing(8)
        room_lbl = QLabel("Sala", room_row)
        room_lbl.setFont(QFont("Segoe UI", 10))
        room_lbl.setStyleSheet(f"color: {self.muted};")
        room_bar.addWidget(room_lbl)
        self._room_label = _QtVar("")
        self.room_choice = Choice(
            room_row,
            self._room_label,
            [],
            self.bg,
            self.field,
            self.fg,
            self.accent,
        )
        self.room_choice.setFixedHeight(34)
        self.room_choice.setMinimumWidth(120)
        self._room_label.trace_add("write", lambda *_args: self._room_label_changed())
        room_bar.addWidget(self.room_choice, 1)
        self.room_refresh = QPushButton("↻", room_row)
        self.room_refresh.setFixedSize(34, 34)
        self.room_refresh.setToolTip("Atualizar lista de salas")
        self.room_refresh.setCursor(Qt.CursorShape.PointingHandCursor)
        self.room_refresh.setStyleSheet(
            f"""
            QPushButton {{
                background-color: {self.field}; color: {self.fg};
                border: 1px solid #343434; border-radius: 8px;
                font-size: 16px;
            }}
            QPushButton:hover {{ border-color: {self.accent}; }}
            QPushButton:disabled {{ color: {self.muted}; }}
            """
        )
        self.room_refresh.clicked.connect(self._refresh_rooms)
        room_bar.addWidget(self.room_refresh)
        self.room_row = room_row
        self.room_row.hide()
        self._content_layout.addWidget(room_row)
        self._rooms = []
        self._room_id = str(self.settings.get("room") or "")
        self._room_slug = ""
        self._rtmps_host = ""
        self._rtmps_port = 1936
        self._rtmps = False
        dest_check_style = (
            f"""
            QCheckBox {{ color: {self.fg}; spacing: 6px; }}
            QCheckBox::indicator {{
                width: 16px; height: 16px; border-radius: 4px;
                border: 1px solid #484848; background-color: {self.field};
            }}
            QCheckBox::indicator:checked {{
                background-color: {self.accent}; border-color: {self.accent};
            }}
            """
        )
        dest_entry_style = (
            f"""
            QLineEdit {{
                background-color: {self.field}; color: {self.fg};
                border: 1px solid #343434; border-radius: 8px; padding: 2px 10px;
            }}
            QLineEdit:focus {{
                border: 1px solid {self.accent};
            }}
            """
        )

        host_box = QWidget(self.content)
        host_vbox = QVBoxLayout(host_box)
        host_vbox.setContentsMargins(0, 0, 0, 0)
        host_vbox.setSpacing(2)
        host_lbl = QLabel("Servidor", host_box)
        host_lbl.setFont(QFont("Segoe UI", 10))
        host_lbl.setStyleSheet(f"color: {self.muted};")
        host_vbox.addWidget(host_lbl)
        host_row = QWidget(host_box)
        host_bar = QHBoxLayout(host_row)
        host_bar.setContentsMargins(0, 0, 0, 0)
        host_bar.setSpacing(8)
        self.site_check = _CheckProxy("Página", host_row)
        self.site_check.setFont(QFont("Segoe UI", 10))
        self.site_check.setChecked(self.settings.get("site") is not False)
        self.site_check.setStyleSheet(dest_check_style)
        self.site_check.setToolTip("Mandar para a página dos amigos, no endereço ao lado.")
        host_bar.addWidget(self.site_check)
        host_entry = QLineEdit(str(self.host.get() or ""), host_row)
        host_entry.setFont(QFont("Segoe UI", 11))
        host_entry.setFixedHeight(36)
        host_entry.setStyleSheet(dest_entry_style)

        def _apply_host(txt):
            self.host._value = str(txt or "")

        host_entry.textChanged.connect(_apply_host)
        self.host._sync_fn = host_entry.text
        self.host.trace_add(
            "write",
            lambda: host_entry.setText(str(self.host._value or ""))
            if host_entry.text() != str(self.host._value or "")
            else None,
        )
        host_bar.addWidget(host_entry, 1)
        host_vbox.addWidget(host_row)
        self.host_box = host_box
        self._content_layout.addWidget(host_box)

        dest_row = QWidget(self.content)
        dest_box = QHBoxLayout(dest_row)
        dest_box.setContentsMargins(0, 0, 0, 0)
        dest_box.setSpacing(8)
        restream_flag = self.settings.get("restream_on")
        if restream_flag is None:
            restream_flag = bool(str(self.restream.get() or "").strip())
        self.restream_check = _CheckProxy("Restreamer", dest_row)
        self.restream_check.setFont(QFont("Segoe UI", 10))
        self.restream_check.setChecked(bool(restream_flag))
        self.restream_check.setStyleSheet(dest_check_style)
        self.restream_check.setToolTip("Mandar uma cópia para o Restreamer. Cola o rtmp:// ao lado.")
        dest_box.addWidget(self.restream_check)
        self.restream_entry = QLineEdit(str(self.restream.get() or ""), dest_row)
        self.restream_entry.setFont(QFont("Segoe UI", 11))
        self.restream_entry.setFixedHeight(36)
        self.restream_entry.setPlaceholderText("rtmp://  (vazio = não manda)")
        self.restream_entry.setToolTip("Cola o endereço RTMP do Restreamer. Só vale ao clicar em Transmitir ou Guardar.")
        self.restream_entry.setStyleSheet(dest_entry_style)

        def _apply_restream(txt):
            self.restream._value = str(txt or "")
            if str(txt or "").strip() and not self.restream_check.isChecked():
                self.restream_check.setChecked(True)

        self.restream_entry.textChanged.connect(_apply_restream)
        self.restream._sync_fn = self.restream_entry.text
        self.restream.trace_add(
            "write",
            lambda: self.restream_entry.setText(str(self.restream._value or ""))
            if self.restream_entry.text() != str(self.restream._value or "")
            else None,
        )
        dest_box.addWidget(self.restream_entry, 1)
        self.dest_row = dest_row
        self._content_layout.addWidget(dest_row)

        self.monitor_labels = [monitor_label(i, monitor) for i, monitor in enumerate(self.monitors)] or ["Tela 1"]
        saved = self.monitor_index.get()
        if saved >= len(self.monitor_labels):
            saved = 0
        self.monitor_choice = _QtVar(self.monitor_labels[saved])
        self._choice(
            "Tela",
            self.monitor_choice,
            self.monitor_labels,
            before_open=self.refresh_targets,
            refresh_cmd=self.refresh_targets,
            targets_provider=lambda: self.monitors,
        )
        self.monitor_choice.trace_add("write", lambda *_args: self._screen_changed())

        self.border_row = QWidget(self.content)
        border_bar = QHBoxLayout(self.border_row)
        border_bar.setContentsMargins(0, 0, 0, 0)
        border_bar.setSpacing(8)
        self.border_check = _CheckProxy("Sem a borda amarela", self.border_row)
        self.border_check.setFont(QFont("Segoe UI", 10))
        self.border_check.setChecked(
            border_mode_from_setting(self.settings.get("borda")) == BORDER_MODE_BORDERLESS
        )
        self.border_check.setStyleSheet(dest_check_style)
        self.border_check.setToolTip(
            "O Windows 10 desenha uma caixa amarela em volta da janela durante a transmissão. "
            "Marcado, o programa pega a janela de um jeito que não tem borda. "
            "Se o jogo travar a imagem, ele volta sozinho para o jeito com borda."
        )
        self.border_check.toggled.connect(self._border_toggled)
        border_bar.addWidget(self.border_check)
        border_bar.addStretch(1)
        self._content_layout.addWidget(self.border_row)
        self._sync_border_check()

        self.pc_devices = []
        self.mic_devices = []
        self.pc_by_label = {WINDOW_AUDIO_LABEL: WINDOW_AUDIO_TOKEN}
        try:
            self.pc_devices, self.mic_devices = list_sound_devices()
        except Exception:
            self.pc_devices, self.mic_devices = [], []
        pc_labels = ["Sem som do PC", WINDOW_AUDIO_LABEL]
        for name in self.pc_devices:
            label = playback_label(name)
            self.pc_by_label[label] = name
            pc_labels.append(label)
        saved_pc = chosen_pc_audio(self.settings.get("pc_audio"), self.pc_devices, system_default_playback())
        saved_pc_label = next((label for label, full in self.pc_by_label.items() if full == saved_pc), "Sem som do PC")
        self._last_speaker_label = (
            saved_pc_label
            if saved_pc_label not in ("Sem som do PC", WINDOW_AUDIO_LABEL)
            else next(
                (label for label, full in self.pc_by_label.items() if full == system_default_playback()),
                pc_labels[2] if len(pc_labels) > 2 else "Sem som do PC",
            )
        )
        saved_mic = self.settings.get("mic") or ""
        if saved_mic not in self.mic_devices:
            saved_mic = ""
        self.pc_choice = _QtVar(saved_pc_label)
        self.mic_choice = _QtVar(saved_mic or "Sem microfone")
        self.pc_volume = _QtVar(clamp_gain(self.settings.get("pc_volume", 100)))
        self.mic_volume = _QtVar(clamp_gain(self.settings.get("mic_volume", 100)))
        self._mic_muted = False
        self._program_pid_by_label = {}
        self._sound_devices = []
        self._sound_programs = []
        self.pc_meter = self._choice(
            "Som do PC",
            self.pc_choice,
            pc_labels,
            self.pc_volume,
            self._gain_changed,
            before_open=self.refresh_sound_sources,
            sound_provider=self.sound_catalog,
        )
        self.mic_meter = self._choice("Microfone", self.mic_choice, ["Sem microfone", *self.mic_devices], self.mic_volume, self._gain_changed)
        self.audio_live = None
        self.live_nick = ""
        self.live_host = ""
        self.pc_choice.trace_add("write", lambda *_args: self._audio_changed())
        self.mic_choice.trace_add("write", lambda *_args: self._audio_changed())
        self.refresh_sound_sources()
        if isinstance(saved_pc, str) and saved_pc.startswith("exe:"):
            for label, token in self.pc_by_label.items():
                if token == saved_pc:
                    self.pc_choice._value = label
                    widget = getattr(self, "pc_choice_widget", None)
                    if widget is not None:
                        widget.redraw()
                    break

        quality_box = QWidget(self.content)
        q_vbox = QVBoxLayout(quality_box)
        q_vbox.setContentsMargins(0, 2, 0, 0)
        q_vbox.setSpacing(4)
        q_lbl = QLabel("Imagem", quality_box)
        q_lbl.setFont(QFont("Segoe UI", 10))
        q_lbl.setStyleSheet(f"color: {self.muted};")
        q_vbox.addWidget(q_lbl)

        quality_grid_w = QWidget(quality_box)
        q_grid = QGridLayout(quality_grid_w)
        q_grid.setContentsMargins(0, 0, 0, 0)
        q_grid.setHorizontalSpacing(8)
        q_grid.setVerticalSpacing(4)
        self.quality_buttons = {}
        for index, (key, label, _width, _height, _fps) in enumerate(QUALITY_OPTIONS[:4]):
            button = PillButton(
                quality_grid_w, label, lambda key=key: self.quality.set(key),
                self.bg, self.field, self.fg, height=32,
            )
            q_grid.addWidget(button, index // 2, index % 2)
            self.quality_buttons[key] = button

        self.potato_hint = QLabel("PC batata, ou internet discada? tente a opção abaixo!", quality_grid_w)
        self.potato_hint.setFont(QFont("Segoe UI", 9))
        self.potato_hint.setStyleSheet(f"color: {self.muted};")
        q_grid.addWidget(self.potato_hint, 2, 0, 1, 2)

        potato_key, potato_label, _pw, _ph, _pfps = QUALITY_OPTIONS[4]
        potato_button = PillButton(
            quality_grid_w, potato_label, lambda key=potato_key: self.quality.set(key),
            self.bg, self.field, self.fg, height=32,
        )
        q_grid.addWidget(potato_button, 3, 0, 1, 2)
        self.quality_buttons[potato_key] = potato_button
        q_grid.setColumnStretch(0, 1)
        q_grid.setColumnStretch(1, 1)
        q_vbox.addWidget(quality_grid_w)
        self._content_layout.addWidget(quality_box)

        self.quality.trace_add("write", lambda *_args: self._quality_changed())
        self._paint_quality()

        self.status = _LabelProxy("Parado.", self.content)
        self.status.setFont(QFont("Segoe UI", 10))
        self.status.setWordWrap(True)
        self.status.setStyleSheet(f"color: {self.muted};")
        self._content_layout.addWidget(self.status)

        self.start_with_windows = _QtVar(read_startup_enabled())
        check_style = (
            f"""
            QCheckBox {{ color: {self.fg}; spacing: 8px; }}
            QCheckBox::indicator {{
                width: 16px; height: 16px; border-radius: 4px;
                border: 1px solid #484848; background-color: {self.field};
            }}
            QCheckBox::indicator:checked {{
                background-color: {self.accent}; border-color: {self.accent};
            }}
            """
        )
        self.windows_check = _CheckProxy("Abrir com o Windows, sem iniciar a live", self.content)
        self.windows_check.setFont(QFont("Segoe UI", 10))
        self.windows_check.setChecked(bool(self.start_with_windows.get()))
        self.windows_check.setStyleSheet(check_style)

        def _on_chk(state):
            self.start_with_windows._value = bool(state)
            self._startup_toggled()

        self.windows_check.toggled.connect(_on_chk)
        self._content_layout.addWidget(self.windows_check)

        self.share_temp = False
        self.share_perm = False
        self._share_seq = 0
        self.share_temp_check = _CheckProxy("Compartilhar com convidados temporários", self.content)
        self.share_temp_check.setFont(QFont("Segoe UI", 10))
        self.share_temp_check.setChecked(False)
        self.share_temp_check.setStyleSheet(check_style)
        self.share_temp_check.toggled.connect(self._on_share_temp)
        self._content_layout.addWidget(self.share_temp_check)

        self.share_perm_check = _CheckProxy("Compartilhar com convidados permanentes", self.content)
        self.share_perm_check.setFont(QFont("Segoe UI", 10))
        self.share_perm_check.setChecked(False)
        self.share_perm_check.setStyleSheet(check_style)
        self.share_perm_check.toggled.connect(self._on_share_perm)
        self._content_layout.addWidget(self.share_perm_check)

        self._content_layout.addStretch(1)

        actions = QWidget(self.content)
        actions_row = QHBoxLayout(actions)
        actions_row.setContentsMargins(0, 0, 0, 0)
        actions_row.setSpacing(8)
        self.replay_check = _CheckProxy("Guardar 10 min", actions)
        self.replay_check.setFont(QFont("Segoe UI", 9))
        self.replay_check.setChecked(False)
        self.replay_check.setStyleSheet(check_style)
        self.replay_check.setToolTip("Guarda os últimos 10 min no PC. Só vale ao clicar em Transmitir ou Guardar. Sem site e sem Restreamer, só grava.")
        self.replay_check.toggled.connect(lambda *_args: self._paint_start_button())
        self.replay_save = QPushButton("Salvar clipe", actions)
        self.replay_save.setFont(QFont("Segoe UI", 9))
        self.replay_save.setCursor(Qt.CursorShape.PointingHandCursor)
        self.replay_save.setFixedHeight(40)
        self.replay_save.setStyleSheet(
            f"QPushButton {{ color: {self.fg}; background: {self.field}; border: 1px solid #484848; "
            "border-radius: 8px; padding: 0 12px; }"
        )
        self.replay_save.clicked.connect(self._save_replay_clip)
        self.audience_button = PillButton(
            actions, "Espectadores", self._open_audience, self.bg, "#2a2a2a", self.fg, height=40
        )
        self.button = PillButton(actions, "Transmitir", self.toggle, self.bg, self.accent, "#f6f1f1", height=40)
        actions_row.addWidget(self.replay_check)
        actions_row.addWidget(self.replay_save)
        actions_row.addWidget(self.audience_button, 1)
        actions_row.addWidget(self.button, 2)
        self._content_layout.addWidget(actions)
        self.site_check.toggled.connect(lambda *_args: self._paint_start_button())
        self.restream_check.toggled.connect(lambda *_args: self._paint_start_button())
        self.restream_entry.textChanged.connect(lambda *_args: self._paint_start_button())
        self._paint_start_button()
        self._sync_viewport()

    def _sync_viewport(self, w=None, h=None):
        if not hasattr(self, "scroll_area") or not hasattr(self, "content"):
            return
        natural = self.content.sizeHint()
        base_w = max(DEFAULT_WIDTH - 12, int(natural.width()))
        base_h = max(1, int(natural.height()))
        ms = getattr(self, "_manual_size", None)
        eff_w = int(w) if isinstance(w, (int, float)) else (ms[0] if ms else self.width())
        eff_h = int(h) if isinstance(h, (int, float)) else (ms[1] if ms else self.height())
        total_w = max(1, eff_w - 12)
        total_h = max(1, eff_h - scroll_chrome_height())
        bar = 12
        need_x, need_y = scroll_bars_needed(total_w, total_h, base_w, base_h)
        for _ in range(2):
            avail_w = max(1, total_w - (bar if need_y else 0))
            avail_h = max(1, total_h - (bar if need_x else 0))
            need_x, need_y = scroll_bars_needed(avail_w, avail_h, base_w, base_h)
        avail_w = max(1, total_w - (bar if need_y else 0))
        avail_h = max(1, total_h - (bar if need_x else 0))
        target_w = max(base_w, avail_w)
        target_h = max(base_h, avail_h)
        self._need_x = need_x
        self._need_y = need_y
        self.scroll_area.setVerticalScrollBarPolicy(
            Qt.ScrollBarPolicy.ScrollBarAlwaysOn if need_y else Qt.ScrollBarPolicy.ScrollBarAlwaysOff
        )
        self.scroll_area.setHorizontalScrollBarPolicy(
            Qt.ScrollBarPolicy.ScrollBarAlwaysOn if need_x else Qt.ScrollBarPolicy.ScrollBarAlwaysOff
        )
        self.content.setMinimumSize(base_w, base_h)
        self.content.resize(target_w, target_h)

    def _field(self, label, variable, hint="", max_len=0, allow="", target=None):
        box = QWidget(self.content)
        vbox = QVBoxLayout(box)
        vbox.setContentsMargins(0, 0, 0, 0)
        vbox.setSpacing(2)
        lbl = QLabel(label, box)
        lbl.setFont(QFont("Segoe UI", 10))
        lbl.setStyleSheet(f"color: {self.muted};")
        vbox.addWidget(lbl)
        entry = QLineEdit(str(variable.get() or ""), box)
        entry.setFont(QFont("Segoe UI", 11))
        entry.setFixedHeight(36)
        if max_len > 0:
            entry.setMaxLength(int(max_len))
        entry.setStyleSheet(
            f"""
            QLineEdit {{
                background-color: {self.field}; color: {self.fg};
                border: 1px solid #343434; border-radius: 8px; padding: 2px 10px;
            }}
            QLineEdit:focus {{
                border: 1px solid {self.accent};
            }}
            """
        )

        if allow == "secret":
            entry.setEchoMode(QLineEdit.EchoMode.Password)
            entry.setToolTip("É a senha da sua conta no site, não a do link de primeiro acesso.")

        def _apply_text(txt):
            text = str(txt or "")
            if allow == "nick":
                kept = clean_nick(text)
                if any(not ch.isascii() for ch in text):
                    entry.setToolTip('Apelido sem acento: escreva "jose" em vez de "josé".')
                elif kept != text.strip():
                    entry.setToolTip("O apelido é o nome da conta: tudo em minúscula.")
                else:
                    entry.setToolTip("")
                if kept != entry.text():
                    cursor = entry.cursorPosition()
                    entry.blockSignals(True)
                    entry.setText(kept)
                    entry.setCursorPosition(min(cursor, len(kept)))
                    entry.blockSignals(False)
                text = kept
            variable._value = text

        entry.textChanged.connect(_apply_text)
        variable._sync_fn = entry.text
        variable.trace_add("write", lambda: entry.setText(str(variable._value or "")) if entry.text() != str(variable._value or "") else None)
        vbox.addWidget(entry)
        if hint:
            tip = QLabel(hint, box)
            tip.setFont(QFont("Segoe UI", 8))
            tip.setWordWrap(True)
            tip.setStyleSheet(f"color: {self.muted};")
            vbox.addWidget(tip)
        (self._content_layout if target is None else target).addWidget(box)
        return entry

    def _choice(self, label, variable, labels, volume_var=None, volume_cmd=None, before_open=None, refresh_cmd=None, targets_provider=None, sound_provider=None):
        box = QWidget(self.content)
        vbox = QVBoxLayout(box)
        vbox.setContentsMargins(0, 0, 0, 0)
        vbox.setSpacing(3)
        head = QWidget(box)
        hbox = QHBoxLayout(head)
        hbox.setContentsMargins(0, 0, 0, 0)
        hbox.setSpacing(4)
        lbl = QLabel(label, head)
        lbl.setFont(QFont("Segoe UI", 10))
        lbl.setStyleSheet(f"color: {self.muted};")
        hbox.addWidget(lbl)
        hbox.addStretch(1)
        if refresh_cmd is not None:
            self.refresh_btn = _MiniTagButton(head, "↻ Atualizar", "#252525", self.fg, self.accent, refresh_cmd)
            hbox.addWidget(self.refresh_btn)
        pill = None
        if volume_var is not None:
            pill = VolumePill(head, volume_var, volume_cmd, self.bg, self.field, self.muted, self.accent)
            hbox.addWidget(pill)
        vbox.addWidget(head)
        ch = Choice(
            box,
            variable,
            labels,
            self.bg,
            self.field,
            self.fg,
            self.accent,
            before_open=before_open,
            targets_provider=targets_provider,
            refresh_cmd=refresh_cmd,
            sound_provider=sound_provider,
        )
        if refresh_cmd is not None:
            self.monitor_choice_widget = ch
        if sound_provider is not None:
            self.pc_choice_widget = ch
        vbox.addWidget(ch)
        self._content_layout.addWidget(box)
        return pill

    def refresh_sound_sources(self):
        try:
            self.windows = list_windows()
        except Exception:
            self.windows = getattr(self, "windows", []) or []
        devices, programs = group_sound_sources(getattr(self, "pc_devices", []), self.windows)
        self._sound_devices = devices
        self._sound_programs = programs
        book = getattr(self, "_program_pid_by_label", None)
        if not isinstance(book, dict):
            book = {}
            self._program_pid_by_label = book
        for row in programs:
            self.pc_by_label[row["label"]] = row["token"]
            book[row["label"]] = row["pid"]
        labels = [row["label"] for row in devices] + [row["label"] for row in programs]
        widget = getattr(self, "pc_choice_widget", None)
        if widget is not None and labels:
            widget.set_labels(labels)

    def sound_catalog(self, query=""):
        devices, programs = group_sound_sources(
            getattr(self, "pc_devices", []),
            getattr(self, "windows", []),
            query,
        )
        return {"devices": devices, "programs": programs}

    def refresh_targets(self):
        current_label = self.monitor_choice.get() if hasattr(self, "monitor_choice") else ""
        current_idx = self.selected_monitor() if hasattr(self, "monitor_choice") else 0
        current_item = self.monitors[current_idx] if 0 <= current_idx < len(self.monitors) else None
        self.base_monitors = list_monitors()
        self.windows = list_windows()
        self.monitors = [*self.base_monitors, *self.windows]
        self.monitor_labels = [monitor_label(i, monitor) for i, monitor in enumerate(self.monitors)] or ["Tela 1"]
        widget = getattr(self, "monitor_choice_widget", None)
        if widget is not None:
            widget.set_labels(self.monitor_labels)
        if current_label in self.monitor_labels:
            return
        if current_item and current_item.get("kind") == "window":
            hwnd = int(current_item.get("hwnd") or 0)
            for idx, item in enumerate(self.monitors):
                if item.get("kind") == "window" and int(item.get("hwnd") or 0) == hwnd:
                    self.monitor_choice._value = self.monitor_labels[idx]
                    if widget is not None:
                        widget.redraw()
                    return
        if getattr(self, "_closed_window_hold", False) or (
            self.running and isinstance(current_item, dict) and current_item.get("kind") == "window"
        ):
            self._clear_closed_choice()
            return
        if self.monitor_labels:
            self.monitor_choice._value = self.monitor_labels[0]
            if widget is not None:
                widget.redraw()

    def _clear_closed_choice(self):
        if not hasattr(self, "monitor_choice"):
            return
        if self.monitor_choice.get() == CLOSED_WINDOW_CHOICE:
            widget = getattr(self, "monitor_choice_widget", None)
            if widget is not None:
                widget.redraw()
            return
        self.monitor_choice._value = CLOSED_WINDOW_CHOICE
        widget = getattr(self, "monitor_choice_widget", None)
        if widget is not None:
            widget.redraw()
        self._sync_border_check()

    def _paint_quality(self):
        current = self.quality.get()
        for key, button in self.quality_buttons.items():
            selected = key == current
            button.fill = self.accent if selected else self.field
            button.fg = "#f6f1f1" if selected else self.fg
            button.redraw()

    def selected_quality(self):
        return parse_quality(self.quality.get())

    def selected_monitor(self):
        try:
            return self.monitor_labels.index(self.monitor_choice.get())
        except ValueError:
            if getattr(self, "_closed_window_hold", False):
                return -1
            return 0

    def selected_pc_audio(self):
        return self.pc_by_label.get(self.pc_choice.get(), "")

    def effective_pc_audio(self, monitor_idx=None):
        raw = self.selected_pc_audio()
        if isinstance(raw, str) and raw.startswith("exe:"):
            label = self.pc_choice.get() if hasattr(self, "pc_choice") else ""
            remembered = 0
            try:
                remembered = int(getattr(self, "_program_pid_by_label", {}).get(label) or 0)
            except (TypeError, ValueError):
                remembered = 0
            pid = resolve_program_pid(raw[4:], getattr(self, "windows", []), remembered)
            book = getattr(self, "_program_pid_by_label", None)
            if pid and isinstance(book, dict):
                book[label] = pid
            return f"pid:{pid}" if pid else ""
        if raw != WINDOW_AUDIO_TOKEN:
            return raw
        idx = self.selected_monitor() if monitor_idx is None else int(monitor_idx)
        if 0 <= idx < len(self.monitors):
            mon = self.monitors[idx]
            if mon.get("kind") == "window" and int(mon.get("pid") or 0) > 0:
                return f"pid:{int(mon['pid'])}"
        return system_default_playback() or (self.pc_devices[0] if self.pc_devices else "")

    def selected_mic(self):
        choice = self.mic_choice.get()
        if choice == "Sem microfone" or choice not in self.mic_devices:
            return ""
        return choice

    def set_status(self, text):
        self.status.config(text=text)

    def _compose_live_status(self):
        base = self._base_status
        if not base or not self.running:
            return base
        parts = [base]
        if self._viewers_count > 0 or self._guests_count > 0 or self._permanent_count > 0:
            parts.extend(audience_status(self._viewers_count, self._guests_count, self._permanent_count))
        if self._mic_muted and self.selected_mic():
            parts.append("Mic mudo")
        if self._slow_net:
            parts.append("Internet ou PC sofrendo — tente 720p 30 ou 480p 30")
        return " · ".join(parts)

    def _on_share_temp(self, checked):
        self.share_temp = bool(checked)
        self._push_share()

    def _on_share_perm(self, checked):
        self.share_perm = bool(checked)
        self._push_share()

    def _share_flags(self):
        """Caixas são a fonte da verdade — cada uma manda só o seu tipo no servidor."""
        temp = bool(self.share_temp_check.isChecked()) if hasattr(self, "share_temp_check") else bool(self.share_temp)
        perm = bool(self.share_perm_check.isChecked()) if hasattr(self, "share_perm_check") else bool(self.share_perm)
        self.share_temp = temp
        self.share_perm = perm
        return temp, perm

    def _push_share(self):
        if not self.running or self.stopping:
            return
        nick = self.live_nick
        host = self.live_host
        user, password = self._live_creds()
        if not (nick and host and user and password):
            return
        temp, perm = self._share_flags()
        self._share_seq = getattr(self, "_share_seq", 0) + 1
        seq = self._share_seq

        def worker():
            if seq != self._share_seq:
                return
            room = getattr(self, "_live_room", "")
            if room:
                post_share(host, nick, user, password, temp, perm, room)
            else:
                post_share(host, nick, user, password, temp, perm)

        threading.Thread(target=worker, daemon=True).start()

    def _refresh_live_status(self):
        if not self.running or not self._base_status:
            return
        self.set_status(self._compose_live_status())

    def _open_audience(self):
        dlg = getattr(self, "_audience_dialog", None)
        if dlg is not None:
            dlg.raise_()
            dlg.activateWindow()
            self._paint_audience_list()
            return
        dlg = QDialog(self)
        dlg.setWindowTitle("Espectadores")
        dlg.setModal(False)
        dlg.resize(300, 380)
        root = QVBoxLayout(dlg)
        root.setContentsMargins(12, 12, 12, 12)
        root.setSpacing(8)
        filters = QHBoxLayout()
        self._audience_filter = ""
        self._audience_filter_buttons = []
        for label, kind in (("Todos", ""), ("👁", "owner"), ("⏳", "temporary"), ("∞", "permanent")):
            button = QPushButton(label, dlg)
            button.setCheckable(True)
            button.setChecked(kind == "")
            button.clicked.connect(lambda _checked=False, value=kind: self._set_audience_filter(value))
            filters.addWidget(button)
            self._audience_filter_buttons.append((button, kind))
        root.addLayout(filters)
        listing = QListWidget(dlg)
        listing.setUniformItemSizes(True)
        listing.setVerticalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAsNeeded)
        listing.setMaximumHeight(10 * 28 + 8)
        listing.setMinimumHeight(10 * 28 + 8)
        root.addWidget(listing, 1)
        empty = QLabel("Ninguém assistindo agora.", dlg)
        empty.setWordWrap(True)
        empty.setStyleSheet(f"color: {self.muted};")
        root.addWidget(empty)
        self._audience_list = listing
        self._audience_empty = empty
        self._audience_dialog = dlg
        dlg.finished.connect(self._close_audience_dialog)
        dlg.show()
        self._paint_audience_list()

    def _close_audience_dialog(self, _result=0):
        self._audience_dialog = None
        self._audience_list = None
        self._audience_empty = None
        self._audience_filter_buttons = []

    def _set_audience_filter(self, kind):
        self._audience_filter = kind
        for button, value in getattr(self, "_audience_filter_buttons", []):
            button.setChecked(value == kind)
        self._paint_audience_list()

    def _paint_audience_list(self):
        listing = getattr(self, "_audience_list", None)
        if listing is None:
            return
        rows = filter_audience(getattr(self, "_audience_people", []), getattr(self, "_audience_filter", ""))
        listing.clear()
        for row in rows:
            mark = audience_kind_mark(row["kind"])
            text = f"{row['nick']}  {mark}" if mark else row["nick"]
            listing.addItem(QListWidgetItem(text))
        empty = getattr(self, "_audience_empty", None)
        if empty is not None:
            empty.setVisible(len(rows) == 0)

    def _save_replay_clip(self):
        folder = getattr(self, "_replay_dir", None) or replay_folder()
        files = ready_replay_segments(list_replay_segments(folder))
        if not files:
            QMessageBox.information(self, "Spartan Live", "Ainda não tem trecho guardado. Marque a caixa e transmita.")
            return
        ffmpeg = existing_file("ffmpeg.exe")
        if not ffmpeg:
            QMessageBox.critical(self, "Spartan Live", "Não achei o ffmpeg neste programa.")
            return
        suggested = os.path.join(os.path.expanduser("~"), "Videos", "spartan-clipe.mp4")
        dest, _kind = QFileDialog.getSaveFileName(self, "Salvar clipe", suggested, "Vídeo (*.mp4)")
        if not dest:
            return
        snapshot_dir = ""
        self.set_status("Salvando clipe...")

        def worker():
            nonlocal snapshot_dir
            try:
                snapshot_dir, frozen_files = snapshot_replay_segments(files)
                if not frozen_files:
                    raise RuntimeError("não consegui congelar os trechos do clipe")
                list_path = os.path.join(snapshot_dir, "concat.txt")
                write_replay_concat(frozen_files, list_path)
                subprocess.run(
                    build_replay_save_command(ffmpeg, list_path, dest),
                    check=True,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.PIPE,
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                )
                self.after(0, lambda: self.set_status("Clipe salvo."))
            except Exception as error:
                self.after(0, lambda: QMessageBox.critical(self, "Spartan Live", f"Não salvei o clipe: {error}"))
            finally:
                remove_replay_snapshot(snapshot_dir)

        threading.Thread(target=worker, daemon=True).start()

    def _gain_changed(self):
        try:
            self.save_settings()
        except Exception:
            pass
        audio = getattr(self, "audio_live", None)
        if audio is not None:
            audio.set_gains(
                pc_gain=clamp_gain(self.pc_volume.get()) / 100.0,
                mic_gain=clamp_gain(self.mic_volume.get()) / 100.0,
                mic_muted=self._mic_muted,
            )

    def _tick_meters_and_viewers(self):
        audio = getattr(self, "audio_live", None)
        pc_lvl = audio.levels.get("pc", 0.0) if audio and self.running else 0.0
        mic_lvl = audio.levels.get("mic", 0.0) if audio and self.running else 0.0
        if getattr(self, "pc_meter", None) is not None:
            self.pc_meter.set_level(pc_lvl, False)
        if getattr(self, "mic_meter", None) is not None:
            self.mic_meter.set_level(mic_lvl, getattr(self, "_mic_muted", False))
        if self.running and not self.stopping and self._base_status:
            now = time.perf_counter()
            if now - getattr(self, "_last_viewer_poll", 0.0) >= 2.0:
                self._last_viewer_poll = now
                nick = self.live_nick
                host = self.live_host
                user, password = self._live_creds()
                if nick and host and user and password:
                    threading.Thread(
                        target=self._poll_viewers_worker,
                        args=(host, nick, user, password, getattr(self, "_live_room", "")),
                        daemon=True,
                    ).start()

    def _poll_viewers_worker(self, host, nick, user, password, room=""):
        # Não reenvia share aqui: um POST atrasado apagava o permanente com estado velho.
        viewers, guests, permanent, people = fetch_audience(host, nick, user, password, room)
        if not self.running or self.stopping or self.live_nick != nick:
            return
        if (
            viewers != self._viewers_count
            or guests != self._guests_count
            or permanent != self._permanent_count
            or people != self._audience_people
        ):
            self._viewers_count = viewers
            self._guests_count = guests
            self._permanent_count = permanent
            self._audience_people = people
            self.after(0, self._refresh_live_status)
            self.after(0, self._paint_audience_list)

    def _current_window_geom(self):
        if getattr(self, "_maximized", False) and getattr(self, "_restore_geom", None):
            return self._restore_geom
        try:
            w = max(200, self.winfo_width())
            h = max(200, self.winfo_height())
            x = self.winfo_x()
            y = self.winfo_y()
            return f"{w}x{h}+{x}+{y}"
        except Exception:
            return ""

    def save_settings(self):
        saved_idx = self.selected_monitor()
        if 0 <= saved_idx < len(getattr(self, "monitors", [])) and self.monitors[saved_idx].get("kind") == "window":
            saved_idx = 0
        secret = str(self.password.get() if hasattr(self, "password") else "")
        host, link_room = parse_server(self.host.get())
        room = str(getattr(self, "_room_id", "") or link_room or "")
        data = {
            "nick": clean_nick(self.nick.get()),
            # Só neste computador (%APPDATA%) e criptografada pelo DPAPI do Windows:
            # Sair apaga. O antigo "password" em texto puro não é mais escrito.
            "password_enc": protect_secret(secret),
            "host": host,
            "room": room,
            "site": bool(self.site_check.isChecked()) if hasattr(self, "site_check") else True,
            "restream": clean_restream_url(self.restream.get()) if hasattr(self, "restream") else "",
            "restream_on": bool(self.restream_check.isChecked()) if hasattr(self, "restream_check") else False,
            "quality": self.selected_quality()[0],
            "fps": self.selected_quality()[4],
            "monitor": saved_idx,
            "pc_audio": self.selected_pc_audio(),
            "mic": self.selected_mic(),
            "pc_volume": clamp_gain(self.pc_volume.get()) if hasattr(self, "pc_volume") else 100,
            "mic_volume": clamp_gain(self.mic_volume.get()) if hasattr(self, "mic_volume") else 100,
            "start_with_windows": bool(self.start_with_windows.get()),
            "borda": self._border_mode_setting(),
            "borda_exes": dict(getattr(self, "_border_memory", {}) or {}),
        }
        geom = valid_saved_geom(self._current_window_geom(), getattr(self, "base_monitors", self.monitors))
        if geom:
            data["window_geom"] = geom
        with open(settings_path(), "w", encoding="utf-8") as handle:
            json.dump(data, handle)
        self._secret_rewrite = False

    def _startup_toggled(self):
        enabled = bool(self.start_with_windows.get())
        if not write_startup(enabled):
            self.start_with_windows.set(read_startup_enabled())
            self.set_status("Não consegui mudar a abertura com o Windows.")
            return
        try:
            self.save_settings()
        except OSError:
            pass
        self.set_status("Vai abrir com o Windows." if enabled else "Não abre mais com o Windows.")

    def toggle(self):
        if self.running:
            self.stop()
            return
        self.start()

    def _set_dest_enabled(self, on):
        if hasattr(self, "site_check"):
            self.site_check.setEnabled(on)
        if hasattr(self, "restream_check"):
            self.restream_check.setEnabled(on)
        if hasattr(self, "restream_entry") and self.restream_entry is not None:
            self.restream_entry.setEnabled(on)
        if hasattr(self, "replay_check"):
            self.replay_check.setEnabled(on)
        if hasattr(self, "room_choice"):
            self.room_choice.setEnabled(bool(on and getattr(self, "_account_ok", False) and getattr(self, "_rooms", [])))
        if hasattr(self, "room_refresh"):
            self.room_refresh.setEnabled(bool(on and getattr(self, "_account_ok", False) and not self.running))

    def _paint_start_button(self):
        if self.running:
            self.button.config(text="Parar")
            return
        site_on = bool(self.site_check.isChecked()) if hasattr(self, "site_check") else True
        restream = ""
        if hasattr(self, "restream_check") and self.restream_check.isChecked() and hasattr(self, "restream"):
            restream = str(self.restream.get() or "")
        elif not hasattr(self, "restream_check") and hasattr(self, "restream"):
            restream = str(self.restream.get() or "")
        replay_on = bool(self.replay_check.isChecked()) if hasattr(self, "replay_check") else False
        self.button.config(text=start_action_label(site_on, restream, replay_on))

    def _live_creds(self):
        """Conta capturada no start; worker nenhum lê o campo da tela."""
        return getattr(self, "_live_account", ("", "")) or ("", "")

    def _site_login(self, nick=None):
        """Conta do site: o apelido é o usuário e a senha é a do campo Senha."""
        name = self.nick.get() if nick is None else nick
        secret = self.password.get() if hasattr(self, "password") else ""
        return account_credentials(name, secret)

    def _room_label_for(self, room):
        label = str(room.get("name") or room.get("id") or "")
        same = [
            row for row in getattr(self, "_rooms", [])
            if str(row.get("name") or row.get("id") or "") == label
        ]
        # Mostra só o nome. O slug só entra quando duas salas têm o mesmo nome.
        if len(same) > 1 and room.get("slug"):
            return f"{label} · /{room['slug']}"
        return label

    def _room_label_changed(self, *_args):
        label = str(self._room_label.get() or "") if hasattr(self, "_room_label") else ""
        if not label:
            return
        room = next(
            (row for row in getattr(self, "_rooms", []) if self._room_label_for(row) == label),
            None,
        )
        if not room:
            return
        self._room_id = str(room.get("id") or "")
        self._room_slug = str(room.get("slug") or "")
        try:
            self.save_settings()
        except Exception:
            pass

    def _populate_rooms(self, rooms, explicit=""):
        self._rooms = list(rooms or [])
        labels = [self._room_label_for(room) for room in self._rooms]
        self.room_choice.set_labels(labels)
        wanted = str(explicit or "").strip().lower()
        saved = str(getattr(self, "_room_id", "") or "").strip().lower()
        desired = None
        if wanted:
            for room in self._rooms:
                if room.get("id") == wanted or room.get("slug") == wanted:
                    desired = room
                    break
        if not desired and saved:
            for room in self._rooms:
                if room.get("id") == saved:
                    desired = room
                    break
        if not desired and self._rooms:
            desired = self._rooms[0]
        if desired is not None:
            self._room_label.set(self._room_label_for(desired))
            self._room_id = str(desired.get("id") or "")
            self._room_slug = str(desired.get("slug") or "")
        else:
            self._room_label.set("")
            self._room_id = ""
            self._room_slug = ""
        self.room_row.setVisible(bool(self._account_ok and self._rooms))
        self.room_choice.setEnabled(bool(self._account_ok and self._rooms and not self.running))
        if hasattr(self, "room_refresh"):
            self.room_refresh.setEnabled(bool(self._account_ok and not self.running))

    def _refresh_rooms(self):
        if not getattr(self, "_account_ok", False) or self.running or getattr(self, "_login_busy", False):
            return
        host, _link_room = parse_server(self.host.get())
        # O refresh é da conta logada, não da credencial capturada no start.
        user, password = self._site_login()
        if not host or not user or not password:
            self.set_status("Entre na conta para atualizar as salas.")
            return
        if hasattr(self, "room_refresh"):
            self.room_refresh.setEnabled(False)
            self.room_refresh.setText("…")
        self.set_status("Atualizando salas…")

        def worker():
            result = login_account_full(host, user, password)
            self.after(0, lambda: self._refresh_rooms_done(result))

        threading.Thread(target=worker, daemon=True).start()

    def _refresh_rooms_done(self, result):
        if hasattr(self, "room_refresh"):
            self.room_refresh.setText("↻")
            self.room_refresh.setEnabled(bool(getattr(self, "_account_ok", False) and not self.running))
        if not isinstance(result, dict) or result.get("state") != "ok":
            self.set_status("Não consegui atualizar a lista de salas.")
            return
        self._rtmps_host = str(result.get("rtmpsHost") or "").strip()
        self._rtmps_port = int(result.get("rtmpsPort") or 1936)
        self._rtmps = bool(self._rtmps_host)
        rooms = result.get("rooms") if isinstance(result.get("rooms"), list) else []
        self._populate_rooms(rooms, "")
        if not rooms:
            self.set_status("Sua conta não tem acesso a nenhuma sala.")
            return
        self.set_status("Lista de salas atualizada.")

    def _apply_login_state(self, ok):
        """Logado: somem apelido, senha, servidor e Restreamer; no topo fica Conta."""
        self._account_ok = bool(ok)
        if not self._account_ok:
            self._dest_edit = False
        if hasattr(self, "account_row"):
            self.account_row.setVisible(not self._account_ok)
        if hasattr(self, "room_row"):
            self.room_row.setVisible(bool(self._account_ok and getattr(self, "_rooms", [])))
        if hasattr(self, "room_choice"):
            self.room_choice.setEnabled(bool(self._account_ok and getattr(self, "_rooms", []) and not self.running))
        if hasattr(self, "room_refresh"):
            self.room_refresh.setEnabled(bool(self._account_ok and not self.running))
        self._paint_dest_edit()
        button = getattr(self, "account_button", None)
        if button is not None:
            nick = clean_nick(self.nick.get())
            button.setText(f"Conta · {nick}" if self._account_ok and nick else "Conta")
            button.setVisible(self._account_ok)
            button.setToolTip(
                f"Conta de {nick}: sala, servidor, Restreamer e sair."
                if self._account_ok and nick
                else "Conta: servidor, Restreamer e sair."
            )
        self._sync_viewport()

    def _auto_login(self):
        if getattr(self, "_auto_login_done", False) or self.running or self._login_busy or getattr(self, "_account_ok", False):
            return
        self._auto_login_done = True
        if not hasattr(self, "site_check") or not self.site_check.isChecked():
            return
        nick = clean_nick(self.nick.get())
        secret = str(self.password.get() if hasattr(self, "password") else "")
        host, _room = parse_server(self.host.get())
        if not nick or not secret or not host:
            return
        self._login_click(silent=True)

    def _paint_dest_edit(self):
        """Servidor e Restreamer: sempre à mostra fora da conta, opcionais dentro dela."""
        show = (not getattr(self, "_account_ok", False)) or bool(getattr(self, "_dest_edit", False))
        if hasattr(self, "host_box"):
            self.host_box.setVisible(show)
        if hasattr(self, "dest_row"):
            self.dest_row.setVisible(show)

    def _toggle_dest_edit(self):
        if not getattr(self, "_account_ok", False):
            return
        self._dest_edit = not bool(getattr(self, "_dest_edit", False))
        self._paint_dest_edit()
        self._sync_viewport()
        self.set_status("Servidor e Restreamer à mostra." if self._dest_edit else "Servidor e Restreamer escondidos.")

    def _account_menu(self):
        """Menu do canto de cima: Servidor e Restreamer… e Sair."""
        if not getattr(self, "_account_ok", False):
            return
        old = getattr(self, "_account_popup", None)
        if old is not None:
            try:
                old.close()
            except Exception:
                pass
            self._account_popup = None
        popup = _MenuPopup(
            [("Servidor e Restreamer…", self._toggle_dest_edit), ("Sair", self._logout)],
            self.field,
            self.fg,
            self.accent,
            "#3a3a3a",
        )
        button = getattr(self, "account_button", None)
        if button is not None:
            popup.move(button.mapToGlobal(QPoint(0, max(1, button.height()))))
        self._account_popup = popup
        popup.show()

    def _check_version_notice(self):
        if getattr(self, "_version_notice_busy", False) or getattr(self, "_version_notice_shown", False):
            return
        try:
            host, _room = parse_server(self.host.get())
        except Exception:
            host = ""
        if not host or host in getattr(self, "_version_notice_hosts", set()):
            return
        self._version_notice_hosts.add(host)
        self._version_notice_busy = True

        def worker():
            remote = fetch_site_version(host)
            self.after(0, lambda: self._version_notice_done(remote, host))

        threading.Thread(target=worker, daemon=True).start()

    def _version_notice_done(self, remote, host):
        self._version_notice_busy = False
        if not remote or not is_newer_version(remote, app_version()):
            return
        if getattr(self, "_version_notice_shown", False):
            return
        self._version_notice_shown = True
        link = next(iter(site_targets(host, "/")), "")
        box = QMessageBox(self)
        box.setWindowTitle("Spartan Live")
        box.setIcon(QMessageBox.Icon.Information)
        box.setText(f"Nova versão do Spartan Live disponível: {remote}")
        box.setInformativeText(
            f"Você está usando a versão {app_version()}.\n"
            + (f"Baixe o programa novo em: {link}" if link else "Baixe o programa novo no site.")
        )
        open_button = box.addButton("Abrir site", QMessageBox.ButtonRole.AcceptRole) if link else None
        box.addButton("OK", QMessageBox.ButtonRole.RejectRole)
        box.exec()
        if open_button is not None and box.clickedButton() is open_button:
            QDesktopServices.openUrl(QUrl(link))

    def _login_click(self, silent=False):
        """Botão Entrar: confere a conta no site em segundo plano."""
        if getattr(self, "_login_busy", False):
            return
        nick = clean_nick(self.nick.get())
        self.nick.set(nick)
        host, link_room = parse_server(self.host.get())
        self.host.set(host)
        secret = str(self.password.get() if hasattr(self, "password") else "")
        user, password = account_credentials(nick, secret)
        problems = []
        if not valid_nick(nick):
            problems.append("O apelido precisa ter 2 a 24 letras em minúscula, sem acento, números, _ ou -.")
        if not host:
            problems.append("Falta o servidor neste programa.")
        if not user or not password:
            problems.append(
                "Digita a senha da sua conta do site.\n\nEla é a mesma do login na página. "
                "Se ainda não tem conta, pede pro admin criar a sua em Contas de acesso."
            )
        if problems:
            self._pending_start = False
            self.set_status(problems[0].split("\n")[0])
            if not silent:
                QMessageBox.critical(self, "Spartan Live", problems[0])
            return
        self._login_busy = True
        if hasattr(self, "login_button"):
            self.login_button.setEnabled(False)
            self.login_button.config(text="Entrando…")
        self.set_status("Conferindo a conta no site…")

        def worker():
            result = login_account_full(host, user, password)
            self.after(0, lambda: self._login_done(result, link_room, silent))

        threading.Thread(target=worker, daemon=True).start()

    def _login_done(self, result, link_room="", silent=False, _legacy_must=False):
        """Fim do Entrar. Recusa, 429 e falta de rede deixam o formulário à mostra."""
        self._login_busy = False
        if hasattr(self, "login_button"):
            self.login_button.setEnabled(True)
            self.login_button.config(text="Entrar")
        if not isinstance(result, dict):
            # Compatibilidade com chamadas antigas (estado, papel, troca_senha).
            result = {
                "state": str(result or ""),
                "role": str(link_room or ""),
                "mustChange": bool(silent),
                "rooms": [{"id": "principal", "slug": "", "name": "Sala principal", "url": "/"}],
                "rtmpsHost": "",
                "rtmpsPort": 1935,
            }
        state = str((result or {}).get("state") or "net")
        if state == "ok":
            self._account_role = str(result.get("role") or "")
            self._login_host = clean_host(self.host.get(), "")
            self._rtmps_host = str(result.get("rtmpsHost") or "").strip()
            self._rtmps_port = int(result.get("rtmpsPort") or 1936)
            self._rtmps = bool(self._rtmps_host)
            rooms = result.get("rooms") if isinstance(result.get("rooms"), list) else []
            self._populate_rooms(rooms, link_room)
            if result.get("mustChange"):
                self._apply_login_state(False)
                self.set_status("Conta do primeiro acesso: troque a senha no site antes de transmitir.")
                self._pending_start = False
                if not silent:
                    QMessageBox.information(
                        self,
                        "Spartan Live",
                        "Essa conta ainda está com a senha do primeiro acesso.\n\n"
                        "Abra o site, troque a senha e clique em Entrar de novo.",
                    )
                return
            if not rooms:
                self._apply_login_state(False)
                self.set_status("Sua conta não tem acesso a nenhuma sala. Peça ao admin.")
                self._pending_start = False
                return
            self._apply_login_state(True)
            try:
                self.save_settings()
            except OSError:
                pass
            nick = clean_nick(self.nick.get())
            wanted = str(link_room or "").strip().lower()
            has_link_room = not wanted or any(
                room.get("id") == wanted or room.get("slug") == wanted for room in rooms
            )
            if not has_link_room:
                self.set_status("Sua conta não tem acesso à sala do link. Escolha uma das suas salas.")
            else:
                selected = next((room for room in rooms if room.get("id") == self._room_id), rooms[0])
                self.set_status(f"Conta de {nick} conferida · sala {selected.get('name') or selected.get('id')}.")
            self.after(0, self._check_version_notice)
            if getattr(self, "_pending_start", False):
                self._pending_start = False
                self.start()
            return
        self._pending_start = False
        self._apply_login_state(False)
        if state == "auth":
            self.set_status("Conta ou senha não conferem.")
            if not silent:
                QMessageBox.critical(
                    self,
                    "Spartan Live",
                    "Conta ou senha não conferem.\n\nUse a mesma senha do login na página. "
                    "Se a conta ainda está com a senha do primeiro acesso, troque no site.",
                )
        elif state == "wait":
            self.set_status("Tentativas demais. Espere uns minutos e tente de novo.")
            if not silent:
                QMessageBox.critical(self, "Spartan Live", "Tentativas demais. Espere uns minutos e tente de novo.")
        else:
            self.set_status("Não consegui chegar no servidor. Use o link https do site.")
            if not silent:
                QMessageBox.critical(
                    self,
                    "Spartan Live",
                    "Não consegui chegar no servidor.\n\nConfere o endereço do servidor e a internet. "
                    "Para transmitir de fora, use o link https do site, não um IP.",
                )

    def _logout(self):
        """Sair: apaga a senha da memória e do config.json e volta o formulário."""
        if self.running:
            QMessageBox.information(self, "Spartan Live", "Pare a transmissão antes de sair da conta.")
            return
        if hasattr(self, "password"):
            self.password.set("")
        self._account_role = ""
        self._apply_login_state(False)
        try:
            self.save_settings()
        except OSError:
            pass
        self.set_status("Saiu da conta. Digite a senha para entrar de novo.")
        if hasattr(self, "password_entry"):
            self.password_entry.setFocus()

    def start(self):
        nick = clean_nick(self.nick.get())
        self.nick.set(nick)
        host, link_room = parse_server(self.host.get())
        self.host.set(host)
        if getattr(self, "_account_ok", False) and host != getattr(self, "_login_host", host):
            self._pending_start = True
            self._apply_login_state(False)
            self._login_click()
            return
        raw_restream = str(self.restream.get() or "").strip() if hasattr(self, "restream") else ""
        restream = clean_restream_url(raw_restream)
        restream_wanted = bool(self.restream_check.isChecked()) if hasattr(self, "restream_check") else bool(raw_restream)
        site_on = bool(self.site_check.isChecked()) if hasattr(self, "site_check") else True
        replay_on = bool(self.replay_check.isChecked()) if hasattr(self, "replay_check") else False
        if not valid_nick(nick):
            QMessageBox.critical(self, "Spartan Live", "O apelido precisa ter 2 a 24 letras em minúscula, sem acento, números, _ ou -.")
            return
        account = self._site_login(nick)
        if site_on and not host:
            QMessageBox.critical(self, "Spartan Live", "Falta o servidor neste programa.")
            return
        if site_on and not account[1]:
            QMessageBox.critical(
                self,
                "Spartan Live",
                "Digita a senha da sua conta do site.\n\nEla é a mesma do login na página. "
                "Se ainda não tem conta, pede pro admin criar a sua em Contas de acesso.",
            )
            return
        if restream_wanted:
            if raw_restream and not restream:
                QMessageBox.critical(self, "Spartan Live", "O Restreamer precisa começar com rtmp:// ou rtmps://.")
                return
            if not restream:
                QMessageBox.critical(self, "Spartan Live", "Cola o endereço do Restreamer.")
                return
        else:
            restream = ""
        if hasattr(self, "restream") and restream:
            self.restream.set(restream)
        if not site_on and not restream and not replay_on:
            QMessageBox.critical(self, "Spartan Live", "Marca a página, o Restreamer ou Guardar 10 min.")
            return
        ffmpeg = existing_file("ffmpeg.exe")
        if not ffmpeg:
            QMessageBox.critical(self, "Spartan Live", "Não achei o ffmpeg neste programa.")
            return
        if site_on and not getattr(self, "_account_ok", False):
            # Clicou Transmitir sem entrar: confere a conta e volta para cá sozinho.
            self._pending_start = True
            self._login_click()
            return

        if site_on:
            wanted = str(link_room or "").strip().lower()
            if wanted:
                index = next(
                    (
                        i
                        for i, room in enumerate(getattr(self, "_rooms", []))
                        if room.get("id") == wanted or room.get("slug") == wanted
                    ),
                    -1,
                )
                if index < 0:
                    QMessageBox.critical(
                        self,
                        "Spartan Live",
                        "Sua conta não tem acesso à sala desse link. Escolha uma das suas salas.",
                    )
                    return
                room = self._rooms[index]
                self._room_label.set(self._room_label_for(room))
                self._room_label_changed()
            if not getattr(self, "_rooms", []) or not self._room_id:
                QMessageBox.critical(
                    self,
                    "Spartan Live",
                    "Sua conta não tem acesso a nenhuma sala. Peça ao admin para liberar uma.",
                )
                return
            self._live_room = self._room_id
            self._live_room_slug = self._room_slug
            self._live_rtmps = bool(self._rtmps)
            self._live_rtmps_host = self._rtmps_host or host
            self._live_rtmps_port = int(self._rtmps_port or 1936) if self._live_rtmps else 1935
        else:
            self._live_room = ""
            self._live_room_slug = ""
            self._live_rtmps = False
            self._live_rtmps_host = ""
            self._live_rtmps_port = 1935

        self.save_settings()
        self.running = True
        self.stopping = False
        self._site_live = site_on
        self._restream_live = restream
        # A conta vale para a live inteira: worker nenhum lê o campo da tela depois.
        self._live_account = account if site_on else ("", "")
        replay_dir = None
        if replay_on:
            try:
                replay_dir = prepare_replay_dir(replay_folder())
            except OSError:
                if not site_on and not restream:
                    QMessageBox.critical(self, "Spartan Live", "Não deu para criar a pasta do clipe.")
                    self.running = False
                    self.stopping = True
                    self._paint_start_button()
                    return
                QMessageBox.warning(self, "Spartan Live", "Não deu para criar a pasta do clipe. A live segue sem gravar.")
        self._replay_dir = replay_dir
        self._set_dest_enabled(False)
        self.button.config(text="Parar")
        self.set_status("Preparando a captura...")
        output_idx = self.selected_monitor()
        pc_audio = self.effective_pc_audio(output_idx)
        mic = self.selected_mic()
        threading.Thread(target=self._run, args=(ffmpeg, nick, host, output_idx, pc_audio, mic), daemon=True).start()

    def _run(self, ffmpeg, nick, host, output_idx, pc_audio, mic):
        try:
            self._transmit(ffmpeg, nick, host, output_idx, pc_audio, mic)
        except Exception as error:
            self.after(0, lambda: self._fail(f"A captura falhou: {error}"))

    def _transmit(self, ffmpeg, nick, host, output_idx, pc_audio, mic):
        self.after(0, lambda: self.set_status("Conferindo o encoder..."))
        try:
            encoders = usable_encoders(ffmpeg)
        except (OSError, subprocess.SubprocessError) as error:
            self.after(0, lambda: self._fail(f"Não consegui consultar o ffmpeg: {error}"))
            return
        if self.stopping:
            return
        if not encoders:
            self.after(0, lambda: self._fail("Esse ffmpeg não tem encoder H.264."))
            return

        publish = dict(self.publish)
        publish["host"] = host
        publish["room"] = str(getattr(self, "_live_room_slug", "") or "")
        publish["rtmp_host"] = str(getattr(self, "_live_rtmps_host", "") or host)
        publish["rtmps"] = bool(getattr(self, "_live_rtmps", False))
        publish["port"] = int(getattr(self, "_live_rtmps_port", 1935) or 1935)
        account = getattr(self, "_live_account", ("", "")) or ("", "")
        publish["user"], publish["password"] = account
        site_on = bool(getattr(self, "_site_live", True))
        restream = str(getattr(self, "_restream_live", "") or "")
        if site_on and host:
            token = fetch_publish_token(host, publish["user"], publish["password"], getattr(self, "_live_room", ""))
            if token.get("error") == "denied":
                self.live_nick = ""
                self.live_host = ""
                self.after(0, lambda: self._fail(
                    "Sua conta não tem acesso a esta sala.\n\n"
                    "Clique em ↻ ao lado de Sala para atualizar a lista."
                ))
                return
            if not token or not token.get("token"):
                self.live_nick = ""
                self.live_host = ""
                self.after(0, lambda: self._fail("Não consegui pegar a chave de transmissão. Confira a conta e a sala."))
                return
            publish["token"] = str(token.get("token") or "")
            if token.get("rtmpsHost"):
                publish["rtmp_host"] = str(token.get("rtmpsHost"))
                publish["rtmps"] = True
                publish["port"] = int(token.get("rtmpsPort") or 1936)
        site_url = rtmp_url(publish, nick) if site_on and host else ""
        url = site_url or restream
        _key, _label, width, height, fps = self.selected_quality()
        monitor = self.monitors[output_idx]

        last_error = "A transmissão caiu."
        self.live_nick = nick
        self.live_host = host if site_on else ""
        log_event(
            f"inicio apelido={nick} {width}x{height} fps={fps} "
            f"pc={pc_audio or '-'} mic={mic or '-'} {windows_build_log()}"
        )
        adapters = list_dxgi_adapters()
        log_event(format_dxgi_adapters_log(adapters, pick_best_dxgi_adapter(adapters)))
        if site_on:
            room = getattr(self, "_live_room", "")
            if room:
                status = notify_publisher(
                    host, nick, publish["user"], publish["password"], "claim", room=room,
                )
            else:
                status = notify_publisher(host, nick, publish["user"], publish["password"], "claim")
            if credentials_denied(status):
                # Sem conta válida não adianta abrir o ffmpeg: o motor ia recusar do mesmo jeito.
                self.live_nick = ""
                self.live_host = ""
                self.after(0, lambda: self._fail("A conta ou a senha não conferem no site. Confira o apelido e a senha."))
                return
        live_audio = None
        self.after(0, lambda: self.set_status("Abrindo o som..."))
        live_audio = LiveAudio(
            pc_audio,
            mic,
            pc_gain=clamp_gain(self.pc_volume.get()) / 100.0 if hasattr(self, "pc_volume") else 1.0,
            mic_gain=clamp_gain(self.mic_volume.get()) / 100.0 if hasattr(self, "mic_volume") else 1.0,
        )
        live_audio.set_gains(mic_muted=getattr(self, "_mic_muted", False))
        try:
            run_with_timeout(live_audio.start, 5)
            self.audio_live = live_audio
        except TimeoutError:
            live_audio.close()
            live_audio = None
            if pc_audio or mic:
                self.after(0, lambda: self._fail("O som do PC não abriu. Escolhe outro dispositivo, ou Sem som do PC."))
                return
        except Exception as error:
            live_audio.close()
            live_audio = None
            if pc_audio or mic:
                self.after(0, lambda message=str(error): self._fail(message))
                return
        if pc_audio and mic:
            note = " Com som do PC e microfone."
        elif pc_audio:
            note = " Com som do PC."
        elif mic:
            note = " Com microfone."
        else:
            note = ""
        self._capture_mode = prefer_capture(ffmpeg_filters(ffmpeg))
        self._gpu_scale = probe_gpu_scale(ffmpeg) if self._capture_mode == "ddagrab" else ""
        log_event(f"captura prefer={self._capture_mode} escala={self._gpu_scale or 'memoria'}")
        preferred = None
        try:
            while not self.stopping:
                output_idx = self._consume_switch(output_idx)
                if output_idx >= len(self.monitors):
                    output_idx = 0
                monitor = self.monitors[output_idx]
                self._live_monitor = output_idx
                self._live_target = target_identity(monitor)
                if live_audio is not None:
                    desired_pc = self.effective_pc_audio(output_idx)
                    desired_mic = self.selected_mic()
                    if desired_pc != getattr(live_audio, "pc_name", "") or desired_mic != getattr(live_audio, "mic_name", ""):
                        try:
                            live_audio.retarget(desired_pc, desired_mic)
                        except Exception as error:
                            log_event(f"falha retarget som {error}")
                q_key, _q_label, width, height, fps = self._consume_quality_switch()
                self._live_quality = q_key
                order = [preferred, *[item for item in encoders if item != preferred]] if preferred else encoders
                restarted = False
                lost = False
                is_window = monitor.get("kind") == "window"
                for encoder in order:
                    if self.stopping:
                        return
                    mode = "window" if is_window else (self._capture_mode or "gdigrab")
                    outcome = self._open_capture(
                        ffmpeg, mode, encoder, fps, monitor, output_idx, url,
                        live_audio, note, width, height,
                    )
                    if (
                        outcome is False
                        and not is_window
                        and mode == "ddagrab"
                        and getattr(self, "_gpu_scale", "")
                        and not self._frame_seen
                        and not self.stopping
                    ):
                        log_event("reducao na placa falhou, seguindo na memoria")
                        self._gpu_scale = ""
                        outcome = self._open_capture(
                            ffmpeg, mode, encoder, fps, monitor, output_idx, url,
                            live_audio, note, width, height,
                        )
                    if (
                        outcome is False
                        and not is_window
                        and mode == "ddagrab"
                        and not self._frame_seen
                        and not self.stopping
                    ):
                        log_event("ddagrab nao abriu, usando gdigrab")
                        self._capture_mode = "gdigrab"
                        outcome = self._open_capture(
                            ffmpeg, "gdigrab", encoder, fps, monitor, output_idx, url,
                            live_audio, note, width, height,
                        )
                    if outcome == "switch":
                        preferred = encoder
                        restarted = True
                        break
                    if outcome == "down" or self.stopping:
                        return
                    last_error = getattr(self, "last_error", last_error)
                    if outcome == "lost":
                        lost = True
                        break
                if restarted:
                    continue
                if lost or getattr(self, "_lost_since", None) is not None:
                    if self._retry_capture():
                        continue
                    self.after(0, lambda detail=last_error: self._fail(detail))
                    return
                self.after(0, lambda detail=last_error: self._fail(detail))
                return
        finally:
            self.audio_live = None
            if live_audio is not None:
                live_audio.close()

    def _consume_switch(self, current):
        nxt = self._switch_to
        self._switch_to = None
        if isinstance(nxt, int) and 0 <= nxt < len(self.monitors):
            return nxt
        return current

    def _consume_quality_switch(self):
        nxt = getattr(self, "_switch_quality", None)
        self._switch_quality = None
        if nxt:
            return parse_quality(nxt)
        return self.selected_quality()

    def _has_pending_switch(self):
        return self._switch_to is not None or getattr(self, "_switch_quality", None) is not None

    def _quality_changed(self):
        self._paint_quality()
        if not getattr(self, "status", None):
            return
        try:
            self.save_settings()
        except Exception:
            pass
        if not self.running or self.stopping:
            return
        key, label, _w, _h, _fps = self.selected_quality()
        if key == getattr(self, "_live_quality", None) and getattr(self, "_switch_quality", None) is None:
            return
        if key == getattr(self, "_live_quality", None):
            self._switch_quality = None
            return
        self._switch_ticket += 1
        ticket = self._switch_ticket
        self._switch_quality = key
        self._switch_ready = False
        self.set_status(f"Trocando a qualidade para {label}...")
        threading.Thread(target=self._announce_switch, args=(ticket, "quality"), daemon=True).start()

    def _sync_border_check(self):
        """O botão da borda só faz sentido quando o alvo é janela ou jogo."""
        row = getattr(self, "border_row", None)
        if row is None:
            return
        index = self.selected_monitor() if hasattr(self, "monitor_choice") else 0
        monitors = getattr(self, "monitors", []) or []
        target = monitors[index] if 0 <= index < len(monitors) else None
        row.setVisible(bool(isinstance(target, dict) and target.get("kind") == "window"))

    def _border_toggled(self):
        try:
            self.save_settings()
        except OSError:
            pass
        if self.running:
            self.set_status("A borda amarela muda na próxima transmissão.")

    def _border_mode_setting(self):
        raw = border_mode_from_setting(self.settings.get("borda"))
        check = getattr(self, "border_check", None)
        if check is None:
            return raw
        if check.isChecked():
            return BORDER_MODE_BORDERLESS
        return BORDER_MODE_PERFORMANCE if raw == BORDER_MODE_PERFORMANCE else BORDER_MODE_AUTO

    def _remember_border(self, exe, value):
        """Guarda na config qual captura deu certo para este programa (roda na linha da captura)."""
        name = str(exe or "").strip().lower()
        if not name or value not in ("printwindow", "wgc"):
            return
        book = getattr(self, "_border_memory", None)
        if not isinstance(book, dict):
            book = {}
            self._border_memory = book
        if book.get(name) == value:
            return
        book[name] = value
        try:
            self.after(0, self._save_border_settings)
        except Exception:
            pass

    def _save_border_settings(self):
        try:
            self.save_settings()
        except OSError:
            pass

    def _screen_changed(self):
        if getattr(self, "_closed_window_hold", False):
            label = self.monitor_choice.get() if hasattr(self, "monitor_choice") else ""
            if label not in getattr(self, "monitor_labels", []):
                return
            self._closed_window_hold = False
        self._sync_border_check()
        job = getattr(self, "_screen_debounce_job", None)
        if job:
            try:
                self.after_cancel(job)
            except Exception:
                pass
            self._screen_debounce_job = None
        index = self.selected_monitor()
        try:
            self.save_settings()
        except Exception:
            pass
        if not self.running or self.stopping:
            return
        if self._selection_matches_live(index) and self._switch_to is None:
            return
        if not 0 <= index < len(self.monitors):
            return
        try:
            self._screen_debounce_job = self.after(3000, self._apply_screen_changed)
        except Exception:
            self._apply_screen_changed()

    def _apply_screen_changed(self):
        self._screen_debounce_job = None
        if not self.running or self.stopping:
            return
        index = self.selected_monitor()
        if self._selection_matches_live(index):
            self._switch_to = None
            return
        if not 0 <= index < len(self.monitors):
            return
        self._switch_ticket += 1
        ticket = self._switch_ticket
        self._switch_to = index
        self._switch_ready = False
        self.set_status("Trocando a tela...")
        threading.Thread(target=self._announce_switch, args=(ticket, "screen"), daemon=True).start()

    def _announce_switch(self, ticket, kind="screen"):
        nick = self.live_nick
        host = self.live_host
        log_event(f"troca de {'qualidade' if kind == 'quality' else 'tela'} apelido={nick or '-'}")
        user, password = self._live_creds()
        try:
            room = getattr(self, "_live_room", "")
            if room:
                notify_publisher(host, nick, user, password, "switch", {"kind": kind}, room)
            else:
                notify_publisher(host, nick, user, password, "switch", {"kind": kind})
        finally:
            if ticket == self._switch_ticket:
                self._switch_ready = True

    def _poll_window_feeder(self):
        feeder = getattr(self, "_window_feeder", None)
        if feeder is None:
            return
        feeder.remember_open_siblings()
        notice = feeder.take_notice()
        if not notice:
            return
        kind, payload = notice
        if kind == "follow" and isinstance(payload, dict):
            window = dict(payload)
            self.after(0, lambda window=window: self._note_window_followed(window))
        elif kind == "prompt":
            self.after(0, self._prompt_closed_window)
        elif kind == "waiting":
            self.after(0, self._note_window_waiting)
        elif kind == "black":
            self.after(0, self._note_window_black)

    def _selection_matches_live(self, index):
        return same_live_target(
            index,
            getattr(self, "_live_monitor", None),
            getattr(self, "_live_target", None),
            getattr(self, "monitors", []),
        )

    def _note_window_followed(self, window):
        try:
            hwnd = int(window.get("hwnd") or 0)
        except (TypeError, ValueError):
            hwnd = 0
        idx = None
        for pos, item in enumerate(self.monitors):
            if item.get("kind") == "window" and int(item.get("hwnd") or 0) == hwnd and hwnd:
                idx = pos
                break
        if idx is None:
            live = getattr(self, "_live_monitor", None)
            slot = self.monitors[live] if isinstance(live, int) and 0 <= live < len(self.monitors) else None
            slot_hwnd = int(slot.get("hwnd") or 0) if isinstance(slot, dict) else 0
            remembered = getattr(self, "_live_target", None)
            same_slot = (
                isinstance(slot, dict)
                and slot.get("kind") == "window"
                and (not remembered or remembered == ("window", slot_hwnd))
            )
            if same_slot:
                idx = live
            else:
                self.monitors.append(dict(window, kind="window"))
                idx = len(self.monitors) - 1
        current = self.monitors[idx] if 0 <= idx < len(self.monitors) else {}
        self._closed_window_hold = False
        merged = dict(current)
        merged.update(window)
        merged["kind"] = "window"
        self.monitors[idx] = merged
        self._live_monitor = idx
        self._live_target = target_identity(merged)
        label = monitor_label(idx, merged)
        if idx == len(self.monitor_labels):
            self.monitor_labels.append(label)
        elif 0 <= idx < len(self.monitor_labels):
            self.monitor_labels[idx] = label
        self.monitor_choice._value = label
        widget = getattr(self, "monitor_choice_widget", None)
        if widget is not None:
            widget.set_labels(self.monitor_labels)
            widget.redraw()
        old_pid = int(current.get("pid") or 0)
        new_pid = int(merged.get("pid") or 0)
        audio = getattr(self, "audio_live", None)
        if audio is not None and new_pid and new_pid != old_pid and self.selected_pc_audio() == WINDOW_AUDIO_TOKEN:
            try:
                audio.retarget(f"pid:{new_pid}", self.selected_mic())
            except Exception as error:
                log_event(f"falha retarget som {error}")
        log_event(f"janela do mesmo programa hwnd={merged.get('hwnd')}")
        if self._base_status and not getattr(self, "_closed_window_hold", False):
            self._refresh_live_status()

    def _note_window_waiting(self):
        if self.stopping or not self.running or getattr(self, "_closed_window_hold", False):
            return
        self.set_status("O jogo está trocando de tela...")
        try:
            self.refresh_targets()
        except Exception:
            pass

    def _prompt_closed_window(self):
        if self.stopping or not self.running or getattr(self, "_closed_window_hold", False):
            return
        self._closed_window_hold = True
        try:
            self.refresh_targets()
        except Exception:
            pass
        self._clear_closed_choice()
        self.set_status("A janela fechou. Escolhe outra tela.")
        log_event("janela compartilhada fechou")
        try:
            if getattr(self, "_in_tray", False):
                self._restore_from_tray()
            else:
                self.showNormal()
                self.raise_()
                self.activateWindow()
        except Exception:
            pass
        widget = getattr(self, "monitor_choice_widget", None)
        if widget is not None:
            try:
                widget.open_menu()
            except Exception:
                pass

    def _note_window_black(self):
        if self.stopping or not self.running or getattr(self, "_black_dialog", False):
            return
        self._black_dialog = True
        if process_is_elevated():
            self.set_status("A imagem está preta. Deixa o jogo em janela ou sem borda, com o jogo em foco.")
            return
        self.set_status("A imagem está preta. Esse jogo pede o Spartan Live como administrador.")
        answer = QMessageBox.question(
            self,
            "Spartan Live",
            "Abrir o Spartan Live como administrador?\nA live atual para, e você transmite de novo.",
            QMessageBox.StandardButton.Yes | QMessageBox.StandardButton.No,
            QMessageBox.StandardButton.Yes,
        )
        if answer != QMessageBox.StandardButton.Yes:
            return
        if relaunch_elevated():
            self.stop()
            self.close()

    def _wait_proc(self, proc, timeout=None):
        deadline = None if timeout is None else time.perf_counter() + timeout
        while proc.poll() is None:
            video = getattr(self, "video_proc", None)
            video_exited = video is not None and video is not proc and video.poll() is not None
            stalled = timeout is None and capture_stalled(
                getattr(self, "_frame_seen", 0),
                getattr(self, "_frame_at", time.perf_counter()),
                time.perf_counter(),
            )
            poll_window = getattr(self, "_poll_window_feeder", None)
            if callable(poll_window):
                poll_window()
            has_switch = self._switch_to is not None or getattr(self, "_switch_quality", None) is not None
            if self.stopping or video_exited or stalled or (has_switch and self._switch_ready):
                if (stalled or video_exited) and not self.stopping:
                    why = "travou" if stalled else "ffmpeg-saiu"
                    log_event(
                        f"captura parada, retomando motivo={why} "
                        f"modo={getattr(self, '_live_mode', '-')} "
                        f"encoder={getattr(self, '_live_encoder', '-')} "
                        f"frames={getattr(self, '_frame_seen', 0)}"
                    )
                self._kill_ffmpeg()
                try:
                    proc.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    pass
                return proc.poll()
            slice_timeout = 0.2
            if deadline is not None:
                left = deadline - time.perf_counter()
                if left <= 0:
                    raise subprocess.TimeoutExpired(proc.args, timeout)
                slice_timeout = min(0.2, left)
            try:
                return proc.wait(timeout=slice_timeout)
            except subprocess.TimeoutExpired:
                continue
        return proc.poll()

    def _retire_proc(self, proc):
        if proc is None:
            return
        with self._retired_lock:
            self._retired_procs.append(proc)
            if self._reaper_started:
                return
            self._reaper_started = True
        threading.Thread(target=self._reap_loop, name="spartan-reap", daemon=True).start()

    def _reap_loop(self):
        while True:
            time.sleep(0.5)
            active = set()
            for proc in (getattr(self, "proc", None), getattr(self, "video_proc", None)):
                if proc is not None:
                    active.add(id(proc))
            with self._retired_lock:
                pending = list(self._retired_procs)
            kept = reap_retired(pending, active)
            with self._retired_lock:
                fresh = [proc for proc in self._retired_procs if all(proc is not old for old in pending)]
                self._retired_procs = kept + fresh

    def _kill_ffmpeg(self):
        feeder = getattr(self, "_window_feeder", None)
        self._window_feeder = None
        if feeder is not None:
            try:
                feeder.close()
            except Exception:
                pass
        for proc in (getattr(self, "proc", None), getattr(self, "video_proc", None)):
            if proc is None:
                continue
            if proc.poll() is None:
                subprocess.run(
                    ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    creationflags=subprocess.CREATE_NO_WINDOW,
                )
            self._retire_proc(proc)

    def _track_processes(self, *procs):
        previous = getattr(self, "_capture_job", None)
        job = None
        for proc in procs:
            if proc is not None:
                job = assign_kill_with_parent(proc, job)
        self._capture_job = job
        if previous:
            ctypes.windll.kernel32.CloseHandle(previous)
        if not job:
            log_event("captura sem vinculo de encerramento")

    def _note_ffmpeg(self, text, lines, secret):
        if not text:
            return
        if secret:
            text = text.replace(secret, "******")
        # O token de publicação também não pode cair no log do ffmpeg.
        text = re.sub(r"(pass=)[^&\s]+", r"\1******", text)
        if "Non-monotonic DTS" in text or text.startswith("frame="):
            return
        lowered = text.lower()
        if "error" in lowered or "invalid" in lowered or "failed" in lowered:
            lines.append(text)
            self.last_error = text
            log_event("ffmpeg " + text[:300])

    def _read_progress(self, proc):
        if not proc.stdout:
            return
        for line in proc.stdout:
            text = line.decode("utf-8", "replace").strip() if isinstance(line, bytes) else line.strip()
            seconds = progress_seconds(text)
            if seconds is not None and seconds > self._video_time:
                self._video_time = seconds
            spd = progress_speed(text)
            if spd is not None:
                self._slow_streak = network_slow_streak(getattr(self, "_slow_streak", 0), spd)
                slow_now = self._slow_streak >= 6
                if slow_now != getattr(self, "_slow_net", False):
                    self._slow_net = slow_now
                    self.after(0, self._refresh_live_status)
            if not text.startswith("frame="):
                continue
            try:
                count = int(text.split("=", 1)[1].strip())
            except ValueError:
                continue
            if count > self._frame_seen:
                self._frame_seen = count
                self._frame_at = time.perf_counter()

    def _close_progress(self):
        sock = getattr(self, "_progress_sock", None)
        self._progress_sock = None
        if sock is not None:
            try:
                sock.close()
            except OSError:
                pass

    def _spawn(self, command, stdout):
        return subprocess.Popen(
            command,
            stdin=subprocess.DEVNULL,
            stdout=stdout,
            stderr=subprocess.PIPE,
            text=True,
            bufsize=1,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )

    def _open_capture(self, ffmpeg, mode, encoder, fps, monitor, output_idx, url, live_audio, note, width, height):
        self._av_ticket += 1
        self._live_mode = mode
        self._live_encoder = encoder
        mon = dict(monitor)
        log_event(
            f"captura modo={mode} encoder={encoder} prefer={getattr(self, '_capture_mode', '-') or '-'} "
            f"escala={getattr(self, '_gpu_scale', '') or 'memoria'} "
            f"{width}x{height} fps={fps} {format_capture_target_log(mon)}"
        )
        feeder = None
        if mode == "window":
            vpipe = rf"\\.\pipe\spartan-vid-{os.getpid()}-{self._av_ticket}"
            mon["video_pipe"] = vpipe
            feeder = WindowVideoFeeder(
                mon.get("hwnd", 0), vpipe, width, height, fps, mon.get("pid", 0), mon.get("exe", ""),
                border_mode=self._border_mode_setting(),
                border_memory=self._border_memory,
                remember_border=self._remember_border,
            )
            try:
                feeder.open_pipe()
            except OSError as error:
                self.last_error = str(error)
                log_event(f"cano do video {error}")
                return False
            self._window_feeder = feeder
        try:
            if live_audio is None:
                command = build_command(
                    ffmpeg, mode, encoder, fps, mon, output_idx, url, False, width, height,
                    gpu_scale=getattr(self, "_gpu_scale", "") if mode == "ddagrab" else "",
                )
                return self._attempt(command, encoder, fps, mode, None, note, width, height)
            port = 20000 + ((os.getpid() + self._av_ticket) % 20000)
            relay = f"tcp://127.0.0.1:{port}"
            pipe = rf"\\.\pipe\spartan-live-{os.getpid()}-{self._av_ticket}"
            video = build_command(
                ffmpeg, mode, encoder, fps, mon, output_idx, url, True, width, height, relay,
                gpu_scale=getattr(self, "_gpu_scale", "") if mode == "ddagrab" else "",
            )
            return self._attempt_synced(
                video, pipe, relay, url, encoder, fps, live_audio, note, width, height, mode,
            )
        finally:
            if feeder is not None:
                feeder.close()
                if getattr(self, "_window_feeder", None) is feeder:
                    self._window_feeder = None

    def _attempt_synced(self, video_command, pipe_name, relay, rtmp, encoder, fps, live_audio, note, width, height, mode="gdigrab"):
        """A imagem é codificada sozinha. O som entra em seguida, na ordem da captura."""
        if self.stopping:
            self._close_progress()
            return "down"
        self.last_error = ""
        self._frame_seen = 0
        self._frame_at = time.perf_counter()
        self._video_time = 0.0
        try:
            live_audio.open_pipe(pipe_name)
        except OSError as error:
            self._close_progress()
            self.last_error = str(error)
            log_event(f"cano do som {error}")
            return False
        try:
            video = self._spawn(video_command, subprocess.PIPE)
        except OSError as error:
            live_audio.detach()
            self.last_error = str(error)
            log_event(f"ffmpeg nao abriu {error}")
            return False
        self.video_proc = video
        self.proc = None
        started = threading.Event()
        clock = {}
        lines = []
        secret = self._live_creds()[1]

        def read_video_err():
            if not video.stderr:
                return
            for line in video.stderr:
                text = line.strip()
                found = video_clock(text)
                if found is not None and "t" not in clock:
                    clock["t"] = found
                    started.set()
                self._note_ffmpeg(text, lines, secret)

        self.video_reader = threading.Thread(target=read_video_err, daemon=True)
        self.video_reader.start()
        self.progress_reader = threading.Thread(target=self._read_progress, args=(video,), daemon=True)
        self.progress_reader.start()
        wait_s = capture_clock_wait_s(mode)
        if not started.wait(wait_s):
            self._kill_ffmpeg()
            live_audio.detach()
            self.video_proc = None
            self.last_error = lines[-1] if lines else "A imagem não informou o horário."
            detail = self.last_error[:220] if self.last_error else "-"
            log_event(
                f"imagem sem horario modo={mode} encoder={encoder} espera={wait_s}s "
                f"frames={getattr(self, '_frame_seen', 0)} detail={detail}"
            )
            return False
        started_at = clock["t"]
        live_audio.attach(lambda: time.time() - started_at)
        log_event(f"som na ordem da captura modo={mode} encoder={encoder}")
        try:
            mux = self._spawn(
                build_mux_command(
                    video_command[0], pipe_name, relay, 0.0, rtmp,
                    replay_dir=getattr(self, "_replay_dir", None),
                    restream=getattr(self, "_restream_live", "") or None,
                ),
                subprocess.DEVNULL,
            )
        except OSError as error:
            self._kill_ffmpeg()
            live_audio.detach()
            self._close_progress()
            self.video_proc = None
            self.last_error = str(error)
            log_event(f"ffmpeg nao abriu {error}")
            return False
        self.proc = mux
        self._track_processes(video, mux)

        def read_mux_err():
            if not mux.stderr:
                return
            for line in mux.stderr:
                self._note_ffmpeg(line.strip(), lines, secret)

        self.reader = threading.Thread(target=read_mux_err, daemon=True)
        self.reader.start()
        return self._watch_result(mux, live_audio, lines, encoder, fps, note, width, height, mode)

    def _watch_result(self, proc, live_audio, lines, encoder, fps, note, width, height, mode):
        try:
            code = self._wait_proc(proc, 2.5)
        except subprocess.TimeoutExpired:
            code = None

        if code is None and proc.poll() is None:
            label = ENCODER_LABEL.get(encoder, encoder)
            extra = " PC pode ficar pesado; 720p 30 alivia." if encoder == "libx264" and height >= 1080 and fps >= 60 else ""
            sending = bool(getattr(self, "_site_live", True) or getattr(self, "_restream_live", ""))
            verb = "Transmitindo" if sending else "Guardando"
            message = f"{verb} em {height}p a {fps} fps ({label}).{note}{extra}"
            self.after(0, lambda message=message: self._live(message))
            self._wait_proc(proc)
            if not self.stopping and self._has_pending_switch():
                if live_audio is not None:
                    live_audio.detach()
                self.proc = None
                self.video_proc = None
                self._close_progress()
                return "switch"
            if not self.stopping:
                self.last_error = self.last_error or "A transmissão parou."
                if live_audio is not None:
                    live_audio.detach()
                self.proc = None
                self.video_proc = None
                self._close_progress()
                return "lost"
            if live_audio is not None:
                live_audio.detach()
            self._close_progress()
            return "down"

        self.last_error = lines[-1] if lines else f"A captura {mode} não iniciou."
        if live_audio is not None:
            live_audio.detach()
        self._kill_ffmpeg()
        self._close_progress()
        if not self.stopping and self._has_pending_switch():
            self.proc = None
            self.video_proc = None
            return "switch"
        self.proc = None
        self.video_proc = None
        return False

    def _attempt(self, command, encoder, fps, mode, live_audio=None, note="", width=1920, height=1080):
        if self.stopping:
            return "down"
        self.last_error = ""
        self._frame_seen = 0
        self._frame_at = time.perf_counter()
        try:
            proc = self._spawn(command, subprocess.PIPE)
        except OSError as error:
            self.last_error = str(error)
            log_event(f"ffmpeg nao abriu {error}")
            return False

        self.proc = proc
        self.video_proc = None
        self._track_processes(proc)
        lines = []
        secret = self._live_creds()[1]

        def read_stderr():
            if not proc.stderr:
                return
            for line in proc.stderr:
                text = line.decode("utf-8", "replace").strip() if isinstance(line, bytes) else line.strip()
                if secret:
                    text = text.replace(secret, "******")
                if text:
                    lines.append(text)
                    self.last_error = text
                    if not text.startswith("frame="):
                        log_event("ffmpeg " + text[:300])

        self.reader = threading.Thread(target=read_stderr, daemon=True)
        self.reader.start()
        self.progress_reader = threading.Thread(target=self._read_progress, args=(proc,), daemon=True)
        self.progress_reader.start()
        return self._watch_result(proc, live_audio, lines, encoder, fps, note, width, height, mode)

    def _retry_capture(self):
        if self.stopping:
            return False
        now = time.perf_counter()
        first = getattr(self, "_lost_since", None) is None
        if first:
            self._lost_since = now
        if now - self._lost_since > 45:
            return False
        self.after(0, lambda: self.set_status("A tela mudou, retomando a live..."))
        pause = 0.25 if first else 0.6
        deadline = time.perf_counter() + pause
        while time.perf_counter() < deadline:
            if self.stopping:
                return False
            time.sleep(0.1)
        return not self.stopping

    def _hold_viewers(self):
        now = time.perf_counter()
        if now - getattr(self, "_hold_at", 0) < 12:
            return
        self._hold_at = now
        nick = self.live_nick
        host = self.live_host
        if not nick or not host:
            return
        user, password = self._live_creds()
        threading.Thread(
            target=notify_publisher,
            args=(host, nick, user, password, "switch"),
            daemon=True,
        ).start()

    def _live(self, text):
        if self.stopping:
            return
        self._lost_since = None
        self._base_status = text
        self._slow_net = False
        self._slow_streak = 0
        self.button.config(text="Parar")
        self._refresh_live_status()
        self._paint_presence(True)
        self._push_share()
        self._send_thumb()

    def _send_thumb(self):
        index = getattr(self, "_live_monitor", None)
        if self.stopping or not isinstance(index, int) or not 0 <= index < len(self.monitors):
            return
        nick = self.live_nick
        host = self.live_host
        if not nick or not host:
            return
        monitor = dict(self.monitors[index])
        ffmpeg = existing_file("ffmpeg.exe")
        user, password = self._live_creds()
        threading.Thread(
            target=self._thumb_job,
            args=(ffmpeg, monitor, host, nick, user, password, getattr(self, "_live_room", "")),
            daemon=True,
        ).start()

    def _thumb_job(self, ffmpeg, monitor, host, nick, user, password, room=""):
        if not ffmpeg or self.stopping or self.live_nick != nick:
            return
        data = grab_thumb(ffmpeg, monitor)
        if not data or self.stopping or self.live_nick != nick:
            return
        upload_thumb(host, nick, user, password, data, room)

    def _fail(self, text):
        self.running = False
        self.proc = None
        self.video_proc = None
        self._set_dest_enabled(True)
        self._paint_start_button()
        message = explain_error(text)
        self.set_status(message)
        log_event("falha " + message[:300])
        self._paint_presence(False)
        if self._in_tray:
            self._restore_from_tray()
        if not self.stopping:
            QMessageBox.critical(self, "Spartan Live", message)

    def _audio_changed(self):
        if not getattr(self, "status", None):
            return
        cur_pc = self.pc_choice.get() if hasattr(self, "pc_choice") else ""
        if cur_pc not in ("Sem som do PC", WINDOW_AUDIO_LABEL) and cur_pc in self.pc_by_label:
            self._last_speaker_label = cur_pc
        job = getattr(self, "_audio_debounce_job", None)
        if job:
            try:
                self.after_cancel(job)
            except Exception:
                pass
            self._audio_debounce_job = None
        try:
            self.save_settings()
        except Exception:
            pass
        audio = self.audio_live
        if not self.running or audio is None:
            return
        target_pc = self.effective_pc_audio()
        target_mic = self.selected_mic()
        if target_pc == getattr(audio, "pc_name", "") and target_mic == getattr(audio, "mic_name", ""):
            return
        try:
            self._audio_debounce_job = self.after(3000, self._apply_audio_changed)
        except Exception:
            self._apply_audio_changed()

    def _apply_audio_changed(self):
        self._audio_debounce_job = None
        audio = self.audio_live
        if not self.running or audio is None:
            return
        target_pc = self.effective_pc_audio()
        target_mic = self.selected_mic()
        if target_pc == getattr(audio, "pc_name", "") and target_mic == getattr(audio, "mic_name", ""):
            return
        try:
            audio.retarget(target_pc, target_mic)
            log_event(f"som pc={target_pc or '-'} mic={target_mic or '-'}")
            self.set_status("Som atualizado na live.")
        except Exception as error:
            self.set_status(f"Não troquei o som: {error}")

    def _signal_stop(self):
        nick = self.live_nick
        host = self.live_host
        if not nick or not host:
            return
        self.live_nick = ""
        log_event(f"parado apelido={nick}")
        user, password = self._live_creds()
        room = getattr(self, "_live_room", "")
        if room:
            notify_stopped(host, nick, user, password, room)
        else:
            notify_stopped(host, nick, user, password)

    def destroy(self):
        try:
            QApplication.instance().removeEventFilter(self)
        except Exception:
            pass
        try:
            self.save_settings()
        except Exception:
            pass
        for tid in list(self._timers.keys()):
            self.after_cancel(tid)
        for attr in ("_tray_job", "_screen_debounce_job", "_audio_debounce_job"):
            setattr(self, attr, None)
        self._hide_tray()
        tray = self._tray_hwnd
        self._tray_hwnd = None
        if tray:
            user32 = ctypes.WinDLL("user32", use_last_error=True)
            user32.DestroyWindow.argtypes = [wintypes.HWND]
            user32.DestroyWindow(tray)
        if self.running:
            self.stop()
        self.close()

    def mainloop(self):
        QApplication.instance().exec()

    def stop(self):
        self._switch_to = None
        self._switch_quality = None
        self._closed_window_hold = False
        self._base_status = ""
        self._slow_net = False
        self._slow_streak = 0
        self._viewers_count = 0
        self._guests_count = 0
        self._permanent_count = 0
        self._audience_people = []
        self._signal_stop()
        self.stopping = True
        self.running = False
        self._paint_presence(False)
        self._kill_ffmpeg()
        self.proc = None
        self.video_proc = None
        self._set_dest_enabled(True)
        self._paint_start_button()
        self.set_status("Parado.")
        self._paint_audience_list()


SINGLE_INSTANCE_MUTEX = "Local\\SpartanLive.Publisher"
ERROR_ALREADY_EXISTS = 183
_SINGLE_INSTANCE_HANDLE = None


def acquire_single_instance(name=SINGLE_INSTANCE_MUTEX):
    """Cria o mutex nomeado e diz se outra instância já existe na sessão."""
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.CreateMutexW.argtypes = [ctypes.c_void_p, wintypes.BOOL, wintypes.LPCWSTR]
    kernel32.CreateMutexW.restype = wintypes.HANDLE
    ctypes.set_last_error(0)
    handle = kernel32.CreateMutexW(None, False, name)
    already = ctypes.get_last_error() == ERROR_ALREADY_EXISTS
    if not handle:
        return None, False
    return handle, already


def release_single_instance(handle):
    if not handle:
        return
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.CloseHandle.restype = wintypes.BOOL
    kernel32.CloseHandle(handle)


def focus_existing_instance():
    """Traz a janela existente para frente; se estiver na bandeja, restaura."""
    user32 = ctypes.WinDLL("user32", use_last_error=True)
    user32.FindWindowW.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR]
    user32.FindWindowW.restype = wintypes.HWND
    user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
    user32.PostMessageW.restype = wintypes.BOOL
    user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
    user32.ShowWindow.restype = wintypes.BOOL
    user32.SetForegroundWindow.argtypes = [wintypes.HWND]
    user32.SetForegroundWindow.restype = wintypes.BOOL

    tray = user32.FindWindowW("Static", "SpartanLiveTray")
    if tray:
        user32.PostMessageW(tray, WM_TRAY, 0, WM_LBUTTONUP)
    hwnd = user32.FindWindowW(None, "Spartan Live")
    if hwnd:
        user32.ShowWindow(hwnd, 9)
        user32.SetForegroundWindow(hwnd)
        return bool(tray or hwnd)
    return False


def ensure_single_instance(name=SINGLE_INSTANCE_MUTEX):
    global _SINGLE_INSTANCE_HANDLE
    handle, already = acquire_single_instance(name)
    if already:
        release_single_instance(handle)
        focus_existing_instance()
        return False
    if handle:
        _SINGLE_INSTANCE_HANDLE = handle
    return True


def main():
    if not ensure_single_instance():
        return
    try:
        ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID("SpartanLive.Publisher")
    except Exception:
        pass
    try:
        ctypes.windll.user32.SetProcessDPIAware()
    except Exception:
        pass
    app = App()
    app.mainloop()


if __name__ == "__main__":
    main()
