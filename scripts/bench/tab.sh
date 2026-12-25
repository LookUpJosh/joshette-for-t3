#!/bin/sh
# tab.sh <folder> <tab label> <file.png> [scroll]: opens the app afresh at phone size, goes to a tab and takes a picture.
P="node scripts/bench/phone.mjs $1"
$P eval "location.reload()" >/dev/null
sleep 0.8
$P eval "await new Promise((r) => setTimeout(r, 3500))" >/dev/null
$P eval "[...document.querySelectorAll('button[aria-label]')].find((b) => b.getClientRects().length && b.ariaLabel.startsWith('$2')).click()" >/dev/null
sleep 0.8
[ -n "$4" ] && $P eval "(()=>{const l=[...document.querySelectorAll('.overflow-y-auto')].filter(e=>e.getClientRects().length&&e.scrollHeight>e.clientHeight+40).at(-1);if(l)l.scrollTop=$4;return 1})()" >/dev/null && sleep 0.4
$P shot "$3"
