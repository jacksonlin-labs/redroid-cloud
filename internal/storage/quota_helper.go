package storage

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"path/filepath"
	"time"
)

const quotaHelperBodyLimit = 64 << 10

type PrivilegedQuotaRuntime interface {
	Apply(context.Context, QuotaSpec) error
	Release(context.Context, int) error
}

type PrivilegedQuarantineRuntime interface {
	Cleanup(QuarantineSpec) error
}

type quotaHelperRequest struct {
	Spec           *QuotaSpec      `json:"spec,omitempty"`
	QuarantineSpec *QuarantineSpec `json:"quarantineSpec,omitempty"`
	Volume         *VolumeSpec     `json:"volume,omitempty"`
	ProjectID      int             `json:"projectId,omitempty"`
}

type quotaHelperResponse struct {
	Code string `json:"code"`
}

type QuotaHelperClient struct {
	socketPath string
	client     *http.Client
}

func NewQuotaHelperClient(socketPath string) (*QuotaHelperClient, error) {
	clean := filepath.Clean(socketPath)
	if !filepath.IsAbs(clean) || clean == string(filepath.Separator) {
		return nil, fmt.Errorf("%w: helper socket path is unsafe", ErrInvalidQuotaSpec)
	}
	transport := &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "unix", clean)
		},
		IdleConnTimeout: 30 * time.Second,
	}
	return &QuotaHelperClient{
		socketPath: clean,
		client: &http.Client{
			Transport: transport,
			Timeout:   60 * time.Second,
		},
	}, nil
}

func (client *QuotaHelperClient) Apply(ctx context.Context, spec QuotaSpec) error {
	return client.do(ctx, "/v1/apply", quotaHelperRequest{Spec: &spec})
}

func (client *QuotaHelperClient) Release(ctx context.Context, projectID int) error {
	return client.do(ctx, "/v1/release", quotaHelperRequest{ProjectID: projectID})
}

func (client *QuotaHelperClient) Cleanup(spec QuarantineSpec) error {
	return client.do(
		context.Background(),
		"/v1/cleanup",
		quotaHelperRequest{QuarantineSpec: &spec},
	)
}

func (client *QuotaHelperClient) do(
	ctx context.Context,
	path string,
	payload quotaHelperRequest,
) error {
	body, err := json.Marshal(payload)
	if err != nil {
		return fmt.Errorf("%w: encode helper request: %v", ErrInvalidQuotaSpec, err)
	}
	request, err := http.NewRequestWithContext(
		ctx,
		http.MethodPost,
		"http://quota-helper"+path,
		bytes.NewReader(body),
	)
	if err != nil {
		return fmt.Errorf("%w: build helper request: %v", ErrInvalidQuotaSpec, err)
	}
	request.Header.Set("Content-Type", "application/json")
	response, err := client.client.Do(request)
	if err != nil {
		return fmt.Errorf("%w: helper unavailable at %s: %v", ErrQuotaCommand, client.socketPath, err)
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusNoContent {
		return nil
	}
	var failure quotaHelperResponse
	if err := json.NewDecoder(io.LimitReader(response.Body, 8<<10)).Decode(&failure); err != nil {
		return fmt.Errorf("%w: helper returned HTTP %d", ErrQuotaCommand, response.StatusCode)
	}
	if failure.Code == "INVALID_QUOTA_SPEC" {
		return fmt.Errorf("%w: helper rejected request", ErrInvalidQuotaSpec)
	}
	switch failure.Code {
	case "INVALID_QUARANTINE_SPEC":
		return fmt.Errorf("%w: helper rejected cleanup", ErrInvalidQuarantineSpec)
	case "VOLUME_OWNERSHIP":
		return fmt.Errorf("%w: helper rejected cleanup ownership", ErrVolumeOwnership)
	case "QUARANTINE_CONFLICT":
		return fmt.Errorf("%w: helper rejected cleanup state", ErrQuarantineConflict)
	case "QUARANTINE_IO":
		return fmt.Errorf("%w: helper cleanup failed", ErrQuarantineIO)
	case "VOLUME_IO":
		return fmt.Errorf("%w: helper disk failed", ErrVolumeIO)
	case "INVALID_VOLUME_SPEC":
		return fmt.Errorf("%w: helper rejected disk", ErrInvalidVolumeSpec)
	}
	return fmt.Errorf("%w: helper returned %s", ErrQuotaCommand, failure.Code)
}

type quotaHelperHandler struct {
	dataRoot       string
	quarantineRoot string
	projectIDMin   int
	projectIDMax   int
	quota          PrivilegedQuotaRuntime
	quarantine     PrivilegedQuarantineRuntime
}

func NewQuotaHelperHandler(
	dataRoot string,
	projectIDMin int,
	projectIDMax int,
	quota PrivilegedQuotaRuntime,
) (http.Handler, error) {
	return newQuotaHelperHandler(
		dataRoot,
		"",
		projectIDMin,
		projectIDMax,
		quota,
		nil,
	)
}

func NewQuotaHelperHandlerWithCleanup(
	dataRoot string,
	quarantineRoot string,
	projectIDMin int,
	projectIDMax int,
	quota PrivilegedQuotaRuntime,
	quarantine PrivilegedQuarantineRuntime,
) (http.Handler, error) {
	return newQuotaHelperHandler(
		dataRoot,
		quarantineRoot,
		projectIDMin,
		projectIDMax,
		quota,
		quarantine,
	)
}

func newQuotaHelperHandler(
	dataRoot string,
	quarantineRoot string,
	projectIDMin int,
	projectIDMax int,
	quota PrivilegedQuotaRuntime,
	quarantine PrivilegedQuarantineRuntime,

) (http.Handler, error) {
	cleanRoot := filepath.Clean(dataRoot)
	if quota == nil ||
		!filepath.IsAbs(cleanRoot) ||
		cleanRoot == string(filepath.Separator) ||
		projectIDMin <= 0 ||
		projectIDMin > projectIDMax {
		return nil, fmt.Errorf("%w: helper policy is invalid", ErrInvalidQuotaSpec)
	}
	cleanQuarantine := ""
	if quarantine != nil {
		cleanQuarantine = filepath.Clean(quarantineRoot)
		if !filepath.IsAbs(cleanQuarantine) ||
			cleanQuarantine == string(filepath.Separator) ||
			cleanQuarantine == cleanRoot {
			return nil, fmt.Errorf(
				"%w: helper quarantine policy is invalid",
				ErrInvalidQuarantineSpec,
			)
		}
	}
	handler := &quotaHelperHandler{
		dataRoot:       cleanRoot,
		quarantineRoot: cleanQuarantine,
		projectIDMin:   projectIDMin,
		projectIDMax:   projectIDMax,
		quota:          quota,
		quarantine:     quarantine,
	}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/apply", handler.apply)
	mux.HandleFunc("POST /v1/release", handler.release)
	if quarantine != nil {
		mux.HandleFunc("POST /v1/cleanup", handler.cleanup)
	}
	return mux, nil
}

func (handler *quotaHelperHandler) apply(
	writer http.ResponseWriter,
	request *http.Request,
) {
	var body quotaHelperRequest
	if !decodeQuotaHelperRequest(writer, request, &body) {
		return
	}
	if body.Spec == nil ||
		body.QuarantineSpec != nil ||
		body.Volume != nil ||
		body.ProjectID != 0 ||
		body.Spec.ProjectID < handler.projectIDMin ||
		body.Spec.ProjectID > handler.projectIDMax {
		writeQuotaHelperError(writer, http.StatusBadRequest, "INVALID_QUOTA_SPEC")
		return
	}
	if err := body.Spec.validate(handler.dataRoot); err != nil {
		writeQuotaHelperError(writer, http.StatusBadRequest, "INVALID_QUOTA_SPEC")
		return
	}
	if err := handler.quota.Apply(request.Context(), *body.Spec); err != nil {
		handler.writeBackendError(writer, err)
		return
	}
	writer.WriteHeader(http.StatusNoContent)
}

func (handler *quotaHelperHandler) release(
	writer http.ResponseWriter,
	request *http.Request,
) {
	var body quotaHelperRequest
	if !decodeQuotaHelperRequest(writer, request, &body) {
		return
	}
	if body.Spec != nil ||
		body.QuarantineSpec != nil ||
		body.Volume != nil ||
		body.ProjectID < handler.projectIDMin ||
		body.ProjectID > handler.projectIDMax {
		writeQuotaHelperError(writer, http.StatusBadRequest, "INVALID_QUOTA_SPEC")
		return
	}
	if err := handler.quota.Release(request.Context(), body.ProjectID); err != nil {
		handler.writeBackendError(writer, err)
		return
	}
	writer.WriteHeader(http.StatusNoContent)
}

func (handler *quotaHelperHandler) cleanup(
	writer http.ResponseWriter,
	request *http.Request,
) {
	var body quotaHelperRequest
	if !decodeQuotaHelperRequest(writer, request, &body) {
		return
	}
	if body.Spec != nil ||
		body.QuarantineSpec == nil ||
		body.Volume != nil ||
		body.ProjectID != 0 ||
		body.QuarantineSpec.ProjectID < handler.projectIDMin ||
		body.QuarantineSpec.ProjectID > handler.projectIDMax {
		writeQuotaHelperError(writer, http.StatusBadRequest, "INVALID_QUARANTINE_SPEC")
		return
	}
	if err := body.QuarantineSpec.validate(
		handler.dataRoot,
		handler.quarantineRoot,
	); err != nil {
		writeQuotaHelperError(writer, http.StatusBadRequest, "INVALID_QUARANTINE_SPEC")
		return
	}
	if err := handler.quarantine.Cleanup(*body.QuarantineSpec); err != nil {
		switch {
		case errors.Is(err, ErrInvalidQuarantineSpec):
			writeQuotaHelperError(writer, http.StatusBadRequest, "INVALID_QUARANTINE_SPEC")
		case errors.Is(err, ErrVolumeOwnership):
			writeQuotaHelperError(writer, http.StatusConflict, "VOLUME_OWNERSHIP")
		case errors.Is(err, ErrQuarantineConflict):
			writeQuotaHelperError(writer, http.StatusConflict, "QUARANTINE_CONFLICT")
		default:
			writeQuotaHelperError(writer, http.StatusInternalServerError, "QUARANTINE_IO")
		}
		return
	}
	writer.WriteHeader(http.StatusNoContent)
}

func (handler *quotaHelperHandler) writeBackendError(
	writer http.ResponseWriter,
	err error,
) {
	if errors.Is(err, ErrInvalidQuotaSpec) {
		writeQuotaHelperError(writer, http.StatusBadRequest, "INVALID_QUOTA_SPEC")
		return
	}
	writeQuotaHelperError(writer, http.StatusInternalServerError, "QUOTA_COMMAND_FAILED")
}

func decodeQuotaHelperRequest(
	writer http.ResponseWriter,
	request *http.Request,
	target *quotaHelperRequest,
) bool {
	decoder := json.NewDecoder(http.MaxBytesReader(
		writer,
		request.Body,
		quotaHelperBodyLimit,
	))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		writeQuotaHelperError(writer, http.StatusBadRequest, "INVALID_QUOTA_SPEC")
		return false
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		writeQuotaHelperError(writer, http.StatusBadRequest, "INVALID_QUOTA_SPEC")
		return false
	}
	return true
}

func writeQuotaHelperError(writer http.ResponseWriter, status int, code string) {
	writer.Header().Set("Content-Type", "application/json")
	writer.WriteHeader(status)
	_ = json.NewEncoder(writer).Encode(quotaHelperResponse{Code: code})
}
