#!/usr/bin/env python3
"""Tiny PTY bridge for the local terminal workspace.

Node writes one JSON control message per line on stdin and receives raw terminal
bytes on stdout. Base64 keeps arbitrary keyboard input safe across the pipe.
"""

import base64
import fcntl
import json
import os
import pty
import select
import signal
import struct
import sys
import termios


def write_all(fd, data):
    view = memoryview(data)
    while view:
        try:
            written = os.write(fd, view)
            view = view[written:]
        except BlockingIOError:
            select.select([], [fd], [], 0.1)


def set_size(fd, cols, rows):
    cols = max(20, min(400, int(cols or 120)))
    rows = max(5, min(200, int(rows or 32)))
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
    return cols, rows


def main():
    shell = os.environ.get("DEVICE_OPERATE_SHELL") or os.environ.get("SHELL") or "/bin/zsh"
    cwd = os.environ.get("DEVICE_OPERATE_CWD") or os.path.expanduser("~")
    cols = int(os.environ.get("DEVICE_OPERATE_COLS") or 120)
    rows = int(os.environ.get("DEVICE_OPERATE_ROWS") or 32)
    argv = [shell, "-l"]
    if os.path.basename(shell) in {"zsh", "bash"}:
        argv.append("-i")

    master, slave = pty.openpty()
    set_size(master, cols, rows)
    pid = os.fork()
    if pid == 0:
        try:
            os.close(master)
            os.setsid()
            fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
            os.dup2(slave, 0)
            os.dup2(slave, 1)
            os.dup2(slave, 2)
            if slave > 2:
                os.close(slave)
            os.chdir(cwd)
            os.environ["TERM"] = os.environ.get("TERM") or "xterm-256color"
            os.environ["COLUMNS"] = str(cols)
            os.environ["LINES"] = str(rows)
            os.execvpe(shell, argv, os.environ)
        except Exception as error:
            try:
                os.write(2, ("device-operate: failed to start shell: %s\r\n" % error).encode())
            finally:
                os._exit(127)

    os.close(slave)
    os.set_blocking(master, False)
    buffer = b""
    try:
        while True:
            read_fds, _, _ = select.select([0, master], [], [], 0.25)
            if master in read_fds:
                try:
                    chunk = os.read(master, 65536)
                    if chunk:
                        write_all(1, chunk)
                except BlockingIOError:
                    pass
                except OSError:
                    break
            if 0 in read_fds:
                chunk = os.read(0, 65536)
                if not chunk:
                    break
                buffer += chunk
                while b"\n" in buffer:
                    line, buffer = buffer.split(b"\n", 1)
                    if not line.strip():
                        continue
                    try:
                        message = json.loads(line.decode("utf-8"))
                    except Exception:
                        continue
                    kind = message.get("t")
                    if kind == "d":
                        write_all(master, base64.b64decode(message.get("d") or ""))
                    elif kind == "r":
                        set_size(master, message.get("c"), message.get("r"))
                        try:
                            os.kill(pid, signal.SIGWINCH)
                        except ProcessLookupError:
                            pass
                    elif kind == "q":
                        try:
                            os.kill(pid, signal.SIGTERM)
                        except ProcessLookupError:
                            pass
                        return
            exited, status = os.waitpid(pid, os.WNOHANG)
            if exited:
                try:
                    while True:
                        chunk = os.read(master, 65536)
                        if not chunk:
                            break
                        write_all(1, chunk)
                except Exception:
                    pass
                code = os.waitstatus_to_exitcode(status) if hasattr(os, "waitstatus_to_exitcode") else 0
                sys.exit(0 if code < 0 else code)
    finally:
        try:
            os.kill(pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        try:
            os.close(master)
        except OSError:
            pass


if __name__ == "__main__":
    main()
