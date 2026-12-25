"""Stands in for PyAV, which faster-whisper imports to decode audio files.

transcribe.py passes audio it has already decoded, so PyAV is never called,
and its own copy of ffmpeg and the libraries that needs are 150 MB. The image
installs this file as the `av` module instead.
"""


def __getattr__(name):
    if name.startswith("__"):
        raise AttributeError(name)
    raise RuntimeError(
        "PyAV isn't in the transcription image: pass decoded audio to "
        "faster-whisper, not a file (apps/transcribe/av_stub.py)"
    )
