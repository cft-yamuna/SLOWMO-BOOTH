"""Keep the Open GoPro Bluetooth and Wi-Fi connection alive for the booth."""

import asyncio
import logging
import msvcrt
import os
import sys
import threading
from pathlib import Path


class BluetoothProgress(logging.Handler):
    def emit(self, record):
        if record.getMessage() == "BLE connection opened.":
            print("BLUETOOTH_CONNECTED", flush=True)


def watch_launcher(loop, stop, finished):
    try:
        sys.stdin.readline()
    finally:
        loop.call_soon_threadsafe(stop.set)
        if not finished.wait(6):
            os._exit(0)


async def connect():
    from open_gopro import WirelessGoPro

    logger = logging.getLogger("open_gopro")
    logger.setLevel(logging.INFO)
    logger.addHandler(BluetoothProgress())

    camera = WirelessGoPro(
        cohn_db=Path("cohn_db.json"),
        interfaces={WirelessGoPro.Interface.BLE, WirelessGoPro.Interface.WIFI_AP},
    )
    stop = asyncio.Event()
    finished = threading.Event()
    threading.Thread(
        target=watch_launcher,
        args=(asyncio.get_running_loop(), stop, finished),
        daemon=True,
    ).start()

    opening = asyncio.create_task(camera.open())
    stopping = asyncio.create_task(stop.wait())
    try:
        done, _ = await asyncio.wait({opening, stopping}, return_when=asyncio.FIRST_COMPLETED)
        if opening in done:
            await opening
            print("GOPRO_CONNECTED", flush=True)
            await stopping
    finally:
        opening.cancel()
        stopping.cancel()
        await asyncio.gather(opening, stopping, return_exceptions=True)
        try:
            await camera.close()
        finally:
            finished.set()


def main():
    with open("wifi-helper.lock", "a+b") as lock:
        lock.seek(0)
        try:
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError:
            print("HELPER_ALREADY_RUNNING", flush=True)
            return 2
        asyncio.run(connect())
    return 0


if __name__ == "__main__":
    sys.exit(main())
