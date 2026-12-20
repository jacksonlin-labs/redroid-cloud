# Adds Google Mobile Services on top of an identity image.
#
# A separate file rather than a flag in the other Dockerfile: Docker has no
# conditional COPY, and layering gms on identity composes exactly the way the
# tag reads. The base here is always an image this repo built.
#
# LICENCE. The payload is MindTheGapps, which redistributes Google's proprietary
# applications. This project has no GMS agreement, so an image built from this
# file is for internal use only: it must not be pushed to any public registry
# and must not ship to a third party. See
# docs/platform/decisions/ADR-016-GMS集成边界与完整性档位.md.

ARG BASE
FROM ${BASE}

# MindTheGapps' payload maps one-to-one onto reDroid's layout: /product and
# /system_ext are symlinks to these, verified on redroid 13.0.0.
COPY gapps/system/product/ /system/product/
COPY gapps/system/system_ext/ /system/system_ext/

# Without this the instance stops at the setup wizard, which MindTheGapps
# installs and reDroid otherwise has no reason to carry. The property is unset
# in the base image, so init is free to set it; gapps.rc in the payload itself
# uses the same mechanism, which is what says it works here.
COPY gms/redroid-cloud-gms.rc /system/product/etc/init/redroid-cloud-gms.rc
