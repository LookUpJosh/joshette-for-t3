#!/bin/sh
# open.sh <folder> <file.png> [dark|light]: opens the app afresh, as on coming back to it, and takes a picture once it has settled.
# The reload and the wait run while the phone's size is held, so the chat lands where it would on a phone.
P="node scripts/bench/phone.mjs $1"
[ -n "$3" ] && $P "$3" >/dev/null
$P eval "location.reload()" >/dev/null
sleep 0.8
$P eval "await new Promise((r) => setTimeout(r, 4500))" >/dev/null
$P shot "$2"
