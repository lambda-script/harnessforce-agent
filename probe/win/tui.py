"""試作: CodexのTUIをConPTYの上で起動し、promptを1回送り、応答を待ってから端末ごと閉じる。"""
import re
import sys
import threading
import time

from winpty import PtyProcess

cwd, prompt, marker = sys.argv[1], sys.argv[2], sys.argv[3]
process = PtyProcess.spawn(sys.argv[4:], cwd=cwd, dimensions=(40, 140))
screen = []


def read():
    while True:
        try:
            screen.append(process.read(4096))
        except EOFError:
            return


threading.Thread(target=read, daemon=True).start()
ANSI = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b[=>]")


def text():
    return ANSI.sub("", "".join(screen))


def wait(pattern, seconds):
    until = time.time() + seconds
    while time.time() < until:
        if pattern in text():
            return True
        time.sleep(0.2)
    print(f"tui: {pattern!r} did not appear; screen tail: {text()[-1500:]!r}", file=sys.stderr, flush=True)
    return False


if not wait("Ask Codex", 60):
    process.terminate(force=True)
    sys.exit(2)
process.write(prompt)
time.sleep(1.5)
process.write("\r")
answered = wait(marker, 90)
print(f"tui: answered={answered}", file=sys.stderr, flush=True)
time.sleep(4)
process.terminate(force=True)
print("tui: closed the terminal", file=sys.stderr, flush=True)
sys.exit(0 if answered else 3)
