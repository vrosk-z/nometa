#!/usr/bin/env bash
#
# Download third-party real-camera JPEG samples used as test fixtures.
#
# Source:  https://github.com/ianare/exif-samples  (archived repo)
# Commit:  5332a9cf0220e9c6c93f88a187daa90808051e10  (pinned)
# License: Attribution-ShareAlike 4.0 International (CC BY-SA 4.0),
#          per the repo README. Binaries are NOT committed to this project;
#          run this script to fetch them locally. The derived ground-truth
#          JSONs (../ground-truth/) are our own data and ARE committed.
#
# Tests that consume these files must skip gracefully when jpeg/external/ is
# empty (i.e. when this script has not been run).
#
# Usage:  ./fetch-external.sh
set -euo pipefail

COMMIT="5332a9cf0220e9c6c93f88a187daa90808051e10"
BASE="https://raw.githubusercontent.com/ianare/exif-samples/${COMMIT}/jpg"

# Destination: jpeg/external/ next to this script.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST="${SCRIPT_DIR}/jpeg/external"
mkdir -p "$DEST"

# Map: "<source-path-in-repo>|<local-filename>"
# Chosen for vendor/feature diversity: multiple makers, GPS, orientation!=1,
# maker notes, XMP, Apple HDR, modern smartphone.
FILES=(
  "Canon_40D.jpg|canon-40d.jpg"                        # Canon DSLR, EXIF baseline
  "Nikon_D70.jpg|nikon-d70.jpg"                         # Nikon DSLR
  "Pentax_K10D.jpg|pentax-k10d.jpg"                     # Pentax DSLR, XMP creator
  "Panasonic_DMC-FZ30.jpg|panasonic-fz30.jpg"           # Panasonic, rich maker notes
  "gps/DSCN0010.jpg|nikon-coolpix-p6000-gps.jpg"        # Nikon compact, GPS + maker notes + XMP
  "orientation/landscape_6.jpg|orientation-rotate90.jpg" # Orientation = 6 (Rotate 90 CW)
  "hdr/iphone_hdr_YES.jpg|apple-iphone6-hdr-gps.jpg"     # Apple iPhone, HDR, GPS, maker notes
  "mobile/HMD_Nokia_8.3_5G.jpg|nokia-83-5g-gps.jpg"      # Modern Android smartphone, GPS
)

echo "Fetching ${#FILES[@]} external samples from ianare/exif-samples @ ${COMMIT:0:12} ..."
for entry in "${FILES[@]}"; do
  src="${entry%%|*}"
  dst="${entry##*|}"
  echo "  ${src} -> jpeg/external/${dst}"
  curl -sfL "${BASE}/${src}" -o "${DEST}/${dst}"
done

echo "Done. ${#FILES[@]} files in ${DEST}"
