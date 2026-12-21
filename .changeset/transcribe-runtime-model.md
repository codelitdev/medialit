---
"@medialit/api": minor
---

The transcription image no longer contains the Whisper model. The captions worker downloads it on its first start, pinned to a commit, into `/var/lib/medialit/models`, so mount a persistent volume there. The image is about 1.5 GB smaller. Set `TRANSCRIBE_MODEL_DIR` to use a model you provide instead.
