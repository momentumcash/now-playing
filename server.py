#!/usr/bin/env python3
"""Now Playing: local server. Serves app/ on 127.0.0.1:8893 plus a tiny JSON API.

Library = your own song list (data/my-liked.json, optional) resolved to ids in data/library.json.
Search = YouTube Music only (music.youtube.com song search; yt-dlp music URL as fallback).
Lyrics = lrclib.net, called from here only. State = data/state.json.
Python 3.9+ stdlib only. yt-dlp is optional (used as a search fallback if installed).
"""
import argparse
import json
import mimetypes
import os
import re
import shutil
import subprocess
import webbrowser
import threading
import time
import urllib.parse
import urllib.request
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler

ROOT = os.path.dirname(os.path.abspath(__file__))
APP = os.path.join(ROOT, "app")
DATA = os.path.join(ROOT, "data")
CACHE_FILE = os.path.join(DATA, "cache.json")
STATE_FILE = os.path.join(DATA, "state.json")
PORT = int(os.environ.get("PORT", "8893"))
UA = "NowPlaying/1.0 (local app)"
BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
YTDLP = shutil.which("yt-dlp")  # optional
HOME_ID = __import__("hashlib").sha1(ROOT.encode("utf-8", "replace")).hexdigest()[:12]   # which folder this is, without the path
BG_DIR = os.path.join(APP, "bg")
BG_EXT = (".mp4", ".webm", ".mov", ".m4v")

os.makedirs(DATA, exist_ok=True)
_lock = threading.Lock()
_search_slots = threading.Semaphore(2)  # at most 2 concurrent searches


def _load(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default


def _save(path, obj):
    tmp = "%s.%d.%d.tmp" % (path, os.getpid(), threading.get_ident())
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f)
    os.replace(tmp, path)


CACHE = _load(CACHE_FILE, {"search": {}, "lyrics": {}})
CACHE.setdefault("search", {})
CACHE.setdefault("lyrics", {})
CACHE.setdefault("mv", {})
CACHE.setdefault("sim", {})


def cache_put(kind, key, val):
    with _lock:
        CACHE[kind][key] = {"t": time.time(), "v": val}
        # keep the file small
        if len(CACHE[kind]) > 400:
            for k in sorted(CACHE[kind], key=lambda k: CACHE[kind][k]["t"])[:100]:
                CACHE[kind].pop(k, None)
        _save(CACHE_FILE, CACHE)


def cache_get(kind, key, max_age):
    e = CACHE[kind].get(key)
    if e and time.time() - e["t"] < max_age:
        return e["v"]
    return None


# ---------------------------------------------------------------- search

def _dur_secs(s):
    try:
        parts = [int(p) for p in s.split(":")]
    except Exception:
        return 0
    n = 0
    for p in parts:
        n = n * 60 + p
    return n


def _walk(o, key):
    if isinstance(o, dict):
        if key in o:
            yield o[key]
        for v in o.values():
            yield from _walk(v, key)
    elif isinstance(o, list):
        for v in o:
            yield from _walk(v, key)


def search_music_api(q, timeout=15):
    """YouTube Music song search (same endpoint music.youtube.com uses, no key)."""
    body = {
        "context": {"client": {"clientName": "WEB_REMIX", "clientVersion": "1.20241127.01.00", "hl": "en", "gl": "US"}},
        "query": q,
        "params": "EgWKAQIIAWoQEAMQBBAJEAoQBRAREBAQFQ%3D%3D",  # songs filter
    }
    req = urllib.request.Request(
        "https://music.youtube.com/youtubei/v1/search?prettyPrint=false",
        data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json", "User-Agent": BROWSER_UA,
                 "Origin": "https://music.youtube.com", "Referer": "https://music.youtube.com/"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        d = json.load(r)
    out, seen = [], set()
    for r in _walk(d, "musicResponsiveListItemRenderer"):
        vid = (r.get("playlistItemData") or {}).get("videoId")
        if not vid or vid in seen:
            continue
        cols = []
        for c in r.get("flexColumns", []):
            runs = c.get("musicResponsiveListItemFlexColumnRenderer", {}).get("text", {}).get("runs", [])
            cols.append(runs)
        title = "".join(x.get("text", "") for x in cols[0]) if cols else ""
        meta = [x.get("text", "") for x in (cols[1] if len(cols) > 1 else [])]
        parts = [p.strip() for p in "".join(meta).split("•")]
        parts = [p for p in parts if p]
        artist = parts[0] if parts else ""
        duration = 0
        album = ""
        if parts and re.match(r"^\d+:\d{2}(:\d{2})?$", parts[-1]):
            duration = _dur_secs(parts[-1])
            parts = parts[:-1]
        if len(parts) >= 2:
            album = parts[1]
        thumbs = r.get("thumbnail", {}).get("musicThumbnailRenderer", {}).get("thumbnail", {}).get("thumbnails", [])
        art = thumbs[-1]["url"] if thumbs else ""
        if art:
            art = re.sub(r"=w\d+-h\d+[^/]*$", "=w544-h544-l90-rj", art)
        seen.add(vid)
        out.append({"id": vid, "title": title, "artist": artist, "album": album,
                    "duration": duration, "thumb": art or f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
                    "square": bool(art)})
        if len(out) >= 12:
            break
    return out


def similar_songs(vid, timeout=15):
    """Songs like this one: YouTube Music's own radio for the video (RDAMVM<id>), same no-key endpoint as search."""
    hit = cache_get("sim", vid, 3 * 86400)
    if isinstance(hit, list):
        return hit
    body = {"context": {"client": {"clientName": "WEB_REMIX", "clientVersion": "1.20241127.01.00", "hl": "en", "gl": "US"}},
            "videoId": vid, "playlistId": "RDAMVM" + vid, "isAudioOnly": True}
    req = urllib.request.Request("https://music.youtube.com/youtubei/v1/next?prettyPrint=false",
                                 data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json", "User-Agent": BROWSER_UA,
                                          "Origin": "https://music.youtube.com", "Referer": "https://music.youtube.com/"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        d = json.load(r)
    out, seen = [], {vid}
    for r in _walk(d, "playlistPanelVideoRenderer"):
        v = r.get("videoId")
        if not v or v in seen:
            continue
        title = "".join(x.get("text", "") for x in (r.get("title") or {}).get("runs", []))
        by = [p.strip() for p in "".join(x.get("text", "") for x in (r.get("longBylineText") or {}).get("runs", [])).split("•")]
        by = [p for p in by if p]
        artist = by[0] if by else ""
        album = by[1] if len(by) > 1 and not re.match(r"^\d{4}$", by[1]) else ""
        dur = _dur_secs("".join(x.get("text", "") for x in (r.get("lengthText") or {}).get("runs", [])) or "0:00")
        th = (r.get("thumbnail") or {}).get("thumbnails", [])
        art = th[-1]["url"] if th else ""
        sq = "googleusercontent" in art or "ggpht" in art
        if sq:
            art = re.sub(r"=w\d+-h\d+[^/]*$", "=w544-h544-l90-rj", art)
        seen.add(v)
        out.append({"id": v, "title": title, "artist": artist, "album": album, "duration": dur,
                    "thumb": art or f"https://i.ytimg.com/vi/{v}/hqdefault.jpg", "square": sq})
        if len(out) >= 14:
            break
    if out:
        cache_put("sim", vid, out)
    return out


class SearchFailed(Exception):
    pass


class SearchBusy(Exception):
    pass


SEARCH_DEADLINE = 15.0


def search_ytdlp(q, timeout=15):
    if not YTDLP:
        raise SearchFailed("yt-dlp not installed")
    url = "https://music.youtube.com/search?q=" + urllib.parse.quote(q) + "#songs"
    p = subprocess.run([YTDLP or "yt-dlp", "--ignore-config", "--no-update", "--encoding", "utf-8", "--flat-playlist", "--skip-download",
                        "-J", "--playlist-end", "12", "--", url],
                       capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout)
    if p.returncode != 0:  # a failed run is a failed search, not "no matches"
        raise SearchFailed(f"yt-dlp exited {p.returncode}: {(p.stderr or '').strip()[-200:]}")
    try:
        d = json.loads(p.stdout or "")
    except ValueError:
        raise SearchFailed("yt-dlp returned no JSON")
    out = []
    for e in d.get("entries") or []:
        vid = e.get("id")
        if not vid:
            continue
        arts = e.get("artists") or ([e["artist"]] if e.get("artist") else [])
        thumbs = e.get("thumbnails") or []
        out.append({"id": vid, "title": e.get("title") or "", "artist": ", ".join(arts) or e.get("channel") or "",
                    "album": e.get("album") or "", "duration": int(e.get("duration") or 0),
                    "thumb": (thumbs[-1].get("url") if thumbs else "") or f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
                    "square": False})
    return out


def search(q, wait=False):
    """At most 2 searches run at once. Requests that arrive when both slots are busy get SearchBusy (503)
    unless wait=True (the background library resolve). One 15 s deadline covers primary + fallback."""
    q = q.strip()
    if not q:
        return []
    key = q.lower()
    hit = cache_get("search", key, 6 * 3600)
    if hit is not None:
        return hit
    if not _search_slots.acquire(blocking=wait):
        raise SearchBusy("search busy")
    try:
        deadline = time.monotonic() + SEARCH_DEADLINE
        res, primary_ok = [], False
        try:
            res = search_music_api(q, timeout=max(1.0, deadline - time.monotonic()))
            primary_ok = True
        except Exception as e:
            print("music api search failed:", e, flush=True)
        if not res:
            left = deadline - time.monotonic()
            if left <= 0.5:
                if primary_ok:
                    return []
                raise subprocess.TimeoutExpired("search", SEARCH_DEADLINE)
            try:
                res = search_ytdlp(q, timeout=left)
            except (SearchFailed, subprocess.TimeoutExpired):
                if primary_ok:  # primary answered "no matches"; the fallback failing doesn't change that
                    return []
                raise
    finally:
        _search_slots.release()
    if res:
        cache_put("search", key, res)
    return res


# ---------------------------------------------------------------- music video (background)
_mv_slots = threading.Semaphore(2)


def mv_fill(vid):
    """How much to zoom the video so its own black bars go off screen: grab 4 s at 144p, run cropdetect."""
    import tempfile
    if not (YTDLP and shutil.which("ffmpeg") and shutil.which("ffprobe")):
        return 1.0
    d = tempfile.mkdtemp(prefix="np-mv-")
    try:
        subprocess.run([YTDLP or "yt-dlp", "--ignore-config", "--no-update", "--encoding", "utf-8", "-q", "-f",
                        "worstvideo[height>=144][ext=mp4]/worstvideo/worst", "--download-sections", "*40-44",
                        "-o", os.path.join(d, "t.%(ext)s"), "--", vid], capture_output=True, timeout=40)
        fs = [os.path.join(d, f) for f in os.listdir(d)]
        if not fs:
            return 1.0
        pr = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v", "-show_entries", "stream=width,height",
                             "-of", "csv=p=0", fs[0]], capture_output=True, text=True, timeout=15)
        W, H = [int(x) for x in pr.stdout.strip().split(",")[:2]]
        cd = subprocess.run(["ffmpeg", "-hide_banner", "-i", fs[0], "-vf", "cropdetect=limit=24:round=2:reset=0",
                             "-f", "null", "-"], capture_output=True, text=True, timeout=30)
        m = re.findall(r"crop=(\d+):(\d+):", cd.stderr)
        if not m:
            return 1.0
        w, h = int(m[-1][0]), int(m[-1][1])
        # still-picture check: if the frame never changes over the sample, it's an art card, not a music video
        fz = subprocess.run(["ffmpeg", "-hide_banner", "-i", fs[0], "-vf", "freezedetect=n=0.003:d=3", "-f", "null", "-"],
                            capture_output=True, text=True, timeout=30)
        if "freeze_start" in fz.stderr and "freeze_end" not in fz.stderr.split("freeze_start")[-1]:
            return None
        # the picture is drawn into a 16:9 frame; zoom until the smaller side fills it
        k = max(W / max(w, 1), H / max(h, 1))
        return round(min(max(k, 1.0), 1.7), 3)
    except Exception as e:
        print("mv_fill failed:", e, flush=True)
        return 1.0
    finally:
        shutil.rmtree(d, ignore_errors=True)


def music_video(artist, title):
    """The song's official music video {id, fill} (or None). Plays muted behind the app. Cached for a week."""
    if not YTDLP:   # optional: no yt-dlp = no music-video background, the clips play instead
        return None
    a, t = _norm(artist.split(",")[0].split("&")[0]), _norm(title)
    if not t:
        return None
    key = f"{a}|{t}"
    hit = cache_get("mv", key, 7 * 86400)
    if hit == "":
        return None
    if isinstance(hit, dict):
        return hit
    with _mv_slots:
        p = subprocess.run([YTDLP or "yt-dlp", "--ignore-config", "--no-update", "--encoding", "utf-8", "--flat-playlist", "-J", "--",
                            f"ytsearch8:{artist.split(',')[0]} {title} official music video"],
                           capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=20)
    if p.returncode != 0:
        return None  # not cached: try again next time
    try:
        ents = json.loads(p.stdout or "{}").get("entries") or []
    except ValueError:
        return None
    best, bs = None, 0
    for e in ents:
        nt, ch = _norm(e.get("title") or ""), _norm(e.get("channel") or "")
        raw = (e.get("title") or "").lower()
        if t not in nt or not e.get("id"):
            continue
        # no auto-generated Topic uploads
        # (static album art), and the song's own artist must be in the title or channel (kills fan re-uploads).
        if ch.endswith(" topic") or ch == "topic":
            continue
        if a and a not in nt and a.replace(" ", "") not in ch.replace(" ", ""):
            continue
        if re.search(r"lyric|audio|visuali[sz]er|remix|reaction|slowed|sped|8d|cover|live|karaoke|instrumental", raw):
            continue
        sc = 1
        if "official" in raw and "video" in raw: sc += 3
        elif "video" in raw: sc += 1
        if a and (a in ch or ch.replace(" ", "") in (a.replace(" ", "") + "vevo")): sc += 3
        if a and a in nt: sc += 1
        d = e.get("duration") or 0
        if d and (d < 90 or d > 720): sc -= 3
        if sc > bs:
            best, bs = e["id"], sc
    if bs < 4:
        cache_put("mv", key, "")
        return None
    with _mv_slots:
        fill = mv_fill(best)
    if fill is None:  # a still picture, not a video: keep the background clips
        cache_put("mv", key, "")
        return None
    val = {"id": best, "fill": fill}
    cache_put("mv", key, val)
    return val


# ---------------------------------------------------------------- lyrics

def _lrclib(path, params):
    url = "https://lrclib.net" + path + "?" + urllib.parse.urlencode(params)
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=12) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise


def parse_lrc(txt):
    lines = []
    for raw in (txt or "").splitlines():
        stamps = re.findall(r"\[(\d+):(\d+(?:\.\d+)?)\]", raw)
        body = re.sub(r"\[[^\]]*\]", "", raw)
        # enhanced LRC: <mm:ss.xx>word <mm:ss.xx>word ... gives real per-word timing
        words = []
        for m, s_, w in re.findall(r"<(\d+):(\d+(?:\.\d+)?)>([^<]*)", body):
            if w.strip():
                words.append({"t": round(int(m) * 60 + float(s_), 2), "w": w.strip()})
        text = re.sub(r"<[^>]*>", "", body).strip()
        text = re.sub(r"\s+", " ", text)
        for m, s_ in stamps:
            ln = {"t": round(int(m) * 60 + float(s_), 2), "text": text}
            if words and len(stamps) == 1:
                ln["words"] = words
            lines.append(ln)
    lines.sort(key=lambda x: x["t"])
    return lines


def _norm(s):
    s = (s or "").lower()
    s = re.sub(r"\(.*?\)|\[.*?\]", "", s)
    s = re.sub(r"feat\..*|ft\..*", "", s)
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


def _shape(rec):
    if not rec:
        return {"status": "none", "lines": []}
    if rec.get("instrumental"):
        return {"status": "instrumental", "lines": []}
    if rec.get("syncedLyrics"):
        return {"status": "synced", "lines": parse_lrc(rec["syncedLyrics"])}
    if rec.get("plainLyrics"):
        return {"status": "plain", "lines": [], "plain": rec["plainLyrics"]}
    return {"status": "none", "lines": []}


def lyrics(artist, title, album, duration):
    artist1 = (artist or "").split(",")[0].split("&")[0].strip()
    title_clean = re.sub(r"\s*[\(\[].*?(feat|ft|with)\b.*?[\)\]]", "", title or "", flags=re.I).strip()
    key = f"{_norm(artist1)}|{_norm(title_clean)}|{int(duration or 0)}"
    hit = cache_get("lyrics", key, 7 * 86400)
    if hit is not None:
        return hit
    rec = None
    try:
        params = {"artist_name": artist1, "track_name": title_clean}
        if album:
            params["album_name"] = album
        if duration:
            params["duration"] = int(duration)
        rec = _lrclib("/api/get", params)
        if not rec or not (rec.get("syncedLyrics") or rec.get("instrumental")):
            found = _lrclib("/api/search", {"track_name": title_clean, "artist_name": artist1}) or []
            if not found:
                found = _lrclib("/api/search", {"q": f"{artist1} {title_clean}"}) or []
            na, nt = _norm(artist1), _norm(title_clean)

            def matches(r):
                ra, rt = _norm(r.get("artistName")), _norm(r.get("trackName"))
                if not na or na not in ra:
                    return False
                if not nt or not (rt == nt or nt in rt or (rt and rt in nt)):
                    return False
                if duration:
                    if not r.get("duration") or abs(float(r["duration"]) - float(duration)) > 2:
                        return False
                return True

            def rank(r):
                s = 0
                if _norm(r.get("artistName")) == na:
                    s += 2
                if _norm(r.get("trackName")) == nt:
                    s += 2
                if r.get("syncedLyrics"):
                    s += 3
                if duration and r.get("duration"):
                    s -= abs(float(r["duration"]) - float(duration))
                return s
            found = sorted((r for r in found if matches(r)), key=rank, reverse=True)
            if found:
                rec = found[0]
    except Exception as e:
        print("lrclib error:", e, flush=True)
        return {"status": "error", "lines": []}
    res = _shape(rec)
    cache_put("lyrics", key, res)
    return res


# ---------------------------------------------------------------- state

def load_state():
    st = _load(STATE_FILE, {})
    st.setdefault("recent", [])
    st.setdefault("queue", [])
    st.setdefault("last", None)
    st.setdefault("liked", [])
    return st


LIKED_FILE = os.path.join(DATA, "my-liked.json")
LIBRARY_FILE = os.path.join(DATA, "library.json")
LIBRARY = {"status": "loading", "songs": []}


def _first_artist(a):
    return re.split(r",|&| x | feat\.| ft\.", a or "", flags=re.I)[0].strip()


def resolve_one(song):
    """Liked song (no id) -> YouTube Music result with the closest duration."""
    want = _dur_secs(song.get("duration") or "") if isinstance(song.get("duration"), str) else int(song.get("duration") or 0)
    res = search(f"{song.get('title', '')} {_first_artist(song.get('artist', ''))}", wait=True)
    if not res:
        return None
    nt, na = _norm(song.get("title")), _norm(_first_artist(song.get("artist")))

    def score(r):
        s = 0.0
        if _norm(r["title"]) == nt:
            s += 3
        elif nt and (nt in _norm(r["title"]) or _norm(r["title"]) in nt):
            s += 1.5
        if na and na in _norm(r["artist"]):
            s += 2
        if want and r.get("duration"):
            s -= min(abs(r["duration"] - want), 120) / 20.0
        return s
    best = max(res, key=score)
    return {"id": best["id"], "title": song.get("title") or best["title"], "artist": song.get("artist") or best["artist"],
            "album": song.get("album") or best["album"], "duration": want or best["duration"],
            "thumb": best["thumb"], "square": best.get("square", False)}


def build_library():
    liked = _load(LIKED_FILE, {}).get("songs", [])
    old = {(_norm(x["title"]), _norm(x["artist"])): x for x in _load(LIBRARY_FILE, {}).get("songs", [])}
    out = []
    for song in liked:  # file order = newest first
        k = (_norm(song.get("title")), _norm(song.get("artist")))
        item = old.get(k)
        if not item:
            try:
                item = resolve_one(song)
            except Exception as e:
                print("library resolve failed:", song.get("title"), e, flush=True)
        if item:
            out.append(item)
            LIBRARY["songs"] = list(out)
    LIBRARY["songs"] = out
    LIBRARY["status"] = "ready"
    with _lock:
        _save(LIBRARY_FILE, {"songs": out})
    print(f"library ready: {len(out)}/{len(liked)} liked songs resolved", flush=True)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **kw):
        return None


_ART_OPENER = urllib.request.build_opener(_NoRedirect)
ART_DIR = os.path.join(DATA, "art")
ART_HOSTS = {"yt3.googleusercontent.com", "lh3.googleusercontent.com", "i.ytimg.com"}
os.makedirs(ART_DIR, exist_ok=True)


def fetch_art(u):
    """Same-origin, disk-cached album art (avoids the browser's cross-origin image blocking)."""
    pu = urllib.parse.urlparse(u)
    if pu.scheme != "https" or pu.hostname not in ART_HOSTS:
        return None, None
    import hashlib
    fp = os.path.join(ART_DIR, hashlib.sha1(u.encode()).hexdigest() + ".img")
    if os.path.isfile(fp) and os.path.getsize(fp) > 0:
        with open(fp, "rb") as f:
            data = f.read()
    else:
        req = urllib.request.Request(u, headers={"User-Agent": BROWSER_UA})
        with _ART_OPENER.open(req, timeout=10) as r:
            ctype = r.headers.get("Content-Type", "")
            data = r.read(5 * 1024 * 1024)
        if not ctype.startswith("image/"):
            return None, None
        tmp = "%s.%d.tmp" % (fp, threading.get_ident())
        with open(tmp, "wb") as f:
            f.write(data)
        os.replace(tmp, fp)
    ctype = "image/webp" if data[8:12] == b"WEBP" else "image/png" if data[:4] == b"\x89PNG" else "image/jpeg"
    return data, ctype


MAX_STATE_BYTES = 256 * 1024
_TRACK_STR = ("id", "title", "artist", "album", "thumb")


def _valid_track(t):
    if not isinstance(t, dict):
        return None
    if not isinstance(t.get("id"), str) or not re.fullmatch(r"[A-Za-z0-9_-]{6,20}", t["id"]):
        return None
    out = {}
    for k in _TRACK_STR:
        v = t.get(k, "")
        if not isinstance(v, str) or len(v) > 600:
            return None
        out[k] = v
    d = t.get("duration", 0)
    if isinstance(d, bool) or not isinstance(d, (int, float)) or d != d or d < 0 or d > 86400:
        return None
    out["duration"] = d
    sq = t.get("square", False)
    if not isinstance(sq, bool):
        return None
    out["square"] = sq
    return out


def validate_state(patch):
    """Returns (clean_fields, error). Every field is optional; each one present must have the right type."""
    if not isinstance(patch, dict):
        return None, "body must be a JSON object"
    clean = {}
    for k in ("recent", "queue"):
        if k in patch:
            v = patch[k]
            if not isinstance(v, list) or len(v) > 200:
                return None, f"{k} must be a list of tracks"
            tracks = [_valid_track(t) for t in v]
            if any(t is None for t in tracks):
                return None, f"{k} has an invalid track"
            clean[k] = tracks[:40] if k == "recent" else tracks
    if "last" in patch:
        if patch["last"] is None:
            clean["last"] = None
        else:
            t = _valid_track(patch["last"])
            if t is None:
                return None, "last must be a track or null"
            clean["last"] = t
    if "liked" in patch:
        v = patch["liked"]
        if not isinstance(v, list) or len(v) > 5000 or not all(isinstance(x, str) and len(x) <= 20 for x in v):
            return None, "liked must be a list of ids"
        clean["liked"] = v
    unknown = set(patch) - {"recent", "queue", "last", "liked"}
    if unknown:
        return None, "unknown field: " + ", ".join(sorted(unknown))
    return clean, None


# ---------------------------------------------------------------- http

class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=APP, **kw)

    def translate_path(self, path):
        fp = super().translate_path(path)
        root = os.path.realpath(APP)
        real = os.path.realpath(fp)
        if real != root and not real.startswith(root + os.sep):
            return os.path.join(root, "__denied__")
        return fp

    def log_message(self, fmt, *args):
        if "/api/" in str(args[0] if args else ""):
            super().log_message(fmt, *args)

    def end_headers(self):
        if not self.path.startswith(("/bg/", "/fonts/", "/api/art")):
            self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _json(self, obj, code=200):
        b = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def _host_ok(self):
        h = (self.headers.get("Host") or "").lower()
        return h in (f"localhost:{PORT}", f"127.0.0.1:{PORT}", f"[::1]:{PORT}")

    def _origin_ok(self):
        o = self.headers.get("Origin")
        return o is None or o.lower() in (f"http://localhost:{PORT}", f"http://127.0.0.1:{PORT}")

    def do_GET(self):
        if not self._host_ok():
            return self.send_error(403, "Bad host")
        u = urllib.parse.urlparse(self.path)
        qs = {k: v[0] for k, v in urllib.parse.parse_qs(u.query).items()}
        if u.path == "/api/search":
            try:
                return self._json({"ok": True, "results": search(qs.get("q", ""))})
            except SearchBusy:
                return self._json({"ok": False, "error": "busy", "results": []}, 503)
            except subprocess.TimeoutExpired:
                return self._json({"ok": False, "error": "timeout", "results": []}, 504)
            except Exception as e:
                return self._json({"ok": False, "error": str(e), "results": []}, 502)
        if u.path == "/api/similar":
            vid = (urllib.parse.parse_qs(u.query).get("id") or [""])[0]
            if not re.match(r"^[A-Za-z0-9_-]{6,20}$", vid):
                return self._json({"ok": False, "error": "bad id"}, 400)
            try:
                return self._json({"ok": True, "results": similar_songs(vid)})
            except Exception as e:
                return self._json({"ok": False, "error": str(e)[:200]})
        if u.path == "/api/lyrics":
            return self._json(lyrics(qs.get("artist", ""), qs.get("title", ""), qs.get("album", ""),
                                     float(qs.get("duration") or 0)))
        if u.path == "/api/mv":
            try:
                r = music_video(qs.get("artist", ""), qs.get("title", "")) or {}
                return self._json({"ok": True, "id": r.get("id"), "fill": r.get("fill", 1.0)})
            except Exception as e:
                return self._json({"ok": False, "id": None, "error": str(e)[:200]}, 502)
        if u.path == "/api/state":
            return self._json(load_state())
        if u.path == "/api/art":
            try:
                data, ctype = fetch_art(qs.get("u", ""))
            except Exception:
                data = None
            if not data:
                return self.send_error(404)
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "max-age=604800")
            self.end_headers()
            try:
                self.wfile.write(data)
            except (BrokenPipeError, ConnectionResetError):
                pass
            return
        if u.path == "/api/bg":   # your own background clips: any video file dropped into app/bg/
            try:
                names = []
                for f in sorted(os.listdir(BG_DIR)):
                    if f.startswith(".") or not f.lower().endswith(BG_EXT) or not os.path.isfile(os.path.join(BG_DIR, f)):
                        continue
                    try:
                        f.encode("utf-8")
                    except UnicodeEncodeError:   # undecodable name on Linux: skip it, keep the rest
                        continue
                    names.append(f)
            except OSError:
                names = []
            return self._json({"clips": ["/bg/" + urllib.parse.quote(f) for f in names]})
        if u.path == "/api/health":
            return self._json({"app": "now-playing", "ok": True, "library": LIBRARY["status"], "home": HOME_ID})
        if u.path == "/api/library":
            return self._json(LIBRARY)
        if u.path == "/":
            self.path = "/index.html" + ("?" + u.query if u.query else "")
        if u.path.startswith("/bg/") and self.headers.get("Range"):
            return self._range(u.path)
        try:
            return super().do_GET()
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _range(self, path):
        """Byte ranges for the background clips (Chrome seeks/loops video with Range requests)."""
        name = os.path.basename(urllib.parse.unquote(path))
        if not name or any(c in name for c in ':\\/') or name.startswith("."):
            return self.send_error(404)
        fp = os.path.join(BG_DIR, name)
        root = os.path.realpath(BG_DIR)
        if not os.path.realpath(fp).startswith(root + os.sep) or not os.path.isfile(fp):
            return self.send_error(404)
        size = os.path.getsize(fp)
        m = re.match(r"bytes=(\d*)-(\d*)", self.headers.get("Range", ""))
        start = int(m.group(1)) if m and m.group(1) else 0
        end = int(m.group(2)) if m and m.group(2) else size - 1
        if m and not m.group(1) and m.group(2):  # suffix range
            start, end = max(0, size - int(m.group(2))), size - 1
        end = min(end, size - 1)
        if start > end:
            self.send_response(416)
            self.send_header("Content-Range", f"bytes */{size}")
            self.end_headers()
            return
        self.send_response(206)
        self.send_header("Content-Type", mimetypes.guess_type(name)[0] or "application/octet-stream")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.send_header("Content-Length", str(end - start + 1))
        self.send_header("Cache-Control", "max-age=3600")
        self.end_headers()
        try:
            with open(fp, "rb") as f:
                f.seek(start)
                left = end - start + 1
                while left > 0:
                    chunk = f.read(min(65536, left))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    left -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_HEAD(self):
        if not self._host_ok():
            return self.send_error(403, "Bad host")
        return super().do_HEAD()

    def do_POST(self):
        if not (self._host_ok() and self._origin_ok()):
            return self._json({"ok": False, "error": "forbidden"}, 403)
        if (self.headers.get("Content-Type") or "").split(";")[0].strip().lower() != "application/json":
            return self._json({"ok": False, "error": "json only"}, 415)
        u = urllib.parse.urlparse(self.path)
        if u.path != "/api/state":
            return self._json({"ok": False}, 404)
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            return self._json({"ok": False, "error": "bad length"}, 400)
        if n <= 0 or n > MAX_STATE_BYTES:
            return self._json({"ok": False, "error": "body too large" if n > 0 else "empty body"}, 413 if n > 0 else 400)
        try:
            patch = json.loads(self.rfile.read(n), parse_constant=lambda c: (_ for _ in ()).throw(ValueError(c)))
        except Exception:
            return self._json({"ok": False, "error": "bad json"}, 400)
        clean, err = validate_state(patch)
        if err:
            return self._json({"ok": False, "error": err}, 400)
        with _lock:
            st = load_state()
            st.update(clean)
            _save(STATE_FILE, st)
        return self._json({"ok": True})


def main():
    global PORT
    ap = argparse.ArgumentParser(description="Now Playing: a YouTube Music desktop player in your browser.")
    ap.add_argument("--port", type=int, default=PORT, help="port to serve on (default %(default)s, or $PORT)")
    ap.add_argument("--no-browser", action="store_true", help="don't open the browser")
    args = ap.parse_args()
    PORT = args.port
    cached = _load(LIBRARY_FILE, {}).get("songs")
    if cached:
        LIBRARY["songs"] = cached
    threading.Thread(target=build_library, daemon=True).start()
    ThreadingHTTPServer.request_queue_size = 128
    ThreadingHTTPServer.daemon_threads = True
    import socket

    def taken(port):   # "localhost" can mean IPv4 or IPv6, so the port must be free on both
        for fam, host in ((socket.AF_INET, "127.0.0.1"), (socket.AF_INET6, "::1")):
            try:
                with socket.socket(fam, socket.SOCK_STREAM) as c:
                    c.settimeout(0.3)
                    if c.connect_ex((host, port)) == 0:
                        return True
            except OSError:
                pass
        return False

    def ours(port):   # an instance of THIS folder already running there?
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=0.5) as r:
                d = json.loads(r.read() or b"{}")
            return d.get("app") == "now-playing" and d.get("home") == HOME_ID
        except Exception:
            return False

    srv = None
    for port in range(PORT, PORT + 20):
        if taken(port):
            if ours(port):
                url = f"http://localhost:{port}"
                print(f"Now Playing is already running on {url}", flush=True)
                if not args.no_browser:
                    webbrowser.open(url)
                return
            continue
        try:
            srv = ThreadingHTTPServer(("127.0.0.1", port), Handler)
            PORT = port
            break
        except OSError:
            continue
    if not srv:
        raise SystemExit(f"Ports {PORT}-{PORT + 19} are all busy. Try: python3 server.py --port 9100")
    url = f"http://localhost:{PORT}"   # localhost, not 127.0.0.1: YouTube blocks some embeds on bare-IP origins
    print(f"Now Playing on {url}  (Ctrl+C to stop)", flush=True)
    if not YTDLP:
        print("tip: install yt-dlp for a backup search path (optional)", flush=True)
    if not args.no_browser:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nbye", flush=True)


if __name__ == "__main__":
    main()
