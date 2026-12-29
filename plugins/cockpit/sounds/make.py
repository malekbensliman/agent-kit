# /// script
# requires-python = ">=3.11"
# ///
"""Make the cockpit's three chimes from sine tones: no samples from elsewhere.

    uv run --script sounds/make.py

decision: two notes up (Claude needs your input). error: two notes down.
done: a rising major arpeggio. Soft attack, bell-like decay, 22.05 kHz mono.
"""

import math
import struct
import wave
from pathlib import Path

RATE = 22_050
HERE = Path(__file__).resolve().parent

# Notes as (frequency in Hz, start in seconds).
CHIMES = {
    "decision": [(659.25, 0.0), (880.00, 0.11)],  # E5, A5
    "error": [(440.00, 0.0), (329.63, 0.13)],  # A4, E4
    "done": [(523.25, 0.0), (659.25, 0.09), (783.99, 0.18)],  # C5, E5, G5
}
LENGTH = 0.6  # seconds per file
VOLUME = 0.32


def note(t: float, freq: float) -> float:
    """A bell-ish tone at time t after its start: fundamental plus a soft
    second harmonic, a 6 ms attack and an exponential decay."""
    if t < 0:
        return 0.0
    attack = min(1.0, t / 0.006)
    decay = math.exp(-t * 7.0)
    tone = math.sin(2 * math.pi * freq * t) + 0.22 * math.sin(4 * math.pi * freq * t)
    return attack * decay * tone


def render(notes: list[tuple[float, float]]) -> bytes:
    frames = bytearray()
    for i in range(int(RATE * LENGTH)):
        t = i / RATE
        value = sum(note(t - start, freq) for freq, start in notes) / len(notes)
        # A short fade at the very end so the file never ends on a click.
        tail = min(1.0, (LENGTH - t) / 0.02)
        sample = max(-1.0, min(1.0, value * VOLUME * 2 * tail))
        frames += struct.pack("<h", int(sample * 32_767))
    return bytes(frames)


def main() -> None:
    for name, notes in CHIMES.items():
        with wave.open(str(HERE / f"{name}.wav"), "wb") as out:
            out.setnchannels(1)
            out.setsampwidth(2)
            out.setframerate(RATE)
            out.writeframes(render(notes))
        print(f"wrote sounds/{name}.wav")


if __name__ == "__main__":
    main()
