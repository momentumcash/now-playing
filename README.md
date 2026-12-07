# Now Playing

A full-screen music player for your desktop. Search any song on YouTube Music, and it plays with a giant clock, a 3D cover flow, live synced lyrics and the colours of the album art.

Runs on **macOS, Windows and Linux**. No accounts, no API keys, no build step. Just Python and a browser.

## Start it

You need **Python 3.9 or newer** ([python.org](https://www.python.org/downloads/)).

| System | How |
|---|---|
| macOS | Double-click `start.command` (first time: right-click → Open) |
| Windows | Double-click `start.bat` |
| Linux | Run `./start.sh` |
| Any | `python3 server.py` (Windows: `py -3 server.py`) |

Your browser opens at `http://localhost:8893`. Pick a song, then click or press any key to start it (browsers only allow sound after you interact). If 8893 is busy it tries the next 19 ports and prints the one it used. Starting it again while it runs just reopens the browser.

Options: `python3 server.py --port 9000` · `python3 server.py --no-browser`

## Use it

| Key | Does |
|---|---|
| `/` or `Cmd/Ctrl+K` | Search |
| `Space` | Play / pause |
| `←` `→` | Move through the cover flow |
| `Enter` | Play the song in the middle |
| `Shift + ←/→` | Seek 5 s |
| `L` | Lyrics on / off |
| `F` | Full screen |
| `Esc` | Close search or the queue |

## Make it yours

- **Background clips:** drop your own videos (`.mp4`, `.webm`, `.mov`) into `app/bg/`. They play muted behind everything and crossfade. With no clips, you get an animated gradient instead.
- **Your songs:** copy `data.example.my-liked.json` to `data/my-liked.json` and list your songs (newest first). They show up in the side panel and the cover flow. With no list, it starts from a popular song and songs like it (if the search can't reach YouTube, press `/` to search).
- **Optional extras:** install [yt-dlp](https://github.com/yt-dlp/yt-dlp) (backup search, and music-video backgrounds) and [ffmpeg](https://ffmpeg.org/) (crops black bars on those videos). Everything else works without them.

## Customise it with Claude Code

This repo is set up for [Claude Code](https://claude.com/claude-code). Open the folder in Claude Code and just say what you want, e.g. *"make the clock 24-hour and gold"* or *"add a shuffle button to the player bar"*. `CLAUDE.md` tells Claude where everything lives and the rules to keep it working.

Ready-made commands:

| Command | Does |
|---|---|
| `/theme warm sunset, softer glass` | Restyles colours, glass and fonts |
| `/clock 24-hour, add seconds` | Changes the clock |
| `/lyrics one font for every song` | Changes the lyrics screen |
| `/background make the gradient green` | Sets up clips or the gradient |
| `/feature a sleep timer button` | Builds a new feature |
| `/check` | Tests everything and fixes what broke |

After any change, `python3 tools/selftest.py` checks the server, the pages and the safety rules.

## How it works

- `server.py` is one Python file using only the standard library. It serves the app and a small local API: song search through YouTube Music's public web search, lyrics from [lrclib.net](https://lrclib.net), and album art cached on disk.
- Playback is the official YouTube embed player, so YouTube's embed rules apply. A few songs refuse to embed, and the app then tries another upload or offers to open the song on YouTube Music.
- Your recent plays, queue and likes are saved only in the `data/` folder on your computer (it's in `.gitignore`). Searches go to YouTube Music and lyric lookups go to LRCLIB, like any web player.
- The server only listens on your own computer (`127.0.0.1`) and only answers pages it served itself.

Not affiliated with YouTube or Google. Search uses public web endpoints that can change without notice.

## Credits

Fonts: Oswald, Nunito, Anton, Alfa Slab One, Archivo Black, Jost, Cabin Sketch and Bebas Neue (SIL Open Font License), Permanent Marker (Apache 2.0). Notices: `app/fonts/NOTICES.txt`.

MIT licensed. See `LICENSE`.
