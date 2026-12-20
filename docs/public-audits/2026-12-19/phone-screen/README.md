# The phone's web app fills the screen and sits on the keyboard

Measured in the iOS 27.2 Simulator (Xcode 27) on an iPhone SE (3rd generation), an iPhone 17 and an iPhone 17 Pro
Max, dark appearance, against a local stack and a scripted Mac. Not checked on a real iPhone or on iOS before 27.

## What was wrong

1. **A band at the bottom of the Home Screen app.** The host page asked for the `black-translucent` status bar. On
   iOS 27 a Home Screen app with it is given a view one status bar's height short of the screen's bottom: 62 points
   on an iPhone 17 and a Pro Max, 20 on an SE. The rest showed iOS's own dark fill, and no CSS reaches it: even a
   `100lvh` element is cut off at the view's edge. With the default status bar style the page starts under the status
   bar, iOS fills the status bar in the page's colour, and the page reaches the home indicator. Safari tabs had no
   band: Safari draws its toolbar over the page and tints under it.
2. **The composer floated above the keyboard.** The keyboard's height was `innerHeight` less the visual viewport. iOS
   27 shrinks `innerHeight` with the keyboard (Safari tab, iPhone 17: `innerHeight` 384 and visual viewport 384 with
   the keyboard up, layout viewport 714), so the sum was always 0. The page never knew the keyboard was up, and the
   status line under the composer, 44 points, stayed between the box and the keyboard. A quiet Mac's composer also
   never asked for the fold.

## Before and after

Each picture, left to right, in pairs of before and after: the list on the Home Screen, a Thread with the keyboard
up on the Home Screen, and the same in a Safari tab.

- [iPhone SE](se.png)
- [iPhone 17](iphone17.png)
- [iPhone 17 Pro Max](promax.png)

After, every sampled pixel of the bottom rows of the Home Screen list is the app's surface (29, 26, 25) on all three;
before, the bottom band read (20, 15, 13). With the keyboard up the box ends where the visible area does (iPhone 17
Home Screen: visual viewport 416 points, app 416, status line 0).

## Not covered

Landscape with the keyboard up: the Simulator didn't show the on-screen keyboard in landscape. iOS 26 and earlier
weren't available to test.
