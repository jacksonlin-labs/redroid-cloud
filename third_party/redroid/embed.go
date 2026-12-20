// Package redroidimage carries the build context for the identity and GMS
// images so the Controller can build them itself.
//
// Embedding the same files build.sh uses keeps one source of truth: an operator
// running the script by hand and the console building through the API produce
// the same image from the same Dockerfile and the same overlay. The alternative
// - copying the context into the Go tree - would be two copies that drift, and
// the one nobody edits would be the one that ships.
//
// The two payloads that are not here, Magisk's applet and MindTheGapps, are
// downloaded and checksummed at build time by both paths. They are licensed
// artifacts of other projects and have no business in this repository.
package redroidimage

import "embed"

//go:embed Dockerfile Dockerfile.gms overlay gms gralloc-patch.json
var Context embed.FS
