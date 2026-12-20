package storage

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
)

const xfsQuotaExecutable = "/usr/sbin/xfs_quota"

var quotaPathPattern = regexp.MustCompile(`^/[A-Za-z0-9._/-]+$`)

type CommandRunner interface {
	Run(context.Context, string, ...string) ([]byte, error)
}

type ExecRunner struct{}

func (ExecRunner) Run(ctx context.Context, name string, args ...string) ([]byte, error) {
	return exec.CommandContext(ctx, name, args...).CombinedOutput()
}

type XFSQuota struct {
	dataRoot  string
	mountPath string
	runner    CommandRunner
}

func NewXFSQuota(
	dataRoot string,
	mountPath string,
	runner CommandRunner,
) (*XFSQuota, error) {
	cleanRoot := filepath.Clean(dataRoot)
	cleanMount := filepath.Clean(mountPath)
	if runner == nil ||
		!filepath.IsAbs(cleanRoot) ||
		cleanRoot == string(filepath.Separator) ||
		!quotaPathPattern.MatchString(cleanRoot) ||
		!filepath.IsAbs(cleanMount) ||
		cleanMount == string(filepath.Separator) ||
		!quotaPathPattern.MatchString(cleanMount) {
		return nil, fmt.Errorf(
			"%w: data root, mount path, or runner is invalid",
			ErrInvalidQuotaSpec,
		)
	}
	relative, err := filepath.Rel(cleanMount, cleanRoot)
	if err != nil || relative == "." || relative == ".." ||
		strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
		return nil, fmt.Errorf(
			"%w: data root must be below quota mount",
			ErrInvalidQuotaSpec,
		)
	}
	for name, path := range map[string]string{
		"data root":  cleanRoot,
		"mount path": cleanMount,
	} {
		info, statErr := os.Lstat(path)
		if statErr != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
			return nil, fmt.Errorf("%w: %s is not a real directory", ErrInvalidQuotaSpec, name)
		}
		resolved, resolveErr := filepath.EvalSymlinks(path)
		if resolveErr != nil || resolved != path {
			return nil, fmt.Errorf(
				"%w: %s contains a symbolic link",
				ErrInvalidQuotaSpec,
				name,
			)
		}
	}
	return &XFSQuota{
		dataRoot:  cleanRoot,
		mountPath: cleanMount,
		runner:    runner,
	}, nil
}

func (q *XFSQuota) Apply(ctx context.Context, spec QuotaSpec) error {
	if err := spec.validate(q.dataRoot); err != nil {
		return err
	}
	instanceDir := filepath.Dir(spec.DataPath)
	blockHardKilobytes := spec.BlockHardBytes / 1024
	if spec.BlockHardBytes%1024 != 0 {
		blockHardKilobytes++
	}
	commands := []string{
		fmt.Sprintf(
			"project -s -p %s %d",
			instanceDir,
			spec.ProjectID,
		),
		fmt.Sprintf(
			"limit -p bsoft=0 bhard=%dk isoft=0 ihard=%d %d",
			blockHardKilobytes,
			spec.InodeHardLimit,
			spec.ProjectID,
		),
	}
	for index, command := range commands {
		output, err := q.runner.Run(
			ctx,
			xfsQuotaExecutable,
			"-x",
			"-c",
			command,
			q.mountPath,
		)
		if err != nil {
			detail := strings.TrimSpace(string(output))
			if len(detail) > 1024 {
				detail = detail[:1024]
			}
			return fmt.Errorf(
				"%w: command %d: %s: %v",
				ErrQuotaCommand,
				index+1,
				detail,
				err,
			)
		}
	}
	return nil
}

func (q *XFSQuota) Release(ctx context.Context, projectID int) error {
	if projectID <= 0 {
		return fmt.Errorf("%w: project ID must be positive", ErrInvalidQuotaSpec)
	}
	command := fmt.Sprintf(
		"limit -p bsoft=0 bhard=0 isoft=0 ihard=0 %d",
		projectID,
	)
	output, err := q.runner.Run(
		ctx,
		xfsQuotaExecutable,
		"-x",
		"-c",
		command,
		q.mountPath,
	)
	if err != nil {
		detail := strings.TrimSpace(string(output))
		if len(detail) > 1024 {
			detail = detail[:1024]
		}
		return fmt.Errorf("%w: release: %s: %v", ErrQuotaCommand, detail, err)
	}
	return nil
}
