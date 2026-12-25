#!/bin/sh
# Collects what the API image needs from Debian into one directory, which
# becomes the image's file system (see ../Dockerfile):
#
#   collect-rootfs.sh <amd64|arm64> <directory>
#
# - ffmpeg, ffprobe and cwebp from /built, prlimit and a shell
# - the libraries those and Bun load, followed through each file's NEEDED
#   entries, because ldd can't read programs built for another platform
# - CA certificates, time zones and the user database
# - each package's status and licence, in the layout distroless images use, so
#   vulnerability scanners see what is installed
set -eu

arch=$1
root=$2
triplet=$(dpkg-architecture -a "$arch" -qDEB_HOST_MULTIARCH 2>/dev/null)
libdir=$root/usr/lib/$triplet

mkdir -p "$libdir" "$root/usr/bin" "$root/usr/local/bin" "$root/usr/share/doc" \
    "$root/etc/ssl/certs" "$root/var/lib/dpkg/status.d" "$root/app"
ln -s usr/bin "$root/bin"
ln -s usr/lib "$root/lib"
install -d -m 1777 "$root/tmp" "$root/var/tmp"
install -d -m 700 "$root/root"
install -d -m 700 -o 1000 -g 1000 "$root/home/bun"

# Copies a package's status and licence.
record_package() {
    [ ! -e "$root/var/lib/dpkg/status.d/$1" ] || return 0
    dpkg-query -s "$1:$arch" >"$root/var/lib/dpkg/status.d/$1" 2>/dev/null ||
        dpkg-query -s "$1" >"$root/var/lib/dpkg/status.d/$1"
    install -D -m 644 "/usr/share/doc/$1/copyright" \
        "$root/usr/share/doc/$1/copyright"
}

# Records a program taken or built from a Debian package that isn't
# installed here: name, version, architecture, licence file.
record_extra() {
    printf 'Package: %s\nStatus: install ok installed\nArchitecture: %s\nVersion: %s\nMaintainer: Debian\nDescription: %s\n' \
        "$1" "$arch" "$2" "$1" >"$root/var/lib/dpkg/status.d/$1"
    install -D -m 644 "$3" "$root/usr/share/doc/$1/copyright"
}

# These are taken apart, not installed: Debian allows only one platform's
# copy of each to be installed.
mkdir /debs /extra
chown _apt /debs
(cd /debs && apt-get download "dash:$arch" "util-linux:$arch" "libsmartcols1:$arch")
for deb in /debs/*.deb; do
    dpkg-deb -x "$deb" /extra
    name=$(dpkg-deb -f "$deb" Package)
    record_extra "$name" "$(dpkg-deb -f "$deb" Version)" \
        "/extra/usr/share/doc/$name/copyright"
done
for source in ffmpeg webp:libwebp; do
    source_dir=$(echo /src/"${source#*:}"-*/)
    record_extra "${source%:*}" \
        "$(dpkg-parsechangelog -l "$source_dir/debian/changelog" -S Version)" \
        "$source_dir/debian/copyright"
done

cp /built/usr/bin/ffmpeg /built/usr/bin/ffprobe /built/usr/bin/cwebp \
    /extra/usr/bin/prlimit /extra/usr/bin/dash "$root/usr/bin/"
ln -s dash "$root/usr/bin/sh"
ln -s bun "$root/usr/local/bin/bunx"

queue="/bun $(echo "$root"/usr/bin/*)"
while [ -n "$queue" ]; do
    next=""
    for file in $queue; do
        for lib in $(objdump -p "$file" | awk '$1 == "NEEDED" { print $2 }'); do
            [ ! -e "$libdir/$lib" ] || continue
            found=""
            for dir in "/built/usr/lib/$triplet" "/extra/usr/lib/$triplet" "/usr/lib/$triplet"; do
                if [ -e "$dir/$lib" ]; then
                    found=$dir/$lib
                    break
                fi
            done
            if [ -z "$found" ]; then
                echo "$file needs $lib, which wasn't found" >&2
                exit 1
            fi
            # Follows the symlink: the image has one file per library.
            cp -L "$found" "$libdir/$lib"
            next="$next $libdir/$lib"
            case "$found" in
            /usr/*)
                record_package "$(dpkg -S "$(readlink -f "$found")" | head -n 1 | cut -d: -f1)"
                ;;
            esac
        done
    done
    queue=$next
done

# The dynamic loader, at the path compiled into every program.
case "$arch" in
amd64) loader=/lib64/ld-linux-x86-64.so.2 ;;
arm64) loader=/lib/ld-linux-aarch64.so.1 ;;
*) echo "No loader path for $arch" >&2 && exit 1 ;;
esac
cp -L "/usr/lib/$triplet/${loader##*/}" "$libdir/${loader##*/}"
mkdir -p "$root${loader%/*}"
ln -s "/usr/lib/$triplet/${loader##*/}" "$root$loader"

apt-get install -y --no-install-recommends tzdata
record_package ca-certificates
record_package tzdata
cp /etc/ssl/certs/ca-certificates.crt "$root/etc/ssl/certs/"
cp -a /usr/share/zoneinfo "$root/usr/share/"
cp /usr/lib/os-release "$root/usr/lib/"
ln -s ../usr/lib/os-release "$root/etc/os-release"

cat >"$root/etc/passwd" <<'PASSWD'
root:x:0:0:root:/root:/bin/sh
bun:x:1000:1000::/home/bun:/bin/sh
nobody:x:65534:65534:nobody:/nonexistent:/bin/false
PASSWD
cat >"$root/etc/group" <<'GROUP'
root:x:0:
bun:x:1000:
nogroup:x:65534:
GROUP
echo "hosts: files dns" >"$root/etc/nsswitch.conf"
