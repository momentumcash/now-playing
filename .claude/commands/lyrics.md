---
description: Change the lyrics screen (fonts, size, stage lights, animation)
argument-hint: [e.g. "one font for every song, smaller, no light beams"]
---
Change the lyrics screen: $ARGUMENTS

Read CLAUDE.md. Lyrics styling is `/* ---- lyrics */` and the `body[data-lfont=...]` rules in `app/style.css`; the per-song font pick is `LFONTS` in `app/app.js` (`// ---- lyrics`). Preview without sound at `http://localhost:8893/?demo=lyrics` (add `&song=<title>` or `&line=N`). Run `python3 tools/selftest.py` and tell me what to refresh.
