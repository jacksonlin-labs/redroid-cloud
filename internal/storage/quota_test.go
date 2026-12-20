package storage

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

type commandCall struct {
	name string
	args []string
}

type fakeCommandRunner struct {
	calls  []commandCall
	failAt int
	output []byte
}

func (f *fakeCommandRunner) Run(
	_ context.Context,
	name string,
	args ...string,
) ([]byte, error) {
	f.calls = append(f.calls, commandCall{name: name, args: append([]string{}, args...)})
	if f.failAt > 0 && len(f.calls) == f.failAt {
		return []byte("injected stderr"), errors.New("injected command failure")
	}
	return append([]byte{}, f.output...), nil
}

func TestXFSQuotaApplyUsesFixedExecutableAndStructuredCommands(t *testing.T) {
	mountPath := realTempRoot(t)
	root := filepath.Join(mountPath, "instances")
	if err := os.Mkdir(root, 0o750); err != nil {
		t.Fatalf("Mkdir(data root) error = %v", err)
	}
	runner := &fakeCommandRunner{}
	quota, err := NewXFSQuota(root, mountPath, runner)
	if err != nil {
		t.Fatalf("NewXFSQuota() error = %v", err)
	}
	err = quota.Apply(context.Background(), QuotaSpec{
		VolumeSpec: VolumeSpec{
			InstanceID: "ins-one",
			DataPath:   filepath.Join(root, "ins-one", "data"),
			ProjectID:  20000,
		},
		BlockHardBytes: 10 << 30,
		InodeHardLimit: 1_000_000,
	})
	if err != nil {
		t.Fatalf("Apply() error = %v", err)
	}
	expected := []commandCall{
		{
			name: xfsQuotaExecutable,
			args: []string{
				"-x",
				"-c",
				"project -s -p " + filepath.Join(root, "ins-one") + " 20000",
				mountPath,
			},
		},
		{
			name: xfsQuotaExecutable,
			args: []string{
				"-x",
				"-c",
				"limit -p bsoft=0 bhard=10485760k isoft=0 ihard=1000000 20000",
				mountPath,
			},
		},
	}
	if !reflect.DeepEqual(runner.calls, expected) {
		t.Fatalf("calls = %#v, want %#v", runner.calls, expected)
	}
}

func TestXFSQuotaApplyRoundsByteLimitUpToKilobytes(t *testing.T) {
	mountPath := realTempRoot(t)
	root := filepath.Join(mountPath, "instances")
	if err := os.Mkdir(root, 0o750); err != nil {
		t.Fatalf("Mkdir(data root) error = %v", err)
	}
	runner := &fakeCommandRunner{}
	quota, err := NewXFSQuota(root, mountPath, runner)
	if err != nil {
		t.Fatalf("NewXFSQuota() error = %v", err)
	}
	err = quota.Apply(context.Background(), QuotaSpec{
		VolumeSpec: VolumeSpec{
			InstanceID: "ins-one",
			DataPath:   filepath.Join(root, "ins-one", "data"),
			ProjectID:  20000,
		},
		BlockHardBytes: 1025,
		InodeHardLimit: 1,
	})
	if err != nil {
		t.Fatalf("Apply() error = %v", err)
	}
	if len(runner.calls) != 2 {
		t.Fatalf("command count = %d, want 2", len(runner.calls))
	}
	const expected = "limit -p bsoft=0 bhard=2k isoft=0 ihard=1 20000"
	if runner.calls[1].args[2] != expected {
		t.Fatalf("limit command = %q, want %q", runner.calls[1].args[2], expected)
	}
}

func TestXFSQuotaRejectsUnsafeInputBeforeRunningCommand(t *testing.T) {
	runner := &fakeCommandRunner{}
	if _, err := NewXFSQuota(
		"/srv/redroid/instances;id",
		"/srv/redroid",
		runner,
	); !errors.Is(
		err,
		ErrInvalidQuotaSpec,
	) {
		t.Fatalf("unsafe root error = %v", err)
	}
	mountPath := realTempRoot(t)
	root := filepath.Join(mountPath, "instances")
	if err := os.Mkdir(root, 0o750); err != nil {
		t.Fatalf("Mkdir(data root) error = %v", err)
	}
	quota, err := NewXFSQuota(root, mountPath, runner)
	if err != nil {
		t.Fatalf("NewXFSQuota() error = %v", err)
	}
	tests := []QuotaSpec{
		{
			VolumeSpec: VolumeSpec{
				InstanceID: "ins-one",
				DataPath:   "/etc/data",
				ProjectID:  20000,
			},
			BlockHardBytes: 1,
			InodeHardLimit: 1,
		},
		{
			VolumeSpec: VolumeSpec{
				InstanceID: "ins-one",
				DataPath:   filepath.Join(root, "ins-one", "data"),
				ProjectID:  0,
			},
			BlockHardBytes: 1,
			InodeHardLimit: 1,
		},
		{
			VolumeSpec: VolumeSpec{
				InstanceID: "ins-one",
				DataPath:   filepath.Join(root, "ins-one", "data"),
				ProjectID:  20000,
			},
			BlockHardBytes: 0,
			InodeHardLimit: 1,
		},
	}
	for _, spec := range tests {
		if err := quota.Apply(
			context.Background(),
			spec,
		); !errors.Is(err, ErrInvalidQuotaSpec) {
			t.Fatalf("Apply(%#v) error = %v", spec, err)
		}
	}
	if len(runner.calls) != 0 {
		t.Fatalf("unsafe specs executed commands: %#v", runner.calls)
	}
}

func TestXFSQuotaStopsOnFirstCommandFailure(t *testing.T) {
	runner := &fakeCommandRunner{failAt: 1}
	mountPath := realTempRoot(t)
	root := filepath.Join(mountPath, "instances")
	if err := os.Mkdir(root, 0o750); err != nil {
		t.Fatalf("Mkdir(data root) error = %v", err)
	}
	quota, err := NewXFSQuota(root, mountPath, runner)
	if err != nil {
		t.Fatalf("NewXFSQuota() error = %v", err)
	}
	err = quota.Apply(context.Background(), QuotaSpec{
		VolumeSpec: VolumeSpec{
			InstanceID: "ins-one",
			DataPath:   filepath.Join(root, "ins-one", "data"),
			ProjectID:  20000,
		},
		BlockHardBytes: 1,
		InodeHardLimit: 1,
	})
	if !errors.Is(err, ErrQuotaCommand) {
		t.Fatalf("Apply() error = %v", err)
	}
	if len(runner.calls) != 1 {
		t.Fatalf("command count = %d", len(runner.calls))
	}
}

func TestXFSQuotaReleaseClearsOnlyFixedProjectLimits(t *testing.T) {
	mountPath := realTempRoot(t)
	root := filepath.Join(mountPath, "instances")
	if err := os.Mkdir(root, 0o750); err != nil {
		t.Fatalf("Mkdir(data root) error = %v", err)
	}
	runner := &fakeCommandRunner{}
	quota, err := NewXFSQuota(root, mountPath, runner)
	if err != nil {
		t.Fatalf("NewXFSQuota() error = %v", err)
	}
	if err := quota.Release(context.Background(), 20000); err != nil {
		t.Fatalf("Release() error = %v", err)
	}
	expected := []commandCall{{
		name: xfsQuotaExecutable,
		args: []string{
			"-x",
			"-c",
			"limit -p bsoft=0 bhard=0 isoft=0 ihard=0 20000",
			mountPath,
		},
	}}
	if !reflect.DeepEqual(runner.calls, expected) {
		t.Fatalf("calls = %#v, want %#v", runner.calls, expected)
	}
	if err := quota.Release(context.Background(), 0); !errors.Is(
		err,
		ErrInvalidQuotaSpec,
	) {
		t.Fatalf("invalid project Release() error = %v", err)
	}
	if len(runner.calls) != 1 {
		t.Fatalf("invalid release executed command: %#v", runner.calls)
	}
}
