# Sprite workshop

A pixel sprite editor for 16 × 16 px game tiles, with a 40 × 40 tile world to test your sprites in. It runs entirely in the browser: no backend, no build step, no dependencies to install.

- Draw sprites from 1 × 1 to 3 × 3 tiles, with up to 6 animation frames each
- Keep several 24-colour palettes per set and swap between them
- Build a map and walk around it with the animations playing
- Import and export sprite sheets, palettes and whole sets

Made for desktop and tablet, including Apple Pencil.

## Deploy to GitHub Pages

1. Create an empty repository on GitHub, without a README, licence or .gitignore.
2. In this folder, run the following with your own user and repository name:

   ```sh
   git remote add origin https://github.com/YOUR-USER/YOUR-REPO.git
   git push -u origin main
   ```

3. On GitHub, open **Settings > Pages**. Under **Build and deployment**, choose **Deploy from a branch**, then `main` and `/ (root)`, and save.

The site appears at `https://YOUR-USER.github.io/YOUR-REPO/` after a minute or so. Every later push to `main` updates it.

## Run it locally

Open `index.html` in a browser, or serve the folder:

```sh
python3 -m http.server 8000
```

## Your work is stored in the browser

Sets are saved in the browser's local storage for the site's address. They don't sync between devices, and clearing site data removes them. Use **Export > Editable set** for backups and to move work to another device or address.

## Exported files

| File | Contents |
| --- | --- |
| `name.png` | All sprites packed on a 16 px grid, animation frames side by side |
| `name.json` | Frame positions in the TexturePacker JSON hash layout, plus `layer`, `solid`, `fps` and an `animations` list |
| `name-map.json` | The test map: ground as rows of sprite names, objects with tile positions |
| `name-set.json` | The editable set, for importing again |
| `sprites/*.png` | One PNG per sprite, with animations as horizontal strips |
| `palettes/*.hex` | One palette per file, one colour per line |

## Code

| File | Purpose |
| --- | --- |
| `index.html` | Page structure, icons and the starter set as JSON |
| `styles.css` | All styling, light and dark |
| `app.js` | The app, in sections: colour, palettes, sprites, state, viewport, input, drawing, world, interface, import, export |

`PALETTE_SIZE`, `MAX_FRAMES`, `MAX_TILES`, `MAP` and `TILE` at the top of `app.js` hold the limits. The starter set is written for the current values of `PALETTE_SIZE` and `TILE`.

Icons are [Material Icons](https://github.com/google/material-design-icons) (Apache License 2.0). The Roboto Flex font loads from Google Fonts, and the page falls back to a system font without it.
