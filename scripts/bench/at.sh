#!/bin/sh
# at.sh <folder> <file.png> <js>: runs a line of script in the page (to scroll or open something), waits, and takes a picture.
P="node scripts/bench/phone.mjs $1"
$P eval "(async()=>{ $3; await new Promise((r) => setTimeout(r, 900)); return 1 })()" >/dev/null
$P shot "$2"
