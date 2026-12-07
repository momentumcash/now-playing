---
description: Set up background clips or change the fallback gradient
argument-hint: [e.g. "use the videos in ~/Movies/loops" or "make the gradient green"]
---
Background change: $ARGUMENTS

Read CLAUDE.md. Clips are any video files in `app/bg/` (git-ignored; only footage I have the rights to). If I point at a folder, copy the clips in (convert with ffmpeg to small 1080p mp4 only if it's installed and I agree). The gradient with no clips is `body.no-clips #bg` at the end of `app/style.css`. Run `python3 tools/selftest.py` and tell me to refresh.
