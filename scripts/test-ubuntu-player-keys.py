"""Exercise keyboard playback in the Ubuntu desktop session with a disposable library."""
import argparse
from collections import deque
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time

import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi, GLib


def wait_for(read, description):
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        try:
            result = read()
            if result:
                return result
        except GLib.Error:
            pass
        time.sleep(0.1)
    raise RuntimeError(f"Timed out waiting for {description}")


def children(node):
    return (node.get_child_at_index(i) for i in range(node.get_child_count()))


def find_control(app, name):
    pending = deque([app])
    while pending:
        node = pending.popleft()
        if node.get_name() == name:
            return node
        pending.extend(child for child in children(node) if child)


def exercise(player):
    desktop = Atspi.get_desktop(0)
    app = wait_for(lambda: next((app for app in children(desktop)
                                 if app and app.get_process_id() == player.pid), None), "player window")

    def visible_window():
        result = subprocess.run(["xdotool", "search", "--all", "--onlyvisible", "--pid",
                                 str(player.pid), "--name", "^Orphetune$"], capture_output=True, text=True)
        return next(iter(result.stdout.splitlines()), None)

    window = wait_for(visible_window, "visible test window")

    def control(name):
        return wait_for(lambda: find_control(app, name), name)

    def key(keysym):
        active = subprocess.run(["xdotool", "getactivewindow"], capture_output=True, text=True)
        if active.stdout.strip() != window:
            raise RuntimeError("Test player lost keyboard focus")
        subprocess.run(["xdotool", "key", keysym], check=True)

    def focus(name):
        node = control(name)
        assert node.grab_focus(), name
        wait_for(lambda: node.get_state_set().contains(Atspi.StateType.FOCUSED), name + " focus")
        return node

    def expect_value(node, value):
        wait_for(lambda: node.get_current_value() == value, f"{node.get_name()} = {value}")

    subprocess.run(["xdotool", "windowactivate", "--sync", window], check=True, timeout=5)
    volume = focus("Volume")
    key("Tab")
    queue = control("Open queue")
    wait_for(lambda: queue.get_state_set().contains(Atspi.StateType.FOCUSED), "Tab to queue")
    key("shift+Tab")
    wait_for(lambda: volume.get_state_set().contains(Atspi.StateType.FOCUSED), "Shift+Tab to volume")
    for keysym, value in [("Home", 0), ("Right", 5), ("Prior", 15), ("End", 100), ("Home", 0)]:
        key(keysym)
        expect_value(volume, value)

    focus("Play")
    key("Return")
    control("Pause")
    position = control("Playback position")
    wait_for(lambda: position.get_current_value() >= 1, "playback to advance")
    key("space")
    control("Play")
    paused = position.get_current_value()
    time.sleep(1.25)
    assert position.get_current_value() == paused, "paused position changed"

    focus("Playback position")
    key("Home")
    expect_value(position, 0)
    key("Right")
    step = wait_for(lambda: position.get_current_value(), "forward seek")
    key("Prior")
    expect_value(position, step * 3)
    key("Left")
    expect_value(position, step * 2)
    key("Home")
    expect_value(position, 0)
    print(f"Keyboard playback, pause, volume and {step:g}-second seeking passed.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("executable", type=Path)
    binary = parser.parse_args().executable.resolve(strict=True)
    with tempfile.TemporaryDirectory(prefix="orphetune-keys-") as directory:
        root = Path(directory)
        music = root / "music"
        music.mkdir()
        subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i",
                        "anullsrc=r=44100:cl=mono", "-t", "90", str(music / "Keyboard.mp3")], check=True)
        config = root / "config/com.orphetune.app"
        config.mkdir(parents=True)
        (config / "library-grant.json").write_text(json.dumps([str(music)]))
        env = os.environ | {f"XDG_{k}_HOME": str(root / k.lower()) for k in ("CONFIG", "DATA", "CACHE")}
        player = subprocess.Popen([binary], env=env | {"GDK_BACKEND": "x11"})
        try:
            exercise(player)
        finally:
            player.terminate()
            player.wait(timeout=10)


if __name__ == "__main__":
    main()
