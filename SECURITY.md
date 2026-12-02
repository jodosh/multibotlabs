# Security Policy

## Supported versions

Security fixes go into the **latest production release**, and into any
pre-release published after it. Older releases don't get fixes: the fix is to
update to the latest release, and the app checks for new versions on startup.

| Version | Supported |
| --- | --- |
| Latest production release | ✅ |
| Pre-releases newer than the latest production release | ✅ |
| Anything older | ❌ |

Releases are listed on the [Releases page](https://github.com/jodosh/multibotlabs/releases).

## Reporting a vulnerability

**Please don't report security issues in public GitHub Issues**, and don't
paste one into a problem report from the app's Help & Feedback tab. That tab
is built for issues, which anyone can read.

Report it privately instead:

1. Go to the repository's [Security tab](https://github.com/jodosh/multibotlabs/security).
2. Choose **Report a vulnerability**.
3. Describe what you found, how to reproduce it, and which version and
   operating system you tested on.

Only you and the maintainer can see the report.

## What to expect

- **A response within 7 days** of your report. MultiBot is maintained by one
  person, so this is a response, not a fix. How long a fix takes depends on
  the issue, and I'll keep you updated in the report.
- **Coordinated disclosure.** Please keep the issue private until a fixed
  release is out. Once it is, the advisory is published.
- **Credit.** Reporters of confirmed vulnerabilities are credited in the
  release notes of the release that fixes them. Tell me in the report if you'd
  rather not be named, or how you'd like to be named.

## Scope

MultiBot is a desktop app that runs on the streamer's own machine. These are
the areas where a vulnerability matters most:

- **The Twitch access token:** anything that leaks it off the machine, or
  exposes it to a web page, an overlay, or a problem report.
- **The local overlay server:** anything that makes it reachable from beyond
  `127.0.0.1`, or that lets a request read files outside what it's meant to
  serve (`/media/`, `/game/`, `/hype/`, the overlay pages).
- **The Electron boundary:** a renderer getting past its preload's
  `contextBridge` API, or a window loading remote content with privileged
  access.
- **File handling:** importing data from the old MultiBot app, and the
  arguments passed to the bundled `ffmpeg` when a sound is added.
- **The update check** against GitHub releases.

Out of scope:

- **Unsigned builds.** The installers aren't code-signed yet. That's already
  known and tracked.
- **Attacks that already need control of the streamer's machine or user
  account**, such as malware running as that user or administrator access.
- **Twitch's own platform and APIs.** Report those to Twitch.
- **Vulnerabilities in a dependency** that can't actually be exploited
  through MultiBot. Please report those to the dependency's maintainers.

### Known limitation

The Twitch access token is stored in plain text in MultiBot's settings file,
in the app's user data folder. It isn't encrypted with the operating system's
keychain. Any program running as your user account can read it. You don't
need to report this, since it's already known. Logging out in the app
revokes the token.
