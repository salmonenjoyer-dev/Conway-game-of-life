#!/usr/bin/env sh
# Stamp a fresh ?v=<timestamp> on every local CSS/JS link so browsers
# fetch new copies after each deploy instead of mixing old and new files.
# Run before committing a change you're going to publish.
set -e
cd "$(dirname "$0")/.."
v=$(date +%Y%m%d%H%M%S)
sed -i -E "s#(href=\"styles\.css)(\?v=[0-9]+)?\"#\1?v=$v\"#; s#(src=\"src/main\.js)(\?v=[0-9]+)?\"#\1?v=$v\"#" index.html
sed -i -E "s#(from '\./[a-z]+\.js)(\?v=[0-9]+)?'#\1?v=$v'#" src/main.js
echo "version $v"
