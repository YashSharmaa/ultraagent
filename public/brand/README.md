# The mark

A U whose last stroke has lifted off as a dot. The U is the cupped hand that holds what you tell it; the dot is its attention, floating just above. Near-black U, orange dot, on cream.

Every file here is made by `pnpm brand:render` from one drawing, `mark.svg`, and the mascot's stills (`site/src/plush/`, posed by `pnpm site:render`). The mascot is the mark made soft, a white-and-orange plush; the tab icons stay the drawn mark, since fur at 16 and 32 px is a blur. Change that drawing (or the product's name in `config/control-plane.ts`) and run it again; `tests/brand/kit.test.ts` fails until you do. Never edit a picture by hand.

## The files

| File                                                    | What it is for                                                                                           |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `mark.svg`                                              | The master. Near-black U, orange dot, on nothing.                                                        |
| `mark-dark.svg`                                         | The same for dark grounds: cream U, brighter orange dot.                                                 |
| `mark.png`, `mark-dark.png`                             | The mark on nothing, 1024 px, for light and for dark grounds.                                            |
| `mark-on-light.png`, `mark-on-dark.png`                 | The mark on its own ground (cream with the warm glow; charcoal), 1024 px.                                |
| `lockup.svg`, `lockup-dark.svg`                         | The mark beside the name, for light and for dark.                                                        |
| `lockup-on-light.png`, `lockup-on-dark.png`             | The lockup on its ground, 2400 px wide.                                                                  |
| `avatar.png`                                            | Telegram's and any channel's profile picture, 640 px. The mark sits well inside the circle they crop to. |
| `icon-192.png`, `icon-512.png`, `icon-maskable-512.png` | A phone's home screen (the web manifest): the mascot on cream; the maskable one inside the safe circle.  |
| `share.jpg`                                             | What a pasted link shows, 1200 by 630: the lockup beside the mascot.                                     |
| `avatar-mascot.jpg`                                     | The mascot as a chat's profile picture, 512 px, inside the circle chats crop to. Made, set nowhere yet.  |
| `mascot-rest.webp`, `mascot-wait.webp`                  | The mascot, small, for the app's quiet places: a place kept on the waitlist, a page with nothing yet.    |
| `dot.webp`                                              | The dot as a ball of orange fur, from the mascot's own render.                                           |
| `brand.json`                                            | What each file was made from, with hashes.                                                               |

The app's tab icons (`app/icon.svg`, `app/favicon.ico`) and home-screen icon (`app/apple-icon.png`) come from the same run.

## Clear space

Keep empty space around the mark at least as wide as half the U's width, about the height of two dots stacked. Around the lockup, keep at least the height of its capitals on every side. Nothing else (text, a frame, another logo) goes inside that space.

## Smallest sizes

- The mark alone: 16 px tall on a screen. Below 24 px use the tile (`favicon.ico`, the app icons), which draws it larger in its square.
- The lockup: 96 px wide on a screen.

## Colours

- Near-black `#181512` and orange `#fb7c01` on light grounds.
- Cream `#f5eee0` and orange `#fd8722` on dark grounds.
- The ground it sits on is cream `#faf2e1`, sand `#f4e5cd` or charcoal `#151311`.

## Please don't

- Recolour it. The dot is always orange and the U is always near-black or cream. Never an orange U, never a dot in another colour.
- Put it on orange, brown, red, a photograph or a busy pattern.
- Stretch, squash, rotate, outline, shadow, bevel or add a gradient to it.
- Move the dot, join it to the U, or drop it. The dot leaves the U only in motion on our own pages.
- Set the name in another typeface, in lower case beside the mark, or as one unbroken run of capitals. Beside the mark, the name's two halves sit a little apart, as on the landing page.
- Rebuild it from a screenshot. Use these files.
