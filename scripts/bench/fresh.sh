#!/bin/sh
# fresh.sh <folder> <scene> <zeusPort> <fakeT3Port>: a bench Zeus on an empty folder with a seeded scene, and the phone open on it.
node scripts/bench/phone.mjs "$1" close >/dev/null 2>&1
for p in $(netstat -ano | grep -E ":($3|$4)\s" | grep LISTEN | awk '{print $5}' | sort -u); do taskkill //F //PID $p >/dev/null 2>&1; done
sleep 1; rm -rf "$1"
(nohup node scripts/bench/zeus.mjs "$1" "$3" "$4" > /dev/null 2>&1 &)
sleep 6
node scripts/bench/seed.mjs "$1" "$2" "$3" "$4" | tail -1
node scripts/bench/phone.mjs "$1" open "http://127.0.0.1:$3" >/dev/null 2>&1
sleep 4
