# Question 6: e-mail addresses in the files of a checkout, plain or encoded. Prints the file, the line and the kind, never the address itself.
# python3 emails.py <checkout>
import base64, binascii, codecs, html, re, subprocess, sys, urllib.parse, quopri
root = sys.argv[1]
files = subprocess.run(["git", "-C", root, "ls-files", "-z"], capture_output=True).stdout.decode().split("\0")[:-1]
MAIL = re.compile(r"[A-Za-z0-9][A-Za-z0-9._%+'-]*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,24}\b")
SAFE = re.compile(r"@(?:[\w-]+\.)*(?:example\.(?:com|org|net)|[\w-]+\.(?:invalid|test|example|localhost|local)|x\.y|b\.c|a\.b|t\.t|users\.noreply\.github\.com|anthropic\.com)$", re.I)
WORDY = re.compile(r"[\w.+-]+\s*(?:\(at\)|\[at\]|\{at\}|<at>|\s+at\s+)\s*[\w-]+\s*(?:\(dot\)|\[dot\]|\{dot\}|\s+dot\s+|\.)\s*(?:com|org|net|io|dev|edu|de|uk|ai|me|co|fr|ca)\b", re.I)
def forms(t):
    yield "plain", t
    if "%40" in t or "%2540" in t: yield "percent", urllib.parse.unquote(urllib.parse.unquote(t))
    if "&#" in t or "&commat" in t: yield "html", html.unescape(t)
    if "\\u" in t or "\\x" in t: yield "escape", re.sub(r"\\+u([0-9a-fA-F]{4})", lambda m: chr(int(m[1], 16)), re.sub(r"\\+x([0-9a-fA-F]{2})", lambda m: chr(int(m[1], 16)), t))
    if "=40" in t: yield "quoted-printable", quopri.decodestring(t.encode("utf8", "replace")).decode("utf8", "replace")
    if "\uff20" in t or "\ufe6b" in t: yield "wide-at", t.replace("\uff20", "@").replace("\ufe6b", "@")
    if re.search(r"[\u200b-\u200f\u2060\u00ad\ufeff]", t): yield "hidden", re.sub(r"[\u200b-\u200f\u2060\u00ad\ufeff]", "", t)
    for m in re.finditer(r"[A-Za-z0-9+/_-]{16,}={0,2}", t):
        raw = m[0].rstrip("=").replace("-", "+").replace("_", "/")
        if len(raw) > 200000: continue
        for off in ((0,) if len(raw) < 64 else (0,)):
            try: d = base64.b64decode(raw + "=" * (-len(raw) % 4))
            except (binascii.Error, ValueError): continue
            if b"@" in d:
                s = d.decode("latin1")
                yield "base64", s
    for m in re.finditer(r"(?:[0-9a-fA-F]{2}){8,}", t):
        d = bytes.fromhex(m[0])
        if b"@" in d: yield "hex", d.decode("latin1")
n = 0; seen = {}
for f in files:
    try: data = open(f"{root}/{f}", "rb").read()
    except (IsADirectoryError, FileNotFoundError): continue
    text = data.decode("utf-16" if data[:2] in (b"\xff\xfe", b"\xfe\xff") else "utf8", "replace")
    for i, line in enumerate(text.split("\n"), 1):
        for kind, t in forms(line):
            for m in MAIL.finditer(t):
                a = m[0]
                if SAFE.search(a): continue
                if kind in ("base64", "hex") and len(re.sub(r"[^ -~]", "", t)) < 0.9 * len(t): continue
                tail = a.rsplit(".", 1)[1].lower()
                seen.setdefault((tail, kind), []).append((f, i, len(a)))
        if WORDY.search(line): seen.setdefault(("spelled out", "words"), []).append((f, i, 0))
for k, v in sorted(seen.items()):
    print(k, len(v)); [print("   ", *x) for x in v[:40]]
