# Publishing a release

1. Bump `version` in `src/manifest.json` and add a line to the release notes
   in `README.md`.
2. `make lint`
3. Commit, then `make release` writes `2read.zip` from the committed `src`.
   One commit always gives the same file. It goes to both stores.
4. Load `src/` unpacked in Chrome (`chrome://extensions`, developer mode) and
   in Firefox (`about:debugging`, temporary add-on) and save one real article
   in each.

## Chrome Web Store

Item ID `nooeemkngkckhnlfbmikbkiiabbbnlap`. Upload `2read.zip` as a new
version of the existing item so the ID stays the same.

Chrome warns about the `browser_specific_settings` and `background.scripts`
keys when loading unpacked. Both are for Firefox and are ignored by Chrome.

Answers for the privacy tab:

- **Single purpose:** Save the article in the current tab as a clean, readable
  page on IPFS and bookmark the link.
- **activeTab, scripting:** Read the article from the current tab when the user
  opens the 2read popup. Nothing runs on any page before that.
- **bookmarks:** Create a folder named 2read and a bookmark in it for each
  saved article. Existing bookmarks are never read.
- **storage:** Remember the ID of that folder, so the next article goes into
  the same one. Nothing else is stored.
- **Host permission (all sites):** Articles embed images from many other
  hosts. The extension downloads those images so they can be stored with the
  article, and that needs access to arbitrary image hosts. It also sends the
  result to `ipfs.2read.net`.
- **Remote code:** None. All code is in the package. `Readability.js` is the
  unmodified file from `@mozilla/readability` 0.6.0.
- **Data usage:** Website content. Sent only when the user presses "Save article" in the popup,
  only for that page, only to store the article. Not sold, not used for
  anything else.
- **Privacy policy URL:** `https://2read.net/#privacy`

The listing needs at least one 1280x800 screenshot. A saved article next to
its original works well.

## Firefox Add-ons

Add-on ID `{5574a959-7d28-41e4-919d-cff1ab57d4be}`, set in the manifest so the
upload lands on the existing listing.

- `web-ext lint` reports three warnings and all are expected: Firefox ignores
  `background.service_worker`, and two `innerHTML` assignments inside
  Mozilla's own Readability.
- Tick Android when asked about compatibility. The bookmarks API does not
  exist there, so on a phone the saved article opens and is not bookmarked.
  The minimum is Firefox for Android 142, the first that knows the data
  declaration in the manifest.
- The manifest declares the data it transmits (`websiteContent` and
  `browsingActivity`, because the address of the saved page is sent along).
  Firefox shows this to the user at install time.
- No source code upload is needed. Nothing is minified or generated.

## Updating Readability

```
npm pack @mozilla/readability
```

Copy `Readability.js` from the tarball over `src/Readability.js` unchanged,
run `make lint`, save an article to see that it still works, and update the
version named above.
