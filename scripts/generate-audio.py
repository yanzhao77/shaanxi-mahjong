from array import array
import ctypes
import argparse
import math
from pathlib import Path
import random
import wave


ROOT = Path(__file__).resolve().parents[1] / "assets" / "audio"
EFFECTS = {
    "deal": (0.24, 264, 0.12),
    "draw": (0.09, 470, 0.16),
    "discard": (0.14, 207, 0.35),
    "pung": (0.20, 311, 0.24),
    "kong": (0.28, 182, 0.29),
    "win": (0.37, 442, 0.21),
    "rob-kong": (0.31, 308, 0.24),
    "self-draw": (0.39, 518, 0.24),
    "tie": (0.22, 149, 0.17),
    "clock": (0.08, 637, 0.11),
}


def write_wave(path, rate, pcm):
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as output:
        output.setparams((1, 2, rate, 0, "NONE", "not compressed"))
        output.writeframes(pcm)


def effects():
    rng = random.Random(2026)
    rate = 16000
    for name, (duration, base, volume) in EFFECTS.items():
        samples = array("h")
        for i in range(round(duration * rate)):
            t = i / rate
            phase = math.tau * base * t
            strike = math.sin(phase + 0.4 * math.sin(phase * 3.1)) + 0.22 * math.sin(phase * 2.51)
            if name == "deal":
                tap = t % 0.046
                strike *= (1.0 - math.exp(-tap * 430)) * math.exp(-tap * 90)
            noise = rng.uniform(-1, 1) * math.exp(-t * 94) * 0.52
            envelope = min(1, i / 25) * math.exp(-t * 5 / duration)
            samples.append(round((strike + noise) * envelope * volume * 22000))
        write_wave(ROOT / "fx" / f"{name}.wav", rate, samples.tobytes())


def narration():
    import espeakng_loader

    lib = espeakng_loader.load_library()
    if not lib:
        raise RuntimeError("eSpeak NG library is unavailable")
    lib.espeak_Initialize.argtypes = (ctypes.c_int, ctypes.c_int, ctypes.c_char_p, ctypes.c_int)
    lib.espeak_SetVoiceByName.argtypes = (ctypes.c_char_p,)
    lib.espeak_SetParameter.argtypes = (ctypes.c_int, ctypes.c_int, ctypes.c_int)
    lib.espeak_Synth.argtypes = (
        ctypes.c_void_p, ctypes.c_size_t, ctypes.c_uint, ctypes.c_int, ctypes.c_uint, ctypes.c_uint,
        ctypes.c_void_p, ctypes.c_void_p,
    )
    rate = lib.espeak_Initialize(2, 0, str(Path(espeakng_loader.get_data_path()).parent).encode(), 0x8000)
    if rate < 0 or lib.espeak_SetVoiceByName(b"cmn"):
        raise RuntimeError("eSpeak NG Mandarin voice is unavailable")
    lib.espeak_SetParameter(1, 158, 0)
    pcm = bytearray()
    callback_type = ctypes.CFUNCTYPE(ctypes.c_int, ctypes.POINTER(ctypes.c_short), ctypes.c_int, ctypes.c_void_p)

    @callback_type
    def collect(buffer, count, _events):
        if buffer and count:
            pcm.extend(ctypes.string_at(buffer, count * 2))
        return 0

    lib.espeak_SetSynthCallback(collect)
    tiles = [(f"tile-{i}", rank + suit) for i, (suit, rank) in enumerate(
        (suit, rank) for suit in "万饼条" for rank in "一二三四五六七八九"
    )]
    for name, text in [*tiles, ("pung", "碰"), ("kong", "杠"), ("win", "胡")]:
        pcm.clear()
        value = ctypes.create_string_buffer(text.encode())
        if lib.espeak_Synth(value, len(value), 0, 1, 0, 1, None, None) or not pcm:
            raise RuntimeError(f"Could not generate {name}")
        write_wave(ROOT / "voice-cn" / f"{name}.wav", rate, pcm)
    lib.espeak_Terminate()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--effects-only", action="store_true")
    arguments = parser.parse_args()
    effects()
    if not arguments.effects_only:
        narration()
