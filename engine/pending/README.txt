Edits to Chromium's and V8's files for batch 52 that are not in the tree yet. This folder goes away when they are.
  git -C <src> apply --exclude=v8/* chromium.patch
  git -C <src>/v8 apply -p2 --include=src/* chromium.patch
Every file is in the list of scripts/engine.js, so `engine.js save` takes the edits over.
The parser, scripts, events, images, frames and ends of requests: docs/REPLAY.md, "Order". C1ByName: properties a script names, such as
localStorage.id, which call no function. worker_thread.cc and the two .tq files are in engine/patches already, but were never put into the tree.
PageAnimator asks for another frame while a callback is left, so that needs no edit.
