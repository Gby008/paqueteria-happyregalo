"""Exercise the shared scanner with a synthetic camera and a simulated keyboard."""

import argparse
from pathlib import Path
import subprocess
import sys

from android_emulator_smoke import ADB, PACKAGE, SERIAL, adb, center, input_field, label, tap, tree, wait_ready


def start_check(check):
    tap(check)
    nodes = list(tree().iter("node"))
    if not any(node.get("text", "").startswith(check + " ") for node in nodes):
        # A tap during emulator startup can be dropped before the scanner opens.
        button = next((node for node in nodes if node.get("text") == check), None)
        if button is not None:
            center(button)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("apk")
    args = parser.parse_args()
    wait_ready()
    adb("install", "-g", str(Path(args.apk).resolve()), timeout=180)
    adb("shell", "wm", "dismiss-keyguard")
    adb("shell", "am", "start", "-W", "-n", PACKAGE + "/com.happyregalo.paqueteria.ReaderCheckActivity")

    start_check("Código con cámara")
    label("Código con cámara correcto")

    # The fixture also shows 73156248 above the OCR guide.
    start_check("Número con OCR")
    label("Número con OCR correcto")

    tap("Lector externo")
    input_field(0, "73156248")
    adb("shell", "input", "keyevent", "66")
    label("Lector externo correcto")
    print("Cámara virtual Code 128, OCR numérico y entrada por teclado verificados.")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        try:
            screenshot = subprocess.check_output(
                [str(ADB), "-s", SERIAL, "exec-out", "screencap", "-p"], timeout=20,
            )
            Path("reader-check-failure.png").write_bytes(screenshot)
            print(adb("logcat", "-d", "-s", "CameraX:W", "AndroidRuntime:E"), file=sys.stderr)
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
            pass
        raise
