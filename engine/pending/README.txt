Edits to files of Chromium and Brave for batch 53. This folder goes away when all of them are in the tree and saved.

  chromium.patch         is IN THE TREE already (the reverse check fits). It must not be applied again.
  name-and-icon.patch    #349, the name and the icon of C1. Not in the tree, and it fits.
  moving-style.patch     #329, the style of something that moves. Not in the tree, and it fits.

In this order:
  node scripts/engine.js copy                                 our own files, and launcher/c1.ico as brave/app/theme/brave/win/c1.ico
  git -C <src> apply engine/pending/name-and-icon.patch       it reaches into brave/ as well
  git -C <src> apply engine/pending/moving-style.patch
Every file is in the lists of scripts/engine.js, so `engine.js save` takes the edits over.
