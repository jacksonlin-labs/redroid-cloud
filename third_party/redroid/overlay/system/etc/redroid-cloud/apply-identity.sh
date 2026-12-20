#!/system/bin/sh
#
# Applies the per-instance identity file the Controller writes on the host.
#
# The file lives on the /data bind mount, so the Controller writes it directly
# to <dataPath>/local/redroid-cloud/identity.prop without going through ADB and
# without rebuilding an image per profile.
#
# Timing is decided here rather than by the writer, because the constraints were
# measured against reDroid rather than derived from anything the Controller can
# know (2026-08-31, the LAN test host, redroid 14.0.0):
#
#   * a property whose value must be visible to apps has to be set before
#     zygote, or processes that cached it at startup keep the old value;
#   * `ro.boot.redroid_*` cannot be deleted before the display stack has read
#     them, but deleting them after boot is completed leaves capture intact -
#     screencap returned the same 10368016 bytes before and after;
#   * `ro.hardware` and `ro.boot.hardware` can be rewritten after boot for the
#     same reason. Rewriting `ro.hardware` at boot instead leaves surfaceflinger
#     restarting forever, because it selects HAL module names;
#   * `ro.hardware.gralloc` cannot be touched at all. Every gralloc client
#     resolves it lazily, so changing it post-boot breaks the next allocation:
#     screencap went from 10368016 bytes to 0 with only that property changed.
#
# Usage: apply-identity.sh early|late

set -u

IDENTITY=/data/local/redroid-cloud/identity.prop
MAGISK=/system/etc/redroid-cloud/magisk
PHASE="${1:-early}"

[ -r "$IDENTITY" ] || exit 0
[ -x "$MAGISK" ] || exit 0

# Properties that must not be written until the display stack has finished with
# them. Everything else is applied early.
is_late() {
    case "$1" in
        ro.hardware | ro.boot.hardware) return 0 ;;
        *) return 1 ;;
    esac
}

# Refused outright, at any phase. The domain layer rejects it too; this is the
# copy that sits next to the measurement.
is_refused() {
    case "$1" in
        ro.hardware.gralloc) return 0 ;;
        *) return 1 ;;
    esac
}

while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
        '' | '#'*) continue ;;
    esac
    verb="${line%% *}"
    rest="${line#* }"

    case "$verb" in
        set)
            name="${rest%%=*}"
            value="${rest#*=}"
            [ "$name" = "$rest" ] && continue
            is_refused "$name" && continue
            if is_late "$name"; then
                [ "$PHASE" = "late" ] || continue
            else
                [ "$PHASE" = "early" ] || continue
            fi
            "$MAGISK" resetprop "$name" "$value"
            ;;
        delete)
            [ "$PHASE" = "late" ] || continue
            is_refused "$rest" && continue
            "$MAGISK" resetprop --delete "$rest"
            ;;
        secure)
            # A secure setting, not a property: android_id lives in the settings
            # provider, so resetprop cannot reach it and the boot arguments carry
            # nothing for it. It has to be written after the framework is up,
            # which is why it is a late-only directive. Format: "secure NAME VAL".
            [ "$PHASE" = "late" ] || continue
            name="${rest%% *}"
            value="${rest#* }"
            [ "$name" = "$rest" ] && continue
            /system/bin/settings put secure "$name" "$value"
            ;;
    esac
done < "$IDENTITY"

exit 0
