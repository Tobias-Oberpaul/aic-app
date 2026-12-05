"""Blocking byte-stream adapter for the Companion's authenticated BLE service."""

import asyncio
import queue
import sys
import threading

SERVICE = "f942a2c3-58ef-4799-9df2-4459e7907d10"
RX = "f942a2c3-58ef-4799-9df2-4459e7907d11"
TX = "f942a2c3-58ef-4799-9df2-4459e7907d12"


class BluetoothStream:
    def __init__(self, client, scanner, address):
        self.client_factory = client
        self.scanner = scanner
        self.address = address
        self.rx = queue.Queue(maxsize=2048)
        self.closed = threading.Event()
        self.loop = asyncio.new_event_loop()
        self.thread = threading.Thread(target=self._run, daemon=True)
        self.thread.start()

    @classmethod
    def open(cls, address=None):
        from bleak import BleakClient, BleakScanner
        stream = cls(BleakClient, BleakScanner, address)
        try:
            return stream if stream._call(stream._connect(), 65) else None
        finally:
            if not getattr(stream, "port", None):
                stream.close()

    def _run(self):
        asyncio.set_event_loop(self.loop)
        self.loop.run_forever()
        pending = asyncio.all_tasks(self.loop)
        for task in pending:
            task.cancel()
        self.loop.run_until_complete(asyncio.gather(*pending, return_exceptions=True))
        self.loop.close()

    def _call(self, coro, timeout):
        future = asyncio.run_coroutine_threadsafe(coro, self.loop)
        try:
            return future.result(timeout)
        except Exception as exc:
            future.cancel()
            raise OSError(f"Bluetooth: {exc}") from exc

    async def _connect(self):
        def match(device, advertisement):
            return SERVICE in advertisement.service_uuids and (
                self.address is None or self.address.casefold() == device.address.casefold()
            )

        device = await self.scanner.find_device_by_filter(match, timeout=4, service_uuids=[SERVICE])
        if device is None:
            return False
        self.client = self.client_factory(device, disconnected_callback=lambda _: self.closed.set(),
                                          timeout=55, pair=sys.platform == "win32")
        await self.client.connect()
        # On macOS, reading an authenticated characteristic triggers the system pairing dialog.
        if bytes(await self.client.read_gatt_char(RX)) != b"AIC1":
            raise OSError("unexpected companion Bluetooth protocol")
        await self.client.start_notify(TX, self._notify)
        self.port = f"BLE:{device.address}"
        return True

    def _notify(self, _, data):
        try:
            self.rx.put_nowait(bytes(data))
        except queue.Full:
            self.closed.set()

    def read(self, _size):
        if self.closed.is_set():
            raise OSError("Bluetooth disconnected")
        try:
            return self.rx.get(timeout=0.2)
        except queue.Empty:
            return b""

    async def _write(self, data):
        # ATT guarantees a 20-byte value even before MTU negotiation.
        for start in range(0, len(data), 20):
            await self.client.write_gatt_char(RX, data[start:start + 20], response=True)

    def write(self, data):
        if self.closed.is_set():
            raise OSError("Bluetooth disconnected")
        self._call(self._write(data), 5)

    def flush(self):
        pass

    def close(self):
        self.closed.set()
        if self.thread.is_alive():
            client = getattr(self, "client", None)
            if client and client.is_connected:
                try:
                    self._call(client.disconnect(), 3)
                except OSError:
                    pass
            self.loop.call_soon_threadsafe(self.loop.stop)
            self.thread.join(timeout=4)
