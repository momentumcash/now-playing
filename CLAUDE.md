# Now Playing: guide for Claude Code

A full-screen YouTube Music player that runs locally: `server.py` (Python stdlib) serves `app/` (vanilla HTML/CSS/JS, no build step). The person you're helping wants to customise it. Most are not programmers: make the change, show it, explain in one or two plain sentences.

## How to work here
1. Find the right spot with the map below (search the section header, e.g. `// ---- clock`).
2. Make the smallest change that does what they asked. Keep the existing look unless they ask for a new one.
3. Run `python3 tools/selftest.py`. It must end with `ALL GOOD`.
4. Tell them to refresh the browser (Cmd/Ctrl+Shift+R). Changes to `server.py` need a restart: Ctrl+C in its terminal, then start it again.

## Map
| Want to change | Where |
|---|---|
| Colours, accent, glass, easing | `app/style.css`, the `:root` block at the top (`--red`, `--cyan`, `--acc`, `--ink`, `--dim`, `--ui`, `--tall`) |
| The big clock | JS `// ---- clock` in `app/app.js`; CSS `/* ---- clock */` (font is `"NP Clock"`) |
| Background clips / gradient | `app/bg/` (drop video files); JS `// ---- background`; gradient = `body.no-clips #bg` at the end of `style.css` |
| Side panel ("Continue Playing") | JS `// ---- continue playing panel`; CSS `/* ---- continue playing */` |
| 3D cover flow | JS `// ---- cover flow`; CSS `/* ---- cover flow */` |
| Player bar, buttons | `app/index.html` (the `.bar` markup) + JS `// ---- transport` |
| Lyrics look (fonts, stage lights, sizes) | CSS `/* ---- lyrics */` and the `body[data-lfont=...]` rules; JS `// ---- lyrics` (`LFONTS` picks a face per song) |
| Song colour theming | JS `// ---- song colour` (`artColor`, `setTheme`) |
| Search box | JS `// ---- search palette` |
| Keyboard shortcuts | JS `// ---- keyboard + misc` |
| Startup / first-run songs | JS `// ---- boot` |
| Search, lyrics, art APIs | `server.py` sections `# ---- search`, `# ---- lyrics`, `# ---- state`, `# ---- http` |

Layout is a fixed 1920x1080 stage scaled to the window (`// ---- stage scale`), so size things in px at 1080p.

## Rules
- **Fonts:** only fonts with a free licence (Google Fonts OFL/Apache). Put the file in `app/fonts/`, add an `@font-face` at the top of `style.css`, and add its notice to `app/fonts/NOTICES.txt`. Never add system or paid fonts (SF Pro, Helvetica, Futura...).
- **Stay stdlib:** no pip packages, no npm, no build tools. yt-dlp and ffmpeg stay optional: anything that uses them must work when they're missing.
- **Cross-platform:** `os.path.join`, `encoding="utf-8"` on every text file open, no shell-only commands. It has to run on macOS, Windows and Linux.
- **Safety stays on:** keep the Host/Origin checks, the path checks in `translate_path` and `_range`, the art host allowlist and `validate_state`. The self-test checks them.
- **Their stuff stays private:** `data/` and `app/bg/` media are git-ignored. Never commit them, and never hardcode a personal path, name or key.
- **Assets:** only footage, images and fonts they have the rights to.
- **Test hooks** (no YouTube, no sound): `?demo=home`, `?demo=lyrics` (`&line=N`), `?demo=instrumental`, `&song=<title>`, `&toast=1`.
