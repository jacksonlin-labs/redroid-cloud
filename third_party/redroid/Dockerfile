# Adds the identity layer to a published reDroid image. Nothing is compiled and
# nothing runs at build time: the layer is one 428 KiB binary, two init .rc files,
# one shell script and the base's own gralloc library with 17 bytes patched, so
# the build is a copy and the result differs from its base by exactly those
# five files.
#
# Deliberately no `# syntax=` directive and no BuildKit-only flags. This host
# cannot reach Docker Hub - every image it runs was pulled ahead of time - and a
# frontend fetch would make the build depend on connectivity it does not have.
# File modes come from the build context instead: git carries the executable bit
# on the script, and build.sh chmods the binary it extracts.
#
# The base must be digest-pinned. `build.sh` refuses anything else.

ARG BASE
FROM ${BASE}

# The applet that does the work. Extracted from the Magisk APK by build.sh
# rather than vendored, so the version and its checksum stay visible in one
# place instead of as an opaque blob in git.
COPY magisk /system/etc/redroid-cloud/magisk

COPY overlay/system/etc/redroid-cloud/apply-identity.sh \
     /system/etc/redroid-cloud/apply-identity.sh
COPY overlay/system/etc/init/redroid-cloud-identity.rc \
     /system/etc/init/redroid-cloud-identity.rc

# Not identity: the one image fix every instance built here needs. See the
# file's header.
COPY overlay/system/etc/init/redroid-cloud-media-codec.rc \
     /system/etc/init/redroid-cloud-media-codec.rc

# The base's own gralloc.gbm.so with one branch patched so an unknown pixel
# format fails instead of crashing the allocator (MC-T4-fix-2). The builder
# reads it from BASE, checks it byte for byte against gralloc-patch.json and
# refuses a base it has no patch for, so this never replaces a different
# library.
COPY gralloc/gralloc.gbm.so /vendor/lib64/hw/gralloc.gbm.so

# No ENTRYPOINT or CMD here on purpose: the base's entrypoint is reDroid's init,
# and the Controller supplies the whole command line itself.
