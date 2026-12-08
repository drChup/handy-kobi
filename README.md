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

## Install from source

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose the `extension/` folder.

## Tech

Manifest V3, ES-module service worker, plain JavaScript, no dependencies and no build step.
