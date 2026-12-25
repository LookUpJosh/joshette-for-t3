#!/bin/sh
# see.sh <folder> <text in a chat row> <file.png>: scrolls the chat to the row with that text and takes a picture.
P="node scripts/bench/phone.mjs $1"
$P eval "(()=>{const l=document.querySelector('[data-msg]').closest('.overflow-y-auto');const e=[...l.querySelectorAll('[data-msg],[data-summary]')].find(x=>x.innerText.includes('$2'));if(!e)return 'not found';l.scrollTop+=e.getBoundingClientRect().top-${4:-120};return 'ok'})()" >/dev/null
sleep 0.4
$P shot "$3"
