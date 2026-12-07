#!/usr/bin/env python3
"""Self-test for Now Playing. Run after every change:  python3 tools/selftest.py
Starts the server on a spare port (no browser), checks the API, static files and the safety rules, then stops it.
Stdlib only. Network checks (search) are skipped with a note if you're offline. Exit code 0 = all good."""
import json, os, shutil, socket, subprocess, sys, time, urllib.error, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
fails, notes = [], []


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def req(port, path, method="GET", body=None, headers=None):
    h = {"Host": f"localhost:{port}"}
    h.update(headers or {})
    r = urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=body, method=method, headers=h)
    try:
        with urllib.request.urlopen(r, timeout=20) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()
    except Exception as e:
        return 0, str(e).encode()


def check(name, ok):
    print(("PASS " if ok else "FAIL ") + name)
    if not ok:
        fails.append(name)


def main():
    # syntax first
    r = subprocess.run([sys.executable, "-m", "py_compile", os.path.join(ROOT, "server.py")], capture_output=True, text=True)
    check("server.py compiles", r.returncode == 0)
    node = shutil.which("node")
    if node:
        js = os.path.join(ROOT, "app", "app.js")
        r = subprocess.run([node, "-e", "new Function(require('fs').readFileSync(process.argv[1],'utf8'))", js], capture_output=True, text=True)
        check("app.js parses", r.returncode == 0)
    else:
        notes.append("node not installed: app.js syntax not checked (open the app and look at the browser console)")

    port = free_port()
    p = subprocess.Popen([sys.executable, os.path.join(ROOT, "server.py"), "--port", str(port), "--no-browser"],
                         cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    try:
        for _ in range(40):
            code, body = req(port, "/api/health")
            if code == 200:
                break
            time.sleep(0.25)
        check("server starts and answers /api/health", code == 200 and b"now-playing" in body)
        code, body = req(port, "/")
        check("index page loads", code == 200 and b"<html" in body.lower())
        for f in ("/app.js", "/style.css"):
            check(f + " served", req(port, f)[0] == 200)
        code, body = req(port, "/api/bg")
        check("/api/bg lists clips", code == 200 and "clips" in json.loads(body or b"{}"))
        code, body = req(port, "/api/library")
        check("/api/library answers", code == 200)
        # safety rules (don't loosen these)
        check("foreign Host header refused", req(port, "/api/health", headers={"Host": "evil.example"})[0] == 403)
        check("path traversal blocked", req(port, "/bg/..%2F..%2Fserver.py", headers={"Range": "bytes=0-9"})[0] == 404)
        check("cross-site POST refused", req(port, "/api/state", "POST", b"{}", {"Origin": "http://evil.example", "Content-Type": "application/json"})[0] == 403)
        check("non-JSON POST refused", req(port, "/api/state", "POST", b"{}", {"Content-Type": "text/plain"})[0] == 415)
        check("art proxy only fetches album-art hosts", req(port, "/api/art?u=https%3A%2F%2Fexample.com%2Fa.png")[0] != 200)
        # network (optional)
        code, body = req(port, "/api/search?q=blinding%20lights")
        if code == 200 and json.loads(body or b"{}").get("results"):
            check("search returns songs", True)
        else:
            notes.append(f"search didn't return results (offline or YouTube changed?): HTTP {code}")
    finally:
        p.terminate()
        try:
            p.wait(5)
        except Exception:
            p.kill()
    for n in notes:
        print("NOTE " + n)
    print(f"\n{'ALL GOOD' if not fails else str(len(fails)) + ' FAILED'}")
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
