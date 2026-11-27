# DriveDock

**Mount your cloud storage, NAS and servers as normal drives on macOS and Windows.**

DriveDock is a small menu-bar / system-tray app. You add a connection once
(a NAS, a WebDAV server, Google Drive, an SFTP server…) and it appears as a disk
in **Finder** on the Mac or as a **drive letter** (`G:`, `Y:`…) in **File
Explorer** on Windows. Any app can then open, edit and save files there as if
they were local, with no sync client and without downloading everything first.

Under the hood it drives [rclone](https://rclone.org), the well-known open-source
storage tool, and hides its command line behind a simple window.

> DriveDock was previously called **MacMount**. See
> [Upgrading from MacMount](#upgrading-from-macmount).
>
> The interface is currently in **Italian**.

## What it is for

- Open the files on your **NAS** from Finder or Explorer, also from outside the
  office through a VPN.
- Work on **Nextcloud / ownCloud / SharePoint** documents directly, without the
  desktop sync client filling your disk.
- Browse a **web server over SFTP or FTP** like a folder: drag files in to
  upload them.
- Keep **Google Drive, OneDrive, Dropbox, Box, MEGA and pCloud** side by side as
  disks, each with its own account.
- Reach **S3-compatible buckets** (Amazon S3, Wasabi, MinIO, Backblaze B2,
  OpenStack Swift) with normal apps instead of a web console.

## Supported services

| Category | Services |
|---|---|
| Network storage | NAS / file servers over **SMB**, **WebDAV** (generic, Nextcloud, ownCloud, SharePoint, Fastmail) |
| Servers | **FTP**, **FTPS**, **SFTP** (password or private key) |
| Personal cloud | **Google Drive**, **OneDrive**, **Dropbox**, **Box**, **MEGA**, **pCloud** |
| Object storage | **Amazon S3** and S3-compatible (Wasabi, MinIO…), **Backblaze B2**, **OpenStack Swift** |

For each connection you can mount only a sub-folder (for example `Public/Photos`
on a NAS share, or one bucket).

## Features

- **Real drives:** on macOS the disks appear under `~/CloudMounts` and open in Finder; on Windows each connection gets a drive letter you can choose.
- **No extra kernel drivers on macOS:** DriveDock serves each mount through a
  local NFS server built into macOS, so macFUSE is **not** needed.
- **Windows:** uses [WinFsp](https://winfsp.dev). If it is missing, DriveDock
  offers to install it from its first screen.
- **Fast and safe editing:** files are cached locally (up to 20 GB, kept 24 h)
  and uploads start two seconds after saving. When you quit, DriveDock waits for
  pending uploads before unmounting.
- **Sign in with the browser** for Google Drive, OneDrive, Dropbox, Box and
  pCloud: your password never goes through DriveDock.
- **Handles servers that go offline (macOS):** if a NAS or server stops
  answering, the disk is unmounted instead of freezing Finder and other apps,
  and it reconnects by itself when the server is back.
- **Menu bar / tray menu** to mount and unmount, **automatic mount** of chosen
  connections, and **start at login**.

## Download

Get the installers from the [Releases](../../releases) page.

| System | File | Notes |
|---|---|---|
| macOS (Apple Silicon) | `DriveDock-<version>-arm64.dmg` | Intel Macs are not supported |
| Windows 10/11 (64-bit) | `DriveDock-Setup-<version>-x64.exe` | Installs per user, no admin rights needed except for WinFsp |

The apps are not signed with a paid Apple or Microsoft certificate, so the
system warns you the first time:

- **macOS:** drag DriveDock to **Applications**, right-click it and choose
  **Open**. On recent macOS versions go to **System Settings → Privacy &
  Security** and click **Open Anyway**.
- **Windows:** if SmartScreen shows "Windows protected your PC", click **More
  info → Run anyway**.

## Where your settings are stored

| | macOS | Windows |
|---|---|---|
| Data folder | `~/Library/Application Support/DriveDock` | `%APPDATA%\DriveDock` |
| Mount points | `~/CloudMounts/<connection name>` | drive letters |

- `connections.json` holds the list of connections **without passwords**.
- `rclone.conf` holds the credentials needed to reconnect. Passwords in it are
  *obscured* the rclone way, which hides them from casual view but is **not
  strong encryption**. Both files are readable only by your user account.
  Protect your computer account accordingly.

## Upgrading from MacMount

1. Quit MacMount (menu bar icon → **Esci da MacMount**). Do not run both apps
   at the same time.
2. Install DriveDock.
3. On first start DriveDock copies your MacMount connections and accounts, so
   you do not have to set them up again.
4. Once everything works, delete MacMount. Its old data folder
   (`~/Library/Application Support/MacMount` or `%APPDATA%\MacMount`) can be
   removed too.

## Build from source

Requirements: Node.js 20 or later. Build the macOS app on a Mac with Apple
Silicon; the Windows installer can be built from macOS as well.

The third-party binaries are not stored in this repository. Download them and
place them in `bin/`:

| Path | What |
|---|---|
| `bin/rclone` | [rclone](https://rclone.org/downloads/) for macOS arm64 (tested with v1.75.2) |
| `bin/win/rclone.exe` | rclone for Windows amd64 |
| `bin/win/winfsp-2.1.25156.msi` | [WinFsp](https://github.com/winfsp/winfsp/releases) 2.1 installer |

Then:

```bash
npm install
npm start           # run in development
npm run dist        # macOS: dist/DriveDock-<version>-arm64.dmg
npm run dist:win    # Windows: dist/DriveDock-Setup-<version>-x64.exe
npm test            # end-to-end test on macOS (local WebDAV/SFTP/FTP servers)
```

## License

[MIT](LICENSE). Third-party components and their licenses are listed in
[NOTICE](NOTICE).
