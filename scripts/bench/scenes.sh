#!/bin/sh
# scenes.sh <folder> <zeusPort> <fakeT3Port> <out folder>: the quieter scenes, one after another, each on a fresh bench Zeus.
F=$1; A=$4
sh scripts/bench/fresh.sh $F one $2 $3;   sh scripts/bench/open.sh $F $A/18-one-question-dark.png dark; sh scripts/bench/open.sh $F $A/19-one-question-light.png light
sh scripts/bench/fresh.sh $F plain $2 $3; sh scripts/bench/open.sh $F $A/20-plain-questions-dark.png dark
sh scripts/bench/fresh.sh $F quiet $2 $3; sh scripts/bench/open.sh $F $A/21-nothing-waiting-dark.png dark; sh scripts/bench/open.sh $F $A/22-nothing-waiting-light.png light
sh scripts/bench/fresh.sh $F empty $2 $3; sh scripts/bench/open.sh $F $A/23-empty-chat-dark.png dark; sh scripts/bench/tab.sh $F Tasks $A/24-empty-tasks-dark.png
node scripts/bench/phone.mjs $F light >/dev/null; node scripts/bench/phone.mjs $F shot $A/25-empty-tasks-light.png; node scripts/bench/phone.mjs $F dark >/dev/null
sh scripts/bench/fresh.sh $F away $2 $3;  sh scripts/bench/tab.sh $F Tasks $A/10-tasks-top-dark.png
echo scenes done
