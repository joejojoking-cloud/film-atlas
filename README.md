# film-atlas

A static, offline-first film catalogue built as a design study: an index of titles, a spinning
WebGL disc that swaps artwork per film, hairline-rule typography, grain and long scroll reveals,
and one saved document per title with its own credits block and hero.

Everything runs from flat files. No build step, no package manager, no network calls.

## Run it

```sh
python3 -m http.server 8080
# http://127.0.0.1:8080
```

Opening `index.html` straight from disk (`file://`) works too — the preview layer resolves
assets locally. Keep the folder together; the scripts in `_preview/` hold the saved asset map.

## Layout

```
index.html                entry: bootstraps _preview scripts, then the index page
_preview/
  config.js               asset map: URL key -> data URI / local file
  config_1.js             asset map (continued) + module sources
  config_2.js             remaining html fragments, modules and attributes
  runtime.js              offline runtime: asset interception, history/router, document mounting
_astro/                   compiled css/js: three.js, gsap, page scripts, style bundle
production/               one saved document per title (<slug>.bin, html payload)
_external/                mirrored third-party assets referenced by the archive (disc art, stills)
fonts/                    PP Eiko, PP Neue Montreal, PP Museum (woff2)
images/                   favicon, webclip, grain/grid textures
data/
  site.json               how the archive is wired: scripts, globals, routes, type system
  productions.json        structured copy of every title: credits, year, genre, runtime,
                          tagline, synopsis, disc/trailer/vector paths
manifest.json             sha256 + byte size for every file in the repo
```

## Data over markup

`data/productions.json` is generated from the saved pages so you can read the catalogue without
parsing html: 12 titles, each with `title`, `slug`, `page` (null when the title has no detail
document), `year`, `genre`, `languages`, `runtime`, `directed_by`, `written_by`, `starring`,
`tagline`, `synopsis`, and `media`:

- `media.archived` — files that ship in this repo, under `_external/` (one disc artwork per title).
- `media.referenced` — paths the saved pages point at that were not part of the archive
  (trailer stills, vector marks). Derive those from the disc artwork instead of guessing urls.

10 titles carry a detail document; `hereditary` and `ex-machina` exist as disc artwork only, and
their credit fields are null on purpose.

`data/site.json` describes the boot order, the globals the runtime exposes, the routes and the
type/motion rules that give the thing its look.

`manifest.json` lists every file with a hash, so a rebuild can verify it is working from an
unmodified archive.

## Conventions

- Dark-on-paper only. No accent colour; hierarchy comes from scale, rules and white space.
- Micro-labels are uppercase, tracked wide, `subheading-xs`.
- Motion is slow and linear-ish: reveal lines, fade long, never bounce.
- Page transitions dissolve through the grain layer; the nav flips to the dark theme per page.

## Note

Independent design study. Not affiliated with, endorsed by or sponsored by any studio or brand
depicted here; trademarks, film imagery and artwork belong to their respective rights holders.
