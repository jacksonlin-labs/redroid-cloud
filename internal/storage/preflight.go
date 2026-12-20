package storage

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

const defaultMountInfoPath = "/proc/self/mountinfo"

type MountInfoSource interface {
	ReadMountInfo() ([]byte, error)
}

type FileMountInfoSource struct {
	Path string
}

func (source FileMountInfoSource) ReadMountInfo() ([]byte, error) {
	path := source.Path
	if path == "" {
		path = defaultMountInfoPath
	}
	return os.ReadFile(path)
}

type XFSPreflightReport struct {
	MountPath            string
	Filesystem           string
	ProjectQuotaOption   string
	ProjectAccounting    bool
	ProjectQuotaEnforced bool
	DataRoot             string
	QuarantineRoot       string
	MountID              int
	MountMajorMinor      string
}

type XFSPreflight struct {
	mountPath      string
	dataRoot       string
	quarantineRoot string
	mounts         MountInfoSource
	runner         CommandRunner
}

func NewXFSPreflight(
	mountPath string,
	dataRoot string,
	quarantineRoot string,
	mounts MountInfoSource,
	runner CommandRunner,
) (*XFSPreflight, error) {
	cleanMount := filepath.Clean(mountPath)
	cleanData := filepath.Clean(dataRoot)
	cleanQuarantine := filepath.Clean(quarantineRoot)
	if mounts == nil || runner == nil {
		return nil, fmt.Errorf("%w: dependencies are required", ErrQuotaPreflight)
	}
	for name, path := range map[string]string{
		"mount":      cleanMount,
		"data root":  cleanData,
		"quarantine": cleanQuarantine,
	} {
		if !filepath.IsAbs(path) ||
			path == string(filepath.Separator) ||
			!quotaPathPattern.MatchString(path) {
			return nil, fmt.Errorf("%w: %s path is unsafe", ErrQuotaPreflight, name)
		}
	}
	for name, path := range map[string]string{
		"data root":  cleanData,
		"quarantine": cleanQuarantine,
	} {
		relative, err := filepath.Rel(cleanMount, path)
		if err != nil ||
			relative == "." ||
			relative == ".." ||
			strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
			return nil, fmt.Errorf(
				"%w: %s must be below the configured mount",
				ErrQuotaPreflight,
				name,
			)
		}
	}
	if cleanData == cleanQuarantine ||
		pathContains(cleanData, cleanQuarantine) ||
		pathContains(cleanQuarantine, cleanData) {
		return nil, fmt.Errorf(
			"%w: data and quarantine roots must be disjoint",
			ErrQuotaPreflight,
		)
	}
	return &XFSPreflight{
		mountPath:      cleanMount,
		dataRoot:       cleanData,
		quarantineRoot: cleanQuarantine,
		mounts:         mounts,
		runner:         runner,
	}, nil
}

func (preflight *XFSPreflight) Check(ctx context.Context) (XFSPreflightReport, error) {
	for name, path := range map[string]string{
		"mount":      preflight.mountPath,
		"data root":  preflight.dataRoot,
		"quarantine": preflight.quarantineRoot,
	} {
		if err := validateRealDirectory(path); err != nil {
			return XFSPreflightReport{}, fmt.Errorf(
				"%w: %s: %v",
				ErrQuotaPreflight,
				name,
				err,
			)
		}
	}
	body, err := preflight.mounts.ReadMountInfo()
	if err != nil {
		return XFSPreflightReport{}, fmt.Errorf(
			"%w: read mountinfo: %v",
			ErrQuotaPreflight,
			err,
		)
	}
	entries, err := parseMountInfo(string(body))
	if err != nil {
		return XFSPreflightReport{}, err
	}
	configured, ok := findCoveringMount(entries, preflight.mountPath)
	if !ok || configured.mountPoint != preflight.mountPath {
		return XFSPreflightReport{}, fmt.Errorf(
			"%w: configured mount is not a mount point",
			ErrQuotaPreflight,
		)
	}
	dataMount, dataOK := findCoveringMount(entries, preflight.dataRoot)
	quarantineMount, quarantineOK := findCoveringMount(entries, preflight.quarantineRoot)
	if !dataOK ||
		!quarantineOK ||
		dataMount.id != configured.id ||
		quarantineMount.id != configured.id {
		return XFSPreflightReport{}, fmt.Errorf(
			"%w: data and quarantine roots must be on the configured mount",
			ErrQuotaPreflight,
		)
	}
	if configured.filesystem != "xfs" {
		return XFSPreflightReport{}, fmt.Errorf(
			"%w: filesystem is %q, expected xfs",
			ErrQuotaPreflight,
			configured.filesystem,
		)
	}
	option := projectQuotaOption(configured)
	if option == "" {
		return XFSPreflightReport{}, fmt.Errorf(
			"%w: mount does not advertise prjquota/pquota",
			ErrQuotaPreflight,
		)
	}
	output, err := preflight.runner.Run(
		ctx,
		xfsQuotaExecutable,
		"-x",
		"-c",
		"state -p",
		preflight.mountPath,
	)
	if err != nil {
		return XFSPreflightReport{}, fmt.Errorf(
			"%w: xfs_quota state: %s: %v",
			ErrQuotaPreflight,
			truncateCommandOutput(output),
			err,
		)
	}
	accounting, enforcement := parseProjectQuotaState(string(output))
	if !accounting || !enforcement {
		return XFSPreflightReport{}, fmt.Errorf(
			"%w: project accounting=%t enforcement=%t",
			ErrQuotaPreflight,
			accounting,
			enforcement,
		)
	}
	return XFSPreflightReport{
		MountPath:            preflight.mountPath,
		Filesystem:           configured.filesystem,
		ProjectQuotaOption:   option,
		ProjectAccounting:    accounting,
		ProjectQuotaEnforced: enforcement,
		DataRoot:             preflight.dataRoot,
		QuarantineRoot:       preflight.quarantineRoot,
		MountID:              configured.id,
		MountMajorMinor:      configured.majorMinor,
	}, nil
}

type mountInfoEntry struct {
	id           int
	majorMinor   string
	mountPoint   string
	mountOptions []string
	filesystem   string
	superOptions []string
}

func parseMountInfo(body string) ([]mountInfoEntry, error) {
	var entries []mountInfoEntry
	for lineNumber, raw := range strings.Split(body, "\n") {
		line := strings.TrimSpace(raw)
		if line == "" {
			continue
		}
		separator := strings.Index(line, " - ")
		if separator < 0 {
			return nil, fmt.Errorf(
				"%w: malformed mountinfo line %d",
				ErrQuotaPreflight,
				lineNumber+1,
			)
		}
		left := strings.Fields(line[:separator])
		right := strings.Fields(line[separator+3:])
		if len(left) < 6 || len(right) < 3 {
			return nil, fmt.Errorf(
				"%w: incomplete mountinfo line %d",
				ErrQuotaPreflight,
				lineNumber+1,
			)
		}
		id, err := strconv.Atoi(left[0])
		if err != nil {
			return nil, fmt.Errorf(
				"%w: invalid mount ID on line %d",
				ErrQuotaPreflight,
				lineNumber+1,
			)
		}
		entries = append(entries, mountInfoEntry{
			id:           id,
			majorMinor:   left[2],
			mountPoint:   unescapeMountInfo(left[4]),
			mountOptions: strings.Split(left[5], ","),
			filesystem:   right[0],
			superOptions: strings.Split(right[2], ","),
		})
	}
	if len(entries) == 0 {
		return nil, fmt.Errorf("%w: mountinfo is empty", ErrQuotaPreflight)
	}
	return entries, nil
}

func findCoveringMount(entries []mountInfoEntry, path string) (mountInfoEntry, bool) {
	var best mountInfoEntry
	found := false
	for _, entry := range entries {
		if path != entry.mountPoint && !pathContains(entry.mountPoint, path) {
			continue
		}
		if !found || len(entry.mountPoint) > len(best.mountPoint) {
			best = entry
			found = true
		}
	}
	return best, found
}

func projectQuotaOption(entry mountInfoEntry) string {
	for _, options := range [][]string{entry.mountOptions, entry.superOptions} {
		for _, option := range options {
			if option == "prjquota" || option == "pquota" {
				return option
			}
		}
	}
	return ""
}

func parseProjectQuotaState(body string) (bool, bool) {
	accounting := false
	enforcement := false
	projectSection := false
	for _, raw := range strings.Split(body, "\n") {
		line := strings.TrimSpace(raw)
		lower := strings.ToLower(line)
		if strings.Contains(lower, "project quota state") {
			projectSection = true
			continue
		}
		if !projectSection {
			continue
		}
		if strings.HasPrefix(lower, "accounting:") {
			accounting = strings.HasSuffix(lower, "on")
		}
		if strings.HasPrefix(lower, "enforcement:") {
			enforcement = strings.HasSuffix(lower, "on")
		}
	}
	return accounting, enforcement
}

func validateRealDirectory(path string) error {
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return errors.New("not a real directory")
	}
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil || resolved != path {
		return errors.New("contains a symbolic link")
	}
	return nil
}

func unescapeMountInfo(value string) string {
	replacer := strings.NewReplacer(
		`\040`, " ",
		`\011`, "\t",
		`\012`, "\n",
		`\134`, `\`,
	)
	return replacer.Replace(value)
}

func truncateCommandOutput(output []byte) string {
	detail := strings.TrimSpace(string(output))
	if len(detail) > 1024 {
		detail = detail[:1024]
	}
	return detail
}
