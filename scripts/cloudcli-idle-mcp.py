"""Private stdio relay for stateless CloudCLI Codex tools only.

Let the actual server negotiate and advertise its schema. Release an unused
worker shortly after discovery or after 30 minutes without requests. Only
initialization is repeated. Never cache, log or replay tool calls or results.
"""
import json
import os
import selectors
import subprocess
import sys
import time


def serve(command, discovery=10, idle=1800):
    selector = selectors.DefaultSelector()
    selector.register(0, selectors.EVENT_READ)
    buffers = {0: bytearray()}
    worker = None
    handshake = None
    initialized = None
    pending = set()
    deadline = None
    used = False

    def stop():
        nonlocal worker, deadline, used
        deadline = None
        used = False
        if worker is None:
            return
        selector.unregister(worker.stdout)
        buffers.pop(worker.stdout.fileno())
        worker.stdin.close()
        try:
            worker.wait(timeout=1)
        except subprocess.TimeoutExpired:
            worker.terminate()
            try:
                worker.wait(timeout=2)
            except subprocess.TimeoutExpired:
                worker.kill()
                worker.wait()
        worker.stdout.close()
        worker = None

    def send(line):
        worker.stdin.write(line)
        worker.stdin.flush()

    def start():
        nonlocal worker
        worker = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        if handshake is not None:
            # These two servers answer initialize directly. Fail closed on a
            # changed handshake before forwarding the first new tool call.
            send(handshake)
            reply = json.loads(worker.stdout.readline())
            if reply.get('id') != json.loads(handshake)['id'] or 'result' not in reply:
                raise RuntimeError('MCP initialization failed')
            if initialized:
                send(initialized)
        selector.register(worker.stdout, selectors.EVENT_READ)
        buffers[worker.stdout.fileno()] = bytearray()

    try:
        while True:
            wait = None if deadline is None else max(0, deadline - time.monotonic())
            events = selector.select(wait)
            if not events:
                if not pending:
                    stop()
                continue
            for key, _ in events:
                fd = key.fd
                data = os.read(fd, 65536)
                if not data:
                    # Broken pipes with a call in flight are reported via EOF.
                    # A retry could duplicate a side effect.
                    if fd == 0 or pending or not initialized:
                        return
                    stop()
                    continue
                buf = buffers[fd]
                buf.extend(data)
                while b'\n' in buf:
                    end = buf.index(b'\n') + 1
                    raw = bytes(buf[:end])
                    del buf[:end]
                    if not raw.strip():
                        continue
                    msg = json.loads(raw)
                    if fd == 0:
                        method = msg.get('method')
                        if worker is None:
                            start()
                        if method == 'initialize':
                            handshake = raw
                        elif method == 'notifications/initialized':
                            initialized = raw
                        elif method == 'tools/call':
                            used = True
                        if 'id' in msg and method:
                            pending.add(msg['id'])
                        send(raw)
                    else:
                        if 'method' not in msg:
                            pending.discard(msg.get('id'))
                        sys.stdout.buffer.write(raw)
                        sys.stdout.buffer.flush()
                    deadline = None if pending or not initialized else time.monotonic() + (idle if used else discovery)
    finally:
        if worker and worker.stdout in selector.get_map():
            stop()
        elif worker and worker.poll() is None:
            worker.terminate()
        selector.close()


if __name__ == '__main__':
    serve(sys.argv[1:])
