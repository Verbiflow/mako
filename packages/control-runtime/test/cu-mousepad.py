"""Independent X server ownership and GTK text checks for the disposable desktop."""
import json
import os
from pathlib import Path
import subprocess
import sys
from time import monotonic, sleep

if not (Path("/.dockerenv").exists() and os.listdir("/sys/class/net") == ["lo"]
        and Path.cwd() == Path("/work") and os.environ.get("GDK_BACKEND") == "x11"):
    raise SystemExit("Run cu-mousepad.sh")

import gi
gi.require_version("Atspi", "2.0")
from gi.repository import Atspi
from Xlib import X, display
from Xlib.ext import res

server = display.Display()
root = server.screen().root


def prop(window, name):
    value = window.get_full_property(server.intern_atom(name), X.AnyPropertyType)
    return value.value if value else []


def children(node):
    for i in range(node.get_child_count()):
        child = node.get_child_at_index(i)
        if child and child.get_state_set().contains(Atspi.StateType.SHOWING):
            yield child
            yield from children(child)


def until(check):
    deadline = monotonic() + 10
    while monotonic() < deadline:
        if result := check():
            return result
        sleep(.02)
    raise TimeoutError(check)


def launch(name, seed):
    path = Path.home() / name
    path.touch()
    proc = subprocess.Popen(["mousepad", "--disable-server", str(path)], stdout=sys.stderr)
    apps.append(proc)

    def locate():
        assert proc.poll() is None
        desktop = Atspi.get_desktop(0)
        for i in range(desktop.get_child_count()):
            app = desktop.get_child_at_index(i)
            if app and app.get_process_id() == proc.pid and app.get_child_count():
                win = app.get_child_at_index(0)
                if win and win.get_state_set().contains(Atspi.StateType.ACTIVE):
                    fields = [n for n in children(win) if n.get_role_name() == "text"]
                    if len(fields) == 1 and fields[0].get_state_set().contains(Atspi.StateType.FOCUSED):
                        return win, fields[0]

    win, field = until(locate)
    assert field.get_text(0, -1) == ""
    assert field.set_text_contents(seed)
    assert field.set_caret_offset(len(seed))
    until(lambda: win.get_name().startswith("*") and name in win.get_name())
    xid, = prop(root, "_NET_ACTIVE_WINDOW")
    return dict(pid=proc.pid, window_id=xid, title=win.get_name()), win, field


def inspect(app):
    identity, win, field = app
    pid = identity["pid"]
    assert win.get_process_id() == field.get_process_id() == pid
    assert win.get_name() == identity["title"]
    owned = []
    for xid in prop(root, "_NET_CLIENT_LIST"):
        window = server.create_resource_object("window", xid)
        if list(prop(window, "_NET_WM_PID")) == [pid]:
            owned.append(xid)
            assert prop(window, "_NET_WM_NAME").decode() == identity["title"]
            client, = server.res_query_client_ids([dict(client=xid, mask=res.LocalClientPIDMask)]).ids
            assert list(client.value) == [pid]
    assert owned == [identity["window_id"]]
    return field.get_text(0, -1)


def state():
    assert all(proc.poll() is None for proc in apps)
    assert list(prop(root, "_NET_ACTIVE_WINDOW")) == [target[0]["window_id"]]
    return dict(text=inspect(target), untouched=inspect(decoy))


apps = []
try:
    until(lambda: prop(root, "_NET_SUPPORTING_WM_CHECK"))
    decoy = launch("decoy.txt", "untouched")
    target = launch("target.txt", "Control ")
    print(json.dumps(dict(target=target[0], decoy=decoy[0], **state())), flush=True)
    for index, line in enumerate(sys.stdin):
        if os.environ.get("CAPTURE") == "yes":
            subprocess.run(["scrot", "-o", f"/work/frames/{index:02}.png"], check=True)
        if line == "proof\n":
            subprocess.run(["scrot", "-o", "/work/proof.png"], check=True)
        print(json.dumps(state()), flush=True)
finally:
    for proc in apps:
        proc.kill()
        proc.wait()
