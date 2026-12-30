# Place artwork

Mount `PlaceScene` in a positioned frame. The still covers the frame, centered horizontally and anchored at the bottom. Give each painting its own coordinates as fractions of its intrinsic width and height. Measure `waterline` down from the top to the first row safe to move across the whole painting. Measure `finX` and `finY` at the center of the fin's base. For example, the Chicago study uses 816/1024, 1054/1536 and 884/1024 respectively. The fin mask assumes a silhouette like the study, so check the edges and wake when adding art.

With motion enabled, a low-power WebGL2 context refracts the original water and varies its existing highlights. A single triangle covers the water strip at up to 1536 pixels wide and 320,000 pixels total. Submissions run at about 30 frames per second and stop after 30 seconds without input. Typing, editing, scrolling and wheel events immediately freeze the last frame. The next pointer press or movement outside a drag resumes from that frame without rebuilding the context. Changing images, disabling motion, reducing motion, hiding, covering or blurring the window, scrolling the scene out of view or unmounting removes the layer and releases its context. Without WebGL2 the still remains.

On a disposable focused Vite desk at `/?mock&app=rail` with motion allowed, run
`await (await import('/src/dev/test-place-scene.tsx')).testPlaceScene()` in the console to check cover sizing, input pauses, swaps, coverage, off and unmount using the browser's GPU.
