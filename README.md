<p align="center">
  <img src="public/icons/icon.svg" width="96" height="96" alt="Calendar CE icon: a month on paper">
</p>

<h1 align="center">Calendar CE</h1>

<p align="center">
  A private calendar and task manager for the web and Android.<br>
  Your events stay <b>on your device</b> or on <b>your own CalDAV server</b>. Self-host it in one command.
</p>

<p align="center">
  <a href="https://github.com/sysoppl/Calendar-CE/actions/workflows/test.yml"><img src="https://github.com/sysoppl/Calendar-CE/actions/workflows/test.yml/badge.svg" alt="Tests"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-1e2227" alt="License: AGPL-3.0"></a>
  <a href="https://calendar.patryk.pro"><img src="https://img.shields.io/badge/hosted%20edition-calendar.patryk.pro-d93033" alt="Hosted edition: calendar.patryk.pro"></a>
</p>

<p align="center">
  <a href="https://calendar.patryk.pro"><b>Live demo</b></a> ·
  <a href="#self-hosted-or-hosted">Hosted edition</a> ·
  <a href="#self-hosting-with-docker">Self-host</a> ·
  <a href="#how-end-to-end-encryption-works-in-the-hosted-edition">How E2EE works</a> ·
  <a href="#sponsor">Sponsor</a>
</p>

<p align="center">
  <img src="docs/media/calendar-tour.webp" width="100%" alt="A tour of Calendar CE: views, creating events, tasks, themes, the Android app and where your data is kept">
</p>

<p align="center">
  <img src="docs/images/week-daylight.png" width="49%" alt="Week view in the default Daylight theme">
  <img src="docs/images/week-graphite.png" width="49%" alt="Week view in the Graphite theme">
</p>

---

<table>
  <tr>
    <td>
      <b>Try it now, nothing to install.</b> The hosted app at
      <a href="https://calendar.patryk.pro"><b>calendar.patryk.pro</b></a> is the live demo: open it and choose
      <b>On this device</b> to try every feature without an account.<br><br>
      <b>Don't want to run a server?</b> The <b>hosted edition</b> at calendar.patryk.pro is the same app plus an
      <b>end-to-end encrypted cloud</b> that keeps your phone, tablet and computer in sync. Nobody but you can read your
      calendar, not even the service. Calendars on the device and on CalDAV servers are free there too; only the
      cloud is paid, after 14 free days (<a href="#self-hosted-or-hosted">compare</a>). Using
      it supports the development of this free edition.
    </td>
    <td align="center" width="230">
      <a href="https://calendar.patryk.pro"><img src="https://img.shields.io/badge/Open_the_live_demo-1e2227?style=for-the-badge" alt="Open the live demo" width="200"></a>
      <br><br>
      <a href="https://play.google.com/store/apps/details?id=pro.patryk.calendar"><img src="https://play.google.com/intl/en_us/badges/static/images/badges/en_badge_web_generic.png" alt="Get it on Google Play" width="210"></a>
    </td>
  </tr>
</table>

## Contents

- [Features](#features)
- [Self-hosted or hosted?](#self-hosted-or-hosted)
- [How end-to-end encryption works in the hosted edition](#how-end-to-end-encryption-works-in-the-hosted-edition)
- [Self-hosting with Docker](#self-hosting-with-docker)
- [Configuration](#configuration)
- [Behind a reverse proxy](#behind-a-reverse-proxy)
- [Running without Docker](#running-without-docker)
- [Connecting to CalDAV servers](#connecting-to-caldav-servers)
- [Android app](#android-app)
- [Development](#development)
- [Release notes](#release-notes)
- [Sponsor](#sponsor)
- [Contributing](#contributing)
- [Security](#security)
- [License](#license)

## Features

**Calendar**
- Day, week, month, year and agenda views, plus a custom view of 2–7 days. On phones all six views are one tap away
  in a bar at the bottom, and a second tap on the custom view's tab chooses its number of days; the Agenda and custom
  view tabs can be hidden in *Settings → General* (a hidden view can still be the default view)
- Drag to create, move and resize events. On a touch screen, tap to open an event and long-press to pick it up
- Create events in place, or open the full editor for time zones, custom repeat rules, reminders, busy/free and more
- Recurring events: edit or delete *this event*, *this and future events* or *all events*
- Invitations: reply **Yes / Maybe / No** from the event popover
- **Birthdays and anniversaries**: give a birth date or the day it all started, and every view, search and reminder
  shows the years ("Anna's birthday (36)", "10th anniversary")
- **Hidden events**: the eye beside the title keeps an event's name off the screen; views, search and reminders show
  *Hidden event* until you open it
- **Persistent notifications**: an event's or a task's reminder can stay until you dismiss it or mark the task done.
  Completing, deleting or moving the item takes it down too. In a browser it asks to stay on screen where the browser
  allows that; on Android it is pinned (below)
- A one-click **Join** button for Zoom, Teams, Jitsi, Webex and other meeting links
- **Public holidays** for 19 countries, computed on the device (nothing is downloaded)
- Undo for every change, keyboard shortcuts, search that ignores diacritics
- Subscribe to `.ics` / `webcal://` feeds. Import and export `.ics` files

<p align="center">
  <img src="docs/media/features/feature-views.png" width="100%" alt="Every view you need: the month view on a computer and the day view on a phone">
</p>
<p align="center">
  <img src="docs/media/features/feature-events.png" width="100%" alt="Everything an event needs: the event editor on a computer and an event with a Join Jitsi button on a phone">
</p>
<p align="center">
  <img src="docs/media/features/feature-birthdays.png" width="100%" alt="Birthdays that count the years: Anna's birthday shows that she turns 36, and a hidden event reads Hidden event">
</p>

**Tasks**
- A tasks drawer grouped into Overdue, Today, Tomorrow, Upcoming, No date and Completed
- Quick add with natural-language dates in English and Polish (`Call Anna tomorrow`, `Gym fri`)
- Due dates, priorities, progress, notes, recurrence, reminders and subtasks

<p align="center">
  <img src="docs/media/features/feature-tasks.png" width="100%" alt="Tasks right beside your days: the tasks drawer next to the week on a computer, and quick add on a phone">
</p>

**Storage**
- **On this device**: no account and no server. Works offline
- **CalDAV**: Nextcloud, Radicale, Baïkal, Fastmail, iCloud, mailbox.org, Posteo, Synology and more. Incremental sync (RFC 6578), conflict-safe writes, creating calendars and task lists
- **Offline**: calendars can be read without a connection, and new events and tasks can be added. They wait on the device,
  with a dashed edge, and are sent once the server can be reached ([details](#connecting-to-caldav-servers))
- Use several CalDAV accounts side by side. **Move my data…** copies or moves calendars between places and checks every item before anything is deleted
- **Backup** (*Settings → Backup*): one file with every calendar and task list kept on the device, all their events and
  tasks, your subscribed and holiday calendars and your settings. Restore it on the same device or another one, also
  from the welcome screen; nothing on the device is deleted. A notice above the calendar asks for a new backup every
  30 days (or as often as you choose), and the app says once which things can delete calendars kept on a device

<p align="center">
  <img src="docs/media/features/feature-storage.png" width="100%" alt="Your server, or no server: connecting a Nextcloud server on a computer, and the welcome screen on a phone">
</p>

**Look and languages**
- Five themes (Daylight, Linen, Graphite, Night, High contrast), your own accent colour, four event styles, 12 bundled fonts, two densities and five text sizes
- Interface in English, Polish, German, Spanish, French, Italian, Portuguese (Brazil), Ukrainian, Czech and Dutch

<p align="center">
  <img src="docs/media/features/feature-look.png" width="100%" alt="Make it yours: the Night theme on a computer and the month view in Polish on a phone">
</p>

**Android**
- Native CalDAV client (no proxy, no CORS issues)
- Post-quantum key exchange (X25519MLKEM768) on the app's own connections (CalDAV, the background refresh of
  reminders) on every Android version, through a bundled Conscrypt; servers without it still connect (see
  [Android app](#android-app))
- Reminders fire even when the app is closed: exact alarms, rescheduled after a reboot, and CalDAV calendars refreshed every 15 minutes in the background
- Persistent notifications stay pinned: a swipe brings one back at once, without a sound, and so do a restart and an
  app update. **Dismiss** and **Snooze 10 min** end it, and a task's **Done** opens the app and marks the task done
- The round **+** button adds an event, or, as *Settings → General → Round + button* chooses, a task or a small menu of
  the two
- **Home screen widgets**: Agenda, Today, Month and Tasks, each with its own calendars, look (the system's, light or
  dark) and background. A tap opens the day, the event or the task, adds a new one, or marks a task done
- Optionally kept on the version of **your own server**: built with its address, the app locks itself until the new
  APK you put up is installed ([Android app](#android-app)). Built without it (the default), it never contacts anyone
  about updates
- No ads, no trackers, no analytics and no consent pop-ups

<details>
<summary><b>More screenshots</b></summary>
<br>
<p align="center">
  <img src="docs/images/new-event.png" width="49%" alt="Creating an event in place">
  <img src="docs/images/popover.png" width="49%" alt="Invitation with reply buttons">
</p>
<p align="center">
  <img src="docs/images/welcome.png" width="49%" alt="Welcome screen: on this device or a CalDAV server">
  <img src="docs/images/settings-appearance.png" width="49%" alt="Appearance settings">
</p>
<p align="center">
  <img src="docs/images/mobile-month-pl.png" width="24%" alt="Month view on a phone, in Polish">
  <img src="docs/images/mobile-week.png" width="24%" alt="Seven-day week on a phone">
  <img src="docs/images/mobile-dark-agenda.png" width="24%" alt="Agenda on a phone, dark">
  <img src="docs/images/mobile-welcome.png" width="24%" alt="Welcome screen on a phone">
</p>
</details>

## Self-hosted or hosted?

Both are the same calendar app, Calendar CE. The **self-hosted edition** is this repository: you run the web app
yourself and build the Android app from it. The **[hosted edition](https://calendar.patryk.pro)** is ready on the web
and on Google Play. It adds an **end-to-end encrypted cloud** that keeps your devices in sync and, since 1.16, lets
you share a cloud calendar with other people.

**What is free:** in both editions, calendars and tasks **on the device** and on **CalDAV servers**, with no account
and no time limit. **What is paid:** only the hosted edition's cloud, after a **14-day free trial**.

|                                                  | Self-hosted (this repo)                  | [Hosted](https://calendar.patryk.pro) (calendar.patryk.pro)  |
| ------------------------------------------------ | ---------------------------------------- | ------------------------------------------------------------ |
| Calendars and tasks on the device, no account    | ✓ free                                   | ✓ free                                                       |
| CalDAV accounts (Nextcloud, Radicale, iCloud, …) | ✓ free                                   | ✓ free                                                       |
| End-to-end encrypted cloud that syncs your devices | –                                      | ✓ 14 days free, then a monthly or yearly plan                |
| Sharing a calendar or task list with another person | through your CalDAV server, if it offers sharing (Nextcloud, …): you set it up there, and a calendar shared with your account appears in the app, read-only if that is all you were given | ✓ cloud calendars, by e-mail, to view or to edit, end-to-end encrypted |
| Settings that follow you to every device         | –                                        | ✓ with the cloud                                             |
| Encrypted profile picture, Recovery Kit          | –                                        | ✓ with the cloud                                             |
| Web app                                          | you host it: [Docker image](#self-hosting-with-docker) or Node | ready at [calendar.patryk.pro](https://calendar.patryk.pro) |
| Android app                                      | you [build it](#android-app) from this repo | [Google Play](https://play.google.com/store/apps/details?id=pro.patryk.calendar) |
| Account                                          | none                                     | only for the cloud: an e-mail address and a password         |
| Ads                                              | none                                     | none                                                         |
| Server to run and update                         | yours                                    | none                                                         |
| Price                                            | free and open source (AGPL-3.0)          | free on the device and with CalDAV; the cloud after its 14-day trial: a monthly or yearly plan |

**How the cloud plan works**

- The trial starts with a new cloud account and lasts 14 days. No payment details are needed for it, and it is given
  once per e-mail address.
- Plans are monthly or yearly, bought in the Android app from Google Play, which shows the price for your country.
  A plan covers every device signed in to the account, the web app included.
- When the trial or a plan ends, the cloud becomes read-only on every device: your calendars stay visible and can
  be exported, or moved to the device or a CalDAV server. Their data is deleted from the server 120 days later, after
  a warning at day 90. A plan bought in the meantime brings writing back at once.
- Calendars on the device and on CalDAV servers are not affected by any of this: they keep working, free, with or
  without a plan.

<p>
  <a href="https://calendar.patryk.pro"><img src="https://img.shields.io/badge/Try_the_hosted_edition-d93033?style=for-the-badge" alt="Try the hosted edition" height="36"></a>
  &nbsp;
  <a href="https://play.google.com/store/apps/details?id=pro.patryk.calendar"><img src="https://play.google.com/intl/en_us/badges/static/images/badges/en_badge_web_generic.png" alt="Get it on Google Play" height="54"></a>
</p>

## How end-to-end encryption works in the hosted edition

The self-hosted edition never sends your calendar to anyone but the CalDAV server you choose. The
**[hosted edition](https://calendar.patryk.pro)** adds a cloud that syncs your devices, and it's built so that the
cloud can store your calendar **without being able to read it**.

```mermaid
flowchart LR
    subgraph device["Your device"]
        P["Password<br>(never leaves the device)"]
        S["Secret Key<br>(made on the device, never sent)"]
        K["Your data key"]
        D["Events, tasks, calendars, settings"]
        P --> KDF["Argon2id"]
        S --> KDF
        KDF -->|unlocks| K
        D -->|"AES-256-GCM"| E["Ciphertext"]
        K -.-> E
    end
    E -->|"HTTPS"| C[("Cloud<br>stores ciphertext only")]
    C -->|"sync"| O["Your other devices<br>decrypt locally"]
```

1. **Keys are made on your device.** When you create an account, your device generates a random **Secret Key**. Together
   with your **password** it goes through **Argon2id** (deliberately slow, 64 MiB of memory) to derive the key that
   unlocks your data and a separate secret for signing in. Neither the password nor the Secret Key is ever sent.
2. **Everything is sealed before it leaves.** Calendar names, colours, every event and task (titles, times, repeat
   rules, places, notes, guests, reminders) and all your settings are encrypted with **AES-256-GCM**. Each value is
   bound to where it belongs, so the server can't change an item, move it or slip it into another account without your
   devices noticing.
3. **The cloud only relays ciphertext.** It stores what it gets and passes it between your devices. Someone who
   breaks into its database sees sealed blobs, and because the Secret Key never reached the server, they can't even
   try to guess your password against them.
4. **You keep the way back.** After sign-up you get a **Recovery Kit** (your Secret Key and a Recovery Key) to reset a
   forgotten password. Without the kit and the password, the data can't be opened by anyone, including the service.

| Encrypted on your device | What the service can still see |
| ------------------------ | ------------------------------ |
| Calendar names, colours, descriptions | Your e-mail address (and name, if you give one) |
| Every event and task, in full | How many calendars and items you have, and their approximate sizes |
| All settings, holiday calendars, subscriptions | When items were created, changed or deleted |
| Your profile picture | Your signed-in devices |
| A shared calendar's name, its events and tasks, and the list of people kept inside it | Which accounts share a calendar, with which role, in which state and since when; their public keys |

**Sharing a calendar** (since 1.16). A shared cloud calendar has keys of its own. The owner's app hands them to each
person it is shared with, encrypted to that person's public key (X25519 + ML-KEM-768) and signed with Ed25519 and
ML-DSA-65 together (a signature counts only when both halves verify), so only the people in the calendar can read it,
and only those who may edit can write an item the others accept. The service passes the keys on without being able to
open them. It can't add a person or raise a role. Two people can compare a 60-digit safety number, worked out over all
of each other's public keys, to make sure the service gave each of them the other's real keys. The protocol and its
limits are in [`docs/ENCRYPTION.md`](docs/ENCRYPTION.md#sharing-a-calendar): among them, that the post-quantum
library has been reviewed only by its author so far and isn't constant-time.

**Read the code.** The client-side encryption is published in [`src/lib/crypto/`](src/lib/crypto) with fixed test vectors,
and [`docs/ENCRYPTION.md`](docs/ENCRYPTION.md) specifies it byte for byte. The self-hosted edition doesn't use it; it's
there so anyone can verify how the hosted cloud protects data.

The hosted web app is loaded from the server at each start, so for the strongest guarantee use the
[Android app](https://play.google.com/store/apps/details?id=pro.patryk.calendar), whose code ships inside the signed APK.

## Self-hosting with Docker

Every release is published as a ready-made image, **`ghcr.io/sysoppl/calendar-ce`**, for `linux/amd64` and
`linux/arm64` (a Raspberry Pi 4/5 or an ARM server works too). There's nothing to build: you need Docker with the
Compose plugin and the [`docker-compose.yml`](docker-compose.yml) of this repository.

| Image tag | What it is                                                                                 |
| --------- | ------------------------------------------------------------------------------------------ |
| `latest`  | The newest release: the default in `docker-compose.yml` and in the examples below          |
| `X.Y.Z`   | One exact release (see the [releases page](https://github.com/sysoppl/Calendar-CE/releases)): you decide when to update |
| `X.Y`     | The newest release of the X.Y line                                                           |
| `X`       | The newest release of version X                                                              |

The container holds no data: calendars live in the browser (**On this device**) or on your CalDAV server. Replacing
or removing the container loses nothing, and there's no volume to back up.

### Try it on your computer

```sh
mkdir calendar && cd calendar
curl -fsSLO https://raw.githubusercontent.com/sysoppl/Calendar-CE/main/docker-compose.yml
docker compose up -d
```

Open <http://localhost:8787>. On the welcome screen choose **On this device** or **Connect a server** (CalDAV).

The container serves the web app and a small **DAV proxy** (`/dav-proxy`). Browsers can't talk to most CalDAV servers
directly (no CORS headers), so the web app relays CalDAV requests through it. The proxy stores nothing and is
locked down by default: **it reaches no server until you allow one.** Name the CalDAV hosts your users need in
`docker-compose.yml`, then apply the change with `docker compose up -d`:

```yaml
    environment:
      CALENDAR_PROXY_ALLOW: "cloud.example.com,caldav.fastmail.com"
```

**No CalDAV server at hand?** The compose file includes a [Radicale](https://radicale.org/) demo. Set
`CALENDAR_PROXY_ALLOW: "radicale"`, then:

```sh
docker compose --profile radicale up -d
```

Add an account with server `http://radicale:5232/` and any user name and password (authentication is off in the demo).

### Deploy on a server with HTTPS

You need a Linux server with Docker, a domain name (here `calendar.example.com`) whose DNS record points at it, and
ports 80 and 443 open. The app listens on `127.0.0.1:8787` only, and a reverse proxy on the same server
([Caddy](https://caddyserver.com/) or nginx) handles HTTPS.

1. **Get the compose file:**

   ```sh
   sudo mkdir -p /opt/calendar && cd /opt/calendar
   sudo curl -fsSLO https://raw.githubusercontent.com/sysoppl/Calendar-CE/main/docker-compose.yml
   ```

2. **Set it up.** Edit `/opt/calendar/docker-compose.yml`: in `environment:` set your address, the reverse proxy
   and the CalDAV servers your users may reach. The image is `latest`; to update on your own schedule, put an exact
   release (`X.Y.Z`) in its place:

   ```yaml
       image: ghcr.io/sysoppl/calendar-ce:latest
       ...
       environment:
         VITE_APP_URL: "https://calendar.example.com"
         CALENDAR_TRUST_PROXY: "1"
         CALENDAR_PROXY_ALLOW: "cloud.example.com,caldav.fastmail.com"
         # Optional, shown in the app: VITE_PRIVACY_URL, VITE_TERMS_URL, VITE_CONTACT_URL
   ```

   The `build:` section only matters when you build the image yourself; Compose ignores it otherwise.

3. **Start it**, check that the container reports `healthy`, and read what the server says about its settings when it
   starts (`dav-proxy:` lines):

   ```sh
   sudo docker compose up -d
   sudo docker compose ps
   sudo docker compose logs calendar
   curl -I http://127.0.0.1:8787/
   ```

4. **Put HTTPS in front of it.** With Caddy, which gets the certificate by itself:

   ```sh
   sudo curl -fsSL https://raw.githubusercontent.com/sysoppl/Calendar-CE/main/deploy/Caddyfile -o /etc/caddy/Caddyfile
   sudo sed -i 's/calendar.example.com/your.domain/' /etc/caddy/Caddyfile
   sudo mkdir -p /var/log/caddy && sudo chown caddy:caddy /var/log/caddy
   sudo systemctl reload caddy
   ```

   With nginx, use [`deploy/nginx.conf`](deploy/nginx.conf) and a certificate from certbot instead. See
   [Behind a reverse proxy](#behind-a-reverse-proxy) for what both examples take care of.

5. **Open `https://calendar.example.com`.** Users who choose **On this device** keep their calendar in their own
   browser; those who connect a CalDAV server reach it through the proxy.

### Updating

```sh
cd /opt/calendar
# with a pinned release: change the image tag in docker-compose.yml first
sudo docker compose pull
sudo docker compose up -d
sudo docker image prune -f   # removes the previous image
```

Releases are published on the [releases page](https://github.com/sysoppl/Calendar-CE/releases), with notes of what changed
since the one before and the image to pull. A version is released only after the full test run has passed for its
tag. Every image carries its version and the commit it was built from (`org.opencontainers.image.version` and
`.revision` labels), plus an SBOM and build provenance.

**Newest version only** (since 1.16). Every copy of the web app that is open moves to the version your server runs.
The build writes `version.json` (`{"version":"1.16.0"}`) into the bundle; the server sends it with
`Cache-Control: no-store`, and the service worker never answers it from a cache. The app asks its own server for it
when it starts, when its window gets the focus or the connection comes back (at most once a minute) and every 15
minutes, without cookies, referrer or redirects, and reads nothing from the answer but a plain `x.y.z` version. Once
that version is newer than its own, a full page covers the whole app until it is updated: it cannot be put away, and
the dialogs under it stay as they were. It never covers what is being typed: while something is open that could hold
unsaved input (a dialog, editor, Settings or search, text typed into a field), a change is on its way (to a CalDAV
server or into the device's storage) or a CalDAV sync runs, a small notice says that the app updates once that is
saved or closed, and the full page comes the moment it is (after 10 minutes of waiting it comes anyway, over what is
open, which stays as it was, and offers once **Go back and save first**: 5 more minutes to save or close it, then the
update follows, or the full page comes back). Data being moved between accounts (**Move my data…**) is never
covered, however long it takes: the notice stays while it runs, and the update follows once it is done. The page
then loads the new version by itself, once per version and tab
and only with nothing open; otherwise, or when that load still brought the old version, **Load the new version** waits
for a change on its way to land (at most 30 seconds), asks the server once more and, if it still has the newer
version, clears the app's cached shell and loads it from the server. Offline, or with the server out of reach, the
button keeps that cached copy and only loads the page again, so the app still starts; if the server went back to this
version meanwhile, the lock lifts instead. Calendars, tasks and settings stay as they are. An answer that is missing
or not a version changes nothing, so a device that is offline keeps working, and a well-formed answer that is not
newer (a rolled-back release) lifts the lock again. The Android app follows your server only when it is built for it
([Android app](#android-app)).

### Without Compose

The same container with `docker run`, locked down like the compose file:

```sh
docker run -d --name calendar --restart unless-stopped \
  -p 127.0.0.1:8787:8787 --read-only --cap-drop ALL --security-opt no-new-privileges:true \
  --memory 512m \
  -e VITE_APP_URL="https://calendar.example.com" \
  -e CALENDAR_TRUST_PROXY="1" \
  -e CALENDAR_PROXY_ALLOW="cloud.example.com" \
  ghcr.io/sysoppl/calendar-ce:latest
```

Update it with `docker pull ghcr.io/sysoppl/calendar-ce:latest`, then `docker rm -f calendar` and the same `docker run`.
With an exact release instead of `latest`, pull and run the new tag.

### Building the image yourself

From a clone of this repository, for example to run a modified version:

```sh
git clone https://github.com/sysoppl/Calendar-CE.git
cd Calendar-CE
docker compose up -d --build
```

The image is tagged like the published one (`ghcr.io/sysoppl/calendar-ce:latest`) on your machine only. If you publish
a modified version, give it your own image name and point the app's **Source code** link at your fork (AGPL-3.0).

## Configuration

Every setting is an environment variable: `environment:` in `docker-compose.yml`, `-e` for `docker run`, or
`/etc/calendar.env` for the systemd unit. A change needs only a restart (`docker compose up -d`), never a rebuild.

**The app:**

| Variable           | Default                 | What it does                                                                                 |
| ------------------ | ----------------------- | -------------------------------------------------------------------------------------------- |
| `VITE_APP_URL`     | `http://localhost:8787` | The public address of your instance. The DAV proxy only answers requests for its host name   |
| `VITE_PRIVACY_URL` | *(empty)*               | Link to your privacy policy, shown in the app. Empty means it isn't shown                    |
| `VITE_TERMS_URL`   | *(empty)*               | Link to your terms of service                                                                |
| `VITE_CONTACT_URL` | *(empty)*               | A contact page or a `mailto:` address                                                        |

`npm run build` reads the same variables, so a build of your own (and the Android app, which has no server) can carry
them too; the server's values take precedence.

**The Android app** (read only when it is built, `npm run android:sync`; the server and the browser's app never use
them, see [Android app](#android-app)):

| Variable           | Default   | What it does                                                                                              |
| ------------------ | --------- | --------------------------------------------------------------------------------------------------------- |
| `VITE_UPDATE_URL`  | *(empty)* | The `https://` address of your Calendar CE server. The app asks its `/version.json` for the newest version |
| `VITE_ANDROID_URL` | *(empty)* | The `https://` address of the APK you built, for **Download the update**                                 |

Both or neither: with only one of them the app looks for no update at all (the build says so). Without them, the
default, the Android app never asks anyone about updates.

**The server and its DAV proxy:**

| Variable                       | Default        | What it does                                                                                                   |
| ------------------------------ | -------------- | -------------------------------------------------------------------------------------------------------------- |
| `CALENDAR_PROXY_ALLOW`         | *(empty)*      | CalDAV hosts the proxy may reach, comma separated, `*.example.com` allowed. Empty means none                   |
| `CALENDAR_PROXY_PRIVATE_HOSTS` | *(empty)*      | Dotted names of your own servers on a private network (e.g. `dav.home.example`)                                |
| `CALENDAR_PROXY_ALLOW_PRIVATE` | `false`        | Let the proxy reach loopback/LAN addresses for every host. Only on a network you trust                         |
| `CALENDAR_PROXY_OPEN`          | `false`        | Let the proxy reach **any** public host while the lists are empty. Only for a server you alone use            |
| `CALENDAR_PROXY_ALLOW_HTTP`    | `false`        | Allow plain `http://` with a password to public addresses                                                       |
| `CALENDAR_PROXY_DISABLED`      | `false`        | Turn the proxy off. CalDAV in the browser then only works with servers that send CORS headers                  |
| `CALENDAR_PUBLIC_HOSTS`        | *(empty)*      | Extra host names this server is reached by, besides the host of `VITE_APP_URL`                                 |
| `CALENDAR_TRUST_PROXY`         | `0`            | Number of reverse proxies in front of the server (usually `1`). Needed for per-client rate limits              |
| `CALENDAR_PROXY_RATE` / `_BURST` / `_CLIENT_CONCURRENCY` / `_CONCURRENCY` | `600` / `300` / `6` / `32` | Request budget of the proxy per client address              |
| `CALENDAR_PROXY_AUTH_FAILURES` | `20`           | Wrong-password answers one client may get in 10 minutes before it's slowed down. A `401` to a Digest answer whose challenge says `stale=true` (an old nonce, the app signs again once) isn't counted |
| `CALENDAR_PROXY_LOG`           | `true`         | One log line per proxied request (client, method, host, status; never paths or credentials)                    |
| `CALENDAR_HSTS`                | 2 years        | `Strict-Transport-Security` value; `off` removes it                                                            |
| `PORT` / `HOST`                | `8787` / `0.0.0.0` | Where the server listens (use `HOST=127.0.0.1` behind a reverse proxy on the same machine)              |

[`deploy/calendar.env.example`](deploy/calendar.env.example) explains every server setting in more detail.

## Behind a reverse proxy

Ready-made examples are in [`deploy/`](deploy). Both forward to `127.0.0.1:8787`, where the container (or the systemd
service) listens:

- [`Caddyfile`](deploy/Caddyfile): automatic HTTPS
- [`nginx.conf`](deploy/nginx.conf): with a Let's Encrypt certificate. It offers the post-quantum key exchange
  X25519MLKEM768 first, which needs nginx built against OpenSSL 3.5 or newer (`nginx -V`); the file has the line to use
  with an older one

Replace `calendar.example.com` with your own domain, and set `VITE_APP_URL=https://your.domain` and
`CALENDAR_TRUST_PROXY=1` for the app. Both examples allow the DAV proxy's request size (10 MiB) and time (90 s), keep
CalDAV addresses and credentials out of their access logs, and pass the client address on. The server sends its own
security headers (CSP, HSTS and others), so don't add any in the proxy.

## Running without Docker

You need Node.js 24.

```sh
npm ci
VITE_APP_URL=https://calendar.example.com npm run build
VITE_APP_URL=https://calendar.example.com CALENDAR_PROXY_ALLOW=dav.example.com npm start
```

For a permanent install there's a hardened systemd unit in [`deploy/calendar.service`](deploy/calendar.service)
(it runs from `/opt/calendar` with the settings in `/etc/calendar.env`).

## Connecting to CalDAV servers

| Provider          | Server URL                      | Notes                                                           |
| ----------------- | ------------------------------- | --------------------------------------------------------------- |
| Radicale          | `http://host:5232/`             |                                                                 |
| Nextcloud         | `https://host/remote.php/dav`   | Use an app password                                             |
| Baïkal            | `https://host/dav.php`          | Both sign-in settings work: Digest (Baïkal's default) and Basic |
| Fastmail          | `https://caldav.fastmail.com/`  | App password required                                           |
| iCloud            | `https://caldav.icloud.com/`    | App-specific password                                           |
| mailbox.org       | `https://dav.mailbox.org/`      |                                                                 |
| Posteo            | `https://posteo.de:8443/`       |                                                                 |
| Synology Calendar | `https://nas:5001/caldav/`      |                                                                 |

CalDAV endpoints that only accept OAuth aren't supported. In the browser, remember to add the server's host to
`CALENDAR_PROXY_ALLOW`.

**Signing in.** The app signs in to CalDAV servers with Basic or Digest authentication, in the browser and in the
Android app (its background refresh of reminders included). Over `https://` it sends the password with Basic at once,
unless the account is already known to use Digest. Over plain `http://` it first asks the server how it wants the
sign-in, so a Digest server on your LAN whose answer the app can read does not get the password itself. Someone able to
tamper with a plain `http://` connection can still ask for Basic the first time an account is added; once the account
has signed in with Digest, the app refuses that (remove the account and add it again if you switched the server to
Basic on purpose). What an account has learned is kept on the device only. Events and tasks travel unencrypted over
plain `http://` either way, so use HTTPS for anything that leaves your LAN.

Over plain `http://` the app sends its first request to a server without the password. A server that lets anybody read
its calendars over `http://` is therefore read without signing in, and calendars or events it shows only to signed-in
users do not appear; connect to such a server over `https://`.

**Without a connection.** Events and tasks you add while the server can't be reached (no internet, or away from the
network of a server at home) are kept on the device, shown with a dashed edge, and sent with the next sync while the app
is open. If an answer got lost on the way, the item is not created twice. One the server refuses stays on the device and
the account says why. Until they are sent you can still change, move or delete them. Changes to events and tasks the
server already has still need a connection, since they could overwrite a newer version there. Removing an account also
removes what it has not sent yet; the app tells you how many items that is.

The DAV proxy strips the server's `WWW-Authenticate` so the browser does not pop up its own login dialog, and hands the
challenge to the app in an `X-Dav-WWW-Authenticate` header instead (relayed answers only, up to 16 KiB), so the app can
sign in to servers that ask for Digest. The app's first request for a CalDAV account goes without the password and
carries `X-Dav-Credentials: 1`, which the proxy's rule for plain `http://` to public addresses
(`CALENDAR_PROXY_ALLOW_HTTP`) treats like a request with a password; the header is not passed on to the server.

## Android app

The Android app is the same code in a [Capacitor](https://capacitorjs.com/) shell. Its application id is
`pro.patryk.calendar.community`, so it never clashes with the store app. You need JDK 21 and the Android SDK
(Android Studio brings both).

```sh
npm ci
npm run android:sync          # builds the web bundle and copies it into android/
cd android
./gradlew testDebugUnitTest   # unit tests
./gradlew assembleDebug       # app/build/outputs/apk/debug/app-debug.apk
```

A signed release build (`./gradlew assembleRelease`) reads its keystore from the environment (`ANDROID_KEYSTORE_FILE`,
`ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`) or from a git-ignored
`android/keystore.properties` (`storeFile`, `storePassword`, `keyAlias`, `keyPassword`). Without one, the release APK
is left unsigned.

The app's own HTTPS connections (the native CalDAV client and the background refresh of reminders) use
[Conscrypt](https://conscrypt.org/) 2.10.0, bundled with the app, not the phone's TLS library. It offers the hybrid
post-quantum key exchange X25519MLKEM768 first and X25519, P-256 and P-384 after it, on every Android version the app
runs on. A connection to a server that supports ML-KEM can't be decrypted later by someone who records it now and gets
a quantum computer one day; a server without it still connects. Only the key exchange changes: certificates and their
signatures stay classical, and the phone's trust settings (system and user-installed CAs) and the app's certificate
blocklist still decide whom to trust. Conscrypt isn't installed as a security provider, so nothing else in the app uses
it, and the web app inside the WebView keeps the system WebView's TLS. If the library can't load on a phone, these
connections use the phone's TLS as before. Its native code makes the APK larger: about 2 to 3 MB per processor type.

The hybrid key share makes the first TLS message about 1.5 KB instead of about 0.3 KB, and some servers and
middleboxes can't take that: they reset the connection or answer with an alert ([tldr.fail](https://tldr.fail)). So
when a handshake that offered ML-KEM breaks off that way, before anything of the request was sent, the request goes
once more with X25519, P-256 and P-384 only, and that server keeps the classical groups until the app restarts. A
change is never sent twice, and certificate errors, timeouts and a server that can't be reached are no reason for the
second try. Someone on the path can force it by breaking off the first handshake, and so get the classical key
exchange every connection had before the bundled library. Hosts for which `network_security_config.xml` forbids
plain HTTP never get the second try; this edition's config allows plain HTTP everywhere (CalDAV servers on a LAN), so
every server can get it.

### Keeping your Android build up to date

By default the Android app never asks anyone whether a newer version is out: not GitHub, not the hosted edition,
not your server. To keep the people who use your build on the version your server runs, build it with both addresses
of the [configuration table](#configuration):

```sh
VITE_UPDATE_URL=https://calendar.example.com \
VITE_ANDROID_URL=https://calendar.example.com/calendar.apk \
npm run android:sync
```

The app then asks `https://calendar.example.com/version.json` when it starts, when it comes back to the front (at
most once a minute) and every 15 minutes while it is open. The request carries no cookie, credential or referrer, but
your server sees the device's address and the WebView's user agent. The server answers it with
`Access-Control-Allow-Origin: *` (that one file only; the app's page is `https://localhost`), so the ready-made image
needs nothing more. When the server's version is newer than the app's, a full page locks the app with
**Download the update**, which opens `VITE_ANDROID_URL?v=X.Y.Z` (the server's version) in the browser; reminders it
has scheduled keep firing. As in
the browser, it waits with a small notice while something is open or being typed, for at most 10 minutes, and for
as long as **Move my data…** runs. Without
a download address the app does not lock, as it would have nothing to offer.

Put the new APK at `VITE_ANDROID_URL` **before** you update the server: from that moment every copy that asks is
locked until it installs what is at that address. The version in the query keeps a CDN or the phone's browser from
handing out a copy of the APK of the release before that it kept; check that `VITE_ANDROID_URL?v=X.Y.Z` downloads
the new file (`sha256sum`) before you update the server. If your server pulls `ghcr.io/sysoppl/calendar-ce:latest`, pin
the image to the version of your APK instead (see [Updating](#updating)). Both addresses must be `https://`: the
WebView reads no plain-HTTP answer from the app's page, and an APK should not travel unencrypted.

Prefer a ready-made app? **[Calendar CE on Google Play](https://play.google.com/store/apps/details?id=pro.patryk.calendar)**.

## Development

```sh
npm ci
npm run dev          # http://localhost:5173, with the DAV proxy built in
npm run typecheck
npm test             # Vitest
npm run build        # production bundle in dist/
```

In development the proxy may reach a CalDAV server on your own machine (e.g. Radicale on `127.0.0.1:5232`).
`window.__calendarSeed()` in the browser console of the dev server fills the calendar with sample data.

| Path               | What's inside                                                        |
| ------------------ | -------------------------------------------------------------------- |
| `src/`             | The React app (TypeScript, Zustand, Tailwind CSS)                    |
| `src/lib/dav/`     | The CalDAV client                                                    |
| `src/lib/ical/`    | iCalendar parsing, recurrence and time zones                         |
| `src/lib/crypto/`  | The hosted edition's end-to-end encryption, published for review     |
| `src/i18n/`        | The 10 interface languages                                           |
| `server/`          | The zero-dependency Node server and the DAV proxy                    |
| `android/`         | The Android shell, native CalDAV client and reminders                |
| `deploy/`          | Reverse proxy and systemd examples                                   |
| `scripts/`         | Build helpers, screenshots, end-to-end checks                        |

## Release notes

### 1.17.1

- The app is the same as 1.17.0. The release only keeps the version number equal to the hosted edition's, whose website
  changed. Nothing has to be done when updating.

### 1.17.0

- **New events and tasks can be made offline** ([Connecting to CalDAV servers](#connecting-to-caldav-servers), "Without a
  connection"): one made while your server can't be reached used to fail and was gone. It is now kept on the device,
  shown with a dashed edge (a small upload icon in the month's dots, the agenda and the task list) and sent with the
  next sync while the app is open. Until then you can change, move or delete it, and it survives a restart. An answer
  lost on the way does not create it twice; one the server refuses stays, and the account says why
  ([#21](https://github.com/sysoppl/Calendar-CE/issues/21)).
- **What still needs a connection**: changes and deletions of what the server already has. The account's card counts what
  waits; removing the account and deleting the calendar first say how many items would be lost.
- **"Follow the system" works on Android**: the app stayed light when the phone was in dark mode
  ([#19](https://github.com/sysoppl/Calendar-CE/issues/19)). The status and navigation bars also stay readable after a
  switch, and with 3-button navigation the buttons show in every theme. Lists and dialogs that Android itself draws now
  go with the phone, also when the app keeps one theme.
- **Security updates**: the Docker image is built on Node 24.24.0, Node's security release. vite 8.3.8 closes a critical
  flaw of its development server ([GHSA-p4f5-76q4-ffq7](https://github.com/advisories/GHSA-p4f5-76q4-ffq7)), which only
  one opened to the network had; the built app and the image were never affected.
- No setting is new and none has to be changed.

### 1.16.1

- **CalDAV sign-in with Digest as well as Basic** ([Connecting to CalDAV servers](#connecting-to-caldav-servers),
  "Signing in"): a server that asks for HTTP Digest authentication can now be connected, Baïkal with its default
  setting among them. Until now the app only knew Basic, and such a server ended in "Sign-in failed" whatever the
  password. It works in the browser, through the DAV proxy or directly, in the Android app and in its background
  refresh of reminders, with SHA-512-256, SHA-256 or MD5. Nothing has to be set, and accounts that sign in with Basic
  go on as before.
- **Over plain `http://` the password is no longer sent ahead**: the app's first request goes without it, so a Digest
  server on your LAN whose answer the app can read doesn't get the password itself, and once an account has signed in
  with Digest the app refuses to fall back to Basic there. Over `https://` nothing changed: Basic goes at once, unless
  the account is known to use Digest. One limit: a server that lets anybody read its calendars over plain `http://`
  is read without signing in, so connect to such a server over `https://`.
- **Three new messages**, in all ten languages, where the app used to report a failed sign-in: the server asks for a
  sign-in method the app doesn't support; it asked for the password in a less secure way than before (Basic instead
  of Digest), and the password wasn't sent; it asked the app to sign in, but the part of its answer that says how
  didn't arrive. None of them asks for the password again.
- **DAV proxy** ([Configuration](#configuration)): it hands the server's challenge to the app in an
  `X-Dav-WWW-Authenticate` header, and its rule for plain `http://` to public addresses (`CALENDAR_PROXY_ALLOW_HTTP`)
  now also covers the app's first request without the password. `CALENDAR_PROXY_AUTH_FAILURES` doesn't count a `401`
  that only says the nonce is old (`stale=true`); wrong passwords count as before. No setting is new and none has to
  be changed.
- **Security updates of dependencies and the base image**: `tar` 8.1.5 (through an override), `cross-spawn`, `glob`
  and `minimatch` close every open npm advisory of the lockfile. All four are development tooling of the Capacitor
  CLI; nothing of them is in the web bundle or the apps. The Docker image is built on Node 24.23.0 instead of 24.22.1,
  which brings in the Node security release of November, and the Android unit tests use org.json 20260719 (tests
  only).

### 1.16.0

- **Newest version only** ([Updating](#updating), [Android app](#android-app)): once your server runs a newer
  version, a full page that cannot be put away covers the whole app until it is updated. It never covers what is
  being typed: while an editor, a dialog or a field with text is open, a change is on its way or a CalDAV sync runs,
  a small notice says that the app updates once that is saved or closed, and the page comes then. After 10 minutes of
  waiting it comes anyway, over what is open, which stays as it was, and offers once **Go back and save first**: 5
  more minutes to save or close it (a press on it leaves Quick Create and the event card open). It never comes over
  **Move my data…** while that runs, however long it takes: the update follows once the data is moved. The web app
  loads the new version by itself when nothing is open that could hold unsaved input, and otherwise offers
  **Load the new version**, which keeps the app's cached copy when your server
  can't be reached, so a device that is offline keeps working. Calendars, tasks and settings stay as they are. The
  server sends the new `/version.json` uncached. The Android app asks only the server it was built for
  (`VITE_UPDATE_URL`, with `VITE_ANDROID_URL` for **Download the update**, linked with the new version in its query
  so that no cache hands out the old APK); built without them, the default, it never asks anyone.
- **Post-quantum key exchange on Android** ([Android app](#android-app)): the app's own connections (the CalDAV
  client and the background refresh of reminders) go through a bundled Conscrypt 2.10.0 and offer the hybrid
  X25519MLKEM768 first, on every Android version, so a connection to a server that supports it can't be decrypted
  later with a quantum computer. Servers without it still connect, and one that breaks off the larger handshake is
  tried once more with the classical groups. Certificates and the phone's trust settings stay as they were. The APK
  grows by about 2 to 3 MB per processor type. The example [`nginx.conf`](deploy/nginx.conf) now prefers
  X25519MLKEM768 too.
- **Reminders every 15 minutes** on Android: CalDAV calendars are refreshed in the background every 15 minutes
  instead of every hour.
- **The hosted edition's encryption, published for review** ([`docs/ENCRYPTION.md`](docs/ENCRYPTION.md),
  [`src/lib/crypto`](src/lib/crypto/README.md)): it now covers sharing a calendar between accounts, with post-quantum
  hybrid key exchange (X-Wing) and signatures (Ed25519 together with ML-DSA-65), what a broken algorithm would and
  wouldn't open, test vectors and known-answer tests checked against Node's own implementations. The self-hosted app
  doesn't call it.

## Sponsor

Calendar CE is free and open source, with no ads and no trackers. If it is useful to you, you can support its
development on [GitHub Sponsors](https://github.com/sponsors/sysoppl). Sponsorships pay for the time that goes into
fixes, new features and translations.

<p align="center">
  <a href="https://github.com/sponsors/sysoppl"><img src="https://img.shields.io/badge/Sponsor_on_GitHub-1e2227?style=for-the-badge&logo=githubsponsors&logoColor=ea4aaa" alt="Sponsor on GitHub"></a>
</p>

Using the [hosted edition](#self-hosted-or-hosted) supports the project too.

## Contributing

Contributions are welcome: bug reports, translations, fixes and features that fit a local-first calendar.

1. Open an [issue](https://github.com/sysoppl/Calendar-CE/issues) first for anything bigger than a small fix, so we can agree on the approach.
2. Fork the repo and create a branch from `main`.
3. Keep changes focused, add tests for new behaviour, and make sure `npm run typecheck`, `npm test` and `npm run build` pass.
4. New interface text goes into `src/i18n/en.ts` **and** every other language (the tests check that all 10 have the same keys).
5. New dependencies must have a licence compatible with the AGPL-3.0; run `npm run licenses` to update the third-party notices.
6. Open a pull request describing what changed and why.

Before your first pull request is merged, the CLA Assistant bot asks you to sign the
[Contributor License Agreement](CLA.md) once. You keep the copyright in your work; the agreement lets the maintainer
also use it in other editions of Calendar CE, such as the hosted one, and keeps everything merged here open source.

## Security

Please don't report security issues in public issues. See [SECURITY.md](SECURITY.md).

**What the protection rests on.** At rest, the self-hosted edition encrypts your CalDAV passwords: they're sealed with
AES-256-GCM under a device key that can't be exported (Web Crypto in the browser, the Android Keystore in the app).
Nothing stored depends on RSA or elliptic curves, so a break of either, by a quantum computer or otherwise, opens
nothing that's stored. Backup files aren't encrypted.

Everything else is transport: Basic or Digest authentication over TLS to your CalDAV server and to your own reverse proxy. What a
recording of that traffic is worth later depends on the key exchange those servers agree on. The example
[`nginx.conf`](deploy/nginx.conf) offers the hybrid post-quantum group X25519MLKEM768 first (it needs nginx built
against OpenSSL 3.5 or newer), Caddy offers it by default in current versions, and the app's Node server (Node 24,
OpenSSL 3.5) offers it to CalDAV servers that support it. Certificates are classical everywhere today, as no public
certificate authority issues post-quantum ones yet.

## License

Copyright © 2026 [patryk.pro](https://patryk.pro).

Calendar CE is free software: you can redistribute it and/or modify it under the terms of the
[GNU Affero General Public License, version 3 only](LICENSE) (AGPL-3.0-only). It comes without any warranty. If you
run a modified version for other people over a network, you must offer them its source code (the app's
**Settings → About → Source code** link points at the release it was built from; point it at your fork). Third-party
components keep their own licences, listed in [`public/THIRD-PARTY-NOTICES.txt`](public/THIRD-PARTY-NOTICES.txt).

**The Docker image** contains this app (its licence is `/app/LICENSE`, the third-party notices are
`/app/dist/THIRD-PARTY-NOTICES.txt`) on top of the official [`node:24-alpine`](https://hub.docker.com/_/node) image,
which brings Node.js, npm and Alpine Linux packages, each under its own licence. Their sources:
[Node.js](https://github.com/nodejs/node) (the version `node --version` prints), the
[image definition](https://github.com/nodejs/docker-node) and [Alpine's aports](https://gitlab.alpinelinux.org/alpine/aports)
(the branch matching `/etc/alpine-release`). Every published image lists its packages and their licences in an SBOM:
`docker buildx imagetools inspect ghcr.io/sysoppl/calendar-ce:latest --format '{{ json .SBOM }}'`.

**Names.** The AGPL-3.0 grants no rights to the names *patryk.pro* and *Calendar CE* or to the Calendar CE icon as
marks: please give a build you publish a name and icon of your own. Other product names belong to their owners and are
only used to name the services Calendar CE works with. Google Play and the Google Play logo are trademarks of Google LLC.

<p align="center">
  Made by <a href="https://patryk.pro">patryk.pro</a> · Hosted edition: <a href="https://calendar.patryk.pro"><b>calendar.patryk.pro</b></a>
</p>
