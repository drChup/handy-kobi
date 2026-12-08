# Handy Kobi

A Chrome extension that tidies tabs and popup windows for everyday office work.

[Chrome Web Store](https://chromewebstore.google.com/detail/handy-kobi/lbfboginhombhhoakmcdlapnbcjlllfj) · [Privacy policy](https://drchup.github.io/handy-kobi/)

![Sort tabs by site](docs/screenshot.png)

## Features

- **Sort tabs (Alt+A)** – groups tabs of the same site side by side. Chrome tab groups are left untouched.
- **Last tab (Alt+Q)** – flip between the current tab and the one you were just on.
- **Close with confirmation (Alt+W)** – press once for a prompt, again to close.
- **Tidy popups (Alt+S)** – cascade piled-up popup windows, keep one of a kind, or close them all.
- **Real titles for popups** – on web apps where every popup shares one title, show the real mail/post/document title.
- **Favorites and recently opened** – star a page, see the last 100 pages you opened.
- **Shareable site rules** – window-title and favorites rules load from a JSON settings file a team can share.

English and Korean UI. Everything stays in Chrome on your computer; nothing is sent anywhere.

## Roadmap: Grok features (planned)

Handy Kobi has no AI today. These are the next features I plan to build on the Grok API, as **opt-in** settings so the default stays fully local:

- **Group tabs into tasks** – send only the titles and site names of open tabs to Grok, get back named task groups ("Budget report", "Hiring"), and sort tabs by task instead of by site.
- **Site rules from plain language** – describe a rule ("keep only one mail popup", "show the real document title on this site") and let Grok turn it into the extension's JSON site-rule format, validated before it is saved.

I'll test both with Korean and mixed Korean/English tab titles and report what works and what doesn't.

## Install from source

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose the `extension/` folder.

## Tech

Manifest V3, ES-module service worker, plain JavaScript, no dependencies and no build step.
