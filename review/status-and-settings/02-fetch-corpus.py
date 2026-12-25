# Collects READMEs and documents from public package registries (npm by language, RubyGems, the Go module proxy, Hex). Reads the archives in memory, keeps only
# text files, runs nothing.   python3 -I 02-fetch-corpus.py <new empty folder>
import concurrent.futures as cf, hashlib, io, json, os, re, sys, tarfile, time, urllib.parse, urllib.request, zipfile
out = sys.argv[1]; END = time.time() + 55
def get(url, cap=12_000_000):
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "text-corpus"}), timeout=12) as r:
        b = r.read(cap + 1)
    if len(b) > cap: raise ValueError("too big")
    return b
KEEP = re.compile(r"\.(md|markdown|rst|txt|adoc|rdoc)$|(^|/)README[^/]*$", re.I)
SKIP = re.compile(r"licen[cs]e|copying|notice|/test|fixture|node_modules|vendor/", re.I)
def keep(src, name, data):
    if not KEEP.search(name) or SKIP.search(name) or not 300 < len(data) < 400_000: return 0
    try: t = data.decode("utf8")
    except UnicodeDecodeError: return 0
    h = hashlib.sha256(data).hexdigest()[:16]
    safe = re.sub(r"[^A-Za-z0-9._-]", "_", f"{src}__{name}")[-140:]
    p = os.path.join(out, h + "__" + safe)
    if any(f.startswith(h) for f in seen): return 0
    seen.add(h)
    with open(p, "w", encoding="utf8", newline="") as f: f.write(t)
    return 1
seen = set()
def tar(src, b, limit=8):
    n = 0
    with tarfile.open(fileobj=io.BytesIO(b)) as t:
        for m in t:
            if n >= limit: break
            if m.isfile() and m.size < 400_000 and KEEP.search(m.name): n += keep(src, m.name, t.extractfile(m).read())
def npm(p): tar("npm_" + p[0], get(p[1]))
def gem(n):
    with tarfile.open(fileobj=io.BytesIO(get(f"https://rubygems.org/downloads/{n}.gem"))) as t: tar("gem_" + n, t.extractfile("data.tar.gz").read())
def go(m):
    e = re.sub(r"[A-Z]", lambda c: "!" + c[0].lower(), m); v = json.loads(get(f"https://proxy.golang.org/{e}/@latest"))["Version"]
    n = 0
    with zipfile.ZipFile(io.BytesIO(get(f"https://proxy.golang.org/{e}/@v/{v}.zip", 40_000_000))) as z:
        for i in z.infolist():
            if n >= 25: break
            if i.file_size < 400_000 and KEEP.search(i.filename): n += keep("go_" + m, i.filename.split("@", 1)[-1], z.read(i))
WORDS = "中文 文档 使用说明 日本語 使い方 한국어 사용법 русский установка описание українська deutsch anleitung français utilisation español instalación português instalação italiano türkçe kurulum polski instalacja nederlands čeština ελληνικά עברית العربية فارسی हिन्दी ไทย việt indonesia svenska magyar română suomi български srpski agent cli deploy docker secrets auth security".split()
def search(w): return [(o["package"]["name"], o["package"]["version"]) for o in json.loads(get("https://registry.npmjs.org/-/v1/search?size=40&text=" + urllib.parse.quote(w)))["objects"]]
def npm_url(nv):
    n, v = nv; return (n, f"https://registry.npmjs.org/{n}/-/{n.split('/')[-1]}-{v}.tgz")
GO = "github.com/gin-gonic/gin github.com/gofiber/fiber/v2 github.com/labstack/echo/v4 github.com/go-gorm/gorm gorm.io/gorm github.com/beego/beego/v2 github.com/zeromicro/go-zero github.com/go-kratos/kratos/v2 github.com/gohugoio/hugo github.com/fatedier/frp github.com/spf13/cobra github.com/spf13/viper github.com/urfave/cli/v2 github.com/caddyserver/caddy/v2 github.com/traefik/traefik/v2 github.com/minio/minio github.com/syncthing/syncthing github.com/junegunn/fzf github.com/jesseduffield/lazygit github.com/cli/cli/v2 github.com/ollama/ollama github.com/pocketbase/pocketbase github.com/restic/restic github.com/rclone/rclone github.com/nats-io/nats.go github.com/redis/go-redis/v9 github.com/samber/lo github.com/casbin/casbin/v2 github.com/go-playground/validator/v10 github.com/sirupsen/logrus github.com/stretchr/testify github.com/hashicorp/vault github.com/hashicorp/consul github.com/aquasecurity/trivy github.com/sagernet/sing-box github.com/AlistGo/alist/v3 github.com/xtls/xray-core github.com/filebrowser/filebrowser/v2 github.com/gogf/gf/v2 github.com/nektos/act github.com/air-verse/air github.com/charmbracelet/glow github.com/tidwall/gjson github.com/json-iterator/go github.com/panjf2000/ants/v2 github.com/panjf2000/gnet/v2 github.com/tmc/langchaingo github.com/cloudwego/hertz github.com/cloudwego/kitex github.com/swaggo/swag github.com/golang-migrate/migrate/v4 github.com/go-task/task/v3 github.com/goreleaser/goreleaser github.com/ory/kratos github.com/dgraph-io/badger/v4 github.com/etcd-io/etcd github.com/99designs/gqlgen github.com/xuri/excelize/v2 github.com/robfig/cron/v3 github.com/bettercap/bettercap github.com/projectdiscovery/nuclei/v3 github.com/direnv/direnv github.com/mikefarah/yq/v4 github.com/lib/pq".split()
GEMS = "rails-7.1.0 devise-4.9.4 sidekiq-7.2.4 rspec-core-3.13.0 rubocop-1.63.0 jekyll-4.3.3 fastlane-2.220.0 puma-6.4.2 nokogiri-1.16.4 faraday-2.9.0 pry-0.14.2 capistrano-3.18.1 sinatra-4.0.0 rack-3.0.10 octokit-8.1.0 dotenv-3.1.0 kaminari-1.2.2 pundit-2.3.1 carrierwave-3.0.7 brakeman-6.1.2 cocoapods-1.15.2 homesick-1.1.6 vcr-6.2.0 webmock-3.23.0 omniauth-2.1.2 aws-sdk-core-3.191.0 thor-1.3.1 bundler-2.5.9 rake-13.2.1 grape-2.0.0 hanami-2.1.1 kamal-1.4.0 sequel-5.79.0 redis-5.2.0 resque-2.6.0 chef-utils-18.4.12 puppet-8.6.0 vagrant_cloud-3.1.1 letter_opener-1.10.0 bullet-7.1.6".split()
with cf.ThreadPoolExecutor(24) as ex:
    def safe(f, *a):
        if time.time() > END: return None
        try: return f(*a)
        except Exception: return None
    names = [ex.submit(safe, search, w) for w in WORDS]
    jobs = [ex.submit(safe, go, m) for m in GO] + [ex.submit(safe, gem, g) for g in GEMS]
    pkgs = {nv for f in names for nv in (f.result() or [])}
    jobs += [ex.submit(safe, npm, npm_url(nv)) for nv in sorted(pkgs)]
    cf.wait(jobs)
print(len(pkgs), "npm packages,", len(os.listdir(out)), "files")
