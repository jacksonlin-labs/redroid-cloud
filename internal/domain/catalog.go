package domain

import (
	"errors"
	"net/url"
	"regexp"
	"strings"
	"unicode/utf8"
)

var imageDigestPattern = regexp.MustCompile(
	`^[A-Za-z0-9][A-Za-z0-9._/-]*@sha256:[a-f0-9]{64}$`,
)

type ImageCatalogEntry struct {
	ID             string `json:"id"`
	Name           string `json:"name"`
	AndroidRelease string `json:"androidRelease"`
	APILevel       int    `json:"apiLevel"`
	ImageDigest    string `json:"imageDigest"`
	Architecture   string `json:"architecture"`
	MinimumKernel  string `json:"minimumKernel,omitempty"`
	// HasIdentityLayer reports that this image carries the init hooks and
	// resetprop applet from third_party/redroid/. It cannot be inferred from a
	// digest, so an operator states it when cataloguing the image.
	HasIdentityLayer bool   `json:"hasIdentityLayer"`
	Status           string `json:"status"`
	InstanceCount    int    `json:"instanceCount"`
}

func (entry ImageCatalogEntry) Validate() error {
	if !safeIdentifier.MatchString(entry.ID) ||
		!validOptionalCatalogName(entry.Name) ||
		entry.AndroidRelease == "" ||
		entry.APILevel < 1 ||
		!imageDigestPattern.MatchString(entry.ImageDigest) ||
		(entry.Architecture != "amd64" && entry.Architecture != "arm64") ||
		!validImageStatus(entry.Status) {
		return errors.New("image catalog entry is invalid")
	}
	return nil
}

type ResourceProfile struct {
	ID              string      `json:"id"`
	Name            string      `json:"name"`
	CPUMillicores   int64       `json:"cpuMillicores"`
	MemoryBytes     int64       `json:"memoryBytes"`
	MemorySwapBytes int64       `json:"memorySwapBytes"`
	PidsLimit       int64       `json:"pidsLimit"`
	DiskBytes       int64       `json:"diskBytes"`
	InodeLimit      int64       `json:"inodeLimit"`
	BootProfile     BootProfile `json:"bootProfile"`
	Status          string      `json:"status"`
}

func (profile ResourceProfile) Validate() error {
	if !safeIdentifier.MatchString(profile.ID) ||
		!validOptionalCatalogName(profile.Name) ||
		profile.CPUMillicores <= 0 ||
		profile.CPUMillicores%1000 != 0 ||
		profile.MemoryBytes <= 0 ||
		profile.MemorySwapBytes < profile.MemoryBytes ||
		profile.PidsLimit <= 0 ||
		profile.DiskBytes <= 0 ||
		profile.InodeLimit <= 0 ||
		profile.BootProfile.Width < 1 ||
		profile.BootProfile.Height < 1 ||
		profile.BootProfile.DPI < 1 ||
		profile.BootProfile.FPS < 1 ||
		(profile.BootProfile.GPUMode != "guest" &&
			profile.BootProfile.GPUMode != "host") ||
		!validRuntimeCatalogStatus(profile.Status) {
		return errors.New("resource profile is invalid")
	}
	return nil
}

func validOptionalCatalogName(name string) bool {
	return name == "" ||
		(strings.TrimSpace(name) == name && utf8.RuneCountInString(name) <= 80)
}

type ProxyProfile struct {
	ID string `json:"id"`
	// Name is what the console shows. It is free to change at any time - only
	// the id is referenced by an instance - and the store falls back to the id
	// when it is empty, so a caller that predates the field still writes a
	// profile that renders.
	Name   string      `json:"name,omitempty"`
	Mode   string      `json:"mode"`
	Config ProxyConfig `json:"config"`
	Status string      `json:"status"`
}

type ProxyConfig struct {
	Host        string   `json:"host,omitempty"`
	Port        int      `json:"port,omitempty"`
	BypassHosts []string `json:"bypassHosts,omitempty"`
}

func (profile ProxyProfile) Validate() error {
	if len(profile.Name) > 80 || strings.TrimSpace(profile.Name) != profile.Name {
		return errors.New("proxy profile name is invalid")
	}
	if !safeIdentifier.MatchString(profile.ID) ||
		(profile.Mode != "none" &&
			profile.Mode != "http" &&
			profile.Mode != "socks5") ||
		(profile.Status != "enabled" && profile.Status != "disabled") ||
		!profile.Config.validForMode(profile.Mode) {
		return errors.New("proxy profile is invalid")
	}
	return nil
}

// validForMode checks the config against what its mode is allowed to carry.
//
// http and socks5 take the same shape - an upstream address the router dials -
// and differ only in the protocol spoken to it, so they share one branch. No
// mode carries credentials: the catalog deliberately stores no proxy password or
// token, so only unauthenticated upstreams are expressible.
func (config ProxyConfig) validForMode(mode string) bool {
	switch mode {
	case "none":
		return config.Host == "" && config.Port == 0 &&
			len(config.BypassHosts) == 0
	case "http", "socks5":
		if !validProxyHost(config.Host) || config.Port < 1 ||
			config.Port > 65535 {
			return false
		}
		for _, host := range config.BypassHosts {
			if host == "" || len(host) > 253 ||
				strings.ContainsAny(host, " ,=\t\r\n") {
				return false
			}
		}
		return true
	default:
		return false
	}
}

func validProxyHost(host string) bool {
	if host == "" || len(host) > 253 || strings.TrimSpace(host) != host ||
		strings.ContainsAny(host, "/?#@,=\t\r\n") {
		return false
	}
	parsed, err := url.Parse("http://" + host)
	return err == nil && parsed.User == nil && parsed.Host == host &&
		parsed.Hostname() != "" && parsed.Port() == ""
}

type CatalogSnapshot struct {
	Images           []ImageCatalogEntry `json:"images"`
	ResourceProfiles []ResourceProfile   `json:"resourceProfiles"`
	ProxyProfiles    []ProxyProfile      `json:"proxyProfiles"`
	DeviceProfiles   []DeviceProfile     `json:"deviceProfiles"`
}

func validImageStatus(status string) bool {
	return status == "testing" ||
		status == "approved" ||
		status == "deprecated" ||
		status == "blocked"
}

func validRuntimeCatalogStatus(status string) bool {
	return status == "approved" ||
		status == "deprecated" ||
		status == "blocked"
}
