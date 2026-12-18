import http.server
import socketserver
import urllib.request
import urllib.parse
import urllib.error
from concurrent.futures import ThreadPoolExecutor
import ipaddress
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import os
import re
import json
import base64
import uuid

PORT = int(os.environ.get("PORT", "8080"))
DIRECTORY = os.path.dirname(os.path.abspath(__file__))
LOGO_FILE = os.path.join(DIRECTORY, "logo.webp")

CHROME_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
)

TRANSCODE_PROFILES = {
    "720p": {"height": 720, "bandwidth": 1200000, "resolution": "1280x720", "name": "720p HD", "v_br": "1050k", "max_br": "1200k", "buf": "2400k", "a_br": "96k", "ac": "2", "fps_f": ""},
    "480p": {"height": 480, "bandwidth": 550000, "resolution": "854x480", "name": "480p 3G", "v_br": "450k", "max_br": "550k", "buf": "1100k", "a_br": "64k", "ac": "2", "fps_f": ""},
    "360p": {"height": 360, "bandwidth": 260000, "resolution": "640x360", "name": "360p 2G/3G", "v_br": "210k", "max_br": "260k", "buf": "520k", "a_br": "48k", "ac": "2", "fps_f": ""},
    "240p": {"height": 240, "bandwidth": 130000, "resolution": "426x240", "name": "240p Ultra-Éco", "v_br": "95k", "max_br": "120k", "buf": "240k", "a_br": "32k", "ac": "1", "fps_f": ",fps=20"},
}
ORDERED_DOWNSCALE_IDS = ["720p", "480p", "360p", "240p"]

# Caches courts thread-safe : 45s pour resolve, 2.5s pour M3U8 lors du passage Master -> Variante
RESOLVE_CACHE = {}
RESOLVE_CACHE_TTL = 45.0
MAX_RESOLVE_CACHE = 300

M3U8_CACHE = {}
M3U8_CACHE_TTL = 2.5
MAX_M3U8_CACHE = 100

CACHE_LOCK = threading.Lock()
ITOK_CACHE = {}
MAX_ITOK_CACHE = 400
LAST_STREAM_BASE = None

LIVE_TS_SESSIONS = {}
LIVE_TS_LOCK = threading.Lock()
LIVE_TS_IDLE_TTL = 45.0

PROXY_CATALOG_CACHE = {}
PROXY_CATALOG_LOCK = threading.Lock()
PROXY_CATALOG_FRESH_TTL = 600.0
PROXY_CATALOG_STALE_TTL = 21600.0

NODE_BRIDGE_PORT = int(os.environ.get("NODE_BRIDGE_PORT", "8781"))
NODE_BRIDGE_SECRET = uuid.uuid4().hex
NODE_BRIDGE_LOCK = threading.Lock()
NODE_BRIDGE_PROC = None


def _ensure_node_bridge():
    global NODE_BRIDGE_PROC
    with NODE_BRIDGE_LOCK:
        if NODE_BRIDGE_PROC is not None and NODE_BRIDGE_PROC.poll() is None:
            return True
        env = os.environ.copy()
        env["NODE_BRIDGE_PORT"] = str(NODE_BRIDGE_PORT)
        env["NODE_BRIDGE_SECRET"] = NODE_BRIDGE_SECRET
        env.setdefault("PORT", str(PORT))
        NODE_BRIDGE_PROC = subprocess.Popen(
            ["node", "api/_node_bridge.mjs"],
            cwd=DIRECTORY,
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )
    deadline = time.time() + 4.0
    health_url = f"http://127.0.0.1:{NODE_BRIDGE_PORT}/__health"
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(health_url, timeout=0.4) as r:
                if r.status == 200:
                    return True
        except Exception:
            time.sleep(0.05)
    return False


def invoke_node_bridge(mode, module_path, method="GET", url="/", headers=None, query=None, body_bytes=b"", timeout=25):
    global NODE_BRIDGE_PROC
    payload_obj = {
        "mode": mode,
        "modulePath": module_path,
        "method": method,
        "url": url,
        "headers": headers or {},
        "query": query or {},
        "bodyB64": base64.b64encode(body_bytes).decode("ascii") if body_bytes else "",
    }
    raw_req = json.dumps(payload_obj).encode("utf-8")
    bridge_url = f"http://127.0.0.1:{NODE_BRIDGE_PORT}/__invoke"
    for attempt in range(2):
        _ensure_node_bridge()
        req = urllib.request.Request(
            bridge_url,
            data=raw_req,
            headers={
                "Content-Type": "application/json; charset=utf-8",
                "X-Bridge-Secret": NODE_BRIDGE_SECRET,
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8", errors="replace"))
        except Exception:
            if attempt == 0:
                with NODE_BRIDGE_LOCK:
                    if NODE_BRIDGE_PROC is not None:
                        try:
                            NODE_BRIDGE_PROC.terminate()
                        except Exception:
                            pass
                        NODE_BRIDGE_PROC = None
                continue
            raise


def _stop_live_ts_session(sess):
    if not sess:
        return
    proc = sess.get("proc")
    if proc and proc.poll() is None:
        try:
            proc.terminate()
            proc.wait(timeout=1.5)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
    out_dir = sess.get("dir")
    if out_dir:
        shutil.rmtree(out_dir, ignore_errors=True)


def _prune_live_ts_sessions(keep_sid=None, force_replace=False):
    now = time.time()
    stale = []
    with LIVE_TS_LOCK:
        active_items = sorted(LIVE_TS_SESSIONS.items(), key=lambda kv: kv[1].get("last_access", 0), reverse=True)
        kept = 0
        for sid, sess in active_items:
            if sid == keep_sid:
                kept += 1
                continue
            age = now - sess.get("last_access", 0)
            if age > LIVE_TS_IDLE_TTL or (force_replace and kept >= 2):
                stale.append(LIVE_TS_SESSIONS.pop(sid))
            else:
                kept += 1
    for sess in stale:
        _stop_live_ts_session(sess)


def start_live_ts_hls(ts_url, user_agent="EasyPlay-LiveTV/1.0"):
    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin or not ts_url:
        return None
    with LIVE_TS_LOCK:
        for esid, esess in list(LIVE_TS_SESSIONS.items()):
            eproc = esess.get("proc")
            edir = esess.get("dir")
            if esess.get("ts_url") == ts_url and eproc and eproc.poll() is None and edir and os.path.isfile(os.path.join(edir, "index.m3u8")):
                try:
                    if any(f.endswith(".ts") for f in os.listdir(edir)):
                        esess["last_access"] = time.time()
                        return esid
                except Exception:
                    pass
    _prune_live_ts_sessions(force_replace=True)
    sid = uuid.uuid4().hex[:16]
    out_dir = tempfile.mkdtemp(prefix=f"kib_ts_{sid}_")
    m3u8_path = os.path.join(out_dir, "index.m3u8")
    cmd = [
        ffmpeg_bin,
        "-y",
        "-loglevel", "error",
        "-fflags", "+genpts+discardcorrupt",
        "-reconnect", "1",
        "-reconnect_streamed", "1",
        "-reconnect_delay_max", "2",
        "-user_agent", str(user_agent or "EasyPlay-LiveTV/1.0"),
        "-i", str(ts_url),
        "-c:v", "copy",
        "-c:a", "aac",
        "-b:a", "128k",
        "-ac", "2",
        "-ar", "44100",
        "-f", "hls",
        "-hls_time", "1",
        "-hls_init_time", "1",
        "-hls_list_size", "8",
        "-hls_flags", "delete_segments+temp_file",
        m3u8_path,
    ]
    kwargs = {
        "stdout": subprocess.DEVNULL,
        "stderr": subprocess.DEVNULL,
    }
    if os.name == "nt":
        kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    proc = subprocess.Popen(cmd, **kwargs)
    sess = {
        "sid": sid,
        "ts_url": ts_url,
        "dir": out_dir,
        "proc": proc,
        "last_access": time.time(),
    }
    with LIVE_TS_LOCK:
        LIVE_TS_SESSIONS[sid] = sess

    deadline = time.time() + 12.0
    ready = False
    while time.time() < deadline:
        if proc.poll() is not None:
            break
        if os.path.isfile(m3u8_path):
            try:
                has_seg = any(f.endswith(".ts") for f in os.listdir(out_dir))
                if has_seg:
                    ready = True
                    break
            except Exception:
                pass
        time.sleep(0.15)

    if not ready:
        with LIVE_TS_LOCK:
            popped = LIVE_TS_SESSIONS.pop(sid, None)
        _stop_live_ts_session(popped or sess)
        return None
    return sid

EXCLUDED_VOD_HOSTS = ("vidoza.", "supervideo.", "superplayer.")
FAST_HOST_PRIORITY = [
    "dood.yt",
    "mixdrop",
    "mxdrop",
    "voe.sx",
    "myvidplay",
    "vidply",
    "d000d",
    "filemoon",
    "dood.to",
    "playmogo",
]

LANGUAGE_INFO = {
    "fr": ("🇫🇷 Français VF", 0, "fr"),
    "fra": ("🇫🇷 Français VF", 0, "fr"),
    "fre": ("🇫🇷 Français VF", 0, "fr"),
    "french": ("🇫🇷 Français VF", 0, "fr"),
    "vf": ("🇫🇷 Français VF", 0, "fr"),
    "vff": ("🇫🇷 Français VFF", 0, "fr"),
    "truefrench": ("🇫🇷 TrueFrench VF", 0, "fr"),
    "vostfr": ("🇫🇷 VOSTFR", 1, "fr"),
    "en": ("🇬🇧 Anglais VO", 2, "en"),
    "eng": ("🇬🇧 Anglais VO", 2, "en"),
    "english": ("🇬🇧 Anglais VO", 2, "en"),
    "vo": ("🇬🇧 Anglais VO", 2, "en"),
    "de": ("🇩🇪 Allemand DE", 3, "de"),
    "ger": ("🇩🇪 Allemand DE", 3, "de"),
    "deu": ("🇩🇪 Allemand DE", 3, "de"),
    "es": ("🇪🇸 Espagnol ES", 3, "es"),
    "spa": ("🇪🇸 Espagnol ES", 3, "es"),
    "it": ("🇮🇹 Italien IT", 3, "it"),
    "ita": ("🇮🇹 Italien IT", 3, "it"),
    "pt": ("🇵🇹 Portugais PT", 3, "pt"),
    "por": ("🇵🇹 Portugais PT", 3, "pt"),
    "nl": ("🇳🇱 Néerlandais NL", 3, "nl"),
    "pl": ("🇵🇱 Polonais PL", 3, "pl"),
    "tr": ("🇹🇷 Turc TR", 3, "tr"),
    "ar": ("🇸🇦 Arabe AR", 3, "ar"),
    "ru": ("🇷🇺 Russe RU", 3, "ru"),
    "ja": ("🇯🇵 Japonais JA", 3, "ja"),
    "jpn": ("🇯🇵 Japonais JA", 3, "ja"),
    "ko": ("🇰🇷 Coréen KO", 3, "ko"),
    "zh": ("🇨🇳 Chinois ZH", 3, "zh"),
    "hi": ("🇮🇳 Hindi HI", 3, "hi"),
    "ro": ("🇷🇴 Roumain RO", 3, "ro"),
    "cs": ("🇨🇿 Tchèque CS", 3, "cs"),
    "hu": ("🇭🇺 Hongrois HU", 3, "hu"),
    "multi": ("🌐 Multi-Audio", 1, "multi"),
}


def resolve_ffmpeg_bin():
    win_static = os.path.join(DIRECTORY, "node_modules", "ffmpeg-static", "ffmpeg.exe" if os.name == "nt" else "ffmpeg")
    if os.path.isfile(win_static):
        return win_static
    return shutil.which("ffmpeg")


FFMPEG_BIN = resolve_ffmpeg_bin()
FFPROBE_BIN = shutil.which("ffprobe")
BRAND_ASSETS_LOCK = threading.Lock()


def _synth_kib_tadum_wav(wav_path):
    import math
    import struct
    import wave

    sr = 44100
    dur = 1.65
    n_samples = int(sr * dur)
    chord = [146.83, 174.61, 220.00, 293.66]
    buf = bytearray()
    for i in range(n_samples):
        t = i / sr
        s = 0.0
        if t < 0.30:
            env1 = min(1.0, t / 0.015) * math.exp(-t * 11.0)
            freq1 = 112.0 - 65.0 * min(1.0, t / 0.18)
            s += 0.65 * env1 * math.sin(2.0 * math.pi * freq1 * t)
        if t >= 0.22:
            t2 = t - 0.22
            env2 = min(1.0, t2 / 0.025) * math.exp(-t2 * 2.15)
            freq2 = 90.0 - 50.0 * min(1.0, t2 / 0.35)
            s += 0.72 * env2 * math.sin(2.0 * math.pi * freq2 * t2)
            chord_env = min(1.0, t2 / 0.06) * math.exp(-t2 * 1.45)
            for cf in chord:
                s += 0.11 * chord_env * (math.sin(2.0 * math.pi * cf * t2) + 0.35 * math.sin(4.0 * math.pi * cf * t2))
        s = max(-0.96, min(0.96, s))
        v = int(s * 32767)
        buf.extend(struct.pack("<hh", v, v))
    with wave.open(wav_path, "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(bytes(buf))


def ensure_kib_brand_assets():
    if not FFMPEG_BIN:
        return None, None
    data_dir = os.path.join(DIRECTORY, "data")
    os.makedirs(data_dir, exist_ok=True)
    wm_path = os.path.join(data_dir, "kib_watermark_v1.png")
    intro_path = os.path.join(data_dir, "kib_intro_v1.mp4")
    if os.path.isfile(wm_path) and os.path.isfile(intro_path):
        return intro_path, wm_path

    with BRAND_ASSETS_LOCK:
        if os.path.isfile(wm_path) and os.path.isfile(intro_path):
            return intro_path, wm_path
        try:
            from PIL import Image, ImageDraw, ImageFont

            logo_src = os.path.join(DIRECTORY, "assets", "splash", "logo-main.webp")
            if not os.path.isfile(logo_src):
                logo_src = LOGO_FILE
            logo_img = Image.open(logo_src).convert("RGBA") if os.path.isfile(logo_src) else None

            font_bold = None
            for fp in (
                "C:/Windows/Fonts/segoeuib.ttf",
                "C:/Windows/Fonts/arialbd.ttf",
                "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
            ):
                if os.path.isfile(fp):
                    font_bold = fp
                    break

            if not os.path.isfile(wm_path):
                wm_w, wm_h = 228, 44
                wm = Image.new("RGBA", (wm_w, wm_h), (0, 0, 0, 0))
                draw = ImageDraw.Draw(wm)
                draw.rounded_rectangle([1, 1, wm_w - 2, wm_h - 2], radius=21, fill=(8, 10, 14, 175), outline=(255, 255, 255, 55), width=2)
                if logo_img:
                    li = logo_img.resize((26, 26), Image.Resampling.LANCZOS)
                    wm.alpha_composite(li, (12, 9))
                f_wm = ImageFont.truetype(font_bold, 20) if font_bold else ImageFont.load_default()
                draw.text((46, 10), "Kibangou", font=f_wm, fill=(255, 255, 255, 240))
                draw.text((146, 10), "TV", font=f_wm, fill=(229, 9, 20, 255))
                wm.save(wm_path, "PNG")

            if not os.path.isfile(intro_path):
                card_png = os.path.join(data_dir, "kib_intro_card_v1.png")
                wav_path = os.path.join(data_dir, "kib_tadum_v1.wav")
                cw, ch = 1280, 720
                card = Image.new("RGBA", (cw, ch), (0, 0, 0, 255))
                cdraw = ImageDraw.Draw(card)
                if logo_img:
                    li_big = logo_img.resize((132, 132), Image.Resampling.LANCZOS)
                    card.alpha_composite(li_big, ((cw - 132) // 2, 236))
                f_big = ImageFont.truetype(font_bold, 52) if font_bold else ImageFont.load_default()
                w1 = cdraw.textlength("KIBANGOU", font=f_big)
                w2 = cdraw.textlength("TV", font=f_big)
                tx = (cw - (w1 + w2 + 4)) // 2
                cdraw.text((tx, 396), "KIBANGOU", font=f_big, fill=(248, 250, 252, 255))
                cdraw.text((tx + w1 + 4, 396), "TV", font=f_big, fill=(229, 9, 20, 255))
                card.convert("RGB").save(card_png, "PNG")
                _synth_kib_tadum_wav(wav_path)
                popen_kw = {"creationflags": 0x08000000} if os.name == "nt" else {}
                tmp_intro = intro_path + ".tmp.mp4"
                cmd = [
                    FFMPEG_BIN, "-y", "-hide_banner", "-loglevel", "error",
                    "-loop", "1", "-t", "1.65", "-i", card_png,
                    "-i", wav_path,
                    "-vf", "fade=t=in:st=0:d=0.28,fade=t=out:st=1.35:d=0.30,format=yuv420p",
                    "-c:v", "libx264", "-preset", "fast", "-r", "30",
                    "-c:a", "aac", "-b:a", "128k", "-ar", "44100", "-ac", "2",
                    "-shortest", tmp_intro,
                ]
                subprocess.run(cmd, check=True, timeout=25, **popen_kw)
                os.replace(tmp_intro, intro_path)
        except Exception as err:
            print("Brand asset gen failed:", err)
            return None, None
    return (intro_path if os.path.isfile(intro_path) else None), (wm_path if os.path.isfile(wm_path) else None)


def merge_headers_ci(base_headers, extra_headers, allowed_lower=None):
    out = {}
    lower_to_key = {}
    for k, v in (base_headers or {}).items():
        if isinstance(v, str) and v:
            out[k] = v
            lower_to_key[k.lower()] = k
    if isinstance(extra_headers, dict):
        for k, v in extra_headers.items():
            if not isinstance(v, str) or not v:
                continue
            lk = k.lower()
            if allowed_lower is not None and lk not in allowed_lower:
                continue
            prev_k = lower_to_key.get(lk)
            if prev_k and prev_k != k:
                del out[prev_k]
            out[k] = v
            lower_to_key[lk] = k
    return out


def build_content_disposition(raw_filename, final_url, content_type):
    base = str(raw_filename or "").strip()
    base = re.sub(r"[/\\]", " ", base)
    base = re.sub(r"\.\.+", ".", base)
    base = re.sub(r'[\r\n"<>:|?*]+', "", base).strip()

    if not base:
        try:
            upath = urllib.parse.unquote(urllib.parse.urlparse(final_url).path).strip("/")
            base = upath.split("/")[-1] if upath else ""
            base = re.sub(r'[\r\n"<>:|?*]+', "", base).strip()
        except Exception:
            base = ""
    if not base:
        base = "kibangoutv-video"

    if not re.search(r"\.(mp4|mkv|webm|mov|avi|ts|m4v|mp3|aac)$", base, re.I):
        lurl = str(final_url or "").split("?", 1)[0].lower()
        lct = str(content_type or "").lower()
        ext = ".mp4"
        if lurl.endswith(".mkv") or "matroska" in lct:
            ext = ".mkv"
        elif lurl.endswith(".webm") or "webm" in lct:
            ext = ".webm"
        elif lurl.endswith(".ts") or "mp2t" in lct:
            ext = ".ts"
        elif lurl.endswith(".m4v"):
            ext = ".m4v"
        elif lurl.endswith(".mov"):
            ext = ".mov"
        base = f"{base}{ext}"

    if len(base) > 140:
        dot = base.rfind(".")
        ext = base[dot:] if dot > 0 else ".mp4"
        base = base[: 140 - len(ext)] + ext

    ascii_safe = re.sub(r"[^\x20-\x7E]", "_", base).replace('"', "_").replace("\\", "_") or "kibangoutv-video.mp4"
    utf8_enc = urllib.parse.quote(base, safe="")
    return f'attachment; filename="{ascii_safe}"; filename*=UTF-8\'\'{utf8_enc}'


def normalize_resolved_playback(data, is_live=False):
    if isinstance(data, dict) and isinstance(data.get("url"), str) and data["url"]:
        has_headers = isinstance(data.get("headers"), dict) and len(data["headers"]) > 0
        if is_live or data.get("live") or data["url"].startswith("http://") or has_headers:
            data["proxy"] = True
    return data


def resolve_vavoo_cached(upstream_url, is_live=False, bypass_cache=False):
    now = time.time()
    if not bypass_cache:
        with CACHE_LOCK:
            cached = RESOLVE_CACHE.get(upstream_url)
            if cached and (now - cached["ts"]) < RESOLVE_CACHE_TTL:
                return cached["status"], dict(cached["data"]), None, True

    req = urllib.request.Request(upstream_url, headers={"User-Agent": "VAVOO/2.6", "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=8) as r:
            raw_text = r.read().decode("utf-8", errors="ignore")
            status = r.status
    except urllib.error.HTTPError as e:
        raw_text = e.read().decode("utf-8", errors="ignore") if e.fp else ""
        status = e.code
        try:
            parsed_err = json.loads(raw_text) if raw_text else {"error": e.reason}
        except Exception:
            parsed_err = None
        return status, parsed_err, raw_text, False

    try:
        parsed = json.loads(raw_text)
    except Exception:
        return status, None, raw_text, False

    normalize_resolved_playback(parsed, is_live)

    if 200 <= status < 300 and isinstance(parsed, dict) and isinstance(parsed.get("url"), str) and parsed["url"]:
        with CACHE_LOCK:
            if len(RESOLVE_CACHE) >= MAX_RESOLVE_CACHE:
                oldest = next(iter(RESOLVE_CACHE))
                del RESOLVE_CACHE[oldest]
            RESOLVE_CACHE[upstream_url] = {"status": status, "data": dict(parsed), "ts": time.time()}

    return status, parsed, None, False


def _is_blocked_ip_str(ip_str):
    try:
        ip = ipaddress.ip_address(str(ip_str).split("%", 1)[0])
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast or ip.is_unspecified:
            return True
        if isinstance(ip, ipaddress.IPv4Address) and ip in ipaddress.ip_network("100.64.0.0/10"):
            return True
        if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
            return _is_blocked_ip_str(str(ip.ipv4_mapped))
        return False
    except ValueError:
        return True


def validate_public_stream_url(raw_url):
    target = str(raw_url or "").strip()
    if not target:
        return None
    if target.startswith("//"):
        target = "https:" + target
    elif not target.startswith("http://") and not target.startswith("https://"):
        target = "https://" + target.lstrip("/")
    try:
        parsed = urllib.parse.urlparse(target)
    except Exception:
        return None
    if parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username or parsed.password:
        return None
    host = parsed.hostname.lower().strip("[]").rstrip(".")
    if (
        not host
        or host in ("localhost", "localhost.localdomain", "0.0.0.0", "::1", "metadata", "metadata.goog", "metadata.google.internal", "instance-data")
        or host.endswith((".local", ".localhost", ".internal", ".home.arpa"))
        or re.match(r"^\d+$", host)
        or re.match(r"^0x[0-9a-f]+$", host, re.I)
    ):
        return None
    try:
        ip = ipaddress.ip_address(host)
        if _is_blocked_ip_str(str(ip)):
            return None
        return target
    except ValueError:
        pass
    try:
        infos = socket.getaddrinfo(host, None)
        if not infos:
            return None
        for info in infos:
            addr = info[4][0]
            if _is_blocked_ip_str(addr):
                return None
    except Exception:
        return None
    return target


class _SafeRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not validate_public_stream_url(newurl):
            raise urllib.error.HTTPError(newurl, 403, "Blocked redirect target (SSRF)", headers, None)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


_SAFE_OPENER = urllib.request.build_opener(_SafeRedirectHandler())


def safe_urlopen(req, timeout=20):
    target = req.full_url if isinstance(req, urllib.request.Request) else str(req)
    if not validate_public_stream_url(target):
        raise ValueError("URL cible bloquée (protection SSRF).")
    return _SAFE_OPENER.open(req, timeout=timeout)


def normalize_quality_id(raw_q):
    if not raw_q:
        return ""
    q = str(raw_q).strip().lower()
    if q in ("orig", "original", "1080p"):
        return "orig"
    return q if q in TRANSCODE_PROFILES else ""


def build_adaptive_m3u8(text, final_url, full_stream_base, requested_q, can_transcode):
    is_master = "#EXT-X-STREAM-INF" in text
    has_fmp4_map = "#EXT-X-MAP" in text
    is_encrypted = "#EXT-X-KEY" in text and "METHOD=NONE" not in text
    allow_transcode = bool(can_transcode and not has_fmp4_map and not is_encrypted)
    lines = text.splitlines()

    if not is_master:
        if not requested_q and allow_transcode and "#EXTINF:" in text:
            enc_src = urllib.parse.quote(final_url, safe="")
            master = [
                "#EXTM3U",
                "#EXT-X-VERSION:3",
                "#EXT-X-INDEPENDENT-SEGMENTS",
                '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1920x1080,NAME="Original HD"',
                f"{full_stream_base}?u={enc_src}&q=orig",
            ]
            for pid in ORDERED_DOWNSCALE_IDS:
                p = TRANSCODE_PROFILES[pid]
                master.append(f'#EXT-X-STREAM-INF:BANDWIDTH={p["bandwidth"]},RESOLUTION={p["resolution"]},NAME="{p["name"]}"')
                master.append(f"{full_stream_base}?u={enc_src}&q={pid}")
            return "\n".join(master)

        q_suffix = f"&q={requested_q}" if (requested_q and requested_q != "orig" and not has_fmp4_map and not is_encrypted) else ""
        out_lines = []
        for line in lines:
            sline = line.strip()
            if not sline:
                out_lines.append(line)
            elif sline.startswith("#"):
                if 'URI="' in sline:
                    sline = re.sub(
                        r'URI="([^"]+)"',
                        lambda mm: f'URI="{full_stream_base}?u={urllib.parse.quote(urllib.parse.urljoin(final_url, mm.group(1)), safe="")}"',
                        sline,
                    )
                out_lines.append(sline)
            else:
                abs_u = urllib.parse.urljoin(final_url, sline)
                out_lines.append(f'{full_stream_base}?u={urllib.parse.quote(abs_u, safe="")}{q_suffix}')
        return "\n".join(out_lines)

    lowest_bw = float("inf")
    lowest_variant = None
    rewritten = []
    for idx, line in enumerate(lines):
        sline = line.strip()
        if not sline:
            rewritten.append(line)
            continue
        if sline.startswith("#EXT-X-STREAM-INF:"):
            bw_match = re.search(r"BANDWIDTH=(\d+)", sline)
            bw = int(bw_match.group(1)) if bw_match else float("inf")
            nxt = lines[idx + 1].strip() if idx + 1 < len(lines) else ""
            if nxt and not nxt.startswith("#") and bw < lowest_bw:
                lowest_bw = bw
                lowest_variant = urllib.parse.urljoin(final_url, nxt)
            rewritten.append(sline)
            continue
        if sline.startswith("#"):
            if 'URI="' in sline:
                sline = re.sub(
                    r'URI="([^"]+)"',
                    lambda mm: f'URI="{full_stream_base}?u={urllib.parse.quote(urllib.parse.urljoin(final_url, mm.group(1)), safe="")}"',
                    sline,
                )
            rewritten.append(sline)
            continue
        abs_u = urllib.parse.urljoin(final_url, sline)
        rewritten.append(f'{full_stream_base}?u={urllib.parse.quote(abs_u, safe="")}&q=orig')

    if allow_transcode and lowest_variant and lowest_bw > 650000:
        enc_lowest = urllib.parse.quote(lowest_variant, safe="")
        for pid in ("480p", "360p", "240p"):
            p = TRANSCODE_PROFILES[pid]
            if p["bandwidth"] < lowest_bw:
                rewritten.append(f'#EXT-X-STREAM-INF:BANDWIDTH={p["bandwidth"]},RESOLUTION={p["resolution"]},NAME="{p["name"]}"')
                rewritten.append(f"{full_stream_base}?u={enc_lowest}&q={pid}")
    return "\n".join(rewritten)


def rewrite_m3u8(content_bytes, target_url):
    try:
        text = content_bytes.decode("utf-8", errors="ignore")
        if "#EXTM3U" not in text:
            return content_bytes

        lines = []
        for line in text.splitlines():
            sline = line.strip()
            if not sline:
                lines.append(line)
            elif sline.startswith("#"):
                if 'URI="' in sline:
                    def repl_uri(m):
                        raw_u = m.group(1)
                        abs_u = urllib.parse.urljoin(target_url, raw_u)
                        return f'URI="/api/proxy?url={urllib.parse.quote(abs_u)}"'
                    sline = re.sub(r'URI="([^"]+)"', repl_uri, sline)
                lines.append(sline)
            else:
                abs_u = urllib.parse.urljoin(target_url, sline)
                lines.append(f"/api/proxy?url={urllib.parse.quote(abs_u)}")

        return "\n".join(lines).encode("utf-8")
    except Exception as e:
        print("Erreur réécriture M3U8:", e)
        return content_bytes


def _is_excluded_vod_host(url):
    lower = str(url or "").lower()
    return not lower or any(h in lower for h in EXCLUDED_VOD_HOSTS)


def _host_priority(url):
    lower = str(url or "").lower()
    for i, h in enumerate(FAST_HOST_PRIORITY):
        if h in lower:
            return i
    return len(FAST_HOST_PRIORITY)


def _extract_host_label(url, fallback="Serveur"):
    try:
        host = urllib.parse.urlparse(url).hostname or ""
        host = re.sub(r"^www\.", "", host.lower())
        for h in FAST_HOST_PRIORITY:
            if h in host:
                return h
        return host or fallback
    except Exception:
        return fallback


def _classify_source_language(source):
    raw_langs = []
    if isinstance(source.get("languages"), list):
        raw_langs = [str(l).strip().lower() for l in source["languages"] if str(l or "").strip()]
    elif source.get("language"):
        raw_langs = [str(source["language"]).strip().lower()]

    subs = source.get("subtitles") or ""
    if isinstance(subs, list):
        subs = " ".join(str(x) for x in subs)
    hint = f"{source.get('name', '')} {source.get('label', '')} {source.get('quality', '')} {subs}".lower()

    is_vostfr = (
        "vostfr" in hint
        or "subfr" in hint
        or "vostfr" in raw_langs
        or ("en" in raw_langs and "fr" in raw_langs)
    )
    if is_vostfr:
        codes = raw_langs if "fr" in raw_langs else ["fr"] + [c for c in raw_langs if c != "fr"]
        return 1, "🇫🇷 VOSTFR", codes

    for raw in raw_langs:
        base = re.split(r"[-_]", raw)[0]
        info = LANGUAGE_INFO.get(raw) or LANGUAGE_INFO.get(base)
        if info:
            label, tier, norm = info
            codes = [norm] + [c for c in raw_langs if c not in (raw, norm)]
            return tier, label, codes

    if re.search(r"\b(truefrench|vff|vf|french|français)\b", hint, re.I):
        return 0, "🇫🇷 Français VF", ["fr"]
    if re.search(r"\b(english|vo)\b", hint, re.I):
        return 2, "🇬🇧 Anglais VO", ["en"]

    if raw_langs:
        return 3, f"🌐 {raw_langs[0].upper()}", raw_langs

    return 4, "🌐 Multilingue / VO", ["und"]


def sort_and_label_sources(raw_list):
    seen = set()
    enriched = []
    for idx, s in enumerate(raw_list or []):
        if not isinstance(s, dict):
            continue
        u = s.get("url")
        if not isinstance(u, str) or not u or _is_excluded_vod_host(u):
            continue
        if u in seen:
            continue
        seen.add(u)
        tier, lang_label, codes = _classify_source_language(s)
        quality = str(s.get("quality") or "").strip() or "HD"
        host_label = _extract_host_label(u, s.get("name") or "Serveur")
        sc = dict(s)
        sc["name"] = f"{lang_label} • {host_label}"
        sc["quality"] = quality
        sc["languages"] = codes
        enriched.append((tier, _host_priority(u), idx, sc))

    enriched.sort(key=lambda x: (x[0], x[1], x[2]))
    return [x[3] for x in enriched]


def prioritize_french_sources(content_bytes):
    try:
        data = json.loads(content_bytes.decode("utf-8"))
        data["sources"] = sort_and_label_sources(data.get("sources", []))
        return json.dumps(data, ensure_ascii=False).encode("utf-8")
    except Exception as e:
        print("Erreur réorganisation sources VF:", e)
        return content_bytes


def fetch_vavoo_sources_safe(url):
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "VAVOO/2.6", "Accept": "application/json"})
        with urllib.request.urlopen(req, timeout=5) as r:
            if r.status != 200:
                return []
            parsed = json.loads(r.read().decode("utf-8"))
            return [s for s in parsed.get("sources", []) if isinstance(s, dict) and not _is_excluded_vod_host(s.get("url"))]
    except Exception:
        return []


def resolve_imdb_from_tmdb(main_id, is_episode):
    meta_types = ["series", "video"] if is_episode else ["video", "series"]
    for mt in meta_types:
        try:
            req = urllib.request.Request(
                f"https://www.mhub.mx/tmdb/item/{mt}/tmdb:{main_id}.json",
                headers={"User-Agent": "Mozilla/5.0"}
            )
            with urllib.request.urlopen(req, timeout=4) as tr:
                tdata = json.loads(tr.read().decode("utf-8"))
                imdb_val = (tdata.get("ids") or {}).get("imdb")
                if imdb_val:
                    return str(imdb_val).replace("tt", "")
        except Exception:
            pass
    return ""


STREAM_CHUNK_BYTES = 4 * 1024 * 1024


def resolve_download_content_type(ctype, final_url, requested_filename):
    ct = str(ctype or "application/octet-stream").lower()
    if ct == "application/octet-stream" or not ct:
        check = f"{requested_filename or ''} {final_url or ''}".split("?", 1)[0].lower()
        if check.endswith(".mp4") or check.endswith(".m4v"):
            return "video/mp4"
        if check.endswith(".mkv"):
            return "video/x-matroska"
        if check.endswith(".webm"):
            return "video/webm"
        if check.endswith(".ts"):
            return "video/mp2t"
    return ctype or "application/octet-stream"


class ProxyHTTPRequestHandler(http.server.SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=DIRECTORY, **kwargs)

    def _allowed_cors_origin(self):
        origin = self.headers.get("Origin", "").strip()
        if not origin:
            return "https://kibangoutv.online"
        try:
            u = urllib.parse.urlparse(origin)
            h = (u.hostname or "").lower()
            if h in ("kibangoutv.online", "www.kibangoutv.online", "localhost", "127.0.0.1") or h.endswith(".kibangoutv.online") or (h.endswith(".pages.dev") and "kibangou" in h) or (h.endswith(".onrender.com") and "kibangou" in h):
                return origin
        except Exception:
            pass
        return "https://kibangoutv.online"

    def end_headers(self):
        self.send_header("Access-Control-Allow-Origin", self._allowed_cors_origin())
        self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS, HEAD")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Proxy-Headers, X-Requested-With, X-Installation-Token, X-Device-Id, X-Internal-Key, X-Admin-Totp")
        self.send_header("Access-Control-Expose-Headers", "*")
        self.send_header("Access-Control-Allow-Credentials", "true")
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(200)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def serve_fallback_logo(self):
        try:
            with open(LOGO_FILE, "rb") as f:
                content = f.read()
            self.send_response(200)
            self.send_header("Content-Type", "image/webp")
            self.send_header("Content-Length", str(len(content)))
            self.end_headers()
            self.wfile.write(content)
        except Exception:
            self.send_response(204)
            self.send_header("Content-Length", "0")
            self.end_headers()

    def clean_target_url(self, raw_path):
        target = raw_path.split("/api/proxy?url=", 1)[1] if "/api/proxy?url=" in raw_path else raw_path
        target = urllib.parse.unquote(target)
        while "/api/proxy?url=" in target:
            target = urllib.parse.unquote(target.split("/api/proxy?url=", 1)[1])
        if target.startswith("//"):
            target = "https:" + target
        elif not target.startswith("http://") and not target.startswith("https://"):
            target = "https://" + target.lstrip("/")
        return target

    def handle_live_ts(self, method="GET"):
        clean_path = self.path.split("?", 1)[0]
        parts = [p for p in clean_path.split("/") if p]
        # Expect: ["api", "live-ts", sid, filename]
        if len(parts) != 4:
            self.send_response(404)
            self.end_headers()
            return
        sid, filename = parts[2], parts[3]
        if not re.match(r"^[0-9a-f]{12,32}$", sid) or not re.match(r"^index(?:\d+)?\.(?:m3u8|ts)$", filename):
            self.send_response(400)
            self.end_headers()
            return
        with LIVE_TS_LOCK:
            sess = LIVE_TS_SESSIONS.get(sid)
            if sess:
                sess["last_access"] = time.time()
        if not sess:
            self.send_response(404)
            self.end_headers()
            return
        fpath = os.path.join(sess["dir"], filename)
        if not os.path.isfile(fpath):
            self.send_response(404)
            self.end_headers()
            return
        try:
            with open(fpath, "rb") as f:
                data = f.read()
            ctype = "application/vnd.apple.mpegurl; charset=utf-8" if filename.endswith(".m3u8") else "video/mp2t"
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            if method != "HEAD":
                self.wfile.write(data)
        except Exception:
            self.send_response(500)
            self.end_headers()

    def _unseal_itok_cached(self, itok_val):
        if not itok_val:
            return None
        with CACHE_LOCK:
            hit = ITOK_CACHE.get(itok_val)
            if hit and (time.time() - hit["ts"]) < 600.0:
                return hit
        raw_req = json.dumps({"mode": "unseal_itok", "token": itok_val}).encode("utf-8")
        bridge_url = f"http://127.0.0.1:{NODE_BRIDGE_PORT}/__invoke"
        _ensure_node_bridge()
        req = urllib.request.Request(
            bridge_url,
            data=raw_req,
            headers={"Content-Type": "application/json; charset=utf-8", "X-Bridge-Secret": NODE_BRIDGE_SECRET},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=6) as r:
            res_obj = json.loads(r.read().decode("utf-8"))
        info = json.loads(res_obj.get("body") or "{}")
        if not info.get("ok") or not info.get("url"):
            return None
        entry = {"url": info["url"], "headers": info.get("headers") or {}, "ts": time.time()}
        with CACHE_LOCK:
            if len(ITOK_CACHE) >= MAX_ITOK_CACHE:
                ITOK_CACHE.clear()
            ITOK_CACHE[itok_val] = entry
        return entry

    def handle_stream(self, method="GET"):
        import base64
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query)
        itok_val = (qs.get("itok") or [""])[0].strip()
        unsealed_hdrs = {}
        raw_target = (qs.get("u") or qs.get("url") or [""])[0]
        # Dédoublonnage défensif si un lecteur encapsule /api/stream?u=/api/stream/...
        if raw_target.startswith("/api/stream") and "?" in raw_target:
            try:
                inner_parsed = urllib.parse.urlparse(raw_target)
                inner_qs = urllib.parse.parse_qs(inner_parsed.query)
                inner_target = (inner_qs.get("u") or inner_qs.get("url") or [""])[0]
                if inner_target:
                    raw_target = inner_target
                    parsed = inner_parsed
                    qs = inner_qs
            except Exception:
                pass
        if itok_val:
            try:
                unsealed = self._unseal_itok_cached(itok_val)
            except Exception:
                unsealed = None
            if not unsealed:
                self.send_response(403)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            raw_target = unsealed["url"]
            unsealed_hdrs = unsealed.get("headers") or {}
        target_url = validate_public_stream_url(raw_target)
        if not target_url:
            self.send_response(400)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return

        dl_param = (qs.get("download") or [""])[0].strip().lower()
        is_download = dl_param in ("1", "true")
        requested_filename = (qs.get("filename") or [""])[0]
        req_quality = normalize_quality_id((qs.get("q") or [""])[0])

        custom_hdrs = {}
        h_token = (qs.get("h") or [""])[0]
        if not h_token:
            m = re.search(r"/h_([A-Za-z0-9_-]+)", parsed.path)
            if m:
                h_token = m.group(1)
        if h_token:
            try:
                b64 = h_token.replace("-", "+").replace("_", "/")
                b64 += "=" * ((4 - len(b64) % 4) % 4)
                parsed_custom = json.loads(base64.b64decode(b64).decode("utf-8"))
                if isinstance(parsed_custom, dict):
                    custom_hdrs = parsed_custom
            except Exception:
                pass

        if unsealed_hdrs:
            custom_hdrs.update(unsealed_hdrs)
        allowed_fwd = {"referer", "origin", "user-agent", "cookie", "x-requested-with", "accept", "accept-language"}
        is_iptv_live = any(k in target_url.lower() for k in ("85.137.55.250", "stariptv.me", "fhvpnw.com", "s04s.cc", "j02m.cc", "c24s.cc", "t07m.cc", "w19s.cc", "m10vn.cc", "s10s.cc", ".cc/live/", "/live/"))
        default_ua = "VAVOO/2.6" if "vavoo" in target_url else ("EasyPlay-LiveTV/1.0" if is_iptv_live else CHROME_UA)
        headers = merge_headers_ci(
            {
                "User-Agent": default_ua,
                "Accept": "*/*",
                "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.8",
            },
            custom_hdrs,
            allowed_fwd,
        )
        if any(h in target_url.lower() for h in ("hakunaymatata.com", "aoneroom.com", "themoviebox.xyz")) and not any(k.lower() == "referer" for k in headers):
            headers["Referer"] = "https://themoviebox.xyz/"

        lower_path = target_url.split("?", 1)[0].lower()
        is_hls_hint = lower_path.endswith(".m3u8")
        is_ts_hint = lower_path.endswith((".ts", ".m4s", ".aac", ".key"))
        is_mp4_hint = lower_path.endswith((".mp4", ".mkv", ".webm", ".m4v"))
        incoming_range = self.headers.get("Range")

        if is_download:
            if incoming_range:
                headers["Range"] = incoming_range
        elif incoming_range:
            open_match = (
                not is_hls_hint
                and not is_ts_hint
                and re.match(r"^bytes=(\d+)-$", incoming_range.strip(), re.I)
            )
            if open_match:
                start = int(open_match.group(1))
                headers["Range"] = f"bytes={start}-{start + STREAM_CHUNK_BYTES - 1}"
            else:
                headers["Range"] = incoming_range
        elif (
            method != "HEAD"
            and not is_hls_hint
            and not is_ts_hint
            and (
                is_mp4_hint
                or any(k in lower_path for k in ("cloudatacdn", "mxcontent", "mxdrop", "aoneroom", "movibox"))
            )
        ):
            headers["Range"] = f"bytes=0-{STREAM_CHUNK_BYTES - 1}"

        want_abr = urllib.parse.parse_qs(parsed.query).get("abr", [""])[0] == "1"
        header_cache_key = f"{target_url}|{custom_hdrs.get('referer') or custom_hdrs.get('Referer') or ''}"
        if method == "GET" and not is_download and req_quality:
            with CACHE_LOCK:
                cached_m3u8 = M3U8_CACHE.get(header_cache_key)
                if cached_m3u8 and (time.time() - cached_m3u8["ts"]) < M3U8_CACHE_TTL:
                    stream_base = parsed.path if parsed.path.startswith("/api/stream") else "/api/stream"
                    proto = (self.headers.get("X-Forwarded-Proto") or "http").split(",")[0].strip()
                    fwd_host = (self.headers.get("X-Forwarded-Host") or "").split(",")[0].strip().lower()
                    raw_host = self.headers.get("Host", f"localhost:{PORT}")
                    host_hdr = fwd_host if (fwd_host == "kibangoutv.online" or fwd_host.endswith((".kibangoutv.online", ".pages.dev"))) else raw_host
                    full_stream_base = f"{proto}://{host_hdr}{stream_base}"
                    out_text = build_adaptive_m3u8(
                        cached_m3u8["text"], cached_m3u8["final_url"], full_stream_base, req_quality, bool(FFMPEG_BIN)
                    )
                    out = out_text.encode("utf-8")
                    self.send_response(cached_m3u8["status"])
                    self.send_header("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8")
                    self.send_header("Cache-Control", "no-store")
                    self.send_header("X-Kibangou-M3U8-Cache", "HIT")
                    self.send_header("Content-Length", str(len(out)))
                    self.end_headers()
                    self.wfile.write(out)
                    return

        headers_sent = False
        try:
            req = urllib.request.Request(target_url, headers=headers, method=method)
            try:
                resp = safe_urlopen(req, timeout=25)
            except urllib.error.HTTPError as head_err:
                if method == "HEAD" and head_err.code in (403, 405, 501):
                    probe_hdrs = dict(headers)
                    probe_hdrs["Range"] = "bytes=0-0"
                    probe_req = urllib.request.Request(target_url, headers=probe_hdrs, method="GET")
                    resp = safe_urlopen(probe_req, timeout=25)
                elif head_err.code in (502, 503, 504):
                    time.sleep(0.3)
                    resp = safe_urlopen(req, timeout=25)
                else:
                    raise
            except (urllib.error.URLError, TimeoutError, ConnectionResetError):
                time.sleep(0.3)
                resp = safe_urlopen(req, timeout=25)

            with resp:
                final_url = resp.geturl() or target_url
                raw_ctype = resp.headers.get("Content-Type", "application/octet-stream")
                ctype = resolve_download_content_type(raw_ctype, final_url, requested_filename) if is_download else raw_ctype
                ctype_lower = raw_ctype.lower()
                is_html = "text/html" in ctype_lower or "application/xhtml" in ctype_lower
                is_m3u8 = (
                    not is_download
                    and (
                        final_url.split("?", 1)[0].lower().endswith(".m3u8")
                        or target_url.split("?", 1)[0].lower().endswith(".m3u8")
                        or "mpegurl" in ctype_lower
                    )
                )

                if is_download and is_html:
                    err_body = json.dumps({"error": "La source renvoie une page HTML au lieu d'une vidéo téléchargeable."}).encode("utf-8")
                    self.send_response(422)
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Cache-Control", "no-store")
                    self.send_header("Content-Length", str(len(err_body)))
                    self.end_headers()
                    headers_sent = True
                    if method != "HEAD":
                        self.wfile.write(err_body)
                    return

                if method == "HEAD":
                    out_status = 200 if resp.status == 206 else resp.status
                    self.send_response(out_status)
                    self.send_header("Content-Type", ctype)
                    ar_hdr = resp.headers.get("Accept-Ranges")
                    if ar_hdr:
                        self.send_header("Accept-Ranges", ar_hdr)
                    elif not is_hls_hint and "mpegurl" not in ctype_lower:
                        self.send_header("Accept-Ranges", "bytes")
                    cr_hdr = resp.headers.get("Content-Range")
                    total_match = re.search(r"/(\d+)$", cr_hdr or "")
                    if total_match:
                        self.send_header("Content-Length", total_match.group(1))
                    elif resp.headers.get("Content-Length"):
                        self.send_header("Content-Length", resp.headers.get("Content-Length"))
                    else:
                        self.send_header("Connection", "close")
                    if is_download:
                        self.send_header("Content-Disposition", build_content_disposition(requested_filename, final_url, ctype))
                    self.end_headers()
                    headers_sent = True
                    return

                if is_m3u8:
                    raw = resp.read()
                    text = raw.decode("utf-8", errors="ignore")
                    if "#EXTM3U" in text:
                        if not req_quality and 200 <= resp.status < 300 and "#EXT-X-STREAM-INF" in text:
                            with CACHE_LOCK:
                                if len(M3U8_CACHE) >= MAX_M3U8_CACHE:
                                    oldest = next(iter(M3U8_CACHE))
                                    del M3U8_CACHE[oldest]
                                M3U8_CACHE[header_cache_key] = {
                                    "text": text,
                                    "final_url": final_url,
                                    "status": resp.status,
                                    "ts": time.time(),
                                }
                        raw_stream_base = parsed.path if parsed.path.startswith("/api/stream") else "/api/stream"
                        stream_base = re.sub(r"/(?:live|index)\.m3u8$", "", raw_stream_base, flags=re.I) or "/api/stream"
                        proto = (self.headers.get("X-Forwarded-Proto") or "http").split(",")[0].strip()
                        fwd_host = (self.headers.get("X-Forwarded-Host") or "").split(",")[0].strip().lower()
                        raw_host = self.headers.get("Host", f"localhost:{PORT}")
                        host_hdr = fwd_host if (fwd_host == "kibangoutv.online" or fwd_host.endswith((".kibangoutv.online", ".pages.dev"))) else raw_host
                        full_stream_base = f"{proto}://{host_hdr}{stream_base}"
                        can_tc = bool(FFMPEG_BIN and (want_abr or (req_quality and req_quality != "orig")))
                        if itok_val:
                            _ensure_node_bridge()
                            seal_req = urllib.request.Request(
                                f"http://127.0.0.1:{NODE_BRIDGE_PORT}/__invoke",
                                data=json.dumps({
                                    "mode": "seal_m3u8",
                                    "text": text,
                                    "finalUrl": final_url,
                                    "fullStreamBase": full_stream_base,
                                    "reqQuality": req_quality or "",
                                    "canTranscode": can_tc,
                                    "headers": unsealed_hdrs,
                                }).encode("utf-8"),
                                headers={"Content-Type": "application/json; charset=utf-8", "X-Bridge-Secret": NODE_BRIDGE_SECRET},
                                method="POST",
                            )
                            with urllib.request.urlopen(seal_req, timeout=8) as sr:
                                out_text = json.loads(sr.read().decode("utf-8")).get("body") or ""
                        else:
                            out_text = build_adaptive_m3u8(text, final_url, full_stream_base, req_quality, can_tc)
                        out = out_text.encode("utf-8")
                        self.send_response(resp.status)
                        self.send_header("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8")
                        self.send_header("Cache-Control", "no-store")
                        self.send_header("X-Accel-Buffering", "no")
                        self.send_header("X-Kibangou-ABR", "adaptive-ffmpeg" if FFMPEG_BIN else "passthrough")
                        self.send_header("Content-Length", str(len(out)))
                        self.end_headers()
                        headers_sent = True
                        self.wfile.write(out)
                        return

                if not is_download and req_quality and req_quality != "orig" and req_quality in TRANSCODE_PROFILES and FFMPEG_BIN:
                    prof = TRANSCODE_PROFILES[req_quality]
                    cmd = [
                        FFMPEG_BIN, "-hide_banner", "-loglevel", "error",
                        "-fflags", "+genpts+discardcorrupt",
                        "-i", "pipe:0",
                        "-map", "0:v:0?", "-map", "0:a:0?",
                        "-vf", f'scale=-2:{prof["height"]}:flags=fast_bilinear{prof["fps_f"]}',
                        "-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency",
                        "-profile:v", "baseline", "-level", "3.0", "-pix_fmt", "yuv420p",
                        "-bf", "0", "-force_key_frames", "expr:eq(n,0)",
                        "-b:v", prof["v_br"], "-maxrate", prof["max_br"], "-bufsize", prof["buf"],
                        "-c:a", "aac", "-b:a", prof["a_br"], "-ac", prof["ac"], "-ar", "44100",
                        "-copyts", "-muxdelay", "0",
                        "-f", "mpegts", "-flush_packets", "1", "pipe:1",
                    ]
                    popen_kw = {"creationflags": 0x08000000} if os.name == "nt" else {}
                    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, **popen_kw)

                    def feed_stdin():
                        try:
                            while True:
                                chunk = resp.read1(32768) if hasattr(resp, "read1") else resp.read(32768)
                                if not chunk:
                                    break
                                proc.stdin.write(chunk)
                                proc.stdin.flush()
                        except Exception:
                            pass
                        finally:
                            try:
                                proc.stdin.close()
                            except Exception:
                                pass

                    t = threading.Thread(target=feed_stdin, daemon=True)
                    t.start()

                    self.send_response(200)
                    self.send_header("Content-Type", "video/mp2t")
                    self.send_header("Cache-Control", "no-store")
                    self.send_header("X-Accel-Buffering", "no")
                    self.send_header("X-Kibangou-Quality", req_quality)
                    self.send_header("X-Kibangou-Transcoded", "ffmpeg-pipe")
                    self.send_header("Connection", "close")
                    self.end_headers()
                    headers_sent = True
                    stdout_fd = proc.stdout.fileno()
                    try:
                        while True:
                            out_chunk = os.read(stdout_fd, 16384)
                            if not out_chunk:
                                break
                            self.wfile.write(out_chunk)
                    except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, ConnectionError, OSError):
                        pass
                    finally:
                        try:
                            proc.kill()
                            proc.wait(timeout=2)
                        except Exception:
                            pass
                    return

                self.send_response(resp.status)
                self.send_header("Content-Type", ctype)
                self.send_header("Cache-Control", "no-store")
                self.send_header("X-Accel-Buffering", "no")
                if is_download:
                    self.send_header("Content-Disposition", build_content_disposition(requested_filename, final_url, ctype))
                if resp.headers.get("Content-Range"):
                    self.send_header("Content-Range", resp.headers.get("Content-Range"))
                if resp.headers.get("Accept-Ranges"):
                    self.send_header("Accept-Ranges", resp.headers.get("Accept-Ranges"))
                elif not is_hls_hint and not is_ts_hint:
                    self.send_header("Accept-Ranges", "bytes")
                if resp.headers.get("ETag"):
                    self.send_header("ETag", resp.headers.get("ETag"))
                if resp.headers.get("Last-Modified"):
                    self.send_header("Last-Modified", resp.headers.get("Last-Modified"))
                clength = resp.headers.get("Content-Length")
                if clength:
                    self.send_header("Content-Length", clength)
                else:
                    self.send_header("Connection", "close")
                self.end_headers()
                headers_sent = True
                while True:
                    chunk = resp.read1(32768) if hasattr(resp, "read1") else resp.read(32768)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, ConnectionError):
            return
        except urllib.error.HTTPError as e:
            if not headers_sent:
                if e.code == 426 and not is_download:
                    try:
                        relay_hdrs = dict(headers)
                        if "Range" not in relay_hdrs and method != "HEAD":
                            relay_hdrs["Range"] = f"bytes=0-{STREAM_CHUNK_BYTES - 1}"
                        _ensure_node_bridge()
                        rel_req = urllib.request.Request(
                            f"http://127.0.0.1:{NODE_BRIDGE_PORT}/__invoke",
                            data=json.dumps({
                                "mode": "relay_chunk",
                                "url": target_url,
                                "method": method,
                                "headers": relay_hdrs,
                            }).encode("utf-8"),
                            headers={"Content-Type": "application/json; charset=utf-8", "X-Bridge-Secret": NODE_BRIDGE_SECRET},
                            method="POST",
                        )
                        with urllib.request.urlopen(rel_req, timeout=18) as rr:
                            rel_res = json.loads(rr.read().decode("utf-8"))
                        rel_status = int(rel_res.get("status") or 502)
                        rel_hdrs = rel_res.get("headers") or {}
                        rel_bytes = base64.b64decode(rel_res.get("bodyB64") or "") if rel_res.get("bodyB64") else b""
                        if 200 <= rel_status < 400 and (method == "HEAD" or len(rel_bytes) > 0):
                            self.send_response(rel_status)
                            self.send_header("Content-Type", rel_hdrs.get("content-type", "application/octet-stream"))
                            self.send_header("Cache-Control", "no-store")
                            if rel_hdrs.get("content-range"):
                                self.send_header("Content-Range", rel_hdrs["content-range"])
                            if rel_hdrs.get("accept-ranges"):
                                self.send_header("Accept-Ranges", rel_hdrs["accept-ranges"])
                            self.send_header("Content-Length", str(len(rel_bytes)) if method != "HEAD" else str(rel_hdrs.get("content-length", "0")))
                            self.end_headers()
                            headers_sent = True
                            if method != "HEAD" and rel_bytes:
                                self.wfile.write(rel_bytes)
                            return
                    except Exception:
                        pass
                if e.code == 416:
                    self.send_response(416)
                    if e.headers and e.headers.get("Content-Range"):
                        self.send_header("Content-Range", e.headers.get("Content-Range"))
                    self.send_header("Accept-Ranges", "bytes")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                elif is_download:
                    err_body = json.dumps({"error": "Flux vidéo indisponible pour téléchargement.", "upstreamStatus": e.code}).encode("utf-8")
                    self.send_response(e.code)
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Length", str(len(err_body)))
                    self.end_headers()
                    if method != "HEAD":
                        self.wfile.write(err_body)
                else:
                    self.send_response(e.code)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
        except Exception:
            if not headers_sent:
                self.send_response(502)
                self.send_header("Content-Length", "0")
                self.end_headers()

    def handle_branded_download(self):
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query)
        if (qs.get("ping") or [""])[0] == "1":
            body = json.dumps({"ok": bool(FFMPEG_BIN), "branded": bool(FFMPEG_BIN)}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        raw_target = (qs.get("u") or qs.get("url") or [""])[0]
        target_url = validate_public_stream_url(raw_target)
        if not target_url:
            self.send_response(400)
            self.end_headers()
            return
        requested_filename = (qs.get("filename") or [""])[0]
        intro_path, wm_path = ensure_kib_brand_assets()
        if not FFMPEG_BIN or not intro_path or not wm_path:
            self.handle_stream("GET")
            return

        custom_hdrs = {}
        h_token = (qs.get("h") or [""])[0]
        if not h_token:
            m = re.search(r"/h_([A-Za-z0-9_-]+)", parsed.path)
            if m:
                h_token = m.group(1)
        if h_token:
            try:
                b64 = h_token.replace("-", "+").replace("_", "/")
                b64 += "=" * ((4 - len(b64) % 4) % 4)
                parsed_custom = json.loads(base64.b64decode(b64).decode("utf-8"))
                if isinstance(parsed_custom, dict):
                    custom_hdrs = parsed_custom
            except Exception:
                pass

        ua_str = custom_hdrs.get("User-Agent") or custom_hdrs.get("user-agent") or CHROME_UA
        hdr_lines = "".join(
            f"{k}: {v}\r\n"
            for k, v in custom_hdrs.items()
            if k.lower() in ("referer", "origin", "cookie", "accept", "accept-language") and isinstance(v, str)
        )
        popen_kw = {"creationflags": 0x08000000} if os.name == "nt" else {}
        out_w, out_h, has_audio = 1280, 720, True
        if FFPROBE_BIN:
            try:
                p_cmd = [FFPROBE_BIN, "-v", "error", "-user_agent", ua_str]
                if hdr_lines:
                    p_cmd += ["-headers", hdr_lines]
                p_cmd += ["-show_entries", "stream=codec_type,width,height", "-of", "json", target_url]
                pr = subprocess.run(p_cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=10, **popen_kw)
                if pr.returncode == 0 and pr.stdout:
                    pdata = json.loads(pr.stdout)
                    streams = pdata.get("streams") or []
                    v_st = next((s for s in streams if s.get("codec_type") == "video" and s.get("width") and s.get("height")), None)
                    has_audio = any(s.get("codec_type") == "audio" for s in streams)
                    if v_st:
                        iw, ih = int(v_st["width"]), int(v_st["height"])
                        if iw > 0 and ih > 0:
                            scale_r = min(1.0, 1280.0 / iw, 720.0 / ih)
                            out_w = max(320, (int(iw * scale_r) // 2) * 2)
                            out_h = max(240, (int(ih * scale_r) // 2) * 2)
            except Exception:
                pass

        wm_h = max(24, min(42, int(out_h * 0.058)))
        in_args = ["-user_agent", ua_str]
        if hdr_lines:
            in_args += ["-headers", hdr_lines]
        in_args += ["-i", target_url]

        vf = (
            f"[0:v]scale={out_w}:{out_h}:force_original_aspect_ratio=decrease,"
            f"pad={out_w}:{out_h}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=30,format=yuv420p[iv];"
            f"[1:v]scale={out_w}:{out_h}:force_original_aspect_ratio=decrease,"
            f"pad={out_w}:{out_h}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=30,format=yuv420p[mv];"
            f"[2:v]scale=-1:{wm_h}[wm];"
            f"[mv][wm]overlay=W-w-14:14[mv_wm];"
            f"[0:a]aresample=44100:async=1,aformat=sample_fmts=fltp:channel_layouts=stereo[ia];"
        )
        if has_audio:
            vf += (
                f"[1:a]aresample=44100:async=1,aformat=sample_fmts=fltp:channel_layouts=stereo[ma];"
                f"[iv][ia][mv_wm][ma]concat=n=2:v=1:a=1[vout][aout]"
            )
            cmd = [
                FFMPEG_BIN, "-hide_banner", "-loglevel", "error",
                "-i", intro_path, *in_args, "-i", wm_path,
                "-filter_complex", vf, "-map", "[vout]", "-map", "[aout]",
                "-c:v", "libx264", "-preset", "ultrafast", "-crf", "24",
                "-c:a", "aac", "-b:a", "128k",
                "-f", "mp4", "-movflags", "frag_keyframe+empty_moov+default_base_moof", "pipe:1",
            ]
        else:
            vf += (
                f"anullsrc=channel_layout=stereo:sample_rate=44100[sil];"
                f"[sil]atrim=duration=36000[ma];"
                f"[iv][ia][mv_wm][ma]concat=n=2:v=1:a=1[vout][aout]"
            )
            cmd = [
                FFMPEG_BIN, "-hide_banner", "-loglevel", "error",
                "-i", intro_path, *in_args, "-i", wm_path,
                "-filter_complex", vf, "-map", "[vout]", "-map", "[aout]",
                "-shortest",
                "-c:v", "libx264", "-preset", "ultrafast", "-crf", "24",
                "-c:a", "aac", "-b:a", "128k",
                "-f", "mp4", "-movflags", "frag_keyframe+empty_moov+default_base_moof", "pipe:1",
            ]

        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, **popen_kw)
        stdout_fd = proc.stdout.fileno()
        first_chunk = b""
        try:
            first_chunk = os.read(stdout_fd, 16384)
        except Exception:
            first_chunk = b""
        if not first_chunk:
            try:
                proc.kill()
                proc.wait(timeout=2)
            except Exception:
                pass
            self.handle_stream("GET")
            return

        base_name = re.sub(r"\.[^.]+$", "", requested_filename or "kibangoutv-video").strip() or "kibangoutv-video"
        mp4_name = base_name + ".mp4"
        self.send_response(200)
        self.send_header("Content-Type", "video/mp4")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Disposition", build_content_disposition(mp4_name, mp4_name, "video/mp4"))
        self.send_header("Connection", "close")
        self.end_headers()
        try:
            self.wfile.write(first_chunk)
            while True:
                chunk = os.read(stdout_fd, 32768)
                if not chunk:
                    break
                self.wfile.write(chunk)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, ConnectionError, OSError):
            pass
        finally:
            try:
                proc.kill()
                proc.wait(timeout=2)
            except Exception:
                pass

    def forward_proxy(self, method="GET", body=None, fallback_to_logo=False):
        target_url = validate_public_stream_url(self.clean_target_url(self.path))
        if not target_url:
            if fallback_to_logo:
                self.serve_fallback_logo()
                return
            err_bytes = json.dumps({"error": "URL cible invalide ou bloquée (protection SSRF)."}).encode("utf-8")
            self.send_response(400)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(err_bytes)))
            self.end_headers()
            self.wfile.write(err_bytes)
            return

        try:
            if method == "GET" and ("/live/resolve" in target_url or "/vod/resolve" in target_url):
                is_live = "/live/resolve" in target_url
                status, data, raw_text, cache_hit = resolve_vavoo_cached(target_url, is_live=is_live)
                self.send_response(status)
                self.send_header("X-Final-Url", target_url)
                self.send_header("X-Kibangou-Cache", "HIT" if cache_hit else "MISS")
                self.send_header("Content-Type", "application/json; charset=utf-8")
                if 200 <= status < 300 and data and data.get("url"):
                    self.send_header("Cache-Control", "private, max-age=30")
                payload = json.dumps(data).encode("utf-8") if data is not None else (raw_text or "").encode("utf-8")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)
                return

            custom_headers = None
            if "X-Proxy-Headers" in self.headers:
                try:
                    custom_headers = json.loads(self.headers["X-Proxy-Headers"])
                except Exception:
                    pass

            base_headers = {
                "User-Agent": "VAVOO/2.6" if "vavoo" in target_url else CHROME_UA,
                "Accept": "*/*",
                "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.8",
            }
            if "Content-Type" in self.headers:
                base_headers["Content-Type"] = self.headers["Content-Type"]
            if "Range" in self.headers:
                base_headers["Range"] = self.headers["Range"]

            headers = merge_headers_ci(base_headers, custom_headers)

            is_vavoo_cat = method == "GET" and "vavoo.top/live/catalog/" in target_url
            if is_vavoo_cat:
                with PROXY_CATALOG_LOCK:
                    c_entry = PROXY_CATALOG_CACHE.get(target_url)
                if c_entry and (time.time() - c_entry["ts"]) < PROXY_CATALOG_FRESH_TTL:
                    c_bytes = c_entry["data"]
                    self.send_response(200)
                    self.send_header("X-Final-Url", c_entry.get("final_url", target_url))
                    self.send_header("X-Kibangou-Cache", "HIT")
                    self.send_header("Content-Type", c_entry.get("ctype", "application/json; charset=utf-8"))
                    self.send_header("Content-Length", str(len(c_bytes)))
                    self.end_headers()
                    self.wfile.write(c_bytes)
                    return

            req = urllib.request.Request(target_url, data=body, headers=headers, method=method)

            with safe_urlopen(req, timeout=20) as resp:
                final_url = resp.geturl() or target_url
                ctype = resp.headers.get("Content-Type", "")
                is_m3u8 = final_url.split("?", 1)[0].lower().endswith(".m3u8") or target_url.split("?", 1)[0].lower().endswith(".m3u8") or "mpegurl" in ctype.lower()
                is_source = "/vod/source/" in target_url or "/vod/source/" in final_url

                if is_m3u8:
                    content = resp.read()
                    global LAST_STREAM_BASE
                    LAST_STREAM_BASE = final_url.split("?", 1)[0].rsplit("/", 1)[0] + "/"
                    content = rewrite_m3u8(content, final_url)
                    self.send_response(resp.status)
                    self.send_header("X-Final-Url", final_url)
                    self.send_header("Content-Type", "application/vnd.apple.mpegurl")
                    self.send_header("Content-Length", str(len(content)))
                    self.end_headers()
                    self.wfile.write(content)
                elif is_vavoo_cat and 200 <= resp.status < 300:
                    content = resp.read()
                    if content:
                        with PROXY_CATALOG_LOCK:
                            PROXY_CATALOG_CACHE[target_url] = {
                                "ts": time.time(),
                                "data": content,
                                "ctype": ctype or "application/json; charset=utf-8",
                                "final_url": final_url,
                            }
                    self.send_response(resp.status)
                    self.send_header("X-Final-Url", final_url)
                    self.send_header("Content-Type", ctype if ctype else "application/json; charset=utf-8")
                    self.send_header("Content-Length", str(len(content)))
                    self.end_headers()
                    self.wfile.write(content)
                elif is_source:
                    content = resp.read()
                    content = prioritize_french_sources(content)
                    self.send_response(resp.status)
                    self.send_header("X-Final-Url", final_url)
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Length", str(len(content)))
                    self.end_headers()
                    self.wfile.write(content)
                elif "/resolve" in target_url or "/resolve" in final_url or "/client-fetch" in target_url or "/client-fetch" in final_url:
                    content = resp.read()
                    try:
                        data = json.loads(content.decode("utf-8"))
                        normalize_resolved_playback(data, "/live/resolve" in target_url)
                        content = json.dumps(data).encode("utf-8")
                    except Exception as e:
                        print("Error handling resolve json in server.py:", e)
                    self.send_response(resp.status)
                    self.send_header("X-Final-Url", final_url)
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Length", str(len(content)))
                    self.end_headers()
                    self.wfile.write(content)
                else:
                    clength = resp.headers.get("Content-Length")
                    self.send_response(resp.status)
                    self.send_header("X-Final-Url", final_url)
                    self.send_header("Content-Type", ctype if ctype else "application/octet-stream")
                    if clength:
                        self.send_header("Content-Length", clength)
                    else:
                        self.send_header("Connection", "close")
                    self.end_headers()

                    while True:
                        chunk = resp.read1(32768) if hasattr(resp, "read1") else resp.read(32768)
                        if not chunk:
                            break
                        try:
                            self.wfile.write(chunk)
                        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, ConnectionError, OSError):
                            break

        except Exception as e:
            if fallback_to_logo:
                self.serve_fallback_logo()
                return
            if method == "GET" and "vavoo.top/live/catalog/" in target_url:
                with PROXY_CATALOG_LOCK:
                    c_entry = PROXY_CATALOG_CACHE.get(target_url)
                if c_entry and (time.time() - c_entry["ts"]) < PROXY_CATALOG_STALE_TTL:
                    c_bytes = c_entry["data"]
                    self.send_response(200)
                    self.send_header("X-Final-Url", c_entry.get("final_url", target_url))
                    self.send_header("X-Kibangou-Cache", "STALE")
                    self.send_header("Content-Type", c_entry.get("ctype", "application/json; charset=utf-8"))
                    self.send_header("Content-Length", str(len(c_bytes)))
                    self.end_headers()
                    self.wfile.write(c_bytes)
                    return
            if isinstance(e, urllib.error.HTTPError):
                try:
                    err_content = e.read()
                except Exception:
                    err_content = b""
                out_err = err_content if err_content else f'{{"error": "{e.reason}"}}\n'.encode("utf-8")
                self.send_response(e.code)
                ctype = e.headers.get("Content-Type", "application/json") if e.headers else "application/json"
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(out_err)))
                self.end_headers()
                self.wfile.write(out_err)
            else:
                try:
                    out_err = f'{{"error": "{str(e)}"}}\n'.encode("utf-8")
                    self.send_response(502)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(out_err)))
                    self.end_headers()
                    self.wfile.write(out_err)
                except Exception:
                    pass

    def handle_web_api(self, module_path, method, raw_url, body_bytes=b""):
        try:
            headers_dict = {k.lower(): v for k, v in self.headers.items()}
            import_target = "./" + module_path.lstrip("/")
            payload = invoke_node_bridge(
                "web",
                import_target,
                method=method,
                url=raw_url,
                headers=headers_dict,
                body_bytes=body_bytes,
                timeout=20,
            )
            status_code = int(payload.get("status", 200))
            out_bytes = str(payload.get("body", "")).encode("utf-8")
            self.send_response(status_code)
            for hk, hv in (payload.get("headers") or {}).items():
                if hk.lower() in ("content-length", "transfer-encoding", "set-cookie"):
                    continue
                self.send_header(hk, hv)
            for sc in (payload.get("setCookies") or []):
                self.send_header("Set-Cookie", sc)
            self.send_header("Content-Length", str(len(out_bytes)))
            self.end_headers()
            self.wfile.write(out_bytes)
        except Exception as e:
            err_bytes = json.dumps({"error": str(e)}).encode("utf-8")
            self.send_response(500)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(err_bytes)))
            self.end_headers()
            self.wfile.write(err_bytes)

    def _is_forbidden_static_path(self, raw_path):
        clean = urllib.parse.unquote(raw_path.split("?", 1)[0]).replace("\\", "/").lower()
        segs = [s for s in clean.split("/") if s]
        if any(s.startswith(".") for s in segs):
            return True
        if segs and segs[0] in ("scripts", "supabase", "node_modules", "apps", "docs", "tests", "workers"):
            return True
        if len(segs) >= 2 and segs[0] == "api" and (
            segs[1].startswith("_") or clean.endswith((".js", ".mjs", ".ts", ".json", ".map"))
        ):
            return True
        if clean.endswith((".py", ".env", ".keystore", ".pem", ".key", ".p12", ".jks", ".sql", ".log", ".bak")):
            return True
        return False

    def do_GET(self):
        clean_path = self.path.split("?", 1)[0].rstrip("/")
        if self._is_forbidden_static_path(clean_path):
            self.send_response(403)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if clean_path == "/api/health":
            payload = json.dumps({"ok": True, "service": "kibangoutv", "ts": int(time.time())}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return
        if clean_path == "/api/branded-download" or clean_path.startswith("/api/branded-download/"):
            self.handle_branded_download()
            return
        req_host = (self.headers.get("Host") or "").split(":", 1)[0].lower()
        is_admin_subdomain = req_host.startswith("admin.") or req_host.startswith("kibangoumboungoujustesatisfait0647307010002.")
        is_local_dev = req_host in ("localhost", "127.0.0.1")

        if clean_path in ("/downloads", "/download") and not is_admin_subdomain:
            self.path = "/download.html"
        elif is_admin_subdomain and clean_path in ("", "/", "/index.html", "/styles.css", "/app.js"):
            target_sub = "/index.html" if clean_path in ("", "/") else clean_path
            self.path = f"/admin-app{target_sub}"
        elif clean_path.startswith("/admin-app") and not (is_admin_subdomain or is_local_dev):
            self.send_error(404, "Not Found")
            return
        elif clean_path == "/admin-app" and is_local_dev:
            self.path = "/admin-app/index.html"
        elif clean_path == "/kibangoumboungoujustesatisfait0647307010002":
            if is_local_dev:
                self.send_response(302)
                self.send_header("Location", "/admin-app/")
                self.end_headers()
                return
            self.send_error(404, "Not Found")
            return

        web_api_map = {
            "/api/admin": "api/admin.js",
            "/api/auth": "api/auth.js",
            "/api/auth/google": "api/auth.js?action=google",
            "/api/auth/google/callback": "api/auth.js?action=google_callback",
            "/api/rewards": "api/rewards.js",
            "/api/daily": "api/rewards.js",
            "/api/missions": "api/rewards.js",
            "/api/monetization": "api/rewards.js",
            "/api/telemetry": "api/telemetry.js",
            "/api/saspay": "api/saspay.js",
            "/api/easyplay": "api/easyplay.js",
        }
        if clean_path in web_api_map:
            mapped = web_api_map[clean_path]
            mod_file = mapped.split("?", 1)[0]
            if "?" in mapped:
                extra_qs = self.path.split("?", 1)[1] if "?" in self.path else ""
                url_override = "/" + mapped + (f"&{extra_qs}" if extra_qs else "")
            else:
                url_override = self.path
            self.handle_web_api(mod_file, "GET", url_override)
            return
        if clean_path == "/sw.js":
            sw_file = os.path.join(DIRECTORY, "sw.js")
            if os.path.isfile(sw_file):
                with open(sw_file, "rb") as f:
                    data = f.read()
                self.send_response(200)
                self.send_header("Content-Type", "application/javascript; charset=utf-8")
                self.send_header("Service-Worker-Allowed", "/")
                self.send_header("Cache-Control", "no-cache, no-store, must-revalidate")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return

        if clean_path in ["/manifest.webmanifest", "/manifest.json"]:
            m_name = "manifest.webmanifest" if clean_path == "/manifest.webmanifest" else "manifest.json"
            m_file = os.path.join(DIRECTORY, m_name)
            if os.path.isfile(m_file):
                with open(m_file, "rb") as f:
                    data = f.read()
                self.send_response(200)
                self.send_header("Content-Type", "application/manifest+json; charset=utf-8")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return

        if any(p in self.path for p in ["/kibangou-addon/", "/french-addon/", "/adult-addon/"]):
            self.path = re.sub(r"\?v=[^/]+/?", "", self.path)

        clean_path = self.path.split("?", 1)[0].rstrip("/")
        if clean_path == "/api/catalog":
            try:
                hdrs_dict = {k.lower(): v for k, v in self.headers.items()}
                payload = invoke_node_bridge("express", "./api/catalog.js", method="GET", url=self.path, headers=hdrs_dict, timeout=30)
                out_bytes = str(payload.get("body", "{}")).encode("utf-8")
                self.send_response(int(payload.get("status", 200)))
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Content-Length", str(len(out_bytes)))
                self.end_headers()
                self.wfile.write(out_bytes)
                return
            except Exception as e:
                err_bytes = json.dumps({"ok": False, "error": str(e)}).encode("utf-8")
                self.send_response(500)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(err_bytes)))
                self.end_headers()
                self.wfile.write(err_bytes)
                return

        if clean_path == "/api/epg":
            try:
                qs_part = self.path.split("?", 1)[1] if "?" in self.path else ""
                epg_url = "/api/catalog?epg=1" + (f"&{qs_part}" if qs_part else "")
                hdrs_dict = {k.lower(): v for k, v in self.headers.items()}
                payload = invoke_node_bridge("express", "./api/catalog.js", method="GET", url=epg_url, headers=hdrs_dict, timeout=25)
                out_bytes = str(payload.get("body", "")).encode("utf-8")
                self.send_response(int(payload.get("status", 200)))
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Cache-Control", "public, max-age=120")
                self.send_header("Content-Length", str(len(out_bytes)))
                self.end_headers()
                self.wfile.write(out_bytes)
                return
            except Exception as e:
                err_bytes = json.dumps({"ok": False, "error": str(e), "programs": []}).encode("utf-8")
                self.send_response(500)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(err_bytes)))
                self.end_headers()
                self.wfile.write(err_bytes)
                return

        if clean_path == "/api/football":
            try:
                qs_part = self.path.split("?", 1)[1] if "?" in self.path else ""
                fb_url = "/api/catalog?football=1" + (f"&{qs_part}" if qs_part else "")
                hdrs_dict = {k.lower(): v for k, v in self.headers.items()}
                payload = invoke_node_bridge("express", "./api/catalog.js", method="GET", url=fb_url, headers=hdrs_dict, timeout=25)
                out_bytes = str(payload.get("body", "")).encode("utf-8")
                self.send_response(int(payload.get("status", 200)))
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Content-Length", str(len(out_bytes)))
                self.end_headers()
                self.wfile.write(out_bytes)
                return
            except Exception as e:
                err_bytes = json.dumps({"ok": False, "error": str(e), "matches": []}).encode("utf-8")
                self.send_response(500)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(err_bytes)))
                self.end_headers()
                self.wfile.write(err_bytes)
                return

        if clean_path in ("/api/movibox", "/api/ai"):
            try:
                hdrs_dict = {k.lower(): v for k, v in self.headers.items()}
                target_mod = "./api/ai.js" if clean_path == "/api/ai" else "./api/movibox.js"
                payload = invoke_node_bridge("express", target_mod, method="GET", url=self.path, headers=hdrs_dict, timeout=25)
                out_bytes = str(payload.get("body", "")).encode("utf-8")
                resp_headers = payload.get("headers") or {}
                self.send_response(int(payload.get("status", 200)))
                self.send_header("Content-Type", resp_headers.get("Content-Type", "application/json; charset=utf-8"))
                self.send_header("Access-Control-Allow-Origin", "*")
                if resp_headers.get("Cache-Control"):
                    self.send_header("Cache-Control", resp_headers.get("Cache-Control"))
                self.send_header("Content-Length", str(len(out_bytes)))
                self.end_headers()
                self.wfile.write(out_bytes)
                return
            except Exception as e:
                err_bytes = json.dumps({"error": str(e)}).encode("utf-8")
                self.send_response(500)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(err_bytes)))
                self.end_headers()
                self.wfile.write(err_bytes)
                return

        addon_manifest_map = {
            "/kibangou-addon": ("kibangou-addon", os.path.join(DIRECTORY, "kibangou-addon", "mhub-addon.json")),
            "/kibangou-addon/mhub-addon.json": ("kibangou-addon", os.path.join(DIRECTORY, "kibangou-addon", "mhub-addon.json")),
            "/french-addon": ("french-addon", os.path.join(DIRECTORY, "french-addon", "mhub-addon.json")),
            "/french-addon/mhub-addon.json": ("french-addon", os.path.join(DIRECTORY, "french-addon", "mhub-addon.json")),
            "/adult-addon": ("adult-addon", os.path.join(DIRECTORY, "adult-addon", "mhub-addon.json")),
            "/adult-addon/mhub-addon.json": ("adult-addon", os.path.join(DIRECTORY, "adult-addon", "mhub-addon.json")),
        }
        if clean_path in addon_manifest_map:
            manifest_name, manifest_file = addon_manifest_map[clean_path]
            try:
                hdrs_dict = {k.lower(): v for k, v in self.headers.items()}
                payload = invoke_node_bridge(
                    "express",
                    "./api/catalog.js",
                    method="GET",
                    url=f"/api/catalog?manifest={manifest_name}",
                    headers=hdrs_dict,
                    query={"manifest": manifest_name},
                    timeout=15,
                )
                raw_body = payload.get("body", "")
                if raw_body:
                    out_bytes = raw_body.encode("utf-8")
                    self.send_response(int(payload.get("status", 200)))
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Cache-Control", "no-store")
                    self.send_header("Content-Length", str(len(out_bytes)))
                    self.end_headers()
                    self.wfile.write(out_bytes)
                    return
            except Exception as e:
                print("Dynamic manifest bridge error:", e)
            if os.path.isfile(manifest_file):
                try:
                    with open(manifest_file, "rb") as f:
                        data = f.read()
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Cache-Control", "no-store")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                    return
                except Exception as e:
                    print("Error serving addon manifest:", e)

        for addon_prefix in ["/kibangou-addon/catalog/", "/french-addon/catalog/", "/adult-addon/catalog/"]:
            if addon_prefix in clean_path:
                addon_name = addon_prefix.split("/")[1]
                sub_catalog = clean_path.split(addon_prefix, 1)[1].replace(".json", "")
                qs_check = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
                has_search_q = bool(qs_check.get("search") or qs_check.get("q") or qs_check.get("query"))
                is_blended_vod = sub_catalog in (
                    "video/movie",
                    "series/series",
                    "video/films-vf",
                    "video/boxoffice-fr",
                    "video/comedies-fr",
                    "series/series-vf",
                )
                is_season_ep_cat = "movibox_se__" in sub_catalog
                is_live_cat = sub_catalog.startswith("live/")
                if (addon_name in ("kibangou-addon", "french-addon", "adult-addon") and (sub_catalog.startswith("video/") or sub_catalog.startswith("series/") or (addon_name in ("kibangou-addon", "adult-addon") and is_live_cat))):
                    try:
                        cat_parts = sub_catalog.split("/", 1)
                        hdrs_dict = {k.lower(): v for k, v in self.headers.items()}
                        payload = invoke_node_bridge(
                            "express",
                            "./api/catalog.js",
                            method="GET",
                            url=self.path,
                            headers=hdrs_dict,
                            query={"addon": addon_name, "type": cat_parts[0], "id": cat_parts[1]},
                            timeout=30,
                        )
                        raw_body = payload.get("body", "")
                        if raw_body:
                            out_bytes = raw_body.encode("utf-8")
                            self.send_response(int(payload.get("status", 200)))
                            self.send_header("Content-Type", "application/json; charset=utf-8")
                            self.send_header("Cache-Control", "public, max-age=120")
                            self.send_header("Content-Length", str(len(out_bytes)))
                            self.end_headers()
                            self.wfile.write(out_bytes)
                            return
                    except Exception as e:
                        print("Server.py VOD catalog merge error:", e)
                cat_file = os.path.join(DIRECTORY, addon_name, "catalog", sub_catalog + ".json")
                if os.path.isfile(cat_file):
                    try:
                        with open(cat_file, "r", encoding="utf-8") as f:
                            cat_data = json.load(f)
                        items = cat_data.get("items", []) if isinstance(cat_data, dict) else (cat_data if isinstance(cat_data, list) else [])

                        qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
                        cat_filter = (
                            qs.get("filter.category", [""])[0]
                            or qs.get("filter[category]", [""])[0]
                            or qs.get("category", [""])[0]
                        )
                        if cat_filter and cat_filter.lower() not in ["all", "tous"]:
                            cf_lower = cat_filter.lower().strip()
                            items = [
                                it for it in items
                                if cf_lower in (it.get("category") or "").lower()
                                or cf_lower in (it.get("group") or "").lower()
                                or cf_lower in (it.get("name") or "").lower()
                                or any(cf_lower in str(g).lower() for g in it.get("genres", []))
                                or any(cf_lower in str(t).lower() for t in it.get("tags", []))
                            ]

                        country_filter = (
                            qs.get("filter.country", [""])[0]
                            or qs.get("filter[country]", [""])[0]
                            or qs.get("country", [""])[0]
                        )
                        if country_filter and country_filter.lower() not in ["all", "tous"]:
                            co_lower = country_filter.lower().strip()
                            items = [
                                it for it in items
                                if co_lower in (it.get("country") or "").lower()
                                or co_lower == (it.get("category") or "").lower()
                                or any(co_lower == str(t).lower() for t in it.get("tags", []))
                            ]

                        search_q = qs.get("search", [""])[0] or qs.get("q", [""])[0] or qs.get("query", [""])[0]
                        if search_q:
                            sq_lower = search_q.lower().strip()
                            items = [
                                it for it in items
                                if sq_lower in (it.get("name") or "").lower()
                                or sq_lower in (it.get("description") or "").lower()
                                or sq_lower in (it.get("category") or it.get("group") or "").lower()
                                or any(sq_lower in str(t).lower() for t in it.get("tags", []))
                            ]

                        sort_by = (qs.get("sort", [""])[0] or "").lower()
                        if sort_by in ("name", "a-z"):
                            items = sorted(items, key=lambda it: (it.get("name") or "").lower())

                        out_bytes = json.dumps({"items": items}, ensure_ascii=False).encode("utf-8")
                        self.send_response(200)
                        self.send_header("Content-Type", "application/json; charset=utf-8")
                        self.send_header("Content-Length", str(len(out_bytes)))
                        self.end_headers()
                        self.wfile.write(out_bytes)
                        return
                    except Exception as e:
                        print("Error serving catalog in server.py:", e)

        if clean_path.startswith("/tmdb:") or clean_path.startswith("/imdb:"):
            clean_id = clean_path.lstrip("/").split("?")[0].replace(".json", "")
            for mt in ["video", "series"]:
                tmdb_url = f"https://www.mhub.mx/tmdb/item/{mt}/{clean_id}.json"
                try:
                    req = urllib.request.Request(tmdb_url, headers={"User-Agent": "Mozilla/5.0"})
                    with urllib.request.urlopen(req, timeout=4) as tr:
                        data = tr.read()
                        self.send_response(200)
                        self.send_header("Content-Type", "application/json; charset=utf-8")
                        self.send_header("Content-Length", str(len(data)))
                        self.end_headers()
                        self.wfile.write(data)
                        return
                except Exception:
                    pass

        if self.path.startswith("/api/live-ts/"):
            self.handle_live_ts("GET")
            return

        if (".ts" in self.path or ".m3u8" in self.path) and not self.path.startswith("/api/proxy?url=") and not self.path.startswith("/api/stream") and not self.path.startswith("/api/live-ts/"):
            seg_name = self.path.split("?", 1)[0].split("/")[-1]
            if LAST_STREAM_BASE and seg_name:
                abs_target = urllib.parse.urljoin(LAST_STREAM_BASE, seg_name)
                self.path = f"/api/proxy?url={urllib.parse.quote(abs_target)}"
                self.forward_proxy("GET")
                return

        if any(p in self.path for p in ["/kibangou-addon/resolve", "/french-addon/resolve", "/adult-addon/resolve", "/api/resolve"]) or self.path.startswith("/resolve"):
            parsed_res = urllib.parse.urlparse(self.path)
            qs = urllib.parse.parse_qs(parsed_res.query)
            play_url = (qs.get("url") or [""])[0]
            if not play_url:
                self.send_response(400)
                self.end_headers()
                return
            bypass = (qs.get("nocache") or [""])[0] == "1"
            try:
                if "easyapi.sh/live/play/" in play_url or "easyapi.sh/easyplay/" in play_url or "iptv-src:" in play_url or "iptv-adult-src:" in play_url or play_url.startswith("mobikora:") or play_url.startswith("movibox-live:") or play_url.startswith("koraarena:") or play_url.startswith("koorallc:"):
                    hdrs_dict = {k.lower(): v for k, v in self.headers.items()}
                    payload = invoke_node_bridge(
                        "express",
                        "./api/resolve.js",
                        method="GET",
                        url=self.path,
                        headers=hdrs_dict,
                        query={"url": play_url},
                        timeout=35,
                    )
                    status = int(payload.get("status") or 502)
                    raw_body = str(payload.get("body") or "")
                    try:
                        data = json.loads(raw_body) if raw_body else None
                    except Exception:
                        data = None
                    is_easyplay_req = "easyapi.sh/live/play/" in play_url or "easyapi.sh/easyplay/" in play_url
                    is_ts_resolved = (
                        isinstance(data, dict)
                        and str(data.get("url") or "").startswith("http")
                        and (
                            data.get("streamFormat") == "ts"
                            or data.get("format") == "ts"
                            or is_easyplay_req
                            or ".ts" in str(data.get("url")).split("?", 1)[0].lower()
                        )
                    )
                    if 200 <= status < 300 and is_ts_resolved:
                        ua = (data.get("headers") or {}).get("User-Agent") or ("VAVOO/2.6" if "vavoo" in str(data.get("url")).lower() else "EasyPlay-LiveTV/1.0")
                        sid = start_live_ts_hls(data["url"], ua)
                        if sid:
                            req_host = self.headers.get("X-Forwarded-Host") or self.headers.get("Host") or f"127.0.0.1:{PORT}"
                            req_proto = (self.headers.get("X-Forwarded-Proto") or "http").split(",")[0].strip()
                            data = {
                                "url": f"{req_proto}://{req_host}/api/live-ts/{sid}/index.m3u8",
                                "proxy": False,
                                "streamFormat": "hls",
                            }
                        elif ".ts" in str(data.get("url")).split("?", 1)[0].lower():
                            status = 502
                            data = {"error": "Flux TS live indisponible"}
                    resp_bytes = json.dumps(data).encode("utf-8") if data is not None else raw_body.encode("utf-8")
                    self.send_response(status)
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Cache-Control", "no-store")
                    self.send_header("Content-Length", str(len(resp_bytes)))
                    self.end_headers()
                    self.wfile.write(resp_bytes)
                    return
                is_live = "/live/play/" in play_url or "vavoo" in play_url
                vavoo_resolve = f"https://vavoo.top/{'live' if is_live else 'vod'}/resolve?url={urllib.parse.quote(play_url)}"
                status, data, raw_text, cache_hit = resolve_vavoo_cached(vavoo_resolve, is_live=is_live, bypass_cache=bypass)
                resp_bytes = json.dumps(data).encode("utf-8") if data is not None else (raw_text or "").encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("X-Kibangou-Cache", "HIT" if cache_hit else "MISS")
                if 200 <= status < 300 and data and data.get("url"):
                    self.send_header("Cache-Control", "private, max-age=30")
                self.send_header("Content-Length", str(len(resp_bytes)))
                self.end_headers()
                self.wfile.write(resp_bytes)
                return
            except Exception as e:
                print("Resolve error:", e)
                self.send_response(502)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps({"error": str(e)}).encode("utf-8"))
                return

        if self.path.startswith("/api/live-ts/"):
            self.handle_live_ts("GET")
            return

        if self.path.startswith("/api/stream"):
            self.handle_stream("GET")
            return

        if self.path.startswith("/get?url=") or self.path.startswith("/get?"):
            raw = self.path.split("url=", 1)[1] if "url=" in self.path else ""
            raw = raw.split("&", 1)[0]
            target = urllib.parse.unquote(raw)

            if not target or target in ("/logo.svg", "logo.svg", "/logo.webp", "logo.webp") or target.endswith(("/logo.svg", "/logo.webp")):
                self.serve_fallback_logo()
                return

            if "/live2/logo/" in target or "/live/logo/" in target:
                logo_name = target.split("logo/", 1)[1]
                target = f"https://vavoo.top/live2/logo/{logo_name}"

            self.path = f"/api/proxy?url={urllib.parse.quote(target)}"
            self.forward_proxy("GET", fallback_to_logo=True)
            return

        if self.path.startswith("/live2/logo/") or self.path.startswith("/live/logo/"):
            logo_name = self.path.split("logo/", 1)[1]
            target = f"https://vavoo.top/live2/logo/{logo_name}"
            self.path = f"/api/proxy?url={urllib.parse.quote(target)}"
            self.forward_proxy("GET", fallback_to_logo=True)
            return

        if self.path.startswith("/api/proxy?url="):
            self.forward_proxy("GET")
            return

        unquoted_path = urllib.parse.unquote(self.path)
        matching_addon_item = None
        for prefix in ["/kibangou-addon/item/", "/french-addon/item/", "/adult-addon/item/"]:
            if prefix in unquoted_path:
                matching_addon_item = prefix
                break

        if matching_addon_item or unquoted_path.startswith("/item/"):
            if matching_addon_item:
                sub_path = unquoted_path.split(matching_addon_item, 1)[1]
            else:
                sub_path = unquoted_path.split("/item/", 1)[1]

            clean_sub = sub_path.split("?", 1)[0].replace(".json", "")
            safe_sub = clean_sub.replace(":", "_")
            for addon_dir in ["kibangou-addon", "french-addon", "adult-addon"]:
                for cand_name in (clean_sub, safe_sub):
                    local_json = os.path.join(DIRECTORY, addon_dir, "item", cand_name + ".json")
                    if os.path.isfile(local_json):
                        try:
                            with open(local_json, "rb") as f:
                                data = f.read()
                            self.send_response(200)
                            self.send_header("Content-Type", "application/json; charset=utf-8")
                            self.send_header("Content-Length", str(len(data)))
                            self.end_headers()
                            self.wfile.write(data)
                            return
                        except Exception as e:
                            print("Error serving local item:", e)

            req_type = "video"
            req_id = clean_sub
            if "/" in clean_sub:
                parts = clean_sub.split("/", 1)
                req_type = parts[0]
                req_id = parts[1]
            if req_id.startswith(("movibox:", "fs:", "fsser:", "iptv-vod:", "iptv-avod:", "iptv-ser:", "iptv-aser:", "iptv-ep:", "iptv-aep:")):
                try:
                    hdrs_dict = {k.lower(): v for k, v in self.headers.items()}
                    payload = invoke_node_bridge("express", "./api/item.js", method="GET", url=self.path, headers=hdrs_dict, timeout=30)
                    out_bytes = (str(payload.get("body") or "{}")).encode("utf-8")
                    self.send_response(int(payload.get("status", 200)))
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Length", str(len(out_bytes)))
                    self.end_headers()
                    self.wfile.write(out_bytes)
                    return
                except Exception as e:
                    print("Server.py MoviBox item error:", e)
            clean_id = req_id.replace("tmdb:", "").replace("imdb:", "")
            types_to_try = ["series", "video"] if req_type == "series" else ["video", "series"]
            for t in types_to_try:
                try:
                    u = f"https://www.mhub.mx/tmdb/item/{t}/tmdb:{clean_id}.json"
                    tmdb_req = urllib.request.Request(u, headers={"User-Agent": "Mozilla/5.0", "Accept-Language": "fr-FR,fr;q=0.9"})
                    with urllib.request.urlopen(tmdb_req, timeout=6) as resp:
                        if resp.status == 200:
                            item_data = json.loads(resp.read().decode("utf-8"))
                            item_data["id"] = req_id
                            if "ids" not in item_data:
                                item_data["ids"] = {}
                            if "tmdb" not in item_data["ids"]:
                                item_data["ids"]["tmdb"] = clean_id
                            payload = json.dumps(item_data).encode("utf-8")
                            self.send_response(200)
                            self.send_header("Content-Type", "application/json; charset=utf-8")
                            self.send_header("Content-Length", str(len(payload)))
                            self.end_headers()
                            self.wfile.write(payload)
                            return
                except Exception:
                    pass
            self.send_error(404, "Item not found")
            return

        matching_addon_source = None
        for prefix in ["/kibangou-addon/source/", "/french-addon/source/", "/adult-addon/source/"]:
            if prefix in unquoted_path:
                matching_addon_source = prefix
                break

        if matching_addon_source or unquoted_path.startswith("/source/"):
            try:
                hdrs_dict = {k.lower(): v for k, v in self.headers.items()}
                payload = invoke_node_bridge("express", "./api/source.js", method="GET", url=self.path, headers=hdrs_dict, timeout=20)
                status_code = int(payload.get("status", 200))
                out_bytes = (str(payload.get("body") or '{"sources":[]}')).encode("utf-8")
            except Exception as err:
                status_code = 200
                out_bytes = json.dumps({"sources": [], "error": str(err)}, ensure_ascii=False).encode("utf-8")

            self.send_response(status_code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "public, max-age=120")
            self.send_header("Content-Length", str(len(out_bytes)))
            self.end_headers()
            self.wfile.write(out_bytes)
            return

        if self.path.startswith("/api/"):
            self.send_response(404)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return

        super().do_GET()

    def do_HEAD(self):
        clean_path = self.path.split("?", 1)[0].rstrip("/")
        if self._is_forbidden_static_path(clean_path):
            self.send_response(403)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if clean_path == "/api/health":
            payload = json.dumps({"ok": True, "service": "kibangoutv", "ts": int(time.time())}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return
        if self.path.startswith("/api/live-ts/"):
            self.handle_live_ts("HEAD")
            return

        if self.path.startswith("/api/stream"):
            self.handle_stream("HEAD")
        elif self.path.startswith("/api/"):
            self.send_response(404)
            self.send_header("Content-Length", "0")
            self.end_headers()
        else:
            super().do_HEAD()

    def do_OPTIONS(self):
        clean_path = self.path.split("?", 1)[0].rstrip("/")
        if clean_path in ("/api/admin", "/api/auth", "/api/rewards", "/api/daily", "/api/missions", "/api/monetization", "/api/telemetry", "/api/saspay", "/api/stream", "/api/easyplay", "/api/movibox", "/api/catalog", "/api/ai"):
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS, HEAD")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Proxy-Headers, X-Requested-With, Range, X-Installation-Token, X-Device-Id")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        self.send_response(204)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_DELETE(self):
        clean_path = self.path.split("?", 1)[0].rstrip("/")
        web_api_delete_map = {
            "/api/admin": "api/admin.js",
            "/api/auth": "api/auth.js",
            "/api/rewards": "api/rewards.js",
        }
        if clean_path in web_api_delete_map:
            content_length = int(self.headers.get("Content-Length", 0))
            body = self.rfile.read(content_length) if content_length > 0 else b"{}"
            self.handle_web_api(web_api_delete_map[clean_path], "DELETE", self.path, body)
            return
        self.send_response(404)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_POST(self):
        clean_path = self.path.split("?", 1)[0].rstrip("/")
        web_api_post_map = {
            "/api/admin": "api/admin.js",
            "/api/auth": "api/auth.js",
            "/api/rewards": "api/rewards.js",
            "/api/daily": "api/rewards.js",
            "/api/missions": "api/rewards.js",
            "/api/monetization": "api/rewards.js",
            "/api/telemetry": "api/telemetry.js",
            "/api/saspay": "api/saspay.js",
            "/api/easyplay": "api/easyplay.js",
        }
        if clean_path in ("/api/movibox", "/api/ai"):
            try:
                content_length = int(self.headers.get("Content-Length", 0))
                if content_length > 4_500_000:
                    err_b = json.dumps({"ok": False, "error": "Requête trop volumineuse."}).encode("utf-8")
                    self.send_response(413)
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Length", str(len(err_b)))
                    self.end_headers()
                    self.wfile.write(err_b)
                    return
                body = self.rfile.read(content_length) if content_length > 0 else b"{}"
                hdrs_dict = {k.lower(): v for k, v in self.headers.items()}
                target_mod = "./api/ai.js" if clean_path == "/api/ai" else "./api/movibox.js"
                payload = invoke_node_bridge("express", target_mod, method="POST", url=self.path, headers=hdrs_dict, body_bytes=body, timeout=35)
                out_bytes = str(payload.get("body", "{}")).encode("utf-8")
                self.send_response(int(payload.get("status", 200)))
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Content-Length", str(len(out_bytes)))
                self.end_headers()
                self.wfile.write(out_bytes)
            except Exception as e:
                err_b = json.dumps({"ok": False, "error": str(e)}).encode("utf-8")
                self.send_response(500)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(err_b)))
                self.end_headers()
                self.wfile.write(err_b)
            return
        if clean_path in web_api_post_map:
            content_length = int(self.headers.get("Content-Length", 0))
            body = self.rfile.read(content_length) if content_length > 0 else b"{}"
            self.handle_web_api(web_api_post_map[clean_path], "POST", self.path, body)
            return
        if "/client-fetch" in self.path or any(p in self.path for p in ["/kibangou-addon/resolve", "/french-addon/resolve", "/adult-addon/resolve", "/api/resolve", "/resolve"]):
            content_length = int(self.headers.get("Content-Length", 0))
            body = self.rfile.read(content_length) if content_length > 0 else b"{}"
            try:
                req = urllib.request.Request(
                    "https://vavoo.top/vod/client-fetch",
                    data=body,
                    headers={"Content-Type": "application/json", "User-Agent": CHROME_UA},
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=10) as resp:
                    raw = resp.read().decode("utf-8", errors="ignore")
                    status = resp.status
                try:
                    parsed = normalize_resolved_playback(json.loads(raw), is_live=False)
                    out_bytes = json.dumps(parsed).encode("utf-8")
                except Exception:
                    out_bytes = raw.encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(out_bytes)))
                self.end_headers()
                self.wfile.write(out_bytes)
            except urllib.error.HTTPError as e:
                err_body = e.read() if e.fp else json.dumps({"error": e.reason}).encode("utf-8")
                self.send_response(e.code)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(err_body)))
                self.end_headers()
                self.wfile.write(err_body)
            except Exception as e:
                err_bytes = json.dumps({"error": str(e)}).encode("utf-8")
                self.send_response(502)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(err_bytes)))
                self.end_headers()
                self.wfile.write(err_bytes)
            return
        elif self.path.startswith("/api/proxy?url="):
            content_length = int(self.headers.get("Content-Length", 0))
            body = self.rfile.read(content_length) if content_length > 0 else None
            self.forward_proxy("POST", body)
        else:
            self.send_response(404)
            self.send_header("Content-Length", "0")
            self.end_headers()


if __name__ == "__main__":
    threading.Thread(target=_ensure_node_bridge, daemon=True).start()
    socketserver.ThreadingTCPServer.allow_reuse_address = True
    with socketserver.ThreadingTCPServer(("", PORT), ProxyHTTPRequestHandler) as httpd:
        print(f"KibangouTV Multi-Threaded Streaming Server running on http://localhost:{PORT}")
        httpd.serve_forever()
