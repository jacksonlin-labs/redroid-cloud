GO ?= go
GOFMT ?= $(shell $(GO) env GOROOT)/bin/gofmt
GO_PACKAGES ?= ./cmd/... ./internal/...
CONTROLLER_VERSION ?= 0.4.0

# The Controller no longer embeds a web console: the legacy admin SPA was
# retired once apps/web took over its pages, so there is no front-end build in
# this Makefile. The platform's own web build lives in the pnpm workspace
# (`pnpm run check:platform`).

.PHONY: build check fmt fmt-check test test-race vet linux-build release-verify

build:
	$(GO) build -ldflags "-X main.buildVersion=$(CONTROLLER_VERSION)" -o bin/redroid-controller ./cmd/redroid-controller
	$(GO) build -o bin/redroid-controller-db ./cmd/redroid-controller-db
	$(GO) build -o bin/redroid-controller-quota ./cmd/redroid-controller-quota

fmt:
	$(GO) fmt $(GO_PACKAGES)

fmt-check:
	@test -z "$$($(GOFMT) -l cmd internal)"

test:
	$(GO) test $(GO_PACKAGES)

test-race:
	$(GO) test -race $(GO_PACKAGES)

vet:
	$(GO) vet $(GO_PACKAGES)

linux-build:
	CGO_ENABLED=0 GOOS=linux GOARCH=amd64 $(GO) build -ldflags "-X main.buildVersion=$(CONTROLLER_VERSION)" -o bin/redroid-controller-linux-amd64 ./cmd/redroid-controller
	CGO_ENABLED=0 GOOS=linux GOARCH=amd64 $(GO) build -o bin/redroid-controller-db-linux-amd64 ./cmd/redroid-controller-db
	CGO_ENABLED=0 GOOS=linux GOARCH=amd64 $(GO) build -o bin/redroid-controller-quota-linux-amd64 ./cmd/redroid-controller-quota

check: fmt vet test build

release-verify: fmt-check vet test test-race build linux-build
