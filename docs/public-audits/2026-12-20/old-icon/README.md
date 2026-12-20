# A Home Screen icon added under the old status bar style

iOS 27.2 Simulator, iPhone 17.

## Why the band stayed after the fix

The host page's status bar style was changed from `black-translucent` to `default`, so the Home Screen app would reach
the bottom of the screen. The band stayed on a phone where Mako had been added before that change.

`status-bar-style-by-icon.png` is a test page with a green layer covering the whole screen and a red bar at its foot,
shown in four cases. From the left:

1. An icon added while the page said `black-translucent`, now served `black-translucent`.
2. The same icon, now served `default`.
3. An icon added while the page said `default`, now served `default`.
4. That icon, now served `black-translucent`.

The style an icon is added with decides the band. What the page says at launch changes nothing. The first two cases
stop 62 pt short of the bottom; the last two fill the screen.

The page can still tell the old icon apart. It is the only standalone page with a top safe area in portrait: 62 px on
the old icon, 0 on the new one. Switching the viewport to `viewport-fit=auto` at runtime makes iOS give the old icon
the whole screen too.

## The app, before and after

`old-icon.png` shows Mako on an icon added under `black-translucent`. Each row is the list, a Thread, and the Thread
with the keyboard up.

- Top row, before: a band under the list and under the Thread's composer.
- Bottom row, after: `old-icon.ts` switches the viewport, and both reach the bottom. The composer still clears the
  home indicator, from the inset kept in `--safe-bottom`, and still sits on the keyboard.

An icon added after the fix looks the same as the bottom row, and the page never switches on it.
