"""試作: 転送口が待ち受けている番号を、他のprocessが取れるかを試す。"""
import socket
import sys

port = int(sys.argv[1])
for name, reuse in (("reuseaddr", True), ("plain", False)):
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    if reuse:
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        s.bind(("127.0.0.1", port))
        s.listen(1)
        print(f"{name}=taken")
    except OSError as error:
        print(f"{name}=refused ({error.winerror if hasattr(error, 'winerror') else error.errno})")
    finally:
        s.close()
