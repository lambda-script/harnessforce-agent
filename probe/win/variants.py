"""Windowsで、継承できるhandleを余分に持つ親（Codexの代わり）から起動されたhookが、長く生きるprocessを起動する方法を比べる。
起動されたprocessが親のhandle（pipeの書き込み側）を握り続けるかを、pipeの読み取りが終わりに達するかで見る。"""
import msvcrt
import os
import subprocess
import sys
import tempfile
import threading
import time

here = os.path.dirname(os.path.abspath(__file__))
launcher = os.path.join(here, "launcher.mjs")
work = tempfile.mkdtemp(prefix="hfv-", dir=os.environ.get("RUNNER_TEMP"))
log = os.path.join(work, "log.txt")
for variant in sys.argv[1:]:
    beacon_file = os.path.join(work, variant + ".pid")
    read_fd, write_fd = os.pipe()
    os.set_handle_inheritable(msvcrt.get_osfhandle(write_fd), True)
    started = time.time()
    child = subprocess.Popen(["node", launcher, variant, beacon_file, log], close_fds=False)
    os.close(write_fd)
    child.wait()
    exited = time.time() - started
    until = time.time() + 12
    while not os.path.exists(beacon_file) and time.time() < until:
        time.sleep(0.1)
    beacon = os.path.exists(beacon_file)
    reached_end = []
    threading.Thread(target=lambda: reached_end.append(os.read(read_fd, 1) == b""), daemon=True).start()
    time.sleep(3)
    print(
        f"INHERIT {variant}: launcher exited after {exited:.1f} s; beacon started {beacon}; "
        f"the extra handle of the parent is {'released' if reached_end else 'HELD by the beacon'}",
        flush=True,
    )
    if beacon:
        subprocess.call(["taskkill", "/F", "/PID", open(beacon_file).read().strip()], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
print(open(log).read() if os.path.exists(log) else "no log")
