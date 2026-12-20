package storage

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

type staticMountInfo struct {
	body []byte
	err  error
}

func (source staticMountInfo) ReadMountInfo() ([]byte, error) {
	return append([]byte{}, source.body...), source.err
}

func preflightPaths(t *testing.T) (string, string, string) {
	t.Helper()
	mountPath := realTempRoot(t)
	dataRoot := filepath.Join(mountPath, "instances")
	quarantineRoot := filepath.Join(mountPath, "quarantine")
	for _, path := range []string{dataRoot, quarantineRoot} {
		if err := os.Mkdir(path, 0o750); err != nil {
			t.Fatalf("Mkdir(%s) error = %v", path, err)
		}
	}
	return mountPath, dataRoot, quarantineRoot
}

func mountInfoFixture(
	mountPath string,
	filesystem string,
	options string,
	extra string,
) []byte {
	lines := []string{
		"25 1 0:1 / / rw,relatime - rootfs rootfs rw",
		"99 25 8:17 / " + mountPath +
			" rw,relatime - " + filesystem + " /dev/vdb1 rw," + options,
	}
	if extra != "" {
		lines = append(lines, extra)
	}
	return []byte(strings.Join(lines, "\n") + "\n")
}

func projectQuotaState(accounting, enforcement string) []byte {
	return []byte(
		"Project quota state on /srv/redroid (/dev/vdb1)\n" +
			"  Accounting: " + accounting + "\n" +
			"  Enforcement: " + enforcement + "\n",
	)
}

func TestXFSPreflightConfirmsMountAndProjectQuotaState(t *testing.T) {
	mountPath, dataRoot, quarantineRoot := preflightPaths(t)
	runner := &fakeCommandRunner{output: projectQuotaState("ON", "ON")}
	preflight, err := NewXFSPreflight(
		mountPath,
		dataRoot,
		quarantineRoot,
		staticMountInfo{body: mountInfoFixture(mountPath, "xfs", "prjquota", "")},
		runner,
	)
	if err != nil {
		t.Fatalf("NewXFSPreflight() error = %v", err)
	}
	report, err := preflight.Check(context.Background())
	if err != nil {
		t.Fatalf("Check() error = %v", err)
	}
	if report.Filesystem != "xfs" ||
		report.ProjectQuotaOption != "prjquota" ||
		!report.ProjectAccounting ||
		!report.ProjectQuotaEnforced ||
		report.MountID != 99 ||
		report.MountMajorMinor != "8:17" {
		t.Fatalf("report = %#v", report)
	}
	expected := []commandCall{{
		name: xfsQuotaExecutable,
		args: []string{"-x", "-c", "state -p", mountPath},
	}}
	if !reflect.DeepEqual(runner.calls, expected) {
		t.Fatalf("calls = %#v, want %#v", runner.calls, expected)
	}
}

func TestXFSPreflightFailsClosedForUnsafeRuntimeFacts(t *testing.T) {
	tests := []struct {
		name       string
		filesystem string
		options    string
		extra      func(string, string) string
		state      []byte
	}{
		{
			name:       "not xfs",
			filesystem: "ext4",
			options:    "prjquota",
			state:      projectQuotaState("ON", "ON"),
		},
		{
			name:       "missing project option",
			filesystem: "xfs",
			options:    "attr2",
			state:      projectQuotaState("ON", "ON"),
		},
		{
			name:       "enforcement off",
			filesystem: "xfs",
			options:    "pquota",
			state:      projectQuotaState("ON", "OFF"),
		},
		{
			name:       "data root shadow mounted",
			filesystem: "xfs",
			options:    "prjquota",
			extra: func(_ string, dataRoot string) string {
				return "100 99 8:18 / " + dataRoot +
					" rw - xfs /dev/vdc1 rw,prjquota"
			},
			state: projectQuotaState("ON", "ON"),
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			mountPath, dataRoot, quarantineRoot := preflightPaths(t)
			extra := ""
			if test.extra != nil {
				extra = test.extra(mountPath, dataRoot)
			}
			preflight, err := NewXFSPreflight(
				mountPath,
				dataRoot,
				quarantineRoot,
				staticMountInfo{
					body: mountInfoFixture(
						mountPath,
						test.filesystem,
						test.options,
						extra,
					),
				},
				&fakeCommandRunner{output: test.state},
			)
			if err != nil {
				t.Fatalf("NewXFSPreflight() error = %v", err)
			}
			if _, err := preflight.Check(
				context.Background(),
			); !errors.Is(err, ErrQuotaPreflight) {
				t.Fatalf("Check() error = %v", err)
			}
		})
	}
}

func TestXFSPreflightRejectsSymlinkAndMalformedMountInfo(t *testing.T) {
	mountPath, dataRoot, quarantineRoot := preflightPaths(t)
	link := filepath.Join(mountPath, "quarantine-link")
	if err := os.Symlink(quarantineRoot, link); err != nil {
		t.Fatalf("Symlink() error = %v", err)
	}
	preflight, err := NewXFSPreflight(
		mountPath,
		dataRoot,
		link,
		staticMountInfo{body: []byte("malformed\n")},
		&fakeCommandRunner{},
	)
	if err != nil {
		t.Fatalf("NewXFSPreflight() error = %v", err)
	}
	if _, err := preflight.Check(
		context.Background(),
	); !errors.Is(err, ErrQuotaPreflight) {
		t.Fatalf("symlink Check() error = %v", err)
	}

	preflight, err = NewXFSPreflight(
		mountPath,
		dataRoot,
		quarantineRoot,
		staticMountInfo{body: []byte("malformed\n")},
		&fakeCommandRunner{},
	)
	if err != nil {
		t.Fatalf("second NewXFSPreflight() error = %v", err)
	}
	if _, err := preflight.Check(
		context.Background(),
	); !errors.Is(err, ErrQuotaPreflight) {
		t.Fatalf("malformed mountinfo Check() error = %v", err)
	}
}
