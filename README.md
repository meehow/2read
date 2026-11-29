# 2read: bookmark articles forever

## [Firefox addon](https://addons.mozilla.org/en-US/firefox/addon/2read/)

## [Chrome extension](https://chromewebstore.google.com/detail/2read/nooeemkngkckhnlfbmikbkiiabbbnlap)

Turns the article in your current tab into a clean, readable page, stores it
on [IPFS](https://ipfs.tech/) and bookmarks the permanent link.

### Features

- Web article cleaning for readability
- Three reading styles to choose from: Serif, Sans and Compact
- Dark mode in every style, following the reader's system setting
- Images are saved together with the text, nothing loads from the original site
- Formulas are kept, on Wikipedia and on sites that use MathJax or KaTeX
- Storage on IPFS under a content address that never changes
- Automatic bookmarking
- No account and no setup

### How it works

The 2read button opens a small preview of what would be saved, with a choice
of style. Nothing leaves your browser until you press "Save article". The
extension extracts the article with Mozilla's
[Readability](https://github.com/mozilla/readability), downloads its images and
sends both to `ipfs.2read.net`. That server builds the page, removes scripts
and other active content, pins the result on its IPFS node and announces it to
the network. The saved link opens through
[inbrowser.link](https://inbrowser.link/), a gateway that fetches and verifies
the content inside your browser.

### Keeping your own copy

Every saved article has a CID, the long identifier in its link. Anyone running
an IPFS node (for example [IPFS Desktop](https://github.com/ipfs/ipfs-desktop/releases))
can keep a full copy that does not depend on 2read:

```
ipfs pin add <CID>
```

### Privacy

When you press "Save article", the extension sends the address, the cleaned
text and the images of that one page to `ipfs.2read.net`. Nothing is sent at
any other time. There are no accounts, no analytics and no logs of who saved
what. Saved articles are public: anyone who has the link or the CID can read
them. To have an article removed, open an issue with its link.

### Release notes

- v2.0 - works again. Manifest V3, own storage server instead of the public
  writable gateways that no longer exist, images and styles stored with each
  article, updated Readability. A preview before anything is saved, three
  reading styles, dark mode and formulas
- v1.8 - copy articles to Mutable File System (MFS)
- v1.7 - serious speedup, more gateways added, automatic fastest gateway selection, image pre-seeding

### Development

- `src/` is the extension, loaded unpacked as is. There is no build step.
- `make lint` checks it with Mozilla's `web-ext`.
- `make release` builds `2read.zip` for the stores.
