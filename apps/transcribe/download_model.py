"""Downloads a pinned faster-whisper model. The transcription worker runs it
when it starts and the model isn't in its cache yet (apps/api/src/
transcription/model.ts), so the image doesn't carry the model.

    python download_model.py <repo> <revision> <directory>
"""
import os
import sys

# The image sets HF_HUB_OFFLINE=1 so the transcriber never reaches the
# network. This script is the one step that may.
os.environ["HF_HUB_OFFLINE"] = "0"

from huggingface_hub import snapshot_download  # noqa: E402

repo, revision, directory = sys.argv[1:4]
snapshot_download(
    repo_id=repo,
    revision=revision,
    local_dir=directory,
    allow_patterns=["*.json", "*.txt", "model.bin"],
)
print(f"{repo}@{revision} -> {directory}")
