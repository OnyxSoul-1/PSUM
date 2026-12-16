<p align="center">
  <img src="ONE.jpg" alt="From 13.52 to 14.00" width="100%">
</p>

# PSUM — PS4 Update Manager

An app that updates a PS4 using a PUP — the honest version.

PSUM looks at the firmware you're on, tells you what Sony is serving, tells you the highest firmware that can still be
jailbroken, downloads and **MD5-verifies** the right `PS4UPDATE.PUP`, serves a **local jailbreak host** to your console,
and can push the file to a jailbroken PS4 over your LAN instead of you hunting for a USB stick.

```
┌──────────────┐   ┌───────────────┐   ┌────────────────┐   ┌──────────────┐
│ 1 find       │ → │ 2 download    │ → │ 3 deliver      │ → │ 4 jailbreak  │
│ firmware +   │   │ PUP from      │   │ USB / FTP /    │   │ local host   │
│ jailbreak    │   │ MEGA or http, │   │ http to the    │   │ (WebKitty +  │
│ status       │   │ MD5 checked   │   │ console        │   │  GoldHEN)    │
└──────────────┘   └───────────────┘   └────────────────┘   └──────────────┘
```

> **Read this once:** a PS4 cannot be downgraded. Firmware files are signed by Sony — any "modified PUP" is a brick.
> Use the normal **SYS** update from **Settings → System Software Update → Update from USB Storage Device**. Never use
> REC or Safe Mode **Initialize PS4 (Reinstall System Software)** for this job; Initialize wipes user data. Firmware is
> not installed by GoldHEN's Package Installer, which is for `.pkg` games and homebrew.

> **Firmware snapshot (checked 2026-12-14):** the newest official PS4 release is **14.04**, but the public WebKitty/GoldHEN
> ceiling is **14.02**. 14.04 has no public jailbreak release; private demo screenshots do not change that. If your PS4 is
> already on 14.00, both 14.00 and 14.02 are publicly jailbreakable — moving to 14.02 is optional, not required just to
> keep homebrew. If you choose to move, use the 14.02 **SYS** file, MD5 `2acc318d7cafb18d7898754c8a97e2da`, and do not
> accept 14.04 from the online updater. A PS4 cannot downgrade. These 14.02/14.04 hashes match the archive and PS4 Developer Wiki listings; this change did not download and re-hash the PUP binaries.

---

## Quick start

```bash
git clone https://github.com/OnyxSoul-1/PSUM.git
cd PSUM
npm install
npm start
```

Open <http://localhost:3000>. The console URL is printed in the terminal:

```
  PSUM - PS4 Update Manager
  local:   http://localhost:3000
  LAN:     http://192.168.1.20:3000   (en0)
  console: http://192.168.1.20:3000/host/   <- open this in the PS4 browser
  files:   /…/PSUM/downloads
```

Served on `0.0.0.0` by default so the PS4 (and your phone) can reach it. Set `PORT` / `HOST` env vars to change that.

Requirements: Node **20+**. No build step. Downloads go to `./downloads` (ignored by git — a PUP is ~0.5 GB).

---

## What each tab does

**1 · Find firmware** — type your version (Settings → System → System Information). You get: can it be jailbroken,
which exploit chain, which GoldHEN build, and the one rule that matters — *do not update past the jailbreak ceiling*
(public ceiling: **14.02**; latest official: **14.04**, which has no public jailbreak). The table lists archived firmware
with MD5 where known, approximate size, status and chain.

**2 · Add or download PUP** — the top card is for a file you **already have**: drop it in the browser (PC,
laptop, phone — any device on your network), or point PSUM at a path on the machine (`/home/me/PS4UPDATE.PUP`,
`D:\PS4UPDATE.PUP`). PSUM hashes it, tells you **which firmware it really is** (matching the hash against the
catalogue, SYS or REC), warns about partial/oversized/wrong files, and files it in `./downloads` under a clean name.
This is the fastest route when MEGA is blocked by your ISP.

Picking a file always **hashes it in the browser first** (`public/md5.js` in a Web Worker, streaming — a 1 GB PUP never
loads into memory and never touches the network), then matches the hash against the catalogue to identify a file as a
listed 14.02 SYS PUP or *"not that version"*. A catalogue-matched 14.04 SYS PUP is explicitly warned as unsupported for public homebrew.
With a server running it also stores the file in `./downloads`; without one
(GitHub Pages) it still verifies and offers the file back as `PS4UPDATE.PUP` for the USB stick.

Raw-upload equivalent for terminals:

```bash
curl --data-binary @PS4UPDATE.PUP "http://localhost:3000/api/import?version=14.02&kind=sys"
curl -X POST http://localhost:3000/api/import/path -H 'content-type: application/json' \
     -d '{"path":"/home/me/PS4UPDATE.PUP","version":"14.02"}'
```

Below that, **Download PUP** — paste a source link (a MEGA file **or folder** link, or a direct `http(s)` URL), pick SYS
(update, keeps games) or REC (recovery/reinstall), and PSUM downloads with resume, live progress, and an MD5 check
against the catalogue. A mismatch is called out loudly and the file is marked **do not flash**.

Sony only publishes the **newest** PUP. Everything older comes from community archives
([darthsternie.net](https://darthsternie.net/ps4-firmwares/), [darksoftware.xyz](https://darksoftware.xyz/PS4/FWlist)),
which is exactly where the *"Where do I get the link?"* button sends you.

**3 · Deliver to PS4** —

| Route | When | How |
|---|---|---|
| **FTP** | console is jailbroken with GoldHEN right now | enter the PS4 IP, **probe**, **upload** — port 2121 by default |
| **http** | always (no jailbreak needed on the PS4 side to *download*) | open `http://<pc-ip>:3000/downloads/` in the PS4 browser |
| **USB** | the path Sony's installer always accepts | copy `downloads/PS4UPDATE_<ver>_SYS.PUP` to `PS4/UPDATE/PS4UPDATE.PUP` on a FAT32/exFAT stick |

FTP delivery needs GoldHEN alive (it dies on every reboot). PSUM tells you that instead of leaving you guessing with
`ECONNREFUSED`. Also try **Scan my network** — it finds hosts with 2121/80 open on your LAN.

**4 · Jailbreak host** — PSUM serves a local copy of [WebKitty](https://github.com/ArabPixel/WebKitty) (AGPL-3.0,
unmodified, bundled under `public/host/`) so the PS4 can load the exploit entirely offline:

- PS4 browser → `http://<pc-ip>:3000/host/`
- pick **GoldHEN** (or nexHEN / PS4HEN) → Start
- chains: 4.50–5.07, 6.00–6.72, 7.00–14.02. GoldHEN 2.4b18.14 is the current build for 14.02
- it's tethered: run it again after a full power-off. On success, open **Settings → GoldHEN** and switch on
  **Update Blocker**.

---

## CLI

The same engine without the browser:

```bash
npm i -g .           # provides the `psum` command
psum list --jb       # firmware table, jailbreakable only
psum info 11.00      # status, chain, MD5
psum get 11.00 --link https://mega.nz/file/xxxx#yyyy --md5 c2a602174f6b1d8ef599640cd276924a
psum files           # what's in ./downloads
psum md5 downloads/PS4UPDATE_11.00_SYS.PUP
psum import ~/Downloads/PS4UPDATE.PUP --version 14.00   # take a PUP you already have
psum scan            # find PS4s on the LAN
psum probe --host 192.168.1.50
psum send downloads/PS4UPDATE_11.00_SYS.PUP --host 192.168.1.50
psum hosts           # URLs to open on the console
```

## API (if you want to build something on top)

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/firmwares?q=&jailbreak=1` | catalogue + live PSN "latest" |
| GET | `/api/firmwares/:version` | one firmware, jailbreak verdict |
| GET | `/api/firmwares/:version/where` | legal sources + MD5 for that version |
| GET | `/api/safety/:version` | warnings, downgrade rules, recommended action |
| POST | `/api/import` | raw or multipart PUP upload; `?version=&kind=` → hash, verify, file it |
| POST | `/api/import/path` | `{path, version, kind}` — file already on this machine |
| POST | `/api/import/check` | `{path}` or `{md5}` → which firmware it is |
| POST | `/api/downloads` | `{version, kind, md5, source:{type,link}}` → job |
| GET | `/api/downloads/jobs?id=` | progress / verification state |
| DELETE | `/api/downloads/jobs/:id` | cancel |
| GET | `/api/downloads` | files + jobs |
| GET | `/api/files/:name/md5` | hash a downloaded file |
| POST | `/api/ps4/probe` | test GoldHEN FTP `{host, port, user, password}` |
| POST | `/api/ps4/ls` | list a remote folder |
| POST | `/api/ps4/upload` | `{host, …, file, remoteDir, remoteName}` |
| GET | `/api/ps4/scan` | LAN scan for 2121/80 |
| GET | `/api/ps4/name?ip=` | probe one IP |
| GET | `/api/health`, `/api/meta` | liveness, sources, LAN URLs |

## Self-test

```bash
npm run selftest
```

`npm run selftest` runs 19 offline checks plus a browser-MD5 parity suite
(`tools/test-md5.js`: `public/md5.js` against node's crypto on every awkward length, chunking and the RFC vectors),
27 DOM checks on the USB-stick checker (`tools/test-stick.js`) and 37 on the static Pages copy
(`tools/test-pages.js` — serves `public/` with no API, loads every page, asserts no script errors and working fallback).
The last two need jsdom, so they skip themselves when it is absent: `npm i --no-save jsdom && npm run test:stick` (or `test:pages`).
The rest: catalogue ordering, version math (`9.60 < 10.00`, `12.5 == 12.50`), HTTP download + MD5 verify,
resume from a partial file, bad-MD5 rejection, refusals for unknown firmware / missing source, MEGA link parsing
(including the 32-byte-key vs 16-byte-storage trap), local PUP import with hash→catalogue matching, and a real FTP
round-trip against a throwaway in-process FTP server (probe, upload, byte-for-byte compare, `ECONNREFUSED` hint).

## Project layout

```
src/index.js      express server: API + static + LAN URL printout
src/catalog.js    data/firmware.json → lookups, status, jailbreak verdicts
src/downloader.js http(s)/MEGA downloads, resume, progress, MD5, jobs
src/mega.js       MEGA file/folder resolution (archives mostly serve folders)
src/psftp.js      GoldHEN FTP client: probe, ls, upload, human error hints
src/discover.js   LAN scan + ARP/host probing
src/semver.js     numeric firmware version compare
public/           UI (index.html, app.css, app.js, check.html) — no framework, no build
public/host/      bundled WebKitty jailbreak host (AGPL-3.0, see LICENSE.WebKitty)
tools/cli.js      `psum` CLI
tools/selftest.js offline test suite
tools/test-stick.js   DOM test: SYS/REC, 14.02 and unsupported 14.04 verdicts (jsdom, opt-in)
tools/test-pages.js   DOM test: every page on the static Pages copy (jsdom, opt-in)
data/firmware.json the curated catalogue: versions, MD5s, sizes, chains
```

## Live vs static

`npm start` serves the full app: real PSN lookups, downloads, LAN scan, FTP, file import.

`public/` is also a working **static** copy. GitHub Pages is wired to this branch, so
<https://onyxsoul-1.github.io/PSUM/> (root, `index.html` → redirect) and
<https://onyxsoul-1.github.io/PSUM/public/> (the dashboard itself) both open it. There is no server there, so PSUM detects that and switches to a snapshot
mode: the firmware table, jailbreak verdicts and "check my console" run from `public/fwdata.js` (regenerate with
`npm run static`), and actions that need the backend say *"run `npm start`"* instead of failing silently.
The jailbreak host under `/host/` is plain files and works there too.

## Step-by-step pages (bundled with the UI)

- `/update.html` — the short, safe path for the requested 14.00 → 14.02 USB update (SYS only, hash check, update-blocker preflight, then re-jailbreak).
- `/14.00-to-14.02.html` — the honest "should I move?" answer: 14.00 is already jailbreakable, 14.02 is also supported, and moving is optional.
- `/after-update.html` — what happens to games, FPKG apps, saves and the padlock; the Update Blocker gotcha.
- `/13.52-to-14.00.html` — the earlier route from 13.52 to 14.00, kept as historical context.
- `/check.html` — **check the file you already put on the stick.** Pick `F:\PS4\UPDATE\PS4UPDATE.PUP` from the file
  dialog; the page hashes it *in the browser* (Web Worker, streamed, nothing uploaded, works on Pages with no server).
  It recognizes the catalogue-listed 14.00 / 14.02 SYS and REC hashes; a hash matching an unsupported SYS such as 14.04 gets an amber
  **do not install for public jailbreak** warning. It also catches a wrong filename and unknown/partial files. It cannot
  see folder names or drive letters — the page says so and lists the `PS4\UPDATE` check separately.

## Honest limits

- **No downgrade.** Ever. The console refuses older PUPs; nobody has a way around it.
- **No unsigned/modified PUP install.** Sony's updater verifies signatures. Modified PUPs are not "custom firmware" —
  they are bricks.
- **FTP is not an installer.** Uploading `PS4UPDATE.PUP` only copies it. For this guide, install the normal SYS PUP through
  **Settings → System Software Update → Update from USB Storage Device**; never choose Safe Mode Initialize/Reinstall. GoldHEN's Package Installer only handles `.pkg`.
- **Catalogue MD5s come from the community archive.** Some rows didn't have a hash captured; PSUM says "no md5 to
  verify" (or warns) rather than pretending. Verify anything that matters on the archive page before flashing.
- **`latestFromPsn` needs internet.** Offline, PSUM falls back to the catalogue and says `n/a` instead of inventing a
  number.
- **The jailbreak host is third-party code.** WebKitty is AGPL-3.0 and bundled unmodified; audit it, or point the host
  tab at the official `webkitty.arabpixel.net`. Don't feed an exploited browser your PSN password.

## Credits

- Firmware archive + MD5s: [Darthsternie's Firmware Archive](https://darthsternie.net/ps4-firmwares/), [DKS](https://darksoftware.xyz/PS4/FWlist)
- Jailbreak host: [WebKitty](https://github.com/ArabPixel/WebKitty) by ArabPixel — AGPL-3.0, served unmodified
- GoldHEN by SiSTRo and contributors; nexHEN by ItsJokerZz
- PSUM: MIT
