#!/usr/bin/env python3
"""Notificador local de soluciones verificadas (Windows / Linux / fallback log).

Uso:
    python notify_solution.py --author "Eric Risco" --title "Video" ^
        --url "https://youtube.com/watch?v=ID" --summary "Diagnostico y solucion."

Diseno sin ejecucion de procesos externos: en Windows usa la API nativa
Shell_NotifyIconW a traves de ctypes; en Linux escribe en la bandeja del
escritorio mediante el archivo de log y la salida estandar.

Se debe invocar SOLO despues de superar la puerta Test-Before-Notify
(tests PASSED y compilacion SUCCESS).
"""

import argparse
import ctypes
import os
import platform
import sys
import time

APP_TITLE_MAX = 63
APP_INFO_MAX = 255


def _log(msg_title: str, msg_body: str) -> str:
    """Registra la notificacion en el log local de respaldo y devuelve la ruta."""
    log_dir = os.path.expanduser(os.path.join("~", ".agent", "logs"))
    log_path = os.path.join(log_dir, "youtube_research.log")
    try:
        os.makedirs(log_dir, exist_ok=True)
        with open(log_path, "a", encoding="utf-8") as f:
            f.write("[{}] {}\n".format(msg_title, msg_body.replace("\n", " | ")))
    except OSError:
        log_path = ""
    return log_path


def _notify_windows(msg_title: str, msg_body: str, seconds: int = 6) -> bool:
    """Muestra un globo de notificacion nativo usando Shell_NotifyIconW."""
    from ctypes import wintypes

    NIM_ADD = 0x00000000
    NIM_MODIFY = 0x00000001
    NIM_DELETE = 0x00000002
    NIF_INFO = 0x00000010
    NIF_ICON = 0x00000002
    NIF_TIP = 0x00000004
    NIIF_INFO = 0x00000001
    IDI_INFORMATION = 32516
    HWND_MESSAGE = -3
    WS_POPUP = 0x80000000

    class GUID(ctypes.Structure):
        _fields_ = [
            ("Data1", wintypes.DWORD),
            ("Data2", wintypes.WORD),
            ("Data3", wintypes.WORD),
            ("Data4", ctypes.c_ubyte * 8),
        ]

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
            ("guidItem", GUID),
            ("hBalloonIcon", wintypes.HICON),
        ]

    user32 = ctypes.WinDLL("user32", use_last_error=True)

    hwnd = user32.CreateWindowExW(
        0, "STATIC", "youtube-dev-researcher", WS_POPUP,
        0, 0, 0, 0, wintypes.HWND(HWND_MESSAGE), None, None, None
    )
    if not hwnd:
        return False

    try:
        hicon = user32.LoadIconW(None, ctypes.c_wchar_p(IDI_INFORMATION))
        nid = NOTIFYICONDATAW()
        nid.cbSize = ctypes.sizeof(NOTIFYICONDATAW)
        nid.hWnd = hwnd
        nid.uID = 1
        nid.uFlags = NIF_ICON | NIF_TIP
        nid.hIcon = hicon
        nid.szTip = "youtube-dev-researcher"[:127]
        if not user32.Shell_NotifyIconW(NIM_ADD, ctypes.byref(nid)):
            return False

        nid.uFlags = NIF_INFO | NIF_ICON
        nid.szInfoTitle = msg_title[:APP_TITLE_MAX]
        nid.szInfo = msg_body[:APP_INFO_MAX]
        nid.dwInfoFlags = NIIF_INFO
        ok = bool(user32.Shell_NotifyIconW(NIM_MODIFY, ctypes.byref(nid)))
        if ok:
            time.sleep(seconds)
        user32.Shell_NotifyIconW(NIM_DELETE, ctypes.byref(nid))
        return ok
    finally:
        user32.DestroyWindow(hwnd)


def send_notification(author: str, title: str, url: str, summary: str) -> bool:
    msg_title = "Solución encontrada — {}".format(author)
    msg_body = "{}\nFuente: {} ({})".format(summary, title, url)
    system = platform.system()
    shown = False

    if system == "Windows":
        try:
            shown = _notify_windows(msg_title, msg_body)
        except Exception:
            shown = False

    log_path = _log(msg_title, msg_body)
    print("{}\n{}".format(msg_title, msg_body))
    if log_path:
        print("Registro: {}".format(log_path))
    return shown


def main() -> int:
    parser = argparse.ArgumentParser(description="Notificador local de soluciones de IA")
    parser.add_argument("--author", required=True, help="Creador o canal de origen")
    parser.add_argument("--title", required=True, help="Titulo del video de referencia")
    parser.add_argument("--url", required=True, help="URL exacta del video")
    parser.add_argument("--summary", required=True, help="Diagnostico y solucion verificada")
    args = parser.parse_args()

    send_notification(args.author, args.title, args.url, args.summary)
    return 0


if __name__ == "__main__":
    sys.exit(main())
