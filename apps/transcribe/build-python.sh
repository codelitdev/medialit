#!/bin/sh
# Collects Python, faster-whisper and the libraries they load into one
# directory, which is copied over the API image (see Dockerfile):
#
#   build-python.sh <amd64|arm64> <requirements.txt> <api image files> <directory>
#
# Runs on Debian 13 of any platform: everything for the target platform is
# downloaded and unpacked, never run. Libraries that are in the API image
# already are not copied again.
set -eu

arch=$1
requirements=$2
api=$3
root=$4
case "$arch" in
amd64) machine=x86_64 ;;
arm64) machine=aarch64 ;;
*) echo "No wheels for $arch" >&2 && exit 1 ;;
esac
triplet=$machine-linux-gnu
libdir=$root/usr/lib/$triplet
status=$root/var/lib/dpkg/status.d
venv=$root/opt/transcribe/venv
site=$venv/lib/python3.13/site-packages
mkdir -p "$libdir" "$status" "$venv/bin" "$site" /debs /extra

# Python and the packages its standard library loads.
(cd /debs && apt-get download \
    "python3.13-minimal:$arch" "libpython3.13-minimal:$arch" \
    "libpython3.13-stdlib:$arch" "libexpat1:$arch" "libffi8:$arch" \
    "libsqlite3-0:$arch" "libuuid1:$arch" "libbz2-1.0:$arch" \
    "liblzma5:$arch" "libssl3t64:$arch" "zlib1g:$arch" \
    "libstdc++6:$arch" "libgcc-s1:$arch" "libc6:$arch")
for deb in /debs/*.deb; do dpkg-deb -x "$deb" /extra; done

mkdir -p "$root/usr/bin"
cp /extra/usr/bin/python3.13 "$root/usr/bin/"
cp -a /extra/usr/lib/python3.13 "$root/usr/lib/"
# Terminal editing modules, which need ncurses and readline, and tools no
# script here uses.
(cd "$root/usr/lib/python3.13" &&
    rm -rf idlelib ensurepip pydoc_data turtledemo test curses \
        lib-dynload/_curses* lib-dynload/readline* lib-dynload/_dbm* \
        lib-dynload/_gdbm* EXTERNALLY-MANAGED)

# The same layout `python3 -m venv` makes.
ln -s /usr/bin/python3.13 "$venv/bin/python"
printf 'home = /usr/bin\ninclude-system-site-packages = false\nversion = 3.13\n' \
    >"$venv/pyvenv.cfg"

# Wheels for the target platform. --no-deps: requirements.txt lists every
# package. PyAV is left out; av_stub.py stands in for it.
grep -v '^av==' "$requirements" >/tmp/requirements.txt
glibc=""
for minor in $(seq 17 41); do glibc="--platform manylinux_2_${minor}_$machine $glibc"; done
# shellcheck disable=SC2086
python3 -m pip install --no-cache-dir --no-compile --no-deps \
    --only-binary=:all: --python-version 3.13 --implementation cp \
    $glibc --platform "manylinux2014_$machine" --target "$site" \
    -r /tmp/requirements.txt
cp /av_stub.py "$site/av.py"

# Tests, type stubs, C headers and the packages' own command line tools and
# model converters, none of which run here, and onnxruntime's C library, a
# second copy of what its Python module has built in.
(cd "$site" &&
    rm -rf bin numpy/f2py numpy/_core/include numpy/_core/lib numpy/random/lib \
        onnxruntime/transformers onnxruntime/quantization onnxruntime/tools \
        onnxruntime/capi/libonnxruntime.so* &&
    find . -type d \( -name tests -o -name test \) -prune -exec rm -rf {} + &&
    find . -type f \( -name '*.pyi' -o -name '*.h' -o -name '*.hpp' \
        -o -name '*.c' -o -name '*.pyx' -o -name '*.pxd' -o -name '*.a' \) -delete)
# Compiled once here: the image's user can't write next to the sources.
python3.13 -m compileall -q -j 0 --invalidation-mode unchecked-hash \
    -s "$root" -p / "$site" "$root/usr/lib/python3.13"

# Libraries outside the wheels, followed through NEEDED entries.
queue="$root/usr/bin/python3.13 $(find "$site" "$root/usr/lib/python3.13" -name '*.so*' -type f | tr '\n' ' ')"
while [ -n "$queue" ]; do
    next=""
    for file in $queue; do
        for lib in $("$triplet-objdump" -p "$file" | awk '$1 == "NEEDED" { print $2 }'); do
            [ ! -e "$api/usr/lib/$triplet/$lib" ] || continue
            [ ! -e "$libdir/$lib" ] || continue
            # Wheels carry some of their libraries beside their code.
            [ -z "$(find "$site" -name "$lib" -print -quit)" ] || continue
            found=/extra/usr/lib/$triplet/$lib
            if [ ! -e "$found" ]; then
                echo "$file needs $lib, which wasn't found" >&2
                exit 1
            fi
            cp -L "$found" "$libdir/$lib"
            next="$next $libdir/$lib"
        done
    done
    queue=$next
done

# Status and licence of each Debian package used, for vulnerability scanners.
for deb in /debs/*.deb; do
    name=$(dpkg-deb -f "$deb" Package)
    [ ! -e "$api/var/lib/dpkg/status.d/$name" ] || continue
    { dpkg-deb -f "$deb" && echo "Status: install ok installed"; } >"$status/$name"
    copyright=/extra/usr/share/doc/$name/copyright
    if [ -e "$copyright" ]; then
        install -D -m 644 "$copyright" "$root/usr/share/doc/$name/copyright"
    fi
done
